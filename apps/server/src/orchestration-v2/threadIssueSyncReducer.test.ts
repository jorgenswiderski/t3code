import { describe, expect, it } from "@effect/vitest";
import {
  IssueTrackerKind,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationV2AppThread,
  type ThreadIssueLink,
  type ThreadPriority,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

import { makeIssueSync, makeJiraIssueLink } from "../../testkit/issueLinkFixtures.ts";
import {
  applyBranchDismissal,
  setThreadPriorityValue,
  syncThreadIssueLinks,
} from "./threadIssueSyncReducer.ts";

describe("syncThreadIssueLinks", () => {
  const S = "2026-11-13T10:00:00.000Z";
  const later = "2026-11-13T10:05:00.000Z";
  const link = makeJiraIssueLink();
  const synced = makeJiraIssueLink({ sync: makeIssueSync({ syncedAt: S }) });
  const other = makeJiraIssueLink({ key: "OTHER-9" });
  const keyOf = ({ tracker, host, scope, key }: ThreadIssueLink) => ({ tracker, host, scope, key });
  const syncedResult = (title = "Fix login", overrides: Parameters<typeof makeIssueSync>[0] = {}) =>
    ({ type: "synced", title, sync: makeIssueSync(overrides) }) as const;
  const unreachable = (syncError: "not_found" | "forbidden") =>
    ({ type: "unreachable", syncError }) as const;
  type Result = Parameters<typeof syncThreadIssueLinks>[1]["result"];

  it.each<[string, ReadonlyArray<ThreadIssueLink>, string, Result]>([
    ["no link", [other], later, syncedResult()],
    [
      "an older observation never overwrites a newer one",
      [synced],
      "2026-11-13T09:59:00.000Z",
      syncedResult("Other"),
    ],
    ["re-reading unchanged data", [synced], later, syncedResult("Fix login", { syncedAt: later })],
    [
      "unreachable is recorded once",
      [{ ...link, syncError: "forbidden" }],
      later,
      unreachable("forbidden"),
    ],
  ])("returns the input by reference for %s", (_label, links, observedAt, result) => {
    expect(syncThreadIssueLinks(links, { key: keyOf(link), observedAt, result })).toBe(links);
  });

  it("matches the key case-insensitively on host and scope", () => {
    const result = syncedResult();
    expect(
      syncThreadIssueLinks([link], {
        key: { ...keyOf(link), host: "Atlassian.net", scope: "proj" },
        observedAt: later,
        result,
      }),
    ).toEqual([{ ...link, sync: result.sync }]);
  });

  it("stores the first snapshot and a changed title", () => {
    const result = syncedResult("Fix the login page");
    expect(
      syncThreadIssueLinks([other, link], { key: keyOf(link), observedAt: later, result }),
    ).toEqual([other, { ...link, title: "Fix the login page", sync: result.sync }]);
  });

  it("replaces a changed snapshot", () => {
    const result = syncedResult("Fix login", { rank: "0|z0000:", syncedAt: later });
    expect(syncThreadIssueLinks([synced], { key: keyOf(link), observedAt: later, result })).toEqual(
      [{ ...synced, sync: result.sync }],
    );
  });

  it("a synced snapshot clears syncError", () => {
    const failing = { ...synced, syncError: "not_found" as const };
    const result = syncedResult("Fix login", { syncedAt: later });
    const [next] = syncThreadIssueLinks([failing], { key: keyOf(link), observedAt: later, result });
    expect(next).toEqual({ ...synced, sync: result.sync });
    expect(next).not.toHaveProperty("syncError");
  });

  it("records an unreachable issue and keeps its snapshot", () => {
    expect(
      syncThreadIssueLinks([synced], {
        key: keyOf(link),
        observedAt: later,
        result: unreachable("forbidden"),
      }),
    ).toEqual([{ ...synced, syncError: "forbidden" }]);
    const forbidden = { ...link, syncError: "forbidden" as const };
    expect(
      syncThreadIssueLinks([forbidden], {
        key: keyOf(link),
        observedAt: later,
        result: unreachable("not_found"),
      }),
    ).toEqual([{ ...link, syncError: "not_found" }]);
  });
});

describe("setThreadPriorityValue", () => {
  const High = { id: "2", name: "High" };
  const Medium = { id: "3", name: "Medium" };
  const Low = { id: "4", name: "Low" };
  const empty: ThreadPriority = { user: null, agent: null };

  it.each<[string, ThreadPriority, "user" | "agent", typeof High | null]>([
    ["the same user value", { user: High, agent: null }, "user", { ...High }],
    ["clearing an empty agent value", empty, "agent", null],
    ["a user clear with nothing set", empty, "user", null],
  ])("is a no-op for %s", (_label, stored, source, priority) => {
    expect(setThreadPriorityValue(stored, { source, priority })).toBe(stored);
  });

  it.each<[string, ThreadPriority, "user" | "agent", typeof High | null, ThreadPriority]>([
    ["sets user", empty, "user", High, { user: High, agent: null }],
    ["clears user", { user: High, agent: null }, "user", null, empty],
    ["a user clear also clears the agent guess", { user: High, agent: Low }, "user", null, empty],
    ["a user clear removes an agent-only guess", { user: null, agent: Low }, "user", null, empty],
    [
      "an agent clear keeps the user value",
      { user: High, agent: Low },
      "agent",
      null,
      { user: High, agent: null },
    ],
    [
      "replaces on a name change",
      { user: null, agent: Low },
      "agent",
      { id: Low.id, name: "low" },
      { user: null, agent: { id: Low.id, name: "low" } },
    ],
    [
      "keeps the other source",
      { user: High, agent: Low },
      "agent",
      Medium,
      { user: High, agent: Medium },
    ],
  ])("%s", (_label, stored, source, priority, expected) => {
    expect(setThreadPriorityValue(stored, { source, priority })).toEqual(expected);
  });
});

describe("applyBranchDismissal", () => {
  const now = DateTime.makeUnsafe("2026-11-13T12:00:00.000Z");
  const threadId = ThreadId.make("thread:dismissal");
  const named = makeJiraIssueLink({ key: "ABC-12" });
  const unnamed = makeJiraIssueLink({ key: "ABC-99" });
  const linear = makeJiraIssueLink({
    tracker: IssueTrackerKind.make("linear"),
    host: "linear.app",
    scope: "ABC",
    key: "ABC-12",
  });
  const keyOf = ({ tracker, host, scope, key }: ThreadIssueLink) => ({ tracker, host, scope, key });
  const unlinkOf = (link: ThreadIssueLink) => ({
    type: "thread.issue.unlink" as const,
    ...keyOf(link),
  });
  const linkOf = (link: ThreadIssueLink) => ({
    type: "thread.issue.link" as const,
    ...keyOf(link),
  });

  const makeThread = (
    overrides: Partial<OrchestrationV2AppThread> = {},
  ): OrchestrationV2AppThread => ({
    id: threadId,
    projectId: ProjectId.make("project:issue-sync"),
    title: "Dismissal",
    providerInstanceId: ProviderInstanceId.make("codex"),
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: "feature/abc-12-login",
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
    forkedFrom: null,
    createdBy: "user",
    creationSource: "web",
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
    ...overrides,
  });

  /** What the orchestrator's own unlink case hands over as `next`. */
  const afterUnlink = (before: OrchestrationV2AppThread, link: ThreadIssueLink) => ({
    ...before,
    issues: (before.issues ?? []).filter((existing) => existing !== link),
  });

  it("unlinking a branch-named key records it dismissed", () => {
    const before = makeThread({ issues: [unnamed, named] });
    const next = applyBranchDismissal(before, unlinkOf(named), afterUnlink(before, named));
    expect(next.issues).toEqual([unnamed]);
    expect(next.dismissedBranchIssueKeys).toEqual(["ABC-12"]);
  });

  it("keeps earlier dismissals and records a key once", () => {
    const before = makeThread({ issues: [named], dismissedBranchIssueKeys: ["XYZ-1"] });
    const next = applyBranchDismissal(before, unlinkOf(named), afterUnlink(before, named));
    expect(next.dismissedBranchIssueKeys).toEqual(["XYZ-1", "ABC-12"]);
    const relinked = { ...next, issues: [named] };
    const again = afterUnlink(relinked, named);
    expect(applyBranchDismissal(relinked, unlinkOf(named), again).dismissedBranchIssueKeys).toEqual(
      ["XYZ-1", "ABC-12"],
    );
  });

  it.each([
    ["unlinking a key the branch does not name dismisses nothing", unnamed, "feature/abc-12-login"],
    ["unlinking from a thread with no branch dismisses nothing", named, null],
  ])("%s", (_label, link, branch) => {
    const before = makeThread({ issues: [link], branch });
    const next = afterUnlink(before, link);
    expect(applyBranchDismissal(before, unlinkOf(link), next)).toBe(next);
  });

  it("unlinking an issue that was not linked dismisses nothing", () => {
    const before = makeThread({ issues: [unnamed] });
    expect(applyBranchDismissal(before, unlinkOf(named), before)).toBe(before);
  });

  it("an explicit link undismisses", () => {
    const before = makeThread({ dismissedBranchIssueKeys: ["ABC-12", "XYZ-1"] });
    const next = { ...before, issues: [named] };
    expect(applyBranchDismissal(before, linkOf(named), next).dismissedBranchIssueKeys).toEqual([
      "XYZ-1",
    ]);
  });

  it("linking a key nobody dismissed returns next by reference", () => {
    const before = makeThread({ dismissedBranchIssueKeys: ["XYZ-1"] });
    const next = { ...before, issues: [named] };
    expect(applyBranchDismissal(before, linkOf(named), next)).toBe(next);
  });

  it("a non-Jira unlink is untouched", () => {
    const before = makeThread({ issues: [linear] });
    const next = afterUnlink(before, linear);
    expect(applyBranchDismissal(before, unlinkOf(linear), next)).toBe(next);
  });

  it("a non-Jira link does not undismiss a Jira key", () => {
    const before = makeThread({ dismissedBranchIssueKeys: ["ABC-12"] });
    const next = { ...before, issues: [linear] };
    expect(applyBranchDismissal(before, linkOf(linear), next)).toBe(next);
  });
});
