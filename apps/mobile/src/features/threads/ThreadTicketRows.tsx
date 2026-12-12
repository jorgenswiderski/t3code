import type {
  TicketChip,
  TicketChipGroup,
  threadPriorityIndicator,
  threadPriorityMenu,
} from "@t3tools/client-runtime/state/thread-ticket-presentation";
import * as Clipboard from "expo-clipboard";
import { msg, part, plural, T, useGT, useMessages } from "gt-react-native";
import { memo } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Menu } from "../../components/ui/Menu";
import type { MenuProps } from "../../components/ui/Menu.types";
import { m, type MessageResolver } from "../../i18n/messages";
import { cn } from "../../lib/cn";
import { buildPriorityMenuAction } from "./thread-ticket-menu";
import type { ThreadTicketActions } from "./useThreadTicketActions";

type MenuAction = MenuProps["actions"][number];

const STATUS_TONE_CLASS = {
  success: "text-adaptive-emerald-600-400",
  info: "text-adaptive-sky-600-400",
  neutral: "text-foreground-muted",
} as const;

function statusPresentation(chip: TicketChip) {
  switch (chip.status.kind) {
    case "synced":
      return { text: chip.status.name, className: STATUS_TONE_CLASS[chip.status.tone] };
    case "unreachable":
      return { text: chip.status.label, className: "text-warning-foreground" };
    case "pending":
      return {
        text: chip.status.label,
        className:
          chip.status.tone === "warning" ? "text-warning-foreground" : "text-foreground-muted",
      };
  }
}

const GROUP_TINT_CLASS = {
  inProgress: "accent-adaptive-sky-600-400",
  toDo: null,
  pending: null,
  unreachable: "accent-warning-foreground",
  done: "accent-adaptive-emerald-600-400",
} as const satisfies Record<TicketChipGroup, string | null>;

function cardChipTintClass(chip: TicketChip): string | null {
  return chip.group === "pending" &&
    chip.status.kind === "pending" &&
    chip.status.tone === "warning"
    ? "accent-warning-foreground"
    : GROUP_TINT_CLASS[chip.group];
}

/** Spoken form of the inbox card's ticket chip, appended to the row's accessibility label. */
export function threadCardTicketAccessibilityLabel(
  card: {
    readonly chip: TicketChip;
    readonly others: number;
  },
  resolve: MessageResolver = m,
): string {
  const { chip, others: count } = card;
  const key = chip.key;
  const status = statusPresentation(chip).text;
  if (count === 0) return resolve(msg`Jira ${{ key }}, ${{ status }}`);
  return resolve(
    msg`${plural(
      { count },
      {
        one: part`Jira ${{ key }}, ${{ status }} and ${{ count }} more ticket`,
        other: part`Jira ${{ key }}, ${{ status }} and ${{ count }} more tickets`,
      },
    )}`,
  );
}

/** Non-interactive: the row press opens the thread, and tiny tap targets inside rows are poor on touch. */
export function ThreadCardTicketChip(props: {
  readonly chip: TicketChip;
  readonly others: number;
  readonly selected: boolean;
  readonly mutedTintClassName: string;
  readonly mutedTextClassName: string;
  readonly faintTextClassName: string;
  readonly selectedTintClassName: string;
}) {
  const { chip, others, selected } = props;
  const tint = selected
    ? props.selectedTintClassName
    : (cardChipTintClass(chip) ?? props.mutedTintClassName);
  return (
    <View className="shrink-0 flex-row items-center gap-1" testID="thread-card-ticket">
      <SymbolView name="ticket" size={12} tintColorClassName={tint} type="monochrome" />
      <Text className={cn("font-mono text-xs", props.mutedTextClassName)} numberOfLines={1}>
        {chip.key}
      </Text>
      {others > 0 ? (
        <Text className={cn("text-xs", props.faintTextClassName)}>+{others}</Text>
      ) : null}
    </View>
  );
}

export function ticketChipRowKey(chip: TicketChip) {
  return chip.key;
}

export const TicketChipRow = memo(function TicketChipRow(props: {
  readonly chip: TicketChip;
  readonly separator: boolean;
  readonly actions: ThreadTicketActions;
}) {
  const { chip, actions } = props;
  const gt = useGT();
  const status = statusPresentation(chip);
  const reasonText = chip.status.kind === "unreachable" ? chip.status.reasonText : null;
  const url = chip.url;
  const menuActions: MenuAction[] = [
    ...(url ? [{ id: "open", title: gt`Open in Jira`, image: "safari" }] : []),
    ...(url ? [{ id: "copy", title: gt`Copy link`, image: "link" }] : []),
    // Existing links stay removable whatever the Jira connection state.
    ...(actions.canOperate
      ? [
          {
            id: "unlink",
            title: gt({ context: "verb, removes a Jira ticket link" })`Unlink`,
            image: "xmark",
            attributes: { destructive: true },
          },
        ]
      : []),
  ];
  const row = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${chip.key}, ${chip.title ?? gt`no title`}, ${status.text}${reasonText ? `, ${reasonText}` : ""}, ${chip.sourceLabel}`}
      accessibilityHint={menuActions.length > 0 ? gt`Touch and hold for actions.` : undefined}
      accessibilityState={{ disabled: url === null }}
      testID={`ticket-chip-${chip.key}`}
      disabled={url === null}
      onPress={() => {
        if (url) actions.openTicket(url);
      }}
      className="flex-row gap-3 rounded-xl px-4 active:bg-row-hover"
    >
      <View className="self-start pt-2.5">
        <SymbolView name="ticket" size={20} tintColorClassName="accent-icon-muted" />
      </View>
      <View
        className={cn(
          "min-w-0 flex-1 gap-1 py-2.5",
          props.separator && "border-b border-border-subtle",
          chip.unreachable && "opacity-60",
        )}
      >
        <View className="flex-row items-center gap-2">
          <Text
            className="shrink-0 font-mono text-xs text-foreground-muted"
            testID={chip.unreachable ? "ticket-chip-unreachable" : undefined}
          >
            {chip.key}
          </Text>
          <View className="flex-1" />
          <Text className={cn("text-xs font-t3-medium", status.className)} numberOfLines={1}>
            {status.text}
          </Text>
        </View>
        <Text
          className="text-base leading-5 font-t3-medium text-foreground"
          numberOfLines={2}
          ellipsizeMode="tail"
        >
          {chip.title ?? <T>Waiting for Jira</T>}
        </Text>
        <Text className="text-xs text-foreground-tertiary" numberOfLines={1}>
          {reasonText ? `${reasonText} · ${chip.sourceLabel}` : chip.sourceLabel}
        </Text>
      </View>
    </Pressable>
  );
  return (
    <Menu
      shouldOpenOnLongPress
      title={chip.key}
      actions={menuActions}
      onPressAction={({ nativeEvent }) => {
        if (nativeEvent.event === "open" && url) actions.openTicket(url);
        else if (nativeEvent.event === "copy" && url) void Clipboard.setStringAsync(url);
        else if (nativeEvent.event === "unlink") actions.unlink(chip.key);
      }}
    >
      {row}
    </Menu>
  );
});

export function ThreadPriorityRow(props: {
  readonly indicator: ReturnType<typeof threadPriorityIndicator>;
  readonly menu: ReturnType<typeof threadPriorityMenu>;
  readonly actions: ThreadTicketActions;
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
      onPressAction={({ nativeEvent }) => actions.handleTicketMenuAction(nativeEvent.event)}
    >
      {row}
    </Menu>
  );
}
