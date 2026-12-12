# Decisions: PR follow-through watch across merge

Org setting: version 1, section "default".
Personal loosenings in force: none.

### 1. Handing back an open PR keeps a visible "Wakes on merge" watch while returning the thread to Inbox

- **Level:** Decide
- **Status:** approved by Jorgen Swiderski (1A, 2026-12-11)
- **Stakes touched:** UX, API / schema, reliability
- **Work-up:** A. Add `mode: "active" | "merge-only"` on `ThreadPullRequestWatch`. When an agent calls `unwatch_pull_request` on an open PR (without `stopCompletely: true`), downgrade the watch to `merge-only` instead of deleting it. `merge-only` emits `awaited: false` in `pendingBackgroundTasks` so the thread returns to Inbox rather than staying in Working, while remaining subtly visible and stoppable across four surfaces: the non-blocking composer strip (`Wakes on merge · #123` with one-click Stop), a distinct muted icon + tooltip + row menu on Thread Details and Linked PRs (Web + Mobile), truthful work-log labels (`Waiting for #123 to merge` vs `Stopped watching`), and a small muted indicator in the sidebar hover card (`ThreadPullRequestsMiniList`). UI Stop / Eye click, settling, or stopping the thread always stops completely. B. Keep full `active` watch on handback: thread stays pinned in Working and obscures Inbox attention. C. Delete watch on handback and rely on prompts: threads never wake automatically on merge. A wins because it preserves Inbox signal while making post-merge wake behavior intuitive, visible, and controllable.

### 2. Default top-level agents to watching PRs they create or take over

- **Level:** Confirm
- **Status:** accepted by Jorgen Swiderski (2026-12-11)
- **Stakes touched:** behavior / agent instructions
- **Work-up:** A. Update `<pull_request_linking>` in `packages/provider-core/src/server/runtimeInstructions.ts` so top-level agents call `watch_pull_request` by default when they create or take over a PR (matching `~/.claude/shared-md/rules.md`), while delegated children still never watch; update `evals/mcp-tool-use/cases/pull-requests.ndjson` accordingly. B. Keep watching opt-in in runtime instructions: diverges from shared rules and leaves PRs unwatched when shared rules are not loaded. A wins for consistent follow-through across all top-level threads.

### 3. Poll merge-only watches with lightweight preview requests and guard auto-settle on merge

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** performance, correctness
- **Work-up:** A. When all targets in a `PullRequestWatchReactor` group are `merge-only` on a host without `watchFingerprint` (Bitbucket), poll `getChangeRequestPreview` (1 API call on the 2-min sweep instead of 8 calls on the 10-min quiet cycle) and fetch full detail only when `state === "merged"` so `baseBranch` is available for the merge wake. Exclude threads with any pending watch (including `merge-only`) from `autoSettleOnMerge` until the watch completes so 1-min PR sync cannot settle the thread before the 2-min merge wake fires. B. Reuse full 8-call `detail + activity` polling for `merge-only`: wastes Bitbucket rate-limit budget and adds up to 10-min quiet latency. A wins on rate-limit cost and wake latency.

### 4. End-to-end verification uses an isolated dev server and a temporary private GitHub scratch repo

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** safety, verification
- **Work-up:** A. Run E2E verification on an isolated dev T3 server (separate ports, never live servers) against a throwaway private scratch repository under `jorgenswiderski`, then delete the scratch repo and stop the dev server. Leave unmerged local branch `fix/pr-watch-merge-queue` untouched. B. Reuse a live server or existing repo: risks corrupting live state or polluting real repositories. A wins on isolation and safety.

### 5. Found in review: inactivity auto-settle silently ended a merge-only watch

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** reliability
- **Finding on:** entry 1
- **Work-up:** A merge-only watch is not awaited work, so the thread became a candidate for inactivity auto-settle (default 7 days), and settling ends watches without a wake: a PR reviewed for more than a week would merge with no deploy follow-up. A. While any watch is pending, inactivity does not auto-settle the thread; the merge or close wake ends the watch, after which normal settling applies, and the user can still settle by hand. B. Keep it and document that long reviews lose the merge wake. A wins because the merge wake is the feature's promise; undoing it is one line.

### 6. Found in review: drop the `mode` parameter from watch_pull_request

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** none
- **Finding on:** entry 1
- **Work-up:** The approved design only needs the handback downgrade on unwatch_pull_request; the UI sets merge-only through its own command. A. Remove the agent-facing `mode` parameter: smaller tool list (about 200 bytes) and one fewer way for an agent to start a watch that never wakes on checks. B. Keep it. A wins; re-adding it is cheap.

### 7. Found in review: leave the remaining review findings as they are

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** reliability, performance
- **Finding on:** entry 1
- **Work-up:** Not changed here: the 10-comment limit still ends the watch fully (it is the bot-loop guard, and its wake tells the agent to watch again); an unwatch on a PR whose snapshot already reads merged stops fully (rare race, and the agent is in a turn already); merge-only watches still count as live work for shared-process and worktree cleanup, as active watches already did (worktree kept because the post-merge step may need it). The merge-only row icon stays the muted merge glyph with its "Wakes on merge" tooltip, as approved. The model evals were not run: there is no Anthropic API key on this machine and the subscription proxy rejects the eval's requests.
