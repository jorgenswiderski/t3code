# Jira issues and priority

Jira tickets linked to a thread show up like any other linked issue, and their priority can sort
your inbox. Priority also works without Jira: you can set one on any thread.

Servers running an older version of T3 Code do not offer priority.

## Connect Jira

Connect Jira in **Settings → Source control & issues**, the same place as every other issue tracker.
See [Source control](./source-control.md#issues) for what a Jira connection offers.

- The connection belongs to the machine that runs the server. Each environment you use needs its own.
- T3 Code reads only the tickets the connection's account can see.
- The mobile app has no connection screen. Connect on web or desktop; mobile uses the server's
  connection.

If you used T3 Code's earlier Jira ticket links, nothing needs doing. The first time the server
starts after the update, it moves your existing ticket links and the Jira token you saved before onto
the new links and connection.

- Links to a ticket on a different Jira site than your connected one are not moved.
- If Jira is already connected in **Settings → Source control & issues**, your old token is left out.
  A token for a different site needs its own account there.
- A ticket you had unlinked after it was linked from a branch name stays unlinked.

## Link tickets

- An agent links the tickets it works on, given a key such as `PROJ-123` or a ticket link.
- A ticket key in a thread's branch name, such as `feature/PROJ-123-login`, is linked for you when
  the branch is set or changes.
- To link one yourself, use **Link to this thread** on the issue in **Issues**. That list shows only
  Jira projects bound to the T3 project in **Settings → Source control & issues**, so bind the Jira
  project first. Without a binding, agents and branch names still link tickets. See
  [Source control](./source-control.md#issues).

Linked tickets appear under **Issues** in **Linked items**, with the thread's other issues. Unlink
one the same way you unlink any issue. A ticket that came from the branch name stays unlinked, even
if the branch changes; linking it again yourself clears that.

A ticket T3 Code cannot read, because it was deleted, moved, or hidden from your account, counts for
nothing until it can be read again.

## Priority

The priority scale is your Jira site's own list, in its own order. Without Jira it is Highest, High,
Medium, Low, Lowest. When your servers have different scales, the inbox matches priorities by name, so
High on one server sorts with High on another.

A thread's priority comes from the first of these that applies:

1. The priority you set. Open the thread's menu or the command palette and choose **Priority**.
2. The highest priority among its linked tickets that are not Done.
3. The highest priority among its Done tickets, when no open ticket has one.
4. The agent's guess. Set your own priority to override it.

**Clear priority** removes both your priority and the agent's guess. A linked ticket's priority still
shows until you unlink the ticket or it loses its priority in Jira.

On mobile, touch and hold a thread in the list and choose **Priority**, or open **Priority** from the
thread's top bar.

A small arrow on a thread in the sidebar (or beside the pin in the mobile list) shows the priority.
On the web, hover it to see where it came from: **You**, **Jira** with the ticket, or **Agent guess**.
On mobile, a screen reader announces the same. A priority you set or the agent guessed that is not on
the current scale, for example after you connect a different Jira site, shows with a dashed icon until
you pick a new one or clear it.

### Priority glyphs

To change which arrow a priority shows, choose **Priority glyphs…** at the end of a thread's
**Priority** menu, or in **Settings → General** next to **Inbox order**. Both are on web and desktop.
**Automatic** follows the priority's Jira icon, then its name, then its place in the list. **No glyph**
hides the arrow for that priority. The tooltip still names it.

## Inbox order

To list your inbox by priority, set **Settings → General → Inbox order** to **Priority**. Within a
priority, threads with work underway come first: the ticket that sets the priority is In Progress or
Done, or, for a priority you or the agent set, any linked ticket is. Then threads follow their Jira
board rank, then the one that came back to you most recently (in **Working**, the one you messaged
most recently).
Threads with no priority come last, and pinned threads stay on top. On mobile, **Inbox order** is in
**Settings → General** and in **Arrange threads**. See
[Working with threads](./thread-sidebar.md#working-section-beta).

## Freshness

T3 Code refreshes linked tickets about every two minutes. When Jira cannot be reached, the last known
data stays on screen.
