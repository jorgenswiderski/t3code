import type { EnvironmentId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "~/rpc/atomRegistry";

// Hosted in the chat layout, so it opens from the sidebar, the palette and settings alike.
export const priorityGlyphsDialogEnvironmentAtom = Atom.make<EnvironmentId | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("tickets:priority-glyphs-dialog-environment"),
);

export function openPriorityGlyphsDialog(environmentId: EnvironmentId): void {
  appAtomRegistry.set(priorityGlyphsDialogEnvironmentAtom, environmentId);
}
