/**
 * Fork-owned: the bulk reads the background Jira sync needs, kept apart from upstream's driver so
 * `JiraIssueTracker.ts` only delegates to them.
 */
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type {
  IssueTrackerError,
  TrackerIssueSnapshot,
  TrackerPriority,
} from "@t3tools/source-control-core/server/IssueTracker";

import type { JiraApi } from "./JiraApi.ts";

export const RANK_FIELD_TYPE = "com.pyxis.greenhopper.jira:gh-lexo-rank";

export const JiraFields = Schema.Array(
  Schema.Struct({
    id: Schema.String,
    name: Schema.optional(Schema.NullOr(Schema.String)),
    schema: Schema.optional(
      Schema.NullOr(Schema.Struct({ custom: Schema.optional(Schema.NullOr(Schema.String)) })),
    ),
  }),
);

/** The LexoRank field boards sort by: the one named Rank, else the first of its type. */
export function pickRankFieldId(fields: typeof JiraFields.Type): string | null {
  const rankFields = fields.filter((field) => field.schema?.custom === RANK_FIELD_TYPE);
  return (rankFields.find((field) => field.name === "Rank") ?? rankFields[0])?.id ?? null;
}

const IssueFields = Schema.Struct({
  summary: Schema.optional(Schema.NullOr(Schema.String)),
  status: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        name: Schema.String,
        statusCategory: Schema.optional(Schema.NullOr(Schema.Struct({ key: Schema.String }))),
      }),
    ),
  ),
  priority: Schema.optional(
    Schema.NullOr(Schema.Struct({ id: Schema.String, name: Schema.String })),
  ),
});
const BulkIssue = Schema.Struct({
  key: Schema.String,
  fields: Schema.Record(Schema.String, Schema.Unknown),
});
const decodeBulkIssue = Schema.decodeUnknownOption(BulkIssue);
const decodeIssueFields = Schema.decodeUnknownOption(IssueFields);

const ISSUE_KEY = /^[A-Z][A-Z0-9_]*-[1-9]\d*$/u;

function toSnapshot(
  origin: string,
  issue: typeof BulkIssue.Type,
  rankFieldId: string | null,
): TrackerIssueSnapshot | null {
  const decoded = decodeIssueFields(issue.fields);
  if (Option.isNone(decoded)) return null;
  const { summary, status, priority } = decoded.value;
  const key = issue.key.toUpperCase();
  const category = status?.statusCategory?.key;
  const rank = rankFieldId === null ? undefined : issue.fields[rankFieldId];
  const priorityId = priority?.id.trim() ?? "";
  const priorityName = priority?.name.trim() ?? "";
  return {
    key,
    url: `${origin}/browse/${key}`,
    title: summary ?? "",
    statusName: status?.name ?? "",
    statusCategory: category === "indeterminate" || category === "done" ? category : "new",
    priority:
      priorityId !== "" && priorityName !== "" ? { id: priorityId, name: priorityName } : null,
    ...(rankFieldId === null
      ? {}
      : { rank: typeof rank === "string" && rank !== "" ? rank : null }),
  };
}

interface Snapshots {
  readonly found: ReadonlyArray<TrackerIssueSnapshot>;
  readonly missing: ReadonlyArray<{
    readonly key: string;
    readonly reason: "not_found" | "forbidden";
  }>;
}

/**
 * Jira answers 404 both for a missing issue and one the account may not see; 401 and 403 are
 * refusals. Any other error, or one without a status, is transient: the key is neither found nor missing.
 */
const reasonOf = (status: number | null) =>
  status === 404
    ? ("not_found" as const)
    : status === 401 || status === 403
      ? ("forbidden" as const)
      : null;

export const readIssueSnapshots = Effect.fn("jiraSnapshots.readIssueSnapshots")(function* (
  jira: JiraApi["Service"],
  requested: ReadonlyArray<string>,
): Effect.fn.Return<Snapshots, IssueTrackerError> {
  const keys = [...new Set(requested.map((key) => key.trim().toUpperCase()))];
  const valid = keys.filter((key) => ISSUE_KEY.test(key));
  const malformed = keys
    .filter((key) => !ISSUE_KEY.test(key))
    .map((key) => ({ key, reason: "not_found" as const }));
  if (valid.length === 0) return { found: [], missing: malformed };
  const [origin, rankFieldId] = yield* Effect.all([
    jira.origin,
    // A site that refuses the field list still has status and priority to read.
    jira.rankFieldId.pipe(Effect.orElseSucceed(() => null)),
  ]);
  const response = yield* jira.bulkFetch(valid, [
    "summary",
    "status",
    "priority",
    ...(rankFieldId === null ? [] : [rankFieldId]),
  ]);
  const byKey = new Map<string, TrackerIssueSnapshot>();
  for (const raw of response.issues) {
    const issue = decodeBulkIssue(raw);
    if (Option.isNone(issue)) continue;
    const snapshot = toSnapshot(origin, issue.value, rankFieldId);
    if (snapshot !== null) byKey.set(snapshot.key, snapshot);
  }
  const errors = new Map(
    response.issueErrors.map((error) => [error.key.toUpperCase(), error.status] as const),
  );
  const found: TrackerIssueSnapshot[] = [];
  const missing: Array<{ key: string; reason: "not_found" | "forbidden" }> = [...malformed];
  for (const key of valid) {
    const snapshot = byKey.get(key);
    if (snapshot !== undefined) {
      found.push(snapshot);
      continue;
    }
    const status = errors.get(key);
    const reason = status === undefined ? "not_found" : reasonOf(status);
    if (reason !== null) missing.push({ key, reason });
  }
  return { found, missing };
});

/** Jira's own order, which is highest first on every stock scheme. */
export const readPriorities = (
  jira: JiraApi["Service"],
): Effect.Effect<ReadonlyArray<TrackerPriority>, IssueTrackerError> =>
  jira.priorities.pipe(
    Effect.map((priorities) =>
      priorities.flatMap((priority) => {
        const id = priority.id.trim();
        const name = priority.name.trim();
        const iconUrl = priority.iconUrl?.trim() || null;
        return id === "" || name === "" ? [] : [{ id, name, iconUrl }];
      }),
    ),
  );
