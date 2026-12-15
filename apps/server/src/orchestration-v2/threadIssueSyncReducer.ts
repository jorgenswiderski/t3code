import {
  branchTicketKeys,
  IssueTrackerKind,
  jiraBrowseUrl,
  type OrchestrationV2AppThread,
  type OrchestrationV2InternalCommand,
  type PriorityRef,
  type ProjectId,
  type ThreadIssueKey,
  type ThreadIssueLink,
  type ThreadPriority,
  type ThreadTicketLink,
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

export type ImportLegacyCommand = Extract<
  OrchestrationV2InternalCommand,
  { readonly type: "thread.issue.import-legacy" }
>;

const JIRA = IssueTrackerKind.make("jira");

/** The import and the sync share this, so an imported link is one the sync reads. A URL that fails to parse matches no site. */
export const hostnameOf = (url: string): string | null =>
  URL.parse(url)?.hostname.toLowerCase() ?? null;

/**
 * Upstream names a Jira issue by key alone, so a link on another site is never imported: it would
 * read as the connected site's issue.
 */
export function legacyTicketLinksToIssueLinks(input: {
  readonly links: ReadonlyArray<ThreadTicketLink>;
  readonly projectId: ProjectId;
  readonly siteOrigin: string;
}): {
  readonly links: ReadonlyArray<ThreadIssueLink>;
  readonly dismissedKeys: ReadonlyArray<string>;
  readonly skippedOtherSite: number;
} {
  const siteHost = hostnameOf(input.siteOrigin);
  const links: ThreadIssueLink[] = [];
  const dismissedKeys: string[] = [];
  let skippedOtherSite = 0;
  for (const link of input.links) {
    const key = link.key;
    if (link.source === "branch-dismissed") {
      if (!dismissedKeys.includes(key)) dismissedKeys.push(key);
      continue;
    }
    const url = link.url ?? jiraBrowseUrl(input.siteOrigin, key);
    if (siteHost === null || hostnameOf(url) !== siteHost) {
      skippedOtherSite += 1;
      continue;
    }
    const snapshot = link.snapshot;
    links.push({
      tracker: JIRA,
      host: "atlassian.net",
      scope: key.slice(0, key.lastIndexOf("-")),
      key,
      projectId: input.projectId,
      url,
      source: link.source === "manual" ? "manual" : "agent",
      linkedAt: link.linkedAt,
      displayKey: key,
      title: snapshot?.title.trim() || key,
      ...(snapshot === null
        ? {}
        : {
            sync: {
              statusName: snapshot.statusName,
              statusCategory: snapshot.statusCategory,
              priority: snapshot.priority,
              rank: snapshot.rank,
              syncedAt: snapshot.syncedAt,
            },
          }),
      ...(link.syncError === null ? {} : { syncError: link.syncError }),
    });
  }
  return { links, dismissedKeys, skippedOtherSite };
}

/** The incoming links an import appends: those not already linked, first of each key. */
export function linksToAppend(
  existing: ReadonlyArray<ThreadIssueLink>,
  incoming: ReadonlyArray<ThreadIssueLink>,
): ReadonlyArray<ThreadIssueLink> {
  const appended: ThreadIssueLink[] = [];
  for (const link of incoming) {
    const present = (other: ThreadIssueLink) => threadIssueKeysEqual(other, link);
    if (!existing.some(present) && !appended.some(present)) appended.push(link);
  }
  return appended;
}

/** Runs once per thread: an imported thread comes back by reference. Legacy `ticketLinks` stay. */
export function importLegacyTicketLinks(
  thread: OrchestrationV2AppThread,
  command: ImportLegacyCommand,
): OrchestrationV2AppThread {
  if (thread.ticketLinksImportedAt !== undefined) return thread;
  const issues = [...(thread.issues ?? []), ...linksToAppend(thread.issues ?? [], command.links)];
  const dismissed = [...(thread.dismissedBranchIssueKeys ?? [])];
  for (const key of command.dismissedKeys) {
    const upper = key.trim().toUpperCase();
    if (!dismissed.includes(upper)) dismissed.push(upper);
  }
  return {
    ...thread,
    ...(issues.length > 0 || thread.issues !== undefined ? { issues } : {}),
    ...(dismissed.length > 0 || thread.dismissedBranchIssueKeys !== undefined
      ? { dismissedBranchIssueKeys: dismissed }
      : {}),
    ticketLinksImportedAt: command.importedAt,
  };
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
