import {
  branchTicketKeys,
  CommandId,
  type IssueTrackerAccountId,
  IssueTrackerKind,
  type OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
  type ProjectId,
  type ThreadId,
  type ThreadIssueLink,
} from "@t3tools/contracts";
import { makeDrainableWorker } from "@t3tools/shared/DrainableWorker";
import {
  type IssueTrackerApi,
  isStandaloneIssueTracker,
  type StandaloneIssueTrackerApi,
} from "@t3tools/source-control-core/server/IssueTracker";
import { asIssueTrackerAccount } from "@t3tools/source-control-core/server/IssueTrackerHost";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as IssuePriorityScale from "../issue/IssuePriorityScale.ts";
import * as IssueService from "../issue/IssueService.ts";
import * as JiraConnection from "../issue/JiraConnection.ts";
import * as IssueTrackerRegistry from "../issue/IssueTrackerRegistry.ts";
import * as IssueTrackerBindings from "../persistence/IssueTrackerBindings.ts";
import { forkParked } from "../serverActivation.ts";
import * as LegacyTicketImport from "./LegacyTicketImport.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ThreadIssueService from "./ThreadIssueService.ts";
import {
  hostnameOf,
  type ThreadIssueLinkSyncResult,
  syncThreadIssueLinks,
} from "./threadIssueSyncReducer.ts";

const SWEEP_INTERVAL = "2 minutes";
const JIRA = IssueTrackerKind.make("jira");
const JIRA_HOST = "atlassian.net";
const SCALE_MAX_AGE_MILLIS = 60 * 60 * 1000;
const SCALE_RETRY_BASE_MILLIS = 60 * 1000;
const SCALE_RETRY_CAP_MILLIS = 30 * 60 * 1000;

/** periodic: unsettled threads and unsynced links; full: every thread; requested: unsynced links only. */
type SweepScope = "periodic" | "full" | "requested";

interface LinkEntry {
  readonly threadId: ThreadId;
  readonly link: ThreadIssueLink;
}

type ThreadPayloadEvent = Extract<
  OrchestrationV2DomainEvent,
  { readonly payload: OrchestrationV2AppThread }
>;

// A Record, so a thread event added to the union fails to compile until it is listed here.
const THREAD_PAYLOAD_EVENT_TYPES: Record<ThreadPayloadEvent["type"], true> = {
  "thread.created": true,
  "thread.archived": true,
  "thread.unarchived": true,
  "thread.deleted": true,
  "thread.settled": true,
  "thread.unsettled": true,
  "thread.snoozed": true,
  "thread.unsnoozed": true,
  "thread.pinned": true,
  "thread.auto-settle-set": true,
  "thread.unpinned": true,
  "thread.pin-reordered": true,
  "thread.active-reordered": true,
  "thread.tags-updated": true,
  "thread.visited": true,
  "thread.marked-unread": true,
  "thread.metadata-updated": true,
  "thread.pull-request-synced": true,
  "thread.issue-synced": true,
  "thread.tool-overrides-updated": true,
  "thread.runtime-mode-updated": true,
  "thread.interaction-mode-updated": true,
  "thread.auto-compact-updated": true,
  "thread.model-selection-updated": true,
  "thread.provider-switched": true,
  "thread.guest-share-updated": true,
  "thread.ticket-links-updated": true,
  "thread.priority-updated": true,
};

const isThreadPayloadEvent = (event: OrchestrationV2DomainEvent): event is ThreadPayloadEvent =>
  Object.hasOwn(THREAD_PAYLOAD_EVENT_TYPES, event.type);

const isJira = (link: ThreadIssueLink) => link.tracker === JIRA;
const isUnsynced = (link: ThreadIssueLink) =>
  link.sync === undefined && link.syncError === undefined;
const isUnsettled = (thread: ProjectionStore.ProjectionThreadJiraIssueLinks) =>
  thread.settledOverride !== "settled" && thread.settledAt === null;

/** The result to dispatch for one link, or null when the reducer would change nothing. */
function changedResult(
  link: ThreadIssueLink,
  observedAt: string,
  result: ThreadIssueLinkSyncResult,
): ThreadIssueLinkSyncResult | null {
  const links = [link];
  return syncThreadIssueLinks(links, { key: link, observedAt, result }) === links ? null : result;
}

export class IssueLinkSyncReactor extends Context.Service<
  IssueLinkSyncReactor,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly drain: Effect.Effect<void>;
  }
>()("t3/orchestration-v2/IssueLinkSyncReactor") {}

/** @public */
export const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const registry = yield* IssueTrackerRegistry.IssueTrackerRegistry;
  const bindings = yield* IssueTrackerBindings.IssueTrackerBindingsRepository;
  const jira = yield* JiraConnection.JiraConnection;
  const priorityScale = yield* IssuePriorityScale.IssuePriorityScale;
  const random = yield* SecureRandom.SecureRandom;
  const issues = yield* IssueService.IssueService;
  const threadIssues = yield* ThreadIssueService.ThreadIssueService;
  const legacyImport = yield* LegacyTicketImport.LegacyTicketImport;

  const lastBranch = new Map<ThreadId, string | null>();
  const failedBranches = new Set<ThreadId>();
  let requestedSweepQueued = false;
  let periodicSweepQueued = false;
  // Requested sweeps wait for the first connected tick, whose full sweep covers earlier links.
  let wasConnected = false;
  // Set from a rate limit's retryAt; sweeps before it make no request.
  let pausedUntilMs = 0;
  // A failed scale read waits longer before each retry, up to the cap.
  let scaleFailures = 0;
  let scaleRetryAtMs = 0;

  const logSkipped =
    (message: string, fields: Record<string, unknown>) =>
    <E>(cause: Cause.Cause<E>): Effect.Effect<void, E> =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.failCause(cause)
        : Effect.logWarning(message, { ...fields, cause: Cause.pretty(cause) });

  const jiraTracker = Effect.map(registry.get(JIRA), (api: IssueTrackerApi | null) =>
    api !== null && isStandaloneIssueTracker(api) && api.getIssueSnapshots !== undefined
      ? api
      : null,
  );

  const syncAccount = Effect.fn("IssueLinkSyncReactor.syncAccount")(function* (
    api: StandaloneIssueTrackerApi,
    accountId: IssueTrackerAccountId | null,
    groups: ReadonlyMap<string, ReadonlyArray<LinkEntry>>,
  ) {
    // Taken before the request, so a concurrent later read wins the reducer's stale guard.
    const observedAt = DateTime.formatIso(yield* DateTime.now);
    const read = asIssueTrackerAccount(api, accountId).getIssueSnapshots!({
      cwd: "",
      host: JIRA_HOST,
      keys: [...groups.keys()],
    });
    const fetched = yield* Effect.result(read);
    if (fetched._tag === "Failure") {
      const error = fetched.failure;
      yield* Effect.logWarning("issue link sync read failed", {
        accountId,
        reason: error.reason,
      });
      if (error.reason === "rate-limited" && error.retryAt !== undefined) {
        pausedUntilMs = Math.max(pausedUntilMs, error.retryAt);
      }
      return;
    }
    const found = new Map(
      fetched.success.found.map((snapshot) => [snapshot.key.toUpperCase(), snapshot]),
    );
    const missing = new Map(
      fetched.success.missing.map((entry) => [entry.key.toUpperCase(), entry.reason]),
    );

    // One at a time: each command commits before the next, as the worker runs one sweep at a time.
    for (const [key, entries] of groups) {
      const snapshot = found.get(key);
      const reason = missing.get(key);
      for (const { threadId, link } of entries) {
        let result: ThreadIssueLinkSyncResult;
        if (snapshot !== undefined) {
          // A key names a different issue on another site; never copy one site's data onto it.
          const host = hostnameOf(link.url);
          if (host === null || hostnameOf(snapshot.url) !== host) continue;
          const { key: _key, url: _url, title, rank, ...sync } = snapshot;
          result = {
            type: "synced",
            title: title.trim() || link.title,
            // A read that could not tell the rank keeps the one already stored.
            sync: {
              ...sync,
              rank: rank === undefined ? (link.sync?.rank ?? null) : rank,
              syncedAt: observedAt,
            },
          };
        } else if (reason !== undefined) {
          result = { type: "unreachable", syncError: reason };
        } else {
          continue;
        }
        const next = changedResult(link, observedAt, result);
        if (next === null) continue;
        yield* engine
          .dispatch({
            type: "thread.issue-link.sync",
            commandId: CommandId.make(`server:issue-sync:${threadId}:${yield* random.uuidV4()}`),
            threadId,
            tracker: link.tracker,
            host: link.host,
            scope: link.scope,
            key: link.key,
            observedAt,
            result: next,
          })
          .pipe(
            Effect.asVoid,
            Effect.catchCause(logSkipped("issue link sync skipped", { threadId, key })),
          );
      }
    }
  });

  const sweep = Effect.fn("IssueLinkSyncReactor.sweep")(function* (requested: SweepScope) {
    let scope = requested;
    let connecting = false;
    if (scope === "requested") {
      if (!wasConnected) return;
    } else {
      const connected = yield* jira.isConnected;
      connecting = connected && !wasConnected;
      const disconnecting = !connected && wasConnected;
      wasConnected = connected;
      if (disconnecting) yield* priorityScale.refresh;
      if (!connected) return;
      if (connecting) scope = "full";
    }
    const now = yield* Clock.currentTimeMillis;
    if (now < pausedUntilMs) return;
    if (scope !== "requested") {
      const lastRead = yield* priorityScale.lastReadAtMillis;
      const stale = Option.isNone(lastRead) || now - lastRead.value >= SCALE_MAX_AGE_MILLIS;
      if (connecting || (stale && now >= scaleRetryAtMs)) {
        yield* priorityScale.refresh;
        const readAt = yield* priorityScale.lastReadAtMillis;
        if (Option.isSome(readAt) && readAt.value >= now) {
          scaleFailures = 0;
          scaleRetryAtMs = 0;
        } else {
          scaleFailures += 1;
          scaleRetryAtMs =
            now +
            Math.min(SCALE_RETRY_BASE_MILLIS * 2 ** (scaleFailures - 1), SCALE_RETRY_CAP_MILLIS);
        }
      }
    }
    const api = yield* jiraTracker;
    if (api === null) return;
    // The fork connects one Jira site; every account, bound ones included, is read against it.
    const site = yield* jira.site;
    if (Option.isNone(site)) return;

    const threads = yield* projections.getThreadsWithJiraIssueLinks();
    const selected: LinkEntry[] = [];
    let otherSite = 0;
    for (const thread of threads) {
      const everyLink = scope === "full" || (scope === "periodic" && isUnsettled(thread));
      for (const link of thread.issues) {
        if (!isJira(link)) continue;
        // A settled thread still gets the first snapshot of an issue linked to it.
        if (!everyLink && !isUnsynced(link)) continue;
        // The connected account cannot speak for an issue on another site, not even to say it is missing.
        if (hostnameOf(link.url) !== site.value.hostname) {
          otherSite += 1;
          continue;
        }
        selected.push({ threadId: thread.id, link });
      }
    }
    if (otherSite > 0) {
      yield* Effect.logInfo("issue link sync skipped links on another Jira site", {
        site: site.value.hostname,
        count: otherSite,
      });
    }
    if (selected.length === 0) return;

    const projectBindings = yield* bindings.list();
    const accountOf = (projectId: ProjectId): IssueTrackerAccountId | null => {
      const binding = projectBindings.get(projectId);
      return binding?.tracker === JIRA ? (binding.accountId ?? null) : null;
    };
    const byAccount = new Map<IssueTrackerAccountId | null, Map<string, LinkEntry[]>>();
    for (const entry of selected) {
      const accountId = accountOf(entry.link.projectId);
      const groups = byAccount.get(accountId) ?? new Map<string, LinkEntry[]>();
      byAccount.set(accountId, groups);
      const key = entry.link.key.toUpperCase();
      groups.set(key, [...(groups.get(key) ?? []), entry]);
    }
    for (const [accountId, groups] of byAccount) {
      if ((yield* Clock.currentTimeMillis) < pausedUntilMs) return;
      yield* syncAccount(api, accountId, groups);
    }
  });

  const worker = yield* makeDrainableWorker((scope: SweepScope) =>
    Effect.suspend(() => {
      if (scope === "requested") requestedSweepQueued = false;
      else periodicSweepQueued = false;
      return sweep(scope);
    }).pipe(Effect.catchCause(logSkipped("issue link sync sweep failed", {}))),
  );

  const enqueuePeriodic = Effect.suspend(() => {
    if (periodicSweepQueued) return Effect.void;
    periodicSweepQueued = true;
    return worker.enqueue("periodic");
  });

  const enqueueRequested = Effect.suspend(() => {
    if (requestedSweepQueued) return Effect.void;
    requestedSweepQueued = true;
    return worker.enqueue("requested");
  });

  const linkBranchIssue = Effect.fn("IssueLinkSyncReactor.linkBranchIssue")(function* (
    thread: OrchestrationV2AppThread,
    key: string,
  ) {
    const url = yield* jira.browseUrlForKey(thread.projectId, key);
    // Not connected, or the project's own binding covers this key's prefix.
    if (Option.isNone(url)) return;
    const resolved = yield* issues.resolveUrl(url.value, thread.projectId);
    const ref = {
      projectId: resolved.projectId,
      tracker: resolved.tracker,
      host: resolved.host,
      scope: resolved.scope,
      key: resolved.key,
    };
    const issue = resolved.issue ?? (yield* issues.linkMetadata(ref));
    yield* threadIssues.link({
      threadId: thread.id,
      ref,
      url: url.value,
      displayKey: issue.displayKey,
      title: issue.title,
      source: "agent",
    });
  });

  const detectBranchIssues = Effect.fn("IssueLinkSyncReactor.detectBranchIssues")(
    function* (eventType: ThreadPayloadEvent["type"], thread: OrchestrationV2AppThread) {
      const previous = lastBranch.get(thread.id);
      lastBranch.set(thread.id, thread.branch);
      const retry = failedBranches.delete(thread.id);
      // A thread first seen after a restart only records its branch, so branches that predate
      // this process (or a later Jira connect) gain no links; a thread that is new does detect.
      const branchChanged =
        previous === undefined ? eventType === "thread.created" : previous !== thread.branch;
      if (!branchChanged && !retry) return;
      if (thread.archivedAt !== null) return;
      const skipped = new Set([
        ...(thread.issues ?? []).filter(isJira).map((link) => link.key.toUpperCase()),
        ...(thread.dismissedBranchIssueKeys ?? []).map((key) => key.toUpperCase()),
      ]);
      for (const key of branchTicketKeys(thread.branch)) {
        if (skipped.has(key)) continue;
        const outcome = yield* Effect.result(linkBranchIssue(thread, key));
        if (outcome._tag === "Success") continue;
        const { failure } = outcome;
        // A key Jira does not know is final for this branch; any other failure retries on the thread's next event.
        if (failure._tag === "IssueOperationError" && failure.reason === "not-found") continue;
        failedBranches.add(thread.id);
        yield* Effect.logWarning("branch issue detection skipped", {
          threadId: thread.id,
          key,
          reason: failure._tag,
        });
      }
    },
    (effect, _eventType, thread) =>
      effect.pipe(
        Effect.catchCause((cause) => {
          if (Cause.hasInterruptsOnly(cause)) return Effect.failCause(cause);
          failedBranches.add(thread.id);
          return Effect.logWarning("branch issue detection skipped", { threadId: thread.id });
        }),
      ),
  );

  const onDomainEvent = (event: OrchestrationV2DomainEvent) => {
    if (event.type === "thread.deleted") {
      lastBranch.delete(event.threadId);
      failedBranches.delete(event.threadId);
      return Effect.void;
    }
    const requested =
      event.type === "thread.issue-synced" &&
      (event.payload.issues ?? []).some((link) => isJira(link) && isUnsynced(link))
        ? enqueueRequested
        : Effect.void;
    if (!isThreadPayloadEvent(event)) return requested;
    return requested.pipe(Effect.andThen(detectBranchIssues(event.type, event.payload)));
  };

  const start: IssueLinkSyncReactor["Service"]["start"] = Effect.fn("IssueLinkSyncReactor.start")(
    function* () {
      // The import may write the Jira credential, so it lands before the first sweep's connected check.
      yield* forkParked(
        legacyImport.run.pipe(
          // A defect in the import must not stop every later sweep.
          Effect.catchCause(logSkipped("legacy ticket import failed", {})),
          Effect.andThen(
            Effect.andThen(enqueuePeriodic, worker.drain).pipe(
              Effect.repeat(Schedule.spaced(SWEEP_INTERVAL)),
            ),
          ),
          Effect.asVoid,
        ),
      );
      yield* forkParked(
        Stream.runForEach(engine.streamDomainEvents, onDomainEvent).pipe(
          Effect.catchCause(logSkipped("issue link sync event stream failed", {})),
        ),
      );
    },
  );

  return { start, drain: worker.drain } satisfies IssueLinkSyncReactor["Service"];
});

export const layer = Layer.effect(IssueLinkSyncReactor, make);
