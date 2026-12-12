# Decisions: switching terminal environment replaces an unused shell

Org setting: version 1, section "default".
Personal loosenings in force: none.
No sign-off was needed: 0 Decide, 0 Confirm, 2 Notes.

### 1. A shell counts as used once a line has been entered in it, or when it reopened with restored history

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** correctness
- **Work-up:** A. The server sets `hasSubmittedInput` on the first write that contains a line break, and starts it true when the session restored earlier history: terminal query replies (cursor reports and similar) never contain a line break, so a shell nobody touched stays unused, and any command, even an empty Enter, makes it used. Text typed without pressing Enter is discarded when the shell is replaced. B. Use the server's existing `inputCount`: no new field, but terminal query replies raise it as soon as the shell starts, so no shell would ever look unused. C. Track usage only in the client: no contract change, but it is lost on reload and invisible to other devices. A wins because it is the only one that is both correct and shared. Undoing it means removing one optional field and its check.

### 2. Found in review: switching within one network round-trip of pressing Enter can still replace a shell that just started a command

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** correctness
- **Finding on:** entry 1
- **Work-up:** The client learns a shell is used from a server event, which arrives one round-trip after Enter (tens of ms locally, a few hundred over a tunnel). A. Leave it: reaching it means pressing Enter, opening the picker and choosing an entry inside that window, which a person clicking cannot realistically do. B. Also mark the shell used in the client when its own terminal sends a line break: closes the window for that client, at the cost of a second, client-side source of the same fact. A wins on simplicity given how unreachable the window is. Adding B later is about 20 minutes.
