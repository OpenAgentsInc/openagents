/**
 * Layer 2 — Nemotron-3.5-Decision-8B control-plane facade & `DecisionAuditStore` re-export.
 */
import * as Effect from "effect/Effect"
import { cloudCapabilities } from "#capabilities/cloud"
import {
  resolveDecisionEndpoint,
  type DecisionEndpoint
} from "@openagentsinc/agent/providers/systemOneDecision.ts"
import type { DecisionGateSettings } from "../systemone/decisionAuditStore.ts"

export * from "../systemone/decisionAuditStore.ts"

export const resolveActiveDecisionEndpoint = (
  settings: DecisionGateSettings,
  options: {
    readonly env?: NodeJS.ProcessEnv | undefined
    readonly cloudOrigin?: string | undefined
    readonly cloudApiKey?: string | undefined
    readonly fetchImpl?: typeof fetch | undefined
  } = {}
): Effect.Effect<DecisionEndpoint | undefined> => {
  if (!settings.enabled || !cloudCapabilities.cloudEnabled) return Effect.undefined
  return resolveDecisionEndpoint({
    explicitBaseUrl: settings.explicitBaseUrl,
    model: settings.model,
    env: options.env,
    cloudOrigin: options.cloudOrigin,
    cloudApiKey: options.cloudApiKey,
    allowCloudFallback: settings.allowCloudFallback,
    fetchImpl: options.fetchImpl
  })
}
