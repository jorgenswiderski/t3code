# Decisions: waiting threads that need the user leave Working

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
  No sign-off was needed: 0 Decide, 0 Confirm, 3 Notes.

### 1. The agent marks the thread itself as needing the user, and the mark holds until they answer

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** taste, correctness
- **Work-up:** A. A mark on the thread, shown through the existing "Needs you" status: works beside any wait (PR watch, delegate, command) and survives later wake turns; relies on the agent to set it. B. Take watched PRs out of Working: also surfaces threads that only wait. C. Detect questions in the reply text: no agent cooperation, but guesses wrong in both directions. D. Make agents repeat the question every turn: already tried and reverted. A wins because only the agent knows whether it needs an answer. Undoing it is a revert; the field is optional.

### 2. Only Claude, Cursor and OpenCode agents are told to set the mark

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** correctness
- **Work-up:** A. The three providers that already get the background-wait instruction: covers 360 of the 365 main threads created on the author's Mac in the two weeks before 2026-12-28. B. Every provider: spends instruction budget on each turn of agents that were never tested with it. A wins; adding a provider later is one line in its adapter plus an eval run.

### 3. Stop dismisses an open question, and a later question does not end a snooze

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** taste
- **Work-up:** Stop: A. dismisses it when no turn is running, so there is a way out without answering. B. keeps it until the user writes: the thread could only be cleared by settling. Snooze: A. a repeated mark keeps its first time, so an agent marking every turn cannot re-alert or end a snooze. B. each mark counts as new: a second, different question ends the snooze, and so does every repeat. A wins for both; each is a small condition to change.
