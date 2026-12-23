/**
 * Binds a root `ChatSession` to both the multi-session checkout safety registry (`#15043`)
 * and the `HostMemoryGuard` idle helper eviction registry (`#15044`).
 */
import {
  registerActiveCheckoutSession,
  type SnapshotTurnSummaryLike
} from "@openagentsinc/agent/psionic-engine/rewindCheckoutSafety.ts"
import type { FileStateCache } from "../tools/workspaceTools.ts"
import { registerIdleHelperEvictionTarget } from "./hostMemoryGuard.ts"

export interface BindSessionLifecycleTargetsInput {
  readonly sessionId: string
  readonly depth: number
  readonly getCwd: () => string
  readonly getTurnSnapshots: () => { readonly listTurns: () => ReadonlyArray<SnapshotTurnSummaryLike> }
  readonly getFileStateCache: () => FileStateCache
  readonly isActive: () => boolean
  readonly isActiveForegroundTurn: () => boolean
  readonly evictIdleHelpers: () => number
}

export function bindChatSessionLifecycleTargets(
  input: BindSessionLifecycleTargetsInput
): (() => void) | undefined {
  if (input.depth > 0) return undefined
  const unregisterCheckout = registerActiveCheckoutSession({
    sessionId: input.sessionId,
    isSubagent: false,
    getCwd: input.getCwd,
    getTurnSnapshots: input.getTurnSnapshots,
    getFileStateCache: input.getFileStateCache,
    isActive: input.isActive
  })
  const unregisterHelper = registerIdleHelperEvictionTarget({
    id: input.sessionId,
    isActiveForegroundTurn: input.isActiveForegroundTurn,
    evictIdleHelpers: input.evictIdleHelpers
  })
  return () => {
    unregisterCheckout()
    unregisterHelper()
  }
}
