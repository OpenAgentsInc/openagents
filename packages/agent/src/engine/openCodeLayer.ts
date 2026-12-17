import {
  AGENT_Q_PROVIDER_ID
} from "../agentQProviderPlugin.ts"
import {
  FIREWORKS_PROVIDER_ID
} from "../fireworksProviderPlugin.ts"
import {
  isConfidentialQwen4ModelId,
  OPENAGENTS_PROVIDER_ID
} from "../neonProviderPlugin.ts"
import {
  DEFAULT_PSIONIC_CONTEXT_TOKENS
} from "../oaHarnessCore.ts"
import {
  makeDesktopCloudAndDelegatesLayer,
  type DesktopCloudAndDelegatesLayerOptions
} from "../psionic-engine/layers/desktopCloudAndDelegates.ts"
import {
  DEFAULT_ERGO_CONTEXT_TOKENS,
  DEFAULT_ERGO_LOCAL_CONTEXT_TOKENS,
  isPsionicErgoLocalModelId,
  isPsionicErgoModelId,
  isPsionicQwen4ModelId,
  PSIONIC_PROVIDER_ID,
  resolvePsionicQwen4ContextLimit,
  type PsionicProviderPluginOptions
} from "../psionicProviderPlugin.ts"
import {
  SUBQ_PROVIDER_ID
} from "../subqProviderPlugin.ts"
import { parseModelRef } from "./parseModelRef.ts"
import {
  PsionicBackendService,
  type PsionicRuntimeBackend
} from "./psionic-backend/index.ts"

export { parseModelRef, PsionicBackendService, type PsionicRuntimeBackend }

export const resolvePsionicActiveContextTokens = (
  modelId: string,
  psionic?: PsionicProviderPluginOptions,
  fallbackWindowTokens?: number
): number => {
  if (isPsionicQwen4ModelId(modelId)) {
    return resolvePsionicQwen4ContextLimit(psionic?.getQwen4ContextLimit?.())
  }
  if (isPsionicErgoLocalModelId(modelId)) {
    const rawErgoLocal = psionic?.getErgoLocalContextLimit?.()
    return typeof rawErgoLocal === "number" && Number.isFinite(rawErgoLocal) && rawErgoLocal >= 4096
      ? Math.floor(rawErgoLocal)
      : DEFAULT_ERGO_LOCAL_CONTEXT_TOKENS
  }
  if (isPsionicErgoModelId(modelId)) {
    const rawErgo = psionic?.getErgoContextLimit?.()
    return typeof rawErgo === "number" && Number.isFinite(rawErgo) && rawErgo >= 4096
      ? Math.floor(rawErgo)
      : DEFAULT_ERGO_CONTEXT_TOKENS
  }
  const rawLimit = psionic?.getContextLimit()
  return typeof rawLimit === "number" && Number.isFinite(rawLimit) && rawLimit > 0
    ? Math.max(1024, Math.floor(rawLimit))
    : (fallbackWindowTokens ?? DEFAULT_PSIONIC_CONTEXT_TOKENS)
}

export const resolveProviderDisplayLabel = (activeRef: {
  readonly providerID: string
  readonly id: string
}): string => {
  if (activeRef.providerID === AGENT_Q_PROVIDER_ID) return "Agent Q"
  if (
    activeRef.providerID === OPENAGENTS_PROVIDER_ID &&
    isConfidentialQwen4ModelId(String(activeRef.id))
  ) {
    return "Confidential Cloud · Psionic Qwen 4 Abliterated"
  }
  if (activeRef.providerID === SUBQ_PROVIDER_ID) return "SubQ Savant"
  if (activeRef.providerID === FIREWORKS_PROVIDER_ID) return "Fireworks AI"
  if (activeRef.providerID === PSIONIC_PROVIDER_ID) {
    if (isPsionicQwen4ModelId(String(activeRef.id))) return "Psionic Qwen 4 Abliterated"
    if (isPsionicErgoLocalModelId(String(activeRef.id))) return "Psionic Ergo Local (Metal 4)"
    if (isPsionicErgoModelId(String(activeRef.id))) return "Psionic Ergo 1.1T"
    return "Psionic Local"
  }
  return `${activeRef.providerID}/${activeRef.id}`
}

export const normalizeBase64ForAttachment = (raw: string): string => {
  let cleaned = raw.trim()
  if (cleaned.startsWith("data:")) {
    const comma = cleaned.indexOf(",")
    if (comma >= 0) cleaned = cleaned.slice(comma + 1)
  }
  cleaned = cleaned.replace(/\s+/g, "")
  const rem = cleaned.length % 4
  if (rem > 0) cleaned += "=".repeat(4 - rem)
  return cleaned
}

/**
 * Creates a scoped Effect `Layer` providing `PsionicBackendService` (`PsionicRuntimeBackend`)
 * wired with `DesktopCloudAndDelegatesLayer` onto `PsionicEngine` (`< 5ms` boot, zero `40ms` poll).
 */
export const makeOpenAgentsOpenCodeLayer = (
  options: DesktopCloudAndDelegatesLayerOptions
) => makeDesktopCloudAndDelegatesLayer(options)
