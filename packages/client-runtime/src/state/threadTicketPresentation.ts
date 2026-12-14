import {
  findPriorityInScale,
  jiraBrowseUrl,
  hasVisibleThreadTicketLinks,
  visibleThreadTicketLinks,
  priorityGlyphSettingOf,
  type PriorityGlyph,
  type PriorityRef,
  type ThreadTicketLink,
  type TicketPriorityScaleEntry,
} from "@t3tools/contracts";

import * as Equal from "effect/Equal";
import { mFallback, msg } from "gt-i18n";
import type { M } from "gt-i18n";

import type { EnvironmentThreadShell } from "./models.ts";
import { effectiveThreadPriority, jiraSyncOf } from "./threadPriority.ts";

const GLYPHS_BY_LEVEL: ReadonlyArray<PriorityGlyph> = [
  "highest",
  "high",
  "medium",
  "low",
  "lowest",
];

/** Five glyphs whatever the scale length; the fallback when Jira's icon and name say nothing. */
export function priorityGlyphFromPosition(position: number, scaleLength: number): PriorityGlyph {
  if (scaleLength <= 1) return "medium";
  const level = Math.round((4 * position) / (scaleLength - 1));
  return GLYPHS_BY_LEVEL[Math.min(4, Math.max(0, level))]!;
}

export function automaticPriorityGlyph(
  scale: ReadonlyArray<TicketPriorityScaleEntry>,
  position: number,
): PriorityGlyph {
  return scale[position]?.automaticGlyph ?? priorityGlyphFromPosition(position, scale.length);
}

const NO_GLYPH_SETTINGS: Readonly<Record<string, string>> = {};

/** Keeps the previous object while the choices are unchanged, so rows ignore unrelated settings saves. */
export function priorityGlyphSettingsOf(
  config:
    | { readonly settings: { readonly ticketPriorityGlyphs: Readonly<Record<string, string>> } }
    | null
    | undefined,
  previous: Readonly<Record<string, string>> | null,
): Readonly<Record<string, string>> {
  const next = config?.settings.ticketPriorityGlyphs ?? NO_GLYPH_SETTINGS;
  return previous !== null && Equal.equals(previous, next) ? previous : next;
}

/** Null when the user chose No glyph for that priority. */
export function resolvePriorityGlyph(
  scale: ReadonlyArray<TicketPriorityScaleEntry>,
  position: number,
  glyphSettings: Readonly<Record<string, string>>,
): PriorityGlyph | null {
  const entry = scale[position];
  const chosen = entry ? priorityGlyphSettingOf(glyphSettings, entry.id) : undefined;
  if (chosen === "none") return null;
  return chosen ?? automaticPriorityGlyph(scale, position);
}

/** Counts only priorities on the current scale; ids from another site or a removed priority are ignored. */
export function priorityGlyphSummary(
  scale: ReadonlyArray<TicketPriorityScaleEntry>,
  glyphSettings: Readonly<Record<string, string>>,
): { readonly customized: number; readonly sharing: number; readonly total: number } {
  const glyphs = scale.map((_, position) => resolvePriorityGlyph(scale, position, glyphSettings));
  const counts = new Map<PriorityGlyph, number>();
  for (const glyph of glyphs) if (glyph !== null) counts.set(glyph, (counts.get(glyph) ?? 0) + 1);
  return {
    customized: scale.filter(
      (entry) => priorityGlyphSettingOf(glyphSettings, entry.id) !== undefined,
    ).length,
    sharing: glyphs.filter((glyph) => glyph !== null && counts.get(glyph)! > 1).length,
    total: scale.length,
  };
}

export type ThreadPriorityIndicator =
  | {
      readonly kind: "resolved";
      readonly source: "user" | "jira" | "agent";
      readonly position: number;
      /** Null: the user chose No glyph for this priority. */
      readonly glyph: PriorityGlyph | null;
      readonly name: string;
      readonly ticketKey: string | null;
      readonly tooltip: string;
      readonly accessibilityLabel: string;
    }
  | {
      readonly kind: "unresolved";
      readonly source: "user" | "agent";
      readonly name: string;
      readonly tooltip: string;
      readonly accessibilityLabel: string;
    };

type IndicatorThread = Pick<EnvironmentThreadShell, "ticketLinks" | "issues" | "priority">;

export function threadPriorityIndicator(
  thread: IndicatorThread,
  scale: ReadonlyArray<TicketPriorityScaleEntry>,
  glyphSettings: Readonly<Record<string, string>> = {},
  resolve: M = mFallback,
): ThreadPriorityIndicator | null {
  const effective = effectiveThreadPriority(thread, scale);
  if (effective) {
    const name = effective.ref.name;
    const ticketKey = effective.issueDisplayKey;
    const phrase =
      effective.source === "user"
        ? resolve(msg({ context: "who set a thread's priority" })`You`)
        : effective.source === "jira"
          ? resolve(msg`Jira ${{ ticketKey }}`)
          : resolve(msg("Agent guess"));
    const spoken =
      effective.source === "user"
        ? resolve(msg("set by you"))
        : effective.source === "jira"
          ? resolve(msg`from Jira ${{ ticketKey }}`)
          : resolve(msg("agent's guess"));
    return {
      kind: "resolved",
      source: effective.source,
      position: effective.position,
      glyph: resolvePriorityGlyph(scale, effective.position, glyphSettings),
      name,
      ticketKey: effective.issueDisplayKey,
      tooltip: resolve(msg`${{ name }} · ${{ phrase }}`),
      accessibilityLabel: resolve(msg`Priority ${{ name }}, ${{ spoken }}`),
    };
  }
  const stored = thread.priority.user
    ? ({ source: "user", ref: thread.priority.user } as const)
    : thread.priority.agent
      ? ({ source: "agent", ref: thread.priority.agent } as const)
      : null;
  if (stored === null) return null;
  const name = stored.ref.name;
  const phrase =
    stored.source === "user"
      ? resolve(msg({ context: "who set a thread's priority" })`You`)
      : resolve(msg("Agent guess"));
  const spoken =
    stored.source === "user" ? resolve(msg("set by you")) : resolve(msg("agent's guess"));
  return {
    kind: "unresolved",
    source: stored.source,
    name,
    tooltip: resolve(msg`${{ name }} · ${{ phrase }} · not on this scale`),
    accessibilityLabel: resolve(msg`Priority ${{ name }}, ${{ spoken }}, not on this scale`),
  };
}

/** Rows without any ticket data skip mounting the indicator, so they subscribe to nothing extra. */
export function threadHasTicketData(thread: IndicatorThread): boolean {
  return (
    hasVisibleThreadTicketLinks(thread.ticketLinks) ||
    (thread.issues ?? []).some((link) => jiraSyncOf(link) !== null) ||
    thread.priority.user !== null ||
    thread.priority.agent !== null
  );
}

export function threadPriorityMenu(
  thread: Pick<EnvironmentThreadShell, "priority"> &
    Partial<Pick<EnvironmentThreadShell, "issues">>,
  scale: ReadonlyArray<PriorityRef>,
  resolve: M = mFallback,
): {
  readonly entries: ReadonlyArray<{ readonly ref: PriorityRef; readonly checked: boolean }>;
  readonly canClear: boolean;
  readonly currentLabel: string | null;
} {
  const user = thread.priority.user ? findPriorityInScale(scale, thread.priority.user) : null;
  return {
    entries: scale.map((ref, index) => ({ ref, checked: user?.position === index })),
    canClear: thread.priority.user !== null || thread.priority.agent !== null,
    currentLabel:
      threadPriorityIndicator(
        { priority: thread.priority, ticketLinks: [], issues: thread.issues ?? [] },
        scale,
        {},
        resolve,
      )?.tooltip ?? null,
  };
}

export type TicketChipStatus =
  | {
      readonly kind: "synced";
      readonly name: string;
      readonly tone: "success" | "info" | "neutral";
    }
  | {
      readonly kind: "unreachable";
      readonly reason: "not_found" | "forbidden";
      readonly label: string;
      readonly reasonText: string;
    }
  | { readonly kind: "pending"; readonly label: string; readonly tone: "muted" | "warning" };

export type TicketChipGroup = "inProgress" | "toDo" | "pending" | "unreachable" | "done";

export interface TicketChip {
  readonly key: string;
  readonly title: string | null;
  readonly url: string | null;
  readonly sourceLabel: string;
  readonly priorityName: string | null;
  readonly status: TicketChipStatus;
  readonly group: TicketChipGroup;
  readonly syncedAt: string | null;
  readonly unreachable: boolean;
}

export interface TicketChipContext {
  readonly jiraConnected: boolean;
  readonly siteUrl: string | null;
}

const SOURCE_LABELS: Record<ThreadTicketLink["source"], string> = {
  manual: msg("Linked by you"),
  agent: msg("Linked by the agent"),
  branch: msg("Found in the branch name"),
  "branch-dismissed": msg("Found in the branch name"),
};

export function ticketChipModel(
  link: ThreadTicketLink,
  context: TicketChipContext,
  resolve: M = mFallback,
): TicketChip {
  const status: TicketChipStatus =
    link.syncError !== null
      ? {
          kind: "unreachable",
          reason: link.syncError,
          label: resolve(msg({ context: "ticket status" })`Unreachable`),
          reasonText:
            link.syncError === "forbidden"
              ? resolve(msg("No access"))
              : resolve(msg("Not found, or you can't see it")),
        }
      : link.snapshot !== null
        ? {
            kind: "synced",
            name: link.snapshot.statusName,
            tone:
              link.snapshot.statusCategory === "done"
                ? "success"
                : link.snapshot.statusCategory === "indeterminate"
                  ? "info"
                  : "neutral",
          }
        : {
            kind: "pending",
            label: context.jiraConnected
              ? resolve(msg("Waiting for Jira"))
              : resolve(msg("Jira not connected")),
            tone: context.jiraConnected ? "muted" : "warning",
          };
  return {
    key: link.key,
    title: link.snapshot?.title ?? null,
    url: link.url ?? (context.siteUrl ? jiraBrowseUrl(context.siteUrl, link.key) : null),
    sourceLabel: resolve(SOURCE_LABELS[link.source]),
    priorityName: link.snapshot?.priority?.name ?? null,
    status,
    group: chipGroupOf(link),
    syncedAt: link.snapshot?.syncedAt ?? null,
    unreachable: link.syncError !== null,
  };
}

function chipGroupOf(link: ThreadTicketLink): TicketChipGroup {
  if (link.syncError !== null) return "unreachable";
  if (link.snapshot === null) return "pending";
  switch (link.snapshot.statusCategory) {
    case "done":
      return "done";
    case "indeterminate":
      return "inProgress";
    default:
      return "toDo";
  }
}

export function visibleTicketChips(
  links: ReadonlyArray<ThreadTicketLink>,
  context: TicketChipContext,
  resolve: M = mFallback,
): ReadonlyArray<TicketChip> {
  return visibleThreadTicketLinks(links).map((link) => ticketChipModel(link, context, resolve));
}

export const TICKET_CHIP_GROUP_ORDER: ReadonlyArray<TicketChipGroup> = [
  "inProgress",
  "toDo",
  "pending",
  "unreachable",
  "done",
];

const GROUP_RANK = Object.fromEntries(
  TICKET_CHIP_GROUP_ORDER.map((group, index) => [group, index]),
) as Record<TicketChipGroup, number>;

/** Stable: group order first, link order within a group. The one ordering every surface uses. */
export function orderTicketChips(chips: ReadonlyArray<TicketChip>): ReadonlyArray<TicketChip> {
  return chips
    .map((chip, index) => ({ chip, index }))
    .sort((a, b) => GROUP_RANK[a.chip.group] - GROUP_RANK[b.chip.group] || a.index - b.index)
    .map(({ chip }) => chip);
}

export interface TicketChipGroupModel {
  readonly group: TicketChipGroup;
  readonly label: string;
  readonly tone: "info" | "neutral" | "muted" | "warning" | "success";
  readonly chips: ReadonlyArray<TicketChip>;
  readonly defaultCollapsed: boolean;
}

/** Non-empty groups only, in `TICKET_CHIP_GROUP_ORDER`. */
export function groupTicketChips(
  chips: ReadonlyArray<TicketChip>,
  resolve: M = mFallback,
): ReadonlyArray<TicketChipGroupModel> {
  const models: TicketChipGroupModel[] = [];
  for (const group of TICKET_CHIP_GROUP_ORDER) {
    const members = chips.filter((chip) => chip.group === group);
    const first = members[0];
    if (!first) continue;
    const pending = first.status.kind === "pending" ? first.status : null;
    models.push({
      group,
      label:
        group === "inProgress"
          ? resolve(msg({ context: "ticket status group" })`In progress`)
          : group === "toDo"
            ? resolve(msg({ context: "ticket status group" })`To do`)
            : group === "unreachable"
              ? resolve(msg({ context: "ticket status" })`Unreachable`)
              : group === "done"
                ? resolve(msg({ context: "ticket status group" })`Done`)
                : (pending?.label ?? resolve(msg({ context: "ticket status group" })`Pending`)),
      tone:
        group === "inProgress"
          ? "info"
          : group === "toDo"
            ? "neutral"
            : group === "unreachable"
              ? "warning"
              : group === "done"
                ? "success"
                : (pending?.tone ?? "muted"),
      chips: members,
      defaultCollapsed: group === "unreachable" || group === "done",
    });
  }
  return models;
}

/** The one ticket the inbox card shows. Null when the thread has no visible links. */
export function threadCardTicket(
  thread: IndicatorThread,
  scale: ReadonlyArray<PriorityRef>,
  context: TicketChipContext,
  resolve: M = mFallback,
): { readonly chip: TicketChip; readonly others: number } | null {
  const chips = visibleTicketChips(thread.ticketLinks, context, resolve);
  if (chips.length === 0) return null;
  const effective = effectiveThreadPriority(thread, scale);
  const byPriority =
    effective?.source === "jira"
      ? chips.find((chip) => chip.key === effective.issueDisplayKey)
      : null;
  const chip = byPriority ?? chips.find((candidate) => candidate.group !== "done") ?? chips[0]!;
  return { chip, others: chips.length - 1 };
}

export function ticketHoverSummary(
  chips: ReadonlyArray<TicketChip>,
  cap = 4,
): {
  readonly lines: ReadonlyArray<TicketChip>;
  readonly hidden: number;
  readonly hiddenUnreachable: number;
  readonly hiddenDone: number;
} {
  const ordered = orderTicketChips(chips);
  const hidden = ordered.slice(cap);
  return {
    lines: ordered.slice(0, cap),
    hidden: hidden.length,
    hiddenUnreachable: hidden.filter((chip) => chip.group === "unreachable").length,
    hiddenDone: hidden.filter((chip) => chip.group === "done").length,
  };
}

export interface TicketUiConfigInput {
  readonly environment?: { readonly capabilities?: { readonly threadTickets?: boolean } };
  readonly jiraStatus?: { readonly state: "disconnected" | "connected" | "error" };
}

/** Link UI needs Jira; a missing `jiraStatus` (older server) counts as disconnected. */
export function ticketUiAvailability(config: TicketUiConfigInput | null | undefined): {
  readonly priority: boolean;
  readonly linkTicket: boolean;
  readonly jiraConnected: boolean;
} {
  const priority = config?.environment?.capabilities?.threadTickets === true;
  const state = config?.jiraStatus?.state;
  const jiraConnected = priority && (state === "connected" || state === "error");
  return { priority, linkTicket: jiraConnected, jiraConnected };
}

export function jiraSyncNotice(
  status:
    | {
        readonly state: "disconnected" | "connected" | "error";
        readonly error: { readonly message: string; readonly since: string } | null;
      }
    | undefined,
): { readonly message: string; readonly since: string } | null {
  return status?.state === "error" && status.error
    ? { message: status.error.message, since: status.error.since }
    : null;
}

export const PRIORITY_MENU_ID = "priority";
export const PRIORITY_SET_MENU_PREFIX = "priority:set:";
export const PRIORITY_CLEAR_MENU_ID = "priority:clear";
export const PRIORITY_GLYPHS_MENU_ID = "priority:glyphs";
export const LINK_TICKET_MENU_ID = "link-ticket";
export const UNLINK_TICKET_MENU_PREFIX = "unlink-ticket:";
export const OPEN_TICKETS_MENU_ID = "open-tickets";

export type TicketMenuAction =
  | { readonly type: "set-priority"; readonly priorityId: string }
  | { readonly type: "clear-priority" }
  | { readonly type: "customize-glyphs" }
  | { readonly type: "link-ticket" }
  | { readonly type: "unlink-ticket"; readonly key: string }
  | { readonly type: "open-tickets" };

/** Scale ids may contain `:` (`default:high`), so only the prefix is stripped. */
export function parseTicketMenuAction(id: string): TicketMenuAction | null {
  if (id === PRIORITY_CLEAR_MENU_ID) return { type: "clear-priority" };
  if (id === PRIORITY_GLYPHS_MENU_ID) return { type: "customize-glyphs" };
  if (id === LINK_TICKET_MENU_ID) return { type: "link-ticket" };
  if (id === OPEN_TICKETS_MENU_ID) return { type: "open-tickets" };
  if (id.startsWith(PRIORITY_SET_MENU_PREFIX)) {
    const priorityId = id.slice(PRIORITY_SET_MENU_PREFIX.length);
    return priorityId ? { type: "set-priority", priorityId } : null;
  }
  if (id.startsWith(UNLINK_TICKET_MENU_PREFIX)) {
    const key = id.slice(UNLINK_TICKET_MENU_PREFIX.length);
    return key ? { type: "unlink-ticket", key } : null;
  }
  return null;
}
