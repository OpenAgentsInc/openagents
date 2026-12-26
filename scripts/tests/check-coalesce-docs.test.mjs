import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"
import {
  checkCoalesceDocs,
  REQUIRED_COALESCE_GUIDES,
  REQUIRED_STARTER_SKILLS,
  REQUIRED_UI_GUIDES
} from "../check-coalesce-docs.mjs"

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const REPO_ROOT = path.resolve(__dirname, "..", "..")
const CHECK_SCRIPT = path.join(REPO_ROOT, "scripts", "check-coalesce-docs.mjs")
const REAL_STARTER_DIR = path.join(REPO_ROOT, "packages", "coalesce", "templates", "starter")
const REAL_STARTER_SKILL_DIR = path.join(REAL_STARTER_DIR, ".agents", "skills", "writing-coalesce-apps")

const FORBIDDEN_HOST = ["generativelanguage", "googleapis", "com"].join(".")
const FORBIDDEN_KEY = ["GEMINI", "API", "KEY"].join("_")
const FORBIDDEN_FONT = ["Proto", "molecule"].join("")

function createValidTempWorkspace(t) {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "coalesce-docs-gate-"))
  t.after(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  })

  fs.writeFileSync(path.join(tmpRoot, "pnpm-workspace.yaml"), "packages:\n  - 'packages/*'\n")

  const coalescePkgDir = path.join(tmpRoot, "packages", "coalesce")
  const coalesceDocsDir = path.join(coalescePkgDir, "docs")
  const effusePkgDir = path.join(tmpRoot, "packages", "effuse")
  const effuseDocsDir = path.join(effusePkgDir, "docs")
  const uiPkgDir = path.join(tmpRoot, "packages", "ui")
  const uiDocsDir = path.join(uiPkgDir, "docs")
  fs.mkdirSync(coalesceDocsDir, { recursive: true })
  fs.mkdirSync(effuseDocsDir, { recursive: true })
  fs.mkdirSync(uiDocsDir, { recursive: true })

  fs.writeFileSync(
    path.join(coalescePkgDir, "package.json"),
    JSON.stringify(
      { name: "@openagentsinc/coalesce", version: "0.2.0", exports: { "./package.json": "./package.json" } },
      null,
      2
    )
  )
  fs.writeFileSync(
    path.join(effusePkgDir, "package.json"),
    JSON.stringify(
      { name: "@openagentsinc/effuse", version: "0.1.0", exports: { "./package.json": "./package.json" } },
      null,
      2
    )
  )
  fs.writeFileSync(
    path.join(uiPkgDir, "package.json"),
    JSON.stringify(
      { name: "@openagentsinc/ui", version: "0.1.0", exports: { "./package.json": "./package.json" } },
      null,
      2
    )
  )

  fs.cpSync(REAL_STARTER_DIR, path.join(coalescePkgDir, "templates", "starter"), {
    recursive: true,
    verbatimSymlinks: true
  })

  // Populate Layer-1 Effuse cross-linked target guides
  for (const effGuide of ["documentation.md", "routing.md", "workflows.md", "testing.md"]) {
    fs.writeFileSync(
      path.join(effuseDocsDir, effGuide),
      `# ${effGuide.replace(/\.md$/, "")}\n\n## Overview\n\nLayer 1 Effuse guide.\n`
    )
  }

  // Populate all 9 Coalesce guides with valid TS + Coax blocks and internal + Effuse cross-links
  for (const guide of REQUIRED_COALESCE_GUIDES) {
    if (guide === "documentation.md") continue
    const slug = guide.replace(/\.md$/, "")
    const content = [
      `# ${slug}`,
      "",
      "## Overview",
      "",
      "Back to [Master TOC](./documentation.md#table-of-contents), [Effuse Routing](../../effuse/docs/routing.md#overview), and [UI Docs](../../ui/docs/documentation.md).",
      "",
      "```ts",
      'import { Effect } from "effect"',
      `export const ${slug.replace(/-/g, "_")}Example = Effect.gen(function* () {`,
      `  return "${slug}"`,
      "})",
      "```",
      "",
      "```coax",
      "#authority;",
      "proc admit_budget(limit: i64) -> bool {",
      "  return limit > 0;",
      "}",
      "```",
      ""
    ].join("\n")
    fs.writeFileSync(path.join(coalesceDocsDir, guide), content)
  }

  const coalesceTocLinks = REQUIRED_COALESCE_GUIDES.filter((g) => g !== "documentation.md")
    .map((g) => `- [${g}](./${g}#overview)`)
    .join("\n")
  fs.writeFileSync(
    path.join(coalesceDocsDir, "documentation.md"),
    [
      "# Coalesce Documentation",
      "",
      "> **Disambiguation:** **Effuse (`v0.x`/`1.0`)** is OpenAgents' greenfield **Effect `4.2.0` full-stack web framework** (\"Laravel for Effect v4\"), completely independent of the retired Dec 2025–Feb 2026 Effect-v3 `UITree` prototype archived in `docs/mobile/effect-native-audit.md`.",
      "",
      "## Table of Contents",
      "",
      coalesceTocLinks,
      "",
      "See also [Effuse Docs](../../effuse/docs/documentation.md#overview) and [Bundled UI Docs](../../ui/docs/documentation.md#ui-guides).",
      ""
    ].join("\n")
  )

  for (const guide of REQUIRED_UI_GUIDES) {
    if (guide === "documentation.md") continue
    const slug = guide.replace(/\.md$/, "")
    fs.writeFileSync(
      path.join(uiDocsDir, guide),
      [
        `# ${slug}`,
        "",
        "## Usage",
        "",
        "```ts",
        'import { applyColorTheme } from "@openagentsinc/ui"',
        'applyColorTheme("psionic")',
        "```",
        ""
      ].join("\n")
    )
  }

  const uiTocLinks = REQUIRED_UI_GUIDES.filter((g) => g !== "documentation.md")
    .map((g) => `- [${g}](./${g}#usage)`)
    .join("\n")
  fs.writeFileSync(
    path.join(uiDocsDir, "documentation.md"),
    ["# UI Documentation", "", "## UI Guides", "", uiTocLinks, ""].join("\n")
  )

  return { tmpRoot, coalesceDocsDir, effuseDocsDir, uiDocsDir }
}

test("checkCoalesceDocs passes on complete 9 Coalesce + 5 UI guides, Effuse cross-links, disambiguation, and starter", (t) => {
  assert.equal(REQUIRED_COALESCE_GUIDES.length, 9)
  assert.equal(REQUIRED_UI_GUIDES.length, 5)
  assert.equal(REQUIRED_STARTER_SKILLS.length, 9)

  const { tmpRoot } = createValidTempWorkspace(t)
  const result = checkCoalesceDocs({ rootDir: tmpRoot })
  assert.deepEqual(result.errors, [])
  assert.equal(result.ok, true)
  assert.equal(result.stats.coalesceGuidesChecked, 9)
  assert.equal(result.stats.uiGuidesChecked, 5)

  const cliOut = execFileSync(process.execPath, [CHECK_SCRIPT, "--root", tmpRoot], {
    encoding: "utf8",
    timeout: 15_000
  })
  assert.match(cliOut, /check-coalesce-docs passed/)
})

test("checkCoalesceDocs catches missing guides, duplicated web guides, missing disambiguation, and incomplete TOC", (t) => {
  const { tmpRoot, coalesceDocsDir } = createValidTempWorkspace(t)

  fs.rmSync(path.join(coalesceDocsDir, "ota-pmu1.md"))
  fs.writeFileSync(path.join(coalesceDocsDir, "routing.md"), "# Duplicated web guide\n")

  const tocPath = path.join(coalesceDocsDir, "documentation.md")
  const updatedToc = fs
    .readFileSync(tocPath, "utf8")
    .replace("- [architecture.md](./architecture.md#overview)\n", "")
    .replace("docs/mobile/effect-native-audit.md", "other.md")
  fs.writeFileSync(tocPath, updatedToc)

  const result = checkCoalesceDocs({ rootDir: tmpRoot })
  assert.equal(result.ok, false)
  assert.ok(result.errors.some((e) => e.includes("ota-pmu1.md: Missing required Coalesce guide")))
  assert.ok(result.errors.some((e) => e.includes("routing.md: Unexpected/duplicated guide")))
  assert.ok(result.errors.some((e) => e.includes('Master TOC does not link to "./architecture.md"')))
  assert.ok(result.errors.some((e) => e.includes("Missing mandatory 1-line Effuse disambiguation")))
})

test("checkCoalesceDocs catches broken relative Markdown links and missing #anchors across Coalesce and Effuse", (t) => {
  const { tmpRoot, coalesceDocsDir } = createValidTempWorkspace(t)
  const archPath = path.join(coalesceDocsDir, "architecture.md")
  fs.appendFileSync(
    archPath,
    "\nSee [Missing Effuse](../../effuse/docs/does-not-exist.md) and [Bad Anchor](./gpu-and-3d.md#missing-section).\n"
  )

  const result = checkCoalesceDocs({ rootDir: tmpRoot })
  assert.equal(result.ok, false)
  assert.ok(
    result.errors.some((e) =>
      e.includes('Broken relative Markdown link "../../effuse/docs/does-not-exist.md"')
    )
  )
  assert.ok(result.errors.some((e) => e.includes('Broken heading anchor "#missing-section"')))
})

test("checkCoalesceDocs catches TypeScript syntax errors and unbalanced Coax braces", (t) => {
  const { tmpRoot, coalesceDocsDir } = createValidTempWorkspace(t)

  fs.appendFileSync(
    path.join(coalesceDocsDir, "architecture.md"),
    ["", "```ts", "export const broken = {", "  a: 1,", "```", ""].join("\n")
  )

  fs.appendFileSync(
    path.join(coalesceDocsDir, "coax-authority.md"),
    ["", "```coax", "proc broken(x: i64) -> i64 {", "  if (x > 0) {", "    return x;", "}", "```", ""].join("\n")
  )

  const result = checkCoalesceDocs({ rootDir: tmpRoot })
  assert.equal(result.ok, false)
  assert.ok(result.errors.some((e) => e.includes("architecture.md#block-3.ts") && e.includes("TS1005")))
  assert.ok(result.errors.some((e) => e.includes("coax-authority.md") && e.includes("Unclosed")))
})

test("checkCoalesceDocs rejects forbidden patterns in snippets and prose", (t) => {
  const { tmpRoot, coalesceDocsDir, uiDocsDir } = createValidTempWorkspace(t)

  fs.appendFileSync(
    path.join(coalesceDocsDir, "psionic-ai.md"),
    [
      "",
      "```ts",
      `const badUrl = "https://${FORBIDDEN_HOST}/v1beta"`,
      `const key = process.env.${FORBIDDEN_KEY}`,
      'import { AsyncLocalStorage } from "node:async_hooks"',
      "```",
      ""
    ].join("\n")
  )

  fs.appendFileSync(
    path.join(uiDocsDir, "themes.md"),
    [
      "",
      `Display headers use the ${FORBIDDEN_FONT} display font.`,
      "",
      "```tsx",
      'import React from "react"',
      "```",
      ""
    ].join("\n")
  )

  const result = checkCoalesceDocs({ rootDir: tmpRoot })
  assert.equal(result.ok, false)
  assert.ok(result.errors.some((e) => e.includes(FORBIDDEN_HOST)))
  assert.ok(result.errors.some((e) => e.includes(FORBIDDEN_KEY)))
  assert.ok(result.errors.some((e) => e.includes("AsyncLocalStorage")))
  assert.ok(result.errors.some((e) => e.includes(FORBIDDEN_FONT)))
  assert.ok(result.errors.some((e) => e.includes('from "react"')))
})

test("docs-path.mjs resolves offline across Coalesce, --effuse, and --ui in standalone user apps", (t) => {
  const appDir = fs.mkdtempSync(path.join(os.tmpdir(), "coalesce-user-app-"))
  t.after(() => {
    fs.rmSync(appDir, { recursive: true, force: true })
  })

  fs.mkdirSync(path.join(appDir, ".git"))
  fs.writeFileSync(
    path.join(appDir, "package.json"),
    JSON.stringify({ name: "my-chirper-app", private: true, type: "module" }, null, 2)
  )

  const nmCoalesceDocs = path.join(appDir, "node_modules", "@openagentsinc", "coalesce", "docs")
  const nmEffuseDocs = path.join(appDir, "node_modules", "@openagentsinc", "effuse", "docs")
  const nmUiDocs = path.join(appDir, "node_modules", "@openagentsinc", "ui", "docs")
  fs.mkdirSync(nmCoalesceDocs, { recursive: true })
  fs.mkdirSync(nmEffuseDocs, { recursive: true })
  fs.mkdirSync(nmUiDocs, { recursive: true })
  fs.writeFileSync(
    path.join(appDir, "node_modules", "@openagentsinc", "coalesce", "package.json"),
    JSON.stringify({ name: "@openagentsinc/coalesce", version: "0.2.0", exports: { "./package.json": "./package.json" } })
  )
  fs.writeFileSync(
    path.join(appDir, "node_modules", "@openagentsinc", "effuse", "package.json"),
    JSON.stringify({ name: "@openagentsinc/effuse", version: "0.1.0", exports: { "./package.json": "./package.json" } })
  )
  fs.writeFileSync(
    path.join(appDir, "node_modules", "@openagentsinc", "ui", "package.json"),
    JSON.stringify({ name: "@openagentsinc/ui", version: "0.1.0", exports: { "./package.json": "./package.json" } })
  )
  fs.writeFileSync(path.join(nmCoalesceDocs, "documentation.md"), "# Coalesce Docs\n")
  fs.writeFileSync(path.join(nmCoalesceDocs, "architecture.md"), "# Architecture\n")
  fs.writeFileSync(path.join(nmEffuseDocs, "workflows.md"), "# Workflows\n")
  fs.writeFileSync(path.join(nmUiDocs, "gpu-canvas.md"), "# GPU Canvas\n")

  const appSkillDir = path.join(appDir, ".agents", "skills", "writing-coalesce-apps")
  fs.cpSync(REAL_STARTER_SKILL_DIR, appSkillDir, { recursive: true })
  const docsPathScript = path.join(appSkillDir, "scripts", "docs-path.mjs")

  const resolvedCoalesce = execFileSync(process.execPath, [docsPathScript], {
    cwd: appDir,
    encoding: "utf8",
    timeout: 10_000
  }).trim()
  assert.equal(fs.realpathSync(resolvedCoalesce), fs.realpathSync(nmCoalesceDocs))

  const resolvedArch = execFileSync(process.execPath, [docsPathScript, "architecture"], {
    cwd: appDir,
    encoding: "utf8",
    timeout: 10_000
  }).trim()
  assert.equal(fs.realpathSync(resolvedArch), fs.realpathSync(path.join(nmCoalesceDocs, "architecture.md")))

  const resolvedEffuseTopic = execFileSync(process.execPath, [docsPathScript, "--effuse", "workflows"], {
    cwd: appDir,
    encoding: "utf8",
    timeout: 10_000
  }).trim()
  assert.equal(fs.realpathSync(resolvedEffuseTopic), fs.realpathSync(path.join(nmEffuseDocs, "workflows.md")))

  const resolvedUiTopic = execFileSync(process.execPath, [docsPathScript, "--ui", "gpu-canvas"], {
    cwd: appDir,
    encoding: "utf8",
    timeout: 10_000
  }).trim()
  assert.equal(fs.realpathSync(resolvedUiTopic), fs.realpathSync(path.join(nmUiDocs, "gpu-canvas.md")))

  const missingGuide = spawnSync(process.execPath, [docsPathScript, "unknown-guide"], {
    cwd: appDir,
    encoding: "utf8",
    timeout: 10_000
  })
  assert.equal(missingGuide.status, 1)
  assert.match(missingGuide.stderr, /Available guides:/)

  const traversal = spawnSync(process.execPath, [docsPathScript, "../package"], {
    cwd: appDir,
    encoding: "utf8",
    timeout: 10_000
  })
  assert.equal(traversal.status, 1)
  assert.match(traversal.stderr, /Invalid topic slug/)
})
