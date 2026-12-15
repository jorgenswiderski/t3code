import { ticketPriorityScaleOf } from "@t3tools/client-runtime/state/thread-priority";
import {
  priorityGlyphSettingsOf,
  priorityUiAvailability,
} from "@t3tools/client-runtime/state/thread-priority-presentation";
import type { EnvironmentId, ServerConfig } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "./atom-registry";
import { serverEnvironment } from "./server";

/** Rows subscribe to the scale alone, so unrelated config changes never repaint them. */
export const environmentTicketPriorityScaleAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) =>
    ticketPriorityScaleOf(get(serverEnvironment.configValueAtom(environmentId))),
  ).pipe(Atom.withLabel("mobile-environment-ticket-priority-scale")),
);

export const environmentTicketPriorityGlyphsAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) =>
    priorityGlyphSettingsOf(
      get(serverEnvironment.configValueAtom(environmentId)),
      Option.getOrNull(get.self<Readonly<Record<string, string>>>()),
    ),
  ).pipe(Atom.withLabel("mobile-environment-ticket-priority-glyphs")),
);

export const environmentPriorityUiAvailableAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make(
    (get) => priorityUiAvailability(get(serverEnvironment.configValueAtom(environmentId))).priority,
  ).pipe(Atom.withLabel("mobile-environment-priority-ui-available")),
);

/** Actions run on a tap, so they read imperatively instead of subscribing. */
export function readEnvironmentServerConfig(environmentId: EnvironmentId): ServerConfig | null {
  return appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId));
}
