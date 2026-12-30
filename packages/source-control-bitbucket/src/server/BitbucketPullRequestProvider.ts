import { resolvePullRequestAuthorFilter, SourceControlProviderKind } from "@t3tools/contracts";
import * as Cache from "effect/Cache";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { rollupCheckStatuses } from "@t3tools/source-control-core/server/pullRequestChecks";
import type {
  PullRequestCapabilities,
  PullRequestMergeability,
  PullRequestMergeQueueEntry,
  PullRequestViewerPermissions,
} from "@t3tools/contracts";

import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";

import * as BitbucketApi from "./BitbucketApi.ts";
import * as BitbucketPullRequestApi from "./BitbucketPullRequestApi.ts";
import {
  PullRequestProviderError,
  type PullRequestProviderFailure,
  type ProviderChangeRequest,
  type ProviderChangeRequestActivity,
  type ProviderChangeRequestDetail,
  type ProviderChangeRequestSummary,
  type PullRequestProviderApi,
} from "@t3tools/source-control-core/server/PullRequestProvider";
import type { BitbucketDiffStat, BitbucketPullRequest } from "./bitbucketPullRequestJson.ts";
import { definition } from "../shared/definition.ts";

const CAPABILITIES: PullRequestCapabilities = {
  diff: true,
  comment: true,
  actions: [...definition.changeRequestActions],
  mergeMethods: ["merge", "squash", "rebase"],
  search: true,
  reactions: false,
  mentions: false,
  referenceSigils: [],
  review: {
    inlineComment: true,
    reply: true,
    resolve: true,
    verdicts: ["comment", "approve", "request-changes"],
  },
  reviewers: { request: true, listCandidates: true, searchCandidates: true },
  edit: { changeRequest: true, comment: true },
  // Bitbucket PR properties are shared, not per-reader viewed marks.
  viewedFiles: "environment",
};

const UNAVAILABLE_REQUIREMENT = {
  missing:
    "Bitbucket needs API credentials on the server. Add them in Settings → Source control & issues.",
};

const COMMIT_READ_CAPACITY = 256;
/**
 * A moved commit already changes the key; this only bounds how long a wrong answer can last. It
 * must outlast PullRequestSyncReactor's slow cadence, or every routine re-read finds it expired.
 */
const COMMIT_READ_TTL = Duration.hours(2);

/** Bounds how long a sweep trusts the list of moved pull requests over the pull request itself. */
const SWEEP_HOLD_MS = 6 * 60 * 60_000;
/** Shorter while a check runs, as only finished Pipelines builds are known to move the update time. */
const SWEEP_PENDING_CHECKS_HOLD_MS = 10 * 60_000;
/** Just under a watch's minute, so its next look asks again. */
const SWEEP_CHECKS_MIN_HOLD_MS = 55_000;
/**
 * Bitbucket does not document that leaving a merge queue moves the update time, so a watch asks each
 * sweep. Routine sweeps run too often for that.
 */
const SWEEP_QUEUED_HOLD_MS = { awaited: 55_000, routine: SWEEP_HOLD_MS };
/** A check that has not started this long after an update is not waited for. */
const SWEEP_LATE_CHECKS_WINDOW_MS = 8 * 60_000;
/** A status another tool posts later still may move nothing. */
const SWEEP_NO_CHECKS_HOLD_MS = 60 * 60_000;
/** How long a base branch may go unseen when the list shows no open pull request into it. */
const SWEEP_UNKNOWN_BASE_HOLD_MS = { awaited: 10 * 60_000, routine: 2 * 60 * 60_000 };
/**
 * Each push to a base branch can bring conflicts to every pull request into it, so routine sweeps
 * take that many reads slowly. A watch reads at once, and so does anyone who opens the thread.
 */
const SWEEP_CONFLICTS_HOLD_MS = { awaited: 0, routine: 2 * 60 * 60_000 };
const SWEEP_HOLD_CAPACITY = 1_000;
/** Only a repository admin changes this, and a write that lacks it is refused anyway. */
const SWEEP_PERMISSION_TTL = Duration.hours(1);

/** Queues change only when a repository admin edits them. */
const MERGE_QUEUE_READ_TTL = Duration.minutes(5);
const MERGE_QUEUE_READ_CAPACITY = 256;
const UNPLACED_QUEUE_ENTRY: PullRequestMergeQueueEntry = { state: "queued", position: 0 };

interface PullRequestTarget {
  readonly repository: string;
  readonly number: number;
}

/** A plain object, so the cache compares and hashes it by value. */
interface CommitPair extends PullRequestTarget {
  readonly headSha: string;
  readonly baseSha: string;
}

/**
 * Bitbucket lets the author of a pull request decline their own with no more than read access,
 * and the permission response says nothing about who opened this one — so withholding the
 * control from the one person entitled to it is the worse of the two mistakes.
 */
export function bitbucketViewerPermissions(input: {
  readonly canWrite: boolean;
}): PullRequestViewerPermissions {
  return {
    actions: CAPABILITIES.actions.filter((action) => action === "close" || input.canWrite),
    comment: true,
    resolve: true,
    verdicts: CAPABILITIES.review.verdicts,
    requestReviewers: true,
  };
}

function bitbucketProviderFailure(
  error: BitbucketPullRequestApi.BitbucketPullRequestApiError,
): PullRequestProviderFailure {
  if (error._tag === "BitbucketAuthenticationError") {
    return { reason: error.credentialed && error.status === 403 ? "forbidden" : "unauthenticated" };
  }
  if (error._tag === "SettingsSecretUnresolvedError") {
    return { reason: "unauthenticated" };
  }
  if (error._tag === "SourceControlRateLimitPausedError") {
    return {
      reason: "rate-limited",
      retryAt: error.retryAt,
      ...(error.resource === undefined ? {} : { rateLimitResource: error.resource }),
    };
  }
  if (
    (error._tag === "BitbucketResponseError" || error._tag === "BitbucketResponseBodyReadError") &&
    error.status === 429
  ) {
    return {
      reason: "rate-limited",
      ...(error.retryAt === undefined ? {} : { retryAt: error.retryAt }),
    };
  }
  if (
    (error._tag === "BitbucketResponseError" || error._tag === "BitbucketResponseBodyReadError") &&
    error.status === 404
  ) {
    return { reason: "not-found" };
  }
  return { reason: "failed" };
}

function toChangeRequest(pullRequest: BitbucketPullRequest): ProviderChangeRequest {
  return {
    number: pullRequest.number,
    title: pullRequest.title,
    url: pullRequest.url,
    author: pullRequest.author,
    headBranch: pullRequest.headBranch,
    ...(pullRequest.headSha ? { headSha: pullRequest.headSha } : {}),
    ...(pullRequest.headRepositoryNameWithOwner
      ? { headRepositoryNameWithOwner: pullRequest.headRepositoryNameWithOwner }
      : {}),
    baseBranch: pullRequest.baseBranch,
    state: pullRequest.state,
    isDraft: pullRequest.isDraft,
    mergeability: pullRequest.mergeability,
    additions: 0,
    deletions: 0,
    createdAt: pullRequest.createdAt,
    updatedAt: pullRequest.updatedAt,
    reviewRequestLogins: pullRequest.reviewRequestLogins,
    labels: [],
  };
}

/** The write's reply has no `closed_on`, line counts, or conflict state, so those stay absent. */
function toActionSummary(pullRequest: BitbucketPullRequest): ProviderChangeRequestSummary {
  return {
    number: pullRequest.number,
    title: pullRequest.title,
    url: pullRequest.url,
    author: pullRequest.author,
    headBranch: pullRequest.headBranch,
    baseBranch: pullRequest.baseBranch,
    state: pullRequest.state,
    isDraft: pullRequest.isDraft,
    updatedAt: pullRequest.updatedAt,
    ...(pullRequest.headSha ? { headSha: pullRequest.headSha } : {}),
  };
}

export const make = Effect.gen(function* () {
  const api = yield* BitbucketPullRequestApi.BitbucketPullRequestApi;
  const servesHost = yield* BitbucketApi.BitbucketServesHost.pipe(Effect.orDie);

  const fail =
    (operation: string) => (error: BitbucketPullRequestApi.BitbucketPullRequestApiError) =>
      new PullRequestProviderError({
        provider: SourceControlProviderKind.make("bitbucket"),
        operation,
        ...bitbucketProviderFailure(error),
        detail: error._tag === "SettingsSecretUnresolvedError" ? error.message : error.detail,
        cause: error,
      });

  const recoverRead = <A>(
    read: Effect.Effect<A, BitbucketPullRequestApi.BitbucketPullRequestApiError>,
    fallback: A,
  ) => {
    const recover = () => Effect.succeed(fallback);
    return Effect.catchTags(read, {
      BitbucketAuthenticationError: (error) =>
        error.status === 429 ? Effect.fail(error) : recover(),
      BitbucketResponseError: (error) => (error.status === 429 ? Effect.fail(error) : recover()),
      BitbucketUntrustedUrlError: recover,
      BitbucketRepositoryLocatorError: recover,
      BitbucketRequestError: recover,
      BitbucketResponseBodyReadError: (error) =>
        error.status === 429 ? Effect.fail(error) : recover(),
      BitbucketResponseDecodeError: recover,
      BitbucketRepositoryVcsResolveError: recover,
      BitbucketRepositoryRemotesListError: recover,
      BitbucketRepositoryRemoteNotFoundError: recover,
      BitbucketPullRequestBodyReadError: recover,
      BitbucketCheckoutError: recover,
      BitbucketPullRequestReadError: recover,
      BitbucketViewerUnavailableError: recover,
      BitbucketRepositoryUnsupportedError: recover,
      BitbucketDiffCommitError: recover,
    });
  };

  // Bitbucket redirects both reads to a URL naming the source and destination commits, so an
  // answer holds until either moves. That makes it no copy of the pull request to forget: the
  // service forgets provider reads before each detail read, which would empty these every time.
  const commitPairCache = <A>(
    read: (
      target: PullRequestTarget,
    ) => Effect.Effect<A, BitbucketPullRequestApi.BitbucketPullRequestApiError>,
  ) =>
    Cache.makeWith((pair: CommitPair) => read(pair), {
      capacity: COMMIT_READ_CAPACITY,
      timeToLive: (exit) => (Exit.isSuccess(exit) ? COMMIT_READ_TTL : Duration.zero),
    });
  const diffStats = yield* commitPairCache(api.getDiffStat);
  const conflicts = yield* commitPairCache(api.getMergeability);

  const mergeQueues = yield* Cache.makeWith(
    (branch: { readonly repository: string; readonly branch: string }) =>
      api.getMergeQueue(branch).pipe(
        // Credentials or a workspace without merge queues keep answering this way, so it is kept too.
        Effect.catchIf(
          (error) => "status" in error && (error.status === 403 || error.status === 404),
          () => Effect.succeed(null),
        ),
      ),
    {
      capacity: MERGE_QUEUE_READ_CAPACITY,
      timeToLive: (exit) => (Exit.isSuccess(exit) ? MERGE_QUEUE_READ_TTL : Duration.zero),
    },
  );

  const baseMergeQueue = (target: PullRequestTarget, pullRequest: BitbucketPullRequest) =>
    recoverRead(
      Cache.get(mergeQueues, { repository: target.repository, branch: pullRequest.baseBranch }),
      null,
    );

  const requiresMergeQueue = (target: PullRequestTarget, pullRequest: BitbucketPullRequest) =>
    pullRequest.state === "open"
      ? baseMergeQueue(target, pullRequest).pipe(Effect.map((queue) => queue?.required ?? false))
      : Effect.succeed(false);

  const mergeQueueState = Effect.fn("BitbucketPullRequestProvider.mergeQueueState")(function* (
    target: PullRequestTarget,
    pullRequest: BitbucketPullRequest,
  ) {
    if (pullRequest.state !== "open" || !pullRequest.queued) return { autoMergeEnabled: false };
    const queue = yield* baseMergeQueue(target, pullRequest);
    const mergeQueue =
      queue === null
        ? UNPLACED_QUEUE_ENTRY
        : yield* recoverRead(
            api.getMergeQueueEntry({ ...target, queueId: queue.id }),
            UNPLACED_QUEUE_ENTRY,
          );
    return { autoMergeEnabled: true, mergeQueue };
  });

  const permissions = yield* Cache.makeWith(
    (repository: string) => api.getRepositoryPermission({ repository }),
    {
      capacity: COMMIT_READ_CAPACITY,
      timeToLive: (exit) => (Exit.isSuccess(exit) ? SWEEP_PERMISSION_TTL : Duration.zero),
    },
  );
  // Someone who opens a pull request gets the host's answer; only sweeps share one.
  const readPermission = (repository: string) =>
    Effect.flatMap(SourceControlRateLimit.BackgroundSweep, (sweep) =>
      sweep === null
        ? api.getRepositoryPermission({ repository })
        : Cache.get(permissions, repository),
    );

  type Remarks = readonly [
    Effect.Success<ReturnType<typeof api.listComments>>,
    Effect.Success<ReturnType<typeof api.listCommits>>,
  ];
  type Checks = Effect.Success<ReturnType<typeof api.listChecks>>;
  /** What sweeps last read of a pull request, which holds until its update time moves. */
  interface Held {
    pullRequest: BitbucketPullRequest;
    readAtMs: number;
    checks?: { readonly value: Checks; readonly readAtMs: number };
    remarks?: Remarks;
    diffStat?: { readonly headSha: string; readonly value: BitbucketDiffStat };
    mergeability?: {
      readonly headSha: string;
      readonly baseSha: string;
      readonly readAtMs: number;
      readonly value: PullRequestMergeability;
    };
  }
  const heldBySweeps = new Map<string, Held>();
  const heldKey = (target: PullRequestTarget) => `${target.repository}#${target.number}`;
  /** Sweeps' reads in flight. A fresh read or a write removes one, whose answer may predate it. */
  const sweepReads = new Map<string, object>();
  /** When checks were last rerun from here. */
  const rerunAtMs = new Map<string, number>();
  /** For writes from here, so the next sweep shows them before the shared list does. */
  const forgetHeld = (target: PullRequestTarget) =>
    Effect.ensuring(
      Effect.sync(() => {
        sweepReads.delete(heldKey(target));
        heldBySweeps.delete(heldKey(target));
      }),
    );
  const noteRerun = (target: PullRequestTarget) =>
    Effect.ensuring(
      Effect.map(Clock.currentTimeMillis, (now) => {
        rerunAtMs.set(heldKey(target), now);
        delete heldBySweeps.get(heldKey(target))?.checks;
      }),
    );

  const stillHeld = Effect.fn("BitbucketPullRequestProvider.stillHeld")(function* (
    target: PullRequestTarget,
    sweep: "routine" | "awaited",
  ) {
    const held = heldBySweeps.get(heldKey(target));
    if (held === undefined) return null;
    const { pullRequest, readAtMs } = held;
    const ageMs = (yield* Clock.currentTimeMillis) - readAtMs;
    if (ageMs >= (pullRequest.queued ? SWEEP_QUEUED_HOLD_MS[sweep] : SWEEP_HOLD_MS)) return null;
    const { unmoved, baseSha } = yield* api.pullRequestUnmoved({
      ...target,
      authorId: pullRequest.authorId,
      baseBranch: pullRequest.baseBranch,
      baseSha: pullRequest.baseSha,
      updatedAtMs: Date.parse(pullRequest.updatedAt),
      readAtMs,
    });
    if (!unmoved) return null;
    if (pullRequest.state !== "open") return held;
    if (baseSha === null) return ageMs < SWEEP_UNKNOWN_BASE_HOLD_MS[sweep] ? held : null;
    held.pullRequest = { ...pullRequest, baseSha };
    return held;
  });
  const holdForSweeps = Effect.fn("BitbucketPullRequestProvider.holdForSweeps")(function* (
    target: PullRequestTarget,
    sweep: "routine" | "awaited",
  ) {
    const still = yield* stillHeld(target, sweep);
    if (still !== null) return still;
    const key = heldKey(target);
    const readAtMs = yield* Clock.currentTimeMillis;
    const reading = {};
    sweepReads.set(key, reading);
    const pullRequest = yield* api.getPullRequest(target);
    const superseded = sweepReads.get(key) !== reading;
    if (!superseded) sweepReads.delete(key);
    const previous = heldBySweeps.get(key);
    const held: Held = {
      ...(previous?.pullRequest.updatedAt === pullRequest.updatedAt ? previous : {}),
      ...(previous?.diffStat === undefined ? {} : { diffStat: previous.diffStat }),
      ...(previous?.mergeability === undefined ? {} : { mergeability: previous.mergeability }),
      pullRequest,
      readAtMs,
    };
    if (superseded) return held;
    heldBySweeps.delete(key);
    if (heldBySweeps.size >= SWEEP_HOLD_CAPACITY) {
      for (const oldest of heldBySweeps.keys()) {
        heldBySweeps.delete(oldest);
        break;
      }
    }
    heldBySweeps.set(key, held);
    return held;
  });
  /** Null outside a sweep, whose reads go to the host. */
  const sweepHold = (target: PullRequestTarget) =>
    Effect.flatMap(SourceControlRateLimit.BackgroundSweep, (sweep) =>
      sweep === null ? Effect.succeed(null) : holdForSweeps(target, sweep),
    );
  /** A read from the host also corrects what sweeps hold, which the shared list may not do yet. */
  const readPullRequest = Effect.fn("BitbucketPullRequestProvider.readPullRequest")(function* (
    target: PullRequestTarget,
    held: Held | null,
  ) {
    if (held !== null) return held.pullRequest;
    const readAtMs = yield* Clock.currentTimeMillis;
    const pullRequest = yield* api.getPullRequest(target);
    sweepReads.delete(heldKey(target));
    const swept = heldBySweeps.get(heldKey(target));
    if (swept === undefined) return pullRequest;
    if (swept.pullRequest.updatedAt !== pullRequest.updatedAt) {
      heldBySweeps.delete(heldKey(target));
    } else if (swept.readAtMs <= readAtMs) {
      swept.pullRequest = pullRequest;
      swept.readAtMs = readAtMs;
    }
    return pullRequest;
  });

  const readDiffStat = Effect.fn("BitbucketPullRequestProvider.readDiffStat")(function* (
    target: PullRequestTarget,
    { headSha, baseSha }: BitbucketPullRequest,
    held: Held | null,
  ) {
    if (headSha === null || baseSha === null) return yield* api.getDiffStat(target);
    // Counted from the merge base, so only a push to the pull request itself changes it.
    if (held?.diffStat?.headSha === headSha) return held.diffStat.value;
    const value = yield* Cache.get(diffStats, { ...target, headSha, baseSha });
    if (held !== null) held.diffStat = { headSha, value };
    return value;
  });

  const readMergeability = Effect.fn("BitbucketPullRequestProvider.readMergeability")(function* (
    target: PullRequestTarget,
    { headSha, baseSha, state }: BitbucketPullRequest,
    held: Held | null,
  ) {
    if (headSha === null || baseSha === null) return yield* api.getMergeability(target);
    const sweep = yield* SourceControlRateLimit.BackgroundSweep;
    const now = yield* Clock.currentTimeMillis;
    const last = held?.mergeability;
    if (
      last?.headSha === headSha &&
      (last.baseSha === baseSha ||
        state !== "open" ||
        now - last.readAtMs < SWEEP_CONFLICTS_HOLD_MS[sweep ?? "awaited"])
    ) {
      return last.value;
    }
    const value = yield* Cache.get(conflicts, { ...target, headSha, baseSha });
    if (held !== null) held.mergeability = { headSha, baseSha, readAtMs: now, value };
    return value;
  });

  /**
   * A check can start a while after the push that moved the update time, without moving it again. So
   * checks are read again about 1, 2, 4 and 8 minutes after an update or a rerun from here. A watch
   * also looks for reruns of failed ones, or it would take a second failure for the first.
   */
  const checksHoldMs = (
    target: PullRequestTarget,
    pullRequest: BitbucketPullRequest,
    checks: NonNullable<Held["checks"]>,
    sweep: "routine" | "awaited" | null,
  ) => {
    if (pullRequest.state !== "open") return SWEEP_HOLD_MS;
    const sinceMs = (atMs: number) => Math.max(SWEEP_CHECKS_MIN_HOLD_MS, checks.readAtMs - atMs);
    const sinceRerunMs = sinceMs(rerunAtMs.get(heldKey(target)) ?? 0);
    if (sinceRerunMs < SWEEP_LATE_CHECKS_WINDOW_MS) return sinceRerunMs;
    if (checks.value.some((check) => check.status === "pending")) {
      return SWEEP_PENDING_CHECKS_HOLD_MS;
    }
    const sinceUpdateMs = sinceMs(Date.parse(pullRequest.updatedAt));
    if (sinceUpdateMs < SWEEP_LATE_CHECKS_WINDOW_MS) return sinceUpdateMs;
    if (checks.value.length === 0) return SWEEP_NO_CHECKS_HOLD_MS;
    const failed = checks.value.some(
      ({ status }) => status === "failure" || status === "cancelled",
    );
    return failed && sweep === "awaited" ? SWEEP_PENDING_CHECKS_HOLD_MS : SWEEP_HOLD_MS;
  };
  const listChecks = Effect.fn("BitbucketPullRequestProvider.listChecks")(function* (
    target: PullRequestTarget,
    held: Held | null,
  ) {
    const now = yield* Clock.currentTimeMillis;
    const sweep = yield* SourceControlRateLimit.BackgroundSweep;
    if (
      held?.checks !== undefined &&
      now - held.checks.readAtMs < checksHoldMs(target, held.pullRequest, held.checks, sweep)
    ) {
      return held.checks.value;
    }
    const value = yield* api.listChecks(target);
    const swept = held ?? heldBySweeps.get(heldKey(target));
    if (swept !== undefined && (swept.checks?.readAtMs ?? 0) <= now) {
      swept.checks = { value, readAtMs: now };
    }
    return value;
  });

  const pullRequestWithReads = Effect.fn("BitbucketPullRequestProvider.pullRequestWithReads")(
    function* (target: PullRequestTarget) {
      const held = yield* sweepHold(target);
      const withoutChecks = Effect.gen(function* () {
        const pullRequest = yield* readPullRequest(target, held);
        const [diffStat, mergeability, queueState] = yield* Effect.all(
          [
            readDiffStat(target, pullRequest, held),
            recoverRead(readMergeability(target, pullRequest, held), "unknown" as const),
            mergeQueueState(target, pullRequest),
          ],
          { concurrency: 3 },
        );
        return { pullRequest, diffStat, mergeability, queueState };
      });
      // Null keeps the last known checks state; an empty list would claim no checks exist.
      const [reads, checks] = yield* Effect.all(
        [withoutChecks, recoverRead(listChecks(target, held), null)],
        { concurrency: 2 },
      );
      return { ...reads, checks };
    },
  );

  const provider: PullRequestProviderApi = {
    kind: SourceControlProviderKind.make("bitbucket"),
    capabilities: CAPABILITIES,
    servesHost,
    unavailableRequirement: UNAVAILABLE_REQUIREMENT,
    readsPublicHostWithoutCheckout: true,
    sweepsShareReads: true,

    getRoutingIdentity: () =>
      api
        .withVerifiedCredential(({ credentialFingerprint: _, ...identity }) =>
          Effect.succeed(identity),
        )
        .pipe(Effect.mapError(fail("routeIdentity"))),

    withVerifiedCredential: (_input, use) =>
      api
        .withVerifiedCredential((identity) => use(identity).pipe(Effect.result))
        .pipe(Effect.mapError(fail("routeIdentity")), Effect.flatMap(Effect.fromResult)),

    getViewer: () => api.getViewer().pipe(Effect.mapError(fail("getViewer"))),

    listChangeRequests: (input) =>
      api
        .listPullRequests({
          repository: input.repository,
          state: input.state,
          limit: input.limit,
          query: input.query,
          cursor: input.cursor,
          author:
            input.filters?.author === undefined
              ? undefined
              : resolvePullRequestAuthorFilter(input.filters.author, input.viewer),
          draft: input.filters?.draft === undefined ? undefined : input.filters.draft === "only",
        })
        .pipe(
          Effect.mapError(fail("listChangeRequests")),
          Effect.map((batch) => ({
            items: batch.items.map(toChangeRequest),
            truncated: batch.truncated,
            continues: true,
          })),
        ),

    // A moved pull request is read here, since null would leave its watch to a slow reread. Its
    // checks are too, since one that starts late moves nothing else.
    getChangeRequestWatchFingerprint: (input) =>
      sweepHold(input).pipe(
        Effect.flatMap((held) => {
          if (held === null) return Effect.succeed(null);
          // Failing here would leave a watch without its fingerprint, and so late for comments too.
          const readChecks = recoverRead(listChecks(input, held), held.checks?.value ?? null);
          return Effect.map(readChecks, (checks) => {
            const { updatedAt, headSha, baseSha, queued } = held.pullRequest;
            const statuses = checks?.map(({ name, status }) => [name, status]);
            return {
              status: JSON.stringify([updatedAt, headSha, baseSha, queued, statuses]),
              remarks: updatedAt,
            };
          });
        }),
        BitbucketApi.asOneSweepRead,
        Effect.mapError(fail("getChangeRequestWatchFingerprint")),
      ),

    getChangeRequestChecks: (input) =>
      sweepHold(input).pipe(
        Effect.flatMap((held) =>
          Effect.all([readPullRequest(input, held), listChecks(input, held)], { concurrency: 2 }),
        ),
        BitbucketApi.asOneSweepRead,
        Effect.map(([pullRequest, checks]) => ({ state: pullRequest.state, checks })),
        Effect.mapError(fail("getChangeRequestChecks")),
      ),

    getCheckLogs: (input) => api.readCheckLogs(input).pipe(Effect.mapError(fail("getCheckLogs"))),

    rerunChecks: (input) =>
      api.rerunChecks(input).pipe(noteRerun(input), Effect.mapError(fail("rerunChecks"))),

    getChangeRequestPreview: (input) =>
      readPullRequest({ repository: input.repository, number: input.number }, null).pipe(
        Effect.mapError(fail("getChangeRequestPreview")),
        Effect.map((pullRequest) => ({
          number: pullRequest.number,
          title: pullRequest.title,
          url: pullRequest.url,
          author: pullRequest.author,
          state: pullRequest.state,
          isDraft: pullRequest.isDraft,
          createdAt: pullRequest.createdAt,
          mergeQueued: pullRequest.queued,
        })),
      ),

    getChangeRequest: (input) => {
      const target = { repository: input.repository, number: input.number };
      return Effect.all(
        [
          pullRequestWithReads(target).pipe(
            Effect.flatMap((reads) =>
              requiresMergeQueue(target, reads.pullRequest).pipe(
                Effect.map((mergeQueueRequired) => ({ ...reads, mergeQueueRequired })),
              ),
            ),
          ),
          recoverRead(readPermission(target.repository), true),
        ],
        { concurrency: 2 },
      ).pipe(
        BitbucketApi.asOneSweepRead,
        Effect.mapError(fail("getChangeRequest")),
        Effect.map(
          ([
            { pullRequest, diffStat, mergeability, queueState, checks, mergeQueueRequired },
            canWrite,
          ]): ProviderChangeRequestDetail => ({
            ...toChangeRequest(pullRequest),
            ...queueState,
            mergeQueueRequired,
            mergeability,
            additions: diffStat.additions,
            deletions: diffStat.deletions,
            changedFiles: diffStat.changedFiles,
            body: pullRequest.body,
            mergedAt: pullRequest.state === "merged" ? pullRequest.closedAt : null,
            closedAt: pullRequest.state === "closed" ? pullRequest.closedAt : null,
            reviewers: pullRequest.reviewers,
            reviews: pullRequest.reviews,
            baseSha: pullRequest.baseSha,
            checks: checks ?? [],
            ...(checks === null
              ? {}
              : { checksState: rollupCheckStatuses(checks.map((check) => check.status)) }),
            // Bitbucket exposes no strategy permissions; unsupported strategies fail at merge.
            // Merge queues take no fast-forward strategy, which is what a rebase merge is here.
            mergeCapabilities: { merge: true, squash: true, rebase: !mergeQueueRequired },
            viewerPermissions: bitbucketViewerPermissions({ canWrite }),
          }),
        ),
      );
    },

    getChangeRequestSummary: (input) => {
      const target = { repository: input.repository, number: input.number };
      // Statuses stay: sync's snapshot feeds the checks badge and a new watch's pending state.
      return pullRequestWithReads(target).pipe(
        BitbucketApi.asOneSweepRead,
        Effect.mapError(fail("getChangeRequestSummary")),
        Effect.map(
          ({
            pullRequest,
            diffStat,
            mergeability,
            queueState,
            checks,
          }): ProviderChangeRequestSummary => ({
            ...toActionSummary(pullRequest),
            ...queueState,
            mergedAt: pullRequest.state === "merged" ? pullRequest.closedAt : null,
            closedAt: pullRequest.state === "closed" ? pullRequest.closedAt : null,
            additions: diffStat.additions,
            deletions: diffStat.deletions,
            changedFiles: diffStat.changedFiles,
            mergeability,
            ...(checks === null
              ? {}
              : { checksState: rollupCheckStatuses(checks.map((check) => check.status)) }),
          }),
        ),
      );
    },

    getChangeRequestActivity: (input) => {
      const target = { repository: input.repository, number: input.number };
      const remarks = Effect.all(
        [
          recoverRead(api.listComments(target), { comments: [], threads: [], truncated: true }),
          recoverRead(api.listCommits(target), []),
        ],
        { concurrency: 2 },
      );
      const heldRemarks = Effect.fnUntraced(function* (held: Held) {
        if (held.remarks !== undefined) return held.remarks;
        const read: Remarks = yield* remarks;
        // Truncated comments or no commits can stand in for a failed read.
        if (!read[0].truncated && read[1].length > 0) held.remarks = read;
        return read;
      });
      return Effect.flatMap(sweepHold(target), (held) =>
        held === null
          ? Effect.all([readPullRequest(target, null), remarks], { concurrency: 2 })
          : Effect.map(heldRemarks(held), (read) => [held.pullRequest, read] as const),
      ).pipe(
        Effect.map(
          ([pullRequest, [comments, commits]]) => [pullRequest, comments, commits] as const,
        ),
        BitbucketApi.asOneSweepRead,
        Effect.mapError(fail("getChangeRequestActivity")),
        Effect.map(([pullRequest, comments, commits]): ProviderChangeRequestActivity => ({
          comments: [...comments.comments, ...pullRequest.reviews].toSorted((left, right) =>
            left.createdAt.localeCompare(right.createdAt),
          ),
          commentCount: comments.comments.length + pullRequest.reviews.length,
          commentsTruncated: comments.truncated,
          reviewThreads: comments.threads,
          commits,
        })),
      );
    },

    getViewerPermissions: (input) =>
      api.getRepositoryPermission({ repository: input.repository }).pipe(
        Effect.mapError(fail("getViewerPermissions")),
        Effect.map((canWrite) => bitbucketViewerPermissions({ canWrite })),
      ),

    // `/diff` returns the whole patch without pagination.
    getDiff: (input) =>
      api
        .getPullRequestDiff({
          repository: input.repository,
          number: input.number,
          ...(input.commit === undefined ? {} : { commit: input.commit }),
        })
        .pipe(
          Effect.mapError(fail("getDiff")),
          Effect.map((diff) => ({ ...diff, nextCursor: null })),
        ),

    getFileRevisions: (input) =>
      api
        .getFileRevisions({
          repository: input.repository,
          number: input.number,
          paths: input.paths,
        })
        .pipe(Effect.mapError(fail("getFileRevisions"))),

    // Bitbucket supports user reviewers only.
    listReviewerCandidates: (input) =>
      api
        .listReviewerCandidates({
          repository: input.repository,
          number: input.number,
          query: input.query,
        })
        .pipe(Effect.mapError(fail("listReviewerCandidates"))),

    setReviewerRequest: (input) =>
      api
        .setReviewerRequest({
          repository: input.repository,
          number: input.number,
          reviewers: input.reviewers,
          requested: input.requested,
        })
        .pipe(forgetHeld(input), Effect.mapError(fail("setReviewerRequest"))),

    runAction: (input) =>
      api
        .runAction({
          repository: input.repository,
          number: input.number,
          action: input.action,
          ...(input.mergeMethod === undefined ? {} : { mergeMethod: input.mergeMethod }),
        })
        .pipe(
          forgetHeld(input),
          Effect.flatMap((pullRequest) => {
            if (!pullRequest) return Effect.void;
            const target = { repository: input.repository, number: input.number };
            return mergeQueueState(target, pullRequest).pipe(
              Effect.map((queueState) => ({ ...toActionSummary(pullRequest), ...queueState })),
              // The action went through, so a rate-limited follow-up read must not fail it.
              Effect.orElseSucceed(() => undefined),
            );
          }),
          Effect.mapError(fail("runAction")),
        ),

    updateChangeRequest: (input) =>
      api
        .updateChangeRequest({
          repository: input.repository,
          number: input.number,
          title: input.title,
          body: input.body,
        })
        .pipe(forgetHeld(input), Effect.mapError(fail("updateChangeRequest"))),

    comment: (input) =>
      api
        .comment({ repository: input.repository, number: input.number, body: input.body })
        .pipe(forgetHeld(input), Effect.mapError(fail("comment"))),

    updateComment: (input) =>
      api
        .updateComment({
          repository: input.repository,
          number: input.number,
          commentId: input.commentId,
          body: input.body,
        })
        .pipe(forgetHeld(input), Effect.mapError(fail("updateComment"))),

    submitReview: (input) =>
      api
        .submitReview({
          repository: input.repository,
          number: input.number,
          verdict: input.verdict,
          body: input.body,
          comments: input.comments,
        })
        .pipe(forgetHeld(input), Effect.mapError(fail("submitReview"))),

    replyToThread: (input) =>
      api
        .replyToComment({
          repository: input.repository,
          number: input.number,
          commentId: input.threadId,
          body: input.body,
        })
        .pipe(forgetHeld(input), Effect.mapError(fail("replyToThread"))),

    setReaction: () =>
      Effect.fail(
        new PullRequestProviderError({
          provider: SourceControlProviderKind.make("bitbucket"),
          operation: "setReaction",
          reason: "failed",
          detail: "Bitbucket does not support reactions.",
        }),
      ),

    setThreadResolution: (input) =>
      api
        .setCommentResolution({
          repository: input.repository,
          number: input.number,
          commentId: input.threadId,
          resolved: input.resolved,
        })
        .pipe(forgetHeld(input), Effect.mapError(fail("setThreadResolution"))),
  };

  return provider;
});
