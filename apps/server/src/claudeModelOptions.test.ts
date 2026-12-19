import { describe, expect, it } from "@effect/vitest";

import { ClaudeSettings, ProviderInstanceId, type ModelSelection } from "@t3tools/contracts";
import { Schema } from "effect";

import {
  CLAUDE_AUTO_COMPACT_WINDOW_MAX,
  CLAUDE_AUTO_COMPACT_WINDOW_MIN,
  compileClaudeModelSelection,
  resolveClaudeAutoCompact,
} from "./claudeModelOptions.ts";
import {
  BUNDLED_CLAUDE_MODEL_CATALOG,
  resolveClaudeCatalogContextWindowTokens,
  scopeClaudeModelCatalog,
} from "./provider/ClaudeModelCatalog.ts";

const selection = (
  model: string,
  options: NonNullable<ModelSelection["options"]>,
): ModelSelection => ({
  instanceId: ProviderInstanceId.make("claude_test"),
  model,
  options,
});

describe("compileClaudeModelSelection", () => {
  it("routes grouped Gemini effort through the exact configured variant", () => {
    const catalog = scopeClaudeModelCatalog({ models: [] }, [
      "gemini-4-neon-xhigh",
      "gemini-4-neon-high",
      "gemini-helium-low",
    ]);
    expect(catalog.models.map((entry) => entry.model.slug)).toEqual(["gemini-4-neon"]);
    for (const [value, expected] of [
      ["high", "high"],
      ["xhigh", "xhigh"],
      [undefined, "xhigh"],
    ] as const) {
      expect(
        compileClaudeModelSelection(
          selection("gemini-4-neon", value ? [{ id: "effort", value }] : []),
          catalog,
        ),
      ).toMatchObject({
        apiModelId: "gemini-4-neon-" + expected,
        effort: undefined,
      });
    }
    expect(
      compileClaudeModelSelection(selection("gemini-4-neon-high", []), catalog).apiModelId,
    ).toBe("gemini-4-neon-high");
  });

  it("compiles context, effort, and settings together", () => {
    expect(
      compileClaudeModelSelection(
        selection("claude-opus-4-6", [
          { id: "contextWindow", value: "1m" },
          { id: "effort", value: "max" },
          { id: "fastMode", value: true },
        ]),
      ),
    ).toMatchObject({
      apiModelId: "claude-opus-4-6[1m]",
      effort: "max",
      settings: { fastMode: true },
    });
  });

  it("runs Ultracode at the chosen effort and reads the old Ultracode effort as xhigh", () => {
    expect(
      compileClaudeModelSelection(
        selection("claude-opus-5-5", [
          { id: "effort", value: "high" },
          { id: "ultracode", value: true },
        ]),
      ),
    ).toMatchObject({ effort: "high", settings: { ultracode: true } });
    expect(
      compileClaudeModelSelection(
        selection("claude-opus-5-5", [{ id: "effort", value: "ultracode" }]),
      ),
    ).toMatchObject({ effort: "xhigh", settings: { ultracode: true } });
    const legacyTurnedOff = compileClaudeModelSelection(
      selection("claude-opus-5-5", [
        { id: "effort", value: "ultracode" },
        { id: "ultracode", value: false },
      ]),
    );
    expect(legacyTurnedOff.effort).toBe("xhigh");
    expect(legacyTurnedOff.settings.ultracode).toBe(false);
    expect(
      compileClaudeModelSelection(selection("claude-opus-5-5", [{ id: "effort", value: "high" }]))
        .settings,
    ).not.toHaveProperty("ultracode");
  });

  it("uses the model default SDK effort alongside prompt-injected effort", () => {
    expect(
      compileClaudeModelSelection(
        selection("claude-sonnet-4-6", [{ id: "effort", value: "ultrathink" }]),
      ),
    ).toMatchObject({ effort: "high", promptEffort: "ultrathink" });
  });

  it.each(["gateway-route"])(
    "keeps explicit effort and thinking for %s outside the local catalog",
    (model) => {
      for (const thinking of [true, false]) {
        expect(
          compileClaudeModelSelection(
            selection(model, [
              { id: "effort", value: "max" },
              { id: "thinking", value: thinking },
            ]),
          ),
        ).toMatchObject({
          apiModelId: model,
          effort: "max",
          settings: { alwaysThinkingEnabled: thinking },
        });
      }
      const unconfigured = compileClaudeModelSelection(selection(model, []));
      expect(unconfigured.effort).toBeUndefined();
      expect(unconfigured.settings).toEqual({});
    },
  );
});

const decodeClaudeSettings = Schema.decodeSync(ClaudeSettings);

describe("resolveClaudeAutoCompact", () => {
  const settingsWith = (autoCompactWindow: string) => decodeClaudeSettings({ autoCompactWindow });
  const DEFAULT = decodeClaudeSettings({});
  const I100 = settingsWith("100000");
  const I300 = settingsWith("300000");
  const I990 = settingsWith("990000");
  const I1M = settingsWith("1000000");
  const M1 = "claude-opus-5-5";
  const M200 = "claude-haiku-4-5";

  it("uses bundled models with the expected context windows", () => {
    expect(
      resolveClaudeCatalogContextWindowTokens(BUNDLED_CLAUDE_MODEL_CATALOG, selection(M1, [])),
    ).toBe(1_000_000);
    expect(
      resolveClaudeCatalogContextWindowTokens(BUNDLED_CLAUDE_MODEL_CATALOG, selection(M200, [])),
    ).toBe(200_000);
  });

  const rows: ReadonlyArray<
    readonly [
      name: string,
      stored: number | null,
      model: string,
      settings: ClaudeSettings,
      sdkWindow: number | undefined,
      appliedTokens: number | null,
    ]
  > = [
    ["nothing configured", null, M1, DEFAULT, undefined, null],
    ["instance only (compacts near 300k, not 267k)", null, M1, I300, 333_000, 300_000],
    ["instance 100k", null, M1, I100, 133_000, 100_000],
    ["instance 1M clamps to 967k", null, M1, I1M, 1_000_000, 967_000],
    ["instance 990k clamps to 967k", null, M1, I990, 1_000_000, 967_000],
    ["per-thread wins", 200_000, M1, I300, 233_000, 200_000],
    ["per-thread, no instance", 300_000, M1, DEFAULT, 333_000, 300_000],
    ["min", 100_000, M1, DEFAULT, 133_000, 100_000],
    ["below range clamps up", 50_000, M1, DEFAULT, 133_000, 100_000],
    ["above range clamps to max", 980_000, M1, DEFAULT, 1_000_000, 967_000],
    ["400k on a 200k model falls back to the instance", 400_000, M200, I100, 133_000, 100_000],
    ["400k on a 200k model, instance above the window too", 400_000, M200, I300, undefined, null],
    ["instance above a 200k window is omitted", null, M200, I300, undefined, null],
    ["instance at a 200k window is omitted", null, M200, settingsWith("200000"), undefined, null],
    ["instance below a 200k window applies", null, M200, I100, 133_000, 100_000],
    ["at window falls back", 200_000, M200, DEFAULT, undefined, null],
    ["below window on 200k", 150_000, M200, DEFAULT, 183_000, 150_000],
    ["custom model (unknown window)", 300_000, "custom-x", DEFAULT, 333_000, 300_000],
  ];

  it.each(rows)("%s", (_name, stored, model, settings, sdkWindow, appliedTokens) => {
    expect(
      resolveClaudeAutoCompact({ stored, modelSelection: selection(model, []), settings }),
    ).toEqual({ sdkWindow, appliedTokens });
  });

  it("always yields a number SDK window inside the accepted range", () => {
    for (const [, stored, model, settings] of rows) {
      const { sdkWindow } = resolveClaudeAutoCompact({
        stored,
        modelSelection: selection(model, []),
        settings,
      });
      if (sdkWindow === undefined) continue;
      expect(typeof sdkWindow).toBe("number");
      expect(sdkWindow).toBeGreaterThanOrEqual(CLAUDE_AUTO_COMPACT_WINDOW_MIN);
      expect(sdkWindow).toBeLessThanOrEqual(CLAUDE_AUTO_COMPACT_WINDOW_MAX);
    }
  });
});
