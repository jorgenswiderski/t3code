import { EnvironmentId } from "@t3tools/contracts";

import {
  readWorkflowEnvironmentIds,
  readWorkflowEnvironmentStarting,
} from "./useWorkflowEnvironmentIds";

const STORAGE_KEY = "t3.workflows.environment";

/**
 * The search that opens Workflows on the environment it last showed. One that is away or has
 * workflows off is left out, so the page opens on the default instead of saying so.
 */
export function readWorkflowsOpenSearch(): { readonly env?: EnvironmentId } {
  try {
    const remembered = window.localStorage.getItem(STORAGE_KEY);
    if (!remembered) return {};
    const env = EnvironmentId.make(remembered);
    return readWorkflowEnvironmentIds().includes(env) || readWorkflowEnvironmentStarting(env)
      ? { env }
      : {};
  } catch {
    return {};
  }
}

export function writeWorkflowsEnvironment(environmentId: EnvironmentId): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, environmentId);
  } catch {
    // Storage can be full or forbidden; Workflows then opens on the default environment.
  }
}
