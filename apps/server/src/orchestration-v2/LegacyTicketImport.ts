/**
 * One-time import of the fork's Jira ticket links, and its Jira credential, onto upstream's issue
 * links and issue-tracker secret. Legacy fields stay in place so a rollback needs no restore.
 *
 * @module orchestration-v2/LegacyTicketImport
 */
import {
  CommandId,
  IssueTrackerKind,
  type JiraSettings,
  normalizeJiraSiteUrl,
} from "@t3tools/contracts";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as JiraConnection from "../issue/JiraConnection.ts";
import {
  encodeIssueTrackerCredential,
  issueTrackerSecretName,
} from "../issue/IssueTrackerHostLive.ts";
import * as IssueTrackerBindings from "../persistence/IssueTrackerBindings.ts";
import { requireSettingsSecret } from "../secrets/settingsSecretValue.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import { legacyTicketLinksToIssueLinks, linksToAppend } from "./threadIssueSyncReducer.ts";

const JIRA = IssueTrackerKind.make("jira");

export interface LegacyTicketImportReport {
  readonly threads: number;
  readonly links: number;
  readonly dismissed: number;
  readonly skippedOtherSite: number;
  /** Threads left pending because no Jira site is known; a later start with a site imports them. */
  readonly deferredNoSite: number;
  readonly credential: "written" | "present" | "none";
}

export class LegacyTicketImport extends Context.Service<
  LegacyTicketImport,
  {
    /** Safe to run on every start: threads are imported once, and a stored credential is never replaced. */
    readonly run: Effect.Effect<LegacyTicketImportReport>;
  }
>()("t3/orchestration-v2/LegacyTicketImport") {}

const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const settings = yield* ServerSettings.ServerSettingsService;
  const resolver = yield* SecretResolver.SecretResolver;
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const bindings = yield* IssueTrackerBindings.IssueTrackerBindingsRepository;
  const jira = yield* JiraConnection.JiraConnection;
  const random = yield* SecureRandom.SecureRandom;

  const savedJira = settings.getSettings.pipe(
    Effect.map((current) => current.jira),
    Effect.orElseSucceed((): JiraSettings | null => null),
  );

  const upstreamCredentialExists = Effect.gen(function* () {
    const stored = yield* secrets.get(issueTrackerSecretName(JIRA, null));
    if (Option.isSome(stored)) return true;
    const accounts = yield* bindings.listAccounts;
    return accounts.some((account) => account.tracker === JIRA);
  });

  // Never logs the token: failures name only the error's tag.
  const importCredential = Effect.fn("LegacyTicketImport.importCredential")(function* (
    saved: JiraSettings | null,
  ) {
    const exists = yield* Effect.result(upstreamCredentialExists);
    if (exists._tag === "Failure") {
      yield* Effect.logWarning("legacy Jira credential import skipped", {
        reason: exists.failure._tag,
      });
      return "none" as const;
    }
    if (exists.success) return "present" as const;
    if (saved === null || saved.apiToken === "") return "none" as const;
    const origin = normalizeJiraSiteUrl(saved.siteUrl);
    if (origin === null) return "none" as const;
    const token = yield* Effect.result(requireSettingsSecret(resolver, saved.apiToken));
    if (token._tag === "Failure" || token.success === "") {
      yield* Effect.logWarning("legacy Jira credential import skipped", {
        reason: token._tag === "Failure" ? token.failure._tag : "empty token",
      });
      return "none" as const;
    }
    const written = yield* Effect.result(
      secrets.create(
        issueTrackerSecretName(JIRA, null),
        encodeIssueTrackerCredential({
          token: token.success,
          fields: { site: new URL(origin).hostname, email: saved.email },
        }),
      ),
    );
    if (written._tag === "Success") return "written" as const;
    if (ServerSecretStore.isSecretAlreadyExistsError(written.failure)) return "present" as const;
    yield* Effect.logWarning("legacy Jira credential import skipped", {
      reason: written.failure._tag,
    });
    return "none" as const;
  });

  const run: LegacyTicketImport["Service"]["run"] = Effect.gen(function* () {
    const saved = yield* savedJira;
    const credential = yield* importCredential(saved);
    // The connected site, which the sync reads against; the fork's saved site when none is stored.
    const connected = yield* jira.site;
    const siteOrigin = Option.match(connected, {
      onSome: (site) => site.origin,
      onNone: () => (saved === null ? null : normalizeJiraSiteUrl(saved.siteUrl)),
    });

    let threads = 0;
    let links = 0;
    let dismissed = 0;
    let skippedOtherSite = 0;
    const pending = yield* projections.getThreadsPendingTicketImport().pipe(
      Effect.catch((error) =>
        Effect.logWarning("legacy ticket link import could not read threads", {
          reason: error._tag,
        }).pipe(Effect.as([])),
      ),
    );
    // Without a site no link can be checked against it, so every thread waits for a start that has one.
    const deferredNoSite = siteOrigin === null ? pending.length : 0;
    const importedAt = DateTime.formatIso(yield* DateTime.now);
    for (const thread of pending) {
      if (siteOrigin === null) break;
      const converted = legacyTicketLinksToIssueLinks({
        links: thread.ticketLinks,
        projectId: thread.projectId,
        siteOrigin,
      });
      const outcome = yield* Effect.result(
        engine.dispatch({
          type: "thread.issue.import-legacy",
          commandId: CommandId.make(
            `server:legacy-ticket-import:${thread.id}:${yield* random.uuidV4()}`,
          ),
          threadId: thread.id,
          links: converted.links,
          dismissedKeys: converted.dismissedKeys,
          importedAt,
        }),
      );
      if (outcome._tag === "Failure") {
        yield* Effect.logWarning("legacy ticket link import skipped a thread", {
          threadId: thread.id,
          reason: outcome.failure._tag,
        });
        continue;
      }
      threads += 1;
      links += linksToAppend(thread.issues, converted.links).length;
      dismissed += converted.dismissedKeys.length;
      skippedOtherSite += converted.skippedOtherSite;
    }

    const report: LegacyTicketImportReport = {
      threads,
      links,
      dismissed,
      skippedOtherSite,
      deferredNoSite,
      credential,
    };
    if (
      threads > 0 ||
      links > 0 ||
      dismissed > 0 ||
      skippedOtherSite > 0 ||
      deferredNoSite > 0 ||
      credential === "written"
    ) {
      yield* Effect.logInfo("LegacyTicketImport report", report);
    }
    return report;
  }).pipe(Effect.withSpan("LegacyTicketImport.run"));

  return LegacyTicketImport.of({ run });
});

export const layer = Layer.effect(LegacyTicketImport, make);
