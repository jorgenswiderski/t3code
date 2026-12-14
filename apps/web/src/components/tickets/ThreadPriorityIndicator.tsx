import { useMessages } from "gt-react";
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { threadPriorityIndicator } from "@t3tools/client-runtime/state/thread-ticket-presentation";
import { CircleDashedIcon } from "lucide-react";

import {
  environmentTicketPriorityGlyphsAtom,
  environmentTicketPriorityScaleAtom,
} from "~/state/threadTickets";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { PRIORITY_GLYPHS } from "./priorityGlyphs";

/** Mounted only for threads with ticket data, so other rows pay nothing. */
export function ThreadPriorityIndicator({
  thread,
}: {
  readonly thread: Pick<
    EnvironmentThreadShell,
    "environmentId" | "ticketLinks" | "issues" | "priority"
  >;
}) {
  const scale = useAtomValue(environmentTicketPriorityScaleAtom(thread.environmentId));
  const glyphSettings = useAtomValue(environmentTicketPriorityGlyphsAtom(thread.environmentId));
  const m = useMessages();
  const indicator = threadPriorityIndicator(thread, scale, glyphSettings, m);
  if (indicator === null) return null;
  const glyph = indicator.kind === "resolved" ? indicator.glyph : "unresolved";
  if (glyph === null) return null;
  const dataAttributes =
    indicator.kind === "resolved"
      ? {
          "data-thread-priority": indicator.source,
          "data-thread-priority-position": indicator.position,
        }
      : { "data-thread-priority-unresolved": "" };
  const { Icon, tone } =
    glyph === "unresolved"
      ? { Icon: CircleDashedIcon, tone: "text-muted-foreground/65" }
      : PRIORITY_GLYPHS[glyph];
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            role="img"
            aria-label={indicator.accessibilityLabel}
            className="inline-flex shrink-0 items-center"
            {...dataAttributes}
          />
        }
      >
        <Icon aria-hidden className={`size-3 shrink-0 ${tone}`} />
      </TooltipTrigger>
      <TooltipPopup side="top">{indicator.tooltip}</TooltipPopup>
    </Tooltip>
  );
}
