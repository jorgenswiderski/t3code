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
