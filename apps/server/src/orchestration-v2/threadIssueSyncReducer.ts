import {
  branchTicketKeys,
  type OrchestrationV2AppThread,
  type OrchestrationV2InternalCommand,
  type PriorityRef,
  type ThreadIssueKey,
  type ThreadIssueLink,
  type ThreadPriority,
  threadIssueKeysEqual,
  threadIssueSyncsEqual,
} from "@t3tools/contracts";

export type ThreadIssueLinkSyncResult = Extract<
  OrchestrationV2InternalCommand,
  { readonly type: "thread.issue-link.sync" }
>["result"];

export function syncThreadIssueLinks(
  links: ReadonlyArray<ThreadIssueLink>,
  input: {
    readonly key: ThreadIssueKey;
    readonly observedAt: string;
    readonly result: ThreadIssueLinkSyncResult;
  },
): ReadonlyArray<ThreadIssueLink> {
  const index = links.findIndex((link) => threadIssueKeysEqual(link, input.key));
  const link = links[index];
  if (link === undefined) return links;
  if (link.sync !== undefined && Date.parse(input.observedAt) < Date.parse(link.sync.syncedAt)) {
    return links;
  }
  const next = nextLink(link, input.result);
  if (next === link) return links;
  return links.map((existing, position) => (position === index ? next : existing));
}

function nextLink(link: ThreadIssueLink, result: ThreadIssueLinkSyncResult): ThreadIssueLink {
  if (result.type === "unreachable") {
    return link.syncError === result.syncError ? link : { ...link, syncError: result.syncError };
  }
  if (
    link.syncError === undefined &&
    link.title === result.title &&
    link.sync !== undefined &&
    threadIssueSyncsEqual(link.sync, result.sync)
  ) {
    return link;
  }
  const { syncError: _syncError, ...rest } = link;
  return { ...rest, title: result.title, sync: result.sync };
}

/** Unlinking a Jira key the branch names dismisses it; an explicit link of it undismisses. Returns `next` by reference when nothing changes. */
export function applyBranchDismissal(
  before: OrchestrationV2AppThread,
  command: { readonly type: "thread.issue.link" | "thread.issue.unlink" } & ThreadIssueKey,
  next: OrchestrationV2AppThread,
): OrchestrationV2AppThread {
  if (command.tracker !== "jira") return next;
  const key = command.key.trim().toUpperCase();
  const dismissed = before.dismissedBranchIssueKeys ?? [];
  if (command.type === "thread.issue.link") {
    return dismissed.includes(key)
      ? { ...next, dismissedBranchIssueKeys: dismissed.filter((entry) => entry !== key) }
      : next;
  }
  const unlinked = (before.issues ?? []).some((link) => threadIssueKeysEqual(link, command));
  if (!unlinked || dismissed.includes(key) || !branchTicketKeys(before.branch).includes(key)) {
    return next;
  }
  return { ...next, dismissedBranchIssueKeys: [...dismissed, key] };
}

export function setThreadPriorityValue(
  priority: ThreadPriority,
  input: { readonly source: "user" | "agent"; readonly priority: PriorityRef | null },
): ThreadPriority {
  // The user's clear also drops the agent's guess, so the thread can return to no priority.
  if (input.source === "user" && input.priority === null) {
    return priority.user === null && priority.agent === null
      ? priority
      : { user: null, agent: null };
  }
  const current = priority[input.source];
  const next = input.priority;
  const same =
    current === null || next === null
      ? current === next
      : current.id === next.id && current.name === next.name;
  return same ? priority : { ...priority, [input.source]: next };
}
