import {
  DEFAULT_TICKET_PRIORITY_SCALE as S,
  EMPTY_THREAD_PRIORITY,
  EnvironmentId,
  IssueTrackerKind,
  ProjectId,
  ThreadId,
  type PriorityRef,
  type ThreadIssueLink,
  type ThreadPriority,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  effectiveThreadPriority,
  leastFinishedJiraSync,
  sortInboxThreadsByPriority,
  threadJiraRank,
  ticketPriorityScaleOf,
} from "./threadPriority.ts";

const ref = (name: string): PriorityRef => ({ id: `default:${name.toLowerCase()}`, name });

function link(
  key: string,
  options: {
    readonly priority?: PriorityRef | null;
    readonly rank?: string | null;
    readonly statusCategory?: "new" | "indeterminate" | "done";
    readonly syncError?: ThreadIssueLink["syncError"];
    readonly tracker?: string;
    readonly unsynced?: boolean;
  } = {},
): ThreadIssueLink {
  return {
    tracker: IssueTrackerKind.make(options.tracker ?? "jira"),
    host: "atlassian.net",
    scope: key.slice(0, key.lastIndexOf("-")),
    key,
    projectId: ProjectId.make("project-1"),
    url: `https://acme.atlassian.net/browse/${key}`,
    source: "manual",
    linkedAt: "2026-06-01T00:00:00.000Z",
    displayKey: key,
    title: key,
    ...(options.unsynced === true
      ? {}
      : {
          sync: {
            statusName: "To Do",
            statusCategory: options.statusCategory ?? "new",
            priority: options.priority ?? null,
            rank: options.rank ?? null,
            syncedAt: "2026-06-01T00:00:00.000Z",
          },
        }),
    ...(options.syncError === undefined ? {} : { syncError: options.syncError }),
  };
}

function shell(
  id: string,
  overrides: {
    readonly issues?: ReadonlyArray<ThreadIssueLink>;
    readonly priority?: Partial<ThreadPriority>;
    readonly createdAt?: string;
    readonly environmentId?: string;
  } = {},
) {
  return {
    id: ThreadId.make(id),
    environmentId: EnvironmentId.make(overrides.environmentId ?? "environment-1"),
    createdAt: overrides.createdAt ?? "2026-06-01T00:00:00.000Z",
    unsettledAt: null,
    latestRun: null,
    issues: overrides.issues ?? [],
    priority: { ...EMPTY_THREAD_PRIORITY, ...overrides.priority },
  };
}

const t = (n: number) => `2026-06-0${n}T00:00:00.000Z`;

describe("effectiveThreadPriority", () => {
  const Medium = ref("Medium");
  const High = ref("High");
  const Low = ref("Low");
  const Highest = ref("Highest");
  const cases: ReadonlyArray<{
    readonly name: string;
    readonly thread: Parameters<typeof effectiveThreadPriority>[0];
    readonly scale?: ReadonlyArray<PriorityRef>;
    readonly expected: { source: string; position: number; issueDisplayKey: string | null } | null;
  }> = [
    {
      name: "user outranks agent and Jira",
      thread: shell("a", {
        priority: { user: High, agent: Low },
        issues: [link("PROJ-1", { priority: Highest })],
      }),
      expected: { source: "user", position: 1, issueDisplayKey: null },
    },
    {
      name: "best readable Jira link wins",
      thread: shell("a", {
        issues: [link("PROJ-1", { priority: Medium }), link("PROJ-2", { priority: High })],
      }),
      expected: { source: "jira", position: 1, issueDisplayKey: "PROJ-2" },
    },
    {
      name: "first link wins a Jira tie",
      thread: shell("a", {
        issues: [link("PROJ-1", { priority: High }), link("PROJ-2", { priority: High })],
      }),
      expected: { source: "jira", position: 1, issueDisplayKey: "PROJ-1" },
    },
    {
      name: "a lone Done ticket still counts",
      thread: shell("a", {
        issues: [link("PROJ-1", { priority: Low, statusCategory: "done" })],
      }),
      expected: { source: "jira", position: 3, issueDisplayKey: "PROJ-1" },
    },
    {
      name: "an open ticket outranks a higher Done ticket",
      thread: shell("a", {
        issues: [
          link("PROJ-1", { priority: Highest, statusCategory: "done" }),
          link("PROJ-2", { priority: Low, statusCategory: "indeterminate" }),
        ],
      }),
      expected: { source: "jira", position: 3, issueDisplayKey: "PROJ-2" },
    },
    {
      name: "first open link wins an open tie past a higher Done ticket",
      thread: shell("a", {
        issues: [
          link("PROJ-1", { priority: Highest, statusCategory: "done" }),
          link("PROJ-2", { priority: High }),
          link("PROJ-3", { priority: High, statusCategory: "indeterminate" }),
        ],
      }),
      expected: { source: "jira", position: 1, issueDisplayKey: "PROJ-2" },
    },
    {
      name: "a Done ticket counts when no open ticket has a priority",
      thread: shell("a", {
        issues: [
          link("PROJ-1", { priority: High, statusCategory: "done" }),
          link("PROJ-2", { statusCategory: "new" }),
        ],
      }),
      expected: { source: "jira", position: 1, issueDisplayKey: "PROJ-1" },
    },
    {
      name: "an unreachable link is skipped for the agent value",
      thread: shell("a", {
        priority: { agent: Low },
        issues: [link("PROJ-1", { priority: Highest, syncError: "not_found" })],
      }),
      expected: { source: "agent", position: 3, issueDisplayKey: null },
    },
    {
      name: "a link with syncError or no sync is ignored",
      thread: shell("a", {
        issues: [
          link("PROJ-1", { unsynced: true }),
          link("PROJ-2", { priority: Highest, syncError: "forbidden" }),
        ],
      }),
      expected: null,
    },
    {
      name: "a link from another tracker is ignored",
      thread: shell("a", { issues: [link("LIN-1", { priority: Highest, tracker: "linear" })] }),
      expected: null,
    },
    {
      name: "user value resolves by id",
      thread: shell("a", { priority: { user: { id: "10003", name: "Medium" } } }),
      scale: [
        { id: "10001", name: "Blocker" },
        { id: "10003", name: "Medium" },
      ],
      expected: { source: "user", position: 1, issueDisplayKey: null },
    },
    {
      name: "user value falls back to a case-insensitive name",
      thread: shell("a", { priority: { user: { id: "default:high", name: "high" } } }),
      scale: [
        { id: "1", name: "Highest" },
        { id: "2", name: "High" },
      ],
      expected: { source: "user", position: 1, issueDisplayKey: null },
    },
    {
      name: "an unresolvable user value falls through to Jira",
      thread: shell("a", {
        priority: { user: { id: "x", name: "Gone" } },
        issues: [link("PROJ-1", { priority: High })],
      }),
      expected: { source: "jira", position: 1, issueDisplayKey: "PROJ-1" },
    },
    { name: "empty thread", thread: shell("a"), expected: null },
  ];
  it.each(cases)("$name", ({ thread, scale, expected }) => {
    const result = effectiveThreadPriority(thread, scale ?? S);
    expect(
      result && {
        source: result.source,
        position: result.position,
        issueDisplayKey: result.issueDisplayKey,
      },
    ).toEqual(expected);
  });
});

describe("threadJiraRank", () => {
  it("returns the smallest readable rank, by code unit", () => {
    expect(
      threadJiraRank(
        shell("a", {
          issues: [link("PROJ-1", { rank: "0|i0000b:" }), link("PROJ-2", { rank: "0|i00003:" })],
        }),
      ),
    ).toBe("0|i00003:");
    expect(
      threadJiraRank(
        shell("a", {
          issues: [link("PROJ-1", { rank: "0|a" }), link("PROJ-2", { rank: "0|Z" })],
        }),
      ),
    ).toBe("0|Z");
  });
  it("ignores ranks on unreadable links and returns null without ranks", () => {
    expect(
      threadJiraRank(
        shell("a", {
          issues: [
            link("PROJ-1", { rank: "0|a" }),
            link("PROJ-2", { rank: "0|0", syncError: "not_found" }),
          ],
        }),
      ),
    ).toBe("0|a");
    expect(threadJiraRank(shell("a", { issues: [link("PROJ-1")] }))).toBeNull();
  });
});

describe("leastFinishedJiraSync", () => {
  it("picks the least-finished status, and gives up unless every link is synced Jira", () => {
    const category = (issues: ReadonlyArray<ThreadIssueLink>) =>
      leastFinishedJiraSync(issues)?.statusCategory ?? null;
    expect(
      category([
        link("PROJ-1", { statusCategory: "done" }),
        link("PROJ-2", { statusCategory: "indeterminate" }),
        link("PROJ-3", { statusCategory: "done" }),
      ]),
    ).toBe("indeterminate");
    expect(
      category([
        link("PROJ-1", { statusCategory: "done" }),
        link("PROJ-2", { statusCategory: "new" }),
      ]),
    ).toBe("new");
    expect(category([link("PROJ-1"), link("PROJ-2", { unsynced: true })])).toBeNull();
    expect(category([link("PROJ-1"), link("PROJ-2", { syncError: "forbidden" })])).toBeNull();
    expect(category([link("PROJ-1"), link("12", { tracker: "github" })])).toBeNull();
  });
});

describe("sortInboxThreadsByPriority", () => {
  const High = ref("High");
  const Low = ref("Low");
  const order = (threads: ReturnType<typeof shell>[], scaleFor = () => S) =>
    sortInboxThreadsByPriority(threads, scaleFor).map((thread) => thread.id);
  const ids = (...values: string[]) => values.map((value) => ThreadId.make(value));

  it("puts prioritized threads first, highest first", () => {
    expect(
      order([
        shell("a", { createdAt: t(3) }),
        shell("b", { priority: { user: Low }, createdAt: t(1) }),
        shell("c", { priority: { user: High }, createdAt: t(2) }),
      ]),
    ).toEqual(ids("c", "b", "a"));
  });

  it("orders a level by Jira rank, ranked before unranked", () => {
    expect(
      order([
        shell("a", {
          issues: [link("PROJ-1", { priority: High, rank: "0|b" })],
          createdAt: t(1),
        }),
        shell("b", {
          issues: [link("PROJ-2", { priority: High, rank: "0|a" })],
          createdAt: t(1),
        }),
        shell("c", { issues: [link("PROJ-3", { priority: High })], createdAt: t(3) }),
      ]),
    ).toEqual(ids("b", "a", "c"));
  });

  it("puts a level's started tickets before rank, then unstarted ones", () => {
    expect(
      order([
        shell("a", {
          issues: [link("PROJ-1", { priority: High, rank: "0|a" })],
          createdAt: t(3),
        }),
        shell("b", {
          issues: [link("PROJ-2", { priority: High, rank: "0|c", statusCategory: "done" })],
          createdAt: t(1),
        }),
        shell("c", {
          issues: [
            link("PROJ-3", { priority: High, rank: "0|b", statusCategory: "indeterminate" }),
          ],
          createdAt: t(2),
        }),
        shell("d", { priority: { user: High }, createdAt: t(4) }),
        shell("e", {
          priority: { user: High },
          issues: [link("PROJ-5", { statusCategory: "indeterminate" })],
          createdAt: t(5),
        }),
      ]),
    ).toEqual(ids("c", "b", "e", "a", "d"));
  });

  it("ignores rank without a priority", () => {
    expect(
      order([
        shell("a", { issues: [link("PROJ-1", { rank: "0|a" })], createdAt: t(1) }),
        shell("b", { createdAt: t(2) }),
      ]),
    ).toEqual(ids("b", "a"));
  });

  it("breaks ties by return order", () => {
    expect(
      order([
        shell("a", { priority: { user: High }, createdAt: t(1) }),
        shell("b", { priority: { user: High }, createdAt: t(2) }),
      ]),
    ).toEqual(ids("b", "a"));
  });

  it("matches priorities by name when environments have different scales", () => {
    const jira = ["TBD", "Highest", "High", "Medium", "Low", "0"].map((name, index) => ({
      id: String(index),
      name,
    }));
    const scales: Readonly<Record<string, ReadonlyArray<PriorityRef>>> = { jira, plain: S };
    const threads = [
      ["jira", "0"],
      ["jira", "Highest"],
      ["jira", "High"],
      ["jira", "TBD"],
      ["plain", "Lowest"],
      ["plain", "Medium"],
      ["plain", "High"],
      ["plain", "Highest"],
    ].map(([environmentId, name], index) =>
      shell(`${environmentId} ${name}`, {
        environmentId: environmentId!,
        priority: { user: scales[environmentId!]!.find((entry) => entry.name === name)! },
        createdAt: t(index + 1),
      }),
    );
    expect(
      sortInboxThreadsByPriority(threads, (thread) => scales[thread.environmentId]!).map(
        (thread) => thread.id,
      ),
    ).toEqual(
      ids(
        "jira TBD",
        "plain Highest",
        "jira Highest",
        "plain High",
        "jira High",
        "plain Medium",
        "plain Lowest",
        "jira 0",
      ),
    );
  });
});

describe("ticketPriorityScaleOf", () => {
  it("falls back to the default scale when absent or empty", () => {
    expect(ticketPriorityScaleOf(undefined)).toBe(S);
    expect(ticketPriorityScaleOf(null)).toBe(S);
    expect(ticketPriorityScaleOf({})).toBe(S);
    expect(ticketPriorityScaleOf({ ticketPriorityScale: [] })).toBe(S);
  });
  it("returns a non-empty scale as is", () => {
    const scale = [ref("Blocker")];
    expect(ticketPriorityScaleOf({ ticketPriorityScale: scale })).toBe(scale);
  });
});
