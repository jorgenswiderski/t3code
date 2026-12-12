import { describe, expect, it } from "vite-plus/test";

import { summarizeT3ToolCalls, type T3ToolSummaryCall } from "./t3ToolSummary.ts";

function completed(input: unknown, output?: unknown): T3ToolSummaryCall {
  return { input, output, outcome: "completed" };
}

describe("summarizeT3ToolCalls", () => {
  it("counts the Jira tickets linked and unlinked, and says a priority was set", () => {
    const link = (key: string) => completed({ ticket: key }, { key, alreadyLinked: false });
    expect(summarizeT3ToolCalls("link-ticket", [link("ACME-1"), link("ACME-1")]).label).toBe(
      "Linked 1 Jira ticket",
    );
    expect(summarizeT3ToolCalls("link-ticket", [link("ACME-1"), link("ACME-2")]).label).toBe(
      "Linked 2 Jira tickets",
    );
    expect(
      summarizeT3ToolCalls("unlink-ticket", [completed({ ticket: "ACME-1" }, { key: "ACME-1" })])
        .label,
    ).toBe("Unlinked 1 Jira ticket");
    expect(
      summarizeT3ToolCalls("set-priority", [completed({ priority: "High" }, { changed: true })])
        .label,
    ).toBe("Set thread priority");
  });

  it("excludes failed and unfinished sends even if the provider reports completed", () => {
    const calls: T3ToolSummaryCall[] = [
      completed({ threadId: "success" }, { messageId: "ok", threadId: "success" }),
      completed(
        { threadId: "failed" },
        { isError: true, structuredContent: { threadId: "failed" } },
      ),
      completed({ threadId: "failed" }, [
        { type: "text", text: JSON.stringify({ _tag: "OrchestratorMcpFailure" }) },
      ]),
      { input: { threadId: "cancelled" }, output: undefined, outcome: "unfinished" },
    ];
    expect(summarizeT3ToolCalls("thread-send", calls)).toEqual({
      label: "Sent 1 message to 1 thread",
      failedCount: 2,
    });
    expect(summarizeT3ToolCalls("thread-send", [calls[1]!])).toEqual({
      label: "Tried to send 1 message to 1 thread",
      failedCount: 1,
    });
  });

  it("does not confuse a child's failure or wait timeout with failure of the orchestration call", () => {
    const failedChild = { taskId: "task-1", status: "failed", summary: "command not found" };
    expect(
      summarizeT3ToolCalls("delegate", [completed({}, failedChild), completed({}, failedChild)]),
    ).toEqual({
      label: "Delegated 1 task",
      failedCount: 0,
    });
    expect(
      summarizeT3ToolCalls(
        "task-status",
        Array.from({ length: 4 }, () => completed({ taskId: "task-1" }, failedChild)),
      ).label,
    ).toBe("Checked task status 4 times");
    expect(
      summarizeT3ToolCalls("thread-wait", [
        completed({ threadId: "thread-1" }, { threadId: "thread-1", timedOut: true }),
      ]),
    ).toEqual({
      label: "Waited on 1 thread",
      failedCount: 0,
    });
  });

  it("distinguishes merge-only waits from full stops in watch-pr and unwatch-pr summaries", () => {
    expect(
      summarizeT3ToolCalls("unwatch-pr", [
        completed({ number: 12 }, { watching: true, mode: "merge-only" }),
      ]).label,
    ).toBe("Waiting for 1 pull request to merge");
    expect(
      summarizeT3ToolCalls("unwatch-pr", [
        completed({ number: 12, stopCompletely: true }, { watching: false, mode: null }),
      ]).label,
    ).toBe("Stopped watching 1 pull request");
    expect(
      summarizeT3ToolCalls("watch-pr", [
        completed({ number: 12, mode: "merge-only" }, { watching: true, mode: "merge-only" }),
        completed({ number: 13, mode: "merge-only" }, { watching: true, mode: "merge-only" }),
      ]).label,
    ).toBe("Waiting for 2 pull requests to merge");
  });
});
