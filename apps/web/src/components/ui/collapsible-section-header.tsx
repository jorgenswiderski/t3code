import type { ComponentProps, ReactNode } from "react";
import { ChevronDownIcon } from "lucide-react";
import { cn } from "../../lib/utils";

const tones = {
  muted: { label: "text-sidebar-muted-foreground", line: "bg-sidebar-border/50" },
  emphasized: { label: "text-sidebar-foreground/80", line: "bg-sidebar-foreground/25" },
  accent: { label: "text-primary", line: "bg-primary/50" },
  warning: { label: "text-warning-foreground", line: "bg-warning/40" },
} as const;

const bandTones = {
  muted: {
    band: "bg-sidebar-foreground/[0.035] text-sidebar-foreground/80",
    detail: "text-sidebar-muted-foreground",
  },
  emphasized: {
    band: "bg-sidebar-foreground/[0.07] text-sidebar-foreground/80",
    detail: "text-sidebar-muted-foreground",
  },
  accent: { band: "bg-primary/10 text-primary", detail: "" },
  warning: { band: "bg-warning/10 text-warning-foreground", detail: "" },
} satisfies Record<keyof typeof tones, { band: string; detail: string }>;

export function CollapsibleSectionHeader({
  children,
  expanded,
  tone = "muted",
  variant = "default",
  icon,
  accessory,
  ...buttonProps
}: Omit<ComponentProps<"button">, "className" | "style" | "aria-expanded"> & {
  expanded: boolean;
  tone?: keyof typeof tones;
  /** `band` sits on a faint fill so a section start stands out in a long list. */
  variant?: "default" | "panel" | "band";
  icon?: ReactNode;
  accessory?: ReactNode;
}) {
  const band = variant === "band" ? bandTones[tone] : null;
  return (
    <button
      {...buttonProps}
      type="button"
      aria-expanded={expanded}
      className={cn(
        "flex h-8 w-full cursor-pointer items-center gap-2 rounded-md text-left text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70",
        variant === "panel" ? "ps-2 pe-2.5" : "px-2",
        band ? cn("font-semibold", band.band) : tones[tone].label,
      )}
    >
      {icon ? (
        <span aria-hidden className={cn("flex shrink-0 [&_svg]:size-3.5", band?.detail)}>
          {icon}
        </span>
      ) : null}
      <span className="min-w-0 truncate">{children}</span>
      <span
        aria-hidden
        // A header with a trailing count drops its rule so it doesn't read as a leader.
        className={cn(
          "h-px min-w-2 flex-1",
          !band && tones[tone].line,
          (accessory || band) && "invisible",
        )}
      />
      {band && accessory ? (
        <span className={cn("shrink-0", band.detail)}>{accessory}</span>
      ) : (
        accessory
      )}
      <ChevronDownIcon
        aria-hidden
        className={cn("size-3 shrink-0 transition-transform", !expanded && "-rotate-90")}
      />
    </button>
  );
}

export function SectionHeaderStatus({ children }: { children: ReactNode }) {
  return (
    <span className="shrink-0 text-3xs leading-none text-destructive-foreground">{children}</span>
  );
}
