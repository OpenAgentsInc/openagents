import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import readline from "node:readline"
import { PassThrough } from "node:stream"
import { Effect } from "effect"
import { HttpClientResponse } from "effect/http"
import { describe, expect, it } from "vitest"
import * as SimulationNetwork from "@openagentsinc/agent/testing/simulationNetwork.ts"
import { reduceWorkerEventToSnapshot } from "@openagentsinc/shared/desktop-bridge.ts"
import { parseWorkerLine, type SessionSnapshot } from "@openagentsinc/shared/wire.ts"
import {
  buildVertexOpenAiChatCompletionsUrl,
  buildWorkerCliAuthStatus,
  createVertexTokenManager,
  mintGcpAccessToken,
  parseInboundWireLine,
  resolveWorkerInferenceConfig,
  runOpenCodeWorkerCli
} from "../sandbox/opencode-worker-cli.ts"
import { probeOpenCodeAuth, spawnOpenCodeWorker } from "../server/OpenCodeWorkerProcess.ts"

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

  it("executes full NDJSON round-trip (ready, turn, thought, command, subagent, diff, permit -> answer, stats, ended, interrupt, stop) on PsionicEngine ServerFetch", async () => {
    const ws = await fsp.mkdtemp(path.join(os.tmpdir(), "oa-worker-cli-ndjson-"))
    try {
      const authStatus = buildWorkerCliAuthStatus({
        OA_CLOUD_TOKEN: "oa-token-1",
        OA_INFERENCE_URL: "https://cloud.example/api/v1/inference"
      })
      expect(authStatus).toEqual({
        ready: true,
        binary: "psionic-engine",
        source: "cloud_bearer",
        label: "PsionicEngine · Gemini 4 Neon"
      })

      const probed = Effect.runSync(
        probeOpenCodeAuth({ OA_CLOUD_TOKEN: "oa-token-1" })
      )
      expect(probed.binary).toBe("psionic-engine")
      expect(probed.ready).toBe(true)

      const inferenceUrl = "https://cloud.example/api/v1/inference"
      let stepIdx = 0
      const makeSse = (payloads: ReadonlyArray<Record<string, unknown>>): string =>
        [...payloads.map((p) => `data: ${JSON.stringify(p)}\n`), "data: [DONE]\n"].join("\n")

      const sim = SimulationNetwork.makeSync([
        {
          match: (request, url) => {
            if (request.method !== "POST" || url.origin + url.pathname !== inferenceUrl) {
              return undefined
            }
            const cur = stepIdx
            stepIdx += 1
            let sseBody = ""
            if (cur === 0) {
              // Parent round 1: thought + gated write + bash + subagent task
              sseBody = makeSse([
                {
                  id: "c1",
                  model: "google/gemini-4-neon",
                  choices: [
                    {
                      index: 0,
                      delta: {
                        reasoning_content: "Planning gated write and subagent.",
                        tool_calls: [
                          {
                            index: 0,
                            id: "tc_write",
                            type: "function",
                            function: {
                              name: "write",
                              arguments: JSON.stringify({
                                filePath: "cli-out.txt",
                                content: "hello-ndjson\n"
                              })
                            }
                          },
                          {
                            index: 1,
                            id: "tc_bash",
                            type: "function",
                            function: {
                              name: "bash",
                              arguments: JSON.stringify({ command: "printf 'cli-cmd-ok'" })
                            }
                          },
                          {
                            index: 2,
                            id: "tc_sub",
                            type: "function",
                            function: {
                              name: "task",
                              arguments: JSON.stringify({
                                subagent_type: "explore",
                                description: "Verify cli-out.txt",
                                prompt: "Confirm cli-out.txt"
                              })
                            }
                          }
                        ]
                      },
                      finish_reason: "tool_calls"
                    }
                  ],
                  usage: { prompt_tokens: 180, completion_tokens: 45 }
                }
              ])
            } else if (cur === 1) {
              // Subagent round
              sseBody = makeSse([
                {
                  id: "c2",
                  model: "google/gemini-4-neon",
                  choices: [
                    {
                      index: 0,
                      delta: { content: "Subagent confirmed cli-out.txt." },
                      finish_reason: "stop"
                    }
                  ],
                  usage: { prompt_tokens: 90, completion_tokens: 12 }
                }
              ])
            } else {
              // Parent final round
              sseBody = makeSse([
                {
                  id: "c3",
                  model: "google/gemini-4-neon",
                  choices: [
                    {
                      index: 0,
                      delta: { content: "NDJSON round-trip complete." },
                      finish_reason: "stop"
                    }
                  ],
                  usage: { prompt_tokens: 240, completion_tokens: 14 }
                }
              ])
            }
            return Effect.sync(() =>
              HttpClientResponse.fromWeb(
                request,
                new Response(sseBody, {
                  status: 200,
                  headers: { "content-type": "text/event-stream; charset=utf-8" }
                })
              )
            )
          }
        }
      ])

      const stdin = new PassThrough()
      const stdout = new PassThrough()
      const stderr = new PassThrough()
      const rawEvents: Array<Record<string, unknown>> = []
      const waiters: Array<() => void> = []
      let exitCode: number | null = null

      const outRl = readline.createInterface({ input: stdout })
      outRl.on("line", (line) => {
        const trimmed = line.trim()
        if (!trimmed) return
        rawEvents.push(JSON.parse(trimmed) as Record<string, unknown>)
        for (const fn of waiters.splice(0, waiters.length)) fn()
      })

      const waitForEvent = (pred: (ev: Record<string, unknown>) => boolean): Promise<Record<string, unknown>> => {
        const hit = rawEvents.find(pred)
        if (hit) return Promise.resolve(hit)
        return new Promise((resolve) => {
          const check = () => {
            const found = rawEvents.find(pred)
            if (found) resolve(found)
            else waiters.push(check)
          }
          waiters.push(check)
        })
      }

      const cliPromise = runOpenCodeWorkerCli({
        cwd: ws,
        env: {
          OA_INFERENCE_URL: inferenceUrl,
          OA_CLOUD_TOKEN: "oa-token-1",
          OA_AGENT_PERMISSION_MODE: "default"
        },
        input: stdin,
        output: stdout,
        errorOutput: stderr,
        httpClient: sim.client,
        installSignalHandlers: false,
        onExit: (code) => {
          exitCode = code
        }
      })

      const readyEv = await waitForEvent((e) => e["kind"] === "ready")
      expect(readyEv["engine"]).toBe("psionic-engine")

      stdin.write(`${JSON.stringify({ pinned: "Workspace rules" })}\n`)
      stdin.write(
        `${JSON.stringify({
          task: "Write cli-out.txt and run subagent",
          cwd: ws,
          session: "sess_cli_1",
          gated: true,
          model: "google/gemini-4-neon"
        })}\n`
      )

      const turnEv = await waitForEvent((e) => e["kind"] === "turn")
      expect(turnEv["source"]).toBe("worker")

      // Settle gated tool permits (`write` and `bash` if gated) until `ended` arrives
      const firstPermit = await waitForEvent((e) => e["kind"] === "permit")
      expect(typeof firstPermit["ticket"]).toBe("number")
      const answeredTickets = new Set<number>()
      while (!rawEvents.some((e) => e["kind"] === "ended")) {
        const nextPermit = rawEvents.find(
          (e) => e["kind"] === "permit" && !answeredTickets.has(Number(e["ticket"]))
        )
        if (nextPermit) {
          const ticket = Number(nextPermit["ticket"])
          answeredTickets.add(ticket)
          stdin.write(
            `${JSON.stringify({
              answer: true,
              ticket,
              option: "allow_session"
            })}\n`
          )
          continue
        }
        await waitForEvent(
          (e) =>
            e["kind"] === "ended" ||
            (e["kind"] === "permit" && !answeredTickets.has(Number(e["ticket"])))
        )
      }
      const endedEv = rawEvents.find((e) => e["kind"] === "ended")!
      expect(endedEv["ending"]).toBe("finished")

      // Verify interrupt + clean stop shutdown
      stdin.write(`${JSON.stringify({ interrupt: true })}\n`)
      stdin.write(`${JSON.stringify({ stop: true })}\n`)
      await cliPromise
      outRl.close()
      expect(exitCode).toBe(0)

      expect(await fsp.readFile(path.join(ws, "cli-out.txt"), "utf8")).toBe("hello-ndjson\n")
      expect(rawEvents.some((e) => e["kind"] === "thought")).toBe(true)
      expect(
        rawEvents.some(
          (e) => e["kind"] === "command" && String(e["output"] ?? "").includes("cli-cmd-ok")
        )
      ).toBe(true)
      expect(
        rawEvents.some((e) => e["kind"] === "subagent" && e["status"] === "completed")
      ).toBe(true)
      expect(
        rawEvents.some((e) => e["kind"] === "diff" && e["filePath"] === "cli-out.txt")
      ).toBe(true)
      expect(
        rawEvents.some((e) => e["kind"] === "stats" && Number(e["input_tokens"] ?? 0) > 0)
      ).toBe(true)
      expect(rawEvents.some((e) => e["kind"] === "context_usage")).toBe(true)

      // Verify parseWorkerLine + reduceWorkerEventToSnapshot fold every emitted NDJSON line losslessly
      let snap: SessionSnapshot = {
        sessionId: "sess_cli_1",
        seq: 0,
        status: "starting",
        activeTurn: 0,
        title: "CLI Test",
        cwd: ws,
        model: "google/gemini-4-neon",
        messages: [],
        pendingPermit: null,
        todos: [],
        stats: null,
        lastError: null,
        workerPid: null
      }
      const counters = { nextMsgSeq: 0, nextToolSeq: 0 }
      for (const raw of rawEvents) {
        const parsed = parseWorkerLine(JSON.stringify(raw))
        expect(parsed).not.toBeNull()
        if (parsed) {
          snap = reduceWorkerEventToSnapshot(snap, parsed, counters, 2_000)
        }
      }
      expect((snap.diffs ?? []).length).toBe(1)
      expect(snap.contextUsage?.usedTokens).toBeGreaterThan(0)

      // Also verify in-process `spawnOpenCodeWorker` (`OpenCodeWorkerProcess.ts`) boots & runs cleanly
      const inProcEvents: Array<string> = []
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const handle = yield* spawnOpenCodeWorker({
              cwd: ws,
              sessionId: "sess_inproc_1",
              extraEnv: {
                OA_INFERENCE_URL: inferenceUrl,
                OA_CLOUD_TOKEN: "oa-token-1"
              },
              onEvent: (ev) => {
                inProcEvents.push(ev.kind)
              },
              onExit: () => {}
            })
            expect(handle.pid).toBe(process.pid)
          })
        )
      )
      expect(inProcEvents).toContain("ready")
    } finally {
      await fsp.rm(ws, { recursive: true, force: true })
    }
  })
})
