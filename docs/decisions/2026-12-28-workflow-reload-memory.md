# Decisions: stop workflow reloads from filling the server's memory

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

No sign-off was needed: 0 Decide, 0 Confirm, 1 Notes.

### 1. Load workflow files with T3's own module loader instead of Node's

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** reliability, correctness, longevity
- **Work-up:** Node keeps every ES module it imports until the process ends, in every released version, so a reload can only be freed if Node does not hold the module. A. Rewrite each local file into a function (`acorn` and `eslint-scope`, two small JavaScript packages) and leave resolving and packages to Node: memory is released on every way of starting the server, but T3 must keep matching Node's import and export rules. B. Node's `vm.SourceTextModule`: Node's own rules, but it needs an experimental start flag, which a server started with `npx t3` or from source does not have. C. Bundle each file to CommonJS with esbuild: released too, but it ships a native program per platform and has no top-level await. D. Share unchanged modules between loads: slower growth, not an end to it. A wins; undoing it is one revert. The independent review of the change also reported this choice.
