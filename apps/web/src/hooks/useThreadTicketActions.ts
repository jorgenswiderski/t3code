import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { ticketPriorityScaleOf } from "@t3tools/client-runtime/state/thread-priority";
import {
  parseTicketMenuAction,
  threadPriorityMenu,
  ticketUiAvailability,
  visibleTicketChips,
} from "@t3tools/client-runtime/state/thread-ticket-presentation";
import type { ScopedThreadRef, ServerConfig, ThreadTicketKey } from "@t3tools/contracts";
import { msg } from "gt-react";

import { openLinkTicketDialog } from "../components/tickets/linkTicketDialogState";
import { openPriorityGlyphsDialog } from "../components/tickets/priorityGlyphsDialogState";
import type { ThreadTicketMenuState } from "../components/threadActionMenu.logic";
import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { m, type MessageResolver } from "../i18n/messages";
import { readEnvironmentServerConfig } from "../state/threadTickets";
import { threadEnvironment } from "../state/threads";
import { useOrchestrationCommand } from "../state/use-orchestration-command";

function failureToast(title: string, error: unknown) {
  toastManager.add(
    stackedThreadToast({
      type: "error",
      title,
      description: error instanceof Error ? error.message : m(msg("An error occurred.")),
    }),
  );
}

/** Computed once for every thread menu so the sidebar and the header cannot drift. */
export function buildTicketMenuState(
  thread: Pick<EnvironmentThreadShell, "ticketLinks" | "issues" | "priority">,
  config: Pick<
    ServerConfig,
    "environment" | "jiraStatus" | "ticketPriorityScale" | "settings"
  > | null,
  resolve: MessageResolver = m,
): ThreadTicketMenuState | undefined {
  const availability = ticketUiAvailability(config);
  if (!availability.priority) return undefined;
  const chips = visibleTicketChips(
    thread.ticketLinks,
    {
      jiraConnected: availability.jiraConnected,
      siteUrl: config?.settings.jira?.siteUrl ?? null,
    },
    resolve,
  );
  return {
    priority: threadPriorityMenu(thread, ticketPriorityScaleOf(config), resolve),
    canLink: availability.linkTicket,
    canCustomizeGlyphs: availability.jiraConnected,
    links: chips.map((chip) => ({
      key: chip.key,
      label: chip.title ? `${chip.key} · ${chip.title}` : chip.key,
    })),
  };
}

export function useThreadTicketActions() {
  const setPriorityCommand = useOrchestrationCommand(threadEnvironment.setPriority, {
    reportFailure: false,
  });
  const unlinkTicketCommand = useOrchestrationCommand(threadEnvironment.unlinkTicket, {
    reportFailure: false,
  });

  const report = async (title: string, run: () => Promise<AtomCommandResult<unknown, unknown>>) => {
    const result = await run();
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      failureToast(title, squashAtomCommandFailure(result));
    }
  };

  /** `priorityId` null clears the user's own priority. */
  const setThreadPriority = (threadRef: ScopedThreadRef, priorityId: string | null) => {
    if (priorityId === null) {
      return report(m(msg("Failed to clear priority")), () =>
        setPriorityCommand({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId, source: "user", priority: null },
        }),
      );
    }
    const priority = ticketPriorityScaleOf(
      readEnvironmentServerConfig(threadRef.environmentId),
    ).find((entry) => entry.id === priorityId);
    if (!priority) {
      failureToast(
        m(msg("Failed to set priority")),
        new Error(m(msg("That priority is no longer available."))),
      );
      return Promise.resolve();
    }
    return report(m(msg("Failed to set priority")), () =>
      setPriorityCommand({
        environmentId: threadRef.environmentId,
        input: {
          threadId: threadRef.threadId,
          source: "user",
          priority: { id: priority.id, name: priority.name },
        },
      }),
    );
  };

  const unlinkThreadTicket = (threadRef: ScopedThreadRef, key: string) =>
    report(m(msg("Failed to unlink ticket")), () =>
      unlinkTicketCommand({
        environmentId: threadRef.environmentId,
        input: { threadId: threadRef.threadId, key: key as ThreadTicketKey },
      }),
    );

  /** Returns true when the id was a ticket action, so callers continue their own switch otherwise. */
  const handleTicketMenuAction = async (
    threadRef: ScopedThreadRef,
    actionId: string,
  ): Promise<boolean> => {
    const action = parseTicketMenuAction(actionId);
    if (action === null) return false;
    switch (action.type) {
      case "set-priority":
        await setThreadPriority(threadRef, action.priorityId);
        break;
      case "clear-priority":
        await setThreadPriority(threadRef, null);
        break;
      case "link-ticket":
        openLinkTicketDialog(threadRef);
        break;
      case "customize-glyphs":
        openPriorityGlyphsDialog(threadRef.environmentId);
        break;
      case "unlink-ticket":
        await unlinkThreadTicket(threadRef, action.key);
        break;
      case "open-tickets":
        return false;
    }
    return true;
  };

  return { handleTicketMenuAction, setThreadPriority, unlinkThreadTicket };
}
