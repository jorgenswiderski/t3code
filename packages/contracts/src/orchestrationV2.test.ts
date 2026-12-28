import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

import {
  EnvironmentId,
  MessageId,
  NodeId,
  PlanId,
  ProviderInstanceId,
  RunAttemptId,
  RunId,
  ScheduledTaskId,
  ThreadId,
  TrimmedNonEmptyString,
  TurnItemId,
} from "./index.ts";
import {
  latestProviderTurnForAttempt,
  repositoryRewindCheckpoint,
  OrchestrationV2AppThreadJson,
  OrchestrationV2Command,
  OrchestrationV2ProviderCapabilities,
  OrchestrationV2ProviderThread,
  OrchestrationV2ProviderThreadJson,
  OrchestrationV2RpcSchemas,
  OrchestrationV2DomainEventJson,
  OrchestrationV2ThreadShellJson,
  OrchestrationV2ShellStreamItem,
  OrchestrationV2SubscribeThreadInput,
  OrchestrationV2ThreadHistoryPage,
  OrchestrationV2ProviderTurnTokenUsage,
  OrchestrationV2ThreadShell,
  OrchestrationV2TurnItem,
  OrchestrationV2TurnItemJson,
  withMessageSenderNote,
} from "./orchestrationV2.ts";
import { ThreadIssueKey, ThreadIssueLink, ThreadIssueLinkSource } from "./issue.ts";
import { IsoDateTime, ProjectId } from "./baseSchemas.ts";
import { EMPTY_THREAD_PRIORITY } from "./threadTicket.ts";

const now = DateTime.makeUnsafe("2026-04-20T00:00:00.000Z");

const decodeOrchestrationV2TurnItemJson = Schema.decodeUnknownSync(OrchestrationV2TurnItemJson);
const encodeOrchestrationV2TurnItemJson = Schema.encodeSync(OrchestrationV2TurnItemJson);
const decodeOrchestrationV2ProviderThreadJson = Schema.decodeUnknownSync(
  OrchestrationV2ProviderThreadJson,
);
const encodeOrchestrationV2ProviderThreadJson = Schema.encodeSync(
  OrchestrationV2ProviderThreadJson,
);
const decodeOrchestrationV2ProviderThread = Schema.decodeUnknownSync(OrchestrationV2ProviderThread);
const decodeOrchestrationV2ThreadShell = Schema.decodeUnknownSync(OrchestrationV2ThreadShell);
const decodeThreadShellJson = Schema.decodeUnknownSync(OrchestrationV2ThreadShellJson);
const decodeTokenUsage = Schema.decodeUnknownSync(OrchestrationV2ProviderTurnTokenUsage);
const decodeOrchestrationV2Command = Schema.decodeUnknownSync(OrchestrationV2Command);
const decodeOrchestrationV2ProviderCapabilities = Schema.decodeUnknownSync(
  OrchestrationV2ProviderCapabilities,
);

describe("orchestration V2 contracts", () => {
  it("decodes thread event types from a newer server as skippable items", () => {
    const decodeWireItems = Schema.decodeUnknownSync(
      Schema.toCodecJson(Schema.Array(OrchestrationV2RpcSchemas.subscribeThread.output)),
    );
    const detached = (id: string, sequence: number) => ({
      kind: "event",
      sequence,
      event: {
        id,
        type: "provider-session.detached",
        threadId: "thread-1",
        occurredAt: DateTime.formatIso(now),
        payload: { providerSessionId: "provider-session-1", detachedAt: DateTime.formatIso(now) },
      },
    });

    const items = decodeWireItems([
      detached("event-1", 1),
      {
        kind: "event",
        sequence: 2,
        event: {
          id: "event-2",
          type: "run.from-a-future-server",
          threadId: "thread-1",
          occurredAt: DateTime.formatIso(now),
          payload: { runId: "run-1" },
        },
      },
      detached("event-3", 3),
    ]);

    expect(items.map((item) => item.kind)).toEqual(["event", "unknown-event", "event"]);
    expect(items[1]).toEqual({
      kind: "unknown-event",
      sequence: 2,
      eventType: "run.from-a-future-server",
    });
    expect(() =>
      decodeWireItems([
        { ...detached("event-4", 4), event: { ...detached("event-4", 4).event, payload: {} } },
      ]),
    ).toThrow();
  });

  it("skips turn item types from a newer server in snapshots and turn-item events", () => {
    const decodeWireItems = Schema.decodeUnknownSync(
      Schema.toCodecJson(Schema.Array(OrchestrationV2RpcSchemas.subscribeThread.output)),
    );
    const decodeHistoryPage = Schema.decodeUnknownSync(
      Schema.toCodecJson(OrchestrationV2ThreadHistoryPage),
    );
    const item = (id: string, type: string, extra: Record<string, unknown>) => ({
      id,
      type,
      threadId: "thread-1",
      runId: null,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 1,
      status: "completed",
      title: null,
      startedAt: null,
      completedAt: null,
      updatedAt: DateTime.formatIso(now),
      ...extra,
    });
    const known = item("item-known", "system_notice", { message: "Hello" });
    const future = item("item-future", "hologram", { beam: "ref-1" });
    const projected = (position: number, turnItem: { readonly id: string }) => ({
      position,
      visibility: "local",
      sourceThreadId: "thread-1",
      sourceItemId: turnItem.id,
      item: turnItem,
    });
    const projection = {
      thread: {
        createdBy: "user",
        creationSource: "web",
        id: "thread-1",
        projectId: "project-1",
        title: "Thread",
        providerInstanceId: "codex",
        modelSelection: { instanceId: "codex", model: "gpt-5-codex" },
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        activeProviderThreadId: null,
        lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: "thread-1" },
        forkedFrom: null,
        createdAt: DateTime.formatIso(now),
        updatedAt: DateTime.formatIso(now),
        archivedAt: null,
        deletedAt: null,
      },
      runs: [],
      attempts: [],
      nodes: [],
      subagents: [],
      providerSessions: [],
      providerThreads: [],
      providerTurns: [],
      runtimeRequests: [],
      messages: [],
      plans: [],
      turnItems: [future, known],
      checkpointScopes: [],
      checkpoints: [],
      contextHandoffs: [],
      contextTransfers: [],
      visibleTurnItems: [projected(0, future), projected(1, known)],
      updatedAt: DateTime.formatIso(now),
    };
    const turnItemEvent = (sequence: number, payload: unknown) => ({
      kind: "event",
      sequence,
      event: {
        id: `event-${sequence}`,
        type: "turn-item.updated",
        threadId: "thread-1",
        occurredAt: DateTime.formatIso(now),
        payload,
      },
    });

    const [snapshot, futureEvent, knownEvent] = decodeWireItems([
      { kind: "snapshot", snapshotSequence: 1, projection },
      turnItemEvent(2, future),
      turnItemEvent(3, known),
    ]);

    expect(snapshot).toMatchObject({ kind: "snapshot" });
    if (snapshot?.kind !== "snapshot") throw new Error("expected a snapshot");
    expect(snapshot.projection.turnItems.map((turnItem) => turnItem.id)).toEqual(["item-known"]);
    expect(snapshot.projection.visibleTurnItems.map((row) => row.item.id)).toEqual(["item-known"]);
    // The same snapshot with an ID table: refs resolve before unknown items are skipped.
    const tabled = (turnItem: { readonly id: string }, ref: number) => ({ ...turnItem, id: ref });
    const [tabledSnapshot] = decodeWireItems([
      {
        kind: "snapshot",
        snapshotSequence: 1,
        projection: {
          ...projection,
          turnItems: [tabled(future, 0), tabled(known, 1)],
          visibleTurnItems: [
            { ...projected(0, future), sourceItemId: 0, item: tabled(future, 0) },
            { ...projected(1, known), sourceItemId: 1, item: tabled(known, 1) },
          ],
        },
        ids: ["item-future", "item-known"],
      },
    ]);
    expect(tabledSnapshot).toEqual(snapshot);
    expect(futureEvent).toEqual({
      kind: "unknown-event",
      sequence: 2,
      eventType: "turn-item.updated",
    });
    expect(knownEvent).toMatchObject({
      kind: "event",
      event: { type: "turn-item.updated", payload: { id: "item-known", type: "system_notice" } },
    });
    expect(
      decodeHistoryPage({
        snapshotSequence: 1,
        items: [projected(0, future), projected(1, known)],
        nextCursor: null,
        hasMoreHistory: false,
      }).items.map((row) => row.item.id),
    ).toEqual(["item-known"]);

    const broken = item("item-broken", "system_notice", {});
    expect(() => decodeWireItems([turnItemEvent(4, broken)])).toThrow();
    expect(() =>
      decodeWireItems([
        {
          kind: "snapshot",
          snapshotSequence: 1,
          projection: { ...projection, turnItems: [broken] },
        },
      ]),
    ).toThrow();
  });

  it("keeps shell synchronized completion markers wire-compatible across old and new peers", () => {
    const codec = Schema.toCodecJson(OrchestrationV2ShellStreamItem);
    const encode = Schema.encodeSync(codec);
    const decode = Schema.decodeUnknownSync(codec);
    const decodeLegacy = Schema.decodeUnknownSync(
      Schema.toCodecJson(
        Schema.Union([
          Schema.Struct({ kind: Schema.Literal("synchronized") }),
          Schema.Struct({ kind: Schema.Literal("snapshot-required") }),
        ]),
      ),
    );

    // New server -> new client & old client.
    const withSequence = encode({ kind: "synchronized", throughSequence: 10_900 });
    expect(withSequence).toEqual({ kind: "synchronized", throughSequence: 10_900 });
    expect(decode(withSequence)).toEqual({ kind: "synchronized", throughSequence: 10_900 });
    expect(decodeLegacy(withSequence)).toEqual({ kind: "synchronized" });

    // Old server -> new client & old client.
    const bare = encode({ kind: "synchronized" });
    expect(bare).toEqual({ kind: "synchronized" });
    expect(decode(bare)).toEqual({ kind: "synchronized" });
    expect(decodeLegacy(bare)).toEqual({ kind: "synchronized" });

    expect(() => decode({ kind: "synchronized", throughSequence: -1 })).toThrow();
  });

  it("decodes persisted capability snapshots that predate runtimePolicy", () => {
    const legacyCapabilities = {
      sessions: {
        supportsMultipleProviderThreadsPerSession: false,
        supportsModelSwitchInSession: false,
        supportsProviderSwitchingViaHandoff: true,
        supportsRuntimeModeSwitchInSession: false,
        pendingRequestsSurviveRestart: false,
      },
      threads: {
        canCreateEmptyThread: true,
        canReadThreadSnapshot: false,
        canRollbackThread: true,
        canForkThread: false,
        canForkFromTurn: false,
        canForkFromSubagentThread: false,
        exposesNativeThreadId: true,
      },
      turns: {
        exposesNativeTurnId: false,
        emitsTurnStarted: true,
        emitsTurnCompleted: true,
        supportsInterrupt: true,
        supportsActiveSteering: false,
        supportsSteeringByInterruptRestart: true,
        supportsQueuedMessages: true,
        terminalStatusQuality: "strong",
      },
      streaming: {
        streamsAssistantText: true,
        streamsReasoning: true,
        streamsToolOutput: true,
        streamsPlanText: false,
        emitsMessageCompleted: true,
      },
      tools: {
        exposesToolItemIds: true,
        emitsToolStarted: true,
        emitsToolCompleted: true,
        emitsToolOutput: true,
        supportsMcpTools: false,
        supportsDynamicToolCallbacks: false,
      },
      approvals: {
        supportsCommandApproval: true,
        supportsFileReadApproval: true,
        supportsFileChangeApproval: true,
        supportsApplyPatchApproval: false,
        approvalsHaveNativeRequestIds: false,
        approvalCallbacksAreLiveOnly: true,
        approvalsCanOriginateFromSubagents: false,
      },
      planning: {
        emitsPlanUpdated: true,
        emitsTodoList: true,
        emitsProposedPlan: false,
        supportsStructuredQuestions: true,
        planDeltasHaveItemIds: false,
      },
      subagents: {
        supportsSubagents: false,
        exposesSubagentThreadIds: false,
        emitsSubagentLifecycle: false,
        canWaitForSubagents: false,
        canCloseSubagents: false,
        canForkSubagentThread: false,
      },
      context: {
        acceptsSystemContext: false,
        acceptsDeveloperContext: false,
        acceptsSyntheticUserContext: true,
        canGenerateSummaries: true,
        canConsumeHandoffSummaries: true,
        supportsDeltaHandoff: true,
        supportsFullThreadHandoff: true,
        maxRecommendedHandoffChars: null,
      },
      checkpointing: {
        appCanCheckpointFilesystem: true,
        supportsNestedCheckpointScopes: true,
        providerCanRollbackConversation: true,
        providerRollbackReturnsSnapshot: true,
        providerCanReadConversationSnapshot: false,
      },
      identity: {
        nativeThreadIds: "strong",
        nativeTurnIds: "weak",
        nativeItemIds: "weak",
        nativeRequestIds: "weak",
      },
    };

    const decoded = decodeOrchestrationV2ProviderCapabilities(legacyCapabilities);
    expect(decoded.runtimePolicy).toEqual({ enforcement: "client-boundary" });

    const explicit = decodeOrchestrationV2ProviderCapabilities({
      ...legacyCapabilities,
      runtimePolicy: { enforcement: "native" },
    });
    expect(explicit.runtimePolicy).toEqual({ enforcement: "native" });
  });

  it("decodes historical provider-thread JSON without pendingBackgroundTasks as empty roster", () => {
    const providerThread = decodeOrchestrationV2ProviderThreadJson({
      id: "provider-thread-1",
      driver: "claude",
      providerInstanceId: "claudeAgent",
      providerSessionId: "provider-session-1",
      appThreadId: "thread-1",
      ownerNodeId: null,
      nativeThreadRef: {
        driver: "claude",
        nativeId: "native-session-1",
        strength: "strong",
      },
      nativeConversationHeadRef: null,
      status: "idle",
      firstRunOrdinal: 1,
      lastRunOrdinal: 1,
      handoffIds: [],
      forkedFrom: null,
      createdAt: "2026-04-20T00:00:00.000Z",
      updatedAt: "2026-04-20T00:00:00.000Z",
    });

    expect(providerThread.pendingBackgroundTasks).toEqual([]);
    expect(providerThread.contextUsage).toBeNull();
    expect(providerThread.nativeMetadata).toBeNull();

    const runtimeThread = decodeOrchestrationV2ProviderThread({
      id: "provider-thread-2",
      driver: "claude",
      providerInstanceId: "claudeAgent",
      providerSessionId: null,
      appThreadId: "thread-2",
      ownerNodeId: null,
      nativeThreadRef: null,
      nativeConversationHeadRef: null,
      status: "idle",
      firstRunOrdinal: null,
      lastRunOrdinal: null,
      handoffIds: [],
      forkedFrom: null,
      createdAt: now,
      updatedAt: now,
    });
    expect(runtimeThread.pendingBackgroundTasks).toEqual([]);
    expect(runtimeThread.contextUsage).toBeNull();
    expect(runtimeThread.nativeMetadata).toBeNull();
  });
});

describe("thread token usage", () => {
  it("carries request identity on token usage and the latest token usage on the shell", () => {
    const usage = {
      usedTokens: 380000,
      maxTokens: 1000000,
      promptCacheTtlMs: 3600000,
      requestIdentity: { model: "claude-opus-5-5", effort: "high", fastMode: false },
      updatedAt: "2026-10-11T10:00:00.000Z",
    };
    const baseShell = {
      createdBy: "user",
      creationSource: "web",
      id: "thread-1",
      projectId: "project-1",
      title: "Thread",
      providerInstanceId: "claudeAgent",
      modelSelection: {
        instanceId: ProviderInstanceId.make("claudeAgent"),
        model: "claude-sonnet",
      },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      lineage: {
        parentThreadId: null,
        relationshipToParent: null,
        rootThreadId: "thread-1",
      },
      forkedFrom: null,
      activeProviderThreadId: "provider-thread-1",
      latestRunId: "run-1",
      activeRunId: null,
      status: "completed",
      pendingRuntimeRequest: null,
      latestVisibleMessage: null,
      latestUserMessageAt: null,
      hasActionableProposedPlan: false,
      itemCount: 0,
      visibleItemCount: 0,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      deletedAt: null,
    };

    expect(
      "requestIdentity" in decodeTokenUsage({ usedTokens: 10, updatedAt: usage.updatedAt }),
    ).toBe(false);
    expect(decodeTokenUsage(usage)).toEqual(usage);
    expect(decodeTokenUsage({ ...usage, requestIdentity: {} }).requestIdentity).toEqual({});
    expect(
      decodeTokenUsage({ ...usage, requestIdentity: { model: " claude-opus-5-5 " } })
        .requestIdentity,
    ).toEqual({ model: "claude-opus-5-5" });
    expect(() => decodeTokenUsage({ ...usage, requestIdentity: { effort: "  " } })).toThrow();

    expect(decodeOrchestrationV2ThreadShell(baseShell).latestTokenUsage).toBeUndefined();
    expect(
      decodeOrchestrationV2ThreadShell({ ...baseShell, latestTokenUsage: null }).latestTokenUsage,
    ).toBeNull();
    expect(
      decodeOrchestrationV2ThreadShell({ ...baseShell, latestTokenUsage: usage }).latestTokenUsage,
    ).toEqual(usage);
    expect(
      decodeThreadShellJson({
        ...baseShell,
        createdAt: "2026-10-11T00:00:00.000Z",
        updatedAt: "2026-10-11T00:00:00.000Z",
        latestTokenUsage: usage,
      }).latestTokenUsage,
    ).toEqual(usage);
  });
});

describe("background work kinds from older or newer servers", () => {
  const storedNotification = (source: unknown) => ({
    id: "notification",
    threadId: "parent",
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status: "completed",
    title: null,
    startedAt: null,
    completedAt: null,
    updatedAt: "2026-09-09T00:00:00.000Z",
    type: "notification",
    outcome: "completed",
    summary: "Background activity updated",
    source,
  });

  it("decodes notification sources stored before specific kinds existed", () => {
    const sourceOf = (source: unknown) => {
      const item = decodeOrchestrationV2TurnItemJson(storedNotification(source));
      return item.type === "notification" ? item.source : undefined;
    };
    expect(
      sourceOf({ kind: "background_task", nativeRef: { driver: "claude", nativeId: "task-1" } }),
    ).toEqual({ kind: "background_task" });
    expect(sourceOf({ kind: "background_command" })).toEqual({ kind: "command" });
    expect(sourceOf({ kind: "monitor" })).toEqual({ kind: "monitor" });
  });

  it("sends and stores sources that clients from before specific kinds still decode", () => {
    const PreSpecificKindsNotification = Schema.Struct({
      type: Schema.Literal("notification"),
      source: Schema.Union([
        Schema.Struct({ kind: Schema.Literal("delegated_task"), taskIds: Schema.Array(NodeId) }),
        Schema.Struct({
          kind: Schema.Literals(["background_task", "background_command", "monitor"]),
          nativeRef: Schema.optional(Schema.Unknown),
        }),
      ]),
      outcome: Schema.Literals(["completed", "failed", "cancelled", "updated", "unknown"]),
      summary: Schema.String,
      detail: Schema.optional(Schema.String),
    });
    const decodePreSpecificKinds = Schema.decodeUnknownSync(PreSpecificKindsNotification);
    const sendOverWire = Schema.encodeSync(Schema.toCodecJson(OrchestrationV2TurnItem));
    const cases = [
      [{ kind: "subagent", childThreadId: "child" }, { kind: "background_task" }],
      [{ kind: "subagent" }, { kind: "background_task" }],
      [{ kind: "command" }, { kind: "background_command" }],
      [{ kind: "monitor" }, { kind: "monitor" }],
      [{ kind: "background_task" }, { kind: "background_task" }],
      [
        { kind: "delegated_task", taskIds: ["task-1"], childThreadId: "child" },
        { kind: "delegated_task", taskIds: ["task-1"] },
      ],
    ] as const;
    for (const [source, preSpecificKindsSource] of cases) {
      const item = decodeOrchestrationV2TurnItemJson(storedNotification(source));
      for (const encoded of [encodeOrchestrationV2TurnItemJson(item), sendOverWire(item)]) {
        expect(decodePreSpecificKinds(encoded).source).toEqual(preSpecificKindsSource);
        expect(decodeOrchestrationV2TurnItemJson(encoded)).toEqual(item);
      }
      expect(item).toMatchObject({ source });
    }
  });

  it("decodes a notification source kind from a newer server as generic background work", () => {
    const item = decodeOrchestrationV2TurnItemJson(
      storedNotification({ kind: "workflow", workflowId: "wf-1" }),
    );
    expect(item).toMatchObject({ type: "notification", source: { kind: "background_task" } });
  });

  it("decodes rosters stored before kinds existed, and kinds from a newer server, as generic tasks", () => {
    const providerThread = decodeOrchestrationV2ProviderThreadJson({
      id: "provider-thread-1",
      driver: "claude",
      providerInstanceId: "claudeAgent",
      providerSessionId: null,
      appThreadId: "thread-1",
      ownerNodeId: null,
      nativeThreadRef: null,
      nativeConversationHeadRef: null,
      status: "idle",
      firstRunOrdinal: 1,
      lastRunOrdinal: 1,
      handoffIds: [],
      forkedFrom: null,
      createdAt: "2026-04-20T00:00:00.000Z",
      updatedAt: "2026-04-20T00:00:00.000Z",
      pendingBackgroundTasks: [
        { taskId: "bg-1", description: "Background sleep", taskType: "local_bash" },
        { taskId: "bg-2" },
        {
          taskId: "bg-3",
          description: "Nightly",
          kind: "workflow",
          runId: "run-1",
          schedule: "0 3 * * *",
        },
        { taskId: "bg-4", description: "npm test", kind: "command" },
        { taskId: "bg-5", kind: "subagent", childThreadId: "thread-child" },
        { taskId: "bg-6", kind: "subagent", providerInstanceId: "claudeAgent" },
      ],
    });
    expect(providerThread.pendingBackgroundTasks).toEqual([
      { taskId: "bg-1", description: "Background sleep", kind: "background_task" },
      { taskId: "bg-2", kind: "background_task" },
      { taskId: "bg-3", description: "Nightly", kind: "background_task", runId: "run-1" },
      { taskId: "bg-4", description: "npm test", kind: "command" },
      { taskId: "bg-5", kind: "subagent", childThreadId: "thread-child" },
      { taskId: "bg-6", kind: "subagent", providerInstanceId: "claudeAgent" },
    ]);
    const encoded = encodeOrchestrationV2ProviderThreadJson(providerThread).pendingBackgroundTasks;
    expect(encoded).toEqual(providerThread.pendingBackgroundTasks);
    const decodePreKindsRoster = Schema.decodeUnknownSync(
      Schema.Array(
        Schema.Struct({
          taskId: TrimmedNonEmptyString,
          description: Schema.optional(TrimmedNonEmptyString),
          taskType: Schema.optional(TrimmedNonEmptyString),
        }),
      ),
    );
    expect(decodePreKindsRoster(encoded).map((task) => task.taskId)).toEqual([
      "bg-1",
      "bg-2",
      "bg-3",
      "bg-4",
      "bg-5",
      "bg-6",
    ]);
    expect(() =>
      decodeOrchestrationV2ProviderThreadJson({
        ...encodeOrchestrationV2ProviderThreadJson(providerThread),
        pendingBackgroundTasks: [{ taskId: "", kind: "command" }],
      }),
    ).toThrow();
  });
});

describe("latestProviderTurnForAttempt", () => {
  it("returns the attempt's highest-ordinal turn, as a Codex goal run spans several", () => {
    const turns = [
      { id: "first", runAttemptId: RunAttemptId.make("goal-attempt"), ordinal: 3 },
      { id: "other", runAttemptId: RunAttemptId.make("other-attempt"), ordinal: 9 },
      { id: "last", runAttemptId: RunAttemptId.make("goal-attempt"), ordinal: 5 },
      { id: "subagent", runAttemptId: null, ordinal: 7 },
    ];
    expect(latestProviderTurnForAttempt(turns, RunAttemptId.make("goal-attempt"))?.id).toBe("last");
    expect(latestProviderTurnForAttempt(turns, null)).toBeUndefined();
  });
});

describe("per-thread auto-compact", () => {
  const decodeAppThreadJson = Schema.decodeUnknownSync(OrchestrationV2AppThreadJson);
  const encodeAppThreadJson = Schema.encodeSync(OrchestrationV2AppThreadJson);
  const decodeDomainEventJson = Schema.decodeUnknownSync(OrchestrationV2DomainEventJson);
  const threadJson = {
    createdBy: "user",
    creationSource: "web",
    id: "thread-1",
    projectId: "project-1",
    title: "Thread",
    providerInstanceId: "codex",
    modelSelection: { instanceId: "codex", model: "gpt-5-codex" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: "thread-1" },
    forkedFrom: null,
    createdAt: "2026-04-20T00:00:00.000Z",
    updatedAt: "2026-04-20T00:00:00.000Z",
    archivedAt: null,
    deletedAt: null,
  };
  const providerThreadJson = {
    id: "provider-thread-1",
    driver: "claude",
    providerInstanceId: "claudeAgent",
    providerSessionId: "provider-session-1",
    appThreadId: "thread-1",
    ownerNodeId: null,
    nativeThreadRef: null,
    nativeConversationHeadRef: null,
    status: "idle",
    firstRunOrdinal: 1,
    lastRunOrdinal: 1,
    handoffIds: [],
    forkedFrom: null,
    createdAt: "2026-04-20T00:00:00.000Z",
    updatedAt: "2026-04-20T00:00:00.000Z",
  };

  it("decodes a pre-change thread payload as Default", () => {
    expect(decodeAppThreadJson(threadJson).autoCompactTokens).toBeUndefined();
  });

  it("round-trips a stored value", () => {
    const thread = decodeAppThreadJson({ ...threadJson, autoCompactTokens: 300000 });
    expect(thread.autoCompactTokens).toBe(300000);
    expect(encodeAppThreadJson(thread).autoCompactTokens).toBe(300000);
  });

  it.each([9999, 10000001, 250000.5])("rejects values outside the sanity bound (%s)", (value) => {
    expect(() => decodeAppThreadJson({ ...threadJson, autoCompactTokens: value })).toThrow();
  });

  it("decodes the set command with null", () => {
    const command = decodeOrchestrationV2Command({
      type: "thread.auto-compact.set",
      commandId: "command-1",
      threadId: "thread-1",
      autoCompactTokens: null,
    });
    expect(command.type).toBe("thread.auto-compact.set");
  });

  it("decodes the new event in the JSON union", () => {
    const event = decodeDomainEventJson({
      id: "event-1",
      type: "thread.auto-compact-updated",
      threadId: "thread-1",
      occurredAt: "2026-04-20T00:00:00.000Z",
      payload: { ...threadJson, autoCompactTokens: 200000 },
    });
    expect(event.type).toBe("thread.auto-compact-updated");
  });

  it("decodes a pre-change provider thread with applied = null", () => {
    expect(
      decodeOrchestrationV2ProviderThreadJson(providerThreadJson).appliedAutoCompact,
    ).toBeNull();
  });

  it("decodes an applied report with a null token count", () => {
    expect(
      decodeOrchestrationV2ProviderThreadJson({
        ...providerThreadJson,
        appliedAutoCompact: { tokens: null },
      }).appliedAutoCompact,
    ).toEqual({ tokens: null });
  });
});

describe("thread tickets and priority", () => {
  const decodeAppThreadJson = Schema.decodeUnknownSync(OrchestrationV2AppThreadJson);
  const decodeDomainEventJson = Schema.decodeUnknownSync(OrchestrationV2DomainEventJson);
  const threadJson = {
    createdBy: "user",
    creationSource: "web",
    id: "thread-1",
    projectId: "project-1",
    title: "Thread",
    providerInstanceId: "codex",
    modelSelection: { instanceId: "codex", model: "gpt-5-codex" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: "thread-1" },
    forkedFrom: null,
    createdAt: "2026-04-20T00:00:00.000Z",
    updatedAt: "2026-04-20T00:00:00.000Z",
    archivedAt: null,
    deletedAt: null,
  };
  const link = {
    tracker: "jira",
    key: "PROJ-1",
    url: "https://acme.atlassian.net/browse/PROJ-1",
    source: "manual",
    linkedAt: "2026-04-20T00:00:00.000Z",
    snapshot: null,
    syncError: null,
  };

  it("decodes old threads as absent and unreadable values as empty", () => {
    const old = decodeAppThreadJson(threadJson);
    expect(old.ticketLinks).toBeUndefined();
    expect(old.priority).toBeUndefined();

    const newer = decodeAppThreadJson({
      ...threadJson,
      ticketLinks: [{ ...link, source: "jira-epic" }],
      priority: "high",
    });
    expect(newer.ticketLinks).toEqual([]);
    expect(newer.priority).toEqual(EMPTY_THREAD_PRIORITY);
  });

  it("accepts the priority commands", () => {
    const base = { commandId: "command-1", threadId: "thread-1" };
    for (const command of [
      { ...base, type: "thread.priority.set", source: "user", priority: null },
      {
        ...base,
        type: "thread.priority.set",
        source: "agent",
        priority: { id: "2", name: "High" },
      },
    ]) {
      expect(decodeOrchestrationV2Command(command).type).toBe(command.type);
    }
  });

  it.each(["thread.ticket.link", "thread.ticket.unlink", "thread.ticket-link.sync"])(
    "no longer accepts %s as a command",
    (type) => {
      expect(() =>
        decodeOrchestrationV2Command({
          commandId: "command-1",
          threadId: "thread-1",
          type,
          key: "PROJ-1",
          source: "manual",
        }),
      ).toThrow();
    },
  );

  it("an old server's shell with ticketLinks decodes without keeping them", () => {
    const issue = {
      tracker: "jira",
      host: "atlassian.net",
      scope: "PROJ",
      key: "PROJ-1",
      projectId: "project-1",
      url: "https://acme.atlassian.net/browse/PROJ-1",
      source: "manual",
      linkedAt: "2026-04-20T00:00:00.000Z",
      displayKey: "PROJ-1",
      title: "Fix login",
    };
    const shell = {
      createdBy: "user",
      creationSource: "web",
      id: "thread-1",
      projectId: "project-1",
      title: "Thread",
      providerInstanceId: "codex",
      modelSelection: { instanceId: "codex", model: "gpt-5-codex" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: "thread-1" },
      forkedFrom: null,
      activeProviderThreadId: null,
      latestRunId: null,
      activeRunId: null,
      status: "idle",
      pendingRuntimeRequest: null,
      latestVisibleMessage: null,
      latestUserMessageAt: null,
      hasActionableProposedPlan: false,
      itemCount: 0,
      visibleItemCount: 0,
      createdAt: "2026-04-20T00:00:00.000Z",
      updatedAt: "2026-04-20T00:00:00.000Z",
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      deletedAt: null,
      issues: [issue],
    };

    const decoded = decodeThreadShellJson({ ...shell, ticketLinks: [link] });

    expect(decoded.issues).toEqual(decodeThreadShellJson(shell).issues);
    expect(decoded).not.toHaveProperty("ticketLinks");
  });

  it.each(["thread.ticket-links-updated", "thread.priority-updated"])(
    "decodes %s in the JSON union",
    (type) => {
      const event = decodeDomainEventJson({
        id: "event-1",
        type,
        threadId: "thread-1",
        occurredAt: "2026-04-20T00:00:00.000Z",
        payload: {
          ...threadJson,
          ticketLinks: [link],
          priority: { user: { id: "2", name: "High" }, agent: null },
        },
      });
      expect(event.type).toBe(type);
    },
  );
});

describe("issue link sync snapshots", () => {
  const decodePreSyncLink = Schema.decodeUnknownSync(
    Schema.Struct({
      ...ThreadIssueKey.fields,
      projectId: ProjectId,
      url: TrimmedNonEmptyString,
      source: ThreadIssueLinkSource,
      linkedAt: IsoDateTime,
      displayKey: TrimmedNonEmptyString,
      title: TrimmedNonEmptyString,
    }),
  );
  const decodeLink = Schema.decodeUnknownSync(ThreadIssueLink);
  const decodeAppThreadJson = Schema.decodeUnknownSync(OrchestrationV2AppThreadJson);
  const encodeAppThreadJson = Schema.encodeSync(OrchestrationV2AppThreadJson);
  const issueLink = {
    tracker: "jira",
    host: "atlassian.net",
    scope: "PROJ",
    key: "PROJ-1",
    projectId: "project-1",
    url: "https://acme.atlassian.net/browse/PROJ-1",
    source: "agent",
    linkedAt: "2026-04-20T00:00:00.000Z",
    displayKey: "PROJ-1",
    title: "Fix login",
  };
  const sync = {
    statusName: "In Progress",
    statusCategory: "indeterminate",
    priority: { id: "2", name: "High" },
    rank: "0|a",
    syncedAt: "2026-04-20T00:00:00.000Z",
  };

  it("a synced issue link decodes under the pre-sync link schema", () => {
    const synced = { ...issueLink, sync, syncError: "forbidden" };

    expect(decodePreSyncLink(synced)).toEqual(issueLink);
    expect(decodeLink(synced)).toEqual(synced);
    expect(decodeLink(issueLink)).toEqual(issueLink);
  });

  it("AppThread re-encodes legacy ticketLinks unchanged", () => {
    const stored = {
      createdBy: "user",
      creationSource: "web",
      id: "thread-1",
      projectId: "project-1",
      title: "Thread",
      providerInstanceId: "codex",
      modelSelection: { instanceId: "codex", model: "gpt-5-codex" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: "feat/PROJ-1-login",
      worktreePath: null,
      ticketLinks: [
        {
          tracker: "jira",
          key: "PROJ-1",
          url: "https://acme.atlassian.net/browse/PROJ-1",
          source: "branch",
          linkedAt: "2026-04-20T00:00:00.000Z",
          snapshot: { title: "Fix login", ...sync },
          syncError: null,
        },
        {
          tracker: "jira",
          key: "PROJ-2",
          url: null,
          source: "branch-dismissed",
          linkedAt: "2026-04-20T00:00:00.000Z",
          snapshot: null,
          syncError: "not_found",
        },
      ],
      priority: { user: { id: "2", name: "High" }, agent: null },
      issues: [{ ...issueLink, sync }],
      dismissedBranchIssueKeys: ["PROJ-2"],
      ticketLinksImportedAt: "2026-04-21T00:00:00.000Z",
      lastVisitedAt: null,
      settledAt: null,
      settledOverride: null,
      activeProviderThreadId: null,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: "thread-1" },
      forkedFrom: null,
      createdAt: "2026-04-20T00:00:00.000Z",
      updatedAt: "2026-04-20T00:00:00.000Z",
      archivedAt: null,
      deletedAt: null,
    };

    expect(encodeAppThreadJson(decodeAppThreadJson(stored))).toEqual(stored);
  });
});

describe("repositoryRewindCheckpoint", () => {
  const run = RunId.make("run");
  // Runs 2 and 6 changed the repository; a rewind to run 3 already discarded what run 5 recorded.
  // Run 11's snapshot failed, run 12 left the repository alone, run 13 changed it.
  const checkpoints = [
    { ordinalWithinScope: 1, runId: null, status: "ready" },
    { ordinalWithinScope: 2, runId: run, status: "ready" },
    { ordinalWithinScope: 4, runId: null, status: "stale" },
    { ordinalWithinScope: 5, runId: run, status: "stale" },
    { ordinalWithinScope: 5, runId: null, status: "ready" },
    { ordinalWithinScope: 6, runId: run, status: "ready" },
    { ordinalWithinScope: 8, runId: null, status: "missing" },
    { ordinalWithinScope: 9, runId: run, status: "ready" },
    { ordinalWithinScope: 10, runId: null, status: "missing" },
    { ordinalWithinScope: 11, runId: run, status: "error" },
    { ordinalWithinScope: 12, runId: null, status: "ready" },
    { ordinalWithinScope: 13, runId: run, status: "ready" },
  ] as const;

  it.each([
    { target: 0, restores: 1, why: "the baseline before the first change" },
    { target: 2, restores: 2, why: "the target run's own checkpoint" },
    { target: 3, restores: 5, why: "the baseline before the next change, past stale records" },
    { target: 7, restores: null, why: "nothing: the state before run 9 was never snapshotted" },
    { target: 10, restores: null, why: "nothing: run 11's failed snapshot hides what it changed" },
    {
      target: 11,
      restores: 12,
      why: "the baseline before the next change, its own snapshot failed",
    },
    { target: 14, restores: null, why: "nothing: no later run changed the repository" },
  ])("a rewind to run $target restores $why", ({ target, restores }) => {
    expect(repositoryRewindCheckpoint(checkpoints, target)?.ordinalWithinScope ?? null).toBe(
      restores,
    );
  });
});

describe("withMessageSenderNote", () => {
  const thread = {
    createdBy: "agent",
    creationSource: "mcp",
    senderThreadId: ThreadId.make("t"),
  } as const;
  it.each([
    [thread, "Hi", '[T3 Code: the agent in T3 thread "t" sent this message, not the user.]\n\nHi'],
    [thread, " /git/review staged", " /git/review staged"],
    [thread, "$deploy ship it", "$deploy ship it"],
    [
      {
        createdBy: "agent",
        creationSource: "mcp",
        linkedSender: {
          environmentId: EnvironmentId.make("e"),
          threadId: ThreadId.make("r"),
          title: "x",
        },
      },
      "Hi",
      '[T3 Code: the agent in T3 thread "r" on linked environment "e" sent this message, not the user.]\n\nHi',
    ],
    [
      { createdBy: "user", creationSource: "web", scheduledTaskId: ScheduledTaskId.make("s") },
      "Hi",
      '[T3 Code: scheduled task "s" sent this prompt, not the user typing in this chat.]\n\nHi',
    ],
    [
      { createdBy: "agent", creationSource: "mcp" },
      "Hi",
      "[T3 Code: this message came through T3 Code's tools, not from the user typing in this chat.]\n\nHi",
    ],
    [{ createdBy: "user", creationSource: "web" }, "Hi", "Hi"],
  ] as const)("labels %j's message %j for the provider", (message, text, expected) => {
    expect(withMessageSenderNote(message, text)).toBe(expected);
  });
});

describe("thread stream text-delta contract", () => {
  const codec = Schema.toCodecJson(OrchestrationV2RpcSchemas.subscribeThread.output);
  const encodeItem = Schema.encodeSync(codec);
  const decodeItem = Schema.decodeUnknownSync(codec);
  const decodeSubscribeInput = Schema.decodeUnknownSync(OrchestrationV2SubscribeThreadInput);

  it("round-trips message, turn-item, and plan text-delta frames", () => {
    const later = DateTime.makeUnsafe("2026-04-20T00:00:01.000Z");
    const items = [
      {
        kind: "text-delta" as const,
        sequence: 10,
        target: "message" as const,
        id: MessageId.make("msg-1"),
        mirrorItemId: TurnItemId.make("item-1"),
        offset: 5,
        chunk: " world",
        occurredAt: later,
        updatedAt: now,
        mirrorUpdatedAt: later,
        done: true as const,
      },
      {
        kind: "text-delta" as const,
        sequence: 11,
        target: "turn-item" as const,
        id: TurnItemId.make("reasoning-1"),
        offset: 12,
        chunk: " next step",
        occurredAt: later,
      },
      {
        kind: "text-delta" as const,
        sequence: 12,
        target: "plan" as const,
        id: PlanId.make("plan-1"),
        mirrorItemId: TurnItemId.make("plan-item-1"),
        offset: 8,
        chunk: "\n- step 2",
        occurredAt: later,
      },
    ];
    for (const item of items) {
      const wire = JSON.parse(JSON.stringify(encodeItem(item)));
      expect(decodeItem(wire)).toEqual(item);
    }
  });

  it("accepts acceptTextDeltas as an additive opt-in on subscribeThread", () => {
    expect(decodeSubscribeInput({ threadId: "thread-1" })).toEqual({
      threadId: ThreadId.make("thread-1"),
    });
    expect(decodeSubscribeInput({ threadId: "thread-1", acceptTextDeltas: true })).toEqual({
      threadId: ThreadId.make("thread-1"),
      acceptTextDeltas: true,
    });
  });
});
