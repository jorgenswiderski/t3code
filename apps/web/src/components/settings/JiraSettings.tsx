import { useAtomValue } from "@effect/atom-react";
import {
  isSecretReference,
  JIRA_CLASSIC_TOKEN_SCOPES,
  JIRA_GRANULAR_TOKEN_SCOPES,
  type EnvironmentId,
  type JiraConnectionStatus,
  type JiraErrorKind,
  type JiraSettings,
  type SecretReference,
} from "@t3tools/contracts";
import { priorityGlyphSummary } from "@t3tools/client-runtime/state/thread-ticket-presentation";
import { CheckIcon, ChevronRightIcon, CopyIcon, ExternalLinkIcon } from "lucide-react";
import { msg, part, plural, T, useGT, useMessages } from "gt-react";
import { Fragment, useState, type ReactNode } from "react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { serverEnvironment } from "../../state/server";
import {
  environmentTicketPriorityGlyphsAtom,
  environmentTicketPriorityScaleAtom,
} from "../../state/threadTickets";
import { openPriorityGlyphsDialog } from "../tickets/priorityGlyphsDialogState";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import { Badge } from "../ui/badge";
import { Button, InlineButton } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { type JiraDraft, jiraSettingsPatch } from "./JiraSettings.logic";
import { SecretSourceInput, useSecretSources } from "./SecretSourceInput";
import { useSettingsScope } from "./SettingsScopeContext";
import { SettingsScopeNotice } from "./SettingsScopeNotice";
import { SettingResetButton, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

const API_TOKEN_URL = "https://id.atlassian.com/manage-profile/security/api-tokens";
const ERROR_LABELS: Record<JiraErrorKind, string> = {
  auth: msg("Authentication failed"),
  unavailable: msg("Jira unavailable"),
  response: msg("Unexpected reply"),
};

export function JiraSettingsSection() {
  const gt = useGT();
  const { scope, environment } = useSettingsScope();
  const searchableSetting = useSearchableSetting();
  const section = (children: ReactNode) => (
    // oxlint-disable-next-line t3code/no-untranslated-copy -- product name
    <SettingsSection id={searchableSetting("jira-connection").id} title="Jira">
      {children}
    </SettingsSection>
  );
  if (scope.kind !== "environment") {
    return section(
      <SettingsScopeNotice target="environment" inline>
        {gt`Choose one environment to connect it to Jira.`}
      </SettingsScopeNotice>,
    );
  }
  if (!environment || environment.connection.phase !== "connected") {
    return section(
      <p className="px-4 py-3 text-sm text-muted-foreground">
        <T>Connect an environment to link its threads to Jira.</T>
      </p>,
    );
  }
  // An older server would drop the jira patch, so the section waits for the capability.
  if (environment.serverConfig?.environment.capabilities.threadTickets !== true) return null;
  return section(
    <JiraConnection
      key={environment.environmentId}
      environmentId={environment.environmentId}
      status={environment.serverConfig.jiraStatus ?? null}
    />,
  );
}

function PriorityGlyphsRow({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const scale = useAtomValue(environmentTicketPriorityScaleAtom(environmentId));
  const glyphSettings = useAtomValue(environmentTicketPriorityGlyphsAtom(environmentId));
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "reset priority glyphs",
  });
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const summary = priorityGlyphSummary(scale, glyphSettings);
  const storedIds = Object.keys(glyphSettings);
  const { customized, sharing, total } = summary;
  return (
    <SettingsRow
      {...searchableSetting("jira-priority-glyphs")}
      description={gt`The glyph threads show for each Jira priority.`}
      status={
        customized > 0
          ? gt`${{ customized }} customized`
          : sharing > 0
            ? gt`${{ sharing }} of ${{ total }} priorities share a glyph with another.`
            : gt`Each priority that shows a glyph has its own.`
      }
      serverScoped
      settingKeys={["ticketPriorityGlyphs"]}
      resetAction={
        storedIds.length > 0 ? (
          <SettingResetButton
            ariaLabel={gt`Reset priority glyphs to default`}
            tooltip={gt`Reset all to automatic`}
            onClick={() =>
              void updateSettings({
                environmentId,
                input: {
                  patch: {
                    ticketPriorityGlyphs: Object.fromEntries(storedIds.map((id) => [id, null])),
                  },
                },
              })
            }
          />
        ) : null
      }
      control={
        <Button
          size="sm"
          variant="outline"
          className="w-full sm:w-auto"
          onClick={() => openPriorityGlyphsDialog(environmentId)}
        >
          <T>Customize…</T>
        </Button>
      }
    />
  );
}

type TestOutcome = { readonly ok: boolean; readonly message: string } | null;

function JiraConnection({
  environmentId,
  status,
}: {
  readonly environmentId: EnvironmentId;
  readonly status: JiraConnectionStatus | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const saved = useEnvironmentSettings(environmentId, (settings) => settings.jira);
  const canEdit = useAtomValue(serverEnvironment.testJiraConnection.permissionAtom(environmentId));
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "save Jira connection",
  });
  const testJiraConnection = useAtomCommand(serverEnvironment.testJiraConnection, {
    label: "test Jira connection",
  });
  const secretSources = useSecretSources(environmentId);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<JiraDraft>(() => blankDraft(saved, ""));
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<TestOutcome>(null);
  const connected = saved !== null && status !== null && status.state !== "disconnected";

  const change = (next: Partial<JiraDraft>) => {
    setDraft((previous) => ({ ...previous, ...next }));
    setOutcome(null);
  };

  const runTest = async (input: Parameters<typeof testJiraConnection>[0]["input"]) => {
    setBusy(true);
    setOutcome(null);
    const result = await testJiraConnection({ environmentId, input });
    setBusy(false);
    if (result._tag !== "Success") return;
    const value = result.value;
    setOutcome(
      value.type === "connected"
        ? {
            ok: true,
            message: gt`Connected as ${{ accountName: value.accountName }} · ${plural({ count: value.priorityScale.length }, { one: part`${{ count: value.priorityScale.length }} priority`, other: part`${{ count: value.priorityScale.length }} priorities` })}`,
          }
        : { ok: false, message: value.message },
    );
  };

  const testDraft = () => {
    const result = jiraSettingsPatch(draft, saved);
    if ("error" in result) {
      setOutcome({ ok: false, message: result.error });
      return;
    }
    const { siteUrl, email, apiToken } = result.patch;
    void runTest({ settings: { siteUrl, email, apiToken: apiToken ?? "" } });
  };

  const save = async (patch: Parameters<typeof updateSettings>[0]["input"]["patch"]) => {
    setBusy(true);
    const result = await updateSettings({ environmentId, input: { patch } });
    setBusy(false);
    return result._tag === "Success";
  };

  if (saved !== null && status !== null && status.state !== "disconnected" && !editing) {
    return (
      <>
        <div className="grid gap-3 px-4 py-4 sm:px-5">
          <div className="grid gap-1 text-sm">
            <p>
              {status.accountName !== null
                ? gt`Connected as ${{ accountName: status.accountName }}`
                : status.state === "connected"
                  ? gt`Checking…`
                  : gt`Not connected`}{" "}
              <span className="text-muted-foreground">
                {gt`on ${{ site: siteHost(status.siteUrl ?? saved.siteUrl) }}`}
              </span>
            </p>
            <p className="text-xs text-muted-foreground">{saved.email}</p>
          </div>
          {status.error ? (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <Badge variant="error">{m(ERROR_LABELS[status.error.kind])}</Badge>
              <span>{status.error.message}</span>
              <span className="text-muted-foreground">
                {gt`since ${{ time: formatRelativeTimeLabel(status.error.since, undefined, m) }}`}
              </span>
            </div>
          ) : null}
          <div className="flex items-center justify-between gap-3">
            <TestOutcomeText outcome={outcome} />
            {canEdit ? (
              <div className="flex shrink-0 gap-2">
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void runTest({})}
                >
                  <T>Test connection</T>
                </Button>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busy}
                  onClick={() => {
                    setDraft(blankDraft(saved, saved.email));
                    setOutcome(null);
                    setEditing(true);
                  }}
                >
                  <T>Edit</T>
                </Button>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busy}
                  onClick={async () => {
                    const email = saved.email;
                    if (await save({ jira: null })) {
                      setDraft(blankDraft(null, email));
                      setOutcome(null);
                      setEditing(false);
                    }
                  }}
                >
                  <T>Disconnect</T>
                </Button>
              </div>
            ) : null}
          </div>
        </div>
        <PriorityGlyphsRow environmentId={environmentId} />
      </>
    );
  }

  const tokenSaved = saved !== null && saved.apiToken !== "";
  return (
    <form
      className="grid gap-3 px-4 py-4 sm:px-5"
      onSubmit={async (event) => {
        event.preventDefault();
        const result = jiraSettingsPatch(draft, saved);
        if ("error" in result) {
          setOutcome({ ok: false, message: result.error });
          return;
        }
        if (await save({ jira: result.patch })) {
          setOutcome(null);
          setEditing(false);
        }
      }}
    >
      <fieldset disabled={busy || !canEdit} className="contents">
        <p className="max-w-2xl text-xs leading-relaxed text-muted-foreground">
          <T>
            Link threads to Jira Cloud issues to read their status and priority. Use a scoped Jira
            API token from the Atlassian account that can see those issues, with the read-only
            scopes
          </T>{" "}
          {JIRA_CLASSIC_TOKEN_SCOPES.map((scope, index) => (
            <Fragment key={scope}>
              {index > 0 ? gt({ context: "joins two token scopes" })` and ` : null}
              <code>{scope}</code>
            </Fragment>
          ))}
          <T>. These also allow reading comments and attachments, which T3 Code doesn't use.</T>{" "}
          <InlineButton
            render={<a href={API_TOKEN_URL} target="_blank" rel="noreferrer noopener" />}
          >
            <T>Create an API token with scopes</T>
            <ExternalLinkIcon aria-hidden className="size-3" />
          </InlineButton>
        </p>
        <TokenScopes />
        {!canEdit ? (
          <p className="text-xs text-muted-foreground">
            <T>This connection lacks permission to change settings on this environment.</T>
          </p>
        ) : null}
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="grid gap-1.5">
            <Label htmlFor={`jira-site-${environmentId}`}>
              <T>Site URL</T>
            </Label>
            <Input
              id={`jira-site-${environmentId}`}
              size="sm"
              autoComplete="off"
              placeholder="your-team.atlassian.net"
              value={draft.siteUrl}
              onChange={(event) => change({ siteUrl: event.target.value })}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={`jira-email-${environmentId}`}>
              <T>Email</T>
            </Label>
            <Input
              id={`jira-email-${environmentId}`}
              size="sm"
              type="email"
              autoComplete="off"
              value={draft.email}
              onChange={(event) => change({ email: event.target.value })}
            />
          </div>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={`jira-token-${environmentId}`}>
            <T>API token</T>
          </Label>
          <SecretSourceInput
            id={`jira-token-${environmentId}`}
            size="sm"
            aria-label={gt`Jira API token`}
            configured={tokenSaved && !isSecretReference(draft.apiToken)}
            value={draft.apiToken}
            sources={secretSources}
            onChange={(event) => change({ apiToken: event.target.value })}
            onSecretChange={(secret) => change({ apiToken: secret ?? "" })}
          />
        </div>
        <div className="flex items-center justify-between gap-3">
          <TestOutcomeText outcome={outcome} />
          <div className="flex shrink-0 gap-2">
            {editing ? (
              <Button
                size="xs"
                variant="outline"
                onClick={() => {
                  setEditing(false);
                  setOutcome(null);
                }}
              >
                <T>Cancel</T>
              </Button>
            ) : null}
            <Button size="xs" variant="outline" onClick={testDraft}>
              <T>Test connection</T>
            </Button>
            <Button type="submit" size="xs">
              {connected ? <T>Save</T> : <T>Connect</T>}
            </Button>
          </div>
        </div>
      </fieldset>
    </form>
  );
}

function TestOutcomeText({ outcome }: { readonly outcome: TestOutcome }) {
  return (
    <p
      role="status"
      className={cn(
        "text-xs",
        outcome?.ok === false ? "text-destructive-foreground" : "text-muted-foreground",
      )}
    >
      {outcome?.message}
    </p>
  );
}

function TokenScopes() {
  const gt = useGT();
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    timeout: 1500,
    target: {
      target: "granular scopes",
      unavailableMessage: msg("Clipboard API is unavailable while copying granular scopes."),
      failureMessage: msg("Failed to copy granular scopes to the clipboard."),
    },
  });
  return (
    <div className="max-w-2xl text-xs text-muted-foreground">
      <Collapsible>
        <div className="flex items-center gap-1">
          <CollapsibleTrigger render={<InlineButton tone="muted" />}>
            <ChevronRightIcon aria-hidden className="size-3 [[data-panel-open]_&]:rotate-90" />
            <T>Tighter option: granular scopes</T>
          </CollapsibleTrigger>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={gt`Copy granular scopes`}
            onClick={() => copyToClipboard(JIRA_GRANULAR_TOKEN_SCOPES.join("\n"), undefined)}
          >
            {isCopied ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
          </Button>
        </div>
        <CollapsiblePanel>
          <ul role="list" className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 font-mono">
            {JIRA_GRANULAR_TOKEN_SCOPES.map((scope) => (
              <li key={scope}>{scope}</li>
            ))}
          </ul>
        </CollapsiblePanel>
      </Collapsible>
    </div>
  );
}

/** The saved site and email with a blank token, which keeps the saved token on save. */
function blankDraft(saved: JiraSettings | null, email: string): JiraDraft {
  const apiToken: string | SecretReference =
    saved !== null && isSecretReference(saved.apiToken) ? saved.apiToken : "";
  return { siteUrl: saved?.siteUrl ?? "", email: saved?.email ?? email, apiToken };
}

function siteHost(siteUrl: string): string {
  try {
    return new URL(siteUrl).host;
  } catch {
    return siteUrl;
  }
}
