import { ThreadId } from "@t3tools/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  lineageGroupKey,
  lineageWorkflowKey,
  lineageWorkflowPhaseKey,
  markThreadUnread,
  markThreadVisited,
  parsePersistedState,
  PERSISTED_STATE_KEY,
  type PersistedUiState,
  persistState,
  reorderProjects,
  setLineageExpanded,
  setTicketsExpanded,
  ticketsGroupKey,
  type UiState,
} from "./uiStateStore";

function makeUiState(overrides: Partial<UiState> = {}): UiState {
  return {
    projectExpandedById: {},
    projectOrder: [],
    sidebarProjectScopeKeys: [],
    threadLastVisitedAtById: {},
    lineageExpandedByKey: {},
    ticketsExpandedByKey: {},
    defaultAdvertisedEndpointKey: null,
    pullRequestMergeMethod: "merge",
    ...overrides,
  };
}

describe("uiStateStore pure functions", () => {
  it("stores server timestamps without moving visit state backwards", () => {
    const threadId = ThreadId.make("thread-1");
    const initialState = makeUiState();
    const visited = markThreadVisited(initialState, threadId, "2026-02-25T12:30:00.700Z");

    expect(visited.threadLastVisitedAtById[threadId]).toBe("2026-02-25T12:30:00.700Z");
    expect(markThreadVisited(visited, threadId, "2026-02-25T12:30:00.000Z")).toBe(visited);
    expect(markThreadVisited(visited, threadId, "not-a-date")).toBe(visited);
  });

  it("marks a completed thread unread using the server completion timestamp", () => {
    const threadId = ThreadId.make("thread-1");
    const initialState = makeUiState({
      threadLastVisitedAtById: {
        [threadId]: "2026-02-25T12:35:00.000Z",
      },
    });

    const next = markThreadUnread(initialState, threadId, "2026-02-25T12:30:00.000Z");

    expect(next.threadLastVisitedAtById[threadId]).toBe("2026-02-25T12:29:59.999Z");
    expect(markThreadUnread(next, threadId, null)).toBe(next);
  });

  it("moves grouped project members together", () => {
    const keyALocal = "env-local:proj-a";
    const keyARemote = "env-remote:proj-a";
    const keyB = "env-local:proj-b";
    const keyC = "env-local:proj-c";
    const currentOrder = [keyALocal, keyARemote, keyB, keyC];

    const next = reorderProjects(makeUiState(), currentOrder, [keyALocal, keyARemote], [keyC]);

    expect(next.projectOrder).toEqual([keyB, keyC, keyALocal, keyARemote]);
  });

  it("stores explicit lineage expansion choices and toggles them back", () => {
    const key = lineageWorkflowKey("env-1", "workflow-1");
    const expanded = setLineageExpanded(makeUiState(), key, true);

    expect(expanded.lineageExpandedByKey).toEqual({ [key]: true });
    expect(setLineageExpanded(expanded, key, false).lineageExpandedByKey).toEqual({ [key]: false });
  });

  it("returns the same state when a lineage choice does not change", () => {
    const key = lineageGroupKey("env-1:thread-1", "previous");
    const state = setLineageExpanded(makeUiState(), key, false);

    expect(setLineageExpanded(state, key, false)).toBe(state);
  });

  it("keeps lineage choices separate per workflow, phase, environment, and thread", () => {
    const keys = [
      lineageWorkflowKey("env-1", "workflow-1"),
      lineageWorkflowKey("env-2", "workflow-1"),
      lineageWorkflowPhaseKey("env-1", "workflow-1", 0),
      lineageWorkflowPhaseKey("env-1", "workflow-1", 1),
      lineageGroupKey("env-1:thread-1", "previous"),
      lineageGroupKey("env-1:thread-2", "previous"),
    ];

    expect(new Set(keys).size).toBe(keys.length);
    const state = setLineageExpanded(makeUiState(), keys[2]!, true);
    expect(state.lineageExpandedByKey[keys[3]!]).toBeUndefined();
  });
});

describe("parsePersistedState", () => {
  it("hydrates raw UI-owned state without server entities", () => {
    const parsed = parsePersistedState({
      projectExpandedById: {
        logical: false,
        invalid: "no" as unknown as boolean,
      },
      projectOrder: ["physical-b", "", "physical-a", "physical-b"],
      threadLastVisitedAtById: {
        "environment:thread-1": "2026-02-25T12:35:00.000Z",
        invalid: "not-a-date",
      },
      defaultAdvertisedEndpointKey: "desktop-core:lan:http",
    });

    expect(parsed).toEqual({
      projectExpandedById: {
        logical: false,
      },
      projectOrder: ["physical-b", "physical-a"],
      threadLastVisitedAtById: {
        "environment:thread-1": "2026-02-25T12:35:00.000Z",
      },
      defaultAdvertisedEndpointKey: "desktop-core:lan:http",
      sidebarProjectScopeKeys: [],
      pullRequestMergeMethod: "merge",
      lineageExpandedByKey: {},
      ticketsExpandedByKey: {},
    });
  });
});

function createLocalStorageStub(): Storage {
  const store = new Map<string, string>();
  return {
    clear: () => {
      store.clear();
    },
    getItem: (key) => store.get(key) ?? null,
    key: (index) => [...store.keys()][index] ?? null,
    get length() {
      return store.size;
    },
    removeItem: (key) => {
      store.delete(key);
    },
    setItem: (key, value) => {
      store.set(key, value);
    },
  };
}

describe("uiStateStore persistence", () => {
  let localStorageStub: Storage;

  beforeEach(() => {
    localStorageStub = createLocalStorageStub();
    vi.stubGlobal("window", { localStorage: localStorageStub });
    vi.stubGlobal("localStorage", localStorageStub);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("persists raw UI preferences including thread visit markers", () => {
    const state = makeUiState({
      projectExpandedById: {
        logical: false,
      },
      projectOrder: ["physical-b", "physical-a"],
      threadLastVisitedAtById: {
        "environment:thread-1": "2026-02-25T12:35:00.000Z",
      },
      defaultAdvertisedEndpointKey: "desktop-core:lan:http",
    });

    persistState(state);

    const persisted = JSON.parse(
      localStorageStub.getItem(PERSISTED_STATE_KEY) ?? "{}",
    ) as PersistedUiState;
    expect(persisted).toEqual({
      projectExpandedById: {
        logical: false,
      },
      projectOrder: ["physical-b", "physical-a"],
      threadLastVisitedAtById: {
        "environment:thread-1": "2026-02-25T12:35:00.000Z",
      },
      defaultAdvertisedEndpointKey: "desktop-core:lan:http",
      sidebarProjectScopeKeys: [],
      sidebarProjectScopeKey: null,
      pullRequestMergeMethod: "merge",
    });
    expect(parsePersistedState(persisted)).toEqual({
      ...state,
    });
  });

  it("does not persist or restore lineage or ticket fold state", () => {
    const state = setTicketsExpanded(
      setLineageExpanded(makeUiState(), lineageWorkflowKey("env-1", "workflow-1"), true),
      ticketsGroupKey("env-1:thread-1", "done"),
      true,
    );

    persistState(state);

    const raw = localStorageStub.getItem(PERSISTED_STATE_KEY) ?? "{}";
    expect(raw).not.toContain("lineage");
    expect(raw).not.toContain("workflow-1");
    expect(raw).not.toContain("tickets");
    expect(
      parsePersistedState({ lineageExpandedByKey: { a: true } } as PersistedUiState)
        .lineageExpandedByKey,
    ).toEqual({});
    expect(
      parsePersistedState({ ticketsExpandedByKey: { a: true } } as PersistedUiState)
        .ticketsExpandedByKey,
    ).toEqual({});
  });
});
