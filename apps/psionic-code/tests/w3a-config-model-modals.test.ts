import { describe, expect, it, vi } from "vitest"
import {
  CONFIG_MODAL_SETTINGS,
  ConfigModalController,
  ModelPickerModalController,
  buildStatusModalRows,
  createConfigModalDescriptor,
  createModelPickerModalDescriptor,
  createModelPickerState,
  diffConfigModalValues,
  formatConfigDuration,
  formatEffortSliderBar,
  isCloudStatusInfo,
  mapEffortLevelToReasoningProfile,
  mapReasoningProfileToEffortLevel,
  reduceInteractivePickerKey,
  stepModelEffortLevel,
  type ConfigModalResult,
  type ConfigModalStatusInfo,
  type ConfigModalUsageInfo
} from "../src/tui/interactivePickers.ts"
import {
  createModalStackController,
  type ModalKeyInput
} from "../src/tui/modalPrimitives.ts"
import type { AvailableModelOption } from "../src/chat/provider.ts"

function k(
  name: string,
  opts: Partial<Omit<ModalKeyInput, "name">> = {}
): ModalKeyInput {
  return {
    name,
    sequence: opts.sequence ?? (name.length === 1 ? name : ""),
    ctrl: opts.ctrl ?? false,
    meta: opts.meta ?? false,
    shift: opts.shift ?? false
  }
}

const sampleStatusInfo: ConfigModalStatusInfo = {
  version: "0.2.0",
  sessionId: "sess-local-1234",
  cwd: "/Users/dev/work/openagents",
  model: "local/pq4a",
  provider: "psionic-pq4a",
  endpoint: "http://127.0.0.1:8093/v1",
  endpointHealthy: true,
  gitBranch: "main",
  permissionMode: "auto",
  mcpConnectedCount: 2,
  mcpTotalCount: 2,
  activeSkillsCount: 4,
  workspaceTrusted: true
}

const sampleUsageInfo: ConfigModalUsageInfo = {
  inputTokens: 48_000,
  outputTokens: 6_400,
  cachedInputTokens: 38_400,
  reasoningTokens: 2_100,
  turns: 9,
  toolCalls: 21,
  subagentRuns: 2,
  sessionDurationMs: 425_000,
  inferenceDurationMs: 92_000,
  avgTokensPerSec: 52.4,
  peakTokensPerSec: 68.1,
  contextUsedTokens: 32_000,
  contextWindowTokens: 128_000,
  models: [
    {
      model: "local/pq4a",
      provider: "psionic-pq4a",
      turns: 7,
      inputTokens: 40_000,
      outputTokens: 5_200,
      cachedInputTokens: 32_000,
      avgTokensPerSec: 54.1
    },
    {
      model: "local/psionic-inkling-2-mini",
      provider: "psionic-inkling",
      turns: 2,
      inputTokens: 8_000,
      outputTokens: 1_200,
      cachedInputTokens: 6_400,
      avgTokensPerSec: 46.8
    }
  ]
}

const localModels: ReadonlyArray<AvailableModelOption> = [
  {
    id: "local/pq4a",
    label: "PQ4A Local",
    provider: "psionic-pq4a",
    protocol: "openai",
    baseUrl: "http://127.0.0.1:8093/v1",
    status: "live"
  },
  {
    id: "local/psionic-inkling-2-mini",
    label: "Inkling 2 Mini",
    provider: "psionic-inkling",
    protocol: "openai",
    baseUrl: "http://127.0.0.1:18794/v1",
    status: "local-installed"
  }
]

describe("Wave 3A — Unified 3-tab /config modal (Status | Config | Usage)", () => {
  it("exposes 20+ live settings across tabs and switches cleanly between Status, Config, and Usage", () => {
    expect(CONFIG_MODAL_SETTINGS.length).toBeGreaterThanOrEqual(20)

    const ctrl = new ConfigModalController({
      initialTab: "status",
      statusInfo: sampleStatusInfo,
      usageInfo: sampleUsageInfo
    })

    const frame0 = ctrl.getTabbedFrame()
    expect(frame0.tabs.map((t) => t.id)).toEqual(["status", "config", "usage"])
    expect(frame0.activeTabId).toBe("status")
    expect(frame0.subtitle).toContain("local Psionic")

    // Tab cycles status -> config -> usage -> status
    ctrl.handleKey(k("tab"))
    expect(ctrl.getState().activeTab).toBe("config")

    ctrl.handleKey(k("tab"))
    expect(ctrl.getState().activeTab).toBe("usage")
    expect(ctrl.getTabbedFrame().subtitle).toContain("Local Psionic")
    expect(ctrl.getTabbedFrame().subtitle).not.toMatch(/usd|\$/i)

    // Numeric keys jump directly to tabs 1/2/3
    ctrl.handleKey(k("1"))
    expect(ctrl.getState().activeTab).toBe("status")
    ctrl.handleKey(k("3"))
    expect(ctrl.getState().activeTab).toBe("usage")
    ctrl.handleKey(k("2"))
    expect(ctrl.getState().activeTab).toBe("config")
  })

  it("labels Mode, Cloud Endpoint, Usage badge, and header subtitle for OpenAgents Cloud sessions", () => {
    const cloudStatusInfo: ConfigModalStatusInfo = {
      ...sampleStatusInfo,
      model: "google/gemini-3.8-flash",
      provider: "openagents",
      endpoint: "https://openagents.com/api/v1",
      endpointHealthy: true
    }
    const zeroUsage: ConfigModalUsageInfo = {
      ...sampleUsageInfo,
      inputTokens: 0,
      outputTokens: 0,
      cachedInputTokens: 0,
      turns: 0,
      toolCalls: 0,
      models: []
    }

    expect(isCloudStatusInfo(sampleStatusInfo)).toBe(false)
    expect(isCloudStatusInfo(cloudStatusInfo)).toBe(true)

    const ctrl = new ConfigModalController({
      initialTab: "status",
      statusInfo: cloudStatusInfo,
      usageInfo: zeroUsage
    })

    const frameStatus = ctrl.getTabbedFrame()
    expect(frameStatus.subtitle).toBe("google/gemini-3.8-flash · OpenAgents Cloud")
    const usageTab = frameStatus.tabs.find((t) => t.id === "usage")
    expect(usageTab?.badge).toBe("cloud")

    const rows = buildStatusModalRows(cloudStatusInfo)
    expect(rows).toContainEqual(["Mode", "cloud (OpenAgents Cloud)"])
    expect(rows).toContainEqual(["Cloud Endpoint", "https://openagents.com/api/v1 (live)"])
    expect(rows.some(([label]) => label === "Local Endpoint")).toBe(false)

    ctrl.handleKey(k("3"))
    expect(ctrl.getTabbedFrame().subtitle).toBe("OpenAgents Cloud inference telemetry")
  })

  it("supports toggle, enum cycle, number step/edit, string inline edit, scope cycling, and revert-on-Esc", () => {
    const previews: Array<{ key: string; value: unknown }> = []
    const onRevert = vi.fn()
    let resolved: ConfigModalResult | undefined

    const ctrl = new ConfigModalController({
      initialTab: "config",
      scope: "userSettings",
      values: {
        theme: "dark",
        reduceMotion: false,
        diffContextLines: 3,
        defaultSubagentModel: "inherit"
      },
      statusInfo: sampleStatusInfo,
      usageInfo: sampleUsageInfo,
      onPreviewChange: (key, value) => previews.push({ key, value }),
      onRevert,
      onResolve: (res) => {
        resolved = res
      }
    })

    // 1. Cycle enum `theme` via Right arrow (`dark` -> `light`)
    expect(ctrl.getFilteredSettings()[0]?.id).toBe("theme")
    ctrl.handleKey(k("right"))
    expect(ctrl.getState().draftValues.theme).toBe("light")
    expect(previews.at(-1)).toEqual({ key: "theme", value: "light" })

    // 2. Toggle boolean `reduceMotion` (index 2) via Space
    ctrl.handleKey(k("down"))
    ctrl.handleKey(k("down"))
    expect(ctrl.getFilteredSettings()[ctrl.getState().selectedIndex]?.id).toBe("reduceMotion")
    ctrl.handleKey(k("space", { sequence: " " }))
    expect(ctrl.getState().draftValues.reduceMotion).toBe(true)

    // 3. Step number `diffContextLines` via search filter + Right arrow
    ctrl.handleKey(k("/"))
    for (const ch of "diff context") {
      ctrl.handleKey(k(ch === " " ? "space" : ch, { sequence: ch }))
    }
    ctrl.handleKey(k("return"))
    expect(ctrl.getFilteredSettings()[0]?.id).toBe("diffContextLines")
    ctrl.handleKey(k("right"))
    expect(ctrl.getState().draftValues.diffContextLines).toBe(4)

    // Clear search with Esc (does NOT close modal yet!)
    const clearRes = ctrl.handleKey(k("escape"))
    expect(clearRes.handled).toBe(true)
    expect("close" in clearRes && clearRes.close).toBe(false)
    expect(ctrl.getState().searchQuery).toBe("")

    // 4. Inline string edit `defaultSubagentModel`
    ctrl.handleKey(k("/"))
    for (const ch of "subagent") {
      ctrl.handleKey(k(ch))
    }
    ctrl.handleKey(k("return"))
    expect(ctrl.getFilteredSettings()[0]?.id).toBe("defaultSubagentModel")
    ctrl.handleKey(k("return")) // Enter edit mode
    expect(ctrl.getState().editingSettingId).toBe("defaultSubagentModel")
    ctrl.handleKey(k("u", { ctrl: true })) // Clear buffer
    for (const ch of "local/pq4a") {
      ctrl.handleKey(k(ch))
    }
    ctrl.handleKey(k("return"))
    expect(ctrl.getState().draftValues.defaultSubagentModel).toBe("local/pq4a")
    ctrl.handleKey(k("escape")) // Clear search query

    // 5. Cycle scope (`userSettings` -> `session`)
    ctrl.handleKey(k("s"))
    expect(ctrl.getState().scope).toBe("session")

    // Verify dirty diff tracks all 4 changes
    expect(diffConfigModalValues(ctrl.getState().initialValues, ctrl.getState().draftValues)).toEqual({
      theme: "light",
      reduceMotion: true,
      diffContextLines: 4,
      defaultSubagentModel: "local/pq4a"
    })

    // 6. Press Esc -> REVERTS snapshot and calls onRevert!
    const escRes = ctrl.handleKey(k("escape"))
    expect(escRes.handled && escRes.close).toBe(true)
    expect(onRevert).toHaveBeenCalledTimes(1)
    expect(resolved?.applied).toBe(false)
    expect(resolved?.reverted).toBe(true)
    expect(resolved?.values.theme).toBe("dark")
    expect(resolved?.values.reduceMotion).toBe(false)
    expect(resolved?.values.diffContextLines).toBe(3)
    expect(resolved?.values.defaultSubagentModel).toBe("inherit")
    expect(resolved?.changes).toEqual({})
  })

  it("commits changed settings cleanly on Ctrl+S inside ModalStackController", () => {
    const stack = createModalStackController()
    let saved: ConfigModalResult | undefined

    const { descriptor } = createConfigModalDescriptor({
      initialTab: "config",
      scope: "localSettings",
      values: { showThinking: true, autoCompactThresholdPct: 80 },
      statusInfo: sampleStatusInfo,
      usageInfo: sampleUsageInfo,
      onResolve: (res) => {
        saved = res
      }
    })

    stack.push(descriptor)
    expect(stack.isOpen()).toBe(true)

    // Filter to autoCompactThresholdPct and decrement by 5 via Left arrow
    stack.dispatchKey(k("/"))
    for (const ch of "threshold") {
      stack.dispatchKey(k(ch))
    }
    stack.dispatchKey(k("return"))
    stack.dispatchKey(k("left"))

    // Commit via Ctrl+S
    const outcome = stack.dispatchKey(k("s", { ctrl: true }))
    expect(outcome.handled && outcome.close).toBe(true)
    expect(stack.isOpen()).toBe(false)
    expect(saved?.applied).toBe(true)
    expect(saved?.reverted).toBe(false)
    expect(saved?.scope).toBe("localSettings")
    expect(saved?.changes).toEqual({ autoCompactThresholdPct: 75 })
    expect(formatConfigDuration(425_000)).toBe("7m 5s")
  })
})

describe("Wave 3A — /model picker with inline ←/→ effort slider (mid-stream safe)", () => {
  it("steps effort slider across low / medium / high / max via ←/→ without blocking active turns", () => {
    expect(stepModelEffortLevel("low", -1)).toBe("low")
    expect(stepModelEffortLevel("low", 1)).toBe("medium")
    expect(stepModelEffortLevel("medium", 1)).toBe("high")
    expect(stepModelEffortLevel("high", 1)).toBe("max")
    expect(stepModelEffortLevel("max", 1)).toBe("max")
    expect(mapEffortLevelToReasoningProfile("max")).toBe("xhigh")
    expect(mapReasoningProfileToEffortLevel("xhigh")).toBe("max")
    expect(formatEffortSliderBar("high")).toContain("● high")

    let state = createModelPickerState({
      models: localModels,
      activeModel: { id: "local/pq4a", baseUrl: "http://127.0.0.1:8093/v1" },
      effortLevel: "medium"
    })
    expect(state.allowMidStream).toBe(true)
    expect(state.effortLevel).toBe("medium")

    const right1 = reduceInteractivePickerKey(state, { name: "right" })
    expect(right1.action).toEqual({ type: "effort-changed", effort: "high" })
    state = right1.state

    const right2 = reduceInteractivePickerKey(state, { name: "right" })
    expect(right2.action).toEqual({ type: "effort-changed", effort: "max" })
    state = right2.state

    const left1 = reduceInteractivePickerKey(state, { name: "left" })
    expect(left1.action).toEqual({ type: "effort-changed", effort: "high" })
  })

  it("emits live effort updates mid-stream via ModelPickerModalController & ModalOverlayDescriptor", () => {
    const effortChanges: Array<{ effort: string; profile: string }> = []
    let modalResult: unknown

    const { controller, descriptor } = createModelPickerModalDescriptor({
      models: localModels,
      activeModel: { id: "local/pq4a", baseUrl: "http://127.0.0.1:8093/v1" },
      reasoningEffort: "low",
      isStreaming: true,
      onEffortChange: (effort, profile) => effortChanges.push({ effort, profile }),
      onResolve: (res) => {
        modalResult = res
      }
    })

    expect(controller).toBeInstanceOf(ModelPickerModalController)
    expect(controller.canRunMidStream()).toBe(true)
    expect(controller.isActiveMidStream()).toBe(true)
    expect(descriptor.title).toContain("active turn continues")

    // Adjust effort from low -> medium -> high -> max mid-stream
    descriptor.handleKey(k("right"))
    descriptor.handleKey(k("right"))
    descriptor.handleKey(k("right"))
    expect(effortChanges).toEqual([
      { effort: "medium", profile: "medium" },
      { effort: "high", profile: "high" },
      { effort: "max", profile: "xhigh" }
    ])

    // Move down and select second local model
    descriptor.handleKey(k("down"))
    const res = descriptor.handleKey(k("return"))
    expect(res.handled && res.close).toBe(true)
    expect(modalResult).toMatchObject({
      cancelled: false,
      selectedModel: { id: "local/psionic-inkling-2-mini" },
      effortLevel: "max",
      reasoningEffort: "xhigh",
      effortChanged: true
    })
  })
})
