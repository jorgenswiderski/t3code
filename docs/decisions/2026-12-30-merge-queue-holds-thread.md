# Decisions: threads wait in Working while a pull request is in a merge queue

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
  No sign-off was needed: 0 Decide, 0 Confirm, 8 Notes.

### 1. Leaving the queue without merging wakes the agent, except right after a push or a removal made in T3 Code

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** correctness, taste
- **Work-up:** Asked for: the thread returns to the Inbox when the pull request merges or is kicked out. A. Also wake the agent on a kick-out, so it can say why; stay quiet when the exit follows a push or a removal in T3 Code within 5 minutes, since the cause is known. A real kick-out in those 5 minutes returns the thread without an explanation. B. Return the thread with no wake: the user has to find out why. C. Wake on every exit: a turn spent on what the user just did. A wins; the window is a constant.

### 2. A watch reads a queued Bitbucket pull request again on every sweep, about every 2 minutes

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** performance, correctness
- **Work-up:** Bitbucket does not say whether leaving a queue moves the update time that sweeps rely on. A. Read it each sweep while queued: about 30 requests an hour for each queued pull request, from the watch share of 120. With more than about four queued at once for long, watch updates slow down. B. Trust the update time: no extra requests, but a kick-out could go unseen for 6 hours. A wins; it can go once an exit is seen to move the update time. Routine sweeps, which run more often, still trust the update time.

### 3. The machine stays awake while a watched pull request is queued

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** taste
- **Work-up:** Applies only where keeping the machine awake is switched on. A. Count a queued pull request like other work a thread waits on. B. Let the machine sleep: the merge is noticed only when it wakes. A wins because the thread is shown as working; it is one condition in a query.

### 4. GitHub merge queues hold the thread too

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** correctness
- **Work-up:** The request was about Bitbucket. A. Both hosts through the same watch state: one behavior to explain. B. Bitbucket only: the same complaint stays on GitHub. A wins; it is one field in two queries. On self-hosted GitHub Enterprise, joining or leaving shows only when something else about the pull request changes.

### 5. Found in review: a kick-out notice already waiting behind a running turn is still delivered after a re-queue

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** correctness
- **Work-up:** Reported by a reviewer; not changed. A. Deliver it: the notice is true, and the agent checks the pull request before acting. B. Drop it when the pull request is queued again: saves one turn, but adds a second staleness rule to the wake queue. A wins as the case is rare and harmless.
- **Finding on:** entry 1

### 6. Found in review: joining the queue resets the five-minute quiet window

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** correctness
- **Work-up:** Reported by a reviewer; already built without it, now fixed. A. Forget earlier pushes and removals when the pull request joins the queue: a kick-out soon after "push, then queue" wakes the agent. B. Keep the window as it was: that common sequence would hide a real kick-out's reason. A wins.
- **Finding on:** entry 1

### 7. Found in review: self-hosted GitHub Enterprise now shows joining and leaving the queue on the next sweep

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** correctness
- **Work-up:** Reported by a reviewer; replaces the last sentence of entry 4. A. Always ask for the queue field: other queries every such server already receives ask for it too. B. Keep it conditional: protects no server, since GraphQL checks field names before the condition. A wins.
- **Finding on:** entry 4

### 8. Found in review: a pull request that only waits for the user's merge no longer keeps the machine awake

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** taste, correctness
- **Work-up:** Reported by a reviewer; older than this change. A. Skip such watches unless the pull request is queued: matches the rule that a wait on a person must not keep the machine awake. B. Leave it: a pull request left open for days keeps the machine awake for days. A wins; it is one condition in a query. A merge made while the machine sleeps is noticed when it wakes.
- **Finding on:** entry 3
