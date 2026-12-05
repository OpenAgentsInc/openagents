// Firm reason: 6 (Desktop BYOK & local model catalog adapter adding Qwen4-35B-A3B local picker option onto @openagentsinc/agent #14325 #14337).
import {
  DEFAULT_QWEN4_CONTEXT_TOKENS,
  DEFAULT_QWEN4_OUTPUT_TOKENS
} from "@openagentsinc/agent"
import {
  QWEN4_LOCAL_MODEL_OPTION_ID,
  buildDesktopModelsList as buildAgentDesktopModelsList
} from "@openagentsinc/agent/providers/byokDesktopHelpers.ts"
import type {
  DesktopModelOption,
  ErgoEndpointStatus,
  FireworksEndpointStatus,
  LocalModelSnapshot,
  SubqEndpointStatus
} from "@openagentsinc/shared/electron-bridge.ts"
import { QWEN4_MODEL_CATALOG, getVariantById } from "../psionic/catalog.ts"
import { formatQwen4PickerDisplayName, resolveQwen4LocalPaths } from "../psionic/qwen4-local.ts"
import { resolveDevRepoRoot } from "../workspace/workingDirSwitcher.ts"

export * from "@openagentsinc/agent/providers/openCodeAuth.ts"
export * from "@openagentsinc/agent/providers/byokDesktopHelpers.ts"
export { formatQwen4PickerDisplayName }

export function buildDesktopModelsList(
  localSnapshot: LocalModelSnapshot | null,
  ergoStatus?: ErgoEndpointStatus | null,
  subqStatus?: SubqEndpointStatus | null,
  fireworksStatus?: FireworksEndpointStatus | null,
  ergoLocalReady?: boolean,
  qwen4LocalReady?: boolean
): ReadonlyArray<DesktopModelOption> {
  const base = buildAgentDesktopModelsList(
    localSnapshot,
    ergoStatus,
    subqStatus,
    fireworksStatus,
    ergoLocalReady
  )
  if (base.some((m) => m.id === QWEN4_LOCAL_MODEL_OPTION_ID)) {
    return base
  }

  const qwen4Snap = localSnapshot?.qwen4 ?? null
  const proc = process as NodeJS.Process & { defaultApp?: boolean; resourcesPath?: string }
  const qwen4Resolved =
    qwen4LocalReady !== undefined || qwen4Snap !== null
      ? null
      : resolveQwen4LocalPaths({
          resourcesPath: typeof proc.resourcesPath === "string" ? proc.resourcesPath : undefined,
          isPackaged: Boolean(typeof proc.resourcesPath === "string" && !proc.defaultApp),
          repoRoot: resolveDevRepoRoot()
        })

  const supported =
    qwen4LocalReady !== undefined
      ? true
      : qwen4Snap !== null
        ? qwen4Snap.supported || localSnapshot?.hardware.backend !== "none"
        : Boolean(qwen4Resolved?.supported)
  if (!supported) {
    return base
  }

  const ready =
    qwen4LocalReady !== undefined
      ? qwen4LocalReady
      : qwen4Snap !== null
        ? Boolean(qwen4Snap.installed && qwen4Snap.supported)
        : Boolean(qwen4Resolved?.installed)

  const activeQwen4VariantId = qwen4Snap?.activeVariantId ?? qwen4Resolved?.variantId ?? null
  const activeQwen4Variant =
    (activeQwen4VariantId
      ? localSnapshot?.variants.find((v) => v.id === activeQwen4VariantId) ??
        getVariantById(activeQwen4VariantId, QWEN4_MODEL_CATALOG)
      : null) ?? null
  const contextLimit =
    qwen4Snap && qwen4Snap.effectiveContextTokens >= 4096
      ? qwen4Snap.effectiveContextTokens
      : DEFAULT_QWEN4_CONTEXT_TOKENS
  const outputLimit = Math.min(DEFAULT_QWEN4_OUTPUT_TOKENS, Math.floor(contextLimit / 4))
  const name = formatQwen4PickerDisplayName({
    installed: ready,
    quantization: activeQwen4Variant?.quantization ?? null,
    mtpActive: qwen4Snap ? qwen4Snap.server.mtpActive : Boolean(qwen4Resolved?.mtpPresent && ready),
    visionReady: qwen4Snap
      ? qwen4Snap.server.visionReady
      : Boolean(qwen4Resolved?.mmprojPresent && ready)
  })

  const contentionWarningText =
    localSnapshot?.hardware.verdict === "LM_HW_VRAM_CONTENTION"
      ? localSnapshot.hardware.reason
      : undefined
  const bootstrapStatusText =
    localSnapshot?.bootstrap &&
    localSnapshot.bootstrap.phase !== "idle" &&
    localSnapshot.bootstrap.phase !== "ready" &&
    localSnapshot.bootstrap.statusText
      ? localSnapshot.bootstrap.statusText
      : undefined
  const activeSnapVariant = activeQwen4VariantId
    ? localSnapshot?.variants.find((v) => v.id === activeQwen4VariantId)
    : undefined

  const qwen4Opt: DesktopModelOption = {
    id: QWEN4_LOCAL_MODEL_OPTION_ID,
    name,
    contextLimit,
    outputLimit,
    local: true,
    ready,
    ...(activeSnapVariant?.measuredTokPerSec !== undefined
      ? { measuredTokPerSec: activeSnapVariant.measuredTokPerSec }
      : {}),
    ...(activeSnapVariant?.verifiedTools !== undefined
      ? { verifiedTools: activeSnapVariant.verifiedTools }
      : {}),
    ...(activeSnapVariant?.verifiedVision !== undefined
      ? { verifiedVision: activeSnapVariant.verifiedVision }
      : {}),
    ...(bootstrapStatusText !== undefined ? { bootstrapStatusText } : {}),
    ...(contentionWarningText !== undefined ? { contentionWarningText } : {})
  }

  // Insert immediately after local Inkling / Ergo options.
  const out = [...base]
  let insertIdx = out.findIndex((m) => !m.local && m.id.startsWith("psionic/ergo-1.1t"))
  if (insertIdx < 0) {
    insertIdx = out.length
  }
  out.splice(insertIdx, 0, qwen4Opt)
  return out
}
