import {
  CommandId,
  type IssueTrackerAccountId,
  IssueTrackerKind,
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
import * as JiraConnection from "../issue/JiraConnection.ts";
import * as IssueTrackerRegistry from "../issue/IssueTrackerRegistry.ts";
import * as IssueTrackerBindings from "../persistence/IssueTrackerBindings.ts";
import { forkParked } from "../serverActivation.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import { type ThreadIssueLinkSyncResult, syncThreadIssueLinks } from "./threadIssueSyncReducer.ts";

const SWEEP_INTERVAL = "2 minutes";
const JIRA = IssueTrackerKind.make("jira");
const JIRA_HOST = "atlassian.net";
const SCALE_MAX_AGE_MILLIS = 60 * 60 * 1000;

/** periodic: unsettled threads and unsynced links; full: every thread; requested: unsynced links only. */
type SweepScope = "periodic" | "full" | "requested";

interface LinkEntry {
  readonly threadId: ThreadId;
  readonly link: ThreadIssueLink;
}

const isJira = (link: ThreadIssueLink) => link.tracker === JIRA;
const isUnsynced = (link: ThreadIssueLink) =>
  link.sync === undefined && link.syncError === undefined;
const isUnsettled = (thread: ProjectionStore.ProjectionThreadJiraIssueLinks) =>
  thread.settledOverride !== "settled" && thread.settledAt === null;

/** A URL that fails to parse has no hostname, so it matches no site. */
const hostnameOf = (url: string): string | null => URL.parse(url)?.hostname.toLowerCase() ?? null;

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

  let requestedSweepQueued = false;
  let periodicSweepQueued = false;
  // Requested sweeps wait for the first connected tick, whose full sweep covers earlier links.
  let wasConnected = false;
  // Set from a rate limit's retryAt; sweeps before it make no request.
  let pausedUntilMs = 0;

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
          const { key: _key, url: _url, title, ...sync } = snapshot;
          result = {
            type: "synced",
            title: title.trim() || link.title,
            sync: { ...sync, syncedAt: observedAt },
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
      if (connecting || Option.isNone(lastRead) || now - lastRead.value >= SCALE_MAX_AGE_MILLIS) {
        yield* priorityScale.refresh;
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

  const onDomainEvent = (event: OrchestrationV2DomainEvent) =>
    event.type === "thread.issue-synced" &&
    (event.payload.issues ?? []).some((link) => isJira(link) && isUnsynced(link))
      ? enqueueRequested
      : Effect.void;

  const start: IssueLinkSyncReactor["Service"]["start"] = Effect.fn("IssueLinkSyncReactor.start")(
    function* () {
      yield* forkParked(
        Effect.andThen(enqueuePeriodic, worker.drain).pipe(
          Effect.repeat(Schedule.spaced(SWEEP_INTERVAL)),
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
