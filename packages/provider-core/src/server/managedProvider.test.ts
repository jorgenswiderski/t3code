import { describe, it, assert } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  ProviderDriverKind,
  ProviderInstanceId,
  ServerSettingsError,
  type ServerProvider,
} from "@t3tools/contracts";
import { createModelCapabilities } from "@t3tools/shared/model";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ProviderHost from "./ProviderHost.ts";
import { makeManagedServerProvider } from "./managedProvider.ts";

const emptyCapabilities = createModelCapabilities({ optionDescriptors: [] });
const fastModeCapabilities = createModelCapabilities({
  optionDescriptors: [
    {
      id: "fastMode",
      label: "Fast Mode",
      type: "boolean",
    },
  ],
});

interface TestSettings {
  readonly enabled: boolean;
}

const maintenanceCapabilities = {
  provider: ProviderDriverKind.make("codex"),
  packageName: "@openai/codex",
  update: {
    command: "npm install -g @openai/codex@latest",

    executable: "npm",

    args: ["install", "-g", "@openai/codex@latest"],

    lockKey: "npm-global",
  },
} as const;

const initialSnapshot: ServerProvider = {
  instanceId: ProviderInstanceId.make("codex"),
  driver: ProviderDriverKind.make("codex"),
  enabled: true,
  installed: true,
  version: null,
  status: "warning",
  auth: { status: "unknown" },
  checkedAt: "2026-04-10T00:00:00.000Z",
  message: "Checking provider availability...",
  models: [],
  slashCommands: [],
  skills: [],
};

const refreshedSnapshot: ServerProvider = {
  instanceId: ProviderInstanceId.make("codex"),
  driver: ProviderDriverKind.make("codex"),
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-04-10T00:00:01.000Z",
  models: [],
  slashCommands: [],
  skills: [],
};

const enrichedSnapshot: ServerProvider = {
  ...refreshedSnapshot,
  checkedAt: "2026-04-10T00:00:02.000Z",
  models: [
    {
      slug: "composer-2",
      name: "Composer 2",
      isCustom: false,
      capabilities: fastModeCapabilities,
    },
  ],
};

const refreshedSnapshotSecond: ServerProvider = {
  ...refreshedSnapshot,
  checkedAt: "2026-04-10T00:00:03.000Z",
  message: "Refreshed provider availability again.",
};

function layerProviderHost(input: {
  readonly runBackgroundWork: boolean;
  readonly settings?: Pick<ProviderHost.ProviderHost["Service"], "settings">["settings"];
  readonly awaitServerReady?: Effect.Effect<void>;
}) {
  return Layer.succeed(
    ProviderHost.ProviderHost,
    ProviderHost.ProviderHost.of({
      compatibility: () => Effect.undefined,
      paths: {
        cwd: process.cwd(),
        baseDir: "/t3",
        stateDir: "/t3/userdata",
        providerStatusCacheDir: "/t3/caches",
        attachmentsDir: "/t3/userdata/attachments",
      },
      settings: input.settings ?? {
        get: Effect.succeed(DEFAULT_SERVER_SETTINGS),
        withSnapshot: (use) => use(DEFAULT_SERVER_SETTINGS),
        changes: Stream.empty,
        subscribe: Effect.succeed(Stream.empty),
      },
      shouldRunBackgroundWork: () => Effect.succeed(input.runBackgroundWork),
      ...(input.awaitServerReady ? { awaitServerReady: input.awaitServerReady } : {}),
      resolveAttachmentPath: () => null,
      credentials: () => Effect.die("unused"),
    }),
  );
}

const layerAlwaysRunTest = layerProviderHost({ runBackgroundWork: true });

const enrichedSnapshotSecond: ServerProvider = {
  ...refreshedSnapshotSecond,
  checkedAt: "2026-04-10T00:00:04.000Z",
  models: [
    {
      slug: "gpt-5.4",
      name: "GPT-5.4",
      isCustom: false,
      capabilities: emptyCapabilities,
    },
  ],
};

describe("makeManagedServerProvider", () => {
  it.effect(
    "runs the initial provider check in the background and streams the refreshed snapshot",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const checkCalls = yield* Ref.make(0);
          const releaseCheck = yield* Deferred.make<void>();
          const provider = yield* makeManagedServerProvider<TestSettings>({
            resolveMaintenance: () => Effect.succeed(maintenanceCapabilities),
            getSettings: Effect.succeed({ enabled: true }),
            streamSettings: Stream.empty,
            haveSettingsChanged: (previous, next) => previous.enabled !== next.enabled,
            initialSnapshot: () => Effect.succeed(initialSnapshot),
            checkProvider: Ref.update(checkCalls, (count) => count + 1).pipe(
              Effect.flatMap(() => Deferred.await(releaseCheck)),
              Effect.as(refreshedSnapshot),
            ),
            refreshInterval: "1 hour",
          });

          const initial = yield* provider.getSnapshot;
          assert.deepStrictEqual(initial, initialSnapshot);
          assert.strictEqual(yield* provider.isAwaitingFirstCheck!, true);

          const updatesFiber = yield* Stream.take(provider.streamChanges, 1).pipe(
            Stream.runCollect,
            Effect.forkChild,
          );
          yield* Effect.yieldNow;
          assert.strictEqual(yield* Ref.get(checkCalls), 1);

          yield* Deferred.succeed(releaseCheck, undefined);

          const updates = Array.from(yield* Fiber.join(updatesFiber));
          const latest = yield* provider.getSnapshot;

          assert.deepStrictEqual(updates, [refreshedSnapshot]);
          assert.deepStrictEqual(latest, refreshedSnapshot);
          assert.strictEqual(yield* provider.isAwaitingFirstCheck!, false);
          assert.strictEqual(yield* Ref.get(checkCalls), 1);
        }),
      ).pipe(Effect.provide(layerAlwaysRunTest)),
  );

  it.effect("holds the first provider check until server startup finishes", () =>
    Effect.gen(function* () {
      const serverReady = yield* Deferred.make<void>();
      const checkStarted = yield* Deferred.make<void>();
      const checkCalls = yield* Ref.make(0);
      yield* Effect.scoped(
        Effect.gen(function* () {
          const provider = yield* makeManagedServerProvider<TestSettings>({
            resolveMaintenance: () => Effect.succeed(maintenanceCapabilities),
            getSettings: Effect.succeed({ enabled: true }),
            streamSettings: Stream.empty,
            haveSettingsChanged: (previous, next) => previous.enabled !== next.enabled,
            initialSnapshot: () => Effect.succeed(initialSnapshot),
            checkProvider: Ref.update(checkCalls, (count) => count + 1).pipe(
              Effect.andThen(Deferred.succeed(checkStarted, undefined)),
              Effect.as(refreshedSnapshot),
            ),
            refreshInterval: "1 hour",
          });

          yield* TestClock.adjust("10 seconds");
          assert.strictEqual(yield* Ref.get(checkCalls), 0);
          assert.deepStrictEqual(yield* provider.getSnapshot, initialSnapshot);
          assert.isTrue(yield* provider.isAwaitingFirstCheck!);

          yield* Deferred.succeed(serverReady, undefined);
          yield* Deferred.await(checkStarted);
          assert.strictEqual(yield* Ref.get(checkCalls), 1);
        }),
      ).pipe(
        Effect.provide(
          Layer.mergeAll(
            layerProviderHost({
              runBackgroundWork: false,
              awaitServerReady: Deferred.await(serverReady),
            }),
            TestClock.layer(),
          ),
        ),
      );
    }),
  );

  it.effect("skips periodic provider refreshes without foreground provider-status demand", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const checkCalls = yield* Ref.make(0);
        const initialCheckDone = yield* Deferred.make<void>();
        yield* makeManagedServerProvider<TestSettings>({
          resolveMaintenance: () => Effect.succeed(maintenanceCapabilities),
          getSettings: Effect.succeed({ enabled: true }),
          streamSettings: Stream.empty,
          haveSettingsChanged: (previous, next) => previous.enabled !== next.enabled,
          refreshOnInterval: () => true,
          initialSnapshot: () => Effect.succeed(initialSnapshot),
          checkProvider: Ref.updateAndGet(checkCalls, (count) => count + 1).pipe(
            Effect.tap((count) =>
              count === 1
                ? Deferred.succeed(initialCheckDone, undefined).pipe(Effect.ignore)
                : Effect.void,
            ),
            Effect.as(refreshedSnapshot),
          ),
          refreshInterval: "1 second",
        });

        yield* Deferred.await(initialCheckDone);
        yield* TestClock.adjust("1 second");
        yield* Effect.yieldNow;

        assert.strictEqual(yield* Ref.get(checkCalls), 1);
      }),
    ).pipe(
      Effect.provide(
        Layer.mergeAll(layerProviderHost({ runBackgroundWork: false }), TestClock.layer()),
      ),
    ),
  );

  it.effect("stops periodic recovery checks once the snapshot is ready", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const checkCalls = yield* Ref.make(0);
        const releaseInitialCheck = yield* Deferred.make<void>();
        const failedSnapshot = { ...refreshedSnapshot, status: "error" as const };
        const provider = yield* makeManagedServerProvider<TestSettings>({
          resolveMaintenance: () => Effect.succeed(maintenanceCapabilities),
          getSettings: Effect.succeed({ enabled: true }),
          streamSettings: Stream.empty,
          haveSettingsChanged: (previous, next) => previous.enabled !== next.enabled,
          refreshOnInterval: (snapshot) => snapshot.status === "error",
          initialSnapshot: () => Effect.succeed(initialSnapshot),
          checkProvider: Deferred.await(releaseInitialCheck).pipe(
            Effect.andThen(Ref.updateAndGet(checkCalls, (count) => count + 1)),
            Effect.map((count) => (count === 1 ? failedSnapshot : refreshedSnapshot)),
          ),
          refreshInterval: "1 second",
        });
        const updates = yield* provider.streamChanges.pipe(
          Stream.take(2),
          Stream.runCollect,
          Effect.forkChild,
        );
        yield* Effect.yieldNow;
        yield* Deferred.succeed(releaseInitialCheck, undefined);
        yield* TestClock.adjust("1 second");

        assert.deepStrictEqual(Array.from(yield* Fiber.join(updates)), [
          failedSnapshot,
          refreshedSnapshot,
        ]);
        yield* TestClock.adjust("3 seconds");
        assert.strictEqual(yield* Ref.get(checkCalls), 2);
      }),
    ).pipe(Effect.provide(Layer.mergeAll(layerAlwaysRunTest, TestClock.layer()))),
  );

  it.effect(
    "runs each periodic check in its own trace, not the trace that built the provider",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const owner = yield* Effect.makeSpan("owner");
          const checkTraceIds = yield* Queue.unbounded<string>();
          const provider = yield* makeManagedServerProvider<TestSettings>({
            resolveMaintenance: () => Effect.succeed(maintenanceCapabilities),
            getSettings: Effect.succeed({ enabled: true }),
            streamSettings: Stream.empty,
            haveSettingsChanged: () => false,
            initialSnapshot: () => Effect.succeed(initialSnapshot),
            checkProvider: Effect.currentSpan.pipe(
              Effect.orDie,
              Effect.flatMap((span) => Queue.offer(checkTraceIds, span.traceId)),
              Effect.as(refreshedSnapshot),
            ),
            refreshInterval: "1 second",
          }).pipe(Effect.withParentSpan(owner));
          yield* provider.streamChanges.pipe(Stream.take(1), Stream.runDrain);
          yield* Queue.take(checkTraceIds);

          yield* TestClock.adjust("1 second");
          const first = yield* Queue.take(checkTraceIds);
          yield* TestClock.adjust("1 second");
          const second = yield* Queue.take(checkTraceIds);

          assert.notStrictEqual(first, owner.traceId);
          assert.notStrictEqual(second, owner.traceId);
          assert.notStrictEqual(first, second);
        }),
      ).pipe(Effect.provide(Layer.mergeAll(layerAlwaysRunTest, TestClock.layer()))),
  );

  it.effect("rechecks a ready provider after one failed periodic check before publishing it", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const checkCalls = yield* Ref.make(0);
        const initialCheckDone = yield* Deferred.make<void>();
        const failedSnapshot: ServerProvider = {
          ...refreshedSnapshot,
          status: "error",
          auth: { status: "unknown" },
          message: "Codex app-server provider probe failed: workspace routing discovery timed out.",
        };
        const provider = yield* makeManagedServerProvider<TestSettings>({
          resolveMaintenance: () => Effect.succeed(maintenanceCapabilities),
          getSettings: Effect.succeed({ enabled: true }),
          streamSettings: Stream.empty,
          haveSettingsChanged: (previous, next) => previous.enabled !== next.enabled,
          initialSnapshot: () => Effect.succeed(initialSnapshot),
          checkProvider: Ref.updateAndGet(checkCalls, (count) => count + 1).pipe(
            Effect.tap((count) =>
              count === 1
                ? Deferred.succeed(initialCheckDone, undefined).pipe(Effect.ignore)
                : Effect.void,
            ),
            Effect.map((count) => (count === 2 ? failedSnapshot : refreshedSnapshot)),
          ),
          refreshInterval: "5 minutes",
        });
        yield* Deferred.await(initialCheckDone);
        const published = yield* Ref.make<ReadonlyArray<ServerProvider>>([]);
        yield* provider.streamChanges.pipe(
          Stream.runForEach((snapshot) => Ref.update(published, (all) => [...all, snapshot])),
          Effect.forkChild,
        );
        yield* Effect.yieldNow;

        yield* TestClock.adjust("5 minutes");
        yield* TestClock.adjust("1 minute");

        assert.strictEqual((yield* provider.getSnapshot).status, "ready");
        assert.deepStrictEqual(
          (yield* Ref.get(published)).filter((snapshot) => snapshot.status === "error"),
          [],
        );
      }),
    ).pipe(Effect.provide(Layer.mergeAll(layerAlwaysRunTest, TestClock.layer()))),
  );

  it.effect("samples usage history when a periodic usage check recovers a failed probe", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const recovered = {
          checkedAt: "2026-04-10T00:00:05.000Z",
          windows: [{ id: "five_hour", kind: "session", label: "Session", usedPercent: 10 }],
        } as const;
        const provider = yield* makeManagedServerProvider<TestSettings>({
          resolveMaintenance: () => Effect.succeed(maintenanceCapabilities),
          getSettings: Effect.succeed({ enabled: true }),
          streamSettings: Stream.empty,
          haveSettingsChanged: (previous, next) => previous.enabled !== next.enabled,
          refreshOnInterval: false,
          recoverUsageOnInterval: true,
          initialSnapshot: () => Effect.succeed(initialSnapshot),
          checkProvider: Effect.succeed({
            ...refreshedSnapshot,
            usageLimits: {
              checkedAt: "2026-04-10T00:00:01.000Z",
              windows: [],
              unavailable: { reason: "probeFailed", message: "Usage probe timed out." },
            },
          }),
          checkUsageLimits: Effect.succeed(recovered),
          refreshInterval: "1 second",
        });
        yield* Stream.take(provider.streamChanges, 1).pipe(Stream.runDrain);
        yield* TestClock.adjust("1 second");

        assert.deepStrictEqual((yield* provider.getSnapshot).usageLimits, {
          ...recovered,
          windows: [
            { ...recovered.windows[0], history: [{ at: recovered.checkedAt, usedPercent: 10 }] },
          ],
        });
      }),
    ).pipe(Effect.provide(Layer.mergeAll(layerAlwaysRunTest, TestClock.layer()))),
  );

  it.effect("reruns the provider check when streamed settings change", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const settingsRef = yield* Ref.make<TestSettings>({ enabled: true });
        const settingsChanges = yield* PubSub.unbounded<TestSettings>();
        const checkCalls = yield* Ref.make(0);
        const releaseInitialCheck = yield* Deferred.make<void>();
        const releaseSettingsCheck = yield* Deferred.make<void>();
        const provider = yield* makeManagedServerProvider<TestSettings>({
          resolveMaintenance: () => Effect.succeed(maintenanceCapabilities),
          getSettings: Ref.get(settingsRef),
          streamSettings: Stream.fromPubSub(settingsChanges),
          haveSettingsChanged: (previous, next) => previous.enabled !== next.enabled,
          initialSnapshot: () => Effect.succeed(initialSnapshot),
          checkProvider: Ref.updateAndGet(checkCalls, (count) => count + 1).pipe(
            Effect.flatMap((count) =>
              count === 1
                ? Deferred.await(releaseInitialCheck).pipe(Effect.as(refreshedSnapshot))
                : Deferred.await(releaseSettingsCheck).pipe(Effect.as(refreshedSnapshotSecond)),
            ),
          ),
          refreshInterval: "1 hour",
        });

        const updatesFiber = yield* Stream.take(provider.streamChanges, 2).pipe(
          Stream.runCollect,
          Effect.forkChild,
        );
        yield* Effect.yieldNow;

        yield* Deferred.succeed(releaseInitialCheck, undefined);
        yield* Ref.set(settingsRef, { enabled: false });
        yield* PubSub.publish(settingsChanges, { enabled: false });
        yield* Deferred.succeed(releaseSettingsCheck, undefined);

        const updates = Array.from(yield* Fiber.join(updatesFiber));
        const latest = yield* provider.getSnapshot;

        assert.deepStrictEqual(updates, [refreshedSnapshot, refreshedSnapshotSecond]);
        assert.deepStrictEqual(latest, refreshedSnapshotSecond);
        assert.strictEqual(yield* Ref.get(checkCalls), 2);
      }),
    ).pipe(Effect.provide(layerAlwaysRunTest)),
  );

  it.effect("keeps consuming settings changes after a provider check fails", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const settingsChanges = yield* PubSub.unbounded<TestSettings>();
        const checkCalls = yield* Ref.make(0);
        const releaseInitialCheck = yield* Deferred.make<void>();
        const thirdCheckStarted = yield* Deferred.make<void>();
        const releaseRecoveredCheck = yield* Deferred.make<void>();
        const provider = yield* makeManagedServerProvider<TestSettings>({
          resolveMaintenance: () => Effect.succeed(maintenanceCapabilities),
          getSettings: Effect.succeed({ enabled: true }),
          streamSettings: Stream.fromPubSub(settingsChanges),
          haveSettingsChanged: (previous, next) => previous.enabled !== next.enabled,
          initialSnapshot: () => Effect.succeed(initialSnapshot),
          checkProvider: Ref.updateAndGet(checkCalls, (count) => count + 1).pipe(
            Effect.flatMap((count) =>
              count === 1
                ? Deferred.await(releaseInitialCheck).pipe(Effect.as(refreshedSnapshot))
                : count === 2
                  ? Effect.fail(
                      new ServerSettingsError({
                        settingsPath: "/t3/userdata/settings.json",
                        operation: "read-file",
                      }),
                    )
                  : Deferred.succeed(thirdCheckStarted, undefined).pipe(
                      Effect.andThen(Deferred.await(releaseRecoveredCheck)),
                      Effect.as(refreshedSnapshotSecond),
                    ),
            ),
          ),
          refreshInterval: "1 hour",
        });

        const updatesFiber = yield* Stream.take(provider.streamChanges, 2).pipe(
          Stream.runCollect,
          Effect.forkChild,
        );
        yield* Effect.yieldNow;
        yield* Deferred.succeed(releaseInitialCheck, undefined);

        // The first change fails its provider check; the failed application never
        // advances the stored settings, so the same change still differs next time.
        yield* PubSub.publish(settingsChanges, { enabled: false });
        yield* Effect.yieldNow;
        assert.strictEqual(yield* Ref.get(checkCalls), 2);

        // The subscription must survive that failure and retry on the next change;
        // on main the dead consumer never starts the third check and this times out.
        yield* PubSub.publish(settingsChanges, { enabled: false });
        yield* Deferred.await(thirdCheckStarted);
        assert.strictEqual(yield* Ref.get(checkCalls), 3);
        yield* Deferred.succeed(releaseRecoveredCheck, undefined);

        const updates = Array.from(yield* Fiber.join(updatesFiber));
        assert.deepStrictEqual(updates, [refreshedSnapshot, refreshedSnapshotSecond]);
        assert.deepStrictEqual(yield* provider.getSnapshot, refreshedSnapshotSecond);
      }),
    ).pipe(Effect.provide(layerAlwaysRunTest)),
  );

  it.effect("streams supplemental snapshot updates after the base provider check completes", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const releaseEnrichment = yield* Deferred.make<void>();
        const releaseCheck = yield* Deferred.make<void>();
        const provider = yield* makeManagedServerProvider<TestSettings>({
          resolveMaintenance: () => Effect.succeed(maintenanceCapabilities),
          getSettings: Effect.succeed({ enabled: true }),
          streamSettings: Stream.empty,
          haveSettingsChanged: (previous, next) => previous.enabled !== next.enabled,
          initialSnapshot: () => Effect.succeed(initialSnapshot),
          checkProvider: Deferred.await(releaseCheck).pipe(Effect.as(refreshedSnapshot)),
          enrichSnapshot: ({ publishSnapshot }) =>
            Deferred.await(releaseEnrichment).pipe(
              Effect.flatMap(() => publishSnapshot(enrichedSnapshot)),
            ),
          refreshInterval: "1 hour",
        });

        const updatesFiber = yield* Stream.take(provider.streamChanges, 2).pipe(
          Stream.runCollect,
          Effect.forkChild,
        );
        yield* Effect.yieldNow;

        yield* Deferred.succeed(releaseCheck, undefined);

        yield* Deferred.succeed(releaseEnrichment, undefined);

        const updates = Array.from(yield* Fiber.join(updatesFiber));
        const latest = yield* provider.getSnapshot;

        assert.deepStrictEqual(updates, [refreshedSnapshot, enrichedSnapshot]);
        assert.deepStrictEqual(latest, enrichedSnapshot);
      }),
    ).pipe(Effect.provide(layerAlwaysRunTest)),
  );

  it.effect("keeps a known update through a recheck of the same installed version", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const advisory = (currentVersion: string, latestVersion: string | null) => ({
          status: latestVersion === null ? ("unknown" as const) : ("behind_latest" as const),
          currentVersion,
          latestVersion,
          updateCommand: maintenanceCapabilities.update.command,
          canUpdate: true,
          checkedAt: null,
          message: null,
        });
        const installedVersion = yield* Ref.make("1.0.0");
        const enrichments =
          yield* Queue.unbounded<(snapshot: ServerProvider) => Effect.Effect<void>>();
        const provider = yield* makeManagedServerProvider<TestSettings>({
          resolveMaintenance: () => Effect.succeed(maintenanceCapabilities),
          getSettings: Effect.succeed({ enabled: true }),
          streamSettings: Stream.empty,
          haveSettingsChanged: (previous, next) => previous.enabled !== next.enabled,
          initialSnapshot: () => Effect.succeed(initialSnapshot),
          // Like a real probe, this reports the installed version but not the latest one.
          checkProvider: Ref.get(installedVersion).pipe(
            Effect.map((version) => ({
              ...refreshedSnapshot,
              version,
              versionAdvisory: advisory(version, null),
            })),
          ),
          enrichSnapshot: ({ publishSnapshot }) => Queue.offer(enrichments, publishSnapshot),
          refreshInterval: "1 hour",
        });
        const publishFirstEnrichment = yield* Queue.take(enrichments);
        yield* publishFirstEnrichment({
          ...refreshedSnapshot,
          version: "1.0.0",
          versionAdvisory: advisory("1.0.0", "2.0.0"),
        });

        const rechecked = yield* provider.refresh;
        assert.deepStrictEqual(rechecked.versionAdvisory, advisory("1.0.0", "2.0.0"));

        yield* Ref.set(installedVersion, "2.0.0");
        const updated = yield* provider.refresh;
        assert.deepStrictEqual(updated.versionAdvisory, advisory("2.0.0", null));
      }),
    ).pipe(Effect.provide(layerAlwaysRunTest)),
  );

  it.effect("ignores stale enrichment callbacks after a newer refresh advances generation", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const publishCallbacks: Array<(snapshot: ServerProvider) => Effect.Effect<void>> = [];
        const refreshCount = yield* Ref.make(0);
        const firstCallbackReady = yield* Deferred.make<void>();
        const secondCallbackReady = yield* Deferred.make<void>();
        const allowFirstRefresh = yield* Deferred.make<void>();
        const provider = yield* makeManagedServerProvider<TestSettings>({
          resolveMaintenance: () => Effect.succeed(maintenanceCapabilities),
          getSettings: Effect.succeed({ enabled: true }),
          streamSettings: Stream.empty,
          haveSettingsChanged: (previous, next) => previous.enabled !== next.enabled,
          initialSnapshot: () => Effect.succeed(initialSnapshot),
          checkProvider: Ref.updateAndGet(refreshCount, (count) => count + 1).pipe(
            Effect.flatMap((count) =>
              count === 1
                ? Deferred.await(allowFirstRefresh).pipe(Effect.as(refreshedSnapshot))
                : Effect.succeed(refreshedSnapshotSecond),
            ),
          ),
          enrichSnapshot: ({ publishSnapshot }) =>
            Effect.gen(function* () {
              publishCallbacks.push(publishSnapshot);
              if (publishCallbacks.length === 1) {
                yield* Deferred.succeed(firstCallbackReady, undefined).pipe(Effect.ignore);
              } else if (publishCallbacks.length === 2) {
                yield* Deferred.succeed(secondCallbackReady, undefined).pipe(Effect.ignore);
              }
            }),
          refreshInterval: "1 hour",
        });

        const updatesFiber = yield* Stream.take(provider.streamChanges, 3).pipe(
          Stream.runCollect,
          Effect.forkChild,
        );
        yield* Effect.yieldNow;

        yield* Deferred.succeed(allowFirstRefresh, undefined);
        yield* Deferred.await(firstCallbackReady);

        yield* provider.refresh;
        yield* Deferred.await(secondCallbackReady);

        yield* publishCallbacks[0]!(enrichedSnapshot);
        yield* publishCallbacks[1]!(enrichedSnapshotSecond);

        const updates = Array.from(yield* Fiber.join(updatesFiber));
        const latest = yield* provider.getSnapshot;

        assert.deepStrictEqual(updates, [
          refreshedSnapshot,
          refreshedSnapshotSecond,
          enrichedSnapshotSecond,
        ]);
        assert.deepStrictEqual(latest, enrichedSnapshotSecond);
      }),
    ).pipe(Effect.provide(layerAlwaysRunTest)),
  );

  it.effect("applies runtime usage updates onto the published snapshot", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const provider = yield* makeManagedServerProvider<TestSettings>({
          resolveMaintenance: () => Effect.succeed(maintenanceCapabilities),
          getSettings: Effect.succeed({ enabled: true }),
          streamSettings: Stream.empty,
          haveSettingsChanged: (previous, next) => previous.enabled !== next.enabled,
          initialSnapshot: () => Effect.succeed(initialSnapshot),
          checkProvider: Effect.succeed({
            ...refreshedSnapshot,
            usageLimits: {
              checkedAt: "2026-04-10T00:00:01.000Z",
              windows: [
                { id: "five_hour", kind: "session", label: "Session", usedPercent: 10 },
                {
                  id: "seven_day",
                  kind: "weekly",
                  label: "Weekly",
                  usedPercent: 20,
                  resetsAt: "2026-04-17T00:00:00.000Z",
                },
              ],
            },
          } satisfies ServerProvider),
          refreshInterval: "1 hour",
        });
        yield* Stream.take(provider.streamChanges, 1).pipe(Stream.runDrain);

        const updatesFiber = yield* Stream.take(provider.streamChanges, 1).pipe(
          Stream.runCollect,
          Effect.forkChild,
        );
        yield* Effect.yieldNow;

        yield* provider.applyUsageLimits({
          checkedAt: "2026-04-10T00:05:00.000Z",
          windows: [{ id: "seven_day", kind: "weekly", label: "Weekly", usedPercent: 25 }],
          authLabel: "tier-1",
        });
        yield* provider.applyUsageLimits({
          checkedAt: "2026-04-10T00:06:00.000Z",
          windows: [],
          authLabel: "tier-2",
        });

        const [update] = Array.from(yield* Fiber.join(updatesFiber));
        assert.strictEqual(update?.auth.label, "tier-1");
        assert.deepStrictEqual(update?.usageLimits, {
          checkedAt: "2026-04-10T00:05:00.000Z",
          windows: [
            {
              id: "five_hour",
              kind: "session",
              label: "Session",
              usedPercent: 10,
              history: [{ at: "2026-04-10T00:00:01.000Z", usedPercent: 10 }],
            },
            {
              id: "seven_day",
              kind: "weekly",
              label: "Weekly",
              usedPercent: 25,
              resetsAt: "2026-04-17T00:00:00.000Z",
            },
          ],
        });
        assert.deepStrictEqual(yield* provider.getSnapshot, update);
      }),
    ).pipe(Effect.provide(layerAlwaysRunTest)),
  );

  it.effect(
    "refreshUsage uses checkUsageLimits directly without probing provider or maintenance",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const providerChecks = yield* Ref.make(0);
          const usageChecks = yield* Ref.make(0);
          const updatedLimits = {
            checkedAt: "2026-04-10T00:05:00.000Z",
            windows: [{ id: "five_hour", kind: "session", label: "Session", usedPercent: 42 }],
          } as const;
          const switchedFailure = {
            checkedAt: "2026-04-10T00:06:00.000Z",
            windows: [],
            unavailable: { reason: "probeFailed" as const },
          };
          const probeResults = yield* Ref.make<
            ReadonlyArray<{
              readonly usageLimits: ServerProvider["usageLimits"];
              readonly auth: { readonly email: string; readonly label?: string };
            }>
          >([
            { usageLimits: updatedLimits, auth: { email: "a@example.com", label: "Pro" } },
            { usageLimits: switchedFailure, auth: { email: "b@example.com" } },
          ]);
          const staleEnrichment = yield* Deferred.make<() => Effect.Effect<void>>();
          const provider = yield* makeManagedServerProvider<TestSettings>({
            resolveMaintenance: () => Effect.die("usage refresh must not resolve maintenance"),
            getSettings: Effect.succeed({ enabled: true }),
            streamSettings: Stream.empty,
            haveSettingsChanged: () => false,
            initialSnapshot: () => Effect.succeed(initialSnapshot),
            checkProvider: Ref.update(providerChecks, (count) => count + 1).pipe(
              Effect.as({
                ...refreshedSnapshot,
                auth: { status: "authenticated", email: "a@example.com", label: "Plus" },
                usageLimits: {
                  checkedAt: "2026-04-10T00:00:01.000Z",
                  windows: [],
                  unavailable: { reason: "unsupported" },
                },
              }),
            ),
            checkUsageLimits: Ref.update(usageChecks, (count) => count + 1).pipe(
              Effect.andThen(Ref.modify(probeResults, ([head, ...rest]) => [head, rest] as const)),
            ),
            enrichSnapshot: ({ snapshot, publishSnapshot }) =>
              Deferred.succeed(staleEnrichment, () => publishSnapshot(snapshot)),
            refreshOnInterval: false,
          });
          yield* Stream.take(provider.streamChanges, 1).pipe(Stream.runDrain);
          yield* provider.refreshUsage!();
          assert.strictEqual(yield* Ref.get(providerChecks), 1);
          assert.strictEqual(yield* Ref.get(usageChecks), 1);
          const sameAccount = yield* provider.getSnapshot;
          assert.deepStrictEqual(sameAccount.usageLimits, {
            ...updatedLimits,
            windows: [
              {
                ...updatedLimits.windows[0],
                history: [{ at: updatedLimits.checkedAt, usedPercent: 42 }],
              },
            ],
          });
          assert.strictEqual(sameAccount.auth.label, "Pro");
          yield* provider.refreshUsage!();
          const switched = yield* provider.getSnapshot;
          assert.strictEqual(switched.auth.email, "b@example.com");
          assert.deepStrictEqual(switched.usageLimits, switchedFailure);
          yield* (yield* Deferred.await(staleEnrichment))();
          assert.strictEqual((yield* provider.getSnapshot).auth.email, "b@example.com");
        }),
      ).pipe(Effect.provide(layerAlwaysRunTest)),
  );

  it.effect(
    "awaits one-shot enrichment on explicit refresh without publishing an un-enriched snapshot",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const enrichCalls = yield* Ref.make(0);
          const secondEnrichStarted = yield* Deferred.make<void>();
          const releaseSecondEnrich = yield* Deferred.make<void>();
          const behindAdvisory = {
            status: "behind_latest",
            currentVersion: "1.0.0",
            latestVersion: "2.0.0",
            updateCommand: "npm install -g @openai/codex@latest",
            canUpdate: true,
            canInstallVersion: true,
            checkedAt: "2026-04-10T00:00:02.000Z",
            message: "Install the update now or review provider settings.",
          } as const;
          const provider = yield* makeManagedServerProvider<TestSettings>({
            resolveMaintenance: () => Effect.succeed(maintenanceCapabilities),
            getSettings: Effect.succeed({ enabled: true }),
            streamSettings: Stream.empty,
            haveSettingsChanged: (previous, next) => previous.enabled !== next.enabled,
            initialSnapshot: () => Effect.succeed(initialSnapshot),
            checkProvider: Effect.succeed({ ...refreshedSnapshot, version: "1.0.0" }),
            refreshOnInterval: false,
            awaitEnrichmentOnRefresh: true,
            enrichSnapshot: ({ snapshot, publishSnapshot }) =>
              Effect.gen(function* () {
                const call = yield* Ref.updateAndGet(enrichCalls, (n) => n + 1);
                if (call === 1) {
                  yield* publishSnapshot({
                    ...snapshot,
                    versionAdvisory: {
                      ...behindAdvisory,
                      status: "current",
                      latestVersion: "1.0.0",
                      message: null,
                    },
                  });
                  return;
                }
                yield* Deferred.succeed(secondEnrichStarted, undefined);
                yield* Deferred.await(releaseSecondEnrich);
                yield* publishSnapshot({ ...snapshot, versionAdvisory: behindAdvisory });
              }),
          });
          yield* provider.streamChanges.pipe(
            Stream.filter((snapshot) => snapshot.versionAdvisory?.status === "current"),
            Stream.take(1),
            Stream.runDrain,
          );

          const published = yield* Ref.make<ReadonlyArray<ServerProvider>>([]);
          const behindPublished = yield* Deferred.make<void>();
          yield* provider.streamChanges.pipe(
            Stream.runForEach((snapshot) =>
              Ref.update(published, (all) => [...all, snapshot]).pipe(
                Effect.andThen(
                  snapshot.versionAdvisory?.status === "behind_latest"
                    ? Deferred.succeed(behindPublished, undefined).pipe(Effect.asVoid)
                    : Effect.void,
                ),
              ),
            ),
            Effect.forkChild,
          );
          yield* Effect.yieldNow;

          const refresh = yield* provider.refresh.pipe(Effect.forkChild);
          yield* Deferred.await(secondEnrichStarted);
          assert.isUndefined(refresh.pollUnsafe());
          assert.deepStrictEqual(yield* Ref.get(published), []);

          yield* Deferred.succeed(releaseSecondEnrich, undefined);
          const refreshed = yield* Fiber.join(refresh);
          assert.deepStrictEqual(refreshed.versionAdvisory, behindAdvisory);
          yield* Deferred.await(behindPublished);
          assert.deepStrictEqual(
            (yield* Ref.get(published)).map((snapshot) => snapshot.versionAdvisory),
            [behindAdvisory],
          );
        }),
      ).pipe(Effect.provide(layerAlwaysRunTest)),
  );

  it.effect(
    "completes an overlapping explicit refresh when a newer refresh supersedes its enrichment",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const probeCalls = yield* Ref.make(0);
          const initialEnrichDone = yield* Deferred.make<void>();
          const firstEnrichStarted = yield* Deferred.make<void>();
          const provider = yield* makeManagedServerProvider<TestSettings>({
            resolveMaintenance: () => Effect.succeed(maintenanceCapabilities),
            getSettings: Effect.succeed({ enabled: true }),
            streamSettings: Stream.empty,
            haveSettingsChanged: (previous, next) => previous.enabled !== next.enabled,
            initialSnapshot: () => Effect.succeed(initialSnapshot),
            checkProvider: Ref.updateAndGet(probeCalls, (n) => n + 1).pipe(
              Effect.map((call) => ({
                ...refreshedSnapshot,
                version: `1.0.${call}`,
              })),
            ),
            refreshOnInterval: false,
            awaitEnrichmentOnRefresh: true,
            enrichSnapshot: ({ snapshot, publishSnapshot }) => {
              if (snapshot.version === "1.0.2") {
                return Deferred.succeed(firstEnrichStarted, undefined).pipe(
                  Effect.andThen(Effect.never),
                );
              }
              if (snapshot.version === "1.0.4") {
                return Effect.never;
              }
              return publishSnapshot({
                ...snapshot,
                versionAdvisory: {
                  status: "behind_latest",
                  currentVersion: snapshot.version,
                  latestVersion: "2.0.0",
                  updateCommand: "npm install -g @openai/codex@latest",
                  canUpdate: true,
                  canInstallVersion: true,
                  checkedAt: "2026-04-10T00:00:02.000Z",
                  message: "Update available.",
                },
              }).pipe(Effect.andThen(Deferred.succeed(initialEnrichDone, undefined)));
            },
          });
          yield* Deferred.await(initialEnrichDone);

          // Case 1: first enrichment is actively running when the second refresh supersedes it.
          const first = yield* Effect.forkChild(provider.refresh, { startImmediately: true });
          yield* Deferred.await(firstEnrichStarted);
          assert.isUndefined(first.pollUnsafe());
          const secondSnapshot = yield* provider.refresh;
          const firstSnapshot = yield* Fiber.join(first);
          assert.strictEqual(firstSnapshot.version, "1.0.3");
          assert.strictEqual(secondSnapshot.version, "1.0.3");
          assert.strictEqual(firstSnapshot.versionAdvisory?.currentVersion, "1.0.3");
          assert.strictEqual(secondSnapshot.versionAdvisory?.currentVersion, "1.0.3");

          // Case 2: back-to-back refreshes where the newer one can interrupt the earlier
          // enrichment fiber before its `onExit` handler runs; 1.0.4 never finishes on its own.
          const third = yield* Effect.forkChild(provider.refresh, { startImmediately: true });
          const fourth = yield* Effect.forkChild(provider.refresh, { startImmediately: true });
          const [thirdSnapshot, fourthSnapshot] = yield* Effect.all([
            Fiber.join(third),
            Fiber.join(fourth),
          ]);
          assert.strictEqual(thirdSnapshot.version, "1.0.5");
          assert.strictEqual(fourthSnapshot.version, "1.0.5");
          assert.strictEqual(thirdSnapshot.versionAdvisory?.currentVersion, "1.0.5");
        }),
      ).pipe(Effect.provide(Layer.mergeAll(layerAlwaysRunTest, TestClock.layer()))),
  );

  it.effect(
    "publishes the probed snapshot when one-shot enrichment skips publishing or times out, without letting an older refresh flush a newer one",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const modeRef = yield* Ref.make<"noop" | "hang" | "gated" | "final-hang">("noop");
          const hungEnrichStarted = yield* Deferred.make<void>();
          const finalHangStarted = yield* Deferred.make<void>();
          const gatedEnrichStarted = yield* Deferred.make<void>();
          const releaseGatedEnrich = yield* Deferred.make<void>();
          const behindAdvisory = {
            status: "behind_latest",
            currentVersion: "1.0.0",
            latestVersion: "2.0.0",
            updateCommand: "npm install -g @openai/codex@latest",
            canUpdate: true,
            canInstallVersion: true,
            checkedAt: "2026-04-10T00:00:02.000Z",
            message: "Update available.",
          } as const;
          const provider = yield* makeManagedServerProvider<TestSettings>({
            resolveMaintenance: () => Effect.succeed(maintenanceCapabilities),
            getSettings: Effect.succeed({ enabled: true }),
            streamSettings: Stream.empty,
            haveSettingsChanged: (previous, next) => previous.enabled !== next.enabled,
            initialSnapshot: () => Effect.succeed(initialSnapshot),
            checkProvider: Effect.succeed({ ...refreshedSnapshot, version: "1.0.0" }),
            refreshOnInterval: false,
            awaitEnrichmentOnRefresh: true,
            enrichSnapshot: ({ snapshot, publishSnapshot }) =>
              Effect.gen(function* () {
                const mode = yield* Ref.get(modeRef);
                if (mode === "noop") {
                  return;
                }
                if (mode === "hang") {
                  yield* Deferred.succeed(hungEnrichStarted, undefined);
                  return yield* Effect.never;
                }
                if (mode === "final-hang") {
                  yield* Deferred.succeed(finalHangStarted, undefined);
                  return yield* Effect.never;
                }
                yield* Deferred.succeed(gatedEnrichStarted, undefined);
                yield* Deferred.await(releaseGatedEnrich);
                yield* publishSnapshot({ ...snapshot, versionAdvisory: behindAdvisory });
              }),
          });
          yield* provider.streamChanges.pipe(Stream.take(1), Stream.runDrain);

          const baseSnapshot = { ...refreshedSnapshot, version: "1.0.0" };

          // Enrichment exits without publishing -> pending snapshot is published on exit.
          const noopPublished = yield* provider.streamChanges.pipe(
            Stream.take(1),
            Stream.runCollect,
            Effect.forkChild,
          );
          yield* Effect.yieldNow;
          assert.deepStrictEqual(yield* provider.refresh, baseSnapshot);
          assert.deepStrictEqual(Array.from(yield* Fiber.join(noopPublished)), [baseSnapshot]);

          // Refresh A hangs for 24s, then Refresh B replaces it; advancing past A's original 25s
          // mark must not flush B's pending probe before B finishes.
          yield* Ref.set(modeRef, "hang");
          const publishedDuringReplacement = yield* Ref.make<ReadonlyArray<ServerProvider>>([]);
          const replacementPublished = yield* Deferred.make<void>();
          yield* provider.streamChanges.pipe(
            Stream.runForEach((snapshot) =>
              Ref.update(publishedDuringReplacement, (all) => [...all, snapshot]).pipe(
                Effect.andThen(
                  snapshot.versionAdvisory?.status === "behind_latest"
                    ? Deferred.succeed(replacementPublished, undefined).pipe(Effect.asVoid)
                    : Effect.void,
                ),
              ),
            ),
            Effect.forkChild,
          );
          yield* Effect.yieldNow;

          const refreshA = yield* provider.refresh.pipe(Effect.forkChild);
          yield* Deferred.await(hungEnrichStarted);
          yield* TestClock.adjust("24 seconds");
          assert.isUndefined(refreshA.pollUnsafe());

          yield* Ref.set(modeRef, "gated");
          const refreshB = yield* provider.refresh.pipe(Effect.forkChild);
          yield* Deferred.await(gatedEnrichStarted);

          // 2s later (t = 26s, past A's original 25s deadline), B still has its own 25s window.
          yield* TestClock.adjust("2 seconds");
          assert.isUndefined(refreshA.pollUnsafe());
          assert.isUndefined(refreshB.pollUnsafe());
          assert.deepStrictEqual(yield* Ref.get(publishedDuringReplacement), []);

          yield* Deferred.succeed(releaseGatedEnrich, undefined);
          const [snapshotA, snapshotB] = yield* Effect.all([
            Fiber.join(refreshA),
            Fiber.join(refreshB),
          ]);
          yield* Deferred.await(replacementPublished);
          assert.deepStrictEqual(snapshotA.versionAdvisory, behindAdvisory);
          assert.deepStrictEqual(snapshotB.versionAdvisory, behindAdvisory);
          assert.deepStrictEqual(
            (yield* Ref.get(publishedDuringReplacement)).map((s) => s.versionAdvisory),
            [behindAdvisory],
          );

          // When the active enrichment itself hangs for the full 25s, refresh times out and publishes.
          yield* Ref.set(modeRef, "final-hang");
          const timeoutPublished = yield* provider.streamChanges.pipe(
            Stream.take(1),
            Stream.runCollect,
            Effect.forkChild,
          );
          yield* Effect.yieldNow;
          const hungRefresh = yield* provider.refresh.pipe(Effect.forkChild);
          yield* Deferred.await(finalHangStarted);
          yield* TestClock.adjust("24 seconds");
          assert.isUndefined(hungRefresh.pollUnsafe());
          yield* TestClock.adjust("1 second");
          assert.deepStrictEqual(yield* Fiber.join(hungRefresh), {
            ...baseSnapshot,
            versionAdvisory: behindAdvisory,
          });
          assert.deepStrictEqual(Array.from(yield* Fiber.join(timeoutPublished)), [
            { ...baseSnapshot, versionAdvisory: behindAdvisory },
          ]);
        }),
      ).pipe(Effect.provide(Layer.mergeAll(layerAlwaysRunTest, TestClock.layer()))),
  );

  it.effect(
    "does not block explicit refresh by default and supports signalEnriched for long-lived streams",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const streamOnly = yield* makeManagedServerProvider<TestSettings>({
            resolveMaintenance: () => Effect.succeed(maintenanceCapabilities),
            getSettings: Effect.succeed({ enabled: true }),
            streamSettings: Stream.empty,
            haveSettingsChanged: (previous, next) => previous.enabled !== next.enabled,
            initialSnapshot: () => Effect.succeed(initialSnapshot),
            checkProvider: Effect.succeed(refreshedSnapshot),
            refreshOnInterval: false,
            enrichSnapshot: () => Effect.never,
          });
          yield* streamOnly.streamChanges.pipe(Stream.take(1), Stream.runDrain);
          assert.deepStrictEqual(yield* streamOnly.refresh, refreshedSnapshot);

          const behindAdvisory = {
            status: "behind_latest",
            currentVersion: "1.0.0",
            latestVersion: "2.0.0",
            updateCommand: "npm install -g @openai/codex@latest",
            canUpdate: true,
            canInstallVersion: true,
            checkedAt: "2026-04-10T00:00:02.000Z",
            message: "Update available.",
          } as const;
          const hybrid = yield* makeManagedServerProvider<TestSettings>({
            resolveMaintenance: () => Effect.succeed(maintenanceCapabilities),
            getSettings: Effect.succeed({ enabled: true }),
            streamSettings: Stream.empty,
            haveSettingsChanged: (previous, next) => previous.enabled !== next.enabled,
            initialSnapshot: () => Effect.succeed(initialSnapshot),
            checkProvider: Effect.succeed({ ...refreshedSnapshot, version: "1.0.0" }),
            refreshOnInterval: false,
            awaitEnrichmentOnRefresh: true,
            enrichSnapshot: ({ snapshot, publishSnapshot, signalEnriched }) =>
              Effect.all(
                [
                  publishSnapshot({ ...snapshot, versionAdvisory: behindAdvisory }).pipe(
                    Effect.andThen(signalEnriched),
                  ),
                  Effect.never,
                ],
                { concurrency: "unbounded", discard: true },
              ),
          });
          yield* hybrid.streamChanges.pipe(
            Stream.filter((snapshot) => snapshot.versionAdvisory?.status === "behind_latest"),
            Stream.take(1),
            Stream.runDrain,
          );
          const refreshed = yield* hybrid.refresh;
          assert.deepStrictEqual(refreshed.versionAdvisory, behindAdvisory);
        }),
      ).pipe(Effect.provide(layerAlwaysRunTest)),
  );

  it.effect("a complete reading that matches the probe still drops the probe's plan label", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const usageLimits = {
          checkedAt: "2026-04-10T00:00:04.000Z",
          windows: [{ id: "session", kind: "session", label: "Session", usedPercent: 70 }],
        } as const;
        const provider = yield* makeManagedServerProvider<TestSettings>({
          resolveMaintenance: () => Effect.succeed(maintenanceCapabilities),
          getSettings: Effect.succeed({ enabled: true }),
          streamSettings: Stream.empty,
          haveSettingsChanged: (previous, next) => previous.enabled !== next.enabled,
          initialSnapshot: () => Effect.succeed(initialSnapshot),
          checkProvider: Effect.succeed({
            ...refreshedSnapshot,
            auth: { ...refreshedSnapshot.auth, label: "Pro" },
            usageLimits,
          }),
          refreshOnInterval: false,
        });
        yield* Stream.take(provider.streamChanges, 1).pipe(Stream.runDrain);
        assert.strictEqual((yield* provider.getSnapshot).auth.label, "Pro");

        yield* provider.applyUsageLimits({ ...usageLimits, complete: true });
        assert.strictEqual((yield* provider.refresh).auth.label, undefined);
      }),
    ).pipe(Effect.provide(layerAlwaysRunTest)),
  );

  describe("session usage history", () => {
    const T0 = "2026-10-11T10:00:00.000Z";
    const R1 = "2026-10-11T15:00:00.000Z";
    const R2 = "2026-10-11T20:00:00.000Z";
    const W = "2026-10-17T00:00:00.000Z";
    const plus = (seconds: number) =>
      DateTime.formatIso(DateTime.makeUnsafe(Date.parse(T0) + seconds * 1000));

    interface ProbeOptions {
      readonly at?: string;
      readonly resets?: string;
      readonly workspaceId?: string;
      readonly email?: string;
      readonly fingerprint?: string;
      readonly failed?: boolean;
      readonly unsupported?: boolean;
    }

    const probe = (percent: number, options: ProbeOptions = {}): ServerProvider => {
      const checkedAt = options.at ?? T0;
      const usageLimits: NonNullable<ServerProvider["usageLimits"]> =
        options.unsupported || options.failed
          ? {
              checkedAt,
              windows: [],
              unavailable: { reason: options.unsupported ? "unsupported" : "probeFailed" },
            }
          : {
              checkedAt,
              windows: [
                {
                  id: "five_hour",
                  kind: "session",
                  label: "Session",
                  usedPercent: percent,
                  resetsAt: options.resets ?? R1,
                },
                { id: "seven_day", kind: "weekly", label: "Weekly", usedPercent: 20, resetsAt: W },
              ],
              ...(options.fingerprint ? { credentialFingerprint: options.fingerprint } : {}),
            };
      return {
        ...refreshedSnapshot,
        auth: {
          status: "authenticated",
          ...(options.workspaceId ? { workspaceId: options.workspaceId } : {}),
          ...(options.email ? { email: options.email } : {}),
        },
        usageLimits,
      };
    };

    const fiveHour = (usedPercent: number, resetsAt?: string) =>
      ({
        id: "five_hour",
        kind: "session",
        label: "Session",
        usedPercent,
        ...(resetsAt ? { resetsAt } : {}),
      }) as const;

    const sessionHistory = (snapshot: ServerProvider) =>
      snapshot.usageLimits?.windows.find((window) => window.id === "five_hour")?.history;

    /** Drives probes through `next` and records every publish. */
    const makeUsageProvider = (
      initial: ServerProvider,
      enrichSnapshot?: Parameters<
        typeof makeManagedServerProvider<TestSettings>
      >[0]["enrichSnapshot"],
    ) =>
      Effect.gen(function* () {
        const next = yield* Ref.make(initial);
        const provider = yield* makeManagedServerProvider<TestSettings>({
          resolveMaintenance: () => Effect.succeed(maintenanceCapabilities),
          getSettings: Effect.succeed({ enabled: true }),
          streamSettings: Stream.empty,
          haveSettingsChanged: (previous, current) => previous.enabled !== current.enabled,
          initialSnapshot: () => Effect.succeed(initialSnapshot),
          checkProvider: Ref.get(next),
          ...(enrichSnapshot ? { enrichSnapshot } : {}),
          refreshInterval: "1 hour",
        });
        yield* Stream.take(provider.streamChanges, 1).pipe(Stream.runDrain);
        const published = yield* Ref.make<ReadonlyArray<ServerProvider>>([]);
        yield* Stream.runForEach(provider.streamChanges, (snapshot) =>
          Ref.update(published, (list) => [...list, snapshot]),
        ).pipe(Effect.forkScoped);
        yield* Effect.yieldNow;
        const publishCount = Effect.yieldNow.pipe(
          Effect.andThen(Ref.get(published)),
          Effect.map((list) => list.length),
        );
        return { provider, next, publishCount };
      });

    it.effect("records, coalesces and prunes samples across runtime updates", () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { provider, publishCount } = yield* makeUsageProvider(probe(10));

          const initial = yield* provider.getSnapshot;
          assert.deepStrictEqual(initial.usageLimits?.windows, [
            { ...fiveHour(10, R1), history: [{ at: T0, usedPercent: 10 }] },
            { id: "seven_day", kind: "weekly", label: "Weekly", usedPercent: 20, resetsAt: W },
          ]);

          yield* provider.applyUsageLimits({ checkedAt: plus(30), windows: [fiveHour(12)] });
          const afterChange = yield* provider.getSnapshot;
          assert.strictEqual(yield* publishCount, 1);
          assert.deepStrictEqual(sessionHistory(afterChange), [
            { at: T0, usedPercent: 10 },
            { at: plus(30), usedPercent: 12 },
          ]);
          assert.strictEqual(afterChange.usageLimits?.windows[0]?.usedPercent, 12);

          // Codex-style repeat inside the heartbeat window publishes nothing.
          yield* provider.applyUsageLimits({ checkedAt: plus(60), windows: [fiveHour(12)] });
          assert.strictEqual(yield* provider.getSnapshot, afterChange);
          assert.strictEqual(yield* publishCount, 1);

          // The same value 65 s after the last sample is a heartbeat sample.
          yield* provider.applyUsageLimits({ checkedAt: plus(95), windows: [fiveHour(12)] });
          const afterHeartbeat = yield* provider.getSnapshot;
          assert.strictEqual(yield* publishCount, 2);
          assert.deepStrictEqual(sessionHistory(afterHeartbeat)?.at(-1), {
            at: plus(95),
            usedPercent: 12,
          });
          assert.strictEqual(afterHeartbeat.usageLimits?.windows[0]?.usedPercent, 12);

          // An update for another window leaves the session list alone.
          yield* provider.applyUsageLimits({
            checkedAt: plus(100),
            windows: [{ id: "seven_day", kind: "weekly", label: "Weekly", usedPercent: 25 }],
          });
          const afterWeekly = yield* provider.getSnapshot;
          assert.strictEqual(yield* publishCount, 3);
          assert.strictEqual(sessionHistory(afterWeekly), sessionHistory(afterHeartbeat));
          assert.strictEqual(afterWeekly.usageLimits?.windows[1]?.history, undefined);

          // A new reset starts a new list.
          yield* provider.applyUsageLimits({ checkedAt: plus(110), windows: [fiveHour(15, R2)] });
          assert.deepStrictEqual(sessionHistory(yield* provider.getSnapshot), [
            { at: plus(110), usedPercent: 15 },
          ]);

          // An update without a reset keeps the stored one, so the list continues.
          yield* provider.applyUsageLimits({ checkedAt: plus(120), windows: [fiveHour(16)] });
          assert.deepStrictEqual(sessionHistory(yield* provider.getSnapshot), [
            { at: plus(110), usedPercent: 15 },
            { at: plus(120), usedPercent: 16 },
          ]);
        }),
      ).pipe(Effect.provide(layerAlwaysRunTest)),
    );

    it.effect("never lets a lagging probe pull the published session reading down", () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { provider, next } = yield* makeUsageProvider(probe(23));
          yield* provider.applyUsageLimits({ checkedAt: plus(30), windows: [fiveHour(24, R1)] });

          // The probe reads 23 after an event already said 24.
          yield* Ref.set(next, probe(23, { at: plus(90) }));
          const probed = yield* provider.refresh;
          assert.strictEqual(probed.usageLimits?.windows[0]?.usedPercent, 24);
          assert.deepStrictEqual(sessionHistory(probed), [
            { at: T0, usedPercent: 23 },
            { at: plus(30), usedPercent: 24 },
            { at: plus(90), usedPercent: 24 },
          ]);

          yield* provider.applyUsageLimits({ checkedAt: plus(100), windows: [fiveHour(25, R1)] });
          const raised = yield* provider.getSnapshot;
          assert.strictEqual(raised.usageLimits?.windows[0]?.usedPercent, 25);
          assert.deepStrictEqual(sessionHistory(raised)?.at(-1), {
            at: plus(100),
            usedPercent: 25,
          });
        }),
      ).pipe(Effect.provide(layerAlwaysRunTest)),
    );

    it.effect("publishes nothing for runtime events that lag a higher probe", () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { provider, publishCount } = yield* makeUsageProvider(probe(24));
          const initial = yield* provider.getSnapshot;

          for (const seconds of [1, 2, 3]) {
            yield* provider.applyUsageLimits({
              checkedAt: plus(seconds),
              windows: [fiveHour(23, R1)],
            });
          }
          assert.strictEqual(yield* publishCount, 0);
          assert.strictEqual(yield* provider.getSnapshot, initial);

          // Another thread's stale reading lags by more than rounding; still nothing.
          yield* provider.applyUsageLimits({ checkedAt: plus(4), windows: [fiveHour(20, R1)] });
          assert.strictEqual(yield* publishCount, 0);
          assert.strictEqual(yield* provider.getSnapshot, initial);
        }),
      ).pipe(Effect.provide(layerAlwaysRunTest)),
    );

    it.effect("publishes a probe's real drop and ratchets later events from it", () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { provider, next } = yield* makeUsageProvider(probe(24));

          // A rolling window aging out (OpenCode Go) shows up on a probe.
          yield* Ref.set(next, probe(20, { at: plus(90) }));
          const dropped = yield* provider.refresh;
          assert.strictEqual(dropped.usageLimits?.windows[0]?.usedPercent, 20);
          assert.deepStrictEqual(sessionHistory(dropped)?.at(-1), {
            at: plus(90),
            usedPercent: 20,
          });

          yield* provider.applyUsageLimits({ checkedAt: plus(100), windows: [fiveHour(18, R1)] });
          assert.strictEqual(
            (yield* provider.getSnapshot).usageLimits?.windows[0]?.usedPercent,
            20,
          );
        }),
      ).pipe(Effect.provide(layerAlwaysRunTest)),
    );

    it.effect("samples on probes but not on failed or unsupported ones", () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { provider, next } = yield* makeUsageProvider(probe(10));
          yield* provider.applyUsageLimits({ checkedAt: plus(30), windows: [fiveHour(12)] });

          yield* Ref.set(next, probe(16, { at: plus(200) }));
          const probed = yield* provider.refresh;
          assert.deepStrictEqual(sessionHistory(probed), [
            { at: T0, usedPercent: 10 },
            { at: plus(30), usedPercent: 12 },
            { at: plus(200), usedPercent: 16 },
          ]);
          assert.strictEqual(probed.usageLimits?.windows[1]?.history, undefined);

          // A failed read keeps the windows and history, and adds no sample.
          yield* Ref.set(next, probe(0, { at: plus(300), failed: true }));
          const failed = yield* provider.refresh;
          assert.deepStrictEqual(failed.usageLimits?.windows, probed.usageLimits?.windows);

          // An unsupported account has no windows, so nothing to keep.
          yield* Ref.set(next, probe(0, { at: plus(400), unsupported: true }));
          const unsupported = yield* provider.refresh;
          assert.deepStrictEqual(unsupported.usageLimits?.windows, []);
        }),
      ).pipe(Effect.provide(layerAlwaysRunTest)),
    );

    const accountChange = (first: ProbeOptions, second: ProbeOptions) =>
      Effect.scoped(
        Effect.gen(function* () {
          const { provider, next } = yield* makeUsageProvider(probe(10, first));
          for (const [seconds, percent] of [
            [10, 11],
            [20, 12],
            [30, 13],
          ] as const) {
            yield* provider.applyUsageLimits({
              checkedAt: plus(seconds),
              windows: [fiveHour(percent)],
            });
          }
          assert.strictEqual(sessionHistory(yield* provider.getSnapshot)?.length, 4);

          yield* Ref.set(next, probe(5, { ...second, at: plus(100) }));
          assert.deepStrictEqual(sessionHistory(yield* provider.refresh), [
            { at: plus(100), usedPercent: 5 },
          ]);
        }),
      ).pipe(Effect.provide(layerAlwaysRunTest));

    it.effect("clears samples when the workspace changes", () =>
      accountChange({ workspaceId: "ws-a" }, { workspaceId: "ws-b" }),
    );

    it.effect("clears samples when the email changes", () =>
      accountChange({ email: "a@x.com" }, { email: "b@x.com" }),
    );

    it.effect("clears samples when two probes report different credential fingerprints", () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { provider, next } = yield* makeUsageProvider(probe(10, { fingerprint: "fp-a" }));
          yield* Ref.set(next, probe(10, { fingerprint: "fp-b", at: plus(100) }));
          assert.deepStrictEqual(sessionHistory(yield* provider.refresh), [
            { at: plus(100), usedPercent: 10 },
          ]);
        }),
      ).pipe(Effect.provide(layerAlwaysRunTest)),
    );

    it.effect("appends a heartbeat sample for an unchanged value on a later probe", () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { provider, next } = yield* makeUsageProvider(probe(10));
          yield* Ref.set(next, probe(10, { at: plus(300) }));
          const refreshed = yield* provider.refresh;
          assert.deepStrictEqual(sessionHistory(refreshed), [
            { at: T0, usedPercent: 10 },
            { at: plus(300), usedPercent: 10 },
          ]);
          const { history: _history, ...window } = refreshed.usageLimits!.windows[0]!;
          assert.deepStrictEqual(window, fiveHour(10, R1));
        }),
      ).pipe(Effect.provide(layerAlwaysRunTest)),
    );

    it.effect("keeps the newest 400 samples", () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { provider } = yield* makeUsageProvider(probe(10));
          for (let call = 1; call <= 405; call += 1) {
            yield* provider.applyUsageLimits({
              checkedAt: plus(call * 61),
              windows: [fiveHour(10 + (call % 2))],
            });
          }
          const history = sessionHistory(yield* provider.getSnapshot)!;
          assert.strictEqual(history.length, 400);
          assert.strictEqual(history[0]?.at, plus(6 * 61));
          assert.strictEqual(history.at(-1)?.at, plus(405 * 61));
        }),
      ).pipe(Effect.provide(layerAlwaysRunTest)),
    );

    it.effect("keeps history on an enrichment derived from a snapshot older than the updates", () =>
      Effect.scoped(
        Effect.gen(function* () {
          const releaseEnrichment = yield* Deferred.make<void>();
          const { provider } = yield* makeUsageProvider(
            probe(10),
            ({ snapshot, publishSnapshot }) =>
              Deferred.await(releaseEnrichment).pipe(
                Effect.flatMap(() =>
                  publishSnapshot({ ...snapshot, models: enrichedSnapshot.models }),
                ),
              ),
          );
          yield* provider.applyUsageLimits({ checkedAt: plus(10), windows: [fiveHour(12)] });
          yield* provider.applyUsageLimits({ checkedAt: plus(80), windows: [fiveHour(14)] });

          yield* Deferred.succeed(releaseEnrichment, undefined);
          const enriched = yield* Stream.take(provider.streamChanges, 1).pipe(
            Stream.runCollect,
            Effect.map((chunk) => Array.from(chunk)[0]!),
          );
          assert.deepStrictEqual(enriched.models, enrichedSnapshot.models);
          assert.deepStrictEqual(sessionHistory(enriched), [
            { at: T0, usedPercent: 10 },
            { at: plus(10), usedPercent: 12 },
            { at: plus(80), usedPercent: 14 },
          ]);
        }),
      ).pipe(Effect.provide(layerAlwaysRunTest)),
    );

    it.effect("creates windows and samples when the snapshot had no usage limits yet", () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { usageLimits: _none, ...withoutLimits } = probe(10);
          const { provider } = yield* makeUsageProvider(withoutLimits);
          yield* provider.applyUsageLimits({ checkedAt: plus(10), windows: [fiveHour(30, R1)] });
          assert.deepStrictEqual(sessionHistory(yield* provider.getSnapshot), [
            { at: plus(10), usedPercent: 30 },
          ]);
        }),
      ).pipe(Effect.provide(layerAlwaysRunTest)),
    );
  });
});
