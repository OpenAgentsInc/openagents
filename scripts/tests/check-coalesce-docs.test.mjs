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
const REAL_ROOT_SKILL_DIR = path.join(REPO_ROOT, ".agents", "skills", "writing-coalesce-apps")

function createValidTempWorkspace(t) {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "coalesce-docs-gate-"))
  t.after(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  })

  // Mark workspace root so docs-path.mjs bounds its upward walk inside tmpRoot
  fs.writeFileSync(path.join(tmpRoot, "pnpm-workspace.yaml"), "packages:\n  - 'packages/*'\n")

  const coalescePkgDir = path.join(tmpRoot, "packages", "coalesce")
  const coalesceDocsDir = path.join(coalescePkgDir, "docs")
  const uiPkgDir = path.join(tmpRoot, "packages", "ui")
  const uiDocsDir = path.join(uiPkgDir, "docs")
  fs.mkdirSync(coalesceDocsDir, { recursive: true })
  fs.mkdirSync(uiDocsDir, { recursive: true })

  fs.writeFileSync(
    path.join(coalescePkgDir, "package.json"),
    JSON.stringify({ name: "@openagentsinc/coalesce", version: "0.1.0", exports: { "./package.json": "./package.json" } }, null, 2)
  )
  fs.writeFileSync(
    path.join(uiPkgDir, "package.json"),
    JSON.stringify({ name: "@openagentsinc/ui", version: "0.1.0", exports: { "./package.json": "./package.json" } }, null, 2)
  )

  // Copy the real authored starter skeleton & root skill into the temp workspace so we test the real deliverables!
  fs.cpSync(
    REAL_STARTER_DIR,
    path.join(coalescePkgDir, "templates", "starter"),
    { recursive: true }
  )
  fs.cpSync(
    REAL_ROOT_SKILL_DIR,
    path.join(tmpRoot, ".agents", "skills", "writing-coalesce-apps"),
    { recursive: true }
  )

  // Populate all 39 Coalesce guides with valid TS + Coax blocks and internal links
  for (const guide of REQUIRED_COALESCE_GUIDES) {
    if (guide === "documentation.md") continue
    const slug = guide.replace(/\.md$/, "")
    const content = [
      `# ${slug}`,
      "",
      `## Overview`,
      "",
      `Back to [Master TOC](./documentation.md#table-of-contents) and [UI Docs](../../ui/docs/documentation.md).`,
      "",
      "```ts",
      'import { Effect } from "effect"',
      `export const ${slug.replace(/-/g, "_")}Example = Effect.gen(function* () {`,
      `  return "${slug}"`,
      `})`,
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
      "## Table of Contents",
      "",
      coalesceTocLinks,
      "",
      "See also [Bundled UI Docs](../../ui/docs/documentation.md#ui-guides).",
      ""
    ].join("\n")
  )

  // Populate all 5 UI guides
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

  return { tmpRoot, coalesceDocsDir, uiDocsDir }
}

test("checkCoalesceDocs passes on complete 39 + 5 guides and real starter skeleton", (t) => {
  assert.equal(REQUIRED_COALESCE_GUIDES.length, 39)
  assert.equal(REQUIRED_UI_GUIDES.length, 5)
  assert.equal(REQUIRED_STARTER_SKILLS.length, 9)

  const { tmpRoot } = createValidTempWorkspace(t)
  const result = checkCoalesceDocs({ rootDir: tmpRoot })
  assert.deepEqual(result.errors, [])
  assert.equal(result.ok, true)
  assert.equal(result.stats.coalesceGuidesChecked, 39)
  assert.equal(result.stats.uiGuidesChecked, 5)

  // Also verify CLI execution exits 0
  const cliOut = execFileSync(process.execPath, [CHECK_SCRIPT, "--root", tmpRoot], {
    encoding: "utf8",
    timeout: 15_000
  })
  assert.match(cliOut, /check-coalesce-docs passed/)
})

test("checkCoalesceDocs catches missing guides and incomplete documentation.md TOC", (t) => {
  const { tmpRoot, coalesceDocsDir } = createValidTempWorkspace(t)

  // Remove one required guide and unlink another from documentation.md
  fs.rmSync(path.join(coalesceDocsDir, "workflows.md"))
  const tocPath = path.join(coalesceDocsDir, "documentation.md")
  const updatedToc = fs
    .readFileSync(tocPath, "utf8")
    .replace("- [queues.md](./queues.md#overview)\n", "")
  fs.writeFileSync(tocPath, updatedToc)

  const result = checkCoalesceDocs({ rootDir: tmpRoot })
  assert.equal(result.ok, false)
  assert.ok(result.errors.some((e) => e.includes("workflows.md: Missing required Coalesce guide")))
  assert.ok(result.errors.some((e) => e.includes('Master TOC does not link to "./queues.md"')))
})

test("checkCoalesceDocs catches broken relative Markdown links and missing #anchors", (t) => {
  const { tmpRoot, coalesceDocsDir } = createValidTempWorkspace(t)
  const routingPath = path.join(coalesceDocsDir, "routing.md")
  fs.appendFileSync(
    routingPath,
    "\nSee [Missing File](./does-not-exist.md) and [Bad Anchor](./handlers.md#missing-section).\n"
  )

  const result = checkCoalesceDocs({ rootDir: tmpRoot })
  assert.equal(result.ok, false)
  assert.ok(result.errors.some((e) => e.includes('Broken relative Markdown link "./does-not-exist.md"')))
  assert.ok(result.errors.some((e) => e.includes('Broken heading anchor "#missing-section"')))
})

test("checkCoalesceDocs catches TypeScript syntax errors and unbalanced Coax braces", (t) => {
  const { tmpRoot, coalesceDocsDir } = createValidTempWorkspace(t)

  fs.appendFileSync(
    path.join(coalesceDocsDir, "handlers.md"),
    ["", "```ts", "export const broken = {", "  a: 1,", "```", ""].join("\n")
  )

  fs.appendFileSync(
    path.join(coalesceDocsDir, "services.md"),
    ["", "```coax", "proc broken(x: i64) -> i64 {", "  if (x > 0) {", "    return x;", "}", "```", ""].join("\n")
  )

  const result = checkCoalesceDocs({ rootDir: tmpRoot })
  assert.equal(result.ok, false)
  assert.ok(result.errors.some((e) => e.includes("handlers.md#block-3.ts") && e.includes("TS1005")))
  assert.ok(result.errors.some((e) => e.includes("services.md") && e.includes("Unclosed")))
})

test("checkCoalesceDocs rejects forbidden patterns in snippets and prose", (t) => {
  const { tmpRoot, coalesceDocsDir, uiDocsDir } = createValidTempWorkspace(t)

  fs.appendFileSync(
    path.join(coalesceDocsDir, "psionic-ai.md"),
    [
      "",
      "```ts",
      'const badUrl = "https://generativelanguage.googleapis.com/v1beta"',
      "const key = process.env.GEMINI_API_KEY",
      'import { AsyncLocalStorage } from "node:async_hooks"',
      "```",
      ""
    ].join("\n")
  )

  fs.appendFileSync(
    path.join(uiDocsDir, "themes.md"),
    [
      "",
      "Display headers use the Protomolecule display font.",
      "",
      "```tsx",
      'import React from "react"',
      "```",
      ""
    ].join("\n")
  )

  const result = checkCoalesceDocs({ rootDir: tmpRoot })
  assert.equal(result.ok, false)
  assert.ok(result.errors.some((e) => e.includes("generativelanguage.googleapis.com")))
  assert.ok(result.errors.some((e) => e.includes("GEMINI_API_KEY")))
  assert.ok(result.errors.some((e) => e.includes("AsyncLocalStorage")))
  assert.ok(result.errors.some((e) => e.includes("Protomolecule")))
  assert.ok(result.errors.some((e) => e.includes('from "react"')))
})

test("docs-path.mjs resolves offline across standalone user apps, starter, and monorepo", (t) => {
  const appDir = fs.mkdtempSync(path.join(os.tmpdir(), "coalesce-user-app-"))
  t.after(() => {
    fs.rmSync(appDir, { recursive: true, force: true })
  })

  // Initialize standalone user app structure with installed node_modules/@openagentsinc/{coalesce,ui}/docs
  fs.mkdirSync(path.join(appDir, ".git"))
  fs.writeFileSync(
    path.join(appDir, "package.json"),
    JSON.stringify({ name: "my-chirper-app", private: true, type: "module" }, null, 2)
  )

  const nmCoalesceDocs = path.join(appDir, "node_modules", "@openagentsinc", "coalesce", "docs")
  const nmUiDocs = path.join(appDir, "node_modules", "@openagentsinc", "ui", "docs")
  fs.mkdirSync(nmCoalesceDocs, { recursive: true })
  fs.mkdirSync(nmUiDocs, { recursive: true })
  fs.writeFileSync(
    path.join(appDir, "node_modules", "@openagentsinc", "coalesce", "package.json"),
    JSON.stringify({ name: "@openagentsinc/coalesce", version: "0.1.0", exports: { "./package.json": "./package.json" } })
  )
  fs.writeFileSync(
    path.join(appDir, "node_modules", "@openagentsinc", "ui", "package.json"),
    JSON.stringify({ name: "@openagentsinc/ui", version: "0.1.0", exports: { "./package.json": "./package.json" } })
  )
  fs.writeFileSync(path.join(nmCoalesceDocs, "documentation.md"), "# Docs\n")
  fs.writeFileSync(path.join(nmCoalesceDocs, "workflows.md"), "# Workflows\n")
  fs.writeFileSync(path.join(nmUiDocs, "gpu-canvas.md"), "# GPU Canvas\n")

  const appSkillDir = path.join(appDir, ".agents", "skills", "writing-coalesce-apps")
  fs.cpSync(REAL_ROOT_SKILL_DIR, appSkillDir, { recursive: true })
  const docsPathScript = path.join(appSkillDir, "scripts", "docs-path.mjs")

  const resolvedCoalesce = execFileSync(process.execPath, [docsPathScript], {
    cwd: appDir,
    encoding: "utf8",
    timeout: 10_000
  }).trim()
  assert.equal(fs.realpathSync(resolvedCoalesce), fs.realpathSync(nmCoalesceDocs))

  const resolvedTopic = execFileSync(process.execPath, [docsPathScript, "workflows"], {
    cwd: appDir,
    encoding: "utf8",
    timeout: 10_000
  }).trim()
  assert.equal(fs.realpathSync(resolvedTopic), fs.realpathSync(path.join(nmCoalesceDocs, "workflows.md")))

  const resolvedUiTopic = execFileSync(process.execPath, [docsPathScript, "--ui", "gpu-canvas"], {
    cwd: appDir,
    encoding: "utf8",
    timeout: 10_000
  }).trim()
  assert.equal(fs.realpathSync(resolvedUiTopic), fs.realpathSync(path.join(nmUiDocs, "gpu-canvas.md")))

  // Unknown guide returns exit 1 with actionable stderr
  const missingGuide = spawnSync(process.execPath, [docsPathScript, "unknown-guide"], {
    cwd: appDir,
    encoding: "utf8",
    timeout: 10_000
  })
  assert.equal(missingGuide.status, 1)
  assert.match(missingGuide.stderr, /Available guides:/)

  // Path traversal attempt is rejected with exit 1
  const traversal = spawnSync(process.execPath, [docsPathScript, "../package"], {
    cwd: appDir,
    encoding: "utf8",
    timeout: 10_000
  })
  assert.equal(traversal.status, 1)
  assert.match(traversal.stderr, /Invalid topic slug/)
})
