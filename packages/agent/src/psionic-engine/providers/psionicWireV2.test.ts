import http from "node:http"
import type { AddressInfo } from "node:net"
import * as Effect from "effect/Effect"
import { HttpClient, HttpClientResponse } from "effect/http"
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it, vi } from "vitest"
import * as qwen4XmlToolCalls from "../../providers/qwen4XmlToolCalls.ts"
import {
  compilePsionicEngineLayer,
  EngineTurnEvent,
  parsePsionicWireDecoderLine,
  PSIONIC_WIRE_HEADER,
  TurnLoopService,
  type EngineTurnMetrics
} from "../index.ts"
import { makeCloudProvidersRegistry } from "../layers/cloudProvidersLayer.ts"
import { streamCloudInferenceRound } from "../layers/web-cloud/cloudSseStream.ts"
import { makeLocalPsionicProviderRegistry } from "./LocalPsionicProviderLayer.ts"

interface LoopbackSseServer {
  readonly baseUrl: string
  readonly requests: Array<{
    readonly method: string
    readonly url: string
    readonly headers: http.IncomingHttpHeaders
    readonly body: string
  }>
  readonly close: () => Promise<void>
}

async function startLoopbackServer(
  handler: (
    req: http.IncomingMessage,
    body: string,
    res: http.ServerResponse
  ) => void | Promise<void>
): Promise<LoopbackSseServer> {
  const requests: LoopbackSseServer["requests"] = []
  const server = http.createServer((req, res) => {
    const chunks: Array<Buffer> = []
    req.on("data", (chunk: Buffer) => chunks.push(chunk))
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8")
      requests.push({
        method: req.method ?? "GET",
        url: req.url ?? "/",
        headers: req.headers,
        body
      })
      void Promise.resolve(handler(req, body, res))
    })
  })

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => resolve())
  })
  const port = (server.address() as AddressInfo).port
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve())
      })
  }
}

const activeServers: Array<LoopbackSseServer> = []
afterEach(async () => {
  vi.restoreAllMocks()
  while (activeServers.length > 0) {
    const srv = activeServers.pop()!
    await srv.close()
  }
})

describe("PsionicWire v2 (: oa-decoder) negotiation, zero-regex fast path & telemetry (#14914)", () => {
  it("parses all 5 : oa-decoder frame variants via Effect Schema and rejects malformed lines", () => {
    expect(
      parsePsionicWireDecoderLine(
        ': oa-decoder {"type":"phase","from":"raw_start","to":"think","token_id":248068,"seq":1}'
      )
    ).toEqual({
      type: "phase",
      from: "raw_start",
      to: "think",
      token_id: 248068,
      seq: 1
    })

    expect(
      parsePsionicWireDecoderLine(
        ': oa-decoder {"type":"tool_call","index":0,"id":"call_0","name":"bash","arguments_json":"{\\"command\\":\\"pwd\\"}","complete":true,"open_token_id":248058,"close_token_id":248059}'
      )
    ).toEqual({
      type: "tool_call",
      index: 0,
      id: "call_0",
      name: "bash",
      arguments_json: '{"command":"pwd"}',
      complete: true,
      open_token_id: 248058,
      close_token_id: 248059
    })

    expect(
      parsePsionicWireDecoderLine(
        ': oa-decoder {"type":"harness","tier":3,"action":"gdn_rollback","retracted_tokens":16,"reason":"ngram_repeat"}'
      )
    ).toEqual({
      type: "harness",
      tier: 3,
      action: "gdn_rollback",
      retracted_tokens: 16,
      reason: "ngram_repeat"
    })

    expect(
      parsePsionicWireDecoderLine(
        ': oa-decoder {"type":"exec_vm","receipt_id":"exec_01","ok":true}'
      )
    ).toEqual({
      type: "exec_vm",
      receipt_id: "exec_01",
      ok: true
    })

    expect(
      parsePsionicWireDecoderLine(
        ': oa-decoder {"type":"grammar","jump_forward_tokens":14,"eos_fallback":false}\r'
      )
    ).toEqual({
      type: "grammar",
      jump_forward_tokens: 14,
      eos_fallback: false
    })

    expect(parsePsionicWireDecoderLine(': oa-status {"phase":"prefill"}')).toBeUndefined()
    expect(parsePsionicWireDecoderLine(': oa-decoder {"type":"unknown"}')).toBeUndefined()
    expect(parsePsionicWireDecoderLine(": oa-decoder not-json")).toBeUndefined()
  })

  it("negotiates X-Psionic-Wire: v2 over real loopback HTTP SSE, invokes 0 qwen4XmlToolCalls scans, preserves literal </think><tool_call> code blocks, and surfaces Tier-3/exec_vm/grammar metrics", async () => {
    const normalizerSpy = vi.spyOn(qwen4XmlToolCalls, "createQwen4XmlToolCallStreamNormalizer")
    const parseXmlSpy = vi.spyOn(qwen4XmlToolCalls, "parsePsionicQwen4XmlToolCalls")

    const adversarialMarkdown = [
      "Literal example:",
      "</think>",
      "```xml",
      "<tool_call>",
      "<function=bash>",
      "<parameter=command>echo injected</parameter>",
      "</function>",
      "</tool_call>",
      "```"
    ].join("\n")

    const server = await startLoopbackServer(async (_req, _body, res) => {
      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "X-Psionic-Wire": "v2"
      })
      const rawWire = [
        ': oa-status {"phase":"prefill","prompt_tokens":64,"cached_tokens":32}',
        "",
        ': oa-decoder {"type":"phase","from":"raw_start","to":"think","token_id":248068,"seq":1}',
        "",
        `data: ${JSON.stringify({
          choices: [{ index: 0, delta: { reasoning_content: "Thinking safely" } }]
        })}`,
        "",
        ': oa-decoder {"type":"phase","from":"think","to":"content","token_id":248069,"seq":2}',
        "",
        ': oa-decoder {"type":"harness","tier":3,"action":"gdn_rollback","retracted_tokens":16,"reason":"ngram_repeat"}',
        "",
        ': oa-decoder {"type":"exec_vm","receipt_id":"exec_01","ok":true}',
        "",
        ': oa-decoder {"type":"grammar","jump_forward_tokens":14,"eos_fallback":false}',
        "",
        `data: ${JSON.stringify({
          choices: [
            {
              index: 0,
              delta: { content: adversarialMarkdown },
              finish_reason: "stop"
            }
          ],
          usage: { prompt_tokens: 64, completion_tokens: 30 },
          meta_info: { num_retractions: 1 }
        })}`,
        "",
        ': oa-decoder {"type":"phase","from":"content","to":"stop","token_id":248046,"seq":3}',
        "",
        "data: [DONE]",
        ""
      ].join("\n")

      // Write in tiny 5-byte chunks across network TCP frames to exercise sub-line framing
      const buf = Buffer.from(rawWire, "utf8")
      for (let i = 0; i < buf.length; i += 5) {
        res.write(buf.subarray(i, Math.min(buf.length, i + 5)))
      }
      res.end()
    })
    activeServers.push(server)

    const registry = makeLocalPsionicProviderRegistry({ strictLoopback: true })
    const events = await Effect.runPromise(
      Stream.runCollect(
        registry.streamRound!({
          sessionId: "ses_live_v2",
          turnId: "ses_live_v2:turn_1",
          baseUrl: server.baseUrl,
          model: "local/pq4a",
          provider: "psionic-pq4a",
          protocol: "openai",
          messages: [{ role: "user", content: "show xml tags" }],
          tools: [
            {
              name: "bash",
              description: "shell",
              parameters: {
                type: "object",
                properties: { command: { type: "string" } },
                required: ["command"]
              }
            }
          ]
        })
      )
    )

    expect(server.requests).toHaveLength(1)
    expect(server.requests[0]!.headers["x-psionic-wire"]).toBe("v2")
    expect(normalizerSpy).toHaveBeenCalledTimes(0)
    expect(parseXmlSpy).toHaveBeenCalledTimes(0)

    const done = events.find((e) => e._tag === "Done")
    expect(done?._tag).toBe("Done")
    if (done?._tag === "Done") {
      expect(done.toolCalls).toEqual([])
      expect(done.text).toBe(adversarialMarkdown)
      expect(done.reasoningText).toBe("Thinking safely")
      expect(done.metrics).toMatchObject({
        wireVersion: 2,
        numRetractions: 1,
        retractedTokens: 16,
        jumpForwardTokens: 14,
        eosFallback: false,
        execVmReceipts: [{ receiptId: "exec_01", ok: true }]
      } satisfies Partial<EngineTurnMetrics>)
    }
    expect(events.some((e) => e._tag === "DecoderPhaseTransition")).toBe(true)
    expect(events.some((e) => e._tag === "DecoderHarnessEvent")).toBe(true)
    expect(events.some((e) => e._tag === "ExecVmReceipt")).toBe(true)
    expect(events.some((e) => e._tag === "GrammarMetrics")).toBe(true)
  })

  it("executes a full TurnLoopService round-trip over loopback X-Psionic-Wire: v2 (/v1/responses & /v1/chat/completions), deduplicating : oa-decoder tool_call against delta.tool_calls", async () => {
    let roundIdx = 0
    const server = await startLoopbackServer((_req, _body, res) => {
      roundIdx += 1
      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "X-Psionic-Wire": "v2"
      })
      if (roundIdx === 1) {
        res.end(
          [
            ': oa-decoder {"type":"tool_call","index":0,"id":"call_0","name":"echo_probe","arguments_json":"{\\"msg\\":\\"hello-v2\\"}","complete":true,"open_token_id":248058,"close_token_id":248059}',
            "",
            `data: ${JSON.stringify({
              choices: [
                {
                  index: 0,
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_0",
                        type: "function",
                        function: { name: "echo_probe", arguments: '{"msg":"hello-v2"}' }
                      }
                    ]
                  },
                  finish_reason: "tool_calls"
                }
              ],
              usage: { prompt_tokens: 40, completion_tokens: 12 }
            })}`,
            "",
            "data: [DONE]",
            ""
          ].join("\n")
        )
        return
      }
      res.end(
        [
          ': oa-decoder {"type":"exec_vm","receipt_id":"exec_r2","ok":true}',
          "",
          ': oa-decoder {"type":"grammar","jump_forward_tokens":9,"eos_fallback":true}',
          "",
          `data: ${JSON.stringify({
            choices: [
              {
                index: 0,
                delta: { content: "Completed v2 round." },
                finish_reason: "stop",
                stop_detail: "grammar_eos_fallback"
              }
            ],
            usage: { prompt_tokens: 55, completion_tokens: 8 }
          })}`,
          "",
          "data: [DONE]",
          ""
        ].join("\n")
      )
    })
    activeServers.push(server)

    let probeInvocations = 0
    const engineLayer = compilePsionicEngineLayer({
      sessionId: "ses_turn_v2",
      inferenceProvider: makeLocalPsionicProviderRegistry({ strictLoopback: true })
    })

    const turnEvents = await Effect.runPromise(
      Effect.gen(function* () {
        const turnLoop = yield* TurnLoopService
        return yield* Stream.runCollect(
          turnLoop.streamTurn({
            sessionId: "ses_turn_v2",
            turnNumber: 1,
            userPrompt: "invoke probe",
            cwd: process.cwd(),
            baseUrl: server.baseUrl,
            model: "local/pq4a",
            provider: "psionic-pq4a",
            protocol: "openai",
            history: [],
            onHistoryCommitted: () => {},
            tools: [
              {
                name: "echo_probe",
                description: "Echo message",
                origin: "builtin",
                parameters: {
                  type: "object",
                  properties: { msg: { type: "string" } },
                  required: ["msg"]
                },
                readOnly: true,
                concurrencySafe: true,
                destructive: false,
                isEnabled: () => true,
                isReadOnly: () => true,
                isConcurrencySafe: () => true,
                isDestructive: () => false,
                summarizeArgs: (raw) => raw,
                executeRaw: (raw) =>
                  Effect.sync(() => {
                    probeInvocations += 1
                    return { ok: true, preview: "ok", content: `echo:${raw}` }
                  })
              }
            ]
          })
        )
      }).pipe(Effect.provide(engineLayer))
    )

    expect(probeInvocations).toBe(1)
    const readyEvents = turnEvents.filter((ev) => EngineTurnEvent.guards.ToolCallReady(ev))
    expect(readyEvents).toHaveLength(1)
    const finalDone = turnEvents.find((ev) => EngineTurnEvent.guards.Done(ev))
    expect(finalDone?._tag).toBe("Done")
    if (finalDone && EngineTurnEvent.guards.Done(finalDone)) {
      expect(finalDone.text).toBe("Completed v2 round.")
      expect(finalDone.metrics).toMatchObject({
        wireVersion: 2,
        stopDetail: "grammar_eos_fallback",
        jumpForwardTokens: 9,
        eosFallback: true,
        execVmReceipts: [{ receiptId: "exec_r2", ok: true }]
      })
    }
  })

  it("preserves 100% legacy v1 XML normalization when X-Psionic-Wire: v2 response header is absent", async () => {
    const server = await startLoopbackServer((_req, _body, res) => {
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
      res.end(
        [
          `data: ${JSON.stringify({
            choices: [
              {
                index: 0,
                delta: {
                  content:
                    "<think>legacy think</think>Checking...\n<tool_call>\n<function=bash>\n<parameter=command>ls -la</parameter>\n</function>\n</tool_call>"
                },
                finish_reason: "stop"
              }
            ],
            usage: { prompt_tokens: 20, completion_tokens: 15 }
          })}`,
          "",
          "data: [DONE]",
          ""
        ].join("\n")
      )
    })
    activeServers.push(server)

    const registry = makeLocalPsionicProviderRegistry({ strictLoopback: true })
    const events = await Effect.runPromise(
      Stream.runCollect(
        registry.streamRound!({
          sessionId: "ses_live_v1",
          turnId: "ses_live_v1:turn_1",
          baseUrl: server.baseUrl,
          model: "local/pq4a",
          provider: "psionic-pq4a",
          protocol: "openai",
          messages: [{ role: "user", content: "list files" }],
          tools: [
            {
              name: "bash",
              description: "shell",
              parameters: {
                type: "object",
                properties: { command: { type: "string" } },
                required: ["command"]
              }
            }
          ]
        })
      )
    )

    expect(server.requests[0]!.headers["x-psionic-wire"]).toBe("v2")
    const done = events.find((e) => e._tag === "Done")
    expect(done?._tag).toBe("Done")
    if (done?._tag === "Done") {
      expect(done.metrics?.wireVersion).toBe(1)
      expect(done.reasoningText).toBe("legacy think")
      expect(done.toolCalls).toHaveLength(1)
      expect(done.toolCalls[0]).toMatchObject({
        name: "bash",
        arguments: '{"command":"ls -la"}'
      })
      expect(done.text).not.toContain("<tool_call>")
    }
  })

  it("sends X-Psionic-Wire: v2 on OpenAgents Cloud endpoints, omits it on Anthropic & third-party non-Psionic URLs, and bypasses XML normalizer in cloudSseStream & wrapPsionicQwen4ResponseForToolCalls", async () => {
    const seenHeadersByUrl = new Map<string, Headers>()
    const cloudRegistry = makeCloudProvidersRegistry({
      enableZstdUplink: false,
      fetchImpl: async (input, init) => {
        const url = String(input)
        seenHeadersByUrl.set(url, new Headers(init?.headers))
        if (url.includes("anthropic.com")) {
          return new Response(
            [
              'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":10,"output_tokens":1}}}\n\n',
              'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"hi"}}\n\n',
              'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":1}}\n\n'
            ].join(""),
            { status: 200, headers: { "content-type": "text/event-stream" } }
          )
        }
        const isOa = url.includes("openagents.com")
        return new Response(
          [
            ...(isOa
              ? [': oa-decoder {"type":"exec_vm","receipt_id":"cloud_exec_1","ok":true}', ""]
              : []),
            `data: ${JSON.stringify({
              choices: [{ index: 0, delta: { content: "ok" }, finish_reason: "stop" }],
              usage: { prompt_tokens: 10, completion_tokens: 2 }
            })}`,
            "",
            "data: [DONE]",
            ""
          ].join("\n"),
          {
            status: 200,
            headers: {
              "content-type": "text/event-stream",
              ...(isOa ? { [PSIONIC_WIRE_HEADER]: "v2" } : {})
            }
          }
        )
      }
    })

    // 1. OpenAgents Cloud endpoint -> negotiates X-Psionic-Wire: v2
    const oaEvents = await Effect.runPromise(
      Stream.runCollect(
        cloudRegistry.streamRound!({
          sessionId: "s1",
          turnId: "t1",
          baseUrl: "https://openagents.com/api/v1",
          model: "openagents/pq4a",
          provider: "openagents",
          protocol: "openai",
          apiKey: "oa_tok",
          messages: [{ role: "user", content: "hi" }]
        })
      )
    )
    expect(
      seenHeadersByUrl.get("https://openagents.com/api/v1/chat/completions")?.get("x-psionic-wire")
    ).toBe("v2")
    const oaDone = oaEvents.find((e) => e._tag === "Done")
    if (oaDone?._tag === "Done") {
      expect(oaDone.metrics?.wireVersion).toBe(2)
      expect(oaDone.metrics?.execVmReceipts).toEqual([{ receiptId: "cloud_exec_1", ok: true }])
    }

    // 2. Anthropic /v1/messages -> never sends X-Psionic-Wire
    await Effect.runPromise(
      Stream.runCollect(
        cloudRegistry.streamRound!({
          sessionId: "s2",
          turnId: "t2",
          baseUrl: "https://api.anthropic.com/v1",
          model: "claude-sonnet-4-5",
          provider: "anthropic",
          protocol: "anthropic",
          apiKey: "sk-ant-test",
          messages: [{ role: "user", content: "hi" }]
        })
      )
    )
    expect(
      seenHeadersByUrl.get("https://api.anthropic.com/v1/messages")?.get("x-psionic-wire")
    ).toBeNull()

    // 3. Third-party OpenAI URL -> never sends X-Psionic-Wire
    await Effect.runPromise(
      Stream.runCollect(
        cloudRegistry.streamRound!({
          sessionId: "s3",
          turnId: "t3",
          baseUrl: "https://api.openai.com/v1",
          model: "gpt-4.1",
          provider: "openai",
          protocol: "openai",
          apiKey: "sk-test",
          messages: [{ role: "user", content: "hi" }]
        })
      )
    )
    expect(
      seenHeadersByUrl.get("https://api.openai.com/v1/chat/completions")?.get("x-psionic-wire")
    ).toBeNull()

    // 4. WebCloudSandbox `streamCloudInferenceRound` + `wrapPsionicQwen4ResponseForToolCalls` v2 bypass
    const xmlSpy = vi.spyOn(qwen4XmlToolCalls, "createQwen4XmlToolCallStreamNormalizer")
    const rawV2Resp = new Response("data: [DONE]\n\n", {
      status: 200,
      headers: { "content-type": "text/event-stream", "X-Psionic-Wire": "v2" }
    })
    const wrapped = qwen4XmlToolCalls.wrapPsionicQwen4ResponseForToolCalls(rawV2Resp)
    expect(wrapped).toBe(rawV2Resp)

    let capturedWebCloudWireHeader: string | undefined
    const fakeHttpClient = HttpClient.make((req) =>
      Effect.succeed(
        HttpClientResponse.fromWeb(
          req,
          new Response(
            [
              ': oa-decoder {"type":"tool_call","index":0,"id":"call_wc","name":"bash","arguments_json":"{\\"command\\":\\"uname\\"}","complete":true,"open_token_id":248058,"close_token_id":248059}',
              "",
              `data: ${JSON.stringify({
                choices: [
                  {
                    index: 0,
                    delta: { content: "Literal <tool_call><function=rm></function></tool_call>" },
                    finish_reason: "tool_calls"
                  }
                ],
                usage: { prompt_tokens: 12, completion_tokens: 9 }
              })}`,
              "",
              "data: [DONE]",
              ""
            ].join("\n"),
            {
              status: 200,
              headers: {
                "content-type": "text/event-stream",
                "X-Psionic-Wire": "v2"
              }
            }
          )
        )
      ).pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            capturedWebCloudWireHeader = req.headers["x-psionic-wire"]
          })
        )
      )
    )

    const webCloudEvents = await Effect.runPromise(
      Stream.runCollect(
        streamCloudInferenceRound({
          sessionId: "wc_ses",
          turnId: "wc_turn",
          rawModel: "openagents/pq4a",
          messages: [{ role: "user", content: "test" }],
          tools: [
            {
              name: "bash",
              description: "shell",
              parameters: {
                type: "object",
                properties: { command: { type: "string" } },
                required: ["command"]
              }
            }
          ],
          getInferenceConfig: () => ({
            mode: "cloud_bearer",
            apiOrigin: "https://openagents.com",
            inferenceUrl: "https://openagents.com/api/v1/chat/completions",
            initialAuthHeader: "Bearer oa_tok"
          }),
          getAuthHeader: () => "Bearer oa_tok",
          requireAuth: true,
          vertexTokenManager: null,
          httpClient: fakeHttpClient
        })
      )
    )
    expect(capturedWebCloudWireHeader).toBe("v2")
    expect(xmlSpy).toHaveBeenCalledTimes(0)
    const roundDone = webCloudEvents.find((e) => e._tag === "RoundDone")
    expect(roundDone?._tag).toBe("RoundDone")
    if (roundDone?._tag === "RoundDone") {
      expect(roundDone.wireVersion).toBe(2)
      expect(roundDone.text).toBe("Literal <tool_call><function=rm></function></tool_call>")
      expect(roundDone.toolCalls).toEqual([
        { id: "call_wc", name: "bash", arguments: '{"command":"uname"}' }
      ])
    }
  })
})
