import {
  DEFAULT_TICKET_PRIORITY_SCALE,
  findPriorityInScale,
  type PriorityRef,
  type ThreadIssueLink,
  type ThreadIssueSync,
  type ThreadIssueSyncStatusCategory,
  type TicketPriorityScaleEntry,
} from "@t3tools/contracts";

import type { EnvironmentThreadShell } from "./models.ts";
import { sortInboxThreadsByReturn, type InboxThreadInput } from "./threadInbox.ts";

export type ThreadPrioritySource = "user" | "jira" | "agent";

export interface EffectiveThreadPriority {
  readonly ref: PriorityRef;
  readonly source: ThreadPrioritySource;
  readonly position: number;
  readonly issueDisplayKey: string | null;
  readonly issueStatus: ThreadIssueSyncStatusCategory | null;
}

type PriorityThreadInput = Pick<EnvironmentThreadShell, "issues" | "priority">;

type JiraSyncLink = Partial<Pick<ThreadIssueLink, "tracker" | "sync" | "syncError">>;

/** A Jira link whose last read succeeded; links never read, or unreachable, carry no priority. */
export function jiraSyncOf(link: JiraSyncLink): ThreadIssueSync | null {
  return link.tracker === "jira" && link.syncError === undefined ? (link.sync ?? null) : null;
}

const PROGRESS_ORDER = { new: 0, indeterminate: 1, done: 2 } as const;

/** The least-finished synced Jira status across the links; null unless every link has one. */
export function leastFinishedJiraSync(links: ReadonlyArray<JiraSyncLink>): ThreadIssueSync | null {
  let least: ThreadIssueSync | null = null;
  for (const link of links) {
    const sync = jiraSyncOf(link);
    if (sync === null) return null;
    if (
      least === null ||
      PROGRESS_ORDER[sync.statusCategory] < PROGRESS_ORDER[least.statusCategory]
    )
      least = sync;
  }
  return least;
}

export function effectiveThreadPriority(
  thread: PriorityThreadInput,
  scale: ReadonlyArray<PriorityRef>,
): EffectiveThreadPriority | null {
  const user = thread.priority.user && findPriorityInScale(scale, thread.priority.user);
  if (user) return { ...user, source: "user", issueDisplayKey: null, issueStatus: null };
  // A Done ticket's priority counts only when no open ticket has one.
  let open: EffectiveThreadPriority | null = null;
  let done: EffectiveThreadPriority | null = null;
  for (const link of thread.issues ?? []) {
    const snapshot = jiraSyncOf(link);
    if (!snapshot?.priority) continue;
    const match = findPriorityInScale(scale, snapshot.priority);
    if (!match) continue;
    const best = snapshot.statusCategory === "done" ? done : open;
    if (best !== null && best.position <= match.position) continue;
    const candidate: EffectiveThreadPriority = {
      ...match,
      source: "jira",
      issueDisplayKey: link.displayKey,
      issueStatus: snapshot.statusCategory,
    };
    if (snapshot.statusCategory === "done") done = candidate;
    else open = candidate;
  }
  const jira = open ?? done;
  if (jira) return jira;
  const agent = thread.priority.agent && findPriorityInScale(scale, thread.priority.agent);
  return agent ? { ...agent, source: "agent", issueDisplayKey: null, issueStatus: null } : null;
}

export function threadJiraRank(thread: Pick<EnvironmentThreadShell, "issues">): string | null {
  let best: string | null = null;
  for (const link of thread.issues ?? []) {
    const rank = jiraSyncOf(link)?.rank ?? null;
    // LexoRank compares by code unit; localeCompare would reorder case and punctuation.
    if (rank !== null && (best === null || rank < best)) best = rank;
  }
  return best;
}

const isStarted = (status: ThreadIssueSyncStatusCategory) =>
  status === "indeterminate" || status === "done";

export function sortInboxThreadsByPriority<T extends InboxThreadInput & PriorityThreadInput>(
  threads: readonly T[],
  scaleFor: (thread: T) => ReadonlyArray<PriorityRef>,
  observedReturnAt?: (thread: T) => number | undefined,
): T[] {
  const returnIndex = new Map(
    sortInboxThreadsByReturn(threads, observedReturnAt).map((thread, index) => [thread, index]),
  );
  const keys = new Map(
    threads.map((thread) => {
      const effective = effectiveThreadPriority(thread, scaleFor(thread));
      return [
        thread,
        {
          position: effective?.position ?? Infinity,
          started: effective?.issueStatus
            ? isStarted(effective.issueStatus)
            : (thread.issues ?? []).some((link) => {
                const sync = jiraSyncOf(link);
                return sync !== null && isStarted(sync.statusCategory);
              }),
          rank: threadJiraRank(thread),
        },
      ];
    }),
  );
  return [...threads].sort((left, right) => {
    const a = keys.get(left)!;
    const b = keys.get(right)!;
    if (a.position !== b.position) return a.position - b.position;
    if (a.started !== b.started) return a.started ? -1 : 1;
    if (a.position !== Infinity && a.rank !== b.rank) {
      if (a.rank === null) return 1;
      if (b.rank === null) return -1;
      return a.rank < b.rank ? -1 : 1;
    }
    return returnIndex.get(left)! - returnIndex.get(right)!;
  });
}

export function ticketPriorityScaleOf(
  config:
    | { readonly ticketPriorityScale?: ReadonlyArray<TicketPriorityScaleEntry> }
    | null
    | undefined,
): ReadonlyArray<TicketPriorityScaleEntry> {
  const scale = config?.ticketPriorityScale;
  return scale && scale.length > 0 ? scale : DEFAULT_TICKET_PRIORITY_SCALE;
}
