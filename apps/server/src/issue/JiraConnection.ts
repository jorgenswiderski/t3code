import { IssueTrackerKind, type JiraConnectionStatus, type ProjectId } from "@t3tools/contracts";
import type { IssueTrackerCredential } from "@t3tools/source-control-core/server/IssueTracker";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as IssueService from "./IssueService.ts";
import { decodeIssueTrackerCredential, issueTrackerSecretName } from "./IssueTrackerHostLive.ts";

const JIRA = IssueTrackerKind.make("jira");
const JIRA_KEY = /^[A-Z][A-Z0-9_]*-\d+$/;

export interface JiraSite {
  readonly origin: string;
  readonly hostname: string;
}

export class JiraConnection extends Context.Service<
  JiraConnection,
  {
    /** The connected site, from the first Jira account; None when no Jira credential is stored. */
    readonly site: Effect.Effect<Option.Option<JiraSite>>;
    readonly isConnected: Effect.Effect<boolean>;
    /** A browse URL for a bare Jira key, or None when the text is not a Jira key, Jira is not connected, or a binding of the project covers the key's prefix. */
    readonly browseUrlForKey: (
      projectId: ProjectId,
      key: string,
    ) => Effect.Effect<Option.Option<string>>;
    /** Wire-compatible status for older clients' `jiraStatus` (legacy until cleanup). */
    readonly legacyStatus: Effect.Effect<JiraConnectionStatus>;
  }
>()("t3/issue/JiraConnection") {}

// Mirrors the Jira driver's site normalisation, which the driver package does not export.
function siteOf(value: string | undefined): Option.Option<JiraSite> {
  const trimmed = value?.trim() ?? "";
  const named = /^[a-z0-9-]+$/i.test(trimmed) ? `${trimmed}.atlassian.net` : trimmed;
  const url = URL.parse(/^[a-z][a-z0-9+.-]*:\/\//i.test(named) ? named : `https://${named}`);
  return url === null || url.protocol !== "https:" || !url.hostname.includes(".")
    ? Option.none()
    : Option.some({ origin: url.origin, hostname: url.hostname.toLowerCase() });
}

const make = Effect.gen(function* () {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const issues = yield* IssueService.IssueService;

  const credential = secrets.get(issueTrackerSecretName(JIRA)).pipe(
    Effect.map(Option.map(decodeIssueTrackerCredential)),
    Effect.catch((cause) =>
      Effect.logWarning("Could not read the Jira credential", cause).pipe(
        Effect.as(Option.none<IssueTrackerCredential>()),
      ),
    ),
  );

  const site = credential.pipe(
    Effect.map(Option.flatMap((stored) => siteOf(stored.fields["site"]))),
    Effect.withSpan("JiraConnection.site"),
  );

  const isConnected = Effect.map(site, Option.isSome);

  const browseUrlForKey = Effect.fn("JiraConnection.browseUrlForKey")(function* (
    projectId: ProjectId,
    key: string,
  ) {
    const normalized = key.trim().toUpperCase();
    // A bare issue number or another tracker's reference is never a Jira key.
    if (!JIRA_KEY.test(normalized)) return Option.none<string>();
    const connected = yield* site;
    if (Option.isNone(connected)) return Option.none<string>();
    const prefix = normalized.slice(0, normalized.lastIndexOf("-"));
    const own = yield* issues.projectScope(projectId, { scope: prefix }).pipe(
      Effect.asSome,
      Effect.catch((error) =>
        // A project with no tracker, or none for this prefix, is an ordinary "not bound".
        error._tag === "IssueUnavailableError" ||
        (error._tag === "IssueOperationError" && error.reason === "not-found")
          ? Effect.succeedNone
          : Effect.logWarning("Could not read the project's issue binding", {
              projectId,
              reason: error._tag,
            }).pipe(Effect.as(Option.none())),
      ),
    );
    if (Option.isSome(own)) return Option.none<string>();
    return Option.some(`${connected.value.origin}/browse/${normalized}`);
  });

  const legacyStatus = credential.pipe(
    Effect.map((stored): JiraConnectionStatus => {
      const origin = Option.flatMap(stored, (value) => siteOf(value.fields["site"]));
      const email = Option.getOrUndefined(stored)?.fields["email"]?.trim();
      return Option.match(origin, {
        onNone: () => ({ state: "disconnected", siteUrl: null, accountName: null, error: null }),
        onSome: ({ origin: siteUrl }) => ({
          state: "connected",
          siteUrl,
          accountName: email === undefined || email.length === 0 ? null : email,
          error: null,
        }),
      });
    }),
    Effect.withSpan("JiraConnection.legacyStatus"),
  );

  return JiraConnection.of({ site, isConnected, browseUrlForKey, legacyStatus });
});

export const layer = Layer.effect(JiraConnection, make);
