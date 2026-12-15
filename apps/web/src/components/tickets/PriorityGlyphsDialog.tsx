import { useAtomValue } from "@effect/atom-react";
import { T, useGT, useMessages, Var } from "gt-react";
import { useRef } from "react";
import { ticketPriorityScaleOf } from "@t3tools/client-runtime/state/thread-priority";
import {
  automaticPriorityGlyph,
  priorityUiAvailability,
  resolvePriorityGlyph,
} from "@t3tools/client-runtime/state/thread-priority-presentation";
import {
  PriorityGlyph,
  priorityGlyphSettingOf,
  type EnvironmentId,
  type PriorityGlyphSetting,
} from "@t3tools/contracts";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useEnvironmentLabels } from "~/state/environments";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "../ui/select";
import { NO_GLYPH_LABEL, PRIORITY_GLYPHS } from "./priorityGlyphs";
import { priorityGlyphsDialogEnvironmentAtom } from "./priorityGlyphsDialogState";

const AUTOMATIC = "automatic";
type Choice = PriorityGlyphSetting | typeof AUTOMATIC;

export function PriorityGlyphsDialogHost() {
  const environmentId = useAtomValue(priorityGlyphsDialogEnvironmentAtom);
  const config = useAtomValue(
    serverEnvironment.configValueAtom(environmentId ?? ("" as EnvironmentId)),
  );
  if (environmentId === null || !priorityUiAvailability(config).priority || !config) {
    return null;
  }
  return (
    <PriorityGlyphsDialog
      environmentId={environmentId}
      scale={ticketPriorityScaleOf(config)}
      glyphSettings={config.settings.ticketPriorityGlyphs}
      onClose={() => appAtomRegistry.set(priorityGlyphsDialogEnvironmentAtom, null)}
    />
  );
}

function GlyphIcon({ glyph }: { readonly glyph: PriorityGlyphSetting }) {
  if (glyph === "none") return <span aria-hidden className="size-3.5 shrink-0" />;
  const { Icon, tone } = PRIORITY_GLYPHS[glyph];
  return <Icon aria-hidden className={`size-3.5 shrink-0 ${tone}`} />;
}

const glyphLabel = (glyph: PriorityGlyphSetting) =>
  glyph === "none" ? NO_GLYPH_LABEL : PRIORITY_GLYPHS[glyph].label;

function PriorityGlyphsDialog({
  environmentId,
  scale,
  glyphSettings,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly scale: ReturnType<typeof ticketPriorityScaleOf>;
  readonly glyphSettings: Readonly<Record<string, string>>;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const canEdit = useAtomValue(serverEnvironment.updateSettings.permissionAtom(environmentId));
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "save priority glyphs",
  });
  const environments = useEnvironmentLabels(true);
  const environmentLabel =
    environments.find((environment) => environment.environmentId === environmentId)?.label ?? null;
  const save = (patch: Record<string, PriorityGlyphSetting | null>) =>
    void updateSettings({ environmentId, input: { patch: { ticketPriorityGlyphs: patch } } });
  const listRef = useRef<HTMLUListElement>(null);
  // Every stored id, not just this scale's: a previous Jira site's entries must stay clearable.
  const storedIds = Object.keys(glyphSettings);

  return (
    <Dialog open onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogPopup
        // Not the first tabbable (Reset all): Enter on open must never wipe every choice.
        initialFocus={() =>
          listRef.current?.querySelector<HTMLElement>(
            "[data-priority-glyph-select]:not([data-disabled])",
          ) ?? true
        }
      >
        <DialogHeader>
          <DialogTitle>
            <T>Priority glyphs</T>
          </DialogTitle>
          <DialogDescription>
            {environments.length > 1 && environmentLabel !== null ? (
              <T>
                Pick the glyph threads in{" "}
                <span className="font-medium text-foreground">
                  <Var>{environmentLabel}</Var>
                </span>{" "}
                show for each Jira priority. Automatic picks the glyph closest to the priority's
                Jira icon. Changes save right away.
              </T>
            ) : (
              <T>
                Pick the glyph threads show for each Jira priority. Automatic picks the glyph
                closest to the priority's Jira icon. Changes save right away.
              </T>
            )}
          </DialogDescription>
          <div className="flex justify-end">
            <Button
              size="xs"
              variant="ghost"
              disabled={!canEdit || storedIds.length === 0}
              onClick={() => save(Object.fromEntries(storedIds.map((id) => [id, null])))}
            >
              <T>Reset all to automatic</T>
            </Button>
          </div>
        </DialogHeader>
        <DialogPanel>
          {canEdit ? null : (
            <p className="pb-2 text-muted-foreground text-xs">
              {environmentLabel === null ? (
                <T>This connection can't change settings on this environment.</T>
              ) : (
                <T>
                  This connection can't change settings on <Var>{environmentLabel}</Var>.
                </T>
              )}
            </p>
          )}
          <ul ref={listRef} className="divide-y divide-border/45">
            {scale.map((entry, position) => {
              const chosen = priorityGlyphSettingOf(glyphSettings, entry.id);
              const automatic = automaticPriorityGlyph(scale, position);
              const shown = resolvePriorityGlyph(scale, position, glyphSettings) ?? "none";
              const choice: Choice = chosen ?? AUTOMATIC;
              return (
                <li key={entry.id} className="flex min-h-9 items-center gap-2.5">
                  <GlyphIcon glyph={shown} />
                  <span className="min-w-0 flex-1 truncate text-sm">{entry.name}</span>
                  <Select
                    value={choice}
                    disabled={!canEdit}
                    onValueChange={(value) => {
                      if (value === null || value === choice) return;
                      save({
                        [entry.id]: value === AUTOMATIC ? null : (value as PriorityGlyphSetting),
                      });
                    }}
                  >
                    <SelectTrigger
                      data-priority-glyph-select=""
                      aria-label={gt`Glyph for ${{ priority: entry.name }}`}
                      className="w-33 shrink-0"
                      size="xs"
                    >
                      <SelectValue>
                        {choice === AUTOMATIC ? (
                          <span className="text-muted-foreground">
                            <T context="priority glyph choice">Automatic</T>
                          </span>
                        ) : (
                          m(glyphLabel(choice))
                        )}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      <SelectItem value={AUTOMATIC}>
                        <span className="flex w-full items-center gap-2">
                          <GlyphIcon glyph={automatic} />
                          <T context="priority glyph choice">Automatic</T>
                          <span className="ms-auto ps-3 text-muted-foreground text-xs">
                            {m(glyphLabel(automatic))}
                          </span>
                        </span>
                      </SelectItem>
                      <SelectSeparator />
                      {[...PriorityGlyph.literals, "none" as const].map((glyph) => (
                        <SelectItem key={glyph} value={glyph}>
                          <span className="flex items-center gap-2">
                            {glyph === "none" ? (
                              <span aria-hidden className="w-3.5 text-center text-muted-foreground">
                                –
                              </span>
                            ) : (
                              <GlyphIcon glyph={glyph} />
                            )}
                            {m(glyphLabel(glyph))}
                          </span>
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </li>
              );
            })}
          </ul>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
