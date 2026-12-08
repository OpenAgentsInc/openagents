/**
 * Enforces the OpenAgents Design System boundary:
 *   1. All UI under `src/client/` must be built exclusively from `src/ui/` and
 *      the design-system semantic tokens in `src/styles/`.
 *   2. Raw unstyled HTML controls (`h.button`, `h.input`, `h.textarea`, `h.select`)
 *      are forbidden in `src/client/` (only allowed inside `src/ui/`).
 *   3. Non-design-system Tailwind palette classes (`zinc-`, `slate-`, `neutral-`,
 *      `stone-`, `amber-`, `emerald-`, `sky-`, `indigo-`, `violet-`, `rose-`,
 *      `teal-`, `cyan-`, `lime-`, `fuchsia-`) are forbidden in `src/client/`.
 *   4. Unauthorized or retired third-party product trademarks are forbidden across
 *      `src/` and HTML entrypoints (`index.html`, `desktop.html`, `mobile.html`).
 *      Legitimate BYO provider labels/identifiers (e.g. `OpenAI`, `ChatGPT`)
 *      are explicitly permitted for multi-provider account connection flows (#27).
 */
import fs from "node:fs/promises"
import path from "node:path"
import { pathToFileURL } from "node:url"

export const FORBIDDEN_PALETTES = new RegExp(
  "\\b(?:bg|text|border|ring|outline|fill|stroke|from|via|to|divide|placeholder|decoration|accent|caret|shadow)-(?:zinc|slate|neutral|stone|amber|emerald|sky|indigo|violet|rose|teal|cyan|lime|fuchsia)-\\d+",
  "g"
)

export const FORBIDDEN_CONTROLS = /\bh\.(button|input|textarea|select)\b/g

/**
 * Unauthorized or retired product trademarks blocked across `src/` and HTML shells.
 * Legitimate BYO provider names (`OpenAI`, `ChatGPT`) are allowed for provider sign-in (#27).
 */
export const FORBIDDEN_BRANDS = /\b(?:Apps[\s-]?SDK|Zeron|t3code|T3[\s-]+Code)\b/gi

const walk = async (dir) => {
  const entries = await fs.readdir(dir, { withFileTypes: true })
  const files = []
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      files.push(...(await walk(full)))
    } else if (entry.isFile()) {
      files.push(full)
    }
  }
  return files
}

const fileExists = async (filePath) => {
  try {
    await fs.access(filePath)
    return true
  } catch {
    return false
  }
}

export const auditClientFile = (rel, content) => {
  const violations = []
  const lines = content.split("\n")
  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx]
    const lineNo = idx + 1

    FORBIDDEN_PALETTES.lastIndex = 0
    for (const match of line.matchAll(FORBIDDEN_PALETTES)) {
      violations.push(
        `${rel}:${lineNo}: non-design-system Tailwind palette class "${match[0]}" (use semantic tokens from src/styles/ instead)`
      )
    }

    FORBIDDEN_CONTROLS.lastIndex = 0
    for (const match of line.matchAll(FORBIDDEN_CONTROLS)) {
      violations.push(
        `${rel}:${lineNo}: raw HTML control "${match[0]}" outside src/ui/ (use src/ui/ Button, Input, Textarea, Select, Checkbox, Switch, etc.)`
      )
    }
  }
  return violations
}

export const auditBrandFile = (rel, content) => {
  const violations = []
  const lines = content.split("\n")
  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx]
    FORBIDDEN_BRANDS.lastIndex = 0
    for (const match of line.matchAll(FORBIDDEN_BRANDS)) {
      violations.push(
        `${rel}:${idx + 1}: forbidden third-party branding reference "${match[0]}"`
      )
    }
  }
  return violations
}

const FORBIDDEN_LEGACY_BARE = /\b(?:oa-bare-(?!git-escape-)[a-z0-9-]+|__oaBare[A-Za-z0-9_]*)\b|data-testid="bare-[a-z0-9-]+"/g

/**
 * Darklit UI guard: block wide-pane `Row` / `SettingsRow` calls that push
 * static `rawValue(...)` readouts to the far right edge across the screen.
 * Compact label-left / value-right layouts belong inside tight containers
 * (<= ~480px); wide rows should pair label + value together via `InlinePair`.
 */
const FORBIDDEN_STATIC_ROW_CONTROL =
  /\b(?:advancedRow|SettingsRow|Row)\s*\([^;]*\brawValue\s*\(|\bcontrol:\s*rawValue\s*\(/g

export const auditRowStaticInfoControl = (rel, content) => {
  const violations = []
  const lines = content.split("\n")
  for (let idx = 0; idx < lines.length; idx++) {
    FORBIDDEN_STATIC_ROW_CONTROL.lastIndex = 0
    for (const match of lines[idx].matchAll(FORBIDDEN_STATIC_ROW_CONTROL)) {
      violations.push(
        `${rel}:${idx + 1}: wide-pane label-left / static-info-right row "${match[0]}" (keep label and value close together via InlinePair or a compact <=480px column; never strand info across a wide pane)`
      )
    }
  }
  return violations
}

export const auditLegacyAppNaming = (rel, content) => {
  const violations = []
  const lines = content.split("\n")
  for (let idx = 0; idx < lines.length; idx++) {
    FORBIDDEN_LEGACY_BARE.lastIndex = 0
    for (const match of lines[idx].matchAll(FORBIDDEN_LEGACY_BARE)) {
      violations.push(
        `${rel}:${idx + 1}: forbidden legacy bare identifier "${match[0]}" (use oa-app-* / app-* / __oaApp* instead, #14333)`
      )
    }
  }
  return violations
}

export const runUiCheck = async (rootDir = process.cwd()) => {
  const clientDir = path.join(rootDir, "src", "client")
  const srcDir = path.join(rootDir, "src")
  const violations = []

  const clientFiles = (await walk(clientDir)).filter((f) => f.endsWith(".ts"))
  for (const file of clientFiles) {
    const rel = path.relative(rootDir, file)
    const content = await fs.readFile(file, "utf8")
    violations.push(...auditClientFile(rel, content))
    violations.push(...auditLegacyAppNaming(rel, content))
    violations.push(...auditRowStaticInfoControl(rel, content))
  }

  // Enforce zero raw HTML controls inside @openagentsinc/ui non-primitive layers (#14280).
  const uiPkgSrcDir = path.resolve(rootDir, "..", "..", "packages", "ui", "src")
  for (const sub of ["ai", "desktop-kit", "voice", "workbench"]) {
    const subDir = path.join(uiPkgSrcDir, sub)
    if (!(await fileExists(subDir))) continue
    const uiFiles = (await walk(subDir)).filter((f) => f.endsWith(".ts"))
    for (const file of uiFiles) {
      const rel = path.relative(rootDir, file)
      const content = await fs.readFile(file, "utf8")
      const lines = content.split("\n")
      for (let idx = 0; idx < lines.length; idx++) {
        FORBIDDEN_CONTROLS.lastIndex = 0
        for (const match of lines[idx].matchAll(FORBIDDEN_CONTROLS)) {
          violations.push(
            `${rel}:${idx + 1}: raw HTML control "${match[0]}" outside packages/ui/src/primitives/ (use primitives/ controls instead)`
          )
        }
      }
    }
  }

  const htmlEntrypoints = ["index.html", "app.html", "mobile.html"].map((name) =>
    path.join(rootDir, name)
  )
  const presentHtml = []
  for (const htmlFile of htmlEntrypoints) {
    if (await fileExists(htmlFile)) {
      presentHtml.push(htmlFile)
    }
  }

  const desktopSrcDir = path.resolve(rootDir, "..", "desktop", "src")
  const desktopFiles = (await fileExists(desktopSrcDir))
    ? (await walk(desktopSrcDir)).filter((f) => f.endsWith(".ts") || f.endsWith(".css"))
    : []

  const brandFiles = [
    ...(await walk(srcDir)).filter((f) => f.endsWith(".ts") || f.endsWith(".css")),
    ...desktopFiles,
    ...presentHtml
  ]
  for (const file of brandFiles) {
    const rel = path.relative(rootDir, file)
    const content = await fs.readFile(file, "utf8")
    violations.push(...auditBrandFile(rel, content))
  }

  return {
    ok: violations.length === 0,
    clientFileCount: clientFiles.length,
    brandFileCount: brandFiles.length,
    violations
  }
}

const isDirectCli =
  typeof process.argv[1] === "string" &&
  process.argv[1].length > 0 &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href

if (isDirectCli) {
  const result = await runUiCheck(process.cwd())
  if (!result.ok) {
    console.error("UI design system check failed:\n")
    for (const v of result.violations) {
      console.error(`  - ${v}`)
    }
    console.error(`\nFound ${result.violations.length} violation(s).`)
    process.exit(1)
  }

  console.log(
    `check:ui passed (${result.clientFileCount} client files audited, 0 raw controls, 0 forbidden palettes, 0 branding leaks)`
  )
}
