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
import { resolveQwen4LocalPaths } from "../psionic/qwen4-local.ts"
import { resolveDevRepoRoot } from "../workspace/workingDirSwitcher.ts"

export * from "@openagentsinc/agent/providers/openCodeAuth.ts"
export * from "@openagentsinc/agent/providers/byokDesktopHelpers.ts"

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

  const proc = process as NodeJS.Process & { defaultApp?: boolean; resourcesPath?: string }
  const qwen4Resolved =
    qwen4LocalReady !== undefined
      ? null
      : resolveQwen4LocalPaths({
          resourcesPath: typeof proc.resourcesPath === "string" ? proc.resourcesPath : undefined,
          isPackaged: Boolean(typeof proc.resourcesPath === "string" && !proc.defaultApp),
          repoRoot: resolveDevRepoRoot()
        })

  const supported = qwen4LocalReady !== undefined ? true : Boolean(qwen4Resolved?.supported)
  if (!supported) {
    return base
  }

  const ready = qwen4LocalReady ?? Boolean(qwen4Resolved?.installed)
  const qwen4Opt: DesktopModelOption = {
    id: QWEN4_LOCAL_MODEL_OPTION_ID,
    name: "Qwen4 35B-A3B (Local · $0)",
    contextLimit: DEFAULT_QWEN4_CONTEXT_TOKENS,
    outputLimit: DEFAULT_QWEN4_OUTPUT_TOKENS,
    local: true,
    ready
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
