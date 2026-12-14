import { describe, expect, it } from "@effect/vitest";
import type { ThreadIssueLink, ThreadPriority } from "@t3tools/contracts";

import { makeIssueSync, makeJiraIssueLink } from "./testkit/ticketFixtures.ts";
import { setThreadPriorityValue, syncThreadIssueLinks } from "./threadIssueSyncReducer.ts";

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
