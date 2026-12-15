import { assert, describe, it } from "@effect/vitest";
import {
  IssueOperationError,
  IssueTrackerKind,
  IssueUnavailableError,
  ProjectId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as IssueService from "./IssueService.ts";
import { encodeIssueTrackerCredential, issueTrackerSecretName } from "./IssueTrackerHostLive.ts";
import * as JiraConnection from "./JiraConnection.ts";

const JIRA = IssueTrackerKind.make("jira");
const PROJECT_ID = ProjectId.make("project:browse");

type Scope = Effect.Success<ReturnType<IssueService.IssueService["Service"]["projectScope"]>>;
type ProjectScopeOutcome = Effect.Effect<Scope, IssueOperationError | IssueUnavailableError>;

const run = <A>(
  options: { readonly connected: boolean; readonly projectScope: ProjectScopeOutcome },
  body: (
    connection: JiraConnection.JiraConnection["Service"],
    scopes: ReadonlyArray<string | undefined>,
  ) => Effect.Effect<A>,
) =>
  Effect.gen(function* () {
    const scopes: Array<string | undefined> = [];
    const layer = JiraConnection.layer.pipe(
      Layer.provide(
        // The real secret store and IssueService need a config directory, project and repository services; only the members JiraConnection reads are faked.
        Layer.mergeAll(
          // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- see above
          Layer.mock(ServerSecretStore.ServerSecretStore)({
            get: (name) =>
              Effect.succeed(
                options.connected && name === issueTrackerSecretName(JIRA)
                  ? Option.some(
                      encodeIssueTrackerCredential({
                        token: "secret",
                        fields: { site: "acme", email: "me@acme.test" },
                      }),
                    )
                  : Option.none(),
              ),
          }),
          // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- see above
          Layer.mock(IssueService.IssueService)({
            projectScope: (_projectId, select) => {
              scopes.push(select?.scope);
              return options.projectScope;
            },
          }),
        ),
      ),
    );
    const connection = yield* JiraConnection.JiraConnection.pipe(Effect.provide(layer));
    return yield* body(connection, scopes);
  });

const bound = (tracker: string): Scope => ({
  projectId: PROJECT_ID,
  tracker: IssueTrackerKind.make(tracker),
  host: "atlassian.net",
  scope: "ABC",
});

const notBound = new IssueOperationError({
  operation: "scope",
  reason: "not-found",
  detail: "This project does not track ABC.",
});

const withWarnings = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const warnings: Array<string> = [];
    const result = yield* effect.pipe(
      Effect.provide(
        Logger.layer(
          [
            Logger.make(({ logLevel, message }) => {
              if (logLevel === "Warn") warnings.push(String(message));
            }),
          ],
          { mergeWithExisting: false },
        ),
      ),
    );
    return { result, warnings };
  });

describe("JiraConnection.browseUrlForKey", () => {
  it.effect("is None while Jira is not connected, without asking about the project", () =>
    run({ connected: false, projectScope: Effect.succeed(bound("jira")) }, (connection, scopes) =>
      Effect.gen(function* () {
        assert.isTrue(Option.isNone(yield* connection.browseUrlForKey(PROJECT_ID, "ABC-12")));
        assert.deepStrictEqual(scopes, []);
      }),
    ),
  );

  it.effect("is None when the project's own Jira binding covers the key's prefix", () =>
    run({ connected: true, projectScope: Effect.succeed(bound("jira")) }, (connection, scopes) =>
      Effect.gen(function* () {
        assert.isTrue(Option.isNone(yield* connection.browseUrlForKey(PROJECT_ID, "abc-12")));
        assert.deepStrictEqual(scopes, ["ABC"]);
      }),
    ),
  );

  it.effect("is None when another tracker's binding in the project covers the key's prefix", () =>
    run({ connected: true, projectScope: Effect.succeed(bound("linear")) }, (connection, scopes) =>
      Effect.gen(function* () {
        assert.isTrue(Option.isNone(yield* connection.browseUrlForKey(PROJECT_ID, "abc-12")));
        assert.deepStrictEqual(scopes, ["ABC"]);
      }),
    ),
  );

  it.effect.each(["42", "ABC", "ABC-", "-12", "ABC-1x", "owner/repo#42"])(
    "is None for %s, which is not a Jira key, without asking about the project",
    (key) =>
      run({ connected: true, projectScope: Effect.fail(notBound) }, (connection, scopes) =>
        Effect.gen(function* () {
          assert.isTrue(Option.isNone(yield* connection.browseUrlForKey(PROJECT_ID, key)));
          assert.deepStrictEqual(scopes, []);
        }),
      ),
  );

  it.effect.each<[string, IssueOperationError | IssueUnavailableError]>([
    ["the project has no tracker", new IssueUnavailableError({ reason: "tracker-unsupported" })],
    [
      "the project does not track the prefix",
      new IssueOperationError({
        operation: "scope",
        reason: "not-found",
        detail: "This project does not track ABC.",
      }),
    ],
  ])("is the browse URL, quietly, when %s", ([, failure]) =>
    run({ connected: true, projectScope: Effect.fail(failure) }, (connection) =>
      withWarnings(connection.browseUrlForKey(PROJECT_ID, "ABC-12")).pipe(
        Effect.map(({ result, warnings }) => {
          assert.deepStrictEqual(result, Option.some("https://acme.atlassian.net/browse/ABC-12"));
          assert.deepStrictEqual(warnings, []);
        }),
      ),
    ),
  );

  it.effect("logs an unexpected projectScope failure, and still offers the browse URL", () =>
    run(
      {
        connected: true,
        projectScope: Effect.fail(
          new IssueOperationError({ operation: "scope", detail: "Bindings are down." }),
        ),
      },
      (connection) =>
        withWarnings(connection.browseUrlForKey(PROJECT_ID, "ABC-12")).pipe(
          Effect.map(({ result, warnings }) => {
            assert.deepStrictEqual(result, Option.some("https://acme.atlassian.net/browse/ABC-12"));
            assert.strictEqual(warnings.length, 1);
          }),
        ),
    ),
  );
});
