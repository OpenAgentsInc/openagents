// Firm reason: 6 (Approved web/ TypeScript Effect v4 workspace exception #14167/#14190)
import crypto from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import zlib from "node:zlib"
import { Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { afterEach, describe, expect, it } from "vitest"
import {
  encodeOutboundInferencePayload,
  MIN_INFERENCE_COMPRESS_BYTES
} from "@openagentsinc/agent/neonProviderPlugin.ts"
import {
  OpenAgentsEngine,
  type EngineTurnStats,
  type OpenAgentsEngineEvent
} from "@openagentsinc/agent/OpenAgentsEngine.ts"
import { Auth, signNativeAccessToken } from "../server/Auth.ts"
import {
  INFERENCE_ROUTE_SPECS,
  makeInferenceRoutes,
  MAX_INFERENCE_DECODED_BYTES,
  resetInferenceTokenCacheForTests
} from "../server/routes/inferenceRoutes.ts"
import { validateDeclaredRouteSpecs } from "../server/routes/routeAuth.ts"

const SECRET = "test-inference-compression-secret-0123456789"

const makeWorkOsBearer = (accountId = "wos_user_01COMPRESS") =>
  `Bearer ${signNativeAccessToken(
    {
      accountId,
      workosUserId: accountId,
      kind: "person",
      label: "Compression Tester",
      email: "compress@openagents.com"
    },
    SECRET
  )}`

const makeTestInferenceHandler = (opts: {
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly fetchImpl: typeof fetch
  readonly maxDecodedBytes?: number | undefined
}) => {
  const authLayer = Layer.succeed(
    Auth,
    Auth.make({
      mode: "required",
      sessionSecret: SECRET,
      apiTokens: new Map(),
      defaultDevAccount: "dev_local"
    })
  )
  const router = Layer.mergeAll(
    makeInferenceRoutes({
      env: opts.env ?? {},
      fetchImpl: opts.fetchImpl,
      ...(opts.maxDecodedBytes !== undefined ? { maxDecodedBytes: opts.maxDecodedBytes } : {})
    }),
    HttpServer.layerServices
  ).pipe(Layer.provide(authLayer))
  return HttpRouter.toWebHandler(router)
}

const buildRealisticCodingTranscriptJson = (targetBytes: number): string => {
  const messages: Array<Record<string, unknown>> = [
    {
      role: "system",
      content:
        "You are OpenAgents powered by Gemini 4 Neon. Follow workspace rules, run bounded checks, and preserve prefix cache stability."
    }
  ]
  let idx = 0
  while (JSON.stringify({ model: "google/gemini-4-neon", stream: true, messages }).length < targetBytes) {
    idx += 1
    messages.push({
      role: "user",
      content: `Inspect module src/opencode/module_${idx}.ts and verify request framing invariants for step ${idx}.`
    })
    messages.push({
      role: "assistant",
      content: [
        `export const verifyStep${idx} = (input: ReadonlyArray<string>): number => {`,
        `  let total = 0`,
        `  for (const item of input) { total += item.trim().length }`,
        `  return total + ${idx}`,
        `}`
      ].join("\n")
    })
  }
  return JSON.stringify({
    model: "google/gemini-4-neon",
    stream: true,
    messages
  })
}

afterEach(() => {
  resetInferenceTokenCacheForTests()
})

describe("Inference outbound Zstd compression, bounded server decompression, and HTTP/2 prewarm (#14257)", () => {
  it("validates routeAuth specs and serves zero-token 204 prewarm OPTIONS on /api/v1/inference", async () => {
    expect(validateDeclaredRouteSpecs(INFERENCE_ROUTE_SPECS)).toEqual([])

    let upstreamCalls = 0
    const { handler, dispose } = makeTestInferenceHandler({
      env: { OA_INFERENCE_TOKEN: "vx_tok", OA_INFERENCE_URL: "https://vertex.test/us" },
      fetchImpl: async () => {
        upstreamCalls += 1
        return new Response("unexpected", { status: 500 })
      }
    })
    try {
      const res = await handler(
        new Request("https://openagents.test/api/v1/inference", {
          method: "OPTIONS",
          headers: { "x-openagents-prewarm": "1" }
        })
      )
      expect(res.status).toBe(204)
      expect(res.headers.get("accept-encoding")).toContain("zstd")
      expect(res.headers.get("allow")).toContain("POST")
      expect(upstreamCalls).toBe(0)
    } finally {
      await dispose()
    }
  })

  it("bypasses < 32 KiB payloads, achieves >= 4x Zstd reduction on 200 KiB+ transcripts, supports > 4 MiB async Zstd + gzip fallback, and skips incompressible base64", async () => {
    // 1. Small payload (< 32 KiB) bypasses compression completely
    const smallJson = JSON.stringify({
      model: "google/gemini-4-neon",
      messages: [{ role: "user", content: "hi ".repeat(500) }]
    })
    expect(Buffer.byteLength(smallJson, "utf8")).toBeLessThan(MIN_INFERENCE_COMPRESS_BYTES)
    const smallOut = await encodeOutboundInferencePayload(smallJson)
    expect(smallOut.encoding).toBe("identity")
    expect(smallOut.wireBytes).toBe(smallOut.rawBytes)
    expect(smallOut.body).toBe(smallJson)

    // 2. 220 KiB+ coding transcript achieves >= 4x wire-byte reduction with Zstd level 3
    const largeTranscript = buildRealisticCodingTranscriptJson(220 * 1024)
    const encodedZstd = await encodeOutboundInferencePayload(largeTranscript)
    expect(encodedZstd.encoding).toBe("zstd")
    expect(encodedZstd.rawBytes).toBeGreaterThanOrEqual(220 * 1024)
    expect(encodedZstd.rawBytes / encodedZstd.wireBytes).toBeGreaterThanOrEqual(4)
    expect(encodedZstd.body).toBeInstanceOf(Uint8Array)
    const roundTripped = zlib.zstdDecompressSync(encodedZstd.body as Uint8Array).toString("utf8")
    expect(roundTripped).toBe(largeTranscript)

    // 3. > 4 MiB payload exercises async libuv threadpool Zstd path
    const multiMegabyteJson = JSON.stringify({
      model: "google/gemini-4-neon",
      messages: [{ role: "user", content: "const alpha = 42;\n".repeat(250_000) }]
    })
    expect(Buffer.byteLength(multiMegabyteJson, "utf8")).toBeGreaterThan(4 * 1024 * 1024)
    const asyncOut = await encodeOutboundInferencePayload(multiMegabyteJson)
    expect(asyncOut.encoding).toBe("zstd")
    expect(asyncOut.rawBytes / asyncOut.wireBytes).toBeGreaterThan(10)
    expect(zlib.zstdDecompressSync(asyncOut.body as Uint8Array).toString("utf8")).toBe(
      multiMegabyteJson
    )

    // 4. Gzip fallback path
    const gzipOut = await encodeOutboundInferencePayload(largeTranscript, {
      forceGzipFallback: true
    })
    expect(gzipOut.encoding).toBe("gzip")
    expect(zlib.gunzipSync(gzipOut.body as Uint8Array).toString("utf8")).toBe(largeTranscript)

    // 5. Base64-heavy incompressible image attachment guard -> automatically bypasses to identity
    const randomJpegBase64 = crypto.randomBytes(96 * 1024).toString("base64")
    const base64HeavyJson = JSON.stringify({
      model: "google/gemini-4-neon",
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "Inspect screenshot" },
            {
              type: "image_url",
              image_url: { url: `data:image/jpeg;base64,${randomJpegBase64}` }
            }
          ]
        }
      ]
    })
    const b64Out = await encodeOutboundInferencePayload(base64HeavyJson)
    expect(b64Out.encoding).toBe("identity")
    expect(b64Out.wireBytes).toBe(b64Out.rawBytes)
    expect(b64Out.body).toBe(base64HeavyJson)
  })

  it("decompresses zstd, gzip, and identity requests in POST /api/v1/inference and rejects > 32 MiB zip bombs with HTTP 413 mid-stream", async () => {
    const receivedUpstreamBodies: Array<Record<string, unknown>> = []
    const { handler, dispose } = makeTestInferenceHandler({
      env: {
        OA_INFERENCE_TOKEN: "vx_tok_compress",
        OA_INFERENCE_URL: "https://vertex.test/us"
      },
      fetchImpl: async (_input, init) => {
        receivedUpstreamBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>)
        return new Response(
          JSON.stringify({
            id: "chatcmpl_ok",
            choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
            usage: { prompt_tokens: 100, completion_tokens: 2 }
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
    })

    try {
      const payloadText = buildRealisticCodingTranscriptJson(64 * 1024)
      const zstdBody = zlib.zstdCompressSync(Buffer.from(payloadText, "utf8"))
      const gzipBody = zlib.gzipSync(Buffer.from(payloadText, "utf8"))

      // 1. Zstd request round-trip
      const resZstd = await handler(
        new Request("https://openagents.test/api/v1/inference", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "content-encoding": "zstd",
            "x-decoded-content-length": String(Buffer.byteLength(payloadText, "utf8")),
            authorization: makeWorkOsBearer()
          },
          body: new Uint8Array(zstdBody)
        })
      )
      expect(resZstd.status).toBe(200)

      // 2. Gzip request round-trip
      const resGzip = await handler(
        new Request("https://openagents.test/api/v1/inference", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "content-encoding": "gzip",
            authorization: makeWorkOsBearer()
          },
          body: new Uint8Array(gzipBody)
        })
      )
      expect(resGzip.status).toBe(200)

      // 3. Plain identity request round-trip
      const resIdentity = await handler(
        new Request("https://openagents.test/api/v1/inference", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: makeWorkOsBearer()
          },
          body: payloadText
        })
      )
      expect(resIdentity.status).toBe(200)
      expect(receivedUpstreamBodies).toHaveLength(3)

      // 4. Corrupted zstd frame -> HTTP 400 invalid_encoding
      const resCorrupt = await handler(
        new Request("https://openagents.test/api/v1/inference", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "content-encoding": "zstd",
            authorization: makeWorkOsBearer()
          },
          body: new Uint8Array([0x28, 0xb5, 0x2f, 0xfd, 0xff, 0x00, 0x11, 0x22])
        })
      )
      expect(resCorrupt.status).toBe(400)
      const corruptJson = (await resCorrupt.json()) as Record<string, unknown>
      expect(corruptJson["code"]).toBe("invalid_encoding")

      // 5. Real > 32 MiB Zstd decompression bomb (without x-decoded-content-length!) -> HTTP 413 payload_too_large before JSON.parse / upstream
      const bombDecodedLen = MAX_INFERENCE_DECODED_BYTES + 4 * 1024 * 1024 // 36 MiB decoded!
      const bombRaw = Buffer.alloc(bombDecodedLen, 0x41) // 'A' * 36 MiB -> ~12 KiB zstd frame
      const bombCompressed = zlib.zstdCompressSync(bombRaw, {
        params: { [zlib.constants.ZSTD_c_compressionLevel]: 3 }
      })
      expect(bombCompressed.byteLength).toBeLessThan(64 * 1024)

      const resBomb = await handler(
        new Request("https://openagents.test/api/v1/inference", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "content-encoding": "zstd",
            authorization: makeWorkOsBearer()
          },
          body: new Uint8Array(bombCompressed)
        })
      )
      expect(resBomb.status).toBe(413)
      const bombJson = (await resBomb.json()) as Record<string, unknown>
      expect(bombJson["code"]).toBe("payload_too_large")
      expect(receivedUpstreamBodies).toHaveLength(3)
    } finally {
      await dispose()
    }
  })

  it("prewarms HTTP connection with cooldown + offline/unauth/local-model safety and runs end-to-end compressed OpenAgentsEngine turns", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-compress-e2e-"))
    const wireSeen: Array<{
      readonly method: string
      readonly contentEncoding: string | null
      readonly decodedHeader: string | null
      readonly wireBytes: number
    }> = []

    const { handler, dispose } = makeTestInferenceHandler({
      env: {
        OA_INFERENCE_TOKEN: "vx_tok_e2e",
        OA_INFERENCE_URL: "https://vertex.test/us"
      },
      fetchImpl: async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
        const sse = [
          `data: ${JSON.stringify({
            id: "chatcmpl_zstd_e2e",
            object: "chat.completion.chunk",
            model: body["model"] ?? "google/gemini-4-neon",
            choices: [{ index: 0, delta: { role: "assistant", content: "ZSTD_E2E_OK" }, finish_reason: null }]
          })}\n\n`,
          `data: ${JSON.stringify({
            id: "chatcmpl_zstd_e2e",
            object: "chat.completion.chunk",
            model: body["model"] ?? "google/gemini-4-neon",
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: {
              prompt_tokens: 12000,
              completion_tokens: 4,
              prompt_tokens_details: { cached_tokens: 8000 }
            }
          })}\n\n`,
          "data: [DONE]\n\n"
        ].join("")
        return new Response(sse, {
          status: 200,
          headers: { "content-type": "text/event-stream; charset=utf-8" }
        })
      }
    })

    const server = http.createServer(async (req, res) => {
      const chunks: Array<Buffer> = []
      for await (const chunk of req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
      }
      const rawWire = Buffer.concat(chunks)
      wireSeen.push({
        method: req.method ?? "GET",
        contentEncoding:
          typeof req.headers["content-encoding"] === "string"
            ? req.headers["content-encoding"]
            : null,
        decodedHeader:
          typeof req.headers["x-decoded-content-length"] === "string"
            ? req.headers["x-decoded-content-length"]
            : null,
        wireBytes: rawWire.byteLength
      })

      const url = `http://127.0.0.1:${(server.address() as { port: number }).port}${req.url ?? "/"}`
      const headers = new Headers()
      for (const [k, v] of Object.entries(req.headers)) {
        if (typeof v === "string") headers.set(k, v)
        else if (Array.isArray(v)) headers.set(k, v.join(", "))
      }
      const webReq = new Request(url, {
        method: req.method ?? "POST",
        headers,
        ...(req.method !== "GET" && req.method !== "HEAD" && req.method !== "OPTIONS"
          ? { body: new Uint8Array(rawWire) }
          : {})
      })
      const webRes = await handler(webReq)
      res.statusCode = webRes.status
      webRes.headers.forEach((v, k) => res.setHeader(k, v))
      const buf = Buffer.from(await webRes.arrayBuffer())
      res.end(buf)
    })

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
    const port = (server.address() as { port: number }).port
    const apiOrigin = `http://127.0.0.1:${port}`

    let capturedTurnStats: EngineTurnStats | undefined
    const events: Array<OpenAgentsEngineEvent> = []
    const engine = new OpenAgentsEngine({
      cwd: tmpDir,
      apiOrigin,
      databasePath: ":memory:",
      configDir: path.join(tmpDir, "opencode-cfg"),
      sessionsDir: path.join(tmpDir, "sessions"),
      storesDir: path.join(tmpDir, "stores"),
      searchDbPath: path.join(tmpDir, "search", "conversations.db"),
      projectsDir: path.join(tmpDir, "projects"),
      requireAuth: true,
      initialAuthHeader: null,
      enableRequestCompression: true,
      prewarmCooldownMs: 60_000,
      onEvent: (ev) => {
        events.push(ev)
        if (ev.kind === "ended" && ev.stats) {
          capturedTurnStats = ev.stats
        }
      }
    })

    try {
      // 1. Signed-out prewarm skips cleanly without throwing or hitting network
      const unauthWarm = await engine.prewarmInferenceConnection()
      expect(unauthWarm.warmed).toBe(false)
      expect(unauthWarm.skippedReason).toBe("unauthenticated")
      expect(wireSeen).toHaveLength(0)

      // 2. Local psionic model prewarm skips cleanly
      engine.setModel("psionic/inkling-2-mini")
      engine.setAuthHeader(makeWorkOsBearer())
      const localWarm = await engine.prewarmInferenceConnection()
      expect(localWarm.warmed).toBe(false)
      expect(localWarm.skippedReason).toBe("local_model")
      expect(wireSeen).toHaveLength(0)

      // 3. Switch back to Neon: first prewarm hits OPTIONS /api/v1/inference (204, zero tokens); immediate repeat hits cooldown
      engine.setModel("google/gemini-4-neon")
      const firstWarm = await engine.prewarmInferenceConnection()
      expect(firstWarm.warmed).toBe(true)
      expect(firstWarm.status).toBe(204)
      expect(wireSeen).toHaveLength(1)
      expect(wireSeen[0]?.method).toBe("OPTIONS")

      const secondWarm = await engine.prewarmInferenceConnection()
      expect(secondWarm.warmed).toBe(false)
      expect(secondWarm.skippedReason).toBe("cooldown")
      expect(wireSeen).toHaveLength(1)

      // 4. Offline prewarm fails gracefully without throwing
      const offlineEngine = new OpenAgentsEngine({
        cwd: tmpDir,
        apiOrigin: "http://127.0.0.1:1",
        databasePath: ":memory:",
        configDir: path.join(tmpDir, "offline-cfg"),
        initialAuthHeader: makeWorkOsBearer(),
        prewarmFetchImpl: async () => {
          throw new TypeError("fetch failed: ECONNREFUSED")
        }
      })
      const offlineWarm = await offlineEngine.prewarmInferenceConnection()
      expect(offlineWarm.warmed).toBe(false)
      expect(offlineWarm.skippedReason).toBe("offline")
      await offlineEngine.close()

      // 5. Real > 32 KiB prompt turn over OpenAgentsEngine -> compressed on wire with Content-Encoding: zstd!
      engine.setConversation("conv-zstd-e2e")
      const bigPrompt = `Summarize these diagnostic entries:\n${"ENTRY_LINE: latency_ms=12 status=ok module=inference_gateway\n".repeat(900)}`
      expect(Buffer.byteLength(bigPrompt, "utf8")).toBeGreaterThan(45 * 1024)

      await engine.sendPrompt(bigPrompt, { conversationId: "conv-zstd-e2e" })
      await engine.waitForIdle("conv-zstd-e2e")

      const postReqs = wireSeen.filter((w) => w.method === "POST")
      expect(postReqs.length).toBeGreaterThanOrEqual(1)
      const firstPost = postReqs[0]!
      expect(firstPost.contentEncoding).toBe("zstd")
      const declaredRaw = Number(firstPost.decodedHeader ?? "0")
      expect(declaredRaw).toBeGreaterThan(45 * 1024)
      expect(firstPost.wireBytes).toBeLessThan(declaredRaw / 4)

      expect(capturedTurnStats).toBeDefined()
      expect(capturedTurnStats?.requestRawBytes).toBe(declaredRaw)
      expect(capturedTurnStats?.requestWireBytes).toBe(firstPost.wireBytes)
      expect(capturedTurnStats?.compressMs).toBeGreaterThanOrEqual(0)
    } finally {
      await engine.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await dispose()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
