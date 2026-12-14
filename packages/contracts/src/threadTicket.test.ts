import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  branchTicketKeys,
  DEFAULT_TICKET_PRIORITY_SCALE,
  EMPTY_THREAD_PRIORITY,
  findPriorityInScale,
  jiraBrowseUrl,
  StoredThreadPriority,
  StoredThreadTicketLinks,
  threadIssueSyncsEqual,
  type ThreadIssueSync,
  type ThreadTicketLink,
} from "./threadTicket.ts";

const sync: ThreadIssueSync = {
  statusName: "In Progress",
  statusCategory: "indeterminate",
  priority: { id: "2", name: "High" },
  rank: "0|a",
  syncedAt: "2026-11-13T10:00:00.000Z",
};

const link = (overrides: Partial<ThreadTicketLink> = {}): ThreadTicketLink => ({
  tracker: "jira",
  key: "PROJ-1",
  url: null,
  source: "manual",
  linkedAt: "2026-11-13T09:00:00.000Z",
  snapshot: null,
  syncError: null,
  ...overrides,
});

const [highest, high, medium, low] = DEFAULT_TICKET_PRIORITY_SCALE;

const decodeUnknownLinks = Schema.decodeUnknownEffect(StoredThreadTicketLinks);
const decodeLinks = Schema.decodeEffect(StoredThreadTicketLinks);
const decodeUnknownPriority = Schema.decodeUnknownEffect(StoredThreadPriority);

it("branchTicketKeys finds distinct upper-cased keys", () => {
  expect(branchTicketKeys("feat/proj-12-and-ABC_2-7")).toEqual(["PROJ-12", "ABC_2-7"]);
  expect(branchTicketKeys("PROJ-12/PROJ-12-again")).toEqual(["PROJ-12"]);
  expect(branchTicketKeys("v1-2")).toEqual(["V1-2"]);
  expect(branchTicketKeys("xPROJ-12")).toEqual(["XPROJ-12"]);
  expect(branchTicketKeys("PROJ-123abc")).toEqual(["PROJ-123"]);
  expect(branchTicketKeys(null)).toEqual([]);
});

it("jiraBrowseUrl drops trailing slashes", () => {
  expect(jiraBrowseUrl("https://acme.atlassian.net//", "PROJ-1")).toBe(
    "https://acme.atlassian.net/browse/PROJ-1",
  );
});

it("threadIssueSyncsEqual ignores syncedAt only", () => {
  expect(threadIssueSyncsEqual(sync, { ...sync, syncedAt: "2026-11-13T11:00:00.000Z" })).toBe(true);
  expect(threadIssueSyncsEqual(sync, { ...sync, priority: { id: "2", name: "Highest" } })).toBe(
    false,
  );
  expect(threadIssueSyncsEqual(sync, { ...sync, rank: "0|b" })).toBe(false);
  expect(threadIssueSyncsEqual(sync, { ...sync, statusName: "Done" })).toBe(false);
  expect(threadIssueSyncsEqual(sync, { ...sync, statusCategory: "done" })).toBe(false);
  expect(threadIssueSyncsEqual(sync, { ...sync, priority: null })).toBe(false);
  expect(threadIssueSyncsEqual({ ...sync, priority: null }, sync)).toBe(false);
  expect(threadIssueSyncsEqual({ ...sync, priority: null }, { ...sync, priority: null })).toBe(
    true,
  );
});

it("findPriorityInScale matches id, then name", () => {
  expect(findPriorityInScale(DEFAULT_TICKET_PRIORITY_SCALE, "default:low")).toEqual({
    ref: low,
    position: 3,
  });
  expect(findPriorityInScale(DEFAULT_TICKET_PRIORITY_SCALE, "high")).toEqual({
    ref: high,
    position: 1,
  });
  expect(findPriorityInScale(DEFAULT_TICKET_PRIORITY_SCALE, { name: "HIGH" })).toEqual({
    ref: high,
    position: 1,
  });
  expect(
    findPriorityInScale(DEFAULT_TICKET_PRIORITY_SCALE, { id: "nope", name: "Medium" }),
  ).toEqual({ ref: medium, position: 2 });
  expect(findPriorityInScale(DEFAULT_TICKET_PRIORITY_SCALE, { id: "default:highest" })).toEqual({
    ref: highest,
    position: 0,
  });
  expect(findPriorityInScale(DEFAULT_TICKET_PRIORITY_SCALE, "Urgent")).toBeNull();
  expect(findPriorityInScale(DEFAULT_TICKET_PRIORITY_SCALE, {})).toBeNull();
});

it.effect("stored forms read an unreadable value as empty", () =>
  Effect.gen(function* () {
    const links = yield* decodeUnknownLinks([{ ...link(), source: "jira-epic" }]);
    expect(links).toEqual([]);
    const priority = yield* decodeUnknownPriority({ user: 5 });
    expect(priority).toEqual(EMPTY_THREAD_PRIORITY);
    const kept = yield* decodeLinks([link()]);
    expect(kept).toEqual([link()]);
  }),
);
