/**
 * Local Psionic loopback transport and prompt helpers for turn-end memory extraction (#14769).
 */
import type { MemoryScope } from "@openagentsinc/agent/verifiedMemory.ts"
import type { ChatEndpoint, ChatMessage } from "../chat/provider.ts"
import { assertLocalPsionicEndpointUrl } from "../runtime/localInferenceGuard.ts"

const LOCAL_LLM_EXTRACTION_SYSTEM_PROMPT = [
  "You extract durable, non-secret engineering memory facts from one completed coding-agent turn.",
  "Return ONLY a JSON array of objects with fields:",
  '  { "type": "user"|"feedback"|"project"|"reference", "scope"?: "user"|"project", "key"?: string, "value": string, "confidence": number }',
  "Rules:",
  "- Keep only durable facts useful across future sessions (user preferences, standing feedback rules, project conventions/commands/architecture, reference links).",
  "- NEVER output secrets, API keys, passwords, bearer tokens, private keys, or ephemeral one-off task phrasing.",
  "- Output [] if no durable fact is present. Maximum 4 facts."
].join("\n")

export function buildLocalLlmMemoryExtractionMessages(
  summary: {
    readonly userPrompt: string
    readonly assistantResponse: string
    readonly editedFiles?: ReadonlyArray<string> | undefined
  },
  existingFacts: ReadonlyArray<{
    readonly scope: MemoryScope
    readonly key: string
    readonly value: string
  }> = []
): ReadonlyArray<ChatMessage> {
  const existingPreview =
    existingFacts.length > 0
      ? `\nExisting known facts (avoid duplicates):\n${existingFacts
          .slice(0, 20)
          .map((f) => `- [${f.scope}:${f.key}] ${f.value.slice(0, 120)}`)
          .join("\n")}`
      : ""
  const edited =
    summary.editedFiles && summary.editedFiles.length > 0
      ? `\nEdited files: ${summary.editedFiles.slice(0, 12).join(", ")}`
      : ""
  const userContent = [
    `User prompt:\n${summary.userPrompt.slice(0, 2_000)}`,
    `Assistant response:\n${summary.assistantResponse.slice(0, 2_000)}`,
    edited,
    existingPreview
  ]
    .filter((s) => s.length > 0)
    .join("\n\n")

  return [
    { role: "system", content: LOCAL_LLM_EXTRACTION_SYSTEM_PROMPT },
    { role: "user", content: userContent }
  ]
}

export function createTimedAbortSignal(
  parentSignal: AbortSignal | undefined,
  timeoutMs: number
): { readonly signal: AbortSignal; readonly cleanup: () => void } {
  const controller = new AbortController()
  const onParentAbort = (): void => controller.abort(parentSignal?.reason)
  if (parentSignal) {
    if (parentSignal.aborted) {
      controller.abort(parentSignal.reason)
    } else {
      parentSignal.addEventListener("abort", onParentAbort, { once: true })
    }
  }
  const timer = setTimeout(() => controller.abort(new Error("Local-LLM memory timeout")), timeoutMs)
  timer.unref?.()
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer)
      if (parentSignal) {
        parentSignal.removeEventListener("abort", onParentAbort)
      }
    }
  }
}

export function stripLocalThinkTags(raw: string): string {
  return raw.replace(/<think>[\s\S]*?<\/think>/gi, "").trim()
}

export async function postLocalPsionicChatCompletionText(
  endpoint: ChatEndpoint,
  messages: ReadonlyArray<ChatMessage>,
  options: {
    readonly context: string
    readonly signal?: AbortSignal | undefined
    readonly fetchImpl?: typeof fetch | undefined
  }
): Promise<string> {
  assertLocalPsionicEndpointUrl(endpoint.baseUrl, { context: options.context })
  const trimmed = endpoint.baseUrl.replace(/\/+$/, "")
  const v1Base = trimmed.endsWith("/v1") ? trimmed : `${trimmed}/v1`
  const fetchFn = options.fetchImpl ?? fetch
  const headers: Record<string, string> = { "content-type": "application/json" }
  if (endpoint.apiKey && endpoint.apiKey.trim().length > 0) {
    headers["authorization"] = `Bearer ${endpoint.apiKey}`
  }
  const resp = await fetchFn(`${v1Base}/chat/completions`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      model: endpoint.model,
      messages,
      stream: false,
      tool_choice: "none"
    }),
    ...(options.signal ? { signal: options.signal } : {})
  })
  if (!resp.ok) {
    const errBody = await resp.text().catch(() => "")
    throw new Error(`HTTP ${resp.status}: ${errBody.slice(0, 240)}`)
  }
  const payload = (await resp.json()) as {
    readonly choices?: ReadonlyArray<{
      readonly message?: { readonly content?: unknown }
    }>
  }
  const content = payload.choices?.[0]?.message?.content
  const rawText =
    typeof content === "string"
      ? content
      : Array.isArray(content)
        ? content
            .map((part) =>
              part &&
              typeof part === "object" &&
              typeof (part as { text?: unknown }).text === "string"
                ? (part as { text: string }).text
                : ""
            )
            .join("")
        : ""
  return stripLocalThinkTags(rawText)
}
