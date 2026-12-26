---
name: integrating-upstream-changes
description: Merge upstream T3 Code changes into Jorgen's fork on demand or on a schedule. Resolve Git conflicts, reconcile overlapping features and verify interactions even when Git merges cleanly.
---

# Integrate upstream changes

Preserve what the user can accomplish. Prefer upstream's maintained implementation when it covers that need. Keep the smallest fork extension that still earns its maintenance cost.

## Pin the inputs

Read the fork's AGENTS.md before merging. Verify origin is jorgenswiderski/t3code and upstream is pingdotgg/t3code. Fetch origin/main. Use the requested upstream ref or resolve the latest stable release with `gh api repos/pingdotgg/t3code/releases/latest --jq .tag_name`. Fetch that exact ref from upstream and pin `git rev-parse 'FETCH_HEAD^{commit}'`. Never fall back to a branch tip on lookup failure.

Record the fork and upstream SHAs as `$fork` and `$upstream`. If `git merge-base --is-ancestor "$upstream" "$fork"` succeeds, report the no-op and finish. Check existing worktrees and branches for a sync in progress. Leave active runs alone. Resume interrupted work only after verifying ownership, inputs and Git state. Otherwise start an isolated local branch from `$fork` under the main checkout's `.claude/worktrees/`.

## Find conflicts Git cannot see

From the merge base, inspect **both** diffs with rename detection. Include older fork features still present after previous syncs. Use first-parent history, release notes, tests, current callers and relevant decisions to recover intent.

Group changes by what a person does. For each fork workflow, look for upstream features solving the same problem under different names or changing its dependencies. Also work backwards from upstream changes. Which fork paths should inherit a new setting, safeguard or convention? Include cleanly merged files and features that share no files.

For each plausible interaction, write down the user's goal, what each side does, the expected combined outcome and how to prove it. Trace the action from entry point through persisted state and side effects back to what the user sees. Consider undo, reconnect and other clients. Look for duplicate actions, contradictory controls and unreachable behavior.

## Reconcile by outcome

Run `git merge --no-ff --no-commit "$upstream"` on the integration branch. Resolve each workflow as a whole, including related files outside Git's conflict list. Regenerate derived files after resolving their inputs.

- **Equivalent coverage.** Move callers to upstream. Remove superseded wiring, controls and redundant tests once parity is verified.
- **Partial coverage.** Extend upstream only where a real gap remains. Check each surface separately.
- **Interacting features.** Define an observable rule for how they compose. Check which settings take precedence and what happens when the user changes them back.
- **Independent behavior.** Adapt it to upstream's current extension points and verify users can still reach it.

For example, suppose upstream adds reminders and the fork already has alarms with snooze. Even if Git merges cleanly, two schedulers could fire twice. Use upstream's reminder model and scheduler, carry over snooze, and migrate existing alarms. On disposable data, test old, new and mixed records. Retry the migration. Verify a snoozed reminder fires once at the deferred time and a cancelled one never fires.

Keep the root `CLAUDE.md` deleted, even if upstream changes it. Claude Code loads AGENTS.md by itself, and a root `CLAUDE.md` stops it loading nested AGENTS.md files. If upstream adds instructions there, move the ones the fork needs into AGENTS.md.

## Verify and land

Review the staged result with `git diff --cached "$fork"` for lost behavior and `git diff --cached "$upstream"` for remaining customizations. Exercise the predicted outcomes, reverse paths and an unaffected upstream case. Follow AGENTS.md for focused checks and real-client verification.

Commit with both parents. Ask a fresh reviewer to challenge missed interactions and unnecessary complexity. Look for bloat, duplicated logic, special cases fitted to one example and abstractions without a current need. Resolve findings. Run `vp run check:changed "$fork"` on the integration branch. The default can select upstream/main and miss incoming changes.

Follow the fork's landing rules in AGENTS.md. Before landing, confirm clean local main matches refreshed origin/main. If the remote advanced, repeat the ancestry check and rebuild on the new tip if needed. Reverify the result. A plain rebase can discard the merge and its resolutions. Verify both pinned inputs are ancestors before pushing and confirm the remote contains the result afterwards.

If a push is rejected, fetch again. Retry only if safe without rewriting main or publishing unrelated commits. Otherwise preserve the reviewed work and report the local and remote SHAs.

If a required decision, unsafe migration, concurrent changes or failed verification blocks landing, preserve the isolated work and report the blocker and recommended next step. Never publish a partial integration.

Report the target and resulting commits, what moved upstream, what remains fork-specific and why, visible changes, migration effects, verification evidence and gaps and push status.

## Fedora automation

The [workflow definition](workflows/fork-release.ts) runs on Fedora as a reviewed copy at `~/.t3/workflows/fork-release.ts`. Keep the installed copy independent of upstream checkouts. Preserve versions with unfinished runs when updating it.

- `fork-weekend` starts `fork-integrate` once per Friday evening through Sunday. To recheck immediately, run `t3 workflow start fork-integrate --key "sync-$(date +%s)"`.
- During the reconciliation step, checkpoint only on the local pending branch. Return individual blockers to the workflow. The separate landing step owns review, verification and pushing. A blocked or failed run never grants permission to land.
- `fork-decision` owns one Inbox discussion and waits indefinitely for an explicit answer. Use the workflow's Resume action after fixing a failed step. A stopped integration needs a fresh integration run.
- For a release of committed main alone, run `t3 workflow start fork-publish --key "release-$(date +%s)"`. This never includes unmerged work.
