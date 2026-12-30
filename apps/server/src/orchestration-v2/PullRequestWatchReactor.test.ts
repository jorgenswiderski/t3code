import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  IssueTrackerKind,
  MessageId,
  type ModelSelection,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type PullRequestComment,
  type PullRequestDetail,
  PullRequestOperationError,
  SourceControlProviderKind,
  ThreadId,
} from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import { fakePullRequestProvider } from "@t3tools/source-control-testing/fakeSourceControlDriver";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as EventSink from "./EventSink.ts";
import * as EventStore from "./EventStore.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as PullRequestWatchReactor from "./PullRequestWatchReactor.ts";
import * as RuntimeLayer from "./runtimeLayer.ts";
import * as ProjectionReplay from "../../testkit/ProjectionReplay.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import { makePullRequestServiceHarness } from "../../testkit/PullRequestServiceHarness.ts";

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
  openSession: () => Effect.die("sessions are not used by pull request watch tests"),
} as ProviderAdapter.ProviderAdapter["Service"];

const layerDatabase = SqlitePersistence.layerMemory;
const layerProjectionReplayTest = ProjectionReplay.layer.pipe(
  Layer.provide(
    Layer.merge(
      EventStore.layerFromOrchestrationEventStore.pipe(
        Layer.provide(RuntimeLayer.layerEventInfrastructure),
      ),
      ProjectionStore.layer,
    ),
  ),
  Layer.provide(layerDatabase),
);

const layerTest = Layer.mergeAll(
  ProviderReplayHarness.layerWithRegistry(
    { name: "pr-watch-reactor" },
    ProviderAdapterRegistry.layerFromAdapters([orchestrationAdapter]),
    {
      databaseLayer: layerDatabase,
      runEffectWorker: false,
      settings: {
        providerInstances: {
          [modelSelection.instanceId]: { driver, enabled: true },
        },
      },
    },
  ),
  ProjectStore.layer.pipe(Layer.provide(layerDatabase)),
  ProjectionStore.layer.pipe(Layer.provide(layerDatabase)),
  layerProjectionReplayTest,
).pipe(Layer.provide(NodeCrypto.layer));

const layerWatchSource = (
  overrides: Partial<PullRequestWatchReactor.PullRequestWatchSource["Service"]> = {},
) =>
  Layer.succeed(PullRequestWatchReactor.PullRequestWatchSource, {
    detail: () => Effect.die("unused PullRequestWatchSource.detail"),
    preview: () => Effect.die("unused PullRequestWatchSource.preview"),
    activity: () =>
      Effect.succeed({
        comments: [],
        commentCount: 0,
        commentsTruncated: false,
        reviewThreads: [],
        commits: [],
      }),
    threadComments: () => Effect.succeed({ comments: [], nextCursor: null, hasMore: false }),
    checks: () => Effect.die("unused PullRequestWatchSource.checks"),
    pollsChecks: () => false,
    watchFingerprint: () => Effect.succeed(null),
    invalidate: () => Effect.void,
    changes: () => Effect.succeed(Stream.never),
    subscribeQueueActions: Effect.succeed(Stream.never),
    withSharedProjectReads: (effect) => effect,
    ...overrides,
  });

const watchedPullRequestDetail = (input: {
  readonly projectId: ProjectId;
  readonly number: number;
  readonly at: string;
}) =>
  ({
    provider: SourceControlProviderKind.make("github"),
    capabilities: {
      diff: true,
      comment: true,
      actions: [],
      mergeMethods: [],
      search: false,
      checksAlwaysReport: true,
      review: { inlineComment: false, reply: false, resolve: false, verdicts: [] },
      reviewers: { request: false, listCandidates: false },
    },
    viewerPermissions: {
      actions: [],
      comment: true,
      resolve: true,
      verdicts: [],
      requestReviewers: false,
    },
    projectId: input.projectId,
    projectTitle: "Watch wake",
    workspaceRoot: "/workspace/watch",
    repository: "pingdotgg/t3code",
    number: input.number,
    title: "Watched pull request",
    body: "",
    url: `https://github.com/pingdotgg/t3code/pull/${input.number}`,
    author: { login: "agent-user", name: null, avatarUrl: null },
    state: "open",
    isDraft: false,
    mergeability: "mergeable",
    additions: 1,
    deletions: 0,
    changedFiles: 1,
    headBranch: "feature",
    headSha: "abc1234def",
    baseBranch: "main",
    createdAt: input.at,
    updatedAt: input.at,
    mergedAt: null,
    closedAt: null,
    reviewers: [],
    labels: [],
    checks: [{ name: "lint", status: "failure", description: null, url: null }],
    mergeCapabilities: { merge: true, squash: true, rebase: true },
    viewer: "agent-user",
  }) satisfies PullRequestDetail;

const seedProject = (input: {
  readonly projectId: ProjectId;
  readonly title: string;
  readonly workspaceRoot: string;
  readonly defaultModelSelection: ModelSelection | null;
  readonly createdAt: string;
}) =>
  Effect.flatMap(ProjectStore.ProjectStoreV2, (projects) =>
    projects.apply({
      sequence: 0,
      eventId: EventId.make(`seed:${input.projectId}`),
      aggregateKind: "project",
      aggregateId: input.projectId,
      occurredAt: input.createdAt,
      commandId: null,
      causationEventId: null,
      correlationId: null,
      metadata: {},
      type: "project.created",
      payload: {
        projectId: input.projectId,
        title: input.title,
        workspaceRoot: input.workspaceRoot,
        defaultModelSelection: input.defaultModelSelection,
        scripts: [],
        createdAt: input.createdAt,
        updatedAt: input.createdAt,
      },
    }),
  );

it.layer(layerTest)("PullRequestWatchReactor", (it) => {
  it.effect("links an issue, syncs its snapshot, and unlinks it", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const threadId = ThreadId.make("runtime-issue-links");
      const projectId = ProjectId.make("issue-link-project");
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("issue-link-create"),
        threadId,
        projectId,
        title: "Issue links",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      const key = {
        tracker: IssueTrackerKind.make("github"),
        host: "GitHub.com",
        scope: "Pingdotgg/T3code",
        key: "42",
      };
      yield* orchestrator.dispatch({
        type: "thread.issue.link",
        commandId: CommandId.make("issue-link-1"),
        threadId,
        ...key,
        projectId,
        url: "https://github.com/pingdotgg/t3code/issues/42",
        displayKey: "#42",
        title: "Issue links",
        source: "manual",
      });
      // A second link of the same issue, spelled differently, is a no-op.
      yield* orchestrator.dispatch({
        type: "thread.issue.link",
        commandId: CommandId.make("issue-link-2"),
        threadId,
        ...key,
        host: "github.com",
        scope: "pingdotgg/t3code",
        projectId,
        url: "https://github.com/pingdotgg/t3code/issues/42",
        displayKey: "#42",
        title: "Issue links, renamed",
        source: "agent",
      });
      yield* worker.drain();
      const linked = yield* orchestrator.getThreadShell(threadId);
      assert.deepEqual(
        linked?.issues?.map(({ host, scope, key, source, title }) => ({
          host,
          scope,
          key,
          source,
          title,
        })),
        [
          {
            host: "github.com",
            scope: "Pingdotgg/T3code",
            key: "42",
            source: "manual",
            title: "Issue links",
          },
        ],
      );
      yield* orchestrator.dispatch({
        type: "thread.issue.unlink",
        commandId: CommandId.make("issue-unlink"),
        threadId,
        ...key,
      });
      yield* worker.drain();
      assert.deepEqual((yield* orchestrator.getThreadShell(threadId))?.issues, []);
      assert.deepEqual((yield* orchestrator.getThreadProjection(threadId)).thread.issues, []);
    }),
  );

  it.effect("starts, records, and stops a pull request watch", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const maintenance = yield* ProjectionReplay.ProjectionReplay;
      const threadId = ThreadId.make("runtime-pull-request-watch");
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("pr-watch-create"),
        threadId,
        projectId: ProjectId.make("pr-watch-project"),
        title: "Watch",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      const key = { host: "github.com", repository: "pingdotgg/t3code", number: 7 };
      const url = "https://github.com/pingdotgg/t3code/pull/7";
      const watchOf = Effect.map(
        orchestrator.getThreadShell(threadId),
        (thread) => thread?.pullRequests?.[0]?.watch,
      );

      yield* orchestrator.dispatch({
        type: "thread.pull-request.watch",
        commandId: CommandId.make("pr-watch-start"),
        threadId,
        ...key,
        watching: true,
        link: { url, source: "agent" },
      });
      assert.equal(
        (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.source,
        "agent",
      );
      const started = yield* watchOf;
      assert.isDefined(started);
      if (started === undefined) return;

      yield* orchestrator.dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make("pr-watch-legacy-relink"),
        threadId,
        linkedPullRequest: { projectId: ProjectId.make("pr-watch-project"), ...key, url },
      });
      assert.deepEqual(yield* watchOf, started);

      const recorded = { ...started, headSha: "abc123", failedChecks: ["lint"], wakes: 1 };
      yield* orchestrator.dispatch({
        type: "thread.pull-request-watch.sync",
        commandId: CommandId.make("pr-watch-record"),
        threadId,
        ...key,
        startedAt: started.startedAt,
        watch: recorded,
      });
      assert.deepEqual(yield* watchOf, recorded);
      assert.isTrue((yield* maintenance.rebuild).valid);
      assert.deepEqual(yield* watchOf, recorded);

      yield* orchestrator.dispatch({
        type: "thread.pull-request.watch",
        commandId: CommandId.make("pr-watch-stop"),
        threadId,
        ...key,
        watching: false,
      });
      const late = yield* orchestrator
        .dispatch({
          type: "thread.pull-request-watch.sync",
          commandId: CommandId.make("pr-watch-late-record"),
          threadId,
          ...key,
          startedAt: started.startedAt,
          watch: { ...recorded, wakes: 2 },
          wake: {
            messageId: MessageId.make("pr-watch-late-wake"),
            text: "Update",
            notification: { source: { kind: "monitor" }, outcome: "updated", summary: "#7" },
          },
        })
        .pipe(Effect.flip);
      assert.equal(late._tag, "OrchestratorDispatchError");
      assert.isUndefined(yield* watchOf);
      const { messages } = yield* orchestrator.getThreadRecords(threadId, ["messages"]);
      assert.deepEqual(messages, []);

      // A client start sends no CI state, so the link's last sync seeds it.
      yield* orchestrator.dispatch({
        type: "thread.pull-request-link.sync",
        commandId: CommandId.make("pr-watch-ci-running"),
        threadId,
        ...key,
        snapshot: {
          state: "open",
          title: "Watched pull request",
          headBranch: "feature",
          baseBranch: "main",
          isDraft: false,
          updatedAt: null,
          syncedAt: "2026-10-02T12:30:00.000Z",
          checksState: "pending",
        },
        stack: null,
      });
      yield* orchestrator.dispatch({
        type: "thread.pull-request.watch",
        commandId: CommandId.make("pr-watch-client-start"),
        threadId,
        ...key,
        watching: true,
      });
      assert.isTrue((yield* watchOf)?.checksPending);
    }),
  );

  it.effect("archiving ends watches, and an archived thread cannot start one", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = ThreadId.make("runtime-pull-request-watch-archive");
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("pr-watch-archive-create"),
        threadId,
        projectId: ProjectId.make("pr-watch-archive-project"),
        title: "Archive watched PR",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      const watch = {
        type: "thread.pull-request.watch" as const,
        threadId,
        host: "github.com",
        repository: "pingdotgg/t3code",
        number: 7,
        watching: true,
        link: { url: "https://github.com/pingdotgg/t3code/pull/7", source: "agent" as const },
      };
      const watched = Effect.map(
        orchestrator.getThreadShell(threadId),
        (thread) => thread?.pullRequests?.[0]?.watch !== undefined,
      );
      yield* orchestrator.dispatch({
        ...watch,
        commandId: CommandId.make("pr-watch-archive-start"),
      });
      assert.isTrue(yield* watched);

      yield* orchestrator.dispatch({
        type: "thread.archive",
        commandId: CommandId.make("pr-watch-archive"),
        threadId,
      });
      assert.isFalse(yield* watched);
      const refused = yield* orchestrator
        .dispatch({ ...watch, commandId: CommandId.make("pr-watch-archive-restart") })
        .pipe(Effect.flip);
      assert.equal(refused._tag, "OrchestratorDispatchError");

      yield* orchestrator.dispatch({
        type: "thread.unarchive",
        commandId: CommandId.make("pr-watch-unarchive"),
        threadId,
      });
      assert.isFalse(yield* watched);
    }),
  );

  it.effect("wakes once when a watched pull request merges, naming the merge commit", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = ThreadId.make("runtime-pull-request-watch-merged");
      const projectId = ProjectId.make("pr-watch-merged-project");
      yield* seedProject({
        projectId,
        title: "Watch merged",
        workspaceRoot: "/workspace/watch-merged",
        defaultModelSelection: null,
        createdAt: "2026-10-01T00:00:00.000Z",
      });
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("pr-watch-merged-create"),
        threadId,
        projectId,
        title: "Watch merged",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      yield* orchestrator.dispatch({
        type: "thread.pull-request.watch",
        commandId: CommandId.make("pr-watch-merged-start"),
        threadId,
        host: "github.com",
        repository: "pingdotgg/t3code",
        number: 15,
        watching: true,
        link: { url: "https://github.com/pingdotgg/t3code/pull/15", source: "agent" },
      });
      const reactor = yield* PullRequestWatchReactor.makeFromSource.pipe(
        Effect.provide(
          Layer.mergeAll(
            NodeServices.layer,
            NodeCrypto.layer,
            layerWatchSource({
              detail: () =>
                Effect.succeed({
                  ...watchedPullRequestDetail({
                    projectId,
                    number: 15,
                    at: "2026-10-02T12:00:00.000Z",
                  }),
                  state: "merged" as const,
                  mergedAt: "2026-10-02T12:00:00.000Z",
                  mergeCommitSha: "3b2f958603a51d8c42c4ede02eee7b8cb310b2d9",
                  mergedBy: { login: "juliusmarminge", name: null, avatarUrl: null },
                }),
              activity: () =>
                Effect.succeed({
                  comments: [],
                  commentCount: 0,
                  commentsTruncated: false,
                  reviewThreads: [],
                  commits: [],
                }),
            }),
          ),
        ),
      );
      yield* reactor.sweep;
      yield* TestClock.adjust("10 minutes");
      yield* reactor.sweep;

      assert.isUndefined((yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.watch);
      const wakes = (yield* orchestrator.getThreadRecords(threadId, ["messages"])).messages.filter(
        (message) => message.notification != null,
      );
      assert.deepEqual(
        wakes.map((message) => message.notification?.summary),
        ["#15: merged, stopped watching"],
      );
      assert.include(wakes[0]!.text, "merged into main by juliusmarminge as 3b2f958");
    }),
  );

  it.effect("baselines a new watch across restarts and reports later changes", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const threadId = ThreadId.make("runtime-pull-request-watch-told");
      const projectId = ProjectId.make("pr-watch-told-project");
      yield* seedProject({
        projectId,
        title: "Watch told",
        workspaceRoot: "/workspace/watch-told",
        defaultModelSelection: null,
        createdAt: "2026-10-01T00:00:00.000Z",
      });
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("pr-watch-told-create"),
        threadId,
        projectId,
        title: "Watch told",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      const watch = (on: boolean, id: string) =>
        orchestrator.dispatch({
          type: "thread.pull-request.watch",
          commandId: CommandId.make(`pr-watch-told-${id}`),
          threadId,
          host: "github.com",
          repository: "pingdotgg/t3code",
          number: 12,
          watching: on,
          link: { url: "https://github.com/pingdotgg/t3code/pull/12", source: "agent" },
        });
      yield* watch(true, "start");

      let headSha = "ad70160aaa";
      const host = Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        layerWatchSource({
          detail: () =>
            Effect.sync(() => ({
              ...watchedPullRequestDetail({
                projectId,
                number: 12,
                at: "2026-10-02T12:00:00.000Z",
              }),
              headSha,
              checks: ["lint", "test"].map((name) => ({
                name,
                status: "success" as const,
                description: null,
                url: null,
                required: true,
              })),
            })),
          activity: () =>
            Effect.succeed({
              comments: [],
              commentCount: 0,
              commentsTruncated: false,
              reviewThreads: [],
              commits: [],
            }),
        }),
      );
      const summaries = Effect.map(
        orchestrator.getThreadRecords(threadId, ["messages"]),
        ({ messages }) => messages.flatMap((message) => message.notification?.summary ?? []),
      );

      const reactor = yield* PullRequestWatchReactor.makeFromSource.pipe(Effect.provide(host));
      yield* reactor.sweep;
      yield* worker.drain();
      assert.deepEqual(yield* summaries, []);
      const baseline = (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.watch;
      assert.equal(baseline?.headSha, headSha);
      assert.isTrue(baseline?.passed);
      assert.deepEqual(baseline?.passedChecks, ["lint", "test"]);
      yield* TestClock.adjust("10 minutes");
      yield* reactor.sweep;
      yield* worker.drain();
      assert.deepEqual(yield* summaries, []);

      const restarted = yield* PullRequestWatchReactor.makeFromSource.pipe(Effect.provide(host));
      yield* restarted.sweep;
      yield* worker.drain();
      assert.deepEqual(yield* summaries, []);

      headSha = "bbbbbbbbbb";
      yield* TestClock.adjust("10 minutes");
      yield* restarted.sweep;
      yield* worker.drain();
      assert.deepEqual(yield* summaries, ["#12: checks passed"]);

      yield* watch(false, "stop");
      yield* watch(true, "again");
      yield* restarted.sweep;
      yield* worker.drain();
      assert.deepEqual(yield* summaries, ["#12: checks passed"]);

      headSha = "cccccccccc";
      yield* TestClock.adjust("10 minutes");
      yield* restarted.sweep;
      yield* worker.drain();
      assert.deepEqual(yield* summaries, ["#12: checks passed", "#12: checks passed"]);
      yield* watch(false, "end");
    }),
  );

  it.effect.each(["pending", "action-required"] as const)("recovers %s watches", (initialStatus) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const threadId = ThreadId.make(`runtime-pull-request-watch-owed-${initialStatus}`);
      const projectId = ProjectId.make(`pr-watch-owed-project-${initialStatus}`);
      yield* seedProject({
        projectId,
        title: "Watch owed",
        workspaceRoot: "/workspace/watch-owed",
        defaultModelSelection: null,
        createdAt: "2026-10-01T00:00:00.000Z",
      });
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make(`pr-watch-owed-create-${initialStatus}`),
        threadId,
        projectId,
        title: "Watch owed",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      const watch = (on: boolean, id: string) =>
        orchestrator.dispatch({
          type: "thread.pull-request.watch",
          commandId: CommandId.make(`pr-watch-owed-${initialStatus}-${id}`),
          threadId,
          host: "github.com",
          repository: "pingdotgg/t3code",
          number: 12,
          watching: on,
          link: { url: "https://github.com/pingdotgg/t3code/pull/12", source: "agent" },
        });
      yield* watch(true, "start");

      let remainingStatus: "pending" | "action-required" | "success" = initialStatus;
      const approval = initialStatus === "action-required";
      const runUrl = "https://github.com/pingdotgg/t3code/actions/runs/123";
      const host = Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        layerWatchSource({
          detail: () =>
            Effect.sync(() => ({
              ...watchedPullRequestDetail({
                projectId,
                number: 12,
                at: "2026-10-02T12:00:00.000Z",
              }),
              headSha: "ad70160aaa",
              checks: ["lint", "test"].map((name) => ({
                name,
                status: name === "test" ? remainingStatus : ("success" as const),
                description: null,
                url: name === "test" ? `${runUrl}/job/7` : null,
                required: name === "lint",
              })),
            })),
          activity: () =>
            Effect.succeed({
              comments: [],
              commentCount: 0,
              commentsTruncated: false,
              reviewThreads: [],
              commits: [],
            }),
        }),
      );
      const summaries = Effect.map(
        orchestrator.getThreadRecords(threadId, ["messages"]),
        ({ messages }) => messages.flatMap((message) => message.notification?.summary ?? []),
      );

      const reactor = yield* PullRequestWatchReactor.makeFromSource.pipe(Effect.provide(host));
      yield* reactor.sweep;
      yield* worker.drain();
      yield* TestClock.adjust("10 minutes");
      yield* reactor.sweep;
      yield* worker.drain();
      assert.deepEqual(yield* summaries, []);

      assert.deepEqual(
        (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.watch?.[
          approval ? "awaitingApproval" : "owedChecks"
        ],
        approval ? [runUrl] : ["test"],
      );
      // The fresh reactor reloads the nonempty obligation from the persisted watch.
      const restarted = yield* PullRequestWatchReactor.makeFromSource.pipe(Effect.provide(host));
      yield* restarted.sweep;
      yield* worker.drain();
      assert.deepEqual(yield* summaries, []);

      // A new watch on the same pull request knows what the last one told, and that its checks
      // were still running. A finished answer may be an older head's, so it reads again.
      yield* watch(false, "stop");
      yield* watch(true, "again");
      assert.strictEqual(
        (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.watch?.checksPending,
        approval ? undefined : true,
      );
      yield* restarted.sweep;
      yield* worker.drain();
      assert.deepEqual(yield* summaries, []);

      assert.deepEqual(
        (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.watch?.[
          approval ? "awaitingApproval" : "owedChecks"
        ],
        approval ? [runUrl] : ["test"],
      );
      remainingStatus = "success";
      yield* TestClock.adjust("10 minutes");
      yield* restarted.sweep;
      yield* worker.drain();
      assert.deepEqual(yield* summaries, ["#12: checks passed"]);
      yield* TestClock.adjust("10 minutes");
      yield* restarted.sweep;
      yield* worker.drain();
      assert.deepEqual(yield* summaries, ["#12: checks passed"]);
      assert.deepEqual(
        (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.watch?.owedChecks,
        [],
      );
      yield* watch(false, "end");
    }),
  );

  it.effect.each(["forgejo", "github"] as const)(
    "polls running checks only without a live feed, even with cached PR detail: %s",
    (kind) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const threadId = ThreadId.make(`watch-${kind}-checks`);
        const projectId = ProjectId.make(`watch-${kind}-project`);
        const live = kind === "github";
        const at = "2026-10-01T00:00:00.000Z";
        const project = {
          title: "Watched checks",
          workspaceRoot: `/workspace/watch-${kind}`,
          defaultModelSelection: null,
          createdAt: at,
        };
        yield* seedProject({ ...project, projectId });
        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make(`${threadId}-create`),
          threadId,
          projectId,
          title: project.title,
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
        });
        const key = {
          host: live ? "github.com" : "forge.example",
          repository: "team/repo",
          number: 470,
        };
        const url = `https://${key.host}/${key.repository}/${live ? "pull" : "pulls"}/${key.number}`;
        const setWatching = (watching: boolean) =>
          orchestrator.dispatch({
            type: "thread.pull-request.watch",
            commandId: CommandId.make(`${threadId}-${watching}`),
            threadId,
            ...key,
            watching,
            link: { url, source: "agent" },
          });
        const watch = Effect.map(
          orchestrator.getThreadShell(threadId),
          (thread) => thread?.pullRequests?.[0]?.watch,
        );
        const review: PullRequestComment = {
          id: "review",
          kind: "review",
          body: "Looks good.",
          author: { login: "reviewer", name: null, avatarUrl: null },
          createdAt: at,
          url: null,
          path: null,
          reviewState: null,
        };
        let status: "pending" | "success" = "pending";
        const checks = () => [{ name: "ci", status, description: null, url: null }];
        let probes = 0;
        let details = 0;
        const provider = fakePullRequestProvider(kind, {
          ...(live && { changeRequestEvents: () => Stream.never }),
          getChangeRequest: () => {
            details++;
            return Effect.succeed({
              ...watchedPullRequestDetail({ projectId, number: key.number, at }),
              url,
              reviewRequestLogins: [],
              checks: checks(),
            });
          },
          getChangeRequestChecks: () =>
            Effect.map(SourceControlRateLimit.BackgroundSweep, (sweep) => {
              probes++;
              // An agent waits on this, so a routine sweep's spent budget must not hold it back.
              assert.equal(sweep, "awaited");
              return { state: "open" as const, checks: checks() };
            }),
          getChangeRequestActivity: () =>
            Effect.succeed({
              comments: [review],
              commentCount: 1,
              commentsTruncated: false,
              reviewThreads: [],
              commits: [],
            }),
        });
        const { service } = yield* makePullRequestServiceHarness({
          projects: [
            {
              ...project,
              id: projectId,
              updatedAt: at,
              scripts: [],
              repositoryIdentity: {
                canonicalKey: `${key.host}/${key.repository}`,
                displayName: key.repository,
                provider: provider.kind,
                locator: {
                  source: "git-remote",
                  remoteName: "origin",
                  remoteUrl: `https://${key.host}/${key.repository}.git`,
                },
              },
            },
          ],
          providers: [provider],
        });
        const reactor = yield* PullRequestWatchReactor.makeWithSource(service).pipe(
          Effect.provide(NodeCrypto.layer),
        );
        const summaries = Effect.map(
          orchestrator.getThreadRecords(threadId, ["messages"]),
          ({ messages }) => messages.flatMap((message) => message.notification?.summary ?? []),
        );
        yield* reactor.start();
        // A watch started between sweeps sees a review and a still-running job.
        yield* TestClock.adjust("10 seconds");
        yield* setWatching(true);
        yield* TestClock.adjust("33 seconds");
        yield* worker.drain();
        assert.isTrue((yield* watch)?.checksPending);
        assert.deepEqual(yield* summaries, ["#470: new comments"]);
        assert.equal(probes, live ? 0 : 1);
        assert.equal(details, 1);
        // Only the commit status changes. At t=60 the detail cached at t=10 is still valid.
        status = "success";
        yield* TestClock.adjust("17 seconds");
        yield* worker.drain();
        assert.equal((yield* watch)?.checksPending, live);
        assert.deepEqual(
          yield* summaries,
          live ? ["#470: new comments"] : ["#470: new comments", "#470: checks passed"],
        );
        yield* TestClock.adjust("30 seconds");
        assert.equal(probes, live ? 0 : 2);
        yield* setWatching(false);
      }),
  );

  // regression: #23701 a head no check runs on never woke the watch
  it.effect(
    "reads a watched pull request when the host reports a change or the agent pushes, and wakes once per change",
    () =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const threadId = ThreadId.make("runtime-pull-request-watch-host-event");
        const projectId = ProjectId.make("pr-watch-host-event-project");
        yield* seedProject({
          projectId,
          title: "Watch host events",
          workspaceRoot: "/workspace/watch-host-event",
          defaultModelSelection: null,
          createdAt: "2026-10-01T00:00:00.000Z",
        });
        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("pr-watch-host-event-create"),
          threadId,
          projectId,
          title: "Watch host events",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
        });
        const key = { host: "github.com", repository: "pingdotgg/t3code", number: 15 };
        yield* orchestrator.dispatch({
          type: "thread.pull-request.watch",
          commandId: CommandId.make("pr-watch-host-event-start"),
          threadId,
          ...key,
          watching: true,
          link: { url: "https://github.com/pingdotgg/t3code/pull/15", source: "agent" },
        });

        let checks: PullRequestDetail["checks"] = [
          { name: "lint", status: "pending", description: null, url: null, required: true },
        ];
        let headSha = "aaaaaaaaaa";
        let fingerprints = 0;
        const events = yield* Queue.unbounded<void>();
        const following = yield* Deferred.make<void>();
        const detailReads = yield* Queue.unbounded<void>();
        let sharingReads = false;
        let feedSharedReads = false;
        const host = Layer.mergeAll(
          NodeServices.layer,
          NodeCrypto.layer,
          layerWatchSource({
            detail: () =>
              Queue.offer(detailReads, undefined).pipe(
                Effect.as({
                  ...watchedPullRequestDetail({
                    projectId,
                    number: 15,
                    at: "2026-10-02T12:00:00.000Z",
                  }),
                  headSha,
                  checks,
                }),
              ),
            activity: () =>
              Effect.succeed({
                comments: [],
                commentCount: 0,
                commentsTruncated: false,
                reviewThreads: [],
                commits: [],
              }),
            // A fresh fingerprint every time, so every pass reads the detail.
            watchFingerprint: () =>
              Effect.sync(() => ({ status: String(++fingerprints), remarks: "" })),
            invalidate: () => Effect.void,
            changes: () =>
              Effect.sync(() => {
                feedSharedReads = sharingReads;
                return Stream.fromEffectDrain(Deferred.succeed(following, undefined)).pipe(
                  Stream.concat(Stream.fromQueue(events)),
                );
              }),
            withSharedProjectReads: (effect) =>
              Effect.acquireUseRelease(
                Effect.sync(() => {
                  sharingReads = true;
                }),
                () => effect,
                () =>
                  Effect.sync(() => {
                    sharingReads = false;
                  }),
              ),
          }),
        );
        const wakes = Effect.map(
          orchestrator.getThreadRecords(threadId, ["messages"]),
          ({ messages }) =>
            messages.filter(
              (message) => message.notification !== undefined && message.notification !== null,
            ),
        );
        const reactor = yield* PullRequestWatchReactor.makeFromSource.pipe(Effect.provide(host));
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        yield* reactor.start();
        // The feed starts after the first sweep has read the pull request.
        yield* Deferred.await(following);
        // Its project resolves with the sweep's shared reads, not once per pull request.
        assert.isTrue(feedSharedReads);
        yield* Queue.take(detailReads);

        checks = [
          { name: "lint", status: "failure", description: null, url: null, required: true },
        ];
        yield* Queue.offer(events, undefined);
        // The clock never moves, so no sweep can be the one that reads the failure.
        yield* Queue.take(detailReads);
        // Nothing new: this read must compare against the watch the last one recorded.
        yield* Queue.offer(events, undefined);
        yield* Queue.take(detailReads);
        // A sweep waits for the change read in flight.
        yield* reactor.sweep;
        yield* worker.drain();
        const woken = yield* wakes;
        assert.lengthOf(woken, 1);
        assert.include(woken[0]!.notification?.summary ?? "", "failed");

        // The push triggers an immediate read, but the host still serves the previous
        // commit and now reports its checks passing.
        yield* Queue.clear(detailReads);
        checks = [
          { name: "lint", status: "success", description: null, url: null, required: true },
        ];
        const push = (id: string) =>
          orchestrator.dispatch({
            type: "thread.pull-request-watch.checks-reopen",
            commandId: CommandId.make(id),
            threadId,
            afterPush: true,
          });
        yield* push("pr-watch-host-event-push");
        yield* Queue.take(detailReads);
        // The second push still needs protection after the first one's grace expires.
        yield* TestClock.adjust("25 seconds");
        yield* push("pr-watch-second-push");
        yield* TestClock.adjust("6 seconds");
        yield* reactor.sweep;
        const watch = Effect.map(
          orchestrator.getThreadShell(threadId),
          (thread) => thread?.pullRequests?.[0]?.watch,
        );
        assert.isUndefined((yield* watch)?.checksPending);
        assert.lengthOf(yield* wakes, 1);

        headSha = "bbbbbbbbbb";
        checks = [
          { name: "lint", status: "pending", description: null, url: null, required: true },
        ];
        yield* reactor.sweep;
        assert.equal((yield* watch)?.headSha, headSha);
        assert.isTrue((yield* watch)?.checksPending);

        // A push to another branch will never change this pull request's head.
        yield* push("pr-watch-other-branch");
        checks = [
          { name: "lint", status: "success", description: null, url: null, required: true },
        ];
        yield* TestClock.adjust("2 minutes");
        yield* reactor.sweep;
        assert.isFalse((yield* watch)?.checksPending);

        yield* orchestrator.dispatch({
          type: "thread.pull-request.watch",
          commandId: CommandId.make("pr-watch-host-event-end"),
          threadId,
          ...key,
          watching: false,
        });
      }),
  );

  const wakeCases = ["single page", "page failure", "top-level truncated"];
  it.effect.each(wakeCases)("wakes a watched thread once: %s", (mode) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = ThreadId.make(`runtime-pull-request-watch-wake-${mode}`);
      const projectId = ProjectId.make(`pr-watch-wake-project-${mode}`);
      yield* seedProject({
        projectId,
        title: "Watch wake",
        workspaceRoot: "/workspace/watch",
        defaultModelSelection: null,
        createdAt: "2026-10-01T00:00:00.000Z",
      });
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make(`pr-watch-wake-create-${mode}`),
        threadId,
        projectId,
        title: "Watch wake",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      const key = { host: "github.com", repository: "pingdotgg/t3code", number: 7 };
      const url = "https://github.com/pingdotgg/t3code/pull/7";
      yield* orchestrator.dispatch({
        type: "thread.pull-request.link",
        commandId: CommandId.make(`pr-watch-wake-link-${mode}`),
        threadId,
        ...key,
        url,
        source: "agent",
      });
      yield* orchestrator.dispatch({
        type: "thread.pull-request.watch",
        commandId: CommandId.make(`pr-watch-wake-start-${mode}`),
        threadId,
        ...key,
        watching: true,
      });

      const at = "2026-10-02T12:00:00.000Z";
      const detail = watchedPullRequestDetail({ projectId, number: key.number, at });
      const initialWatch = (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.watch;
      assert.isDefined(initialWatch);
      const remarkAt = (seconds: number) =>
        DateTime.formatIso(
          DateTime.makeUnsafe(Date.parse(initialWatch.remarksThrough) + seconds * 1_000),
        );
      const remark: PullRequestComment = {
        id: "review-1",
        kind: "review-comment",
        author: { login: "reviewer", name: null, avatarUrl: null },
        body: "One more thing.",
        createdAt: remarkAt(3),
        url: null,
        path: "src/index.ts",
        reviewState: null,
      };
      const firstTen = Array.from({ length: 10 }, (_, index) => ({
        ...remark,
        id: `old-${index}`,
        createdAt: "1900-01-01T00:00:00.000Z",
      }));
      const eleventh = {
        ...remark,
        id: "reply-11",
        body: "Eleventh reply.",
        createdAt: remarkAt(1),
      };
      const twelfth = {
        ...remark,
        id: "reply-12",
        body: "Twelfth reply.",
        createdAt: remarkAt(2),
      };
      const incomplete = mode !== "single page" && mode !== "paginated" && mode !== "hidden reply";
      const overflow = mode === "top-level truncated";
      const cursors: Array<string | null> = [];
      let recovering = false;
      let pagesRead = 0;
      const reactor = yield* PullRequestWatchReactor.makeFromSource.pipe(
        Effect.provide(
          Layer.mergeAll(
            NodeServices.layer,
            NodeCrypto.layer,
            layerWatchSource({
              detail: () => Effect.succeed(detail),
              activity: (ref, read) => {
                if (overflow && ref.projectId === projectId) {
                  cursors.push(typeof read === "object" ? read.commentsAfter : null);
                }
                if (typeof read === "object") {
                  if (ref.projectId === projectId && cursors.length === 3) {
                    return Effect.fail(
                      new PullRequestOperationError({
                        operation: "activity",
                        detail: "Page unavailable",
                      }),
                    );
                  }
                  const middle = read.commentsAfter === "1000";
                  const last = {
                    ...remark,
                    id: "last",
                    body: "Last page.",
                    createdAt: eleventh.createdAt,
                  };
                  return Effect.succeed({
                    comments: [middle ? remark : last],
                    commentCount: 1,
                    commentsTruncated: middle || !recovering,
                    reviewThreadsTruncated: false,
                    ...((middle || !recovering) && {
                      nextRemarks: { commentsAfter: middle ? "2000" : "1000", reviewsAfter: null },
                    }),
                    reviewThreads: [],
                    commits: [],
                  });
                }
                return Effect.succeed({
                  comments:
                    mode === "single page"
                      ? [remark]
                      : overflow
                        ? Array.from({ length: 1_000 }, (_, index) => ({
                            ...firstTen[0]!,
                            id: String(index),
                          }))
                        : [...firstTen, { ...remark, kind: "issue-comment" }],
                  commentCount: mode === "single page" ? 1 : 13,
                  commentsTruncated: mode !== "single page",
                  ...(overflow
                    ? {
                        remarksReadAt: Date.parse(remark.createdAt),
                        nextRemarks: { commentsAfter: "1000", reviewsAfter: null },
                      }
                    : {}),
                  reviewThreadsTruncated: mode === "thread list truncated" && !recovering,
                  reviewThreads:
                    mode === "single page"
                      ? []
                      : [
                          {
                            id: "review-thread",
                            path: "src/index.ts",
                            line: 1,
                            side: "right",
                            isResolved: false,
                            isOutdated: false,
                            comments: firstTen,
                            commentCount: mode === "hidden reply" ? 13 : 12,
                            nextCommentsCursor: "after-10",
                          },
                        ],
                  commits: [],
                });
              },
              threadComments: (input) => {
                pagesRead += 1;
                assert.equal(input.threadId, "review-thread");
                if (input.cursor === "after-10") {
                  return Effect.succeed({ comments: [eleventh], nextCursor: "after-11" });
                }
                assert.equal(input.cursor, "after-11");
                if (!recovering && mode === "page failure") {
                  return Effect.fail(
                    new PullRequestOperationError({
                      operation: "threadComments",
                      detail: "Page unavailable",
                    }),
                  );
                }
                if (!recovering && mode === "repeated cursor") {
                  return Effect.succeed({ comments: [eleventh], nextCursor: "after-11" });
                }
                if (!recovering && mode === "missing comments") {
                  return Effect.succeed({ comments: [], nextCursor: null });
                }
                return Effect.succeed({
                  comments: [eleventh, twelfth],
                  nextCursor: null,
                  ...(mode === "hidden reply" ? { hiddenCount: 1 } : {}),
                });
              },
            }),
          ),
        ),
      );
      if (overflow) {
        // The watch clock is behind the host. A failed continuation retries, a cycle restarts.
        for (const expected of [null, "1000", "2000"]) {
          yield* reactor.sweep;
          assert.equal(cursors.at(-1), expected);
        }
      }
      if (incomplete) {
        yield* reactor.sweep;
        const held = (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.watch;
        assert.equal(held?.remarksThrough, initialWatch?.remarksThrough);
        assert.deepEqual(held?.remarkIds, initialWatch?.remarkIds);
        assert.deepEqual(held?.failedChecks, ["lint"]);
        const { messages } = yield* orchestrator.getThreadRecords(threadId, ["messages"]);
        assert.deepEqual(messages, []);
        yield* TestClock.adjust("1 millis");
        recovering = true;
      }
      yield* reactor.sweep;
      if (overflow) {
        yield* reactor.sweep;
        yield* reactor.sweep;
      }
      const pagesBefore = pagesRead;
      yield* reactor.sweep;
      assert.equal(pagesRead, pagesBefore);
      if (overflow) {
        assert.deepEqual(cursors, [null, "1000", "2000", "2000", null, "1000", "2000"]);
      }

      const { messages } = yield* orchestrator.getThreadRecords(threadId, ["messages"]);
      assert.deepEqual(
        messages.flatMap((message) =>
          message.notification === undefined ? [] : [message.notification.summary],
        ),
        ["#7: new comments"],
      );
      if (mode !== "single page") {
        const wake = messages.at(-1);
        assert.include(wake?.text ?? "", overflow ? "4 new comments" : "3 new comments");
        if (overflow) assert.include(wake?.text ?? "", "Last page.");
        assert.include(wake?.text ?? "", "Eleventh reply.");
        assert.include(wake?.text ?? "", "Twelfth reply.");
      }
      const watch = (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.watch;
      assert.equal(watch?.remarksThrough, remark.createdAt);
      assert.deepEqual(watch?.remarkIds, [remark.id]);
      assert.deepEqual(
        { headSha: watch?.headSha, failedChecks: watch?.failedChecks, wakes: watch?.wakes },
        { headSha: "abc1234def", failedChecks: ["lint"], wakes: 1 },
      );
    }),
  );

  const createWatchedThread = Effect.fnUntraced(function* (name: string, reopened = false) {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const threadId = ThreadId.make(`pr-wake-${name}`);
    yield* orchestrator.dispatch({
      type: "thread.create",
      createdBy: "user",
      creationSource: "web",
      commandId: CommandId.make(`${threadId}-create`),
      threadId,
      projectId: ProjectId.make(`${threadId}-project`),
      title: "Watch wake",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: process.cwd(),
    });
    const key = { host: "github.com", repository: "pingdotgg/t3code", number: 7 };
    yield* orchestrator.dispatch({
      type: "thread.pull-request.watch",
      commandId: CommandId.make(`${threadId}-watch`),
      threadId,
      ...key,
      watching: true,
      link: { url: "https://github.com/pingdotgg/t3code/pull/7", source: "agent" },
    });
    let watch = (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.watch;
    assert.isDefined(watch);
    const snapshotSyncedAt = reopened
      ? DateTime.formatIso(yield* DateTime.now)
      : "2026-10-02T12:00:00.000Z";
    if (reopened) {
      yield* orchestrator.dispatch({
        type: "thread.pull-request-watch.sync",
        commandId: CommandId.make(`${threadId}-end-watch`),
        threadId,
        ...key,
        startedAt: watch.startedAt,
        watch: null,
      });
      yield* TestClock.adjust("1 millis");
      yield* orchestrator.dispatch({
        type: "thread.pull-request.watch",
        commandId: CommandId.make(`${threadId}-rewatch`),
        threadId,
        ...key,
        watching: true,
      });
      watch = (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.watch;
      assert.isDefined(watch);
    }
    return { threadId, key, watch, snapshotSyncedAt };
  });

  it.effect("holds a wake queued before a push until the watch reads the new head", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const { threadId, key, watch } = yield* createWatchedThread("push-hold");
      const send = (name: string) =>
        orchestrator.dispatch({
          type: "message.dispatch",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make(`${threadId}-${name}`),
          threadId,
          messageId: MessageId.make(`${threadId}-${name}`),
          text: name,
          attachments: [],
          modelSelection,
          dispatchMode: { type: "queue_after_active" },
        });
      const runOf = (name: string) =>
        Effect.map(orchestrator.getThreadProjection(threadId), ({ runs }) =>
          runs.find((run) => run.userMessageId === `${threadId}-${name}`),
        );
      const end = Effect.fnUntraced(function* (name: string) {
        const run = (yield* runOf(name))!;
        const now = yield* DateTime.now;
        yield* eventSink.commitCommand({
          commandId: CommandId.make(`${threadId}-${name}-end`),
          threadId,
          commandType: "provider-runtime.reconcile",
          acceptedAt: now,
          events: [
            {
              id: EventId.make(`${threadId}-${name}-end`),
              type: "run.updated",
              threadId,
              runId: run.id,
              occurredAt: now,
              payload: { ...run, status: "completed", completedAt: now },
            },
          ],
          effects: [],
        });
      });
      const read = (headSha: string, wake?: string, checksPendingBefore?: boolean) =>
        orchestrator.dispatch({
          type: "thread.pull-request-watch.sync",
          commandId: CommandId.make(`${threadId}-read-${wake ?? headSha}`),
          threadId,
          ...key,
          startedAt: watch.startedAt,
          watch: { ...watch, headSha, checksPending: false, wakes: 1 },
          ...(checksPendingBefore === undefined ? {} : { checksPendingBefore }),
          ...(wake === undefined
            ? {}
            : {
                wake: {
                  messageId: MessageId.make(`${threadId}-${wake}`),
                  text: "Checks failed",
                  notification: {
                    source: { kind: "monitor" as const },
                    outcome: "updated" as const,
                    summary: "#7: checks failed",
                  },
                },
              }),
        });

      yield* send("work");
      yield* read("aaaaaaaaaa", "wake");
      yield* send("later");
      assert.equal((yield* runOf("wake"))?.status, "queued");
      // The agent pushes and ends its turn before the watch reads the new head.
      yield* orchestrator.dispatch({
        type: "thread.pull-request-watch.checks-reopen",
        commandId: CommandId.make(`${threadId}-push`),
        threadId,
      });
      const laterId = (yield* runOf("later"))!.id;
      const beforeEnd = yield* eventSink.latestSequence({ threadId });
      yield* end("work");
      // The queue starts in its own fiber after the run ends; the replay cannot miss its event.
      yield* eventSink.stream({ threadId, afterSequence: beforeEnd }).pipe(
        Stream.filter(
          ({ event }) =>
            event.type === "run.updated" &&
            event.payload.id === laterId &&
            event.payload.status !== "queued",
        ),
        Stream.take(1),
        Stream.runDrain,
      );
      // The held wake lets later work go ahead of it.
      assert.equal((yield* runOf("wake"))?.status, "queued");
      assert.equal((yield* runOf("later"))?.status, "starting");

      yield* end("later");
      // A read that started before the push reports the old head, so its wake never starts.
      yield* Effect.flip(read("aaaaaaaaaa", "raced", false));
      assert.equal(yield* runOf("raced"), undefined);
      yield* read("bbbbbbbbbb");
      assert.equal((yield* runOf("wake"))?.status, "cancelled");
    }),
  );

  it.effect.each(["open", "merged", "closed", "closed notice", "reopened"] as const)(
    "revalidates a pull-request wake before idle dispatch: %s",
    (mode) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const { threadId, key, watch, snapshotSyncedAt } = yield* createWatchedThread(
          `idle-${mode}`,
          mode === "reopened",
        );
        yield* orchestrator.dispatch({
          type: "thread.pull-request-link.sync",
          commandId: CommandId.make(`${threadId}-snapshot`),
          threadId,
          ...key,
          snapshot: {
            state: mode === "closed notice" || mode === "reopened" ? "closed" : mode,
            title: "Watched pull request",
            headBranch: "feature",
            baseBranch: "main",
            isDraft: false,
            updatedAt: null,
            syncedAt: snapshotSyncedAt,
          },
          stack: null,
        });
        const wakeMessageId = MessageId.make(`${threadId}-wake`);
        yield* orchestrator.dispatch({
          type: "thread.pull-request-watch.sync",
          commandId: CommandId.make(`${threadId}-wake`),
          threadId,
          ...key,
          startedAt: watch.startedAt,
          watch: mode === "closed notice" ? null : { ...watch, headSha: "abc123", wakes: 1 },
          wake: {
            messageId: wakeMessageId,
            text: mode === "closed notice" ? "Closed, stopped watching" : "Checks failed",
            notification: {
              source: { kind: "monitor" },
              outcome: "updated",
              summary:
                mode === "closed notice" ? "#7: closed, stopped watching" : "#7: checks failed",
            },
          },
        });
        const after = yield* orchestrator.getThreadProjection(threadId);
        const deliverable = mode === "open" || mode === "closed notice" || mode === "reopened";
        assert.deepEqual(
          after.runs.map((run) => [run.userMessageId, run.status]),
          deliverable ? [[wakeMessageId, "starting"]] : [],
        );
        assert.deepEqual(
          after.messages.map((message) => message.id),
          deliverable ? [wakeMessageId] : [],
        );
      }),
  );

  it.effect.each([
    { end: "merged", seenBy: "watch read" },
    { end: "closed", seenBy: "watch read" },
    { end: "merged", seenBy: "link sync" },
  ] as const)("wakes once when the watched PR is $end, seen by the $seenBy", ({ end, seenBy }) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const id = `${end}-${seenBy.replace(" ", "-")}`;
      const threadId = ThreadId.make(`runtime-pull-request-watch-end-${id}`);
      const projectId = ProjectId.make(`pr-watch-end-project-${id}`);
      yield* seedProject({
        projectId,
        title: "Watch end",
        workspaceRoot: "/workspace/watch-end",
        defaultModelSelection: null,
        createdAt: "2026-10-01T00:00:00.000Z",
      });
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make(`pr-watch-end-create-${id}`),
        threadId,
        projectId,
        title: "Watch end",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      yield* orchestrator.dispatch({
        type: "thread.pull-request.watch",
        commandId: CommandId.make(`pr-watch-end-start-${id}`),
        threadId,
        host: "github.com",
        repository: "pingdotgg/t3code",
        number: 13,
        watching: true,
        link: { url: "https://github.com/pingdotgg/t3code/pull/13", source: "agent" },
      });

      let state: "open" | "merged" | "closed" = "open";
      let hostDown = false;
      const host = Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        layerWatchSource({
          detail: () =>
            hostDown
              ? Effect.fail(
                  new PullRequestOperationError({
                    operation: "detail",
                    detail: "Host unavailable",
                  }),
                )
              : Effect.sync(() => ({
                  ...watchedPullRequestDetail({
                    projectId,
                    number: 13,
                    at: "2026-10-02T12:00:00.000Z",
                  }),
                  state,
                  checks: [
                    { name: "test", status: "success" as const, description: null, url: null },
                  ],
                })),
          activity: () =>
            Effect.succeed({
              comments: [],
              commentCount: 0,
              commentsTruncated: false,
              reviewThreads: [],
              commits: [],
            }),
        }),
      );
      const messages = Effect.map(
        orchestrator.getThreadRecords(threadId, ["messages"]),
        ({ messages }) => messages.filter((message) => message.notification !== undefined),
      );
      const summaries = Effect.map(messages, (all) =>
        all.flatMap((message) => message.notification?.summary ?? []),
      );

      const reactor = yield* PullRequestWatchReactor.makeFromSource.pipe(Effect.provide(host));
      // The first read only baselines a new watch.
      yield* reactor.sweep;
      assert.deepEqual(yield* summaries, []);

      // The host can't be read after the link sync, so only the merged snapshot can end it.
      if (seenBy === "watch read") state = end;
      if (seenBy === "link sync") {
        hostDown = true;
        yield* orchestrator.dispatch({
          type: "thread.pull-request-link.sync",
          commandId: CommandId.make(`pr-watch-end-sync-${id}`),
          threadId,
          host: "github.com",
          repository: "pingdotgg/t3code",
          number: 13,
          snapshot: {
            state: end,
            title: "Watched pull request",
            headBranch: "feature",
            baseBranch: "main",
            isDraft: false,
            updatedAt: null,
            syncedAt: "2026-10-02T12:05:00.000Z",
          },
          stack: null,
        });
      }
      yield* TestClock.adjust("10 minutes");
      yield* reactor.sweep;
      yield* TestClock.adjust("10 minutes");
      yield* reactor.sweep;

      assert.deepEqual(yield* summaries, [`#13: ${end}, stopped watching`]);
      const thread = yield* orchestrator.getThreadShell(threadId);
      assert.isUndefined(thread?.pullRequests?.[0]?.watch);
      if (end === "merged") {
        const last = (yield* messages).at(-1);
        assert.include(last?.text, "merged into main");
      }
    }),
  );

  it.effect(
    "merge-only watch ignores checks/comments, polls via lightweight preview, and wakes once merged",
    () =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const projectId = ProjectId.make("pr-watch-merge-only-project");
        const threadId = ThreadId.make("runtime-pull-request-watch-merge-only");
        yield* seedProject({
          projectId,
          title: "Merge-only watch",
          workspaceRoot: "/workspace/merge-only",
          defaultModelSelection: null,
          createdAt: "2026-10-01T00:00:00.000Z",
        });
        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("pr-merge-only-create"),
          threadId,
          projectId,
          title: "Merge-only",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
        });
        yield* orchestrator.dispatch({
          type: "thread.pull-request.watch",
          commandId: CommandId.make("pr-merge-only-start"),
          threadId,
          host: "github.com",
          repository: "pingdotgg/t3code",
          number: 99,
          watching: true,
          mode: "merge-only",
          link: { url: "https://github.com/pingdotgg/t3code/pull/99", source: "agent" },
        });

        const initialShell = yield* orchestrator.getThreadShell(threadId);
        assert.equal(initialShell?.pullRequests?.[0]?.watch?.mode, "merge-only");
        assert.deepEqual(initialShell?.pendingBackgroundTasks, [
          {
            taskId: "pull-request-watch:github.com/pingdotgg/t3code#99",
            description: "Wakes on merge · #99",
            kind: "monitor",
            mergeOnly: true,
          },
        ]);

        let state: "open" | "merged" = "open";
        let mergeQueued = false;
        let merging = false;
        const calls = { fingerprint: 0, preview: 0, detail: 0, activity: 0, invalidate: 0 };
        const at = "2026-10-02T12:00:00.000Z";
        const host = Layer.mergeAll(
          NodeServices.layer,
          NodeCrypto.layer,
          layerWatchSource({
            watchFingerprint: (input) => {
              if (input.number === 99) calls.fingerprint += 1;
              return Effect.succeed(null);
            },
            invalidate: (input) => {
              if (input.reference?.number === 99) calls.invalidate += 1;
              return Effect.void;
            },
            preview: (input) => {
              if (input.number === 99) calls.preview += 1;
              return Effect.succeed({
                projectId,
                repository: "pingdotgg/t3code",
                number: input.number,
                title: `PR ${input.number}`,
                url: `https://github.com/pingdotgg/t3code/pull/${input.number}`,
                author: { login: "agent-user", name: null, avatarUrl: null },
                state: input.number === 99 ? state : "open",
                isDraft: false,
                createdAt: at,
                updatedAt: at,
                mergeQueued: input.number === 99 && mergeQueued,
              });
            },
            detail: (input) => {
              if (input.number === 99) calls.detail += 1;
              return Effect.succeed({
                ...watchedPullRequestDetail({ projectId, number: input.number, at }),
                state: input.number === 99 ? state : "open",
                baseBranch: "release/v2",
                ...(merging && {
                  mergeQueueRemoval: { id: "removal", reason: "merged", removedAt: at },
                }),
              });
            },
            activity: (input) => {
              if (input.number === 99) calls.activity += 1;
              return Effect.succeed({
                comments: [],
                commentCount: 0,
                commentsTruncated: false,
                reviewThreads: [],
                commits: [],
              });
            },
          }),
        );
        const reactor = yield* PullRequestWatchReactor.makeFromSource.pipe(Effect.provide(host));

        // While open (even with failing checks & conflicts in preview), merge-only uses preview only and does not wake.
        yield* reactor.sweep;
        assert.deepEqual(calls, {
          fingerprint: 1,
          preview: 1,
          detail: 0,
          activity: 0,
          invalidate: 1,
        });
        assert.equal(
          (yield* orchestrator.getThreadRecords(threadId, ["messages"])).messages.length,
          0,
        );
        assert.equal(
          (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.watch?.mode,
          "merge-only",
        );

        // In the merge queue nobody has to act, so the thread waits instead of asking for the user.
        const holds = orchestrator
          .getThreadShell(threadId)
          .pipe(Effect.map((shell) => shell?.pendingBackgroundTasks?.[0]?.awaited === true));
        const texts = orchestrator
          .getThreadRecords(threadId, ["messages"])
          .pipe(Effect.map(({ messages }) => messages.map(({ text }) => text)));
        mergeQueued = true;
        yield* reactor.sweep;
        assert.isTrue(yield* holds);
        assert.deepEqual(yield* texts, []);

        // A push to another branch leaves it queued. One to its own takes it out, which is no news.
        const queuedOnWatch = orchestrator
          .getThreadShell(threadId)
          .pipe(Effect.map((shell) => shell?.pullRequests?.[0]?.watch?.mergeQueued));
        yield* orchestrator.dispatch({
          type: "thread.pull-request-watch.checks-reopen",
          commandId: CommandId.make("pr-merge-only-push"),
          threadId,
          afterPush: true,
        });
        assert.isTrue(yield* holds);
        mergeQueued = false;
        yield* reactor.sweep;
        assert.isUndefined(yield* queuedOnWatch);
        assert.deepEqual(yield* texts, []);

        // GitHub takes a pull request out of the queue just before it reads as merged.
        mergeQueued = true;
        yield* reactor.sweep;
        mergeQueued = false;
        merging = true;
        yield* reactor.sweep;
        assert.isTrue(yield* holds);
        assert.deepEqual(yield* texts, []);
        merging = false;

        // Dropped while still open: the agent hears it once, and the thread is the user's again.
        // A push from before it joined the queue does not explain that away.
        yield* reactor.sweep;
        yield* reactor.sweep;
        assert.isUndefined(yield* queuedOnWatch);
        assert.equal((yield* texts).length, 1);
        assert.include((yield* texts)[0], "left the merge queue without merging");

        // Once merged, preview detects merge, detail is fetched once for baseBranch, agent wakes, and watch ends.
        mergeQueued = true;
        yield* reactor.sweep;
        mergeQueued = false;
        state = "merged";
        yield* reactor.sweep;
        assert.deepEqual(calls, {
          fingerprint: 9,
          preview: 9,
          detail: 4,
          activity: 0,
          invalidate: 9,
        });
        const afterMessages = (yield* orchestrator.getThreadRecords(threadId, ["messages"]))
          .messages;
        assert.equal(afterMessages.length, 2);
        assert.isTrue(afterMessages.some(({ text }) => text.includes("merged into release/v2")));
        assert.isUndefined(
          (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.watch,
        );
      }),
  );

  it.effect(
    "merge-only watch skips preview when host watchFingerprint status is unchanged and wakes when it changes",
    () =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const projectId = ProjectId.make("pr-watch-merge-fp-project");
        const threadId = ThreadId.make("runtime-pull-request-watch-merge-fp");
        yield* seedProject({
          projectId,
          title: "Merge-only fingerprint",
          workspaceRoot: "/workspace/merge-fp",
          defaultModelSelection: null,
          createdAt: "2026-10-01T00:00:00.000Z",
        });
        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("pr-merge-fp-create"),
          threadId,
          projectId,
          title: "Merge-only fingerprint",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
        });
        yield* orchestrator.dispatch({
          type: "thread.pull-request.watch",
          commandId: CommandId.make("pr-merge-fp-start"),
          threadId,
          host: "github.com",
          repository: "pingdotgg/t3code",
          number: 98,
          watching: true,
          mode: "merge-only",
          link: { url: "https://github.com/pingdotgg/t3code/pull/98", source: "agent" },
        });

        let status = "open:sha1:pending";
        let state: "open" | "merged" = "open";
        const calls = { fingerprint: 0, preview: 0, detail: 0, activity: 0 };
        const at = "2026-10-02T12:00:00.000Z";
        const host = Layer.mergeAll(
          NodeServices.layer,
          NodeCrypto.layer,
          layerWatchSource({
            watchFingerprint: (input) => {
              if (input.number !== 98) return Effect.succeed(null);
              calls.fingerprint += 1;
              return Effect.succeed({ status, remarks: "remarks-1" });
            },
            invalidate: () => Effect.void,
            preview: (input) => {
              if (input.number === 98) calls.preview += 1;
              return Effect.succeed({
                projectId,
                repository: "pingdotgg/t3code",
                number: input.number,
                title: `PR ${input.number}`,
                url: `https://github.com/pingdotgg/t3code/pull/${input.number}`,
                author: { login: "agent-user", name: null, avatarUrl: null },
                state: input.number === 98 ? state : "open",
                isDraft: false,
                createdAt: at,
                updatedAt: at,
              });
            },
            detail: (input) => {
              if (input.number === 98) calls.detail += 1;
              return Effect.succeed({
                ...watchedPullRequestDetail({ projectId, number: input.number, at }),
                state: input.number === 98 ? state : "open",
              });
            },
            activity: (input) => {
              if (input.number === 98) calls.activity += 1;
              return Effect.succeed({
                comments: [],
                commentCount: 0,
                commentsTruncated: false,
                reviewThreads: [],
                commits: [],
              });
            },
          }),
        );
        const reactor = yield* PullRequestWatchReactor.makeFromSource.pipe(Effect.provide(host));

        // First sweep establishes fingerprint baseline via one preview read.
        yield* reactor.sweep;
        assert.deepEqual(calls, { fingerprint: 1, preview: 1, detail: 0, activity: 0 });

        // Second sweep with identical fingerprint status performs zero preview/detail/activity calls.
        yield* reactor.sweep;
        assert.deepEqual(calls, { fingerprint: 2, preview: 1, detail: 0, activity: 0 });

        // Status changes to merged -> preview runs, detects merge, wakes thread and clears watch.
        status = "merged:sha1:pass";
        state = "merged";
        yield* reactor.sweep;
        assert.deepEqual(calls, { fingerprint: 3, preview: 2, detail: 1, activity: 0 });
        assert.equal(
          (yield* orchestrator.getThreadRecords(threadId, ["messages"])).messages.length,
          1,
        );
        assert.isUndefined(
          (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.watch,
        );
      }),
  );

  it.effect(
    "mixed active and merge-only watches on the same PR wake only active on checks and both on merge",
    () =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const projectId = ProjectId.make("pr-watch-mixed-project");
        const activeThread = ThreadId.make("runtime-pr-watch-mixed-active");
        const mergeThread = ThreadId.make("runtime-pr-watch-mixed-merge");
        yield* seedProject({
          projectId,
          title: "Mixed watch",
          workspaceRoot: "/workspace/mixed",
          defaultModelSelection: null,
          createdAt: "2026-10-01T00:00:00.000Z",
        });
        for (const [threadId, mode] of [
          [activeThread, "active" as const],
          [mergeThread, "merge-only" as const],
        ] as const) {
          yield* orchestrator.dispatch({
            type: "thread.create",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make(`pr-mixed-create-${mode}`),
            threadId,
            projectId,
            title: `Mixed ${mode}`,
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
          });
          yield* orchestrator.dispatch({
            type: "thread.pull-request.watch",
            commandId: CommandId.make(`pr-mixed-start-${mode}`),
            threadId,
            host: "github.com",
            repository: "pingdotgg/t3code",
            number: 100,
            watching: true,
            mode,
            link: { url: "https://github.com/pingdotgg/t3code/pull/100", source: "agent" },
          });
        }

        let state: "open" | "merged" = "open";
        let headSha = "abc1234def";
        const at = "2026-10-02T12:00:00.000Z";
        const host = Layer.mergeAll(
          NodeServices.layer,
          NodeCrypto.layer,
          layerWatchSource({
            watchFingerprint: () => Effect.succeed(null),
            detail: (input) =>
              Effect.sync(() => ({
                ...watchedPullRequestDetail({ projectId, number: input.number, at }),
                state: input.number === 100 ? state : "open",
                headSha,
              })),
            activity: () =>
              Effect.succeed({
                comments: [],
                commentCount: 0,
                commentsTruncated: false,
                reviewThreads: [],
                commits: [],
              }),
          }),
        );
        const reactor = yield* PullRequestWatchReactor.makeFromSource.pipe(Effect.provide(host));

        // The first read only baselines both watches.
        yield* reactor.sweep;
        for (const threadId of [activeThread, mergeThread]) {
          assert.equal(
            (yield* orchestrator.getThreadRecords(threadId, ["messages"])).messages.length,
            0,
          );
        }

        // A new head with a failing check wakes activeThread only, not mergeThread.
        headSha = "bbbbbbbbbb";
        yield* TestClock.adjust("11 minutes");
        yield* reactor.sweep;
        assert.equal(
          (yield* orchestrator.getThreadRecords(activeThread, ["messages"])).messages.length,
          1,
        );
        assert.equal(
          (yield* orchestrator.getThreadRecords(mergeThread, ["messages"])).messages.length,
          0,
        );

        // Second sweep after quiet reread window: PR merges — both threads wake and clear their watches.
        state = "merged";
        yield* TestClock.adjust("11 minutes");
        yield* reactor.sweep;
        assert.equal(
          (yield* orchestrator.getThreadRecords(activeThread, ["messages"])).messages.length,
          2,
        );
        assert.equal(
          (yield* orchestrator.getThreadRecords(mergeThread, ["messages"])).messages.length,
          1,
        );
        assert.isUndefined(
          (yield* orchestrator.getThreadShell(activeThread))?.pullRequests?.[0]?.watch,
        );
        assert.isUndefined(
          (yield* orchestrator.getThreadShell(mergeThread))?.pullRequests?.[0]?.watch,
        );
      }),
  );

  it.effect(
    "switching watch mode from active to merge-only bumps startedAt and ignores stale active syncs",
    () =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const projectId = ProjectId.make("pr-watch-mode-switch-project");
        const threadId = ThreadId.make("runtime-pr-watch-mode-switch");
        yield* seedProject({
          projectId,
          title: "Mode switch",
          workspaceRoot: "/workspace/mode-switch",
          defaultModelSelection: null,
          createdAt: "2026-10-01T00:00:00.000Z",
        });
        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("pr-mode-switch-create"),
          threadId,
          projectId,
          title: "Mode switch",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
        });
        yield* orchestrator.dispatch({
          type: "thread.pull-request.watch",
          commandId: CommandId.make("pr-mode-switch-active"),
          threadId,
          host: "github.com",
          repository: "pingdotgg/t3code",
          number: 101,
          watching: true,
          mode: "active",
          link: { url: "https://github.com/pingdotgg/t3code/pull/101", source: "agent" },
        });
        const activeWatch = (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]
          ?.watch;
        assert.isDefined(activeWatch);
        yield* TestClock.adjust("10 seconds");
        yield* orchestrator.dispatch({
          type: "thread.pull-request.watch",
          commandId: CommandId.make("pr-mode-switch-merge"),
          threadId,
          host: "github.com",
          repository: "pingdotgg/t3code",
          number: 101,
          watching: true,
          mode: "merge-only",
        });
        const mergeWatch = (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.watch;
        assert.equal(mergeWatch?.mode, "merge-only");
        assert.notEqual(mergeWatch?.startedAt, activeWatch?.startedAt);

        // Stale sync carrying the old active startedAt must be rejected.
        const rejected = yield* orchestrator
          .dispatch({
            type: "thread.pull-request-watch.sync",
            commandId: CommandId.make("pr-mode-switch-stale-sync"),
            threadId,
            host: "github.com",
            repository: "pingdotgg/t3code",
            number: 101,
            startedAt: activeWatch!.startedAt,
            watch: { ...activeWatch!, mode: "active", wakes: 1 },
            wake: {
              messageId: MessageId.make("stale-wake"),
              text: "Should be ignored",
              notification: {
                source: { kind: "monitor" },
                outcome: "updated",
                summary: "#101: stale",
                detail: "Should be ignored",
              },
            },
          })
          .pipe(Effect.flip);
        assert.equal(rejected._tag, "OrchestratorDispatchError");
        assert.equal(
          (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.watch?.mode,
          "merge-only",
        );
        assert.equal(
          (yield* orchestrator.getThreadRecords(threadId, ["messages"])).messages.length,
          0,
        );
      }),
  );
});
