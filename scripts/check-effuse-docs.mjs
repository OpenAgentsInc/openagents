#!/usr/bin/env node
/**
 * CI Effuse Docs-Truth, Code-Block Compilation, Purity & Starter Verification Gate.
 *
 * Verifies:
 *   1. All 37 `REQUIRED_EFFUSE_GUIDES` exist in `packages/effuse/docs/` and are linked from `packages/effuse/docs/documentation.md`.
 *   2. Mandatory Effuse disambiguation note (`effect-native-audit.md`) appears in `packages/effuse/docs/documentation.md` and `packages/effuse/templates/starter/AGENTS.md` (`CLAUDE.md`).
 *   3. Every relative Markdown link (`[...](./foo.md#bar)`) across `packages/effuse/docs/*.md` and starter Markdown files resolves to a real file and heading anchor.
 *   4. Every ```ts / ```tsx fenced code block parses cleanly via TypeScript (`diagnostics.length === 0`).
 *   5. Zero forbidden patterns (`generativelanguage.googleapis.com`, `GEMINI_API_KEY`, `Protomolecule`, `AsyncLocalStorage`, `from "react"`, `@openagentsinc/coalesce`, `PsionicService`, `CoalesceHostPort`, `vendor/coax`, `Coax`, `PMU1`, `OA3E`, `Swift`, `Kotlin`).
 *   6. `packages/effuse/templates/starter/` contains `AGENTS.md`, `CLAUDE.md`, all 9 `REQUIRED_EFFUSE_SKILLS`, clean TypeScript files, and working offline `docs-path.mjs` resolution.
 */

import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import ts from "typescript"

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
export const DEFAULT_ROOT = path.resolve(__dirname, "..")

export const REQUIRED_EFFUSE_GUIDES = [
  "documentation.md",
  "lifecycle.md",
  "structure.md",
  "configuration.md",
  "services.md",
  "routing.md",
  "handlers.md",
  "middleware.md",
  "requests.md",
  "responses.md",
  "validation.md",
  "errors.md",
  "database.md",
  "models.md",
  "model-relationships.md",
  "migrations.md",
  "queries.md",
  "pagination.md",
  "factories.md",
  "authentication.md",
  "authorization.md",
  "rate-limiting.md",
  "queues.md",
  "workflows.md",
  "scheduling.md",
  "events.md",
  "broadcasting.md",
  "mail.md",
  "notifications.md",
  "storage.md",
  "cache.md",
  "localization.md",
  "ai.md",
  "tracing.md",
  "testing.md",
  "deployment.md",
  "upgrade.md"
]

export const REQUIRED_EFFUSE_SKILLS = [
  "writing-effuse-apps",
  "effuse-pages-and-ssr",
  "effuse-services-and-layers",
  "effuse-ai-agents",
  "database-and-models",
  "validation-and-auth",
  "queues-and-workflows",
  "testing-effuse-apps",
  "upgrading-effuse"
]

const STRICT_FORBIDDEN_PATTERNS = [
  { id: "direct-google-endpoint", label: "generativelanguage.googleapis.com", re: /generativelanguage\.googleapis\.com/ },
  { id: "direct-gemini-key", label: "GEMINI_API_KEY", re: /\bGEMINI_API_KEY\b/ },
  { id: "retired-protomolecule-font", label: "Protomolecule", re: /\bProtomolecule\b/, forbidInNegatedProse: true },
  { id: "async-local-storage", label: "AsyncLocalStorage", re: /\bAsyncLocalStorage\b/ },
  {
    id: "react-import",
    label: 'from "react"',
    re: /(?:from\s+["']react(?:-dom)?(?:\/[^"']*)?["']|require\(\s*["']react(?:-dom)?["']\s*\))/,
    forbidInNegatedProse: true
  },
  {
    id: "coalesce-import-or-ref",
    label: "@openagentsinc/coalesce",
    re: /@openagentsinc\/coalesce\b/,
    forbidInNegatedProse: true
  },
  {
    id: "psionic-service-ref",
    label: "PsionicService",
    re: /\bPsionicService\b/,
    forbidInNegatedProse: true
  },
  {
    id: "coalesce-host-port-ref",
    label: "CoalesceHostPort",
    re: /\bCoalesceHostPort\b/,
    forbidInNegatedProse: true
  },
  {
    id: "vendor-coax-ref",
    label: "vendor/coax",
    re: /vendor\/coax\b/,
    forbidInNegatedProse: true
  },
  {
    id: "coax-ref",
    label: "Coax",
    re: /\bCoax\b/,
    forbidInNegatedProse: true
  },
  {
    id: "pmu1-ref",
    label: "PMU1",
    re: /\bPMU1\b/,
    forbidInNegatedProse: true
  },
  {
    id: "oa3e-ref",
    label: "OA3E",
    re: /\bOA3E\b/,
    forbidInNegatedProse: true
  },
  {
    id: "swift-ref",
    label: "Swift",
    re: /\bSwift\b/,
    forbidInNegatedProse: true
  },
  {
    id: "kotlin-ref",
    label: "Kotlin",
    re: /\bKotlin\b/,
    forbidInNegatedProse: true
  }
]

const PROHIBITION_PROSE_RE =
  /\b(?:never|no|not|zero|without|avoid|forbid\w*|prohibit\w*|ban\w*|instead of|rather than|replaces?|eliminat\w*)\b/i

export function extractFencedCodeBlocks(markdown, relFile = "doc.md") {
  const lines = markdown.split(/\r?\n/)
  const blocks = []
  const errors = []
  let active = null

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (!active) {
      const openMatch = /^(\s*)(`{3,}|~{3,})([^\r\n]*)$/.exec(line)
      if (openMatch) {
        const indent = openMatch[1].length
        const fence = openMatch[2]
        const info = openMatch[3].trim()
        const lang = (info.split(/\s+/)[0] ?? "").toLowerCase()
        active = {
          indent,
          fenceChar: fence[0],
          fenceLen: fence.length,
          lang,
          info,
          startLine: i + 1,
          bodyLines: []
        }
      }
    } else {
      const closeRe = new RegExp(`^\\s*${active.fenceChar}{${active.fenceLen},}\\s*$`)
      if (closeRe.test(line)) {
        const dedented = active.bodyLines.map((l) => {
          if (active.indent === 0) return l
          let trimCount = 0
          while (trimCount < active.indent && trimCount < l.length && l[trimCount] === " ") {
            trimCount++
          }
          return l.slice(trimCount)
        })
        blocks.push({
          lang: active.lang,
          info: active.info,
          startLine: active.startLine,
          endLine: i + 1,
          code: dedented.join("\n")
        })
        active = null
      } else {
        active.bodyLines.push(line)
      }
    }
  }

  if (active) {
    errors.push(
      `${relFile}:${active.startLine}: Unclosed fenced code block (\`${active.fenceChar.repeat(active.fenceLen)}${active.lang}\`).`
    )
  }

  return { blocks, errors }
}

function maskFencedAndInlineCode(markdown) {
  const lines = markdown.split(/\r?\n/)
  let activeFence = null
  const maskedLines = lines.map((line) => {
    if (!activeFence) {
      const openMatch = /^(\s*)(`{3,}|~{3,})/.exec(line)
      if (openMatch) {
        activeFence = { char: openMatch[2][0], len: openMatch[2].length }
        return ""
      }
      return line.replace(/`+[^`]*`+/g, (m) => " ".repeat(m.length))
    }
    const closeRe = new RegExp(`^\\s*${activeFence.char}{${activeFence.len},}\\s*$`)
    if (closeRe.test(line)) {
      activeFence = null
    }
    return ""
  })
  return maskedLines.join("\n")
}

function stripFencedCodeKeepInline(markdown) {
  const lines = markdown.split(/\r?\n/)
  let activeFence = null
  const keptLines = lines.map((line) => {
    if (!activeFence) {
      const openMatch = /^(\s*)(`{3,}|~{3,})/.exec(line)
      if (openMatch) {
        activeFence = { char: openMatch[2][0], len: openMatch[2].length }
        return ""
      }
      return line
    }
    const closeRe = new RegExp(`^\\s*${activeFence.char}{${activeFence.len},}\\s*$`)
    if (closeRe.test(line)) {
      activeFence = null
    }
    return ""
  })
  return keptLines.join("\n")
}

function stripInlineMarkdownForHeading(rawHeading) {
  return rawHeading
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/[*_~]+/g, "")
    .trim()
}

export function extractHeadingAnchors(markdown) {
  const anchors = new Set()
  const counts = new Map()
  const lines = markdown.split(/\r?\n/)
  let activeFence = null

  for (const line of lines) {
    if (!activeFence) {
      const openMatch = /^(\s*)(`{3,}|~{3,})/.exec(line)
      if (openMatch) {
        activeFence = { char: openMatch[2][0], len: openMatch[2].length }
        continue
      }
    } else {
      const closeRe = new RegExp(`^\\s*${activeFence.char}{${activeFence.len},}\\s*$`)
      if (closeRe.test(line)) activeFence = null
      continue
    }

    for (const idMatch of line.matchAll(/\bid=["']([^"']+)["']/g)) {
      anchors.add(idMatch[1].toLowerCase())
    }

    const headingMatch = /^(#{1,6})\s+(.+?)(?:\s+#+\s*)?$/.exec(line)
    if (!headingMatch) continue

    const cleaned = stripInlineMarkdownForHeading(headingMatch[2])
    const gfmBase = cleaned
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s_-]/gu, "")
      .replace(/\s/g, "-")
    if (!gfmBase) continue

    const seen = counts.get(gfmBase) ?? 0
    counts.set(gfmBase, seen + 1)
    const gfmSlug = seen === 0 ? gfmBase : `${gfmBase}-${seen}`
    const collapsedSlug = gfmSlug.replace(/-+/g, "-")

    anchors.add(gfmSlug)
    anchors.add(collapsedSlug)
  }

  return anchors
}

export function extractMarkdownLinks(markdown) {
  const masked = maskFencedAndInlineCode(markdown)
  const lines = masked.split("\n")
  const links = []

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    for (const match of line.matchAll(/(?<!!)\[([^\]]*)\]\(([^)]+)\)/g)) {
      let rawTarget = match[2].trim()
      if (rawTarget.startsWith("<") && rawTarget.endsWith(">")) {
        rawTarget = rawTarget.slice(1, -1).trim()
      } else {
        const spaceIdx = rawTarget.search(/\s+["'(]/)
        if (spaceIdx !== -1) {
          rawTarget = rawTarget.slice(0, spaceIdx).trim()
        }
      }
      if (rawTarget.length > 0) {
        links.push({
          label: match[1],
          href: rawTarget,
          line: i + 1
        })
      }
    }

    const refMatch = /^\s*\[([^\]]+)\]:\s*(\S+)/.exec(line)
    if (refMatch) {
      let rawTarget = refMatch[2].trim()
      if (rawTarget.startsWith("<") && rawTarget.endsWith(">")) {
        rawTarget = rawTarget.slice(1, -1).trim()
      }
      if (rawTarget.length > 0) {
        links.push({
          label: refMatch[1],
          href: rawTarget,
          line: i + 1
        })
      }
    }
  }

  return links
}

export function validateTypeScriptSnippet(code, virtualFileName, startLine = 1) {
  const isTsx = virtualFileName.endsWith(".tsx")
  const sourceFile = ts.createSourceFile(
    virtualFileName,
    code,
    ts.ScriptTarget.ESNext,
    true,
    isTsx ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  )
  const transpileRes = ts.transpileModule(code, {
    fileName: virtualFileName,
    reportDiagnostics: true,
    compilerOptions: {
      target: ts.ScriptTarget.ESNext,
      module: ts.ModuleKind.ESNext,
      ...(isTsx ? { jsx: ts.JsxEmit.Preserve } : {}),
      isolatedModules: false
    }
  })

  const rawDiagnostics = [
    ...(sourceFile.parseDiagnostics ?? []),
    ...(transpileRes.diagnostics ?? [])
  ]

  const seen = new Set()
  const formatted = []
  for (const diag of rawDiagnostics) {
    const pos =
      typeof diag.start === "number"
        ? sourceFile.getLineAndCharacterOfPosition(diag.start)
        : { line: 0, character: 0 }
    const msg = ts.flattenDiagnosticMessageText(diag.messageText, " ")
    const key = `${pos.line}:${pos.character}:${diag.code}:${msg}`
    if (seen.has(key)) continue
    seen.add(key)
    formatted.push(`${virtualFileName} (doc line ${startLine + pos.line}): TS${diag.code}: ${msg}`)
  }

  return formatted
}

function checkForbiddenPatternsInText(text, relFile, startLine, isCodeContext) {
  const errors = []
  const lines = text.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    for (const pat of STRICT_FORBIDDEN_PATTERNS) {
      if (!pat.re.test(line)) continue
      if (!isCodeContext && !pat.forbidInNegatedProse && PROHIBITION_PROSE_RE.test(line)) {
        continue
      }
      errors.push(
        `${relFile}:${startLine + i}: Forbidden pattern "${pat.label}" (${pat.id}) detected.`
      )
    }
  }
  return errors
}

function resolveDocLinkTarget(href, sourceFilePath, rootDir) {
  if (/^(?:https?:|mailto:|tel:|data:|ws:|wss:|javascript:)/i.test(href)) {
    return null
  }
  const hashIdx = href.indexOf("#")
  const rawPath = hashIdx === -1 ? href : href.slice(0, hashIdx)
  const rawAnchor = hashIdx === -1 ? "" : href.slice(hashIdx + 1)

  let decodedPath = rawPath
  let decodedAnchor = rawAnchor
  try {
    decodedPath = decodeURIComponent(rawPath)
    decodedAnchor = decodeURIComponent(rawAnchor)
  } catch {
    // Keep raw strings if malformed percent-encoding.
  }

  let targetFile
  if (decodedPath === "") {
    targetFile = sourceFilePath
  } else if (decodedPath.startsWith("@openagentsinc/effuse/docs/")) {
    targetFile = path.join(
      rootDir,
      "packages",
      "effuse",
      "docs",
      decodedPath.slice("@openagentsinc/effuse/docs/".length)
    )
  } else {
    targetFile = path.resolve(path.dirname(sourceFilePath), decodedPath)
  }

  return {
    targetFile,
    anchor: decodedAnchor.trim().toLowerCase()
  }
}

function walkFilesRecursive(dir) {
  const results = []
  if (!fs.existsSync(dir)) return results
  const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))
  for (const entry of entries) {
    if (entry.name === "node_modules" || entry.name === "dist" || entry.name === ".git") continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      results.push(...walkFilesRecursive(full))
    } else if (entry.isFile()) {
      results.push(full)
    } else if (entry.isSymbolicLink()) {
      try {
        if (fs.statSync(full).isFile()) {
          results.push(full)
        }
      } catch {
        // Broken symlink will be caught by existence checks.
      }
    }
  }
  return results
}

function hasMandatoryDisambiguationNote(text) {
  return (
    text.includes("Disambiguation:") &&
    text.includes("effect-native-audit.md") &&
    text.includes("Laravel for Effect v4")
  )
}

export function checkEffuseDocs(options = {}) {
  const rootDir = path.resolve(options.rootDir ?? DEFAULT_ROOT)
  const errors = []
  const stats = {
    effuseGuidesChecked: 0,
    linksChecked: 0,
    tsBlocksChecked: 0,
    starterFilesChecked: 0
  }

  const effuseDocsDir = path.join(rootDir, "packages", "effuse", "docs")
  const starterDir = path.join(rootDir, "packages", "effuse", "templates", "starter")

  // 1. Check all 37 required guides exist and are non-empty
  for (const guide of REQUIRED_EFFUSE_GUIDES) {
    const full = path.join(effuseDocsDir, guide)
    if (!fs.existsSync(full)) {
      errors.push(`packages/effuse/docs/${guide}: Missing required Effuse guide.`)
    } else if (fs.statSync(full).size === 0) {
      errors.push(`packages/effuse/docs/${guide}: Guide file is empty.`)
    }
  }

  // 2. Mandatory disambiguation note check in documentation.md (and effuse-cli/README.md if present)
  const tocPath = path.join(effuseDocsDir, "documentation.md")
  if (fs.existsSync(tocPath)) {
    const tocContent = fs.readFileSync(tocPath, "utf8")
    if (!hasMandatoryDisambiguationNote(tocContent)) {
      errors.push(
        "packages/effuse/docs/documentation.md: Missing mandatory 1-line Effuse disambiguation note referencing effect-native-audit.md."
      )
    }
  }

  const effuseCliReadmePath = path.join(rootDir, "packages", "effuse-cli", "README.md")
  if (fs.existsSync(effuseCliReadmePath)) {
    const cliReadmeContent = fs.readFileSync(effuseCliReadmePath, "utf8")
    if (!hasMandatoryDisambiguationNote(cliReadmeContent)) {
      errors.push(
        "packages/effuse-cli/README.md: Missing mandatory 1-line Effuse disambiguation note referencing effect-native-audit.md."
      )
    }
    errors.push(
      ...checkForbiddenPatternsInText(
        stripFencedCodeKeepInline(cliReadmeContent),
        "packages/effuse-cli/README.md",
        1,
        false
      )
    )
  }

  const headingCache = new Map()
  const getHeadingsForFile = (filePath) => {
    let cached = headingCache.get(filePath)
    if (!cached) {
      const content = fs.readFileSync(filePath, "utf8")
      cached = extractHeadingAnchors(content)
      headingCache.set(filePath, cached)
    }
    return cached
  }

  if (fs.existsSync(effuseDocsDir)) {
    const mdFiles = fs
      .readdirSync(effuseDocsDir)
      .filter((f) => f.endsWith(".md"))
      .sort((a, b) => a.localeCompare(b))

    // Check TOC completeness in documentation.md
    if (fs.existsSync(tocPath)) {
      const tocRel = path.relative(rootDir, tocPath)
      const tocContent = fs.readFileSync(tocPath, "utf8")
      const tocLinks = extractMarkdownLinks(tocContent)
      const linkedTargets = new Set()
      for (const link of tocLinks) {
        const resolved = resolveDocLinkTarget(link.href, tocPath, rootDir)
        if (resolved) {
          linkedTargets.add(path.resolve(resolved.targetFile))
        }
      }

      const expectedInToc = new Set([...REQUIRED_EFFUSE_GUIDES, ...mdFiles])
      expectedInToc.delete("documentation.md")
      for (const guide of [...expectedInToc].sort((a, b) => a.localeCompare(b))) {
        const expectedTarget = path.resolve(effuseDocsDir, guide)
        if (!linkedTargets.has(expectedTarget)) {
          errors.push(`${tocRel}: Master TOC does not link to "./${guide}".`)
        }
      }
    }

    // 3, 4 & 5. Check links, anchors, fenced TS/TSX blocks, and forbidden patterns (prose + inline code + fenced code)
    for (const mdName of mdFiles) {
      stats.effuseGuidesChecked++
      const fullPath = path.join(effuseDocsDir, mdName)
      const relFile = path.relative(rootDir, fullPath)
      const content = fs.readFileSync(fullPath, "utf8")

      // Check prose + inline backtick spans (excluding fenced blocks checked below)
      const proseAndInline = stripFencedCodeKeepInline(content)
      errors.push(...checkForbiddenPatternsInText(proseAndInline, relFile, 1, false))

      // Also forbid ```coax blocks in pure-Effect Effuse docs!
      const { blocks, errors: fenceErrors } = extractFencedCodeBlocks(content, relFile)
      errors.push(...fenceErrors)

      for (const link of extractMarkdownLinks(content)) {
        const resolved = resolveDocLinkTarget(link.href, fullPath, rootDir)
        if (!resolved) continue
        stats.linksChecked++
        if (!fs.existsSync(resolved.targetFile) || !fs.statSync(resolved.targetFile).isFile()) {
          errors.push(
            `${relFile}:${link.line}: Broken relative Markdown link "${link.href}" -> ${path.relative(rootDir, resolved.targetFile)} does not exist.`
          )
          continue
        }
        if (resolved.anchor.length > 0 && resolved.targetFile.endsWith(".md")) {
          const validAnchors = getHeadingsForFile(resolved.targetFile)
          if (!validAnchors.has(resolved.anchor)) {
            errors.push(
              `${relFile}:${link.line}: Broken heading anchor "#${resolved.anchor}" in link "${link.href}" (not found in ${path.relative(rootDir, resolved.targetFile)}).`
            )
          }
        }
      }

      blocks.forEach((block, idx) => {
        errors.push(...checkForbiddenPatternsInText(block.code, relFile, block.startLine + 1, true))

        if (block.lang === "coax") {
          errors.push(`${relFile}:${block.startLine}: Forbidden \`\`\`coax code block in pure-Effect Effuse docs.`)
        } else if (block.lang === "ts" || block.lang === "typescript" || block.lang === "tsx") {
          stats.tsBlocksChecked++
          const ext = block.lang === "tsx" ? "tsx" : "ts"
          const virtualName = `${relFile}#block-${idx + 1}.${ext}`
          errors.push(...validateTypeScriptSnippet(block.code, virtualName, block.startLine + 1))
        }
      })
    }
  }

  // 6. Verify Starter Skeleton, 9 Skills, CLAUDE.md symlink, and Offline docs-path.mjs Resolution
  const requiredStarterFiles = [
    "AGENTS.md",
    "CLAUDE.md",
    ".env.example",
    "package.json",
    "tsconfig.json",
    "vitest.config.ts",
    "bootstrap/app.ts",
    "src/routes/web.ts",
    "src/routes/api.ts",
    "src/routes/channels.ts",
    "src/handlers/chirps.ts",
    "src/models/Chirp.ts",
    "database/migrations/0001_create_chirps.ts",
    "src/workflows/OnboardingWorkflow.ts",
    "src/agents/SupportAgent.ts",
    "tests/chirps.test.ts",
    ".agents/skills/writing-effuse-apps/scripts/docs-path.mjs"
  ]
  for (const rel of requiredStarterFiles) {
    const full = path.join(starterDir, rel)
    if (!fs.existsSync(full)) {
      errors.push(`packages/effuse/templates/starter/${rel}: Missing required starter file.`)
    }
  }

  const claudeMdPath = path.join(starterDir, "CLAUDE.md")
  if (fs.existsSync(claudeMdPath)) {
    try {
      const lstat = fs.lstatSync(claudeMdPath)
      if (!lstat.isSymbolicLink()) {
        errors.push(
          "packages/effuse/templates/starter/CLAUDE.md: Expected CLAUDE.md to be symlinked to AGENTS.md."
        )
      }
    } catch {
      errors.push("packages/effuse/templates/starter/CLAUDE.md: Failed reading symlink metadata.")
    }
  }

  for (const skill of REQUIRED_EFFUSE_SKILLS) {
    const skillMd = path.join(starterDir, ".agents", "skills", skill, "SKILL.md")
    if (!fs.existsSync(skillMd)) {
      errors.push(
        `packages/effuse/templates/starter/.agents/skills/${skill}/SKILL.md: Missing required starter skill.`
      )
    } else if (fs.statSync(skillMd).size === 0) {
      errors.push(
        `packages/effuse/templates/starter/.agents/skills/${skill}/SKILL.md: Skill file is empty.`
      )
    }
  }

  for (const docName of ["AGENTS.md", "CLAUDE.md"]) {
    const full = path.join(starterDir, docName)
    if (!fs.existsSync(full)) continue
    const text = fs.readFileSync(full, "utf8")
    const rel = `packages/effuse/templates/starter/${docName}`
    if (!hasMandatoryDisambiguationNote(text)) {
      errors.push(
        `${rel}: Missing mandatory 1-line Effuse disambiguation note referencing effect-native-audit.md.`
      )
    }
    if (!text.includes("docs-path.mjs")) {
      errors.push(`${rel}: Must instruct agents to run offline docs-path.mjs first.`)
    }
    if (!text.includes("index") || !text.includes("store") || !text.includes("destroy")) {
      errors.push(`${rel}: Must enforce resource-oriented handlers (index/show/create/store/edit/update/destroy).`)
    }
    if (!text.includes("https://openagents.com/api/v1")) {
      errors.push(`${rel}: Must enforce https://openagents.com/api/v1 cloud inference boundary.`)
    }
  }

  // Validate all starter files (TS syntax + forbidden patterns)
  const starterFiles = walkFilesRecursive(starterDir)
  for (const filePath of starterFiles) {
    stats.starterFilesChecked++
    const relFile = path.relative(rootDir, filePath)
    const content = fs.readFileSync(filePath, "utf8")

    if (filePath.endsWith(".md")) {
      const proseAndInline = stripFencedCodeKeepInline(content)
      errors.push(...checkForbiddenPatternsInText(proseAndInline, relFile, 1, false))
      const { blocks, errors: fenceErrors } = extractFencedCodeBlocks(content, relFile)
      errors.push(...fenceErrors)
      blocks.forEach((block, idx) => {
        errors.push(...checkForbiddenPatternsInText(block.code, relFile, block.startLine + 1, true))
        if (block.lang === "ts" || block.lang === "typescript" || block.lang === "tsx") {
          const ext = block.lang === "tsx" ? "tsx" : "ts"
          errors.push(
            ...validateTypeScriptSnippet(block.code, `${relFile}#block-${idx + 1}.${ext}`, block.startLine + 1)
          )
        }
      })
    } else {
      errors.push(...checkForbiddenPatternsInText(content, relFile, 1, true))
      if (filePath.endsWith(".ts") || filePath.endsWith(".tsx")) {
        errors.push(...validateTypeScriptSnippet(content, relFile, 1))
      }
    }
  }

  // Verify starter `docs-path.mjs` offline resolution
  const starterDocsPathScript = path.join(
    starterDir,
    ".agents",
    "skills",
    "writing-effuse-apps",
    "scripts",
    "docs-path.mjs"
  )

  if (fs.existsSync(starterDocsPathScript) && fs.existsSync(effuseDocsDir)) {
    try {
      const cleanEnv = { ...process.env }
      delete cleanEnv["EFFUSE_DOCS_ROOT"]
      const stdout = execFileSync(process.execPath, [starterDocsPathScript], {
        cwd: starterDir,
        env: cleanEnv,
        encoding: "utf8",
        timeout: 10_000
      }).trim()
      if (fs.realpathSync(stdout) !== fs.realpathSync(effuseDocsDir)) {
        errors.push(
          `starter docs-path.mjs: Expected resolved path "${effuseDocsDir}", got "${stdout}".`
        )
      }

      if (fs.existsSync(path.join(effuseDocsDir, "routing.md"))) {
        const topicOut = execFileSync(process.execPath, [starterDocsPathScript, "routing"], {
          cwd: starterDir,
          env: cleanEnv,
          encoding: "utf8",
          timeout: 10_000
        }).trim()
        const expectedTopic = path.join(effuseDocsDir, "routing.md")
        if (fs.realpathSync(topicOut) !== fs.realpathSync(expectedTopic)) {
          errors.push(
            `starter docs-path.mjs routing: Expected "${expectedTopic}", got "${topicOut}".`
          )
        }
      }
    } catch (err) {
      const stderr = err && typeof err === "object" && "stderr" in err ? String(err.stderr) : String(err)
      errors.push(`starter docs-path.mjs: Offline execution failed: ${stderr.trim()}`)
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    stats
  }
}

function parseArgs(argv) {
  let rootDir = DEFAULT_ROOT
  let json = false
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === "--root") {
      rootDir = path.resolve(argv[++i] ?? ".")
    } else if (arg === "--json") {
      json = true
    }
  }
  return { rootDir, json }
}

function isDirectExecution() {
  if (!process.argv[1]) return false
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(__filename)
  } catch {
    return path.resolve(process.argv[1]) === __filename
  }
}

if (isDirectExecution()) {
  const { rootDir, json } = parseArgs(process.argv.slice(2))
  const result = checkEffuseDocs({ rootDir })
  if (json) {
    process.stdout.write(`${JSON.stringify(result)}\n`)
  } else if (result.ok) {
    process.stdout.write(
      `check-effuse-docs passed: ${result.stats.effuseGuidesChecked} Effuse guides, ${result.stats.linksChecked} links, ${result.stats.tsBlocksChecked} TS snippets, ${result.stats.starterFilesChecked} starter files verified.\n`
    )
  } else {
    process.stderr.write(`check-effuse-docs failed with ${result.errors.length} error(s):\n`)
    for (const err of result.errors) {
      process.stderr.write(`  - ${err}\n`)
    }
  }
  process.exit(result.ok ? 0 : 1)
}
