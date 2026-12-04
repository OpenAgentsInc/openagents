// Firm reason: 6 (Focused @effect/ui schema & parser module for interactive question_asked forms in OpenAgents Desktop)
import { Schema } from "effect"
import {
  QuestionFieldProp,
  type QuestionOptionProp,
  type QuestionWhenProp
} from "@openagentsinc/ui/ai"

const asStr = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : fallback)

export const AppPendingQuestion = Schema.Struct({
  id: Schema.String,
  sessionId: Schema.String,
  title: Schema.String,
  fields: Schema.Array(QuestionFieldProp),
  conversationId: Schema.optional(Schema.String)
})
export type AppPendingQuestion = typeof AppPendingQuestion.Type

export const parseAppQuestionField = (raw: unknown): QuestionFieldProp | null => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const key = asStr(r["key"] ?? r["name"]).trim()
  if (key.length === 0) return null
  const rawType = asStr(r["type"], "string").trim()
  const type: QuestionFieldProp["type"] =
    rawType === "number" ||
    rawType === "integer" ||
    rawType === "boolean" ||
    rawType === "multiselect" ||
    rawType === "external"
      ? rawType
      : "string"

  const rawOptions = Array.isArray(r["options"]) ? r["options"] : null
  const options: Array<QuestionOptionProp> = []
  if (rawOptions) {
    for (const item of rawOptions) {
      if (typeof item === "string" && item.trim().length > 0) {
        options.push({ value: item.trim(), label: item.trim() })
      } else if (typeof item === "object" && item !== null && !Array.isArray(item)) {
        const o = item as Record<string, unknown>
        const value = asStr(o["value"] ?? o["label"]).trim()
        const label = asStr(o["label"] ?? o["value"]).trim()
        if (value.length > 0 && label.length > 0) {
          const desc = asStr(o["description"]).trim()
          options.push({
            value,
            label,
            ...(desc.length > 0 ? { description: desc } : {})
          })
        }
      }
    }
  }

  const rawWhen = Array.isArray(r["when"]) ? r["when"] : null
  const when: Array<QuestionWhenProp> = []
  if (rawWhen) {
    for (const item of rawWhen) {
      if (typeof item !== "object" || item === null || Array.isArray(item)) continue
      const w = item as Record<string, unknown>
      const wKey = asStr(w["key"]).trim()
      const op = w["op"] === "neq" ? "neq" : w["op"] === "eq" ? "eq" : null
      const val = w["value"]
      if (
        wKey.length > 0 &&
        op !== null &&
        (typeof val === "string" ||
          (typeof val === "number" && Number.isFinite(val)) ||
          typeof val === "boolean")
      ) {
        when.push({ key: wKey, op, value: val })
      }
    }
  }

  const title = asStr(r["title"]).trim()
  const description = asStr(r["description"]).trim()
  const format = asStr(r["format"]).trim()
  const placeholder = asStr(r["placeholder"]).trim()
  const pattern = asStr(r["pattern"]).trim()
  const url = asStr(r["url"]).trim()
  const def = r["default"]

  return {
    key,
    type,
    ...(title.length > 0 ? { title } : {}),
    ...(description.length > 0 ? { description } : {}),
    ...(typeof r["required"] === "boolean" ? { required: r["required"] } : {}),
    ...(typeof r["hidden"] === "boolean" ? { hidden: r["hidden"] } : {}),
    ...(when.length > 0 ? { when } : {}),
    ...(format.length > 0 ? { format } : {}),
    ...(placeholder.length > 0 ? { placeholder } : {}),
    ...(typeof r["minLength"] === "number" && Number.isFinite(r["minLength"])
      ? { minLength: r["minLength"] }
      : {}),
    ...(typeof r["maxLength"] === "number" && Number.isFinite(r["maxLength"])
      ? { maxLength: r["maxLength"] }
      : {}),
    ...(pattern.length > 0 ? { pattern } : {}),
    ...(typeof r["minimum"] === "number" && Number.isFinite(r["minimum"])
      ? { minimum: r["minimum"] }
      : {}),
    ...(typeof r["maximum"] === "number" && Number.isFinite(r["maximum"])
      ? { maximum: r["maximum"] }
      : {}),
    ...(typeof r["minItems"] === "number" && Number.isFinite(r["minItems"])
      ? { minItems: r["minItems"] }
      : {}),
    ...(typeof r["maxItems"] === "number" && Number.isFinite(r["maxItems"])
      ? { maxItems: r["maxItems"] }
      : {}),
    ...(typeof r["custom"] === "boolean" ? { custom: r["custom"] } : {}),
    ...(options.length > 0 ? { options } : {}),
    ...(url.length > 0 ? { url } : {}),
    ...(typeof def === "string" ? { defaultString: def } : {}),
    ...(typeof def === "number" && Number.isFinite(def) ? { defaultNumber: def } : {}),
    ...(typeof def === "boolean" ? { defaultBoolean: def } : {}),
    ...(Array.isArray(def)
      ? { defaultArray: def.filter((x): x is string => typeof x === "string") }
      : {})
  }
}

export const parseAppPendingQuestion = (raw: unknown): AppPendingQuestion | null => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const id = asStr(r["id"]).trim()
  const sessionId = asStr(r["sessionId"] ?? r["sessionID"]).trim()
  if (id.length === 0 || sessionId.length === 0) return null
  const title = asStr(r["title"], "Question").trim() || "Question"
  const rawFields = Array.isArray(r["fields"]) ? r["fields"] : []
  const fields: Array<QuestionFieldProp> = []
  for (const item of rawFields) {
    const parsed = parseAppQuestionField(item)
    if (parsed) fields.push(parsed)
  }
  if (fields.length === 0) return null
  const conversationId = asStr(r["conversationId"]).trim()
  return {
    id,
    sessionId,
    title,
    fields,
    ...(conversationId.length > 0 ? { conversationId } : {})
  }
}

export const parseAppPendingQuestionsArray = (raw: unknown): ReadonlyArray<AppPendingQuestion> => {
  if (!Array.isArray(raw)) return []
  const out: Array<AppPendingQuestion> = []
  for (const item of raw) {
    const parsed = parseAppPendingQuestion(item)
    if (parsed) out.push(parsed)
  }
  return out
}
