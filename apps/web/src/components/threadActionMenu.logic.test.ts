import {
  DEFAULT_TICKET_PRIORITY_SCALE,
  EMPTY_THREAD_PRIORITY,
  type ContextMenuItem,
} from "@t3tools/contracts";
import { threadPriorityMenu } from "@t3tools/client-runtime/state/thread-priority-presentation";
import { describe, expect, it } from "vite-plus/test";

import {
  buildSidebarThreadMenuItems,
  buildThreadActionMenuItems,
  type ThreadActionMenuState,
} from "./threadActionMenu.logic";

const baseState: ThreadActionMenuState = {
  canOperate: true,
  branch: null,
  isPinned: false,
  isSettled: false,
  autoSettleEnabled: true,
  isSnoozed: false,
  canSnoozeNow: true,
  isRegeneratingTitle: false,
  isRunning: false,
  hasCompletedRun: true,
  supports: {
    settlement: true,
    autoSettleOptOut: true,
    snooze: true,
    pinning: true,
    titleRegeneration: true,
  },
  snoozePresets: [
    { id: "hour", label: "In 1 hour", whenLabel: "3:00 PM", snoozedUntil: "2026-08-07T15:00:00Z" },
  ],
};

describe("buildThreadActionMenuItems", () => {
  it.each([false, true])(
    "disables both lifecycle directions without permission (reversed: %s)",
    (reversed) => {
      const items = buildThreadActionMenuItems({
        ...baseState,
        canOperate: false,
        isPinned: reversed,
        isSettled: reversed,
        isSnoozed: reversed,
      });
      const expected = reversed
        ? [
            "unpin",
            "unsettle",
            "unsnooze",
            "rename",
            "regenerate-title",
            "auto-settle",
            "archive",
            "delete",
          ]
        : [
            "pin",
            "settle",
            "snooze",
            "rename",
            "regenerate-title",
            "auto-settle",
            "archive",
            "delete",
          ];
      expect(items.filter((item) => item.disabled).map((item) => item.id)).toEqual(expected);
      expect(
        items.find((item) => item.id === "snooze")?.children?.every((child) => child.disabled) ??
          true,
      ).toBe(true);
    },
  );

  it("disables archive, moving and turning into a project while the thread is running", () => {
    const items = buildThreadActionMenuItems({
      ...baseState,
      isRunning: true,
      canTurnIntoProject: true,
      canContinueElsewhere: true,
    });
    expect(items.find((item) => item.id === "archive")?.disabled).toBe(true);
    expect(items.find((item) => item.id === "turn-into-project")?.disabled).toBe(true);
    expect(items.find((item) => item.id === "continue-elsewhere")?.disabled).toBe(true);
  });
});

describe("buildSidebarThreadMenuItems", () => {
  it("keeps guest sharing, copying and triage open to read-only clients", () => {
    const items = buildSidebarThreadMenuItems({
      ...baseState,
      canOperate: false,
      canTriage: true,
      grouped: false,
      branch: "main",
      canShareWithGuest: true,
      canContinueElsewhere: true,
      canMoveWorkspace: true,
      confirmsDelete: true,
    });
    const disabled = (list: ReadonlyArray<ContextMenuItem>): string[] =>
      list.flatMap((item) => [
        ...(item.disabled ? [item.id] : []),
        ...disabled(item.children ?? []),
      ]);
    expect(disabled(items)).toEqual([
      "pin",
      "rename",
      "regenerate-title",
      "organize",
      "group",
      "move-workspace",
      "continue-elsewhere",
      "archive",
      "delete",
    ]);
  });

  describe("priority items", () => {
    const scale = DEFAULT_TICKET_PRIORITY_SCALE;
    const high = scale[1]!;
    const noUser = threadPriorityMenu({ priority: EMPTY_THREAD_PRIORITY }, scale);
    const userHigh = threadPriorityMenu({ priority: { user: high, agent: null } }, scale);
    const build = (
      priority: ReturnType<typeof threadPriorityMenu> | undefined,
      canOperate = true,
    ) =>
      buildThreadActionMenuItems({ ...baseState, canOperate, ...(priority ? { priority } : {}) });
    const ids = (items: ReturnType<typeof build>) =>
      items.flatMap((item) => [item.id, ...(item.children?.map((child) => child.id) ?? [])]);

    it("the priority submenu lists the scale, Clear, and Priority glyphs, and no ticket items", () => {
      const priorityIds = (priority: ReturnType<typeof threadPriorityMenu> | undefined) =>
        ids(build(priority)).filter((id) => id.startsWith("priority") || id.includes("ticket"));
      expect(priorityIds(undefined)).toEqual([]);
      expect(priorityIds(noUser)).toEqual([
        "priority",
        ...scale.map((entry) => `priority:set:${entry.id}`),
        "priority:clear",
        "priority:glyphs",
      ]);
      const glyphs = build(noUser)
        .find((item) => item.id === "priority")
        ?.children?.find((child) => child.id === "priority:glyphs");
      expect(glyphs?.label).toBe("Priority glyphs…");
    });

    it("checks the user's priority and disables Clear only without one", () => {
      const children = (priority: typeof noUser) =>
        build(priority).find((item) => item.id === "priority")?.children ?? [];
      expect(
        children(userHigh)
          .filter((child) => child.checked)
          .map((child) => child.id),
      ).toEqual(["priority:set:default:high"]);
      expect(children(userHigh).find((child) => child.id === "priority:clear")?.disabled).toBe(
        false,
      );
      expect(children(noUser).find((child) => child.id === "priority:clear")?.disabled).toBe(true);
    });

    it("disables the priority item without permission and sits between snooze and rename", () => {
      const denied = build(userHigh, false).find((item) => item.id === "priority");
      expect(denied?.disabled).toBe(true);
      expect(denied?.children?.every((child) => child.disabled)).toBe(true);
      const order = build(userHigh).map((item) => item.id);
      expect(order.indexOf("priority")).toBeGreaterThan(order.indexOf("snooze"));
      expect(order.indexOf("priority")).toBe(order.indexOf("rename") - 1);
    });
  });
});
