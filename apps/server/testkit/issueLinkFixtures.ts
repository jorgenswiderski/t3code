import {
  IssueTrackerKind,
  ProjectId,
  type ThreadIssueLink,
  type ThreadIssueSync,
  type ThreadTicketLink,
  type ThreadTicketSnapshot,
} from "@t3tools/contracts";

export function makeLegacyTicketSnapshot(
  overrides: Partial<ThreadTicketSnapshot> = {},
): ThreadTicketSnapshot {
  return {
    title: "Fix login",
    statusName: "In Progress",
    statusCategory: "indeterminate",
    priority: { id: "2", name: "High" },
    rank: "0|i0000:",
    syncedAt: "2026-11-13T10:00:00.000Z",
    ...overrides,
  };
}

export function makeLegacyTicketLink(overrides: Partial<ThreadTicketLink> = {}): ThreadTicketLink {
  return {
    tracker: "jira",
    key: "PROJ-1",
    url: "https://acme.atlassian.net/browse/PROJ-1",
    source: "manual",
    linkedAt: "2026-11-13T09:00:00.000Z",
    snapshot: null,
    syncError: null,
    ...overrides,
  };
}

export function makeIssueSync(overrides: Partial<ThreadIssueSync> = {}): ThreadIssueSync {
  return {
    statusName: "In Progress",
    statusCategory: "indeterminate",
    priority: { id: "2", name: "High" },
    rank: "0|i0000:",
    syncedAt: "2026-11-13T10:00:00.000Z",
    ...overrides,
  };
}

export function makeJiraIssueLink(overrides: Partial<ThreadIssueLink> = {}): ThreadIssueLink {
  const key = overrides.key ?? "PROJ-1";
  return {
    tracker: IssueTrackerKind.make("jira"),
    host: "atlassian.net",
    scope: key.slice(0, key.lastIndexOf("-")),
    key,
    projectId: ProjectId.make("project:issue-sync"),
    url: `https://acme.atlassian.net/browse/${key}`,
    source: "manual",
    linkedAt: "2026-11-13T09:00:00.000Z",
    displayKey: key,
    title: "Fix login",
    ...overrides,
  };
}
