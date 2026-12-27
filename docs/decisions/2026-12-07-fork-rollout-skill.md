# Decisions: fork rollout skill

Org setting: version 1, section "default".
Personal loosenings in force: none.
No sign-off was needed: 0 Decide, 0 Confirm, 3 Notes.

### 1. The skill is committed in .agents/skills and merged into local main, not pushed

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** longevity
- **Work-up:** A. Commit it in .agents/skills (Claude reads it through the .claude/skills symlink) and merge into local main like the other fork work: every checkout and worktree gets it. B. Keep it uncommitted or on a side branch: nothing to undo, but new worktrees and the VM would not see it. A wins because the skill only helps if every session finds it. Undoing it is one revert.

### 2. The skill's deploy-server.sh is the canonical copy, and its result line reads the commit from the staged build

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** reliability
- **Work-up:** A. Keep the script in the skill, have stage-runtime.sh write .build-commit and the script read it, and copy it to both hosts: no hand edit per rollout. B. Keep hand-editing the commit into each host's copy with sed before each deploy, as on Dec 2: no script change. A wins because the hand edit was easy to forget and only affected the log line. The rolled-back message also now says to restore the database backup if the new build migrated it.

### 3. The MBP deploy starts in its own session (setsid) instead of plain nohup

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** reliability
- **Work-up:** A. Start it through python3 os.setsid so neither the service restart nor the agent session ending can signal it. B. Plain nohup and disown as on Dec 2, which worked because the agent's shell already had its own process group. A wins because it removes a dependency on how the agent harness groups processes, at no cost; going back is one line in SKILL.md.
