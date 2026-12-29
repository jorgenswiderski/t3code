# Decisions: background work stays within Bitbucket's request limit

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
  No sign-off was needed: 0 Decide, 0 Confirm, 11 Notes.

### 1. Each server's scheduled Bitbucket reads get a fixed hourly share: 150 for routine sweeps, 200 for watched pull requests

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** reliability, performance
- **Work-up:** Bitbucket allows about 1,000 requests an hour per user, shared by every server, agent and script that user runs. A. Two separate shares per server: two servers use at most about 700 an hour, and people and agents are never refused by the budget. B. One shared bucket: simpler, but in simulation watched pull requests starved routine sync (15 of 30 pull requests synced). C. Only poll less often: no ceiling, so the load grows with the number of threads. A wins. A third server on the same account would need smaller shares. Both numbers are constants in `BitbucketApi.ts`.

### 2. On hosts with a small quota, a linked branch is looked up every 15 minutes, not on every sweep

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** correctness, performance
- **Work-up:** A. Every 15 minutes on Bitbucket only: a merge made on Bitbucket's own site can show up to 15 minutes late when nobody has the thread open or watches the pull request. B. Every sweep: current sooner, at a cost that grows with the number of threads. C. Every 15 minutes on all hosts: slows GitHub, which has quota to spare. A wins; undoing it is one provider flag.

### 3. On hosts with a small quota, the 30-second checks poll is off

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** performance, taste
- **Work-up:** A. Leave running checks to the watch sweep: a result is noticed after about 2 minutes. B. Keep the 30-second poll: faster, but one running pipeline uses a large part of the quota. A wins; undoing it is the same flag as entry 2.

### 4. Sweeps reuse what rarely changes: diff size and conflicts for 2 hours, comments and commits for up to 10 minutes while the update time has not moved

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** correctness, performance
- **Work-up:** A. Reuse with those limits: new comments and approvals move Bitbucket's update time within about a second (checked on 12 pull requests), so they are still seen. Whether comment edits and thread resolutions move it is unconfirmed, so one made outside T3 Code can show up to 10 minutes late; one made through the server drops the kept copy. B. Read everything each time: always current, several times the requests. A wins; each limit is a constant.

### 5. Found in review: a settlement group whose lookup fails counts as read

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** reliability
- **Work-up:** Reported by a reviewer, not built at that point. A. Count it as read, unless the budget refused it: failing groups move to the back of the queue. B. Leave it unread: groups that always fail go first in every sweep and can starve the rest when the share is low. A wins; it is one line.
- **Finding on:** entry 1

### 6. Sweeps read one list of moved pull requests, then only those that moved (replaces entries 2, 3 and 4)

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** performance, correctness
- **Work-up:** Asked for by Jorgen Swiderski on 2026-12-29: ten times fewer requests without losing freshness where it matters. A. Poll Bitbucket's list of the user's 50 last updated pull requests, about once a minute while something is watched and every 3 minutes otherwise, and read a pull request only when its update time moves. In simulation 1,065 requests an hour became 186, and 1,985 became 253 with twice the watches and changes, while watched updates showed within a minute instead of up to 8. B. Webhooks: no polling, but each repository's administrator must add one, and T3 would need a public address. C. A central service that polls for every server: fewest requests, but one more thing to run. A wins. It relies on comments, reviews, pushes, merges, resolved threads and finished builds moving the update time, which held on every pull request checked live. A build status posted by another tool is unverified, so running checks are read again after 10 minutes. The 30-second checks poll is back, and entry 2's slower branch lookups and entry 4's shorter limits are gone.

### 7. Pull requests other people opened are followed through one list per repository, every 2 minutes when watched and every 14 otherwise

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** performance, correctness
- **Work-up:** Bitbucket's user list holds only that user's own. A. A list per repository, polled less often. B. Read each one as before: current, but the cost grows with their number. A wins; the intervals are constants. An access token has no user, so it uses these lists for everything.

### 8. Each server's shares drop to 80 routine and 120 awaited requests an hour, with a burst of 150 each (changes entry 1)

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** reliability
- **Work-up:** A. Lower shares: three servers use at most about 600 an hour in steady use, more in the hour after a restart. B. Keep 150 and 200: three servers could use the whole limit. A wins. A sweep that spends its share waits and people are never refused.

### 9. Workflows get `pullRequests.follow`, which reads through the same list, and pull request waits use it after their first look

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** dependents, longevity
- **Work-up:** Suggested by Jorgen Swiderski for workflows that poll many pull requests. A. A second call beside `read`: a workflow says when a copy up to 2 minutes old will do, and `read` stays fresh. B. Make `read` itself shared: no new call, but a workflow that has just pushed could act on the old checks. A wins. The pull request's reviews and base commit are new optional fields on the detail.

### 10. Found in review: checks are read again 1, 2, 4 and 8 minutes after an update, and a fresh read is never answered with a sweep's copy

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** correctness, performance
- **Work-up:** Reported by a reviewer, not built at that point: a build that starts after its push moves nothing, so a watch could miss it, and a sweep could keep an older copy than a person had just read. A. Fix both before merging, and read failed checks of a watched pull request every 10 minutes so that a rerun shows: about 20 more requests an hour in simulation. B. Merge first and fix later: fewer requests, but a watch could report passed checks for the commit before a push. C. Read checks every minute for 10 minutes: in simulation it used up the watched share, and updates came up to 6 minutes late. A wins; the spacing is a constant. Pages still show the last known state for a moment while they refresh, as before. A rerun started on Bitbucket's own site that fails again within 10 minutes wakes no watch.
- **Finding on:** entry 6

### 11. Found in review: a rerun makes T3 read again only the pull request it was started from, not others that share its build

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** correctness, performance
- **Work-up:** Reported by a reviewer; already built. A. Per pull request: a second pull request from the same commit can show the old failure until its update time moves, or about 10 minutes when it is watched. B. Also drop the held checks of every pull request with the same head commit: closes that gap for a few more requests and more bookkeeping. A wins, because two open pull requests from one commit are rare and the delay ends by itself.
- **Finding on:** entry 10
