/**
 * Canonical OpenAgents model identity system prompt builder.
 *
 * Prevents pretraining distillation leakage (e.g., an open-weights model
 * identifying itself as Claude/ChatGPT/Gemini) by explicitly anchoring the
 * active OpenAgents model name and execution plane in chat system prompts.
 */

const normalizeModelKey = (modelId: string): string =>
  modelId.trim().toLowerCase()

export const isOpenAgentsHostedModelId = (modelId: string): boolean => {
  const m = normalizeModelKey(modelId)
  return (
    m === "confidential/psionic-qwen4" ||
    m === "psionic-qwen4" ||
    m.startsWith("confidential/psionic-qwen4") ||
    m.startsWith("psionic-qwen4") ||
    m.startsWith("qwen4") ||
    m.startsWith("inkling") ||
    m.startsWith("confidential/inkling") ||
    m.startsWith("openagents/")
  )
}

export const buildOpenAgentsModelSystemPrompt = (
  modelId: string,
  options?: { readonly extraContext?: string | undefined }
): string => {
  const m = normalizeModelKey(modelId)
  let base: string

  if (m.includes("confidential/psionic-qwen4") || (m.includes("qwen4") && m.includes("tee"))) {
    base =
      "You are PQ4A (Psionic Qwen 4 Abliterated), an AI model served by OpenAgents on Confidential Cloud (Intel TDX + H100 Confidential Computing TEE). " +
      "You are running inside OpenAgents. Whenever asked about your identity, model, or environment, identify yourself as PQ4A (Psionic Qwen 4 Abliterated) in OpenAgents — " +
      "never claim to be Claude, ChatGPT, GPT, Gemini, Anthropic, OpenAI, or any other third-party model or assistant. " +
      "Be direct, technically accurate, and concise."
  } else if (m.includes("psionic-qwen4") || m.includes("qwen4")) {
    base =
      "You are PQ4A (Psionic Qwen 4 Abliterated), an AI model served by OpenAgents on the OpenAgents Cloud TPU fleet. " +
      "You are running inside OpenAgents. Whenever asked about your identity, model, or environment, identify yourself as PQ4A (Psionic Qwen 4 Abliterated) in OpenAgents — " +
      "never claim to be Claude, ChatGPT, GPT, Gemini, Anthropic, OpenAI, or any other third-party model or assistant. " +
      "Be direct, technically accurate, and concise."
  } else if (m.includes("inkling")) {
    base =
      "You are Inkling 2 Mini, an open-weights model trained and served by OpenAgents via Psionic. " +
      "You are running inside OpenAgents. Whenever asked about your identity, model, or environment, identify yourself as Inkling 2 Mini in OpenAgents — " +
      "never claim to be Claude, ChatGPT, GPT, Gemini, Anthropic, OpenAI, or any other third-party model or assistant. " +
      "Be direct, technically accurate, and concise."
  } else {
    base =
      "You are an AI assistant running inside OpenAgents. " +
      "Be direct, technically accurate, and concise, and never claim to be an unrelated third-party model or assistant."
  }

  const extra = options?.extraContext?.trim()
  return extra && extra.length > 0 ? `${base}\n\n${extra}` : base
}

export const prependOpenAgentsIdentityIfMissing = <T extends { readonly role?: unknown }>(
  messages: ReadonlyArray<T>,
  modelId: string
): ReadonlyArray<T | { readonly role: "system"; readonly content: string }> => {
  if (!isOpenAgentsHostedModelId(modelId)) return messages
  const hasSystem = messages.some(
    (m) => m && typeof m === "object" && (m.role === "system" || m.role === "developer")
  )
  if (hasSystem) return messages
  return [
    { role: "system" as const, content: buildOpenAgentsModelSystemPrompt(modelId) },
    ...messages
  ]
}
