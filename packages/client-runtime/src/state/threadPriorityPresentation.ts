import {
  findPriorityInScale,
  priorityGlyphSettingOf,
  type PriorityGlyph,
  type PriorityRef,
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

type IndicatorThread = Pick<EnvironmentThreadShell, "issues" | "priority">;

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
        { priority: thread.priority, issues: thread.issues ?? [] },
        scale,
        {},
        resolve,
      )?.tooltip ?? null,
  };
}

export function priorityUiAvailability(
  config:
    | { readonly environment?: { readonly capabilities?: { readonly threadTickets?: boolean } } }
    | null
    | undefined,
): { readonly priority: boolean } {
  return { priority: config?.environment?.capabilities?.threadTickets === true };
}

export const PRIORITY_MENU_ID = "priority";
export const PRIORITY_SET_MENU_PREFIX = "priority:set:";
export const PRIORITY_CLEAR_MENU_ID = "priority:clear";
export const PRIORITY_GLYPHS_MENU_ID = "priority:glyphs";

export type TicketMenuAction =
  | { readonly type: "set-priority"; readonly priorityId: string }
  | { readonly type: "clear-priority" }
  | { readonly type: "customize-glyphs" };

/** Scale ids may contain `:` (`default:high`), so only the prefix is stripped. */
export function parseTicketMenuAction(id: string): TicketMenuAction | null {
  if (id === PRIORITY_CLEAR_MENU_ID) return { type: "clear-priority" };
  if (id === PRIORITY_GLYPHS_MENU_ID) return { type: "customize-glyphs" };
  if (id.startsWith(PRIORITY_SET_MENU_PREFIX)) {
    const priorityId = id.slice(PRIORITY_SET_MENU_PREFIX.length);
    return priorityId ? { type: "set-priority", priorityId } : null;
  }
  return null;
}
