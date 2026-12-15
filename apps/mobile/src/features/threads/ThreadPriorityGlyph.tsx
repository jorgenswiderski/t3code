import type { ThreadPriorityIndicator } from "@t3tools/client-runtime/state/thread-priority-presentation";
import type { PriorityGlyph } from "@t3tools/contracts";
import { View } from "react-native";

import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { selectedThreadRowColors } from "./thread-list-v2-row-appearance";

// Shape carries the level, so colour alone never does (accessibility).
const GLYPHS = {
  highest: { name: "chevron.up.2", tint: "accent-danger-foreground" },
  high: { name: "chevron.up", tint: "accent-warning-foreground" },
  medium: { name: "equal", tint: null },
  low: { name: "chevron.down", tint: null },
  lowest: { name: "chevron.down.2", tint: null },
} satisfies Record<PriorityGlyph, { name: AppSymbolName; tint: string | null }>;

/** Non-interactive; touch has no tooltip, so the label lives on the glyph and the row. */
export function ThreadPriorityGlyph(props: {
  readonly indicator: ThreadPriorityIndicator;
  readonly selected: boolean;
  readonly mutedTintClassName: string;
}) {
  const { indicator } = props;
  const resolved = indicator.kind === "resolved" ? indicator.glyph : "unresolved";
  if (resolved === null) return null;
  const glyph =
    resolved === "unresolved" ? ({ name: "circle.dashed", tint: null } as const) : GLYPHS[resolved];
  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={indicator.accessibilityLabel}
      testID={
        indicator.kind === "resolved"
          ? `thread-priority-${indicator.source}`
          : "thread-priority-unresolved"
      }
    >
      <SymbolView
        name={glyph.name}
        size={12}
        tintColorClassName={
          props.selected
            ? selectedThreadRowColors.iconTintClassName
            : (glyph.tint ?? props.mutedTintClassName)
        }
        type="monochrome"
        weight="semibold"
      />
    </View>
  );
}
