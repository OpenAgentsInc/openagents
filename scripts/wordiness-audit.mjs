#!/usr/bin/env node
/**
 * OpenAgents UI & Website Wordiness Audit CLI
 *
 * Extracts user-facing UI and website copy via TypeScript AST, HTML, Markdown,
 * and Swift parsers, computes per-slot budgets, bloat words, wall-of-text counts,
 * filler/jargon hits, and ranks worst-offending files and strings so we can
 * systematically cut visible copy in half (>= 50% reduction).
 *
 * Usage:
 *   node scripts/wordiness-audit.mjs [--json] [--markdown] [--surface <id>] [--top <N>]
 *                                    [--baseline <file.json>] [--max-words <N>]
 *                                    [--write-baseline <file.json>]
 */

import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import ts from "typescript"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
export const DEFAULT_ROOT = path.resolve(__dirname, "..")

/**
 * Per-slot crisp word budgets (target ceiling) and hard bloat thresholds.
 * `a11y` strings are tracked separately and excluded from the visible-word
 * reduction target so accessibility attributes are never stripped to game metrics.
 */
export const SLOT_BUDGETS = {
  action: { budget: 3, hard: 4, label: "Buttons, CTAs, Links, Menus" },
  heading: { budget: 4, hard: 6, label: "Titles & Section Headers" },
  label: { budget: 4, hard: 6, label: "Labels, Tabs, Badges, Options" },
  placeholder: { budget: 5, hard: 8, label: "Input Placeholders" },
  status: { budget: 10, hard: 14, label: "Alerts, Toasts, Empty States" },
  description: { budget: 12, hard: 15, label: "Subtitles & Helper Prose" },
  marketing: { budget: 16, hard: 20, label: "Website & Marketing Copy" },
  a11y: { budget: 10, hard: 16, label: "Accessibility (aria/alt, tracked separately)" }
}

/**
 * High-signal wordiness / filler / throat-clearing patterns commonly added by
 * over-explaining UI copy.
 */
export const FILLER_PATTERNS = [
  { id: "throat-click", re: /\b(?:click here|click to|tap to|press to|use this to|allows? you to|lets? you|enables? you to)\b/gi },
  { id: "meta-framing", re: /\b(?:in order to|please note|note that|make sure|be sure to|keep in mind|for your convenience)\b/gi },
  { id: "hedge-currently", re: /\b(?:is currently|are currently|currently\b|will appear once|does not consume|apply only to|applies only to)\b/gi },
  { id: "conditional-lecture", re: /\b(?:when enabled,|when disabled,|once connected,|once configured,|if you want to|you can also|consider (?:closing|using|enabling|connecting))\b/gi },
  { id: "buzzword-padding", re: /\b(?:seamlessly|automatically|directly via|comprehensive|unified|end-to-end|real-time|verifiable|isolated cloud)\b/gi },
  { id: "redundant-state", re: /\b(?:recorded yet|configured yet|connected yet|created yet|available yet|remaining on this account)\b/gi }
]

const UI_PROP_SLOTS = new Map([
  // Actions / CTAs
  ["cta", "action"],
  ["ctaLabel", "action"],
  ["closingCtaLabel", "action"],
  ["confirmLabel", "action"],
  ["cancelLabel", "action"],
  ["submitLabel", "action"],
  ["actionLabel", "action"],
  ["buttonLabel", "action"],
  ["primaryLabel", "action"],
  ["secondaryLabel", "action"],
  ["signInLabel", "action"],
  ["signOutLabel", "action"],
  ["retryLabel", "action"],
  ["approveLabel", "action"],
  ["declineLabel", "action"],
  ["denyLabel", "action"],
  // Headings
  ["title", "heading"],
  ["heading", "heading"],
  ["header", "heading"],
  ["sectionTitle", "heading"],
  ["cardTitle", "heading"],
  ["modalTitle", "heading"],
  ["dialogTitle", "heading"],
  ["emptyTitle", "heading"],
  ["eyebrow", "heading"],
  ["kicker", "heading"],
  // Descriptions / helper prose
  ["description", "description"],
  ["subtitle", "description"],
  ["subtext", "description"],
  ["copy", "description"],
  ["detail", "description"],
  ["summary", "description"],
  ["helper", "description"],
  ["helperText", "description"],
  ["hint", "description"],
  ["note", "description"],
  ["footnote", "description"],
  ["body", "description"],
  ["caption", "description"],
  ["explanation", "description"],
  ["emptyDescription", "description"],
  ["lockedNotice", "description"],
  ["nonBypassNote", "description"],
  ["unmanagedDescription", "description"],
  // Placeholders
  ["placeholder", "placeholder"],
  ["inputPlaceholder", "placeholder"],
  ["searchPlaceholder", "placeholder"],
  ["endpointPlaceholder", "placeholder"],
  // Status / alerts / empty states
  ["message", "status"],
  ["error", "status"],
  ["errorMessage", "status"],
  ["warning", "status"],
  ["info", "status"],
  ["statusText", "status"],
  ["statusLabel", "status"],
  ["emptyText", "status"],
  ["emptyState", "status"],
  ["badge", "label"],
  ["badgeLabel", "label"],
  ["toast", "status"],
  ["banner", "status"],
  ["notice", "status"],
  // Labels
  ["label", "label"],
  ["shortLabel", "label"],
  ["tabLabel", "label"],
  ["triggerLabel", "label"],
  // Accessibility
  ["ariaLabel", "a11y"],
  ["aria-label", "a11y"],
  ["alt", "a11y"],
  ["imageAlt", "a11y"],
  ["tooltip", "a11y"],
  ["tooltipText", "a11y"]
])

const NON_UI_ATTR_KEYS = new Set([
  "class",
  "className",
  "style",
  "href",
  "src",
  "d",
  "viewBox",
  "width",
  "height",
  "fill",
  "stroke",
  "stroke-width",
  "stroke-linecap",
  "stroke-linejoin",
  "id",
  "key",
  "role",
  "type",
  "name",
  "value",
  "target",
  "rel",
  "loading",
  "decoding",
  "method",
  "action",
  "encType",
  "autocomplete",
  "autoComplete",
  "inputMode",
  "pattern",
  "accept",
  "testId",
  "data-testid",
  "data-platform",
  "data-theme",
  "data-state",
  "data-native-nav",
  "aria-hidden",
  "aria-selected",
  "aria-expanded",
  "aria-controls",
  "aria-labelledby",
  "aria-describedby",
  "aria-live",
  "aria-busy",
  "aria-checked",
  "aria-current",
  "aria-disabled",
  "aria-haspopup",
  "aria-modal",
  "aria-pressed",
  "color",
  "variant",
  "size",
  "icon",
  "iconName",
  "signInIcon",
  "signOutIcon",
  "closingCtaHref",
  "signInHref",
  "signInTestId",
  "signOutTestId",
  "accelerator",
  "kind",
  "schemaType",
  "mdPath",
  "path",
  "canonical"
])

const UI_VAR_NAME_RE =
  /(?:Title|Heading|Label|Description|Subtitle|Subtext|Helper|Hint|Note|Copy|Summary|Message|Error|Warning|Notice|Banner|Status|Empty|Placeholder|Tooltip|Badge|Caption|Detail|Prompt|Text|Cta)$/i

const HEADING_TAGS = new Set(["h1", "h2", "h3", "h4", "h5", "h6"])
const ACTION_TAGS = new Set(["button", "a"])
const DESC_TAGS = new Set(["p", "figcaption", "blockquote", "dd"])
const LABEL_TAGS = new Set(["span", "label", "th", "dt", "li", "small", "strong", "em", "code", "option", "legend"])

const TAILWIND_TOKEN_RE =
  /^(?:[a-z0-9-]+:)*(?:flex|inline-flex|grid|block|inline-block|hidden|relative|absolute|fixed|sticky|inset-|top-|right-|bottom-|left-|z-|m[xytrbl]?-|p[xytrbl]?-|gap-|space-|w-|min-w-|max-w-|h-|min-h-|max-h-|size-|text-|font-|leading-|tracking-|whitespace-|break-|truncate|bg-|border|rounded|shadow|ring|outline|opacity-|transition|duration-|ease-|animate-|cursor-|select-|pointer-events-|overflow-|items-|justify-|self-|place-|col-|row-|shrink|grow|basis-|order-|sr-only|tabular-nums|uppercase|lowercase|capitalize|underline|no-underline|line-through|antialiased|subpixel-antialiased|oa-|lw-|is-|has-)/

const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  "build",
  ".build",
  "Generated",
  "coverage",
  "vendor",
  "showcase",
  // The component library and its *.stories.ts hold fixtures, not product copy.
  // Stories have their own word budgets (packages/ui/tests/library-stories.test.ts).
  "library",
  "examples",
  "tests",
  "test",
  "__tests__",
  "UITests",
  "Tests",
  "smoke",
  "evals",
  "services"
])

const SKIP_FILE_RE =
  /(?:\.test\.|\.spec\.|\.stories\.|\.d\.ts$|vitest\.config|vite\..*config|electron.*\.config|schemas?\.ts$|Types\.ts$|types\.ts$|msg\.ts$|commands\.ts$|Commands\.ts$|Queries\.ts$|queries\.ts$|Reducer\.ts$|reducer\.ts$|Parser\.ts$|parser\.ts$|Helpers\.ts$|helpers\.ts$|bridge\.ts$|subscriptions\.ts$|acp-registry-snapshot\.json$)/i

// Files that are explicitly non-schema/non-helper UI views even if suffix overlaps
const FORCE_INCLUDE_RE = /(?:HomePage|LoginPage|ClaimCreditsPage|PublicProjectsPage|SarahPage|SarahEp289Page|SettingsPage|ProjectsPage|ProjectWorkspacePage|EnvironmentsPage|TeamsPage|views\/|components\/|workbench\/|desktop-kit\/|voice\/|i18n\.ts$|HudApp\.ts$)/

/**
 * Normalize whitespace and collapse template expressions into single tokens
 * so word counts reflect what a human actually reads on screen.
 */
export function normalizeCopyText(raw) {
  return raw
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/\n+/g, " ")
    .trim()
}

/**
 * Count human-readable words in a UI string.
 * Punctuation-only separators (`·`, `—`, `→`, `|`, `/`) do not count as words.
 */
export function countWords(text) {
  const cleaned = normalizeCopyText(text)
    .replace(/https?:\/\/\S+/g, "URL")
    .replace(/mailto:\S+/g, "EMAIL")
    .replace(/[·•—–→←↔|/\\()[\]{}"'`~*#]+/g, " ")
    .trim()
  if (!cleaned) return 0
  const tokens = cleaned.split(/\s+/).filter((t) => /[A-Za-z0-9$%]/.test(t))
  return tokens.length
}

/**
 * Count sentences in a UI string (used to detect multi-sentence walls of text in chrome).
 */
export function countSentences(text) {
  const cleaned = normalizeCopyText(text)
    .replace(/https?:\/\/\S+/g, "URL")
    .replace(/\b(?:v?\d+\.\d+(?:\.\d+)?|e\.g\.|i\.e\.|Inc\.|etc\.|vs\.|U\.S\.)/gi, "TOKEN")
  if (!cleaned) return 0
  const parts = cleaned
    .split(/(?:[.!?]+(?:\s+|$))/)
    .map((s) => s.trim())
    .filter((s) => countWords(s) >= 2)
  return Math.max(1, parts.length)
}

/**
 * Detect wordiness/filler smells in a UI string.
 */
export function detectFillerHits(text) {
  const hits = []
  for (const pat of FILLER_PATTERNS) {
    pat.re.lastIndex = 0
    const matches = text.match(pat.re)
    if (matches) {
      for (const m of matches) {
        hits.push({ id: pat.id, match: m })
      }
    }
  }
  // Mid-dot cramming: 2+ middle-dots in one string
  const midDots = (text.match(/·/g) || []).length
  if (midDots >= 2) {
    hits.push({ id: "middot-cram", match: `${midDots}x ·` })
  }
  // Long parenthetical explanations (> 4 words inside parentheses)
  const parens = text.match(/\(([^()]{15,})\)/g) || []
  for (const p of parens) {
    if (countWords(p) >= 5) {
      hits.push({ id: "long-parenthetical", match: p.slice(0, 40) })
    }
  }
  return hits
}

/**
 * Heuristic check: reject non-copy technical strings (CSS classes, URLs, paths,
 * identifiers, keys, MIME types, keyboard accelerators, SQL/shell snippets).
 */
export function looksLikeHumanCopy(text, slot) {
  const s = normalizeCopyText(text)
  if (!s) return false
  if (s.length < 2) return false
  // Pure symbols, numbers, punctuation, currency placeholders
  if (!/[A-Za-z]{2,}/.test(s)) return false
  // URLs, paths, emails, query strings, protocol schemes
  if (/^(?:https?:\/\/|mailto:|ws:\/\/|wss:\/\/|file:\/\/|op:\/\/|\/[a-zA-Z0-9_./:?=&%-]*$)/.test(s)) return false
  if (/^\.\.?\/|^@\w+\//.test(s)) return false
  // SVG path data
  if (/^[MmLlHhVvCcSsQqTtAaZz0-9.,\s-]+$/.test(s) && /[MmLlCc]/.test(s) && /\d/.test(s)) return false
  // CSS variables, hex colors, calc/rgba/var expressions
  if (/^(?:--[a-z0-9-]+|#[0-9a-fA-F]{3,8}|(?:rgba?|hsla?|var|calc|clamp|cubic-bezier)\()/.test(s)) return false
  // Single technical identifier (camelCase, snake_case, kebab-case, SCREAMING_SNAKE, dotted.key, colon:key)
  if (!/\s/.test(s)) {
    if (/^[a-z0-9]+(?:[-_.:/][a-z0-9]+)+$/i.test(s)) return false
    if (/^[A-Z0-9_]+$/.test(s) && s.includes("_")) return false
    if (/^[a-z]+[A-Z][A-Za-z0-9]*$/.test(s)) return false
    // Single lowercase word in non-explicit slot is usually an enum/DOM token, not UI copy
    if (/^[a-z]+$/.test(s) && slot !== "action" && slot !== "heading" && slot !== "a11y") return false
  }
  // Keyboard shortcuts
  if (/^(?:Cmd|Ctrl|CmdOrCtrl|Alt|Shift|Meta|Option)(?:\+[A-Za-z0-9,./[\]\\]+)+$/i.test(s)) return false
  // Tailwind class lists (majority of tokens look like utility classes)
  const words = s.split(/\s+/)
  if (words.length >= 2) {
    let twCount = 0
    for (const w of words) {
      if (TAILWIND_TOKEN_RE.test(w)) twCount++
    }
    if (twCount / words.length >= 0.5) return false
  }
  // Code/JSON/HTML/SQL/shell fragments & LLM XML prompt tags
  if (/^(?:SELECT|INSERT|UPDATE|DELETE|CREATE|ALTER)\s+/i.test(s)) return false
  if (/^<!doctype|^<html|^<svg|^<path|^<[a-z][a-z0-9_-]*>|^\{["']/i.test(s)) return false
  if (/^(?:application|text|image|audio|video)\/[a-z0-9.+-]+$/i.test(s)) return false
  // Error code prefixes or internal event tags
  if (/^[A-Z]{2,}_[A-Z0-9_]+$/.test(s)) return false
  // Template-only placeholder with no real words
  const withoutPlaceholders = s.replace(/\{x\}/g, "").trim()
  if (!/[A-Za-z]{2,}/.test(withoutPlaceholders)) return false
  return true
}

/**
 * Convert a TS StringLiteral, NoSubstitutionTemplateLiteral, or TemplateExpression
 * into a human-readable string (substituting `${...}` with `{x}`).
 */
function extractLiteralText(node) {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return node.text
  }
  if (ts.isTemplateExpression(node)) {
    let out = node.head.text
    for (const span of node.templateSpans) {
      out += "{x}" + span.literal.text
    }
    return out
  }
  return null
}

/**
 * Infer UI slot from AST parent chain.
 * Returns { slot, confidence } or null if the string is clearly non-UI.
 */
function classifyTsNode(node, sourceFile, relPath, mode) {
  // Walk up through parens, binary/conditional expressions, arrays, and as-expressions
  let cur = node
  let parent = cur.parent
  while (
    parent &&
    (ts.isParenthesizedExpression(parent) ||
      ts.isAsExpression(parent) ||
      ts.isSatisfiesExpression(parent) ||
      ts.isNonNullExpression(parent) ||
      ts.isConditionalExpression(parent) ||
      ts.isBinaryExpression(parent) ||
      ts.isArrayLiteralExpression(parent))
  ) {
    // Reject left-hand side of equality checks (`foo === "bar"`) or condition test
    if (ts.isBinaryExpression(parent)) {
      const op = parent.operatorToken.kind
      if (
        op === ts.SyntaxKind.EqualsEqualsEqualsToken ||
        op === ts.SyntaxKind.ExclamationEqualsEqualsToken ||
        op === ts.SyntaxKind.EqualsEqualsToken ||
        op === ts.SyntaxKind.ExclamationEqualsToken ||
        op === ts.SyntaxKind.InKeyword
      ) {
        return null
      }
    }
    if (ts.isConditionalExpression(parent) && parent.condition === cur) {
      return null
    }
    cur = parent
    parent = cur.parent
  }

  if (!parent) return null

  // Reject imports, exports, type literals, switch case clauses, and property keys
  if (
    ts.isImportDeclaration(parent) ||
    ts.isExportDeclaration(parent) ||
    ts.isLiteralTypeNode(parent) ||
    ts.isCaseClause(parent) ||
    (ts.isPropertyAssignment(parent) && parent.name === cur)
  ) {
    return null
  }

  // Reject console.*, Effect.log*, Schema.*, .class(), .key(), .attr("d"|...), etc.
  if (ts.isCallExpression(parent)) {
    const calleeText = parent.expression.getText(sourceFile)
    if (
      /(?:^|\.)(?:log|info|warn|error|debug|trace|class|className|key|style|addEventListener|querySelector|querySelectorAll|getElementById|setAttribute|getAttribute|startsWith|endsWith|includes|indexOf|match|replace|split|join|test|exec|emit|dispatch|subscribe|Literals|Literal|TaggedEnum|Struct|make|fromNullable|encode|decode|parse|stringify|get|set|has|delete|append|header|headers|status|redirect|cookie|route|use|on|off|once)$/.test(
        calleeText
      ) ||
      calleeText.startsWith("console.") ||
      calleeText.startsWith("Effect.log") ||
      calleeText.startsWith("Schema.") ||
      calleeText.startsWith("RegExp") ||
      calleeText.startsWith("URL") ||
      calleeText.startsWith("Error") ||
      calleeText.startsWith("ipcMain.") ||
      calleeText.startsWith("ipcRenderer.") ||
      calleeText.startsWith("process.")
    ) {
      return null
    }

    // Handle .attr("aria-label" | "placeholder" | "title" | "alt", value)
    if (/\.attr$/.test(calleeText) && parent.arguments.length >= 2 && parent.arguments[1] === cur) {
      const firstArg = extractLiteralText(parent.arguments[0])
      if (firstArg === "aria-label" || firstArg === "alt" || firstArg === "title") {
        return { slot: "a11y", confidence: "high" }
      }
      if (firstArg === "placeholder") {
        return { slot: "placeholder", confidence: "high" }
      }
      return null
    }
    if (/\.attr$/.test(calleeText) && parent.arguments[0] === cur) {
      return null
    }

    // Handle .children(...) — inspect the chain to determine tag!
    if (/\.children$/.test(calleeText)) {
      const tagMatch = calleeText.match(/\bh\.([a-z0-9]+)\b/)
      if (tagMatch) {
        const tag = tagMatch[1]
        if (HEADING_TAGS.has(tag)) return { slot: "heading", confidence: "high" }
        if (ACTION_TAGS.has(tag)) return { slot: "action", confidence: "high" }
        if (DESC_TAGS.has(tag)) return { slot: "description", confidence: "high" }
        if (LABEL_TAGS.has(tag)) {
          if (/role["']?\s*:\s*["'](?:status|alert)["']/.test(calleeText)) {
            return { slot: "status", confidence: "high" }
          }
          if (/text-(?:secondary|tertiary|muted)/.test(calleeText)) {
            return { slot: "description", confidence: "medium" }
          }
          return { slot: "label", confidence: "high" }
        }
        if (tag === "div" || tag === "section" || tag === "main" || tag === "article") {
          if (/role["']?\s*:\s*["'](?:status|alert)["']/.test(calleeText)) {
            return { slot: "status", confidence: "high" }
          }
          return { slot: "description", confidence: "medium" }
        }
        return null
      }
      // Component(...).children(...)
      if (/\b(?:Button|ButtonLink|MenuItem|ContextMenuItem)\b/.test(calleeText)) {
        return { slot: "action", confidence: "high" }
      }
      if (/\b(?:Alert|Toast|EmptyMessage|WorkspaceBanner)\b/.test(calleeText)) {
        return { slot: "status", confidence: "high" }
      }
      if (/\b(?:Badge|Tag|Kbd)\b/.test(calleeText)) {
        return { slot: "label", confidence: "high" }
      }
      return { slot: "label", confidence: "medium" }
    }

    // Direct Effect UI shorthand tags: h.span("..."), h.p("..."), h.h2("..."), h.button("...")
    const directTag = calleeText.match(/^h\.([a-z0-9]+)$/)
    if (directTag) {
      const tag = directTag[1]
      if (HEADING_TAGS.has(tag)) return { slot: "heading", confidence: "high" }
      if (ACTION_TAGS.has(tag)) return { slot: "action", confidence: "high" }
      if (DESC_TAGS.has(tag)) return { slot: "description", confidence: "high" }
      if (LABEL_TAGS.has(tag)) return { slot: "label", confidence: "high" }
      return null
    }

    // Named UI primitives: ItemTitle(h, "..."), ItemDescription(h, "..."), TextLink, etc.
    if (/\bItemTitle\b/.test(calleeText)) return { slot: "heading", confidence: "high" }
    if (/\bItemDescription\b/.test(calleeText)) return { slot: "description", confidence: "high" }
    if (/\b(?:Badge|Kbd|ShimmerText)\b/.test(calleeText)) return { slot: "label", confidence: "high" }
    if (/\b(?:Button|ButtonLink|TextLink)\b/.test(calleeText)) return { slot: "action", confidence: "high" }
    if (/\b(?:Alert|Toast|UndoToast|EmptyMessage)\b/.test(calleeText)) return { slot: "status", confidence: "high" }
    if (/\b(?:Tooltip)\b/.test(calleeText)) return { slot: "a11y", confidence: "high" }
    if (/\b(?:showErrorBox|showMessageBox|showMessageBoxSync)\b/.test(calleeText)) {
      return { slot: "status", confidence: "high" }
    }
    return null
  }

  // Object property assignments
  if (ts.isPropertyAssignment(parent) && parent.initializer === cur) {
    const propName = ts.isIdentifier(parent.name)
      ? parent.name.text
      : ts.isStringLiteral(parent.name)
        ? parent.name.text
        : null
    if (!propName) return null
    if (NON_UI_ATTR_KEYS.has(propName) || propName.startsWith("data-")) return null

    // Special case: EN_MESSAGES dictionary in packages/shared/src/i18n.ts
    if (relPath.endsWith("packages/shared/src/i18n.ts")) {
      // Only audit English canonical strings (EN_MESSAGES) so we don't multiply by 5 locales
      let anc = parent.parent
      while (anc && !ts.isVariableDeclaration(anc)) anc = anc.parent
      if (anc && ts.isVariableDeclaration(anc) && ts.isIdentifier(anc.name)) {
        if (anc.name.text !== "EN_MESSAGES") return null
      }
      if (/Aria$|tooltip/i.test(propName)) return { slot: "a11y", confidence: "high" }
      if (/Placeholder$/i.test(propName)) return { slot: "placeholder", confidence: "high" }
      if (/description$|Note$|Notice$|pressure/i.test(propName)) return { slot: "description", confidence: "high" }
      if (/empty$|saved$|resolved$|error$|warning$|status/i.test(propName)) return { slot: "status", confidence: "high" }
      if (/title$|heading$/i.test(propName)) return { slot: "heading", confidence: "high" }
      if (/save$|cancel$|decline$|refresh$|copy$|openHost$|saveSecurely$/i.test(propName)) {
        return { slot: "action", confidence: "high" }
      }
      return { slot: "label", confidence: "high" }
    }

    // Desktop-native mode: restrict strictly to user-facing Electron menu/dialog/catalog props
    if (mode === "desktop-native") {
      if (relPath.endsWith("/menu.ts") && propName === "label") {
        return { slot: "action", confidence: "high" }
      }
      if (["message", "detail", "title", "buttons", "description", "summary", "tagline", "displayName"].includes(propName)) {
        if (propName === "buttons") return { slot: "action", confidence: "high" }
        if (propName === "title" || propName === "displayName") return { slot: "heading", confidence: "high" }
        if (propName === "detail" || propName === "description" || propName === "summary" || propName === "tagline") {
          return { slot: "description", confidence: "high" }
        }
        return { slot: "status", confidence: "high" }
      }
      return null
    }

    // Inside `.attrs({ ... })` — only accept explicit a11y/placeholder/title attributes
    let grand = parent.parent
    if (grand && ts.isObjectLiteralExpression(grand) && grand.parent && ts.isCallExpression(grand.parent)) {
      const grandCallee = grand.parent.expression.getText(sourceFile)
      if (/\.attrs$/.test(grandCallee)) {
        if (propName === "aria-label" || propName === "alt" || propName === "title") {
          return { slot: "a11y", confidence: "high" }
        }
        if (propName === "placeholder") return { slot: "placeholder", confidence: "high" }
        return null
      }
      // Component options object: `Button(h, { children: "..." })`, `Alert(h, { title: "...", description: "..." })`
      if (propName === "children") {
        if (/\b(?:Button|ButtonLink|TextLink|MenuItem)\b/.test(grandCallee)) {
          return { slot: "action", confidence: "high" }
        }
        if (/\b(?:Alert|Toast|EmptyMessage|WorkspaceBanner)\b/.test(grandCallee)) {
          return { slot: "status", confidence: "high" }
        }
        if (/\b(?:Badge|Tag|Kbd|Select|Tabs)\b/.test(grandCallee)) {
          return { slot: "label", confidence: "high" }
        }
        return { slot: "label", confidence: "medium" }
      }
    }

    if (UI_PROP_SLOTS.has(propName)) {
      const slot = UI_PROP_SLOTS.get(propName)
      // Context refinement: `label` inside a button/menu/download row vs form label
      if (propName === "label" && grand && ts.isObjectLiteralExpression(grand)) {
        const siblingNames = grand.properties
          .filter(ts.isPropertyAssignment)
          .map((p) => (ts.isIdentifier(p.name) ? p.name.text : ""))
        if (siblingNames.includes("onClick") || siblingNames.includes("click") || siblingNames.includes("href")) {
          return { slot: "action", confidence: "high" }
        }
      }
      return { slot, confidence: "high" }
    }
    return null
  }

  // Variable declaration with UI-copy variable name (e.g. `const creditsDescription = ...`)
  if (ts.isVariableDeclaration(parent) && parent.initializer === cur && ts.isIdentifier(parent.name)) {
    const varName = parent.name.text
    if (mode === "desktop-native") {
      if (/(?:Error|Warning|Notice|Message|Detail|Prompt|Title|Label|Description)$/i.test(varName)) {
        return { slot: /Description|Detail/i.test(varName) ? "description" : "status", confidence: "medium" }
      }
      return null
    }
    if (UI_VAR_NAME_RE.test(varName)) {
      if (/Description|Subtitle|Subtext|Helper|Hint|Note|Copy|Summary|Caption|Detail/i.test(varName)) {
        return { slot: "description", confidence: "high" }
      }
      if (/Title|Heading/i.test(varName)) return { slot: "heading", confidence: "high" }
      if (/Placeholder/i.test(varName)) return { slot: "placeholder", confidence: "high" }
      if (/Tooltip/i.test(varName)) return { slot: "a11y", confidence: "high" }
      if (/Cta/i.test(varName)) return { slot: "action", confidence: "high" }
      if (/Error|Warning|Notice|Banner|Status|Empty|Message/i.test(varName)) {
        return { slot: "status", confidence: "high" }
      }
      return { slot: "label", confidence: "medium" }
    }
    return null
  }

  // Return statement inside a UI formatting / error-mapping function
  if (ts.isReturnStatement(parent)) {
    let fn = parent.parent
    while (fn && !ts.isFunctionLike(fn)) fn = fn.parent
    let fnName = ""
    if (fn) {
      if (ts.isFunctionDeclaration(fn) && fn.name) fnName = fn.name.text
      else if (fn.parent && ts.isVariableDeclaration(fn.parent) && ts.isIdentifier(fn.parent.name)) {
        fnName = fn.parent.name.text
      } else if (fn.parent && ts.isPropertyAssignment(fn.parent) && ts.isIdentifier(fn.parent.name)) {
        fnName = fn.parent.name.text
      }
    }
    if (/(?:Error|Message|Description|Subtitle|Summary|Status|Label|Title|Copy|Hint|Banner|Notice|Empty|Badge|Tooltip)/i.test(fnName)) {
      if (/Description|Subtitle|Summary|Hint|Copy/i.test(fnName)) return { slot: "description", confidence: "medium" }
      if (/Title/i.test(fnName)) return { slot: "heading", confidence: "medium" }
      if (/Label|Badge/i.test(fnName)) return { slot: "label", confidence: "medium" }
      return { slot: "status", confidence: "medium" }
    }
  }

  return null
}

/**
 * Extract UI strings from a TypeScript file using the TypeScript AST.
 */
export function extractFromTypeScript(filePath, relPath, surface, mode = "ui") {
  const text = fs.readFileSync(filePath, "utf8")
  const sourceFile = ts.createSourceFile(filePath, text, ts.ScriptTarget.Latest, true)
  const records = []
  const seen = new Set()

  function visit(node) {
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateExpression(node)
    ) {
      const raw = extractLiteralText(node)
      if (raw !== null) {
        const cls = classifyTsNode(node, sourceFile, relPath, mode)
        if (cls) {
          let slot = cls.slot
          const normalized = normalizeCopyText(raw)
          // Full sentence helper copy rendered inside a generic span/label is description prose
          if (slot === "label" && (countWords(normalized) >= 9 || /[.!?]$/.test(normalized))) {
            slot = "description"
          }
          // Upgrade marketing surface descriptions/paragraphs to `marketing` slot
          if ((surface === "website-marketing" || surface === "website-docs") && slot === "description") {
            slot = "marketing"
          }
          if (looksLikeHumanCopy(normalized, slot)) {
            const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile))
            const dedupeKey = `${line + 1}:${slot}:${normalized}`
            if (!seen.has(dedupeKey)) {
              seen.add(dedupeKey)
              records.push({
                file: relPath,
                line: line + 1,
                surface,
                slot,
                text: normalized
              })
            }
          }
        }
      }
      // Do not descend into template expressions' literal chunks; DO descend into `${expr}`
      if (ts.isTemplateExpression(node)) {
        for (const span of node.templateSpans) {
          visit(span.expression)
        }
      }
      return
    }
    ts.forEachChild(node, visit)
  }

  visit(sourceFile)
  return records
}

/**
 * Extract human-facing website pages from `apps/web/src/server/AgentReadyData.ts`
 * (specifically `buildHomeMarkdown` and `PUBLIC_PAGES`, excluding machine-only
 * OpenAPI 3.1 JSON / discovery catalogs).
 */
export function extractFromAgentReadyData(filePath, relPath) {
  const text = fs.readFileSync(filePath, "utf8")
  const sourceFile = ts.createSourceFile(filePath, text, ts.ScriptTarget.Latest, true)
  const records = []

  function extractMarkdownLines(mdText, baseLine, pagePath, surface) {
    const lines = mdText.split("\n")
    let inCode = false
    for (let i = 0; i < lines.length; i++) {
      const rawLine = lines[i]
      if (/^\s*```/.test(rawLine)) {
        inCode = !inCode
        continue
      }
      if (inCode) continue
      const trimmed = rawLine.trim()
      if (!trimmed || /^---+$/.test(trimmed) || /^\|[\s:-|]+\|$/.test(trimmed)) continue

      // Strip markdown links `[text](url)` -> `text`, inline code ticks, bold/italic markers
      const stripped = trimmed
        .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
        .replace(/`([^`]+)`/g, "$1")
        .replace(/\*\*([^*]+)\*\*/g, "$1")
        .replace(/\*([^*]+)\*/g, "$1")
        .replace(/^#+\s*/, "")
        .replace(/^[-*]\s+/, "")
        .replace(/^\|\s*|\s*\|$/g, "")
        .replace(/\s*\|\s*/g, " · ")
        .trim()

      const slot = /^#+\s/.test(trimmed) ? "heading" : "marketing"
      if (looksLikeHumanCopy(stripped, slot)) {
        records.push({
          file: `${relPath} (${pagePath})`,
          line: baseLine + i,
          surface,
          slot,
          text: normalizeCopyText(stripped)
        })
      }
    }
  }

  function visit(node) {
    // `PUBLIC_PAGES` array of `{ path, title, description, bodyMarkdown }`
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === "PUBLIC_PAGES") {
      if (node.initializer && ts.isArrayLiteralExpression(node.initializer)) {
        for (const el of node.initializer.elements) {
          if (!ts.isObjectLiteralExpression(el)) continue
          let pagePath = "/"
          let titleProp = null
          let descProp = null
          let bodyProp = null
          for (const prop of el.properties) {
            if (!ts.isPropertyAssignment(prop) || !ts.isIdentifier(prop.name)) continue
            if (prop.name.text === "path") pagePath = extractLiteralText(prop.initializer) ?? "/"
            if (prop.name.text === "title") titleProp = prop.initializer
            if (prop.name.text === "description") descProp = prop.initializer
            if (prop.name.text === "bodyMarkdown") bodyProp = prop.initializer
          }
          // Separate marketing, docs, and legal website pages so each has clear targets
          const isLegal = pagePath === "/privacy" || pagePath === "/terms"
          const isDocs = pagePath === "/docs" || pagePath.startsWith("/docs/")
          const surface = isLegal ? "website-legal" : isDocs ? "website-docs" : "website-marketing"

          if (titleProp) {
            const t = extractLiteralText(titleProp)
            if (t) {
              const { line } = sourceFile.getLineAndCharacterOfPosition(titleProp.getStart(sourceFile))
              records.push({
                file: `${relPath} (${pagePath})`,
                line: line + 1,
                surface,
                slot: "heading",
                text: normalizeCopyText(t)
              })
            }
          }
          if (descProp) {
            const d = extractLiteralText(descProp)
            if (d) {
              const { line } = sourceFile.getLineAndCharacterOfPosition(descProp.getStart(sourceFile))
              records.push({
                file: `${relPath} (${pagePath})`,
                line: line + 1,
                surface,
                slot: "marketing",
                text: normalizeCopyText(d)
              })
            }
          }
          if (bodyProp) {
            // Find the returned template literal inside `bodyMarkdown: (origin) => ...`
            const findTemplate = (n) => {
              if (ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateExpression(n) || ts.isStringLiteral(n)) {
                const md = extractLiteralText(n)
                if (md) {
                  const { line } = sourceFile.getLineAndCharacterOfPosition(n.getStart(sourceFile))
                  extractMarkdownLines(md, line + 1, pagePath, surface)
                }
                return
              }
              ts.forEachChild(n, findTemplate)
            }
            findTemplate(bodyProp)
          }
        }
      }
      return
    }
    ts.forEachChild(node, visit)
  }

  visit(sourceFile)
  return records
}

/**
 * Extract UI/marketing copy from HTML files (<title>, <meta description>, visible tags).
 */
export function extractFromHtml(filePath, relPath, surface) {
  const text = fs.readFileSync(filePath, "utf8")
  const records = []
  const lines = text.split("\n")

  // Meta descriptions and title
  const titleMatch = text.match(/<title>([^<]+)<\/title>/i)
  if (titleMatch) {
    const lineIdx = lines.findIndex((l) => l.includes("<title>"))
    records.push({
      file: relPath,
      line: Math.max(1, lineIdx + 1),
      surface,
      slot: "heading",
      text: normalizeCopyText(titleMatch[1])
    })
  }
  const metaDescRe = /<meta\s+[^>]*name=["']description["'][^>]*content=["']([^"']+)["']/gi
  let m
  while ((m = metaDescRe.exec(text)) !== null) {
    const upTo = text.slice(0, m.index).split("\n").length
    records.push({
      file: relPath,
      line: upTo,
      surface,
      slot: surface === "website-marketing" || surface === "website-docs" ? "marketing" : "description",
      text: normalizeCopyText(m[1])
    })
  }
  // Visible body text (excluding <script> and <style>)
  const bodyMatch = text.match(/<body[^>]*>([\s\S]*?)<\/body>/i)
  if (bodyMatch) {
    const bodyStartLine = text.slice(0, bodyMatch.index).split("\n").length
    const cleanBody = bodyMatch[1]
      .replace(/<script[\s\S]*?<\/script>/gi, "")
      .replace(/<style[\s\S]*?<\/style>/gi, "")
    const tagRe = /<(h[1-6]|p|button|a|span|div|noscript)[^>]*>([^<]+)<\/\1>/gi
    let tm
    while ((tm = tagRe.exec(cleanBody)) !== null) {
      const tag = tm[1].toLowerCase()
      const content = normalizeCopyText(tm[2])
      const slot = HEADING_TAGS.has(tag)
        ? "heading"
        : ACTION_TAGS.has(tag)
          ? "action"
          : surface === "website-marketing" || surface === "website-docs"
            ? "marketing"
            : "description"
      if (looksLikeHumanCopy(content, slot)) {
        records.push({
          file: relPath,
          line: bodyStartLine,
          surface,
          slot,
          text: content
        })
      }
    }
  }
  return records
}

/**
 * Extract public copy from Markdown files (e.g. `apps/web/public/index.md`).
 */
export function extractFromMarkdown(filePath, relPath, surface) {
  const text = fs.readFileSync(filePath, "utf8")
  const lines = text.split("\n")
  const records = []
  let inFrontmatter = false
  let inCode = false

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]
    if (i === 0 && raw.trim() === "---") {
      inFrontmatter = true
      continue
    }
    if (inFrontmatter) {
      if (raw.trim() === "---") {
        inFrontmatter = false
      } else {
        const fmDesc = raw.match(/^(title|description):\s*(.+)$/)
        if (fmDesc) {
          const slot = fmDesc[1] === "title" ? "heading" : "marketing"
          records.push({
            file: relPath,
            line: i + 1,
            surface,
            slot,
            text: normalizeCopyText(fmDesc[2])
          })
        }
      }
      continue
    }
    if (/^\s*```/.test(raw)) {
      inCode = !inCode
      continue
    }
    if (inCode) continue
    const trimmed = raw.trim()
    if (!trimmed) continue
    const stripped = trimmed
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/`([^`]+)`/g, "$1")
      .replace(/\*\*([^*]+)\*\*/g, "$1")
      .replace(/\*([^*]+)\*/g, "$1")
      .replace(/^#+\s*/, "")
      .replace(/^[-*]\s+/, "")
      .trim()
    const slot = /^#+\s/.test(trimmed) ? "heading" : "marketing"
    if (looksLikeHumanCopy(stripped, slot)) {
      records.push({
        file: relPath,
        line: i + 1,
        surface,
        slot,
        text: normalizeCopyText(stripped)
      })
    }
  }
  return records
}

/**
 * Extract user-facing strings from SwiftUI / iOS native source files.
 */
export function extractFromSwift(filePath, relPath, surface) {
  const text = fs.readFileSync(filePath, "utf8")
  const lines = text.split("\n")
  const records = []
  const patterns = [
    { re: /\b(?:Text|Label)\s*\(\s*"([^"\\]*(?:\\.[^"\\]*)*)"/g, slot: "label" },
    { re: /\bButton\s*\(\s*"([^"\\]*(?:\\.[^"\\]*)*)"/g, slot: "action" },
    { re: /\bcontent\.title\s*=\s*"([^"\\]*(?:\\.[^"\\]*)*)"/g, slot: "heading" },
    { re: /\bcontent\.body\s*=\s*"([^"\\]*(?:\\.[^"\\]*)*)"/g, slot: "status" },
    { re: /\b(?:errorMessage|statusMessage|localizedReason|alertMessage|message|subtitle)\s*[:=]\s*"([^"\\]*(?:\\.[^"\\]*)*)"/g, slot: "status" },
    { re: /\b(?:alertTitle|title)\s*[:=]\s*"([^"\\]*(?:\\.[^"\\]*)*)"/g, slot: "heading" },
    { re: /\bNSLocalizedString\s*\(\s*"([^"\\]*(?:\\.[^"\\]*)*)"/g, slot: "label" },
    { re: /\baccessibilityLabel\s*\(\s*"([^"\\]*(?:\\.[^"\\]*)*)"/g, slot: "a11y" }
  ]

  const seen = new Set()
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (/^\s*\/\//.test(line)) continue
    for (const pat of patterns) {
      pat.re.lastIndex = 0
      let m
      while ((m = pat.re.exec(line)) !== null) {
        const cleaned = normalizeCopyText(m[1].replace(/\\\(.*?\)/g, "{x}"))
        const dedupeKey = `${i + 1}:${cleaned}`
        if (!seen.has(dedupeKey) && looksLikeHumanCopy(cleaned, pat.slot)) {
          seen.add(dedupeKey)
          records.push({
            file: relPath,
            line: i + 1,
            surface,
            slot: pat.slot,
            text: cleaned
          })
        }
      }
    }
  }
  return records
}

/**
 * Recursively walk a directory collecting files matching extensions while skipping
 * tests, generated files, vendor trees, and non-UI helpers.
 */
function walkFiles(dir, rootDir, exts, options = {}) {
  const results = []
  if (!fs.existsSync(dir)) return results
  const entries = fs.readdirSync(dir, { withFileTypes: true })
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue
      results.push(...walkFiles(full, rootDir, exts, options))
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name)
      if (!exts.has(ext)) continue
      const rel = path.relative(rootDir, full).replace(/\\/g, "/")
      if (!options.keepAll && SKIP_FILE_RE.test(rel) && !FORCE_INCLUDE_RE.test(rel)) continue
      results.push({ full, rel })
    }
  }
  return results
}

/**
 * Classify a file path into its product surface.
 */
function classifyWebClientSurface(rel) {
  if (
    rel === "apps/web/src/client/pages/HomePage.ts" ||
    rel === "apps/web/src/client/pages/LoginPage.ts" ||
    rel === "apps/web/src/client/pages/ClaimCreditsPage.ts" ||
    rel === "apps/web/src/client/pages/PublicProjectsPage.ts" ||
    rel === "apps/web/src/client/pages/SarahPage.ts" ||
    rel === "apps/web/src/client/pages/SarahEp289Page.ts"
  ) {
    return "website-marketing"
  }
  return "web-app"
}

/**
 * Score a single extracted UI string.
 */
export function scoreString(rec) {
  const words = countWords(rec.text)
  const sentences = countSentences(rec.text)
  const spec = SLOT_BUDGETS[rec.slot] ?? SLOT_BUDGETS.label
  const excess = Math.max(0, words - spec.budget)
  const overHard = words > spec.hard
  const fillerHits = detectFillerHits(rec.text)
  const extraSentences = Math.max(0, sentences - 1)
  const isWall = rec.slot !== "a11y" && (words >= 18 || sentences >= 2)
  const offenderScore =
    rec.slot === "a11y"
      ? 0
      : excess * 2 + (words >= 18 ? 8 : 0) + extraSentences * 6 + fillerHits.length * 3

  return {
    ...rec,
    words,
    chars: rec.text.length,
    sentences,
    budget: spec.budget,
    hardLimit: spec.hard,
    excess,
    overBudget: excess > 0,
    overHard,
    isWall,
    fillerHits,
    offenderScore
  }
}

/**
 * Compute percentile from sorted ascending numeric array.
 */
function percentile(sorted, p) {
  if (sorted.length === 0) return 0
  const idx = Math.min(sorted.length - 1, Math.floor(sorted.length * p))
  return sorted[idx]
}

/**
 * Aggregate scored strings into a summary bucket.
 */
export function summarizeRecords(scored) {
  const visible = scored.filter((r) => r.slot !== "a11y")
  const a11y = scored.filter((r) => r.slot === "a11y")
  const totalWords = visible.reduce((sum, r) => sum + r.words, 0)
  const bloatWords = visible.reduce((sum, r) => sum + r.excess, 0)
  const overBudgetCount = visible.filter((r) => r.overBudget).length
  const overHardCount = visible.filter((r) => r.overHard).length
  const wallCount = visible.filter((r) => r.isWall).length
  const fillerCount = visible.reduce((sum, r) => sum + r.fillerHits.length, 0)
  const proseWords = visible
    .filter((r) => r.slot === "description" || r.slot === "marketing" || r.slot === "status")
    .reduce((sum, r) => sum + r.words, 0)
  const wordCounts = visible.map((r) => r.words).sort((a, b) => a - b)
  const rawScore = visible.reduce((sum, r) => sum + r.offenderScore, 0) + Math.floor(proseWords / 10)

  const bySlot = {}
  for (const slot of Object.keys(SLOT_BUDGETS)) {
    const subset = scored.filter((r) => r.slot === slot)
    if (subset.length === 0) continue
    const sWords = subset.reduce((sum, r) => sum + r.words, 0)
    const sBloat = subset.reduce((sum, r) => sum + r.excess, 0)
    bySlot[slot] = {
      strings: subset.length,
      words: sWords,
      bloatWords: sBloat,
      overBudget: subset.filter((r) => r.overBudget).length,
      meanWords: Number((sWords / subset.length).toFixed(1)),
      budget: SLOT_BUDGETS[slot].budget
    }
  }

  return {
    strings: visible.length,
    a11yStrings: a11y.length,
    a11yWords: a11y.reduce((sum, r) => sum + r.words, 0),
    totalWords,
    targetHalfWords: Math.floor(totalWords * 0.5),
    proseWords,
    proseSharePct: totalWords > 0 ? Number(((proseWords / totalWords) * 100).toFixed(1)) : 0,
    bloatWords,
    bloatPct: totalWords > 0 ? Number(((bloatWords / totalWords) * 100).toFixed(1)) : 0,
    overBudgetCount,
    overBudgetPct: visible.length > 0 ? Number(((overBudgetCount / visible.length) * 100).toFixed(1)) : 0,
    overHardCount,
    wallCount,
    fillerCount,
    meanWords: visible.length > 0 ? Number((totalWords / visible.length).toFixed(1)) : 0,
    p90Words: percentile(wordCounts, 0.9),
    maxWords: wordCounts.length > 0 ? wordCounts[wordCounts.length - 1] : 0,
    wordinessScore: rawScore,
    bySlot
  }
}

/**
 * Run full repository wordiness audit.
 */
export function runAudit(rootDir = DEFAULT_ROOT, options = {}) {
  const allRaw = []

  // 1. Website static entrypoints (index.html, index.md, AgentReadyData.ts public pages)
  const indexHtml = path.join(rootDir, "apps/web/index.html")
  if (fs.existsSync(indexHtml)) {
    allRaw.push(...extractFromHtml(indexHtml, "apps/web/index.html", "website-marketing"))
  }
  const indexMd = path.join(rootDir, "apps/web/public/index.md")
  if (fs.existsSync(indexMd)) {
    allRaw.push(...extractFromMarkdown(indexMd, "apps/web/public/index.md", "website-marketing"))
  }
  const agentReadyData = path.join(rootDir, "apps/web/src/server/AgentReadyData.ts")
  if (fs.existsSync(agentReadyData)) {
    allRaw.push(...extractFromAgentReadyData(agentReadyData, "apps/web/src/server/AgentReadyData.ts"))
  }

  // 2. Web & Shared App Shell (`apps/web/src/client/**` — also powers Desktop renderer & iOS/Android WKWebView)
  const webClientFiles = walkFiles(path.join(rootDir, "apps/web/src/client"), rootDir, new Set([".ts", ".tsx"]))
  for (const f of webClientFiles) {
    const surface = classifyWebClientSurface(f.rel)
    allRaw.push(...extractFromTypeScript(f.full, f.rel, surface, "ui"))
  }
  for (const htmlRel of ["apps/web/app.html", "apps/web/mobile.html"]) {
    const p = path.join(rootDir, htmlRel)
    if (fs.existsSync(p)) {
      allRaw.push(...extractFromHtml(p, htmlRel, htmlRel.includes("mobile") ? "mobile-native" : "web-app"))
    }
  }

  // 3. Centralized i18n catalog (`packages/shared/src/i18n.ts`)
  const i18nPath = path.join(rootDir, "packages/shared/src/i18n.ts")
  if (fs.existsSync(i18nPath)) {
    allRaw.push(...extractFromTypeScript(i18nPath, "packages/shared/src/i18n.ts", "web-app", "ui"))
  }

  // 4. Shared UI Library (`packages/ui/src/**`)
  const uiFiles = walkFiles(path.join(rootDir, "packages/ui/src"), rootDir, new Set([".ts", ".tsx"]))
  for (const f of uiFiles) {
    const surface = f.rel.includes("/voice/Sarah") ? "website-marketing" : "ui-kit"
    allRaw.push(...extractFromTypeScript(f.full, f.rel, surface, "ui"))
  }

  // 5. Desktop Native Shell (`apps/desktop/src/main/**`)
  const desktopFiles = walkFiles(path.join(rootDir, "apps/desktop/src/main"), rootDir, new Set([".ts"]))
  for (const f of desktopFiles) {
    allRaw.push(...extractFromTypeScript(f.full, f.rel, "desktop-native", "desktop-native"))
  }

  // 6. Mobile Native Shells (`apps/ios/Sources/**`)
  const iosFiles = walkFiles(path.join(rootDir, "apps/ios/Sources"), rootDir, new Set([".swift"]))
  for (const f of iosFiles) {
    allRaw.push(...extractFromSwift(f.full, f.rel, "mobile-native"))
  }

  // 7. Gamebuilder (`apps/gamebuilder/src/web/ui/**` + `apps/gamebuilder/index.html`)
  const gbFiles = walkFiles(path.join(rootDir, "apps/gamebuilder/src/web/ui"), rootDir, new Set([".ts", ".tsx"]))
  for (const f of gbFiles) {
    allRaw.push(...extractFromTypeScript(f.full, f.rel, "gamebuilder", "ui"))
  }
  const gbHtml = path.join(rootDir, "apps/gamebuilder/index.html")
  if (fs.existsSync(gbHtml)) {
    allRaw.push(...extractFromHtml(gbHtml, "apps/gamebuilder/index.html", "gamebuilder"))
  }

  const scoredAll = allRaw.map(scoreString)
  const filtered = options.surface
    ? scoredAll.filter((r) =>
        options.surface === "website"
          ? r.surface === "website-marketing" || r.surface === "website-docs"
          : r.surface === options.surface
      )
    : scoredAll

  // Separate legal pages from primary product+marketing headline totals
  const primaryRecords = filtered.filter((r) => r.surface !== "website-legal")
  const legalRecords = filtered.filter((r) => r.surface === "website-legal")

  const surfaces = {}
  const surfaceOrder = [
    "website-marketing",
    "website-docs",
    "web-app",
    "ui-kit",
    "desktop-native",
    "mobile-native",
    "gamebuilder",
    "website-legal"
  ]
  for (const surf of surfaceOrder) {
    const sub = filtered.filter((r) => r.surface === surf)
    if (sub.length === 0) continue
    surfaces[surf] = summarizeRecords(sub)
  }

  // Group by file for worst-offending files ranking (excluding legal)
  const fileMap = new Map()
  for (const r of primaryRecords) {
    if (!fileMap.has(r.file)) fileMap.set(r.file, [])
    fileMap.get(r.file).push(r)
  }
  const files = []
  for (const [file, recs] of fileMap.entries()) {
    const sum = summarizeRecords(recs)
    if (sum.strings === 0) continue
    files.push({
      file,
      surface: recs[0].surface,
      ...sum
    })
  }
  files.sort((a, b) => b.wordinessScore - a.wordinessScore || b.totalWords - a.totalWords)

  // Worst offending individual strings (excluding legal and a11y)
  const worstStrings = primaryRecords
    .filter((r) => r.slot !== "a11y" && r.offenderScore > 0)
    .sort((a, b) => b.offenderScore - a.offenderScore || b.words - a.words)

  // Top filler categories
  const fillerBreakdown = {}
  for (const r of primaryRecords) {
    if (r.slot === "a11y") continue
    for (const h of r.fillerHits) {
      fillerBreakdown[h.id] = (fillerBreakdown[h.id] || 0) + 1
    }
  }

  return {
    generatedAt: new Date().toISOString(),
    totals: summarizeRecords(primaryRecords),
    legalTotals: legalRecords.length > 0 ? summarizeRecords(legalRecords) : null,
    surfaces,
    fillerBreakdown,
    fileCount: files.length,
    files,
    worstStrings
  }
}

function formatTable(headers, rows) {
  const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => String(r[i]).length)))
  const line = (cols) => "| " + cols.map((c, i) => String(c).padEnd(widths[i])).join(" | ") + " |"
  const sep = "|-" + widths.map((w) => "-".repeat(w)).join("-|-") + "-|"
  return [line(headers), sep, ...rows.map(line)].join("\n")
}

function renderReport(report, topN, baseline) {
  const t = report.totals
  const lines = []
  lines.push("# OpenAgents UI & Website Wordiness Audit")
  lines.push("")
  lines.push(
    `Headline Visible Copy: ${t.totalWords.toLocaleString()} words across ${t.strings.toLocaleString()} strings in ${report.fileCount} files`
  )
  lines.push(
    `50% Cut Target: <= ${t.targetHalfWords.toLocaleString()} words  |  Bloat Words (over slot budget): ${t.bloatWords.toLocaleString()} (${t.bloatPct}%)  |  Walls-of-Text: ${t.wallCount}  |  Filler Hits: ${t.fillerCount}`
  )
  if (baseline) {
    const baseWords = baseline.totals?.totalWords ?? 0
    const delta = t.totalWords - baseWords
    const pct = baseWords > 0 ? ((delta / baseWords) * 100).toFixed(1) : "0.0"
    const progressToHalf = baseWords > 0 ? (((baseWords - t.totalWords) / (baseWords * 0.5)) * 100).toFixed(1) : "0.0"
    lines.push(
      `Baseline Delta: ${delta >= 0 ? "+" : ""}${delta} words (${pct}%)  |  Progress toward -50% goal: ${progressToHalf}%`
    )
  }
  lines.push("")
  lines.push("## By Surface")
  const surfRows = Object.entries(report.surfaces).map(([name, s]) => [
    name,
    s.strings,
    s.totalWords,
    s.targetHalfWords,
    `${s.bloatWords} (${s.bloatPct}%)`,
    s.wallCount,
    s.fillerCount,
    `${s.meanWords} / p90=${s.p90Words}`,
    s.wordinessScore
  ])
  lines.push(
    formatTable(
      ["Surface", "Strings", "Words", "-50% Target", "Bloat Words", "Walls", "Fillers", "Mean / P90", "Score"],
      surfRows
    )
  )
  lines.push("")
  lines.push(`## Top ${topN} Offending Files`)
  const fileRows = report.files.slice(0, topN).map((f, idx) => [
    idx + 1,
    f.surface,
    f.file,
    f.strings,
    f.totalWords,
    `${f.bloatWords} (${f.bloatPct}%)`,
    f.wallCount,
    f.wordinessScore
  ])
  lines.push(
    formatTable(["#", "Surface", "File", "Strings", "Words", "Bloat", "Walls", "Score"], fileRows)
  )
  lines.push("")
  lines.push(`## Top ${topN} Offending Strings`)
  const strRows = report.worstStrings.slice(0, topN).map((s, idx) => [
    idx + 1,
    s.surface,
    s.slot,
    `${s.words}w (budget ${s.budget})`,
    s.offenderScore,
    `${s.file}:${s.line}`,
    s.text.length > 90 ? s.text.slice(0, 87) + "…" : s.text
  ])
  lines.push(
    formatTable(["#", "Surface", "Slot", "Words", "Score", "Location", "Copy"], strRows)
  )
  return lines.join("\n")
}

function parseArgs(argv) {
  const opts = {
    json: false,
    markdown: false,
    surface: null,
    top: 25,
    baseline: null,
    writeBaseline: null,
    maxWords: null,
    maxBloat: null
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === "--json") opts.json = true
    else if (a === "--markdown") opts.markdown = true
    else if (a === "--surface") opts.surface = argv[++i]
    else if (a === "--top") opts.top = Math.max(1, Number(argv[++i] || 25))
    else if (a === "--baseline") opts.baseline = argv[++i]
    else if (a === "--write-baseline") opts.writeBaseline = argv[++i]
    else if (a === "--max-words") opts.maxWords = Number(argv[++i])
    else if (a === "--max-bloat") opts.maxBloat = Number(argv[++i])
  }
  return opts
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  const opts = parseArgs(process.argv.slice(2))
  const report = runAudit(DEFAULT_ROOT, { surface: opts.surface })
  const baseline = opts.baseline ? JSON.parse(fs.readFileSync(opts.baseline, "utf8")) : null

  if (opts.writeBaseline) {
    const slim = {
      generatedAt: report.generatedAt,
      totals: report.totals,
      legalTotals: report.legalTotals,
      surfaces: report.surfaces,
      fillerBreakdown: report.fillerBreakdown,
      fileCount: report.fileCount,
      files: report.files.slice(0, 60)
    }
    fs.mkdirSync(path.dirname(path.resolve(opts.writeBaseline)), { recursive: true })
    fs.writeFileSync(opts.writeBaseline, JSON.stringify(slim, null, 2) + "\n")
  }

  if (opts.json) {
    process.stdout.write(
      JSON.stringify(
        {
          ...report,
          files: report.files.slice(0, opts.top * 2),
          worstStrings: report.worstStrings.slice(0, opts.top * 2)
        },
        null,
        2
      ) + "\n"
    )
  } else {
    process.stdout.write(renderReport(report, opts.top, baseline) + "\n")
  }

  if (opts.maxWords !== null && !Number.isNaN(opts.maxWords) && report.totals.totalWords > opts.maxWords) {
    process.stderr.write(
      `Wordiness budget exceeded: ${report.totals.totalWords} words > max ${opts.maxWords}\n`
    )
    process.exit(1)
  }
  if (opts.maxBloat !== null && !Number.isNaN(opts.maxBloat) && report.totals.bloatWords > opts.maxBloat) {
    process.stderr.write(
      `Per-slot bloat budget exceeded: ${report.totals.bloatWords} bloat words > max ${opts.maxBloat}\n`
    )
    process.exit(1)
  }
}
