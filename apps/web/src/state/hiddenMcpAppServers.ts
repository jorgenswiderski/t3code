import type { EnvironmentId } from "@t3tools/contracts";
import { setMcpAppServerHidden as queueMcpAppServerHidden } from "@t3tools/client-runtime/state/hidden-mcp-app-servers";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { msg, getMessages } from "gt-react";
import { toastManager } from "~/components/ui/toast";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { serverEnvironment } from "~/state/server";

export async function setMcpAppServerHidden(
  environmentId: EnvironmentId,
  server: string,
  hidden: boolean,
): Promise<boolean> {
  const outcome = await queueMcpAppServerHidden({
    environmentId,
    server,
    hidden,
    readCurrent: () =>
      appAtomRegistry.get(serverEnvironment.settingsValueAtom(environmentId))?.hiddenMcpAppServers,
    write: (hiddenMcpAppServers) =>
      runAtomCommand(
        appAtomRegistry,
        serverEnvironment.updateSettings,
        { environmentId, input: { patch: { hiddenMcpAppServers } } },
        { label: "hidden MCP app servers", reportFailure: false },
      ),
  });
  if (outcome._tag === "Applied") return true;
  if (outcome._tag === "Interrupted") return false;
  const m = await getMessages();
  toastManager.add({
    type: "error",
    title: hidden
      ? m(msg`Could not hide apps from ${{ server }}`)
      : m(msg`Could not show apps from ${{ server }}`),
    description:
      outcome._tag === "Failed"
        ? outcome.error instanceof Error
          ? outcome.error.message
          : m(msg("The save failed. Try reconnecting and saving again."))
        : m(msg("This environment's server may need an update.")),
  });
  return false;
}
