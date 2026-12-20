import {
  PRIORITY_CLEAR_MENU_ID,
  PRIORITY_MENU_ID,
  PRIORITY_SET_MENU_PREFIX,
  type threadPriorityMenu,
} from "@t3tools/client-runtime/state/thread-priority-presentation";
import type { MenuAction } from "@react-native-menu/menu";
import { mSource, msg } from "gt-react-native";

import type { MessageResolver } from "../../i18n/messages";

/** Shared by the list row menu and the priority sheet, so both agree on ids and check marks. */
export function buildPriorityMenuAction(
  menu: ReturnType<typeof threadPriorityMenu>,
  resolve: MessageResolver = mSource,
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

/** Read-only clients get no Priority submenu: it would do nothing for them. */
export function buildPriorityMenuItems(
  input: {
    readonly priorityAvailable: boolean;
    readonly canOperate: boolean;
    readonly priorityMenu: ReturnType<typeof threadPriorityMenu>;
  },
  resolve: MessageResolver = mSource,
): MenuAction[] {
  if (!input.priorityAvailable || !input.canOperate) return [];
  return [buildPriorityMenuAction(input.priorityMenu, resolve)];
}
