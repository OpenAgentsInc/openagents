/**
 * Layer 7 — Interactive MCP `ElicitationModal` (`R2-18`).
 *
 * Implements both MCP `elicitation/create` modes matching `McpManager`'s
 * `McpElicitationHandler` contract (`src/mcp/client.ts`):
 * 1. **JSON-Schema Form Mode (`mode: "form"`)**:
 *    - Parses `requestedSchema.properties` & `requestedSchema.required` for
 *      `string`, `number`, `integer`, `boolean`, and `enum` / `oneOf` fields
 *    - Full client-side validation (`required`, `minLength`, `maxLength`, `pattern`,
 *      `format` [`email`/`uri`/`date`/`date-time`], `minimum`, `maximum`, integer,
 *      enum membership) with inline per-field error messages
 *    - Returns `{ action: "accept", content }` with properly typed JSON values, or
 *      `{ action: "decline" }` / `{ action: "cancel" }`
 * 2. **URL / OAuth Confirmation Mode (`mode: "url"`)**:
 *    - Displays server name, prompt message, parsed URL host/scheme security check,
 *      and `Accept / Open URL`, `Decline`, `Cancel` actions
 *
 * Includes `createMcpElicitationHandler()` to bridge `McpManager.setElicitationHandler()`
 * directly onto `ModalStackController`.
 */
import {
  BoxRenderable,
  TextRenderable,
  bold,
  fg,
  t,
  type CliRenderer
} from "@opentui/core"
import type * as Schema from "effect/Schema"
import type {
  McpElicitationAction,
  McpElicitationHandler,
  McpElicitationRequest,
  McpElicitationResponse
} from "../mcp/client.ts"
import { PSIONIC_GLYPHS } from "./layout.ts"
import {
  formatModalActionHints,
  type ModalActionHint,
  type ModalKeyInput,
  type ModalKeyResult,
  type ModalOverlayDescriptor
} from "./modalPrimitives.ts"
import type { PsionicThemeTokens } from "./theme.ts"

export type ElicitationFieldKind = "string" | "number" | "integer" | "boolean" | "enum"

export interface ElicitationEnumOption {
  readonly value: string | number | boolean
  readonly label: string
}

export interface ElicitationFieldSpec {
  readonly name: string
  readonly title: string
  readonly description?: string | undefined
  readonly kind: ElicitationFieldKind
  readonly required: boolean
  readonly defaultValue?: string | number | boolean | undefined
  readonly minLength?: number | undefined
  readonly maxLength?: number | undefined
  readonly pattern?: string | undefined
  readonly format?: string | undefined
  readonly minimum?: number | undefined
  readonly maximum?: number | undefined
  readonly enumOptions?: ReadonlyArray<ElicitationEnumOption> | undefined
}

export interface ElicitationFieldValidationResult {
  readonly valid: boolean
  readonly error?: string | undefined
  readonly parsedValue?: Schema.Json | undefined
  readonly omitted?: boolean | undefined
}

export interface ElicitationFormValidationResult {
  readonly valid: boolean
  readonly errors: Readonly<Record<string, string>>
  readonly content: Readonly<Record<string, Schema.Json>>
}

export interface ParsedElicitationUrlInfo {
  readonly raw: string
  readonly valid: boolean
  readonly protocol?: string | undefined
  readonly host?: string | undefined
  readonly isHttps: boolean
  readonly warning?: string | undefined
}

export type ElicitationActionButton = McpElicitationAction

export interface ElicitationModalState {
  readonly request: McpElicitationRequest
  readonly mode: "form" | "url"
  readonly fields: ReadonlyArray<ElicitationFieldSpec>
  /** Raw editable representations: strings for text/number, boolean for boolean, index/value for enum. */
  readonly rawValues: Readonly<Record<string, string | boolean>>
  readonly enumSelectedIndex: Readonly<Record<string, number>>
  readonly fieldErrors: Readonly<Record<string, string>>
  /** Focus index: `0..fields.length-1` = form fields, `fields.length` = action button bar. */
  readonly focusIndex: number
  readonly selectedActionIndex: number
  readonly urlInfo?: ParsedElicitationUrlInfo | undefined
  readonly notice?: string | undefined
}

export interface CreateElicitationModalOptions {
  readonly request: McpElicitationRequest
  readonly onOpenUrl?: ((url: string) => void) | undefined
  readonly onChange?: (() => void) | undefined
  readonly onResolve?: ((response: McpElicitationResponse) => void) | undefined
}

const ACTION_BUTTONS: ReadonlyArray<{
  readonly action: ElicitationActionButton
  readonly formLabel: string
  readonly urlLabel: string
}> = [
  { action: "accept", formLabel: "Accept & Submit", urlLabel: "Accept & Open URL" },
  { action: "decline", formLabel: "Decline", urlLabel: "Decline" },
  { action: "cancel", formLabel: "Cancel", urlLabel: "Cancel" }
]

const FORM_HINTS: ReadonlyArray<ModalActionHint> = [
  { key: "Tab/↑↓", label: "field" },
  { key: "Space/←→", label: "toggle/choice" },
  { key: "Ctrl+S/Enter", label: "submit", emphasized: true },
  { key: "Esc", label: "cancel" }
]

const URL_HINTS: ReadonlyArray<ModalActionHint> = [
  { key: "←→/Tab", label: "choose" },
  { key: "y/Enter", label: "accept", emphasized: true },
  { key: "n", label: "decline" },
  { key: "Esc", label: "cancel" }
]

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/**
 * Inspect and classify a URL elicitation target so users can review scheme & host.
 */
export function parseElicitationUrl(rawUrl: string | undefined): ParsedElicitationUrlInfo {
  const raw = (rawUrl ?? "").trim()
  if (raw.length === 0) {
    return { raw, valid: false, isHttps: false, warning: "No URL provided by MCP server." }
  }
  try {
    const parsed = new URL(raw)
    const protocol = parsed.protocol.toLowerCase()
    const isHttps = protocol === "https:"
    const isHttp = protocol === "http:"
    if (!isHttps && !isHttp) {
      return {
        raw,
        valid: false,
        protocol,
        host: parsed.host,
        isHttps: false,
        warning: `Blocked non-HTTP(S) URL scheme '${protocol}'.`
      }
    }
    const isLoopback =
      parsed.hostname === "127.0.0.1" ||
      parsed.hostname === "localhost" ||
      parsed.hostname === "::1" ||
      parsed.hostname === "[::1]"
    const warning =
      !isHttps && !isLoopback
        ? "Warning: URL uses unencrypted http:// to a remote host."
        : undefined
    return {
      raw,
      valid: true,
      protocol,
      host: parsed.host,
      isHttps,
      ...(warning ? { warning } : {})
    }
  } catch {
    return { raw, valid: false, isHttps: false, warning: "Malformed URL." }
  }
}

/**
 * Parse an MCP `requestedSchema` JSON-Schema object into flat interactive form fields.
 */
export function parseElicitationFormFields(
  requestedSchema: Readonly<Record<string, Schema.Json>> | undefined
): ReadonlyArray<ElicitationFieldSpec> {
  if (!requestedSchema || !isRecord(requestedSchema)) return []
  const properties = isRecord(requestedSchema["properties"])
    ? (requestedSchema["properties"] as Record<string, unknown>)
    : undefined
  if (!properties) return []

  const requiredSet = new Set<string>(
    Array.isArray(requestedSchema["required"])
      ? (requestedSchema["required"] as ReadonlyArray<unknown>).filter(
          (v): v is string => typeof v === "string"
        )
      : []
  )

  const fields: Array<ElicitationFieldSpec> = []

  for (const [name, rawProp] of Object.entries(properties)) {
    if (!isRecord(rawProp)) continue
    const title =
      typeof rawProp["title"] === "string" && rawProp["title"].trim().length > 0
        ? rawProp["title"].trim()
        : name
    const description =
      typeof rawProp["description"] === "string" && rawProp["description"].trim().length > 0
        ? rawProp["description"].trim()
        : undefined
    const required = requiredSet.has(name)

    // Detect enum / oneOf
    const enumOptions: Array<ElicitationEnumOption> = []
    if (Array.isArray(rawProp["enum"])) {
      const enumNames = Array.isArray(rawProp["enumNames"]) ? rawProp["enumNames"] : []
      for (let i = 0; i < rawProp["enum"].length; i += 1) {
        const val = rawProp["enum"][i]
        if (typeof val === "string" || typeof val === "number" || typeof val === "boolean") {
          const customLabel = typeof enumNames[i] === "string" ? enumNames[i] : String(val)
          enumOptions.push({ value: val, label: customLabel })
        }
      }
    } else if (Array.isArray(rawProp["oneOf"])) {
      for (const variant of rawProp["oneOf"]) {
        if (!isRecord(variant)) continue
        const val = variant["const"]
        if (typeof val === "string" || typeof val === "number" || typeof val === "boolean") {
          const label =
            typeof variant["title"] === "string" && variant["title"].trim().length > 0
              ? variant["title"].trim()
              : String(val)
          enumOptions.push({ value: val, label })
        }
      }
    }

    const schemaType = typeof rawProp["type"] === "string" ? rawProp["type"] : "string"
    let kind: ElicitationFieldKind
    if (enumOptions.length > 0) {
      kind = "enum"
    } else if (schemaType === "boolean") {
      kind = "boolean"
    } else if (schemaType === "integer") {
      kind = "integer"
    } else if (schemaType === "number") {
      kind = "number"
    } else {
      kind = "string"
    }

    const rawDefault = rawProp["default"]
    const defaultValue =
      typeof rawDefault === "string" ||
      typeof rawDefault === "number" ||
      typeof rawDefault === "boolean"
        ? rawDefault
        : undefined

    fields.push({
      name,
      title,
      ...(description ? { description } : {}),
      kind,
      required,
      ...(defaultValue !== undefined ? { defaultValue } : {}),
      ...(typeof rawProp["minLength"] === "number" ? { minLength: rawProp["minLength"] } : {}),
      ...(typeof rawProp["maxLength"] === "number" ? { maxLength: rawProp["maxLength"] } : {}),
      ...(typeof rawProp["pattern"] === "string" ? { pattern: rawProp["pattern"] } : {}),
      ...(typeof rawProp["format"] === "string" ? { format: rawProp["format"] } : {}),
      ...(typeof rawProp["minimum"] === "number" ? { minimum: rawProp["minimum"] } : {}),
      ...(typeof rawProp["maximum"] === "number" ? { maximum: rawProp["maximum"] } : {}),
      ...(enumOptions.length > 0 ? { enumOptions } : {})
    })
  }

  return fields
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const DATE_TIME_RE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?$/

/**
 * Validate a single elicitation form field and coerce it into its JSON value.
 */
export function validateElicitationField(
  field: ElicitationFieldSpec,
  rawValue: string | boolean | undefined,
  enumIndex?: number
): ElicitationFieldValidationResult {
  if (field.kind === "boolean") {
    const val = typeof rawValue === "boolean" ? rawValue : false
    return { valid: true, parsedValue: val }
  }

  if (field.kind === "enum") {
    const options = field.enumOptions ?? []
    if (options.length === 0) {
      return field.required
        ? { valid: false, error: `${field.title} has no selectable options` }
        : { valid: true, omitted: true }
    }
    const idx = enumIndex ?? 0
    const chosen = options[idx]
    if (!chosen) {
      return { valid: false, error: `Select a valid option for ${field.title}` }
    }
    return { valid: true, parsedValue: chosen.value }
  }

  const strVal = typeof rawValue === "string" ? rawValue : ""
  const trimmed = strVal.trim()

  if (field.kind === "number" || field.kind === "integer") {
    if (trimmed.length === 0) {
      if (field.required) {
        return { valid: false, error: `${field.title} is required` }
      }
      return { valid: true, omitted: true }
    }
    const parsed = Number(trimmed)
    if (!Number.isFinite(parsed)) {
      return { valid: false, error: `${field.title} must be a valid number` }
    }
    if (field.kind === "integer" && !Number.isInteger(parsed)) {
      return { valid: false, error: `${field.title} must be a whole integer` }
    }
    if (field.minimum !== undefined && parsed < field.minimum) {
      return { valid: false, error: `${field.title} must be >= ${field.minimum}` }
    }
    if (field.maximum !== undefined && parsed > field.maximum) {
      return { valid: false, error: `${field.title} must be <= ${field.maximum}` }
    }
    return { valid: true, parsedValue: parsed }
  }

  // String field
  if (strVal.length === 0) {
    if (field.required) {
      return { valid: false, error: `${field.title} is required` }
    }
    return { valid: true, omitted: true }
  }
  if (field.minLength !== undefined && strVal.length < field.minLength) {
    return { valid: false, error: `${field.title} must be at least ${field.minLength} characters` }
  }
  if (field.maxLength !== undefined && strVal.length > field.maxLength) {
    return { valid: false, error: `${field.title} must be at most ${field.maxLength} characters` }
  }
  if (field.pattern !== undefined) {
    try {
      const re = new RegExp(field.pattern)
      if (!re.test(strVal)) {
        return { valid: false, error: `${field.title} does not match pattern ${field.pattern}` }
      }
    } catch {
      // Ignore invalid server-supplied regex rather than deadlocking the user
    }
  }
  if (field.format === "email" && !EMAIL_RE.test(trimmed)) {
    return { valid: false, error: `${field.title} must be a valid email address` }
  }
  if (field.format === "uri") {
    try {
      new URL(trimmed)
    } catch {
      return { valid: false, error: `${field.title} must be a valid URI` }
    }
  }
  if (field.format === "date" && !DATE_RE.test(trimmed)) {
    return { valid: false, error: `${field.title} must be formatted YYYY-MM-DD` }
  }
  if (field.format === "date-time" && !DATE_TIME_RE.test(trimmed)) {
    return { valid: false, error: `${field.title} must be a valid ISO date-time` }
  }

  return { valid: true, parsedValue: strVal }
}

/**
 * Validate all form fields and produce the typed `McpElicitationResponse["content"]` payload.
 */
export function validateElicitationForm(
  fields: ReadonlyArray<ElicitationFieldSpec>,
  rawValues: Readonly<Record<string, string | boolean>>,
  enumSelectedIndex: Readonly<Record<string, number>>
): ElicitationFormValidationResult {
  const errors: Record<string, string> = {}
  const content: Record<string, Schema.Json> = {}

  for (const field of fields) {
    const res = validateElicitationField(
      field,
      rawValues[field.name],
      enumSelectedIndex[field.name]
    )
    if (!res.valid) {
      errors[field.name] = res.error ?? `Invalid value for ${field.title}`
    } else if (!res.omitted && res.parsedValue !== undefined) {
      content[field.name] = res.parsedValue
    }
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
    content
  }
}

export function createElicitationModalState(
  request: McpElicitationRequest
): ElicitationModalState {
  const mode = request.mode
  const fields = mode === "form" ? parseElicitationFormFields(request.requestedSchema) : []
  const rawValues: Record<string, string | boolean> = {}
  const enumSelectedIndex: Record<string, number> = {}

  for (const field of fields) {
    if (field.kind === "boolean") {
      rawValues[field.name] = field.defaultValue === true
    } else if (field.kind === "enum") {
      const options = field.enumOptions ?? []
      const defaultIdx =
        field.defaultValue !== undefined
          ? Math.max(0, options.findIndex((o) => o.value === field.defaultValue))
          : 0
      enumSelectedIndex[field.name] = defaultIdx
      rawValues[field.name] = options[defaultIdx] ? String(options[defaultIdx]!.value) : ""
    } else {
      rawValues[field.name] = field.defaultValue !== undefined ? String(field.defaultValue) : ""
    }
  }

  return {
    request,
    mode,
    fields,
    rawValues,
    enumSelectedIndex,
    fieldErrors: {},
    focusIndex: mode === "form" && fields.length > 0 ? 0 : fields.length,
    selectedActionIndex: 0,
    ...(mode === "url" ? { urlInfo: parseElicitationUrl(request.url) } : {}),
    notice: undefined
  }
}

export class ElicitationModalController {
  private state: ElicitationModalState
  private readonly onOpenUrl?: ((url: string) => void) | undefined
  private readonly onChange?: (() => void) | undefined
  private readonly onResolve?: ((response: McpElicitationResponse) => void) | undefined
  private resolved = false

  constructor(options: CreateElicitationModalOptions) {
    this.state = createElicitationModalState(options.request)
    this.onOpenUrl = options.onOpenUrl
    this.onChange = options.onChange
    this.onResolve = options.onResolve
  }

  getState(): ElicitationModalState {
    return this.state
  }

  private finish(response: McpElicitationResponse): ModalKeyResult<McpElicitationResponse> {
    if (!this.resolved) {
      this.resolved = true
      this.onResolve?.(response)
    }
    return { handled: true, close: true, result: response }
  }

  private submitForm(): ModalKeyResult<McpElicitationResponse> {
    const validation = validateElicitationForm(
      this.state.fields,
      this.state.rawValues,
      this.state.enumSelectedIndex
    )
    if (!validation.valid) {
      const firstInvalidIdx = this.state.fields.findIndex(
        (f) => validation.errors[f.name] !== undefined
      )
      this.state = {
        ...this.state,
        fieldErrors: validation.errors,
        focusIndex: firstInvalidIdx >= 0 ? firstInvalidIdx : this.state.focusIndex,
        notice: "Please fix highlighted validation errors before submitting"
      }
      this.onChange?.()
      return { handled: true, redraw: true }
    }
    return this.finish({
      action: "accept",
      content: validation.content
    })
  }

  private acceptUrl(): ModalKeyResult<McpElicitationResponse> {
    const info = this.state.urlInfo
    if (info && !info.valid) {
      this.state = {
        ...this.state,
        notice: info.warning ?? "Cannot open invalid URL"
      }
      this.onChange?.()
      return { handled: true, redraw: true }
    }
    if (info?.raw) {
      this.onOpenUrl?.(info.raw)
    }
    return this.finish({ action: "accept" })
  }

  private updateFieldRawValue(field: ElicitationFieldSpec, value: string | boolean): void {
    const nextRawValues = { ...this.state.rawValues, [field.name]: value }
    const nextErrors = { ...this.state.fieldErrors }
    delete nextErrors[field.name]
    this.state = {
      ...this.state,
      rawValues: nextRawValues,
      fieldErrors: nextErrors,
      notice: undefined
    }
    this.onChange?.()
  }

  private cycleEnumField(field: ElicitationFieldSpec, delta: 1 | -1): void {
    const options = field.enumOptions ?? []
    if (options.length === 0) return
    const current = this.state.enumSelectedIndex[field.name] ?? 0
    const nextIdx = (current + delta + options.length) % options.length
    const nextEnum = { ...this.state.enumSelectedIndex, [field.name]: nextIdx }
    const nextRawValues = {
      ...this.state.rawValues,
      [field.name]: String(options[nextIdx]!.value)
    }
    const nextErrors = { ...this.state.fieldErrors }
    delete nextErrors[field.name]
    this.state = {
      ...this.state,
      enumSelectedIndex: nextEnum,
      rawValues: nextRawValues,
      fieldErrors: nextErrors,
      notice: undefined
    }
    this.onChange?.()
  }

  handleKey(key: ModalKeyInput): ModalKeyResult<McpElicitationResponse> {
    const name = (key.name ?? "").toLowerCase()
    const seq = key.sequence ?? ""

    if ((key.ctrl && name === "c") || name === "escape") {
      return this.finish({ action: "cancel" })
    }

    // ---- Mode A: URL / OAuth Confirmation ----
    if (this.state.mode === "url") {
      if (name === "left" || (name === "tab" && key.shift)) {
        const next = (this.state.selectedActionIndex - 1 + ACTION_BUTTONS.length) % ACTION_BUTTONS.length
        this.state = { ...this.state, selectedActionIndex: next, notice: undefined }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      if (name === "right" || name === "tab") {
        const next = (this.state.selectedActionIndex + 1) % ACTION_BUTTONS.length
        this.state = { ...this.state, selectedActionIndex: next, notice: undefined }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      if (!key.ctrl && !key.meta && (seq === "y" || seq === "1")) {
        return this.acceptUrl()
      }
      if (!key.ctrl && !key.meta && (seq === "n" || seq === "2")) {
        return this.finish({ action: "decline" })
      }
      if (!key.ctrl && !key.meta && seq === "3") {
        return this.finish({ action: "cancel" })
      }
      if (name === "return" || name === "kpenter") {
        const chosen = ACTION_BUTTONS[this.state.selectedActionIndex]?.action ?? "cancel"
        if (chosen === "accept") return this.acceptUrl()
        return this.finish({ action: chosen })
      }
      return { handled: true, redraw: false }
    }

    // ---- Mode B: JSON-Schema Form ----
    if (key.ctrl && name === "s") {
      return this.submitForm()
    }

    const totalStops = this.state.fields.length + 1 // fields + action bar
    const onActionBar = this.state.focusIndex >= this.state.fields.length

    if (name === "tab") {
      const dir = key.shift ? -1 : 1
      const next = (this.state.focusIndex + dir + totalStops) % totalStops
      this.state = { ...this.state, focusIndex: next, notice: undefined }
      this.onChange?.()
      return { handled: true, redraw: true }
    }

    if (name === "up") {
      const next = (this.state.focusIndex - 1 + totalStops) % totalStops
      this.state = { ...this.state, focusIndex: next, notice: undefined }
      this.onChange?.()
      return { handled: true, redraw: true }
    }

    if (name === "down") {
      const next = (this.state.focusIndex + 1) % totalStops
      this.state = { ...this.state, focusIndex: next, notice: undefined }
      this.onChange?.()
      return { handled: true, redraw: true }
    }

    if (onActionBar) {
      if (name === "left") {
        const next = (this.state.selectedActionIndex - 1 + ACTION_BUTTONS.length) % ACTION_BUTTONS.length
        this.state = { ...this.state, selectedActionIndex: next, notice: undefined }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      if (name === "right") {
        const next = (this.state.selectedActionIndex + 1) % ACTION_BUTTONS.length
        this.state = { ...this.state, selectedActionIndex: next, notice: undefined }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      if (name === "return" || name === "kpenter" || name === "space" || seq === " ") {
        const chosen = ACTION_BUTTONS[this.state.selectedActionIndex]?.action ?? "cancel"
        if (chosen === "accept") return this.submitForm()
        return this.finish({ action: chosen })
      }
      return { handled: true, redraw: false }
    }

    const field = this.state.fields[this.state.focusIndex]
    if (!field) return { handled: true, redraw: false }

    if (name === "return" || name === "kpenter") {
      if (this.state.focusIndex < this.state.fields.length - 1) {
        this.state = { ...this.state, focusIndex: this.state.focusIndex + 1 }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      return this.submitForm()
    }

    if (field.kind === "boolean") {
      if (name === "space" || seq === " " || name === "left" || name === "right") {
        const current = this.state.rawValues[field.name] === true
        this.updateFieldRawValue(field, !current)
        return { handled: true, redraw: true }
      }
      if (!key.ctrl && !key.meta && (seq === "t" || seq === "y")) {
        this.updateFieldRawValue(field, true)
        return { handled: true, redraw: true }
      }
      if (!key.ctrl && !key.meta && (seq === "f" || seq === "n")) {
        this.updateFieldRawValue(field, false)
        return { handled: true, redraw: true }
      }
      return { handled: true, redraw: false }
    }

    if (field.kind === "enum") {
      if (name === "left") {
        this.cycleEnumField(field, -1)
        return { handled: true, redraw: true }
      }
      if (name === "right" || name === "space" || seq === " ") {
        this.cycleEnumField(field, 1)
        return { handled: true, redraw: true }
      }
      return { handled: true, redraw: false }
    }

    // String / Number / Integer text input
    const currentText = typeof this.state.rawValues[field.name] === "string"
      ? (this.state.rawValues[field.name] as string)
      : ""

    if (key.ctrl && name === "u") {
      this.updateFieldRawValue(field, "")
      return { handled: true, redraw: true }
    }
    if (name === "backspace") {
      if (currentText.length > 0) {
        this.updateFieldRawValue(field, currentText.slice(0, -1))
      }
      return { handled: true, redraw: true }
    }
    if (!key.ctrl && !key.meta && seq.length === 1 && seq >= " " && seq <= "~") {
      this.updateFieldRawValue(field, `${currentText}${seq}`)
      return { handled: true, redraw: true }
    }

    return { handled: true, redraw: false }
  }
}

export function createElicitationModalDescriptor(
  options: CreateElicitationModalOptions
): {
  readonly controller: ElicitationModalController
  readonly descriptor: ModalOverlayDescriptor<ElicitationModalState, McpElicitationResponse>
} {
  const controller = new ElicitationModalController(options)
  const descriptor: ModalOverlayDescriptor<ElicitationModalState, McpElicitationResponse> = {
    id: `mcp-elicitation-${options.request.elicitationId ?? options.request.serverName}`,
    kind: "mcp-elicitation",
    title: `MCP Input · ${options.request.serverName}`,
    priority: "blocking",
    dismissible: true,
    getState: () => controller.getState(),
    handleKey: (key) => controller.handleKey(key),
    onClose: (result) => {
      if (result === undefined) {
        options.onResolve?.({ action: "cancel" })
      }
    }
  }
  return { controller, descriptor }
}

/**
 * Create an `McpElicitationHandler` (`src/mcp/client.ts`) wired to a modal stack
 * presenter so `McpManager.setElicitationHandler(...)` opens `ElicitationModal`
 * and awaits the user's accept/decline/cancel response.
 */
export function createMcpElicitationHandler(options: {
  readonly pushModal: (
    descriptor: ModalOverlayDescriptor<ElicitationModalState, McpElicitationResponse>,
    controller: ElicitationModalController
  ) => void
  readonly onOpenUrl?: ((url: string) => void) | undefined
  readonly onChange?: (() => void) | undefined
}): McpElicitationHandler {
  return (request: McpElicitationRequest): Promise<McpElicitationResponse> => {
    return new Promise<McpElicitationResponse>((resolve) => {
      let settled = false
      const settle = (response: McpElicitationResponse): void => {
        if (settled) return
        settled = true
        resolve(response)
      }
      const { controller, descriptor } = createElicitationModalDescriptor({
        request,
        onOpenUrl: options.onOpenUrl,
        onChange: options.onChange,
        onResolve: settle
      })
      options.pushModal(descriptor, controller)
    })
  }
}

/**
 * Render the MCP `ElicitationModal` (form or URL confirmation) into `container`.
 */
export function renderElicitationModal(
  renderer: CliRenderer,
  container: BoxRenderable,
  theme: PsionicThemeTokens,
  state: ElicitationModalState
): void {
  for (const child of [...container.getChildren()]) {
    container.remove(child)
  }

  container.border = true
  container.borderStyle = "single"
  container.borderColor = theme.feedback.info
  container.paddingLeft = 1
  container.paddingRight = 1
  container.flexDirection = "column"

  const modeTag = state.mode === "url" ? "URL Confirmation" : "Input Request"
  container.add(
    new TextRenderable(renderer, {
      content: t`${bold(fg(theme.text.accent)(`MCP · ${state.request.serverName}`))} ${fg(theme.text.muted)(`· ${modeTag}`)}`,
      width: "100%",
      height: 1,
      truncate: true
    })
  )

  container.add(
    new TextRenderable(renderer, {
      content: state.request.message,
      fg: theme.text.primary,
      width: "100%",
      marginTop: 1,
      wrapMode: "word"
    })
  )

  if (state.mode === "url") {
    const info = state.urlInfo ?? parseElicitationUrl(state.request.url)
    const urlBox = new BoxRenderable(renderer, {
      width: "100%",
      flexDirection: "column",
      border: true,
      borderStyle: "single",
      borderColor: info.valid ? theme.border.subtle : theme.feedback.error,
      paddingLeft: 1,
      paddingRight: 1,
      marginTop: 1
    })
    urlBox.add(
      new TextRenderable(renderer, {
        content: t`${fg(theme.text.muted)("URL:  ")}${bold(fg(theme.syntax.link)(info.raw || "(none)"))}`,
        width: "100%",
        wrapMode: "word"
      })
    )
    if (info.host) {
      urlBox.add(
        new TextRenderable(renderer, {
          content: t`${fg(theme.text.muted)("Host: ")}${fg(info.isHttps ? theme.feedback.success : theme.feedback.warning)(`${info.host} (${info.protocol ?? ""})`)}`,
          width: "100%",
          height: 1,
          truncate: true
        })
      )
    }
    if (info.warning) {
      urlBox.add(
        new TextRenderable(renderer, {
          content: info.warning,
          fg: info.valid ? theme.feedback.warning : theme.feedback.error,
          width: "100%",
          wrapMode: "word"
        })
      )
    }
    container.add(urlBox)
  } else {
    // JSON-Schema Form Fields
    for (let i = 0; i < state.fields.length; i += 1) {
      const field = state.fields[i]!
      const focused = i === state.focusIndex
      const pointer = focused ? `${PSIONIC_GLYPHS.pointer} ` : "  "
      const reqMark = field.required ? "*" : ""
      const errMsg = state.fieldErrors[field.name]

      let valueDisplay: string
      if (field.kind === "boolean") {
        const checked = state.rawValues[field.name] === true
        valueDisplay = checked ? "[✓] true" : "[ ] false"
      } else if (field.kind === "enum") {
        const options = field.enumOptions ?? []
        const idx = state.enumSelectedIndex[field.name] ?? 0
        const opt = options[idx]
        valueDisplay = opt ? `◀ ${opt.label} ▶ (${idx + 1}/${options.length})` : "(none)"
      } else {
        const raw = typeof state.rawValues[field.name] === "string"
          ? (state.rawValues[field.name] as string)
          : ""
        valueDisplay = focused ? `${raw}▌` : raw.length > 0 ? raw : "(empty)"
      }

      container.add(
        new TextRenderable(renderer, {
          content: focused
            ? t`${fg(theme.text.accent)(pointer)}${bold(fg(theme.text.primary)(`${field.title}${reqMark}: `))}${bold(fg(theme.text.accent)(valueDisplay))}`
            : t`${fg(theme.text.muted)(pointer)}${fg(theme.text.secondary)(`${field.title}${reqMark}: `)}${fg(theme.text.primary)(valueDisplay)}`,
          width: "100%",
          height: 1,
          marginTop: i === 0 ? 1 : 0,
          truncate: true
        })
      )

      if (field.description && focused) {
        container.add(
          new TextRenderable(renderer, {
            content: `    ${field.description}`,
            fg: theme.text.subtle,
            width: "100%",
            wrapMode: "word"
          })
        )
      }

      if (errMsg) {
        container.add(
          new TextRenderable(renderer, {
            content: `    ! ${errMsg}`,
            fg: theme.feedback.error,
            width: "100%",
            wrapMode: "word"
          })
        )
      }
    }
  }

  // Action buttons
  const onActionBar = state.mode === "url" || state.focusIndex >= state.fields.length
  const buttonLine = ACTION_BUTTONS.map((btn, idx) => {
    const label = state.mode === "url" ? btn.urlLabel : btn.formLabel
    const active = onActionBar && idx === state.selectedActionIndex
    return active ? `[▸ ${label}]` : `[ ${label} ]`
  }).join("   ")

  container.add(
    new TextRenderable(renderer, {
      content: buttonLine,
      fg: onActionBar ? theme.text.accent : theme.text.secondary,
      width: "100%",
      height: 1,
      marginTop: 1,
      truncate: true
    })
  )

  const hints = state.mode === "url" ? URL_HINTS : FORM_HINTS
  container.add(
    new TextRenderable(renderer, {
      content: state.notice ?? formatModalActionHints(hints),
      fg: state.notice ? theme.feedback.warning : theme.text.muted,
      width: "100%",
      height: 1,
      truncate: true
    })
  )
}
