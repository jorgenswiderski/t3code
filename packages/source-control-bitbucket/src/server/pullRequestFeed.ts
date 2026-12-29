import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { decodeJsonResult } from "@t3tools/shared/schemaJson";
import * as Result from "effect/Result";

/**
 * One list request says which of 50 pull requests moved, so sweeps read only those. Comments,
 * reviews, pushes, merges, resolved threads and finished builds all move `updated_on` within about
 * a second, and the list gives each base branch's current commit (checked live, 2026-12-29).
 */
const PAGE_SIZE = 50;
const ENTRY_CAPACITY = 5_000;
const FAILED_FEED_RETRY_MS = 5 * 60 * 1_000;
const FIELDS = [
  "id",
  "state",
  "updated_on",
  "source.branch.name",
  "destination.branch.name",
  "destination.commit.hash",
  "destination.repository.full_name",
]
  .map((field) => `values.${field}`)
  .join(",");
const STATES = "state=OPEN&state=MERGED&state=DECLINED&state=SUPERSEDED";

const FeedPageSchema = Schema.Struct({
  values: Schema.Array(
    Schema.Struct({
      id: Schema.Int,
      state: Schema.String,
      updated_on: Schema.String,
      source: Schema.Struct({ branch: Schema.Struct({ name: Schema.String }) }),
      destination: Schema.Struct({
        branch: Schema.Struct({ name: Schema.String }),
        commit: Schema.NullOr(Schema.Struct({ hash: Schema.String })),
        repository: Schema.Struct({ full_name: Schema.String }),
      }),
    }),
  ),
});
const decodeFeedPage = decodeJsonResult(FeedPageSchema);

interface FeedEntry {
  readonly updatedAtMs: number;
  /** When a poll first listed this update time. */
  readonly noticedAtMs: number;
  readonly sourceBranch: string;
}

interface Feed {
  readonly entries: Map<string, FeedEntry>;
  readonly baseTips: Map<string, string>;
  readonly lock: Semaphore.Semaphore;
  polledAtMs: number;
  /** No update since then is missing from `entries`. */
  completeSinceMs: number;
  newestMs: number | null;
  retryAtMs: number;
}

export interface FeedSource {
  /** `/workspaces/{workspace}/pullrequests/{user}` or `/repositories/{repository}/pullrequests`. */
  readonly path: string;
  readonly maxAgeMs: number;
}

const entryKey = (repository: string, number: number) => `${repository.toLowerCase()}#${number}`;
const branchKey = (repository: string, branch: string) => `${repository.toLowerCase()}|${branch}`;

export const makePullRequestFeed = <E>(
  read: (url: string) => Effect.Effect<string, E>,
  /** A refusal by the quota says nothing about the feed, so it is not remembered. */
  isRateLimited: (error: E) => boolean,
) => {
  const feeds = new Map<string, Feed>();

  const feedOf = (path: string) => {
    const known = feeds.get(path);
    if (known !== undefined) return known;
    const feed: Feed = {
      entries: new Map(),
      baseTips: new Map(),
      lock: Semaphore.makeUnsafe(1),
      polledAtMs: Number.NEGATIVE_INFINITY,
      completeSinceMs: Number.POSITIVE_INFINITY,
      newestMs: null,
      retryAtMs: Number.NEGATIVE_INFINITY,
    };
    feeds.set(path, feed);
    return feed;
  };

  /** Null when Bitbucket does not serve this feed to this credential. */
  const poll = Effect.fn("BitbucketPullRequestFeed.poll")(function* (source: FeedSource) {
    const feed = feedOf(source.path);
    const now = yield* Clock.currentTimeMillis;
    if (now < feed.retryAtMs) return null;
    if (now - feed.polledAtMs < source.maxAgeMs) return feed;
    const body = yield* read(
      `${source.path}?${STATES}&sort=-updated_on&pagelen=${PAGE_SIZE}&fields=${FIELDS}`,
    ).pipe(
      Effect.catchIf(
        (error) => !isRateLimited(error),
        () => Effect.succeed(null),
      ),
    );
    const page = body === null ? null : decodeFeedPage(body);
    if (page === null || !Result.isSuccess(page)) {
      feed.retryAtMs = now + FAILED_FEED_RETRY_MS;
      return null;
    }
    const rows = page.success.values;
    const times = rows.map((row) => Date.parse(row.updated_on));
    const oldestMs = Math.min(...times);
    // A full page that does not reach back to the last one may have skipped updates.
    const gap = feed.newestMs === null || (rows.length >= PAGE_SIZE && oldestMs > feed.newestMs);
    if (gap || feed.entries.size > ENTRY_CAPACITY) {
      feed.entries.clear();
      feed.completeSinceMs = now;
    }
    feed.baseTips.clear();
    // An update can reach the list while it is read, so it counts as noticed only afterwards.
    const noticedAtMs = yield* Clock.currentTimeMillis;
    for (const [index, row] of rows.entries()) {
      const repository = row.destination.repository.full_name;
      const key = entryKey(repository, row.id);
      const updatedAtMs = times[index]!;
      if (feed.entries.get(key)?.updatedAtMs !== updatedAtMs) {
        feed.entries.set(key, {
          updatedAtMs,
          noticedAtMs,
          sourceBranch: branchKey(repository, row.source.branch.name),
        });
      }
      // A finished pull request keeps the base commit it ended on.
      if (row.state === "OPEN" && row.destination.commit !== null) {
        feed.baseTips.set(
          branchKey(repository, row.destination.branch.name),
          row.destination.commit.hash,
        );
      }
    }
    feed.newestMs = Math.max(feed.newestMs ?? 0, ...times);
    feed.polledAtMs = now;
    return feed;
  });

  const current = (source: FeedSource) =>
    Effect.suspend(() => feedOf(source.path).lock.withPermit(poll(source)));

  return {
    /**
     * Whether a pull request read at `readAtMs` with this update time still has it, with its base
     * branch's current commit where the feed shows one, or the read's own when that is newer.
     * False when the feed cannot tell.
     */
    unmoved: Effect.fn("BitbucketPullRequestFeed.unmoved")(function* (
      source: FeedSource,
      held: {
        readonly repository: string;
        readonly number: number;
        readonly baseBranch: string;
        readonly baseSha: string | null;
        readonly updatedAtMs: number;
        readonly readAtMs: number;
      },
    ) {
      const feed = yield* current(source);
      if (feed === null) return { unmoved: false, baseSha: null };
      const entry = feed.entries.get(entryKey(held.repository, held.number));
      return {
        // The read can be newer than the poll, so an older entry says nothing against it.
        unmoved:
          entry === undefined
            ? held.readAtMs >= feed.completeSinceMs
            : entry.updatedAtMs <= held.updatedAtMs,
        baseSha:
          feed.polledAtMs < held.readAtMs
            ? held.baseSha
            : (feed.baseTips.get(branchKey(held.repository, held.baseBranch)) ?? null),
      };
    }),

    /** Whether no pull request from this branch moved since `readAtMs`. */
    branchUnmoved: Effect.fn("BitbucketPullRequestFeed.branchUnmoved")(function* (
      source: FeedSource,
      held: { readonly repository: string; readonly branch: string; readonly readAtMs: number },
    ) {
      const feed = yield* current(source);
      if (feed === null || held.readAtMs < feed.completeSinceMs) return false;
      const branch = branchKey(held.repository, held.branch);
      for (const entry of feed.entries.values()) {
        if (entry.sourceBranch === branch && entry.noticedAtMs >= held.readAtMs) return false;
      }
      return true;
    }),
  };
};
