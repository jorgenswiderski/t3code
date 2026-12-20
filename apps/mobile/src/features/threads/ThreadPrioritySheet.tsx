import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { ticketPriorityScaleOf } from "@t3tools/client-runtime/state/thread-priority";
import {
  priorityUiAvailability,
  threadPriorityIndicator,
  threadPriorityMenu,
} from "@t3tools/client-runtime/state/thread-priority-presentation";
import { useGT, useMessages } from "gt-react-native";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ScreenContent } from "../../components/ui/ScreenContent";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { useThreadSelection } from "../../state/use-thread-selection";
import { ThreadPriorityRow } from "./ThreadPriorityRow";
import { useThreadPriorityActions } from "./useThreadPriorityActions";

export function ThreadPrioritySheet(
  _props: StaticScreenProps<{ readonly environmentId: string; readonly threadId: string }>,
) {
  const navigation = useNavigation();
  const gt = useGT();
  const m = useMessages();
  const insets = useSafeAreaInsets();
  const { selectedThread, selectedEnvironmentRuntime } = useThreadSelection();
  const config = selectedEnvironmentRuntime?.serverConfig ?? null;
  const actions = useThreadPriorityActions(selectedThread);
  const scale = ticketPriorityScaleOf(config);
  const indicator = selectedThread
    ? threadPriorityIndicator(selectedThread, scale, undefined, m)
    : null;
  const menu = selectedThread ? threadPriorityMenu(selectedThread, scale, m) : null;

  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <SheetHeader title={gt`Priority`} onClose={() => navigation.goBack()} />
      <ScreenContent>
        <View
          className="flex-1 px-2 pt-2 android:bg-sheet-solid ios:bg-screen"
          style={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
        >
          {priorityUiAvailability(config).priority && menu ? (
            <ThreadPriorityRow indicator={indicator} menu={menu} actions={actions} />
          ) : null}
        </View>
      </ScreenContent>
    </View>
  );
}
