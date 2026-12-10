# Decisions: fork rollout keeps one backup per host

Org setting: version 1, section "default".
Personal loosenings in force: none.
No sign-off was needed: 0 Decide, 0 Confirm, 2 Notes.

### 1. The deploy scripts prune older backups themselves, not only the skill text

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** reliability
- **Work-up:** A. deploy-server.sh and swap-desktop.sh delete older backups of their kind after a successful step, and the skill says so: holds even for the MBP server deploy, which ends the agent's session before any cleanup step can run. B. Only change the skill's cleanup guidance: no script change, but the MBP host would keep two backups until a later session remembered to prune. A wins because B can't be followed on the MBP. Failed or rolled-back steps prune nothing, so recovery backups survive. Undoing it is one revert.

### 2. "One backup per host" means one of each kind: the server backup and, on the MBP, the desktop app backup

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** reliability
- **Work-up:** A. Keep the newest server backup (database plus old runtime) and the newest desktop-* app backup: each restores something different. B. Keep a single backup in total on the MBP: a desktop swap would delete the server's database backup, or the reverse. A wins because each kind is the only way back for its own step. Switching to B is a small script change.
