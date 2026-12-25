import http from "node:http"
import type net from "node:net"
import { Effect } from "effect"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { afterEach, describe, expect, it } from "vitest"
import {
  clearAttachmentBadgeCachesForTest,
  getAttachmentBadgeCacheSnapshotForTest,
  getMobileOutboxQueue,
  MAX_ATTACHMENT_BADGE_CACHE_ENTRIES,
  PsionicMobileApp,
  recordDeliveredAttachmentBadges
} from "../src/App.ts"
import { uint8ToBase64 } from "../src/attachmentHelpers.ts"
import {
  isSessionDeepLinkUri,
  otaCheckAndStage,
  parseSessionDeepLinkUri,
  setBrowserFallbackPickedAttachments
} from "../src/bridge.ts"
import { findMobileScreenPreset } from "../src/screenAtlas.ts"

interface MemoryStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
  clear(): void
}

function createMemoryStorage(initial?: Record<string, string>): MemoryStorage {
  const map = new Map<string, string>(Object.entries(initial ?? {}))
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value)
    },
    removeItem: (key) => {
      map.delete(key)
    },
    clear: () => {
      map.clear()
    }
  }
}

const origWindow = Object.getOwnPropertyDescriptor(globalThis, "window")
const origDocument = Object.getOwnPropertyDescriptor(globalThis, "document")
const origLocalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage")

afterEach(() => {
  setBrowserFallbackPickedAttachments(undefined)
  clearAttachmentBadgeCachesForTest()
  if (origWindow) {
    Object.defineProperty(globalThis, "window", origWindow)
  } else {
    delete (globalThis as Record<string, unknown>)["window"]
  }
  if (origDocument) {
    Object.defineProperty(globalThis, "document", origDocument)
  } else {
    delete (globalThis as Record<string, unknown>)["document"]
  }
  if (origLocalStorage) {
    Object.defineProperty(globalThis, "localStorage", origLocalStorage)
  } else {
    delete (globalThis as Record<string, unknown>)["localStorage"]
  }
})

describe("Stage-3 cross-feature coherence, deep-link routing, single primary button & bounded caches", () => {
  it("parses psioniccode://session deep links and opens the target thread directly without calling hosts.previewPair", async () => {
    expect(isSessionDeepLinkUri("psioniccode://session?hostId=srv_dl_1&sessionId=ses_target_2")).toBe(
      true
    )
    expect(isSessionDeepLinkUri("psioniccode://session?sessionID=ses_only")).toBe(true)
    expect(isSessionDeepLinkUri("psioniccode://pair?c=123&u=http://127.0.0.1:49375")).toBe(false)
    expect(
      parseSessionDeepLinkUri("psioniccode://session?hostId=srv_dl_1&sessionId=ses_target_2")
    ).toEqual({
      uri: "psioniccode://session?hostId=srv_dl_1&sessionId=ses_target_2",
      hostId: "srv_dl_1",
      sessionId: "ses_target_2"
    })

    const openedSessionRequests: Array<string> = []
    const server = http.createServer((req, res) => {
      const urlObj = new URL(req.url ?? "/", "http://127.0.0.1")
      const pathname = urlObj.pathname
      res.setHeader("content-type", "application/json; charset=utf-8")

      if (pathname === "/api/health") {
        res.writeHead(200)
        res.end(JSON.stringify({ ok: true }))
        return
      }
      if (pathname === "/api/session" && req.method === "GET") {
        res.writeHead(200)
        res.end(
          JSON.stringify({
            sessions: [
              {
                id: "ses_target_1",
                title: "First thread",
                status: "idle",
                model: "google/gemini-4-carbon",
                cwd: "/Users/chris/work/openagents",
                updatedAt: "2026-12-23T08:00:00Z",
                turns: 1,
                latestSeq: 1,
                pendingApprovals: []
              },
              {
                id: "ses_target_2",
                title: "Deep-linked thread",
                status: "idle",
                model: "google/gemini-4-carbon",
                cwd: "/Users/chris/work/openagents",
                updatedAt: "2026-12-23T08:05:00Z",
                turns: 2,
                latestSeq: 2,
                pendingApprovals: []
              }
            ]
          })
        )
        return
      }
      if (pathname === "/api/catalog/session") {
        res.writeHead(200)
        res.end(JSON.stringify({ sessions: [] }))
        return
      }
      if (pathname === "/api/session/ses_target_1" || pathname === "/api/session/ses_target_2") {
        const sid = pathname.split("/").pop()!
        openedSessionRequests.push(sid)
        res.writeHead(200)
        res.end(
          JSON.stringify({
            id: sid,
            title: sid === "ses_target_2" ? "Deep-linked thread" : "First thread",
            status: "idle",
            model: "google/gemini-4-carbon",
            reasoningEffort: "medium",
            permissionMode: "bypassPermissions",
            availableModels: ["google/gemini-4-carbon"],
            pendingApprovals: []
          })
        )
        return
      }
      if (pathname.endsWith("/log")) {
        res.setHeader("content-type", "text/event-stream")
        res.writeHead(200)
        res.end(": heartbeat\n\n")
        return
      }
      if (pathname.endsWith("/diff")) {
        res.writeHead(200)
        res.end(JSON.stringify({ diffs: [] }))
        return
      }
      if (pathname.endsWith("/upload")) {
        res.writeHead(200)
        res.end(JSON.stringify({ uploads: [] }))
        return
      }
      res.writeHead(404)
      res.end(JSON.stringify({ message: "Not found" }))
    })

    await new Promise<void>((resolve, reject) => {
      server.once("error", reject)
      server.listen(0, "127.0.0.1", () => resolve())
    })
    const port = (server.address() as net.AddressInfo).port
    const origin = `http://127.0.0.1:${port}`

    const bridgeRpcMethods: Array<string> = []
    const winMock: Record<string, unknown> = {
      innerWidth: 390,
      location: { hash: "", origin: "http://127.0.0.1:5184" },
      __PSIONIC_MOBILE_INIT__: {
        os: "ios",
        delivery: "embedded",
        pendingPairUri: "psioniccode://session?hostId=srv_dl_1&sessionId=ses_target_2"
      },
      webkit: {
        messageHandlers: {
          psionicMobile: {
            postMessage: (msg: { id: string; method: string; params?: Record<string, unknown> }) => {
              bridgeRpcMethods.push(msg.method)
              const recv = winMock["__psionicMobileRecv"] as
                | ((reply: { id: string; ok: boolean; result?: unknown; error?: string }) => void)
                | undefined
              void (async () => {
                if (msg.method === "hosts.list" || msg.method === "hosts.race") {
                  recv?.({
                    id: msg.id,
                    ok: true,
                    result: {
                      hosts: [
                        {
                          hostId: "srv_dl_1",
                          displayName: "Studio Mac",
                          authority: `127.0.0.1:${port}`,
                          platform: "darwin",
                          version: "0.6.0",
                          deviceId: "dev_1",
                          expiresAt: "2027-01-01T00:00:00Z",
                          reachability: "connected",
                          activeRouteKind: "lan",
                          activeUrl: origin,
                          rttMs: 2,
                          candidateUrls: [{ kind: "lan", url: origin }]
                        }
                      ]
                    }
                  })
                  return
                }
                if (msg.method === "transport.request") {
                  const p = msg.params ?? {}
                  const queryObj = p["query"] as Record<string, string> | undefined
                  const qs = queryObj ? `?${new URLSearchParams(queryObj).toString()}` : ""
                  const r = await fetch(`${origin}${String(p["path"] ?? "/")}${qs}`, {
                    method: String(p["method"] ?? "GET"),
                    ...(typeof p["body"] === "string"
                      ? {
                          headers: { "content-type": "application/json" },
                          body: p["body"]
                        }
                      : {})
                  })
                  const text = await r.text()
                  recv?.({ id: msg.id, ok: true, result: { status: r.status, body: text } })
                  return
                }
                if (msg.method === "ota.getStatus") {
                  recv?.({
                    id: msg.id,
                    ok: true,
                    result: {
                      ota: {
                        schema: "oa.psionic.mobile.pmu1.v1",
                        bootSlot: "embedded",
                        embeddedGeneration: 1,
                        activeGeneration: 0,
                        stagedGeneration: 0,
                        stagedStrikes: 0,
                        quarantinedGenerations: [],
                        runtimeFingerprint: "0".repeat(64)
                      }
                    }
                  })
                  return
                }
                if (msg.method === "ota.checkAndStage") {
                  // Simulate unavailable OTA feed in production -> must be caught silently!
                  recv?.({ id: msg.id, ok: false, error: "OTA feed unreachable" })
                  return
                }
                if (msg.method === "share.drainPending") {
                  recv?.({ id: msg.id, ok: true, result: { shares: [] } })
                  return
                }
                if (msg.method === "auth.cloudVault") {
                  recv?.({ id: msg.id, ok: true, result: { ok: true, cloudVault: null } })
                  return
                }
                recv?.({ id: msg.id, ok: true, result: { ok: true, streamId: "sse_1" } })
              })()
            }
          }
        }
      }
    }

    try {
      Object.defineProperty(globalThis, "localStorage", {
        value: createMemoryStorage(),
        configurable: true
      })
      Object.defineProperty(globalThis, "window", {
        value: winMock,
        configurable: true
      })

      await Effect.runPromise(
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(PsionicMobileApp, { initialUiMode: "full" })
          yield* Effect.promise(() => new Promise<void>((r) => setTimeout(r, 70)))

          // Cold-start psioniccode://session opened ses_target_2 directly with ZERO hosts.previewPair calls!
          expect(bridgeRpcMethods).not.toContain("hosts.previewPair")
          expect(bridgeRpcMethods).toContain("ota.getStatus")
          expect(bridgeRpcMethods).toContain("ota.checkAndStage")
          expect(openedSessionRequests).toContain("ses_target_2")
          yield* play.expect(Locator.text("Deep-linked thread")).toExist()
          yield* play.expect(Locator.testId("error-banner")).toBeAbsent()

          // Runtime __psionicMobileOpenSessionUri switches directly to ses_target_1!
          const openSessionFn = winMock["__psionicMobileOpenSessionUri"] as
            | ((payload: { uri: string }) => void)
            | undefined
          expect(typeof openSessionFn).toBe("function")
          openSessionFn?.({ uri: "psioniccode://session?hostId=srv_dl_1&sessionID=ses_target_1" })
          yield* play.expect(Locator.text("First thread")).toExist()
          expect(openedSessionRequests).toContain("ses_target_1")
          expect(bridgeRpcMethods).not.toContain("hosts.previewPair")
        }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
      )
    } finally {
      await new Promise<void>((r) => server.close(() => r()))
    }
  })

  it("delivers catalog /continue prompt+attachments exactly once and restores composer text + server message on 409", async () => {
    let returnConflict409 = true
    const continueBodies: Array<Record<string, unknown>> = []
    const promptBodies: Array<Record<string, unknown>> = []

    const server = http.createServer((req, res) => {
      const urlObj = new URL(req.url ?? "/", "http://127.0.0.1")
      const pathname = urlObj.pathname
      res.setHeader("content-type", "application/json; charset=utf-8")

      if (pathname === "/api/health") {
        res.writeHead(200)
        res.end(JSON.stringify({ ok: true }))
        return
      }
      if (pathname === "/api/session" && req.method === "GET") {
        res.writeHead(200)
        res.end(JSON.stringify({ sessions: [] }))
        return
      }
      if (pathname === "/api/catalog/session" && req.method === "GET") {
        res.writeHead(200)
        res.end(
          JSON.stringify({
            sessions: [
              {
                catalogId: "cat_ext_1",
                harness: "codex",
                title: "External CLI thread",
                cwd: "/Users/chris/work/openagents",
                model: "google/gemini-4-carbon",
                updatedAt: "2026-12-23T08:10:00Z",
                updatedAtMs: 1_766_477_400_000,
                turnCount: 3,
                messageCount: 6
              }
            ]
          })
        )
        return
      }
      if (pathname === "/api/catalog/session/cat_ext_1" && req.method === "GET") {
        res.writeHead(200)
        res.end(
          JSON.stringify({
            catalogId: "cat_ext_1",
            title: "External CLI thread",
            harness: "codex",
            controlMode: "handoff_ready",
            events: [{ kind: "user_message", text: "Fix build" }]
          })
        )
        return
      }
      if (pathname === "/api/catalog/session/cat_ext_1/continue" && req.method === "POST") {
        const chunks: Array<Buffer> = []
        req.on("data", (c: Buffer) => chunks.push(c))
        req.on("end", () => {
          const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as Record<
            string,
            unknown
          >
          continueBodies.push(parsed)
          if (returnConflict409) {
            res.writeHead(409)
            res.end(
              JSON.stringify({
                message: "Session is currently active in terminal; use Fork instead"
              })
            )
            return
          }
          res.writeHead(200)
          res.end(JSON.stringify({ session: { id: "ses_resumed_1" } }))
        })
        return
      }
      if (pathname === "/api/session/ses_resumed_1" && req.method === "GET") {
        res.writeHead(200)
        res.end(
          JSON.stringify({
            id: "ses_resumed_1",
            title: "External CLI thread",
            status: "idle",
            model: "google/gemini-4-carbon",
            reasoningEffort: "medium",
            permissionMode: "bypassPermissions",
            availableModels: ["google/gemini-4-carbon"],
            pendingApprovals: []
          })
        )
        return
      }
      if (pathname === "/api/session/ses_resumed_1/log") {
        res.setHeader("content-type", "text/event-stream")
        res.writeHead(200)
        res.end(": heartbeat\n\n")
        return
      }
      if (pathname === "/api/session/ses_resumed_1/diff") {
        res.writeHead(200)
        res.end(JSON.stringify({ diffs: [] }))
        return
      }
      if (pathname === "/api/session/ses_resumed_1/upload" && req.method === "GET") {
        res.writeHead(200)
        res.end(JSON.stringify({ uploads: [] }))
        return
      }
      if (pathname === "/api/session/ses_resumed_1/upload" && req.method === "POST") {
        res.writeHead(200)
        res.end(
          JSON.stringify({
            ok: true,
            sessionID: "ses_resumed_1",
            attachment: {
              kind: "image",
              sha256: "sha_cat_img_1",
              fileName: "screen.jpg",
              mediaType: "image/jpeg",
              byteLength: 4,
              storedPath: "/tmp/uploads/ses_resumed_1/sha_cat_img_1.jpg",
              image: {
                mediaType: "image/jpeg",
                base64Data: uint8ToBase64(new Uint8Array([1, 2, 3, 4])),
                sourcePath: "/tmp/uploads/ses_resumed_1/sha_cat_img_1.jpg",
                width: 100,
                height: 100
              }
            },
            previewUrl: "/api/session/ses_resumed_1/file?ticket=psf1.cat_img.sig1"
          })
        )
        return
      }
      if (pathname === "/api/session/ses_resumed_1/prompt" && req.method === "POST") {
        const chunks: Array<Buffer> = []
        req.on("data", (c: Buffer) => chunks.push(c))
        req.on("end", () => {
          promptBodies.push(
            JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as Record<string, unknown>
          )
          res.writeHead(200)
          res.end(JSON.stringify({ accepted: true }))
        })
        return
      }
      res.writeHead(404)
      res.end(JSON.stringify({ message: "Not found" }))
    })

    await new Promise<void>((resolve, reject) => {
      server.once("error", reject)
      server.listen(0, "127.0.0.1", () => resolve())
    })
    const port = (server.address() as net.AddressInfo).port
    const origin = `http://127.0.0.1:${port}`

    const mockTextarea = { value: "Inspect this failure screenshot" }
    Object.defineProperty(globalThis, "document", {
      value: {
        getElementById: (id: string) => (id === "pm-composer-input" ? mockTextarea : null),
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        visibilityState: "visible"
      },
      configurable: true
    })

    try {
      Object.defineProperty(globalThis, "localStorage", {
        value: createMemoryStorage({
          oa_mobile_dev_hosts: JSON.stringify([
            {
              hostId: "srv_cat_1",
              displayName: "Studio Mac",
              authority: `127.0.0.1:${port}`,
              platform: "darwin",
              reachability: "connected",
              activeRouteKind: "lan",
              activeUrl: origin,
              rttMs: 2,
              candidateUrls: [{ kind: "lan", url: origin }],
              token: "pss1.cat_tok"
            }
          ])
        }),
        configurable: true
      })
      Object.defineProperty(globalThis, "window", {
        value: {
          innerWidth: 390,
          location: { hash: "", origin: "http://127.0.0.1:5184" }
        },
        configurable: true
      })

      setBrowserFallbackPickedAttachments([
        {
          id: "pick_cat_1",
          fileName: "screen.jpg",
          mediaType: "image/jpeg",
          base64Data: uint8ToBase64(new Uint8Array([1, 2, 3, 4])),
          byteLength: 4,
          width: 100,
          height: 100,
          exifStripped: true
        }
      ])

      await Effect.runPromise(
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(PsionicMobileApp, { initialUiMode: "full" })
          yield* Effect.promise(() => new Promise<void>((r) => setTimeout(r, 45)))

          yield* play.click(Locator.testId("inbox-shelf-header-local_harnesses"))
          yield* play.click(Locator.testId("open-catalog-cat_ext_1"))
          yield* Effect.promise(() => new Promise<void>((r) => setTimeout(r, 40)))

          // Pick attachment
          yield* play.click(Locator.testId("composer-attach-btn"))
          yield* play.click(Locator.testId("attach-source-library"))
          yield* Effect.promise(() => new Promise<void>((r) => setTimeout(r, 25)))
          yield* play.expect(Locator.testId("composer-attachment-chip-0")).toExist()

          // Attempt 1: /continue returns 409 -> textarea draft restored + server message shown + attachment chip kept!
          yield* play.click(Locator.testId("composer-send-btn"))
          yield* Effect.promise(() => new Promise<void>((r) => setTimeout(r, 45)))

          expect(continueBodies).toHaveLength(1)
          expect(continueBodies[0]?.["prompt"]).toBeUndefined()
          expect(mockTextarea.value).toBe("Inspect this failure screenshot")
          yield* play
            .expect(Locator.testId("error-banner"))
            .toHaveText(/Session is currently active in terminal; use Fork instead/)
          yield* play.expect(Locator.testId("composer-attachment-chip-0")).toExist()

          // Attempt 2: /continue succeeds -> body has NO prompt (no double execution!), and outbox delivers prompt + image ONCE!
          returnConflict409 = false
          yield* play.click(Locator.testId("composer-send-btn"))
          yield* Effect.promise(() => new Promise<void>((r) => setTimeout(r, 80)))

          expect(continueBodies).toHaveLength(2)
          expect(continueBodies[1]?.["prompt"]).toBeUndefined()
          expect(promptBodies).toHaveLength(1)
          expect(promptBodies[0]?.["prompt"]).toBe("Inspect this failure screenshot")
          const imgs = promptBodies[0]?.["images"] as ReadonlyArray<Record<string, unknown>>
          expect(imgs).toHaveLength(1)
          expect(imgs[0]?.["mediaType"]).toBe("image/jpeg")
          expect(getMobileOutboxQueue().size()).toBe(0)
        }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
      )
    } finally {
      await new Promise<void>((r) => server.close(() => r()))
    }
  })

  it("disables Attach on cloud threads and enforces <= 1 solid primary button across overlapping modals", async () => {
    const baseThread = findMobileScreenPreset("thread-streaming")
    expect(baseThread).toBeDefined()

    // 1. Cloud mirror & cloud sandbox threads disable composer-attach-btn
    for (const cloudKind of ["cloud_mirror", "cloud_sandbox"] as const) {
      await Effect.runPromise(
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(PsionicMobileApp, {
            presetModel: {
              ...baseThread!.model,
              activeSelectionKind: cloudKind,
              activeOriginHostId: "srv_1",
              activeOriginSessionId: "ses_1",
              activeCloudConversationId: "conv_cloud_1"
            }
          })
          yield* play.expect(Locator.testId("composer-attach-btn")).toBeDisabled()
          yield* play
            .expect(Locator.testId("composer-attach-btn"))
            .toHaveAttribute("aria-disabled", "true")
          yield* play.expect(Locator.testId("attach-source-drawer")).toBeAbsent()
        }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
      )
    }

    // 2. Opening Voice sheet + incoming ClientMcpQueueUpdated (or any combined modal flags) renders <= 1 solid primary button
    await Effect.runPromise(
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(PsionicMobileApp, {
          presetModel: {
            ...baseThread!.model,
            voiceSheetOpen: true,
            newThreadDrawerOpen: true,
            threadControlsOpen: true,
            threadControlsPanel: "terminal",
            diffDrawerOpen: true,
            attachSourceDrawerOpen: true,
            clientMcpPrompt: {
              callId: "mcp_call_1",
              streamId: "sse_1",
              hostId: "srv_1",
              sessionID: "ses_1",
              toolName: "mobile.capture_photo",
              args: {},
              expiresAtMs: Date.now() + 60_000
            }
          }
        })
        // Strict single-element locator throws if > 1 solid primary button exists anywhere in DOM!
        yield* play.expect(Locator.attr("data-variant", "solid")).toHaveText("Allow once")
        yield* play.expect(Locator.testId("pm-client-mcp-consent-sheet")).toExist()
        yield* play.expect(Locator.testId("pm-voice-duplex-sheet")).toBeAbsent()
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
    )

    // 3. Opening Voice sheet then switching to New Thread drawer closes Voice sheet and preserves single solid primary button
    await Effect.runPromise(
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(PsionicMobileApp, {
          presetModel: {
            ...baseThread!.model,
            activeStatus: "idle",
            activeApprovals: []
          }
        })
        yield* play.click(Locator.testId("composer-voice-btn"))
        yield* play.expect(Locator.testId("pm-voice-duplex-sheet")).toExist()
        yield* play.expect(Locator.attr("data-variant", "solid")).toHaveText(/Start voice|End voice/)

        // Open New Thread via `⋯` Thread Actions -> Voice sheet closes automatically, still exactly 1 solid button!
        yield* play.click(Locator.testId("thread-more-btn"))
        yield* play.click(Locator.testId("thread-action-new"))
        yield* play.expect(Locator.testId("new-thread-drawer")).toExist()
        yield* play.expect(Locator.testId("pm-voice-duplex-sheet")).toBeAbsent()
        yield* play.expect(Locator.attr("data-variant", "solid")).toHaveText("Start thread")
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
    )
  })

  it("caps attachment badge caches at <= 32 FIFO entries, drops bulky dataUrl once psf1 previewUrl exists, and keeps otaCheckAndStage non-throwing", async () => {
    clearAttachmentBadgeCachesForTest()
    for (let i = 0; i < 45; i += 1) {
      recordDeliveredAttachmentBadges({
        sessionId: `ses_${i}`,
        clientMessageId: `msg_${i}`,
        effectivePrompt: `Prompt ${i}`,
        badges: [
          {
            id: `sha_${i}`,
            kind: "image",
            fileName: `img_${i}.jpg`,
            mediaType: "image/jpeg",
            previewUrl: `/api/session/ses_${i}/file?ticket=psf1.tok_${i}.sig`,
            dataUrl: "data:image/jpeg;base64," + "A".repeat(4096)
          }
        ]
      })
    }

    const snap = getAttachmentBadgeCacheSnapshotForTest()
    expect(snap.sessionCount).toBe(MAX_ATTACHMENT_BADGE_CACHE_ENTRIES)
    expect(snap.messageCount).toBe(MAX_ATTACHMENT_BADGE_CACHE_ENTRIES)
    expect(snap.promptKeyCount).toBe(MAX_ATTACHMENT_BADGE_CACHE_ENTRIES)
    for (const badgeGroup of snap.messageBadges) {
      for (const badge of badgeGroup) {
        expect(badge.previewUrl).toContain("ticket=psf1.")
        expect(badge.dataUrl).toBeUndefined()
      }
    }

    // otaCheckAndStage resolves cleanly without throwing on unconfigured browser/fallback feed
    const stageRes = await otaCheckAndStage()
    expect(stageRes?.updated).toBe(false)
  })

  it("keeps #pm-composer-input uncontrolled, restores / and @file autocomplete, syncs EditQueuedFollowUp DOM draft, and preserves text typed during in-flight submit", async () => {
    let promptGateResolve: (() => void) | undefined
    const promptBodies: Array<Record<string, unknown>> = []
    const configBodies: Array<Record<string, unknown>> = []

    const server = http.createServer((req, res) => {
      const urlObj = new URL(req.url ?? "/", "http://127.0.0.1")
      const pathname = urlObj.pathname
      res.setHeader("content-type", "application/json; charset=utf-8")

      if (pathname === "/api/health") {
        res.writeHead(200)
        res.end(JSON.stringify({ ok: true }))
        return
      }
      if (pathname === "/api/session" && req.method === "GET") {
        res.writeHead(200)
        res.end(
          JSON.stringify({
            sessions: [
              {
                id: "ses_live_ac_1",
                title: "Live workbench thread",
                status: "idle",
                model: "google/gemini-4-carbon",
                cwd: "/Users/chris/work/openagents",
                updatedAt: "2026-12-23T09:00:00Z",
                turns: 1,
                latestSeq: 1,
                pendingApprovals: []
              }
            ]
          })
        )
        return
      }
      if (pathname === "/api/catalog/session") {
        res.writeHead(200)
        res.end(JSON.stringify({ sessions: [] }))
        return
      }
      if (pathname === "/api/session/ses_live_ac_1" && req.method === "GET") {
        res.writeHead(200)
        res.end(
          JSON.stringify({
            id: "ses_live_ac_1",
            title: "Live workbench thread",
            status: "idle",
            model: "google/gemini-4-carbon",
            reasoningEffort: "medium",
            permissionMode: "bypassPermissions",
            availableModels: ["google/gemini-4-carbon", "google/gemini-helium"],
            pendingApprovals: []
          })
        )
        return
      }
      if (pathname === "/api/session/ses_live_ac_1/fs/list") {
        res.writeHead(200)
        res.end(
          JSON.stringify({
            sessionID: "ses_live_ac_1",
            files: [
              "apps/psionic-mobile/src/App.ts",
              "apps/psionic-mobile/src/zeratulMode.ts",
              "README.md"
            ],
            truncated: false
          })
        )
        return
      }
      if (pathname === "/api/session/ses_live_ac_1/config" && req.method === "POST") {
        const chunks: Array<Buffer> = []
        req.on("data", (c: Buffer) => chunks.push(c))
        req.on("end", () => {
          const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as Record<
            string,
            unknown
          >
          configBodies.push(parsed)
          res.writeHead(200)
          res.end(
            JSON.stringify({
              model: parsed["model"] ?? "google/gemini-4-carbon",
              reasoningEffort: parsed["reasoningEffort"] ?? "medium",
              permissionMode: parsed["permissionMode"] ?? "ask"
            })
          )
        })
        return
      }
      if (pathname === "/api/session/ses_live_ac_1/prompt" && req.method === "POST") {
        const chunks: Array<Buffer> = []
        req.on("data", (c: Buffer) => chunks.push(c))
        req.on("end", () => {
          const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as Record<
            string,
            unknown
          >
          const finish = () => {
            if (res.headersSent) return
            promptBodies.push(parsed)
            res.writeHead(200)
            res.end(JSON.stringify({ accepted: true }))
          }
          if (promptGateResolve === undefined) {
            promptGateResolve = finish
          } else {
            finish()
          }
        })
        return
      }
      if (pathname.endsWith("/log")) {
        res.setHeader("content-type", "text/event-stream")
        res.writeHead(200)
        res.end(": heartbeat\n\n")
        return
      }
      if (pathname.endsWith("/diff")) {
        res.writeHead(200)
        res.end(JSON.stringify({ diffs: [] }))
        return
      }
      if (pathname.endsWith("/upload")) {
        res.writeHead(200)
        res.end(JSON.stringify({ uploads: [] }))
        return
      }
      res.writeHead(404)
      res.end(JSON.stringify({ message: "Not found" }))
    })

    await new Promise<void>((resolve, reject) => {
      server.once("error", reject)
      server.listen(0, "127.0.0.1", () => resolve())
    })
    const port = (server.address() as net.AddressInfo).port
    const origin = `http://127.0.0.1:${port}`

    const mockTextarea = {
      value: "",
      selectionStart: 0,
      selectionEnd: 0,
      style: { height: "44px" },
      focus: () => undefined,
      setSelectionRange: (start: number, end: number) => {
        mockTextarea.selectionStart = start
        mockTextarea.selectionEnd = end
      }
    }
    Object.defineProperty(globalThis, "document", {
      value: {
        getElementById: (id: string) => (id === "pm-composer-input" ? mockTextarea : null),
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        visibilityState: "visible"
      },
      configurable: true
    })

    try {
      Object.defineProperty(globalThis, "localStorage", {
        value: createMemoryStorage({
          oa_mobile_dev_hosts: JSON.stringify([
            {
              hostId: "srv_ac_1",
              displayName: "Studio Mac",
              authority: `127.0.0.1:${port}`,
              platform: "darwin",
              reachability: "connected",
              activeRouteKind: "lan",
              activeUrl: origin,
              rttMs: 2,
              candidateUrls: [{ kind: "lan", url: origin }],
              token: "pss1.ac_tok"
            }
          ])
        }),
        configurable: true
      })
      Object.defineProperty(globalThis, "window", {
        value: {
          innerWidth: 390,
          location: { hash: "", origin: "http://127.0.0.1:5184" }
        },
        configurable: true
      })

      await Effect.runPromise(
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(PsionicMobileApp, { initialUiMode: "full" })
          yield* Effect.promise(() => new Promise<void>((r) => setTimeout(r, 45)))

          yield* play.click(Locator.testId("open-live-ses_live_ac_1"))
          yield* Effect.promise(() => new Promise<void>((r) => setTimeout(r, 45)))

          // 1. Leading '/di' opens slash autocomplete popover
          mockTextarea.value = "/di"
          mockTextarea.selectionStart = 3
          yield* play.type(Locator.testId("composer-input"), "/di")
          yield* Effect.promise(() => new Promise<void>((r) => setTimeout(r, 30)))
          yield* play.expect(Locator.testId("composer-autocomplete")).toExist()
          yield* play.expect(Locator.testId("autocomplete-option-0")).toHaveText(/\/diff/)

          // 2. Tapping '@' mention button or typing '@App' opens fuzzy-ranked workspace file autocomplete
          mockTextarea.value = ""
          mockTextarea.selectionStart = 0
          yield* play.click(Locator.testId("composer-shell-mention"))
          yield* Effect.promise(() => new Promise<void>((r) => setTimeout(r, 50)))
          expect(mockTextarea.value).toBe("@")
          yield* play.expect(Locator.testId("composer-autocomplete")).toExist()

          mockTextarea.value = "@App"
          mockTextarea.selectionStart = 4
          yield* play.type(Locator.testId("composer-input"), "@App")
          yield* Effect.promise(() => new Promise<void>((r) => setTimeout(r, 35)))
          yield* play.expect(Locator.testId("autocomplete-option-0")).toHaveText(/@App\.ts/)
          yield* play.click(Locator.testId("autocomplete-option-0"))
          yield* Effect.promise(() => new Promise<void>((r) => setTimeout(r, 25)))
          expect(mockTextarea.value).toBe("@apps/psionic-mobile/src/App.ts ")
          yield* play.expect(Locator.testId("composer-autocomplete")).toBeAbsent()

          // 3. Tapping composer-shell-model visibly opens the unified OnePicker sheet
          yield* play.click(Locator.testId("composer-shell-model"))
          yield* play.expect(Locator.testId("one-picker-sheet")).toExist()
          yield* play.click(Locator.testId("oa-drawer-close-btn"))
          yield* play.expect(Locator.testId("one-picker-sheet")).toBeAbsent()

          // 4. Default mode is Allow all (bypassPermissions); tapping composer-shell-mode cycles Allow all -> Auto and dispatches POST /api/session/:id/config
          yield* play.expect(Locator.testId("composer-shell-mode")).toHaveText("Allow all")
          yield* play.click(Locator.testId("composer-shell-mode"))
          yield* Effect.promise(() => new Promise<void>((r) => setTimeout(r, 35)))
          expect(configBodies).toHaveLength(1)
          expect(configBodies[0]?.["permissionMode"]).toBe("acceptEdits")
          yield* play.expect(Locator.testId("composer-shell-mode")).toHaveText("Auto")

          // 5. Mid-sentence prose typing dispatches ZERO Elm updates (expectIgnored!) while auto-growing DOM height;
          //    submitting clears DOM textarea synchronously (never wiping text typed while outbox/submit is in flight)
          //    and EditQueuedFollowUp restores prompt directly into uncontrolled DOM textarea!
          mockTextarea.value = "First queued message\nLine two"
          yield* play.type(Locator.testId("composer-input"), mockTextarea.value)
          yield* play.expectIgnored()
          expect(mockTextarea.style.height).toBe("54px")

          yield* play.click(Locator.testId("composer-send-btn"))
          // Cleared synchronously on submit capture; simulate user immediately typing next thought while first request is gated
          expect(mockTextarea.value).toBe("")
          mockTextarea.value = "Typed while turn in flight"
          yield* Effect.promise(() => new Promise<void>((r) => setTimeout(r, 35)))
          expect(mockTextarea.value).toBe("Typed while turn in flight")

          // Pull queued message for edit while gated -> writes pulled prompt directly into DOM textarea!
          const queuedItems = getMobileOutboxQueue().listForSession("srv_ac_1", "ses_live_ac_1")
          expect(queuedItems).toHaveLength(1)
          expect(queuedItems[0]?.permissionMode).toBe("acceptEdits")
          yield* play.click(Locator.testId("queued-followups-strip-toggle"))
          yield* play.click(
            Locator.testId(`queued-followups-strip-edit-${queuedItems[0]!.clientMessageId}`)
          )
          expect(mockTextarea.value).toBe("First queued message\nLine two")

          promptGateResolve?.()
        }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
      )
    } finally {
      promptGateResolve?.()
      await new Promise<void>((r) => server.close(() => r()))
    }
  })

  it("enforces <= 1 solid button when streaming Stop coexists with approvals/modals and keeps filter toggles ghost", async () => {
    const approvalPreset = findMobileScreenPreset("thread-permission")
    expect(approvalPreset).toBeDefined()

    // 1. Streaming turn + pending approval card + non-empty composerDraft:
    //    - #pm-composer-input carries NO controlled value attribute!
    //    - Stop demotes to ghost so Allow is the sole solid button!
    await Effect.runPromise(
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(PsionicMobileApp, {
          presetModel: {
            ...approvalPreset!.model,
            activeStatus: "running",
            composerDraft: "uncontrolled-draft-sentinel"
          }
        })
        yield* play.expect(Locator.attr("value", "uncontrolled-draft-sentinel")).toBeAbsent()
        yield* play.expect(Locator.testId("composer-shell-stop")).toHaveAttribute("data-variant", "ghost")
        yield* play.expect(Locator.attr("data-variant", "solid")).toHaveText("Allow")
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
    )

    // 2. Inbox inboxShowArchived toggle and Diff hideTests toggle stay ghost (never solid)
    const inboxPreset = findMobileScreenPreset("inbox-populated")
    expect(inboxPreset).toBeDefined()
    await Effect.runPromise(
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(PsionicMobileApp, {
          presetModel: {
            ...inboxPreset!.model,
            inboxShowArchived: true
          }
        })
        const searchBarArchivedBtn = Locator.inside(
          Locator.testId("inbox-search-bar"),
          Locator.testId("inbox-archived-toggle-btn")
        )
        yield* play.expect(searchBarArchivedBtn).toHaveAttribute("data-variant", "ghost")
        yield* play.expect(searchBarArchivedBtn).toHaveAttribute("aria-pressed", "true")
        yield* play
          .expect(Locator.attr("data-variant", "solid"))
          .toHaveAttribute("data-testid", "new-thread-btn")
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
    )

    const diffPreset = findMobileScreenPreset("sheet-diff-drawer")
    expect(diffPreset).toBeDefined()
    await Effect.runPromise(
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(PsionicMobileApp, {
          presetModel: {
            ...diffPreset!.model,
            diffHideTests: true
          }
        })
        yield* play
          .expect(Locator.testId("changes-hide-tests"))
          .toHaveAttribute("data-variant", "ghost")
        yield* play
          .expect(Locator.testId("changes-hide-tests"))
          .toHaveAttribute("aria-pressed", "true")
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
    )
  })

  it("resets diffFileJumpIndex to 0 when focusing a diff file or switching scope, and collapses composer on downward scroll without redundant frames", async () => {
    const baseThread = findMobileScreenPreset("thread-streaming")
    expect(baseThread).toBeDefined()

    const mockScrollEl = {
      scrollHeight: 1200,
      clientHeight: 400,
      scrollTop: 0
    }
    Object.defineProperty(globalThis, "document", {
      value: {
        getElementById: (id: string) => (id === "pm-thread-scroll" ? mockScrollEl : null),
        activeElement: null,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        visibilityState: "visible"
      },
      configurable: true
    })

    const twoFileDiffs = [
      {
        file: "src/first.ts",
        before: "export const a = 1\n",
        after: "export const a = 2\n",
        additions: 1,
        deletions: 1
      },
      {
        file: "src/second.ts",
        before: "export const b = 1\n",
        after: "export const b = 2\n",
        additions: 1,
        deletions: 1
      }
    ]

    await Effect.runPromise(
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(PsionicMobileApp, {
          presetModel: {
            ...baseThread!.model,
            activeSelectionKind: "live",
            activeHostId: undefined,
            activeSessionId: "ses_jump_scroll_1",
            activeStatus: "idle",
            activeApprovals: [],
            composerDraft: "",
            followingTail: true,
            composerCollapsed: false,
            composerForceExpanded: false,
            sessionDiffs: twoFileDiffs,
            transcriptItems: [
              {
                id: "tc_edit_second",
                kind: "tool",
                text: "Edit src/second.ts",
                toolName: "Edit",
                toolStatus: "ok",
                fileDiff: twoFileDiffs[1]
              }
            ],
            gitStatus: {
              branch: "main",
              ahead: 0,
              behind: 0,
              entries: [
                {
                  path: "src/second.ts",
                  indexStatus: ".",
                  worktreeStatus: "M"
                }
              ]
            }
          }
        })

        // 1. Open diff drawer -> step to file 2 (diffFileJumpIndex = 1) -> close & tap tool diff chip for src/second.ts:
        //    orderedDrawerDiffs puts src/second.ts at index 0, AND diffFileJumpIndex resets to 0 so src/second.ts renders!
        yield* play.click(Locator.testId("thread-diff-chip"))
        yield* play.expect(Locator.testId("changes-file-jump-label")).toHaveText("1 / 2 files")
        yield* play.expect(Locator.testId("diff-drawer")).toHaveText(/src\/first\.ts/)

        yield* play.click(Locator.testId("changes-next-file"))
        yield* play.expect(Locator.testId("changes-file-jump-label")).toHaveText("2 / 2 files")
        yield* play.expect(Locator.testId("diff-drawer")).toHaveText(/src\/second\.ts/)

        // Switching scope inside the open drawer also resets diffFileJumpIndex to 0 ("1 / 2 files")
        yield* play.click(Locator.text("Uncommitted"))
        yield* play.expect(Locator.testId("changes-file-jump-label")).toHaveText("1 / 2 files")

        // Step to index 1 again, then open Thread Options -> Git -> tap src/second.ts (OpenGitFileDiffRequested):
        // resets diffFileJumpIndex to 0 and focuses src/second.ts at index 0!
        yield* play.click(Locator.testId("changes-next-file"))
        yield* play.expect(Locator.testId("changes-file-jump-label")).toHaveText("2 / 2 files")
        yield* play.click(Locator.testId("thread-controls-btn"))
        yield* play.click(Locator.testId("thread-panel-tab-git"))
        yield* play.click(Locator.testId("git-entry-0"))
        yield* play.expect(Locator.testId("changes-file-jump-label")).toHaveText("1 / 2 files")
        yield* play.expect(Locator.testId("diff-drawer")).toHaveText(/src\/second\.ts/)

        // Step to index 1 ("src/first.ts" when src/second.ts is focused first), close drawer, and tap tool diff chip for src/second.ts:
        yield* play.click(Locator.testId("changes-next-file"))
        yield* play.expect(Locator.testId("changes-file-jump-label")).toHaveText("2 / 2 files")
        yield* play.expect(Locator.testId("diff-drawer")).toHaveText(/src\/first\.ts/)
        yield* play.click(Locator.testId("oa-drawer-close-btn"))
        yield* play.click(Locator.testId("tool-diff-chip-tc_edit_second"))
        yield* play.expect(Locator.testId("changes-file-jump-label")).toHaveText("1 / 2 files")
        yield* play.expect(Locator.testId("diff-drawer")).toHaveText(/src\/second\.ts/)
        yield* play.click(Locator.testId("oa-drawer-close-btn"))

        // 2. Downward scroll away from bottom (distanceFromBottom = 1200 - 100 - 400 = 700 > 120):
        //    evaluates scrollTracker.onScroll ONCE, collapsing composer-dock cleanly!
        yield* play.expect(Locator.testId("composer-dock")).toHaveAttribute("data-collapsed", "false")
        mockScrollEl.scrollTop = 100
        yield* play.fire(Locator.testId("thread-scroll"), "scroll", { top: 100, left: 0 })
        yield* play.expect(Locator.testId("composer-dock")).toHaveAttribute("data-collapsed", "true")
        yield* play.expect(Locator.testId("expand-composer-btn")).toExist()

        // Subsequent downward scroll frame produces ZERO redundant ThreadScrolled state updates!
        mockScrollEl.scrollTop = 180
        yield* play.fire(Locator.testId("thread-scroll"), "scroll", { top: 180, left: 0 })
        yield* play.expectIgnored()

        // Reaching bottom (distanceFromBottom = 1200 - 780 - 400 = 20 <= 36) auto-expands composer-dock!
        mockScrollEl.scrollTop = 780
        yield* play.fire(Locator.testId("thread-scroll"), "scroll", { top: 780, left: 0 })
        yield* play.expect(Locator.testId("composer-dock")).toHaveAttribute("data-collapsed", "false")
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
    )

    // 3. observed_active catalog thread keeps crisp icon-only Fork button in the header and moves
    //    disabled Resume cleanly inside the `⋯` Thread Actions overflow sheet!
    const catPreset = findMobileScreenPreset("sheet-external-cli")
    expect(catPreset).toBeDefined()
    await Effect.runPromise(
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(PsionicMobileApp, {
          presetModel: {
            ...catPreset!.model,
            activeCatalogControlMode: "observed_active"
          }
        })
        yield* play.expect(Locator.testId("external-fork-btn")).toHaveAttribute("aria-label", "Fork thread")
        yield* play.expect(Locator.testId("external-resume-btn")).toBeAbsent()
        yield* play.click(Locator.testId("thread-more-btn"))
        yield* play.expect(Locator.testId("thread-actions-drawer")).toExist()
        yield* play.expect(Locator.testId("external-resume-btn")).toBeDisabled()
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
    )

    const hostsPreset = findMobileScreenPreset("hosts-doctor")
    expect(hostsPreset).toBeDefined()
    await Effect.runPromise(
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(PsionicMobileApp, {
          presetModel: hostsPreset!.model
        })
        yield* play.expect(Locator.testId("new-thread-btn")).toHaveAttribute("data-variant", "ghost")
        yield* play.expect(Locator.attr("data-variant", "solid")).toHaveText("Scan QR")
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
    )
  })
})
