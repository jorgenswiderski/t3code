import {
  DEFAULT_TICKET_PRIORITY_SCALE,
  findPriorityInScale,
  isReadableThreadTicketLink,
  type PriorityRef,
  type TicketPriorityScaleEntry,
  type ThreadTicketKey,
  type ThreadTicketStatusCategory,
} from "@t3tools/contracts";

import type { EnvironmentThreadShell } from "./models.ts";
import { sortInboxThreadsByReturn, type InboxThreadInput } from "./threadInbox.ts";

export type ThreadPrioritySource = "user" | "jira" | "agent";

export interface EffectiveThreadPriority {
  readonly ref: PriorityRef;
  readonly source: ThreadPrioritySource;
  readonly position: number;
  readonly ticketKey: ThreadTicketKey | null;
  readonly ticketStatus: ThreadTicketStatusCategory | null;
}

type PriorityThreadInput = Pick<EnvironmentThreadShell, "ticketLinks" | "priority">;

export function effectiveThreadPriority(
  thread: PriorityThreadInput,
  scale: ReadonlyArray<PriorityRef>,
): EffectiveThreadPriority | null {
  const user = thread.priority.user && findPriorityInScale(scale, thread.priority.user);
  if (user) return { ...user, source: "user", ticketKey: null, ticketStatus: null };
  // A Done ticket's priority counts only when no open ticket has one.
  let open: EffectiveThreadPriority | null = null;
  let done: EffectiveThreadPriority | null = null;
  for (const link of thread.ticketLinks) {
    const snapshot = isReadableThreadTicketLink(link) ? link.snapshot : null;
    if (!snapshot?.priority) continue;
    const match = findPriorityInScale(scale, snapshot.priority);
    if (!match) continue;
    const best = snapshot.statusCategory === "done" ? done : open;
    if (best !== null && best.position <= match.position) continue;
    const candidate: EffectiveThreadPriority = {
      ...match,
      source: "jira",
      ticketKey: link.key,
      ticketStatus: snapshot.statusCategory,
    };
    if (snapshot.statusCategory === "done") done = candidate;
    else open = candidate;
  }
  const jira = open ?? done;
  if (jira) return jira;
  const agent = thread.priority.agent && findPriorityInScale(scale, thread.priority.agent);
  return agent ? { ...agent, source: "agent", ticketKey: null, ticketStatus: null } : null;
}

export function threadJiraRank(thread: Pick<EnvironmentThreadShell, "ticketLinks">): string | null {
  let best: string | null = null;
  for (const link of thread.ticketLinks) {
    const rank = isReadableThreadTicketLink(link) ? (link.snapshot?.rank ?? null) : null;
    // LexoRank compares by code unit; localeCompare would reorder case and punctuation.
    if (rank !== null && (best === null || rank < best)) best = rank;
  }
  return best;
}

const isStarted = (status: ThreadTicketStatusCategory) =>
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
          started: effective?.ticketStatus
            ? isStarted(effective.ticketStatus)
            : thread.ticketLinks.some(
                (link) =>
                  isReadableThreadTicketLink(link) &&
                  link.snapshot !== null &&
                  isStarted(link.snapshot.statusCategory),
              ),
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
