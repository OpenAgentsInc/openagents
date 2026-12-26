#!/usr/bin/env node
/**
 * CI Docs-Truth, 2-Layer Cross-Link, Code-Block Compilation & Starter Verification Gate (`#15084`).
 *
 * Verifies:
 *   1. Exact 9 required Layer-2 guides exist in `packages/coalesce/docs/` (with zero duplicated pure-web guides)
 *      and all 5 guides exist in `packages/ui/docs/`.
 *   2. Mandatory 1-line Effuse disambiguation note referencing `docs/mobile/effect-native-audit.md`
 *      appears in `packages/coalesce/docs/documentation.md` and `packages/coalesce/templates/starter/AGENTS.md`.
 *   3. `packages/coalesce/docs/documentation.md` links to every guide in `packages/coalesce/docs/` AND
 *      cross-links into `../../effuse/docs/*.md` and `../../ui/docs/*.md`.
 *   4. Every relative Markdown link (`[...](./foo.md#bar)`) across `packages/coalesce/docs/*.md` and
 *      `packages/ui/docs/*.md` resolves to a real file and heading anchor.
 *   5. Every ```ts / ```tsx fenced code block parses cleanly via TypeScript (`diagnostics.length === 0`)
 *      and every ```coax block has balanced delimiters.
 *   6. Zero forbidden patterns (direct vendor endpoints/keys, retired fonts, `AsyncLocalStorage`, `from "react"`).
 *   7. `packages/coalesce/templates/starter/` contains `AGENTS.md`, `CLAUDE.md` symlink, `@openagentsinc/effuse` +
 *      `@openagentsinc/coalesce` + `@openagentsinc/ui` dependencies, `CoalesceApp.define`, all 9 `.agents/skills/*`,
 *      clean TypeScript files, and working offline `docs-path.mjs` resolution (`--effuse`, `--ui`, default).
 */

import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import ts from "typescript"

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
export const DEFAULT_ROOT = path.resolve(__dirname, "..")

export const REQUIRED_COALESCE_GUIDES = [
  "documentation.md",
  "architecture.md",
  "gpu-and-3d.md",
  "coax-authority.md",
  "psionic-ai.md",
  "native-bridge.md",
  "ota-pmu1.md",
  "testing-coalesce.md",
  "upgrade.md"
]

export const REQUIRED_UI_GUIDES = [
  "documentation.md",
  "themes.md",
  "components.md",
  "gpu-canvas.md",
  "pure-gpu-3d.md"
]

export const REQUIRED_STARTER_SKILLS = [
  "writing-coalesce-apps",
  "coalesce-ui-and-gpu",
  "coax-authority-and-shaders",
  "psionic-3tier-ml",
  "database-and-models",
  "validation-and-auth",
  "queues-and-workflows",
  "testing-coalesce-apps",
  "upgrading-coalesce"
]

const FORBIDDEN_HOST_LABEL = ["generativelanguage", "googleapis", "com"].join(".")
const FORBIDDEN_KEY_LABEL = ["GEMINI", "API", "KEY"].join("_")
const FORBIDDEN_FONT_LABEL = ["Proto", "molecule"].join("")

const STRICT_FORBIDDEN_PATTERNS = [
  {
    id: "direct-google-endpoint",
    label: FORBIDDEN_HOST_LABEL,
    re: new RegExp(FORBIDDEN_HOST_LABEL.replace(/\./g, "\\."))
  },
  {
    id: "direct-gemini-key",
    label: FORBIDDEN_KEY_LABEL,
    re: new RegExp(`\\b${FORBIDDEN_KEY_LABEL}\\b`)
  },
  {
    id: "retired-protomolecule-font",
    label: FORBIDDEN_FONT_LABEL,
    re: new RegExp(`\\b${FORBIDDEN_FONT_LABEL}\\b`),
    forbidInNegatedProse: true
  },
  {
    id: "async-local-storage",
    label: "AsyncLocalStorage",
    re: /\bAsyncLocalStorage\b/
  },
  {
    id: "react-import",
    label: 'from "react"',
    re: /(?:from\s+["']react(?:-dom)?(?:\/[^"']*)?["']|require\(\s*["']react(?:-dom)?["']\s*\))/,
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

export function validateCoaxSnippet(code, relFile, startLine = 1) {
  const errors = []
  if (code.trim().length === 0) {
    errors.push(`${relFile}:${startLine}: Empty \`\`\`coax code block.`)
    return errors
  }

  const pairs = new Map([
    ["{", "}"],
    ["(", ")"],
    ["[", "]"]
  ])
  const closingToOpening = new Map([
    ["}", "{"],
    [")", "("],
    ["]", "["]
  ])
  const stack = []

  let lineOffset = 0
  let i = 0
  while (i < code.length) {
    const ch = code[i]
    const next = code[i + 1]

    if (ch === "\n") {
      lineOffset++
      i++
      continue
    }
    if (ch === "/" && next === "/") {
      while (i < code.length && code[i] !== "\n") i++
      continue
    }
    if (ch === "/" && next === "*") {
      const commentStartLine = startLine + lineOffset
      i += 2
      let closed = false
      while (i < code.length) {
        if (code[i] === "\n") lineOffset++
        if (code[i] === "*" && code[i + 1] === "/") {
          i += 2
          closed = true
          break
        }
        i++
      }
      if (!closed) {
        errors.push(`${relFile}:${commentStartLine}: Unclosed /* block comment in \`\`\`coax snippet.`)
      }
      continue
    }
    if (ch === '"' || ch === "'") {
      const quote = ch
      i++
      while (i < code.length && code[i] !== quote) {
        if (code[i] === "\n") lineOffset++
        if (code[i] === "\\") {
          i += 2
          continue
        }
        i++
      }
      i++
      continue
    }

    if (pairs.has(ch)) {
      stack.push({ open: ch, expectedClose: pairs.get(ch), line: startLine + lineOffset })
    } else if (closingToOpening.has(ch)) {
      const top = stack.pop()
      if (!top) {
        errors.push(`${relFile}:${startLine + lineOffset}: Unexpected closing "${ch}" in \`\`\`coax snippet.`)
      } else if (top.expectedClose !== ch) {
        errors.push(
          `${relFile}:${startLine + lineOffset}: Mismatched delimiter "${ch}" in \`\`\`coax snippet (expected "${top.expectedClose}" to close "${top.open}" opened at line ${top.line}).`
        )
      }
    }
    i++
  }

  for (const unclosed of stack) {
    errors.push(
      `${relFile}:${unclosed.line}: Unclosed "${unclosed.open}" in \`\`\`coax snippet (expected "${unclosed.expectedClose}").`
    )
  }

  return errors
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
  if (/^(?:https?:|mailto:|tel:|data:|psionic:|ws:|wss:|javascript:)/i.test(href)) {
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
  } else if (decodedPath.startsWith("@openagentsinc/ui/docs/")) {
    targetFile = path.join(
      rootDir,
      "packages",
      "ui",
      "docs",
      decodedPath.slice("@openagentsinc/ui/docs/".length)
    )
  } else if (decodedPath.startsWith("@openagentsinc/coalesce/docs/")) {
    targetFile = path.join(
      rootDir,
      "packages",
      "coalesce",
      "docs",
      decodedPath.slice("@openagentsinc/coalesce/docs/".length)
    )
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
  const entries = fs
    .readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name))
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
        // Broken symlink reported separately
      }
    }
  }
  return results
}

function hasMandatoryEffuseDisambiguation(text) {
  return (
    text.includes("Disambiguation:") &&
    text.includes("Effuse") &&
    text.includes("docs/mobile/effect-native-audit.md")
  )
}

export function checkCoalesceDocs(options = {}) {
  const rootDir = path.resolve(options.rootDir ?? DEFAULT_ROOT)
  const errors = []
  const stats = {
    coalesceGuidesChecked: 0,
    uiGuidesChecked: 0,
    linksChecked: 0,
    tsBlocksChecked: 0,
    coaxBlocksChecked: 0,
    starterFilesChecked: 0
  }

  const coalesceDocsDir = path.join(rootDir, "packages", "coalesce", "docs")
  const effuseDocsDir = path.join(rootDir, "packages", "effuse", "docs")
  const uiDocsDir = path.join(rootDir, "packages", "ui", "docs")
  const starterDir = path.join(rootDir, "packages", "coalesce", "templates", "starter")

  // 1. Check exact 9 required Coalesce guides + 0 stale duplicated web guides
  const requiredCoalesceSet = new Set(REQUIRED_COALESCE_GUIDES)
  for (const guide of REQUIRED_COALESCE_GUIDES) {
    const full = path.join(coalesceDocsDir, guide)
    if (!fs.existsSync(full)) {
      errors.push(`packages/coalesce/docs/${guide}: Missing required Coalesce guide.`)
    } else if (fs.statSync(full).size === 0) {
      errors.push(`packages/coalesce/docs/${guide}: Guide file is empty.`)
    }
  }
  if (fs.existsSync(coalesceDocsDir)) {
    for (const file of fs.readdirSync(coalesceDocsDir)) {
      if (file.endsWith(".md") && !requiredCoalesceSet.has(file)) {
        errors.push(
          `packages/coalesce/docs/${file}: Unexpected/duplicated guide in packages/coalesce/docs/ (pure-web guides belong in packages/effuse/docs/).`
        )
      }
    }
  }

  for (const guide of REQUIRED_UI_GUIDES) {
    const full = path.join(uiDocsDir, guide)
    if (!fs.existsSync(full)) {
      errors.push(`packages/ui/docs/${guide}: Missing required UI guide.`)
    } else if (fs.statSync(full).size === 0) {
      errors.push(`packages/ui/docs/${guide}: Guide file is empty.`)
    }
  }

  // 2. Enforce mandatory Effuse disambiguation note + cross-links in packages/coalesce/docs/documentation.md
  const coalesceTocPath = path.join(coalesceDocsDir, "documentation.md")
  if (fs.existsSync(coalesceTocPath)) {
    const coalesceTocText = fs.readFileSync(coalesceTocPath, "utf8")
    if (!hasMandatoryEffuseDisambiguation(coalesceTocText)) {
      errors.push(
        `packages/coalesce/docs/documentation.md: Missing mandatory 1-line Effuse disambiguation note referencing docs/mobile/effect-native-audit.md.`
      )
    }
    if (!coalesceTocText.includes("../../effuse/docs/documentation.md")) {
      errors.push(
        `packages/coalesce/docs/documentation.md: Must cross-link Layer-1 Effuse docs ("../../effuse/docs/documentation.md").`
      )
    }
    if (!coalesceTocText.includes("../../ui/docs/documentation.md")) {
      errors.push(
        `packages/coalesce/docs/documentation.md: Must cross-link UI docs ("../../ui/docs/documentation.md").`
      )
    }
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

  const auditDocsDirectory = (docsDir, requiredList, countKey) => {
    if (!fs.existsSync(docsDir)) return
    const mdFiles = fs
      .readdirSync(docsDir)
      .filter((f) => f.endsWith(".md"))
      .sort((a, b) => a.localeCompare(b))

    const tocPath = path.join(docsDir, "documentation.md")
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

      const expectedInToc = new Set([...requiredList, ...mdFiles])
      expectedInToc.delete("documentation.md")
      for (const guide of [...expectedInToc].sort((a, b) => a.localeCompare(b))) {
        const expectedTarget = path.resolve(docsDir, guide)
        if (!linkedTargets.has(expectedTarget)) {
          errors.push(`${tocRel}: Master TOC does not link to "./${guide}".`)
        }
      }
    }

    for (const mdName of mdFiles) {
      stats[countKey]++
      const fullPath = path.join(docsDir, mdName)
      const relFile = path.relative(rootDir, fullPath)
      const content = fs.readFileSync(fullPath, "utf8")

      const maskedProse = maskFencedAndInlineCode(content)
      errors.push(...checkForbiddenPatternsInText(maskedProse, relFile, 1, false))

      const links = extractMarkdownLinks(content)
      for (const link of links) {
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

      const { blocks, errors: fenceErrors } = extractFencedCodeBlocks(content, relFile)
      errors.push(...fenceErrors)

      blocks.forEach((block, idx) => {
        errors.push(...checkForbiddenPatternsInText(block.code, relFile, block.startLine + 1, true))

        if (block.lang === "ts" || block.lang === "typescript" || block.lang === "tsx") {
          stats.tsBlocksChecked++
          const ext = block.lang === "tsx" ? "tsx" : "ts"
          const virtualName = `${relFile}#block-${idx + 1}.${ext}`
          errors.push(...validateTypeScriptSnippet(block.code, virtualName, block.startLine + 1))
        } else if (block.lang === "coax") {
          stats.coaxBlocksChecked++
          errors.push(...validateCoaxSnippet(block.code, relFile, block.startLine + 1))
        }
      })
    }
  }

  auditDocsDirectory(coalesceDocsDir, REQUIRED_COALESCE_GUIDES, "coalesceGuidesChecked")
  auditDocsDirectory(uiDocsDir, REQUIRED_UI_GUIDES, "uiGuidesChecked")

  // 7. Verify Starter Skeleton, CLAUDE.md symlink, dependencies, 9 Skills, and Offline docs-path.mjs
  const requiredStarterFiles = [
    "AGENTS.md",
    "CLAUDE.md",
    ".env.example",
    "package.json",
    "tsconfig.json",
    "vitest.config.ts",
    "vite.config.ts",
    "bootstrap/app.ts",
    ".agents/skills/writing-coalesce-apps/scripts/docs-path.mjs"
  ]
  for (const rel of requiredStarterFiles) {
    const full = path.join(starterDir, rel)
    if (!fs.existsSync(full)) {
      errors.push(`packages/coalesce/templates/starter/${rel}: Missing required starter file.`)
    }
  }

  const starterClaudePath = path.join(starterDir, "CLAUDE.md")
  if (fs.existsSync(starterClaudePath)) {
    try {
      const lstat = fs.lstatSync(starterClaudePath)
      if (!lstat.isSymbolicLink() || fs.readlinkSync(starterClaudePath) !== "AGENTS.md") {
        errors.push(
          `packages/coalesce/templates/starter/CLAUDE.md: Expected relative symlink to "AGENTS.md".`
        )
      }
    } catch (err) {
      errors.push(`packages/coalesce/templates/starter/CLAUDE.md: Failed inspecting symlink: ${String(err)}`)
    }
  }

  const starterPkgJsonPath = path.join(starterDir, "package.json")
  if (fs.existsSync(starterPkgJsonPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(starterPkgJsonPath, "utf8"))
      const deps = pkg.dependencies ?? {}
      for (const reqDep of ["@openagentsinc/coalesce", "@openagentsinc/effuse", "@openagentsinc/ui"]) {
        if (typeof deps[reqDep] !== "string") {
          errors.push(
            `packages/coalesce/templates/starter/package.json: Missing required dependency "${reqDep}".`
          )
        }
      }
    } catch (err) {
      errors.push(`packages/coalesce/templates/starter/package.json: Invalid JSON: ${String(err)}`)
    }
  }

  const starterBootstrapPath = path.join(starterDir, "bootstrap", "app.ts")
  if (fs.existsSync(starterBootstrapPath)) {
    const bootText = fs.readFileSync(starterBootstrapPath, "utf8")
    if (!bootText.includes("CoalesceApp.define")) {
      errors.push(
        `packages/coalesce/templates/starter/bootstrap/app.ts: Must define app via CoalesceApp.define(...).`
      )
    }
  }

  for (const skill of REQUIRED_STARTER_SKILLS) {
    const skillMd = path.join(starterDir, ".agents", "skills", skill, "SKILL.md")
    if (!fs.existsSync(skillMd)) {
      errors.push(
        `packages/coalesce/templates/starter/.agents/skills/${skill}/SKILL.md: Missing required starter skill.`
      )
    } else if (fs.statSync(skillMd).size === 0) {
      errors.push(
        `packages/coalesce/templates/starter/.agents/skills/${skill}/SKILL.md: Skill file is empty.`
      )
    }
  }

  const starterAgentsPath = path.join(starterDir, "AGENTS.md")
  if (fs.existsSync(starterAgentsPath)) {
    const text = fs.readFileSync(starterAgentsPath, "utf8")
    const rel = "packages/coalesce/templates/starter/AGENTS.md"
    if (!hasMandatoryEffuseDisambiguation(text)) {
      errors.push(
        `${rel}: Missing mandatory 1-line Effuse disambiguation note referencing docs/mobile/effect-native-audit.md.`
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

  const starterFiles = walkFilesRecursive(starterDir)
  for (const filePath of starterFiles) {
    stats.starterFilesChecked++
    const relFile = path.relative(rootDir, filePath)
    const content = fs.readFileSync(filePath, "utf8")

    if (filePath.endsWith(".md")) {
      const maskedProse = maskFencedAndInlineCode(content)
      errors.push(...checkForbiddenPatternsInText(maskedProse, relFile, 1, false))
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

  const starterDocsPathScript = path.join(
    starterDir,
    ".agents",
    "skills",
    "writing-coalesce-apps",
    "scripts",
    "docs-path.mjs"
  )
  const rootDocsPathScript = path.join(
    rootDir,
    ".agents",
    "skills",
    "writing-coalesce-apps",
    "scripts",
    "docs-path.mjs"
  )

  const scriptsToProbe = [
    { script: starterDocsPathScript, cwd: starterDir, label: "starter docs-path.mjs", supportsEffuse: true },
    ...(fs.existsSync(rootDocsPathScript)
      ? [{ script: rootDocsPathScript, cwd: rootDir, label: "root docs-path.mjs", supportsEffuse: false }]
      : [])
  ]

  for (const probe of scriptsToProbe) {
    if (!fs.existsSync(probe.script) || !fs.existsSync(coalesceDocsDir)) continue
    try {
      const cleanEnv = { ...process.env }
      delete cleanEnv["COALESCE_DOCS_ROOT"]
      delete cleanEnv["EFFUSE_DOCS_ROOT"]
      delete cleanEnv["UI_DOCS_ROOT"]

      const stdout = execFileSync(process.execPath, [probe.script], {
        cwd: probe.cwd,
        env: cleanEnv,
        encoding: "utf8",
        timeout: 10_000
      }).trim()
      if (fs.realpathSync(stdout) !== fs.realpathSync(coalesceDocsDir)) {
        errors.push(`${probe.label}: Expected resolved path "${coalesceDocsDir}", got "${stdout}".`)
      }

      if (fs.existsSync(path.join(coalesceDocsDir, "architecture.md"))) {
        const archOut = execFileSync(process.execPath, [probe.script, "architecture"], {
          cwd: probe.cwd,
          env: cleanEnv,
          encoding: "utf8",
          timeout: 10_000
        }).trim()
        const expectedArch = path.join(coalesceDocsDir, "architecture.md")
        if (fs.realpathSync(archOut) !== fs.realpathSync(expectedArch)) {
          errors.push(`${probe.label} architecture: Expected "${expectedArch}", got "${archOut}".`)
        }
      }

      if (probe.supportsEffuse && fs.existsSync(effuseDocsDir)) {
        const effuseOut = execFileSync(process.execPath, [probe.script, "--effuse"], {
          cwd: probe.cwd,
          env: cleanEnv,
          encoding: "utf8",
          timeout: 10_000
        }).trim()
        if (fs.realpathSync(effuseOut) !== fs.realpathSync(effuseDocsDir)) {
          errors.push(`${probe.label} --effuse: Expected "${effuseDocsDir}", got "${effuseOut}".`)
        }
        if (fs.existsSync(path.join(effuseDocsDir, "routing.md"))) {
          const routingOut = execFileSync(process.execPath, [probe.script, "--effuse", "routing"], {
            cwd: probe.cwd,
            env: cleanEnv,
            encoding: "utf8",
            timeout: 10_000
          }).trim()
          const expectedRouting = path.join(effuseDocsDir, "routing.md")
          if (fs.realpathSync(routingOut) !== fs.realpathSync(expectedRouting)) {
            errors.push(`${probe.label} --effuse routing: Expected "${expectedRouting}", got "${routingOut}".`)
          }
        }
      }

      if (fs.existsSync(uiDocsDir)) {
        const uiOut = execFileSync(process.execPath, [probe.script, "--ui"], {
          cwd: probe.cwd,
          env: cleanEnv,
          encoding: "utf8",
          timeout: 10_000
        }).trim()
        if (fs.realpathSync(uiOut) !== fs.realpathSync(uiDocsDir)) {
          errors.push(`${probe.label} --ui: Expected resolved path "${uiDocsDir}", got "${uiOut}".`)
        }
      }
    } catch (err) {
      const stderr = err && typeof err === "object" && "stderr" in err ? String(err.stderr) : String(err)
      errors.push(`${probe.label}: Offline execution failed: ${stderr.trim()}`)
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
  const result = checkCoalesceDocs({ rootDir })
  if (json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
  } else if (result.ok) {
    process.stdout.write(
      `check-coalesce-docs passed: ${result.stats.coalesceGuidesChecked} Coalesce guides, ${result.stats.uiGuidesChecked} UI guides, ${result.stats.linksChecked} links, ${result.stats.tsBlocksChecked} TS snippets, ${result.stats.coaxBlocksChecked} Coax snippets, ${result.stats.starterFilesChecked} starter files verified with 0 errors.\n`
    )
  } else {
    process.stderr.write(`check-coalesce-docs failed with ${result.errors.length} error(s):\n`)
    for (const err of result.errors) {
      process.stderr.write(`  - ${err}\n`)
    }
  }
  process.exit(result.ok ? 0 : 1)
}
