import { describe, expect, it } from "vitest";
import type { PsionicHostCapabilities } from "./hostClient.ts";
import {
  detectNaturalTBenchIntent,
  isTBenchPluginEnabled,
  TBENCH_PLUGIN_ID,
} from "./tbenchIntent.ts";

describe("tbenchIntent", () => {
  it("recognizes when psionic/oa-tbench is enabled", () => {
    const enabledCaps = {
      isPsionicCode: true,
      availableModels: [],
      providers: [],
      setup: null,
      daytoday: null,
      plugins: {
        bareModelMode: false,
        enabledPluginIds: [TBENCH_PLUGIN_ID],
        plugins: [],
      },
      skills: [],
      commands: [],
    } satisfies PsionicHostCapabilities;

    expect(isTBenchPluginEnabled(enabledCaps)).toBe(true);
    expect(isTBenchPluginEnabled(null)).toBe(false);
  });

  it("maps the exact failing user prompts to /tbench + picker when plugin is enabled", () => {
    expect(detectNaturalTBenchIntent("Can you do a terminal bench task", true)).toEqual({
      slashCommand: "/tbench",
      openPicker: true,
    });
    expect(detectNaturalTBenchIntent("No, tbench command", true)).toEqual({
      slashCommand: "/tbench",
      openPicker: true,
    });
    expect(detectNaturalTBenchIntent("/tbench", true)).toEqual({
      slashCommand: "/tbench",
      openPicker: true,
    });
  });

  it("routes specific slugs and subcommands cleanly", () => {
    expect(detectNaturalTBenchIntent("run tbench interleaved-vigenere", true)).toEqual({
      slashCommand: "/tbench interleaved-vigenere",
      openPicker: false,
    });
    expect(detectNaturalTBenchIntent("verify tbench", true)).toEqual({
      slashCommand: "/tbench verify",
      openPicker: false,
    });
    expect(detectNaturalTBenchIntent("stop tbench", true)).toEqual({
      slashCommand: "/tbench stop",
      openPicker: false,
    });
    expect(detectNaturalTBenchIntent("prewarm terminal bench", true)).toEqual({
      slashCommand: "/tbench prewarm",
      openPicker: false,
    });
  });

  it("does not intercept ordinary messages or when plugin is disabled", () => {
    expect(detectNaturalTBenchIntent("Can you do a terminal bench task", false)).toBeNull();
    expect(detectNaturalTBenchIntent("Benchmark my sorting algorithm in Rust", true)).toBeNull();
  });
});
