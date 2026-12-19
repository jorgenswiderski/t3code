import {
  OrchestratorMcpFailure,
  PriorityRef,
  ThreadId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as Orchestrator from "../../../orchestration-v2/Orchestrator.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ThreadPriorityService from "../../../orchestration-v2/ThreadPriorityService.ts";
import * as IssuePriorityScale from "../../../issue/IssuePriorityScale.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  Orchestrator.OrchestratorV2,
  ThreadPriorityService.ThreadPriorityService,
  IssuePriorityScale.IssuePriorityScale,
];

const ThreadParameter = Schema.optional(ThreadId);

export class TicketPriorityUnknownError extends Schema.TaggedError<TicketPriorityUnknownError>()(
  "TicketPriorityUnknownError",
  { priority: Schema.String, scale: Schema.Array(Schema.String) },
) {
  override get message(): string {
    return `"${this.priority}" is not a priority on the current scale. Use one of: ${this.scale.join(", ")}.`;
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
    description: "Valid priority names on the current scale, highest first.",
  }),
});
export type SetThreadPriorityResult = typeof SetThreadPriorityResult.Type;

const SetThreadPriorityTool = Tool.make("set_thread_priority", {
  description:
    "Set the priority of this thread, or of `threadId`. By default it records your provisional priority; `userRequested` records the user's own instead. `priority` is a name or id from the current scale. T3 uses the connected Jira site's scale when available, otherwise (highest first) Highest, High, Medium, Low, Lowest. An unknown priority fails with the valid names. `null` clears your provisional priority, or with `userRequested` both the user's and yours.",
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
  .annotate(Tool.OpenWorld, false);

export const TicketsToolkit = Toolkit.make(SetThreadPriorityTool);
