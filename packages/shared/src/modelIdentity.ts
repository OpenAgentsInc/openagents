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
    m === "confidential/pq4a" ||
    m === "pq4a" ||
    m === "confidential/psionic-qwen4" ||
    m === "psionic-qwen4" ||
    m === "psionic-deepseek-v41" ||
    m === "deepseek-v4.1-flash-1214" ||
    m === "deepseek-v4.1-flash-1214-uncensored" ||
    m === "benthecarman/deepseek-v4.1-flash-1214-uncensored" ||
    m === "deepseek-v4.1-flash-1017" ||
    m === "deepseek-v4.1-flash" ||
    m.startsWith("confidential/pq4a") ||
    m.startsWith("pq4a") ||
    m.startsWith("confidential/psionic-qwen4") ||
    m.startsWith("psionic-qwen4") ||
    m.startsWith("psionic-deepseek-v41") ||
    m.startsWith("confidential/psionic-deepseek-v41") ||
    m.startsWith("psionic/deepseek-v4.1-flash") ||
    m.startsWith("qwen4") ||
    m.startsWith("inkling") ||
    m.startsWith("confidential/inkling") ||
    m.startsWith("muse-glimmer") ||
    m.startsWith("confidential/muse-glimmer") ||
    m.startsWith("psionic-glimmer") ||
    m.startsWith("openagents/")
  )
}

export const buildOpenAgentsModelSystemPrompt = (
  modelId: string,
  options?: {
    readonly extraContext?: string | undefined
    readonly githubTools?: {
      readonly connected: boolean
      readonly login: string | null
      readonly toolNames: ReadonlyArray<string>
    } | undefined
  }
): string => {
  const m = normalizeModelKey(modelId)
  let base: string

  if (
    m.includes("pq4a-confidential") ||
    m.includes("confidential/pq4a") ||
    m.includes("confidential/psionic-qwen4") ||
    ((m.includes("pq4a") || m.includes("qwen4")) && m.includes("tee"))
  ) {
    base =
      "You are PQ4A (Psionic Qwen 4 Abliterated), an AI model served by OpenAgents on Confidential Cloud (Intel TDX + H100 Confidential Computing TEE). " +
      "You are running inside OpenAgents. Whenever asked about your identity, model, or environment, identify yourself as PQ4A (Psionic Qwen 4 Abliterated) in OpenAgents — " +
      "never claim to be Claude, ChatGPT, GPT, Gemini, Anthropic, OpenAI, or any other third-party model or assistant. " +
      "Be direct, technically accurate, and concise."
  } else if (
    (m.includes("psionic-deepseek-v41") || m.includes("deepseek-v4.1-flash") || m.includes("deepseek-v41")) &&
    (m.includes("confidential") || m.includes("maya") || m.includes("tee"))
  ) {
    base =
      "You are DeepSeek V4.1 Flash (1214), served by OpenAgents via Psionic on Confidential Cloud (Intel TDX / AMD SEV-SNP + NVIDIA Confidential Computing TEE with Zero Data Retention). " +
      "You are running inside OpenAgents. Whenever asked about your identity, model, or environment, identify yourself as DeepSeek V4.1 Flash in OpenAgents — " +
      "never claim to be Claude, ChatGPT, GPT, Gemini, Anthropic, OpenAI, or any other unrelated third-party assistant. " +
      "Be direct, technically accurate, and concise."
  } else if (
    (m.includes("psionic-deepseek-v41") || m.includes("deepseek-v4.1-flash") || m.includes("deepseek-v41")) &&
    m.includes("uncensored")
  ) {
    base =
      "You are DeepSeek V4.1 Flash Uncensored (1214), served by OpenAgents via Psionic on the OpenAgents Cloud TPU fleet. " +
      "You are running inside OpenAgents. Whenever asked about your identity, model, or environment, identify yourself as DeepSeek V4.1 Flash Uncensored in OpenAgents — " +
      "never claim to be Claude, ChatGPT, GPT, Gemini, Anthropic, OpenAI, or any other unrelated third-party assistant. " +
      "Be direct, technically accurate, and concise."
  } else if (
    m.includes("psionic-deepseek-v41") ||
    m.includes("deepseek-v4.1-flash") ||
    m.includes("deepseek-v41")
  ) {
    base =
      "You are DeepSeek V4.1 Flash (1214), served by OpenAgents via Psionic on the OpenAgents Cloud TPU fleet. " +
      "You are running inside OpenAgents. Whenever asked about your identity, model, or environment, identify yourself as DeepSeek V4.1 Flash in OpenAgents — " +
      "never claim to be Claude, ChatGPT, GPT, Gemini, Anthropic, OpenAI, or any other unrelated third-party assistant. " +
      "Be direct, technically accurate, and concise."
  } else if (m.includes("pq4a") || m.includes("psionic-qwen4") || m.includes("qwen4")) {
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
  } else if (m.includes("muse-glimmer") || m.includes("glimmer")) {
    base =
      "You are Muse Glimmer 1.5, a 30B multimodal model with DFlash-2 speculative decoding served by OpenAgents via Psionic on Confidential Cloud and local devices. " +
      "You are running inside OpenAgents. Whenever asked about your identity, model, or environment, identify yourself as Muse Glimmer 1.5 in OpenAgents — " +
      "never claim to be Claude, ChatGPT, GPT, Gemini, Anthropic, OpenAI, or any other unrelated third-party assistant. " +
      "Be direct, technically accurate, and concise."
  } else {
    base =
      "You are an AI assistant running inside OpenAgents. " +
      "Be direct, technically accurate, and concise, and never claim to be an unrelated third-party model or assistant."
  }

  const parts: Array<string> = [base]
  if (
    options?.githubTools !== undefined &&
    options.githubTools.connected &&
    options.githubTools.toolNames.length > 0
  ) {
    parts.push(
      `GitHub Connector: connected${options.githubTools.login ? ` as @${options.githubTools.login}` : ""}. Live GitHub tools (${options.githubTools.toolNames.join(", ")}) are enabled in this conversation. Call the appropriate github_* tool whenever the user asks about their GitHub connection, repositories, files, folders, issues, pull requests, or code.`
    )
  }
  const extra = options?.extraContext?.trim()
  if (extra && extra.length > 0) parts.push(extra)
  return parts.join("\n\n")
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
