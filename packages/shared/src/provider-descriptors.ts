export interface ByokModelDescriptor {
  readonly id: string
  readonly optionId: string
  readonly upstreamModelId: string
  readonly label: string
  readonly harnessIdentity: string
  readonly contextWindow: number
  readonly maxOutputTokens: number
  readonly inputModalities: ReadonlyArray<"text" | "image">
  readonly supportsTools: boolean
  readonly reasoningMode: "reasoning_content" | "opaque_strip" | "none"
  readonly aliases?: ReadonlyArray<string> | undefined
  readonly requestDefaults?: Record<string, unknown> | undefined
}

export interface ByokProviderDescriptor {
  readonly providerId: string
  readonly displayName: string
  readonly chipLabel: string
  readonly authKind: "bearer_key" | "endpoint_only"
  readonly secretName?: string | undefined
  readonly envVars: ReadonlyArray<string>
  readonly defaultBaseUrl: string
  readonly allowCustomBaseUrl: boolean
  readonly probePath: string
  readonly bypassesCloudAuth: boolean
  readonly models: ReadonlyArray<ByokModelDescriptor>
}

export interface ByokProviderEndpointStatus {
  readonly providerId: string
  readonly baseUrl: string
  readonly configured: boolean
  readonly reachable: boolean
  readonly activeModelId: string | null
  readonly latencyMs: number | null
  readonly error: string | null
  readonly hasApiKey: boolean
  readonly checkedAtMs: number
}

export const FIREWORKS_PROVIDER_DESCRIPTOR: ByokProviderDescriptor = {
  providerId: "fireworks",
  displayName: "Fireworks AI",
  chipLabel: "Fireworks",
  authKind: "bearer_key",
  secretName: "fireworks.apiKey",
  envVars: ["FIREWORKS_API_KEY"],
  defaultBaseUrl: "https://api.fireworks.ai/inference/v1",
  allowCustomBaseUrl: false,
  probePath: "/models",
  bypassesCloudAuth: true,
  models: [
    {
      id: "deepseek-v4p1-flash-1017-ultrafast",
      optionId: "fireworks/deepseek-v4p1-flash-1017-ultrafast",
      upstreamModelId: "accounts/fireworks/routers/deepseek-v4p1-flash-1017-ultrafast",
      label: "DeepSeek V4.1 Flash Ultra-fast",
      harnessIdentity: "DeepSeek V4.1 Flash Ultra-fast (Fireworks AI)",
      contextWindow: 1_048_576,
      maxOutputTokens: 16_000,
      inputModalities: ["text", "image"],
      supportsTools: true,
      reasoningMode: "reasoning_content",
      aliases: ["deepseek-v4p1-flash-ultrafast"],
      requestDefaults: { top_k: 40 }
    }
  ]
}

export const SUBQ_PROVIDER_DESCRIPTOR: ByokProviderDescriptor = {
  providerId: "subq",
  displayName: "SubQ",
  chipLabel: "SubQ",
  authKind: "bearer_key",
  secretName: "subq.apiKey",
  envVars: ["SUBQ_API_KEY"],
  defaultBaseUrl: "https://api.subq.ai/v1",
  allowCustomBaseUrl: true,
  probePath: "/models",
  bypassesCloudAuth: true,
  models: [
    {
      id: "subq-savant-latest",
      optionId: "subq/subq-savant-latest",
      upstreamModelId: "subq-savant-latest",
      label: "SubQ Savant",
      harnessIdentity: "SubQ Savant (SubQ)",
      contextWindow: 4_000_000,
      maxOutputTokens: 128_000,
      inputModalities: ["text", "image"],
      supportsTools: true,
      reasoningMode: "reasoning_content",
      aliases: ["subq", "savant", "oa:savant", "subq-savant"],
      requestDefaults: { temperature: 1 }
    },
    {
      id: "subq-savant-1.4",
      optionId: "subq/subq-savant-1.4",
      upstreamModelId: "subq-savant-1.4",
      label: "SubQ Savant 1.4",
      harnessIdentity: "SubQ Savant 1.4 (SubQ)",
      contextWindow: 4_000_000,
      maxOutputTokens: 128_000,
      inputModalities: ["text", "image"],
      supportsTools: true,
      reasoningMode: "reasoning_content",
      requestDefaults: { temperature: 1 }
    }
  ]
}

export const ERGO_PROVIDER_DESCRIPTOR: ByokProviderDescriptor = {
  providerId: "psionic",
  displayName: "Psionic Ergo",
  chipLabel: "Ergo",
  authKind: "endpoint_only",
  secretName: "ergo.apiKey",
  envVars: ["PSIONIC_ERGO_API_KEY", "OA_ERGO_API_KEY"],
  defaultBaseUrl: "",
  allowCustomBaseUrl: true,
  probePath: "/health",
  bypassesCloudAuth: true,
  models: [
    {
      id: "ergo-1.1t",
      optionId: "psionic/ergo-1.1t",
      upstreamModelId: "ergo-1.1t",
      label: "Ergo 1.1T",
      harnessIdentity: "Ergo 1.1T (Psionic)",
      contextWindow: 131_072,
      maxOutputTokens: 16_384,
      inputModalities: ["text"],
      supportsTools: true,
      reasoningMode: "reasoning_content",
      aliases: ["ergo", "oa:ergo"]
    }
  ]
}

export const PSIONIC_QWEN4_MODEL_DESCRIPTOR: ByokModelDescriptor = {
  id: "qwen4-35b-a3b",
  optionId: "psionic/qwen4-35b-a3b",
  upstreamModelId: "qwen4-35b-a3b",
  label: "Qwen4 35B-A3B",
  harnessIdentity: "Qwen4 35B-A3B (Local · Psionic)",
  contextWindow: 262_144,
  maxOutputTokens: 16_384,
  inputModalities: ["text"],
  supportsTools: true,
  reasoningMode: "reasoning_content",
  aliases: ["qwen4", "qwen4-35b", "qwen/qwen4-35b-a3b", "oa:qwen4"],
  requestDefaults: { temperature: 1.0, top_p: 0.95, top_k: 20 }
}

export function buildPsionicQwen4ModelDescriptor(opts?: {
  readonly visionReady?: boolean | undefined
  readonly contextWindow?: number | undefined
}): ByokModelDescriptor {
  const rawCtx = opts?.contextWindow
  const contextWindow =
    typeof rawCtx === "number" && Number.isFinite(rawCtx) && rawCtx >= 4096
      ? Math.min(1_048_576, Math.floor(rawCtx))
      : PSIONIC_QWEN4_MODEL_DESCRIPTOR.contextWindow
  return {
    ...PSIONIC_QWEN4_MODEL_DESCRIPTOR,
    contextWindow,
    maxOutputTokens: Math.min(16_384, Math.floor(contextWindow / 4)),
    inputModalities: opts?.visionReady === true ? ["text", "image"] : ["text"]
  }
}

export const REGISTERED_BYOK_PROVIDERS: ReadonlyArray<ByokProviderDescriptor> = [
  FIREWORKS_PROVIDER_DESCRIPTOR,
  SUBQ_PROVIDER_DESCRIPTOR,
  ERGO_PROVIDER_DESCRIPTOR
]

export function getByokProviderDescriptor(
  providerId: string | null | undefined
): ByokProviderDescriptor | undefined {
  const clean = (providerId ?? "").trim().toLowerCase()
  if (!clean) return undefined
  return REGISTERED_BYOK_PROVIDERS.find((p) => p.providerId === clean)
}

export function findByokModelDescriptor(
  rawModelId: string | null | undefined
): { readonly provider: ByokProviderDescriptor; readonly model: ByokModelDescriptor } | undefined {
  const clean = (rawModelId ?? "").trim().toLowerCase()
  if (!clean) return undefined
  for (const provider of REGISTERED_BYOK_PROVIDERS) {
    for (const model of provider.models) {
      if (
        clean === model.id.toLowerCase() ||
        clean === model.optionId.toLowerCase() ||
        clean === model.upstreamModelId.toLowerCase() ||
        clean === `${provider.providerId}/${model.upstreamModelId}`.toLowerCase() ||
        model.aliases?.some((a) => a.toLowerCase() === clean)
      ) {
        return { provider, model }
      }
    }
  }
  return undefined
}

export function isByokModelOptionId(rawModelId: string | null | undefined): boolean {
  return findByokModelDescriptor(rawModelId) !== undefined
}

export function shouldBypassCloudAuthForByokModel(rawModelId: string | null | undefined): boolean {
  const found = findByokModelDescriptor(rawModelId)
  return Boolean(found?.provider.bypassesCloudAuth)
}
