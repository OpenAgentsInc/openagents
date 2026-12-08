// Firm reason: 6 (Desktop Agent Q smart inference fallback resolver across Tailscale peers, OpenAgents Cloud, and configured BYOK providers).
import type { AgentQSmartFallbackResolution } from "@openagentsinc/agent"
import {
  DEFAULT_NEON_MODEL_ID,
  DEFAULT_SUBQ_MODEL_ID,
  FIREWORKS_DEEPSEEK_V4P1_FLASH_ULTRAFAST_MODEL_ID,
  FIREWORKS_PROVIDER_ID,
  OPENAGENTS_PROVIDER_ID,
  PSIONIC_ERGO_MODEL_ID,
  PSIONIC_PROVIDER_ID,
  SUBQ_PROVIDER_ID
} from "@openagentsinc/agent"

export interface DesktopAgentQFallbackDeps {
  readonly isLocalOnlyMode: () => boolean
  readonly isFailClosed?: (() => boolean) | undefined
  readonly resolveFallbackRemoteRoute: (
    sessionId: string
  ) => Promise<{ readonly hostLabel: string; readonly hostId: string } | null>
  readonly getFreshCloudAuthHeader: () => Promise<string | null>
  readonly onCloudAuthRefreshed?: ((authHeader: string) => void) | undefined
  readonly isFireworksAvailable: () => boolean
  readonly isSubqAvailable: () => boolean
  readonly isErgoAvailable: () => boolean
  readonly onLocalFailureNoFallback?: (() => void) | undefined
}

export function summarizeLocalAgentQFailure(localError: string): string {
  const clean = localError.trim()
  if (!clean) return "Local Agent Q unavailable"
  const firstSentence = clean.split(/(?<=[.!?])\s+/)[0]?.trim() ?? clean
  return firstSentence.length > 140 ? `${firstSentence.slice(0, 137)}…` : firstSentence
}

/**
 * Resolves the best available inference fallback when local `psionic-qwen4-serve`
 * cannot serve an Agent Q turn (e.g., VRAM contention, missing weights, unsupported GPU).
 *
 * Priority order:
 *  1. Online Tailscale / Fleet Psionic peer ($0.00, private tailnet)
 *  2. OpenAgents Cloud (`openagents/google/gemini-4-neon`) when Cloud is enabled & signed in
 *  3. Configured & available BYOK provider (Fireworks -> SubQ -> Ergo)
 *  4. `null` (caller surfaces the exact local failure diagnosis)
 */
export async function resolveDesktopAgentQFallback(
  deps: DesktopAgentQFallbackDeps,
  input: {
    readonly sessionId: string
    readonly conversationId?: string | undefined
    readonly localError: string
  }
): Promise<AgentQSmartFallbackResolution | null> {
  if (deps.isFailClosed?.() === true) {
    deps.onLocalFailureNoFallback?.()
    return null
  }

  const reason = summarizeLocalAgentQFailure(input.localError)

  // 1. Online Tailscale / connected Psionic peer.
  const remotePeer = await deps.resolveFallbackRemoteRoute(input.sessionId).catch(() => null)
  if (remotePeer) {
    return {
      reroutedRemote: true,
      routeLabel: `${remotePeer.hostLabel} (Tailscale)`,
      reason
    }
  }

  // 2. OpenAgents Cloud when signed in and not in local_only mode.
  if (!deps.isLocalOnlyMode()) {
    const authHeader = await deps.getFreshCloudAuthHeader().catch(() => null)
    if (typeof authHeader === "string" && authHeader.trim().length > 0) {
      deps.onCloudAuthRefreshed?.(authHeader.trim())
      return {
        fallbackModelId: `${OPENAGENTS_PROVIDER_ID}/${DEFAULT_NEON_MODEL_ID}`,
        routeLabel: "OpenAgents Cloud",
        reason
      }
    }
  }

  // 3. Configured BYOK providers.
  if (deps.isFireworksAvailable()) {
    return {
      fallbackModelId: `${FIREWORKS_PROVIDER_ID}/${FIREWORKS_DEEPSEEK_V4P1_FLASH_ULTRAFAST_MODEL_ID}`,
      routeLabel: "Fireworks",
      reason
    }
  }
  if (deps.isSubqAvailable()) {
    return {
      fallbackModelId: `${SUBQ_PROVIDER_ID}/${DEFAULT_SUBQ_MODEL_ID}`,
      routeLabel: "SubQ",
      reason
    }
  }
  if (deps.isErgoAvailable()) {
    return {
      fallbackModelId: `${PSIONIC_PROVIDER_ID}/${PSIONIC_ERGO_MODEL_ID}`,
      routeLabel: "Ergo",
      reason
    }
  }

  deps.onLocalFailureNoFallback?.()
  return null
}
