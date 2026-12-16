import { describe, expect, it } from "vitest"
import { DARKLIT_PSIONIC_THEME } from "../src/tui/theme.ts"
import {
  DEFAULT_TOAST_DURATION_MS,
  ToastQueueController,
  buildToastStyledText,
  formatToastDisplay,
  type ToastQueueSnapshot
} from "../src/tui/toastQueue.ts"

interface FakeTimer {
  readonly id: number
  readonly runAt: number
  readonly fn: () => void
  cleared: boolean
}

function createFakeClock(startMs: number = 1_000) {
  let nowMs = startMs
  let nextId = 1
  const timers: Array<FakeTimer> = []

  const setTimer = (fn: () => void, ms: number): number => {
    const id = nextId
    nextId += 1
    timers.push({ id, runAt: nowMs + ms, fn, cleared: false })
    return id
  }

  const clearTimer = (handle: unknown): void => {
    const target = timers.find((t) => t.id === handle)
    if (target) target.cleared = true
  }

  const advance = (ms: number): void => {
    const end = nowMs + ms
    while (true) {
      const next = timers
        .filter((t) => !t.cleared && t.runAt <= end)
        .sort((a, b) => a.runAt - b.runAt || a.id - b.id)[0]
      if (!next) break
      nowMs = next.runAt
      next.cleared = true
      next.fn()
    }
    nowMs = end
  }

  const activeCount = (): number => timers.filter((t) => !t.cleared).length

  return {
    now: () => nowMs,
    setTimer,
    clearTimer,
    advance,
    activeCount
  }
}

describe("Wave 1G — ToastQueueController 4-tier priority, key dedupe/fold & auto-dismiss timers", () => {
  it("enforces 4-tier priority ordering, preemption with remaining-duration preservation, and auto-dismiss promotion", () => {
    const clock = createFakeClock()
    const snapshots: Array<ToastQueueSnapshot> = []
    const queue = new ToastQueueController({
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer
    })
    queue.subscribe((s) => snapshots.push(s))

    // 1. Push low-priority info toast (default 5000ms)
    queue.info("Copied path")
    expect(queue.getActive()?.tier).toBe("info")
    expect(queue.getActive()?.priority).toBe("low")
    expect(queue.getActive()?.durationMs).toBe(DEFAULT_TOAST_DURATION_MS.low)

    // Advance 2000ms (3000ms remaining on info toast)
    clock.advance(2_000)

    // 2. Push high-priority warning toast -> preempts info toast immediately!
    queue.warning("Context 85% full", { durationMs: 4_000 })
    expect(queue.getActive()?.tier).toBe("warning")
    expect(queue.getPendingCount()).toBe(1)

    // 3. Push medium-priority success toast -> queued behind warning, ahead of info
    queue.success("Saved settings", { durationMs: 3_000 })
    expect(queue.getActive()?.tier).toBe("warning")
    expect(queue.getQueue().map((t) => t.tier)).toEqual(["warning", "success", "info"])

    // 4. Push immediate-priority error toast -> preempts warning immediately!
    queue.error("MCP server disconnected", { durationMs: 2_000 })
    expect(queue.getActive()?.tier).toBe("error")
    expect(queue.getQueue().map((t) => t.tier)).toEqual(["error", "warning", "success", "info"])

    // Error expires after 2000ms -> warning resumes with full 4000ms
    clock.advance(2_000)
    expect(queue.getActive()?.tier).toBe("warning")

    // Warning expires after 4000ms -> success activates for 3000ms
    clock.advance(4_000)
    expect(queue.getActive()?.tier).toBe("success")

    // Success expires after 3000ms -> info resumes with its preserved 3000ms remaining!
    clock.advance(3_000)
    expect(queue.getActive()?.tier).toBe("info")
    clock.advance(2_999)
    expect(queue.getActive()?.tier).toBe("info")
    clock.advance(1)
    expect(queue.getActive()).toBeUndefined()
    expect(clock.activeCount()).toBe(0)
    expect(snapshots.length).toBeGreaterThan(0)

    queue.dispose()
  })

  it("deduplicates and folds matching keys on both active and pending toasts and refreshes auto-dismiss timers", () => {
    const clock = createFakeClock()
    const queue = new ToastQueueController({
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer
    })

    queue.success("Copied to clipboard", { key: "copy", durationMs: 3_000 })
    clock.advance(2_500)
    expect(queue.getActive()?.count).toBe(1)

    // Pushing same key folds count to 2 and refreshes full 3000ms timer!
    queue.success("Copied to clipboard", { key: "copy", durationMs: 3_000 })
    expect(queue.getActive()?.count).toBe(2)
    expect(queue.getPendingCount()).toBe(0)

    // Old 2500ms expiry does NOT dismiss it; stays active for full refreshed 3000ms
    clock.advance(2_000)
    expect(queue.getActive()?.count).toBe(2)
    expect(formatToastDisplay(queue.getActive()!)).toBe("✓ Copied to clipboard (×2)")

    // Dedupe on pending item + priority upgrade preempts active toast
    queue.info("Background sync", { key: "sync", durationMs: 4_000 })
    expect(queue.getPendingCount()).toBe(1)
    queue.error("Background sync failed", { key: "sync", durationMs: 4_000 })
    expect(queue.getActive()?.key).toBe("sync")
    expect(queue.getActive()?.count).toBe(2)
    expect(queue.getActive()?.tier).toBe("error")

    // Replace dedupeMode resets count back to 1
    queue.error("Background sync fatal", {
      key: "sync",
      dedupeMode: "replace",
      durationMs: 4_000
    })
    expect(queue.getActive()?.count).toBe(1)
    expect(queue.getActive()?.message).toBe("Background sync fatal")

    // StyledText formatting works cleanly across theme tokens
    const styled = buildToastStyledText(queue.getActive()!, DARKLIT_PSIONIC_THEME, 1)
    expect(styled.chunks.map((c) => c.text).join("")).toContain("Background sync fatal")
    expect(styled.chunks.map((c) => c.text).join("")).toContain("+1 more")

    queue.dispose()
    expect(clock.activeCount()).toBe(0)
  })

  it("supports persistent toasts, manual dismiss by id/key, clear(), and leak-free dispose()", () => {
    const clock = createFakeClock()
    const queue = new ToastQueueController({
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer
    })

    const sticky = queue.warning("Untrusted workspace", {
      key: "trust",
      persistent: true,
      actionHint: "/trust"
    })
    expect(sticky.persistent).toBe(true)
    expect(clock.activeCount()).toBe(0)

    clock.advance(60_000)
    expect(queue.getActive()?.id).toBe(sticky.id)
    expect(formatToastDisplay(queue.getActive()!)).toBe("⚠ Untrusted workspace · /trust")

    // Dismiss by key promotes queued toast
    queue.info("Second toast", { key: "second", durationMs: 5_000 })
    expect(queue.dismiss("trust")).toBe(true)
    expect(queue.getActive()?.key).toBe("second")
    expect(clock.activeCount()).toBe(1)

    // dispose() tears down all timers and prevents subsequent pushes from arming timers
    queue.dispose()
    expect(queue.isDisposed()).toBe(true)
    expect(queue.getActive()).toBeUndefined()
    expect(clock.activeCount()).toBe(0)

    queue.info("Ignored after dispose", { durationMs: 5_000 })
    expect(queue.getActive()).toBeUndefined()
    expect(clock.activeCount()).toBe(0)
  })
})
