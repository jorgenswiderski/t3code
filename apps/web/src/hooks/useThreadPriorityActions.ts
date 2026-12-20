import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { ticketPriorityScaleOf } from "@t3tools/client-runtime/state/thread-priority";
import {
  parseTicketMenuAction,
  priorityUiAvailability,
  threadPriorityMenu,
} from "@t3tools/client-runtime/state/thread-priority-presentation";
import type { ScopedThreadRef, ServerConfig } from "@t3tools/contracts";
import { msg, useMessages } from "gt-react";

import { openPriorityGlyphsDialog } from "../components/tickets/priorityGlyphsDialogState";
import type { ThreadPriorityMenuState } from "../components/threadActionMenu.logic";
import { stackedThreadToast, toastManager } from "../components/ui/toast";
import type { MessageResolver } from "../i18n/messages";
import { readEnvironmentServerConfig } from "../state/threadPriority";
import { threadEnvironment } from "../state/threads";
import { useOrchestrationCommand } from "../state/use-orchestration-command";

function failureToast(m: MessageResolver, title: string, error: unknown) {
  toastManager.add(
    stackedThreadToast({
      type: "error",
      title,
      description: error instanceof Error ? error.message : m(msg("An error occurred.")),
    }),
  );
}

/** Computed once for every thread menu so the sidebar and the header cannot drift. */
export function buildPriorityMenuState(
  thread: Pick<EnvironmentThreadShell, "issues" | "priority">,
  config: Pick<ServerConfig, "environment" | "ticketPriorityScale"> | null,
  resolve: MessageResolver,
): ThreadPriorityMenuState | undefined {
  if (!priorityUiAvailability(config).priority) return undefined;
  return threadPriorityMenu(thread, ticketPriorityScaleOf(config), resolve);
}

export function useThreadPriorityActions() {
  const m = useMessages();
  const setPriorityCommand = useOrchestrationCommand(threadEnvironment.setPriority, {
    reportFailure: false,
  });

  const report = async (title: string, run: () => Promise<AtomCommandResult<unknown, unknown>>) => {
    const result = await run();
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      failureToast(m, title, squashAtomCommandFailure(result));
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
        m,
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

  /** Returns true when the id was a priority action, so callers continue their own switch otherwise. */
  const handlePriorityMenuAction = async (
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
      case "customize-glyphs":
        openPriorityGlyphsDialog(threadRef.environmentId);
        break;
    }
    return true;
  };

  return { handlePriorityMenuAction, setThreadPriority };
}
