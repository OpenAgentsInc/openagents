import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Stream from "effect/Stream"
import { describe, expect, it } from "vitest"
import {
  DEFAULT_SESSION_TITLE,
  EventFeed,
  SessionHost,
  deriveFallbackSessionTitle,
  isPlaceholderSessionTitle,
  makeEventFeedLayer,
  makeSessionHostLayer,
  sanitizeGeneratedSessionTitle,
  type PsionicSessionDriver
} from "../src/server/index.ts"

function wordCount(s: string): number {
  return s
    .trim()
    .split(/\s+/)
    .filter((w) => w.length > 0).length
}

describe("sessionTitle helpers (<5-word conversation titles)", () => {
  it("detects placeholder titles and preserves real titles", () => {
    expect(isPlaceholderSessionTitle(undefined)).toBe(true)
    expect(isPlaceholderSessionTitle("")).toBe(true)
    expect(isPlaceholderSessionTitle("Psionic Code Desktop")).toBe(true)
    expect(isPlaceholderSessionTitle("psionic code session")).toBe(true)
    expect(isPlaceholderSessionTitle("New session")).toBe(true)
    expect(isPlaceholderSessionTitle("Fix sidebar titles")).toBe(false)
    expect(isPlaceholderSessionTitle("Wire Probe")).toBe(false)
  })

  it("sanitizes LLM titles into strictly fewer than 5 words", () => {
    expect(
      sanitizeGeneratedSessionTitle("<think>considering prompt</think>\nTitle: \"Fix Metal Sidebar Titles!\"")
    ).toBe("Fix Metal Sidebar Titles")
    const clamped = sanitizeGeneratedSessionTitle(
      "Refactor the entire authentication middleware and session routing pipeline today"
    )
    expect(clamped).toBe("Refactor the entire authentication")
    expect(wordCount(clamped!)).toBeLessThan(5)
    expect(sanitizeGeneratedSessionTitle("Psionic Code Desktop")).toBeNull()
    expect(sanitizeGeneratedSessionTitle("I am Qwen, a helpful assistant.")).toBeNull()
    expect(sanitizeGeneratedSessionTitle("Happy to help! Could you share more?")).toBeNull()
    expect(sanitizeGeneratedSessionTitle("   ")).toBeNull()
  })

  it("derives deterministic <5-word fallback titles from prompts", () => {
    const t1 = deriveFallbackSessionTitle("Hey, can you please fix the Metal shader border radius?")
    expect(t1).toBe("Fix the Metal shader")
    expect(wordCount(t1)).toBeLessThan(5)

    const t2 = deriveFallbackSessionTitle("Summarize the open issues in this repo")
    expect(t2).toBe("Summarize the open issues")
    expect(wordCount(t2)).toBeLessThan(5)

    expect(deriveFallbackSessionTitle("   ")).toBe(DEFAULT_SESSION_TITLE)
  })
})

describe("SessionHost auto-title lifecycle & boot backfill", () => {
  it("generates a <5-word title on turn 1, emits session.updated, and skips turn 2", async () => {
    const generatedCalls: Array<string> = []
    let setTitleCalls: Array<string> = []

    const driver: PsionicSessionDriver = {
      createSession: (ctx) =>
        Effect.sync(() => {
          let currentTitle = ctx.request.title?.trim() || DEFAULT_SESSION_TITLE
          return {
            getTitle: () => currentTitle,
            setTitle: (next) => {
              currentTitle = next
              setTitleCalls.push(next)
            },
            getModel: () => "psionic/zeratul",
            getProvider: () => "psionic-local",
            getBaseUrl: () => "http://127.0.0.1:8093/v1",
            getPermissionMode: () => "bypassPermissions",
            runTurn: () => Effect.succeed({})
          }
        }),
      generateSessionTitle: (ctx) =>
        Effect.sync(() => {
          generatedCalls.push(ctx.prompt)
          return "\"Debug Sidebar Title Syncing Now Please.\""
        })
    }

    const feedLayer = makeEventFeedLayer()
    const hostLayer = makeSessionHostLayer({ driver, stateDbPath: ":memory:" }).pipe(
      Layer.provideMerge(feedLayer)
    )

    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const host = yield* SessionHost
          const feed = yield* EventFeed
          const updatedTitles: Array<string> = []
          const sub = yield* feed.subscribe(["session.updated"])
          yield* Stream.runForEach(sub.events, (ev) =>
            Effect.sync(() => {
              const t = (ev.data as Record<string, unknown>)?.["title"]
              if (typeof t === "string") updatedTitles.push(t)
            })
          ).pipe(Effect.ignore, Effect.forkScoped)

          const created = yield* host.createSession({ title: "Psionic Code Desktop" })
          expect(created.title).toBe(DEFAULT_SESSION_TITLE)

          // Start turn 1 (wait for turn completion + allow background auto-title fiber to settle)
          yield* host.promptSession(created.id, {
            prompt: "Why are all sidebar titles saying Psionic Code Desktop?",
            wait: true
          })
          yield* Effect.sleep("50 millis")

          const afterTurn1 = yield* host.getSession(created.id)

          // Turn 2 must NOT re-trigger auto-title
          yield* host.promptSession(created.id, {
            prompt: "Also add unit tests for it",
            wait: true
          })
          yield* Effect.sleep("30 millis")
          const afterTurn2 = yield* host.getSession(created.id)

          // Custom title session must NOT be overwritten
          const custom = yield* host.createSession({ title: "Wire Probe" })
          yield* host.promptSession(custom.id, { prompt: "Ping daemon", wait: true })
          yield* Effect.sleep("30 millis")
          const customAfter = yield* host.getSession(custom.id)

          return { afterTurn1, afterTurn2, updatedTitles, customAfter }
        })
      ).pipe(Effect.provide(hostLayer))
    )

    expect(generatedCalls).toEqual(["Why are all sidebar titles saying Psionic Code Desktop?"])
    expect(result.afterTurn1.title).toBe("Debug Sidebar Title Syncing")
    expect(wordCount(result.afterTurn1.title)).toBeLessThan(5)
    expect(result.afterTurn2.title).toBe("Debug Sidebar Title Syncing")
    expect(result.updatedTitles).toContain("Debug Sidebar Title Syncing")
    expect(setTitleCalls).toContain("Debug Sidebar Title Syncing")
    expect(result.customAfter.title).toBe("Wire Probe")
  })

  it("backfills persisted placeholder-titled sessions from their first turn prompt on daemon boot", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-auto-title-boot-"))
    const dbPath = path.join(tmpDir, "state.sqlite")
    try {
      const baseDriver: PsionicSessionDriver = {
        createSession: () =>
          Effect.sync(() => ({
            getTitle: () => "Psionic Code Desktop",
            getModel: () => "psionic/zeratul",
            getProvider: () => "psionic-local",
            getBaseUrl: () => "http://127.0.0.1:8093/v1",
            getPermissionMode: () => "bypassPermissions",
            runTurn: () => Effect.succeed({})
          }))
      }

      // 1. Seed a SQLite session that still has a legacy placeholder title + turn_start event
      const seedLayer = makeSessionHostLayer({ driver: baseDriver, stateDbPath: dbPath }).pipe(
        Layer.provideMerge(makeEventFeedLayer())
      )
      const sid = await Effect.runPromise(
        Effect.gen(function* () {
          const host = yield* SessionHost
          const s = yield* host.createSession({ title: "Legacy Manual" })
          yield* host.promptSession(s.id, {
            prompt: "Optimize Metal shader SDF antialiasing",
            wait: true
          })
          // Force legacy placeholder title into SQLite to simulate pre-fix sessions
          yield* host.configureSession(s.id, { title: "Psionic Code Desktop" })
          return s.id
        }).pipe(Effect.provide(seedLayer))
      )

      // 2. Restart SessionHost against the same SQLite DB with a title-generating driver
      const bootDriver: PsionicSessionDriver = {
        ...baseDriver,
        generateSessionTitle: () => Effect.succeed("Metal SDF Antialiasing")
      }
      const rebootLayer = makeSessionHostLayer({ driver: bootDriver, stateDbPath: dbPath }).pipe(
        Layer.provideMerge(makeEventFeedLayer())
      )
      const backfilled = await Effect.runPromise(
        Effect.gen(function* () {
          const host = yield* SessionHost
          yield* Effect.sleep("50 millis")
          return yield* host.getSession(sid)
        }).pipe(Effect.provide(rebootLayer))
      )

      expect(backfilled.title).toBe("Metal SDF Antialiasing")
      expect(wordCount(backfilled.title)).toBeLessThan(5)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
