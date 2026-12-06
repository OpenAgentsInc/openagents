import { describe, expect, it } from "vitest"
import { QSlotRegistry } from "./SlotRegistry.ts"

describe("QSlotRegistry (@effect/ui SlotMap)", () => {
  it("composes single, list, keyed, and chain slots with reversible disposers", () => {
    const slots = new QSlotRegistry()
    const changed: Array<string> = []
    const unsub = slots.subscribe((id) => changed.push(id))

    const disposeBanner1 = slots.registerSingle("q.banner.low", { id: "b1", text: "low" }, 1)
    const disposeBanner2 = slots.registerSingle("q.banner.high", { id: "b2", text: "high" }, 10)
    expect(slots.resolveSingle()?.id).toBe("b2")
    disposeBanner2()
    expect(slots.resolveSingle()?.id).toBe("b1")
    disposeBanner1()
    expect(slots.resolveSingle()).toBeNull()

    const disposeActionA = slots.registerList("conversation.header.actions", "q.plugin.a", {
      id: "act-2",
      label: "Second",
      order: 20,
      onSelect: () => undefined
    })
    slots.registerList("conversation.header.actions", "q.plugin.b", {
      id: "act-1",
      label: "First",
      order: 10,
      onSelect: () => undefined
    })
    expect(slots.resolveList("conversation.header.actions").map((x) => x.id)).toEqual([
      "act-1",
      "act-2"
    ])
    disposeActionA()
    expect(slots.resolveList("conversation.header.actions").map((x) => x.id)).toEqual(["act-1"])

    const disposeRenderer = slots.registerKeyedToolRenderer("q.exec.class-e-router", {
      toolName: "exec_call",
      render: (props, ctx) => `${ctx.sessionId}:${String(props["module"] ?? "")}`
    })
    const renderer = slots.resolveKeyedToolRenderer("exec_call")
    expect(renderer?.render({ module: "oa-exec-diff-verify" }, { sessionId: "ses_1" })).toBe(
      "ses_1:oa-exec-diff-verify"
    )
    disposeRenderer()
    expect(slots.resolveKeyedToolRenderer("exec_call")).toBeNull()

    slots.registerHudChain("q.exec.class-e-router", (cur) => ({
      ...cur,
      classEReceiptsVerified: (cur.classEReceiptsVerified ?? 0) + 3
    }), 1)
    slots.registerHudChain("q.guard.taint-and-ssrf", (cur) => ({
      ...cur,
      taintState: "tainted"
    }), 2)

    const hud = slots.resolveHudChain({
      activeModel: "Agent Q",
      costLabel: "$0.00"
    })
    expect(hud).toEqual({
      activeModel: "Agent Q",
      costLabel: "$0.00",
      classEReceiptsVerified: 3,
      taintState: "tainted"
    })

    expect(slots.unregisterAllForPlugin("q.guard.taint-and-ssrf")).toBe(1)
    expect(
      slots.resolveHudChain({ activeModel: "Agent Q", costLabel: "$0.00" }).taintState
    ).toBeUndefined()
    expect(changed.length).toBeGreaterThan(4)
    unsub()
  })
})
