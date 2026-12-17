import type { PsionicRuntimeBackend } from "./psionic-backend/index.ts"
import type { Session } from "@opencode/schema"
import { Effect } from "effect"
import { AgentTurnError } from "./agentRuntimeErrors.ts"
import { AGENT_Q_PROVIDER_ID } from "../agentQProviderPlugin.ts"
import { DEFAULT_NEON_MODEL_ID, OPENAGENTS_PROVIDER_ID } from "../neonProviderPlugin.ts"
import type { OpenAgentsEngineContext } from "./engineInternals.ts"
import type { AgentQSmartFallbackResolution, OpenAgentsEngineEvent } from "./engineTypes.ts"
import { parseModelRef } from "./openCodeLayer.ts"

/**
 * Pre-flight smart routing for Agent Q (`agent-q/agent-q`) turns.
 *
 * When local `psionic-qwen4-serve` is selected and fails to start (e.g., VRAM contention,
 * missing weights, unsupported GPU), routes to the best available fallback (Tailscale peer,
 * signed-in OpenAgents Cloud, or configured BYOK provider) and emits a transparent
 * `turn_status` notice — or fails fast with the exact local root-cause error.
 */
export function resolveAgentQTurnRouteOrFailEffect(input: {
  readonly ctx: OpenAgentsEngineContext
  readonly oc: PsionicRuntimeBackend
  readonly sessionID: Session.ID
  readonly targetProviderID: string
  readonly targetConvId: string
  readonly convField: { readonly conversationId?: string }
  readonly emit: (ev: OpenAgentsEngineEvent) => void
}): Effect.Effect<void, AgentTurnError> {
  const { ctx, oc, sessionID, targetProviderID, targetConvId, convField, emit } = input
  if (targetProviderID !== AGENT_Q_PROVIDER_ID) {
    return Effect.void
  }
  const ensureLocalQwen4 =
    ctx.options.agentQ?.ensureQwen4ServerBaseUrl ??
    ctx.options.psionic?.ensureQwen4ServerBaseUrl
  if (!ensureLocalQwen4) {
    return Effect.void
  }

  return Effect.gen(function* () {
    const remoteRoute = ctx.options.agentQ?.resolveInferenceRoute
      ? yield* Effect.promise(() =>
          Promise.resolve(ctx.options.agentQ!.resolveInferenceRoute!(String(sessionID))).catch(
            () => null
          )
        )
      : null
    const isRemoteActive = remoteRoute != null && remoteRoute.kind !== "local"
    if (isRemoteActive) {
      return
    }

    const localProbe = yield* Effect.promise(() =>
      ensureLocalQwen4()
        .then(() => ({ ok: true as const }))
        .catch((err: unknown) => ({
          ok: false as const,
          error: err instanceof Error ? err.message : String(err)
        }))
    )
    if (localProbe.ok) {
      return
    }

    let fallback: AgentQSmartFallbackResolution | null = null
    if (ctx.options.resolveAgentQUnavailableFallback) {
      fallback = yield* Effect.promise(() =>
        Promise.resolve(
          ctx.options.resolveAgentQUnavailableFallback!({
            sessionId: String(sessionID),
            ...(targetConvId ? { conversationId: targetConvId } : {}),
            localError: localProbe.error
          })
        ).catch(() => null)
      )
    } else if (ctx.authHeader && ctx.authHeader.trim().length > 0) {
      fallback = {
        fallbackModelId: `${OPENAGENTS_PROVIDER_ID}/${DEFAULT_NEON_MODEL_ID}`,
        routeLabel: "OpenAgents Cloud",
        reason: localProbe.error
      }
    }

    if (fallback?.fallbackModelId) {
      const fallbackRef = parseModelRef(fallback.fallbackModelId)
      yield* oc.sessions
        .switchModel({
          sessionID,
          model: fallbackRef
        })
        .pipe(
          Effect.mapError(
            (err) =>
              new AgentTurnError({
                sessionId: String(sessionID),
                message: err instanceof Error ? err.message : String(err),
                cause: err
              })
          )
        )
      ctx.sessionModel.set(sessionID, fallback.fallbackModelId)
      emit({
        kind: "turn_status",
        phase: `Routed to ${fallback.routeLabel ?? "Cloud"}`,
        ...(fallback.reason ? { detail: fallback.reason } : {}),
        sessionId: String(sessionID),
        ...convField
      })
      return
    }

    if (fallback?.reroutedRemote) {
      emit({
        kind: "turn_status",
        phase: `Routed to ${fallback.routeLabel ?? "remote GPU"}`,
        ...(fallback.reason ? { detail: fallback.reason } : {}),
        sessionId: String(sessionID),
        ...convField
      })
      return
    }

    return yield* Effect.fail(
      new AgentTurnError({
        sessionId: String(sessionID),
        message: localProbe.error
      })
    )
  })
}
