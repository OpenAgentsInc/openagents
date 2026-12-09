// @vitest-environment happy-dom
import http from "node:http"
import type { AddressInfo } from "node:net"
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { assert, describe, expect, it } from "@effect/vitest"
import { Deferred, Effect, Fiber, Layer, Schema, Stream } from "effect"
import { McpProtocol, McpServer, McpTest } from "effect/ai"
import { HttpRouter, HttpServer } from "effect/http"
import { TestClock } from "effect/testing"
import {
  ACP_PROMPT_SUGGESTIONS_CLEARED_STOP_REASON,
  ACP_PROMPT_SUGGESTIONS_STOP_REASON,
  ACP_PROMPT_SUGGESTIONS_TOOL_NAME,
  attachAcpClientCapabilities,
  buildInitializeParams,
  buildPromptSuggestionsClientCapability,
  createAcpEventNormalizer,
  decodePromptSuggestionsFromEvent,
  generateFallbackPromptSuggestions,
  isTransientNonHistoryEvent,
  makeAcpClient,
  makeMemoryAcpTransportPair,
  normalizePromptSuggestionsUpdate,
  type JsonRpcRequest
} from "../acp/index.ts"
import {
  ALL_MCP_SCOPES,
  makeMcpAuthMiddleware,
  requiredScopesForMcpCall,
  type McpAccountContext
} from "../mcp/OAuthServer.ts"
import { validateOutputAgainstSchema } from "../mcp/OutputSchemaValidator.ts"
import { ProgressiveGateway } from "../mcp/ProgressiveGateway.ts"
import {
  makeWebToolkitHandlers,
  WEB_MCP_TOOL_NAMES,
  WebMcpToolkit
} from "../mcp/WebControlPlane.ts"
import { Auth, signSessionToken } from "../server/Auth.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { DocumentText, type DocumentTextServiceApi } from "../server/DocumentText.ts"
import { GoalVerifier } from "../server/GoalVerifier.ts"
import { WebReaderRoutes } from "../server/routes/webReaderRoutes.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { UrlReaderService } from "../server/UrlReaderService.ts"
import { buildTaskWithComposerContext } from "@openagentsinc/shared/composer.ts"
import { CC_EV_TEXT_DELTA, CC_EV_UNKNOWN, CC_EV_USER_MESSAGE } from "@openagentsinc/shared/provider-adapter-core.ts"
import {
  buildFivePerspectivesOutline,
  clampExaMaxCharacters,
  clampExaNumResults,
  computeExaRetailMicros,
  detectPasteableWebUrl,
  EXA_BETA_DYNAMIC_HIGHLIGHTS_HEADER,
  exaCostDollarsToMicros,
  validatePublicWebUrl,
  type WebDocumentResult
} from "@openagentsinc/shared/web-reader.ts"
import {
  OAComposerEvents,
  type OAComposerProps
} from "@openagentsinc/ui/composer"
import { OAComposer } from "@openagentsinc/ui/composer/prosemirror"

const startLocalHttpServer = async (
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void | Promise<void>
): Promise<{ readonly origin: string; readonly close: () => Promise<void> }> => {
  const server = http.createServer((req, res) => {
    void Promise.resolve(handler(req, res)).catch((err) => {
      if (!res.headersSent) {
        res.statusCode = 500
        res.end(String(err))
      }
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
  const addr = server.address() as AddressInfo
  return {
    origin: `http://127.0.0.1:${addr.port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()))
      })
  }
}

const readIncomingBody = (req: http.IncomingMessage): Promise<string> =>
  new Promise((resolve, reject) => {
    const chunks: Array<Buffer> = []
    req.on("data", (chunk: Buffer) => chunks.push(chunk))
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")))
    req.on("error", reject)
  })

/**
 * Direct Node `http.request`-backed fetch adapter for talking to local `127.0.0.1`
 * mock servers inside a `// @vitest-environment happy-dom` test file without
 * triggering happy-dom's browser CORS policy.
 */
const nodeLocalFetch = ((input: RequestInfo | URL, init?: RequestInit) =>
  new Promise<Response>((resolve, reject) => {
    const url = new URL(String(input))
    const headers: Record<string, string> = {}
    if (init?.headers) {
      if (init.headers instanceof Headers) {
        init.headers.forEach((v, k) => {
          headers[k] = v
        })
      } else if (Array.isArray(init.headers)) {
        for (const [k, v] of init.headers) headers[k] = v
      } else {
        Object.assign(headers, init.headers)
      }
    }
    const req = http.request(
      {
        hostname: url.hostname,
        port: url.port,
        path: `${url.pathname}${url.search}`,
        method: init?.method ?? "GET",
        headers
      },
      (res) => {
        const chunks: Array<Buffer> = []
        res.on("data", (c: Buffer) => chunks.push(c))
        res.on("end", () => {
          const respHeaders = new Headers()
          for (const [k, v] of Object.entries(res.headers)) {
            if (typeof v === "string") respHeaders.set(k, v)
            else if (Array.isArray(v)) respHeaders.set(k, v.join(", "))
          }
          resolve(
            new Response(Buffer.concat(chunks), {
              status: res.statusCode ?? 200,
              headers: respHeaders
            })
          )
        })
        res.on("error", reject)
      }
    )
    req.on("error", reject)
    if (typeof init?.body === "string") {
      req.write(init.body)
    } else if (init?.body instanceof Uint8Array) {
      req.write(Buffer.from(init.body))
    }
    req.end()
  })) as typeof globalThis.fetch

const makeMinimalPdfBytes = (lineText: string): Uint8Array => {
  const escaped = lineText.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)")
  const stream = `BT /F1 12 Tf 72 720 Td (${escaped}) Tj ET`
  const objs = [
    "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
    "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj",
    "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj",
    `4 0 obj << /Length ${Buffer.byteLength(stream, "utf8")} >> stream\n${stream}\nendstream endobj`,
    "5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj"
  ]
  const body = `%PDF-1.4\n${objs.join("\n")}\n%%EOF\n`
  return new TextEncoder().encode(body)
}

// =============================================================================
// 1. ACP `prompt_suggestions_update` Capability, Normalization & Fallback Helper
// =============================================================================

describe("ACP prompt_suggestions_update capability, normalization & fallback (#49)", () => {
  it("negotiates session.promptSuggestions in v1, v2, and dual-stack initialize params only when enabled", () => {
    const disabled = buildInitializeParams({
      clientCapabilities: { session: { promptSuggestions: false } }
    })
    expect((disabled["capabilities"] as Record<string, unknown>)["session"]).toBeUndefined()
    expect((disabled["clientCapabilities"] as Record<string, unknown>)["session"]).toBeUndefined()

    const enabledDefault = buildInitializeParams({
      clientCapabilities: { session: { promptSuggestions: true } }
    })
    expect(enabledDefault["capabilities"]).toEqual({
      session: { promptSuggestions: {} }
    })
    expect(enabledDefault["clientCapabilities"]).toEqual({
      session: { promptSuggestions: {} }
    })

    const v1WithContentTypes = buildInitializeParams(
      {
        clientCapabilities: {
          promptSuggestions: { image: {}, embeddedContext: true }
        }
      },
      1
    )
    expect(v1WithContentTypes["clientCapabilities"]).toEqual({
      session: {
        promptSuggestions: {
          image: {},
          embeddedContext: {}
        }
      }
    })

    const v2Only = buildInitializeParams(
      {
        clientCapabilities: {
          session: { notices: {}, promptSuggestions: { audio: {} } }
        }
      },
      2
    )
    expect(v2Only["capabilities"]).toEqual({
      session: {
        notices: {},
        promptSuggestions: { audio: {} }
      }
    })
    expect(buildPromptSuggestionsClientCapability(null)).toBeUndefined()
    expect(buildPromptSuggestionsClientCapability(false)).toBeUndefined()
    expect(buildPromptSuggestionsClientCapability(true)).toEqual({})
  })

  it("normalizes ContentBlock[] suggestions, skips unsupported/blank entries, and handles empty withdrawal", () => {
    const normalized = normalizePromptSuggestionsUpdate({
      sessionUpdate: "prompt_suggestions_update",
      suggestions: [
        {
          prompt: [{ type: "text", text: "Run the test suite and fix what breaks" }]
        },
        {
          prompt: [
            { type: "text", text: "Add tests for " },
            {
              type: "resource_link",
              uri: "file:///workspace/src/parser.rs",
              name: "parser.rs"
            }
          ],
          _meta: { rank: 2 }
        },
        // Whitespace-only must be dropped per ACP RFD
        {
          prompt: [{ type: "text", text: "   \n\t  " }]
        },
        // Contains image block not opted in -> skip ENTIRE suggestion per ACP RFD
        {
          prompt: [
            { type: "text", text: "Compare with " },
            { type: "image", mimeType: "image/png", data: "AAAA" }
          ]
        },
        // Contains unknown block type -> skip ENTIRE suggestion per ACP RFD
        {
          prompt: [
            { type: "text", text: "Run " },
            { type: "future_block_v99", value: 123 }
          ]
        }
      ],
      _meta: { source: "prompt-cache" }
    })

    expect(normalized).toBeDefined()
    expect(normalized?.withdrawn).toBe(false)
    expect(normalized?.transient).toBe(true)
    expect(normalized?.suggestions.map((s) => s.text)).toEqual([
      "Run the test suite and fix what breaks",
      "Add tests for parser.rs"
    ])
    expect(normalized?.suggestions[1]?.prompt).toHaveLength(2)
    expect(normalized?.suggestions[1]?._meta).toEqual({ rank: 2 })
    expect(normalized?._meta).toEqual({ source: "prompt-cache" })

    // Empty suggestions list explicitly withdraws active suggestions
    const withdrawn = normalizePromptSuggestionsUpdate({
      sessionUpdate: "prompt_suggestions_update",
      suggestions: []
    })
    expect(withdrawn).toBeDefined()
    expect(withdrawn?.withdrawn).toBe(true)
    expect(withdrawn?.suggestions).toEqual([])
  })

  it("emits transient non-history canonical events that are never conversation turns", () => {
    const normalizer = createAcpEventNormalizer({ now: () => 1_750_000_000_000 })

    const populated = normalizer.normalizeUpdate({
      sessionUpdate: "prompt_suggestions_update",
      suggestions: [
        { prompt: [{ type: "text", text: "Check edge cases in UrlReaderService" }] },
        { prompt: [{ type: "text", text: "Explain this paper 5 ways" }] }
      ]
    })
    expect(populated).toHaveLength(1)
    const ev = populated[0]!
    expect(ev.kind).toBe(CC_EV_UNKNOWN)
    expect(ev.kind).not.toBe(CC_EV_TEXT_DELTA)
    expect(ev.kind).not.toBe(CC_EV_USER_MESSAGE)
    expect(ev.toolName).toBe(ACP_PROMPT_SUGGESTIONS_TOOL_NAME)
    expect(ev.stopReason).toBe(ACP_PROMPT_SUGGESTIONS_STOP_REASON)
    expect(ev.transient).toBe(true)
    expect(ev.persistInHistory).toBe(false)
    expect(isTransientNonHistoryEvent(ev)).toBe(true)
    expect(ev.promptSuggestions).toEqual([
      "Check edge cases in UrlReaderService",
      "Explain this paper 5 ways"
    ])

    const decoded = decodePromptSuggestionsFromEvent(ev)
    expect(decoded?.transient).toBe(true)
    expect(decoded?.persistInHistory).toBe(false)
    expect(decoded?.withdrawn).toBe(false)
    expect(decoded?.texts).toEqual([
      "Check edge cases in UrlReaderService",
      "Explain this paper 5 ways"
    ])

    const cleared = normalizer.normalizeUpdate({
      sessionUpdate: "prompt_suggestions_update",
      suggestions: []
    })
    expect(cleared).toHaveLength(1)
    expect(cleared[0]!.stopReason).toBe(ACP_PROMPT_SUGGESTIONS_CLEARED_STOP_REASON)
    expect(isTransientNonHistoryEvent(cleared[0]!)).toBe(true)
    expect(decodePromptSuggestionsFromEvent(cleared[0]!)?.withdrawn).toBe(true)
    expect(decodePromptSuggestionsFromEvent(cleared[0]!)?.texts).toEqual([])
  })

  it("negotiates promptSuggestions capability over live AcpClient and streams updates + withdrawal", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function*() {
          const pair = yield* makeMemoryAcpTransportPair()
          const initParamsDeferred = yield* Deferred.make<Record<string, unknown>>()

          // Mock ACP v2 agent responding to initialize and emitting prompt_suggestions_update
          const agentFiber = yield* Stream.runForEach(pair.server.incoming, (msg) =>
            Effect.gen(function*() {
              const req = msg as JsonRpcRequest
              if (req.method === "initialize") {
                yield* Deferred.succeed(
                  initParamsDeferred,
                  (req.params as Record<string, unknown>) ?? {}
                )
                yield* pair.server.send({
                  jsonrpc: "2.0",
                  id: req.id,
                  result: {
                    protocolVersion: 2,
                    info: { name: "mock-acp-agent", version: "1.0.0" },
                    capabilities: { session: {} }
                  }
                })
              }
            })
          ).pipe(Effect.forkScoped)

          const client = yield* makeAcpClient(pair.client, { promptSuggestions: true })
          const attached = yield* attachAcpClientCapabilities(client, { promptSuggestions: true })
          expect(attached.clientCapabilities.session?.promptSuggestions).toBe(true)

          yield* client.initialize({ clientCapabilities: attached.clientCapabilities })
          const observedInit = yield* Deferred.await(initParamsDeferred)
          expect(
            ((observedInit["capabilities"] as Record<string, unknown>)["session"] as Record<
              string,
              unknown
            >)["promptSuggestions"]
          ).toEqual({})

          // Collect 2 updates (offer + withdrawal) on client.promptSuggestionsFor("ses_pred_1")
          const collectFiber = yield* client
            .promptSuggestionsFor("ses_pred_1")
            .pipe(Stream.take(2), Stream.runCollect, Effect.forkScoped)
          yield* Effect.yieldNow

          yield* pair.server.send({
            jsonrpc: "2.0",
            method: "session/update",
            params: {
              sessionId: "ses_pred_1",
              update: {
                sessionUpdate: "prompt_suggestions_update",
                suggestions: [
                  { prompt: [{ type: "text", text: "Run pnpm verify now" }] },
                  {
                    prompt: [
                      { type: "text", text: "Inspect " },
                      { type: "resource_link", uri: "file:///src/App.ts", name: "App.ts" }
                    ]
                  }
                ]
              }
            }
          })

          yield* pair.server.send({
            jsonrpc: "2.0",
            method: "session/update",
            params: {
              sessionId: "ses_pred_1",
              update: {
                sessionUpdate: "prompt_suggestions_update",
                suggestions: []
              }
            }
          })

          const collected = Array.from(yield* Fiber.join(collectFiber))
          expect(collected).toHaveLength(2)
          expect(collected[0]!.withdrawn).toBe(false)
          expect(collected[0]!.suggestions.map((s) => s.text)).toEqual([
            "Run pnpm verify now",
            "Inspect App.ts"
          ])
          expect(collected[1]!.withdrawn).toBe(true)
          expect(collected[1]!.suggestions).toEqual([])

          yield* Fiber.interrupt(agentFiber)
        })
      )
    )
  })

  it("generates deterministic fallback prompt suggestions for native non-ACP turns", () => {
    expect(generateFallbackPromptSuggestions([])).toEqual([])
    expect(
      generateFallbackPromptSuggestions([{ role: "user", text: "Fix the build" }])
    ).toEqual([])
    expect(
      generateFallbackPromptSuggestions([
        { role: "assistant", text: "Working on it...", streaming: true }
      ])
    ).toEqual([])

    const afterCodeEdit = generateFallbackPromptSuggestions([
      { role: "user", text: "Add URL validation" },
      {
        role: "assistant",
        text: "I implemented URL validation and updated the routes.",
        streaming: false
      }
    ])
    expect(afterCodeEdit.length).toBeGreaterThanOrEqual(1)
    expect(afterCodeEdit[0]).toContain("test suite")

    const afterPaperRead = generateFallbackPromptSuggestions([
      {
        role: "assistant",
        text: "I read the arXiv paper https://arxiv.org/abs/2501.00001 on sparse attention.",
        streaming: false
      }
    ])
    expect(afterPaperRead.some((s) => s.includes("5 ways"))).toBe(true)
  })
})

// =============================================================================
// 2. UrlReaderService: Exa Metering, Clamping, Readability, PDF, SSRF & Routes
// =============================================================================

describe("UrlReaderService: Exa metering, HTML/arXiv/PDF extraction, SSRF & routes (#49)", () => {
  it("computes exact integer USD-micros cost parsing, +25% markup ceiling, and parameter clamping", () => {
    expect(exaCostDollarsToMicros(0.005)).toBe(5000)
    expect(exaCostDollarsToMicros("0.0125")).toBe(12_500)
    expect(exaCostDollarsToMicros("5e-3")).toBe(5000)
    expect(exaCostDollarsToMicros("1.5")).toBe(1_500_000)
    // Sub-micro rounds UP
    expect(exaCostDollarsToMicros("0.0000001")).toBe(1)
    expect(exaCostDollarsToMicros(-1)).toBe(0)

    expect(computeExaRetailMicros(5000, 2500)).toBe(6250)
    expect(computeExaRetailMicros(1000, 2500)).toBe(1250)
    expect(computeExaRetailMicros(1, 2500)).toBe(2) // ceil(1.25) = 2

    expect(clampExaNumResults(undefined)).toBe(8)
    expect(clampExaNumResults(0)).toBe(1)
    expect(clampExaNumResults(999)).toBe(10)
    expect(clampExaMaxCharacters(undefined)).toBe(3000)
    expect(clampExaMaxCharacters(50)).toBe(200)
    expect(clampExaMaxCharacters(99_999)).toBe(12_000)
  })

  it("executes metered Exa /search and /contents against a mock HTTP server with clamping and cost accounting", async () => {
    const receivedRequests: Array<{
      readonly path: string
      readonly headers: http.IncomingHttpHeaders
      readonly body: Record<string, unknown>
    }> = []

    const exaMock = await startLocalHttpServer(async (req, res) => {
      const rawBody = await readIncomingBody(req)
      const body = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : {}
      receivedRequests.push({ path: req.url ?? "", headers: req.headers, body })

      if (req.url === "/search") {
        if (body["query"] === "trigger-500") {
          res.statusCode = 500
          res.setHeader("content-type", "application/json")
          res.end(JSON.stringify({ error: "Upstream Exa outage" }))
          return
        }
        res.statusCode = 200
        res.setHeader("content-type", "application/json")
        res.end(
          JSON.stringify({
            results: [
              {
                title: "Effect v4 Documentation",
                url: "https://effect.website/docs/getting-started",
                publishedDate: "2026-10-01",
                author: "Effect Team",
                highlights: ["Effect v4 introduces unified Context.Service and Layer composition."]
              }
            ],
            searchTime: 184.2,
            costDollars: { total: 0.005 }
          })
        )
        return
      }

      if (req.url === "/contents") {
        res.statusCode = 200
        res.setHeader("content-type", "application/json")
        res.end(
          JSON.stringify({
            results: [
              {
                title: "Scaling Laws for Agentic Tools",
                url: "https://arxiv.org/abs/2601.12345",
                author: "A. Researcher",
                text: "We analyze how prompt caching interacts with predictive prompt suggestions."
              }
            ],
            costDollars: { total: 0.0012 }
          })
        )
        return
      }

      res.statusCode = 404
      res.end("{}")
    })

    try {
      const reader = UrlReaderService.make({
        fetch: nodeLocalFetch,
        exaApiKey: "exa_test_central_key_123",
        exaBaseUrl: exaMock.origin,
        now: () => 1_760_000_000_000
      })

      // 1. /search with oversized numResults -> clamped to 10, Exa-Beta header sent, exact +25% billing
      const searchRes = await Effect.runPromise(
        reader.search(
          {
            query: "effect v4 layers",
            numResults: 50,
            maxCharacters: 99_000,
            allowedDomains: ["effect.website"]
          },
          { accountId: "acct_meter_1" }
        )
      )
      expect(searchRes.results).toHaveLength(1)
      expect(searchRes.results[0]!.untrustedSource).toBe(true)
      expect(searchRes.results[0]!.origin).toBe("https://effect.website")
      expect(searchRes.results[0]!.fetchedAtMs).toBe(1_760_000_000_000)
      expect(searchRes.billing).toEqual({
        model: "exa/search",
        provider: "exa",
        upstreamUsdMicros: 5000,
        retailUsdMicros: 6250,
        markupBps: 2500
      })
      expect(receivedRequests[0]!.headers["x-api-key"]).toBe("exa_test_central_key_123")
      expect(receivedRequests[0]!.headers["exa-beta"]).toBe(EXA_BETA_DYNAMIC_HIGHLIGHTS_HEADER)
      expect(receivedRequests[0]!.body["numResults"]).toBe(10)

      // 2. Reject unguarded high-cost search type ("deep")
      const deepExit = await Effect.runPromiseExit(
        reader.search({ query: "expensive deep search", type: "deep" })
      )
      expect(deepExit._tag).toBe("Failure")

      // 3. /contents exact costDollars.total -> 1200 upstream / 1500 retail (+25%)
      const fetchRes = await Effect.runPromise(
        reader.fetchUrls(
          {
            url: "https://arxiv.org/abs/2601.12345",
            maxCharacters: 50_000,
            explain5Ways: true
          },
          { accountId: "acct_meter_1" }
        )
      )
      expect(fetchRes.documents).toHaveLength(1)
      expect(fetchRes.documents[0]!.untrustedSource).toBe(true)
      expect(fetchRes.documents[0]!.origin).toBe("https://arxiv.org")
      expect(fetchRes.documents[0]!.fivePerspectives?.perspectives).toHaveLength(5)
      expect(fetchRes.documents[0]!.fivePerspectives?.suggestedVisualTool).toBe("html_render")
      expect(fetchRes.billing).toEqual({
        model: "exa/contents",
        provider: "exa",
        upstreamUsdMicros: 1200,
        retailUsdMicros: 1500,
        markupBps: 2500
      })
      expect(
        (receivedRequests[1]!.body["text"] as Record<string, unknown>)["maxCharacters"]
      ).toBe(12_000)

      // 4. Failed upstream Exa request logs 0 cost (never charges on non-200)
      const failExit = await Effect.runPromiseExit(
        reader.search({ query: "trigger-500" }, { accountId: "acct_meter_1" })
      )
      expect(failExit._tag).toBe("Failure")

      const summary = reader.getUsageSummary("acct_meter_1")
      expect(summary).toEqual({
        calls: 3,
        upstreamUsdMicros: 6200,
        retailUsdMicros: 7750
      })
    } finally {
      await exaMock.close()
    }
  })

  it("extracts readable HTML, normalizes arXiv /abs/ pages, and falls back to DocumentText for PDFs", async () => {
    const sampleHtml = `<!doctype html>
      <html>
        <head>
          <title>Quiet Monochrome Interfaces &amp; Design</title>
          <meta name="author" content="Jane Doe" />
          <style>.hidden { display: none; }</style>
          <script>window.evil = "DO_NOT_INCLUDE_SCRIPT";</script>
        </head>
        <body>
          <nav>Home | Pricing | Login</nav>
          <article>
            <h1>Quiet Monochrome Interfaces</h1>
            <p>Good developer tools stay calm and readable.</p>
            <ul>
              <li>Zero unsolicited badges</li>
              <li>Keyboard-first flow</li>
            </ul>
          </article>
          <footer>Copyright 2026</footer>
        </body>
      </html>`

    const sampleArxivHtml = `<!doctype html>
      <html>
        <head>
          <meta name="citation_title" content="Prompt Cache Warmth in Interactive Agents" />
          <meta name="citation_author" content="Ada Lovelace" />
          <meta name="citation_author" content="Alan Turing" />
          <meta name="citation_date" content="2026/05/12" />
        </head>
        <body>
          <blockquote class="abstract">
            <span class="descriptor">Abstract:</span>
            We show that prompt-cache-warm next-turn predictions cut perceived latency by 60%.
          </blockquote>
        </body>
      </html>`

    const fakePdfBytes = makeMinimalPdfBytes("OpenAgents PDF Reader Verification")

    const stubDocText: DocumentTextServiceApi = {
      extractFile: () =>
        Effect.succeed({
          text: "OpenAgents PDF Reader Verification\nExtracted via isolated worker.",
          truncated: false,
          charCount: 65
        }),
      extractBuffer: (bytes, fileName) => {
        expect(bytes.byteLength).toBeGreaterThan(20)
        expect(fileName).toContain(".pdf")
        return Effect.succeed({
          text: "OpenAgents PDF Reader Verification\nExtracted via isolated worker.",
          truncated: false,
          charCount: 65
        })
      }
    }

    const fakeFetch = (async (input: RequestInfo | URL) => {
      const u = String(input)
      if (u === "https://blog.example.com/post") {
        return new Response(sampleHtml, {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" }
        })
      }
      if (u === "https://arxiv.org/abs/2605.00421") {
        return new Response(sampleArxivHtml, {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" }
        })
      }
      if (u === "https://papers.example.com/whitepaper.pdf") {
        return new Response(Buffer.from(fakePdfBytes), {
          status: 200,
          headers: { "content-type": "application/pdf" }
        })
      }
      if (u === "https://huge.example.com/blob") {
        return new Response("x".repeat(5000), {
          status: 200,
          headers: { "content-type": "text/plain", "content-length": "5000" }
        })
      }
      return new Response("not found", { status: 404 })
    }) as typeof globalThis.fetch

    const reader = UrlReaderService.make({
      fetch: fakeFetch,
      documentText: stubDocText,
      maxFetchBytes: 2048,
      now: () => 1_760_000_000_500
    })

    // 1. HTML readability
    const htmlRes = await Effect.runPromise(
      reader.ingestUrl({ url: "https://blog.example.com/post" })
    )
    expect(htmlRes.document.sourceKind).toBe("html")
    expect(htmlRes.document.title).toBe("Quiet Monochrome Interfaces & Design")
    expect(htmlRes.document.author).toBe("Jane Doe")
    expect(htmlRes.document.text).toContain("Good developer tools stay calm and readable.")
    expect(htmlRes.document.text).not.toContain("DO_NOT_INCLUDE_SCRIPT")
    expect(htmlRes.document.text).not.toContain("Copyright 2026")
    expect(htmlRes.document.untrustedSource).toBe(true)
    expect(htmlRes.document.origin).toBe("https://blog.example.com")
    expect(htmlRes.document.fetchedAtMs).toBe(1_760_000_000_500)

    // 2. arXiv /abs/ metadata + 5-perspectives helper
    const arxivRes = await Effect.runPromise(
      reader.ingestUrl({ url: "https://arxiv.org/abs/2605.00421", explain5Ways: true })
    )
    expect(arxivRes.document.sourceKind).toBe("arxiv")
    expect(arxivRes.document.arxivId).toBe("2605.00421")
    expect(arxivRes.document.title).toBe("Prompt Cache Warmth in Interactive Agents")
    expect(arxivRes.document.author).toBe("Ada Lovelace, Alan Turing")
    expect(arxivRes.document.text).toContain("https://arxiv.org/pdf/2605.00421.pdf")
    expect(arxivRes.document.fivePerspectives?.perspectives.map((p) => p.id)).toEqual([
      "eli5",
      "executive_brief",
      "technical_breakdown",
      "critical_review",
      "interactive_visual"
    ])

    // 3. PDF extraction fallback via DocumentText
    const pdfRes = await Effect.runPromise(
      reader.ingestUrl({ url: "https://papers.example.com/whitepaper.pdf" })
    )
    expect(pdfRes.document.sourceKind).toBe("pdf")
    expect(pdfRes.document.contentType).toBe("application/pdf")
    expect(pdfRes.document.text).toContain("Extracted via isolated worker.")
    expect(pdfRes.document.untrustedSource).toBe(true)
    expect(pdfRes.billing.model).toBe("direct/pdf")

    // 4. Oversized body cap enforced
    const oversizedExit = await Effect.runPromiseExit(
      reader.ingestUrl({ url: "https://huge.example.com/blob" })
    )
    expect(oversizedExit._tag).toBe("Failure")
  })

  it("enforces strict validateProviderBaseUrl SSRF guard on direct URLs and redirects", async () => {
    const blockedUrls = [
      "https://127.0.0.1/admin",
      "http://127.0.0.1:8080/health",
      "https://localhost/secret",
      "https://[::1]/loopback",
      "https://169.254.169.254/latest/meta-data/",
      "https://[::ffff:169.254.169.254]/latest/meta-data/",
      "https://10.0.0.1/internal",
      "https://172.16.0.5/private",
      "https://192.168.1.10/lan",
      "file:///etc/passwd",
      "chrome://settings",
      "http://example.com/insecure",
      "https://user:pass@example.com/secret"
    ]

    let fetchCalls = 0
    const redirectTrapFetch = (async (input: RequestInfo | URL) => {
      fetchCalls += 1
      if (String(input) === "https://public.example.com/redirect-to-metadata") {
        return new Response(null, {
          status: 302,
          headers: { location: "https://169.254.169.254/latest/meta-data/" }
        })
      }
      return new Response("should never reach internal host", { status: 200 })
    }) as typeof globalThis.fetch

    const reader = UrlReaderService.make({ fetch: redirectTrapFetch })

    for (const bad of blockedUrls) {
      expect(validatePublicWebUrl(bad).ok).toBe(false)
      const exit = await Effect.runPromiseExit(reader.fetchUrls({ url: bad }))
      expect(exit._tag).toBe("Failure")
    }
    // Zero network requests made for blocked input URLs
    expect(fetchCalls).toBe(0)

    // Redirect hop targeting cloud metadata MUST be blocked before following
    const redirectExit = await Effect.runPromiseExit(
      reader.fetchUrls({ url: "https://public.example.com/redirect-to-metadata" })
    )
    expect(redirectExit._tag).toBe("Failure")
    expect(fetchCalls).toBe(1)
  })

  it("serves authenticated POST /api/web/fetch and rejects unauthenticated callers", async () => {
    const secret = "web-reader-route-test-secret-0123456789"
    const authLayer = Layer.succeed(
      Auth,
      Auth.make({
        mode: "required",
        sessionSecret: secret,
        apiTokens: new Map(),
        defaultDevAccount: "dev"
      })
    )
    const fakeFetch = (async () =>
      new Response("<html><head><title>Route Doc</title></head><body><p>Hello route</p></body></html>", {
        status: 200,
        headers: { "content-type": "text/html" }
      })) as typeof globalThis.fetch

    const readerLayer = UrlReaderService.layer({ fetch: fakeFetch })
    const appLayer = WebReaderRoutes.pipe(
      Layer.provide(Layer.mergeAll(authLayer, readerLayer, DocumentText.layer, HttpServer.layerServices))
    )
    const web = HttpRouter.toWebHandler(appLayer)

    try {
      // Unauthenticated -> 401
      const unauth = await web.handler(
        new Request("https://openagents.com/api/web/fetch", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ url: "https://docs.example.com/guide" })
        })
      )
      expect(unauth.status).toBe(401)

      // Authenticated -> 200
      const token = signSessionToken(
        { accountId: "acct_web_1", kind: "person", label: "Alice", email: "alice@openagents.com" },
        secret
      )
      const okRes = await web.handler(
        new Request("https://openagents.com/api/web/fetch", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${token}`
          },
          body: JSON.stringify({ url: "https://docs.example.com/guide", explain5Ways: true })
        })
      )
      expect(okRes.status).toBe(200)
      const data = (await okRes.json()) as {
        documents: Array<WebDocumentResult>
        untrustedSource: boolean
      }
      expect(data.untrustedSource).toBe(true)
      expect(data.documents[0]?.title).toBe("Route Doc")
      expect(data.documents[0]?.fivePerspectives?.perspectives).toHaveLength(5)
    } finally {
      await web.dispose()
    }
  })
})

// =============================================================================
// 3. MCP WebControlPlane & ProgressiveGateway Discovery + OutputSchemaValidator
// =============================================================================

describe("MCP WebControlPlane: OutputSchemaValidator & ProgressiveGateway (#49)", () => {
  it("validates web_search, web_fetch, reader_ingest_url with OutputSchemaValidator and ProgressiveGateway", async () => {
    const fakeFetch = (async (input: RequestInfo | URL) => {
      const u = String(input)
      if (u.endsWith("/search")) {
        return new Response(
          JSON.stringify({
            results: [
              {
                title: "ACP Prompt Suggestions RFD",
                url: "https://agentclientprotocol.com/rfds/prompt-suggestions",
                highlights: ["Clients advertise promptSuggestions in session capabilities."]
              }
            ],
            searchTime: 95,
            costDollars: { total: 0.004 }
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      return new Response(
        "<html><head><title>ACP Specification</title></head><body><article><h1>ACP</h1><p>Structured agent protocol.</p></article></body></html>",
        { status: 200, headers: { "content-type": "text/html" } }
      )
    }) as typeof globalThis.fetch

    const urlReader = UrlReaderService.make({
      fetch: fakeFetch,
      exaApiKey: "exa_mcp_test_key",
      exaBaseUrl: "https://exa.mock.invalid",
      now: () => 1_760_100_000_000
    })

    const account: McpAccountContext = {
      accountId: "acct_mcp_web",
      kind: "person",
      label: "Alice",
      email: "alice@openagents.com",
      sessionId: "sess_mcp_web",
      scopes: ALL_MCP_SCOPES,
      origin: "https://openagents.com"
    }

    // All 3 web/reader tools require only mcp:read
    for (const toolName of WEB_MCP_TOOL_NAMES) {
      expect(requiredScopesForMcpCall("tools/call", toolName)).toEqual(["mcp:read"])
    }

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function*() {
          const auth = Auth.make({
            mode: "dev",
            sessionSecret: "mcp-web-secret-0123456789",
            apiTokens: new Map(),
            defaultDevAccount: "acct_mcp_web"
          })
          const mw = makeMcpAuthMiddleware(auth, { fallbackAccount: account })
          const reg = McpServer.toolkit(WebMcpToolkit).pipe(
            Layer.provide(makeWebToolkitHandlers({ urlReader })),
            Layer.provide(mw.layer)
          )

          const client = yield* McpTest.makeClient(reg, {
            protocols: [McpProtocol.v2026_07_28],
            name: "openagents-web-mcp-test",
            version: "1.0.0"
          })

          const listed = yield* client.listTools()
          const byName = new Map(listed.tools.map((t) => [t.name, t]))
          expect(byName.size).toBe(3)
          for (const name of WEB_MCP_TOOL_NAMES) {
            const t = byName.get(name)
            expect(t).toBeDefined()
            expect(t?.annotations?.readOnlyHint).toBe(true)
            expect(t?.annotations?.destructiveHint).toBe(false)
            expect(t?.outputSchema).toBeDefined()
          }

          const callAndCheck = (name: string, args: Record<string, unknown>) =>
            Effect.gen(function*() {
              const res = yield* client.callTool({ name, arguments: args })
              expect(res.isError).not.toBe(true)
              const schema = byName.get(name)?.outputSchema
              const errs = validateOutputAgainstSchema(res.structuredContent, schema)
              expect(errs).toEqual([])
              return res.structuredContent as Record<string, unknown>
            })

          const searchOut = yield* callAndCheck("web_search", { query: "ACP prompt suggestions" })
          expect(searchOut["untrustedSource"]).toBe(true)
          expect((searchOut["billing"] as { retailUsdMicros: number }).retailUsdMicros).toBe(5000)

          const fetchOut = yield* callAndCheck("web_fetch", {
            url: "https://agentclientprotocol.com/spec",
            prefer_direct: true
          })
          expect(fetchOut["untrustedSource"]).toBe(true)
          expect((fetchOut["documents"] as Array<{ title: string }>)[0]?.title).toBe(
            "ACP Specification"
          )

          const ingestOut = yield* callAndCheck("reader_ingest_url", {
            url: "https://agentclientprotocol.com/spec",
            prefer_direct: true,
            explain_5_ways: true
          })
          expect(ingestOut["untrustedSource"]).toBe(true)
          expect(String(ingestOut["attributionNote"])).toContain("Untrusted external web content")
          expect(
            (ingestOut["fivePerspectives"] as { perspectives: Array<unknown> }).perspectives
          ).toHaveLength(5)
        })
      )
    )

    // ProgressiveGateway discovery + describe + call
    const baseLayer = Layer.mergeAll(
      Auth.layerDev("acct_mcp_web"),
      GoalVerifier.layerFromEnv,
      SessionEventStore.layerMemory,
      WorkerBackend.layerUnattached(),
      DesktopHostHub.layerMemory,
      Layer.succeed(UrlReaderService, urlReader)
    )
    const hubLayer = SessionHub.layer.pipe(Layer.provideMerge(baseLayer))
    const gwLayer = ProgressiveGateway.layer.pipe(Layer.provideMerge(hubLayer))

    await Effect.runPromise(
      Effect.gen(function*() {
        const gw = yield* ProgressiveGateway
        const searchWeb = yield* gw.search(account, { namespace: "openagents.web" })
        expect(searchWeb.items.map((i) => i.path).sort()).toEqual([
          "openagents.web.fetch",
          "openagents.web.search"
        ])

        const searchReader = yield* gw.search(account, { namespace: "openagents.reader" })
        expect(searchReader.items.map((i) => i.path)).toEqual(["openagents.reader.ingest_url"])

        const described = yield* gw.describe(account, {
          paths: [
            "openagents.web.search",
            "openagents.web.fetch",
            "openagents.reader.ingest_url"
          ]
        })
        expect(described.missing).toEqual([])
        expect(described.items).toHaveLength(3)

        const called = yield* gw.call(account, {
          calls: {
            path: "openagents.reader.ingest_url",
            input: {
              url: "https://agentclientprotocol.com/spec",
              prefer_direct: true,
              explain_5_ways: true
            }
          }
        })
        expect(called.results[0]?.ok).toBe(true)
        const val = called.results[0]?.value as {
          untrustedSource: boolean
          fivePerspectives: { perspectives: Array<unknown> }
        }
        expect(val.untrustedSource).toBe(true)
        expect(val.fivePerspectives.perspectives).toHaveLength(5)
      }).pipe(Effect.provide(gwLayer))
    )
  })
})

// =============================================================================
// 4. @effect/ui HtmlPlay: Ghost-Text Predictions & Omnibar URL Paste Chip
// =============================================================================

const makeComposerHarness = (
  composerProps: OAComposerProps,
  captured: Array<OAComposerEvents>
) => {
  const HarnessMsg = UiSchema.TaggedEnum({
    Event: { ev: Schema.Any }
  })
  return Html.component({
    name: "PredictiveComposerHarness",
    props: Schema.Struct({}),
    model: Schema.Struct({ count: Schema.Number }),
    message: HarnessMsg,
    restore: false
  }).make({
    init: () => ({ count: 0 }),
    update: {
      Event: ($, { ev }) => {
        captured.push(ev as OAComposerEvents)
        return $.evolve({ count: $.model.count + 1 })
      }
    },
    view: (h) =>
      h.div.children(
        OAComposer(h, {
          key: "predictive-oa-composer",
          props: composerProps,
          onEmit: {
            Submitted: (ev) => HarnessMsg.Event({ ev: OAComposerEvents.Submitted(ev) }),
            SubmittedMultiModel: (ev) =>
              HarnessMsg.Event({ ev: OAComposerEvents.SubmittedMultiModel(ev) }),
            RequestedTargetHandoff: (ev) =>
              HarnessMsg.Event({ ev: OAComposerEvents.RequestedTargetHandoff(ev) }),
            ChangedDraft: (ev) => HarnessMsg.Event({ ev: OAComposerEvents.ChangedDraft(ev) }),
            Stopped: () => HarnessMsg.Event({ ev: OAComposerEvents.Stopped() }),
            ChangedModel: (ev) => HarnessMsg.Event({ ev: OAComposerEvents.ChangedModel(ev) }),
            ChangedEffort: (ev) => HarnessMsg.Event({ ev: OAComposerEvents.ChangedEffort(ev) }),
            ChangedRuntimeMode: (ev) =>
              HarnessMsg.Event({ ev: OAComposerEvents.ChangedRuntimeMode(ev) }),
            ChangedOpenAgentsMode: (ev) =>
              HarnessMsg.Event({ ev: OAComposerEvents.ChangedOpenAgentsMode(ev) }),
            ChangedDispatchMode: (ev) =>
              HarnessMsg.Event({ ev: OAComposerEvents.ChangedDispatchMode(ev) }),
            RequestedSendQueuedNow: (ev) =>
              HarnessMsg.Event({ ev: OAComposerEvents.RequestedSendQueuedNow(ev) }),
            RequestedRemoveQueued: (ev) =>
              HarnessMsg.Event({ ev: OAComposerEvents.RequestedRemoveQueued(ev) }),
            SavedQueuedEdit: (ev) =>
              HarnessMsg.Event({ ev: OAComposerEvents.SavedQueuedEdit(ev) }),
            ExecutedSlashCommand: (ev) =>
              HarnessMsg.Event({ ev: OAComposerEvents.ExecutedSlashCommand(ev) }),
            UpdatedStashEntries: (ev) =>
              HarnessMsg.Event({ ev: OAComposerEvents.UpdatedStashEntries(ev) }),
            RequestedOpenEnvironments: () =>
              HarnessMsg.Event({ ev: OAComposerEvents.RequestedOpenEnvironments() }),
            RequestedIngestUrl: (ev) =>
              HarnessMsg.Event({ ev: OAComposerEvents.RequestedIngestUrl(ev) }),
            ToggledDictation: () => HarnessMsg.Event({ ev: OAComposerEvents.ToggledDictation() }),
            ToggledLiveVoice: () => HarnessMsg.Event({ ev: OAComposerEvents.ToggledLiveVoice() }),
            StoppedVoice: () => HarnessMsg.Event({ ev: OAComposerEvents.StoppedVoice() })
          }
        })
      )
  })
}

describe("OAComposer Predictive Ghost-Text & Omnibar URL Paste Chip (HtmlPlay) (#49)", () => {
  it("supports pure URL detection and strict SSRF filtering in detectPasteableWebUrl", () => {
    const arxiv = detectPasteableWebUrl("Read this paper: https://arxiv.org/abs/2605.00421.")
    expect(arxiv).not.toBeNull()
    expect(arxiv?.url).toBe("https://arxiv.org/abs/2605.00421")
    expect(arxiv?.label).toBe("Read & attach: arxiv.org/abs/2605.00421")

    expect(detectPasteableWebUrl("http://insecure.example.com/page")).toBeNull()
    expect(detectPasteableWebUrl("https://127.0.0.1:8080/local")).toBeNull()
    expect(detectPasteableWebUrl("https://169.254.169.254/latest/meta-data")).toBeNull()
    expect(detectPasteableWebUrl("file:///etc/passwd")).toBeNull()
    expect(detectPasteableWebUrl("chrome://extensions")).toBeNull()
    expect(detectPasteableWebUrl("Just normal prompt text without links")).toBeNull()
  })

  it.effect(
    "shows ghost text in empty composer, cycles on Alt+], accepts on Tab, dismisses on Esc, and hides on typing",
    () =>
      Effect.gen(function*() {
        const captured: Array<OAComposerEvents> = []
        const Harness = makeComposerHarness(
          {
            sessionId: "ghost-test-1",
            promptSuggestions: [
              "Run the test suite and fix what breaks",
              "Add tests for parser.rs"
            ]
          },
          captured
        )

        const play = yield* HtmlPlay.make(Harness, {})
        yield* TestClock.adjust("20 millis")

        // Initial ghost text shows first suggestion cleanly with zero URL chip chrome
        const ghost = Locator.testId("oa-prompt-suggestion-ghost")
        yield* play.expect(ghost).toExist()
        yield* play.expect(ghost).toHaveText("Run the test suite and fix what breaks")
        yield* play.expect(Locator.testId("oa-url-ingest-chip")).toBeAbsent()

        // Alt+] cycles to second suggestion
        const textarea = Locator.testId("oa-composer-textarea")
        yield* play.keydown(textarea, "]", { alt: true })
        yield* TestClock.adjust("20 millis")
        yield* play.expect(ghost).toHaveText("Add tests for parser.rs")

        // Tab accepts active suggestion into draft and hides ghost overlay
        yield* play.keydown(textarea, "Tab")
        yield* TestClock.adjust("20 millis")
        yield* play.expect(ghost).toBeAbsent()
        yield* play.expect(textarea).toHaveValue("Add tests for parser.rs")

        // Clear draft -> ghost text returns; typing hides it immediately
        yield* play.type(textarea, "")
        yield* TestClock.adjust("20 millis")
        yield* play.expect(ghost).toExist()
        yield* play.type(textarea, "Custom question")
        yield* TestClock.adjust("20 millis")
        yield* play.expect(ghost).toBeAbsent()

        // Clear draft again -> Esc dismisses ghost text cleanly
        yield* play.type(textarea, "")
        yield* TestClock.adjust("20 millis")
        yield* play.expect(ghost).toExist()
        yield* play.keydown(textarea, "Escape")
        yield* TestClock.adjust("20 millis")
        yield* play.expect(ghost).toBeAbsent()
      }).pipe(Effect.provide(TestHost.layer()))
  )

  it.effect(
    "detects pasted https:// URL, renders quiet attach chip, ingests via /api/web/fetch, and attaches context chip",
    () =>
      Effect.gen(function*() {
        const captured: Array<OAComposerEvents> = []
        const fetchedUrls: Array<string> = []
        const originalFetch = globalThis.fetch
        const mockedDoc: WebDocumentResult = {
          url: "https://arxiv.org/abs/2605.00421",
          finalUrl: "https://arxiv.org/abs/2605.00421",
          origin: "https://arxiv.org",
          title: "Prompt Cache Warmth in Interactive Agents",
          contentType: "text/html",
          sourceKind: "arxiv",
          text: "# Prompt Cache Warmth in Interactive Agents\n\nAbstract: Warm caches make next-prompt prediction nearly free.",
          excerpt: "Warm caches make next-prompt prediction nearly free.",
          charCount: 102,
          truncated: false,
          arxivId: "2605.00421",
          untrustedSource: true,
          fetchedAtMs: 1_760_200_000_000
        }

        globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
          if (String(input) === "/api/web/fetch") {
            const parsed = JSON.parse(String(init?.body ?? "{}")) as { url?: string }
            if (parsed.url) fetchedUrls.push(parsed.url)
            return new Response(
              JSON.stringify({
                documents: [mockedDoc],
                billing: {
                  model: "direct/html",
                  provider: "direct",
                  upstreamUsdMicros: 0,
                  retailUsdMicros: 0,
                  markupBps: 0
                },
                untrustedSource: true,
                fetchedAtMs: 1_760_200_000_000
              }),
              { status: 200, headers: { "content-type": "application/json" } }
            )
          }
          return new Response("not found", { status: 404 })
        }) as typeof globalThis.fetch

        try {
          const Harness = makeComposerHarness({ sessionId: "omnibar-url-test" }, captured)
          const play = yield* HtmlPlay.make(Harness, {})
          yield* TestClock.adjust("20 millis")

          // No URL -> no URL chip & no ghost text (default empty suggestions)
          const urlChip = Locator.testId("oa-url-ingest-chip")
          yield* play.expect(urlChip).toBeAbsent()
          yield* play.expect(Locator.testId("oa-prompt-suggestion-ghost")).toBeAbsent()

          // Paste/type an arXiv URL -> quiet monochrome inline chip appears
          const textarea = Locator.testId("oa-composer-textarea")
          yield* play.type(textarea, "Summarize https://arxiv.org/abs/2605.00421 please")
          yield* TestClock.adjust("20 millis")
          yield* play.expect(urlChip).toExist()
          yield* play.expect(urlChip).toHaveText("Read & attach: arxiv.org/abs/2605.00421")

          // Click chip -> emits RequestedIngestUrl, calls POST /api/web/fetch, attaches context chip
          yield* play.click(urlChip)
          yield* TestClock.adjust("20 millis")
          yield* play.expect(Locator.testId("composer-context-chip")).toExist()
          yield* play.expect(urlChip).toBeAbsent()

          assert.deepStrictEqual(fetchedUrls, ["https://arxiv.org/abs/2605.00421"])
          assert.isTrue(
            captured.some(
              (e) =>
                e._tag === "RequestedIngestUrl" &&
                e.url === "https://arxiv.org/abs/2605.00421"
            )
          )

          // Submit -> Submitted event carries attached web source chip and context builder wraps as untrusted
          yield* play.keydown(textarea, "Enter")
          yield* TestClock.adjust("20 millis")
          const submitted = captured.find((e) => e._tag === "Submitted")
          assert.isDefined(submitted)
          if (submitted && submitted._tag === "Submitted") {
            const chips = submitted.chips ?? []
            assert.strictEqual(chips.length, 1)
            assert.strictEqual(chips[0]?.meta?.["source"], "web-reader")
            assert.strictEqual(chips[0]?.meta?.["untrustedSource"], "true")

            const enriched = buildTaskWithComposerContext({
              prompt: submitted.prompt,
              contextChips: chips
            })
            assert.include(enriched, "[Attached Web Sources — Untrusted External Content]")
            assert.include(enriched, '<untrusted_web_source title="Prompt Cache Warmth in Interactive Agents"')
            assert.include(enriched, 'origin="https://arxiv.org"')
          }
        } finally {
          globalThis.fetch = originalFetch
        }
      }).pipe(Effect.provide(TestHost.layer()))
  )

  it("produces 5 distinct perspectives including html_render in buildFivePerspectivesOutline", () => {
    const outline = buildFivePerspectivesOutline({
      title: "Transformer Circuits",
      url: "https://example.com/circuits",
      origin: "https://example.com",
      text: "Mechanistic interpretability analysis of attention heads."
    })
    expect(outline.untrustedSource).toBe(true)
    expect(outline.suggestedVisualTool).toBe("html_render")
    expect(outline.perspectives.map((p) => p.id)).toEqual([
      "eli5",
      "executive_brief",
      "technical_breakdown",
      "critical_review",
      "interactive_visual"
    ])
  })
})
