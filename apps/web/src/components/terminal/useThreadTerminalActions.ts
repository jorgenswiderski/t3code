import {
  AuthTerminalOperateScope,
  AuthTerminalReadScope,
  type EnvironmentId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import { projectScriptCwd, projectScriptRuntimeEnv } from "@t3tools/shared/projectScripts";
import { nextTerminalId } from "@t3tools/shared/terminalLabels";
import { useComposerDraftStore } from "../../composerDraftStore";
import { useStableCallback } from "../../hooks/useStableCallback";
import { randomUUID } from "~/lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { selectThreadRightPanelState, useRightPanelStore } from "../../rightPanelStore";
import { useProject, useThreadWorkspace } from "../../state/entities";
import { environmentPresentations, environmentSummaries } from "../../state/presentation";
import { environmentProjects } from "../../state/projects";
import { readEnvironmentScope } from "../../state/session";
import { terminalEnvironment } from "../../state/terminal";
import { knownTerminalSessionsAtom, useKnownTerminalSessions } from "../../state/terminalSessions";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  selectTerminalEnvironmentId,
  selectThreadTerminalUiState,
  useTerminalUiStateStore,
} from "../../terminalUiStateStore";
import { closingTerminalIds, holdTerminalIdWhileClosing } from "./closingTerminals";
import { resolveTerminalEnvironmentTargets } from "./terminalEnvironmentTargets";
import { terminalInputWriter } from "./terminalInputWriter";

/** Where a new terminal starts. Omitted fields fall back to the thread's project and worktree. */
export interface TerminalLaunchLocation {
  readonly cwd: string;
  readonly worktreePath: string | null;
  /** The project root on the terminal's environment; defaults to the thread project's. */
  readonly projectRoot?: string;
}

/** Allocate terminal ids and launch locations centrally so all surfaces share one view of sessions. */
export function useThreadTerminalActions(threadRef: ScopedThreadRef | null) {
  const openTerminalCommand = useAtomCommand(terminalEnvironment.open, "terminal open");
  const writeTerminal = useAtomCommand(terminalEnvironment.write, "terminal write");
  const closeTerminalCommand = useAtomCommand(terminalEnvironment.close, "terminal close");
  const serverWorkspace = useThreadWorkspace(threadRef);
  const draftThread = useComposerDraftStore((store) =>
    threadRef ? store.getDraftThreadByRef(threadRef) : null,
  );
  const projectRef =
    threadRef && serverWorkspace
      ? scopeProjectRef(threadRef.environmentId, serverWorkspace.projectId)
      : draftThread
        ? scopeProjectRef(draftThread.environmentId, draftThread.projectId)
        : null;
  const project = useProject(projectRef);
  const threadWorktreePath = serverWorkspace?.worktreePath ?? draftThread?.worktreePath ?? null;
  const knownSessions = useKnownTerminalSessions({
    environmentId: threadRef?.environmentId ?? null,
    threadId: threadRef?.threadId ?? null,
  });
  const drawerTerminalIds = useTerminalUiStateStore(
    (state) => selectThreadTerminalUiState(state.terminalUiStateByThreadKey, threadRef).terminalIds,
  );
  const panelSurfaces = useRightPanelStore(
    (state) => selectThreadRightPanelState(state.byThreadKey, threadRef).surfaces,
  );

  const canWrite = (environmentId?: EnvironmentId) =>
    threadRef !== null &&
    readEnvironmentScope(environmentId ?? threadRef.environmentId, AuthTerminalOperateScope);

  const terminalEnvironmentId = (terminalId: string, target = threadRef) =>
    target === null
      ? null
      : selectTerminalEnvironmentId(
          selectThreadTerminalUiState(
            useTerminalUiStateStore.getState().terminalUiStateByThreadKey,
            target,
          ),
          target,
          terminalId,
        );

  /** The thread's sessions on an environment; null while its list is unknown or unreadable. */
  const readKnownSessions = (environmentId: EnvironmentId) =>
    threadRef !== null && readEnvironmentScope(environmentId, AuthTerminalReadScope)
      ? appAtomRegistry.get(knownTerminalSessionsAtom(environmentId, threadRef.threadId))
      : null;

  // Server lists lag and colliding ids share a PTY; without read access, suffix ids to avoid unseen sessions.
  const allocateTerminalId = (environmentId?: EnvironmentId) => {
    const targetEnvironmentId = environmentId ?? threadRef?.environmentId ?? null;
    const isForeign =
      threadRef !== null &&
      targetEnvironmentId !== null &&
      targetEnvironmentId !== threadRef.environmentId;
    const targetSessions = isForeign ? readKnownSessions(targetEnvironmentId) : null;
    const ids = new Set([
      ...(knownSessions ?? []).map((session) => session.target.terminalId),
      ...(targetSessions ?? []).map((session) => session.target.terminalId),
      ...drawerTerminalIds,
      ...panelSurfaces.flatMap((surface) =>
        surface.kind === "terminal" ? surface.terminalIds : [],
      ),
      ...(threadRef ? closingTerminalIds(threadRef) : []),
    ]);
    const canReuse =
      knownSessions !== null &&
      threadRef !== null &&
      readEnvironmentScope(threadRef.environmentId, AuthTerminalReadScope) &&
      (!isForeign || targetSessions !== null);
    return nextTerminalId([...ids], canReuse ? undefined : randomUUID());
  };

  // Reads at call time so every consumer of this hook does not re-render on project changes.
  const resolveTargets = (
    environments: ReadonlyArray<{ readonly environmentId: EnvironmentId; readonly label: string }>,
  ) =>
    !project || !threadRef
      ? []
      : resolveTerminalEnvironmentTargets({
          threadEnvironmentId: threadRef.environmentId,
          threadProject: project,
          threadWorktreePath,
          projects: appAtomRegistry.get(environmentProjects.projectsAtom),
          environments,
          connectedEnvironmentIds: new Set(
            appAtomRegistry.get(environmentSummaries.connectedEnvironmentIdsAtom),
          ),
          operableEnvironmentIds: new Set(
            environments.map(({ environmentId }) => environmentId).filter(canWrite),
          ),
        });

  /** Every connected environment, and where a terminal for this thread would start on it. */
  const listEnvironmentTargets = () =>
    resolveTargets(
      Array.from(
        appAtomRegistry.get(environmentPresentations.presentationsAtom),
        ([environmentId, presentation]) => ({
          environmentId,
          label: presentation.entry.target.label,
        }),
      ),
    );

  const defaultLaunchLocation = (environmentId: EnvironmentId): TerminalLaunchLocation | null => {
    if (!project || !threadRef) return null;
    if (environmentId === threadRef.environmentId) {
      return {
        cwd: projectScriptCwd({
          project: { cwd: project.workspaceRoot },
          worktreePath: threadWorktreePath,
        }),
        worktreePath: threadWorktreePath,
      };
    }
    return resolveTargets([{ environmentId, label: "" }])[0]?.location ?? null;
  };

  /** The environment to open on: the requested one when it can host a terminal, else the thread's. */
  const resolveLaunchEnvironmentId = (environmentId: EnvironmentId) =>
    threadRef === null ||
    environmentId === threadRef.environmentId ||
    (canWrite(environmentId) && defaultLaunchLocation(environmentId) !== null)
      ? environmentId
      : threadRef.environmentId;

  /** place mounts the destination before the server open resolves. */
  const launchTerminal = (input: {
    readonly place: (terminalId: string) => void;
    readonly terminalId?: string;
    readonly location?: TerminalLaunchLocation | null;
    readonly environmentId?: EnvironmentId;
    readonly extraEnv?: Record<string, string>;
    readonly stopOnSettle?: boolean;
    readonly size?: { readonly cols: number; readonly rows: number };
  }) => {
    if (!threadRef || !project) return null;
    const environmentId = input.environmentId ?? threadRef.environmentId;
    if (!canWrite(environmentId)) return null;
    const location = input.location ?? defaultLaunchLocation(environmentId);
    if (!location) return null;
    const terminalId = input.terminalId ?? allocateTerminalId(environmentId);
    input.place(terminalId);
    const result = openTerminalCommand({
      environmentId,
      input: {
        threadId: threadRef.threadId,
        terminalId,
        cwd: location.cwd,
        ...(location.worktreePath !== null ? { worktreePath: location.worktreePath } : {}),
        env: projectScriptRuntimeEnv({
          project: { cwd: location.projectRoot ?? project.workspaceRoot },
          worktreePath: location.worktreePath,
          ...(input.extraEnv ? { extraEnv: input.extraEnv } : {}),
        }),
        ...input.size,
        ...(input.stopOnSettle !== undefined ? { stopOnSettle: input.stopOnSettle } : {}),
      },
    });
    return { terminalId, result };
  };

  /** Ends a session and deletes its history. A failed close falls back to typing `exit`. */
  const closeTerminalSession = (terminalId: string, target = threadRef) => {
    const environmentId = terminalEnvironmentId(terminalId, target);
    if (
      !target ||
      environmentId === null ||
      !readEnvironmentScope(environmentId, AuthTerminalOperateScope)
    )
      return;
    const threadId = target.threadId;
    void holdTerminalIdWhileClosing(target, terminalId, async () => {
      const closeResult = await closeTerminalCommand({
        environmentId,
        input: { threadId, terminalId, deleteHistory: true },
      });
      if (
        closeResult._tag === "Failure" &&
        !isAtomCommandInterrupted(closeResult) &&
        readEnvironmentScope(environmentId, AuthTerminalOperateScope)
      ) {
        await writeTerminal({ environmentId, input: { threadId, terminalId, data: "exit\n" } });
      }
    });
  };

  /** Splits input longer than one `terminal.write`, queued behind input typed into the drawer. */
  const writeToTerminal = async (terminalId: string, data: string) => {
    const environmentId = terminalEnvironmentId(terminalId);
    if (!threadRef || environmentId === null || !canWrite(environmentId)) return null;
    const { threadId } = threadRef;
    const results: Array<Awaited<ReturnType<typeof writeTerminal>>> = [];
    await terminalInputWriter(JSON.stringify([environmentId, threadId, terminalId]))(
      data,
      async (chunk, framing) => {
        const result = await writeTerminal({
          environmentId,
          input: { threadId, terminalId, data: chunk, ...framing },
        });
        results.push(result);
        return result._tag === "Success";
      },
    );
    return results.find((result) => result._tag === "Failure") ?? results.at(-1) ?? null;
  };

  return {
    canWrite: useStableCallback(canWrite),
    allocateTerminalId: useStableCallback(allocateTerminalId),
    readKnownSessions: useStableCallback(readKnownSessions),
    listEnvironmentTargets: useStableCallback(listEnvironmentTargets),
    resolveLaunchEnvironmentId: useStableCallback(resolveLaunchEnvironmentId),
    launchTerminal: useStableCallback(launchTerminal),
    closeTerminalSession: useStableCallback(closeTerminalSession),
    writeToTerminal: useStableCallback(writeToTerminal),
  };
}
