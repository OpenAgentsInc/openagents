import http from "node:http"
import type net from "node:net"
import { Effect } from "effect"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { afterEach, describe, expect, it } from "vitest"
import { getMobileOutboxQueue, PsionicMobileApp } from "../src/App.ts"
import {
  base64ToUint8,
  computeDownscaledDimensions,
  extractPsf1PreviewUrlsFromText,
  normalizeBrowserPickedFile,
  stripJpegExifSegments,
  uint8ToBase64
} from "../src/attachmentHelpers.ts"
import {
  PSIONIC_MOBILE_RPC_METHODS,
  setBrowserFallbackPickedAttachments,
  stageBrowserFallbackPendingShare
} from "../src/bridge.ts"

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

function buildJpegSegment(markerLowByte: number, payload: Uint8Array): Uint8Array {
  const segLen = payload.byteLength + 2
  const out = new Uint8Array(2 + 2 + payload.byteLength)
  out[0] = 0xff
  out[1] = markerLowByte
  out[2] = (segLen >> 8) & 0xff
  out[3] = segLen & 0xff
  out.set(payload, 4)
  return out
}

function buildSyntheticGpsJpeg(): Uint8Array {
  const enc = new TextEncoder()
  const soi = new Uint8Array([0xff, 0xd8])
  const jfif = buildJpegSegment(0xe0, enc.encode("JFIF\0\x01\x02\0\0\x01\0\x01\0\0"))
  const exifPayload = enc.encode("Exif\0\0MM\0*GPSInfo:37.7749,-122.4194:SecretHomeCoords")
  const app1Exif = buildJpegSegment(0xe1, exifPayload)
  const xmpPayload = enc.encode(
    "http://ns.adobe.com/xap/1.0/\0<rdf:Description exif:GPSLatitude='37,46.49N'/>"
  )
  const app1Xmp = buildJpegSegment(0xe1, xmpPayload)
  const sof0 = buildJpegSegment(0xc0, new Uint8Array([8, 0, 1, 0, 1, 1, 1, 17, 0]))
  const sosAndScan = new Uint8Array([0xff, 0xda, 0x00, 0x08, 1, 1, 0, 0, 63, 0, 0xab, 0xcd])
  const eoi = new Uint8Array([0xff, 0xd9])

  const chunks = [soi, jfif, app1Exif, app1Xmp, sof0, sosAndScan, eoi]
  const total = chunks.reduce((acc, c) => acc + c.byteLength, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const c of chunks) {
    out.set(c, offset)
    offset += c.byteLength
  }
  return out
}

const origWindow = Object.getOwnPropertyDescriptor(globalThis, "window")
const origLocalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage")

afterEach(() => {
  setBrowserFallbackPickedAttachments(undefined)
  if (origWindow) {
    Object.defineProperty(globalThis, "window", origWindow)
  } else {
    delete (globalThis as Record<string, unknown>)["window"]
  }
  if (origLocalStorage) {
    Object.defineProperty(globalThis, "localStorage", origLocalStorage)
  } else {
    delete (globalThis as Record<string, unknown>)["localStorage"]
  }
})

describe("On-device EXIF GPS stripping, <= 1568px downscaling & psf1 extraction", () => {
  it("strips JPEG APP1 Exif and XMP GPS segments by default while preserving JFIF and scan data", async () => {
    expect(PSIONIC_MOBILE_RPC_METHODS).toContain("media.pickAttachments")
    expect(PSIONIC_MOBILE_RPC_METHODS).toContain("share.drainPending")

    const rawGpsJpeg = buildSyntheticGpsJpeg()
    const rawAscii = Buffer.from(rawGpsJpeg).toString("latin1")
    expect(rawAscii).toContain("SecretHomeCoords")
    expect(rawAscii).toContain("GPSLatitude")

    const stripped = stripJpegExifSegments(rawGpsJpeg)
    expect(stripped.stripped).toBe(true)
    const strippedAscii = Buffer.from(stripped.bytes).toString("latin1")
    expect(strippedAscii).not.toContain("Exif\0\0")
    expect(strippedAscii).not.toContain("SecretHomeCoords")
    expect(strippedAscii).not.toContain("GPSLatitude")
    expect(strippedAscii).toContain("JFIF")
    expect(stripped.bytes[0]).toBe(0xff)
    expect(stripped.bytes[1]).toBe(0xd8)
    expect(stripped.bytes[stripped.bytes.length - 2]).toBe(0xff)
    expect(stripped.bytes[stripped.bytes.length - 1]).toBe(0xd9)

    const normalized = await normalizeBrowserPickedFile(
      {
        name: "camera_gps.jpg",
        type: "image/jpeg",
        arrayBuffer: async () => new Uint8Array(rawGpsJpeg).buffer as ArrayBuffer
      },
      "att_gps_1"
    )
    expect(normalized.exifStripped).toBe(true)
    const decodedAscii = Buffer.from(base64ToUint8(normalized.base64Data)).toString("latin1")
    expect(decodedAscii).not.toContain("SecretHomeCoords")
    expect(decodedAscii).not.toContain("GPSLatitude")
  })

  it("computes <= 1568px aspect-preserving dimensions and extracts psf1 preview URLs", () => {
    expect(computeDownscaledDimensions(4032, 3024)).toEqual({
      width: 1568,
      height: 1176,
      scaled: true
    })
    expect(computeDownscaledDimensions(3024, 4032)).toEqual({
      width: 1176,
      height: 1568,
      scaled: true
    })
    expect(computeDownscaledDimensions(1280, 720)).toEqual({
      width: 1280,
      height: 720,
      scaled: false
    })

    const toolText =
      "Generated chart at /api/session/ses_1/file?ticket=psf1.abc123.sig_xyz and saved."
    expect(extractPsf1PreviewUrlsFromText(toolText)).toEqual([
      "/api/session/ses_1/file?ticket=psf1.abc123.sig_xyz"
    ])
  })
})

describe("Composer attachments, outbox retry retention & offline PendingShares flush", () => {
  it("renders removable attachment chips, retains uploads across retries, and renders psf1 thumbnails", async () => {
    const cleanJpeg = stripJpegExifSegments(buildSyntheticGpsJpeg()).bytes
    const b64Jpeg = uint8ToBase64(cleanJpeg)

    let failNextUpload = true
    let uploadCalls = 0
    const receivedPrompts: Array<Record<string, unknown>> = []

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
                id: "ses_att_1",
                title: "Vision thread",
                status: "idle",
                model: "google/gemini-4-carbon",
                cwd: "/Users/chris/work/openagents",
                updatedAt: "2026-12-23T07:00:00Z",
                turns: 0,
                latestSeq: 1,
                pendingApprovals: []
              }
            ]
          })
        )
        return
      }
      if (pathname === "/api/catalog/session" && req.method === "GET") {
        res.writeHead(200)
        res.end(JSON.stringify({ sessions: [] }))
        return
      }
      if (pathname === "/api/session/ses_att_1" && req.method === "GET") {
        res.writeHead(200)
        res.end(
          JSON.stringify({
            id: "ses_att_1",
            title: "Vision thread",
            status: "idle",
            model: "google/gemini-4-carbon",
            reasoningEffort: "medium",
            permissionMode: "ask",
            availableModels: ["google/gemini-4-carbon"],
            pendingApprovals: []
          })
        )
        return
      }
      if (pathname === "/api/session/ses_att_1/log" && req.method === "GET") {
        res.setHeader("content-type", "text/event-stream")
        res.writeHead(200)
        if (receivedPrompts.length === 0) {
          res.end(": heartbeat\n\n")
        } else {
          const turnStart = JSON.stringify({
            seq: 2,
            type: "turn_start",
            turnNumber: 1,
            prompt: String(receivedPrompts[0]?.["prompt"] ?? "Inspect attached image.")
          })
          const toolResult = JSON.stringify({
            seq: 3,
            type: "turn_event",
            turnNumber: 1,
            event: {
              _tag: "ToolCallResult",
              id: "call_chart_1",
              name: "render_plot",
              ok: true,
              preview: "Rendered plot",
              content: "Saved preview /api/session/ses_att_1/file?ticket=psf1.tool_plot.sig1"
            }
          })
          res.end(`data: ${turnStart}\n\ndata: ${toolResult}\n\n`)
        }
        return
      }
      if (pathname === "/api/session/ses_att_1/diff" && req.method === "GET") {
        res.writeHead(200)
        res.end(JSON.stringify({ sessionID: "ses_att_1", diffs: [] }))
        return
      }
      if (pathname === "/api/session/ses_att_1/upload" && req.method === "GET") {
        res.writeHead(200)
        res.end(
          JSON.stringify({
            sessionID: "ses_att_1",
            uploads:
              uploadCalls > 1
                ? [
                    {
                      kind: "image",
                      sha256: "sha_diagram_1",
                      fileName: "diagram.jpg",
                      mediaType: "image/jpeg",
                      byteLength: cleanJpeg.byteLength,
                      storedPath: "/tmp/uploads/ses_att_1/sha_diagram_1.jpg",
                      previewUrl: "/api/session/ses_att_1/file?ticket=psf1.user_diag.sig1"
                    }
                  ]
                : []
          })
        )
        return
      }
      if (pathname === "/api/session/ses_att_1/upload" && req.method === "POST") {
        uploadCalls += 1
        const chunks: Array<Buffer> = []
        req.on("data", (c: Buffer) => chunks.push(c))
        req.on("end", () => {
          if (failNextUpload) {
            res.writeHead(503)
            res.end(JSON.stringify({ message: "Temporary tunnel handoff" }))
            return
          }
          const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as Record<
            string,
            unknown
          >
          res.writeHead(200)
          res.end(
            JSON.stringify({
              ok: true,
              sessionID: "ses_att_1",
              attachment: {
                kind: "image",
                sha256: "sha_diagram_1",
                fileName: body["fileName"] ?? "diagram.jpg",
                mediaType: "image/jpeg",
                byteLength: cleanJpeg.byteLength,
                storedPath: "/tmp/uploads/ses_att_1/sha_diagram_1.jpg",
                image: {
                  mediaType: "image/jpeg",
                  base64Data: String(body["base64Data"] ?? ""),
                  sourcePath: "/tmp/uploads/ses_att_1/sha_diagram_1.jpg",
                  width: 800,
                  height: 600
                }
              },
              previewUrl: "/api/session/ses_att_1/file?ticket=psf1.user_diag.sig1",
              ticket: "psf1.user_diag.sig1"
            })
          )
        })
        return
      }
      if (pathname === "/api/session/ses_att_1/prompt" && req.method === "POST") {
        const chunks: Array<Buffer> = []
        req.on("data", (c: Buffer) => chunks.push(c))
        req.on("end", () => {
          const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as Record<
            string,
            unknown
          >
          receivedPrompts.push(parsed)
          res.writeHead(200)
          res.end(JSON.stringify({ accepted: true, sessionID: "ses_att_1", turnNumber: 1 }))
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

    try {
      Object.defineProperty(globalThis, "localStorage", {
        value: createMemoryStorage({
          oa_mobile_dev_hosts: JSON.stringify([
            {
              hostId: "srv_att_1",
              displayName: "Studio Mac",
              authority: `127.0.0.1:${port}`,
              platform: "darwin",
              reachability: "connected",
              activeRouteKind: "lan",
              activeUrl: origin,
              rttMs: 2,
              candidateUrls: [{ kind: "lan", url: origin }],
              token: "pss1.att_tok"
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
          id: "pick_1",
          fileName: "diagram.jpg",
          mediaType: "image/jpeg",
          base64Data: b64Jpeg,
          byteLength: cleanJpeg.byteLength,
          width: 800,
          height: 600,
          exifStripped: true
        },
        {
          id: "pick_2",
          fileName: "scratch.txt",
          mediaType: "text/plain",
          base64Data: uint8ToBase64(new TextEncoder().encode("drop me")),
          byteLength: 7,
          exifStripped: false
        }
      ])

      await Effect.runPromise(
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(PsionicMobileApp, { initialUiMode: "full" })
          yield* Effect.promise(() => new Promise<void>((r) => setTimeout(r, 45)))

          // Open live session
          yield* play.click(Locator.text("Vision thread"))
          yield* Effect.promise(() => new Promise<void>((r) => setTimeout(r, 40)))

          // Open Attach drawer -> pick Photo library
          yield* play.click(Locator.testId("composer-attach-btn"))
          yield* play.expect(Locator.testId("attach-source-drawer")).toExist()
          yield* play.click(Locator.testId("attach-source-library"))
          yield* Effect.promise(() => new Promise<void>((r) => setTimeout(r, 30)))

          yield* play.expect(Locator.testId("composer-attachment-chip-0")).toExist()
          yield* play.expect(Locator.testId("composer-attachment-chip-1")).toExist()

          // Remove second attachment chip
          yield* play.click(Locator.testId("remove-attachment-1"))
          yield* play.expect(Locator.testId("composer-attachment-chip-0")).toExist()

          // Submit composer with first upload failing (503) -> outbox retains attachment!
          yield* play.click(Locator.testId("composer-send-btn"))
          yield* Effect.promise(() => new Promise<void>((r) => setTimeout(r, 45)))
          expect(uploadCalls).toBe(1)
          expect(receivedPrompts.length).toBe(0)
          expect(getMobileOutboxQueue().size()).toBe(1)
          expect(
            getMobileOutboxQueue().listForSession("srv_att_1", "ses_att_1")[0]?.attachments.length
          ).toBe(1)

          // Restore network & flush outbox -> upload succeeds + prompt receives EngineImageAttachment!
          failNextUpload = false
          getMobileOutboxQueue().notifyServerContact()
          yield* Effect.promise(() => new Promise<void>((r) => setTimeout(r, 60)))

          expect(uploadCalls).toBe(2)
          expect(receivedPrompts.length).toBe(1)
          expect(getMobileOutboxQueue().size()).toBe(0)
          const sentImages = receivedPrompts[0]?.["images"] as ReadonlyArray<Record<string, unknown>>
          expect(Array.isArray(sentImages)).toBe(true)
          expect(sentImages[0]?.["mediaType"]).toBe("image/jpeg")
          expect(sentImages[0]?.["base64Data"]).toBe(b64Jpeg)

          // Reload live session to verify both user & tool psf1.* inline thumbnails render!
          yield* play.click(Locator.text("Inbox"))
          yield* Effect.promise(() => new Promise<void>((r) => setTimeout(r, 25)))
          yield* play.click(Locator.text("Vision thread"))
          yield* Effect.promise(() => new Promise<void>((r) => setTimeout(r, 50)))

          yield* play
            .expect(Locator.attr("alt", "diagram.jpg"))
            .toHaveAttribute("src", /ticket=psf1\.user_diag\.sig1/)
          yield* play
            .expect(Locator.attr("alt", "Preview"))
            .toHaveAttribute("src", /ticket=psf1\.tool_plot\.sig1/)
        }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
      )
    } finally {
      await new Promise<void>((r) => server.close(() => r()))
    }
  })

  it("flushes offline Share Extension PendingShares via PromptOutboxQueue with 0 duplicate turns", async () => {
    let serverOnline = false
    const createdSessionIds: Array<string> = []
    const promptClientMessageIds: Array<string> = []

    const server = http.createServer((req, res) => {
      const urlObj = new URL(req.url ?? "/", "http://127.0.0.1")
      const pathname = urlObj.pathname
      res.setHeader("content-type", "application/json; charset=utf-8")

      if (!serverOnline) {
        res.writeHead(503)
        res.end(JSON.stringify({ message: "Host offline" }))
        return
      }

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
        res.end(JSON.stringify({ sessions: [] }))
        return
      }
      if (pathname === "/api/session" && req.method === "POST") {
        const chunks: Array<Buffer> = []
        req.on("data", (c: Buffer) => chunks.push(c))
        req.on("end", () => {
          const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as Record<
            string,
            unknown
          >
          const sid = String(body["sessionID"] ?? "")
          if (createdSessionIds.includes(sid)) {
            res.writeHead(400)
            res.end(JSON.stringify({ message: `Session '${sid}' already exists` }))
            return
          }
          createdSessionIds.push(sid)
          res.writeHead(200)
          res.end(JSON.stringify({ id: sid }))
        })
        return
      }
      if (pathname === "/api/session/ses_share_offline_1/upload" && req.method === "POST") {
        res.writeHead(200)
        res.end(
          JSON.stringify({
            ok: true,
            sessionID: "ses_share_offline_1",
            attachment: {
              kind: "file",
              sha256: "sha_shared_note",
              fileName: "shared-note.md",
              mediaType: "text/markdown",
              byteLength: 16,
              storedPath: "/tmp/uploads/ses_share_offline_1/sha_shared_note.md"
            },
            previewUrl: "/api/session/ses_share_offline_1/file?ticket=psf1.shared_note"
          })
        )
        return
      }
      if (pathname === "/api/session/ses_share_offline_1/prompt" && req.method === "POST") {
        const chunks: Array<Buffer> = []
        req.on("data", (c: Buffer) => chunks.push(c))
        req.on("end", () => {
          const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as Record<
            string,
            unknown
          >
          const meta = (body["metadata"] ?? {}) as Record<string, unknown>
          const msgId = String(meta["clientMessageId"] ?? "")
          if (!promptClientMessageIds.includes(msgId)) {
            promptClientMessageIds.push(msgId)
          } else {
            promptClientMessageIds.push(`DUP:${msgId}`)
          }
          res.writeHead(200)
          res.end(
            JSON.stringify({ accepted: true, sessionID: "ses_share_offline_1", turnNumber: 1 })
          )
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

    try {
      const storage = createMemoryStorage({
        oa_mobile_dev_hosts: JSON.stringify([
          {
            hostId: "srv_share_1",
            displayName: "Office Mac",
            authority: `127.0.0.1:${port}`,
            platform: "darwin",
            reachability: "offline",
            activeRouteKind: "lan",
            activeUrl: origin,
            candidateUrls: [{ kind: "lan", url: origin }],
            token: "pss1.share_tok"
          }
        ])
      })
      Object.defineProperty(globalThis, "localStorage", {
        value: storage,
        configurable: true
      })
      Object.defineProperty(globalThis, "window", {
        value: {
          innerWidth: 390,
          location: { hash: "", origin: "http://127.0.0.1:5184" }
        },
        configurable: true
      })

      // Stage offline OS Share Extension payload with pre-minted (ses_*, msg_*) IDs
      stageBrowserFallbackPendingShare({
        shareId: "share_item_1",
        hostId: "srv_share_1",
        sessionId: "ses_share_offline_1",
        clientMessageId: "msg_share_offline_1",
        isNewSession: true,
        prompt: "Summarize this shared note",
        attachments: [
          {
            id: "att_note_1",
            fileName: "shared-note.md",
            mediaType: "text/markdown",
            base64Data: uint8ToBase64(new TextEncoder().encode("# Shared context")),
            byteLength: 16,
            exifStripped: false
          }
        ],
        createdAtMs: Date.now()
      })

      await Effect.runPromise(
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(PsionicMobileApp, { initialUiMode: "full" })
          yield* Effect.promise(() => new Promise<void>((r) => setTimeout(r, 60)))

          // While host is offline, share.drainPending moved item into PromptOutboxQueue
          expect(getMobileOutboxQueue().size()).toBe(1)
          yield* play.expect(Locator.testId("turn-outbox")).toExist()

          // Bring host online and fire multiple concurrent ServerContact notifications
          serverOnline = true
          getMobileOutboxQueue().notifyServerContact()
          getMobileOutboxQueue().notifyServerContact()
          yield* Effect.promise(() => new Promise<void>((r) => setTimeout(r, 80)))

          expect(getMobileOutboxQueue().size()).toBe(0)
          expect(createdSessionIds).toEqual(["ses_share_offline_1"])
          expect(promptClientMessageIds).toEqual(["msg_share_offline_1"])
        }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
      )
    } finally {
      await new Promise<void>((r) => server.close(() => r()))
    }
  })
})
