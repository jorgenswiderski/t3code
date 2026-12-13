# Decisions: fix three upstream Antigravity Auto bugs (#51189, #40127, #51355)

Org setting: version 1, section "default".
Personal loosenings in force: none.

### 1. In Auto, calls to user-added MCP servers follow the shared ACP policy

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** data and exposure (permissions)
- **Work-up:** Fixes pingdotgg/t3code #51189, which Jorgen Swiderski asked to have fixed. A. Allow them in Auto when no approval policy (`on-request`, `untrusted`) asks and the sandbox doesn't deny, the same gate T3's own MCP tools use: matches the issue and how Claude and Codex treat MCP in Auto. B. Also allow them in Auto-accept edits: wider than the bug. C. Keep asking: Auto stays unusable for unattended threads. A. A request counts as an MCP call only when it names its server (`Run mcp_<server>_<tool>`, or `MCP Tool <tool>` with a `ServerName`). Upstream has no fix to port; its one PR (#49916) was closed unmerged. Reported by a subagent; built.

### 2. In Auto, file reads follow the shared rule (reads never ask unless the sandbox denies them)

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** data and exposure (permissions)
- **Work-up:** Fixes pingdotgg/t3code #40127, which Jorgen Swiderski asked to have fixed. agy's Auto never reviews file reads, so T3's "agy already reviewed it, ask the user" premise is false for them, and Auto asked about reads that Supervised and Auto-accept edits allow. A. Read kinds follow the shared policy, except requests whose subject is a shell command, which keep asking. B. Upstream's open PR #40303: exempts any `kind: "read"`, so a shell command agy labels as a read would run in Auto without asking. C. Keep asking. A: the narrowest fix, granting nothing beyond what Supervised already allows. This includes reads anywhere on disk the sandbox allows, as in every other mode. Reported by a subagent; built.

### 3. A read-kind MCP call under an explicit approval policy still asks in Auto

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** data and exposure (permissions)
- **Work-up:** The MCP rule (entry 1) is checked before the read rule (entry 2). A. Under `on-request` or `untrusted`, an MCP call asks even when agy labels it a read. B. Let it take the read rule and run: an MCP call could get past an explicit approval policy just by being labelled a read. A, the safer answer, and it doesn't depend on the order of the two rules. Reported by a subagent; built.

### 4. T3's own `tool_call` with a missing or unknown target now runs unasked in Auto

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** data and exposure (permissions)
- **Work-up:** A side effect of entry 1: it is a call to a named MCP server. A. Accept it: T3's MCP endpoint enforces its own scopes, and Auto-accept edits still asks. B. Exclude T3's server from the new rule: more code for a case T3's server already guards. A. Reported by a subagent; built.

### 5. The user's machine-wide agy grants stay out of T3's private agy profile

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** data and exposure (permissions)
- **Work-up:** A comment on #51189 points out that T3's private agy profile never receives the user's `globalPermissionGrants` or `allowNonWorkspaceAccess`. A. Treat it as a separate issue: those settings change agy's own decisions in every runtime mode, and importing them widens permissions across modes, which needs its own decision. B. Fix it here: not needed for #51189, since user MCP calls in Auto run without them after entry 1. A. Reported by a subagent; not built.

### 6. Found in review: a shell command titled like an MCP call could skip the Auto approval card

- **Finding on:** entry 1
- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** data and exposure (permissions)
- **Work-up:** MCP detection rejected only agy's `CommandLine` field. A command whose text is exactly `Run mcp_x`, sent under `command_line`, `commandLine` or `command`, or as a command subject, would have been allowed in Auto. A. Reject every command field agy uses and command subjects (an MCP tool with an argument named `command` then still asks, the safe direction). B. Leave it: unlikely in practice, but the old T3-only check's gap would now cover any server name. A, built. The re-check found the same gap in the older check for T3's own MCP tools (there in Auto-accept edits too); one shared guard now covers both. Left as found: names containing `.` or a proxied tool name containing `-` don't match the MCP titles and keep asking (fails safe); the read rule has no command-field guard, matching Supervised and Auto-accept edits.
