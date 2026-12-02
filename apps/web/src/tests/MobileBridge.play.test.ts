// @vitest-environment happy-dom
import { Router } from "effect/ui"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Stream } from "effect"
import { TestClock } from "effect/testing"
import { afterEach } from "vitest"
import { App } from "../client/App.ts"
import { SessionCommandsNoop } from "../client/commands/SessionCommands.ts"
import { SessionStream } from "../client/queries/SessionStream.ts"
import { WorkspaceQueriesSsr } from "../client/queries/WorkspaceQueries.ts"
import {
  installMobileFetchBridge,
  isMobileHost,
  setMobileBridgeTestAdapter,
  type MobileBridgeEvent
} from "../client/services/MobileBridge.ts"
import {
  signNativeAccessToken,
  signNativeRefreshToken,
  signPendingMagicEmail,
  verifyPendingMagicEmail,
  verifyRefreshToken,
  verifySessionToken
} from "../server/Auth.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import type { SessionSnapshot } from "@openagentsinc/shared/wire.ts"

const makeEmptySnapshot = (sessionId: string): SessionSnapshot => ({
  sessionId,
  seq: 1,
  status: "ready",
  activeTurn: 0,
  title: "",
  cwd: "/workspace",
  model: "google/gemini-4-neon",
  messages: [],
  pendingPermit: null,
  todos: [],
  stats: null,
  lastError: null,
  workerPid: null
})

describe("MobileBridge & iOS @effect/ui host", () => {
  let uninstallFetch: (() => void) | null = null

  afterEach(() => {
    uninstallFetch?.()
    uninstallFetch = null
    setMobileBridgeTestAdapter(null)
  })

  it("validates native oa_at_ / oa_rt_ tokens and signed pending magic emails", () => {
    const secret = "test-secret-0123456789abcdef"
    const principal = {
      accountId: "wos_user_123",
      kind: "person" as const,
      label: "Ada Lovelace",
      workosUserId: "user_123",
      email: "ada@openagents.com"
    }
    const nowMs = 1_795_875_000_000

    const access = signNativeAccessToken(principal, secret, { nowMs })
    const refresh = signNativeRefreshToken(principal, secret, { nowMs })
    expect(access.startsWith("oa_at_")).toBe(true)
    expect(refresh.startsWith("oa_rt_")).toBe(true)

    const verifiedAccess = verifySessionToken(access, secret, nowMs + 10_000)
    expect(verifiedAccess?.accountId).toBe("wos_user_123")
    expect(verifiedAccess?.email).toBe("ada@openagents.com")

    const verifiedRefresh = verifyRefreshToken(refresh, secret, nowMs + 10_000)
    expect(verifiedRefresh?.accountId).toBe("wos_user_123")
    expect(verifiedRefresh?.authMethod).toBe("bearer")

    const pending = signPendingMagicEmail("ADA@OpenAgents.com", secret, nowMs)
    expect(verifyPendingMagicEmail(pending, secret, nowMs + 5_000)).toBe("ada@openagents.com")
    expect(verifyPendingMagicEmail(pending, "wrong-secret", nowMs + 5_000)).toBeNull()
    expect(verifyPendingMagicEmail(pending, secret, nowMs + 700_000)).toBeNull()
  })

  it("bridges relative /api REST and SSE fetch calls through MobileBridge", async () => {
    const listeners = new Set<(ev: MobileBridgeEvent) => void>()
    const rpcLog: Array<{ readonly method: string; readonly params: unknown }> = []

    setMobileBridgeTestAdapter({
      initMeta: { os: "ios", appVersion: "1.0.0", buildNumber: "1439" },
      invoke: async (method, params) => {
        rpcLog.push({ method, params })
        const rec = (params ?? {}) as Record<string, unknown>
        if (method === "http.request") {
          return {
            status: 200,
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ ok: true, path: rec["path"], method: rec["method"] })
          }
        }
        if (method === "http.sseOpen") {
          const streamId = String(rec["streamId"] ?? "")
          queueMicrotask(() => {
            for (const l of listeners) {
              l({
                topic: "http.sseChunk",
                seq: 1,
                payload: { streamId, chunk: "data: {\"hello\":\"ios\"}\n\n" }
              })
              l({
                topic: "http.sseEnd",
                seq: 2,
                payload: { streamId }
              })
            }
          })
          return { status: 200 }
        }
        if (method === "http.sseClose") {
          return { ok: true }
        }
        return { ok: true }
      },
      subscribe: (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      }
    })

    expect(isMobileHost()).toBe(true)
    uninstallFetch = installMobileFetchBridge()

    const restRes = await fetch("/api/v1/conversations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "iOS Chat" })
    })
    expect(restRes.status).toBe(200)
    const restJson = (await restRes.json()) as { ok: boolean; path: string; method: string }
    expect(restJson).toEqual({ ok: true, path: "/api/v1/conversations", method: "POST" })

    const sseRes = await fetch("/api/sessions/conv-1/stream", {
      headers: { accept: "text/event-stream" }
    })
    expect(sseRes.status).toBe(200)
    const sseText = await sseRes.text()
    expect(sseText).toContain("\"hello\":\"ios\"")
    expect(rpcLog.some((r) => r.method === "http.sseOpen")).toBe(true)
  })

  it.effect("renders Chat workspace directly on Home under iOS MobileBridge and handles openConversation events", () =>
    Effect.gen(function*() {
      const listeners = new Set<(ev: MobileBridgeEvent) => void>()
      setMobileBridgeTestAdapter({
        initMeta: { os: "ios", appVersion: "1.0.0", buildNumber: "1439" },
        invoke: async () => ({ ok: true }),
        subscribe: (listener) => {
          listeners.add(listener)
          return () => listeners.delete(listener)
        }
      })

      const testLayer = Layer.mergeAll(
        Router.memory({ routes: AppRoute, url: "/" }),
        TestHost.layer(),
        SessionStream.toLayer(({ sessionId }) => Stream.succeed(makeEmptySnapshot(sessionId))),
        WorkspaceQueriesSsr,
        SessionCommandsNoop
      )

      yield* Effect.gen(function*() {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
        yield* TestClock.adjust("50 millis")

        // On iOS mobile host, Home goes directly into the chat workspace (not the marketing countdown).
        yield* play.expect(Locator.testId("composer-input")).toExist()

        // Pushing a native deep-link event switches directly to the target conversation.
        for (const l of listeners) {
          l({
            topic: "mobile.openConversation",
            seq: 1,
            payload: { id: "conv-ios-deep-link" }
          })
        }
        yield* TestClock.adjust("50 millis")

        yield* play.expect(Locator.testId("workspace-header-title")).toExist()
      }).pipe(Effect.provide(testLayer))
    })
  )
})
