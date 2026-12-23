/**
 * Layer 2 — `zealot-gate-96m-q8-v1` control-plane facade & `DecisionAuditStore` re-export.
 *
 * Works in both `local-psionic` (strict loopback `resolveCachedLocalDecisionEndpoint`,
 * `0` cloud imports, `0 B` frontier KV cache eviction) and `cloudEnabled` profiles.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import { cloudCapabilities } from "#capabilities/cloud"
import {
  ZEALOT_GATE_96M_Q8_V1_MODEL_ID,
  resolveCachedLocalDecisionEndpoint,
  resolveDecisionEndpoint,
  type DecisionEndpoint
} from "@openagentsinc/agent/providers/systemOneDecision.ts"
import type { DecisionGateSettings } from "../systemone/decisionAuditStore.ts"

export * from "../systemone/decisionAuditStore.ts"

export interface InstalledZealotGateBundle {
  readonly modelId: typeof ZEALOT_GATE_96M_Q8_V1_MODEL_ID
  readonly modelDir: string
  readonly weightsPath: string
  readonly configPath: string | undefined
  readonly bpePath: string | undefined
}

export function discoverInstalledZealotGateBundle(
  homeDir: string = os.homedir(),
  env: NodeJS.ProcessEnv = process.env
): InstalledZealotGateBundle | undefined {
  const overrideDir = env["PSIONIC_ZEALOT_GATE_DIR"]?.trim()
  const modelDir =
    overrideDir && overrideDir.length > 0
      ? path.resolve(overrideDir)
      : path.join(homeDir, ".openagents", "models", ZEALOT_GATE_96M_Q8_V1_MODEL_ID)
  const weightsPath = path.join(modelDir, `${ZEALOT_GATE_96M_Q8_V1_MODEL_ID}.zq8`)
  if (!fs.existsSync(weightsPath)) return undefined
  const configCandidate = path.join(modelDir, "config.json")
  const bpeCandidate = path.join(modelDir, "zealot-bpe-32k.zbpe")
  return {
    modelId: ZEALOT_GATE_96M_Q8_V1_MODEL_ID,
    modelDir,
    weightsPath,
    configPath: fs.existsSync(configCandidate) ? configCandidate : undefined,
    bpePath: fs.existsSync(bpeCandidate) ? bpeCandidate : undefined
  }
}

export const resolveActiveDecisionEndpoint = (
  settings: DecisionGateSettings,
  options: {
    readonly env?: NodeJS.ProcessEnv | undefined
    readonly cloudOrigin?: string | undefined
    readonly cloudApiKey?: string | undefined
    readonly fetchImpl?: typeof fetch | undefined
  } = {}
): Effect.Effect<DecisionEndpoint | undefined> => {
  if (!settings.enabled) return Effect.undefined
  if (!cloudCapabilities.cloudEnabled) {
    return resolveCachedLocalDecisionEndpoint({
      explicitBaseUrl: settings.explicitBaseUrl,
      model: settings.model ?? ZEALOT_GATE_96M_Q8_V1_MODEL_ID,
      env: options.env,
      fetchImpl: options.fetchImpl
    })
  }
  return resolveDecisionEndpoint({
    explicitBaseUrl: settings.explicitBaseUrl,
    model: settings.model ?? ZEALOT_GATE_96M_Q8_V1_MODEL_ID,
    env: options.env,
    cloudOrigin: options.cloudOrigin,
    cloudApiKey: options.cloudApiKey,
    allowCloudFallback: settings.allowCloudFallback,
    fetchImpl: options.fetchImpl
  })
}
