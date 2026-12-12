import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { type EnvironmentId, ThreadId } from "@t3tools/contracts";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import {
  migratePersistedTerminalUiStateStoreState,
  selectTerminalEnvironmentId,
  selectThreadTerminalUiState,
  useTerminalUiStateStore,
} from "./terminalUiStateStore";
import { DEFAULT_THREAD_TERMINAL_ID } from "./types";

const THREAD_ID = ThreadId.make("thread-1");
const THREAD_REF = scopeThreadRef("environment-a" as never, THREAD_ID);
const HOST_ENV = "environment-host" as EnvironmentId;
const OTHER_ENV = "environment-other" as EnvironmentId;
const layout = () =>
  selectThreadTerminalUiState(
    useTerminalUiStateStore.getState().terminalUiStateByThreadKey,
    THREAD_REF,
  );

describe("terminalUiStateStore actions", () => {
  beforeEach(() => {
    useTerminalUiStateStore.persist.clearStorage();
    useTerminalUiStateStore.setState({
      terminalUiStateByThreadKey: {},
      serverObservationsByThreadKey: {},
      suppressedTerminalIdsByThreadKey: {},
    });
  });

  it("resets to default and clears persisted entry when closing the last terminal", () => {
    const store = useTerminalUiStateStore.getState();
    store.newTerminal(THREAD_REF, "terminal-only");
    store.closeTerminal(THREAD_REF, "terminal-only");

    expect(
      useTerminalUiStateStore.getState().terminalUiStateByThreadKey[scopedThreadKey(THREAD_REF)],
    ).toBeUndefined();
    expect(
      selectThreadTerminalUiState(
        useTerminalUiStateStore.getState().terminalUiStateByThreadKey,
        THREAD_REF,
      ).terminalIds,
    ).toEqual([]);
  });

  it("keeps a valid active terminal after closing an active split terminal", () => {
    const store = useTerminalUiStateStore.getState();
    store.splitTerminal(THREAD_REF, "terminal-2");
    store.splitTerminal(THREAD_REF, "terminal-3");
    store.closeTerminal(THREAD_REF, "terminal-3");

    const terminalUiState = selectThreadTerminalUiState(
      useTerminalUiStateStore.getState().terminalUiStateByThreadKey,
      THREAD_REF,
    );
    expect(terminalUiState.activeTerminalId).toBe("terminal-2");
    expect(terminalUiState.terminalIds).toEqual(["terminal-2"]);
    expect(terminalUiState.terminalGroups).toEqual([
      { id: "group-terminal-2", terminalIds: ["terminal-2"] },
    ]);
  });

  it("does not import a closed panel terminal from stale metadata", () => {
    const store = useTerminalUiStateStore.getState();
    store.newTerminal(THREAD_REF, "term-2");
    store.closeTerminal(THREAD_REF, "term-1");

    store.reconcileTerminalIds(THREAD_REF, ["term-1", "term-2"]);

    expect(
      selectThreadTerminalUiState(
        useTerminalUiStateStore.getState().terminalUiStateByThreadKey,
        THREAD_REF,
      ).terminalIds,
    ).toEqual(["term-2"]);

    store.newTerminal(THREAD_REF, "term-1");
    expect(
      selectThreadTerminalUiState(
        useTerminalUiStateStore.getState().terminalUiStateByThreadKey,
        THREAD_REF,
      ).terminalIds,
    ).toEqual(["term-2", "term-1"]);
  });

  it("drops terminals the server stops reporting but keeps ones it has not reported yet", () => {
    const store = useTerminalUiStateStore.getState();
    store.setTerminalOpen(THREAD_REF, true);
    store.newTerminal(THREAD_REF, "term-2");
    store.newTerminal(THREAD_REF, "term-3");
    const terminalIds = () =>
      selectThreadTerminalUiState(
        useTerminalUiStateStore.getState().terminalUiStateByThreadKey,
        THREAD_REF,
      ).terminalIds;

    store.reconcileTerminalIds(THREAD_REF, [DEFAULT_THREAD_TERMINAL_ID, "term-2"]);
    expect(terminalIds()).toEqual([DEFAULT_THREAD_TERMINAL_ID, "term-2", "term-3"]);

    store.reconcileTerminalIds(THREAD_REF, [DEFAULT_THREAD_TERMINAL_ID]);
    expect(terminalIds()).toEqual([DEFAULT_THREAD_TERMINAL_ID, "term-3"]);
  });

  it("preserves a vertical split while the terminals reattach to a restarted server", () => {
    const store = useTerminalUiStateStore.getState();
    const firstSnapshot = "manager-1";
    const restartSnapshot = "manager-2";
    store.setTerminalOpen(THREAD_REF, true);
    store.splitTerminalVertical(THREAD_REF, "split");
    const beforeRestart = layout();

    store.reconcileTerminalIds(THREAD_REF, [DEFAULT_THREAD_TERMINAL_ID, "split"], firstSnapshot);
    store.reconcileTerminalIds(THREAD_REF, [], restartSnapshot);
    expect(layout()).toEqual(beforeRestart);

    store.reconcileTerminalIds(THREAD_REF, [DEFAULT_THREAD_TERMINAL_ID], restartSnapshot);
    store.reconcileTerminalIds(THREAD_REF, [DEFAULT_THREAD_TERMINAL_ID, "split"], restartSnapshot);
    expect(layout()).toEqual(beforeRestart);

    store.reconcileTerminalIds(THREAD_REF, [DEFAULT_THREAD_TERMINAL_ID], restartSnapshot);
    expect(layout().terminalIds).toEqual([DEFAULT_THREAD_TERMINAL_ID]);
  });

  it.each([["unmounts right after the close", false]])(
    "keeps a reopened terminal when the drawer %s",
    (_case, staleReconcile) => {
      const store = useTerminalUiStateStore.getState();
      store.setTerminalOpen(THREAD_REF, true);
      store.reconcileTerminalIds(THREAD_REF, [DEFAULT_THREAD_TERMINAL_ID], "manager-1");
      store.closeTerminal(THREAD_REF, DEFAULT_THREAD_TERMINAL_ID);
      if (staleReconcile) {
        store.reconcileTerminalIds(THREAD_REF, [DEFAULT_THREAD_TERMINAL_ID], "manager-1");
      }
      // The drawer is gone now, so nothing reconciles the server dropping the terminal.
      store.ensureTerminal(THREAD_REF, DEFAULT_THREAD_TERMINAL_ID, { open: true });
      store.reconcileTerminalIds(THREAD_REF, [], "manager-1");

      expect(layout().terminalOpen).toBe(true);
      expect(layout().terminalIds).toEqual([DEFAULT_THREAD_TERMINAL_ID]);
    },
  );

  it("records the environment of a tab opened off the thread environment", () => {
    const store = useTerminalUiStateStore.getState();
    store.newTerminal(THREAD_REF, "terminal-1");
    store.newTerminal(THREAD_REF, "terminal-2", HOST_ENV);
    store.newTerminal(THREAD_REF, "terminal-3", THREAD_REF.environmentId);

    const state = layout();
    expect(state.terminalEnvironmentIdById).toEqual({ "terminal-2": HOST_ENV });
    expect(selectTerminalEnvironmentId(state, THREAD_REF, "terminal-2")).toBe(HOST_ENV);
    expect(selectTerminalEnvironmentId(state, THREAD_REF, "terminal-1")).toBe(
      THREAD_REF.environmentId,
    );
  });

  it("records the environment for split tabs too", () => {
    const store = useTerminalUiStateStore.getState();
    store.newTerminal(THREAD_REF, "terminal-1");
    store.splitTerminal(THREAD_REF, "terminal-2", HOST_ENV);
    store.splitTerminalVertical(THREAD_REF, "terminal-3", HOST_ENV);

    expect(layout().terminalEnvironmentIdById).toEqual({
      "terminal-2": HOST_ENV,
      "terminal-3": HOST_ENV,
    });
  });

  it("drops the environment entry when its tab is closed or reconciled away", () => {
    const store = useTerminalUiStateStore.getState();
    store.newTerminal(THREAD_REF, "terminal-1");
    store.newTerminal(THREAD_REF, "terminal-2", HOST_ENV);
    store.newTerminal(THREAD_REF, "terminal-3", HOST_ENV);

    store.closeTerminal(THREAD_REF, "terminal-2");
    expect(layout().terminalEnvironmentIdById).toEqual({ "terminal-3": HOST_ENV });

    store.reconcileTerminalIds(THREAD_REF, ["terminal-1", "terminal-3"]);
    store.reconcileTerminalIds(THREAD_REF, ["terminal-1"]);
    expect(layout().terminalEnvironmentIdById).toEqual({});
  });

  it("replaces a tab in its split slot and keeps the closed id from coming back", () => {
    const store = useTerminalUiStateStore.getState();
    store.newTerminal(THREAD_REF, "terminal-1");
    store.splitTerminalVertical(THREAD_REF, "terminal-2", HOST_ENV);
    store.splitTerminal(THREAD_REF, "terminal-3");
    store.setActiveTerminal(THREAD_REF, "terminal-2");

    store.replaceTerminal(THREAD_REF, "terminal-2", "terminal-4", OTHER_ENV);

    const state = layout();
    expect(state.terminalIds).toEqual(["terminal-1", "terminal-4", "terminal-3"]);
    expect(state.terminalGroups).toEqual([
      { id: "group-terminal-1", terminalIds: ["terminal-1", "terminal-4", "terminal-3"] },
    ]);
    expect(state.activeTerminalId).toBe("terminal-4");
    expect(state.terminalEnvironmentIdById).toEqual({ "terminal-4": OTHER_ENV });

    store.reconcileTerminalIds(THREAD_REF, [
      "terminal-1",
      "terminal-2",
      "terminal-3",
      "terminal-4",
    ]);
    expect(layout().terminalIds).not.toContain("terminal-2");
  });

  it("defaults the environment map when migrating state persisted before it existed", () => {
    const migrated = migratePersistedTerminalUiStateStoreState(
      {
        terminalUiStateByThreadKey: {
          [scopedThreadKey(THREAD_REF)]: {
            terminalOpen: true,
            terminalHeight: 320,
            terminalIds: ["term-1"],
            activeTerminalId: "term-1",
            terminalGroups: [{ id: "group-term-1", terminalIds: ["term-1"] }],
            activeTerminalGroupId: "group-term-1",
          },
        },
      },
      1,
    );

    expect(
      migrated.terminalUiStateByThreadKey?.[scopedThreadKey(THREAD_REF)]?.terminalEnvironmentIdById,
    ).toEqual({});
  });
});
