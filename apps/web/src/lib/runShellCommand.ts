import type { ContextMenuSource } from "@t3tools/contracts";

export interface ShellCommandMenuAnchor {
  readonly position: { readonly x: number; readonly y: number };
  readonly source: ContextMenuSource;
}

/**
 * Runs a chat code block's command in the thread's terminal drawer. With `environmentMenu`, a menu
 * opens there first to choose the environment the command runs on.
 */
export type RunShellCommand = (command: string, environmentMenu?: ShellCommandMenuAnchor) => void;
