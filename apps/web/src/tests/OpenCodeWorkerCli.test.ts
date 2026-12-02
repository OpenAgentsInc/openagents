import { describe, expect, it } from "vitest"
import {
  buildVertexOpenAiChatCompletionsUrl,
  createVertexTokenManager,
  mintGcpAccessToken,
  parseInboundWireLine,
  resolveWorkerInferenceConfig
} from "../sandbox/opencode-worker-cli.ts"

describe("opencode-worker-cli", () => {
  it("builds Vertex AI OpenAI-compatible URLs for regional and global locations", () => {
    expect(buildVertexOpenAiChatCompletionsUrl("openagentsgemini", "us")).toBe(
      "https://aiplatform.us.rep.googleapis.com/v1/projects/openagentsgemini/locations/us/endpoints/openapi/chat/completions"
    )
    expect(buildVertexOpenAiChatCompletionsUrl("openagentsgemini", "global")).toBe(
      "https://aiplatform.googleapis.com/v1/projects/openagentsgemini/locations/global/endpoints/openapi/chat/completions"
    )
  })

  it("resolves BYO loopback proxy, Cloud Bearer, and Vertex ADC in priority order", () => {
    const byo = resolveWorkerInferenceConfig({
      OA_AGENT_BASE_URL: "http://127.0.0.1:8787/local/providers/anthropic",
      OPENROUTER_API_KEY: "proxy-secret",
      GOOGLE_CLOUD_PROJECT: "ignored-when-byo"
    })
    expect(byo.mode).toBe("byo_proxy")
    expect(byo.inferenceUrl).toBe("http://127.0.0.1:8787/local/providers/anthropic/chat/completions")
    expect(byo.initialAuthHeader).toBe("Bearer proxy-secret")

    const bearer = resolveWorkerInferenceConfig({
      OA_CLOUD_AUTH_HEADER: "Bearer oa-token",
      OA_INFERENCE_URL: "https://openagents.com/api/v1/inference"
    })
    expect(bearer.mode).toBe("cloud_bearer")
    expect(bearer.inferenceUrl).toBe("https://openagents.com/api/v1/inference")
    expect(bearer.initialAuthHeader).toBe("Bearer oa-token")

    const vertex = resolveWorkerInferenceConfig({
      GOOGLE_CLOUD_PROJECT: "openagentsgemini",
      GOOGLE_CLOUD_LOCATION: "us",
      GOOGLE_APPLICATION_CREDENTIALS: "/etc/oa-sandbox/adc-metadata.json"
    })
    expect(vertex.mode).toBe("vertex_adc")
    expect(vertex.inferenceUrl).toBe(
      "https://aiplatform.us.rep.googleapis.com/v1/projects/openagentsgemini/locations/us/endpoints/openapi/chat/completions"
    )
    expect(vertex.gcpProject).toBe("openagentsgemini")
    expect(vertex.gcpLocation).toBe("us")
  })

  it("parses mcworker-wire inbound JSON lines cleanly", () => {
    expect(parseInboundWireLine("")).toBeNull()
    expect(parseInboundWireLine("not json")).toBeNull()
    expect(parseInboundWireLine('{"stop":true}')).toEqual({ kind: "stop" })
    expect(parseInboundWireLine('{"interrupt":true,"resubmit":true}')).toEqual({
      kind: "interrupt",
      resubmit: true
    })
    expect(parseInboundWireLine('{"pinned":"hello"}')).toEqual({
      kind: "pinned",
      pinned: "hello"
    })
    expect(parseInboundWireLine('{"steer":"focus","id":"s1"}')).toEqual({
      kind: "steer",
      steer: "focus",
      id: "s1"
    })
    expect(parseInboundWireLine('{"answer":true,"ticket":4,"option":"allow_session"}')).toEqual({
      kind: "answer",
      answer: true,
      ticket: 4,
      option: "allow_session"
    })
    expect(parseInboundWireLine('{"op":"permit","ticket":7,"allow":true}')).toEqual({
      kind: "answer",
      answer: true,
      ticket: 7,
      option: undefined
    })
    expect(
      parseInboundWireLine(
        JSON.stringify({ recall: [{ task: "prior q", reply: "prior a" }] })
      )
    ).toEqual({
      kind: "recall",
      recall: [{ task: "prior q", reply: "prior a" }]
    })
    expect(
      parseInboundWireLine(
        JSON.stringify({
          task: "fix bug",
          cwd: "/workspace/abc",
          session: "sess-1",
          model: "google/gemini-4-neon",
          attachments: [
            { mimeType: "image/png", data: "AAAA", name: "shot.png" },
            { mime_type: "image/jpeg", data: "BBBB", name: "photo.jpg" }
          ]
        })
      )
    ).toEqual({
      kind: "task",
      task: "fix bug",
      cwd: "/workspace/abc",
      session: "sess-1",
      model: "google/gemini-4-neon",
      attachments: [
        { mimeType: "image/png", data: "AAAA", name: "shot.png" },
        { mimeType: "image/jpeg", data: "BBBB", name: "photo.jpg" }
      ]
    })
  })

  it("mints a GCP access token from the GCE metadata server when credentials file is empty", async () => {
    let seenUrl = ""
    let seenHeader: string | null = null
    const minted = await mintGcpAccessToken({
      credentialsPath: "/nonexistent/adc-metadata.json",
      metadataUrl: "http://metadata.example/token",
      fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
        seenUrl = String(url)
        seenHeader = new Headers(init?.headers).get("Metadata-Flavor")
        return new Response(
          JSON.stringify({ access_token: "ya29.test-token", expires_in: 1800 }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }) as typeof fetch
    })

    expect(seenUrl).toBe("http://metadata.example/token")
    expect(seenHeader).toBe("Google")
    expect(minted.accessToken).toBe("ya29.test-token")
    expect(minted.expiresAtMs).toBeGreaterThan(Date.now())
  })

  it("proactively refreshes Vertex ADC tokens well before expiry, dedups concurrent calls, and honors force=true on 401", async () => {
    let nowMs = 1_000_000
    let mintCalls = 0
    const refreshedHeaders: Array<string> = []

    const mgr = createVertexTokenManager({
      now: () => nowMs,
      mint: async () => {
        mintCalls += 1
        return {
          accessToken: `ya29.token-${mintCalls}`,
          expiresAtMs: nowMs + 30 * 60_000 // 30-minute GCE metadata TTL
        }
      },
      onRefreshed: (h) => {
        refreshedHeaders.push(h)
      }
    })

    // Initial mint + concurrent single-flight dedup
    const [h1, h2] = await Promise.all([mgr.getAuthHeader(), mgr.getAuthHeader()])
    expect(h1).toBe("Bearer ya29.token-1")
    expect(h2).toBe("Bearer ya29.token-1")
    expect(mintCalls).toBe(1)

    // At +15 min: still cached
    nowMs += 15 * 60_000
    expect(await mgr.getAuthHeader()).toBe("Bearer ya29.token-1")
    expect(mintCalls).toBe(1)

    // At +21 min (9 min left, inside 10-min proactive margin): proactively refreshes
    // BEFORE a 4-6 min reasoning step can run past the 30-min expiry!
    nowMs += 6 * 60_000
    expect(await mgr.getAuthHeader()).toBe("Bearer ya29.token-2")
    expect(mintCalls).toBe(2)

    // Forced refresh (e.g. reactive HTTP 401 ACCESS_TOKEN_EXPIRED) bypasses cache immediately
    expect(await mgr.getAuthHeader({ force: true })).toBe("Bearer ya29.token-3")
    expect(mintCalls).toBe(3)
    expect(refreshedHeaders).toEqual([
      "Bearer ya29.token-1",
      "Bearer ya29.token-2",
      "Bearer ya29.token-3"
    ])
  })
})
