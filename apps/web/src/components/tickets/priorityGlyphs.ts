import type { PriorityGlyph } from "@t3tools/contracts";
import {
  ChevronDownIcon,
  ChevronsDownIcon,
  ChevronsUpIcon,
  ChevronUpIcon,
  EqualIcon,
} from "lucide-react";
import { msg, type Msg } from "gt-react";

export const PRIORITY_GLYPHS = {
  highest: {
    Icon: ChevronsUpIcon,
    tone: "text-destructive-foreground",
    label: msg({ context: "priority glyph shape" })`Double up`,
  },
  high: {
    Icon: ChevronUpIcon,
    tone: "text-warning-foreground",
    label: msg({ context: "priority glyph shape" })`Up`,
  },
  medium: {
    Icon: EqualIcon,
    tone: "text-muted-foreground/65",
    label: msg({ context: "priority glyph shape" })`Equal`,
  },
  low: {
    Icon: ChevronDownIcon,
    tone: "text-info-foreground",
    label: msg({ context: "priority glyph shape" })`Down`,
  },
  lowest: {
    Icon: ChevronsDownIcon,
    tone: "text-muted-foreground/65",
    label: msg({ context: "priority glyph shape" })`Double down`,
  },
} satisfies Record<PriorityGlyph, { Icon: typeof EqualIcon; tone: string; label: string | Msg }>;

export const NO_GLYPH_LABEL = msg("No glyph");
