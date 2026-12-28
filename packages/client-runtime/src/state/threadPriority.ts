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

const isDefaultScale = (scale: ReadonlyArray<PriorityRef>) =>
  scale[0]?.id === DEFAULT_TICKET_PRIORITY_SCALE[0]!.id;

/**
 * One order for every environment's priority names, keyed by lowercase name. Where scales disagree
 * on the order, a Jira scale beats the default one. A name the order lacks goes beside its
 * neighbors from its own scale. A scale that shares no name with the order is interleaved with it.
 */
function sharedPriorityOrder(
  scaleByEnvironmentId: ReadonlyMap<string, ReadonlyArray<PriorityRef>>,
): ReadonlyMap<string, number> {
  const scales = [...scaleByEnvironmentId]
    .sort(
      ([leftId, left], [rightId, right]) =>
        Number(isDefaultScale(left)) - Number(isDefaultScale(right)) ||
        leftId.localeCompare(rightId),
    )
    .map(([, scale]) => scale.map((entry) => entry.name.toLowerCase()));
  const order = [...(scales[0] ?? [])];
  for (const names of scales.slice(1)) {
    const sharesName = names.some((name) => order.includes(name));
    names.forEach((name, index) => {
      if (order.includes(name)) return;
      if (!sharesName) {
        order.splice(index * 2, 0, name);
        return;
      }
      const next = names.slice(index + 1).find((later) => order.includes(later));
      order.splice(
        next === undefined ? order.indexOf(names[index - 1]!) + 1 : order.indexOf(next),
        0,
        name,
      );
    });
  }
  return new Map(order.map((name, index) => [name, index]));
}

export function sortInboxThreadsByPriority<T extends InboxThreadInput & PriorityThreadInput>(
  threads: readonly T[],
  scaleFor: (thread: T) => ReadonlyArray<PriorityRef>,
  observedReturnAt?: (thread: T) => number | undefined,
): T[] {
  return sortThreadsByPriority(sortInboxThreadsByReturn(threads, observedReturnAt), scaleFor);
}

/** Threads that tie on priority, progress and Jira rank keep the order they came in. */
export function sortThreadsByPriority<
  T extends PriorityThreadInput & Pick<EnvironmentThreadShell, "environmentId">,
>(threads: readonly T[], scaleFor: (thread: T) => ReadonlyArray<PriorityRef>): T[] {
  const scaleByEnvironmentId = new Map(
    threads.map((thread) => [thread.environmentId, scaleFor(thread)]),
  );
  const sharedOrder = sharedPriorityOrder(scaleByEnvironmentId);
  const keys = new Map(
    threads.map((thread) => {
      const effective = effectiveThreadPriority(
        thread,
        scaleByEnvironmentId.get(thread.environmentId)!,
      );
      return [
        thread,
        {
          position: effective ? sharedOrder.get(effective.ref.name.toLowerCase())! : Infinity,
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
    return 0;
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
