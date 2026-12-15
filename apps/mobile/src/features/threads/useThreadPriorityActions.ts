import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { ticketPriorityScaleOf } from "@t3tools/client-runtime/state/thread-priority";
import { parseTicketMenuAction } from "@t3tools/client-runtime/state/thread-priority-presentation";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts";
import { useGT } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";
import { useEnvironmentScope } from "../../state/session";
import { readEnvironmentServerConfig } from "../../state/thread-priority";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";

/** Per thread, so list rows and the priority sheet share one set of actions. */
export function useThreadPriorityActions(
  thread: Pick<EnvironmentThreadShell, "environmentId" | "id"> | null,
) {
  const gt = useGT();
  const canOperate = useEnvironmentScope(
    thread?.environmentId ?? null,
    AuthOrchestrationOperateScope,
  );
  const setPriorityCommand = useAtomCommand(threadEnvironment.setPriority, {
    reportFailure: false,
  });

  const run = async (
    failureTitle: string,
    pending: Promise<AtomCommandResult<unknown, unknown>>,
  ) => {
    const result = await pending;
    if (result._tag === "Success" || isAtomCommandInterrupted(result)) return;
    const cause = squashAtomCommandFailure(result);
    Dialog.alert(failureTitle, cause instanceof Error ? cause.message : gt`Try again.`);
  };

  /** `priorityId` null clears the user's own priority. */
  const setPriority = (priorityId: string | null) => {
    if (thread === null || !canOperate) return;
    const { environmentId } = thread;
    if (priorityId === null) {
      void run(
        gt`Couldn't clear priority`,
        setPriorityCommand({
          environmentId,
          input: { threadId: thread.id, source: "user", priority: null },
        }),
      );
      return;
    }
    const priority = ticketPriorityScaleOf(readEnvironmentServerConfig(environmentId)).find(
      (entry) => entry.id === priorityId,
    );
    if (!priority) {
      Dialog.alert(gt`Couldn't set priority`, gt`That priority is no longer available.`);
      return;
    }
    void run(
      gt`Couldn't set priority`,
      setPriorityCommand({
        environmentId,
        input: {
          threadId: thread.id,
          source: "user",
          priority: { id: priority.id, name: priority.name },
        },
      }),
    );
  };

  /** Returns true when the id was a priority action, so callers continue their own handling otherwise. */
  const handlePriorityMenuAction = (actionId: string): boolean => {
    const action = parseTicketMenuAction(actionId);
    if (action === null) return false;
    switch (action.type) {
      case "set-priority":
        setPriority(action.priorityId);
        return true;
      case "clear-priority":
        setPriority(null);
        return true;
      case "customize-glyphs":
        return false;
    }
  };

  return { canOperate, setPriority, handlePriorityMenuAction };
}

export type ThreadPriorityActions = ReturnType<typeof useThreadPriorityActions>;
