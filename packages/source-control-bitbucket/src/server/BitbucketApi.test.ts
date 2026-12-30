import { SecretProviderId, SourceControlProviderKind } from "@t3tools/contracts";
import { assert, it, vi } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as ConfigProvider from "effect/ConfigProvider";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Result from "effect/Result";
import * as TestClock from "effect/testing/TestClock";
import { HttpClient, HttpClientError, HttpClientRequest, HttpClientResponse } from "effect/http";

import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import type { PullRequestProviderError } from "@t3tools/source-control-core/server/PullRequestProvider";
import type * as SourceControlHost from "@t3tools/source-control-core/server/SourceControlHost";
import * as TestSourceControlHost from "@t3tools/source-control-testing/TestSourceControlHost";

import * as BitbucketApi from "./BitbucketApi.ts";
import * as BitbucketPullRequestApi from "./BitbucketPullRequestApi.ts";
import * as BitbucketPullRequestProvider from "./BitbucketPullRequestProvider.ts";

type HostGit = SourceControlHost.SourceControlHost["Service"]["git"];

const bitbucketPullRequest = {
  id: 42,
  title: "Add Bitbucket provider",
  state: "OPEN",
  updated_on: "2026-01-02T00:00:00.000Z",
  links: {
    html: {
      href: "https://bitbucket.org/pingdotgg/t3code/pull-requests/42",
    },
  },
  source: {
    branch: { name: "feature/source-control" },
    repository: {
      full_name: "octocat/t3code",
      workspace: { slug: "octocat" },
    },
  },
  destination: {
    branch: { name: "main" },
    repository: {
      full_name: "pingdotgg/t3code",
      workspace: { slug: "pingdotgg" },
    },
  },
};

const repositoryJson = {
  full_name: "pingdotgg/t3code",
  links: {
    html: { href: "https://bitbucket.org/pingdotgg/t3code" },
    clone: [
      { name: "https", href: "https://bitbucket.org/pingdotgg/t3code.git" },
      { name: "ssh", href: "git@bitbucket.org:pingdotgg/t3code.git" },
    ],
  },
  mainbranch: { name: "main" },
};

const gitOutput = (stdout: string) => ({
  exitCode: ChildProcessSpawner.ExitCode(0),
  stdout,
  stderr: "",
  stdoutTruncated: false,
  stderrTruncated: false,
});

function makeLayer(input: {
  readonly response: (request: HttpClientRequest.HttpClientRequest) => Response;
  /** Holds the answer until it resolves, in place of answering at once. */
  readonly answer?: (response: Response) => Effect.Effect<Response>;
  readonly requestFailure?: (
    request: HttpClientRequest.HttpClientRequest,
  ) => HttpClientError.HttpClientError;
  readonly stall?: boolean;
  readonly git?: Partial<HostGit>;
  readonly env?: Record<string, string>;
  readonly remoteUrl?: string;
}) {
  const execute = vi.fn((request: HttpClientRequest.HttpClientRequest, _signal: AbortSignal) =>
    input.stall
      ? Effect.never
      : input.requestFailure
        ? Effect.fail(input.requestFailure(request))
        : (input.answer ?? Effect.succeed)(input.response(request)).pipe(
            Effect.map((response) => HttpClientResponse.fromWeb(request, response)),
          ),
  );
  const gitMock = {
    execute: vi.fn<HostGit["execute"]>(() =>
      Effect.succeed(gitOutput("git@bitbucket.org:pingdotgg/t3code.git\n")),
    ),
    readConfigValue: vi.fn<HostGit["readConfigValue"]>(() =>
      Effect.succeed<string | null>("git@bitbucket.org:pingdotgg/t3code.git"),
    ),
    resolvePrimaryRemoteName: vi.fn<HostGit["resolvePrimaryRemoteName"]>(() =>
      Effect.succeed("origin"),
    ),
    ensureRemote: vi.fn<HostGit["ensureRemote"]>(() => Effect.succeed("octocat")),
    fetchRemoteBranch: vi.fn<HostGit["fetchRemoteBranch"]>(() => Effect.void),
    fetchRemoteTrackingBranch: vi.fn<HostGit["fetchRemoteTrackingBranch"]>(() => Effect.void),
    setBranchUpstream: vi.fn<HostGit["setBranchUpstream"]>(() => Effect.void),
    switchRef: vi.fn<HostGit["switchRef"]>((request) =>
      Effect.succeed({ refName: request.refName }),
    ),
    listLocalBranchNames: vi.fn<HostGit["listLocalBranchNames"]>(() => Effect.succeed([])),
  };
  const git = {
    ...gitMock,
    ...input.git,
  } satisfies Partial<HostGit>;

  const listRemotes = vi.fn(() =>
    Effect.succeed({
      remotes: [
        {
          name: "origin",
          url: input.remoteUrl ?? "git@bitbucket.org:pingdotgg/t3code.git",
          pushUrl: Option.none(),
          isPrimary: true,
        },
      ],
      freshness: {
        source: "live-local" as const,
        observedAt: DateTime.makeUnsafe("1970-01-01T00:00:00.000Z"),
        expiresAt: Option.none(),
      },
    }),
  );
  // The outer effect resolves the repository; the inner one lists its remotes.
  const resolve = vi.fn((_cwd: string) => Effect.succeed(Effect.suspend(listRemotes)));

  const layer = BitbucketApi.layer.pipe(
    Layer.provide(SourceControlRateLimit.layer),
    Layer.provide(
      Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make((request, _url, signal) => execute(request, signal)),
      ),
    ),
    Layer.provide(
      ConfigProvider.layer(
        ConfigProvider.fromEnv({
          env: input.env ?? {
            T3CODE_BITBUCKET_API_BASE_URL: "https://api.test.local/2.0",
            T3CODE_BITBUCKET_EMAIL: "user@example.com",
            T3CODE_BITBUCKET_API_TOKEN: "token",
          },
        }),
      ),
    ),
    Layer.provideMerge(TestSourceControlHost.layer({ git: { ...git, remotes: resolve } })),
    Layer.provideMerge(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
  );

  return { execute, git: gitMock, resolve, listRemotes, layer };
}

it.effect("parses pull request responses from the Bitbucket REST API", () => {
  const { execute, layer } = makeLayer({
    response: () =>
      Response.json({
        ...bitbucketPullRequest,
        destination: { ...bitbucketPullRequest.destination, branch: { name: "main\u00a0" } },
      }),
  });

  return Effect.gen(function* () {
    const bitbucket = yield* BitbucketApi.BitbucketApi;
    const result = yield* bitbucket.getPullRequest({
      cwd: "/repo",
      reference: "#42",
    });

    assert.deepStrictEqual(result, {
      number: 42,
      title: "Add Bitbucket provider",
      url: "https://bitbucket.org/pingdotgg/t3code/pull-requests/42",
      baseRefName: "main\u00a0",
      headRefName: "feature/source-control",
      state: "open",
      updatedAt: Option.some(DateTime.makeUnsafe("2026-01-02T00:00:00.000Z")),
      isCrossRepository: true,
      headRepositoryNameWithOwner: "octocat/t3code",
      headRepositoryOwnerLogin: "octocat",
    });
    assert.strictEqual(
      execute.mock.calls[0]?.[0].url,
      "https://api.test.local/2.0/repositories/pingdotgg/t3code/pullrequests/42",
    );
  }).pipe(Effect.provide(layer));
});

it.effect.each([false, true])("honors PR URL repositories, context=%s", (withContext) => {
  const { execute, git, layer } = makeLayer({
    response: (request) =>
      Response.json(
        request.url.endsWith("/pullrequests/42")
          ? {
              ...bitbucketPullRequest,
              source: {
                branch: { name: "feature/source-control" },
                repository: { full_name: "another/app" },
              },
              destination: { branch: { name: "main" }, repository: { full_name: "another/app" } },
            }
          : {
              ...repositoryJson,
              full_name: "another/app",
              links: { clone: [{ name: "ssh", href: "git@bitbucket.org:another/app.git" }] },
            },
      ),
  });
  return Effect.gen(function* () {
    const bitbucket = yield* BitbucketApi.BitbucketApi;
    const input = {
      cwd: "/repo",
      reference: "https://bitbucket.org/another/app/pull-requests/42",
      ...(withContext
        ? {
            context: {
              provider: {
                kind: SourceControlProviderKind.make("bitbucket"),
                name: "Bitbucket",
                baseUrl: "https://bitbucket.org",
              },
              remoteName: "origin",
              remoteUrl: "git@bitbucket.org:pingdotgg/t3code.git",
            },
          }
        : {}),
    };
    yield* bitbucket.getPullRequest(input);
    yield* bitbucket.checkoutPullRequest(input);
    assert.deepStrictEqual(
      execute.mock.calls.slice(0, 2).map(([request]) => request.url),
      [
        "https://api.test.local/2.0/repositories/another/app/pullrequests/42",
        "https://api.test.local/2.0/repositories/another/app/pullrequests/42",
      ],
    );
    assert.deepStrictEqual(git.ensureRemote.mock.calls[0]?.[0], {
      cwd: "/repo",
      preferredName: "another",
      url: "git@bitbucket.org:another/app.git",
    });
    assert.deepStrictEqual(git.fetchRemoteBranch.mock.calls[0]?.[0], {
      cwd: "/repo",
      remoteName: "octocat",
      remoteBranch: "feature/source-control",
      localBranch: "feature/source-control",
    });
    assert.deepStrictEqual(git.setBranchUpstream.mock.calls[0]?.[0], {
      cwd: "/repo",
      branch: "feature/source-control",
      remoteName: "octocat",
      remoteBranch: "feature/source-control",
    });
  }).pipe(Effect.provide(layer));
});

it.effect("adds a fork remote with the protocol of the URL origin fetches from", () => {
  // `git remote -v` shows origin's SSH `insteadOf` rewrite; config holds HTTPS, then an SSH push URL.
  const { git, layer } = makeLayer({
    git: {
      execute: () =>
        Effect.succeed(
          gitOutput(
            "https://bitbucket.org/pingdotgg/t3code.git\ngit@bitbucket.org:pingdotgg/t3code.git\n",
          ),
        ),
    },
    response: (request) =>
      Response.json(
        request.url.endsWith("/pullrequests/42")
          ? bitbucketPullRequest
          : {
              ...repositoryJson,
              full_name: "octocat/t3code",
              links: {
                clone: [
                  { name: "https", href: "https://bitbucket.org/octocat/t3code.git" },
                  { name: "ssh", href: "git@bitbucket.org:octocat/t3code.git" },
                ],
              },
            },
      ),
  });
  return Effect.gen(function* () {
    const bitbucket = yield* BitbucketApi.BitbucketApi;
    yield* bitbucket.checkoutPullRequest({ cwd: "/repo", reference: "#42" });
    assert.deepStrictEqual(git.ensureRemote.mock.calls[0]?.[0], {
      cwd: "/repo",
      preferredName: "octocat",
      url: "https://bitbucket.org/octocat/t3code.git",
    });
  }).pipe(Effect.provide(layer));
});

it.effect.each([false, true])(
  "reuses matching checkout remotes for numeric references, context=%s",
  (withContext) => {
    const { git, layer } = makeLayer({
      response: () =>
        Response.json({
          ...bitbucketPullRequest,
          source: { ...bitbucketPullRequest.source, repository: { full_name: "pingdotgg/t3code" } },
        }),
    });
    return Effect.gen(function* () {
      const bitbucket = yield* BitbucketApi.BitbucketApi;
      yield* bitbucket.checkoutPullRequest({
        cwd: "/repo",
        reference: "#42",
        ...(withContext
          ? {
              context: {
                provider: {
                  kind: SourceControlProviderKind.make("bitbucket"),
                  name: "Bitbucket",
                  baseUrl: "https://bitbucket.org",
                },
                remoteName: "upstream",
                remoteUrl: "git@bitbucket.org:PingDotGG/T3Code.git",
              },
            }
          : {}),
      });
      assert.strictEqual(git.ensureRemote.mock.calls.length, 0);
      assert.deepStrictEqual(git.fetchRemoteBranch.mock.calls[0]?.[0], {
        cwd: "/repo",
        remoteName: withContext ? "upstream" : "origin",
        remoteBranch: "feature/source-control",
        localBranch: "feature/source-control",
      });
    }).pipe(Effect.provide(layer));
  },
);

it.effect("lists pull requests with Bitbucket state and source branch query params", () => {
  const { execute, layer } = makeLayer({
    response: () =>
      Response.json({
        values: [
          {
            ...bitbucketPullRequest,
            id: 7,
            state: "MERGED",
            source: {
              branch: { name: "feature/merged" },
              repository: { full_name: "pingdotgg/t3code" },
            },
          },
        ],
      }),
  });

  return Effect.gen(function* () {
    const bitbucket = yield* BitbucketApi.BitbucketApi;
    const result = yield* bitbucket.listPullRequests({
      cwd: "/repo",
      headSelector: "origin:feature/merged",
      state: "merged",
      limit: 10,
    });

    assert.strictEqual(result[0]?.state, "merged");
    const request = execute.mock.calls[0]?.[0];
    assert.strictEqual(
      request?.url,
      "https://api.test.local/2.0/repositories/pingdotgg/t3code/pullrequests",
    );
    assert.deepStrictEqual(request?.urlParams.params, [
      ["pagelen", "10"],
      ["sort", "-updated_on"],
      ["q", 'source.branch.name = "feature/merged" AND state = "MERGED"'],
      ["state", "MERGED"],
    ]);
  }).pipe(Effect.provide(layer));
});

it.effect("reads repository clone URLs and default branch", () => {
  const { layer } = makeLayer({
    response: (request) =>
      Response.json(
        request.url.endsWith("/branching-model")
          ? {
              development: {
                branch: { name: "main" },
                name: "main",
                use_mainbranch: true,
              },
            }
          : repositoryJson,
      ),
  });

  return Effect.gen(function* () {
    const bitbucket = yield* BitbucketApi.BitbucketApi;
    const cloneUrls = yield* bitbucket.getRepositoryCloneUrls({
      cwd: "/repo",
      repository: "pingdotgg/t3code",
    });
    const defaultBranch = yield* bitbucket.getDefaultBranch({ cwd: "/repo" });

    assert.deepStrictEqual(cloneUrls, {
      nameWithOwner: "pingdotgg/t3code",
      url: "https://bitbucket.org/pingdotgg/t3code.git",
      sshUrl: "git@bitbucket.org:pingdotgg/t3code.git",
    });
    assert.strictEqual(defaultBranch, "main");
  }).pipe(Effect.provide(layer));
});

it.effect("prefers an explicit repository and uses context when the repository is omitted", () => {
  const { execute, resolve, listRemotes, layer } = makeLayer({
    response: (request) =>
      Response.json(request.url.endsWith("/branching-model") ? {} : repositoryJson),
  });

  return Effect.gen(function* () {
    const bitbucket = yield* BitbucketApi.BitbucketApi;
    const context = {
      provider: {
        kind: SourceControlProviderKind.make("bitbucket"),
        name: "Bitbucket",
        baseUrl: "https://bitbucket.org",
      },
      remoteName: "origin",
      remoteUrl: "alice+ci@bitbucket.org:another/context.git",
    };
    for (const repository of ["pingdotgg/t3code", "https://bitbucket.org/pingdotgg/t3code.git"]) {
      yield* bitbucket.getRepositoryCloneUrls({ cwd: "/repo", context, repository });
    }
    yield* bitbucket.getDefaultBranch({ cwd: "/repo", context });

    assert.deepStrictEqual(
      execute.mock.calls.map(([request]) => request.url).toSorted(),
      [
        "https://api.test.local/2.0/repositories/pingdotgg/t3code",
        "https://api.test.local/2.0/repositories/pingdotgg/t3code",
        "https://api.test.local/2.0/repositories/another/context",
        "https://api.test.local/2.0/repositories/another/context/branching-model",
      ].toSorted(),
    );
    assert.strictEqual(resolve.mock.calls.length, 0);
    assert.strictEqual(listRemotes.mock.calls.length, 0);
  }).pipe(Effect.provide(layer));
});

it.effect("sends a self-hosted Bitbucket remote nowhere unless an API base url is configured", () =>
  Effect.gen(function* () {
    const remoteUrl = "https://bitbucket.example.com/scm/proj/repo.git";
    const context = {
      provider: {
        kind: SourceControlProviderKind.make("bitbucket"),
        name: "Bitbucket Self-Hosted",
        baseUrl: "https://bitbucket.example.com",
      },
      remoteName: "origin",
      remoteUrl,
    };
    const cloudEnv = {
      T3CODE_BITBUCKET_EMAIL: "user@example.com",
      T3CODE_BITBUCKET_API_TOKEN: "t",
    };
    const response = (request: HttpClientRequest.HttpClientRequest) =>
      Response.json(request.url.endsWith("/branching-model") ? {} : repositoryJson);
    const defaultBranch = (setup: ReturnType<typeof makeLayer>, withContext: boolean) =>
      BitbucketApi.BitbucketApi.pipe(
        Effect.flatMap((bitbucket) =>
          bitbucket.getDefaultBranch({ cwd: "/repo", ...(withContext ? { context } : {}) }),
        ),
        Effect.provide(setup.layer),
      );
    const requestedUrls = (setup: ReturnType<typeof makeLayer>) =>
      setup.execute.mock.calls.map(([request]) => request.url).toSorted();

    // A self-hosted remote in the checkout, then a self-hosted context beside a Cloud remote.
    for (const [setup, withContext] of [
      [makeLayer({ response, env: cloudEnv, remoteUrl }), false],
      [makeLayer({ response, env: cloudEnv }), true],
    ] as const) {
      const result = yield* defaultBranch(setup, withContext).pipe(Effect.result);
      assert.deepStrictEqual(requestedUrls(setup), []);
      assert.strictEqual(
        Result.isFailure(result) && result.failure._tag,
        "BitbucketRepositoryRemoteNotFoundError",
      );
    }

    // An explicit repository does not let a self-hosted context reach the Cloud API.
    const explicit = makeLayer({ response, env: cloudEnv });
    const cloneUrls = yield* BitbucketApi.BitbucketApi.pipe(
      Effect.flatMap((bitbucket) =>
        bitbucket.getRepositoryCloneUrls({ cwd: "/repo", context, repository: "proj/repo" }),
      ),
      Effect.provide(explicit.layer),
      Effect.result,
    );
    assert.deepStrictEqual(requestedUrls(explicit), []);
    assert.strictEqual(
      Result.isFailure(cloneUrls) && cloneUrls.failure._tag,
      "BitbucketRepositoryRemoteNotFoundError",
    );

    const cloud = makeLayer({ response, env: cloudEnv });
    yield* defaultBranch(cloud, false);
    assert.deepStrictEqual(requestedUrls(cloud), [
      "https://api.bitbucket.org/2.0/repositories/pingdotgg/t3code",
      "https://api.bitbucket.org/2.0/repositories/pingdotgg/t3code/branching-model",
    ]);

    const configured = makeLayer({ response, remoteUrl });
    yield* defaultBranch(configured, true);
    assert.deepStrictEqual(requestedUrls(configured), [
      "https://api.test.local/2.0/repositories/proj/repo",
      "https://api.test.local/2.0/repositories/proj/repo/branching-model",
    ]);
  }),
);

it.effect(
  "prefers the Bitbucket branching model development branch as the default PR target",
  () => {
    const { execute, layer } = makeLayer({
      response: (request) =>
        Response.json(
          request.url.endsWith("/branching-model")
            ? {
                development: {
                  branch: { name: "develop\u00a0" },
                  name: "develop\u00a0",
                  use_mainbranch: false,
                },
              }
            : repositoryJson,
        ),
    });

    return Effect.gen(function* () {
      const bitbucket = yield* BitbucketApi.BitbucketApi;
      const defaultBranch = yield* bitbucket.getDefaultBranch({ cwd: "/repo" });

      assert.strictEqual(defaultBranch, "develop\u00a0");
      assert.deepStrictEqual(
        execute.mock.calls.map((call) => call[0].url).toSorted(),
        [
          "https://api.test.local/2.0/repositories/pingdotgg/t3code",
          "https://api.test.local/2.0/repositories/pingdotgg/t3code/branching-model",
        ].toSorted(),
      );
    }).pipe(Effect.provide(layer));
  },
);

it.effect("targets a confirmed Bitbucket development branch literally named null", () => {
  const { layer } = makeLayer({
    response: (request) =>
      Response.json(
        request.url.endsWith("/branching-model")
          ? {
              development: {
                branch: { name: "null" },
                name: "null",
                use_mainbranch: false,
                is_valid: true,
              },
            }
          : { ...repositoryJson, mainbranch: { name: "main" } },
      ),
  });

  return Effect.gen(function* () {
    const bitbucket = yield* BitbucketApi.BitbucketApi;
    const defaultBranch = yield* bitbucket.getDefaultBranch({ cwd: "/repo" });

    assert.strictEqual(defaultBranch, "null");
  }).pipe(Effect.provide(layer));
});

it.effect("ignores a legacy null development name without a concrete branch", () => {
  const { layer } = makeLayer({
    response: (request) =>
      Response.json(
        request.url.endsWith("/branching-model")
          ? { development: { name: "null", use_mainbranch: false } }
          : { ...repositoryJson, mainbranch: { name: "main" } },
      ),
  });

  return Effect.gen(function* () {
    const bitbucket = yield* BitbucketApi.BitbucketApi;
    const defaultBranch = yield* bitbucket.getDefaultBranch({ cwd: "/repo" });

    assert.strictEqual(defaultBranch, "main");
  }).pipe(Effect.provide(layer));
});

it.effect("creates pull requests using the official REST payload shape", () => {
  const { execute, layer } = makeLayer({
    response: () => Response.json(bitbucketPullRequest),
  });

  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const bodyFile = yield* fileSystem.makeTempFileScoped({ prefix: "bitbucket-pr-body-" });
    yield* fileSystem.writeFileString(bodyFile, "PR body");

    const bitbucket = yield* BitbucketApi.BitbucketApi;
    yield* bitbucket.createPullRequest({
      cwd: "/repo",
      baseBranch: "main",
      headSelector: "owner:feature/provider",
      title: "Provider PR",
      bodyFile,
    });

    const request = execute.mock.calls[0]?.[0];
    assert.strictEqual(
      request?.url,
      "https://api.test.local/2.0/repositories/pingdotgg/t3code/pullrequests",
    );
    assert.strictEqual(request?.method, "POST");
    assert.ok(request);
    const rawBody = (request.body as { readonly body?: Uint8Array }).body;
    assert.ok(rawBody);
    assert.deepStrictEqual(JSON.parse(new TextDecoder().decode(rawBody)), {
      title: "Provider PR",
      description: "PR body",
      source: {
        branch: { name: "feature/provider" },
        repository: { full_name: "owner/t3code" },
      },
      destination: {
        branch: { name: "main" },
      },
    });
  }).pipe(Effect.provide(layer));
});

it.effect("reports the account Bitbucket confirms for the configured credential", () => {
  const { layer } = makeLayer({
    response: () => Response.json({ username: "bitbucket-user" }),
  });

  return Effect.gen(function* () {
    const bitbucket = yield* BitbucketApi.BitbucketApi;
    const auth = yield* bitbucket.probeAuth;
    assert.strictEqual(auth.status, "authenticated");
    assert.deepStrictEqual(auth.account, Option.some("bitbucket-user"));
    assert.deepStrictEqual(auth.host, Option.some("bitbucket.org"));
  }).pipe(Effect.provide(layer));
});

it.effect("prefers credentials saved in settings over the environment, without a restart", () => {
  const { execute, layer } = makeLayer({
    response: () => Response.json({ username: "bitbucket-user" }),
  });
  const lastAuthorization = () => execute.mock.calls.at(-1)?.[0].headers.authorization;
  const basic = (user: string, password: string) => `Basic ${btoa(`${user}:${password}`)}`;

  return Effect.gen(function* () {
    const bitbucket = yield* BitbucketApi.BitbucketApi;
    const settings = yield* TestSourceControlHost.TestSourceControlHostSettings;

    yield* bitbucket.probeAuth;
    assert.strictEqual(lastAuthorization(), basic("user@example.com", "token"));

    yield* settings.update({
      sourceControlHosts: {
        bitbucket: { email: "saved@example.com", apiToken: "saved-api-token" },
      },
    });
    yield* bitbucket.probeAuth;
    assert.strictEqual(lastAuthorization(), basic("saved@example.com", "saved-api-token"));

    yield* settings.update({
      sourceControlHosts: { bitbucket: { accessToken: "saved-access-token" } },
    });
    yield* bitbucket.probeAuth;
    assert.strictEqual(lastAuthorization(), "Bearer saved-access-token");

    yield* settings.update({
      sourceControlHosts: { bitbucket: { accessToken: "", apiToken: "" } },
    });
    yield* bitbucket.probeAuth;
    assert.strictEqual(lastAuthorization(), basic("user@example.com", "token"));

    // A reference left in place by getWithSecrets is one its secret provider could not read.
    const requests = execute.mock.calls.length;
    yield* settings.update({
      sourceControlHosts: {
        bitbucket: {
          accessToken: { provider: SecretProviderId.make("vault"), reference: "bb#token" },
        },
      },
    });
    const auth = yield* bitbucket.probeAuth;
    assert.strictEqual(auth.status, "unauthenticated");
    assert.include(Option.getOrThrow(auth.detail), '"vault"');
    const error = yield* Effect.flip(
      bitbucket.listPullRequests({ cwd: "/repo", headSelector: "feature", state: "open" }),
    );
    assert.strictEqual(error._tag, "SettingsSecretUnresolvedError");
    assert.strictEqual(execute.mock.calls.length, requests);
  }).pipe(Effect.provide(layer));
});

it.effect("keeps a verified operation on its credential when the saved token changes", () => {
  const { execute, layer } = makeLayer({ response: () => Response.json({}) });
  const authorizations = () =>
    execute.mock.calls.map(([request]) => request.headers.authorization ?? null);

  return Effect.gen(function* () {
    const bitbucket = yield* BitbucketApi.BitbucketApi;
    const settings = yield* TestSourceControlHost.TestSourceControlHostSettings;
    const save = (accessToken: string) =>
      settings.update({ sourceControlHosts: { bitbucket: { accessToken } } });
    const read = bitbucket.request({ method: "GET", url: "/user" });
    const merge = bitbucket.request({ method: "POST", url: "/merge" });

    yield* save("first");
    const pinned = yield* bitbucket.withPinnedCredential((fingerprint) =>
      read.pipe(Effect.andThen(save("second")), Effect.andThen(merge), Effect.as(fingerprint)),
    );
    const next = yield* bitbucket.withPinnedCredential((fingerprint) =>
      merge.pipe(Effect.as(fingerprint)),
    );

    assert.deepStrictEqual(authorizations(), ["Bearer first", "Bearer first", "Bearer second"]);
    assert.notStrictEqual(pinned, next);
    assert.notInclude(pinned, "first");
  }).pipe(Effect.provide(layer));
});

it.effect("reports the scopes Bitbucket names for the token", () => {
  const { layer } = makeLayer({
    response: () =>
      Response.json({}, { headers: { "x-oauth-scopes": "read:pullrequest:bitbucket" } }),
  });

  return Effect.gen(function* () {
    const bitbucket = yield* BitbucketApi.BitbucketApi;
    const { oauthScopes } = yield* bitbucket.request({ method: "GET", url: "/user" });
    assert.strictEqual(oauthScopes, "read:pullrequest:bitbucket");
  }).pipe(Effect.provide(layer));
});

it.effect("never puts a saved token that is unsafe for an HTTP header on the wire", () => {
  const { execute, layer } = makeLayer({
    response: () => Response.json({ username: "bitbucket-user" }),
  });

  return Effect.gen(function* () {
    const bitbucket = yield* BitbucketApi.BitbucketApi;
    const settings = yield* TestSourceControlHost.TestSourceControlHostSettings;

    // Fetch would reject this header with an error quoting the token, and that error reaches
    // clients. The unusable token is ignored, so the environment credential is used instead.
    yield* settings.update({
      sourceControlHosts: { bitbucket: { accessToken: "saved\ntoken" } },
    });
    yield* bitbucket.probeAuth;
    assert.strictEqual(
      execute.mock.calls.at(-1)?.[0].headers.authorization,
      `Basic ${btoa("user@example.com:token")}`,
    );
  }).pipe(Effect.provide(layer));
});

it.effect("keeps Bitbucket response bodies out of checkout diagnostics", () => {
  const responseBody = '{"error":{"message":"credential=secret-value"}}';
  const { layer } = makeLayer({
    response: () => new Response(responseBody, { status: 500 }),
  });

  return Effect.gen(function* () {
    const bitbucket = yield* BitbucketApi.BitbucketApi;
    const error = yield* bitbucket
      .checkoutPullRequest({ cwd: "/repo", reference: "42" })
      .pipe(Effect.flip);

    assert.instanceOf(error, BitbucketApi.BitbucketResponseError);
    assert.strictEqual(error.operation, "getPullRequest");
    assert.strictEqual(error.status, 500);
    assert.strictEqual(error.responseBodyLength, responseBody.length);
    assert.notProperty(error, "responseBody");
    assert.strictEqual(
      error.message,
      "Bitbucket API failed in getPullRequest: Bitbucket returned HTTP 500.",
    );
    assert.notInclude(error.message, "secret-value");
  }).pipe(Effect.provide(layer));
});

it.effect("checks out fork pull requests through an ensured fork remote", () => {
  const { git, layer } = makeLayer({
    response: (request) => {
      if (request.url.endsWith("/repositories/octocat/t3code")) {
        return Response.json({
          ...repositoryJson,
          full_name: "octocat/t3code",
          links: {
            html: { href: "https://bitbucket.org/octocat/t3code" },
            clone: [
              { name: "https", href: "https://bitbucket.org/octocat/t3code.git" },
              { name: "ssh", href: "git@bitbucket.org:octocat/t3code.git" },
            ],
          },
        });
      }
      return Response.json({
        ...bitbucketPullRequest,
        source: {
          branch: { name: "main" },
          repository: {
            full_name: "octocat/t3code",
            workspace: { slug: "octocat" },
          },
        },
      });
    },
  });

  return Effect.gen(function* () {
    const bitbucket = yield* BitbucketApi.BitbucketApi;
    yield* bitbucket.checkoutPullRequest({
      cwd: "/repo",
      reference: "42",
      force: true,
    });

    assert.deepStrictEqual(git.ensureRemote.mock.calls[0]?.[0], {
      cwd: "/repo",
      preferredName: "octocat",
      url: "git@bitbucket.org:octocat/t3code.git",
    });
    assert.deepStrictEqual(git.fetchRemoteBranch.mock.calls[0]?.[0], {
      cwd: "/repo",
      remoteName: "octocat",
      remoteBranch: "main",
      localBranch: "t3code/pr-42/main",
    });
    assert.deepStrictEqual(git.setBranchUpstream.mock.calls[0]?.[0], {
      cwd: "/repo",
      branch: "t3code/pr-42/main",
      remoteName: "octocat",
      remoteBranch: "main",
    });
    assert.deepStrictEqual(git.switchRef.mock.calls[0]?.[0], {
      cwd: "/repo",
      refName: "t3code/pr-42/main",
    });
  }).pipe(Effect.provide(layer));
});

it.effect("refuses a url that points away from the configured Bitbucket", () => {
  const { layer, execute } = makeLayer({ response: () => new Response("{}", { status: 200 }) });
  return Effect.gen(function* () {
    const bitbucket = yield* BitbucketApi.BitbucketApi;

    const error = yield* Effect.flip(
      bitbucket.request({ method: "GET", url: "https://attacker.example/2.0/repositories" }),
    );

    assert.strictEqual(error._tag, "BitbucketUntrustedUrlError");
    assert.strictEqual(execute.mock.calls.length, 0);
  }).pipe(Effect.provide(layer));
});

it.effect("does not follow a redirect off the configured Bitbucket", () =>
  Effect.gen(function* () {
    const bitbucket = yield* BitbucketApi.BitbucketApi;

    const error = yield* Effect.flip(
      bitbucket.request({ method: "GET", url: "/repositories/acme/web/pullrequests/1/diff" }),
    );

    assert.strictEqual(error._tag, "BitbucketUntrustedUrlError");
  }).pipe(
    Effect.provide(
      makeLayer({
        response: () =>
          new Response(null, {
            status: 302,
            headers: { location: "https://attacker.example/stolen" },
          }),
      }).layer,
    ),
  ),
);

it.effect("follows a redirect that stays on the configured Bitbucket", () =>
  Effect.gen(function* () {
    const bitbucket = yield* BitbucketApi.BitbucketApi;

    const result = yield* bitbucket.request({
      method: "GET",
      url: "/repositories/acme/web/pullrequests/1/diff",
    });

    assert.strictEqual(result.body, "diff --git a/a.ts b/a.ts");
    assert.isFalse(result.truncated);
  }).pipe(
    Effect.provide(
      makeLayer({
        response: (request) =>
          request.url.endsWith("/pullrequests/1/diff")
            ? new Response(null, {
                status: 302,
                headers: { location: "https://api.test.local/2.0/repositories/acme/web/diff/abc" },
              })
            : new Response("diff --git a/a.ts b/a.ts", { status: 200 }),
      }).layer,
    ),
  ),
);

it.effect("cuts a response short rather than reading an unbounded diff into memory", () =>
  Effect.gen(function* () {
    const bitbucket = yield* BitbucketApi.BitbucketApi;

    const result = yield* bitbucket.request({
      method: "GET",
      url: "/repositories/acme/web/pullrequests/1/diff",
      maxBytes: 8,
    });

    assert.strictEqual(result.body, "12345678");
    assert.isTrue(result.truncated);
  }).pipe(
    Effect.provide(
      makeLayer({ response: () => new Response("1234567890", { status: 200 }) }).layer,
    ),
  ),
);

it.effect.each([401, 403] as const)(
  "reports anonymous HTTP %s as authentication required without pausing public reads",
  (status) => {
    const { execute, layer } = makeLayer({
      env: { T3CODE_BITBUCKET_API_BASE_URL: "https://api.test.local/2.0" },
      response: (request) =>
        request.url.endsWith("/public")
          ? Response.json({ id: 42 })
          : new Response(new ReadableStream(), { status, headers: { "retry-after": "60" } }),
    });

    return Effect.gen(function* () {
      const bitbucket = yield* BitbucketApi.BitbucketApi;
      const error = yield* Effect.flip(bitbucket.request({ method: "GET", url: "/private" }));
      assert.deepInclude(error, {
        _tag: "BitbucketAuthenticationError",
        status,
        credentialed: false,
        detail:
          "Bitbucket isn't connected. Add your Bitbucket token in Settings → Source control & issues.",
      });
      assert.isUndefined(execute.mock.calls[0]?.[0].headers.authorization);
      assert.isTrue(execute.mock.calls[0]?.[1].aborted);
      assert.deepStrictEqual(yield* bitbucket.request({ method: "GET", url: "/public" }), {
        body: '{"id":42}',
        truncated: false,
      });
    }).pipe(Effect.provide(layer));
  },
);

it.effect.each([
  [
    401,
    'Bitbucket rejected the configured credentials. Check Settings → Source control & issues (an access token there takes precedence over an API token); API tokens require "Create API token with scopes" for Bitbucket, not classic Atlassian API tokens.',
  ],
  [403, "Your Bitbucket token can't access this repository or action."],
] as const)("reports distinct failures for HTTP %s when a token was sent", ([status, detail]) =>
  Effect.gen(function* () {
    const bitbucket = yield* BitbucketApi.BitbucketApi;
    const error = yield* Effect.flip(bitbucket.request({ method: "GET", url: "/private" }));
    assert.deepInclude(error, {
      _tag: "BitbucketAuthenticationError",
      status,
      credentialed: true,
      detail,
    });
  }).pipe(Effect.provide(makeLayer({ response: () => new Response(null, { status }) }).layer)),
);

it.effect(
  "pauses background reads after an anonymous 429 and keeps the authentication error",
  () => {
    const { execute, layer } = makeLayer({
      env: { T3CODE_BITBUCKET_API_BASE_URL: "https://api.test.local/2.0" },
      response: (request) =>
        request.url.endsWith("/public")
          ? Response.json({ id: 42 })
          : new Response(new ReadableStream(), {
              status: 429,
              headers: { "retry-after": "60" },
            }),
    });

    return Effect.gen(function* () {
      const bitbucket = yield* BitbucketApi.BitbucketApi;
      const privateRead = bitbucket.request({ method: "GET", url: "/private" });
      const publicRead = bitbucket.request({ method: "GET", url: "/public" });
      const authFailure: Partial<BitbucketApi.BitbucketAuthenticationError> = {
        _tag: "BitbucketAuthenticationError",
        status: 429,
        credentialed: false,
        retryAt: 60_000,
        detail:
          "Bitbucket isn't connected. Add your Bitbucket token in Settings → Source control & issues.",
      };

      assert.deepInclude(yield* Effect.flip(privateRead), authFailure);
      assert.isUndefined(execute.mock.calls[0]?.[0].headers.authorization);
      assert.isTrue(execute.mock.calls[0]?.[1].aborted);
      assert.deepInclude(yield* Effect.flip(publicRead), authFailure);
      assert.strictEqual(execute.mock.calls.length, 1);

      assert.deepInclude(
        yield* Effect.flip(
          privateRead.pipe(Effect.provideService(SourceControlRateLimit.Interactive, true)),
        ),
        authFailure,
      );
      assert.strictEqual(execute.mock.calls.length, 2);

      yield* TestClock.adjust("59 seconds");
      assert.deepInclude(yield* Effect.flip(publicRead), authFailure);
      assert.strictEqual(execute.mock.calls.length, 2);

      yield* TestClock.adjust("1 second");
      assert.deepStrictEqual(yield* publicRead, { body: '{"id":42}', truncated: false });
      assert.strictEqual(execute.mock.calls.length, 3);
    }).pipe(Effect.provide(layer));
  },
);

it.effect.each([false, true])(
  "uses the saved token during an anonymous pause (credentialed rate limit: %s)",
  (credentialedRateLimit) => {
    const { execute, layer } = makeLayer({
      env: { T3CODE_BITBUCKET_API_BASE_URL: "https://api.test.local/2.0" },
      response: (request) =>
        request.headers.authorization === undefined
          ? new Response(null, { status: 429, headers: { "retry-after": "60" } })
          : credentialedRateLimit
            ? new Response("Rate limit exceeded", { status: 429, headers: { "retry-after": "30" } })
            : Response.json({ id: 42 }),
    });

    return Effect.gen(function* () {
      const bitbucket = yield* BitbucketApi.BitbucketApi;
      const settings = yield* TestSourceControlHost.TestSourceControlHostSettings;
      const read = bitbucket.request({ method: "GET", url: "/pullrequests/42" });

      const anonymous = yield* Effect.flip(read);
      assert.deepInclude(anonymous, {
        _tag: "BitbucketAuthenticationError",
        status: 429,
        credentialed: false,
        retryAt: 60_000,
      });
      assert.isUndefined(execute.mock.calls[0]?.[0].headers.authorization);

      yield* settings.update({
        sourceControlHosts: { bitbucket: { accessToken: "saved-access-token" } },
      });

      if (credentialedRateLimit) {
        const failure = yield* Effect.flip(read);
        assert.deepInclude(failure, {
          _tag: "BitbucketResponseError",
          status: 429,
          retryAt: 30_000,
        });
        const paused = yield* Effect.flip(read);
        assert.deepInclude(paused, {
          _tag: "SourceControlRateLimitPausedError",
          retryAt: 30_000,
        });
      } else {
        assert.deepStrictEqual(yield* read, { body: '{"id":42}', truncated: false });
      }

      assert.strictEqual(execute.mock.calls.length, 2);
      assert.strictEqual(
        execute.mock.calls[1]?.[0].headers.authorization,
        "Bearer saved-access-token",
      );
    }).pipe(Effect.provide(layer));
  },
);

it.effect("pauses background reads after an authenticated 429 until retry-after passes", () => {
  let answered = 0;
  const { execute, layer } = makeLayer({
    response: () => {
      answered += 1;
      return answered === 1
        ? new Response("Rate limit exceeded", { status: 429, headers: { "retry-after": "60" } })
        : Response.json({ values: [] });
    },
  });

  return Effect.gen(function* () {
    const bitbucket = yield* BitbucketApi.BitbucketApi;
    const lookup = bitbucket.listPullRequests({
      cwd: "/repo",
      headSelector: "feature/a",
      state: "all",
    });

    assert.deepInclude(yield* Effect.flip(lookup), {
      _tag: "BitbucketResponseError",
      status: 429,
      retryAt: 60_000,
      detail: "Bitbucket's rate limit was reached. Try again later.",
    });
    assert.isString(execute.mock.calls[0]?.[0].headers.authorization);
    const paused = yield* Effect.flip(lookup);
    // Keyed by the repository host, where PullRequestService records its own backoff.
    assert.deepInclude(paused, {
      _tag: "SourceControlRateLimitPausedError",
      host: "bitbucket.org",
      retryAt: 60_000,
    });
    assert.strictEqual(execute.mock.calls.length, 1);

    // A user waiting on an answer is not held back by the background pause, and their success
    // does not end it early.
    yield* lookup.pipe(Effect.provideService(SourceControlRateLimit.Interactive, true));
    yield* bitbucket.request({
      method: "POST",
      url: "/repositories/acme/web/pullrequests/1/approve",
    });

    yield* TestClock.adjust("59 seconds");
    assert.strictEqual((yield* Effect.flip(lookup))._tag, "SourceControlRateLimitPausedError");

    yield* TestClock.adjust("1 second");
    yield* lookup;
  }).pipe(Effect.provide(layer));
});

const asSweep = Effect.provideService(SourceControlRateLimit.BackgroundSweep, "routine");

it.effect("keeps sweeps to their share of the quota while every read they start finishes", () => {
  let minutes = 0;
  const { execute, layer } = makeLayer({
    response: (request) => {
      const number = Number(/pullrequests\/(\d+)/.exec(request.url)?.[1]);
      return Response.json(
        /pullrequests\/\d+(\?|$)/.test(request.url)
          ? {
              ...bitbucketPullRequest,
              id: number,
              created_on: "2026-01-01T00:00:00.000Z",
              updated_on: DateTime.formatIso(DateTime.makeUnsafe(minutes * 60_000)),
              source: { ...bitbucketPullRequest.source, commit: { hash: `head${number}` } },
              destination: { ...bitbucketPullRequest.destination, commit: { hash: "base" } },
            }
          : { values: [] },
        // No list of moved pull requests, so each sweep reads every one of them.
        { status: /pullrequests\?/.test(request.url) ? 404 : 200 },
      );
    },
  });

  return Effect.gen(function* () {
    const provider = yield* BitbucketPullRequestProvider.make;
    const read = (number: number) =>
      provider.getChangeRequestSummary!({
        cwd: "/repo",
        repository: "acme/web",
        host: "bitbucket.org",
        number,
      });

    // More first reads at once than the burst covers, as after a restart.
    const waiting = new Set(Array.from({ length: 40 }, (_, index) => index + 1));
    for (let minute = 0; minute < 60; minute += 1) {
      yield* Effect.forEach(
        waiting,
        (number) =>
          Effect.exit(read(number)).pipe(
            Effect.tap((exit) => Effect.sync(() => Exit.isSuccess(exit) && waiting.delete(number))),
          ),
        { concurrency: 25, discard: true },
      ).pipe(asSweep);
      yield* TestClock.adjust("1 minute");
    }
    assert.deepEqual([...waiting], []);

    execute.mockClear();
    for (let minute = 0; minute < 120; minute += 1) {
      minutes += 1;
      yield* Effect.forEach(
        Array.from({ length: 40 }, (_, index) => index + 1),
        (number) => Effect.exit(read(number)),
      ).pipe(asSweep);
      yield* TestClock.adjust("1 minute");
    }
    // At most two hours' share and one full burst.
    assert.isAtLeast(execute.mock.calls.length, 140);
    assert.isAtMost(execute.mock.calls.length, 310);
  }).pipe(Effect.provide(BitbucketPullRequestApi.layer.pipe(Layer.provideMerge(layer))));
});

it.effect("answers everyone else while routine sweeps wait for their budget", () => {
  const { layer } = makeLayer({
    response: (request) =>
      Response.json(
        request.url.includes("/pullrequests/42")
          ? { ...bitbucketPullRequest, created_on: "2026-01-01T00:00:00.000Z" }
          : { values: [] },
      ),
  });

  return Effect.gen(function* () {
    const provider = yield* BitbucketPullRequestProvider.make;
    const read = provider.getChangeRequestPreview!({
      cwd: "/repo",
      repository: "acme/web",
      host: "bitbucket.org",
      number: 42,
    });
    const paused = yield* read.pipe(asSweep, Effect.forever, Effect.flip);

    assert.isTrue(SourceControlRateLimit.isBackgroundSweepPause(paused));
    // Without the resource, PullRequestService would pause the whole host for everyone.
    assert.strictEqual(paused.rateLimitResource, SourceControlRateLimit.BACKGROUND_SWEEP_RESOURCE);
    yield* read;
    yield* read.pipe(asSweep, Effect.provideService(SourceControlRateLimit.Interactive, true));

    // An agent's watch has a share of its own.
    yield* read.pipe(Effect.provideService(SourceControlRateLimit.BackgroundSweep, "awaited"));
  }).pipe(Effect.provide(BitbucketPullRequestApi.layer.pipe(Layer.provideMerge(layer))));
});

/** Later than any update below, so no check is still expected to start. */
const LONG_AFTER = Date.parse("2026-01-03T00:00:00.000Z");

/** A small Bitbucket: the lists of moved pull requests, and the reads of one. */
const sweptHost = () => {
  const viewer = "{viewer}";
  const host = {
    pullRequests: new Map<number, { author: string; updatedOn: string; baseSha: string }>(),
    /** The one pull request in a merge queue. */
    queued: 0,
    viewerStatus: 200,
    feedStatus: 200,
    checks: [] as ReadonlyArray<{ readonly name: string; readonly state: string }>,
    checksStatus: 200,
    /** Delays every answer, which keeps what it said when it was asked. */
    hold: Effect.void as Effect.Effect<void>,
    /** The one pull request into a branch of its own. */
    otherBase: 0,
  };
  const add = (number: number, author = viewer) =>
    host.pullRequests.set(number, {
      author,
      updatedOn: `2026-01-01T00:${String(number % 60).padStart(2, "0")}:00.000001+00:00`,
      baseSha: "base1",
    });
  const move = (number: number, updatedOn: string) => {
    host.pullRequests.get(number)!.updatedOn = updatedOn;
  };
  const json = (number: number) => {
    const { author, updatedOn, baseSha } = host.pullRequests.get(number)!;
    return {
      ...bitbucketPullRequest,
      id: number,
      author: { uuid: author, nickname: "someone" },
      created_on: "2026-01-01T00:00:00.000Z",
      updated_on: updatedOn,
      queued: number === host.queued,
      source: {
        ...bitbucketPullRequest.source,
        branch: { name: `feature/${number}` },
        commit: { hash: `head${number}` },
      },
      destination: {
        ...bitbucketPullRequest.destination,
        ...(number === host.otherBase ? { branch: { name: "release" } } : {}),
        commit: { hash: baseSha },
      },
    };
  };
  const made = makeLayer({
    answer: (response) => Effect.as(host.hold, response),
    response: (request) => {
      const url = decodeURIComponent(request.url);
      if (/\/user(\?|$)/.test(url)) {
        return Response.json({ uuid: viewer }, { status: host.viewerStatus });
      }
      const number = Number(/pullrequests\/(\d+)(\?|$)/.exec(url)?.[1]);
      if (Number.isInteger(number)) return Response.json(json(number));
      const feed = /(workspaces|repositories)\/[^?]*\/pullrequests(\/\{viewer\})?(\?|$)/.exec(url);
      if (feed !== null) {
        const listed = [...host.pullRequests.keys()]
          .filter((candidate) =>
            feed[1] === "repositories" ? true : host.pullRequests.get(candidate)!.author === viewer,
          )
          .map(json)
          .toSorted((left, right) => right.updated_on.localeCompare(left.updated_on))
          .slice(0, 50);
        return Response.json({ values: listed }, { status: host.feedStatus });
      }
      if (url.includes("/statuses")) {
        return Response.json({ values: host.checks }, { status: host.checksStatus });
      }
      if (url.includes("/commits")) {
        return Response.json({
          values: [{ hash: "a1b2c3d4e5f6", message: "Add it", date: "2026-01-01T00:00:00.000Z" }],
        });
      }
      return Response.json({ values: [] });
    },
  });
  /** Requests sent since the last call, by what they read. */
  const sent = () => {
    const urls = made.execute.mock.calls.map(([request]) => decodeURIComponent(request.url));
    made.execute.mockClear();
    const count = (pattern: RegExp) => urls.filter((url) => pattern.test(url)).length;
    return {
      total: urls.length,
      viewerFeed: count(/workspaces\/[^/]+\/pullrequests\//),
      repositoryFeed: count(/repositories\/[^?]+\/pullrequests\?.*sort=-updated_on.*fields=/),
      pullRequest: count(/pullrequests\/\d+(\?|$)/),
      comments: count(/\/comments(\?|$)/),
      statuses: count(/\/statuses(\?|$)/),
      conflicts: count(/\/conflicts(\?|$)/),
    };
  };
  return {
    ...host,
    host,
    add,
    move,
    sent,
    layer: BitbucketPullRequestApi.layer.pipe(Layer.provideMerge(made.layer)),
  };
};

const sweptTarget = (number: number) => ({
  cwd: "/repo",
  repository: "pingdotgg/t3code",
  host: "bitbucket.org",
  number,
});

it.effect("reads only the pull requests that moved, however many a sweep covers", () => {
  const { add, move, sent, layer } = sweptHost();
  const numbers = Array.from({ length: 30 }, (_, index) => index + 1);
  for (const number of numbers) add(number);

  return Effect.gen(function* () {
    yield* TestClock.setTime(LONG_AFTER);
    const provider = yield* BitbucketPullRequestProvider.make;
    const sweep = asSweep(
      Effect.forEach(numbers, (number) => provider.getChangeRequestSummary!(sweptTarget(number)), {
        concurrency: 8,
      }),
    );
    yield* sweep;
    yield* TestClock.adjust("3 minutes");
    yield* sweep;
    sent();

    yield* TestClock.adjust("3 minutes");
    yield* sweep;
    assert.deepInclude(sent(), { total: 1, viewerFeed: 1 });

    move(7, "2026-01-02T00:00:00.000001+00:00");
    yield* TestClock.adjust("3 minutes");
    const summaries = yield* sweep;
    assert.deepInclude(sent(), { viewerFeed: 1, pullRequest: 1, statuses: 1 });
    assert.strictEqual(summaries[6]!.updatedAt, "2026-01-02T00:00:00.000Z");
  }).pipe(Effect.provide(layer));
});

it.effect("follows someone else's pull request through its repository's list", () => {
  const { add, move, sent, layer } = sweptHost();
  add(1, "{colleague}");

  return Effect.gen(function* () {
    yield* TestClock.setTime(LONG_AFTER);
    const provider = yield* BitbucketPullRequestProvider.make;
    const read = asSweep(provider.getChangeRequestSummary!(sweptTarget(1)));
    yield* read;
    yield* TestClock.adjust("15 minutes");
    yield* read;
    sent();
    yield* TestClock.adjust("15 minutes");
    yield* read;
    assert.deepInclude(sent(), { total: 1, repositoryFeed: 1, viewerFeed: 0 });
    move(1, "2026-01-02T00:00:00.000001+00:00");
    yield* TestClock.adjust("15 minutes");
    assert.strictEqual((yield* read).updatedAt, "2026-01-02T00:00:00.000Z");
  }).pipe(Effect.provide(layer));
});

it.effect("rereads everything after more updates than one list holds", () => {
  const { add, move, sent, layer } = sweptHost();
  for (let number = 1; number <= 55; number += 1) add(number);

  return Effect.gen(function* () {
    yield* TestClock.setTime(LONG_AFTER);
    const provider = yield* BitbucketPullRequestProvider.make;
    const read = asSweep(provider.getChangeRequestSummary!(sweptTarget(1)));
    yield* read;
    yield* TestClock.adjust("3 minutes");
    yield* read;
    yield* TestClock.adjust("3 minutes");
    yield* read;
    sent();
    // It moves first, so 54 later updates push it off the list before the next poll.
    move(1, "2026-01-02T00:00:00.000001+00:00");
    for (let number = 2; number <= 55; number += 1) {
      move(number, `2026-01-02T01:${String(number % 60).padStart(2, "0")}:00.000001+00:00`);
    }
    yield* TestClock.adjust("3 minutes");
    assert.strictEqual((yield* read).updatedAt, "2026-01-02T00:00:00.000Z");
    assert.strictEqual(sent().pullRequest, 1);
  }).pipe(Effect.provide(layer));
});

it.effect.each([
  { name: "a token that is no user", viewerStatus: 403, feedStatus: 200, pullRequest: 0 },
  { name: "a refused list", viewerStatus: 200, feedStatus: 404, pullRequest: 1 },
])("still notices updates with $name", ({ viewerStatus, feedStatus, pullRequest }) => {
  const { add, host, move, sent, layer } = sweptHost();
  add(1);
  host.viewerStatus = viewerStatus;
  host.feedStatus = feedStatus;

  return Effect.gen(function* () {
    yield* TestClock.setTime(LONG_AFTER);
    const provider = yield* BitbucketPullRequestProvider.make;
    const read = asSweep(provider.getChangeRequestSummary!(sweptTarget(1)));
    yield* read;
    yield* TestClock.adjust("15 minutes");
    yield* read;
    sent();
    yield* TestClock.adjust("15 minutes");
    yield* read;
    assert.strictEqual(sent().pullRequest, pullRequest);
    move(1, "2026-01-02T00:00:00.000001+00:00");
    yield* TestClock.adjust("15 minutes");
    assert.strictEqual((yield* read).updatedAt, "2026-01-02T00:00:00.000Z");
  }).pipe(Effect.provide(layer));
});

it.effect(
  "gives a watch a new fingerprint for an update or a moved base, and checks conflicts",
  () => {
    const { add, host, move, sent, layer } = sweptHost();
    add(1);

    return Effect.gen(function* () {
      yield* TestClock.setTime(LONG_AFTER);
      const provider = yield* BitbucketPullRequestProvider.make;
      const awaited = Effect.provideService(SourceControlRateLimit.BackgroundSweep, "awaited");
      const fingerprint = awaited(provider.getChangeRequestWatchFingerprint!(sweptTarget(1)));
      const summary = awaited(provider.getChangeRequestSummary!(sweptTarget(1)));
      const first = yield* fingerprint;
      yield* summary;
      yield* TestClock.adjust("1 minute");
      assert.deepEqual(yield* fingerprint, first);

      move(1, "2026-01-02T00:00:00.000001+00:00");
      yield* TestClock.adjust("1 minute");
      const second = yield* fingerprint;
      assert.notStrictEqual(second?.remarks, first?.remarks);
      yield* summary;
      sent();

      host.pullRequests.get(1)!.baseSha = "base2";
      yield* TestClock.adjust("1 minute");
      const third = yield* fingerprint;
      assert.strictEqual(third?.remarks, second?.remarks);
      assert.notStrictEqual(third?.status, second?.status);
      yield* summary;
      assert.deepInclude(sent(), { pullRequest: 0, statuses: 0, conflicts: 1 });
    }).pipe(Effect.provide(layer));
  },
);

it.effect("notices a queued pull request leave the merge queue when nothing else moves", () => {
  const { add, host, sent, layer } = sweptHost();
  add(1);
  host.queued = 1;

  return Effect.gen(function* () {
    yield* TestClock.setTime(LONG_AFTER);
    const provider = yield* BitbucketPullRequestProvider.make;
    const fingerprint = asAwaited(provider.getChangeRequestWatchFingerprint!(sweptTarget(1)));
    const queued = yield* fingerprint;
    host.queued = 0;
    yield* TestClock.adjust("2 minutes");
    const dropped = yield* fingerprint;
    assert.notStrictEqual(dropped?.status, queued?.status);
    assert.strictEqual(dropped?.remarks, queued?.remarks);
    sent();
    yield* TestClock.adjust("2 minutes");
    yield* fingerprint;
    assert.strictEqual(sent().pullRequest, 0);
  }).pipe(Effect.provide(layer));
});

it.effect("asks about a branch again only once a pull request from it moves", () => {
  const { add, sent, layer } = sweptHost();
  add(1);

  return Effect.gen(function* () {
    yield* TestClock.setTime(LONG_AFTER);
    const bitbucket = yield* BitbucketApi.BitbucketApi;
    const lookup = asSweep(
      bitbucket.listPullRequests({ cwd: "/repo", headSelector: "feature/2", state: "all" }),
    );
    yield* lookup;
    yield* TestClock.adjust("3 minutes");
    yield* lookup;
    sent();
    yield* TestClock.adjust("3 minutes");
    yield* lookup;
    assert.deepInclude(sent(), { total: 1, viewerFeed: 1 });

    add(2);
    yield* TestClock.adjust("3 minutes");
    yield* lookup;
    assert.strictEqual(sent().total, 2);
    yield* bitbucket.listPullRequests({ cwd: "/repo", headSelector: "feature/2", state: "all" });
    assert.strictEqual(sent().total, 1);
  }).pipe(Effect.provide(layer));
});

it.effect("rereads a swept pull request's comments only once its update time moves", () => {
  const { add, move, sent, layer } = sweptHost();
  add(42);

  return Effect.gen(function* () {
    yield* TestClock.setTime(LONG_AFTER);
    const provider = yield* BitbucketPullRequestProvider.make;
    const read = provider.getChangeRequestActivity(sweptTarget(42));

    yield* asSweep(read);
    yield* TestClock.adjust("3 minutes");
    yield* asSweep(read);
    yield* TestClock.adjust("3 minutes");
    yield* asSweep(read);
    assert.strictEqual(sent().comments, 1);
    move(42, "2026-01-02T00:01:00.000Z");
    yield* TestClock.adjust("3 minutes");
    yield* asSweep(read);
    assert.strictEqual(sent().comments, 1);
    yield* read;
    assert.strictEqual(sent().comments, 1);

    // The list can be minutes old, so the write itself drops what sweeps hold.
    yield* provider.setThreadResolution({ ...sweptTarget(42), threadId: "7", resolved: true });
    sent();
    yield* asSweep(read);
    assert.strictEqual(sent().comments, 1);
  }).pipe(Effect.provide(layer));
});

const asAwaited = Effect.provideService(SourceControlRateLimit.BackgroundSweep, "awaited");

it.effect("corrects what sweeps hold when anyone reads the pull request from the host", () => {
  const { add, host, move, sent, layer } = sweptHost();
  add(1);
  host.checks = [{ name: "build", state: "SUCCESSFUL" }];

  return Effect.gen(function* () {
    yield* TestClock.setTime(LONG_AFTER);
    const provider = yield* BitbucketPullRequestProvider.make;
    const read = provider.getChangeRequestSummary!(sweptTarget(1));
    yield* asAwaited(read);
    yield* TestClock.adjust("1 minute");
    assert.strictEqual((yield* asAwaited(read)).checksState, "passing");

    // A push the shared list has not been asked about yet.
    move(1, "2026-01-02T00:00:00.000001+00:00");
    host.checks = [{ name: "build", state: "INPROGRESS" }];
    yield* TestClock.adjust("10 seconds");
    yield* read;
    sent();
    const swept = yield* asAwaited(read);
    assert.strictEqual(swept.updatedAt, "2026-01-02T00:00:00.000Z");
    assert.strictEqual(swept.checksState, "pending");
    assert.strictEqual(sent().viewerFeed, 0);

    // Checks alone can change too, without the update time.
    host.checks = [{ name: "build", state: "FAILED" }];
    yield* provider.getChangeRequestChecks!(sweptTarget(1));
    assert.strictEqual((yield* asAwaited(read)).checksState, "failing");
  }).pipe(Effect.provide(layer));
});

it.effect("tells a watch about a check that starts after the push it belongs to", () => {
  const { add, host, sent, layer } = sweptHost();
  add(1);

  return Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-01-01T00:01:30.000Z"));
    const provider = yield* BitbucketPullRequestProvider.make;
    const fingerprint = asAwaited(provider.getChangeRequestWatchFingerprint!(sweptTarget(1)));
    const first = yield* fingerprint;
    host.checks = [{ name: "build", state: "INPROGRESS" }];
    yield* TestClock.adjust("1 minute");
    const second = yield* fingerprint;
    assert.notStrictEqual(second?.status, first?.status);
    assert.strictEqual(second?.remarks, first?.remarks);

    // Long after the push, finished checks are left alone.
    host.checks = [{ name: "build", state: "SUCCESSFUL" }];
    yield* TestClock.adjust("20 minutes");
    yield* fingerprint;
    sent();
    yield* TestClock.adjust("15 minutes");
    yield* fingerprint;
    assert.strictEqual(sent().statuses, 0);
  }).pipe(Effect.provide(layer));
});

it.effect("rereads a watched pull request whose base branch the list no longer shows", () => {
  const { add, host, sent, layer } = sweptHost();
  for (let number = 1; number <= 51; number += 1) add(number);
  // The list has room for 50, so the oldest one is off it.
  for (const pullRequest of host.pullRequests.values()) {
    pullRequest.updatedOn = "2026-01-02T00:00:00.000001+00:00";
  }
  host.pullRequests.get(1)!.updatedOn = "2026-01-01T00:00:00.000001+00:00";
  host.otherBase = 1;

  return Effect.gen(function* () {
    yield* TestClock.setTime(LONG_AFTER);
    const provider = yield* BitbucketPullRequestProvider.make;
    const read = provider.getChangeRequestSummary!(sweptTarget(1));
    yield* asAwaited(read);
    yield* TestClock.adjust("1 minute");
    yield* asAwaited(read);
    yield* TestClock.adjust("1 minute");
    sent();
    yield* asAwaited(read);
    assert.strictEqual(sent().pullRequest, 0);
    yield* TestClock.adjust("10 minutes");
    yield* asAwaited(read);
    assert.strictEqual(sent().pullRequest, 1);
  }).pipe(Effect.provide(layer));
});

it.effect("drops what sweeps hold after every kind of write", () => {
  const { add, sent, layer } = sweptHost();
  add(1);

  return Effect.gen(function* () {
    yield* TestClock.setTime(LONG_AFTER);
    const provider = yield* BitbucketPullRequestProvider.make;
    const target = sweptTarget(1);
    const read = asAwaited(provider.getChangeRequestSummary!(target));
    const writes: Record<string, Effect.Effect<unknown, PullRequestProviderError>> = {
      runAction: provider.runAction({ ...target, action: "close" }),
      updateChangeRequest: provider.updateChangeRequest!({ ...target, title: "New" }),
      comment: provider.comment({ ...target, body: "Hi" }),
      updateComment: provider.updateComment!({
        ...target,
        commentId: "7",
        kind: "issue-comment",
        body: "Hi",
      }),
      submitReview: provider.submitReview({
        ...target,
        verdict: "approve",
        body: "",
        comments: [],
      }),
      replyToThread: provider.replyToThread({ ...target, threadId: "7", body: "Hi" }),
      setThreadResolution: provider.setThreadResolution({
        ...target,
        threadId: "7",
        resolved: true,
      }),
      setReviewerRequest: provider.setReviewerRequest!({
        ...target,
        reviewers: [{ id: "someone", kind: "user" }],
        requested: true,
      }),
    };
    for (const [name, write] of Object.entries(writes)) {
      yield* read;
      // One that fails may still have reached the host.
      yield* Effect.exit(write);
      sent();
      yield* read;
      assert.strictEqual(sent().pullRequest, 1, name);
    }
    yield* provider.rerunChecks!({ ...target, checks: [] });
    sent();
    yield* read;
    assert.deepInclude(sent(), { pullRequest: 0, statuses: 1 });
  }).pipe(Effect.provide(layer));
});

it.effect("does not keep a sweep's read that a fresher one overtook", () => {
  const { add, host, move, layer } = sweptHost();
  add(1);
  add(2);

  return Effect.gen(function* () {
    yield* TestClock.setTime(LONG_AFTER);
    const provider = yield* BitbucketPullRequestProvider.make;
    const read = provider.getChangeRequestSummary!(sweptTarget(1));
    // The list is polled just before the push, so it cannot tell sweeps about it yet.
    const other = asAwaited(provider.getChangeRequestSummary!(sweptTarget(2)));
    yield* other;
    yield* TestClock.adjust("1 minute");
    yield* other;
    const release = yield* Deferred.make<void>();
    host.hold = Deferred.await(release);
    const slow = yield* Effect.forkChild(asAwaited(read), { startImmediately: true });
    yield* Effect.yieldNow;

    host.hold = Effect.void;
    move(1, "2026-01-02T00:00:00.000001+00:00");
    yield* read;
    yield* Deferred.succeed(release, undefined);
    assert.notStrictEqual((yield* Fiber.join(slow)).updatedAt, "2026-01-02T00:00:00.000Z");
    assert.strictEqual((yield* asAwaited(read)).updatedAt, "2026-01-02T00:00:00.000Z");
  }).pipe(Effect.provide(layer));
});

it.effect("notices a rerun of a failed check, from here or from Bitbucket", () => {
  const { add, host, sent, layer } = sweptHost();
  add(1);
  add(2);
  host.checks = [{ name: "build", state: "FAILED" }];

  return Effect.gen(function* () {
    yield* TestClock.setTime(LONG_AFTER);
    const provider = yield* BitbucketPullRequestProvider.make;
    const target = sweptTarget(1);
    const checksState = Effect.map(
      provider.getChangeRequestSummary!(target),
      (summary) => summary.checksState,
    );
    assert.strictEqual(yield* asSweep(checksState), "failing");

    const other = asSweep(provider.getChangeRequestSummary!(sweptTarget(2)));
    yield* other;

    // An open page asks at once, before Bitbucket shows the new build, while another check runs.
    host.checks = [
      { name: "build", state: "FAILED" },
      { name: "lint", state: "INPROGRESS" },
    ];
    yield* provider.rerunChecks!({ ...target, checks: [] });
    yield* provider.getChangeRequestChecks!(target);
    yield* TestClock.adjust("1 minute");
    sent();
    yield* asSweep(checksState);
    assert.strictEqual(sent().statuses, 1);
    yield* other;
    assert.strictEqual(sent().statuses, 0);

    host.checks = [{ name: "build", state: "FAILED" }];
    yield* TestClock.adjust("30 minutes");
    assert.strictEqual(yield* asAwaited(checksState), "failing");
    host.checks = [{ name: "build", state: "INPROGRESS" }];
    yield* TestClock.adjust("10 minutes");
    assert.strictEqual(yield* asAwaited(checksState), "pending");
  }).pipe(Effect.provide(layer));
});

it.effect("keeps a watch's fingerprint when only the checks cannot be read", () => {
  const { add, host, move, layer } = sweptHost();
  add(1);
  host.checksStatus = 403;

  return Effect.gen(function* () {
    yield* TestClock.setTime(LONG_AFTER);
    const provider = yield* BitbucketPullRequestProvider.make;
    const fingerprint = asAwaited(provider.getChangeRequestWatchFingerprint!(sweptTarget(1)));
    const first = yield* fingerprint;
    yield* TestClock.adjust("1 minute");
    assert.deepEqual(yield* fingerprint, first);
    move(1, "2026-01-02T00:00:00.000001+00:00");
    yield* TestClock.adjust("1 minute");
    assert.strictEqual((yield* fingerprint)?.remarks, "2026-01-02T00:00:00.000Z");
  }).pipe(Effect.provide(layer));
});
