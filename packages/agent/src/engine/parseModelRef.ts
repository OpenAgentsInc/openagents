import { Model, Provider } from "@opencode/schema"
import {
  AGENT_Q_MODEL_ID,
  AGENT_Q_PROVIDER_ID,
  isAgentQModelId
} from "../agentQProviderPlugin.ts"
import {
  FIREWORKS_DEEPSEEK_V4P1_FLASH_ULTRAFAST_MODEL_ID,
  FIREWORKS_PROVIDER_ID,
  isFireworksDeepSeekUltrafastModelId,
  isFireworksModelId
} from "../fireworksProviderPlugin.ts"
import {
  CONFIDENTIAL_QWEN4_MODEL_ID,
  DEFAULT_NEON_MODEL_ID,
  isConfidentialQwen4ModelId,
  OPENAGENTS_PROVIDER_ID
} from "../neonProviderPlugin.ts"
import {
  DEFAULT_PSIONIC_MODEL_ID,
  isPsionicErgoLocalModelId,
  isPsionicErgoModelId,
  isPsionicQwen4ModelId,
  PSIONIC_ERGO_LOCAL_MODEL_ID,
  PSIONIC_ERGO_MODEL_ID,
  PSIONIC_PROVIDER_ID,
  PSIONIC_QWEN4_MODEL_ID
} from "../psionicProviderPlugin.ts"
import {
  isSubqModelId,
  resolveSubqModelId,
  SUBQ_PROVIDER_ID
} from "../subqProviderPlugin.ts"

export const parseModelRef = (
  rawModel?: string | undefined
): Model.Ref => {
  const clean = rawModel?.trim() ?? ""
  const lower = clean.toLowerCase()
  if (isAgentQModelId(lower)) {
    return Model.Ref.make({
      providerID: Provider.ID.make(AGENT_Q_PROVIDER_ID),
      id: Model.ID.make(AGENT_Q_MODEL_ID)
    })
  }
  if (isConfidentialQwen4ModelId(lower)) {
    return Model.Ref.make({
      providerID: Provider.ID.make(OPENAGENTS_PROVIDER_ID),
      id: Model.ID.make(CONFIDENTIAL_QWEN4_MODEL_ID)
    })
  }
  if (isSubqModelId(lower)) {
    return Model.Ref.make({
      providerID: Provider.ID.make(SUBQ_PROVIDER_ID),
      id: Model.ID.make(resolveSubqModelId(clean))
    })
  }
  if (isFireworksModelId(lower)) {
    if (isFireworksDeepSeekUltrafastModelId(lower)) {
      return Model.Ref.make({
        providerID: Provider.ID.make(FIREWORKS_PROVIDER_ID),
        id: Model.ID.make(FIREWORKS_DEEPSEEK_V4P1_FLASH_ULTRAFAST_MODEL_ID)
      })
    }
    const stripped = lower.startsWith(`${FIREWORKS_PROVIDER_ID}/`)
      ? clean.slice(FIREWORKS_PROVIDER_ID.length + 1).trim()
      : clean
    return Model.Ref.make({
      providerID: Provider.ID.make(FIREWORKS_PROVIDER_ID),
      id: Model.ID.make(stripped || FIREWORKS_DEEPSEEK_V4P1_FLASH_ULTRAFAST_MODEL_ID)
    })
  }
  if (isPsionicQwen4ModelId(lower)) {
    return Model.Ref.make({
      providerID: Provider.ID.make(PSIONIC_PROVIDER_ID),
      id: Model.ID.make(PSIONIC_QWEN4_MODEL_ID)
    })
  }
  if (isPsionicErgoLocalModelId(lower)) {
    return Model.Ref.make({
      providerID: Provider.ID.make(PSIONIC_PROVIDER_ID),
      id: Model.ID.make(PSIONIC_ERGO_LOCAL_MODEL_ID)
    })
  }
  if (isPsionicErgoModelId(lower) || lower === "ergo" || lower === "oa:ergo") {
    return Model.Ref.make({
      providerID: Provider.ID.make(PSIONIC_PROVIDER_ID),
      id: Model.ID.make(PSIONIC_ERGO_MODEL_ID)
    })
  }
  if (
    lower === "local" ||
    lower === "oa:local" ||
    lower === "inkling" ||
    lower === DEFAULT_PSIONIC_MODEL_ID ||
    lower.startsWith(`${DEFAULT_PSIONIC_MODEL_ID}-`) ||
    lower.startsWith(`${PSIONIC_PROVIDER_ID}/`)
  ) {
    return Model.Ref.make({
      providerID: Provider.ID.make(PSIONIC_PROVIDER_ID),
      id: Model.ID.make(DEFAULT_PSIONIC_MODEL_ID)
    })
  }
  if (
    clean.length === 0 ||
    clean === "default" ||
    clean === "auto" ||
    clean === "cloud" ||
    clean === "neon" ||
    clean === "gemini-4-neon" ||
    clean === "oa:gemini-4-neon" ||
    clean === "google/gemini-4-neon" ||
    clean === "openagents/google/gemini-4-neon"
  ) {
    return Model.Ref.make({
      providerID: Provider.ID.make(OPENAGENTS_PROVIDER_ID),
      id: Model.ID.make(DEFAULT_NEON_MODEL_ID)
    })
  }
  if (clean.startsWith(`${OPENAGENTS_PROVIDER_ID}/`)) {
    return Model.Ref.make({
      providerID: Provider.ID.make(OPENAGENTS_PROVIDER_ID),
      id: Model.ID.make(clean.slice(OPENAGENTS_PROVIDER_ID.length + 1))
    })
  }
  if (clean.startsWith("google/gemini-")) {
    return Model.Ref.make({
      providerID: Provider.ID.make(OPENAGENTS_PROVIDER_ID),
      id: Model.ID.make(clean)
    })
  }
  if (clean.startsWith("gemini-")) {
    return Model.Ref.make({
      providerID: Provider.ID.make(OPENAGENTS_PROVIDER_ID),
      id: Model.ID.make(`google/${clean}`)
    })
  }
  const slash = clean.indexOf("/")
  if (slash > 0 && slash < clean.length - 1) {
    return Model.Ref.make({
      providerID: Provider.ID.make(clean.slice(0, slash)),
      id: Model.ID.make(clean.slice(slash + 1))
    })
  }
  return Model.Ref.make({
    providerID: Provider.ID.make(OPENAGENTS_PROVIDER_ID),
    id: Model.ID.make(clean)
  })
}
