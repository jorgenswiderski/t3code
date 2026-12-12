# Decisions: merge upstream stable v0.1.16 into the fork, for Antigravity's Auto mode

Org setting: version 1, section "default".
Personal loosenings in force: none.

### 1. Get Antigravity's Auto mode by merging upstream stable v0.1.16

- **Level:** Decide
- **Status:** approved by Jorgen Swiderski (1A, 2026-12-12)
- **Stakes touched:** correctness, longevity
- **Work-up:** The fork's Antigravity provider has no Auto mode because the fork is based on upstream stable v0.1.9, which hardcodes `supportedRuntimeModes` without `auto` and pins the legacy `1.4.5` `agy_acp_server.par` runtime; upstream has since moved to Google's `agy` CLI 1.5.1+, whose `agy acp` supports `auto`. A. Merge stable v0.1.16: follows the fork's existing pattern of merging stable tags (v0.1.5, v0.1.9). B. Backport only the agy 1.5.x / Auto changes: brittle, because they span `AntigravityProvider`, `AntigravityAcpSupport`, `AntigravityInstallation`, `antigravityRelease`, `RuntimePolicyV2` and `provider-acp`, and it would pile up conflict debt for the next sync. C. Hold off: Antigravity stays without Auto. A wins.

### 2. Keep the fork's PR sync cadence over upstream's

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** reliability
- **Work-up:** A. Keep the fork rule: threads in the foreground sync every sweep, others every 15 minutes. B. Take upstream's cadence. A wins: the fork rule exists to stay inside Bitbucket's API quota, and upstream's cadence doesn't account for it. Reported by a conflict-resolution subagent; built.

### 3. Mark merge-only PR watches explicitly and let them coexist with upstream's merge wake

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** correctness
- **Work-up:** Upstream now has watches that are not awaited and its own `until: "merged"` wake, so the fork can no longer infer "merge-only" from a watch's shape. A. Add an explicit `mergeOnly?: true` marker on pending background tasks, and keep both mechanisms: upstream's wake, plus the fork's hand-back downgrade to "Wakes on merge". B. Drop the fork's downgrade in favour of `until: "merged"`. A wins: B would lose the hand-back downgrade, which `docs/decisions/2026-12-11-pr-follow-through.md` chose. Watches on already-merged PRs are no longer filtered out of the pending list; the marker identifies merge-only watches instead. Reported by a subagent; built.

### 4. Keep the fork's Jira ticket links next to upstream's new issue links

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** longevity
- **Work-up:** Upstream v0.1.16 added its own issue link per thread (`thread.issue.link`, Jira and Linear). A. Keep both: the fork's multi-ticket links, priority and search, plus upstream's single issue link. B. Port the fork onto upstream's link and drop the fork model. A wins for this merge: every fork feature has to survive, and B is a redesign. A later change could fold the two together.

### 5. Use upstream's file download on web; keep the fork's on mobile

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** longevity
- **Work-up:** The fork's "download any linked or previewed file" overlapped with upstream's `useFileDownload` (#43833). A. On web, use upstream's version and delete the fork's `apps/web/src/lib/saveFile.ts`. On mobile, port the fork's download onto upstream's `fileChipMenu`, since upstream has no mobile equivalent. B. Keep both web implementations. A wins: one web code path, and the user-facing behaviour is unchanged.

### 6. The fork's Claude auto-compact threshold yields to "auto-compaction off"

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** correctness
- **Work-up:** Upstream added a setting that turns Claude auto-compaction off. A. When it is off, T3 doesn't apply the fork's per-thread threshold either. B. The threshold still compacts. A wins: "off" should mean off, and B would compact when the user said not to.

### 7. Reconcile no longer auto-closes terminal tabs that belong to another environment

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** correctness
- **Work-up:** Upstream moved terminal reconcile into its store; the fork's `drawerTerminalReconcile.ts` and its test became unused and were deleted. A. Upstream's store-owned reconcile, which leaves tabs from other environments open. B. Re-add the fork's auto-close. A wins: the fork's terminal environment picker exists so that those tabs can stay open.

### 8. Upstream's boring sidebar and project folders take precedence over priority ordering

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** taste
- **Work-up:** A. Priority ordering applies within upstream's folder and "boring sidebar" grouping. B. Priority overrides the grouping. A wins: grouping is a structure the user set up on purpose, and priority still orders threads inside each group.

### 9. New fork strings ship in English in every locale catalog

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** taste
- **Work-up:** Upstream now localizes all UI copy, and lint requires it. About 306 fork strings were wrapped for translation, and the catalogs were regenerated with the English text in all 10 locales. A. English placeholders. B. Machine-translate them now. A wins: the fork's only user works in English, and B adds work with no benefit.

### 10. Drop fork code that upstream made obsolete

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** longevity
- **Work-up:** QueuedRunsControl's `steersBlockedCompaction` was dropped, because upstream now queues slash commands such as `/compact` on the server. The fork's edits to tests that upstream deleted were dropped: FeatureUsage, ProviderSwitch integration and ProviderTurnControlService. The behaviour they covered either moved to upstream's tests or no longer exists. Keeping either would mean reviving code that upstream removed.

### 11. A saved Jira token is dropped when the Jira site URL changes

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** data and exposure
- **Work-up:** Upstream's settings secrets now drop a saved secret when the address it belongs to changes, so that a token can't be sent to a new host. A. Apply the same rule to the fork's Jira `apiToken` and `siteUrl` (`settingsSecrets.ts`; test updated). B. Leave Jira as it was. A wins: the same exposure reasoning applies to Jira, and the cost is re-entering the token after a site change.

### 12. Which fork thread fields travel on the orchestration shell wire

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** performance
- **Work-up:** Upstream's shell wire needs an explicit policy for every thread field. A. `ticketLinks` and `priority` are kept, because the sidebar and inbox need them. `latestTokenUsage` and `autoCompactTokens` are sent as null, because only the open thread needs them and it loads the full thread. B. Send all four. A wins: it keeps the shell payload small, as upstream intends.

### 13. Two fork test files join the mock-soup allowlist

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** longevity
- **Work-up:** Upstream's new `t3code/no-mock-soup-in-tests` lint flags two existing fork tests: `apps/server/src/mcp/toolkits/tickets/handlers.test.ts` and `apps/server/src/orchestration-v2/TicketSyncReactor.test.ts`. A. Add them to `legacy-mock-soup-allowlist.json`, the allowlist upstream uses for its own legacy tests. B. Rewrite both tests now. A wins for the merge; a rewrite is separate work.

### 14. Found in review: entry 8 misstates how priority interacts with project folders

- **Finding on:** entry 8
- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** taste
- **Work-up:** Reviewers found that on web (`Sidebar.tsx`) and mobile (`threadListV2.ts`, `ThreadArrangementSheet.tsx`), priority ordering is off whenever the boring sidebar's project folders are on: folders keep their send order. Entry 8 says priority orders threads inside each folder. The fork already behaved this way before the merge, so only the entry's text was wrong. A. Correct the record and say so in the user docs (`docs/user/thread-sidebar.md`): no code change. B. Make priority order threads inside each folder on both clients: new behaviour nobody asked for, in the middle of a merge. A, built.

### 15. Found in review: entry 12 misstates the shell wire policy

- **Finding on:** entry 12
- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** performance
- **Work-up:** The shell wire policy `"null"` leaves `latestTokenUsage` and `autoCompactTokens` out only when they are null. Real values still travel, and they must, because the sidebar's per-thread context ring reads `latestTokenUsage`. Entry 12's "sent as null; only the open thread needs them" is wrong; the code is right. A. Correct the record. B. Actually null them on the wire, which would break the sidebar ring. A.

### 16. Found in review: Codex threads reloaded for MCP apps lost their per-thread auto-compact limit

- **Finding on:** entry 1
- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** correctness
- **Work-up:** Upstream's new `withLoadedThread` in `CodexAdapterV2.ts` resumes an idle-unloaded Codex thread before an MCP-apps request. It didn't pass the fork's per-thread auto-compact limit or record what it loaded. So after an MCP-app call, a thread with, say, a 300k limit would silently compact at Codex's default while the client still showed 300k. A. Reload with the limit the client was last told applies (`appliedAutoCompact`), and record it, so later resumes report the truth. B. Re-read the thread's runtime policy in `withLoadedThread`, which needs plumbing that upstream's helper doesn't have. A, built. The existing unloaded-thread test now carries a 300k limit; it fails without the fix.

### 17. Found in review: small cleanups

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** none
- **Work-up:**
  - Wrapped for translation the fork strings that had slipped through: the compact tooltip fallback in `ChatComposer.tsx`, the terminal environment fallback label in `ThreadTerminalDrawer.tsx`, and eight fork labels in the settings restore-defaults list in `SettingsPanels.tsx`.
  - Deleted the unused `TICKET_CHIP_DIFF_HIDE_CLASS`. Upstream's sidebar row has no diff badge for it to hide.
  - The fork's `it.each` in `ThreadDetailsCard.browser.test.tsx` brought back an automations case that upstream deleted in #49319. Only the Jira tickets case is kept, following entry 10.
  - Left as found, with reasons:
    - Mobile's watch-mode switch is gated by `canWatch`, which matches the merged web panel.
    - Pi gets no ticket-linking instructions; that gap predates this merge.
    - `apps/mobile-nitro` doesn't subscribe to ticket config; it is a new upstream client with no fork features.
    - Claude still advertises per-thread auto-compact while auto-compaction is off; the setting simply has no effect then (entry 6).
