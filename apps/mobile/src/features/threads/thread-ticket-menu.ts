import {
  OPEN_TICKETS_MENU_ID,
  PRIORITY_CLEAR_MENU_ID,
  PRIORITY_MENU_ID,
  PRIORITY_SET_MENU_PREFIX,
  type threadPriorityMenu,
} from "@t3tools/client-runtime/state/thread-ticket-presentation";
import type { MenuAction } from "@react-native-menu/menu";
import { msg } from "gt-react-native";

import { m, type MessageResolver } from "../../i18n/messages";
import type { TicketUiLevel } from "../../state/thread-tickets";

/** Shared by the list row menu and the tickets sheet, so both agree on ids and check marks. */
export function buildPriorityMenuAction(
  menu: ReturnType<typeof threadPriorityMenu>,
  resolve: MessageResolver = m,
): MenuAction {
  return {
    id: PRIORITY_MENU_ID,
    title: resolve(msg("Priority")),
    image: "flag",
    ...(menu.currentLabel ? { subtitle: menu.currentLabel } : {}),
    subactions: [
      ...menu.entries.map(({ ref, checked }): MenuAction => ({
        id: `${PRIORITY_SET_MENU_PREFIX}${ref.id}`,
        title: ref.name,
        state: checked ? "on" : "off",
      })),
      {
        id: PRIORITY_CLEAR_MENU_ID,
        title: resolve(msg("Clear priority")),
        attributes: { disabled: !menu.canClear },
      },
    ],
  };
}

function openTicketsMenuAction(resolve: MessageResolver): MenuAction {
  return { id: OPEN_TICKETS_MENU_ID, title: resolve(msg("Jira tickets…")), image: "ticket" };
}

/** Read-only clients keep the view-only tickets entry; the Priority submenu would do nothing for them. */
export function buildTicketMenuItems(
  input: {
    readonly uiLevel: TicketUiLevel;
    readonly canOperate: boolean;
    readonly priorityMenu: ReturnType<typeof threadPriorityMenu>;
  },
  resolve: MessageResolver = m,
): MenuAction[] {
  if (input.uiLevel === "off") return [];
  return [
    ...(input.canOperate ? [buildPriorityMenuAction(input.priorityMenu, resolve)] : []),
    openTicketsMenuAction(resolve),
  ];
}
