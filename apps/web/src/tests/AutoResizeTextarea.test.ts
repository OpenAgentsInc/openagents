// @vitest-environment happy-dom
import { Effect, Fiber, Stream } from "effect"
import { afterEach, describe, expect, it } from "vitest"
import {
  AttachAutoResizeTextarea,
  autosizeValueSignature,
  syncTextareaHeight
} from "@openagentsinc/ui/autoResizeTextarea.ts"

const mockTextareaMetrics = (
  el: HTMLTextAreaElement,
  metrics: {
    readonly clientWidth: number
    readonly scrollHeight: number
    readonly style: Partial<CSSStyleDeclaration>
  }
) => {
  Object.defineProperty(el, "clientWidth", {
    configurable: true,
    get: () => metrics.clientWidth
  })
  Object.defineProperty(el, "scrollHeight", {
    configurable: true,
    get: () => metrics.scrollHeight
  })
  const origGetComputedStyle = window.getComputedStyle
  window.getComputedStyle = ((target: Element) => {
    if (target === el) {
      return {
        boxSizing: "border-box",
        borderTopWidth: "0px",
        borderBottomWidth: "0px",
        paddingTop: "12px",
        paddingBottom: "6px",
        lineHeight: "23.2px",
        fontSize: "16px",
        minHeight: "44px",
        maxHeight: "224px",
        ...metrics.style
      } as CSSStyleDeclaration
    }
    return origGetComputedStyle(target)
  }) as typeof window.getComputedStyle
  return () => {
    window.getComputedStyle = origGetComputedStyle
  }
}

describe("autoResizeTextarea", () => {
  const cleanups: Array<() => void> = []

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()?.()
    }
    document.body.innerHTML = ""
  })

  it("produces distinct deterministic signatures for value changes", () => {
    expect(autosizeValueSignature("")).toBe(autosizeValueSignature(""))
    expect(autosizeValueSignature("hello")).not.toBe(autosizeValueSignature(""))
    // Same length, different characters (different soft-wrap widths)
    expect(autosizeValueSignature("iiii")).not.toBe(autosizeValueSignature("wwww"))
    expect(autosizeValueSignature("a\nb")).not.toBe(autosizeValueSignature("a b"))
  })

  it("expands vertically for soft-wrapped text without newlines and shrinks on clear", () => {
    const el = document.createElement("textarea")
    el.setAttribute("data-autosize-min-rows", "2")
    el.setAttribute("data-autosize-max-rows", "8")
    document.body.appendChild(el)

    let currentScrollHeight = 110 // ~4 soft-wrapped lines on narrow mobile viewport
    const restore = mockTextareaMetrics(el, {
      clientWidth: 320,
      get scrollHeight() {
        return currentScrollHeight
      },
      style: {
        minHeight: "44px",
        maxHeight: "224px",
        lineHeight: "23.2px",
        paddingTop: "12px",
        paddingBottom: "6px"
      }
    })
    cleanups.push(restore)

    el.value = "A single long paragraph typed on mobile without pressing enter that wraps across four lines"
    syncTextareaHeight(el)
    expect(el.style.height).toBe("110px")
    expect(el.style.overflowY).toBe("hidden")

    // Programmatic clear (e.g. after submit) shrinks back to 2-row floor (2 * 23.2 + 18 = 64.4 -> 65px)
    el.value = ""
    currentScrollHeight = 42
    syncTextareaHeight(el)
    expect(el.style.height).toBe("65px")
    expect(el.style.overflowY).toBe("hidden")
  })

  it("caps at max-height, enables overflow-y auto, and preserves scrollTop", () => {
    const el = document.createElement("textarea")
    document.body.appendChild(el)

    const restore = mockTextareaMetrics(el, {
      clientWidth: 360,
      scrollHeight: 420,
      style: {
        minHeight: "44px",
        maxHeight: "224px"
      }
    })
    cleanups.push(restore)

    el.scrollTop = 96
    syncTextareaHeight(el)
    expect(el.style.height).toBe("224px")
    expect(el.style.overflowY).toBe("auto")
    expect(el.scrollTop).toBe(96)
  })

  it("falls back to data-autosize-max-rows when CSS max-height is none", () => {
    const el = document.createElement("textarea")
    el.setAttribute("data-autosize-min-rows", "1")
    el.setAttribute("data-autosize-max-rows", "8")
    document.body.appendChild(el)

    const restore = mockTextareaMetrics(el, {
      clientWidth: 320,
      scrollHeight: 350,
      style: {
        minHeight: "24px",
        maxHeight: "none",
        lineHeight: "24px",
        paddingTop: "6px",
        paddingBottom: "6px"
      }
    })
    cleanups.push(restore)

    syncTextareaHeight(el)
    // 8 * 24 + 12 = 204px
    expect(el.style.height).toBe("204px")
    expect(el.style.overflowY).toBe("auto")
  })

  it("accounts for vertical borders under border-box sizing", () => {
    const el = document.createElement("textarea")
    document.body.appendChild(el)

    const restore = mockTextareaMetrics(el, {
      clientWidth: 320,
      scrollHeight: 90,
      style: {
        boxSizing: "border-box",
        borderTopWidth: "1px",
        borderBottomWidth: "1px",
        minHeight: "40px",
        maxHeight: "200px"
      }
    })
    cleanups.push(restore)

    syncTextareaHeight(el)
    expect(el.style.height).toBe("92px")
    expect(el.style.overflowY).toBe("hidden")
  })

  it("no-ops when hidden or in non-layout environment", () => {
    const el = document.createElement("textarea")
    document.body.appendChild(el)

    const restore = mockTextareaMetrics(el, {
      clientWidth: 0,
      scrollHeight: 0,
      style: {}
    })
    cleanups.push(restore)

    syncTextareaHeight(el)
    expect(el.style.height).toBe("")
  })

  it("AttachAutoResizeTextarea reacts to initial mount, input events, and programmatic signature updates", async () => {
    const el = document.createElement("textarea")
    el.setAttribute("data-autosize-min-rows", "2")
    el.setAttribute("data-autosize-max-rows", "8")
    el.setAttribute("data-autosize-sig", autosizeValueSignature(""))
    document.body.appendChild(el)

    let currentScrollHeight = 44
    const restore = mockTextareaMetrics(el, {
      clientWidth: 320,
      get scrollHeight() {
        return currentScrollHeight
      },
      style: {
        minHeight: "44px",
        maxHeight: "224px",
        lineHeight: "23.2px",
        paddingTop: "12px",
        paddingBottom: "6px"
      }
    })
    cleanups.push(restore)

    const mount = AttachAutoResizeTextarea()
    const fiber = Effect.runFork(
      (mount as unknown as {
        readonly run: (
          node: HTMLTextAreaElement,
          args: Record<string, never>,
          changes: Stream.Stream<Record<string, never>>,
          send: (value: never) => Effect.Effect<void>
        ) => Effect.Effect<void>
      }).run(el, {}, Stream.empty, () => Effect.void)
    )
    cleanups.push(() => {
      void Effect.runPromise(Fiber.interrupt(fiber))
    })

    // Let mount run
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(el.style.height).toBe("65px")

    // User types soft-wrapped prose without pressing Enter
    el.value = "Typing a long sentence on a narrow mobile screen without any explicit newline"
    el.setAttribute("data-autosize-sig", autosizeValueSignature(el.value))
    currentScrollHeight = 136
    el.dispatchEvent(new Event("input", { bubbles: true }))
    expect(el.style.height).toBe("136px")
    expect(el.style.overflowY).toBe("hidden")

    // Programmatic submit clears the value and updates data-autosize-sig (no native input event)
    el.value = ""
    currentScrollHeight = 44
    el.setAttribute("data-autosize-sig", autosizeValueSignature(""))
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(el.style.height).toBe("65px")
    expect(el.style.overflowY).toBe("hidden")

    await Effect.runPromise(Fiber.interrupt(fiber))
  })
})
