# Decisions: linked-environment runtime-mode policy and display-only organize actions

Signed off by Jorgen in this thread: 1A, 2A.

### 1. Per-link `runtimeModePolicy` on the calling environment (`narrow-to-caller` default, `link-access` opt-in)

- **Level:** Decide
- **Status:** signed off by Jorgen (1A)
- **Stakes touched:** security, cross-environment UX
- **Decision:** Add `runtimeModePolicy: "narrow-to-caller" | "link-access"` on outgoing links in `peer_environment_links` (migration 136), defaulting to `"narrow-to-caller"`. Under `"link-access"` (for contained targets such as a sandbox VM), local T3 threads forward `T3-Mode-Limit: <link.access>/<caller.interactionMode>` and pre-forward checks (`startsThreads`, `writesEnvironment`, `RemoteDelegation`) resolve against the link's access instead of the calling thread's runtime mode.
- **Invariants kept:**
  - `interactionMode` (`plan` vs `default`) always narrows.
  - Outside OAuth MCP clients and transitive peer calls (`scope.thread === undefined`) always narrow to their own limits, so a narrow outside client cannot elevate via a local `link-access` link.
  - `read-only` links reject `runtimeModePolicy: "link-access"` on create and update (`invalid_policy`), and `peerLinkRuntimeMode` defensively maps `read-only` to `"approval-required"`; the peer's `refuseReadOnlyClient` still blocks all writes.
  - Fenced linked callers short-circuit `resolveTargetLimits` to their own limits before checking any peer link, avoiding link-existence/policy error oracles.
  - Receiving side (`/mcp`) is unchanged: `T3-Mode-Limit` strictly narrows the peer's approved access, and link fencing below `full-access` still holds.
  - Configurable only by a user with `AuthAccessWriteScope` (Settings UI, LinkRequestCard, `peerLinks.update` RPC, CLI `t3 environment link|update`); never writable by an agent.

### 2. Display-only organize actions and `set_thread_priority` skip the runtime-mode check

- **Level:** Decide
- **Status:** signed off by Jorgen (2A)
- **Stakes touched:** security, thread triage UX
- **Decision:** `t3_thread_organize` with `pin`, `unpin`, `snooze`, `unsnooze`, or `mark_unread`, and `set_thread_priority`, skip the runtime-mode check everywhere (same-machine and cross-machine) via `McpToolAccess.writesThreads(..., { skipRuntimeModeCheck: true })` and optional `runtimeMode` on `DispatchModeLimit`.
- **Invariants kept:**
  - `settle`, `unsettle`, `archive`, `unarchive` (which close terminals, run settle scripts, or revoke guest shares), `link_ticket`, `unlink_ticket`, and all other write tools remain gated by runtime mode. Pinning an already-settled thread also enforces the runtime-mode check so narrower callers cannot bypass `unsettle` via `pin`.
  - `refuseReadOnlyClient`, `assertLiveCaller`, `assertSameLink` (link fencing), and `interactionMode` (`plan` cannot change `default` threads, both at preflight and under the command lock) remain enforced on exempted actions.
