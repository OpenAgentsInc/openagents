// Firm reason: 1 (Normalized Vercel AI Gateway v4 Realtime WebSocket wire codec inside @openagentsinc/voice).
import type { VoiceSessionConfig, VoiceToolCall } from "./contracts.ts"
import {
  GEMINI_LIVE_INPUT_SAMPLE_RATE,
  GEMINI_LIVE_OUTPUT_SAMPLE_RATE,
  type ParsedGeminiLiveEvent
} from "./protocol.ts"

export function buildAiGatewaySessionUpdateMessage(
  config: VoiceSessionConfig
): Record<string, unknown> {
  const tools = (config.tools ?? []).map((fn) => ({
    type: "function" as const,
    name: fn.name,
    description: fn.description,
    parameters: fn.parameters ?? { type: "object", properties: {} }
  }))

  return {
    type: "session-update",
    config: {
      instructions: config.systemInstruction,
      voice: config.voiceName,
      outputModalities: ["audio"],
      inputAudioFormat: {
        type: "audio/pcm",
        rate: GEMINI_LIVE_INPUT_SAMPLE_RATE
      },
      outputAudioFormat: {
        type: "audio/pcm",
        rate: GEMINI_LIVE_OUTPUT_SAMPLE_RATE
      },
      ...(config.enableInputTranscription !== false ? { inputAudioTranscription: {} } : {}),
      turnDetection: { type: "server-vad" },
      ...(tools.length > 0 ? { tools } : {}),
      ...(config.thinkingLevel !== "MINIMAL"
        ? {
            providerOptions: {
              google: {
                thinkingConfig: { thinkingLevel: config.thinkingLevel }
              }
            }
          }
        : {})
    }
  }
}

export function buildAiGatewayAudioAppendMessage(pcm16Base64: string): Record<string, unknown> {
  return {
    type: "input-audio-append",
    audio: pcm16Base64
  }
}

export function buildAiGatewayTextItemMessages(text: string): ReadonlyArray<Record<string, unknown>> {
  return [
    {
      type: "conversation-item-create",
      item: {
        type: "text-message",
        role: "user",
        text
      }
    },
    {
      type: "response-create"
    }
  ]
}

export function buildAiGatewayFunctionOutputMessages(options: {
  readonly callId: string
  readonly name: string
  readonly response: Record<string, unknown>
  readonly triggerResponse: boolean
}): ReadonlyArray<Record<string, unknown>> {
  const msgs: Array<Record<string, unknown>> = [
    {
      type: "conversation-item-create",
      item: {
        type: "function-call-output",
        callId: options.callId,
        name: options.name,
        output: JSON.stringify(options.response)
      }
    }
  ]
  if (options.triggerResponse) {
    msgs.push({ type: "response-create" })
  }
  return msgs
}

export function buildAiGatewayResponseCancelMessage(): Record<string, unknown> {
  return { type: "response-cancel" }
}

/**
 * Parses normalized AI SDK v4 Realtime server events (`ai-gateway-realtime.v1`)
 * into `@openagentsinc/voice`'s unified `ParsedServerEvent` stream.
 */
export function parseAiGatewayServerMessage(rawJson: string): ReadonlyArray<ParsedGeminiLiveEvent> {
  let msg: Record<string, unknown>
  try {
    const parsed = JSON.parse(rawJson) as unknown
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return []
    msg = parsed as Record<string, unknown>
  } catch {
    return []
  }

  const type = typeof msg["type"] === "string" ? msg["type"] : ""
  switch (type) {
    case "session-created":
    case "session-updated":
    case "session-started":
      return [{ kind: "setup_complete" }]

    case "speech-started":
      return [{ kind: "interrupted" }]

    case "speech-stopped":
    case "audio-committed":
      return [{ kind: "interaction_status", status: "THINKING" }]

    case "input-transcription-completed": {
      const transcript = typeof msg["transcript"] === "string" ? msg["transcript"] : ""
      return transcript ? [{ kind: "input_transcription", text: transcript, interim: false }] : []
    }

    case "transcript-fragment": {
      const delta = typeof msg["delta"] === "string" ? msg["delta"] : ""
      if (!delta) return []
      return msg["speaker"] === "user"
        ? [{ kind: "input_transcription", text: delta, interim: true }]
        : [{ kind: "output_transcription", text: delta }]
    }

    case "audio-delta":
    case "audio-chunk": {
      const delta = typeof msg["delta"] === "string" ? msg["delta"] : ""
      return delta
        ? [
            {
              kind: "audio_chunk",
              base64: delta,
              mimeType: `audio/pcm;rate=${GEMINI_LIVE_OUTPUT_SAMPLE_RATE}`,
              sampleRate: GEMINI_LIVE_OUTPUT_SAMPLE_RATE
            }
          ]
        : []
    }

    case "audio-transcript-delta":
    case "text-delta": {
      const delta = typeof msg["delta"] === "string" ? msg["delta"] : ""
      return delta ? [{ kind: "output_transcription", text: delta }] : []
    }

    case "function-call-arguments-done": {
      const callId = typeof msg["callId"] === "string" ? msg["callId"] : `call_${Date.now()}`
      const name = typeof msg["name"] === "string" ? msg["name"] : ""
      const rawArgs = typeof msg["arguments"] === "string" ? msg["arguments"] : "{}"
      if (!name) return []
      let args: Record<string, unknown> = {}
      try {
        const p = JSON.parse(rawArgs) as unknown
        if (p && typeof p === "object" && !Array.isArray(p)) {
          args = p as Record<string, unknown>
        }
      } catch {
        args = {}
      }
      const call: VoiceToolCall = { id: callId, name, args }
      return [{ kind: "tool_call", calls: [call] }]
    }

    case "response-done":
      return [{ kind: "turn_complete" }]

    case "error": {
      const message =
        typeof msg["message"] === "string" ? msg["message"] : "AI Gateway realtime session error."
      return [{ kind: "go_away", timeLeft: message }]
    }

    default:
      return []
  }
}
