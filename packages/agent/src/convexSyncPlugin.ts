/**
 * OpenAgents Convex Sync & Conversation-Mapping Effect Plugin (`openagents.convex-sync`).
 *
 * Uses `@opencode/plugin/effect` (`ctx.event.subscribe` Effect `Stream` forked in the
 * plugin Scope) to persist durable `conversationId <-> sessionID` mappings in OpenCode
 * plugin storage and project streaming deltas & completed turns to Convex.
 */
import { Plugin } from "./engine/pluginContract.ts"
import { Effect, Stream } from "effect"

export interface ConvexTurnProjection {
  readonly conversationId: string
  readonly sessionId: string
  readonly role: "assistant"
  readonly text: string
  readonly reasoning: string
  readonly errorText: string
  readonly ending: "finished" | "interrupted" | "error"
  readonly updatedMs: number
}

export interface ConvexSyncPluginOptions {
  /** Maps an OpenCode sessionID back to an OpenAgents Convex conversationId. */
  readonly resolveConversationId: (sessionId: string) => string | null
  /** Optional streaming text/reasoning delta observer. */
  readonly onStreamDelta?:
    | ((delta: {
        readonly conversationId: string
        readonly sessionId: string
        readonly kind: "text" | "reasoning"
        readonly text: string
      }) => void)
    | undefined
  /** Optional terminal turn projection hook (e.g. persist to Convex). */
  readonly onTurnComplete?: ((turn: ConvexTurnProjection) => Promise<void> | void) | undefined
}

interface ActiveTurnAccumulator {
  text: string
  reasoning: string
}

export const createConvexSyncPlugin = (options: ConvexSyncPluginOptions): Plugin.Plugin =>
  Plugin.define({
    id: "openagents.convex-sync",
    effect: (ctx) =>
      Effect.gen(function* () {
        const turnsBySession = new Map<string, ActiveTurnAccumulator>()

        const getAcc = (sessionId: string): ActiveTurnAccumulator => {
          const existing = turnsBySession.get(sessionId)
          if (existing) return existing
          const created: ActiveTurnAccumulator = { text: "", reasoning: "" }
          turnsBySession.set(sessionId, created)
          return created
        }

        const handleEvent = (event: { readonly type: string; readonly data: unknown }) =>
          Effect.gen(function* () {
            const data =
              typeof event.data === "object" && event.data !== null
                ? (event.data as Record<string, unknown>)
                : null
            if (!data) return
            const sessionId = typeof data["sessionID"] === "string" ? data["sessionID"] : ""
            if (sessionId.length === 0) return

            if (event.type === "session.execution.started") {
              turnsBySession.set(sessionId, { text: "", reasoning: "" })
              return
            }

            if (event.type === "session.reasoning.delta") {
              const delta = typeof data["delta"] === "string" ? data["delta"] : ""
              if (delta.length === 0) return
              getAcc(sessionId).reasoning += delta
              const conversationId = options.resolveConversationId(sessionId)
              if (conversationId && options.onStreamDelta) {
                options.onStreamDelta({ conversationId, sessionId, kind: "reasoning", text: delta })
              }
              return
            }

            if (event.type === "session.text.delta") {
              const delta = typeof data["delta"] === "string" ? data["delta"] : ""
              if (delta.length === 0) return
              getAcc(sessionId).text += delta
              const conversationId = options.resolveConversationId(sessionId)
              if (conversationId && options.onStreamDelta) {
                options.onStreamDelta({ conversationId, sessionId, kind: "text", text: delta })
              }
              return
            }

            if (
              event.type === "session.execution.succeeded" ||
              event.type === "session.execution.failed" ||
              event.type === "session.execution.interrupted"
            ) {
              const acc = turnsBySession.get(sessionId) ?? { text: "", reasoning: "" }
              turnsBySession.delete(sessionId)
              const conversationId = options.resolveConversationId(sessionId)
              if (!conversationId) return

              yield* ctx.storage
                .set(`conv-session/${conversationId}`, {
                  sessionId,
                  updatedMs: Date.now()
                })
                .pipe(Effect.ignore)

              if (options.onTurnComplete) {
                const errObj =
                  typeof data["error"] === "object" && data["error"] !== null
                    ? (data["error"] as Record<string, unknown>)
                    : null
                const errorText =
                  event.type === "session.execution.failed"
                    ? typeof errObj?.["message"] === "string"
                      ? errObj["message"]
                      : "Model execution failed."
                    : ""
                const ending: ConvexTurnProjection["ending"] =
                  event.type === "session.execution.succeeded"
                    ? "finished"
                    : event.type === "session.execution.interrupted"
                      ? "interrupted"
                      : "error"
                yield* Effect.tryPromise(() =>
                  Promise.resolve(
                    options.onTurnComplete!({
                      conversationId,
                      sessionId,
                      role: "assistant",
                      text: acc.text,
                      reasoning: acc.reasoning,
                      errorText,
                      ending,
                      updatedMs: Date.now()
                    })
                  )
                ).pipe(Effect.ignore)
              }
            }
          })

        yield* ctx.event
          .subscribe({
            types: [
              "session.execution.started",
              "session.reasoning.delta",
              "session.text.delta",
              "session.execution.succeeded",
              "session.execution.failed",
              "session.execution.interrupted"
            ]
          })
          .pipe(
            Stream.runForEach(handleEvent),
            Effect.ignore,
            Effect.forkScoped
          )
      })
  })
