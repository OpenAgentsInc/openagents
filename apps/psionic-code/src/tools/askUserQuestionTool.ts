/**
 * Layer 3 — Structured `ask_user_question` clarification tool (`AskUserQuestion`).
 *
 * Accepts 1–4 structured questions (radio single-select or multi-select checkboxes,
 * optional option descriptions, optional Markdown preview blocks, and automatic
 * `"Other"` free-text support), dispatches to the interactive `QuestionModal` when
 * running in TUI mode (or an ACP/headless handler), and returns a clean structured
 * answer map + readable `Q → A` summary back to the model.
 */
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import type { WorkspaceTool, WorkspaceToolOutput } from "./workspaceTools.ts"

export const ASK_USER_QUESTION_TOOL_NAME = "ask_user_question" as const
export const MIN_ASK_USER_QUESTIONS = 1
export const MAX_ASK_USER_QUESTIONS = 4
export const MIN_OPTIONS_PER_QUESTION = 2

export const AskUserQuestionOptionSchema = Schema.Struct({
  label: Schema.NonEmptyString,
  description: Schema.optionalKey(Schema.String),
  markdown: Schema.optionalKey(Schema.String)
})
export type AskUserQuestionOption = typeof AskUserQuestionOptionSchema.Type

export const AskUserQuestionItemSchema = Schema.Struct({
  question: Schema.NonEmptyString,
  header: Schema.NonEmptyString,
  options: Schema.Array(AskUserQuestionOptionSchema),
  multiSelect: Schema.optionalKey(Schema.Boolean)
})
export type AskUserQuestionItem = typeof AskUserQuestionItemSchema.Type

export const AskUserQuestionInputSchema = Schema.Struct({
  questions: Schema.Array(AskUserQuestionItemSchema)
})
export type AskUserQuestionInput = typeof AskUserQuestionInputSchema.Type

const AskUserQuestionInputJson = Schema.fromJsonString(AskUserQuestionInputSchema)

export interface AskUserQuestionAnswer {
  readonly question: string
  readonly header: string
  readonly selectedLabels: ReadonlyArray<string>
  readonly customText?: string | undefined
  readonly value: string
}

export type AskUserQuestionStatus = "submitted" | "cancelled" | "chat"

export interface AskUserQuestionResponse {
  readonly status: AskUserQuestionStatus
  readonly answers: Readonly<Record<string, string>>
  readonly details: ReadonlyArray<AskUserQuestionAnswer>
  readonly note?: string | undefined
}

export interface AskUserQuestionRequest {
  readonly questions: ReadonlyArray<AskUserQuestionItem>
  readonly signal?: AbortSignal | undefined
}

export type AskUserQuestionHandler = (
  request: AskUserQuestionRequest
) => Promise<AskUserQuestionResponse>

export type AskUserQuestionEffectHandler = (
  request: AskUserQuestionRequest
) => Effect.Effect<AskUserQuestionResponse>

export interface CreateAskUserQuestionToolOptions {
  readonly onAskUserQuestion?: AskUserQuestionHandler | undefined
  readonly onAskUserQuestionEffect?: AskUserQuestionEffectHandler | undefined
}

function normalizeAskUserQuestionOptions(rawOptions: unknown): unknown {
  if (!Array.isArray(rawOptions)) return rawOptions
  return rawOptions.map((opt) => (typeof opt === "string" ? { label: opt } : opt))
}

function normalizeAskUserQuestionInput(input: unknown): unknown {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return input
  }
  const rec = input as Record<string, unknown>
  // Accept flat shorthand `{ question, header?, options: string[] | Option[], multiSelect? }`
  // emitted by local models when calling ask_user_question via call_dynamic_tool.
  if (!Array.isArray(rec["questions"]) && typeof rec["question"] === "string" && Array.isArray(rec["options"])) {
    const rawHeader = rec["header"]
    return {
      questions: [
        {
          question: rec["question"],
          header: rawHeader === undefined ? "Question" : rawHeader,
          options: normalizeAskUserQuestionOptions(rec["options"]),
          ...(typeof rec["multiSelect"] === "boolean" ? { multiSelect: rec["multiSelect"] } : {})
        }
      ]
    }
  }
  if (Array.isArray(rec["questions"])) {
    const total = rec["questions"].length
    return {
      ...rec,
      questions: rec["questions"].map((item, idx) => {
        if (typeof item !== "object" || item === null || Array.isArray(item)) return item
        const qRec = item as Record<string, unknown>
        return {
          ...qRec,
          header: qRec["header"] === undefined ? (total === 1 ? "Question" : `Question ${idx + 1}`) : qRec["header"],
          options: normalizeAskUserQuestionOptions(qRec["options"])
        }
      })
    }
  }
  return input
}

export function validateAskUserQuestionInput(
  input: unknown
): { readonly ok: true; readonly value: AskUserQuestionInput } | { readonly ok: false; readonly error: string } {
  const decoded = Schema.decodeUnknownOption(AskUserQuestionInputSchema)(
    normalizeAskUserQuestionInput(input)
  )
  if (Option.isNone(decoded)) {
    return {
      ok: false,
      error:
        "Invalid arguments for ask_user_question: expected { questions: Array<{ question, header, options: Array<{ label, description?, markdown? }>, multiSelect? }> }."
    }
  }
  const questions = decoded.value.questions
  if (questions.length < MIN_ASK_USER_QUESTIONS || questions.length > MAX_ASK_USER_QUESTIONS) {
    return {
      ok: false,
      error: `ask_user_question accepts between ${MIN_ASK_USER_QUESTIONS} and ${MAX_ASK_USER_QUESTIONS} questions (received ${questions.length}).`
    }
  }

  for (let i = 0; i < questions.length; i += 1) {
    const q = questions[i]!
    if (q.question.trim().length === 0) {
      return { ok: false, error: `Question #${i + 1} must have a non-empty 'question' string.` }
    }
    if (q.header.trim().length === 0) {
      return { ok: false, error: `Question #${i + 1} must have a non-empty 'header' string.` }
    }
    if (q.options.length < MIN_OPTIONS_PER_QUESTION) {
      return {
        ok: false,
        error: `Question #${i + 1} ('${q.header}') must provide at least ${MIN_OPTIONS_PER_QUESTION} options.`
      }
    }
    const seenLabels = new Set<string>()
    for (const opt of q.options) {
      const normalized = opt.label.trim().toLowerCase()
      if (normalized.length === 0) {
        return {
          ok: false,
          error: `Question #${i + 1} ('${q.header}') contains an option with an empty label.`
        }
      }
      if (seenLabels.has(normalized)) {
        return {
          ok: false,
          error: `Question #${i + 1} ('${q.header}') has duplicate option label '${opt.label}'.`
        }
      }
      seenLabels.add(normalized)
    }
  }

  return { ok: true, value: decoded.value }
}

export function formatAskUserQuestionSummary(response: AskUserQuestionResponse): string {
  if (response.status === "cancelled") {
    return response.note ? `User cancelled (${response.note})` : "User cancelled questions."
  }
  if (response.status === "chat") {
    return response.note
      ? `User chose to chat instead: ${response.note}`
      : "User chose to discuss in chat instead of selecting options."
  }
  if (response.details.length === 0) {
    const entries = Object.entries(response.answers)
    if (entries.length === 0) return "No answers provided."
    return entries.map(([q, a]) => `${q} → ${a}`).join("\n")
  }
  return response.details.map((d) => `${d.header}: ${d.question} → ${d.value}`).join("\n")
}

export function createAskUserQuestionTool(
  options: CreateAskUserQuestionToolOptions = {}
): WorkspaceTool {
  return {
    name: ASK_USER_QUESTION_TOOL_NAME,
    description:
      "Ask the user 1 to 4 structured multiple-choice clarification questions (single-select radio or multi-select checkboxes, with optional Markdown option previews and automatic 'Other' free-text entry). Prefer this over free-form numbered text when gathering concrete design or preference decisions.",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        questions: {
          type: "array",
          description: "1 to 4 structured questions to present to the user",
          items: {
            type: "object",
            properties: {
              question: {
                type: "string",
                description: "The full question text ending with a question mark"
              },
              header: {
                type: "string",
                description: "Short tab label (1–3 words, e.g. 'Auth method')"
              },
              multiSelect: {
                type: "boolean",
                description: "Set true to allow selecting multiple options (default false = radio)"
              },
              options: {
                type: "array",
                description: "2 or more selectable choices (an 'Other' free-text option is added automatically)",
                items: {
                  type: "object",
                  properties: {
                    label: { type: "string", description: "Concise option label" },
                    description: {
                      type: "string",
                      description: "Optional explanation of what choosing this option means"
                    },
                    markdown: {
                      type: "string",
                      description:
                        "Optional Markdown / code snippet rendered in a 50/50 preview pane when highlighted"
                    }
                  },
                  required: ["label"]
                }
              }
            },
            required: ["question", "header", "options"]
          }
        }
      },
      required: ["questions"]
    },
    readOnly: true,
    concurrencySafe: false,
    destructive: false,
    isEnabled: () => true,
    isReadOnly: () => true,
    isConcurrencySafe: () => false,
    isDestructive: () => false,
    validateInput: (input) => {
      const checked = validateAskUserQuestionInput(input)
      return checked.ok ? { ok: true } : { ok: false, error: checked.error }
    },
    summarizeArgs: (rawArgs) => {
      const decoded = Schema.decodeOption(AskUserQuestionInputJson)(rawArgs.trim() || "{}")
      if (Option.isNone(decoded)) return ""
      const qs = decoded.value.questions
      if (qs.length === 0) return ""
      const headers = qs.map((q) => q.header).join(", ")
      return `${qs.length} question${qs.length === 1 ? "" : "s"} (${headers})`
    },
    executeRaw: (rawArgs): Effect.Effect<WorkspaceToolOutput> =>
      Effect.gen(function* () {
        let parsed: unknown
        try {
          parsed = JSON.parse(rawArgs.trim() || "{}")
        } catch {
          return {
            ok: false,
            preview: "invalid JSON",
            content: "Invalid arguments for ask_user_question: expected valid JSON object."
          }
        }
        const checked = validateAskUserQuestionInput(parsed)
        if (!checked.ok) {
          return {
            ok: false,
            preview: "invalid arguments",
            content: checked.error
          }
        }

        if (!options.onAskUserQuestionEffect && !options.onAskUserQuestion) {
          return {
            ok: false,
            preview: "interactive prompt unavailable",
            content: JSON.stringify({
              ok: false,
              status: "cancelled",
              error:
                "No interactive user question handler is available in this mode. Ask the user directly in your text response instead."
            })
          }
        }

        const response = options.onAskUserQuestionEffect
          ? yield* options.onAskUserQuestionEffect({
              questions: checked.value.questions
            })
          : yield* Effect.promise(() =>
              options.onAskUserQuestion!({
                questions: checked.value.questions
              })
            )

        if (response.status !== "submitted") {
          return {
            ok: false,
            preview:
              response.status === "chat" ? "user chose chat" : "questions cancelled",
            content: JSON.stringify({
              ok: false,
              status: response.status,
              answers: response.answers,
              ...(response.note ? { note: response.note } : {}),
              summary: formatAskUserQuestionSummary(response)
            })
          }
        }

        const answeredCount = response.details.length || Object.keys(response.answers).length
        return {
          ok: true,
          preview: `answered ${answeredCount} question${answeredCount === 1 ? "" : "s"}`,
          content: JSON.stringify({
            ok: true,
            status: "submitted",
            answers: response.answers,
            details: response.details,
            summary: formatAskUserQuestionSummary(response)
          })
        }
      })
  }
}
