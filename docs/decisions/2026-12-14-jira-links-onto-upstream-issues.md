# Decisions: fold the fork's Jira ticket links into upstream's issue links

Org setting: version 1, section "default".
Personal loosenings in force: none.

### 1. Retire the fork's Jira ticket links and move their features onto upstream's issue tracker

- **Level:** Decide
- **Status:** approved by Jorgen Swiderski (1B, "Probably B. I dont want to maintain a bunch of duplicate divergent features that the upstream already implemented.", 2026-12-14)
- **Stakes touched:** longevity, correctness
- **Work-up:** Inbox cards show Jira tickets only through the "Branch and worktree" row item, while the item named "Linked issues" reads only upstream's issue links. The cause is the v0.1.16 merge (592a004cd6), which moved the fork's fixed-layout "ticket replaces branch" code into upstream's customizable row unchanged; entry 4 of docs/decisions/2026-12-12-merge-upstream-v0.1.16.md kept both Jira link systems and deferred folding them together. A. Show Jira tickets in "Linked issues" and keep both systems: small, client-only, leaves the duplication. B. Retire the fork's ticket links and rebuild what upstream lacks (Jira priority, branch-name detection, status snapshots) on upstream's issue links, migrating existing links: large, removes a divergent feature from the fork. C. Give tickets their own row item: small, makes the duplication visible in settings. The agent recommended A; the person picked B to stop maintaining features upstream already has. B starts with scoping and a plan before any code.

### 2. Inbox cards use upstream's "Linked issues" badge as it is; the fork's ticket chip goes

- **Level:** Confirm
- **Status:** open: not yet answered
- **Stakes touched:** longevity, taste
- **Work-up:** A. Upstream's badge unchanged: no fork code in the card, upstream badge changes merge cleanly; several tickets show as +N rather than a key, and status colour comes from on-demand reads of on-screen rows. B. Keep the fork's card-ticket choice and synced status inside the "Linked issues" item: today's look, but a fork patch inside an upstream component, the kind of conflict that caused this. A wins on the person's reason for entry 1. The priority glyph stays either way.
- **Status:** accepted by Jorgen Swiderski (2026-12-14)

### 3. Existing ticket links, priorities and the Jira credential migrate automatically on first start

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** correctness, reliability
- **Work-up:** Each server converts its ticketLinks to upstream issue links (key, URL built from the site when missing, the thread's project, last synced title) and the fork's Jira site, email and token into an upstream Jira account in the same secret store; priorities stay. The live MBP database has 395 links on 135 threads and no upstream Jira account. The alternative, reconnecting by hand, leaves each machine without its links until someone does. The old fields are kept until a later cleanup so a rollback needs no restore.

### 4. Bare Jira keys resolve through the connected Jira site in projects without a binding

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** correctness
- **Work-up:** Upstream resolves a bare key only through a per-project binding; a URL works without one. Branch-name detection only has keys, so the fork builds the issue URL from the connected site and uses upstream's URL path. The alternative, binding every T3 project to EPG, EN and CS, breaks branch detection in unbound projects.

### 5. Synced status and priority are optional fields on upstream's issue link; dismissed branch keys are a separate thread list

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** longevity, correctness
- **Work-up:** On the link, synced data goes when the link goes; a separate snapshot map keyed by issue can drift from the links. Tombstones stay out of the link list because upstream's UI would show a dismissed link as a live issue.

### 6. Priority is read through upstream's Jira driver, extended with an optional priority field

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** longevity
- **Work-up:** The background sync uses upstream's driver and the fork's Jira REST client is deleted. The alternative keeps a second fork-only Jira client for priority alone. The driver change is small and upstreamable.

### 7. link_ticket and unlink_ticket are retired; agent instructions point to link_issue; set_thread_priority stays

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** correctness
- **Work-up:** The ticket-linking instructions are rewritten for link_issue and the ticket eval cases move with them and are run, as evals/README.md requires for model-facing text changes.

### 8. Links to a Jira site other than the connected one are not imported; they stay in the legacy field and are reported

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** correctness
- **Work-up:** Upstream's link identity is host "atlassian.net" plus key, so a link on another site would be read as the same key on the connected site and show the wrong issue's data. A. Skip and report: no wrong data; those links disappear from the UI but survive in the legacy field. B. Import as-is: visible, but wrong. A. Reported by the planning subagent; not yet built.

### 9. Branch-detected links use source "agent"; dismissal is decided from the branch name at unlink time

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** correctness, longevity
- **Work-up:** A. Use upstream's existing "agent" source: older clients still decode threads. B. Add a "branch" source literal to upstream's schema: keeps provenance, but un-updated machines fail to decode those threads during rollout. A. Reported by the planning subagent; not yet built.

### 10. The sync reads through two new optional bulk methods on upstream's tracker interface instead of a priority field on each issue read

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** longevity
- **Work-up:** Refines entry 6. A. Optional getIssueSnapshots (100 keys per request) and listPriorities: one request per 100 links per sweep, read only by the fork. B. A priority field on the per-issue read: about 395 issue reads every 2 minutes, several calls each, which would exhaust Jira's rate limit. A. Reported by the planning subagent; not yet built.

### 11. If the migrated token is refused by the Jira site directly, upstream's Jira driver falls back to Atlassian's cloud gateway

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** where data is processed (protected), reliability
- **Work-up:** The fork's client already sends every Jira request through api.atlassian.com/ex/jira/<cloudId>, which scoped API tokens require, so this keeps today's path rather than adding one. A. Gateway fallback, only if a read-only probe shows the site refuses the token: the migrated token keeps working. B. No fallback: a new token made by hand on every machine. A, conditional on the probe. Reported by the planning subagent; not yet built.

### 12. The synced snapshot keeps Jira rank and the three-way status category so the priority sort order is unchanged

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** correctness
- **Work-up:** A. Keep both fields: today's sort order. B. Drop them: a smaller snapshot, but equal-priority threads reorder. A. Reported by the planning subagent; not yet built.

### 13. Old wire fields stay readable until a later cleanup; ticketLinks leaves the shell wire but stays in stored threads

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** reliability, correctness
- **Work-up:** jiraStatus (now derived), the threadTickets capability and settings jira stay so un-updated clients keep working across the user's machines and a rollback needs no restore (entry 3). B, removing them now, breaks clients that update later. A. Reported by the planning subagent; not yet built.

### 14. Mobile's tickets sheet becomes a priority-only sheet

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** correctness
- **Work-up:** A. Keep a priority-only sheet behind the thread header button: mobile users keep the way in and out for their own priority. B. Remove it: priority only from the long-press menu. A. Reported by the planning subagent; not yet built.

### 15. Found in review: the palette's and thread menu's "Link Jira ticket" actions go with no fork replacement; linking by hand needs a bound Jira project

- **Level:** Note
- **Finding on:** entry 1
- **Status:** decided by the agent (Note)
- **Stakes touched:** taste, correctness
- **Work-up:** The final whole-branch review reported that removing the fork's ticket commands also removed the command palette's "Link Jira ticket to thread" and "Unlink" actions and their thread-menu equivalents. Upstream's way to link by hand is the issue panel's "Link to this thread", which needs the T3 project bound to a Jira project; agents (link_issue with a bare key), branch-name detection and pasted Jira URLs still link without a binding, and unlinking works from the issue panel. A. Keep the removal: no fork code in the palette or menu, matching the person's reason for entry 1; a project that needs linking by hand is bound once in Settings. B. Re-add a thin "Link Jira issue by key" palette action that calls the existing link service with the bare-key fallback: keeps today's shortcut as a small fork patch. A, as built; cheap to undo by adding B later. The user docs (docs/user/jira-tickets.md) already state the binding requirement.

### 16. Linked-issue badges on thread cards are neutral grey, and the icon's shape shows the status

- **Level:** Decide
- **Status:** approved by Jorgen Swiderski (16A, 2026-12-14)
- **Stakes touched:** taste
- **Work-up:** After the rollout, every Jira badge on an Inbox card was green: upstream's issue badge borrows the pull-request colours, so any issue that is not closed wears the open-PR emerald, and every Jira status short of Done counts as open. Green on a card already means the thread needs you, so the badges drowned that signal. A. Neutral grey; the icon's shape shows the synced Jira status category (empty circle To Do, half circle In Progress, check Done), the least-finished one when a thread has several tickets; GitHub issues turn neutral too, keeping upstream's open and closed shapes. B. Keep colour but use Jira's own (blue In Progress, green Done, grey To Do) without the open-PR green. C. Upstream's two states (open, closed) in grey only. A picked by the person.

### 17. Pull-request badge colours stay as upstream has them

- **Level:** Decide
- **Status:** approved by Jorgen Swiderski (17B, "this actually makes sense because if there's an open PR you probably do want your attention drawn to that fact", 2026-12-14)
- **Stakes touched:** taste
- **Work-up:** Raised with entry 16, since an open pull request also wears emerald on the card. A. Make open pull requests neutral as well. B. Leave pull-request colours alone. B picked by the person.

### 18. Only the thread badge changes; the issue panel, issue list and the badge's hover rows keep upstream's colours

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** taste
- **Work-up:** The complaint was about cards; colour inside the issue panel and list is the tracker's state on a page about issues, where it does not compete with the thread's own status. A. Change the card badge (web sidebar and Inbox rows, the chat header's branch toolbar badge, which is the same component, and the mobile card) only. B. Also recolour the panel, list and hover rows: more fork churn on upstream files. A; cheap to extend later.

### 19. A Jira badge reads its shape from the synced status, not a live issue read; mobile GitHub issues keep the plain issue glyph

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** performance
- **Work-up:** When every link on a thread is a synced Jira link, the web badge takes its shape from the stored sync and skips the per-row live issue read; any other mix (a GitHub issue, an unsynced or unreachable Jira link) falls back to upstream's live read, now in grey. Mobile cards never did a live issue read, so they show the Jira shapes from the sync and keep the plain issue glyph otherwise; adding live reads per mobile row would cost requests for little. A, as built; cheap to undo.

### 20. Found in review: the Nitro mobile client's card badge also gets the Jira shapes

- **Level:** Note
- **Finding on:** entry 16
- **Status:** decided by the agent (Note)
- **Stakes touched:** taste
- **Work-up:** The independent review found that apps/mobile-nitro's thread row still always drew the plain issue glyph (already grey, so never green), so its Jira cards would disagree with apps/mobile's. A. Apply the same shapes there, adding only the half-circle to its generated Android icon map (rerunning the generator also pulled in unrelated icon drift, left out). B. Leave Nitro on the plain glyph. A, as built.
