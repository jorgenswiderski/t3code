import { CommandId, ThreadId, type PriorityRef } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

export class ThreadPriorityThreadNotFoundError extends Schema.TaggedError<ThreadPriorityThreadNotFoundError>()(
  "ThreadPriorityThreadNotFoundError",
  { threadId: ThreadId },
) {
  override get message(): string {
    return `Thread ${this.threadId} was not found.`;
  }
}

export class ThreadPriorityDispatchError extends Schema.TaggedError<ThreadPriorityDispatchError>()(
  "ThreadPriorityDispatchError",
  {
    threadId: ThreadId,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to set the priority of thread ${this.threadId}.`;
  }
}

const isThreadNotFound = Schema.is(ProjectionStore.ProjectionStoreThreadNotFoundError);

export type ThreadPriorityError = ThreadPriorityThreadNotFoundError | ThreadPriorityDispatchError;

export interface ThreadPriorityServiceShape {
  /** `changed` is false when the reducer stored nothing. */
  readonly setThreadPriority: (input: {
    readonly threadId: ThreadId;
    readonly source: "user" | "agent";
    readonly priority: PriorityRef | null;
  }) => Effect.Effect<{ readonly changed: boolean }, ThreadPriorityError>;
}

export class ThreadPriorityService extends Context.Service<
  ThreadPriorityService,
  ThreadPriorityServiceShape
>()("t3/orchestration-v2/ThreadPriorityService") {}

const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
  const random = yield* SecureRandom.SecureRandom;

  const notFound = (threadId: ThreadId) => new ThreadPriorityThreadNotFoundError({ threadId });

  return ThreadPriorityService.of({
    setThreadPriority: Effect.fn("ThreadPriorityService.setThreadPriority")(function* (input) {
      const { threadId } = input;
      const thread = yield* projectionStore
        .getThread(threadId)
        .pipe(
          Effect.mapError((cause) =>
            cause._tag === "ProjectionStoreThreadNotFoundError"
              ? notFound(threadId)
              : new ThreadPriorityDispatchError({ threadId, cause }),
          ),
        );
      if (thread.deletedAt !== null) return yield* notFound(threadId);
      const uuid = yield* random.uuidV4();
      const result = yield* orchestrator
        .dispatch({
          type: "thread.priority.set",
          threadId,
          source: input.source,
          priority: input.priority,
          commandId: CommandId.make(`server:thread-priority:${threadId}:${uuid}`),
        })
        .pipe(
          Effect.mapError((cause) =>
            cause._tag === "OrchestratorProjectionError" && isThreadNotFound(cause.cause)
              ? notFound(threadId)
              : new ThreadPriorityDispatchError({ threadId, cause }),
          ),
        );
      return { changed: result.storedEvents.length > 0 };
    }),
  });
});

export const layer = Layer.effect(ThreadPriorityService, make);
