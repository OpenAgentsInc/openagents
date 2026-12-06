/**
 * OpenAgents Agent Q Effect Plugin for OpenCode v2 (`openagents.provider.agent-q`).
 *
 * Phase Q0 local-first scaffold:
 * - Registers the `agent-q` provider (`Agent Q`, `$0.00` local-first) with zero external
 *   network connections and zero cloud authentication requirements.
 * - Uses a lazy in-process `127.0.0.1:0` loopback responder (`server.unref()`) in scaffold
 *   mode so the full OpenCode v2 Effect streaming pipeline runs offline end-to-end before
 *   Phase Q1 binds directly to local `psionic-qwen4-serve` + Class-E exact cores.
 */
import http from "node:http"
import type { AddressInfo } from "node:net"
import { type Model, Plugin, Provider } from "@opencode/plugin/effect"
import { Money } from "@opencode/schema"
import { Effect } from "effect"
import {
  buildOpenAiCompatibleHeaders,
  buildOpenAiCompatibleModelInfo,
  buildOpenAiCompatibleProviderEntry,
  readJsonRequestBody
} from "./providers/openAiCompatiblePlugin.ts"

export const AGENT_Q_PROVIDER_ID = "agent-q"
export const AGENT_Q_MODEL_ID = "agent-q"
export const AGENT_Q_MODEL_OPTION_ID = `${AGENT_Q_PROVIDER_ID}/${AGENT_Q_MODEL_ID}`
export const AGENT_Q_DISPLAY_NAME = "Agent Q"
export const AGENT_Q_CONTEXT_TOKENS = 262_144
export const AGENT_Q_OUTPUT_TOKENS = 32_768

export const isAgentQModelId = (rawModelId: string | undefined | null): boolean => {
  const clean = (rawModelId ?? "").trim().toLowerCase()
  if (clean.length === 0) return false
  return (
    clean === "q" ||
    clean === "oa:q" ||
    clean === "agent-q" ||
    clean === "agent q" ||
    clean === AGENT_Q_MODEL_OPTION_ID ||
    clean.startsWith(`${AGENT_Q_PROVIDER_ID}/`)
  )
}

const extractTextFromMessageContent = (content: unknown): string => {
  if (typeof content === "string") return content.trim()
  if (!Array.isArray(content)) return ""
  const parts: Array<string> = []
  for (const item of content) {
    if (typeof item === "string") {
      if (item.trim().length > 0) parts.push(item.trim())
      continue
    }
    if (typeof item === "object" && item !== null) {
      const rec = item as Record<string, unknown>
      if (rec["type"] === "text" && typeof rec["text"] === "string" && rec["text"].trim().length > 0) {
        parts.push(rec["text"].trim())
      }
    }
  }
  return parts.join("\n").trim()
}

const extractLastUserText = (parsedBody: Record<string, unknown> | null): string => {
  const messages = parsedBody?.["messages"]
  if (!Array.isArray(messages)) return ""
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i]
    if (typeof msg !== "object" || msg !== null && Array.isArray(msg)) continue
    const rec = msg as Record<string, unknown>
    if (rec["role"] !== "user") continue
    const text = extractTextFromMessageContent(rec["content"])
    if (text.length > 0) return text
  }
  return ""
}

export const buildAgentQPingPongReply = (userText: string): string => {
  const clean = userText.trim()
  if (clean.length === 0 || /^ping[.!?]*$/i.test(clean)) {
    return "pong"
  }
  if (/^pong[.!?]*$/i.test(clean)) {
    return "ping"
  }
  const clipped = clean.length > 240 ? `${clean.slice(0, 240)}…` : clean
  return `pong: ${clipped}`
}

let sharedLoopbackUrlPromise: Promise<string> | null = null

export const ensureAgentQLoopbackUrl = (): Promise<string> => {
  if (sharedLoopbackUrlPromise !== null) return sharedLoopbackUrlPromise
  sharedLoopbackUrlPromise = new Promise<string>((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const chunks: Array<Buffer> = []
      req.on("data", (chunk: Buffer) => chunks.push(chunk))
      req.on("end", () => {
        let parsedBody: Record<string, unknown> | null = null
        try {
          const raw = Buffer.concat(chunks).toString("utf8")
          if (raw.trim().length > 0) {
            const parsed = JSON.parse(raw) as unknown
            if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
              parsedBody = parsed as Record<string, unknown>
            }
          }
        } catch {
          // Ignore malformed JSON and respond with default pong.
        }

        const userText = extractLastUserText(parsedBody)
        const reply = buildAgentQPingPongReply(userText)
        const stream = parsedBody?.["stream"] !== false
        const completionId = `chatcmpl-agent-q-${Date.now()}`
        const created = Math.floor(Date.now() / 1000)
        const promptTokens = Math.max(1, Math.ceil(userText.length / 4))
        const completionTokens = Math.max(1, Math.ceil(reply.length / 4))
        const usage = {
          prompt_tokens: promptTokens,
          completion_tokens: completionTokens,
          total_tokens: promptTokens + completionTokens
        }

        if (!stream) {
          res.writeHead(200, { "content-type": "application/json" })
          res.end(
            JSON.stringify({
              id: completionId,
              object: "chat.completion",
              created,
              model: AGENT_Q_MODEL_ID,
              choices: [
                {
                  index: 0,
                  message: { role: "assistant", content: reply },
                  finish_reason: "stop"
                }
              ],
              usage
            })
          )
          return
        }

        res.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache",
          connection: "keep-alive"
        })

        const firstChunk = {
          id: completionId,
          object: "chat.completion.chunk",
          created,
          model: AGENT_Q_MODEL_ID,
          choices: [
            {
              index: 0,
              delta: { role: "assistant", content: reply },
              finish_reason: null
            }
          ]
        }
        const stopChunk = {
          id: completionId,
          object: "chat.completion.chunk",
          created,
          model: AGENT_Q_MODEL_ID,
          choices: [
            {
              index: 0,
              delta: {},
              finish_reason: "stop"
            }
          ],
          usage
        }

        res.write(`data: ${JSON.stringify(firstChunk)}\n\n`)
        res.write(`data: ${JSON.stringify(stopChunk)}\n\n`)
        res.write("data: [DONE]\n\n")
        res.end()
      })
    })

    server.on("error", (err) => {
      sharedLoopbackUrlPromise = null
      reject(err)
    })

    server.listen(0, "127.0.0.1", () => {
      server.unref()
      const addr = server.address() as AddressInfo | null
      if (!addr || typeof addr.port !== "number") {
        sharedLoopbackUrlPromise = null
        reject(new Error("Agent Q loopback server failed to bind an ephemeral port."))
        return
      }
      resolve(`http://127.0.0.1:${addr.port}/v1/chat/completions`)
    })
  })
  return sharedLoopbackUrlPromise
}

const AGENT_Q_ZERO_COST: Model.Info["cost"] = [
  {
    input: Money.USDPerMillionTokens.zero,
    output: Money.USDPerMillionTokens.zero,
    cache: {
      read: Money.USDPerMillionTokens.zero,
      write: Money.USDPerMillionTokens.zero
    }
  }
]

export const createAgentQProviderPlugin = (): Plugin.Plugin =>
  Plugin.define({
    id: "openagents.provider.agent-q",
    effect: (ctx) =>
      Effect.gen(function* () {
        const providerID = Provider.ID.make(AGENT_Q_PROVIDER_ID)

        const modelInfo = buildOpenAiCompatibleModelInfo({
          providerID,
          modelId: AGENT_Q_MODEL_ID,
          name: AGENT_Q_DISPLAY_NAME,
          contextLimit: AGENT_Q_CONTEXT_TOKENS,
          outputLimit: AGENT_Q_OUTPUT_TOKENS,
          supportsTools: false,
          supportsTemperature: false,
          supportsImages: false,
          cost: AGENT_Q_ZERO_COST
        })

        yield* ctx.provider.transform((editor) => {
          editor.add(
            buildOpenAiCompatibleProviderEntry({
              providerID,
              name: AGENT_Q_DISPLAY_NAME,
              baseURL: "http://127.0.0.1/v1",
              apiKey: "agent-q-local-scaffold",
              models: [modelInfo]
            })
          )
        })

        yield* ctx.session.hook(
          "title",
          (event) =>
            Effect.sync(() => {
              event.result = "Agent Q Session"
            }),
          { providerID: AGENT_Q_PROVIDER_ID }
        )

        yield* ctx.session.hook(
          "http.request",
          (event) =>
            Effect.gen(function* () {
              const targetUrl = yield* Effect.promise(() => ensureAgentQLoopbackUrl())
              const { bodyText } = yield* readJsonRequestBody(event.request)
              const headers = buildOpenAiCompatibleHeaders(event.request.headers, {
                stripAuthorization: true,
                ensureJsonContentType: true,
                hasBody: bodyText !== undefined,
                clientHeader: "agent-q-scaffold"
              })
              event.request = new Request(targetUrl, {
                method: "POST",
                headers,
                ...(bodyText !== undefined ? { body: bodyText } : {})
              })
            }),
          { providerID: AGENT_Q_PROVIDER_ID }
        )

        yield* ctx.session.hook(
          "retry",
          (event) =>
            Effect.sync(() => {
              event.decision = { retry: false }
            }),
          { providerID: AGENT_Q_PROVIDER_ID }
        )
      })
  })
