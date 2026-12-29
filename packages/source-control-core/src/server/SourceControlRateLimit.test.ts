import { SourceControlProviderKind } from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as Cache from "effect/Cache";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";

import * as SourceControlRateLimit from "./SourceControlRateLimit.ts";

const github = { provider: SourceControlProviderKind.make("github"), host: "github.com" };

it("parses Retry-After seconds and HTTP dates", () => {
  assert.equal(SourceControlRateLimit.retryAtFromHeader("120", 1_000), 121_000);
  assert.equal(
    SourceControlRateLimit.retryAtFromHeader("Thu, 01 Jan 1970 00:02:01 GMT", 1_000),
    121_000,
  );
  assert.isUndefined(SourceControlRateLimit.retryAtFromHeader("later", 1_000));
});

it.effect("lets an interactive request through without clearing an active pause", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(1_000);
    const limits = yield* SourceControlRateLimit.SourceControlRateLimit;
    const lease = yield* limits.check(github);
    yield* limits.recordRateLimit({ ...github, lease, retryAt: 121_000 });

    const interactiveLease = yield* limits.check(github, { allowPaused: true });
    yield* limits.recordSuccess({ ...github, lease: interactiveLease });

    assert.equal(interactiveLease, 1);
    const paused = yield* Effect.flip(limits.check(github));
    assert.equal(paused.retryAt, 121_000);
    assert.equal(
      paused.detail,
      "github requests to github.com are paused due to a rate limit. Retry at 1970-01-01T00:02:01.000Z.",
    );

    yield* limits.recordRateLimit({ ...github, lease: interactiveLease, retryAt: 61_000 });
    assert.equal((yield* Effect.flip(limits.check(github))).retryAt, 121_000);
  }).pipe(Effect.provide(SourceControlRateLimit.layer)),
);

it.effect("does not let an older success clear a concurrent pause", () =>
  Effect.gen(function* () {
    const limits = yield* SourceControlRateLimit.SourceControlRateLimit;
    const firstLease = yield* limits.check(github);
    const concurrentLease = yield* limits.check(github);

    yield* limits.recordRateLimit({ ...github, lease: firstLease });
    yield* limits.recordSuccess({ ...github, lease: concurrentLease });

    assert.equal((yield* Effect.flip(limits.check(github))).retryAt, 30_000);
  }).pipe(Effect.provide(SourceControlRateLimit.layer)),
);

it.effect("answers a reader who joined a lookup that a sweep's budget then refused", () =>
  Effect.gen(function* () {
    const refused = yield* Deferred.make<void>();
    const cache = yield* Cache.makeWith(
      (_key: string) =>
        Effect.flatMap(SourceControlRateLimit.BackgroundSweep, (sweep) =>
          sweep === null
            ? Effect.succeed("answer")
            : Deferred.await(refused).pipe(
                Effect.andThen(
                  Effect.fail(
                    new SourceControlRateLimit.SourceControlRateLimitPausedError({
                      ...github,
                      retryAt: 1_000,
                      resource: SourceControlRateLimit.BACKGROUND_SWEEP_RESOURCE,
                    }),
                  ),
                ),
              ),
        ),
      { capacity: 1, timeToLive: () => Duration.zero },
    );
    const read = SourceControlRateLimit.retryAfterRoutineSweepPause(Cache.get(cache, "key"));

    const sweep = yield* read.pipe(
      Effect.provideService(SourceControlRateLimit.BackgroundSweep, "routine"),
      Effect.flip,
      Effect.forkChild({ startImmediately: true }),
    );
    const reader = yield* Effect.forkChild(read, { startImmediately: true });
    yield* Deferred.succeed(refused, undefined);

    assert.isTrue(SourceControlRateLimit.isBackgroundSweepPause(yield* Fiber.join(sweep)));
    assert.equal(yield* Fiber.join(reader), "answer");
  }),
);
