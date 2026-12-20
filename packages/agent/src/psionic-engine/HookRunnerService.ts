/**
 * Composable Effect v4 `HookRunnerService` for `PsionicEngine` (`#14899`).
 *
 * Executes lifecycle and tool-interception hooks (`UserPromptSubmit`, `PreToolUse`,
 * `PostToolUse`, `PreCompact`, `PostCompact`, `Stop`, `SubagentStart`, `SubagentStop`)
 * purely in `Effect` with zero interior `Effect.runPromise` escapes, supporting both
 * Psionic Code user/project hooks and Desktop/Web programmatic plugin hooks.
 *
 * Pure local core — zero cloud imports.
 */
import { makeLocationNode } from "@openagentsinc/shared/effect"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { PsionicHookBlockedError } from "./errors.ts"
import { SessionEventBus, SessionEventBusNode } from "./SessionEventBus.ts"

export const ENGINE_HOOK_PHASES = [
  "UserPromptSubmit",
  "PreToolUse",
  "PostToolUse",
  "PreSkillShellCommand",
  "Interrupt",
  "PreCompact",
  "PostCompact",
  "Stop",
  "SubagentStart",
  "SubagentStop"
] as const

export type EngineHookPhase = (typeof ENGINE_HOOK_PHASES)[number]

export type EngineInterruptSource = "escape" | "ctrl_c" | "abort" | "steer" | "interrupt"

export function classifyEngineInterruptSource(rawReason: unknown): EngineInterruptSource {
  const text = typeof rawReason === "string" ? rawReason.trim() : String(rawReason ?? "").trim()
  if (/esc(?:ape)?/i.test(text)) return "escape"
  if (/sigint|ctrl[-_\s]?c/i.test(text)) return "ctrl_c"
  if (/steer/i.test(text)) return "steer"
  if (/abort|cancel/i.test(text)) return "abort"
  return "interrupt"
}

export interface UserPromptHookPayload {
  readonly sessionId: string
  readonly turnId: string
  readonly prompt: string
  readonly cwd: string
}

export interface UserPromptHookResult {
  readonly blocked?: boolean | undefined
  readonly blockReason?: string | undefined
  readonly updatedPrompt?: string | undefined
  readonly additionalContext?: string | undefined
}

export interface PreToolUseHookPayload {
  readonly sessionId: string
  readonly turnId: string
  readonly toolCallId: string
  readonly toolName: string
  readonly rawArgs: string
  readonly cwd: string
}

export interface PreToolUseHookResult {
  readonly decision?: "allow" | "deny" | "ask" | undefined
  readonly reason?: string | undefined
  readonly updatedRawArgs?: string | undefined
  readonly additionalContext?: string | undefined
}

export interface PostToolUseHookPayload {
  readonly sessionId: string
  readonly turnId: string
  readonly toolCallId: string
  readonly toolName: string
  readonly rawArgs: string
  readonly content: string
  readonly ok: boolean
  readonly cwd: string
}

export interface PostToolUseHookResult {
  readonly updatedContent?: string | undefined
  readonly additionalContext?: string | undefined
}

export interface StopHookPayload {
  readonly sessionId: string
  readonly turnId: string
  readonly finalText: string
  readonly cwd: string
}

export interface StopHookResult {
  readonly continueWithPrompt?: string | undefined
}

export interface PreSkillShellCommandHookPayload {
  readonly sessionId: string
  readonly turnId?: string | undefined
  readonly skillName: string
  readonly skillPath: string
  readonly skillSource?: string | undefined
  readonly command: string
  readonly cwd: string
}

export interface PreSkillShellCommandHookResult {
  readonly decision?: "allow" | "deny" | "ask" | undefined
  readonly reason?: string | undefined
  readonly updatedCommand?: string | undefined
  readonly additionalContext?: string | undefined
}

export interface InterruptHookPayload {
  readonly sessionId: string
  readonly turnId?: string | undefined
  readonly turn?: number | undefined
  readonly round?: number | undefined
  readonly reason: string
  readonly source: EngineInterruptSource
  readonly cwd: string
}

export interface InterruptHookResult {
  readonly additionalContext?: string | undefined
}

export interface EngineHookInterceptor {
  readonly id: string
  readonly onUserPromptSubmit?:
    | ((payload: UserPromptHookPayload) => Effect.Effect<UserPromptHookResult>)
    | undefined
  readonly onPreToolUse?:
    | ((payload: PreToolUseHookPayload) => Effect.Effect<PreToolUseHookResult>)
    | undefined
  readonly onPostToolUse?:
    | ((payload: PostToolUseHookPayload) => Effect.Effect<PostToolUseHookResult>)
    | undefined
  readonly onPreSkillShellCommand?:
    | ((payload: PreSkillShellCommandHookPayload) => Effect.Effect<PreSkillShellCommandHookResult>)
    | undefined
  readonly onInterrupt?:
    | ((payload: InterruptHookPayload) => Effect.Effect<InterruptHookResult>)
    | undefined
  readonly onStop?:
    | ((payload: StopHookPayload) => Effect.Effect<StopHookResult>)
    | undefined
}

export interface HookRunnerServiceShape {
  readonly register: (interceptor: EngineHookInterceptor) => () => void
  readonly listInterceptors: () => ReadonlyArray<string>
  readonly runUserPromptSubmit: (
    payload: UserPromptHookPayload
  ) => Effect.Effect<{ readonly prompt: string; readonly contextNotes: ReadonlyArray<string> }, PsionicHookBlockedError>
  readonly runPreToolUse: (
    payload: PreToolUseHookPayload
  ) => Effect.Effect<{
    readonly decision?: "allow" | "deny" | "ask" | undefined
    readonly reason?: string | undefined
    readonly rawArgs: string
    readonly contextNotes: ReadonlyArray<string>
  }>
  readonly runPostToolUse: (
    payload: PostToolUseHookPayload
  ) => Effect.Effect<{
    readonly content: string
    readonly contextNotes: ReadonlyArray<string>
  }>
  readonly runPreSkillShellCommand: (
    payload: PreSkillShellCommandHookPayload
  ) => Effect.Effect<{
    readonly decision?: "allow" | "deny" | "ask" | undefined
    readonly reason?: string | undefined
    readonly command: string
    readonly contextNotes: ReadonlyArray<string>
  }>
  readonly runInterrupt: (
    payload: InterruptHookPayload
  ) => Effect.Effect<{
    readonly contextNotes: ReadonlyArray<string>
  }>
  readonly runStop: (
    payload: StopHookPayload
  ) => Effect.Effect<StopHookResult>
}

export class HookRunnerService extends Context.Service<
  HookRunnerService,
  HookRunnerServiceShape
>()("@openagentsinc/agent/psionic-engine/HookRunnerService") {}

export const makeHookRunnerService = Effect.fn("PsionicEngine.HookRunnerService.make")(
  function* (initialInterceptors: ReadonlyArray<EngineHookInterceptor> = []) {
    const bus = yield* SessionEventBus
    const interceptors: Array<EngineHookInterceptor> = [...initialInterceptors]

    const register = (interceptor: EngineHookInterceptor): (() => void) => {
      interceptors.push(interceptor)
      return () => {
        const idx = interceptors.findIndex((i) => i.id === interceptor.id)
        if (idx >= 0) interceptors.splice(idx, 1)
      }
    }

    const runUserPromptSubmit = Effect.fn("PsionicEngine.HookRunnerService.runUserPromptSubmit")(
      function* (payload: UserPromptHookPayload) {
        let prompt = payload.prompt
        const contextNotes: Array<string> = []
        for (const hook of [...interceptors]) {
          if (!hook.onUserPromptSubmit) continue
          const res = yield* hook.onUserPromptSubmit({ ...payload, prompt })
          if (res.blocked) {
            return yield* new PsionicHookBlockedError({
              hookEvent: "UserPromptSubmit",
              message: res.blockReason ?? `Blocked by UserPromptSubmit hook '${hook.id}'`
            })
          }
          if (res.updatedPrompt !== undefined) {
            prompt = res.updatedPrompt
          }
          if (res.additionalContext && res.additionalContext.trim().length > 0) {
            contextNotes.push(res.additionalContext.trim())
          }
        }
        return { prompt, contextNotes }
      }
    )

    const runPreToolUse = Effect.fn("PsionicEngine.HookRunnerService.runPreToolUse")(function* (
      payload: PreToolUseHookPayload
    ) {
      let rawArgs = payload.rawArgs
      let decision: "allow" | "deny" | "ask" | undefined
      let reason: string | undefined
      const contextNotes: Array<string> = []

      for (const hook of [...interceptors]) {
        if (!hook.onPreToolUse) continue
        const res = yield* hook.onPreToolUse({ ...payload, rawArgs })
        if (res.updatedRawArgs !== undefined) {
          rawArgs = res.updatedRawArgs
        }
        if (res.additionalContext && res.additionalContext.trim().length > 0) {
          contextNotes.push(res.additionalContext.trim())
        }
        if (res.decision === "deny") {
          decision = "deny"
          reason = res.reason ?? `Denied by PreToolUse hook '${hook.id}'`
          break
        }
        if (res.decision === "ask" && decision !== "deny") {
          decision = "ask"
          reason = res.reason
        } else if (res.decision === "allow" && decision === undefined) {
          decision = "allow"
          reason = res.reason
        }
      }

      return {
        ...(decision !== undefined ? { decision } : {}),
        ...(reason !== undefined ? { reason } : {}),
        rawArgs,
        contextNotes
      }
    })

    const runPostToolUse = Effect.fn("PsionicEngine.HookRunnerService.runPostToolUse")(function* (
      payload: PostToolUseHookPayload
    ) {
      let content = payload.content
      const contextNotes: Array<string> = []
      for (const hook of [...interceptors]) {
        if (!hook.onPostToolUse) continue
        const res = yield* hook.onPostToolUse({ ...payload, content })
        if (res.updatedContent !== undefined) {
          content = res.updatedContent
        }
        if (res.additionalContext && res.additionalContext.trim().length > 0) {
          contextNotes.push(res.additionalContext.trim())
        }
      }
      if (contextNotes.length > 0) {
        yield* bus.publish({
          sessionId: payload.sessionId,
          kind: "turn.event",
          turnId: payload.turnId,
          payload: { hookPhase: "PostToolUse", notesCount: contextNotes.length }
        })
      }
      return { content, contextNotes }
    })

    const runPreSkillShellCommand = Effect.fn(
      "PsionicEngine.HookRunnerService.runPreSkillShellCommand"
    )(function* (payload: PreSkillShellCommandHookPayload) {
      let command = payload.command
      let decision: "allow" | "deny" | "ask" | undefined
      let reason: string | undefined
      const contextNotes: Array<string> = []

      for (const hook of [...interceptors]) {
        if (!hook.onPreSkillShellCommand) continue
        const res = yield* hook.onPreSkillShellCommand({ ...payload, command })
        if (res.updatedCommand !== undefined && res.updatedCommand.trim().length > 0) {
          command = res.updatedCommand
        }
        if (res.additionalContext && res.additionalContext.trim().length > 0) {
          contextNotes.push(res.additionalContext.trim())
        }
        if (res.decision === "deny") {
          decision = "deny"
          reason = res.reason ?? `Denied by PreSkillShellCommand hook '${hook.id}'`
          break
        }
        if (res.decision === "ask" && decision !== "deny") {
          decision = "ask"
          reason = res.reason
        } else if (res.decision === "allow" && decision === undefined) {
          decision = "allow"
          reason = res.reason
        }
      }

      yield* bus.publish({
        sessionId: payload.sessionId,
        kind: "turn.event",
        ...(payload.turnId !== undefined ? { turnId: payload.turnId } : {}),
        payload: {
          hookPhase: "PreSkillShellCommand",
          skillName: payload.skillName,
          decision: decision ?? "allow"
        }
      })

      return {
        ...(decision !== undefined ? { decision } : {}),
        ...(reason !== undefined ? { reason } : {}),
        command,
        contextNotes
      }
    })

    const runInterrupt = Effect.fn("PsionicEngine.HookRunnerService.runInterrupt")(function* (
      payload: InterruptHookPayload
    ) {
      const contextNotes: Array<string> = []
      for (const hook of [...interceptors]) {
        if (!hook.onInterrupt) continue
        const res = yield* hook.onInterrupt(payload)
        if (res.additionalContext && res.additionalContext.trim().length > 0) {
          contextNotes.push(res.additionalContext.trim())
        }
      }
      yield* bus.publish({
        sessionId: payload.sessionId,
        kind: "turn.event",
        ...(payload.turnId !== undefined ? { turnId: payload.turnId } : {}),
        payload: {
          hookPhase: "Interrupt",
          source: payload.source,
          reason: payload.reason,
          notesCount: contextNotes.length
        }
      })
      return { contextNotes }
    })

    const runStop = Effect.fn("PsionicEngine.HookRunnerService.runStop")(function* (
      payload: StopHookPayload
    ) {
      for (const hook of [...interceptors]) {
        if (!hook.onStop) continue
        const res = yield* hook.onStop(payload)
        if (res.continueWithPrompt && res.continueWithPrompt.trim().length > 0) {
          return { continueWithPrompt: res.continueWithPrompt.trim() }
        }
      }
      return {}
    })

    return HookRunnerService.of({
      register,
      listInterceptors: () => interceptors.map((i) => i.id),
      runUserPromptSubmit,
      runPreToolUse,
      runPostToolUse,
      runPreSkillShellCommand,
      runInterrupt,
      runStop
    })
  }
)

export const HookRunnerDefaultLayer = Layer.effect(
  HookRunnerService,
  makeHookRunnerService()
)

export const HookRunnerNode = makeLocationNode({
  service: HookRunnerService,
  layer: HookRunnerDefaultLayer,
  deps: [SessionEventBusNode]
})
