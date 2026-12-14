import {
  EnvironmentId,
  IssueOperationError,
  IssueTrackerKind,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type IssueDetail,
  type OrchestrationProjectShell,
  type ThreadIssueLink,
  SourceControlProviderKind,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import {
  IssueTrackerError,
  type StandaloneIssueTrackerApi,
} from "@t3tools/source-control-core/server/IssueTracker";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import type { Tool } from "effect/ai";

import * as ServerSecretStore from "../../../auth/ServerSecretStore.ts";
import * as IssueService from "../../../issue/IssueService.ts";
import {
  encodeIssueTrackerCredential,
  issueTrackerSecretName,
} from "../../../issue/IssueTrackerHostLive.ts";
import * as IssueTrackerRegistry from "../../../issue/IssueTrackerRegistry.ts";
import * as JiraConnection from "../../../issue/JiraConnection.ts";
import * as Orchestrator from "../../../orchestration-v2/Orchestrator.ts";
import * as ThreadIssueService from "../../../orchestration-v2/ThreadIssueService.ts";
import { v2PullRequestThread } from "../../../orchestration-v2/testkit/pullRequestFixtures.ts";
import * as IssueTrackerBindings from "../../../persistence/IssueTrackerBindings.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../../../project/RepositoryIdentityResolver.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";
import * as IssuesHandlers from "./handlers.ts";
import { IssuesToolkit } from "./tools.ts";

const PROJECT_ID = ProjectId.make("project-1");
const THREAD_ID = ThreadId.make("thread-1");
const GITHUB = IssueTrackerKind.make("github");
const JIRA = IssueTrackerKind.make("jira");

const invocation = (
  capabilities: ReadonlyArray<McpInvocationContext.McpCapability>,
): McpInvocationContext.McpInvocationScope => ({
  environmentId: EnvironmentId.make("environment-1"),
  requestNamespace: "provider-session-1",
  thread: {
    threadId: THREAD_ID,
    providerSessionId: "provider-session-1",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  capabilities: new Set(capabilities),
  issuedAt: 1,
});

const project: OrchestrationProjectShell = {
  id: PROJECT_ID,
  title: "Project",
  workspaceRoot: "/workspace/project",
  defaultModelSelection: null,
  scripts: [],
  repositoryIdentity: {
    canonicalKey: "github.com/t3tools/t3code",
    locator: {
      source: "git-remote",
      remoteName: "origin",
      remoteUrl: "git@github.com:T3Tools/T3Code.git",
    },
    provider: SourceControlProviderKind.make("github"),
    displayName: "T3Tools/T3Code",
    owner: "T3Tools",
    name: "T3Code",
  },
  createdAt: "2026-08-01T00:00:00.000Z",
  updatedAt: "2026-08-01T00:00:00.000Z",
};

function makeThread(issues: ReadonlyArray<ThreadIssueLink>) {
  return {
    ...v2PullRequestThread({
      id: THREAD_ID,
      projectId: PROJECT_ID,
      title: "Thread",
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      pullRequests: [],
      createdAt: "2026-08-01T00:00:00.000Z",
      updatedAt: "2026-08-20T00:00:00.000Z",
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      latestUserMessageAt: "2026-08-20T00:00:00.000Z",
    }),
    issues,
  };
}

const detail: IssueDetail = {
  tracker: GITHUB,
  host: "github.com",
  scope: "t3tools/t3code",
  key: "7",
  displayKey: "#7",
  title: "Seven",
  url: "https://github.com/T3Tools/T3Code/issues/7",
  author: null,
  state: { category: "open", name: "open" },
  createdAt: "2026-08-01T00:00:00.000Z",
  updatedAt: "2026-08-02T00:00:00.000Z",
  closedAt: null,
  assignees: [],
  labels: [],
  commentCount: 0,
  projectId: PROJECT_ID,
  projectTitle: "Project",
  writable: true,
  capabilities: {
    create: true,
    edit: true,
    comment: true,
    labels: true,
    assignees: true,
    reactions: false,
    templates: false,
    linkedPullRequests: true,
    events: true,
    search: true,
  },
  states: [],
  viewerPermissions: { setState: true, comment: true, edit: true, labels: true, assignees: true },
  viewer: null,
  body: "",
  comments: [],
  commentsCursor: null,
  events: [],
  linkedPullRequests: [],
};

const projectLayer = Layer.mock(ProjectService.ProjectService)({
  getShell: (id) => Effect.succeed(id === PROJECT_ID ? Option.some(project) : Option.none()),
  listShells: () => Effect.succeed([project]),
});

const makeHarness = Effect.fn("makeIssuesToolkitHarness")(function* (
  issues: ReadonlyArray<ThreadIssueLink> = [],
  issueLayer?: Layer.Layer<IssueService.IssueService>,
  jiraSite?: string,
) {
  const links = yield* Ref.make<ReadonlyArray<ThreadIssueService.LinkThreadIssueInput>>([]);
  const issueService =
    issueLayer ??
    Layer.mock(IssueService.IssueService)({
      detail: () => Effect.succeed(detail),
      linkMetadata: () => Effect.succeed(detail),
      projectScope: (projectId) =>
        Effect.succeed({
          projectId,
          tracker: GITHUB,
          host: "github.com",
          scope: "t3tools/t3code",
        }),
      resolveUrl: (url) =>
        Effect.succeed({
          projectId: PROJECT_ID,
          tracker: GITHUB,
          host: "github.com",
          scope: "t3tools/t3code",
          key: url.split("/").at(-1)!,
          writable: true,
        }),
    });
  const jiraConnection = JiraConnection.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        issueService,
        Layer.mock(ServerSecretStore.ServerSecretStore)({
          get: (name) =>
            Effect.succeed(
              jiraSite !== undefined && name === issueTrackerSecretName(JIRA)
                ? Option.some(
                    encodeIssueTrackerCredential({
                      token: "secret",
                      fields: { site: jiraSite, email: "me@acme.test" },
                    }),
                  )
                : Option.none(),
            ),
        }),
      ),
    ),
  );
  const layerDependencies = Layer.mergeAll(
    projectLayer,
    Layer.mock(Orchestrator.OrchestratorV2)({
      getThreadShell: (id) => Effect.succeed(id === THREAD_ID ? makeThread(issues) : null),
    }),
    issueService,
    jiraConnection,
    Layer.mock(ThreadIssueService.ThreadIssueService)({
      link: (input) =>
        Ref.update(links, (recorded) => [...recorded, input]).pipe(
          Effect.as({ alreadyLinked: false }),
        ),
      unlink: () => Effect.succeed({ wasLinked: true }),
    }),
    McpToolAccessTestkit.liveThreadsLayer,
  );
  const toolkit = yield* IssuesToolkit.pipe(
    Effect.provide(
      McpToolAccess.HandlersLayer.layer(IssuesHandlers.layer).pipe(
        Layer.provide(layerDependencies),
      ),
    ),
  );
  const call = <Name extends keyof typeof IssuesToolkit.tools>(
    name: Name,
    params: Parameters<typeof toolkit.handle<Name>>[1],
    capabilities: ReadonlyArray<McpInvocationContext.McpCapability> = ["issues"],
  ) =>
    toolkit.handle(name, params).pipe(
      Stream.unwrap,
      Stream.runCollect,
      Effect.map(
        (chunk) => chunk.at(-1)!.result as Tool.Success<(typeof IssuesToolkit.tools)[Name]>,
      ),
      Effect.provideService(McpInvocationContext.McpInvocationContext, invocation(capabilities)),
      Effect.provide(layerDependencies),
    );
  return { links, call };
});

describe("issue toolkit handlers", () => {
  it.effect("returns a Linear issue by URL with one issue read left before the rate limit", () =>
    Effect.gen(function* () {
      const tracker = IssueTrackerKind.make("linear");
      const host = "linear.app";
      const url = "https://linear.app/acme/issue/ENG-7/seven";
      const readsLeft = yield* Ref.make(1);
      const linear: StandaloneIssueTrackerApi = {
        kind: tracker,
        capabilities: detail.capabilities,
        standalone: {
          tracker,
          displayName: "Linear",
          host,
          scopeNoun: "team",
          credential: { label: "Personal API key", helpUrl: null },
        },
        parseIssueUrl: (link) =>
          link.href === url ? { host, workspace: "acme", scope: "ENG", key: "ENG-7" } : null,
        probeCredential: () => Effect.succeed({ account: "user", scopes: [] }),
        getViewer: () => Effect.succeed("user"),
        listIssues: () => Effect.succeed({ items: [], nextCursor: null }),
        getComments: () => Effect.succeed({ comments: [], nextCursor: null }),
        getIssue: ({ key }) =>
          Ref.getAndUpdate(readsLeft, (left) => left - 1).pipe(
            Effect.flatMap((left) =>
              left > 0
                ? Effect.succeed({
                    ...detail,
                    reactions: [],
                    key,
                    url,
                    displayKey: key,
                    body: "Repro steps",
                  })
                : Effect.fail(
                    new IssueTrackerError({
                      tracker,
                      operation: "getIssue",
                      reason: "rate-limited",
                      detail: "Linear's rate limit was reached.",
                    }),
                  ),
            ),
          ),
      };
      const issueLayer = IssueService.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            projectLayer,
            Layer.mock(RepositoryIdentityResolver.RepositoryIdentityResolver)({}),
            Layer.mock(IssueTrackerBindings.IssueTrackerBindingsRepository)({
              list: () => Effect.succeed(new Map([[PROJECT_ID, { tracker, scope: "ENG" }]])),
            }),
            Layer.succeed(
              IssueTrackerRegistry.IssueTrackerRegistry,
              IssueTrackerRegistry.fromTrackers([linear]),
            ),
          ),
        ),
      );
      const harness = yield* makeHarness([], issueLayer);
      const result = yield* harness.call("read_issue", { url }).pipe(Effect.result);
      expect(result).toMatchObject({
        _tag: "Success",
        success: { url, displayKey: "ENG-7", title: "Seven", body: "Repro steps" },
      });
    }),
  );

  it.effect("files an issue in the bound Linear team an agent names", () =>
    Effect.gen(function* () {
      const tracker = IssueTrackerKind.make("linear");
      const host = "linear.app";
      const filedIn = yield* Ref.make<ReadonlyArray<string>>([]);
      const linear: StandaloneIssueTrackerApi = {
        kind: tracker,
        capabilities: detail.capabilities,
        standalone: {
          tracker,
          displayName: "Linear",
          host,
          scopeNoun: "team",
          credential: { label: "Personal API key", helpUrl: null },
        },
        parseIssueUrl: () => null,
        probeCredential: () => Effect.succeed({ account: "user", scopes: [] }),
        getViewer: () => Effect.succeed("user"),
        listIssues: () => Effect.succeed({ items: [], nextCursor: null }),
        getComments: () => Effect.succeed({ comments: [], nextCursor: null }),
        getIssue: () => Effect.die("unused"),
        create: ({ scope }) =>
          Ref.update(filedIn, (teams) => [...teams, scope]).pipe(
            Effect.as({
              key: `${scope}-1`,
              url: `https://linear.app/acme/issue/${scope}-1`,
              displayKey: `${scope}-1`,
            }),
          ),
      };
      const issueLayer = IssueService.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            projectLayer,
            Layer.mock(RepositoryIdentityResolver.RepositoryIdentityResolver)({}),
            Layer.mock(IssueTrackerBindings.IssueTrackerBindingsRepository)({
              list: () =>
                Effect.succeed(
                  new Map([[PROJECT_ID, { tracker, scope: "ENG", additionalScopes: ["OPS"] }]]),
                ),
            }),
            Layer.succeed(
              IssueTrackerRegistry.IssueTrackerRegistry,
              IssueTrackerRegistry.fromTrackers([linear]),
            ),
          ),
        ),
      );
      const harness = yield* makeHarness([], issueLayer);

      expect(
        yield* harness.call("create_issue", { title: "Backup ran twice", scope: "ops" }),
      ).toMatchObject({ tracker, scope: "OPS", key: "OPS-1" });
      expect(yield* harness.call("create_issue", { title: "Label typo" })).toMatchObject({
        scope: "ENG",
        key: "ENG-1",
      });
      const unbound = yield* harness
        .call("create_issue", { title: "Flaky test", scope: "QA" })
        .pipe(Effect.flip);
      expect(unbound).toMatchObject({ _tag: "IssueOperationError", reason: "not-found" });
      expect(unbound.message).toContain("Use one of: ENG, OPS.");
      expect(yield* Ref.get(filedIn)).toEqual(["OPS", "ENG"]);
    }),
  );

  it.effect("refuses a credential without the issues capability", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const error = yield* harness
        .call("list_thread_issues", {}, ["pull-requests"])
        .pipe(Effect.flip);
      expect(error).toMatchObject({ _tag: "McpCapabilityUnavailableError", capability: "issues" });
      // Naming the project or the issue outright must not skip the check.
      const refused = { _tag: "McpCapabilityUnavailableError", capability: "issues" };
      expect(
        yield* harness
          .call("list_issues", { projectId: PROJECT_ID }, ["pull-requests"])
          .pipe(Effect.flip),
      ).toMatchObject(refused);
      expect(
        yield* harness
          .call("read_issue", { projectId: PROJECT_ID, key: "7" }, ["pull-requests"])
          .pipe(Effect.flip),
      ).toMatchObject(refused);
      expect(
        yield* harness
          .call("read_issue", { projectId: PROJECT_ID, url: detail.url }, ["pull-requests"])
          .pipe(Effect.flip),
      ).toMatchObject(refused);
    }),
  );

  it.effect("links by URL with source agent on the token's thread", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const result = yield* harness.call("link_issue", {
        url: "https://github.com/T3Tools/T3Code/issues/7",
      });
      expect(result).toEqual({
        projectId: PROJECT_ID,
        tracker: "github",
        host: "github.com",
        scope: "t3tools/t3code",
        key: "7",
        url: "https://github.com/T3Tools/T3Code/issues/7",
        alreadyLinked: false,
      });
      expect(yield* Ref.get(harness.links)).toEqual([
        {
          threadId: THREAD_ID,
          ref: {
            projectId: PROJECT_ID,
            tracker: "github",
            host: "github.com",
            scope: "t3tools/t3code",
            key: "7",
          },
          url: "https://github.com/T3Tools/T3Code/issues/7",
          displayKey: detail.displayKey,
          title: detail.title,
          source: "agent",
        },
      ]);
    }),
  );

  it.effect("reads but refuses to link an issue another project only lends its tracker for", () =>
    Effect.gen(function* () {
      const lent = { ...detail, projectId: ProjectId.make("other"), writable: false };
      const harness = yield* makeHarness(
        [],
        Layer.mock(IssueService.IssueService)({
          detail: () => Effect.succeed(lent),
          linkMetadata: () => Effect.succeed(lent),
          resolveUrl: (url) =>
            Effect.succeed({
              projectId: ProjectId.make("other"),
              tracker: GITHUB,
              host: "github.com",
              scope: "acme/api",
              key: url.split("/").at(-1)!,
              writable: false,
            }),
        }),
      );
      const url = "https://github.com/acme/api/issues/5";
      expect(yield* harness.call("read_issue", { url })).toMatchObject({ key: "5" });
      for (const params of [{ url }, { url, projectId: PROJECT_ID }]) {
        expect(yield* harness.call("link_issue", params).pipe(Effect.flip)).toMatchObject({
          _tag: "IssueOperationError",
          operation: "link",
        });
      }
      expect(yield* Ref.get(harness.links)).toEqual([]);
    }),
  );

  it.effect("lists linked issues from the thread shell as they were named when linked", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness([
        {
          tracker: GITHUB,
          host: "github.com",
          scope: "t3tools/t3code",
          key: "7",
          projectId: PROJECT_ID,
          url: detail.url,
          source: "manual",
          linkedAt: "2026-08-10T00:00:00.000Z",
          displayKey: "#7",
          title: "Seven",
        },
      ]);
      const result = yield* harness.call("list_thread_issues", {});
      expect(result.issues).toMatchObject([{ key: "7", title: "Seven", displayKey: "#7" }]);
      const unlinked = yield* harness.call("unlink_issue", { url: detail.url });
      expect(unlinked.wasLinked).toBe(true);
    }),
  );

  describe("a bare Jira key with Jira connected", () => {
    const LINEAR = IssueTrackerKind.make("linear");
    const site = "https://acme.atlassian.net";

    const makeProjectIssues = (binding: { tracker: IssueTrackerKind; scope: string }) => {
      const resolvedUrls: Array<string> = [];
      const selects: Array<{ key?: string | undefined; scope?: string | undefined } | undefined> =
        [];
      const layer = Layer.mock(IssueService.IssueService)({
        linkMetadata: (ref) =>
          Effect.succeed({
            ...detail,
            tracker: ref.tracker,
            key: ref.key,
            displayKey: ref.key,
            url: `https://tracker.test/${ref.key}`,
          }),
        projectScope: (projectId, select) => {
          selects.push(select);
          const covers =
            select?.scope === undefined || select.scope.toUpperCase() === binding.scope;
          return covers
            ? Effect.succeed({
                projectId,
                tracker: binding.tracker,
                host: "tracker.test",
                scope: binding.scope,
              })
            : Effect.fail(
                new IssueOperationError({
                  operation: "scope",
                  reason: "not-found",
                  detail: `This project does not track ${select.scope}.`,
                }),
              );
        },
        resolveUrl: (url) => {
          resolvedUrls.push(url);
          const key = url.split("/").at(-1)!;
          return Effect.succeed({
            projectId: PROJECT_ID,
            tracker: JIRA,
            host: "atlassian.net",
            scope: key.slice(0, key.lastIndexOf("-")),
            key,
            writable: true,
          });
        },
      });
      return { layer, resolvedUrls, selects };
    };

    it.effect("links through the connected site in a project without a Jira binding", () =>
      Effect.gen(function* () {
        const { layer, resolvedUrls } = makeProjectIssues({
          tracker: GITHUB,
          scope: "t3tools/t3code",
        });
        const harness = yield* makeHarness([], layer, "acme");
        const result = yield* harness.call("link_issue", { key: "acme-7" });
        expect(resolvedUrls).toEqual([`${site}/browse/ACME-7`]);
        expect(result).toEqual({
          projectId: PROJECT_ID,
          tracker: "jira",
          host: "atlassian.net",
          scope: "ACME",
          key: "ACME-7",
          url: `${site}/browse/ACME-7`,
          alreadyLinked: false,
        });
        expect((yield* Ref.get(harness.links)).map((link) => link.url)).toEqual([
          `${site}/browse/ACME-7`,
        ]);
      }),
    );

    it.effect("leaves a key to the project's own tracker when a binding covers its prefix", () =>
      Effect.gen(function* () {
        const { layer, resolvedUrls } = makeProjectIssues({ tracker: LINEAR, scope: "ENG" });
        const harness = yield* makeHarness([], layer, "acme");
        const result = yield* harness.call("link_issue", { key: "ENG-7" });
        expect(resolvedUrls).toEqual([]);
        expect(result).toMatchObject({ tracker: "linear", scope: "ENG", key: "ENG-7" });
      }),
    );

    it.effect("leaves a bare issue number to the project's own tracker", () =>
      Effect.gen(function* () {
        const { layer, resolvedUrls } = makeProjectIssues({
          tracker: GITHUB,
          scope: "t3tools/t3code",
        });
        const harness = yield* makeHarness([], layer, "acme");
        const result = yield* harness.call("link_issue", { key: "42" });
        expect(resolvedUrls).toEqual([]);
        expect(result).toMatchObject({ tracker: "github", key: "42" });
      }),
    );

    it.effect("unlinks by key the same way", () =>
      Effect.gen(function* () {
        const { layer, resolvedUrls } = makeProjectIssues({
          tracker: GITHUB,
          scope: "t3tools/t3code",
        });
        const harness = yield* makeHarness([], layer, "acme");
        const unlinked = yield* harness.call("unlink_issue", { key: "ACME-7" });
        expect(unlinked).toMatchObject({ key: "ACME-7", wasLinked: false });
        expect(resolvedUrls).toEqual([`${site}/browse/ACME-7`]);
      }),
    );

    it.effect("is not resolved while Jira is not connected", () =>
      Effect.gen(function* () {
        const { layer, resolvedUrls } = makeProjectIssues({
          tracker: GITHUB,
          scope: "t3tools/t3code",
        });
        const harness = yield* makeHarness([], layer);
        const error = yield* harness.call("link_issue", { key: "ACME-7" }).pipe(Effect.result);
        expect(resolvedUrls).toEqual([]);
        expect(error._tag).toBe("Success");
      }),
    );
  });
});
