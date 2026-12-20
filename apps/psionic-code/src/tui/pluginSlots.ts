/**
 * Stage 4 (`PLG-04`, `#14931`) — Closure-Free 18-Token Declarative `TuiNode` Plugin Slots
 * (`Martty` + `$.ui.resolve` Pattern on `@opentui/core`).
 *
 * Security & Design Invariants (`SPEC.md` §1.4 & §2.5):
 *   1. Closed 18-token semantic palette (`CLOSED_TUI_SEMANTIC_TOKENS`) — rejects raw hex, RGB,
 *      or unknown style tokens.
 *   2. Zero live JS functions/closures, getters/setters, Symbols, or non-plain prototypes
 *      across worker boundaries (`TuiSlotValidationError`).
 *   3. Strips all ANSI CSI/OSC/DCS escapes and C0/C1/DEL/bidi control bytes (`\x00-\x1f`, `\x7f`).
 *   4. Zero TTY `fd` / `process.stdout` access — renders strictly into `@opentui/core`
 *      `BoxRenderable` / `TextRenderable` containers.
 *   5. Integer or string `actionId` dispatch (`{ pluginId, slotId, actionId }`) back to `modWorker`.
 */
import {
  BoxRenderable,
  TextRenderable,
  bold,
  fg,
  t,
  type CliRenderer
} from "@opentui/core"
import * as Schema from "effect/Schema"
import { PSIONIC_GLYPHS } from "./layout.ts"
import type { PsionicThemeTokens } from "./theme.ts"

// ---------------------------------------------------------------------------
// Closed 18-Token Semantic Theme Palette (`SPEC.md` §2.5)
// ---------------------------------------------------------------------------

export const TUI_FOREGROUND_TOKENS = [
  "fg.primary",
  "fg.muted",
  "fg.subtle",
  "fg.accent",
  "fg.positive",
  "fg.warning",
  "fg.danger"
] as const
export type TuiForegroundToken = (typeof TUI_FOREGROUND_TOKENS)[number]

export const TUI_BACKGROUND_TOKENS = [
  "bg.surface",
  "bg.elevated",
  "bg.subtle"
] as const
export type TuiBackgroundToken = (typeof TUI_BACKGROUND_TOKENS)[number]

export const TUI_BORDER_TOKENS = [
  "border.subtle",
  "border.focus"
] as const
export type TuiBorderToken = (typeof TUI_BORDER_TOKENS)[number]

export const TUI_FONT_TOKENS = [
  "text.mono",
  "text.sans"
] as const
export type TuiFontToken = (typeof TUI_FONT_TOKENS)[number]

export const TUI_WEIGHT_TOKENS = [
  "weight.regular",
  "weight.medium"
] as const
export type TuiWeightToken = (typeof TUI_WEIGHT_TOKENS)[number]

export const TUI_SPACE_TOKENS = [
  "space.xs",
  "space.sm"
] as const
export type TuiSpaceToken = (typeof TUI_SPACE_TOKENS)[number]

export const CLOSED_TUI_SEMANTIC_TOKENS = [
  ...TUI_FOREGROUND_TOKENS,
  ...TUI_BACKGROUND_TOKENS,
  ...TUI_BORDER_TOKENS,
  ...TUI_FONT_TOKENS,
  ...TUI_WEIGHT_TOKENS,
  ...TUI_SPACE_TOKENS
] as const
export type ClosedTuiSemanticToken = (typeof CLOSED_TUI_SEMANTIC_TOKENS)[number]

const FOREGROUND_SET = new Set<string>(TUI_FOREGROUND_TOKENS)
const BACKGROUND_SET = new Set<string>(TUI_BACKGROUND_TOKENS)
const BORDER_SET = new Set<string>(TUI_BORDER_TOKENS)
const FONT_SET = new Set<string>(TUI_FONT_TOKENS)
const WEIGHT_SET = new Set<string>(TUI_WEIGHT_TOKENS)
const SPACE_SET = new Set<string>(TUI_SPACE_TOKENS)
const ALL_18_TOKEN_SET = new Set<string>(CLOSED_TUI_SEMANTIC_TOKENS)

export const MAX_TUI_SLOT_DEPTH = 12 as const
export const MAX_TUI_SLOT_NODES = 128 as const
export const MAX_TUI_TEXT_CHARS = 512 as const

// ---------------------------------------------------------------------------
// Typed Effect v4 Tagged Error
// ---------------------------------------------------------------------------

export class TuiSlotValidationError extends Schema.TaggedError<TuiSlotValidationError>()(
  "TuiSlotValidationError",
  {
    reason: Schema.String,
    path: Schema.String,
    message: Schema.String
  }
) {}

// ---------------------------------------------------------------------------
// Declarative JSON `TuiNode` AST (`text`, `row`, `column`, `badge`, `keyHint`, `button`)
// ---------------------------------------------------------------------------

export type TuiActionId = string | number

export interface TuiTextNode {
  readonly kind: "text"
  readonly text: string
  readonly fg?: TuiForegroundToken | undefined
  readonly font?: TuiFontToken | undefined
  readonly weight?: TuiWeightToken | undefined
  readonly truncate?: boolean | undefined
}

export interface TuiBadgeNode {
  readonly kind: "badge"
  readonly label: string
  readonly fg?: TuiForegroundToken | undefined
  readonly bg?: TuiBackgroundToken | undefined
}

export interface TuiKeyHintNode {
  readonly kind: "keyHint"
  readonly key: string
  readonly label: string
  readonly fg?: TuiForegroundToken | undefined
}

export interface TuiButtonNode {
  readonly kind: "button"
  readonly label: string
  readonly actionId: TuiActionId
  readonly fg?: TuiForegroundToken | undefined
  readonly bg?: TuiBackgroundToken | undefined
  readonly border?: TuiBorderToken | undefined
  readonly loading?: boolean | undefined
}

export interface TuiRowNode {
  readonly kind: "row"
  readonly children: ReadonlyArray<TuiNode>
  readonly gap?: TuiSpaceToken | undefined
  readonly padding?: TuiSpaceToken | undefined
  readonly bg?: TuiBackgroundToken | undefined
  readonly border?: TuiBorderToken | undefined
}

export interface TuiColumnNode {
  readonly kind: "column"
  readonly children: ReadonlyArray<TuiNode>
  readonly gap?: TuiSpaceToken | undefined
  readonly padding?: TuiSpaceToken | undefined
  readonly bg?: TuiBackgroundToken | undefined
  readonly border?: TuiBorderToken | undefined
}

export type TuiNode =
  | TuiTextNode
  | TuiBadgeNode
  | TuiKeyHintNode
  | TuiButtonNode
  | TuiRowNode
  | TuiColumnNode

// ---------------------------------------------------------------------------
// ANSI / Control / Bidi Sanitizer & Closure-Free AST Validator
// ---------------------------------------------------------------------------

const ANSI_OSC_RE = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g
const ANSI_DCS_RE = /\x1b[PX^_][\s\S]*?(?:\x1b\\|\x07|$)/g
const ANSI_CSI_RE = /\x1b\[[0-?]*[ -/]*[@-~]/g
const ANSI_ESC_RE = /\x1b.?/g
const CONTROL_AND_BIDI_RE =
  /[\x00-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g

export function isClosedTuiSemanticToken(token: string): token is ClosedTuiSemanticToken {
  return ALL_18_TOKEN_SET.has(token)
}

/**
 * Strips all ANSI escape sequences (`\x1b[...]`, OSC, DCS), C0/C1/DEL control bytes
 * (`\x00-\x1f`, `\x7f`), bidi overrides, and Darklit v2 forbidden `■` square bullets.
 */
export function sanitizeTuiSlotText(raw: string, maxChars: number = MAX_TUI_TEXT_CHARS): string {
  const stripped = raw
    .replace(ANSI_OSC_RE, "")
    .replace(ANSI_DCS_RE, "")
    .replace(ANSI_CSI_RE, "")
    .replace(ANSI_ESC_RE, "")
    .replace(CONTROL_AND_BIDI_RE, " ")
    .replaceAll("\u25a0", PSIONIC_GLYPHS.bullet)
    .replace(/\s+/g, " ")
    .trim()
  return stripped.length <= maxChars ? stripped : `${stripped.slice(0, Math.max(1, maxChars - 1))}…`
}

function assertPlainClosureFreeValue(value: unknown, currentPath: string, depth: number): void {
  if (depth > MAX_TUI_SLOT_DEPTH + 4) {
    throw new TuiSlotValidationError({
      reason: "max_depth_exceeded",
      path: currentPath,
      message: `TuiNode payload exceeds maximum nesting depth at ${currentPath}.`
    })
  }
  if (value === null || value === undefined) return
  const kindOf = typeof value
  if (kindOf === "function") {
    throw new TuiSlotValidationError({
      reason: "closure_forbidden",
      path: currentPath,
      message: `Live JS function/closure forbidden at ${currentPath}; use declarative actionId instead.`
    })
  }
  if (kindOf === "symbol" || kindOf === "bigint") {
    throw new TuiSlotValidationError({
      reason: "non_json_primitive_forbidden",
      path: currentPath,
      message: `Non-JSON primitive (${kindOf}) forbidden in TuiNode at ${currentPath}.`
    })
  }
  if (kindOf === "number" && !Number.isFinite(value)) {
    throw new TuiSlotValidationError({
      reason: "non_finite_number",
      path: currentPath,
      message: `Non-finite number forbidden in TuiNode at ${currentPath}.`
    })
  }
  if (kindOf !== "object") return

  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      assertPlainClosureFreeValue(value[i], `${currentPath}[${i}]`, depth + 1)
    }
    return
  }

  const proto = Object.getPrototypeOf(value)
  if (proto !== Object.prototype && proto !== null) {
    throw new TuiSlotValidationError({
      reason: "non_plain_object_forbidden",
      path: currentPath,
      message: `Class instance or non-plain object forbidden in TuiNode at ${currentPath}.`
    })
  }
  if (Object.getOwnPropertySymbols(value).length > 0) {
    throw new TuiSlotValidationError({
      reason: "symbol_property_forbidden",
      path: currentPath,
      message: `Symbol-keyed property forbidden in TuiNode at ${currentPath}.`
    })
  }

  const descriptors = Object.getOwnPropertyDescriptors(value)
  for (const [key, desc] of Object.entries(descriptors)) {
    const childPath = `${currentPath}.${key}`
    if (desc.get !== undefined || desc.set !== undefined) {
      throw new TuiSlotValidationError({
        reason: "accessor_property_forbidden",
        path: childPath,
        message: `Getter/setter accessor property forbidden in TuiNode at ${childPath}.`
      })
    }
    if (key === "toJSON" || key.startsWith("on") && typeof desc.value === "function") {
      throw new TuiSlotValidationError({
        reason: "closure_or_tojson_forbidden",
        path: childPath,
        message: `Custom ${key} handler forbidden in TuiNode at ${childPath}.`
      })
    }
    assertPlainClosureFreeValue(desc.value, childPath, depth + 1)
  }
}

function validateOptionalToken<T extends string>(
  raw: unknown,
  allowed: ReadonlySet<string>,
  tokenGroup: string,
  fieldPath: string
): T | undefined {
  if (raw === undefined) return undefined
  if (typeof raw !== "string" || !allowed.has(raw)) {
    throw new TuiSlotValidationError({
      reason: "invalid_theme_token",
      path: fieldPath,
      message: `Invalid ${tokenGroup} token "${String(raw)}" at ${fieldPath}; must belong to closed 18-token palette.`
    })
  }
  return raw as T
}

function assertAllowedKeys(
  rec: Record<string, unknown>,
  allowedKeys: ReadonlySet<string>,
  nodePath: string
): void {
  for (const k of Object.keys(rec)) {
    if (!allowedKeys.has(k)) {
      throw new TuiSlotValidationError({
        reason: "excess_property_forbidden",
        path: `${nodePath}.${k}`,
        message: `Unknown property "${k}" on TuiNode at ${nodePath}.`
      })
    }
  }
}

function countWords(text: string): number {
  const clean = text.trim()
  if (!clean) return 0
  return clean.split(/\s+/).length
}

function assertNotAllCapsLabel(label: string, fieldPath: string): void {
  const letters = label.replace(/[^A-Za-z]/g, "")
  if (letters.length >= 4 && letters === letters.toUpperCase()) {
    throw new TuiSlotValidationError({
      reason: "all_caps_badge_forbidden",
      path: fieldPath,
      message: `Darklit v2 forbids ALL-CAPS badge/button labels ("${label}") at ${fieldPath}.`
    })
  }
}

const TEXT_KEYS = new Set(["kind", "text", "fg", "font", "weight", "truncate"])
const BADGE_KEYS = new Set(["kind", "label", "fg", "bg"])
const KEY_HINT_KEYS = new Set(["kind", "key", "label", "fg"])
const BUTTON_KEYS = new Set(["kind", "label", "actionId", "fg", "bg", "border", "loading"])
const CONTAINER_KEYS = new Set(["kind", "children", "gap", "padding", "bg", "border"])

/**
 * Validates and normalizes an untrusted JSON `TuiNode` tree:
 * - Rejects closures, getters/setters, Symbols, non-plain objects, and unknown/hex tokens
 * - Sanitizes all text strings (stripping ANSI/OSC/C0/DEL/bidi escapes)
 * - Enforces Darklit v2 word budgets (`button <= 3` words, zero ALL-CAPS badges)
 * - Deep-freezes the resulting pure AST
 */
export function validateAndSanitizeTuiNode(raw: unknown): TuiNode {
  assertPlainClosureFreeValue(raw, "$", 0)
  let totalNodes = 0

  const visit = (node: unknown, nodePath: string, depth: number): TuiNode => {
    if (depth > MAX_TUI_SLOT_DEPTH) {
      throw new TuiSlotValidationError({
        reason: "max_depth_exceeded",
        path: nodePath,
        message: `TuiNode tree depth exceeds ${MAX_TUI_SLOT_DEPTH} at ${nodePath}.`
      })
    }
    totalNodes += 1
    if (totalNodes > MAX_TUI_SLOT_NODES) {
      throw new TuiSlotValidationError({
        reason: "max_nodes_exceeded",
        path: nodePath,
        message: `TuiNode tree exceeds ${MAX_TUI_SLOT_NODES} total nodes.`
      })
    }
    if (typeof node !== "object" || node === null || Array.isArray(node)) {
      throw new TuiSlotValidationError({
        reason: "invalid_node_object",
        path: nodePath,
        message: `Expected plain TuiNode object at ${nodePath}.`
      })
    }
    const rec = node as Record<string, unknown>
    const kind = rec["kind"]

    switch (kind) {
      case "text": {
        assertAllowedKeys(rec, TEXT_KEYS, nodePath)
        if (typeof rec["text"] !== "string") {
          throw new TuiSlotValidationError({
            reason: "invalid_text_field",
            path: `${nodePath}.text`,
            message: 'TuiNode kind="text" requires string "text".'
          })
        }
        const fgTok = validateOptionalToken<TuiForegroundToken>(
          rec["fg"],
          FOREGROUND_SET,
          "foreground",
          `${nodePath}.fg`
        )
        const fontTok = validateOptionalToken<TuiFontToken>(
          rec["font"],
          FONT_SET,
          "font",
          `${nodePath}.font`
        )
        const weightTok = validateOptionalToken<TuiWeightToken>(
          rec["weight"],
          WEIGHT_SET,
          "weight",
          `${nodePath}.weight`
        )
        const truncate =
          rec["truncate"] === undefined ? undefined : Boolean(rec["truncate"])
        return Object.freeze({
          kind: "text" as const,
          text: sanitizeTuiSlotText(rec["text"]),
          ...(fgTok ? { fg: fgTok } : {}),
          ...(fontTok ? { font: fontTok } : {}),
          ...(weightTok ? { weight: weightTok } : {}),
          ...(truncate !== undefined ? { truncate } : {})
        })
      }

      case "badge": {
        assertAllowedKeys(rec, BADGE_KEYS, nodePath)
        if (typeof rec["label"] !== "string") {
          throw new TuiSlotValidationError({
            reason: "invalid_badge_label",
            path: `${nodePath}.label`,
            message: 'TuiNode kind="badge" requires string "label".'
          })
        }
        const label = sanitizeTuiSlotText(rec["label"], 48)
        if (!label) {
          throw new TuiSlotValidationError({
            reason: "empty_badge_label",
            path: `${nodePath}.label`,
            message: "Badge label must be non-empty after sanitization."
          })
        }
        assertNotAllCapsLabel(label, `${nodePath}.label`)
        if (countWords(label) > 4) {
          throw new TuiSlotValidationError({
            reason: "badge_word_budget_exceeded",
            path: `${nodePath}.label`,
            message: `Badge label "${label}" exceeds Darklit v2 <= 4 word cap.`
          })
        }
        const fgTok = validateOptionalToken<TuiForegroundToken>(
          rec["fg"],
          FOREGROUND_SET,
          "foreground",
          `${nodePath}.fg`
        )
        const bgTok = validateOptionalToken<TuiBackgroundToken>(
          rec["bg"],
          BACKGROUND_SET,
          "background",
          `${nodePath}.bg`
        )
        return Object.freeze({
          kind: "badge" as const,
          label,
          ...(fgTok ? { fg: fgTok } : {}),
          ...(bgTok ? { bg: bgTok } : {})
        })
      }

      case "keyHint": {
        assertAllowedKeys(rec, KEY_HINT_KEYS, nodePath)
        if (typeof rec["key"] !== "string" || typeof rec["label"] !== "string") {
          throw new TuiSlotValidationError({
            reason: "invalid_key_hint",
            path: nodePath,
            message: 'TuiNode kind="keyHint" requires string "key" and "label".'
          })
        }
        const key = sanitizeTuiSlotText(rec["key"], 24)
        const label = sanitizeTuiSlotText(rec["label"], 48)
        if (!key || !label) {
          throw new TuiSlotValidationError({
            reason: "empty_key_hint",
            path: nodePath,
            message: "keyHint requires non-empty key and label."
          })
        }
        const fgTok = validateOptionalToken<TuiForegroundToken>(
          rec["fg"],
          FOREGROUND_SET,
          "foreground",
          `${nodePath}.fg`
        )
        return Object.freeze({
          kind: "keyHint" as const,
          key,
          label,
          ...(fgTok ? { fg: fgTok } : {})
        })
      }

      case "button": {
        assertAllowedKeys(rec, BUTTON_KEYS, nodePath)
        if (typeof rec["label"] !== "string") {
          throw new TuiSlotValidationError({
            reason: "invalid_button_label",
            path: `${nodePath}.label`,
            message: 'TuiNode kind="button" requires string "label".'
          })
        }
        const rawActionId = rec["actionId"]
        const validActionId =
          (typeof rawActionId === "number" && Number.isSafeInteger(rawActionId)) ||
          (typeof rawActionId === "string" &&
            rawActionId.trim().length > 0 &&
            rawActionId.length <= 128 &&
            sanitizeTuiSlotText(rawActionId, 128) === rawActionId.trim())
        if (!validActionId) {
          throw new TuiSlotValidationError({
            reason: "invalid_action_id",
            path: `${nodePath}.actionId`,
            message: 'Button "actionId" must be a safe integer or clean non-empty identifier string.'
          })
        }
        const actionId: TuiActionId =
          typeof rawActionId === "number" ? rawActionId : rawActionId.trim()
        const label = sanitizeTuiSlotText(rec["label"], 48)
        if (!label) {
          throw new TuiSlotValidationError({
            reason: "empty_button_label",
            path: `${nodePath}.label`,
            message: "Button label must be non-empty."
          })
        }
        assertNotAllCapsLabel(label, `${nodePath}.label`)
        if (countWords(label) > 3) {
          throw new TuiSlotValidationError({
            reason: "button_word_budget_exceeded",
            path: `${nodePath}.label`,
            message: `Button label "${label}" exceeds Darklit v2 <= 3 word cap.`
          })
        }
        const fgTok = validateOptionalToken<TuiForegroundToken>(
          rec["fg"],
          FOREGROUND_SET,
          "foreground",
          `${nodePath}.fg`
        )
        const bgTok = validateOptionalToken<TuiBackgroundToken>(
          rec["bg"],
          BACKGROUND_SET,
          "background",
          `${nodePath}.bg`
        )
        const borderTok = validateOptionalToken<TuiBorderToken>(
          rec["border"],
          BORDER_SET,
          "border",
          `${nodePath}.border`
        )
        const loading = rec["loading"] === undefined ? undefined : Boolean(rec["loading"])
        return Object.freeze({
          kind: "button" as const,
          label,
          actionId,
          ...(fgTok ? { fg: fgTok } : {}),
          ...(bgTok ? { bg: bgTok } : {}),
          ...(borderTok ? { border: borderTok } : {}),
          ...(loading !== undefined ? { loading } : {})
        })
      }

      case "row":
      case "column": {
        assertAllowedKeys(rec, CONTAINER_KEYS, nodePath)
        if (!Array.isArray(rec["children"])) {
          throw new TuiSlotValidationError({
            reason: "invalid_children",
            path: `${nodePath}.children`,
            message: `TuiNode kind="${kind}" requires an array "children".`
          })
        }
        const gapTok = validateOptionalToken<TuiSpaceToken>(
          rec["gap"],
          SPACE_SET,
          "spacing",
          `${nodePath}.gap`
        )
        const padTok = validateOptionalToken<TuiSpaceToken>(
          rec["padding"],
          SPACE_SET,
          "spacing",
          `${nodePath}.padding`
        )
        const bgTok = validateOptionalToken<TuiBackgroundToken>(
          rec["bg"],
          BACKGROUND_SET,
          "background",
          `${nodePath}.bg`
        )
        const borderTok = validateOptionalToken<TuiBorderToken>(
          rec["border"],
          BORDER_SET,
          "border",
          `${nodePath}.border`
        )
        const children = Object.freeze(
          rec["children"].map((child, idx) =>
            visit(child, `${nodePath}.children[${idx}]`, depth + 1)
          )
        )
        return Object.freeze({
          kind,
          children,
          ...(gapTok ? { gap: gapTok } : {}),
          ...(padTok ? { padding: padTok } : {}),
          ...(bgTok ? { bg: bgTok } : {}),
          ...(borderTok ? { border: borderTok } : {})
        })
      }

      default:
        throw new TuiSlotValidationError({
          reason: "unknown_node_kind",
          path: `${nodePath}.kind`,
          message: `Unsupported TuiNode kind "${String(kind)}"; allowed: text, row, column, badge, keyHint, button.`
        })
    }
  }

  return visit(raw, "$", 0)
}

// ---------------------------------------------------------------------------
// Semantic Token -> `PsionicThemeTokens` Resolver & `@opentui/core` Renderer
// ---------------------------------------------------------------------------

export function resolveTuiForegroundColor(
  token: TuiForegroundToken | undefined,
  theme: PsionicThemeTokens
): string {
  switch (token) {
    case "fg.muted":
      return theme.text.muted
    case "fg.subtle":
      return theme.text.subtle
    case "fg.accent":
      return theme.text.accent
    case "fg.positive":
      return theme.feedback.success
    case "fg.warning":
      return theme.feedback.warning
    case "fg.danger":
      return theme.feedback.error
    case "fg.primary":
    case undefined:
      return theme.text.primary
  }
}

export function resolveTuiBackgroundColor(
  token: TuiBackgroundToken | undefined,
  theme: PsionicThemeTokens
): string | undefined {
  switch (token) {
    case "bg.surface":
      return theme.surface.ground
    case "bg.elevated":
      return theme.dialog.surface
    case "bg.subtle":
      return theme.surface.inlineCode
    case undefined:
      return undefined
  }
}

export function resolveTuiBorderColor(
  token: TuiBorderToken | undefined,
  theme: PsionicThemeTokens
): string | undefined {
  switch (token) {
    case "border.subtle":
      return theme.border.subtle
    case "border.focus":
      return theme.border.promptActive
    case undefined:
      return undefined
  }
}

export function resolveTuiSpaceCells(token: TuiSpaceToken | undefined): number {
  switch (token) {
    case "space.xs":
      return 1
    case "space.sm":
      return 2
    case undefined:
      return 0
  }
}

export function collectTuiActionIds(root: TuiNode): ReadonlyArray<TuiActionId> {
  const out: Array<TuiActionId> = []
  const walk = (n: TuiNode): void => {
    if (n.kind === "button") {
      out.push(n.actionId)
    } else if (n.kind === "row" || n.kind === "column") {
      for (const c of n.children) walk(c)
    }
  }
  walk(root)
  return out
}

export function renderTuiNodeTree(
  renderer: CliRenderer,
  container: BoxRenderable,
  theme: PsionicThemeTokens,
  root: TuiNode,
  options?: {
    readonly focusedActionId?: TuiActionId | undefined
  }
): void {
  for (const child of [...container.getChildren()]) {
    container.remove(child)
  }

  const buildRenderable = (node: TuiNode): BoxRenderable | TextRenderable => {
    switch (node.kind) {
      case "text": {
        const fgColor = resolveTuiForegroundColor(node.fg, theme)
        const content =
          node.weight === "weight.medium" ? t`${bold(fg(fgColor)(node.text))}` : node.text
        return new TextRenderable(renderer, {
          content,
          fg: fgColor,
          truncate: node.truncate ?? true,
          height: 1
        })
      }

      case "badge": {
        const fgColor = resolveTuiForegroundColor(node.fg ?? "fg.accent", theme)
        const bgColor = resolveTuiBackgroundColor(node.bg, theme)
        return new TextRenderable(renderer, {
          content: `[${node.label}]`,
          fg: fgColor,
          ...(bgColor ? { bg: bgColor } : {}),
          height: 1
        })
      }

      case "keyHint": {
        const keyColor = resolveTuiForegroundColor(node.fg ?? "fg.primary", theme)
        return new TextRenderable(renderer, {
          content: t`${bold(fg(keyColor)(node.key))} ${fg(theme.text.muted)(node.label)}`,
          height: 1
        })
      }

      case "button": {
        const isFocused = options?.focusedActionId === node.actionId
        const fgColor = resolveTuiForegroundColor(
          node.fg ?? (isFocused ? "fg.accent" : "fg.primary"),
          theme
        )
        const labelText = node.loading ? `${node.label}…` : node.label
        const prefix = isFocused ? `${PSIONIC_GLYPHS.pointer} ` : ""
        return new TextRenderable(renderer, {
          content: isFocused
            ? t`${bold(fg(fgColor)(`${prefix}[${labelText}]`))}`
            : `[${labelText}]`,
          fg: fgColor,
          height: 1
        })
      }

      case "row":
      case "column": {
        const bgColor = resolveTuiBackgroundColor(node.bg, theme)
        const borderColor = resolveTuiBorderColor(node.border, theme)
        const pad = resolveTuiSpaceCells(node.padding)
        const box = new BoxRenderable(renderer, {
          flexDirection: node.kind === "row" ? "row" : "column",
          gap: resolveTuiSpaceCells(node.gap),
          ...(pad > 0 ? { paddingLeft: pad, paddingRight: pad } : {}),
          ...(bgColor ? { backgroundColor: bgColor } : {}),
          ...(borderColor
            ? { border: true, borderStyle: "single", borderColor }
            : {})
        })
        for (const child of node.children) {
          box.add(buildRenderable(child))
        }
        return box
      }
    }
  }

  container.add(buildRenderable(root))
}

// ---------------------------------------------------------------------------
// `PluginTuiSlotRegistry` (`$.ui.resolve` Action Dispatch Back to `modWorker`)
// ---------------------------------------------------------------------------

export interface PluginSlotActionEvent {
  readonly pluginId: string
  readonly slotId: string
  readonly actionId: TuiActionId
}

export interface RegisteredPluginSlot {
  readonly key: string
  readonly pluginId: string
  readonly slotId: string
  readonly tree: TuiNode
  readonly actionIds: ReadonlyArray<TuiActionId>
}

export class PluginTuiSlotRegistry {
  private readonly slots = new Map<string, RegisteredPluginSlot>()
  private readonly onAction: ((event: PluginSlotActionEvent) => void | Promise<void>) | undefined

  constructor(options?: {
    readonly onAction?: ((event: PluginSlotActionEvent) => void | Promise<void>) | undefined
  }) {
    this.onAction = options?.onAction
  }

  mountSlot(pluginId: string, slotId: string, rawTree: unknown): RegisteredPluginSlot {
    const cleanPlugin = sanitizeTuiSlotText(pluginId, 128)
    const cleanSlot = sanitizeTuiSlotText(slotId, 128)
    if (!cleanPlugin || !cleanSlot) {
      throw new TuiSlotValidationError({
        reason: "invalid_slot_identity",
        path: "$",
        message: "mountSlot requires non-empty pluginId and slotId."
      })
    }
    const tree = validateAndSanitizeTuiNode(rawTree)
    const actionIds = collectTuiActionIds(tree)
    const key = `${cleanPlugin}::${cleanSlot}`
    const record: RegisteredPluginSlot = Object.freeze({
      key,
      pluginId: cleanPlugin,
      slotId: cleanSlot,
      tree,
      actionIds
    })
    this.slots.set(key, record)
    return record
  }

  unmountSlot(pluginId: string, slotId: string): boolean {
    return this.slots.delete(`${pluginId.trim()}::${slotId.trim()}`)
  }

  unmountPlugin(pluginId: string): number {
    const prefix = `${pluginId.trim()}::`
    let count = 0
    for (const k of [...this.slots.keys()]) {
      if (k.startsWith(prefix)) {
        this.slots.delete(k)
        count += 1
      }
    }
    return count
  }

  listSlots(): ReadonlyArray<RegisteredPluginSlot> {
    return [...this.slots.values()]
  }

  dispatchAction(
    pluginId: string,
    slotId: string,
    actionId: TuiActionId
  ): { readonly dispatched: boolean; readonly event?: PluginSlotActionEvent | undefined } {
    const key = `${pluginId.trim()}::${slotId.trim()}`
    const slot = this.slots.get(key)
    if (!slot || !slot.actionIds.includes(actionId)) {
      return { dispatched: false }
    }
    const event: PluginSlotActionEvent = Object.freeze({
      pluginId: slot.pluginId,
      slotId: slot.slotId,
      actionId
    })
    void this.onAction?.(event)
    return { dispatched: true, event }
  }
}
