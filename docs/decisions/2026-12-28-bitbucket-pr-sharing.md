# Decisions: merge Bitbucket pull requests from T3 without write access on the agent VM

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

### 1. Merge through the Mac's T3 server instead of giving the VM a write token

- **Level:** Confirm
- **Status:** open: not yet answered
- **Stakes touched:** data and exposure, reliability
- **Work-up:** T3 on argus-indigo-host runs as the same user as its agents, so any token its server can merge with, they can merge with too. A. Merge through the Mac: pull request sharing sends the user's click from the T3 app to the Mac's server, whose token already exists; the VM keeps its read-only token. It needs Bitbucket support in the fork, a T3 update on both machines, and an address for the VM other than the `127.0.0.1` tunnel. The buttons fail while the Mac is asleep or offline. It does not protect the token from agents on the Mac, which could already use it. B. A separate merge service on the VM, under its own user, with a passkey for each merge: works with the Mac asleep, but it is a new service holding a write token, and a gap in its approval check lets agents merge. A wins: it adds no token and nothing new to secure.
- **Status:** accepted by Jorgen Swiderski (2026-12-28)

### 2. Send writes past a machine whose token is read-only

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** reliability
- **Work-up:** Found in review: from a phone or through the VM's `127.0.0.1` tunnel, the app tried the VM's read-only token first, and a refused merge is not retried elsewhere. A. The server reports that Bitbucket lists its token without pull request write, and the app then tries it last: works on every connection, and an unrecognised permission list changes nothing. B. Require another address for the VM: no code, but merging from a phone still fails. A wins; it is an optional field, cheap to remove. This replaces entry 1's need for an address other than the tunnel.

### 3. Keep "viewed" file marks on the pull request's own machine

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** correctness
- **Work-up:** Bitbucket has no viewed marks, so each T3 server stores its own. A. Never route them: one set of marks per pull request. B. Route them like other actions: marks split between machines and seem to vanish when one is offline. A wins.

### 4. Found in review: a read-only token can still comment

- **Finding on:** entry 1
- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** data and exposure
- **Work-up:** Bitbucket's published API spec asks only for `read:pullrequest:bitbucket` to write, edit, delete or resolve comments and tasks, so agents on argus-indigo-host can already comment as the token's owner. They cannot merge, approve, decline or edit. A. Keep the token and say so in the docs: no change from today. B. Take pull request access off the VM's token: agents there can no longer comment, but the VM can no longer read pull requests itself. A wins: the goal was to keep merging away from agents, and B is a token swap away.
