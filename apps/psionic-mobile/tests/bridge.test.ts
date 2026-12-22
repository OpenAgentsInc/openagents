import { describe, expect, it } from "vitest"
import { pingCoaxNative, readMobileInitSnapshot } from "../src/bridge.ts"

describe("psionic-mobile bridge fallback", () => {
  it("provides a deterministic init snapshot and increments ping sequence", async () => {
    const snap = readMobileInitSnapshot()
    expect(snap.schema).toBe("oa.psionic.mobile.v1")
    expect(snap.initialSeq).toBe(1)

    const ack = await pingCoaxNative(snap.initialSeq)
    expect(ack.seq).toBe(2)
    expect(ack.source).toBe("ts-dev-fallback")
  })
})
