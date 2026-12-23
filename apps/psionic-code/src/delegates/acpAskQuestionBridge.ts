/**
 * ACP `ask_question` (`elicitation/create` & `interaction_*` `session/request_permission`)
 * Option Disambiguation, `Other` / `qN_other` Free-Text Split, and Mid-Wait `steer`
 * Cancellation Bridge (`#15045`).
 *
 * Strictly behind `#capabilities/delegates` (`0` bytes in v0.2 `local-psionic` builds),
 * `0` `Effect.run*` calls.
 */
import {
  encodeAcpChoiceValue,
  isAntigravityPermissionQuestion,
  type ElicitationQuestionFieldKind
} from "@openagentsinc/shared/antigravity-acp-helpers.ts"
import {
  normalizeToolApprovalDecision,
  type StructuredToolApprovalHandler
} from "../chat/permissions.ts"
import type {
  AskUserQuestionAnswer,
  AskUserQuestionHandler,
  AskUserQuestionItem
} from "../tools/askUserQuestionTool.ts"

export const SUPERSEDED_BY_STEER_REASON = "superseded_by_steer" as const

export interface RawAcpQuestionOption {
  readonly index?: number | undefined
  readonly value: string
  readonly title?: string | undefined
  readonly description?: string | undefined
  readonly optionId?: string | undefined
}

export interface DisambiguatedAcpQuestionOption {
  readonly index: number
  readonly id: string
  readonly value: string
  readonly optionId?: string | undefined
  readonly rawTitle: string
  readonly displayLabel: string
  readonly description?: string | undefined
  readonly isOther: boolean
}

export interface PreparedAcpQuestionField {
  readonly key: string
  readonly header: string
  readonly question: string
  readonly description?: string | undefined
  readonly kind: ElicitationQuestionFieldKind
  readonly required: boolean
  readonly multiSelect: boolean
  readonly minItems?: number | undefined
  readonly maxItems?: number | undefined
  readonly minLength?: number | undefined
  readonly allowsEmpty: boolean
  readonly companionOtherKey?: string | undefined
  readonly allowOtherFreeText: boolean
  readonly options: ReadonlyArray<DisambiguatedAcpQuestionOption>
}

export interface PreparedAcpAskQuestionPrompt {
  readonly source: "elicitation" | "permission_question"
  readonly message: string
  readonly fields: ReadonlyArray<PreparedAcpQuestionField>
}

export interface StructuredFieldAnswerInput {
  readonly selected?: string | ReadonlyArray<string> | number | ReadonlyArray<number> | undefined
  readonly isOtherSelected?: boolean | undefined
  readonly otherText?: string | undefined
}

const asObj = (val: unknown): Record<string, unknown> | null =>
  typeof val === "object" && val !== null && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null

const asStr = (val: unknown): string => (typeof val === "string" ? val : "")

function isOtherLabelOrValue(raw: string): boolean {
  const clean = raw.trim().toLowerCase()
  return clean === "other" || clean === "other..." || clean === "custom"
}

/**
 * Deterministically disambiguates colliding option titles using 1-based occurrence suffixes
 * (`Option (1)`, `Option (2)`, ...) while preserving exact original protocol `{ index, value, optionId }`.
 *
 * Also avoids colliding with any literal pre-existing `"Option (1)"` title in the same field.
 */
export function disambiguateAcpQuestionOptions(
  rawOptions: ReadonlyArray<RawAcpQuestionOption>
): ReadonlyArray<DisambiguatedAcpQuestionOption> {
  const normalized = rawOptions.map((opt, idx) => {
    const rawTitle =
      (opt.title ?? "").trim() ||
      (opt.value.trim().length > 0 ? opt.value.trim() : "(Empty)")
    const isOther = isOtherLabelOrValue(opt.value) || isOtherLabelOrValue(rawTitle)
    return {
      index: opt.index ?? idx,
      id: encodeAcpChoiceValue(opt.value),
      value: opt.value,
      ...(opt.optionId ? { optionId: opt.optionId } : {}),
      rawTitle,
      lowerKey: rawTitle.toLowerCase(),
      description: (opt.description ?? "").trim() || undefined,
      isOther
    }
  })

  const freqByLower = new Map<string, number>()
  for (const item of normalized) {
    freqByLower.set(item.lowerKey, (freqByLower.get(item.lowerKey) ?? 0) + 1)
  }

  // Reserve all non-colliding literal titles first so `(1)`/`(2)` suffixes never collide with them
  const usedLowerLabels = new Set<string>()
  for (const item of normalized) {
    if ((freqByLower.get(item.lowerKey) ?? 0) === 1) {
      usedLowerLabels.add(item.lowerKey)
    }
  }

  const nextOrdinalByLower = new Map<string, number>()
  return normalized.map((item) => {
    if ((freqByLower.get(item.lowerKey) ?? 0) <= 1) {
      return {
        index: item.index,
        id: item.id,
        value: item.value,
        ...(item.optionId ? { optionId: item.optionId } : {}),
        rawTitle: item.rawTitle,
        displayLabel: item.rawTitle,
        ...(item.description ? { description: item.description } : {}),
        isOther: item.isOther
      }
    }

    let ordinal = (nextOrdinalByLower.get(item.lowerKey) ?? 0) + 1
    let candidate = `${item.rawTitle} (${ordinal})`
    while (usedLowerLabels.has(candidate.toLowerCase())) {
      ordinal += 1
      candidate = `${item.rawTitle} (${ordinal})`
    }
    nextOrdinalByLower.set(item.lowerKey, ordinal)
    usedLowerLabels.add(candidate.toLowerCase())

    return {
      index: item.index,
      id: item.id,
      value: item.value,
      ...(item.optionId ? { optionId: item.optionId } : {}),
      rawTitle: item.rawTitle,
      displayLabel: candidate,
      ...(item.description ? { description: item.description } : {}),
      isOther: item.isOther
    }
  })
}

function extractRawOptionsFromSchemaDef(def: Record<string, unknown>): Array<RawAcpQuestionOption> {
  const entriesSource = Array.isArray(def["oneOf"])
    ? def["oneOf"]
    : Array.isArray(def["anyOf"])
      ? def["anyOf"]
      : undefined
  if (entriesSource) {
    const out: Array<RawAcpQuestionOption> = []
    for (let i = 0; i < entriesSource.length; i += 1) {
      const rec = asObj(entriesSource[i])
      if (!rec || typeof rec["const"] !== "string") continue
      out.push({
        index: out.length,
        value: rec["const"],
        ...(typeof rec["title"] === "string" ? { title: rec["title"] } : {}),
        ...(typeof rec["description"] === "string" ? { description: rec["description"] } : {})
      })
    }
    return out
  }
  if (Array.isArray(def["enum"])) {
    const enumTitles = Array.isArray(def["enumNames"]) ? def["enumNames"] : undefined
    const out: Array<RawAcpQuestionOption> = []
    for (let i = 0; i < def["enum"].length; i += 1) {
      const val = def["enum"][i]
      if (typeof val !== "string") continue
      const title = enumTitles && typeof enumTitles[i] === "string" ? (enumTitles[i] as string) : undefined
      out.push({
        index: out.length,
        value: val,
        ...(title !== undefined ? { title } : {})
      })
    }
    return out
  }
  return []
}

/**
 * Parse an ACP `elicitation/create` payload into a `PreparedAcpAskQuestionPrompt`
 * with `Option (1)` / `Option (2)` duplicate disambiguation and `qN` / `qN_other` companion split.
 */
export function prepareElicitationAskQuestionPrompt(
  params: Readonly<Record<string, unknown>>
): PreparedAcpAskQuestionPrompt {
  const message =
    asStr(params["message"]).trim() ||
    asStr(params["title"]).trim() ||
    "Agent requested clarification"
  const schema = asObj(params["requestedSchema"]) ?? asObj(params["schema"]) ?? {}
  const props = asObj(schema["properties"]) ?? {}
  const requiredSet = new Set(
    Array.isArray(schema["required"])
      ? schema["required"].filter((x): x is string => typeof x === "string")
      : []
  )

  interface RawPropField {
    readonly key: string
    readonly label: string
    readonly description?: string | undefined
    readonly kind: ElicitationQuestionFieldKind
    readonly required: boolean
    readonly rawOptions: ReadonlyArray<RawAcpQuestionOption>
    readonly minItems?: number | undefined
    readonly maxItems?: number | undefined
    readonly minLength?: number | undefined
    readonly allowsEmpty: boolean
  }

  const byKey = new Map<string, RawPropField>()
  const orderedKeys: Array<string> = []

  for (const [key, rawDef] of Object.entries(props)) {
    const def = asObj(rawDef)
    if (!def || key.trim() !== key || key.length === 0) continue
    const label = asStr(def["title"]).trim() || key
    const description = asStr(def["description"]).trim() || undefined
    const propType = asStr(def["type"]).trim()

    let kind: ElicitationQuestionFieldKind = "text"
    let rawOptions: ReadonlyArray<RawAcpQuestionOption> = []
    let minItems: number | undefined
    let maxItems: number | undefined
    let minLength: number | undefined
    let allowsEmpty = true

    if (propType === "array") {
      const itemsDef = asObj(def["items"])
      const itemOpts = itemsDef ? extractRawOptionsFromSchemaDef(itemsDef) : []
      if (itemOpts.length === 0) continue
      kind = "multi_select"
      rawOptions = itemOpts
      if (typeof def["minItems"] === "number" && Number.isFinite(def["minItems"]) && def["minItems"] >= 0) {
        minItems = Math.floor(def["minItems"])
      }
      if (typeof def["maxItems"] === "number" && Number.isFinite(def["maxItems"]) && def["maxItems"] >= 0) {
        maxItems = Math.floor(def["maxItems"])
      }
    } else if (propType === "boolean") {
      kind = "boolean"
      rawOptions = [
        { index: 0, value: "true", title: "Yes", description: "True" },
        { index: 1, value: "false", title: "No", description: "False" }
      ]
    } else if (propType === "integer") {
      kind = "integer"
    } else if (propType === "number") {
      kind = "number"
    } else {
      const choiceOpts = extractRawOptionsFromSchemaDef(def)
      if (choiceOpts.length > 0) {
        kind = "choice"
        rawOptions = choiceOpts
      } else {
        kind = "text"
        if (typeof def["minLength"] === "number" && Number.isFinite(def["minLength"]) && def["minLength"] >= 0) {
          minLength = Math.floor(def["minLength"])
        }
        allowsEmpty = !(minLength !== undefined && minLength >= 1)
      }
    }

    orderedKeys.push(key)
    byKey.set(key, {
      key,
      label,
      ...(description ? { description } : {}),
      kind,
      required: requiredSet.has(key),
      rawOptions,
      ...(minItems !== undefined ? { minItems } : {}),
      ...(maxItems !== undefined ? { maxItems } : {}),
      ...(minLength !== undefined ? { minLength } : {}),
      allowsEmpty
    })
  }

  // Pair `<key>_other` / `<key>__other` free-text companion fields cleanly with parent choice/multi_select
  const companionByParent = new Map<string, string>()
  const foldedCompanions = new Set<string>()
  for (const key of orderedKeys) {
    const parent = byKey.get(key)
    if (!parent || (parent.kind !== "choice" && parent.kind !== "multi_select")) continue
    const candidates = [`${key}_other`, `${key}__other`]
    const matched = candidates.find((cand) => {
      const comp = byKey.get(cand)
      return comp !== undefined && comp.kind === "text" && !comp.required && !foldedCompanions.has(cand)
    })
    if (matched) {
      companionByParent.set(key, matched)
      foldedCompanions.add(matched)
    }
  }

  let visibleKeys = orderedKeys.filter((k) => !foldedCompanions.has(k))
  if (visibleKeys.length > 1 && visibleKeys.every((k) => /^q\d+$/.test(k))) {
    visibleKeys = [...visibleKeys].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)))
  }

  const fields: Array<PreparedAcpQuestionField> = visibleKeys.map((key) => {
    const raw = byKey.get(key)!
    const options = disambiguateAcpQuestionOptions(raw.rawOptions)
    const explicitCompanion = companionByParent.get(key)
    const hasOtherOpt = options.some((o) => o.isOther)
    const companionOtherKey = explicitCompanion ?? (hasOtherOpt ? `${key}_other` : undefined)
    return {
      key: raw.key,
      header: raw.key,
      question: raw.label,
      ...(raw.description ? { description: raw.description } : {}),
      kind: raw.kind,
      required: raw.required,
      multiSelect: raw.kind === "multi_select",
      ...(raw.minItems !== undefined ? { minItems: raw.minItems } : {}),
      ...(raw.maxItems !== undefined ? { maxItems: raw.maxItems } : {}),
      ...(raw.minLength !== undefined ? { minLength: raw.minLength } : {}),
      allowsEmpty: raw.allowsEmpty,
      ...(companionOtherKey ? { companionOtherKey } : {}),
      allowOtherFreeText: Boolean(explicitCompanion || hasOtherOpt),
      options
    }
  })

  return {
    source: "elicitation",
    message,
    fields
  }
}

/**
 * Parse an ACP `session/request_permission` payload when it represents a multi-choice
 * `ask_question` (`interaction_*` or `>= 2` allow options and `0` reject options).
 */
export function preparePermissionAskQuestionPrompt(
  params: Readonly<Record<string, unknown>>
): PreparedAcpAskQuestionPrompt | null {
  const toolCall = asObj(params["toolCall"])
  const toolCallId = asStr(toolCall?.["toolCallId"] ?? params["toolCallId"]).trim()
  const rawOptionsArr = Array.isArray(params["options"]) ? params["options"] : []
  const parsedOpts = rawOptionsArr
    .map((o, idx) => {
      const oo = asObj(o)
      if (!oo) return null
      const optionId = asStr(oo["optionId"]).trim()
      const name = asStr(oo["name"] ?? oo["label"]).trim()
      const kind = asStr(oo["kind"]).trim()
      const description = asStr(oo["description"]).trim() || undefined
      if (!optionId) return null
      return { idx, optionId, name: name || optionId, kind, description }
    })
    .filter((x): x is NonNullable<typeof x> => x !== null)

  if (
    parsedOpts.length < 2 ||
    !isAntigravityPermissionQuestion(
      toolCallId,
      parsedOpts.map((o) => ({ optionId: o.optionId, kind: o.kind }))
    )
  ) {
    return null
  }

  const message =
    asStr(toolCall?.["title"] ?? params["title"] ?? params["message"]).trim() ||
    "Agent requested clarification"

  const disambiguated = disambiguateAcpQuestionOptions(
    parsedOpts.map((o) => ({
      index: o.idx,
      value: o.optionId,
      optionId: o.optionId,
      title: o.name,
      description: o.description
    }))
  )
  const hasOther = disambiguated.some((o) => o.isOther)

  return {
    source: "permission_question",
    message,
    fields: [
      {
        key: "q1",
        header: "q1",
        question: message,
        kind: "choice",
        required: true,
        multiSelect: false,
        allowsEmpty: false,
        ...(hasOther ? { companionOtherKey: "q1_other" } : {}),
        allowOtherFreeText: hasOther,
        options: disambiguated
      }
    ]
  }
}

export function toAskUserQuestionItems(
  prompt: PreparedAcpAskQuestionPrompt,
  options?: { readonly includeScalarFallbacks?: boolean | undefined }
): ReadonlyArray<AskUserQuestionItem> {
  const out: Array<AskUserQuestionItem> = []
  for (const f of prompt.fields) {
    if (f.options.length >= 2) {
      const nonOther = f.options.filter((o) => !o.isOther)
      const visibleOptions = nonOther.length >= 2 ? nonOther : f.options
      if (visibleOptions.length >= 2) {
        out.push({
          header: f.header,
          question: f.question,
          options: visibleOptions.map((o) => ({
            label: o.displayLabel,
            ...(o.description ? { description: o.description } : {})
          })),
          ...(f.multiSelect ? { multiSelect: true } : {})
        })
      }
      continue
    }
    if (options?.includeScalarFallbacks === true) {
      out.push({
        header: f.header,
        question: f.question,
        options: f.required
          ? [
              { label: "Other", description: `Enter ${f.kind} value` },
              { label: "Cancel", description: "Decline prompt" }
            ]
          : [
              { label: "Skip", description: "Leave optional field unset" },
              { label: "Other", description: `Enter ${f.kind} value` }
            ]
      })
    }
  }
  return out
}

function matchSingleOption(
  selector: string | number,
  options: ReadonlyArray<DisambiguatedAcpQuestionOption>,
  preferNonOther = false
): DisambiguatedAcpQuestionOption | undefined {
  const pool = preferNonOther ? options.filter((o) => !o.isOther) : options
  if (typeof selector === "number" && Number.isInteger(selector)) {
    return pool.find((o) => o.index === selector)
  }
  const str = String(selector)
  const trimmed = str.trim()
  // 1. Exact disambiguated display label match (`Option (2)`)
  const byDisplay = pool.find((o) => o.displayLabel === str || o.displayLabel === trimmed)
  if (byDisplay) return byDisplay
  // 2. Case-insensitive display label match
  const byDisplayCi = pool.find((o) => o.displayLabel.toLowerCase() === trimmed.toLowerCase())
  if (byDisplayCi) return byDisplayCi
  // 3. Exact optionId or encoded id match
  const byOptionId = pool.find((o) => o.optionId === str || o.id === str)
  if (byOptionId) return byOptionId
  // 4. Exact protocol value match (only when unambiguous!)
  const valueMatches = pool.filter((o) => o.value === str || o.value === trimmed)
  if (valueMatches.length === 1) return valueMatches[0]
  return undefined
}

export interface ResolveAcpAskQuestionInput {
  readonly approved: boolean
  readonly cancelReason?: string | undefined
  readonly answersByField?: Readonly<Record<string, unknown>> | undefined
  readonly askUserDetails?: ReadonlyArray<AskUserQuestionAnswer> | undefined
  readonly rawFeedback?: string | undefined
}

/**
 * Reconstructs the exact ACP `elicitation/create` response from user selections,
 * mapping disambiguated labels (`Option (1)`, `Option (2)`) back to original protocol
 * values/indices and keeping `"Other"` selection state strictly separate from `qN_other`
 * free-text so custom user answers never overwrite predefined option labels.
 */
export function resolveElicitationAskQuestionResponse(
  prompt: PreparedAcpAskQuestionPrompt,
  input: ResolveAcpAskQuestionInput
): Readonly<Record<string, unknown>> {
  if (!input.approved) {
    return input.cancelReason
      ? {
          action: "decline",
          reason: input.cancelReason,
          _meta: { reason: input.cancelReason }
        }
      : { action: "decline" }
  }

  let parsedFeedbackMap: Record<string, unknown> | undefined
  if (!input.answersByField && input.rawFeedback) {
    const trimmed = input.rawFeedback.trim()
    if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
      try {
        const obj = asObj(JSON.parse(trimmed))
        if (obj) {
          parsedFeedbackMap = asObj(obj["answers"]) ?? obj
        }
      } catch {
        // treat rawFeedback as plain text answer below
      }
    }
  }

  const fieldMap: Record<string, unknown> = {
    ...(parsedFeedbackMap ?? {}),
    ...(input.answersByField ?? {})
  }

  // Fold interactive `AskUserQuestionAnswer` details (`selectedLabels` + `customText`) cleanly
  if (input.askUserDetails) {
    for (let i = 0; i < input.askUserDetails.length; i += 1) {
      const detail = input.askUserDetails[i]!
      const targetField =
        prompt.fields.find(
          (f) => f.key === detail.header || f.question === detail.question
        ) ?? prompt.fields[i]
      if (!targetField) continue
      const hasCustom = typeof detail.customText === "string" && detail.customText.length > 0
      const nonOtherSelected = detail.selectedLabels.filter((l) => !isOtherLabelOrValue(l))
      const otherExplicitlySelected =
        hasCustom || detail.selectedLabels.some((l) => isOtherLabelOrValue(l))

      if (
        targetField.kind === "text" ||
        targetField.kind === "integer" ||
        targetField.kind === "number"
      ) {
        if (hasCustom) {
          fieldMap[targetField.key] = detail.customText
        } else if (detail.value === "Skip" && !targetField.required) {
          // Leave optional scalar field unset
        } else if (detail.value !== "Cancel") {
          fieldMap[targetField.key] = detail.value
        }
        continue
      }

      if (targetField.multiSelect) {
        fieldMap[targetField.key] = {
          selected: nonOtherSelected,
          isOtherSelected: otherExplicitlySelected,
          ...(hasCustom ? { otherText: detail.customText } : {})
        } satisfies StructuredFieldAnswerInput
      } else if (otherExplicitlySelected && nonOtherSelected.length === 0) {
        fieldMap[targetField.key] = {
          isOtherSelected: true,
          ...(hasCustom ? { otherText: detail.customText } : { otherText: detail.value })
        } satisfies StructuredFieldAnswerInput
      } else if (nonOtherSelected.length > 0) {
        fieldMap[targetField.key] = {
          selected: nonOtherSelected[0],
          isOtherSelected: false,
          ...(hasCustom ? { otherText: detail.customText } : {})
        } satisfies StructuredFieldAnswerInput
      }
    }
  }

  // Single-field plain string fallback when caller returned a plain feedback string
  if (
    Object.keys(fieldMap).length === 0 &&
    input.rawFeedback !== undefined &&
    prompt.fields.length > 0
  ) {
    fieldMap[prompt.fields[0]!.key] = input.rawFeedback
  }

  const contentEntries: Array<[string, unknown]> = []

  if (prompt.fields.length === 0) {
    const fallbackText = (input.rawFeedback ?? "").trim()
    if (fallbackText.length > 0) {
      contentEntries.push(["response", fallbackText])
    }
    return {
      action: "accept",
      content: Object.fromEntries(contentEntries)
    }
  }

  for (const field of prompt.fields) {
    const otherChoice = field.options.find((o) => o.isOther)
    const rawEntry = fieldMap[field.key]
    const explicitCompanionRaw =
      field.companionOtherKey !== undefined ? fieldMap[field.companionOtherKey] : undefined
    const explicitCompanionText =
      typeof explicitCompanionRaw === "string" ? explicitCompanionRaw : undefined

    const structuredObj = asObj(rawEntry) as StructuredFieldAnswerInput | null
    const structuredOtherSelected =
      structuredObj !== null &&
      (structuredObj.isOtherSelected === true ||
        (typeof structuredObj.selected === "string" && isOtherLabelOrValue(structuredObj.selected)))
    const otherFreeText =
      typeof structuredObj?.otherText === "string"
        ? structuredObj.otherText
        : explicitCompanionText

    if (field.kind === "boolean") {
      const val = structuredObj?.selected ?? rawEntry
      if (val === true || val === "true" || val === "Yes") {
        contentEntries.push([field.key, true])
      } else if (val === false || val === "false" || val === "No") {
        contentEntries.push([field.key, false])
      } else if (field.required) {
        return { action: "cancel" }
      }
      continue
    }

    if (field.kind === "integer" || field.kind === "number") {
      const val = structuredObj?.selected ?? rawEntry
      if (val === undefined || val === null || val === "") {
        if (field.required) return { action: "cancel" }
        continue
      }
      const num = typeof val === "number" ? val : Number(String(val).trim())
      if (!Number.isFinite(num) || (field.kind === "integer" && !Number.isInteger(num))) {
        return { action: "cancel" }
      }
      contentEntries.push([field.key, num])
      continue
    }

    if (field.kind === "text") {
      const val = structuredObj?.otherText ?? structuredObj?.selected ?? rawEntry
      if (typeof val === "string") {
        if (val.length === 0 && !field.allowsEmpty) {
          if (field.required) return { action: "cancel" }
          continue
        }
        contentEntries.push([field.key, val])
      } else if (field.required) {
        return { action: "cancel" }
      }
      continue
    }

    if (field.kind === "choice") {
      // Explicit `Other` selection NEVER clobbers predefined option labels even if `otherFreeText`
      // happens to share text with one of the predefined options!
      if (structuredOtherSelected) {
        if (otherChoice) {
          contentEntries.push([field.key, otherChoice.value])
        } else if (field.required && !field.companionOtherKey) {
          contentEntries.push([field.key, otherFreeText ?? "Other"])
        }
        if (field.companionOtherKey && otherFreeText !== undefined && otherFreeText.length > 0) {
          contentEntries.push([field.companionOtherKey, otherFreeText])
        }
        continue
      }

      const rawSel = structuredObj !== null ? structuredObj.selected : rawEntry
      if (typeof rawSel === "string" || typeof rawSel === "number") {
        if (typeof rawSel === "string" && isOtherLabelOrValue(rawSel) && otherFreeText !== undefined) {
          if (otherChoice) {
            contentEntries.push([field.key, otherChoice.value])
          }
          if (field.companionOtherKey && otherFreeText.length > 0) {
            contentEntries.push([field.companionOtherKey, otherFreeText])
          }
          continue
        }

        const matched = matchSingleOption(rawSel, field.options, false)
        if (matched) {
          contentEntries.push([field.key, matched.value])
          if (matched.isOther && field.companionOtherKey && otherFreeText && otherFreeText.length > 0) {
            contentEntries.push([field.companionOtherKey, otherFreeText])
          }
          continue
        }

        // Unmatched custom free-text -> split cleanly into `Other` + `qN_other`
        if (typeof rawSel === "string" && rawSel.trim().length > 0 && field.allowOtherFreeText) {
          if (otherChoice) {
            contentEntries.push([field.key, otherChoice.value])
          }
          if (field.companionOtherKey) {
            contentEntries.push([field.companionOtherKey, rawSel])
          }
          continue
        }
      }

      if (otherFreeText !== undefined && otherFreeText.length > 0 && field.allowOtherFreeText) {
        if (otherChoice) {
          contentEntries.push([field.key, otherChoice.value])
        }
        if (field.companionOtherKey) {
          contentEntries.push([field.companionOtherKey, otherFreeText])
        }
        continue
      }

      if (field.required) {
        if (
          Object.keys(fieldMap).length === 0 &&
          prompt.fields.length === 1 &&
          field.options.length > 0
        ) {
          contentEntries.push([field.key, field.options[0]!.value])
          continue
        }
        return { action: "cancel" }
      }
      continue
    }

    if (field.kind === "multi_select") {
      const rawSel = structuredObj !== null ? structuredObj.selected : rawEntry
      const items: ReadonlyArray<string | number> = Array.isArray(rawSel)
        ? rawSel.filter((x): x is string | number => typeof x === "string" || typeof x === "number")
        : typeof rawSel === "string" && rawSel.length > 0
          ? [rawSel]
          : typeof rawSel === "number"
            ? [rawSel]
            : []

      const selectedValues: Array<string> = []
      const seenValues = new Set<string>()
      const customTexts: Array<string> = []

      for (const item of items) {
        if (typeof item === "string" && isOtherLabelOrValue(item) && otherChoice) {
          if (!seenValues.has(otherChoice.value)) {
            seenValues.add(otherChoice.value)
            selectedValues.push(otherChoice.value)
          }
          continue
        }
        const matched = matchSingleOption(item, field.options, false)
        if (matched) {
          if (!seenValues.has(matched.value)) {
            seenValues.add(matched.value)
            selectedValues.push(matched.value)
          }
        } else if (typeof item === "string" && item.trim().length > 0 && field.allowOtherFreeText) {
          customTexts.push(item)
        } else {
          return { action: "cancel" }
        }
      }

      if (structuredOtherSelected && otherChoice && !seenValues.has(otherChoice.value)) {
        seenValues.add(otherChoice.value)
        selectedValues.push(otherChoice.value)
      }
      if (otherFreeText !== undefined && otherFreeText.length > 0) {
        customTexts.push(otherFreeText)
        if (otherChoice && !seenValues.has(otherChoice.value)) {
          seenValues.add(otherChoice.value)
          selectedValues.push(otherChoice.value)
        }
      }

      const minItems = field.minItems ?? 0
      const maxItems = field.maxItems ?? Number.POSITIVE_INFINITY
      if (selectedValues.length < minItems || selectedValues.length > maxItems) {
        return { action: "cancel" }
      }

      contentEntries.push([field.key, selectedValues])
      if (customTexts.length > 0 && field.companionOtherKey) {
        contentEntries.push([field.companionOtherKey, customTexts.join(", ")])
      }
    }
  }

  return {
    action: "accept",
    content: Object.fromEntries(contentEntries)
  }
}

export function resolvePermissionAskQuestionResponse(
  prompt: PreparedAcpAskQuestionPrompt,
  input: ResolveAcpAskQuestionInput
): Readonly<Record<string, unknown>> {
  if (!input.approved) {
    return input.cancelReason
      ? {
          outcome: { outcome: "cancelled" },
          _meta: { reason: input.cancelReason }
        }
      : { outcome: { outcome: "cancelled" } }
  }
  const resolved = resolveElicitationAskQuestionResponse(prompt, input)
  if (resolved["action"] !== "accept") {
    return { outcome: { outcome: "cancelled" } }
  }
  const content = asObj(resolved["content"]) ?? {}
  const firstField = prompt.fields[0]
  if (!firstField) {
    return { outcome: { outcome: "cancelled" } }
  }
  const chosenVal = asStr(content[firstField.key])
  const matched =
    firstField.options.find((o) => o.value === chosenVal || o.optionId === chosenVal) ??
    firstField.options[0]
  if (!matched) {
    return { outcome: { outcome: "cancelled" } }
  }
  const otherText = firstField.companionOtherKey ? asStr(content[firstField.companionOtherKey]) : ""
  return {
    outcome: { outcome: "selected", optionId: matched.optionId ?? matched.value },
    ...(otherText.length > 0 ? { _meta: { q1_other: otherText, otherText } } : {})
  }
}

/**
 * Coordinates mid-wait `steer` cancellation across in-flight `ask_question` prompts.
 */
export class AcpTurnSteerController {
  private readonly pendingSteerPrompts: Array<string> = []
  private readonly questionWaiters = new Set<(steerPrompt: string) => void>()
  private readonly steerListeners = new Set<(steerPrompt: string) => void>()

  enqueueSteer(rawPrompt: string): boolean {
    const trimmed = rawPrompt.trim()
    if (trimmed.length === 0) return false
    this.pendingSteerPrompts.push(trimmed)
    for (const notify of [...this.questionWaiters]) {
      try {
        notify(trimmed)
      } catch {
        // ignore
      }
    }
    this.questionWaiters.clear()
    for (const listener of [...this.steerListeners]) {
      try {
        listener(trimmed)
      } catch {
        // ignore
      }
    }
    return true
  }

  hasPendingSteer(): boolean {
    return this.pendingSteerPrompts.length > 0
  }

  drainPendingSteerPrompts(): ReadonlyArray<string> {
    if (this.pendingSteerPrompts.length === 0) return []
    return this.pendingSteerPrompts.splice(0, this.pendingSteerPrompts.length)
  }

  onSteer(listener: (steerPrompt: string) => void): () => void {
    this.steerListeners.add(listener)
    return () => {
      this.steerListeners.delete(listener)
    }
  }

  /**
   * Races an interactive `ask_question` callback against mid-wait `steer` arrival and `AbortSignal`.
   * If a steer arrives before or during the wait, aborts `questionAbortController` immediately
   * and returns `{ kind: "superseded_by_steer", steerPrompt }`.
   */
  async raceQuestionWithSteer<T>(
    runQuestion: (questionSignal: AbortSignal) => Promise<T>,
    turnSignal?: AbortSignal
  ): Promise<
    | { readonly kind: "answered"; readonly value: T }
    | { readonly kind: "superseded_by_steer"; readonly steerPrompt: string }
    | { readonly kind: "aborted" }
  > {
    if (turnSignal?.aborted) {
      return { kind: "aborted" }
    }
    if (this.pendingSteerPrompts.length > 0) {
      return {
        kind: "superseded_by_steer",
        steerPrompt: this.pendingSteerPrompts[this.pendingSteerPrompts.length - 1]!
      }
    }

    const questionAbort = new AbortController()
    let unregisterWaiter: (() => void) | undefined
    const onTurnAbort = (): void => {
      if (!questionAbort.signal.aborted) questionAbort.abort()
    }
    turnSignal?.addEventListener("abort", onTurnAbort, { once: true })

    try {
      const steerPromise = new Promise<{
        readonly kind: "superseded_by_steer"
        readonly steerPrompt: string
      }>((resolve) => {
        const waiter = (steerPrompt: string): void => {
          if (!questionAbort.signal.aborted) {
            questionAbort.abort(new Error(SUPERSEDED_BY_STEER_REASON))
          }
          resolve({ kind: "superseded_by_steer", steerPrompt })
        }
        this.questionWaiters.add(waiter)
        unregisterWaiter = () => {
          this.questionWaiters.delete(waiter)
        }
      })

      const abortPromise = new Promise<{ readonly kind: "aborted" }>((resolve) => {
        if (!turnSignal) return
        if (turnSignal.aborted) {
          resolve({ kind: "aborted" })
          return
        }
        turnSignal.addEventListener("abort", () => resolve({ kind: "aborted" }), { once: true })
      })

      const answerPromise = runQuestion(questionAbort.signal).then(
        (value): { readonly kind: "answered"; readonly value: T } => ({
          kind: "answered",
          value
        })
      )

      return await Promise.race([steerPromise, abortPromise, answerPromise])
    } finally {
      unregisterWaiter?.()
      turnSignal?.removeEventListener("abort", onTurnAbort)
    }
  }
}

export async function executePreparedAcpAskQuestion(params: {
  readonly prompt: PreparedAcpAskQuestionPrompt
  readonly getAskUserQuestionHandler?: (() => AskUserQuestionHandler | undefined) | undefined
  readonly getApprovalHandler: () => StructuredToolApprovalHandler | undefined
  readonly steerController?: AcpTurnSteerController | undefined
  readonly turnSignal?: AbortSignal | undefined
  readonly onSupersededBySteer?:
    | ((info: { readonly message: string; readonly steerPrompt: string }) => void)
    | undefined
}): Promise<ResolveAcpAskQuestionInput> {
  const askHandler = params.getAskUserQuestionHandler?.()
  const approvalHandler = params.getApprovalHandler()
  if (!askHandler && !approvalHandler) {
    return { approved: false }
  }

  const runPrompt = async (questionSignal: AbortSignal): Promise<ResolveAcpAskQuestionInput> => {
    const choiceItems = toAskUserQuestionItems(params.prompt)
    const allFieldsAreChoices =
      params.prompt.fields.length > 0 && choiceItems.length === params.prompt.fields.length
    const itemsForAskHandler = allFieldsAreChoices
      ? choiceItems
      : !approvalHandler
        ? toAskUserQuestionItems(params.prompt, { includeScalarFallbacks: true })
        : []
    if (askHandler && itemsForAskHandler.length > 0 && itemsForAskHandler.length === params.prompt.fields.length) {
      const res = await askHandler({
        questions: itemsForAskHandler,
        ...(questionSignal ? { signal: questionSignal } : {})
      } as Parameters<AskUserQuestionHandler>[0])
      if (res.status !== "submitted") {
        return { approved: false }
      }
      return {
        approved: true,
        askUserDetails: res.details,
        answersByField: res.answers
      }
    }

    if (!approvalHandler) {
      return { approved: false }
    }

    const rawDecision = await approvalHandler({
      toolName: "antigravity_question",
      summary: params.prompt.message,
      rawArgs: JSON.stringify({
        fields: params.prompt.fields.map((f) => ({
          key: f.key,
          label: f.question,
          kind: f.kind,
          required: f.required,
          allowsEmpty: f.allowsEmpty,
          options: f.options.map((o) => o.displayLabel),
          optionMetadata: f.options.map((o) => ({
            index: o.index,
            label: o.displayLabel,
            value: o.value,
            isOther: o.isOther
          })),
          ...(f.companionOtherKey ? { companionOtherKey: f.companionOtherKey } : {}),
          ...(f.minItems !== undefined ? { minItems: f.minItems } : {}),
          ...(f.maxItems !== undefined ? { maxItems: f.maxItems } : {}),
          multiSelect: f.multiSelect
        }))
      }),
      reason: "ACP subagent requested clarification.",
      signal: questionSignal
    } as Parameters<StructuredToolApprovalHandler>[0])

    const normalized = normalizeToolApprovalDecision(rawDecision)
    if (normalized.kind === "deny") {
      return { approved: false }
    }
    const rawDecisionRec = asObj(rawDecision)
    const updatedInputRec = asObj(normalized.updatedInput)
    const explicitAnswers =
      asObj(updatedInputRec?.["answers"]) ??
      updatedInputRec ??
      asObj(rawDecisionRec?.["answers"]) ??
      asObj(rawDecisionRec?.["updatedInput"]) ??
      undefined
    return {
      approved: true,
      ...(explicitAnswers ? { answersByField: explicitAnswers } : {}),
      ...(normalized.feedback !== undefined ? { rawFeedback: normalized.feedback } : {})
    }
  }

  if (!params.steerController) {
    return await runPrompt(new AbortController().signal)
  }

  const raced = await params.steerController.raceQuestionWithSteer(runPrompt, params.turnSignal)
  if (raced.kind === "superseded_by_steer") {
    params.onSupersededBySteer?.({
      message: params.prompt.message,
      steerPrompt: raced.steerPrompt
    })
    return {
      approved: false,
      cancelReason: SUPERSEDED_BY_STEER_REASON
    }
  }
  if (raced.kind === "aborted") {
    return { approved: false }
  }
  return raced.value
}
