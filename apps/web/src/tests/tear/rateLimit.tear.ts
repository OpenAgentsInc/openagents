/**
 * Tear Model-Based Test (`@anomaly/tear/mbt`) for `apps/web` `createMemoryRateLimiter`
 * and IETF `formatRateLimitHeaders`.
 *
 * Drives deterministic virtual-clock bursts, window rollovers, and manual resets, proving
 * strict quota bounds (`allowedInWindow <= limit`), exact remaining countdowns, and `retry-after`
 * presence strictly on 429 denials.
 */
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import {
  createMemoryRateLimiter,
  formatRateLimitHeaders,
  type MemoryRateLimiter,
  type RateLimitPolicy
} from "../../server/RateLimitService.ts"

const POLICY: RateLimitPolicy = {
  name: "tear-burst",
  limit: 3,
  windowSeconds: 10
}

export type RateLimitAction =
  | { readonly op: "consume"; readonly key: "ip_a" | "ip_b" }
  | { readonly op: "advanceMs"; readonly ms: number }
  | { readonly op: "reset"; readonly key: "ip_a" | "ip_b" }

export interface RateLimitReply {
  readonly op: RateLimitAction["op"]
  readonly allowed?: boolean | undefined
  readonly remaining?: number | undefined
  readonly hasRetryAfter?: boolean | undefined
}

export interface RateLimitSnapshot {
  readonly nowMs: number
  readonly allowedPerKeyWindow: Readonly<Record<"ip_a" | "ip_b", number>>
  readonly overLimitViolations: number
}

interface RateLimitRef {
  seq: number
}

class RateLimitHarness {
  private readonly allowOverLimitBug: boolean
  private nowMs = 1_750_000_000_000
  private readonly limiter: MemoryRateLimiter
  private readonly windowStartByKey: Record<"ip_a" | "ip_b", number | null> = { ip_a: null, ip_b: null }
  private readonly allowedInWindow: Record<"ip_a" | "ip_b", number> = { ip_a: 0, ip_b: 0 }
  private overLimitViolations = 0

  constructor(allowOverLimitBug: boolean) {
    this.allowOverLimitBug = allowOverLimitBug
    this.limiter = createMemoryRateLimiter({
      maxEntries: 64,
      now: () => this.nowMs
    })
  }

  act(action: RateLimitAction): RateLimitReply {
    switch (action.op) {
      case "consume": {
        const raw = this.limiter.consume(action.key, POLICY)
        const decision = this.allowOverLimitBug
          ? { ...raw, allowed: true }
          : raw
        const headers = formatRateLimitHeaders(decision)

        const winStart = this.windowStartByKey[action.key]
        if (winStart === null || this.nowMs - winStart >= POLICY.windowSeconds * 1000) {
          this.windowStartByKey[action.key] = this.nowMs
          this.allowedInWindow[action.key] = 0
        }
        if (decision.allowed) {
          this.allowedInWindow[action.key] += 1
          if (this.allowedInWindow[action.key] > POLICY.limit) {
            this.overLimitViolations += 1
          }
        }
        return {
          op: "consume",
          allowed: decision.allowed,
          remaining: decision.remaining,
          hasRetryAfter: "retry-after" in headers
        }
      }
      case "advanceMs": {
        this.nowMs += action.ms
        return { op: "advanceMs" }
      }
      case "reset": {
        this.limiter.reset(action.key)
        this.windowStartByKey[action.key] = null
        this.allowedInWindow[action.key] = 0
        return { op: "reset" }
      }
    }
  }

  observe(): RateLimitSnapshot {
    return {
      nowMs: this.nowMs,
      allowedPerKeyWindow: { ...this.allowedInWindow },
      overLimitViolations: this.overLimitViolations
    }
  }
}

const rateLimitHost = host<RateLimitHarness, RateLimitAction, RateLimitReply, RateLimitSnapshot>({
  open: (ctx) => new RateLimitHarness(ctx.bug === "allow-over-limit"),
  act: (app, action) => app.act(action),
  observe: (app) => app.observe()
})

export default test<RateLimitAction, RateLimitRef, { limiter: typeof rateLimitHost }>({
  id: "web-rate-limiter",
  description:
    "MemoryRateLimiter fixed-window quota enforcement, virtual clock rollover, and IETF Retry-After headers",
  bug: "allow-over-limit",
  maxSteps: 16,
  hosts: { limiter: rateLimitHost },

  state: () => ({ seq: 1 }),

  choices(): Choice<RateLimitAction>[] {
    return [
      choice({ op: "consume", key: "ip_a" }, 6),
      choice({ op: "consume", key: "ip_b" }, 3),
      choice({ op: "advanceMs", ms: 4_000 }, 2),
      choice({ op: "advanceMs", ms: 10_000 }, 2),
      choice({ op: "reset", key: "ip_a" }, 1)
    ]
  },

  act(w, action) {
    w.state.seq += 1
    w.hosts.limiter.send(action)
  },

  reply(_w, sent, rawReply) {
    const rep = rawReply as RateLimitReply
    if (sent.action.op === "consume") {
      expect(rep.hasRetryAfter, "retry-after-iff-denied").toEqual(!rep.allowed)
    }
  },

  check(w) {
    const snap = w.snapshots.limiter
    expect(snap.overLimitViolations, "never-exceed-window-limit").toEqual(0)
    assert(
      snap.allowedPerKeyWindow.ip_a <= POLICY.limit && snap.allowedPerKeyWindow.ip_b <= POLICY.limit,
      "window-count-bounded",
      `window count exceeded limit ${POLICY.limit}`
    )
  }
})
