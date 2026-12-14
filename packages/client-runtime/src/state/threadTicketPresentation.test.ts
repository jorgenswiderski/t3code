import {
  DEFAULT_TICKET_PRIORITY_SCALE as SCALE,
  EMPTY_THREAD_PRIORITY,
  IssueTrackerKind,
  jiraBrowseUrl,
  ProjectId,
  type PriorityRef,
  type ThreadIssueLink,
  type ThreadPriority,
  type ThreadTicketKey,
  type ThreadTicketLink,
  type TicketPriorityScaleEntry,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  groupTicketChips,
  jiraSyncNotice,
  orderTicketChips,
  parseTicketMenuAction,
  priorityGlyphFromPosition,
  priorityGlyphSummary,
  TICKET_CHIP_GROUP_ORDER,
  threadCardTicket,
  threadHasTicketData,
  threadPriorityIndicator,
  threadPriorityMenu,
  ticketChipModel,
  ticketHoverSummary,
  ticketUiAvailability,
  visibleTicketChips,
} from "./threadTicketPresentation.ts";

const ref = (name: string): PriorityRef => ({ id: `default:${name.toLowerCase()}`, name });
const SEVEN: ReadonlyArray<PriorityRef> = ["A", "B", "C", "D", "E", "F", "G"].map(
  (name, index) => ({
    id: String(index),
    name,
  }),
);

function link(
  key: string,
  options: {
    readonly priority?: PriorityRef | null;
    readonly statusCategory?: "new" | "indeterminate" | "done";
    readonly statusName?: string;
    readonly source?: ThreadTicketLink["source"];
    readonly syncError?: ThreadTicketLink["syncError"];
    readonly snapshot?: null;
    readonly url?: string | null;
  } = {},
): ThreadTicketLink {
  return {
    tracker: "jira",
    key: key as ThreadTicketKey,
    url: options.url ?? null,
    source: options.source ?? "manual",
    linkedAt: "2026-06-01T00:00:00.000Z",
    snapshot:
      options.snapshot === null
        ? null
        : {
            title: `${key} title`,
            statusName: options.statusName ?? "To Do",
            statusCategory: options.statusCategory ?? "new",
            priority: options.priority ?? null,
            rank: null,
            syncedAt: "2026-06-01T00:00:00.000Z",
          },
    syncError: options.syncError ?? null,
  };
}

// Priority comes from issue links, so each legacy link is mirrored as the issue link it migrates to.
const issueLinkOf = (legacy: ThreadTicketLink): ThreadIssueLink => ({
  tracker: IssueTrackerKind.make("jira"),
  host: "atlassian.net",
  scope: legacy.key.slice(0, legacy.key.lastIndexOf("-")),
  key: legacy.key,
  projectId: ProjectId.make("project-1"),
  url: `https://acme.atlassian.net/browse/${legacy.key}`,
  source: "manual",
  linkedAt: legacy.linkedAt,
  displayKey: legacy.key,
  title: legacy.key,
  ...(legacy.snapshot === null
    ? {}
    : {
        sync: {
          statusName: legacy.snapshot.statusName,
          statusCategory: legacy.snapshot.statusCategory,
          priority: legacy.snapshot.priority,
          rank: legacy.snapshot.rank,
          syncedAt: legacy.snapshot.syncedAt,
        },
      }),
  ...(legacy.syncError === null ? {} : { syncError: legacy.syncError }),
});

const thread = (
  ticketLinks: ReadonlyArray<ThreadTicketLink> = [],
  priority: Partial<ThreadPriority> = {},
) => ({
  ticketLinks,
  issues: ticketLinks.filter((legacy) => legacy.source !== "branch-dismissed").map(issueLinkOf),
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
    link(key, { priority, ...extra });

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
      [
        "dismissed branch link",
        thread([readable("PROJ-1", ref("High"), { source: "branch-dismissed" })]),
        null,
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
  it("ignores dismissed branch links and counts everything else", () => {
    const dismissed = link("PROJ-1", { source: "branch-dismissed", snapshot: null });
    const cases: ReadonlyArray<readonly [ReturnType<typeof thread>, boolean]> = [
      [thread(), false],
      [thread([dismissed]), false],
      [thread([dismissed, link("PROJ-2")]), true],
      [thread([dismissed], { user: ref("High") }), true],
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

describe("ticketChipModel", () => {
  const connected = { jiraConnected: true, siteUrl: null };

  it("reports status, reachability and pending states", () => {
    expect(
      ticketChipModel(link("A-1", { statusCategory: "done", statusName: "Done" }), connected),
    ).toMatchObject({
      status: { kind: "synced", name: "Done", tone: "success" },
      unreachable: false,
    });
    expect(
      ticketChipModel(
        link("A-1", { statusCategory: "indeterminate", statusName: "In Progress" }),
        connected,
      ).status,
    ).toMatchObject({ tone: "info" });
    expect(ticketChipModel(link("A-1"), connected).status).toMatchObject({ tone: "neutral" });
    expect(ticketChipModel(link("A-1", { syncError: "not_found" }), connected)).toMatchObject({
      title: "A-1 title",
      unreachable: true,
      status: { kind: "unreachable", reason: "not_found", label: "Unreachable" },
    });
    expect(
      ticketChipModel(link("A-1", { snapshot: null, syncError: "forbidden" }), connected),
    ).toMatchObject({
      title: null,
      status: { kind: "unreachable", reason: "forbidden", reasonText: "No access" },
    });
    expect(ticketChipModel(link("A-1", { snapshot: null }), connected).status).toEqual({
      kind: "pending",
      label: "Waiting for Jira",
      tone: "muted",
    });
    expect(
      ticketChipModel(link("A-1", { snapshot: null }), { jiraConnected: false, siteUrl: null })
        .status,
    ).toEqual({ kind: "pending", label: "Jira not connected", tone: "warning" });
  });

  it("groups chips by status and keeps the sync time", () => {
    const group = (options: Parameters<typeof link>[1]) =>
      ticketChipModel(link("A-1", options), connected).group;
    expect(group({ statusCategory: "indeterminate" })).toBe("inProgress");
    expect(group({ statusCategory: "new" })).toBe("toDo");
    expect(group({ statusCategory: "done" })).toBe("done");
    expect(group({ syncError: "not_found" })).toBe("unreachable");
    expect(group({ snapshot: null })).toBe("pending");
    expect(group({ snapshot: null, syncError: "forbidden" })).toBe("unreachable");
    expect(ticketChipModel(link("A-1"), connected).syncedAt).toBe("2026-06-01T00:00:00.000Z");
    expect(ticketChipModel(link("A-1", { snapshot: null }), connected).syncedAt).toBeNull();
  });

  it("opens the link's own url, else the saved site's browse url, else nothing", () => {
    const key = "A-1" as ThreadTicketKey;
    const site = "https://acme.atlassian.net";
    expect(ticketChipModel(link("A-1"), { jiraConnected: true, siteUrl: site }).url).toBe(
      jiraBrowseUrl(site, key),
    );
    expect(ticketChipModel(link("A-1"), connected).url).toBeNull();
    expect(
      ticketChipModel(link("A-1", { url: "https://other.example/browse/A-1" }), {
        jiraConnected: true,
        siteUrl: site,
      }).url,
    ).toBe("https://other.example/browse/A-1");
  });

  it("never renders a tombstone and labels each source", () => {
    const chips = visibleTicketChips(
      [
        link("A-1", { source: "manual" }),
        link("B-2", { source: "branch-dismissed" }),
        link("C-3", { source: "agent" }),
        link("D-4", { source: "branch" }),
      ],
      connected,
    );
    expect(chips.map((chip) => [chip.key, chip.sourceLabel])).toEqual([
      ["A-1", "Linked by you"],
      ["C-3", "Linked by the agent"],
      ["D-4", "Found in the branch name"],
    ]);
  });
});

describe("ticket grouping and card selection", () => {
  const connected = { jiraConnected: true, siteUrl: null };
  const mixed = [
    link("D-1", { statusCategory: "done" }),
    link("U-1", { syncError: "not_found" }),
    link("T-1", { statusCategory: "new" }),
    link("P-1", { snapshot: null }),
    link("I-1", { statusCategory: "indeterminate" }),
    link("T-2", { statusCategory: "new" }),
    link("D-2", { statusCategory: "done" }),
  ];
  const chips = visibleTicketChips(mixed, connected);

  it("orders by group, then link order, without mutating the input", () => {
    expect(orderTicketChips(chips).map((chip) => chip.key)).toEqual([
      "I-1",
      "T-1",
      "T-2",
      "P-1",
      "U-1",
      "D-1",
      "D-2",
    ]);
    expect(chips[0]?.key).toBe("D-1");
    expect(TICKET_CHIP_GROUP_ORDER).toEqual([
      "inProgress",
      "toDo",
      "pending",
      "unreachable",
      "done",
    ]);
  });

  it("builds non-empty group models with labels, tones and fold defaults", () => {
    expect(
      groupTicketChips(chips).map((model) => [
        model.group,
        model.label,
        model.tone,
        model.chips.length,
        model.defaultCollapsed,
      ]),
    ).toEqual([
      ["inProgress", "In progress", "info", 1, false],
      ["toDo", "To do", "neutral", 2, false],
      ["pending", "Waiting for Jira", "muted", 1, false],
      ["unreachable", "Unreachable", "warning", 1, true],
      ["done", "Done", "success", 2, true],
    ]);
    expect(groupTicketChips(chips.filter((chip) => chip.group === "done"))).toHaveLength(1);
    expect(groupTicketChips([])).toEqual([]);
    const offline = visibleTicketChips([link("P-1", { snapshot: null })], {
      jiraConnected: false,
      siteUrl: null,
    });
    expect(groupTicketChips(offline)[0]).toMatchObject({
      label: "Jira not connected",
      tone: "warning",
    });
  });

  it("picks the card ticket: jira-priority ticket, else first not done, else first", () => {
    const high = ref("High");
    const low = ref("Low");
    const scale = [high, low];
    expect(threadCardTicket(thread(), scale, connected)).toBeNull();
    expect(
      threadCardTicket(
        thread([link("D-1", { statusCategory: "done" }), link("T-1"), link("T-2")]),
        scale,
        connected,
      ),
    ).toMatchObject({ chip: { key: "T-1" }, others: 2 });
    expect(
      threadCardTicket(
        thread([link("T-1", { priority: low }), link("T-2", { priority: high }), link("T-3")]),
        scale,
        connected,
      )?.chip.key,
    ).toBe("T-2");
    expect(
      threadCardTicket(
        thread([link("D-1", { statusCategory: "done", priority: high }), link("T-1")]),
        scale,
        connected,
      )?.chip.key,
    ).toBe("D-1");
    expect(
      threadCardTicket(
        thread([link("D-1", { statusCategory: "done" }), link("D-2", { statusCategory: "done" })]),
        scale,
        connected,
      ),
    ).toMatchObject({ chip: { key: "D-1" }, others: 1 });
    expect(
      threadCardTicket(
        thread([link("B-1", { source: "branch-dismissed" }), link("T-1")]),
        scale,
        connected,
      ),
    ).toMatchObject({ chip: { key: "T-1" }, others: 0 });
    expect(
      threadCardTicket(thread([link("B-1", { source: "branch-dismissed" })]), scale, connected),
    ).toBeNull();
  });

  it("caps hover lines and counts unreachable and done among the hidden ones", () => {
    const summary = ticketHoverSummary(chips);
    expect(summary.lines.map((chip) => chip.key)).toEqual(["I-1", "T-1", "T-2", "P-1"]);
    expect(summary).toMatchObject({ hidden: 3, hiddenUnreachable: 1, hiddenDone: 2 });
    expect(ticketHoverSummary(chips, 6)).toMatchObject({
      hidden: 1,
      hiddenUnreachable: 0,
      hiddenDone: 1,
    });
    expect(ticketHoverSummary(chips, 20)).toMatchObject({ hidden: 0, hiddenDone: 0 });
  });
});

describe("ticketUiAvailability", () => {
  const withTickets = (jiraStatus?: "disconnected" | "connected" | "error") => ({
    environment: { capabilities: { threadTickets: true } },
    ...(jiraStatus ? { jiraStatus: { state: jiraStatus } } : {}),
  });

  it.each([
    [undefined, false, false, false],
    [null, false, false, false],
    [{ environment: { capabilities: {} } }, false, false, false],
    [withTickets(), true, false, false],
    [withTickets("disconnected"), true, false, false],
    [withTickets("connected"), true, true, true],
    [withTickets("error"), true, true, true],
  ])("config %#", (config, priority, linkTicket, jiraConnected) => {
    expect(ticketUiAvailability(config)).toEqual({ priority, linkTicket, jiraConnected });
  });
});

describe("jiraSyncNotice", () => {
  it("is set only for an error state", () => {
    const error = {
      kind: "unavailable",
      message: "Down",
      since: "2026-06-01T00:00:00.000Z",
    } as const;
    expect(jiraSyncNotice(undefined)).toBeNull();
    expect(jiraSyncNotice({ state: "connected", error: null })).toBeNull();
    expect(jiraSyncNotice({ state: "disconnected", error: null })).toBeNull();
    expect(jiraSyncNotice({ state: "error", error })).toEqual({
      message: "Down",
      since: error.since,
    });
  });
});

describe("parseTicketMenuAction", () => {
  it.each([
    ["priority:set:default:high", { type: "set-priority", priorityId: "default:high" }],
    ["priority:set:10000", { type: "set-priority", priorityId: "10000" }],
    ["priority:clear", { type: "clear-priority" }],
    ["priority:glyphs", { type: "customize-glyphs" }],
    ["link-ticket", { type: "link-ticket" }],
    ["unlink-ticket:PROJ-123", { type: "unlink-ticket", key: "PROJ-123" }],
    ["open-tickets", { type: "open-tickets" }],
    ["priority", null],
    ["pin", null],
    ["snooze:custom", null],
    ["unlink-ticket:", null],
    ["priority:set:", null],
  ])("%s", (id, expected) => {
    expect(parseTicketMenuAction(id)).toEqual(expected);
  });
});
