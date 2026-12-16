/**
 * Layer 3 — Cache-safe Markdown Output Styles (`*.md`).
 *
 * Discovers output styles across precedence tiers:
 *   `built-in < plugin < user < project`
 *
 * PROMPT-CACHE INVARIANT:
 * Active `<output_style>` blocks are injected STRICTLY below
 * `PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY`, so switching styles never mutates
 * a single byte of the static cacheable prompt prefix.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  normalizeFrontmatterBoolean,
  normalizeFrontmatterString,
  parseYamlFrontmatter,
  safeRealpathSync
} from "../skills/discovery.ts"

export type OutputStyleSource = "built-in" | "plugin" | "user" | "project"

const OUTPUT_STYLE_SOURCE_RANK: Readonly<Record<OutputStyleSource, number>> = {
  "built-in": 0,
  plugin: 1,
  user: 2,
  project: 3
}

export interface OutputStyleDefinition {
  readonly name: string
  readonly description: string
  readonly instructions: string
  readonly keepCodingInstructions: boolean
  readonly source: OutputStyleSource
  readonly filePath?: string | undefined
  readonly pluginName?: string | undefined
}

export const BUILTIN_OUTPUT_STYLES: ReadonlyArray<OutputStyleDefinition> = [
  {
    name: "default",
    description: "Standard concise systems-minded engineering assistant style",
    instructions: "",
    keepCodingInstructions: true,
    source: "built-in"
  },
  {
    name: "concise",
    description: "Ultra-brief bullet-first answers with exact file paths, diffs, and commands",
    instructions: [
      "Respond in ultra-concise engineering bullets.",
      "- Lead with the direct answer, exact file paths/line numbers, and verification command results.",
      "- Omit preamble, filler, and restatements of the prompt.",
      "- Use compact code blocks only for concrete diffs or commands."
    ].join("\n"),
    keepCodingInstructions: true,
    source: "built-in"
  },
  {
    name: "explanatory",
    description: "Educational walkthrough highlighting architecture, invariants, and trade-offs",
    instructions: [
      "Provide clear, educational engineering explanations alongside every action.",
      "- Briefly explain the underlying architecture, invariants, and design trade-offs.",
      "- Annotate non-obvious code changes so the reader understands why each choice was made.",
      "- Keep explanations structured with crisp headings and exact file/symbol references."
    ].join("\n"),
    keepCodingInstructions: true,
    source: "built-in"
  }
]

const MAX_OUTPUT_STYLE_CHARS = 8_000

export function parseOutputStyleFile(
  filePath: string,
  meta: {
    readonly source: OutputStyleSource
    readonly pluginName?: string | undefined
  }
): OutputStyleDefinition | undefined {
  try {
    const raw = fs.readFileSync(filePath, "utf8")
    const { frontmatter, body } = parseYamlFrontmatter(raw)
    const fallbackName = path.basename(filePath, path.extname(filePath)).trim()
    const name = normalizeFrontmatterString(frontmatter["name"]) ?? fallbackName
    if (name.length === 0) return undefined

    const trimmedBody = body.trim()
    const instructions =
      trimmedBody.length > MAX_OUTPUT_STYLE_CHARS
        ? `${trimmedBody.slice(0, MAX_OUTPUT_STYLE_CHARS)}\n…[truncated output style]`
        : trimmedBody
    const firstLine =
      instructions
        .split(/\r?\n/)
        .map((l) => l.replace(/^#+\s*/, "").trim())
        .find((l) => l.length > 0) ?? `Output style '${name}'`
    const description =
      normalizeFrontmatterString(frontmatter["description"]) ?? firstLine.slice(0, 100)
    const keepCodingInstructions =
      normalizeFrontmatterBoolean(
        frontmatter["keep-coding-instructions"] ??
          frontmatter["keepCodingInstructions"] ??
          frontmatter["keep_coding_instructions"]
      ) ?? true

    return {
      name,
      description,
      instructions,
      keepCodingInstructions,
      source: meta.source,
      filePath,
      ...(meta.pluginName !== undefined ? { pluginName: meta.pluginName } : {})
    }
  } catch {
    return undefined
  }
}

function scanOutputStyleDir(
  dirPath: string,
  source: OutputStyleSource,
  pluginName?: string
): ReadonlyArray<OutputStyleDefinition> {
  let entries: Array<fs.Dirent>
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true })
  } catch {
    return []
  }
  entries.sort((a, b) => a.name.localeCompare(b.name))
  const found: Array<OutputStyleDefinition> = []
  const seenRealPaths = new Set<string>()
  for (const entry of entries) {
    if ((!entry.isFile() && !entry.isSymbolicLink()) || !entry.name.endsWith(".md")) continue
    const fullPath = path.join(dirPath, entry.name)
    const real = safeRealpathSync(fullPath)
    if (seenRealPaths.has(real)) continue
    seenRealPaths.add(real)
    const parsed = parseOutputStyleFile(fullPath, { source, pluginName })
    if (parsed) found.push(parsed)
  }
  return found
}

export interface DiscoverOutputStylesOptions {
  readonly homeDir?: string | undefined
  readonly trustedWorkspace?: boolean | undefined
  readonly pluginStyles?: ReadonlyArray<OutputStyleDefinition> | undefined
}

export function discoverOutputStyles(
  cwd: string,
  options: DiscoverOutputStylesOptions = {}
): ReadonlyArray<OutputStyleDefinition> {
  const byName = new Map<string, OutputStyleDefinition>()

  const upsert = (style: OutputStyleDefinition): void => {
    const key = style.name.trim().toLowerCase()
    if (key.length === 0) return
    const existing = byName.get(key)
    if (!existing || OUTPUT_STYLE_SOURCE_RANK[style.source] >= OUTPUT_STYLE_SOURCE_RANK[existing.source]) {
      byName.set(key, style)
    }
  }

  for (const builtin of BUILTIN_OUTPUT_STYLES) {
    upsert(builtin)
  }

  for (const pluginStyle of options.pluginStyles ?? []) {
    upsert({ ...pluginStyle, source: "plugin" })
  }

  const home = options.homeDir ?? os.homedir()
  if (home && home.trim().length > 0) {
    const userDir = path.join(path.resolve(home), ".openagents", "psionic-code", "output-styles")
    for (const s of scanOutputStyleDir(userDir, "user")) {
      upsert(s)
    }
  }

  if (options.trustedWorkspace !== false && cwd.trim().length > 0) {
    const projectDir = path.join(path.resolve(cwd), ".openagents", "output-styles")
    for (const s of scanOutputStyleDir(projectDir, "project")) {
      upsert(s)
    }
  }

  return [...byName.values()].sort((a, b) => {
    if (a.name.toLowerCase() === "default") return -1
    if (b.name.toLowerCase() === "default") return 1
    return a.name.localeCompare(b.name)
  })
}

export function findOutputStyle(
  styles: ReadonlyArray<OutputStyleDefinition>,
  name: string
): OutputStyleDefinition | undefined {
  const key = name.trim().toLowerCase()
  if (key.length === 0) return undefined
  return styles.find((s) => s.name.toLowerCase() === key)
}

/**
 * Format the dynamic `<output_style>` block to append strictly BELOW
 * `PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY`.
 */
export function formatOutputStyleBlock(style: OutputStyleDefinition | undefined): string {
  if (!style) return ""
  const trimmed = style.instructions.trim()
  if (trimmed.length === 0) return ""
  const modeNote = style.keepCodingInstructions
    ? ""
    : "\n[Note: prioritize these style directives over default prose formatting.]\n"
  return `<output_style name="${style.name}" keep_coding_instructions="${style.keepCodingInstructions}">${modeNote}\n${trimmed}\n</output_style>`
}

export function formatOutputStylesList(
  styles: ReadonlyArray<OutputStyleDefinition>,
  activeStyleName: string
): string {
  const activeKey = activeStyleName.trim().toLowerCase()
  const lines: Array<string> = [`Output styles (${styles.length} available, active: ${activeStyleName}):`]
  for (const style of styles) {
    const marker = style.name.toLowerCase() === activeKey ? "*" : " "
    const sourceTag = style.pluginName ? `plugin:${style.pluginName}` : style.source
    const keepTag = style.keepCodingInstructions ? "" : " · custom-format"
    lines.push(` ${marker} ${style.name.padEnd(14)} [${sourceTag}${keepTag}] — ${style.description}`)
  }
  lines.push("")
  lines.push("Switch with: /output-style <name>  ·  Reset: /output-style default")
  return lines.join("\n")
}
