import { findPriorityInScale, type ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as IssuePriorityScale from "../../../issue/IssuePriorityScale.ts";
import * as JiraConnection from "../../../issue/JiraConnection.ts";
import * as Orchestrator from "../../../orchestration-v2/Orchestrator.ts";
import * as ThreadPriorityService from "../../../orchestration-v2/ThreadPriorityService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { threadNotFound } from "../../threadAccess.ts";
import {
  TicketPriorityFailedError,
  TicketPriorityUnknownError,
  TicketThreadRequiredError,
  TicketTrackerNotConfiguredError,
  TicketsToolkit,
} from "./tools.ts";

const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const priorities = yield* ThreadPriorityService.ThreadPriorityService;
  const jira = yield* JiraConnection.JiraConnection;
  const priorityScale = yield* IssuePriorityScale.IssuePriorityScale;

  const requireThread = Effect.fn("TicketsToolkit.requireThread")(function* (
    requested: ThreadId | undefined,
  ) {
    if (!(yield* jira.isConnected)) return yield* new TicketTrackerNotConfiguredError();
    const scope = yield* McpInvocationContext.McpInvocationContext;
    const threadId = requested ?? scope.thread?.threadId;
    if (threadId === undefined) return yield* new TicketThreadRequiredError();
    const thread = yield* engine.getThreadShell(threadId).pipe(
      Effect.map(Option.fromNullishOr),
      Effect.mapError((cause) => new TicketPriorityFailedError({ cause })),
    );
    if (Option.isNone(thread) || thread.value.deletedAt !== null) {
      return yield* threadNotFound(engine, scope, threadId, `Thread ${threadId} was not found.`);
    }
    return thread.value.id;
  });

  return {
    set_thread_priority: McpToolAccess.writesThreads(
      (input) => [input.threadId],
      (input) =>
        Effect.gen(function* () {
          const threadId = yield* requireThread(input.threadId);
          const scale = yield* priorityScale.scale;
          const scaleNames = scale.map((entry) => entry.name);
          const match = input.priority === null ? null : findPriorityInScale(scale, input.priority);
          if (input.priority !== null && match === null) {
            return yield* new TicketPriorityUnknownError({
              priority: input.priority,
              scale: scaleNames,
            });
          }
          const source = input.userRequested === true ? ("user" as const) : ("agent" as const);
          const priority = match ? { id: match.ref.id, name: match.ref.name } : null;
          const { changed } = yield* priorities
            .setThreadPriority({ threadId, source, priority })
            .pipe(
              Effect.catchTags({
                ThreadPriorityDispatchError: (cause) =>
                  Effect.fail(new TicketPriorityFailedError({ cause })),
                ThreadPriorityThreadNotFoundError: (error) =>
                  Effect.flatMap(McpInvocationContext.McpInvocationContext, (scope) =>
                    threadNotFound(engine, scope, error.threadId, error.message),
                  ),
              }),
            );
          return { source, priority, changed, scale: scaleNames };
        }),
      { skipRuntimeModeCheck: true },
    ),
  } satisfies McpToolAccess.Handlers<typeof TicketsToolkit.tools>;
});

export const layer = McpToolAccess.toLayer(TicketsToolkit, make);
