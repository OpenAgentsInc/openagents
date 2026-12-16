/**
 * Layer 3 — Built-in Plan Mode tools (`enter_plan_mode` and `exit_plan_mode`).
 *
 * - `enter_plan_mode`: Transitions the session into read-only Plan Mode, initializes
 *   the session's persistent Markdown plan file via `PlanStore`, and guides the model
 *   to explore the codebase and write an implementation plan before mutating files.
 * - `exit_plan_mode`: Reads the drafted plan (from inline `plan` arg or disk via
 *   `PlanStore`), opens the interactive `PlanApprovalModal` review gate (when wired),
 *   handles `$EDITOR` reloads, `"Clear context & auto-accept"`, `"Keep context & auto-accept"`,
 *   `"Manually approve edits"`, or revision feedback back to the model.
 */
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import type { AgentPermissionMode } from "../chat/permissions.ts"
import {
  PlanAllowedPromptSchema,
  type PlanAllowedPrompt,
  type PlanStore
} from "../chat/planStore.ts"
import type { WorkspaceTool, WorkspaceToolOutput } from "./workspaceTools.ts"

export const ENTER_PLAN_MODE_TOOL_NAME = "enter_plan_mode" as const
export const EXIT_PLAN_MODE_TOOL_NAME = "exit_plan_mode" as const

export type PlanApprovalOptionId =
  | "clear-context-auto-accept"
  | "keep-context-auto-accept"
  | "manual-approve"
  | "feedback"
  | "cancel"

export interface PlanApprovalRequest {
  readonly sessionId: string
  readonly planPath: string
  readonly planContent: string
  readonly title?: string | undefined
  readonly allowedPrompts: ReadonlyArray<PlanAllowedPrompt>
  readonly revisionCount: number
  readonly contextUsedPercent?: number | undefined
}

export interface PlanApprovalDecision {
  readonly approved: boolean
  readonly option: PlanApprovalOptionId
  readonly clearContext: boolean
  readonly nextPermissionMode?: AgentPermissionMode | undefined
  readonly feedback?: string | undefined
  readonly updatedPlanContent?: string | undefined
}

export type PlanApprovalHandler = (
  request: PlanApprovalRequest
) => Promise<PlanApprovalDecision>

export interface EnterPlanModeToolOptions {
  readonly planStore: PlanStore
  readonly getPermissionMode?: (() => AgentPermissionMode) | undefined
  readonly onEnterPlanMode?:
    | ((info: {
        readonly planPath: string
        readonly title?: string | undefined
        readonly reason?: string | undefined
      }) => void | Promise<void>)
    | undefined
  readonly onConfirmEnter?:
    | ((request: {
        readonly title?: string | undefined
        readonly reason?: string | undefined
      }) => Promise<boolean>)
    | undefined
}

export interface ExitPlanModeToolOptions {
  readonly planStore: PlanStore
  readonly getContextUsedPercent?: (() => number | undefined) | undefined
  readonly onPlanApprovalRequest?: PlanApprovalHandler | undefined
  readonly onPlanApproved?:
    | ((decision: PlanApprovalDecision, planPath: string, planContent: string) => void | Promise<void>)
    | undefined
}

const EnterPlanModeArgsSchema = Schema.Struct({
  title: Schema.optionalKey(Schema.String),
  reason: Schema.optionalKey(Schema.String)
})
const EnterPlanModeArgsJson = Schema.fromJsonString(EnterPlanModeArgsSchema)

const ExitPlanModeArgsSchema = Schema.Struct({
  plan: Schema.optionalKey(Schema.String),
  allowedPrompts: Schema.optionalKey(Schema.Array(PlanAllowedPromptSchema)),
  allowed_prompts: Schema.optionalKey(Schema.Array(PlanAllowedPromptSchema))
})
const ExitPlanModeArgsJson = Schema.fromJsonString(ExitPlanModeArgsSchema)

export function createEnterPlanModeTool(options: EnterPlanModeToolOptions): WorkspaceTool {
  return {
    name: ENTER_PLAN_MODE_TOOL_NAME,
    description:
      "Enter Plan Mode to explore the codebase read-only and draft a structured Markdown implementation plan before editing workspace files. Use this for non-trivial multi-file tasks where user alignment on architecture is valuable.",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        title: {
          type: "string",
          description: "Optional short title for the implementation plan"
        },
        reason: {
          type: "string",
          description: "Optional explanation for why planning before editing is helpful"
        }
      },
      required: []
    },
    readOnly: true,
    concurrencySafe: false,
    destructive: false,
    isEnabled: () => true,
    isReadOnly: () => true,
    isConcurrencySafe: () => false,
    isDestructive: () => false,
    validateInput: (input) => {
      if (input === undefined || input === null) return { ok: true }
      const decoded = Schema.decodeUnknownOption(EnterPlanModeArgsSchema)(input)
      if (Option.isNone(decoded)) {
        return {
          ok: false,
          error: "Invalid arguments for enter_plan_mode: expected optional 'title' and 'reason' strings."
        }
      }
      return { ok: true }
    },
    summarizeArgs: (rawArgs) => {
      const decoded = Schema.decodeOption(EnterPlanModeArgsJson)(rawArgs.trim() || "{}")
      if (Option.isNone(decoded)) return ""
      return decoded.value.title?.trim() ?? decoded.value.reason?.trim() ?? ""
    },
    executeRaw: (rawArgs): Effect.Effect<WorkspaceToolOutput> =>
      Effect.promise(async () => {
        const decoded = Schema.decodeOption(EnterPlanModeArgsJson)(rawArgs.trim() || "{}")
        if (Option.isNone(decoded)) {
          return {
            ok: false,
            preview: "invalid arguments",
            content: "Invalid arguments for enter_plan_mode: expected JSON object."
          }
        }
        const title = decoded.value.title?.trim() || undefined
        const reason = decoded.value.reason?.trim() || undefined

        if (options.onConfirmEnter) {
          const allowed = await options.onConfirmEnter({ title, reason })
          if (!allowed) {
            return {
              ok: false,
              preview: "plan mode declined",
              content:
                "User declined entering Plan Mode. Continue working normally without entering plan mode."
            }
          }
        }

        const prevMode = options.getPermissionMode?.()
        const state = options.planStore.enterPlanMode({
          title,
          previousPermissionMode: prevMode
        })
        await options.onEnterPlanMode?.({
          planPath: state.planPath,
          title,
          reason
        })

        return {
          ok: true,
          preview: `entered plan mode (${state.planPath})`,
          content: JSON.stringify({
            ok: true,
            active: true,
            status: state.status,
            planPath: state.planPath,
            ...(state.title ? { title: state.title } : {}),
            guidance: `Plan Mode is now active. Explore the codebase read-only, write your complete Markdown plan to '${state.planPath}' (or pass it directly to exit_plan_mode), then call exit_plan_mode for user approval.`
          })
        }
      })
  }
}

export function createExitPlanModeTool(options: ExitPlanModeToolOptions): WorkspaceTool {
  return {
    name: EXIT_PLAN_MODE_TOOL_NAME,
    description:
      "Submit the completed implementation plan for interactive user review and exit Plan Mode. Optionally include the full Markdown plan text and any scoped command prompts needed during execution.",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        plan: {
          type: "string",
          description:
            "Optional Markdown plan body. If omitted, reads the current session plan file from disk."
        },
        allowedPrompts: {
          type: "array",
          description:
            "Optional list of prompt-based permissions needed to execute the plan (each with { tool, prompt }).",
          items: {
            type: "object",
            properties: {
              tool: { type: "string", description: "Tool name (e.g. 'bash')" },
              prompt: { type: "string", description: "Semantic action description (e.g. 'run tests')" }
            },
            required: ["tool", "prompt"]
          }
        }
      },
      required: []
    },
    readOnly: true,
    concurrencySafe: false,
    destructive: false,
    isEnabled: () => true,
    isReadOnly: () => true,
    isConcurrencySafe: () => false,
    isDestructive: () => false,
    validateInput: (input) => {
      if (input === undefined || input === null) return { ok: true }
      const decoded = Schema.decodeUnknownOption(ExitPlanModeArgsSchema)(input)
      if (Option.isNone(decoded)) {
        return {
          ok: false,
          error:
            "Invalid arguments for exit_plan_mode: expected optional 'plan' string and 'allowedPrompts' array."
        }
      }
      return { ok: true }
    },
    summarizeArgs: (rawArgs) => {
      const decoded = Schema.decodeOption(ExitPlanModeArgsJson)(rawArgs.trim() || "{}")
      if (Option.isNone(decoded)) return ""
      const count = (decoded.value.allowedPrompts ?? decoded.value.allowed_prompts)?.length ?? 0
      return count > 0 ? `submit plan (${count} prompt perms)` : "submit plan"
    },
    executeRaw: (rawArgs): Effect.Effect<WorkspaceToolOutput> =>
      Effect.promise(async () => {
        const decoded = Schema.decodeOption(ExitPlanModeArgsJson)(rawArgs.trim() || "{}")
        if (Option.isNone(decoded)) {
          return {
            ok: false,
            preview: "invalid arguments",
            content: "Invalid arguments for exit_plan_mode: expected JSON object."
          }
        }

        const inlinePlan = decoded.value.plan
        const allowedPrompts = decoded.value.allowedPrompts ?? decoded.value.allowed_prompts

        const reloaded =
          inlinePlan !== undefined
            ? options.planStore.requestApproval({
                content: inlinePlan,
                allowedPrompts
              })
            : options.planStore.requestApproval({
                content: options.planStore.reloadFromDisk().content,
                allowedPrompts
              })

        if (reloaded.content.trim().length === 0) {
          options.planStore.rejectPlan("Plan file is empty")
          return {
            ok: false,
            preview: "empty plan",
            content: `Cannot exit Plan Mode: no plan content found at '${reloaded.planPath}'. Write your Markdown plan first or pass it in the 'plan' argument.`
          }
        }

        const contextUsedPercent = options.getContextUsedPercent?.()
        const request: PlanApprovalRequest = {
          sessionId: reloaded.sessionId,
          planPath: reloaded.planPath,
          planContent: reloaded.content,
          ...(reloaded.title ? { title: reloaded.title } : {}),
          allowedPrompts: reloaded.allowedPrompts,
          revisionCount: reloaded.revisionCount,
          ...(contextUsedPercent !== undefined ? { contextUsedPercent } : {})
        }

        const decision: PlanApprovalDecision = options.onPlanApprovalRequest
          ? await options.onPlanApprovalRequest(request)
          : {
              approved: true,
              option: "keep-context-auto-accept",
              clearContext: false,
              nextPermissionMode: "acceptEdits"
            }

        let finalContent = reloaded.content
        if (
          decision.updatedPlanContent !== undefined &&
          decision.updatedPlanContent !== finalContent
        ) {
          finalContent = decision.updatedPlanContent
          options.planStore.writePlan(finalContent)
        } else {
          // Pick up any external $EDITOR edits written directly to disk
          finalContent = options.planStore.reloadFromDisk().content
        }

        if (!decision.approved) {
          const isCancel = decision.option === "cancel"
          options.planStore.rejectPlan(decision.feedback, { cancelPlanMode: isCancel })
          const reasonText = decision.feedback
            ? `User requested plan revisions: ${decision.feedback}`
            : isCancel
              ? "User cancelled plan review."
              : "User rejected the plan and requested revisions."
          return {
            ok: false,
            preview: decision.feedback ? "plan revision requested" : "plan rejected",
            content: JSON.stringify({
              ok: false,
              approved: false,
              option: decision.option,
              planPath: reloaded.planPath,
              ...(decision.feedback ? { feedback: decision.feedback } : {}),
              message: `${reasonText} Stay in Plan Mode, revise '${reloaded.planPath}', and call exit_plan_mode again when ready.`
            })
          }
        }

        options.planStore.approvePlan({ feedback: decision.feedback })
        await options.onPlanApproved?.(decision, reloaded.planPath, finalContent)

        return {
          ok: true,
          preview: decision.clearContext
            ? "plan approved (clear context & auto-accept)"
            : `plan approved (${decision.option})`,
          content: JSON.stringify({
            ok: true,
            approved: true,
            option: decision.option,
            clearContext: decision.clearContext,
            ...(decision.nextPermissionMode
              ? { nextPermissionMode: decision.nextPermissionMode }
              : {}),
            planPath: reloaded.planPath,
            ...(decision.feedback ? { feedback: decision.feedback } : {}),
            allowedPrompts: reloaded.allowedPrompts,
            message:
              "User approved the implementation plan. You have exited Plan Mode and may now implement the approved plan."
          })
        }
      })
  }
}

export function createPlanTools(
  options: EnterPlanModeToolOptions & ExitPlanModeToolOptions
): ReadonlyArray<WorkspaceTool> {
  return [createEnterPlanModeTool(options), createExitPlanModeTool(options)]
}
