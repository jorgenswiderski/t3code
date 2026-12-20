import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export const hasPeerLinkPolicy = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // Keep fork extensions outside upstream's numbered sequence.
  const columns = yield* sql<{ readonly name: string }>`PRAGMA table_info(peer_environment_links)`;
  return columns.some(({ name }) => name === "runtime_mode_policy");
});

export default Effect.gen(function* () {
  if (yield* hasPeerLinkPolicy) return;
  const sql = yield* SqlClient.SqlClient;

  // How local callers' runtime modes limit forwarded calls over each link.
  // Existing links default to narrowing to the calling thread's runtime mode.
  yield* sql`
    ALTER TABLE peer_environment_links
    ADD COLUMN runtime_mode_policy TEXT NOT NULL DEFAULT 'narrow-to-caller'
  `;
});
