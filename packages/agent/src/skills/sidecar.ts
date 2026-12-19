/**
 * Zero-dependency YAML frontmatter & fail-open `<skill-dir>/agents/openai.yaml`
 * (fallback `<skill-dir>/agents/openagents.yaml`) sidecar metadata parser.
 *
 * Strictly fail-open: malformed YAML, non-object root, unknown fields, unreadable
 * sidecar files, invalid `#RRGGBB` hex colors, or escaping icon paths never prevent
 * `SKILL.md` from loading; structured `SkillDiagnostic` warnings are recorded instead.
 */
import fs from "node:fs"
import path from "node:path"
import type {
  ParsedYamlFrontmatter,
  SkillDiagnostic,
  SkillInterfaceMetadata,
  SkillPolicyMetadata,
  SkillSidecarMetadata,
  SkillToolDependency
} from "./types.ts"

const MAX_SIDECAR_BYTES = 512 * 1024
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/

const KNOWN_TOP_LEVEL_KEYS = new Set(["interface", "policy", "dependencies"])
const KNOWN_INTERFACE_KEYS = new Set([
  "display_name",
  "displayName",
  "short_description",
  "shortDescription",
  "icon_small",
  "iconSmall",
  "icon_large",
  "iconLarge",
  "brand_color",
  "brandColor",
  "default_prompt",
  "defaultPrompt"
])
const KNOWN_POLICY_KEYS = new Set([
  "allow_implicit_invocation",
  "allowImplicitInvocation",
  "products"
])
const KNOWN_DEPENDENCIES_KEYS = new Set(["tools"])
const KNOWN_TOOL_DEPENDENCY_KEYS = new Set([
  "type",
  "value",
  "description",
  "transport",
  "command",
  "url",
  "oauth"
])
const KNOWN_OAUTH_KEYS = new Set(["callback_port", "callbackPort"])

// ---------------------------------------------------------------------------
// Zero-dependency YAML Parser (shared by SKILL.md frontmatter & sidecars)
// ---------------------------------------------------------------------------

function stripInlineComment(raw: string): string {
  let inSingle = false
  let inDouble = false
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!
    if (ch === "\\" && inDouble && i + 1 < raw.length) {
      i += 1
      continue
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle
      continue
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble
      continue
    }
    if (ch === "#" && !inSingle && !inDouble && (i === 0 || /\s/.test(raw[i - 1]!))) {
      return raw.slice(0, i).trimEnd()
    }
  }
  return raw.trimEnd()
}

export function splitTopLevelYaml(raw: string, delimiter: string): Array<string> {
  const parts: Array<string> = []
  let current = ""
  let inSingle = false
  let inDouble = false
  let braceDepth = 0
  let bracketDepth = 0

  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!
    if (ch === "\\" && inDouble && i + 1 < raw.length) {
      current += ch + raw[i + 1]!
      i += 1
      continue
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle
      current += ch
      continue
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble
      continue
    }
    if (!inSingle && !inDouble) {
      if (ch === "{") braceDepth += 1
      else if (ch === "}" && braceDepth > 0) braceDepth -= 1
      else if (ch === "[") bracketDepth += 1
      else if (ch === "]" && bracketDepth > 0) bracketDepth -= 1
      else if (ch === delimiter && braceDepth === 0 && bracketDepth === 0) {
        parts.push(current.trim())
        current = ""
        continue
      }
    }
    current += ch
  }
  const tail = current.trim()
  if (tail.length > 0 || parts.length > 0) {
    parts.push(tail)
  }
  return parts
}

function findKeyValueColon(line: string): number {
  let inSingle = false
  let inDouble = false
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!
    if (ch === "\\" && inDouble && i + 1 < line.length) {
      i += 1
      continue
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle
      continue
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble
      continue
    }
    if (ch === ":" && !inSingle && !inDouble) {
      const next = line[i + 1]
      if (next === undefined || next === " " || next === "\t") {
        return i
      }
    }
  }
  return -1
}

function lineIndent(line: string): number {
  let count = 0
  while (count < line.length && line[count] === " ") {
    count += 1
  }
  return count
}

function parseYamlScalar(rawInput: string): unknown {
  const raw = stripInlineComment(rawInput).trim()
  if (raw.length === 0) return ""
  if (raw === "true" || raw === "True" || raw === "TRUE") return true
  if (raw === "false" || raw === "False" || raw === "FALSE") return false
  if (raw === "null" || raw === "Null" || raw === "NULL" || raw === "~") return null

  if (
    (raw.startsWith('"') && raw.endsWith('"') && raw.length >= 2) ||
    (raw.startsWith("'") && raw.endsWith("'") && raw.length >= 2)
  ) {
    if (raw.startsWith('"')) {
      try {
        return JSON.parse(raw)
      } catch {
        return raw.slice(1, -1)
      }
    }
    return raw.slice(1, -1).replace(/''/g, "'")
  }

  if (raw.startsWith("[") && raw.endsWith("]")) {
    try {
      return JSON.parse(raw)
    } catch {
      const inner = raw.slice(1, -1).trim()
      if (inner.length === 0) return []
      return splitTopLevelYaml(inner, ",")
        .filter((item) => item.length > 0)
        .map((item) => parseYamlScalar(item))
    }
  }

  if (raw.startsWith("{") && raw.endsWith("}")) {
    try {
      return JSON.parse(raw)
    } catch {
      const inner = raw.slice(1, -1).trim()
      if (inner.length === 0) return {}
      const obj: Record<string, unknown> = {}
      for (const pair of splitTopLevelYaml(inner, ",")) {
        const colonIdx = findKeyValueColon(pair)
        if (colonIdx <= 0) continue
        const key = String(parseYamlScalar(pair.slice(0, colonIdx))).trim()
        const val = parseYamlScalar(pair.slice(colonIdx + 1))
        if (key.length > 0) obj[key] = val
      }
      return obj
    }
  }

  if (/^-?\d+(?:\.\d+)?$/.test(raw)) {
    const num = Number(raw)
    if (Number.isFinite(num)) return num
  }

  return raw
}

function parseYamlBlock(
  lines: ReadonlyArray<string>,
  startIndex: number,
  minIndent: number
): { readonly value: unknown; readonly nextIndex: number } {
  let idx = startIndex
  while (idx < lines.length) {
    const trimmed = lines[idx]!.trim()
    if (trimmed.length === 0 || trimmed.startsWith("#")) {
      idx += 1
      continue
    }
    break
  }
  if (idx >= lines.length) {
    return { value: {}, nextIndex: idx }
  }
  const firstIndent = lineIndent(lines[idx]!)
  if (firstIndent < minIndent) {
    return { value: {}, nextIndex: idx }
  }
  const firstTrimmed = lines[idx]!.trim()
  if (firstTrimmed.startsWith("- ") || firstTrimmed === "-") {
    return parseYamlSequence(lines, idx, firstIndent)
  }
  return parseYamlMapping(lines, idx, firstIndent)
}

function parseYamlSequence(
  lines: ReadonlyArray<string>,
  startIndex: number,
  seqIndent: number
): { readonly value: Array<unknown>; readonly nextIndex: number } {
  const items: Array<unknown> = []
  let idx = startIndex

  while (idx < lines.length) {
    const line = lines[idx]!
    const trimmed = line.trim()
    if (trimmed.length === 0 || trimmed.startsWith("#")) {
      idx += 1
      continue
    }
    const indent = lineIndent(line)
    if (indent < seqIndent) break
    if (indent > seqIndent) {
      idx += 1
      continue
    }
    if (!trimmed.startsWith("- ") && trimmed !== "-") break

    const afterDash = trimmed === "-" ? "" : trimmed.slice(2).trim()
    if (afterDash.length === 0) {
      const nested = parseYamlBlock(lines, idx + 1, seqIndent + 1)
      items.push(nested.value)
      idx = nested.nextIndex
      continue
    }

    const colonIdx = findKeyValueColon(afterDash)
    if (colonIdx > 0 && !afterDash.startsWith("{") && !afterDash.startsWith("[")) {
      const key = String(parseYamlScalar(afterDash.slice(0, colonIdx))).trim()
      const rawRest = afterDash.slice(colonIdx + 1).trim()
      const obj: Record<string, unknown> = {}
      if (rawRest.length === 0) {
        const nested = parseYamlBlock(lines, idx + 1, seqIndent + 2)
        obj[key] = nested.value
        idx = nested.nextIndex
      } else {
        obj[key] = parseYamlScalar(rawRest)
        idx += 1
      }
      while (idx < lines.length) {
        const subLine = lines[idx]!
        const subTrimmed = subLine.trim()
        if (subTrimmed.length === 0 || subTrimmed.startsWith("#")) {
          idx += 1
          continue
        }
        const subIndent = lineIndent(subLine)
        if (subIndent <= seqIndent) break
        const subColon = findKeyValueColon(subTrimmed)
        if (subColon <= 0) {
          idx += 1
          continue
        }
        const subKey = String(parseYamlScalar(subTrimmed.slice(0, subColon))).trim()
        const subRawVal = subTrimmed.slice(subColon + 1).trim()
        if (subRawVal.length === 0) {
          const nested = parseYamlBlock(lines, idx + 1, subIndent + 1)
          obj[subKey] = nested.value
          idx = nested.nextIndex
        } else {
          obj[subKey] = parseYamlScalar(subRawVal)
          idx += 1
        }
      }
      items.push(obj)
      continue
    }

    items.push(parseYamlScalar(afterDash))
    idx += 1
  }

  return { value: items, nextIndex: idx }
}

function parseYamlMapping(
  lines: ReadonlyArray<string>,
  startIndex: number,
  mapIndent: number
): { readonly value: Record<string, unknown>; readonly nextIndex: number } {
  const out: Record<string, unknown> = {}
  let idx = startIndex

  while (idx < lines.length) {
    const line = lines[idx]!
    const trimmed = line.trim()
    if (trimmed.length === 0 || trimmed.startsWith("#")) {
      idx += 1
      continue
    }
    const indent = lineIndent(line)
    if (indent < mapIndent) break
    if (indent > mapIndent) {
      idx += 1
      continue
    }
    const colonIdx = findKeyValueColon(trimmed)
    if (colonIdx <= 0) {
      idx += 1
      continue
    }
    const key = String(parseYamlScalar(trimmed.slice(0, colonIdx))).trim()
    const rawVal = trimmed.slice(colonIdx + 1).trim()

    if (rawVal === "|" || rawVal === "|-" || rawVal === ">" || rawVal === ">-") {
      const folded = rawVal.startsWith(">")
      const blockLines: Array<string> = []
      let blockIndent: number | undefined
      idx += 1
      while (idx < lines.length) {
        const candidate = lines[idx]!
        if (candidate.trim().length === 0) {
          blockLines.push("")
          idx += 1
          continue
        }
        const candIndent = lineIndent(candidate)
        if (candIndent <= mapIndent) break
        if (blockIndent === undefined) blockIndent = candIndent
        blockLines.push(candidate.slice(Math.min(blockIndent, candIndent)))
        idx += 1
      }
      const joined = folded ? blockLines.join(" ").replace(/\s+/g, " ") : blockLines.join("\n")
      out[key] = joined.trim()
      continue
    }

    if (rawVal.length === 0) {
      let look = idx + 1
      while (look < lines.length) {
        const t = lines[look]!.trim()
        if (t.length === 0 || t.startsWith("#")) {
          look += 1
          continue
        }
        break
      }
      if (look < lines.length) {
        const nextIndent = lineIndent(lines[look]!)
        const nextTrimmed = lines[look]!.trim()
        if (nextIndent > mapIndent) {
          const nested = parseYamlBlock(lines, look, nextIndent)
          out[key] = nested.value
          idx = nested.nextIndex
          continue
        }
        if (nextIndent === mapIndent && (nextTrimmed.startsWith("- ") || nextTrimmed === "-")) {
          const nested = parseYamlSequence(lines, look, nextIndent)
          out[key] = nested.value
          idx = nested.nextIndex
          continue
        }
      }
      out[key] = ""
      idx += 1
      continue
    }

    out[key] = parseYamlScalar(rawVal)
    idx += 1
  }

  return { value: out, nextIndex: idx }
}

/**
 * Parse YAML frontmatter delimited by leading `---` ... `---` from a Markdown file.
 */
export function parseYamlFrontmatter(rawMarkdown: string): ParsedYamlFrontmatter {
  const normalized = rawMarkdown.charCodeAt(0) === 0xfeff ? rawMarkdown.slice(1) : rawMarkdown
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(normalized)
  if (!match) {
    return { frontmatter: {}, body: normalized, hasFrontmatter: false }
  }
  const yamlText = match[1]!
  const body = normalized.slice(match[0].length)
  const lines = yamlText.replace(/\r\n/g, "\n").split("\n")
  const parsed = parseYamlMapping(lines, 0, 0)
  return {
    frontmatter: parsed.value,
    body,
    hasFrontmatter: true
  }
}

export function normalizeFrontmatterStringList(
  value: unknown,
  options: { readonly splitCommas?: boolean | undefined } = {}
): ReadonlyArray<string> | undefined {
  const splitCommas = options.splitCommas !== false
  if (Array.isArray(value)) {
    const out: Array<string> = []
    for (const item of value) {
      if (typeof item === "string") {
        const trimmed = item.trim()
        if (trimmed.length > 0) out.push(trimmed)
      }
    }
    return out.length > 0 ? out : undefined
  }
  if (typeof value === "string") {
    const trimmed = value.trim()
    if (trimmed.length === 0) return undefined
    if (!splitCommas) return [trimmed]
    const parts = splitTopLevelYaml(trimmed, ",")
      .map((p) => p.trim())
      .filter((p) => p.length > 0)
    return parts.length > 0 ? parts : undefined
  }
  return undefined
}

export function normalizeFrontmatterBoolean(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value
  if (typeof value === "string") {
    const low = value.trim().toLowerCase()
    if (low === "true" || low === "yes" || low === "1") return true
    if (low === "false" || low === "no" || low === "0") return false
  }
  return undefined
}

export function normalizeFrontmatterString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

// ---------------------------------------------------------------------------
// Syntax-Validating Standalone YAML Sidecar Parser (`agents/openai.yaml`)
// ---------------------------------------------------------------------------

function checkBalancedQuotesAndFlow(rawInput: string): string | undefined {
  const raw = stripInlineComment(rawInput).trim()
  if (raw.length === 0) return undefined

  let inSingle = false
  let inDouble = false
  const stack: Array<"[" | "{"> = []

  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!
    if (ch === "\\" && inDouble && i + 1 < raw.length) {
      i += 1
      continue
    }
    if (ch === "'" && !inDouble) {
      if (inSingle && raw[i + 1] === "'") {
        i += 1
        continue
      }
      inSingle = !inSingle
      continue
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble
      continue
    }
    if (!inSingle && !inDouble) {
      if (ch === "[" || ch === "{") {
        stack.push(ch)
      } else if (ch === "]") {
        if (stack.pop() !== "[") {
          return "Unmatched closing bracket ']' in YAML value"
        }
      } else if (ch === "}") {
        if (stack.pop() !== "{") {
          return "Unmatched closing brace '}' in YAML value"
        }
      }
    }
  }

  if (inSingle || inDouble) {
    return "Unterminated quoted string in YAML value"
  }
  if (stack.length > 0) {
    return `Unclosed '${stack[stack.length - 1]!}' in YAML flow collection`
  }
  return undefined
}

type SidecarYamlParseOutcome =
  | { readonly ok: true; readonly root: Record<string, unknown> }
  | { readonly ok: false; readonly code: string; readonly message: string }

function validateYamlLinesStructure(lines: ReadonlyArray<string>): SidecarYamlParseOutcome | undefined {
  let idx = 0
  let inBlockScalar = false
  let blockOwnerIndent = 0

  while (idx < lines.length) {
    const rawLine = lines[idx]!
    const trimmed = rawLine.trim()
    if (trimmed.length === 0 || trimmed.startsWith("#")) {
      idx += 1
      continue
    }

    if (inBlockScalar) {
      const ind = lineIndent(rawLine)
      if (ind > blockOwnerIndent) {
        idx += 1
        continue
      }
      inBlockScalar = false
    }

    if (/^ *\t/.test(rawLine)) {
      return {
        ok: false,
        code: "SIDECAR_MALFORMED_YAML",
        message: `Invalid tab indentation at line ${idx + 1} in sidecar YAML.`
      }
    }

    const lineErr = checkBalancedQuotesAndFlow(trimmed)
    if (lineErr) {
      return {
        ok: false,
        code: "SIDECAR_MALFORMED_YAML",
        message: `${lineErr} (line ${idx + 1}).`
      }
    }

    if (trimmed.startsWith("- ") || trimmed === "-") {
      const afterDash = trimmed === "-" ? "" : trimmed.slice(2).trim()
      if (afterDash.length > 0) {
        const colonIdx = findKeyValueColon(afterDash)
        if (colonIdx > 0 && !afterDash.startsWith("{") && !afterDash.startsWith("[")) {
          const valPart = afterDash.slice(colonIdx + 1).trim()
          if (valPart === "|" || valPart === "|-" || valPart === ">" || valPart === ">-") {
            inBlockScalar = true
            blockOwnerIndent = lineIndent(rawLine) + 2
          }
        }
      }
      idx += 1
      continue
    }

    const colonIdx = findKeyValueColon(trimmed)
    if (colonIdx <= 0) {
      return {
        ok: false,
        code: "SIDECAR_MALFORMED_YAML",
        message: `Malformed YAML mapping entry at line ${idx + 1}: '${trimmed.slice(0, 60)}'.`
      }
    }

    const rawVal = trimmed.slice(colonIdx + 1).trim()
    if (rawVal === "|" || rawVal === "|-" || rawVal === ">" || rawVal === ">-") {
      inBlockScalar = true
      blockOwnerIndent = lineIndent(rawLine)
    }

    idx += 1
  }

  return undefined
}

function parseSidecarYamlDocument(rawYaml: string): SidecarYamlParseOutcome {
  const clean = (rawYaml.charCodeAt(0) === 0xfeff ? rawYaml.slice(1) : rawYaml).replace(
    /\r\n/g,
    "\n"
  )
  const rawLines = clean.split("\n")

  let startIdx = 0
  while (startIdx < rawLines.length) {
    const t = rawLines[startIdx]!.trim()
    if (t.length === 0 || t.startsWith("#")) {
      startIdx += 1
      continue
    }
    break
  }

  if (startIdx < rawLines.length && /^---(?:\s+#.*|\s*)$/.test(rawLines[startIdx]!.trim())) {
    startIdx += 1
  }

  let endIdx = rawLines.length
  while (endIdx > startIdx) {
    const t = rawLines[endIdx - 1]!.trim()
    if (t.length === 0 || t.startsWith("#")) {
      endIdx -= 1
      continue
    }
    if (/^\.\.\.(?:\s+#.*|\s*)$/.test(t)) {
      endIdx -= 1
    }
    break
  }

  const lines = rawLines.slice(startIdx, endIdx)
  let firstContentIdx = -1
  for (let i = 0; i < lines.length; i += 1) {
    const t = lines[i]!.trim()
    if (t.length === 0 || t.startsWith("#")) continue
    firstContentIdx = i
    break
  }

  if (firstContentIdx === -1) {
    return {
      ok: false,
      code: "SIDECAR_INVALID_ROOT",
      message: "Sidecar YAML document is empty; expected a top-level mapping object."
    }
  }

  const firstRaw = lines[firstContentIdx]!
  if (/^ *\t/.test(firstRaw)) {
    return {
      ok: false,
      code: "SIDECAR_MALFORMED_YAML",
      message: `Invalid tab indentation at line ${firstContentIdx + 1} in sidecar YAML.`
    }
  }

  const firstTrimmed = firstRaw.trim()
  const wholeTrimmed = lines
    .map((l) => stripInlineComment(l))
    .join("\n")
    .trim()

  // Flow collection at document root (`{ ... }` or `[ ... ]`)
  if (firstTrimmed.startsWith("[")) {
    const flowErr = checkBalancedQuotesAndFlow(wholeTrimmed)
    if (flowErr) {
      return { ok: false, code: "SIDECAR_MALFORMED_YAML", message: flowErr }
    }
    return {
      ok: false,
      code: "SIDECAR_INVALID_ROOT",
      message: "Sidecar YAML root must be a mapping object, not an array."
    }
  }

  if (firstTrimmed.startsWith("{")) {
    const flowErr = checkBalancedQuotesAndFlow(wholeTrimmed)
    if (flowErr || !wholeTrimmed.endsWith("}")) {
      return {
        ok: false,
        code: "SIDECAR_MALFORMED_YAML",
        message: flowErr ?? "Malformed top-level flow mapping in sidecar YAML."
      }
    }
    try {
      const parsedJson = JSON.parse(wholeTrimmed) as unknown
      if (typeof parsedJson === "object" && parsedJson !== null && !Array.isArray(parsedJson)) {
        return { ok: true, root: parsedJson as Record<string, unknown> }
      }
      return {
        ok: false,
        code: "SIDECAR_INVALID_ROOT",
        message: "Sidecar YAML root must be a mapping object."
      }
    } catch {
      const inner = wholeTrimmed.slice(1, -1).trim()
      if (inner.length === 0) return { ok: true, root: {} }
      const obj: Record<string, unknown> = {}
      for (const pair of splitTopLevelYaml(inner, ",")) {
        if (pair.length === 0) continue
        const colonIdx = findKeyValueColon(pair)
        if (colonIdx <= 0) {
          return {
            ok: false,
            code: "SIDECAR_MALFORMED_YAML",
            message: `Invalid flow mapping entry '${pair.slice(0, 40)}' in sidecar YAML.`
          }
        }
        const key = String(parseYamlScalar(pair.slice(0, colonIdx))).trim()
        const val = parseYamlScalar(pair.slice(colonIdx + 1))
        if (key.length === 0) {
          return {
            ok: false,
            code: "SIDECAR_MALFORMED_YAML",
            message: "Empty key in flow mapping in sidecar YAML."
          }
        }
        obj[key] = val
      }
      return { ok: true, root: obj }
    }
  }

  if (firstTrimmed.startsWith("- ") || firstTrimmed === "-") {
    return {
      ok: false,
      code: "SIDECAR_INVALID_ROOT",
      message: "Sidecar YAML root must be a mapping object, not a sequence."
    }
  }

  // Single-line scalar root vs malformed mapping
  const firstColon = findKeyValueColon(firstTrimmed)
  if (firstColon <= 0) {
    const scalarErr = checkBalancedQuotesAndFlow(firstTrimmed)
    if (scalarErr || firstTrimmed.startsWith(":") || firstTrimmed.includes(":")) {
      return {
        ok: false,
        code: "SIDECAR_MALFORMED_YAML",
        message: scalarErr ?? `Malformed YAML syntax at '${firstTrimmed.slice(0, 60)}'.`
      }
    }
    const nonEmptyCount = lines.filter((l) => {
      const t = l.trim()
      return t.length > 0 && !t.startsWith("#")
    }).length
    if (nonEmptyCount === 1) {
      return {
        ok: false,
        code: "SIDECAR_INVALID_ROOT",
        message: "Sidecar YAML root must be a mapping object, got a scalar value."
      }
    }
  }

  const structError = validateYamlLinesStructure(lines)
  if (structError) return structError

  const rootIndent = lineIndent(firstRaw)
  const mapped = parseYamlMapping(lines, firstContentIdx, rootIndent)
  return { ok: true, root: mapped.value }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function validateRelativeSidecarIconPath(
  rawValue: unknown,
  fieldLabel: string,
  skillDir: string,
  diagBase: { readonly skillPath?: string | undefined; readonly sidecarPath: string },
  warnings: Array<SkillDiagnostic>
): string | undefined {
  if (typeof rawValue !== "string") {
    warnings.push({
      code: "SIDECAR_INVALID_ICON_PATH",
      message: `${fieldLabel} must be a non-empty relative path string.`,
      ...diagBase
    })
    return undefined
  }
  const trimmed = rawValue.trim()
  if (trimmed.length === 0 || trimmed.includes("\0")) {
    warnings.push({
      code: "SIDECAR_INVALID_ICON_PATH",
      message: `${fieldLabel} must be a non-empty relative path.`,
      ...diagBase
    })
    return undefined
  }

  const posixNormalized = trimmed.replace(/\\/g, "/")
  if (
    path.isAbsolute(trimmed) ||
    path.posix.isAbsolute(posixNormalized) ||
    /^[a-zA-Z]:/.test(posixNormalized) ||
    /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(posixNormalized)
  ) {
    warnings.push({
      code: "SIDECAR_INVALID_ICON_PATH",
      message: `${fieldLabel} ('${trimmed}') must be a relative path inside the skill directory.`,
      ...diagBase
    })
    return undefined
  }

  const segments = posixNormalized.split("/")
  if (segments.some((seg) => seg === "..")) {
    warnings.push({
      code: "SIDECAR_INVALID_ICON_PATH",
      message: `${fieldLabel} ('${trimmed}') must not contain '..' path traversal segments.`,
      ...diagBase
    })
    return undefined
  }

  const resolvedSkillDir = path.resolve(skillDir)
  const resolvedCandidate = path.resolve(resolvedSkillDir, trimmed)
  const relLexical = path.relative(resolvedSkillDir, resolvedCandidate)
  if (relLexical.length === 0 || relLexical.startsWith("..") || path.isAbsolute(relLexical)) {
    warnings.push({
      code: "SIDECAR_INVALID_ICON_PATH",
      message: `${fieldLabel} ('${trimmed}') resolves outside the skill directory.`,
      ...diagBase
    })
    return undefined
  }

  let realSkillDir: string
  try {
    realSkillDir = fs.realpathSync(resolvedSkillDir)
  } catch {
    return trimmed
  }

  // Verify the target (if present, including broken/escaping symlinks) and its nearest
  // existing ancestor inside skillDir stay strictly inside realpathSync(skillDir).
  let probe = resolvedCandidate
  while (true) {
    try {
      fs.lstatSync(probe)
      const realProbe = fs.realpathSync(probe)
      if (probe === resolvedSkillDir) break
      const relReal = path.relative(realSkillDir, realProbe)
      if (relReal.length === 0 || relReal.startsWith("..") || path.isAbsolute(relReal)) {
        warnings.push({
          code: "SIDECAR_INVALID_ICON_PATH",
          message: `${fieldLabel} ('${trimmed}') escapes skill directory via symlink.`,
          ...diagBase
        })
        return undefined
      }
      break
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code
      if (code === "ENOENT") {
        // Note: if lstatSync succeeded and realpathSync threw ENOENT, it's a broken symlink!
        let isBrokenSymlink = false
        try {
          isBrokenSymlink = fs.lstatSync(probe).isSymbolicLink()
        } catch {
          isBrokenSymlink = false
        }
        if (isBrokenSymlink) {
          warnings.push({
            code: "SIDECAR_INVALID_ICON_PATH",
            message: `${fieldLabel} ('${trimmed}') points to a broken or escaping symlink.`,
            ...diagBase
          })
          return undefined
        }
        const parent = path.dirname(probe)
        if (parent === probe || parent === resolvedSkillDir) break
        probe = parent
        continue
      }
      warnings.push({
        code: "SIDECAR_INVALID_ICON_PATH",
        message: `${fieldLabel} ('${trimmed}') could not be verified inside skill directory.`,
        ...diagBase
      })
      return undefined
    }
  }

  return trimmed
}

function readOptionalSidecarString(
  obj: Record<string, unknown>,
  snakeKey: string,
  camelKey: string,
  fieldPath: string,
  diagBase: { readonly skillPath?: string | undefined; readonly sidecarPath: string },
  warnings: Array<SkillDiagnostic>
): string | undefined {
  const raw = obj[snakeKey] !== undefined ? obj[snakeKey] : obj[camelKey]
  if (raw === undefined || raw === null) return undefined
  if (typeof raw !== "string") {
    warnings.push({
      code: "SIDECAR_INVALID_FIELD",
      message: `Field '${fieldPath}' must be a string.`,
      ...diagBase
    })
    return undefined
  }
  const trimmed = raw.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

export interface ParseSkillSidecarResult {
  readonly sidecar?: SkillSidecarMetadata | undefined
  readonly sidecarPath?: string | undefined
  readonly warnings: ReadonlyArray<SkillDiagnostic>
}

function locateSidecarCandidate(skillDir: string): string | undefined {
  const openaiYaml = path.join(skillDir, "agents", "openai.yaml")
  try {
    fs.lstatSync(openaiYaml)
    return openaiYaml
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code
    if (code !== "ENOENT" && code !== "ENOTDIR") {
      return openaiYaml
    }
  }

  const openagentsYaml = path.join(skillDir, "agents", "openagents.yaml")
  try {
    fs.lstatSync(openagentsYaml)
    return openagentsYaml
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code
    if (code !== "ENOENT" && code !== "ENOTDIR") {
      return openagentsYaml
    }
  }

  return undefined
}

/**
 * Parse `<skillDir>/agents/openai.yaml` (or `<skillDir>/agents/openagents.yaml` when
 * `openai.yaml` is absent). Never throws and never blocks loading `SKILL.md`.
 */
export function parseSkillSidecar(
  skillDir: string,
  options: { readonly skillPath?: string | undefined } = {}
): ParseSkillSidecarResult {
  const sidecarPath = locateSidecarCandidate(skillDir)
  if (!sidecarPath) {
    return { warnings: [] }
  }

  const warnings: Array<SkillDiagnostic> = []
  const diagBase = {
    ...(options.skillPath !== undefined ? { skillPath: options.skillPath } : {}),
    sidecarPath
  }

  let rawYaml: string
  try {
    const stat = fs.statSync(sidecarPath)
    if (!stat.isFile()) {
      warnings.push({
        code: "SIDECAR_UNREADABLE",
        message: `Sidecar path '${sidecarPath}' is not a regular file.`,
        ...diagBase
      })
      return { sidecarPath, warnings }
    }
    if (stat.size > MAX_SIDECAR_BYTES) {
      warnings.push({
        code: "SIDECAR_UNREADABLE",
        message: `Sidecar file '${sidecarPath}' exceeds ${MAX_SIDECAR_BYTES} byte safety cap.`,
        ...diagBase
      })
      return { sidecarPath, warnings }
    }
    rawYaml = fs.readFileSync(sidecarPath, "utf8")
  } catch (err) {
    warnings.push({
      code: "SIDECAR_UNREADABLE",
      message: `Failed to read sidecar '${sidecarPath}': ${err instanceof Error ? err.message : String(err)}`,
      ...diagBase
    })
    return { sidecarPath, warnings }
  }

  const parsedDoc = parseSidecarYamlDocument(rawYaml)
  if (!parsedDoc.ok) {
    warnings.push({
      code: parsedDoc.code,
      message: parsedDoc.message,
      ...diagBase
    })
    return { sidecarPath, warnings }
  }

  const root = parsedDoc.root
  for (const key of Object.keys(root)) {
    if (!KNOWN_TOP_LEVEL_KEYS.has(key)) {
      warnings.push({
        code: "SIDECAR_UNKNOWN_FIELD",
        message: `Unknown top-level field '${key}' in sidecar metadata.`,
        ...diagBase
      })
    }
  }

  // 1. `interface`
  let interfaceMeta: SkillInterfaceMetadata | undefined
  if (root["interface"] !== undefined && root["interface"] !== null) {
    if (!isPlainObject(root["interface"])) {
      warnings.push({
        code: "SIDECAR_INVALID_FIELD",
        message: "Field 'interface' must be an object.",
        ...diagBase
      })
    } else {
      const rawIface = root["interface"]
      for (const key of Object.keys(rawIface)) {
        if (!KNOWN_INTERFACE_KEYS.has(key)) {
          warnings.push({
            code: "SIDECAR_UNKNOWN_FIELD",
            message: `Unknown field 'interface.${key}' in sidecar metadata.`,
            ...diagBase
          })
        }
      }

      const displayName = readOptionalSidecarString(
        rawIface,
        "display_name",
        "displayName",
        "interface.display_name",
        diagBase,
        warnings
      )
      const shortDescription = readOptionalSidecarString(
        rawIface,
        "short_description",
        "shortDescription",
        "interface.short_description",
        diagBase,
        warnings
      )
      const defaultPrompt = readOptionalSidecarString(
        rawIface,
        "default_prompt",
        "defaultPrompt",
        "interface.default_prompt",
        diagBase,
        warnings
      )

      const rawBrandColor =
        rawIface["brand_color"] !== undefined ? rawIface["brand_color"] : rawIface["brandColor"]
      let brandColor: string | undefined
      if (rawBrandColor !== undefined && rawBrandColor !== null) {
        if (typeof rawBrandColor === "string" && HEX_COLOR_RE.test(rawBrandColor.trim())) {
          brandColor = rawBrandColor.trim()
        } else {
          warnings.push({
            code: "SIDECAR_INVALID_BRAND_COLOR",
            message: `Invalid 'interface.brand_color' ('${String(rawBrandColor)}'); expected '#RRGGBB'.`,
            ...diagBase
          })
        }
      }

      const rawIconSmall =
        rawIface["icon_small"] !== undefined ? rawIface["icon_small"] : rawIface["iconSmall"]
      const iconSmall =
        rawIconSmall !== undefined && rawIconSmall !== null
          ? validateRelativeSidecarIconPath(
              rawIconSmall,
              "interface.icon_small",
              skillDir,
              diagBase,
              warnings
            )
          : undefined

      const rawIconLarge =
        rawIface["icon_large"] !== undefined ? rawIface["icon_large"] : rawIface["iconLarge"]
      const iconLarge =
        rawIconLarge !== undefined && rawIconLarge !== null
          ? validateRelativeSidecarIconPath(
              rawIconLarge,
              "interface.icon_large",
              skillDir,
              diagBase,
              warnings
            )
          : undefined

      if (
        displayName !== undefined ||
        shortDescription !== undefined ||
        iconSmall !== undefined ||
        iconLarge !== undefined ||
        brandColor !== undefined ||
        defaultPrompt !== undefined
      ) {
        interfaceMeta = {
          ...(displayName !== undefined ? { displayName } : {}),
          ...(shortDescription !== undefined ? { shortDescription } : {}),
          ...(iconSmall !== undefined ? { iconSmall } : {}),
          ...(iconLarge !== undefined ? { iconLarge } : {}),
          ...(brandColor !== undefined ? { brandColor } : {}),
          ...(defaultPrompt !== undefined ? { defaultPrompt } : {})
        }
      }
    }
  }

  // 2. `policy`
  let policyMeta: SkillPolicyMetadata | undefined
  if (root["policy"] !== undefined && root["policy"] !== null) {
    if (!isPlainObject(root["policy"])) {
      warnings.push({
        code: "SIDECAR_INVALID_FIELD",
        message: "Field 'policy' must be an object.",
        ...diagBase
      })
    } else {
      const rawPolicy = root["policy"]
      for (const key of Object.keys(rawPolicy)) {
        if (!KNOWN_POLICY_KEYS.has(key)) {
          warnings.push({
            code: "SIDECAR_UNKNOWN_FIELD",
            message: `Unknown field 'policy.${key}' in sidecar metadata.`,
            ...diagBase
          })
        }
      }

      const rawAllow =
        rawPolicy["allow_implicit_invocation"] !== undefined
          ? rawPolicy["allow_implicit_invocation"]
          : rawPolicy["allowImplicitInvocation"]
      let allowImplicitInvocation: boolean | undefined
      if (rawAllow !== undefined && rawAllow !== null) {
        if (typeof rawAllow === "boolean") {
          allowImplicitInvocation = rawAllow
        } else if (typeof rawAllow === "string" && (rawAllow === "true" || rawAllow === "false")) {
          allowImplicitInvocation = rawAllow === "true"
        } else {
          warnings.push({
            code: "SIDECAR_INVALID_FIELD",
            message: "Field 'policy.allow_implicit_invocation' must be a boolean.",
            ...diagBase
          })
        }
      }

      const rawProducts = rawPolicy["products"]
      let products: ReadonlyArray<string> | undefined
      if (rawProducts !== undefined && rawProducts !== null) {
        if (!Array.isArray(rawProducts)) {
          warnings.push({
            code: "SIDECAR_INVALID_FIELD",
            message: "Field 'policy.products' must be an array of strings.",
            ...diagBase
          })
        } else {
          const validProducts: Array<string> = []
          for (const item of rawProducts) {
            if (typeof item === "string" && item.trim().length > 0) {
              validProducts.push(item.trim())
            } else {
              warnings.push({
                code: "SIDECAR_INVALID_FIELD",
                message: "Entries in 'policy.products' must be non-empty strings.",
                ...diagBase
              })
            }
          }
          products = validProducts
        }
      }

      if (allowImplicitInvocation !== undefined || products !== undefined) {
        policyMeta = {
          ...(allowImplicitInvocation !== undefined ? { allowImplicitInvocation } : {}),
          ...(products !== undefined ? { products } : {})
        }
      }
    }
  }

  // 3. `dependencies`
  let dependenciesMeta: SkillSidecarMetadata["dependencies"]
  if (root["dependencies"] !== undefined && root["dependencies"] !== null) {
    if (!isPlainObject(root["dependencies"])) {
      warnings.push({
        code: "SIDECAR_INVALID_FIELD",
        message: "Field 'dependencies' must be an object.",
        ...diagBase
      })
    } else {
      const rawDeps = root["dependencies"]
      for (const key of Object.keys(rawDeps)) {
        if (!KNOWN_DEPENDENCIES_KEYS.has(key)) {
          warnings.push({
            code: "SIDECAR_UNKNOWN_FIELD",
            message: `Unknown field 'dependencies.${key}' in sidecar metadata.`,
            ...diagBase
          })
        }
      }

      const rawTools = rawDeps["tools"]
      if (rawTools !== undefined && rawTools !== null) {
        if (!Array.isArray(rawTools)) {
          warnings.push({
            code: "SIDECAR_INVALID_FIELD",
            message: "Field 'dependencies.tools' must be an array.",
            ...diagBase
          })
        } else {
          const parsedTools: Array<SkillToolDependency> = []
          for (let i = 0; i < rawTools.length; i += 1) {
            const rawTool = rawTools[i]
            if (!isPlainObject(rawTool)) {
              warnings.push({
                code: "SIDECAR_INVALID_DEPENDENCY",
                message: `Entry 'dependencies.tools[${i}]' must be an object.`,
                ...diagBase
              })
              continue
            }
            for (const key of Object.keys(rawTool)) {
              if (!KNOWN_TOOL_DEPENDENCY_KEYS.has(key)) {
                warnings.push({
                  code: "SIDECAR_UNKNOWN_FIELD",
                  message: `Unknown field 'dependencies.tools[${i}].${key}' in sidecar metadata.`,
                  ...diagBase
                })
              }
            }

            const depType =
              typeof rawTool["type"] === "string" ? rawTool["type"].trim() : ""
            const depValue =
              typeof rawTool["value"] === "string" ? rawTool["value"].trim() : ""
            if (depType.length === 0 || depValue.length === 0) {
              warnings.push({
                code: "SIDECAR_INVALID_DEPENDENCY",
                message: `Entry 'dependencies.tools[${i}]' requires non-empty 'type' and 'value' strings.`,
                ...diagBase
              })
              continue
            }

            const description = readOptionalSidecarString(
              rawTool,
              "description",
              "description",
              `dependencies.tools[${i}].description`,
              diagBase,
              warnings
            )
            const transport = readOptionalSidecarString(
              rawTool,
              "transport",
              "transport",
              `dependencies.tools[${i}].transport`,
              diagBase,
              warnings
            )
            const command = readOptionalSidecarString(
              rawTool,
              "command",
              "command",
              `dependencies.tools[${i}].command`,
              diagBase,
              warnings
            )
            const url = readOptionalSidecarString(
              rawTool,
              "url",
              "url",
              `dependencies.tools[${i}].url`,
              diagBase,
              warnings
            )

            let oauthMeta: { readonly callbackPort?: number | undefined } | undefined
            if (rawTool["oauth"] !== undefined && rawTool["oauth"] !== null) {
              if (!isPlainObject(rawTool["oauth"])) {
                warnings.push({
                  code: "SIDECAR_INVALID_FIELD",
                  message: `Field 'dependencies.tools[${i}].oauth' must be an object.`,
                  ...diagBase
                })
              } else {
                const rawOauth = rawTool["oauth"]
                for (const key of Object.keys(rawOauth)) {
                  if (!KNOWN_OAUTH_KEYS.has(key)) {
                    warnings.push({
                      code: "SIDECAR_UNKNOWN_FIELD",
                      message: `Unknown field 'dependencies.tools[${i}].oauth.${key}' in sidecar metadata.`,
                      ...diagBase
                    })
                  }
                }
                const rawPort =
                  rawOauth["callback_port"] !== undefined
                    ? rawOauth["callback_port"]
                    : rawOauth["callbackPort"]
                if (rawPort !== undefined && rawPort !== null) {
                  if (
                    typeof rawPort === "number" &&
                    Number.isInteger(rawPort) &&
                    rawPort >= 1 &&
                    rawPort <= 65535
                  ) {
                    oauthMeta = { callbackPort: rawPort }
                  } else {
                    warnings.push({
                      code: "SIDECAR_INVALID_FIELD",
                      message: `Field 'dependencies.tools[${i}].oauth.callback_port' must be an integer in 1..65535.`,
                      ...diagBase
                    })
                  }
                }
              }
            }

            parsedTools.push({
              type: depType,
              value: depValue,
              ...(description !== undefined ? { description } : {}),
              ...(transport !== undefined ? { transport } : {}),
              ...(command !== undefined ? { command } : {}),
              ...(url !== undefined ? { url } : {}),
              ...(oauthMeta !== undefined ? { oauth: oauthMeta } : {})
            })
          }
          dependenciesMeta = { tools: parsedTools }
        }
      }
    }
  }

  const sidecar: SkillSidecarMetadata | undefined =
    interfaceMeta !== undefined || policyMeta !== undefined || dependenciesMeta !== undefined
      ? {
          ...(interfaceMeta !== undefined ? { interface: interfaceMeta } : {}),
          ...(policyMeta !== undefined ? { policy: policyMeta } : {}),
          ...(dependenciesMeta !== undefined ? { dependencies: dependenciesMeta } : {})
        }
      : undefined

  return {
    ...(sidecar !== undefined ? { sidecar } : {}),
    sidecarPath,
    warnings
  }
}

/**
 * Unify `SKILL.md` `disable-model-invocation` frontmatter with sidecar
 * `policy.allowImplicitInvocation`. Explicit `SKILL.md` frontmatter always wins;
 * when `SKILL.md` omits `disable-model-invocation` and `sidecar.policy.allowImplicitInvocation === false`,
 * returns `true`.
 */
export function resolveEffectiveDisableModelInvocation(
  frontmatterDisableModelInvocation: boolean | undefined,
  sidecar: SkillSidecarMetadata | undefined
): boolean | undefined {
  if (frontmatterDisableModelInvocation !== undefined) {
    return frontmatterDisableModelInvocation
  }
  if (sidecar?.policy?.allowImplicitInvocation === false) {
    return true
  }
  return undefined
}
