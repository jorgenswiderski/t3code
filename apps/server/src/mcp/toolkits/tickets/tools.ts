import {
  OrchestratorMcpFailure,
  PriorityRef,
  ThreadId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as Orchestrator from "../../../orchestration-v2/Orchestrator.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ThreadPriorityService from "../../../orchestration-v2/ThreadPriorityService.ts";
import * as IssuePriorityScale from "../../../issue/IssuePriorityScale.ts";
import * as JiraConnection from "../../../issue/JiraConnection.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  Orchestrator.OrchestratorV2,
  ThreadPriorityService.ThreadPriorityService,
  JiraConnection.JiraConnection,
  IssuePriorityScale.IssuePriorityScale,
];

const ThreadParameter = Schema.optional(ThreadId);

export class TicketTrackerNotConfiguredError extends Schema.TaggedError<TicketTrackerNotConfiguredError>()(
  "TicketTrackerNotConfiguredError",
  {},
) {
  override get message(): string {
    return "Jira is not connected in this environment, so priorities cannot be set here.";
  }
}

export class TicketPriorityUnknownError extends Schema.TaggedError<TicketPriorityUnknownError>()(
  "TicketPriorityUnknownError",
  { priority: Schema.String, scale: Schema.Array(Schema.String) },
) {
  override get message(): string {
    return `"${this.priority}" is not a priority on the connected Jira site. Use one of: ${this.scale.join(", ")}.`;
  }
}

export class TicketThreadRequiredError extends Schema.TaggedError<TicketThreadRequiredError>()(
  "TicketThreadRequiredError",
  {},
) {
  override get message(): string {
    return "Pass threadId: this MCP client is not running inside a T3 thread.";
  }
}

export class TicketPriorityFailedError extends Schema.TaggedError<TicketPriorityFailedError>()(
  "TicketPriorityFailedError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Could not set the thread priority.";
  }
}

export const TicketToolError = Schema.Union([
  OrchestratorMcpFailure,
  TicketTrackerNotConfiguredError,
  TicketPriorityUnknownError,
  TicketThreadRequiredError,
  TicketPriorityFailedError,
]);
export type TicketToolError = typeof TicketToolError.Type;

export const SetThreadPriorityResult = Schema.Struct({
  source: Schema.Literals(["agent", "user"]),
  priority: Schema.NullOr(PriorityRef),
  changed: Schema.Boolean,
  scale: Schema.Array(Schema.String).annotate({
    description: "Valid priority names on this Jira site, highest first.",
  }),
});
export type SetThreadPriorityResult = typeof SetThreadPriorityResult.Type;

const SetThreadPriorityTool = Tool.make("set_thread_priority", {
  description:
    "Set the priority of this thread, or of `threadId`. By default it records your provisional priority; `userRequested` records the user's own instead. `priority` is a name or id from the connected Jira site's scale, by default (highest first) Highest, High, Medium, Low, Lowest. An unknown priority fails with the valid names. `null` clears your provisional priority, or with `userRequested` both the user's and yours.",
  parameters: Schema.Struct({
    priority: Schema.NullOr(TrimmedNonEmptyString),
    userRequested: Schema.optional(
      Schema.Boolean.annotate({
        description:
          "Writes the user's own priority. Only when the user explicitly asked for this priority value.",
      }),
    ),
    threadId: ThreadParameter,
  }),
  success: SetThreadPriorityResult,
  failure: TicketToolError,
  dependencies,
})
  .annotate(Tool.Title, "Set thread priority")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.visibleWhileTicketsOn);

export const TicketsToolkit = Toolkit.make(SetThreadPriorityTool);
