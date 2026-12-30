# Decisions: the Mac server deploy survives the restart it causes

Org setting: version 1, section "default".
Personal loosenings in force:

- cost: ask less ("Only the expensive ones", 2026-12-21)
- performance: ask less ("Only the expensive ones", 2026-12-21)
- taste: ask less ("Only the expensive ones", 2026-12-21)
- correctness: ask less ("Only the expensive ones", 2026-12-21)
- reliability: ask less ("Only the expensive ones", 2026-12-21)
- data and exposure: ask less ("Only the expensive ones", 2026-12-21)
- longevity: ask less ("Only the expensive ones", 2026-12-21)
- dependents: ask less ("Only the expensive ones", 2026-12-21)
  No sign-off was needed: 0 Decide, 0 Confirm, 2 Notes.

### 1. In mac mode, deploy-server.sh hands itself to launchd (replaces entry 3 of 2026-12-07-fork-rollout-skill.md)

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** reliability
- **Work-up:** A. The script writes a one-shot launchd job and returns: T3 never sees it as the agent's process, so the health check and rollback run whoever starts it. B. Keep the setsid command from 2026-12-07: T3 now also kills detached jobs when the agent's CLI exits, which stopped the deploy on 2026-12-28 right after the restart. C. Put the launchd call in SKILL.md only, as Fedora does with systemd-run: no script change, but launchd needs a plist, so the command would be long and easy to get wrong. A wins. In a test with throwaway home folders the old script stopped at the restart and the new one finished both an update and a rollback.

### 2. The scripts read the runtime version from the host instead of a default in the script

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** reliability
- **Work-up:** A. Default to activeVersion in service-state.json, and stop when it is missing: nothing to update at the next release. B. Change the default from 0.0.45 to 1.0.2: one word, but it goes stale again. A wins; going back is one line per script.
