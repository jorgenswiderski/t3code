import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  DEFAULT_TICKET_PRIORITY_SCALE,
  EventId,
  type IssueDetail,
  IssueOperationError,
  IssueTrackerKind,
  type ModelSelection,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type ThreadIssueLink,
  type ThreadIssueSync,
  type TicketPriorityScaleEntry,
} from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import {
  IssueTrackerError,
  type StandaloneIssueTrackerApi,
  type TrackerIssueSnapshot,
  type TrackerPriority,
} from "@t3tools/source-control-core/server/IssueTracker";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import type * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";

import * as IssuePriorityScale from "../issue/IssuePriorityScale.ts";
import * as IssueService from "../issue/IssueService.ts";
import * as JiraConnection from "../issue/JiraConnection.ts";
import * as IssueTrackerRegistry from "../issue/IssueTrackerRegistry.ts";
import * as IssueTrackerBindings from "../persistence/IssueTrackerBindings.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as IssueLinkSyncReactor from "./IssueLinkSyncReactor.ts";
import * as LegacyTicketImport from "./LegacyTicketImport.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ThreadIssueService from "./ThreadIssueService.ts";
import { makeIssueSync, makeJiraIssueLink } from "../../testkit/issueLinkFixtures.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";

const NOW = "2026-11-13T12:00:00.000Z";
const SITE = "https://acme.atlassian.net";
const JIRA = IssueTrackerKind.make("jira");
const PROJECT_ID = ProjectId.make("project:issue-sync");

const modelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.4",
} satisfies ModelSelection;
const driver = ProviderDriverKind.make("codex");
const orchestrationAdapter = {
  instanceId: modelSelection.instanceId,
  driver,
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
  openSession: () => Effect.die("sessions are not used by issue link sync tests"),
} as ProviderAdapter.ProviderAdapter["Service"];

const layerDatabase = SqlitePersistence.layerMemory;
const layerOrchestrator = Layer.mergeAll(
  ProviderReplayHarness.layerWithRegistry(
    { name: "issue-link-sync-reactor" },
    ProviderAdapterRegistry.layerFromAdapters([orchestrationAdapter]),
    {
      databaseLayer: layerDatabase,
      runEffectWorker: false,
      settings: { providerInstances: { [modelSelection.instanceId]: { driver, enabled: true } } },
    },
  ),
  ProjectStore.layer.pipe(Layer.provide(layerDatabase)),
  ProjectionStore.layer.pipe(Layer.provide(layerDatabase)),
  IssueTrackerBindings.layer.pipe(Layer.provide(layerDatabase)),
).pipe(Layer.provide(NodeCrypto.layer));
const layerThreadIssues = ThreadIssueService.layer.pipe(
  Layer.provide(Layer.mergeAll(layerOrchestrator, layerDatabase, NodeCrypto.layer)),
);

type Remote = TrackerIssueSnapshot | "not_found" | "forbidden";

const remote = (
  key: string,
  overrides: Partial<Omit<TrackerIssueSnapshot, "key">> = {},
): readonly [string, TrackerIssueSnapshot] => {
  const { syncedAt: _syncedAt, ...sync } = makeIssueSync();
  return [key, { key, url: `${SITE}/browse/${key}`, title: "Fix login", ...sync, ...overrides }];
};

const PRIORITIES: ReadonlyArray<TrackerPriority> = [
  {
    id: "1",
    name: "Urgent",
    iconUrl: "https://acme.atlassian.net/images/icons/priorities/highest.svg",
  },
  {
    id: "2",
    name: "Normal",
    iconUrl: "https://acme.atlassian.net/images/icons/priorities/medium_new.svg",
  },
  { id: "3", name: "P3", iconUrl: null },
];
const PRIORITY_SCALE: ReadonlyArray<TicketPriorityScaleEntry> = [
  { id: "1", name: "Urgent", automaticGlyph: "highest" },
  { id: "2", name: "Normal", automaticGlyph: "medium" },
  { id: "3", name: "P3" },
];

interface HarnessOptions {
  readonly connected?: boolean;
  readonly issues?: ReadonlyArray<readonly [string, Remote]>;
  readonly priorities?: ReadonlyArray<TrackerPriority>;
  readonly prioritiesFail?: boolean;
  /** Keys Jira resolves for a branch; any other key is not found. */
  readonly known?: ReadonlyArray<string>;
  readonly importDies?: boolean;
}

const makeHarness = Effect.fn("makeIssueLinkSyncHarness")(function* (options: HarnessOptions = {}) {
  yield* TestClock.setTime(Date.parse(NOW));
  const connected = yield* Ref.make(options.connected ?? true);
  // Every periodic sweep reads the connection once; the marker says the worker has the sweep.
  const connectionChecks = yield* Queue.unbounded<void>();
  const issues = yield* Ref.make<ReadonlyMap<string, Remote>>(new Map(options.issues ?? []));
  const failure = yield* Ref.make<IssueTrackerError | null>(null);
  const calls = yield* Ref.make<ReadonlyArray<ReadonlyArray<string>>>([]);
  const fetched = yield* Queue.unbounded<void>();
  const gate = yield* Ref.make<Deferred.Deferred<void> | null>(null);
  const priorities = yield* Ref.make(options.priorities ?? PRIORITIES);
  const prioritiesFail = yield* Ref.make(options.prioritiesFail ?? false);
  const priorityReads = yield* Ref.make(0);
  const known = yield* Ref.make<ReadonlySet<string>>(new Set(options.known ?? []));
  const resolveFailure = yield* Ref.make<IssueOperationError | null>(null);
  const resolveCalls = yield* Ref.make<ReadonlyArray<{ url: string; projectId?: ProjectId }>>([]);
  // Branch detection offers each key it asks about; threads' events are handled in order.
  const browseChecks = yield* Queue.unbounded<string>();

  const tracker = {
    kind: JIRA,
    standalone: { tracker: JIRA, host: "atlassian.net" },
    parseIssueUrl: (url: URL) => {
      const key = url.pathname.split("/")[2];
      return key === undefined
        ? null
        : { host: "atlassian.net", workspace: url.hostname, scope: key.split("-")[0]!, key };
    },
    listPriorities: () =>
      Effect.gen(function* () {
        yield* Ref.update(priorityReads, (count) => count + 1);
        if (yield* Ref.get(prioritiesFail)) {
          return yield* new IssueTrackerError({
            tracker: JIRA,
            operation: "listPriorities",
            reason: "failed",
            detail: "down",
          });
        }
        return yield* Ref.get(priorities);
      }),
    getIssueSnapshots: ({ keys }: { readonly keys: ReadonlyArray<string> }) =>
      Effect.gen(function* () {
        yield* Ref.update(calls, (recorded) => [...recorded, [...keys].toSorted()]);
        yield* Queue.offer(fetched, undefined);
        const held = yield* Ref.getAndSet(gate, null);
        if (held !== null) yield* Deferred.await(held);
        const error = yield* Ref.get(failure);
        if (error !== null) return yield* error;
        const current = yield* Ref.get(issues);
        const found: TrackerIssueSnapshot[] = [];
        const missing: Array<{ key: string; reason: "not_found" | "forbidden" }> = [];
        for (const key of keys) {
          const value = current.get(key) ?? "not_found";
          if (typeof value === "string") missing.push({ key, reason: value });
          else found.push(value);
        }
        return { found, missing };
      }),
  } as unknown as StandaloneIssueTrackerApi;

  const registryLayer = Layer.succeed(
    IssueTrackerRegistry.IssueTrackerRegistry,
    IssueTrackerRegistry.fromTrackers([tracker]),
  );
  const connectionLayer = Layer.succeed(
    JiraConnection.JiraConnection,
    JiraConnection.JiraConnection.of({
      site: Ref.get(connected).pipe(
        Effect.map((on) =>
          on ? Option.some({ origin: SITE, hostname: "acme.atlassian.net" }) : Option.none(),
        ),
      ),
      isConnected: Ref.get(connected).pipe(
        Effect.tap(() => Queue.offer(connectionChecks, undefined)),
      ),
      browseUrlForKey: (_projectId, key) =>
        Queue.offer(browseChecks, key).pipe(
          Effect.andThen(Ref.get(connected)),
          Effect.map((on) => (on ? Option.some(`${SITE}/browse/${key}`) : Option.none())),
        ),
      legacyStatus: Effect.die("unused by the sync"),
    }),
  );
  // The real IssueService needs the project, registry and repository stack; branch detection reads only `resolveUrl`.
  // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- see above
  const issueServiceLayer = Layer.mock(IssueService.IssueService)({
    resolveUrl: (url, projectId) =>
      Effect.gen(function* () {
        yield* Ref.update(resolveCalls, (calls) => [
          ...calls,
          projectId === undefined ? { url } : { url, projectId },
        ]);
        const failure = yield* Ref.get(resolveFailure);
        if (failure !== null) return yield* failure;
        const key = url.slice(url.lastIndexOf("/") + 1);
        if (!(yield* Ref.get(known)).has(key)) {
          return yield* new IssueOperationError({
            operation: "resolveUrl",
            reason: "not-found",
            detail: "Jira does not know this issue.",
          });
        }
        return {
          projectId: projectId ?? PROJECT_ID,
          tracker: JIRA,
          host: "atlassian.net",
          scope: key.slice(0, key.lastIndexOf("-")),
          key,
          writable: true,
          issue: { displayKey: key, title: `Issue ${key}`, url } as IssueDetail,
        };
      }),
  });
  const scaleLayer = IssuePriorityScale.layer.pipe(
    Layer.provide(Layer.mergeAll(registryLayer, connectionLayer)),
  );

  const layer = IssueLinkSyncReactor.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        layerOrchestrator,
        NodeCrypto.layer,
        registryLayer,
        connectionLayer,
        scaleLayer,
        issueServiceLayer,
        layerThreadIssues,
        // The import has its own tests; these threads have no legacy links.
        Layer.succeed(
          LegacyTicketImport.LegacyTicketImport,
          LegacyTicketImport.LegacyTicketImport.of({
            run:
              options.importDies === true
                ? Effect.die(new Error("legacy import defect"))
                : Effect.succeed({
                    threads: 0,
                    links: 0,
                    dismissed: 0,
                    skippedOtherSite: 0,
                    deferredNoSite: 0,
                    credential: "none",
                  }),
          }),
        ),
      ),
    ),
  );

  return {
    known,
    resolveFailure,
    resolveCalls,
    browseChecks,
    connected,
    connectionChecks,
    issues,
    failure,
    calls,
    fetched,
    gate,
    priorities,
    prioritiesFail,
    priorityReads,
    layer,
  };
});

type Harness = Effect.Success<ReturnType<typeof makeHarness>>;

let commandCounter = 0;
const nextCommandId = (tag: string) => CommandId.make(`issue-sync-test:${tag}:${++commandCounter}`);

const seedProject = Effect.flatMap(ProjectStore.ProjectStoreV2, (projects) =>
  projects.apply({
    sequence: 0,
    eventId: EventId.make(`seed:${PROJECT_ID}`),
    aggregateKind: "project",
    aggregateId: PROJECT_ID,
    occurredAt: "2026-11-01T00:00:00.000Z",
    commandId: null,
    causationEventId: null,
    correlationId: null,
    metadata: {},
    type: "project.created",
    payload: {
      projectId: PROJECT_ID,
      title: "Issue sync",
      workspaceRoot: "/workspace/issue-sync",
      defaultModelSelection: null,
      scripts: [],
      createdAt: "2026-11-01T00:00:00.000Z",
      updatedAt: "2026-11-01T00:00:00.000Z",
    },
  }),
);

interface SeedThread {
  readonly id: string;
  readonly links?: ReadonlyArray<ThreadIssueLink>;
  readonly settled?: boolean;
  readonly branch?: string;
}

const linkIssue = Effect.fn("linkIssue")(function* (threadId: ThreadId, link: ThreadIssueLink) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  yield* orchestrator.dispatch({
    type: "thread.issue.link",
    commandId: nextCommandId("link"),
    threadId,
    tracker: link.tracker,
    host: link.host,
    scope: link.scope,
    key: link.key,
    projectId: link.projectId,
    url: link.url,
    displayKey: link.displayKey,
    title: link.title,
    source: link.source,
  });
  if (link.sync !== undefined) {
    yield* orchestrator.dispatch({
      type: "thread.issue-link.sync",
      commandId: nextCommandId("seed-sync"),
      threadId,
      tracker: link.tracker,
      host: link.host,
      scope: link.scope,
      key: link.key,
      observedAt: link.sync.syncedAt,
      result: { type: "synced", title: link.title, sync: link.sync },
    });
  }
});

const seedThread = Effect.fn("seedThread")(function* (thread: SeedThread) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const threadId = ThreadId.make(thread.id);
  yield* orchestrator.dispatch({
    type: "thread.create",
    createdBy: "user",
    creationSource: "web",
    commandId: nextCommandId("create"),
    threadId,
    projectId: PROJECT_ID,
    title: thread.id,
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: thread.branch ?? null,
    worktreePath: null,
  });
  for (const link of thread.links ?? []) yield* linkIssue(threadId, link);
  if (thread.settled === true) {
    yield* orchestrator.dispatch({
      type: "thread.settle",
      commandId: nextCommandId("settle"),
      threadId,
    });
  }
  return threadId;
});

const startReactor = Effect.fn("startIssueLinkSync")(function* (fixture: Harness) {
  const reactor = yield* IssueLinkSyncReactor.IssueLinkSyncReactor;
  yield* reactor.start();
  yield* Queue.take(fixture.connectionChecks);
  yield* reactor.drain;
  // A sweep's read markers are consumed here, so a later wait sees only its own read.
  yield* Queue.clear(fixture.fetched);
  yield* Queue.clear(fixture.connectionChecks);
  return reactor;
});

const tick = Effect.fn("tickIssueLinkSync")(function* (
  fixture: Harness,
  reactor: IssueLinkSyncReactor.IssueLinkSyncReactor["Service"],
) {
  yield* Queue.clear(fixture.connectionChecks);
  yield* TestClock.adjust("2 minutes");
  yield* Queue.take(fixture.connectionChecks);
  yield* reactor.drain;
  yield* Queue.clear(fixture.fetched);
});

/** Links an issue after start and waits for the immediate read it asks for. */
const linkAndAwaitFetch = Effect.fn("linkAndAwaitFetch")(function* (
  fixture: Harness,
  reactor: IssueLinkSyncReactor.IssueLinkSyncReactor["Service"],
  threadId: ThreadId,
  link: ThreadIssueLink,
) {
  yield* linkIssue(threadId, link);
  yield* Queue.take(fixture.fetched);
  yield* reactor.drain;
});

const issuesOf = Effect.fn("issuesOf")(function* (threadId: ThreadId) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  return (yield* orchestrator.getThreadShell(threadId))?.issues ?? [];
});

const syncOf = (links: ReadonlyArray<ThreadIssueLink>, key: string) =>
  links.find((link) => link.key === key)?.sync;

const S: ThreadIssueSync = makeIssueSync({ syncedAt: "2026-11-13T10:00:00.000Z" });
const link = (key: string, sync?: ThreadIssueSync) =>
  makeJiraIssueLink({ key, projectId: PROJECT_ID, ...(sync === undefined ? {} : { sync }) });

const run = <A, E>(
  options: HarnessOptions,
  body: (fixture: Harness) => Effect.Effect<A, E, Layer.Success<Harness["layer"]> | Scope.Scope>,
) =>
  Effect.gen(function* () {
    const fixture = yield* makeHarness(options);
    return yield* Effect.gen(function* () {
      yield* seedProject;
      return yield* body(fixture);
    }).pipe(Effect.provide(fixture.layer), Effect.scoped);
  });

describe("IssueLinkSyncReactor sweeps", () => {
  it.effect("still sweeps when the legacy import dies", () =>
    run({ importDies: true, issues: [remote("AAA-1")] }, (fixture) =>
      Effect.gen(function* () {
        const a = yield* seedThread({ id: "a", links: [link("AAA-1")] });
        yield* startReactor(fixture);
        assert.deepStrictEqual(yield* Ref.get(fixture.calls), [["AAA-1"]]);
        assert.deepStrictEqual(syncOf(yield* issuesOf(a), "AAA-1"), { ...S, syncedAt: NOW });
      }),
    ),
  );

  it.effect("does nothing while Jira is not connected", () =>
    run({ connected: false, issues: [remote("AAA-1")] }, (fixture) =>
      Effect.gen(function* () {
        const a = yield* seedThread({ id: "a", links: [link("AAA-1")] });
        const reactor = yield* startReactor(fixture);
        yield* tick(fixture, reactor);
        assert.deepStrictEqual(yield* Ref.get(fixture.calls), []);
        assert.isUndefined(syncOf(yield* issuesOf(a), "AAA-1"));
      }),
    ),
  );

  it.effect("reads each key once per sweep and dispatches only what changed", () =>
    run(
      { issues: [remote("AAA-1", { title: "One" }), remote("BBB-2", { title: "Two" })] },
      (fixture) =>
        Effect.gen(function* () {
          const a = yield* seedThread({ id: "a", links: [link("AAA-1")] });
          const b = yield* seedThread({ id: "b", links: [link("AAA-1"), link("BBB-2")] });
          const reactor = yield* startReactor(fixture);
          assert.deepStrictEqual(yield* Ref.get(fixture.calls), [["AAA-1", "BBB-2"]]);
          const expected = { ...S, syncedAt: NOW };
          const [aLinks, bLinks] = [yield* issuesOf(a), yield* issuesOf(b)];
          assert.deepStrictEqual(syncOf(aLinks, "AAA-1"), expected);
          assert.deepStrictEqual(syncOf(bLinks, "AAA-1"), expected);
          assert.deepStrictEqual(syncOf(bLinks, "BBB-2"), expected);
          assert.deepStrictEqual(
            bLinks.map((issue) => issue.title),
            ["One", "Two"],
          );

          // Unchanged Jira data is read again but writes nothing, so syncedAt stays put.
          yield* tick(fixture, reactor);
          assert.strictEqual((yield* Ref.get(fixture.calls)).length, 2);
          assert.strictEqual(syncOf(yield* issuesOf(b), "BBB-2")?.syncedAt, NOW);

          yield* Ref.set(
            fixture.issues,
            new Map([
              remote("AAA-1", { title: "One" }),
              remote("BBB-2", { title: "Two", priority: { id: "1", name: "Highest" } }),
            ]),
          );
          yield* tick(fixture, reactor);
          const later = (yield* issuesOf(b)).map((issue) => issue.sync);
          assert.deepStrictEqual(
            later.map((sync) => [sync?.priority?.name, sync?.syncedAt]),
            [
              ["High", NOW],
              ["Highest", "2026-11-13T12:04:00.000Z"],
            ],
          );
        }),
    ),
  );

  it.effect("skips settled threads in the periodic sweep", () =>
    run({ issues: [remote("AAA-1")] }, (fixture) =>
      Effect.gen(function* () {
        const a = yield* seedThread({ id: "a", links: [link("AAA-1", S)], settled: true });
        // The first sweep after connecting reads every thread, settled ones included.
        const reactor = yield* startReactor(fixture);
        assert.strictEqual((yield* Ref.get(fixture.calls)).length, 1);
        yield* Ref.set(fixture.issues, new Map([remote("AAA-1", { title: "Changed" })]));
        yield* tick(fixture, reactor);
        assert.strictEqual((yield* Ref.get(fixture.calls)).length, 1);
        assert.strictEqual((yield* issuesOf(a))[0]?.title, "Fix login");
      }),
    ),
  );

  it.effect("syncs a Done ticket whose rank changed", () =>
    run(
      {
        issues: [remote("AAA-1", { statusName: "Done", statusCategory: "done", rank: "0|z0000:" })],
      },
      (fixture) =>
        Effect.gen(function* () {
          const done = { ...S, statusName: "Done", statusCategory: "done" as const };
          const a = yield* seedThread({ id: "a", links: [link("AAA-1", done)] });
          yield* startReactor(fixture);
          assert.deepStrictEqual(syncOf(yield* issuesOf(a), "AAA-1"), {
            ...done,
            rank: "0|z0000:",
            syncedAt: NOW,
          });
        }),
    ),
  );

  it.effect("keeps the stored rank when a read could not tell it", () =>
    run(
      {
        issues: [
          (() => {
            const [key, snapshot] = remote("AAA-1");
            const { rank: _rank, ...unranked } = snapshot;
            return [key, unranked] as const;
          })(),
        ],
      },
      (fixture) =>
        Effect.gen(function* () {
          const ranked = { ...S, rank: "0|a0000:" };
          const a = yield* seedThread({ id: "a", links: [link("AAA-1", ranked)] });
          yield* startReactor(fixture);
          // Nothing else differs, so the read dispatches nothing and the stored rank stands.
          assert.deepStrictEqual(syncOf(yield* issuesOf(a), "AAA-1"), ranked);
        }),
    ),
  );

  it.effect("keeps every snapshot when the whole batch fails", () =>
    run({ issues: [remote("AAA-1", { title: "Changed" })] }, (fixture) =>
      Effect.gen(function* () {
        yield* Ref.set(
          fixture.failure,
          new IssueTrackerError({
            tracker: JIRA,
            operation: "bulkFetch",
            reason: "unauthenticated",
            detail: "no",
          }),
        );
        const a = yield* seedThread({ id: "a", links: [link("AAA-1", S)] });
        const before = yield* issuesOf(a);
        const reactor = yield* startReactor(fixture);
        yield* tick(fixture, reactor);
        assert.strictEqual((yield* Ref.get(fixture.calls)).length, 2);
        assert.deepStrictEqual(yield* issuesOf(a), before);
      }),
    ),
  );

  it.effect("pauses until a rate limit's retryAt passes", () =>
    run({ issues: [remote("AAA-1")] }, (fixture) =>
      Effect.gen(function* () {
        yield* Ref.set(
          fixture.failure,
          new IssueTrackerError({
            tracker: JIRA,
            operation: "bulkFetch",
            reason: "rate-limited",
            detail: "slow down",
            retryAt: Date.parse(NOW) + 300_000,
          }),
        );
        yield* seedThread({ id: "a", links: [link("AAA-1", S)] });
        const reactor = yield* startReactor(fixture);
        assert.strictEqual((yield* Ref.get(fixture.calls)).length, 1);
        yield* tick(fixture, reactor);
        yield* tick(fixture, reactor);
        assert.strictEqual((yield* Ref.get(fixture.calls)).length, 1);
        yield* tick(fixture, reactor);
        assert.strictEqual((yield* Ref.get(fixture.calls)).length, 2);
      }),
    ),
  );

  it.effect("records an unreachable ticket once", () =>
    run({ issues: [["AAA-1", "not_found"]] }, (fixture) =>
      Effect.gen(function* () {
        const a = yield* seedThread({ id: "a", links: [link("AAA-1", S)] });
        const reactor = yield* startReactor(fixture);
        const [first] = yield* issuesOf(a);
        assert.strictEqual(first?.syncError, "not_found");
        assert.deepStrictEqual(first?.sync, S);
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const updatedAt = (yield* orchestrator.getThreadShell(a))?.updatedAt;
        yield* tick(fixture, reactor);
        assert.deepStrictEqual(yield* issuesOf(a), [first!]);
        assert.deepStrictEqual((yield* orchestrator.getThreadShell(a))?.updatedAt, updatedAt);
      }),
    ),
  );

  it.effect("a sync never bumps the thread's updatedAt", () =>
    run({ issues: [remote("AAA-1", { title: "Renamed" })] }, (fixture) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const a = yield* seedThread({ id: "a", links: [link("AAA-1")] });
        const before = (yield* orchestrator.getThreadShell(a))?.updatedAt;
        yield* TestClock.adjust("1 hour");
        yield* startReactor(fixture);
        const after = yield* orchestrator.getThreadShell(a);
        assert.strictEqual(after?.issues?.[0]?.title, "Renamed");
        assert.deepStrictEqual(after?.updatedAt, before);
      }),
    ),
  );

  it.effect("syncs a link whose project no longer exists", () =>
    run({ issues: [remote("AAA-1")] }, (fixture) =>
      Effect.gen(function* () {
        const gone = makeJiraIssueLink({ key: "AAA-1", projectId: ProjectId.make("project:gone") });
        const a = yield* seedThread({ id: "a", links: [gone] });
        yield* startReactor(fixture);
        assert.deepStrictEqual(syncOf(yield* issuesOf(a), "AAA-1"), { ...S, syncedAt: NOW });
      }),
    ),
  );

  it.effect.each<[string, Remote]>([
    ["a snapshot", remote("AAA-1", { title: "Acme's AAA-1" })[1]],
    ["an unreachable status", "not_found"],
  ])("never writes %s from another site", ([, answer]) =>
    run({ issues: [["AAA-1", answer], remote("BBB-2")] }, (fixture) =>
      Effect.gen(function* () {
        const elsewhere = makeJiraIssueLink({
          key: "AAA-1",
          projectId: PROJECT_ID,
          url: "https://other.atlassian.net/browse/AAA-1",
        });
        const a = yield* seedThread({ id: "a", links: [elsewhere, link("BBB-2")] });
        const reactor = yield* startReactor(fixture);
        yield* tick(fixture, reactor);
        // The other site's key is never asked for, so it is not re-read on every sweep either.
        assert.deepStrictEqual(yield* Ref.get(fixture.calls), [["BBB-2"], ["BBB-2"]]);
        const [other] = yield* issuesOf(a);
        assert.deepStrictEqual(other, { ...elsewhere, linkedAt: other!.linkedAt });
      }),
    ),
  );

  it.effect("ignores non-Jira issue links", () =>
    run({ issues: [remote("AAA-1")] }, (fixture) =>
      Effect.gen(function* () {
        const linear = makeJiraIssueLink({
          tracker: IssueTrackerKind.make("linear"),
          host: "linear.app",
          key: "ENG-1",
          projectId: PROJECT_ID,
          url: "https://linear.app/acme/issue/ENG-1",
        });
        const onlyLinear = yield* seedThread({ id: "linear", links: [linear] });
        const mixed = yield* seedThread({ id: "mixed", links: [linear, link("AAA-1")] });
        yield* startReactor(fixture);
        assert.deepStrictEqual(yield* Ref.get(fixture.calls), [["AAA-1"]]);
        assert.isUndefined((yield* issuesOf(onlyLinear))[0]?.sync);
        const [mixedLinear, mixedJira] = yield* issuesOf(mixed);
        assert.isUndefined(mixedLinear?.sync);
        assert.isDefined(mixedJira?.sync);
      }),
    ),
  );
});

describe("IssueLinkSyncReactor immediate fetch", () => {
  it.effect("fetches a newly linked ticket without waiting for the sweep", () =>
    run({ issues: [remote("AAA-1"), remote("ZZZ-3", { title: "New" })] }, (fixture) =>
      Effect.gen(function* () {
        const a = yield* seedThread({ id: "a", links: [link("AAA-1", S)] });
        const reactor = yield* startReactor(fixture);
        yield* linkAndAwaitFetch(fixture, reactor, a, link("ZZZ-3"));
        assert.deepStrictEqual((yield* Ref.get(fixture.calls)).slice(1), [["ZZZ-3"]]);
        const linked = (yield* issuesOf(a)).find((issue) => issue.key === "ZZZ-3");
        assert.strictEqual(linked?.title, "New");
        assert.deepStrictEqual(linked?.sync, { ...S, syncedAt: NOW });
      }),
    ),
  );

  it.effect("gives a settled thread its first snapshot", () =>
    run({ issues: [remote("AAA-1")] }, (fixture) =>
      Effect.gen(function* () {
        const a = yield* seedThread({ id: "a", settled: true });
        const reactor = yield* startReactor(fixture);
        assert.deepStrictEqual(yield* Ref.get(fixture.calls), []);
        yield* linkAndAwaitFetch(fixture, reactor, a, link("AAA-1"));
        assert.deepStrictEqual(yield* Ref.get(fixture.calls), [["AAA-1"]]);
        assert.isDefined(syncOf(yield* issuesOf(a), "AAA-1"));
      }),
    ),
  );

  it.effect("shares one request between links made back to back", () =>
    run({ issues: [remote("AAA-1"), remote("BBB-2"), remote("CCC-3")] }, (fixture) =>
      Effect.gen(function* () {
        const a = yield* seedThread({ id: "a" });
        const reactor = yield* startReactor(fixture);
        const released = yield* Deferred.make<void>();
        yield* Ref.set(fixture.gate, released);
        // The first read is held open while two more links land; they share the next read.
        yield* linkIssue(a, link("AAA-1"));
        yield* Queue.take(fixture.fetched);
        yield* linkIssue(a, link("BBB-2"));
        yield* linkIssue(a, link("CCC-3"));
        yield* Deferred.succeed(released, undefined);
        yield* Queue.take(fixture.fetched);
        yield* reactor.drain;
        assert.deepStrictEqual(yield* Ref.get(fixture.calls), [["AAA-1"], ["BBB-2", "CCC-3"]]);
        assert.isTrue((yield* issuesOf(a)).every((issue) => issue.sync !== undefined));
      }),
    ),
  );

  it.effect("runs a full sweep when Jira connects, and not on a repeat", () =>
    run({ connected: false, issues: [remote("AAA-1", { title: "Changed" })] }, (fixture) =>
      Effect.gen(function* () {
        const a = yield* seedThread({ id: "a", links: [link("AAA-1", S)], settled: true });
        const reactor = yield* startReactor(fixture);
        assert.deepStrictEqual(yield* Ref.get(fixture.calls), []);

        yield* Ref.set(fixture.connected, true);
        yield* tick(fixture, reactor);
        assert.strictEqual((yield* Ref.get(fixture.calls)).length, 1);
        assert.strictEqual((yield* issuesOf(a))[0]?.title, "Changed");

        // Still connected: the periodic sweep skips the settled thread again.
        yield* tick(fixture, reactor);
        assert.strictEqual((yield* Ref.get(fixture.calls)).length, 1);
      }),
    ),
  );
});

describe("IssueLinkSyncReactor branch issues", () => {
  let sentinels = 0;
  /** Thread events are handled in order, so once the sentinel's key is asked about every earlier event is done. */
  const settleEvents = Effect.fn("settleEvents")(function* (fixture: Harness) {
    const key = `SEN-${++sentinels}`;
    yield* seedThread({ id: `sentinel-${sentinels}`, branch: `sentinel/${key}` });
    let asked = yield* Queue.take(fixture.browseChecks);
    while (asked !== key) asked = yield* Queue.take(fixture.browseChecks);
  });

  const keyOfUrl = (url: string) => url.slice(url.lastIndexOf("/") + 1);
  const resolvedKeys = (fixture: Harness) =>
    Ref.get(fixture.resolveCalls).pipe(
      Effect.map((calls) =>
        calls.map(({ url }) => keyOfUrl(url)).filter((key) => !key.startsWith("SEN-")),
      ),
    );
  const linkedKeys = (threadId: ThreadId) =>
    issuesOf(threadId).pipe(Effect.map((links) => links.map((issue) => issue.key)));

  const updateThread = Effect.fn("updateThread")(function* (
    threadId: ThreadId,
    change: { readonly title?: string; readonly branch?: string },
  ) {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* orchestrator.dispatch({
      type: "thread.metadata.update",
      commandId: nextCommandId("update"),
      threadId,
      ...change,
    });
  });

  it.effect("links an issue named in the branch of a new thread", () =>
    run({ known: ["ABC-12"] }, (fixture) =>
      Effect.gen(function* () {
        yield* startReactor(fixture);
        const a = yield* seedThread({ id: "a", branch: "feature/abc-12-and-XYZ-3" });
        yield* settleEvents(fixture);
        const links = yield* issuesOf(a);
        assert.deepStrictEqual(
          links.map(({ tracker, host, scope, key, projectId, url, displayKey, title, source }) => ({
            tracker,
            host,
            scope,
            key,
            projectId,
            url,
            displayKey,
            title,
            source,
          })),
          [
            {
              tracker: JIRA,
              host: "atlassian.net",
              scope: "ABC",
              key: "ABC-12",
              projectId: PROJECT_ID,
              url: `${SITE}/browse/ABC-12`,
              displayKey: "ABC-12",
              title: "Issue ABC-12",
              source: "agent",
            },
          ],
        );
        const asked = (yield* Ref.get(fixture.resolveCalls)).filter(
          ({ url }) => !keyOfUrl(url).startsWith("SEN-"),
        );
        assert.deepStrictEqual(asked, [
          { url: `${SITE}/browse/ABC-12`, projectId: PROJECT_ID },
          { url: `${SITE}/browse/XYZ-3`, projectId: PROJECT_ID },
        ]);

        // The same branch again is not read at all.
        yield* updateThread(a, { title: "Renamed" });
        yield* settleEvents(fixture);
        assert.deepStrictEqual(yield* resolvedKeys(fixture), ["ABC-12", "XYZ-3"]);
      }),
    ),
  );

  it.effect("links only the new issue when the branch changes", () =>
    run({ known: ["ABC-12", "ABC-13"] }, (fixture) =>
      Effect.gen(function* () {
        yield* startReactor(fixture);
        const a = yield* seedThread({ id: "a", branch: "abc-12" });
        yield* settleEvents(fixture);
        yield* updateThread(a, { branch: "abc-13" });
        yield* settleEvents(fixture);
        assert.deepStrictEqual(yield* linkedKeys(a), ["ABC-12", "ABC-13"]);
        assert.deepStrictEqual(yield* resolvedKeys(fixture), ["ABC-12", "ABC-13"]);
      }),
    ),
  );

  it.effect("never offers a dismissed key again", () =>
    run({ known: ["ABC-12"] }, (fixture) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const threadIssues = yield* ThreadIssueService.ThreadIssueService;
        yield* startReactor(fixture);
        const a = yield* seedThread({ id: "a", branch: "abc-12" });
        yield* settleEvents(fixture);
        const [linked] = yield* issuesOf(a);
        yield* threadIssues.unlink({ threadId: a, key: linked! });
        yield* settleEvents(fixture);
        const { thread: dismissed } = yield* orchestrator.getThreadProjection(a);
        assert.deepStrictEqual(dismissed.dismissedBranchIssueKeys, ["ABC-12"]);
        assert.deepStrictEqual(dismissed.issues, []);

        yield* updateThread(a, { branch: "abc-12-v2" });
        yield* settleEvents(fixture);
        assert.deepStrictEqual(yield* linkedKeys(a), []);
        assert.deepStrictEqual(yield* resolvedKeys(fixture), ["ABC-12"]);
      }),
    ),
  );

  it.effect("an explicit link lifts a dismissal", () =>
    run({ known: ["ABC-12"] }, (fixture) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const threadIssues = yield* ThreadIssueService.ThreadIssueService;
        yield* startReactor(fixture);
        const a = yield* seedThread({ id: "a", branch: "abc-12" });
        yield* settleEvents(fixture);
        const [linked] = yield* issuesOf(a);
        yield* threadIssues.unlink({ threadId: a, key: linked! });
        yield* threadIssues.link({
          threadId: a,
          ref: { ...linked!, projectId: PROJECT_ID },
          url: linked!.url,
          displayKey: linked!.displayKey,
          title: linked!.title,
          source: "manual",
        });
        const { thread } = yield* orchestrator.getThreadProjection(a);
        assert.deepStrictEqual(thread.dismissedBranchIssueKeys, []);
        assert.deepStrictEqual(
          thread.issues?.map((issue) => [issue.key, issue.source]),
          [["ABC-12", "manual"]],
        );
      }),
    ),
  );

  it.effect("retries a branch after a Jira failure", () =>
    run({ known: ["ABC-12"] }, (fixture) =>
      Effect.gen(function* () {
        yield* startReactor(fixture);
        yield* Ref.set(
          fixture.resolveFailure,
          new IssueOperationError({ operation: "resolveUrl", detail: "Jira is down." }),
        );
        const a = yield* seedThread({ id: "a", branch: "abc-12" });
        yield* settleEvents(fixture);
        assert.deepStrictEqual(yield* linkedKeys(a), []);

        yield* Ref.set(fixture.resolveFailure, null);
        yield* updateThread(a, { title: "Renamed" });
        yield* settleEvents(fixture);
        assert.deepStrictEqual(yield* linkedKeys(a), ["ABC-12"]);
        assert.deepStrictEqual(yield* resolvedKeys(fixture), ["ABC-12", "ABC-12"]);
      }),
    ),
  );

  it.effect("a key Jira does not know is not retried", () =>
    run({}, (fixture) =>
      Effect.gen(function* () {
        yield* startReactor(fixture);
        const a = yield* seedThread({ id: "a", branch: "abc-12" });
        yield* settleEvents(fixture);
        yield* updateThread(a, { title: "Renamed" });
        yield* settleEvents(fixture);
        assert.deepStrictEqual(yield* resolvedKeys(fixture), ["ABC-12"]);
        assert.deepStrictEqual(yield* linkedKeys(a), []);
      }),
    ),
  );

  it.effect("makes no Jira call while Jira is not connected", () =>
    run({ connected: false, known: ["ABC-1"] }, (fixture) =>
      Effect.gen(function* () {
        yield* startReactor(fixture);
        const a = yield* seedThread({ id: "a", branch: "ABC-1" });
        yield* settleEvents(fixture);
        assert.deepStrictEqual(yield* linkedKeys(a), []);
        assert.deepStrictEqual(yield* Ref.get(fixture.resolveCalls), []);
        assert.deepStrictEqual(yield* Ref.get(fixture.calls), []);
      }),
    ),
  );

  it.effect("ignores the branch of an archived thread", () =>
    run({ known: ["ABC-12"] }, (fixture) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        yield* startReactor(fixture);
        const a = yield* seedThread({ id: "a" });
        yield* orchestrator.dispatch({
          type: "thread.archive",
          commandId: nextCommandId("archive"),
          threadId: a,
        });
        yield* updateThread(a, { branch: "abc-12" });
        yield* settleEvents(fixture);
        assert.deepStrictEqual(yield* linkedKeys(a), []);
        assert.deepStrictEqual(yield* resolvedKeys(fixture), []);
      }),
    ),
  );

  it.effect("does not backfill a branch that predates this process", () =>
    run({ known: ["ABC-12", "ABC-13"] }, (fixture) =>
      Effect.gen(function* () {
        const a = yield* seedThread({ id: "a", branch: "abc-12" });
        yield* startReactor(fixture);
        // The first event the process sees for an existing thread only records its branch.
        yield* updateThread(a, { title: "Renamed" });
        yield* settleEvents(fixture);
        assert.deepStrictEqual(yield* linkedKeys(a), []);
        assert.deepStrictEqual(yield* resolvedKeys(fixture), []);

        yield* updateThread(a, { branch: "abc-13" });
        yield* settleEvents(fixture);
        assert.deepStrictEqual(yield* linkedKeys(a), ["ABC-13"]);
      }),
    ),
  );
});

describe("IssueLinkSyncReactor priority scale", () => {
  const currentScale = Effect.flatMap(
    IssuePriorityScale.IssuePriorityScale,
    (scale) => scale.scale,
  );

  it.effect("refreshes the scale when Jira connects", () =>
    run({ connected: false }, (fixture) =>
      Effect.gen(function* () {
        const reactor = yield* startReactor(fixture);
        assert.deepStrictEqual(yield* currentScale, DEFAULT_TICKET_PRIORITY_SCALE);
        assert.strictEqual(yield* Ref.get(fixture.priorityReads), 0);

        yield* Ref.set(fixture.connected, true);
        yield* tick(fixture, reactor);
        const { stream } = yield* IssuePriorityScale.IssuePriorityScale;
        assert.deepStrictEqual(Option.getOrNull(yield* Stream.runHead(stream)), PRIORITY_SCALE);
        assert.strictEqual(yield* Ref.get(fixture.priorityReads), 1);
      }),
    ),
  );

  it.effect("reads the scale again once it is an hour old, and not before", () =>
    run({}, (fixture) =>
      Effect.gen(function* () {
        const reactor = yield* startReactor(fixture);
        assert.strictEqual(yield* Ref.get(fixture.priorityReads), 1);
        yield* Ref.set(fixture.priorities, [{ id: "9", name: "Only", iconUrl: null }]);
        for (let minutes = 2; minutes < 60; minutes += 2) yield* tick(fixture, reactor);
        assert.strictEqual(yield* Ref.get(fixture.priorityReads), 1);
        assert.deepStrictEqual(yield* currentScale, PRIORITY_SCALE);
        yield* tick(fixture, reactor);
        assert.strictEqual(yield* Ref.get(fixture.priorityReads), 2);
        assert.deepStrictEqual(yield* currentScale, [{ id: "9", name: "Only" }]);
      }),
    ),
  );

  it.effect("retries a failed read on the next tick and keeps the last scale meanwhile", () =>
    run({ prioritiesFail: true }, (fixture) =>
      Effect.gen(function* () {
        const reactor = yield* startReactor(fixture);
        assert.deepStrictEqual(yield* currentScale, DEFAULT_TICKET_PRIORITY_SCALE);
        yield* Ref.set(fixture.prioritiesFail, false);
        yield* tick(fixture, reactor);
        assert.strictEqual(yield* Ref.get(fixture.priorityReads), 2);
        assert.deepStrictEqual(yield* currentScale, PRIORITY_SCALE);

        yield* Ref.set(fixture.prioritiesFail, true);
        for (let minutes = 2; minutes <= 60; minutes += 2) yield* tick(fixture, reactor);
        assert.strictEqual(yield* Ref.get(fixture.priorityReads), 3);
        assert.deepStrictEqual(yield* currentScale, PRIORITY_SCALE);
      }),
    ),
  );

  it.effect("waits longer after each failed scale read", () =>
    run({ prioritiesFail: true }, (fixture) =>
      Effect.gen(function* () {
        const reactor = yield* startReactor(fixture);
        const reads = Ref.get(fixture.priorityReads);
        assert.strictEqual(yield* reads, 1);
        yield* tick(fixture, reactor);
        assert.strictEqual(yield* reads, 2);
        yield* tick(fixture, reactor);
        assert.strictEqual(yield* reads, 3);
        // Three failures wait four minutes: the next tick passes, the one after reads.
        yield* tick(fixture, reactor);
        assert.strictEqual(yield* reads, 3);
        yield* tick(fixture, reactor);
        assert.strictEqual(yield* reads, 4);
      }),
    ),
  );

  it.effect("publishes the scale only when a read changed it", () =>
    run({}, (fixture) =>
      Effect.gen(function* () {
        const published = yield* Queue.unbounded<ReadonlyArray<TicketPriorityScaleEntry>>();
        const { stream } = yield* IssuePriorityScale.IssuePriorityScale;
        yield* stream.pipe(
          Stream.runForEach((scale) => Queue.offer(published, scale)),
          Effect.forkScoped,
        );
        yield* Effect.yieldNow;
        assert.deepStrictEqual(yield* Queue.take(published), DEFAULT_TICKET_PRIORITY_SCALE);

        const reactor = yield* startReactor(fixture);
        assert.deepStrictEqual(yield* Queue.take(published), PRIORITY_SCALE);

        for (let minutes = 2; minutes <= 60; minutes += 2) yield* tick(fixture, reactor);
        assert.strictEqual(yield* Ref.get(fixture.priorityReads), 2);
        assert.strictEqual(yield* Queue.size(published), 0);

        yield* Ref.set(fixture.priorities, [{ id: "9", name: "Only", iconUrl: null }]);
        for (let minutes = 2; minutes <= 60; minutes += 2) yield* tick(fixture, reactor);
        assert.deepStrictEqual(yield* Queue.take(published), [{ id: "9", name: "Only" }]);
      }),
    ),
  );

  it.effect("goes back to the default scale when Jira disconnects", () =>
    run({}, (fixture) =>
      Effect.gen(function* () {
        const reactor = yield* startReactor(fixture);
        assert.deepStrictEqual(yield* currentScale, PRIORITY_SCALE);
        yield* Ref.set(fixture.connected, false);
        yield* tick(fixture, reactor);
        assert.deepStrictEqual(yield* currentScale, DEFAULT_TICKET_PRIORITY_SCALE);
        assert.strictEqual(yield* Ref.get(fixture.priorityReads), 1);
      }),
    ),
  );
});
