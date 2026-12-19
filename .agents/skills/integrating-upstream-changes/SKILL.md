---
name: integrating-upstream-changes
description: Merge upstream T3 Code changes into Jorgen's fork on demand or on a schedule. Resolve Git conflicts, reconcile overlapping features and test how independently changed workflows interact. Use for upstream syncs, including clean merges.
---

# Integrate upstream changes

Preserve what the user can accomplish. Prefer upstream's maintained implementation when it covers that need. Keep the smallest fork extension that still earns its maintenance cost. A clean merge gets the same product review as a conflicted one.

## Pin the two inputs

- Read the fork's AGENTS.md before merging. Verify origin is jorgenswiderski/t3code and upstream is pingdotgg/t3code. Fetch origin/main. Honor a requested upstream ref. Otherwise resolve the latest published stable release from the upstream repository (e.g. `gh api repos/pingdotgg/t3code/releases/latest --jq .tag_name`). Fetch that exact upstream ref and pin its commit with `git rev-parse 'FETCH_HEAD^{commit}'`. Never substitute a branch tip if release lookup fails.
- Record fork and upstream SHAs. If upstream is already an ancestor of origin/main, report the no-op and finish. Inspect `git worktree list` and local branches for an existing integration. If another run is active, leave it alone and report it. Resume an interrupted run only after verifying ownership, both inputs and its current Git state. Preserve unrelated work.
- For a new run, use a dedicated local branch (e.g. `sync/upstream-<tag>`) in an isolated worktree under the main checkout's `.claude/worktrees/`, based on the fetched fork tip. Follow repo setup instructions. Keep the main checkout free of integration edits.

## Find the conflicts Git cannot see

Before resolving files, find the common base with `git merge-base "$fork" "$upstream"` (variables are pinned SHAs). Inspect both base-to-tip diffs with rename detection, the fork's first-parent history, upstream release notes and relevant commits. Include fork behavior from **before** the previous sync that still differs from upstream. Consult tests, docs/decisions and current callers to recover intent. Check for later corrections and superseding decisions.

Group each side's changes by what a person does. For each surviving fork feature, look for upstream work that solves the same problem under different names, or changes something it relies on. Walk the other direction too. Which fork paths should inherit a new upstream setting, constraint or convention? Include changed defaults, deleted hooks, moved ownership and cleanly merged files. File intersection alone misses these.

For each plausible interaction, jot down in scratch space the user's goal, old fork behavior, incoming behavior, expected combined outcome and how to prove it. Trace one action from entry point through state, persistence and side effects back to what the user sees. Ask what happens on undo, retry, reconnect and when another client opens the same item. Look for two sources of truth, controls that lie, duplicate background actions, and settings that only some paths respect.

## Reconcile by outcome

Run `git merge --no-ff --no-commit "$upstream"` on the integration branch. Inspect unmerged paths and all three index stages where present. Resolve by workflow across files. Avoid wholesale ours/theirs strategies. Regenerate derived files with the repo's tools after resolving their inputs.

- **Same need, equivalent coverage.** Route callers through upstream and remove superseded fork wiring, controls and redundant tests. Verify parity for the actual workflows, including saved data and automation. Different styling or implementation alone is little reason to maintain a fork.
- **Partial coverage.** Use the upstream concept as the single source of truth. Port only the missing behavior. For instance, upstream covered web downloads while the fork still needed a mobile action. Check each surface before retiring code.
- **Different needs that interact.** Preserve both and define an observable rule for how they compose. When upstream adds “auto-compaction off”, the fork's per-thread threshold must stay dormant while off. Test toggling back on with the saved threshold. Apply new upstream safeguards to fork paths and preserve fork constraints such as API quotas.
- **Distinct, independent needs.** Keep the fork behavior and adapt it to upstream's current extension points. Check it is still reachable. A passing test for an orphaned helper proves little.

Use the Jira integration as a warning. Two working link systems left tickets visible under “Branch and worktree” while “Linked issues” ignored them. The fix was to migrate links onto upstream's issue model and carry over priority, branch detection and sync. Test that linking through one entry point, viewing through another and unlinking all agree. See [the follow-up decision](../../../docs/decisions/2026-12-14-jira-links-onto-upstream-issues.md).

When replacing a model, account for old-only, new-only and mixed saved state. Preserve identifiers, prevent duplicates on replay and verify upgrades on disposable data. Keep compatibility where needed. Avoid silently losing data or dropping a unique workflow to simplify the diff.

## Prove and land

1. Inspect the staged result against **both** parents with `git diff --cached "$fork"` and `git diff --cached "$upstream"`. Against the fork, explain lost behavior. Against upstream, justify remaining customizations. Revisit the scratch list even if Git found zero conflicts. Check for unresolved paths, stray markers and unstaged fixes.
2. Run focused checks and exercise each interaction's predicted outcome, including the reverse path and a case where upstream should work unchanged. Follow AGENTS.md for real-client verification, relevant providers, local/remote modes, migrations and test selection. Use isolated test data. Never run the merged server against live userdata. Fix failures and repeat affected checks.
3. Commit the integration with both parents. Get a fresh review of the result for missed workflows, duplication and regressions. Address findings. Run `vp run check:changed` before pushing and verify its scope. Recheck fork main with `git pull --ff-only` in the clean main checkout. Confirm local main equals origin/main before landing so no unrelated local commits ride along. If the remote advanced, repeat the ancestry check, rebuild on the new tip if still needed and reverify. If it keeps moving, preserve the work and report the race. A plain rebase can discard the merge and its resolutions.
4. Follow the fork's landing rules. Merge the reviewed branch into main with `--no-ff`, verify both pinned commits are ancestors, push only main to origin and verify the remote contains the result. Never force a push. Clean up only this run's worktree and branch after success. Rollout requires a separate request.

For scheduled runs, follow the invocation's authorization and decision rules. Resolve ordinary ambiguities using evidence and the preferences above. If a required decision, unsafe migration or failed verification blocks landing, finish independent work, preserve the isolated branch and worktree, and report the precise blocker and recommended next step. Never publish a partial integration.

Report the target and resulting commits, what moved to upstream, what remains fork-specific and why, any visible behavior or migration changes, verification evidence and gaps, and whether the push succeeded.
