import {
  DEFAULT_TICKET_PRIORITY_SCALE as SCALE,
  EMPTY_THREAD_PRIORITY,
  IssueTrackerKind,
  ProjectId,
  type PriorityRef,
  type ThreadIssueLink,
  type ThreadPriority,
  type TicketPriorityScaleEntry,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  parseTicketMenuAction,
  priorityGlyphFromPosition,
  priorityGlyphSummary,
  priorityUiAvailability,
  threadHasTicketData,
  threadPriorityIndicator,
  threadPriorityMenu,
} from "./threadPriorityPresentation.ts";

const ref = (name: string): PriorityRef => ({ id: `default:${name.toLowerCase()}`, name });
const SEVEN: ReadonlyArray<PriorityRef> = ["A", "B", "C", "D", "E", "F", "G"].map(
  (name, index) => ({
    id: String(index),
    name,
  }),
);

function issue(
  key: string,
  options: {
    readonly priority?: PriorityRef | null;
    readonly statusCategory?: "new" | "indeterminate" | "done";
    readonly syncError?: "not_found" | "forbidden";
    readonly synced?: boolean;
  } = {},
): ThreadIssueLink {
  return {
    tracker: IssueTrackerKind.make("jira"),
    host: "atlassian.net",
    scope: key.slice(0, key.lastIndexOf("-")),
    key,
    projectId: ProjectId.make("project-1"),
    url: `https://acme.atlassian.net/browse/${key}`,
    source: "manual",
    linkedAt: "2026-06-01T00:00:00.000Z",
    displayKey: key,
    title: key,
    ...(options.synced === false
      ? {}
      : {
          sync: {
            statusName: "To Do",
            statusCategory: options.statusCategory ?? "new",
            priority: options.priority ?? null,
            rank: null,
            syncedAt: "2026-06-01T00:00:00.000Z",
          },
        }),
    ...(options.syncError === undefined ? {} : { syncError: options.syncError }),
  };
}

const thread = (
  issues: ReadonlyArray<ThreadIssueLink> = [],
  priority: Partial<ThreadPriority> = {},
) => ({
  issues,
  priority: { ...EMPTY_THREAD_PRIORITY, ...priority },
});

describe("priorityGlyphFromPosition", () => {
  it.each([
    [0, 5, "highest"],
    [1, 5, "high"],
    [2, 5, "medium"],
    [3, 5, "low"],
    [4, 5, "lowest"],
    [0, 3, "highest"],
    [1, 3, "medium"],
    [2, 3, "lowest"],
    [1, 7, "high"],
    [3, 7, "medium"],
    [5, 7, "low"],
    [0, 1, "medium"],
    [0, 0, "medium"],
  ])("position %i of %i is %s", (position, length, glyph) => {
    expect(priorityGlyphFromPosition(position, length)).toBe(glyph);
  });
});

// Legacy priorities around Jira's stock five; with no choices, only Medium's glyph is unshared.
const TWELVE: ReadonlyArray<TicketPriorityScaleEntry> = [
  { id: "1", name: "-0.1" },
  { id: "2", name: "-1" },
  { id: "3", name: "TBD" },
  { id: "4", name: "Highest", automaticGlyph: "highest" },
  { id: "5", name: "High", automaticGlyph: "high" },
  { id: "6", name: "Medium", automaticGlyph: "medium" },
  { id: "7", name: "Low", automaticGlyph: "low" },
  { id: "8", name: "Lowest", automaticGlyph: "lowest" },
  { id: "9", name: "0" },
  { id: "10", name: "1" },
  { id: "11", name: "2" },
  { id: "12", name: "3" },
];

describe("priorityGlyphSummary", () => {
  it("counts shared glyphs and choices for priorities on this scale only", () => {
    expect(priorityGlyphSummary(TWELVE, {})).toEqual({ customized: 0, sharing: 11, total: 12 });
    const legacyHidden = Object.fromEntries(
      ["1", "2", "3", "9", "10", "11", "12"].map((id) => [id, "none"]),
    );
    expect(priorityGlyphSummary(TWELVE, legacyHidden)).toEqual({
      customized: 7,
      sharing: 0,
      total: 12,
    });
    expect(priorityGlyphSummary(TWELVE, { "other-site": "high", "4": "not-a-glyph-yet" })).toEqual({
      customized: 0,
      sharing: 11,
      total: 12,
    });
  });
});

describe("threadPriorityIndicator", () => {
  const readable = (key: string, priority: PriorityRef, extra = {}) =>
    issue(key, { priority, ...extra });

  it("describes where the priority comes from, or that it matches nothing", () => {
    const cases: ReadonlyArray<readonly [string, ReturnType<typeof thread>, object | null]> = [
      [
        "user",
        thread([], { user: ref("High") }),
        { kind: "resolved", source: "user", position: 1, tooltip: "High · You" },
      ],
      [
        "jira",
        thread([readable("PROJ-1", ref("Medium"))]),
        {
          kind: "resolved",
          source: "jira",
          ticketKey: "PROJ-1",
          tooltip: "Medium · Jira PROJ-1",
          accessibilityLabel: "Priority Medium, from Jira PROJ-1",
        },
      ],
      [
        "agent",
        thread([], { agent: ref("Low") }),
        {
          kind: "resolved",
          source: "agent",
          tooltip: "Low · Agent guess",
          accessibilityLabel: "Priority Low, agent's guess",
        },
      ],
      [
        "done ticket still counts",
        thread([readable("PROJ-1", ref("Highest"), { statusCategory: "done" })]),
        { kind: "resolved", source: "jira", position: 0 },
      ],
      [
        "user wins over ticket",
        thread([readable("PROJ-1", ref("Highest"))], { user: ref("High") }),
        { kind: "resolved", source: "user" },
      ],
      [
        "unreachable link contributes nothing",
        thread([readable("PROJ-1", ref("Highest"), { syncError: "not_found" })], {
          agent: ref("Low"),
        }),
        { kind: "resolved", source: "agent" },
      ],
      [
        "unresolvable user",
        thread([], { user: { id: "9", name: "Expedite" } }),
        {
          kind: "unresolved",
          source: "user",
          tooltip: "Expedite · You · not on this scale",
          accessibilityLabel: "Priority Expedite, set by you, not on this scale",
        },
      ],
      [
        "unresolvable agent",
        thread([], { agent: { id: "9", name: "Expedite" } }),
        {
          kind: "unresolved",
          source: "agent",
          tooltip: "Expedite · Agent guess · not on this scale",
        },
      ],
      [
        "unresolvable user falls through to a readable ticket",
        thread([readable("PROJ-1", ref("Medium"))], { user: { id: "9", name: "Expedite" } }),
        { kind: "resolved", source: "jira" },
      ],
      ["nothing", thread(), null],
      [
        "user by name only",
        thread([], { user: { id: "stale", name: "high" } }),
        { kind: "resolved", source: "user", position: 1, name: "High" },
      ],
      ["linked issue without a synced priority", thread([issue("PROJ-1")]), null],
      [
        "linked issue not yet read",
        thread([issue("PROJ-1", { synced: false })], { agent: ref("Low") }),
        { kind: "resolved", source: "agent" },
      ],
    ];
    for (const [label, input, expected] of cases) {
      const actual = threadPriorityIndicator(input, SCALE);
      if (expected === null) expect(actual, label).toBeNull();
      else expect(actual, label).toMatchObject(expected);
    }
  });

  it("draws the chosen glyph, else Jira's, else one from the position", () => {
    const glyphOf = (user: PriorityRef, settings: Record<string, string> = {}) => {
      const indicator = threadPriorityIndicator(thread([], { user }), TWELVE, settings);
      return indicator?.kind === "resolved" ? indicator.glyph : "unresolved";
    };
    expect(glyphOf(TWELVE[4]!)).toBe("high");
    expect(glyphOf(TWELVE[4]!, { "5": "highest" })).toBe("highest");
    expect(glyphOf(TWELVE[2]!)).toBe("high");
    expect(threadPriorityIndicator(thread([], { user: SEVEN[3]! }), SEVEN)).toMatchObject({
      position: 3,
      glyph: "medium",
    });
  });

  it("keeps the name and tooltip when the user chose No glyph", () => {
    expect(
      threadPriorityIndicator(thread([], { user: TWELVE[2]! }), TWELVE, { "3": "none" }),
    ).toMatchObject({ kind: "resolved", glyph: null, tooltip: "TBD · You" });
  });
});

describe("threadHasTicketData", () => {
  it("counts synced Jira issue links and any stored priority", () => {
    const cases: ReadonlyArray<readonly [ReturnType<typeof thread>, boolean]> = [
      [thread(), false],
      [thread([issue("PROJ-1", { synced: false })]), false],
      [thread([issue("PROJ-2")]), true],
      [thread([issue("PROJ-1", { synced: false })], { user: ref("High") }), true],
      [thread([], { agent: ref("Low") }), true],
    ];
    for (const [input, expected] of cases) expect(threadHasTicketData(input)).toBe(expected);
  });
});

describe("threadPriorityMenu", () => {
  it("checks the entry the user value resolves to and enables Clear for any stored value", () => {
    const cases: ReadonlyArray<readonly [ReturnType<typeof thread>, string | null, boolean]> = [
      [thread(), null, false],
      [thread([], { user: ref("High") }), "High", true],
      [thread([], { user: { id: "stale", name: "high" } }), "High", true],
      [thread([], { user: { id: "9", name: "Expedite" } }), null, true],
      [thread([], { agent: ref("Low") }), null, true],
    ];
    for (const [input, checked, canClear] of cases) {
      const menu = threadPriorityMenu(input, SCALE);
      expect(menu.entries.map((entry) => entry.ref.name)).toEqual(SCALE.map((entry) => entry.name));
      expect(menu.entries.filter((entry) => entry.checked).map((entry) => entry.ref.name)).toEqual(
        checked === null ? [] : [checked],
      );
      expect(menu.canClear).toBe(canClear);
    }
  });

  it("follows the scale order and labels the current priority", () => {
    const menu = threadPriorityMenu(thread([], { agent: SEVEN[0]! }), SEVEN);
    expect(menu.entries.map((entry) => entry.ref.id)).toEqual(SEVEN.map((entry) => entry.id));
    expect(menu.currentLabel).toBe("A · Agent guess");
    expect(threadPriorityMenu(thread(), SCALE).currentLabel).toBeNull();
  });
});

describe("priorityUiAvailability", () => {
  it.each([
    [undefined, false],
    [null, false],
    [{ environment: { capabilities: {} } }, false],
    [{ environment: { capabilities: { threadTickets: false } } }, false],
    [{ environment: { capabilities: { threadTickets: true } } }, true],
  ])("config %#", (config, priority) => {
    expect(priorityUiAvailability(config)).toEqual({ priority });
  });
});

describe("parseTicketMenuAction", () => {
  it.each([
    ["priority:set:default:high", { type: "set-priority", priorityId: "default:high" }],
    ["priority:set:10000", { type: "set-priority", priorityId: "10000" }],
    ["priority:clear", { type: "clear-priority" }],
    ["priority:glyphs", { type: "customize-glyphs" }],
    ["link-ticket", null],
    ["unlink-ticket:PROJ-123", null],
    ["open-tickets", null],
    ["priority", null],
    ["pin", null],
    ["snooze:custom", null],
    ["priority:set:", null],
  ])("%s", (id, expected) => {
    expect(parseTicketMenuAction(id)).toEqual(expected);
  });
});
