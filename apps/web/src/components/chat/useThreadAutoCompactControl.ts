import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { msg, useGT } from "gt-react";
import { useStableCallback } from "../../hooks/useStableCallback";
import { useComposerDraftStore, type ComposerThreadTarget } from "../../composerDraftStore";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { m } from "../../i18n/messages";
import { stackedThreadToast, toastManager } from "../ui/toast";

/**
 * The auto-compact value the composer shows and how it changes. Before the thread exists the value
 * lives in the composer draft (and travels with creation); afterwards it is thread state and a
 * change is a command, so the control follows the thread shell once the event lands.
 */
export function useThreadAutoCompactControl(input: {
  isLocalDraftThread: boolean;
  composerDraftTarget: ComposerThreadTarget;
  environmentId: EnvironmentId;
  threadId: ThreadId;
  serverStored: number | null | undefined;
  canOperateThread: boolean;
}): {
  stored: number | null;
  disabledReason: string | null;
  onChange: (tokens: number | null) => void;
} {
  const { isLocalDraftThread, composerDraftTarget, environmentId, threadId, canOperateThread } =
    input;
  const gt = useGT();
  const draftStored = useComposerDraftStore(
    (store) => store.getComposerDraft(composerDraftTarget)?.autoCompactTokens ?? null,
  );
  const setDraftAutoCompactTokens = useComposerDraftStore((store) => store.setAutoCompactTokens);
  const setThreadAutoCompact = useOrchestrationCommand(threadEnvironment.setAutoCompact, {
    reportFailure: false,
  });

  const onChange = useStableCallback((tokens: number | null) => {
    if (isLocalDraftThread) {
      setDraftAutoCompactTokens(composerDraftTarget, tokens);
      return;
    }
    void (async () => {
      const result = await setThreadAutoCompact({
        environmentId,
        input: { threadId, autoCompactTokens: tokens, createdAt: new Date().toISOString() },
      });
      if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
      const error = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: m(msg("Could not change auto-compact")),
          description: error instanceof Error ? error.message : m(msg("An error occurred.")),
        }),
      );
    })();
  });

  return {
    stored: isLocalDraftThread ? draftStored : (input.serverStored ?? null),
    disabledReason:
      !isLocalDraftThread && !canOperateThread ? gt`This connection cannot change threads.` : null,
    onChange,
  };
}
