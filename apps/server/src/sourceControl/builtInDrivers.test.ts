import { assert, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { SourceControlProviderKind } from "@t3tools/contracts";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import * as TestSourceControlHost from "@t3tools/source-control-testing/TestSourceControlHost";
import { fakeSourceControlDriverInstance } from "@t3tools/source-control-testing/fakeSourceControlDriver";
import * as FeatureFlags from "@t3tools/shared/FeatureFlags";
import * as Cache from "effect/Cache";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import { FetchHttpClient } from "effect/http";

import * as BuiltInDrivers from "./builtInDrivers.ts";
import { sourceControlDefinitions } from "./sourceControlDefinitions.ts";

const kind = SourceControlProviderKind.make;
const layerTest = Layer.mergeAll(
  NodeServices.layer,
  FetchHttpClient.layer,
  NodeCrypto.layer,
  TestSourceControlHost.layer(),
  SourceControlRateLimit.layer,
  FeatureFlags.layerTest(),
);

function setup() {
  const built: string[] = [];
  const closed: string[] = [];
  const failing = new Set<string>();
  const makeDriver = (name: string) =>
    Effect.gen(function* () {
      if (failing.delete(name)) return yield* Effect.die(new Error(`${name} failed to load`));
      built.push(name);
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          closed.push(name);
        }),
      );
      return fakeSourceControlDriverInstance(name);
    });
  return {
    built,
    closed,
    failing,
    loaders: {
      ...BuiltInDrivers.DriverLoaders.defaultValue(),
      github: async () => ({ driver: { make: makeDriver("github") } }),
      gitlab: async () => ({ driver: { make: makeDriver("gitlab") } }),
    },
  };
}

it.effect(
  "loads selected drivers once, retries failed loads, and exposes loaded instances in order",
  () => {
    const { built, closed, failing, loaders } = setup();
    return Effect.gen(function* () {
      const scope = yield* Scope.make();
      const drivers = yield* BuiltInDrivers.make.pipe(
        Effect.provideService(Scope.Scope, scope),
        Effect.provideService(BuiltInDrivers.DriverLoaders, loaders),
      );
      assert.deepStrictEqual(
        drivers.kinds,
        sourceControlDefinitions.definitions.map(({ kind }) => kind),
      );
      assert.deepStrictEqual(drivers.loaded(), []);
      assert.strictEqual(yield* drivers.get(kind("missing")), null);
      assert.deepStrictEqual(built, []);
      failing.add("gitlab");
      assert.isTrue(Exit.hasDies(yield* Effect.exit(drivers.get(kind("gitlab")))));
      const gitlab = yield* drivers.get(kind("gitlab"));
      const [first, second] = yield* Effect.all(
        [drivers.get(kind("github")), drivers.get(kind("github"))],
        { concurrency: "unbounded" },
      );
      assert.ok(first);
      assert.ok(gitlab);
      assert.strictEqual(first, second);
      assert.deepStrictEqual(built, ["gitlab", "github"]);
      assert.deepStrictEqual(drivers.loaded(), [first, gitlab]);
      assert.deepStrictEqual(closed, []);
      yield* Scope.close(scope, Exit.void);
      assert.deepStrictEqual(closed.sort(), ["github", "gitlab"]);
    }).pipe(Effect.provide(layerTest));
  },
);

it.effect("does not apply the first caller's marks to everyone who reads a driver's caches", () =>
  Effect.gen(function* () {
    const marks: Array<readonly [string | null, boolean]> = [];
    let read: Effect.Effect<void> = Effect.void;
    const drivers = yield* BuiltInDrivers.make.pipe(
      Effect.provideService(BuiltInDrivers.DriverLoaders, {
        bitbucket: async () => ({
          driver: {
            make: Effect.gen(function* () {
              const cache = yield* Cache.makeWith(
                (_key: string) =>
                  Effect.gen(function* () {
                    marks.push([
                      yield* SourceControlRateLimit.BackgroundSweep,
                      yield* SourceControlRateLimit.Interactive,
                    ]);
                  }),
                { capacity: 1, timeToLive: () => Duration.zero },
              );
              read = Cache.get(cache, "key");
              return fakeSourceControlDriverInstance("bitbucket");
            }),
          },
        }),
      }),
    );
    const asSweep = Effect.provideService(SourceControlRateLimit.BackgroundSweep, "routine");

    yield* drivers
      .get(kind("bitbucket"))
      .pipe(asSweep, Effect.provideService(SourceControlRateLimit.Interactive, true));
    yield* read;
    yield* asSweep(read);

    assert.deepStrictEqual(marks, [
      [null, false],
      ["routine", false],
    ]);
  }).pipe(Effect.provide(layerTest)),
);
