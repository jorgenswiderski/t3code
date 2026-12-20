import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  IssueTrackerKind,
  type ModelSelection,
  normalizeJiraSiteUrl,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type ThreadTicketKey,
  type ThreadTicketLink,
  type ThreadTicketSnapshot,
} from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as TestClock from "effect/testing/TestClock";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as JiraConnection from "../issue/JiraConnection.ts";
import {
  decodeIssueTrackerCredential,
  encodeIssueTrackerCredential,
  issueTrackerSecretName,
} from "../issue/IssueTrackerHostLive.ts";
import * as IssueTrackerBindings from "../persistence/IssueTrackerBindings.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as LegacyTicketImport from "./LegacyTicketImport.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import { makeLegacyTicketSnapshot } from "../../testkit/issueLinkFixtures.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";

const SEEDED_AT = "2026-11-13T09:00:00.000Z";
const SITE = "https://acme.atlassian.net";
const FAKE_TOKEN = "fake-legacy-token";
const JIRA = IssueTrackerKind.make("jira");
const SECRET_NAME = issueTrackerSecretName(JIRA, null);
const PROJECT_ID = ProjectId.make("project:legacy-import");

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
  openSession: () => Effect.die("sessions are not used by legacy import tests"),
} as ProviderAdapter.ProviderAdapter["Service"];

const layerDatabase = SqlitePersistence.layerMemory;
const layerOrchestrator = Layer.mergeAll(
  ProviderReplayHarness.layerWithRegistry(
    { name: "legacy-ticket-import" },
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

const makeLayer = (stored: Map<string, Uint8Array>, savedJira: boolean) => {
  const secretStore = Layer.succeed(
    ServerSecretStore.ServerSecretStore,
    ServerSecretStore.ServerSecretStore.of({
      get: (name) => Effect.sync(() => Option.fromNullishOr(stored.get(name))),
      set: (name, value) => Effect.sync(() => void stored.set(name, value)),
      create: (name, value) => Effect.sync(() => void stored.set(name, value)),
      getOrCreateRandom: () => Effect.die("unused by the import"),
      remove: (name) => Effect.sync(() => void stored.delete(name)),
    }),
  );
  // The connected site as JiraConnection derives it: from the stored first-account credential.
  const site = Effect.sync(() =>
    Option.fromNullishOr(stored.get(SECRET_NAME)).pipe(
      Option.flatMap((bytes) =>
        Option.fromNullishOr(
          normalizeJiraSiteUrl(decodeIssueTrackerCredential(bytes).fields["site"] ?? ""),
        ),
      ),
      Option.map((origin) => ({ origin, hostname: new URL(origin).hostname })),
    ),
  );
  const connection = Layer.succeed(
    JiraConnection.JiraConnection,
    JiraConnection.JiraConnection.of({
      site,
      isConnected: site.pipe(Effect.map(Option.isSome)),
      browseUrlForKey: () => Effect.succeedNone,
      legacyStatus: site.pipe(
        Effect.map((current) => ({
          state: Option.isSome(current) ? ("connected" as const) : ("disconnected" as const),
          siteUrl: Option.isSome(current) ? current.value.origin : null,
          accountName: null,
          error: null,
        })),
      ),
    }),
  );
  const resolver = Layer.succeed(SecretResolver.SecretResolver, {
    read: (references) => Effect.succeed(references.map(() => undefined)),
    invalidate: () => Effect.void,
    label: (provider) => Effect.succeed(provider),
  });
  const settings = ServerSettings.layerTest(
    savedJira ? { jira: { siteUrl: SITE, email: "me@example.com", apiToken: FAKE_TOKEN } } : {},
  );
  return LegacyTicketImport.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(layerOrchestrator, NodeCrypto.layer, secretStore, connection, resolver),
    ),
    Layer.provideMerge(settings),
  );
};

let commandCounter = 0;
const nextCommandId = (tag: string) =>
  CommandId.make(`legacy-import-test:${tag}:${++commandCounter}`);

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
      title: "Legacy import",
      workspaceRoot: "/workspace/legacy-import",
      defaultModelSelection: null,
      scripts: [],
      createdAt: "2026-11-01T00:00:00.000Z",
      updatedAt: "2026-11-01T00:00:00.000Z",
    },
  }),
);

interface SeedTicket {
  readonly key: ThreadTicketKey;
  readonly url?: string;
  readonly source?: "manual" | "agent" | "branch";
  readonly snapshot?: ThreadTicketSnapshot;
}

const seedThread = Effect.fn("seedLegacyThread")(function* (input: {
  readonly id: string;
  readonly branch?: string;
  readonly tickets: ReadonlyArray<SeedTicket>;
  readonly dismiss?: ReadonlyArray<ThreadTicketKey>;
  readonly archived?: boolean;
}) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const threadId = ThreadId.make(input.id);
  yield* orchestrator.dispatch({
    type: "thread.create",
    createdBy: "user",
    creationSource: "web",
    commandId: nextCommandId("create"),
    threadId,
    projectId: PROJECT_ID,
    title: input.id,
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: input.branch ?? null,
    worktreePath: null,
  });
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const dismissed = input.dismiss ?? [];
  const ticketLinks = input.tickets.map((ticket): ThreadTicketLink =>
    dismissed.includes(ticket.key)
      ? {
          tracker: "jira",
          key: ticket.key,
          url: ticket.url ?? null,
          source: "branch-dismissed",
          linkedAt: SEEDED_AT,
          snapshot: null,
          syncError: null,
        }
      : {
          tracker: "jira",
          key: ticket.key,
          url: ticket.url ?? null,
          source: ticket.source ?? "manual",
          linkedAt: SEEDED_AT,
          snapshot: ticket.snapshot ?? null,
          syncError: null,
        },
  );
  yield* projections.apply({
    id: EventId.make(nextCommandId("legacy-ticket-links")),
    type: "thread.ticket-links-updated",
    threadId,
    occurredAt: DateTime.makeUnsafe(SEEDED_AT),
    payload: { ...(yield* projections.getThread(threadId)), ticketLinks },
  });
  if (input.archived === true) {
    yield* orchestrator.dispatch({
      type: "thread.archive",
      commandId: nextCommandId("archive"),
      threadId,
    });
  }
  return threadId;
});

const threadOf = (threadId: ThreadId) =>
  Effect.flatMap(ProjectionStore.ProjectionStoreV2, (projections) =>
    projections.getThread(threadId),
  );

const runImport = Effect.flatMap(LegacyTicketImport.LegacyTicketImport, (service) => service.run);

const run = <A, E>(
  body: (
    stored: Map<string, Uint8Array>,
  ) => Effect.Effect<A, E, Layer.Success<ReturnType<typeof makeLayer>>>,
  initial: ReadonlyArray<readonly [string, Uint8Array]> = [],
  options: { readonly savedJira?: boolean } = {},
) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(SEEDED_AT));
    const stored = new Map(initial);
    return yield* Effect.gen(function* () {
      yield* seedProject;
      return yield* body(stored);
    }).pipe(Effect.provide(makeLayer(stored, options.savedJira ?? true)));
  });

const url = (key: string, site = SITE) => `${site}/browse/${key}`;

describe("LegacyTicketImport", () => {
  it.effect("imports every link with its snapshot, and priorities stay", () =>
    run((stored) =>
      Effect.gen(function* () {
        const snapshot = makeLegacyTicketSnapshot({ title: "  Fix login  " });
        const threadId = yield* seedThread({
          id: "a",
          branch: "feature/EN-7-login",
          tickets: [
            { key: "PROJ-1", url: url("PROJ-1"), source: "manual", snapshot },
            { key: "EPG-2", url: url("EPG-2"), source: "agent" },
            { key: "EN-7", url: url("EN-7"), source: "branch" },
          ],
        });
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        yield* orchestrator.dispatch({
          type: "thread.priority.set",
          commandId: nextCommandId("priority"),
          threadId,
          source: "user",
          priority: { id: "1", name: "Highest" },
        });
        const before = yield* threadOf(threadId);
        yield* TestClock.adjust("1 hour");

        const report = yield* runImport;

        assert.deepStrictEqual(report, {
          threads: 1,
          links: 3,
          dismissed: 0,
          skippedOtherSite: 0,
          deferredNoSite: 0,
          credential: "written",
        });
        const after = yield* threadOf(threadId);
        const { title: _title, ...sync } = snapshot;
        assert.deepStrictEqual(after.issues, [
          {
            tracker: JIRA,
            host: "atlassian.net",
            scope: "PROJ",
            key: "PROJ-1",
            projectId: PROJECT_ID,
            url: url("PROJ-1"),
            source: "manual",
            linkedAt: SEEDED_AT,
            displayKey: "PROJ-1",
            title: "Fix login",
            sync,
          },
          {
            tracker: JIRA,
            host: "atlassian.net",
            scope: "EPG",
            key: "EPG-2",
            projectId: PROJECT_ID,
            url: url("EPG-2"),
            source: "agent",
            linkedAt: SEEDED_AT,
            displayKey: "EPG-2",
            title: "EPG-2",
          },
          {
            tracker: JIRA,
            host: "atlassian.net",
            scope: "EN",
            key: "EN-7",
            projectId: PROJECT_ID,
            url: url("EN-7"),
            source: "agent",
            linkedAt: SEEDED_AT,
            displayKey: "EN-7",
            title: "EN-7",
          },
        ]);
        assert.strictEqual(after.issues?.[0]?.sync?.priority?.name, "High");
        assert.deepStrictEqual(after.priority, before.priority);
        assert.deepStrictEqual(after.updatedAt, before.updatedAt);
        assert.strictEqual(after.ticketLinksImportedAt, "2026-11-13T10:00:00.000Z");

        const credential = decodeIssueTrackerCredential(stored.get(SECRET_NAME)!);
        assert.deepStrictEqual(credential, {
          token: FAKE_TOKEN,
          fields: { site: "acme.atlassian.net", email: "me@example.com" },
        });
      }),
    ),
  );

  it.effect("a second run after an unlink re-adds nothing", () =>
    run(() =>
      Effect.gen(function* () {
        const threadId = yield* seedThread({
          id: "a",
          tickets: [{ key: "PROJ-1", url: url("PROJ-1") }],
        });
        yield* runImport;
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        yield* orchestrator.dispatch({
          type: "thread.issue.unlink",
          commandId: nextCommandId("unlink"),
          threadId,
          tracker: JIRA,
          host: "atlassian.net",
          scope: "PROJ",
          key: "PROJ-1",
        });
        const unlinked = yield* threadOf(threadId);

        const second = yield* runImport;

        assert.deepStrictEqual(second, {
          threads: 0,
          links: 0,
          dismissed: 0,
          skippedOtherSite: 0,
          deferredNoSite: 0,
          credential: "present",
        });
        assert.deepStrictEqual(yield* threadOf(threadId), unlinked);
      }),
    ),
  );

  it.effect("branch-dismissed links become dismissed keys", () =>
    run(() =>
      Effect.gen(function* () {
        const threadId = yield* seedThread({
          id: "a",
          branch: "feature/EN-7-and-EN-8",
          tickets: [
            { key: "EN-7", url: url("EN-7"), source: "branch" },
            { key: "EN-8", url: url("EN-8"), source: "branch" },
          ],
          dismiss: ["EN-7"],
        });

        const report = yield* runImport;

        assert.strictEqual(report.links, 1);
        assert.strictEqual(report.dismissed, 1);
        const after = yield* threadOf(threadId);
        assert.deepStrictEqual(
          after.issues?.map((issue) => issue.key),
          ["EN-8"],
        );
        assert.deepStrictEqual(after.dismissedBranchIssueKeys, ["EN-7"]);
      }),
    ),
  );

  it.effect("skips a link on another Jira site and reports it", () =>
    run(() =>
      Effect.gen(function* () {
        const threadId = yield* seedThread({
          id: "a",
          tickets: [
            { key: "OTH-1", url: url("OTH-1", "https://other.atlassian.net") },
            { key: "PROJ-1", url: url("PROJ-1", "https://ACME.atlassian.net") },
          ],
        });

        const report = yield* runImport;

        assert.strictEqual(report.links, 1);
        assert.strictEqual(report.skippedOtherSite, 1);
        const after = yield* threadOf(threadId);
        assert.deepStrictEqual(
          after.issues?.map((issue) => issue.key),
          ["PROJ-1"],
        );
        assert.deepStrictEqual(
          after.ticketLinks?.map((link) => link.key),
          ["OTH-1", "PROJ-1"],
        );
      }),
    ),
  );

  it.effect("imports an archived thread's links", () =>
    run(() =>
      Effect.gen(function* () {
        const threadId = yield* seedThread({
          id: "a",
          tickets: [{ key: "PROJ-1", url: url("PROJ-1") }],
          archived: true,
        });

        yield* runImport;

        const after = yield* threadOf(threadId);
        assert.isNotNull(after.archivedAt);
        assert.deepStrictEqual(
          after.issues?.map((issue) => issue.key),
          ["PROJ-1"],
        );
      }),
    ),
  );

  it.effect("builds the URL from the site when a link has none", () =>
    run(() =>
      Effect.gen(function* () {
        const threadId = yield* seedThread({ id: "a", tickets: [{ key: "CS-12" }] });

        yield* runImport;

        assert.strictEqual((yield* threadOf(threadId)).issues?.[0]?.url, url("CS-12"));
      }),
    ),
  );

  it.effect("with no known site nothing is stamped, and a later run with a site imports", () =>
    run(
      (stored) =>
        Effect.gen(function* () {
          const threadId = yield* seedThread({
            id: "a",
            tickets: [
              { key: "PROJ-1", url: url("PROJ-1") },
              { key: "OTH-1", url: url("OTH-1", "https://other.atlassian.net") },
              { key: "CS-12" },
            ],
          });

          const deferred = yield* runImport;

          assert.deepStrictEqual(deferred, {
            threads: 0,
            links: 0,
            dismissed: 0,
            skippedOtherSite: 0,
            deferredNoSite: 1,
            credential: "none",
          });
          const untouched = yield* threadOf(threadId);
          assert.isUndefined(untouched.ticketLinksImportedAt);
          assert.deepStrictEqual(untouched.issues ?? [], []);

          stored.set(
            SECRET_NAME,
            encodeIssueTrackerCredential({
              token: "upstream-token",
              fields: { site: "acme.atlassian.net", email: "me@example.com" },
            }),
          );
          const imported = yield* runImport;

          assert.deepStrictEqual(imported, {
            threads: 1,
            links: 2,
            dismissed: 0,
            skippedOtherSite: 1,
            deferredNoSite: 0,
            credential: "present",
          });
          assert.deepStrictEqual(
            (yield* threadOf(threadId)).issues?.map((issue) => issue.url),
            [url("PROJ-1"), url("CS-12")],
          );
        }),
      [],
      { savedJira: false },
    ),
  );

  it.effect("counts only the links an import appends", () =>
    run(() =>
      Effect.gen(function* () {
        const threadId = yield* seedThread({
          id: "a",
          tickets: [
            { key: "PROJ-1", url: url("PROJ-1") },
            { key: "PROJ-2", url: url("PROJ-2") },
          ],
        });
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        yield* orchestrator.dispatch({
          type: "thread.issue.link",
          commandId: nextCommandId("link"),
          threadId,
          tracker: JIRA,
          host: "atlassian.net",
          scope: "PROJ",
          key: "PROJ-1",
          projectId: PROJECT_ID,
          url: url("PROJ-1"),
          displayKey: "PROJ-1",
          title: "Already linked",
          source: "manual",
        });

        const report = yield* runImport;

        assert.strictEqual(report.links, 1);
        assert.deepStrictEqual(
          (yield* threadOf(threadId)).issues?.map((issue) => [issue.key, issue.title]),
          [
            ["PROJ-1", "Already linked"],
            ["PROJ-2", "PROJ-2"],
          ],
        );
      }),
    ),
  );

  it.effect("a credential is written only when none is stored", () => {
    const existing = encodeIssueTrackerCredential({
      token: "upstream-token",
      fields: { site: "acme.atlassian.net", email: "other@example.com" },
    });
    return run(
      (stored) =>
        Effect.gen(function* () {
          const report = yield* runImport;
          assert.strictEqual(report.credential, "present");
          assert.deepStrictEqual(stored.get(SECRET_NAME), existing);
        }),
      [[SECRET_NAME, existing]],
    );
  });

  it.effect("legacy ticketLinks and settings jira are left in place", () =>
    run(() =>
      Effect.gen(function* () {
        const threadId = yield* seedThread({
          id: "a",
          tickets: [{ key: "PROJ-1", url: url("PROJ-1"), snapshot: makeLegacyTicketSnapshot() }],
        });
        const before = yield* threadOf(threadId);

        yield* runImport;

        assert.deepStrictEqual((yield* threadOf(threadId)).ticketLinks, before.ticketLinks);
        const settings = yield* ServerSettings.ServerSettingsService;
        assert.deepStrictEqual((yield* settings.getSettings).jira, {
          siteUrl: SITE,
          email: "me@example.com",
          apiToken: FAKE_TOKEN,
        });
      }),
    ),
  );
});
