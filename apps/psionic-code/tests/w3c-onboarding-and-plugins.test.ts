import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import type { PsionicHardwareSelectionReport } from "@openagentsinc/agent/sidecars/catalog.ts"
import { planFirstRunLocalPack } from "@openagentsinc/agent/sidecars/modelPacks.ts"
import { readStoredPreferences } from "../src/chat/preferences.ts"
import { isCloudFeatureEnabled } from "../src/features.ts"
import {
  ONBOARDING_THEME_OPTIONS,
  OnboardingWizardController,
  buildOnboardingModelChoices,
  collectTerminalCompatibilityReport,
  runFirstRunOnboarding,
  type OnboardingWizardResult
} from "../src/modes/setupCli.ts"
import {
  createModalStackController,
  type ModalKeyInput
} from "../src/tui/modalPrimitives.ts"
import type { ResolvedThemePreset, ThemePreferenceName } from "../src/tui/theme.ts"

function makeMacHw(ramGB: number, freeDiskGB = 140): PsionicHardwareSelectionReport {
  return {
    platform: "darwin",
    arch: "arm64",
    backend: "metal",
    systemRamGB: ramGB,
    systemRamMB: ramGB * 1024,
    workingSetMB: Math.round(ramGB * 1024 * 0.75),
    gpuVramTotalGB: 0,
    gpuVramTotalMB: 0,
    gpuVramFreeMB: 0,
    freeDiskBytes: freeDiskGB * 1024 ** 3,
    unifiedMemory: true
  }
}

function key(
  name: string,
  extra: Partial<ModalKeyInput> = {}
): ModalKeyInput {
  return {
    name,
    sequence: extra.sequence ?? (name.length === 1 ? name : ""),
    ctrl: extra.ctrl ?? false,
    meta: extra.meta ?? false,
    shift: extra.shift ?? false,
    ...(extra.raw !== undefined ? { raw: extra.raw } : {})
  }
}

describe("W3C — OpenTUI First-Run Onboarding Wizard", () => {
  it("supports arrow-key live theme preview across Dark/Light/Daltonized/ANSI presets", async () => {
    const hw = makeMacHw(64)
    const rec = planFirstRunLocalPack(hw)
    const report = await collectTerminalCompatibilityReport({
      env: { TERM: "xterm-ghostty", TERM_PROGRAM: "ghostty", COLORTERM: "truecolor" },
      columns: 120,
      probeTerminalCapabilitiesFn: async () => ({
        responded: true,
        rawXtVersion: "ghostty 1.2.3",
        terminalName: "ghostty",
        terminalVersion: "1.2.3",
        isXtermJs: false,
        supportsOsc8: true,
        supportsKittyKeyboard: true,
        supportsOsc94: true
      })
    })

    const previewEvents: Array<{ pref: ThemePreferenceName; ground: string; accent: string }> = []
    const controller = new OnboardingWizardController({
      hardware: hw,
      recommendation: rec,
      terminalReport: report,
      env: { COLORTERM: "truecolor" },
      initialTheme: "dark",
      cloudEnabled: false,
      onThemePreview: (resolved: ResolvedThemePreset, pref: ThemePreferenceName) => {
        previewEvents.push({
          pref,
          ground: resolved.tokens.surface.ground,
          accent: resolved.tokens.text.accent
        })
      }
    })

    expect(controller.getState().step).toBe("theme")
    expect(controller.getState().selectedTheme).toBe("dark")
    expect(controller.getActiveTheme().tokens.surface.ground).toBe("#000000")

    // Step through Light, Dark Daltonized, Light Daltonized, Dark ANSI, Light ANSI via arrow keys
    controller.handleKey(key("down"))
    expect(controller.getState().selectedTheme).toBe("light")
    expect(controller.getActiveTheme().tokens.surface.ground).toBe("#fafafa")

    controller.handleKey(key("down"))
    expect(controller.getState().selectedTheme).toBe("dark-daltonized")
    expect(controller.getActiveTheme().tokens.text.accent).toBe("#56b4e9")

    controller.handleKey(key("down"))
    expect(controller.getState().selectedTheme).toBe("light-daltonized")
    expect(controller.getActiveTheme().tokens.text.accent).toBe("#0072b2")

    controller.handleKey(key("down"))
    expect(controller.getState().selectedTheme).toBe("dark-ansi")
    expect(controller.getActiveTheme().tokens.text.accent).toBe("#00ffff")

    controller.handleKey(key("down"))
    expect(controller.getState().selectedTheme).toBe("light-ansi")
    expect(controller.getActiveTheme().tokens.surface.ground).toBe("#ffffff")

    expect(previewEvents.map((e) => e.pref)).toEqual([
      "light",
      "dark-daltonized",
      "light-daltonized",
      "dark-ansi",
      "light-ansi"
    ])
    expect(ONBOARDING_THEME_OPTIONS.length).toBeGreaterThanOrEqual(7)

    // Enter advances Theme -> Terminal -> Model, Left/Backspace goes back
    controller.handleKey(key("return"))
    expect(controller.getState().step).toBe("terminal")

    controller.handleKey(key("left"))
    expect(controller.getState().step).toBe("theme")

    controller.handleKey(key("return"))
    controller.handleKey(key("return"))
    expect(controller.getState().step).toBe("model")

    // Select first local model via Enter
    const res = controller.handleKey(key("return"))
    expect(res.handled).toBe(true)
    expect("close" in res && res.close).toBe(true)
    const wizardRes = "result" in res ? res.result : undefined
    expect(wizardRes?.action).toBe("install-local")
    if (wizardRes?.action === "install-local") {
      expect(wizardRes.theme).toBe("light-ansi")
      expect(wizardRes.planned.pack.id).toBe("pq4a")
      expect(wizardRes.includeDecision).toBe(false)
    }
  })

  it("checks Kitty keyboard, truecolor, OSC 8/9;4, and tmux compatibility accurately", async () => {
    const kittyReport = await collectTerminalCompatibilityReport({
      env: {
        TERM: "xterm-kitty",
        KITTY_WINDOW_ID: "1",
        COLORTERM: "truecolor"
      },
      columns: 120,
      probeTerminalCapabilitiesFn: async () => ({
        responded: true,
        rawXtVersion: "kitty(0.36.0)",
        terminalName: "kitty",
        terminalVersion: "0.36.0",
        isXtermJs: false,
        supportsOsc8: true,
        supportsKittyKeyboard: true,
        supportsOsc94: false
      })
    })
    expect(kittyReport.colorDepth).toBe("truecolor")
    expect(kittyReport.keyboardProtocol.useKittyKeyboard).toBe(true)
    expect(kittyReport.screenMode.screenMode).toBe("alternate-screen")
    expect(kittyReport.inTmux).toBe(false)
    expect(kittyReport.hasWarnings).toBe(false)

    // tmux with mouse off + tmux -CC control mode triggers actionable warnings
    const tmuxReport = await collectTerminalCompatibilityReport({
      env: {
        TERM: "tmux-256color",
        TMUX: "/tmp/tmux-501/default,123,0"
      },
      columns: 100,
      probeTerminalCapabilitiesFn: async () => ({
        responded: false,
        isXtermJs: false,
        supportsOsc8: false,
        supportsKittyKeyboard: false,
        supportsOsc94: false
      }),
      probeTmuxControlMode: () => true,
      probeTmuxMouseFn: () => false
    })
    expect(tmuxReport.inTmux).toBe(true)
    expect(tmuxReport.colorDepth).toBe("ansi256")
    expect(tmuxReport.screenMode.screenMode).toBe("split-footer")
    expect(tmuxReport.keyboardProtocol.useKittyKeyboard).toBe(false)
    expect(tmuxReport.keyboardProtocol.useModifyOtherKeys).toBe(true)
    expect(tmuxReport.tmuxMouseHint).toContain("tmux set -g mouse on")
    expect(tmuxReport.hasWarnings).toBe(true)
    expect(tmuxReport.checks.some((c) => c.id === "color-depth" && c.hint?.includes("PSIONIC_TMUX_TRUECOLOR"))).toBe(true)
  })

  it("has ZERO Cloud login or BYOK choices in local profile while keeping HF/PirateFace/NostrFace/Swarm downloads intact", async () => {
    const hw = makeMacHw(64)
    const rec = planFirstRunLocalPack(hw)
    const localChoices = buildOnboardingModelChoices(rec, false)
    expect(localChoices.length).toBe(1)
    expect(localChoices[0]!.id).toBe("pq4a")
    expect(localChoices.every((c) => c.kind === "local")).toBe(true)
    expect(localChoices.some((c) => c.label.toLowerCase().includes("cloud"))).toBe(false)
    expect(localChoices[0]!.sourcesLabel).toContain("HF")
    expect(localChoices[0]!.sourcesLabel).toContain("PirateFace")
    expect(localChoices[0]!.sourcesLabel).toContain("NostrFace")
    expect(localChoices[0]!.sourcesLabel).toContain("Swarm")

    // Verify modal stack compatibility
    const report = await collectTerminalCompatibilityReport({
      env: { TERM: "xterm-256color", COLORTERM: "truecolor" },
      columns: 100,
      probeTerminalCapabilitiesFn: async () => ({
        responded: false,
        isXtermJs: false,
        supportsOsc8: true,
        supportsKittyKeyboard: false,
        supportsOsc94: false
      })
    })
    const stack = createModalStackController()
    const resolved: Array<OnboardingWizardResult> = []
    const controller = new OnboardingWizardController({
      hardware: hw,
      recommendation: rec,
      terminalReport: report,
      cloudEnabled: false,
      onResolve: (r) => resolved.push(r)
    })
    stack.push(controller.toModalDescriptor())
    expect(stack.isOpen()).toBe(true)
    // Pressing Esc cancels cleanly
    stack.dispatchKey(key("escape"))
    expect(stack.isOpen()).toBe(false)
    expect(resolved[0]).toEqual({ action: "cancelled" })
  })

  it("persists theme & local Psionic preferences through runFirstRunOnboarding with OpenTUI wizard", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-w3c-tui-onboard-"))
    try {
      const downloadedPacks: Array<string> = []
      const outcome = await runFirstRunOnboarding({
        homeDir: tmp,
        env: { COLORTERM: "truecolor", TERM: "xterm-ghostty" },
        useTuiWizard: true,
        probeHardwareFn: async () => makeMacHw(64),
        probeTerminalCapabilitiesFn: async () => ({
          responded: true,
          rawXtVersion: "ghostty 1.2.3",
          isXtermJs: false,
          supportsOsc8: true,
          supportsKittyKeyboard: true,
          supportsOsc94: true
        }),
        runTuiWizardFn: async (opts) => {
          const ctrl = new OnboardingWizardController(opts)
          // Pick dark-daltonized theme (index 2), step through terminal check, pick PQ4A + Decision 8B
          ctrl.handleKey(key("down"))
          ctrl.handleKey(key("down"))
          expect(ctrl.getState().selectedTheme).toBe("dark-daltonized")
          ctrl.handleKey(key("return")) // -> terminal
          ctrl.handleKey(key("return")) // -> model
          const res = ctrl.handleKey(key("return"))
          return ("result" in res && res.result) || { action: "cancelled" }
        },
        writeOut: () => {},
        writeErr: () => {},
        ensureBinariesFn: async () => ({ installed: true, binDir: path.join(tmp, ".openagents", "bin") }),
        downloadPackFn: async (planned) => {
          downloadedPacks.push(planned.pack.id)
        }
      })

      expect(outcome).toEqual({
        action: "local-ready",
        mode: isCloudFeatureEnabled() ? "auto" : "local",
        model: "local/pq4a",
        theme: "dark-daltonized"
      })
      expect(downloadedPacks).toEqual(["pq4a"])
      const prefs = readStoredPreferences(tmp)
      expect(prefs?.theme).toBe("dark-daltonized")
      expect(prefs?.model).toBe("local/pq4a")
      expect(prefs?.onboardingCompleted).toBe(true)
      expect(prefs?.swarmSeeding).toBe(true)
      if (!isCloudFeatureEnabled()) {
        expect(prefs?.mode).toBe("local")
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("falls back cleanly to readline prompts if OpenTUI wizard initialization throws", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-w3c-tui-fallback-"))
    try {
      const downloadedPacks: Array<string> = []
      const outcome = await runFirstRunOnboarding({
        homeDir: tmp,
        env: {},
        useTuiWizard: true,
        probeHardwareFn: async () => makeMacHw(64),
        probeTerminalCapabilitiesFn: async () => ({
          responded: false,
          isXtermJs: false,
          supportsOsc8: false,
          supportsKittyKeyboard: false,
          supportsOsc94: false
        }),
        runTuiWizardFn: async () => {
          throw new Error("Simulated OpenTUI native lib unavailable")
        },
        askFn: async () => "1",
        writeOut: () => {},
        writeErr: () => {},
        ensureBinariesFn: async () => ({ installed: true, binDir: path.join(tmp, ".openagents", "bin") }),
        downloadPackFn: async (planned) => {
          downloadedPacks.push(planned.pack.id)
        }
      })

      expect(outcome.action).toBe("local-ready")
      expect(downloadedPacks).toEqual(["pq4a"])
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})
