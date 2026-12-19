import { describe, expect, it, vi } from "vitest"
import {
  MAX_CACHED_KEYS_PER_INPUT,
  ToolRendererRegistry,
  createDefaultToolRendererRegistry,
  renderToolCall
} from "../src/tui/renderers/registry.ts"
import {
  finalizePlan,
  makeLine,
  type ToolRenderContext,
  type ToolRenderInput,
  type ToolRenderPlan,
  type ToolRendererFn,
  type ToolVisualState
} from "../src/tui/renderers/renderShared.ts"
import {
  LIGHT_PSIONIC_THEME,
  MONO_PSIONIC_THEME,
  PSIONIC_DARK_THEME,
  type PsionicThemeTokens
} from "../src/tui/theme.ts"

function makeCtx(overrides: Partial<ToolRenderContext> = {}): ToolRenderContext {
  return {
    theme: PSIONIC_DARK_THEME,
    verbose: false,
    blinkOn: true,
    prefersReducedMotion: false,
    maxWidth: 100,
    cwd: "/workspace/app",
    enableLinks: true,
    suppressDecorativeBg: false,
    ...overrides
  }
}

function makeInput(overrides: Partial<ToolRenderInput> = {}): ToolRenderInput {
  return {
    id: "tool-1",
    name: "custom_tool",
    state: "success",
    args: { filePath: "src/index.ts" },
    preview: "ok",
    ...overrides
  }
}

function makeSpyRenderer(label = "Custom"): {
  readonly fn: ReturnType<typeof vi.fn<ToolRendererFn>>
} {
  const fn = vi.fn<ToolRendererFn>((input, ctx): ToolRenderPlan =>
    finalizePlan(input, ctx, {
      displayName: label,
      argSummary: `w=${ctx.maxWidth ?? "auto"} cwd=${ctx.cwd ?? ""}`,
      lines: [
        makeLine(
          "  └  ",
          `${label} verbose=${ctx.verbose} mode=${ctx.expansionMode ?? ""} links=${ctx.enableLinks !== false} bg=${Boolean(ctx.suppressDecorativeBg)}`,
          "secondary"
        )
      ]
    })
  )
  return { fn }
}

describe("GB-08 (#14864) — ToolRendererRegistry width- & context-keyed WeakMap cache", () => {
  it("returns exact cached ToolRenderPlan identity and calls renderer once for settled inputs across blink ticks", () => {
    const settledStates: ReadonlyArray<ToolVisualState> = [
      "success",
      "error",
      "warning",
      "queued",
      "awaiting-approval",
      "hook-blocked"
    ]

    for (const state of settledStates) {
      const { fn } = makeSpyRenderer(`State:${state}`)
      const registry = new ToolRendererRegistry().register("custom_tool", fn)
      const input = makeInput({ state })

      const first = registry.render(input, makeCtx({ blinkOn: true, prefersReducedMotion: false }))
      const second = registry.render(input, makeCtx({ blinkOn: false, prefersReducedMotion: false }))
      const third = registry.render(input, makeCtx({ blinkOn: true, prefersReducedMotion: true }))
      const fourth = registry.render(input, makeCtx({ blinkOn: undefined, prefersReducedMotion: undefined }))

      expect(second).toBe(first)
      expect(third).toBe(first)
      expect(fourth).toBe(first)
      expect(fn).toHaveBeenCalledTimes(1)
    }
  })

  it("differentiates blinkOn for running tools while keeping prefersReducedMotion cached cleanly", () => {
    const { fn } = makeSpyRenderer("Running")
    const registry = new ToolRendererRegistry().register("custom_tool", fn)
    const input = makeInput({ state: "running" })

    const bright = registry.render(input, makeCtx({ blinkOn: true, prefersReducedMotion: false }))
    const brightDefault = registry.render(input, makeCtx({ blinkOn: undefined, prefersReducedMotion: false }))
    expect(brightDefault).toBe(bright)
    expect(fn).toHaveBeenCalledTimes(1)

    const dim = registry.render(input, makeCtx({ blinkOn: false, prefersReducedMotion: false }))
    expect(dim).not.toBe(bright)
    expect(dim.dotColor).toBe(PSIONIC_DARK_THEME.text.muted)
    expect(bright.dotColor).toBe(PSIONIC_DARK_THEME.text.accent)
    expect(fn).toHaveBeenCalledTimes(2)

    // Toggling back hits both cached blink phases without re-rendering
    expect(registry.render(input, makeCtx({ blinkOn: true, prefersReducedMotion: false }))).toBe(bright)
    expect(registry.render(input, makeCtx({ blinkOn: false, prefersReducedMotion: false }))).toBe(dim)
    expect(fn).toHaveBeenCalledTimes(2)

    // prefersReducedMotion: true caches cleanly across blinkOn flips
    const rmTrue = registry.render(input, makeCtx({ blinkOn: true, prefersReducedMotion: true }))
    const rmFalse = registry.render(input, makeCtx({ blinkOn: false, prefersReducedMotion: true }))
    expect(rmTrue).not.toBe(bright)
    expect(rmFalse).toBe(rmTrue)
    expect(rmTrue.dotColor).toBe(PSIONIC_DARK_THEME.text.accent)
    expect(fn).toHaveBeenCalledTimes(3)
  })

  it("invalidates cleanly on maxWidth, verbose, expansionMode, cwd, enableLinks, suppressDecorativeBg, and new input ref", () => {
    const { fn } = makeSpyRenderer("CtxChange")
    const registry = new ToolRendererRegistry().register("custom_tool", fn)
    const input = makeInput()

    const base = registry.render(input, makeCtx())
    expect(fn).toHaveBeenCalledTimes(1)

    // maxWidth
    const width120 = registry.render(input, makeCtx({ maxWidth: 120 }))
    const widthAuto = registry.render(input, makeCtx({ maxWidth: undefined }))
    expect(width120).not.toBe(base)
    expect(widthAuto).not.toBe(base)
    expect(widthAuto).not.toBe(width120)
    expect(fn).toHaveBeenCalledTimes(3)

    // verbose
    const verboseOn = registry.render(input, makeCtx({ verbose: true }))
    expect(verboseOn).not.toBe(base)
    expect(fn).toHaveBeenCalledTimes(4)

    // expansionMode
    const collapsed = registry.render(input, makeCtx({ expansionMode: "collapsed" }))
    const preview = registry.render(input, makeCtx({ expansionMode: "preview" }))
    const expanded = registry.render(input, makeCtx({ expansionMode: "expanded" }))
    expect(collapsed).not.toBe(base)
    expect(preview).not.toBe(collapsed)
    expect(expanded).not.toBe(preview)
    expect(fn).toHaveBeenCalledTimes(7)

    // Fresh registry so FIFO cap does not interfere with remaining dimension checks
    const { fn: fn2 } = makeSpyRenderer("CtxChange2")
    const reg2 = new ToolRendererRegistry().register("custom_tool", fn2)
    const base2 = reg2.render(input, makeCtx())
    expect(fn2).toHaveBeenCalledTimes(1)

    // cwd (including pipe-containing cwd to prove delimiter safety)
    const otherCwd = reg2.render(input, makeCtx({ cwd: "/workspace/other" }))
    const pipeCwd = reg2.render(input, makeCtx({ cwd: "/workspace/app|1" }))
    const noCwd = reg2.render(input, makeCtx({ cwd: undefined }))
    expect(otherCwd).not.toBe(base2)
    expect(pipeCwd).not.toBe(base2)
    expect(noCwd).not.toBe(base2)
    expect(fn2).toHaveBeenCalledTimes(4)

    // enableLinks: true and undefined normalize to enabled; false misses
    expect(reg2.render(input, makeCtx({ enableLinks: undefined }))).toBe(base2)
    expect(fn2).toHaveBeenCalledTimes(4)
    const linksOff = reg2.render(input, makeCtx({ enableLinks: false }))
    expect(linksOff).not.toBe(base2)
    expect(fn2).toHaveBeenCalledTimes(5)

    // suppressDecorativeBg: false and undefined normalize to false; true misses
    expect(reg2.render(input, makeCtx({ suppressDecorativeBg: undefined }))).toBe(base2)
    expect(fn2).toHaveBeenCalledTimes(5)
    const noBg = reg2.render(input, makeCtx({ suppressDecorativeBg: true }))
    expect(noBg).not.toBe(base2)
    expect(fn2).toHaveBeenCalledTimes(6)

    // New ToolRenderInput object reference with identical fields misses cache
    const clonedInput: ToolRenderInput = { ...input }
    const forClone = reg2.render(clonedInput, makeCtx())
    expect(forClone).not.toBe(base2)
    expect(fn2).toHaveBeenCalledTimes(7)
    expect(reg2.render(clonedInput, makeCtx())).toBe(forClone)
    expect(fn2).toHaveBeenCalledTimes(7)
  })

  it("handles reused themes, preset switches, cloned theme edits, and in-place theme fingerprint changes safely", () => {
    const { fn } = makeSpyRenderer("ThemeCheck")
    const registry = new ToolRendererRegistry().register("custom_tool", fn)
    const input = makeInput()

    const darkPlan = registry.render(input, makeCtx({ theme: PSIONIC_DARK_THEME }))
    expect(registry.render(input, makeCtx({ theme: PSIONIC_DARK_THEME }))).toBe(darkPlan)
    expect(fn).toHaveBeenCalledTimes(1)

    // Different theme presets invalidate cleanly
    const lightPlan = registry.render(input, makeCtx({ theme: LIGHT_PSIONIC_THEME }))
    const monoPlan = registry.render(input, makeCtx({ theme: MONO_PSIONIC_THEME }))
    expect(lightPlan).not.toBe(darkPlan)
    expect(monoPlan).not.toBe(lightPlan)
    expect(fn).toHaveBeenCalledTimes(3)

    // Switching back to reused theme hits cached entry
    expect(registry.render(input, makeCtx({ theme: PSIONIC_DARK_THEME }))).toBe(darkPlan)
    expect(fn).toHaveBeenCalledTimes(3)

    // Cloned theme modifying a fingerprint token (tool.settledHeaderFg) invalidates
    const clonedSettledTheme: PsionicThemeTokens = {
      ...PSIONIC_DARK_THEME,
      tool: {
        ...PSIONIC_DARK_THEME.tool,
        settledHeaderFg: "#9999aa"
      }
    }
    const clonedSettledPlan = registry.render(input, makeCtx({ theme: clonedSettledTheme }))
    expect(clonedSettledPlan).not.toBe(darkPlan)
    expect(fn).toHaveBeenCalledTimes(4)
    expect(registry.render(input, makeCtx({ theme: clonedSettledTheme }))).toBe(clonedSettledPlan)
    expect(fn).toHaveBeenCalledTimes(4)

    // Cloned theme modifying a non-fingerprint token (text.accent) also invalidates safely
    const clonedAccentTheme: PsionicThemeTokens = {
      ...PSIONIC_DARK_THEME,
      text: {
        ...PSIONIC_DARK_THEME.text,
        accent: "#ff00ff"
      }
    }
    const clonedAccentPlan = registry.render(input, makeCtx({ theme: clonedAccentTheme }))
    expect(clonedAccentPlan).not.toBe(darkPlan)
    expect(fn).toHaveBeenCalledTimes(5)

    // In-place mutation of a fingerprint token on the same theme object invalidates via structural fingerprint
    const mutableTheme: PsionicThemeTokens = {
      ...PSIONIC_DARK_THEME,
      surface: { ...PSIONIC_DARK_THEME.surface },
      diff: { ...PSIONIC_DARK_THEME.diff }
    }
    const beforeMut = registry.render(input, makeCtx({ theme: mutableTheme }))
    expect(fn).toHaveBeenCalledTimes(6)
    ;(mutableTheme.diff as { addedText: string }).addedText = "#00ff88"
    const afterMut = registry.render(input, makeCtx({ theme: mutableTheme }))
    expect(afterMut).not.toBe(beforeMut)
    expect(fn).toHaveBeenCalledTimes(7)
  })

  it("invalidates cached plans on register(), registerPrefix(), setFallback(), and clearCache()", () => {
    const first = makeSpyRenderer("First")
    const second = makeSpyRenderer("Second")
    const prefixFirst = makeSpyRenderer("PrefixFirst")
    const prefixSecond = makeSpyRenderer("PrefixSecond")
    const fallbackFirst = makeSpyRenderer("FallbackFirst")
    const fallbackSecond = makeSpyRenderer("FallbackSecond")

    const registry = new ToolRendererRegistry(fallbackFirst.fn)
      .register("alpha", first.fn)
      .registerPrefix("ext__", prefixFirst.fn)

    const alphaInput = makeInput({ id: "a", name: "alpha" })
    const extInput = makeInput({ id: "e", name: "ext__query" })
    const unknownInput = makeInput({ id: "u", name: "unknown_tool" })
    const ctx = makeCtx()

    // Warm all three
    const a1 = registry.render(alphaInput, ctx)
    const e1 = registry.render(extInput, ctx)
    const u1 = registry.render(unknownInput, ctx)
    expect(a1.displayName).toBe("First")
    expect(e1.displayName).toBe("PrefixFirst")
    expect(u1.displayName).toBe("FallbackFirst")
    expect(first.fn).toHaveBeenCalledTimes(1)
    expect(prefixFirst.fn).toHaveBeenCalledTimes(1)
    expect(fallbackFirst.fn).toHaveBeenCalledTimes(1)

    // register() invalidates cache
    registry.register("alpha", second.fn)
    const a2 = registry.render(alphaInput, ctx)
    expect(a2).not.toBe(a1)
    expect(a2.displayName).toBe("Second")
    expect(second.fn).toHaveBeenCalledTimes(1)
    // Unrelated cached entries were also invalidated by registry mutation
    const eAfterReg = registry.render(extInput, ctx)
    expect(eAfterReg).not.toBe(e1)
    expect(prefixFirst.fn).toHaveBeenCalledTimes(2)

    // registerPrefix() invalidates cache
    registry.registerPrefix("ext__", prefixSecond.fn)
    const e2 = registry.render(extInput, ctx)
    expect(e2).not.toBe(eAfterReg)
    expect(e2.displayName).toBe("PrefixSecond")
    expect(prefixSecond.fn).toHaveBeenCalledTimes(1)

    // setFallback() invalidates cache (including unrelated cached entries like alphaInput)
    registry.setFallback(fallbackSecond.fn)
    const u2 = registry.render(unknownInput, ctx)
    expect(u2).not.toBe(u1)
    expect(u2.displayName).toBe("FallbackSecond")
    expect(fallbackSecond.fn).toHaveBeenCalledTimes(1)

    // Re-warm alphaInput, confirm cache hit, then verify clearCache() invalidates without altering renderers
    const a3 = registry.render(alphaInput, ctx)
    expect(a3).not.toBe(a2)
    expect(second.fn).toHaveBeenCalledTimes(2)
    expect(registry.render(alphaInput, ctx)).toBe(a3)
    expect(second.fn).toHaveBeenCalledTimes(2)

    registry.clearCache()
    const a4 = registry.render(alphaInput, ctx)
    expect(a4).not.toBe(a3)
    expect(a4.displayName).toBe("Second")
    expect(second.fn).toHaveBeenCalledTimes(3)
  })

  it("bounds per-input cache growth at MAX_CACHED_KEYS_PER_INPUT (8) using FIFO eviction", () => {
    expect(MAX_CACHED_KEYS_PER_INPUT).toBe(8)

    const { fn } = makeSpyRenderer("Fifo")
    const registry = new ToolRendererRegistry().register("custom_tool", fn)
    const input = makeInput()

    // Populate exactly 8 distinct context keys (widths 80..87)
    const plans = new Map<number, ToolRenderPlan>()
    for (let w = 80; w < 80 + MAX_CACHED_KEYS_PER_INPUT; w += 1) {
      plans.set(w, registry.render(input, makeCtx({ maxWidth: w })))
    }
    expect(fn).toHaveBeenCalledTimes(8)

    // All 8 keys hit cache without any extra renderer invocations
    for (let w = 80; w < 80 + MAX_CACHED_KEYS_PER_INPUT; w += 1) {
      expect(registry.render(input, makeCtx({ maxWidth: w }))).toBe(plans.get(w))
    }
    expect(fn).toHaveBeenCalledTimes(8)

    // Inserting a 9th key (width 88) evicts the oldest key (width 80) via FIFO
    const plan88 = registry.render(input, makeCtx({ maxWidth: 88 }))
    expect(fn).toHaveBeenCalledTimes(9)

    // Keys 81..88 remain cached
    for (let w = 81; w <= 87; w += 1) {
      expect(registry.render(input, makeCtx({ maxWidth: w }))).toBe(plans.get(w))
    }
    expect(registry.render(input, makeCtx({ maxWidth: 88 }))).toBe(plan88)
    expect(fn).toHaveBeenCalledTimes(9)

    // Re-rendering evicted width 80 misses cache, re-invokes renderer, and evicts width 81
    const plan80Rebuilt = registry.render(input, makeCtx({ maxWidth: 80 }))
    expect(plan80Rebuilt).not.toBe(plans.get(80))
    expect(fn).toHaveBeenCalledTimes(10)

    // Width 81 was now evicted (FIFO), while 82..88 and new 80 remain cached
    for (let w = 82; w <= 87; w += 1) {
      expect(registry.render(input, makeCtx({ maxWidth: w }))).toBe(plans.get(w))
    }
    expect(registry.render(input, makeCtx({ maxWidth: 88 }))).toBe(plan88)
    expect(registry.render(input, makeCtx({ maxWidth: 80 }))).toBe(plan80Rebuilt)
    expect(fn).toHaveBeenCalledTimes(10)

    const plan81Rebuilt = registry.render(input, makeCtx({ maxWidth: 81 }))
    expect(plan81Rebuilt).not.toBe(plans.get(81))
    expect(fn).toHaveBeenCalledTimes(11)
  })

  it("memoizes built-in default registry renderers cleanly via renderToolCall()", () => {
    const registry = createDefaultToolRendererRegistry()
    const readInput: ToolRenderInput = {
      id: "read-settled-1",
      name: "read",
      state: "success",
      durationMs: 18,
      args: { filePath: "src/tui/renderers/registry.ts" },
      readInfo: { linesRead: 40 },
      fullOutput: "export const x = 1\n"
    }

    const planA = renderToolCall(readInput, makeCtx({ blinkOn: true }), registry)
    const planB = renderToolCall(readInput, makeCtx({ blinkOn: false }), registry)
    expect(planB).toBe(planA)

    const planWider = renderToolCall(readInput, makeCtx({ maxWidth: 140 }), registry)
    expect(planWider).not.toBe(planA)

    const planExpanded = renderToolCall(
      readInput,
      makeCtx({ expansionMode: "expanded", verbose: true }),
      registry
    )
    expect(planExpanded).not.toBe(planA)
  })
})
