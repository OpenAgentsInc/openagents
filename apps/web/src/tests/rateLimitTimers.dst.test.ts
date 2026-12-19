/**
 * Vitest DST suite (`vitest.tear.config.ts`, `tearVitestPlugin({ failOnLeakedTimers: true })`)
 * for `apps/web` `createMemoryRateLimiter` window expiry under Tear's virtual clock (#14844).
 */
import { dst } from "@anomaly/tear/vitest"
import { describe, expect, it } from "vitest"
import { createMemoryRateLimiter, type RateLimitPolicy } from "../server/RateLimitService.ts"

const POLICY: RateLimitPolicy = {
  name: "dst-window",
  limit: 2,
  windowSeconds: 30
}

describe("Web RateLimitService window expiry under Tear DST", () => {
  it("enforces quota within a 30s window and resets cleanly after virtual time elapses", async () => {
    const limiter = createMemoryRateLimiter()

    const r1 = limiter.consume("client_1", POLICY)
    const r2 = limiter.consume("client_1", POLICY)
    const r3 = limiter.consume("client_1", POLICY)
    expect(r1.allowed).toBe(true)
    expect(r2.allowed).toBe(true)
    expect(r3.allowed).toBe(false)
    expect(r3.remaining).toBe(0)

    // Advance virtual clock by 31 seconds instantaneously via Tear DST
    await dst.advanceMs(31_000)

    const r4 = limiter.consume("client_1", POLICY)
    expect(r4.allowed).toBe(true)
    expect(r4.remaining).toBe(1)
    expect(dst.pendingTimerCount()).toBe(0)
  })
})
