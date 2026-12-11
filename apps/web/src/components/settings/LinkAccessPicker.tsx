import { AuthMcpClientAccess, type PeerLinkRuntimeModePolicy } from "@t3tools/contracts";
import { T, useMessages } from "gt-react";
import { useId } from "react";

import { accessConfig } from "../auth/ConnectAgentSurface";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";

/** What agents here may do in an environment being linked, with what that does not allow. */
export function LinkAccessPicker({
  value,
  onChange,
  runtimeModePolicy = "narrow-to-caller",
  onRuntimeModePolicyChange,
  disabled = false,
  forWriting = false,
}: {
  readonly value: AuthMcpClientAccess;
  readonly onChange: (access: AuthMcpClientAccess) => void;
  readonly runtimeModePolicy?: PeerLinkRuntimeModePolicy;
  readonly onRuntimeModePolicyChange?: (policy: PeerLinkRuntimeModePolicy) => void;
  readonly disabled?: boolean;
  /** The link is being made to send work over it, which read-only cannot take. */
  readonly forWriting?: boolean;
}) {
  const labelId = useId();
  const policyId = useId();
  const m = useMessages();
  const selected = accessConfig[value];
  const usesLinkAccess = value !== "read-only" && runtimeModePolicy === "link-access";
  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <span id={labelId} className="block text-xs font-medium">
          <T>What agents here may do there</T>
        </span>
        <Select
          value={value}
          disabled={disabled}
          onValueChange={(next) => {
            if (next !== null) {
              const nextAccess = next as AuthMcpClientAccess;
              onChange(nextAccess);
              if (nextAccess === "read-only") {
                onRuntimeModePolicyChange?.("narrow-to-caller");
              }
            }
          }}
        >
          <SelectTrigger aria-labelledby={labelId}>
            <SelectValue>
              <span className="flex items-center gap-2">
                <selected.icon aria-hidden className="size-4" />
                {m(selected.label)}
              </span>
            </SelectValue>
          </SelectTrigger>
          <SelectPopup alignItemWithTrigger={false}>
            {AuthMcpClientAccess.literals
              .filter((option) => !forWriting || option !== "read-only")
              .map((option) => {
                const { label, description, icon: Icon } = accessConfig[option];
                return (
                  <SelectItem key={option} value={option} hideIndicator>
                    <span className="grid min-w-0 gap-0.5 py-0.5">
                      <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                        <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                        {m(label)}
                      </span>
                      <span className="text-xs leading-4 text-muted-foreground">
                        {m(description)}
                      </span>
                    </span>
                  </SelectItem>
                );
              })}
          </SelectPopup>
        </Select>
        <p className="text-xs text-muted-foreground">
          {m(selected.description)}{" "}
          {usesLinkAccess ? (
            <T>
              Local threads here can use this link's full approved access there, even when running
              in a narrower mode here. Plan mode still narrows. Below full access, it can change
              only threads this link started, not that machine's own threads, projects or settings.
            </T>
          ) : (
            <T>
              An agent never gets more access there than its own mode here. Below full access, it
              can change only threads this link started, not that machine's own threads, projects or
              settings.
            </T>
          )}
        </p>
      </div>
      {onRuntimeModePolicyChange !== undefined && value !== "read-only" ? (
        <div className="flex items-start justify-between gap-3 rounded-lg border border-border/60 px-3 py-2.5">
          <div className="min-w-0 space-y-0.5">
            <label htmlFor={policyId} className="block text-xs font-medium text-foreground">
              <T>Use link access for narrower local threads</T>
            </label>
            <p className="text-xs text-muted-foreground">
              <T>
                Turn on only for contained targets (like a sandbox VM) so narrower local threads can
                act up to this link's access there.
              </T>
            </p>
          </div>
          <div className="pt-0.5">
            <Switch
              id={policyId}
              size="sm"
              checked={runtimeModePolicy === "link-access"}
              disabled={disabled}
              onCheckedChange={(checked) =>
                onRuntimeModePolicyChange(checked ? "link-access" : "narrow-to-caller")
              }
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}
