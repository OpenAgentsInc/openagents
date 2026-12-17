/**
 * Default pure-Effect `PsionicSessionDriver` used when no host-specific session driver
 * (such as `ChatSession`) is injected into `SessionHost`.
 *
 * Pure local core — zero cloud URLs or third-party provider imports.
 */
import * as Effect from "effect/Effect"
import { InvalidRequestError } from "../protocol/errors.ts"
import type {
  CreateSessionDriverContext,
  PsionicSessionDriver,
  PsionicSessionInstance
} from "./sessionTypes.ts"

export function makeDefaultSessionDriver(): PsionicSessionDriver {
  return {
    createSession: (ctx: CreateSessionDriverContext) =>
      Effect.sync((): PsionicSessionInstance => {
        let title = ctx.request.title?.trim() || "Psionic Session"
        let model = ctx.request.model?.trim() || "local/pq4a"
        const baseUrl = ctx.request.baseUrl?.trim() || "http://127.0.0.1:8093/v1"
        let permissionMode = ctx.request.permissionMode?.trim() || "auto"
        let reasoningEffort = ctx.request.reasoningEffort?.trim() || "medium"
        const history: Array<{ readonly prompt: string; readonly reply: string }> = []

        return {
          getTitle: () => title,
          setTitle: (next) => {
            title = next
          },
          getModel: () => model,
          setModel: (next) => {
            model = next
          },
          getProvider: () => "psionic-pq4a",
          getBaseUrl: () => baseUrl,
          getPermissionMode: () => permissionMode,
          setPermissionMode: (next) => {
            permissionMode = next
          },
          getReasoningEffort: () => reasoningEffort,
          setReasoningEffort: (next) => {
            reasoningEffort = next
          },
          getContextWindowTokens: () => 32_768,
          getAvailableModels: () => [model],
          runTurn: (turnCtx) =>
            Effect.gen(function* () {
              if (turnCtx.signal.aborted) {
                return { text: "" }
              }
              const replyText = `Echo (${model}): ${turnCtx.prompt}`
              yield* turnCtx.emitTurnEvent({
                _tag: "Delta",
                text: replyText
              })
              const usage = {
                inputTokens: Math.max(1, Math.ceil(turnCtx.prompt.length / 4)),
                outputTokens: Math.max(1, Math.ceil(replyText.length / 4))
              }
              yield* turnCtx.emitTurnEvent({
                _tag: "Done",
                text: replyText,
                usage
              })
              history.push({ prompt: turnCtx.prompt, reply: replyText })
              return { text: replyText, usage }
            }),
          rewind: (req) =>
            Effect.gen(function* () {
              const count = req.turns ?? 1
              if (count < 1) {
                return yield* new InvalidRequestError({
                  field: "turns",
                  message: "Rewind turns must be >= 1"
                })
              }
              const removed = history.splice(Math.max(0, history.length - count), count).length
              return {
                ok: true,
                rewoundTurns: removed,
                message: `Rewound ${removed} turn(s)`
              }
            })
        }
      })
  }
}
