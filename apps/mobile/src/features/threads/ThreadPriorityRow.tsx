import type {
  threadPriorityIndicator,
  threadPriorityMenu,
} from "@t3tools/client-runtime/state/thread-priority-presentation";
import { useGT, useMessages, T } from "gt-react-native";
import { View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Menu } from "../../components/ui/Menu";
import { buildPriorityMenuAction } from "./thread-ticket-menu";
import type { ThreadPriorityActions } from "./useThreadPriorityActions";

export function ThreadPriorityRow(props: {
  readonly indicator: ReturnType<typeof threadPriorityIndicator>;
  readonly menu: ReturnType<typeof threadPriorityMenu>;
  readonly actions: ThreadPriorityActions;
}) {
  const { indicator, menu, actions } = props;
  const gt = useGT();
  const messages = useMessages();
  const current = indicator?.tooltip ?? gt({ context: "no priority set" })`None`;
  const spokenPriority = indicator?.accessibilityLabel ?? gt({ context: "no priority set" })`none`;
  const row = (
    <View
      accessible
      accessibilityRole={actions.canOperate ? "button" : "text"}
      accessibilityLabel={gt`Priority: ${{ spokenPriority }}`}
      accessibilityHint={actions.canOperate ? gt`Opens the priority menu.` : undefined}
      testID="thread-priority-row"
      className="flex-row items-center gap-3 px-4 py-2.5"
    >
      <SymbolView name="flag" size={20} tintColorClassName="accent-icon-muted" />
      <Text className="text-base font-t3-medium text-foreground">
        <T>Priority</T>
      </Text>
      <Text className="min-w-0 flex-1 text-right text-sm text-foreground-muted" numberOfLines={1}>
        {current}
      </Text>
      {actions.canOperate ? (
        <SymbolView name="chevron.down" size={12} tintColorClassName="accent-foreground-muted" />
      ) : null}
    </View>
  );
  if (!actions.canOperate) return row;
  return (
    <Menu
      title={gt`Priority`}
      actions={buildPriorityMenuAction(menu, messages).subactions ?? []}
      onPressAction={({ nativeEvent }) => actions.handlePriorityMenuAction(nativeEvent.event)}
    >
      {row}
    </Menu>
  );
}
