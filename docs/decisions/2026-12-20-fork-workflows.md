# Decisions: Weekend integration and private fork releases

Org setting: version 1, section "default".
Personal loosenings in force: none.

### 1. Run weekly with weekend catch-up

- **Level:** Decide
- **Status:** approved by Jorgen Swiderski (1A, 2026-12-20)
- **Stakes touched:** cost, reliability
- **Work-up:** Start Friday at 6 PM Central. If Fedora misses the slot, check through Sunday. Starting on Monday could interrupt the workweek. A missed weekend can wait for the next one.

### 2. Share publication between weekly and manual runs

- **Level:** Decide
- **Status:** approved by Jorgen Swiderski (2C, 2026-12-20)
- **Stakes touched:** release control, cost
- **Work-up:** Run the same publisher after integration and on demand for committed main. This avoids building every merge and lets a needed fix ship before Friday. Review confirmed that the manual entry point must coexist with automatic publication.

### 3. Keep one Inbox discussion per unresolved decision

- **Level:** Decide
- **Status:** approved by Jorgen Swiderski (3B and subsequent discussion, 2026-12-20)
- **Stakes touched:** correctness, autonomy
- **Work-up:** Keep local integration work across weeks. Continue independent work while decisions remain open. Apply explicit answers promptly and retire obsolete questions with reasons. A blocking wait in the integration run would prevent the following week from reassessing the same topic.

### 4. Recover after interruption

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** reliability, correctness, cost
- **Work-up:** The workflow inherits the fork's private publication and continuity requirements. An hourly calendar check on Fedora uses no model. Store the original activation date and a weekly key so a reload does not cause a duplicate or skip catch-up. Review caught the need to retry Inbox creation, look up the thread again on cancellation and retain answered decisions through a failed landing. Keep the answers until the remote includes the checkpoint. No repository stakes file defines these assumptions.
