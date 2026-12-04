// Firm reason: 6 (Desktop LocalModelController adapter layering PLE-aware hardware admission & Qwen4 variants onto @openagentsinc/agent #14325 #14337).
import {
  createLocalModelController as createAgentLocalModelController,
  type LocalModelController as AgentLocalModelController,
  type LocalModelControllerDeps as AgentLocalModelControllerDeps,
  type LocalModelPrefsSlice
} from "@openagentsinc/agent/sidecars/localModelController.ts"
import type { LocalModelSnapshot } from "@openagentsinc/shared/electron-bridge.ts"
import type { DesktopPrefs } from "../storage.ts"
import {
  evaluateHardwarePolicy,
  getVariantById,
  resolveVariantModelFamily,
  type PsionicLocalModelManager
} from "./index.ts"

export type { LocalModelPrefsSlice }

export interface LocalModelControllerDeps
  extends Omit<AgentLocalModelControllerDeps<DesktopPrefs>, "psionic"> {
  readonly psionic: PsionicLocalModelManager
}

export type LocalModelController = AgentLocalModelController<DesktopPrefs>

function enrichSnapshotWithPlePolicy(
  raw: LocalModelSnapshot,
  psionic: PsionicLocalModelManager
): LocalModelSnapshot {
  const hwReport = psionic.getLastHardwareReport()
  if (!hwReport) {
    return raw
  }
  const catalog = psionic.getCatalog()
  const variants = raw.variants.map((vSnap) => {
    const variant = getVariantById(vSnap.id, catalog)
    if (!variant) return vSnap
    const policy = evaluateHardwarePolicy(hwReport, variant)
    return {
      ...vSnap,
      supportedOnHardware: policy.supported,
      hardwareReason: policy.reason
    }
  })
  const activeVariant = getVariantById(raw.activeVariantId, catalog)
  const effectiveContextTokens = psionic.getActiveContextTokens(raw.activeVariantId)
  const activePolicy = activeVariant ? evaluateHardwarePolicy(hwReport, activeVariant) : null
  return {
    ...raw,
    effectiveContextTokens,
    variants,
    ...(activePolicy && resolveVariantModelFamily(activeVariant) === "qwen4-35b-a3b"
      ? {
          hardware: {
            ...raw.hardware,
            recommendedCtx: activePolicy.recommendedCtx
          }
        }
      : {})
  }
}

export function createLocalModelController(deps: LocalModelControllerDeps): LocalModelController {
  const { psionic } = deps
  const inner = createAgentLocalModelController<DesktopPrefs>({
    ...deps,
    psionic: psionic as unknown as AgentLocalModelControllerDeps<DesktopPrefs>["psionic"],
    broadcastLocalModel: (snap) => {
      deps.broadcastLocalModel(enrichSnapshotWithPlePolicy(snap, psionic))
    }
  })

  return {
    ...inner,
    getEffectiveContextTokens: () => psionic.getActiveContextTokens(inner.resolveActiveVariantId()),
    getModelDisplayName: () => {
      const variant = getVariantById(inner.resolveActiveVariantId(), psionic.getCatalog())
      if (!variant) return "Inkling 2 Mini (Local)"
      if (resolveVariantModelFamily(variant) === "qwen4-35b-a3b") {
        return `Qwen4 35B-A3B (Local · ${variant.quantization})`
      }
      return `Inkling 2 Mini (Local · ${variant.quantization})`
    },
    buildSnapshot: () => enrichSnapshotWithPlePolicy(inner.buildSnapshot(), psionic),
    getSnapshotAsync: async () => enrichSnapshotWithPlePolicy(await inner.getSnapshotAsync(), psionic),
    handleInvoke: async (method, params) => {
      const res = await inner.handleInvoke(method, params)
      if (!res || typeof res !== "object") return res
      if ("snapshot" in res && res["snapshot"] && typeof res["snapshot"] === "object") {
        const enriched = enrichSnapshotWithPlePolicy(res["snapshot"] as LocalModelSnapshot, psionic)
        return { ...res, snapshot: enriched }
      }
      return res
    }
  }
}
