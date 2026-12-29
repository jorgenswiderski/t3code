import { assert, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import { makePullRequestFeed } from "./pullRequestFeed.ts";

const source = { path: "/workspaces/acme/pullrequests/me", maxAgeMs: 60_000 };
const page = (rows: ReadonlyArray<{ readonly id: number; readonly baseSha: string }>) =>
  JSON.stringify({
    values: rows.map(({ id, baseSha }) => ({
      id,
      state: "OPEN",
      updated_on: "2026-01-01T00:00:00.000Z",
      source: { branch: { name: `feature/${id}` } },
      destination: {
        branch: { name: "main" },
        commit: { hash: baseSha },
        repository: { full_name: "acme/web" },
      },
    })),
  });

it.effect("keeps a base commit read after the list was", () =>
  Effect.gen(function* () {
    const feed = makePullRequestFeed(
      () => Effect.succeed(page([{ id: 1, baseSha: "listed" }])),
      () => false,
    );
    const baseShaReadAt = (readAtMs: number) =>
      Effect.map(
        feed.unmoved(source, {
          repository: "acme/web",
          number: 1,
          baseBranch: "main",
          baseSha: "read",
          updatedAtMs: Date.parse("2026-01-01T00:00:00.000Z"),
          readAtMs,
        }),
        ({ baseSha }) => baseSha,
      );
    const polledAtMs = yield* Clock.currentTimeMillis;
    assert.strictEqual(yield* baseShaReadAt(polledAtMs), "listed");
    yield* TestClock.adjust("10 seconds");
    assert.strictEqual(yield* baseShaReadAt(polledAtMs + 5_000), "read");
  }),
);

it.effect("counts a pull request as noticed once the list that shows it has arrived", () =>
  Effect.gen(function* () {
    let rows = [{ id: 1, baseSha: "base" }];
    const feed = makePullRequestFeed(
      () => Effect.suspend(() => Effect.delay(Effect.succeed(page(rows)), "2 seconds")),
      () => false,
    );
    const branchUnmoved = (readAtMs: number) =>
      Effect.gen(function* () {
        const asked = yield* Effect.forkChild(
          feed.branchUnmoved(source, { repository: "acme/web", branch: "feature/2", readAtMs }),
          { startImmediately: true },
        );
        yield* TestClock.adjust("2 seconds");
        return yield* Fiber.join(asked);
      });
    assert.isTrue(yield* branchUnmoved(yield* Clock.currentTimeMillis));

    // The branch was looked up while the list was on its way, just before the pull request opened.
    yield* TestClock.adjust("1 minute");
    rows = [...rows, { id: 2, baseSha: "base" }];
    const lookedUpAtMs = (yield* Clock.currentTimeMillis) + 1_000;
    assert.isFalse(yield* branchUnmoved(lookedUpAtMs));
  }),
);
