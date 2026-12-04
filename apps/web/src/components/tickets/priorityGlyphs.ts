import type { PriorityGlyph } from "@t3tools/contracts";
import {
  ChevronDownIcon,
  ChevronsDownIcon,
  ChevronsUpIcon,
  ChevronUpIcon,
  EqualIcon,
} from "lucide-react";

export const PRIORITY_GLYPHS = {
  highest: { Icon: ChevronsUpIcon, tone: "text-destructive-foreground", label: "Double up" },
  high: { Icon: ChevronUpIcon, tone: "text-warning-foreground", label: "Up" },
  medium: { Icon: EqualIcon, tone: "text-muted-foreground/65", label: "Equal" },
  low: { Icon: ChevronDownIcon, tone: "text-info-foreground", label: "Down" },
  lowest: { Icon: ChevronsDownIcon, tone: "text-muted-foreground/65", label: "Double down" },
} satisfies Record<PriorityGlyph, { Icon: typeof EqualIcon; tone: string; label: string }>;

export const NO_GLYPH_LABEL = "No glyph";
