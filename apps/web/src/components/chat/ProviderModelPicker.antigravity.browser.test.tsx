import "~/index.css";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ResolvedKeybindingsConfig,
} from "@t3tools/contracts";
import { useState } from "react";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import { AntigravityIcon } from "../Icons";
import { ProviderModelPicker } from "./ProviderModelPicker";

const instanceId = ProviderInstanceId.make("antigravityProxy");

function Picker({ keybindings = [] }: { keybindings?: ResolvedKeybindingsConfig }) {
  const [model, setModel] = useState("gemini-helium-high");
  return (
    <>
      <output aria-label="Selected model">{model}</output>
      <AntigravityIcon data-testid="expected-antigravity" />
      <ProviderModelPicker
        environmentId={null}
        activeInstanceId={instanceId}
        model={model}
        lockedProvider={null}
        instanceEntries={deriveProviderInstanceEntries([
          {
            instanceId,
            driver: ProviderDriverKind.make("claudeAgent"),
            displayName: "Antigravity (proxy)",
            accentColor: "#8b5cf6",
            enabled: true,
            installed: true,
            version: null,
            status: "ready",
            auth: { status: "authenticated" },
            checkedAt: "2026-01-01T00:00:00.000Z",
            models: [],
            slashCommands: [],
            skills: [],
          },
        ])}
        keybindings={keybindings}
        modelOptionsByInstance={
          new Map([
            [
              instanceId,
              [
                { slug: "gemini-helium-high", name: "Gemini Helium (High)" },
                { slug: "gemini-helium-medium", name: "Gemini Helium (Medium)" },
              ],
            ],
          ])
        }
        triggerAriaLabel="Choose model"
        onInstanceModelChange={(_, selected) => setModel(selected)}
      />
    </>
  );
}

it("shows the Antigravity mark on the Claude-compatible proxy picker", async () => {
  await using screen = await render(<Picker />);
  const trigger = screen.getByRole("button", { name: "Choose model" });
  await trigger.click();
  await expect.element(page.getByRole("option", { name: /Gemini Helium .Medium/ })).toBeVisible();
  const expected = screen
    .getByTestId("expected-antigravity")
    .element()
    .querySelector("image")
    ?.getAttribute("href");
  expect(expected).toBeTruthy();
  expect(trigger.element().querySelector("svg image")?.getAttribute("href")).toBe(expected);
  const option = page.getByRole("option", { name: /Gemini Helium .Medium/ });
  expect(option.element().querySelector("svg image")?.getAttribute("href")).toBe(expected);
  await option.click();
  await expect
    .element(screen.getByRole("status", { name: "Selected model" }))
    .toHaveTextContent("gemini-helium-medium");
});
