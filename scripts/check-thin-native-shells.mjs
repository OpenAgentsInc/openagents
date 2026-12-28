#!/usr/bin/env node
/**
 * Thin Native OS Shell Monotonic LOC Ratchet & Anti-Regression Guard (#15148 / TD-0 #15149).
 *
 * Enforces OpenAgents' Cross-Platform Coalesce & Coax-First Stack Law (`f14f24521d`):
 *   - Measures non-generated LOC across all 4 native OS shells:
 *       1. desktop_macos  (`apps/psionic-desktop/macos/Sources/*.swift`)
 *       2. desktop_linux  (`apps/psionic-desktop/linux/src/*.{c,cpp,h,hpp}`)
 *       3. mobile_ios     (`apps/psionic-mobile/ios/Sources/*.swift`)
 *       4. mobile_android (`apps/psionic-mobile/android/app/src/main/**\/*.kt`)
 *   - `--check`   Fails closed if any OS shell exceeds its recorded monotonic ceiling in
 *                 `docs/audits/native-shell-loc-baseline.json`, OR if net-new native additions
 *                 introduce forbidden business logic (hardcoded plugin catalogs, slash-command
 *                 lists, or budget-band threshold math outside Coax/Effect).
 *   - `--ratchet` Updates `docs/audits/native-shell-loc-baseline.json` strictly downward when
 *                 native LOC decreases (refuses to raise ceilings).
 *
 * Usage:
 *   node scripts/check-thin-native-shells.mjs [--check] [--json] [--baseline <path>] [--diff-base <ref>]
 *   node scripts/check-thin-native-shells.mjs --ratchet [--json] [--baseline <path>]
 */
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url))
export const REPO_ROOT = path.resolve(SCRIPT_DIR, "..")
export const DEFAULT_BASELINE_PATH = path.join(REPO_ROOT, "docs", "audits", "native-shell-loc-baseline.json")

export const NATIVE_SHELL_SPECS = Object.freeze([
  {
    id: "desktop_macos",
    label: "Psionic Desktop (macOS Swift)",
    relDir: "apps/psionic-desktop/macos/Sources",
    extensions: [".swift"],
    recursive: true,
    targetCeilingLoc: 2500
  },
  {
    id: "desktop_linux",
    label: "Psionic Desktop (Linux C/C++)",
    relDir: "apps/psionic-desktop/linux/src",
    extensions: [".c", ".cpp", ".h", ".hpp"],
    recursive: true,
    targetCeilingLoc: 2000
  },
  {
    id: "mobile_ios",
    label: "Psionic Mobile (iOS Swift)",
    relDir: "apps/psionic-mobile/ios/Sources",
    extensions: [".swift"],
    recursive: true,
    targetCeilingLoc: 3000
  },
  {
    id: "mobile_android",
    label: "Psionic Mobile (Android Kotlin)",
    relDir: "apps/psionic-mobile/android/app/src/main",
    extensions: [".kt"],
    recursive: true,
    targetCeilingLoc: 3000
  }
])

const IGNORED_DIR_NAMES = new Set(["Generated", "generated", "build", "Build", ".build", "node_modules", "dist"])

export const FORBIDDEN_NATIVE_PATTERNS = Object.freeze([
  {
    id: "hardcoded-plugin-catalog",
    label: "Hardcoded plugin catalog/registry in native shell",
    regex:
      /\b(?:PluginCatalogEntry|defaultPluginCatalog|builtinPlugins|PureGpuPluginRegistry|struct\s+\w*PluginRegistry\w*|class\s+\w*PluginRegistry\w*|enum\s+\w*PluginCatalog\w*)\b/,
    remediation: "Serve plugin manifests/catalogs from the Effect daemon (`/api/plugins`) and render via Coax `ui3d`."
  },
  {
    id: "hardcoded-slash-commands",
    label: "Hardcoded slash-command list/dispatcher in native shell",
    regex:
      /\b(?:PureGpuSlashCommands|SlashCommandSpec|builtinSlashCommands|defaultSlashCommands|struct\s+\w*SlashCommand\w*|class\s+\w*SlashCommand\w*)\b|case\s+"\/(?:plugins|help|clear|compact|model|profile|budget|status|mcp|permissions|worktree)"/,
    remediation: "Expose slash commands via daemon `GET /api/commands` and dispatch server-side or via Coax `ui3d`."
  },
  {
    id: "budget-band-threshold-math",
    label: "Budget-band threshold math outside Coax/Effect",
    regex:
      /\b(?:computeBudgetBand|budgetBandFor|BUDGET_BAND_|BUDGET_WARN_THRESHOLD|BUDGET_ALERT_THRESHOLD|budgetWarnRatio|budgetAlertRatio|escalationCostThreshold|struct\s+RunBudgetLedger|class\s+RunBudgetLedger)\b/,
    remediation: "Compute budget bands and escalation thresholds strictly in Effect (`RunBudgetLedger`) or Coax `#authority`."
  },
  {
    id: "forbidden-webkit-or-electron",
    label: "Forbidden WebKit/JavaScriptCore/Electron import in native desktop shell",
    shells: ["desktop_macos", "desktop_linux"],
    regex: /\b(?:import\s+WebKit|import\s+JavaScriptCore|WKWebView|WebKitGTK|webkit2gtk)\b/,
    remediation: "Desktop must remain Pure-GPU Coalesce Tier-3 with zero WebKit/JSC/Electron linkage."
  }
])

/**
 * Counts lines matching `wc -l` semantics (counts every newline; if file is non-empty and
 * lacks a trailing newline, counts the trailing partial line too so nothing escapes counting).
 */
export function countLines(text) {
  if (!text || text.length === 0) return 0
  let count = 0
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) count++
  }
  if (text.charCodeAt(text.length - 1) !== 10) count++
  return count
}

export function isGeneratedSourceHeader(text) {
  const head = text.slice(0, 512)
  return (
    /Generated by coax/i.test(head) ||
    /DO NOT EDIT\s*[—:-]?\s*auto-?generated/i.test(head) ||
    /@generated\b/.test(head)
  )
}

function walkFiles(absDir, extensions, recursive, out) {
  if (!fs.existsSync(absDir)) return
  const entries = fs.readdirSync(absDir, { withFileTypes: true })
  entries.sort((a, b) => a.name.localeCompare(b.name))
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (recursive && !IGNORED_DIR_NAMES.has(entry.name)) {
        walkFiles(path.join(absDir, entry.name), extensions, recursive, out)
      }
      continue
    }
    if (!entry.isFile()) continue
    const ext = path.extname(entry.name).toLowerCase()
    if (!extensions.includes(ext)) continue
    out.push(path.join(absDir, entry.name))
  }
}

export function measureShellLoc(repoRoot, spec) {
  const absDir = path.join(repoRoot, spec.relDir)
  const absFiles = []
  walkFiles(absDir, spec.extensions, spec.recursive, absFiles)

  const files = {}
  let totalLoc = 0
  for (const absFile of absFiles) {
    const content = fs.readFileSync(absFile, "utf8")
    if (isGeneratedSourceHeader(content)) continue
    const relFile = path.relative(repoRoot, absFile).split(path.sep).join("/")
    const loc = countLines(content)
    files[relFile] = loc
    totalLoc += loc
  }

  return {
    id: spec.id,
    label: spec.label,
    relDir: spec.relDir,
    extensions: [...spec.extensions],
    targetCeilingLoc: spec.targetCeilingLoc,
    measuredLoc: totalLoc,
    fileCount: Object.keys(files).length,
    files
  }
}

export function measureAllShells(repoRoot, specs = NATIVE_SHELL_SPECS) {
  const measured = {}
  for (const spec of specs) {
    measured[spec.id] = measureShellLoc(repoRoot, spec)
  }
  return measured
}

export function matchShellForRelPath(relPath, specs = NATIVE_SHELL_SPECS) {
  const norm = relPath.split(path.sep).join("/")
  for (const spec of specs) {
    const prefix = spec.relDir.endsWith("/") ? spec.relDir : `${spec.relDir}/`
    if (!norm.startsWith(prefix)) continue
    const parts = norm.slice(prefix.length).split("/")
    if (parts.some((p) => IGNORED_DIR_NAMES.has(p))) continue
    const ext = path.extname(norm).toLowerCase()
    if (spec.extensions.includes(ext)) return spec
  }
  return null
}

function isCommentLine(line) {
  const trimmed = line.trim()
  return trimmed.startsWith("//") || trimmed.startsWith("/*") || trimmed.startsWith("*") || trimmed === ""
}

export function scanForbiddenPatternsInAddedLines(relPath, shellId, addedLines, patterns = FORBIDDEN_NATIVE_PATTERNS) {
  const violations = []
  for (const item of addedLines) {
    const lineText = typeof item === "string" ? item : item.text
    const lineNo = typeof item === "string" ? null : item.line
    if (isCommentLine(lineText)) continue
    for (const rule of patterns) {
      if (rule.shells && !rule.shells.includes(shellId)) continue
      if (rule.regex.test(lineText)) {
        violations.push({
          ruleId: rule.id,
          label: rule.label,
          file: relPath,
          line: lineNo,
          shellId,
          snippet: lineText.trim().slice(0, 140),
          remediation: rule.remediation
        })
      }
    }
  }
  return violations
}

/**
 * Parses unified diff output (`git diff -U0`) and extracts added lines per file path.
 */
export function parseUnifiedDiffAddedLines(diffText) {
  const byFile = new Map()
  let currentFile = null
  let currentLineNo = 0

  for (const rawLine of diffText.split("\n")) {
    if (rawLine.startsWith("+++ b/")) {
      currentFile = rawLine.slice("+++ b/".length).trim()
      if (!byFile.has(currentFile)) byFile.set(currentFile, [])
      continue
    }
    if (rawLine.startsWith("+++ /dev/null")) {
      currentFile = null
      continue
    }
    if (rawLine.startsWith("@@ ")) {
      const m = /\+(\d+)(?:,\d+)?\s+@@/.exec(rawLine)
      currentLineNo = m ? Number.parseInt(m[1], 10) : 0
      continue
    }
    if (!currentFile) continue
    if (rawLine.startsWith("+") && !rawLine.startsWith("+++")) {
      byFile.get(currentFile).push({ line: currentLineNo, text: rawLine.slice(1) })
      currentLineNo++
    }
  }

  return byFile
}

export function collectGitNativeShellViolations(repoRoot, options = {}) {
  const diffBase = options.diffBase || "HEAD"
  const specs = options.specs || NATIVE_SHELL_SPECS
  const patterns = options.patterns || FORBIDDEN_NATIVE_PATTERNS
  const shellDirs = specs.map((s) => s.relDir).filter((d) => fs.existsSync(path.join(repoRoot, d)))
  if (shellDirs.length === 0) return []

  const violations = []

  try {
    const diffOut = execFileSync(
      "git",
      ["diff", "--no-color", "-U0", diffBase, "--", ...shellDirs],
      { cwd: repoRoot, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }
    )
    const addedByFile = parseUnifiedDiffAddedLines(diffOut)
    for (const [relPath, addedLines] of addedByFile.entries()) {
      const spec = matchShellForRelPath(relPath, specs)
      if (!spec) continue
      violations.push(...scanForbiddenPatternsInAddedLines(relPath, spec.id, addedLines, patterns))
    }

    const untrackedOut = execFileSync(
      "git",
      ["ls-files", "--others", "--exclude-standard", "--", ...shellDirs],
      { cwd: repoRoot, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }
    )
    for (const relPath of untrackedOut.split("\n").map((s) => s.trim()).filter(Boolean)) {
      const spec = matchShellForRelPath(relPath, specs)
      if (!spec) continue
      const absPath = path.join(repoRoot, relPath)
      if (!fs.existsSync(absPath)) continue
      const content = fs.readFileSync(absPath, "utf8")
      if (isGeneratedSourceHeader(content)) continue
      const addedLines = content.split("\n").map((text, idx) => ({ line: idx + 1, text }))
      violations.push(...scanForbiddenPatternsInAddedLines(relPath, spec.id, addedLines, patterns))
    }
  } catch {
    // Non-git temp dir or no HEAD yet — skip git diff scan cleanly.
  }

  return violations
}

export function evaluateThinShells(measured, baseline, patternViolations = []) {
  const failures = []
  const shells = {}

  for (const [id, m] of Object.entries(measured)) {
    const baseEntry = baseline?.shells?.[id]
    if (!baseEntry || typeof baseEntry.maxAllowedLoc !== "number") {
      failures.push(`[${id}] Missing baseline entry in native-shell-loc-baseline.json`)
      shells[id] = {
        ...m,
        baselineLoc: null,
        maxAllowedLoc: null,
        deltaLoc: null,
        ok: false
      }
      continue
    }

    const deltaLoc = m.measuredLoc - baseEntry.maxAllowedLoc
    const ok = m.measuredLoc <= baseEntry.maxAllowedLoc
    if (!ok) {
      failures.push(
        `[${id}] Native shell LOC grew by +${deltaLoc} (${m.measuredLoc} > baseline ceiling ${baseEntry.maxAllowedLoc}; target <= ${m.targetCeilingLoc}). Move new logic to Coax (runtime/local/ui/ui3d/) or Effect daemon.`
      )
    }
    shells[id] = {
      ...m,
      baselineLoc: baseEntry.baselineLoc,
      maxAllowedLoc: baseEntry.maxAllowedLoc,
      deltaLoc,
      ok
    }
  }

  for (const v of patternViolations) {
    const loc = v.line != null ? `${v.file}:${v.line}` : v.file
    failures.push(`[${v.shellId}] Forbidden net-new pattern (${v.ruleId}) at ${loc}: ${v.label} — ${v.remediation}`)
  }

  return {
    schema: "native-shell-loc-report/1",
    ok: failures.length === 0,
    shells,
    patternViolations,
    failures
  }
}

export function computeRatchetBaseline(measured, existingBaseline = null, nowIso = new Date().toISOString()) {
  const failures = []
  const nextShells = {}

  for (const [id, m] of Object.entries(measured)) {
    const prev = existingBaseline?.shells?.[id]
    if (prev && typeof prev.maxAllowedLoc === "number" && m.measuredLoc > prev.maxAllowedLoc) {
      failures.push(
        `[${id}] Refusing to ratchet upward: measured ${m.measuredLoc} > existing ceiling ${prev.maxAllowedLoc}`
      )
      continue
    }
    const nextCeiling =
      prev && typeof prev.maxAllowedLoc === "number"
        ? Math.min(prev.maxAllowedLoc, m.measuredLoc)
        : m.measuredLoc

    nextShells[id] = {
      label: m.label,
      relDir: m.relDir,
      extensions: m.extensions,
      baselineLoc: nextCeiling,
      maxAllowedLoc: nextCeiling,
      targetCeilingLoc: m.targetCeilingLoc,
      fileCount: m.fileCount,
      files: m.files
    }
  }

  return {
    ok: failures.length === 0,
    failures,
    baseline: {
      schema: "native-shell-loc-baseline/1",
      epic: "#15148",
      updatedAt: nowIso,
      shells: nextShells
    }
  }
}

export function formatReport(report) {
  const lines = []
  lines.push("Thin Native OS Shell LOC Ratchet (#15148)")
  lines.push("--------------------------------------------------------------------------------")
  for (const s of Object.values(report.shells)) {
    const status = s.ok ? "PASS" : "FAIL"
    const deltaStr =
      s.deltaLoc == null ? "n/a" : s.deltaLoc > 0 ? `+${s.deltaLoc}` : `${s.deltaLoc}`
    lines.push(
      `  [${status}] ${s.id.padEnd(15)} ${String(s.measuredLoc).padStart(6)} LOC  (ceiling ${String(s.maxAllowedLoc ?? "n/a").padStart(6)}, delta ${deltaStr.padStart(6)}, target <= ${s.targetCeilingLoc}, ${s.fileCount} files)`
    )
  }
  lines.push("--------------------------------------------------------------------------------")
  if (report.patternViolations.length > 0) {
    lines.push(`Forbidden net-new native patterns detected (${report.patternViolations.length}):`)
    for (const v of report.patternViolations) {
      lines.push(`  - ${v.file}${v.line != null ? `:${v.line}` : ""} [${v.ruleId}]: ${v.snippet}`)
    }
  }
  if (report.ok) {
    lines.push("RESULT: PASS (all native shells <= monotonic ceiling, 0 forbidden net-new patterns)")
  } else {
    lines.push(`RESULT: FAIL (${report.failures.length} violation${report.failures.length === 1 ? "" : "s"})`)
    for (const f of report.failures) {
      lines.push(`  * ${f}`)
    }
  }
  return lines.join("\n")
}

function parseArgs(argv) {
  const opts = {
    mode: "check",
    json: false,
    baselinePath: DEFAULT_BASELINE_PATH,
    repoRoot: REPO_ROOT,
    diffBase: "HEAD"
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === "--check") opts.mode = "check"
    else if (a === "--ratchet") opts.mode = "ratchet"
    else if (a === "--json") opts.json = true
    else if (a === "--baseline" && argv[i + 1]) opts.baselinePath = path.resolve(argv[++i])
    else if (a === "--root" && argv[i + 1]) opts.repoRoot = path.resolve(argv[++i])
    else if (a === "--diff-base" && argv[i + 1]) opts.diffBase = argv[++i]
    else if (a === "-h" || a === "--help") {
      console.log(
        "Usage: node scripts/check-thin-native-shells.mjs [--check|--ratchet] [--json] [--baseline <path>] [--root <path>] [--diff-base <ref>]"
      )
      process.exit(0)
    } else {
      throw new Error(`Unknown argument: ${a}`)
    }
  }
  return opts
}

function main() {
  const opts = parseArgs(process.argv.slice(2))
  const measured = measureAllShells(opts.repoRoot)
  const existingBaseline = fs.existsSync(opts.baselinePath)
    ? JSON.parse(fs.readFileSync(opts.baselinePath, "utf8"))
    : null

  if (opts.mode === "ratchet") {
    const res = computeRatchetBaseline(measured, existingBaseline)
    if (!res.ok) {
      if (opts.json) console.log(JSON.stringify(res, null, 2))
      else {
        for (const f of res.failures) console.error(`ERROR: ${f}`)
      }
      process.exit(1)
    }
    fs.mkdirSync(path.dirname(opts.baselinePath), { recursive: true })
    fs.writeFileSync(opts.baselinePath, `${JSON.stringify(res.baseline, null, 2)}\n`, "utf8")
    if (opts.json) {
      console.log(JSON.stringify({ ok: true, baselinePath: opts.baselinePath, baseline: res.baseline }, null, 2))
    } else {
      console.log(`Ratcheted native-shell LOC baseline -> ${path.relative(opts.repoRoot, opts.baselinePath)}`)
      for (const [id, entry] of Object.entries(res.baseline.shells)) {
        const prev = existingBaseline?.shells?.[id]?.maxAllowedLoc
        const delta = typeof prev === "number" ? entry.maxAllowedLoc - prev : 0
        console.log(
          `  ${id.padEnd(15)} ${String(entry.maxAllowedLoc).padStart(6)} LOC (${delta <= 0 ? delta : `+${delta}`}, target <= ${entry.targetCeilingLoc}, ${entry.fileCount} files)`
        )
      }
    }
    process.exit(0)
  }

  if (!existingBaseline) {
    console.error(`ERROR: Missing baseline file at ${opts.baselinePath}. Run with --ratchet to initialize.`)
    process.exit(1)
  }

  const patternViolations = collectGitNativeShellViolations(opts.repoRoot, { diffBase: opts.diffBase })
  const report = evaluateThinShells(measured, existingBaseline, patternViolations)
  if (opts.json) {
    console.log(JSON.stringify(report, null, 2))
  } else {
    console.log(formatReport(report))
  }
  process.exit(report.ok ? 0 : 1)
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main()
}
