import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { describe, expect, it } from "@effect/vitest";
import {
  CommandId,
  DEFAULT_TICKET_PRIORITY_SCALE,
  EnvironmentId,
  EventId,
  type ModelSelection,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type TicketPriorityScaleEntry,
} from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import type { Tool } from "effect/ai";

import * as IssuePriorityScale from "../../../issue/IssuePriorityScale.ts";
import * as JiraConnection from "../../../issue/JiraConnection.ts";
import * as SqlitePersistence from "../../../persistence/Sqlite.ts";
import { CodexProviderCapabilitiesV2 } from "../../../orchestration-v2/Adapters/CodexAdapterV2.ts";
import * as Orchestrator from "../../../orchestration-v2/Orchestrator.ts";
import * as ProjectStore from "../../../orchestration-v2/ProjectStore.ts";
import * as ProjectionStore from "../../../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadPriorityService from "../../../orchestration-v2/ThreadPriorityService.ts";
import * as ProviderReplayHarness from "../../../orchestration-v2/testkit/ProviderReplayHarness.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";
import * as TicketsHandlers from "./handlers.ts";
import { TicketsToolkit } from "./tools.ts";

const PROJECT_ID = ProjectId.make("project:ticket-tools");
const THREAD_ID = ThreadId.make("thread-1");
const OTHER_THREAD_ID = ThreadId.make("thread-2");
const SITE = "https://acme.atlassian.net";

const modelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.4",
} satisfies ModelSelection;
const driver = ProviderDriverKind.make("codex");
const orchestrationAdapter = {
  instanceId: modelSelection.instanceId,
  driver,
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
  openSession: () => Effect.die("sessions are not used by the ticket tool tests"),
} as ProviderAdapter.ProviderAdapterV2["Service"];

const layerDatabase = SqlitePersistence.layerMemory;
const layerOrchestrator = Layer.mergeAll(
  ProviderReplayHarness.layerWithRegistry(
    { name: "ticket-toolkit-handlers" },
    ProviderAdapterRegistry.layerFromAdapters([orchestrationAdapter]),
    {
      databaseLayer: layerDatabase,
      runEffectWorker: false,
      settings: { providerInstances: { [modelSelection.instanceId]: { driver, enabled: true } } },
    },
  ),
  ProjectStore.layer.pipe(Layer.provide(layerDatabase)),
  ProjectionStore.layer.pipe(Layer.provide(layerDatabase)),
).pipe(Layer.provide(NodeCrypto.layer));
const layerPriorities = ThreadPriorityService.layer.pipe(
  Layer.provide(Layer.mergeAll(layerOrchestrator, NodeCrypto.layer)),
);

const invocation: McpInvocationContext.McpInvocationScope = {
  environmentId: EnvironmentId.make("environment-1"),
  requestNamespace: "provider-session-1",
  thread: {
    threadId: THREAD_ID,
    providerSessionId: "provider-session-1",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  capabilities: new Set(),
  issuedAt: 1,
  ticketTracker: true,
};

const BLOCKER_SCALE: ReadonlyArray<TicketPriorityScaleEntry> = [
  { id: "10001", name: "Blocker", automaticGlyph: "highest" },
  { id: "10002", name: "Critical", automaticGlyph: "highest" },
  { id: "10003", name: "Major", automaticGlyph: "high" },
];

const makeHarness = Effect.fn("makeTicketsToolkitHarness")(function* (
  options: {
    readonly connected?: boolean;
    readonly scale?: ReadonlyArray<TicketPriorityScaleEntry>;
  } = {},
) {
  const connected = yield* Ref.make(options.connected ?? true);
  const scale = yield* Ref.make(options.scale ?? DEFAULT_TICKET_PRIORITY_SCALE);
  const layerDependencies = Layer.mergeAll(
    layerOrchestrator,
    layerPriorities,
    Layer.succeed(
      JiraConnection.JiraConnection,
      JiraConnection.JiraConnection.of({
        site: Ref.get(connected).pipe(
          Effect.map((on) =>
            on ? Option.some({ origin: SITE, hostname: "acme.atlassian.net" }) : Option.none(),
          ),
        ),
        isConnected: Ref.get(connected),
        browseUrlForKey: () => Effect.succeedNone,
        legacyStatus: Effect.die("unused by the ticket tools"),
      }),
    ),
    Layer.succeed(
      IssuePriorityScale.IssuePriorityScale,
      IssuePriorityScale.IssuePriorityScale.of({
        scale: Ref.get(scale),
        stream: Stream.empty,
        refresh: Effect.void,
        lastReadAtMillis: Effect.succeedNone,
      }),
    ),
    McpToolAccessTestkit.liveThreadsLayer,
  );
  // One build, so the tools, the seed and the assertions all see the same database.
  const shared = yield* Layer.build(layerDependencies);
  const toolkit = yield* TicketsToolkit.pipe(
    Effect.provide(
      McpToolAccess.HandlersLayer.layer(TicketsHandlers.layer).pipe(
        Layer.provide(Layer.succeedContext(shared)),
      ),
    ),
  );
  const call = <Name extends keyof typeof TicketsToolkit.tools>(
    name: Name,
    params: Parameters<typeof toolkit.handle<Name>>[1],
    scope: McpInvocationContext.McpInvocationScope = invocation,
  ) =>
    toolkit.handle(name, params).pipe(
      Stream.unwrap,
      Stream.runCollect,
      Effect.map(
        (chunk) => chunk.at(-1)!.result as Tool.Success<(typeof TicketsToolkit.tools)[Name]>,
      ),
      Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
      Effect.provideContext(shared),
    );
  const priorityOf = (threadId: ThreadId) =>
    Orchestrator.OrchestratorV2.pipe(
      Effect.flatMap((engine) => engine.getThreadShell(threadId)),
      Effect.map((shell) => shell?.priority),
      Effect.provideContext(shared),
    );
  return { call, connected, scale, priorityOf, shared };
});

let commandCounter = 0;
const nextCommandId = (tag: string) =>
  CommandId.make(`ticket-tools-test:${tag}:${++commandCounter}`);

const seed = Effect.gen(function* () {
  const projects = yield* ProjectStore.ProjectStoreV2;
  yield* projects.apply({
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
      title: "Ticket tools",
      workspaceRoot: "/workspace/ticket-tools",
      defaultModelSelection: null,
      scripts: [],
      createdAt: "2026-11-01T00:00:00.000Z",
      updatedAt: "2026-11-01T00:00:00.000Z",
    },
  });
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  for (const threadId of [THREAD_ID, OTHER_THREAD_ID]) {
    yield* orchestrator.dispatch({
      type: "thread.create",
      createdBy: "user",
      creationSource: "web",
      commandId: nextCommandId("create"),
      threadId,
      projectId: PROJECT_ID,
      title: threadId,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
    });
  }
});

const run = <A, E>(
  options: Parameters<typeof makeHarness>[0],
  body: (harness: Effect.Success<ReturnType<typeof makeHarness>>) => Effect.Effect<A, E, never>,
) =>
  Effect.gen(function* () {
    const harness = yield* makeHarness(options);
    yield* seed.pipe(Effect.provideContext(harness.shared));
    return yield* body(harness);
  }).pipe(Effect.scoped);

describe("ticket toolkit handlers", () => {
  describe("set_thread_priority", () => {
    it.effect("sets the agent's provisional priority from a name, listing the scale", () =>
      run({}, (harness) =>
        Effect.gen(function* () {
          const result = yield* harness.call("set_thread_priority", { priority: "high" });
          expect(result).toEqual({
            source: "agent",
            priority: { id: "default:high", name: "High" },
            changed: true,
            scale: ["Highest", "High", "Medium", "Low", "Lowest"],
          });
          expect(yield* harness.priorityOf(THREAD_ID)).toEqual({
            user: null,
            agent: { id: "default:high", name: "High" },
          });
        }),
      ),
    );

    it.effect("writes the user's priority only with userRequested", () =>
      run({}, (harness) =>
        Effect.gen(function* () {
          const result = yield* harness.call("set_thread_priority", {
            priority: "Low",
            userRequested: true,
          });
          expect(result).toMatchObject({ source: "user", priority: { name: "Low" } });
          yield* harness.call("set_thread_priority", { priority: "High", userRequested: false });
          expect(yield* harness.priorityOf(THREAD_ID)).toMatchObject({
            user: { name: "Low" },
            agent: { name: "High" },
          });
        }),
      ),
    );

    it.effect("resolves a name or id on a custom scale", () =>
      run({ scale: BLOCKER_SCALE }, (harness) =>
        Effect.gen(function* () {
          const byId = yield* harness.call("set_thread_priority", { priority: "10002" });
          expect(byId).toMatchObject({
            priority: { id: "10002", name: "Critical" },
            scale: ["Blocker", "Critical", "Major"],
          });
          const byName = yield* harness.call("set_thread_priority", { priority: "major" });
          expect(byName.priority).toEqual({ id: "10003", name: "Major" });
          // Threads store the priority alone, never the scale's glyph.
          expect(yield* harness.priorityOf(THREAD_ID)).toEqual({
            user: null,
            agent: { id: "10003", name: "Major" },
          });
        }),
      ),
    );

    it.effect("fails with the valid names for a priority off the scale", () =>
      run({ scale: BLOCKER_SCALE }, (harness) =>
        Effect.gen(function* () {
          const error = yield* harness
            .call("set_thread_priority", { priority: "urgent" })
            .pipe(Effect.flip);
          expect(error).toMatchObject({
            _tag: "TicketPriorityUnknownError",
            priority: "urgent",
            scale: ["Blocker", "Critical", "Major"],
          });
          expect(error.message).toContain("Blocker, Critical, Major");
          expect(yield* harness.priorityOf(THREAD_ID)).toBeUndefined();
        }),
      ),
    );

    it.effect("clears the agent value, or the user value with userRequested", () =>
      run({}, (harness) =>
        Effect.gen(function* () {
          yield* harness.call("set_thread_priority", { priority: "High" });
          yield* harness.call("set_thread_priority", { priority: "Low", userRequested: true });
          expect(yield* harness.call("set_thread_priority", { priority: null })).toMatchObject({
            source: "agent",
            priority: null,
            changed: true,
          });
          expect(yield* harness.priorityOf(THREAD_ID)).toMatchObject({
            user: { name: "Low" },
            agent: null,
          });
          expect(
            yield* harness.call("set_thread_priority", { priority: null, userRequested: true }),
          ).toMatchObject({ source: "user", priority: null });
          expect(yield* harness.priorityOf(THREAD_ID)).toBeUndefined();
        }),
      ),
    );

    it.effect("reports an unchanged value without an error", () =>
      run({}, (harness) =>
        Effect.gen(function* () {
          const first = yield* harness.call("set_thread_priority", { priority: "High" });
          const again = yield* harness.call("set_thread_priority", { priority: "High" });
          expect([first.changed, again.changed]).toEqual([true, false]);
        }),
      ),
    );

    it.effect("sets the priority of an explicit thread", () =>
      run({}, (harness) =>
        Effect.gen(function* () {
          yield* harness.call("set_thread_priority", {
            threadId: OTHER_THREAD_ID,
            priority: "Low",
          });
          expect(yield* harness.priorityOf(OTHER_THREAD_ID)).toMatchObject({
            agent: { name: "Low" },
          });
          expect(yield* harness.priorityOf(THREAD_ID)).toBeUndefined();
        }),
      ),
    );

    it.effect("needs a thread when the caller has none", () =>
      run({}, (harness) =>
        Effect.gen(function* () {
          const error = yield* harness
            .call("set_thread_priority", { priority: "High" }, { ...invocation, thread: undefined })
            .pipe(Effect.flip);
          expect(error._tag).toBe("TicketThreadRequiredError");
        }),
      ),
    );

    it.effect("reports an unknown thread", () =>
      run({}, (harness) =>
        Effect.gen(function* () {
          const error = yield* harness
            .call("set_thread_priority", { threadId: ThreadId.make("missing"), priority: "High" })
            .pipe(Effect.flip);
          expect(error).toMatchObject({ _tag: "OrchestratorMcpFailure", code: "thread_not_found" });
        }),
      ),
    );

    it.effect("fails while Jira is not connected, including after the tool list was fetched", () =>
      run({}, (harness) =>
        Effect.gen(function* () {
          yield* harness.call("set_thread_priority", { priority: "High" });
          yield* Ref.set(harness.connected, false);
          const error = yield* harness
            .call("set_thread_priority", { priority: "Low" })
            .pipe(Effect.flip);
          expect(error._tag).toBe("TicketTrackerNotConfiguredError");
          expect(yield* harness.priorityOf(THREAD_ID)).toMatchObject({ agent: { name: "High" } });
        }),
      ),
    );

    it.effect(
      "allows a narrower runtime-mode caller to set priority on a full-access thread, but not in plan mode or read-only",
      () =>
        run({}, (harness) =>
          Effect.gen(function* () {
            const autoClient: McpInvocationContext.McpInvocationScope = {
              ...invocation,
              thread: undefined,
              client: { sessionId: "client-auto", label: "Auto client", access: "auto" },
            };
            const planClient: McpInvocationContext.McpInvocationScope = {
              ...autoClient,
              client: {
                ...autoClient.client!,
                narrowedTo: { runtimeMode: "auto", interactionMode: "plan" },
              },
            };
            const readOnlyClient: McpInvocationContext.McpInvocationScope = {
              ...invocation,
              thread: undefined,
              client: { sessionId: "client-ro", label: "Read-only client", access: "read-only" },
            };

            expect(
              yield* harness.call(
                "set_thread_priority",
                { threadId: OTHER_THREAD_ID, priority: "High" },
                autoClient,
              ),
            ).toMatchObject({ priority: { name: "High" } });
            expect(
              yield* harness
                .call(
                  "set_thread_priority",
                  { threadId: OTHER_THREAD_ID, priority: "Low" },
                  planClient,
                )
                .pipe(Effect.flip),
            ).toMatchObject({
              _tag: "OrchestratorMcpFailure",
              code: "interaction_mode_escalation_denied",
            });
            expect(
              yield* harness
                .call(
                  "set_thread_priority",
                  { threadId: OTHER_THREAD_ID, priority: "Low" },
                  readOnlyClient,
                )
                .pipe(Effect.flip),
            ).toMatchObject({ _tag: "OrchestratorMcpFailure", code: "capability_denied" });
          }),
        ),
    );
  });

  it("offers only set_thread_priority", () => {
    expect(Object.keys(TicketsToolkit.tools)).toEqual(["set_thread_priority"]);
  });
});
