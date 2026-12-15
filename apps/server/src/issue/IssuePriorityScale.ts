import {
  DEFAULT_TICKET_PRIORITY_SCALE,
  IssueTrackerKind,
  type PriorityGlyph,
  type TicketPriorityScaleEntry,
} from "@t3tools/contracts";
import { isStandaloneIssueTracker } from "@t3tools/source-control-core/server/IssueTracker";
import { asIssueTrackerAccount } from "@t3tools/source-control-core/server/IssueTrackerHost";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as IssueTrackerRegistry from "./IssueTrackerRegistry.ts";
import * as JiraConnection from "./JiraConnection.ts";

const JIRA = IssueTrackerKind.make("jira");
const JIRA_HOST = "atlassian.net";

// Jira's stock priority icons and default names, including the older Blocker…Trivial set.
const GLYPH_WORDS: Readonly<Record<string, PriorityGlyph>> = {
  highest: "highest",
  blocker: "highest",
  critical: "highest",
  high: "high",
  major: "high",
  medium: "medium",
  low: "low",
  minor: "low",
  lowest: "lowest",
  trivial: "lowest",
};

/** The glyph Jira's icon, else the name, points to; undefined leaves it to the priority's position. */
function jiraPriorityGlyph(
  iconUrl: string | null | undefined,
  name: string,
): PriorityGlyph | undefined {
  const icon = iconUrl
    ?.split(/[?#]/)[0]
    ?.split("/")
    .pop()
    ?.replace(/\.[a-z]+$/i, "")
    .toLowerCase()
    // Newer Cloud sites serve the stock icons as `<word>_new.svg`.
    .replace(/_new$/, "");
  return (
    (icon && Object.hasOwn(GLYPH_WORDS, icon) ? GLYPH_WORDS[icon] : undefined) ??
    (Object.hasOwn(GLYPH_WORDS, name.trim().toLowerCase())
      ? GLYPH_WORDS[name.trim().toLowerCase()]
      : undefined)
  );
}

export class IssuePriorityScale extends Context.Service<
  IssuePriorityScale,
  {
    /** The Jira site's priorities, highest first; the default scale until Jira has been read. */
    readonly scale: Effect.Effect<ReadonlyArray<TicketPriorityScaleEntry>>;
    /** The current scale, then the scale each time it changes. */
    readonly stream: Stream.Stream<ReadonlyArray<TicketPriorityScaleEntry>>;
    /** Reads the scale again; a Jira that can't be read keeps the last scale. Never fails. */
    readonly refresh: Effect.Effect<void>;
    /** When the scale was last read from Jira; None before the first read and after a disconnect. */
    readonly lastReadAtMillis: Effect.Effect<Option.Option<number>>;
  }
>()("t3/issue/IssuePriorityScale") {}

type Scale = ReadonlyArray<TicketPriorityScaleEntry>;

const sameScale = (left: Scale, right: Scale) =>
  left.length === right.length &&
  left.every((entry, index) => {
    const other = right[index]!;
    return (
      entry.id === other.id &&
      entry.name === other.name &&
      entry.automaticGlyph === other.automaticGlyph
    );
  });

const make = Effect.gen(function* () {
  const registry = yield* IssueTrackerRegistry.IssueTrackerRegistry;
  const jira = yield* JiraConnection.JiraConnection;

  const scaleRef = yield* Ref.make<Scale>(DEFAULT_TICKET_PRIORITY_SCALE);
  const readAtRef = yield* Ref.make(Option.none<number>());
  const changes = yield* Effect.acquireRelease(PubSub.unbounded<Scale>(), PubSub.shutdown);
  const lock = yield* Semaphore.make(1);

  /** None when Jira could not be read, so the caller keeps what it has. */
  const read = Effect.gen(function* () {
    const api = yield* registry.get(JIRA);
    if (api === null || !isStandaloneIssueTracker(api) || api.listPriorities === undefined) {
      return Option.none<Scale>();
    }
    const listed = yield* Effect.result(
      asIssueTrackerAccount(api, null).listPriorities!({ cwd: "", host: JIRA_HOST }),
    );
    if (listed._tag === "Failure") {
      yield* Effect.logWarning("Jira priority scale read failed", {
        reason: listed.failure.reason,
      });
      return Option.none<Scale>();
    }
    const scale = listed.success.flatMap((priority): TicketPriorityScaleEntry[] => {
      const name = priority.name.trim();
      if (priority.id === "" || name === "") return [];
      const automaticGlyph = jiraPriorityGlyph(priority.iconUrl, name);
      return [
        automaticGlyph ? { id: priority.id, name, automaticGlyph } : { id: priority.id, name },
      ];
    });
    if (scale.length > 0) return Option.some<Scale>(scale);
    yield* Effect.logWarning("Jira listed no priorities; using the default scale");
    return Option.some<Scale>(DEFAULT_TICKET_PRIORITY_SCALE);
  });

  const refresh = Effect.gen(function* () {
    const connected = yield* jira.isConnected;
    const next = connected ? yield* read : Option.some<Scale>(DEFAULT_TICKET_PRIORITY_SCALE);
    if (Option.isNone(next)) return;
    const now = yield* Clock.currentTimeMillis;
    yield* Ref.set(readAtRef, connected ? Option.some(now) : Option.none());
    const previous = yield* Ref.getAndSet(scaleRef, next.value);
    if (!sameScale(previous, next.value)) yield* PubSub.publish(changes, next.value);
  }).pipe(lock.withPermits(1), Effect.withSpan("IssuePriorityScale.refresh"));

  const stream = Stream.unwrap(
    Effect.gen(function* () {
      const subscription = yield* PubSub.subscribe(changes);
      const current = yield* Ref.get(scaleRef);
      return Stream.concat(Stream.make(current), Stream.fromSubscription(subscription));
    }),
  );

  return IssuePriorityScale.of({
    scale: Ref.get(scaleRef),
    stream,
    refresh,
    lastReadAtMillis: Ref.get(readAtRef),
  });
});

export const layer = Layer.effect(IssuePriorityScale, make);
