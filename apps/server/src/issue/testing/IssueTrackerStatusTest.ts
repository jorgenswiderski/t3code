import { DEFAULT_TICKET_PRIORITY_SCALE } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as IssuePriorityScale from "../IssuePriorityScale.ts";
import * as JiraConnection from "../JiraConnection.ts";

/** A disconnected Jira with the default scale, for tests that build the WebSocket server. */
export const layerIssueTrackerStatusTest = Layer.mergeAll(
  Layer.mock(JiraConnection.JiraConnection)({
    legacyStatus: Effect.succeed({
      state: "disconnected",
      siteUrl: null,
      accountName: null,
      error: null,
    }),
  }),
  Layer.mock(IssuePriorityScale.IssuePriorityScale)({
    scale: Effect.succeed(DEFAULT_TICKET_PRIORITY_SCALE),
    stream: Stream.make(DEFAULT_TICKET_PRIORITY_SCALE),
  }),
);
