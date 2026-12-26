import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"
import {
  checkEffuseDocs,
  REQUIRED_EFFUSE_GUIDES,
  REQUIRED_EFFUSE_SKILLS
} from "../check-effuse-docs.mjs"

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const REPO_ROOT = path.resolve(__dirname, "..", "..")
const CHECK_SCRIPT = path.join(REPO_ROOT, "scripts", "check-effuse-docs.mjs")
const REAL_STARTER_DIR = path.join(REPO_ROOT, "packages", "effuse", "templates", "starter")
const REAL_STARTER_SKILL_DIR = path.join(
  REAL_STARTER_DIR,
  ".agents",
  "skills",
  "writing-effuse-apps"
)

const DISAMBIGUATION_LINE =
  '> **Disambiguation:** **Effuse (`v0.x`/`1.0`)** is OpenAgents\' greenfield **Effect `4.2.0` full-stack web framework** ("Laravel for Effect v4"), completely independent of the retired Dec 2025–Feb 2026 Effect-v3 `UITree` prototype archived in `docs/mobile/effect-native-audit.md`.'

function createValidTempWorkspace(t) {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "effuse-docs-gate-"))
  t.after(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  })

  // Mark workspace root so docs-path.mjs bounds its upward walk inside tmpRoot
  fs.writeFileSync(path.join(tmpRoot, "pnpm-workspace.yaml"), "packages:\n  - 'packages/*'\n")

  const effusePkgDir = path.join(tmpRoot, "packages", "effuse")
  const effuseDocsDir = path.join(effusePkgDir, "docs")
  fs.mkdirSync(effuseDocsDir, { recursive: true })

  fs.writeFileSync(
    path.join(effusePkgDir, "package.json"),
    JSON.stringify(
      {
        name: "@openagentsinc/effuse",
        version: "0.1.0",
        exports: { "./package.json": "./package.json" }
      },
      null,
      2
    )
  )

  // Copy the real authored starter skeleton (preserving symlinks) into the temp workspace
  fs.cpSync(REAL_STARTER_DIR, path.join(effusePkgDir, "templates", "starter"), {
    recursive: true,
    verbatimSymlinks: true
  })

  // Populate all 37 Effuse guides with valid TS blocks and internal links
  for (const guide of REQUIRED_EFFUSE_GUIDES) {
    if (guide === "documentation.md") continue
    const slug = guide.replace(/\.md$/, "")
    const content = [
      `# ${slug}`,
      "",
      "## Overview",
      "",
      "Back to [Master TOC](./documentation.md#table-of-contents).",
      "",
      "```ts",
      'import { Effect } from "effect"',
      `export const ${slug.replace(/-/g, "_")}Example = Effect.gen(function* () {`,
      `  return "${slug}"`,
      "})",
      "```",
      ""
    ].join("\n")
    fs.writeFileSync(path.join(effuseDocsDir, guide), content)
  }

  const effuseTocLinks = REQUIRED_EFFUSE_GUIDES.filter((g) => g !== "documentation.md")
    .map((g) => `- [${g}](./${g}#overview)`)
    .join("\n")
  fs.writeFileSync(
    path.join(effuseDocsDir, "documentation.md"),
    [
      "# Effuse Documentation",
      "",
      DISAMBIGUATION_LINE,
      "",
      "## Table of Contents",
      "",
      effuseTocLinks,
      ""
    ].join("\n")
  )

  return { tmpRoot, effuseDocsDir }
}

test("checkEffuseDocs passes on real repo and complete 37 guides + starter skeleton", (t) => {
  assert.equal(REQUIRED_EFFUSE_GUIDES.length, 37)
  assert.equal(REQUIRED_EFFUSE_SKILLS.length, 9)

  const { tmpRoot } = createValidTempWorkspace(t)
  const result = checkEffuseDocs({ rootDir: tmpRoot })
  assert.deepEqual(result.errors, [])
  assert.equal(result.ok, true)
  assert.equal(result.stats.effuseGuidesChecked, 37)

  const cliOut = execFileSync(process.execPath, [CHECK_SCRIPT, "--root", tmpRoot], {
    encoding: "utf8",
    timeout: 15_000
  })
  assert.match(cliOut, /check-effuse-docs passed/)

  const realResult = checkEffuseDocs({ rootDir: REPO_ROOT })
  assert.deepEqual(realResult.errors, [])
  assert.equal(realResult.ok, true)
  assert.equal(realResult.stats.effuseGuidesChecked, 37)
})

test("checkEffuseDocs catches missing guides, missing disambiguation note, and incomplete TOC", (t) => {
  const { tmpRoot, effuseDocsDir } = createValidTempWorkspace(t)

  fs.rmSync(path.join(effuseDocsDir, "workflows.md"))
  const tocPath = path.join(effuseDocsDir, "documentation.md")
  const updatedToc = fs
    .readFileSync(tocPath, "utf8")
    .replace(DISAMBIGUATION_LINE, "")
    .replace("- [queues.md](./queues.md#overview)\n", "")
  fs.writeFileSync(tocPath, updatedToc)

  const result = checkEffuseDocs({ rootDir: tmpRoot })
  assert.equal(result.ok, false)
  assert.ok(result.errors.some((e) => e.includes("workflows.md: Missing required Effuse guide")))
  assert.ok(result.errors.some((e) => e.includes("Missing mandatory 1-line Effuse disambiguation note")))
  assert.ok(result.errors.some((e) => e.includes('Master TOC does not link to "./queues.md"')))
})

test("checkEffuseDocs catches broken relative Markdown links and missing #anchors", (t) => {
  const { tmpRoot, effuseDocsDir } = createValidTempWorkspace(t)
  const routingPath = path.join(effuseDocsDir, "routing.md")
  fs.appendFileSync(
    routingPath,
    "\nSee [Missing File](./does-not-exist.md) and [Bad Anchor](./handlers.md#missing-section).\n"
  )

  const result = checkEffuseDocs({ rootDir: tmpRoot })
  assert.equal(result.ok, false)
  assert.ok(result.errors.some((e) => e.includes('Broken relative Markdown link "./does-not-exist.md"')))
  assert.ok(result.errors.some((e) => e.includes('Broken heading anchor "#missing-section"')))
})

test("checkEffuseDocs catches TypeScript syntax errors", (t) => {
  const { tmpRoot, effuseDocsDir } = createValidTempWorkspace(t)

  fs.appendFileSync(
    path.join(effuseDocsDir, "handlers.md"),
    ["", "```ts", "export const broken = {", "  a: 1,", "```", ""].join("\n")
  )

  const result = checkEffuseDocs({ rootDir: tmpRoot })
  assert.equal(result.ok, false)
  assert.ok(result.errors.some((e) => e.includes("handlers.md#block-2.ts") && e.includes("TS1005")))
})

test("checkEffuseDocs rejects Coax/Coalesce/Psionic/React/Google forbidden patterns", (t) => {
  const { tmpRoot, effuseDocsDir } = createValidTempWorkspace(t)

  fs.appendFileSync(
    path.join(effuseDocsDir, "ai.md"),
    [
      "",
      "Uses `PsionicService` and `CoalesceHostPort` from `vendor/coax`.",
      "",
      "```ts",
      'import { CoalesceApp } from "@openagentsinc/coalesce/server"',
      'import React from "react"',
      "```",
      ""
    ].join("\n")
  )

  const result = checkEffuseDocs({ rootDir: tmpRoot })
  assert.equal(result.ok, false)
  assert.ok(result.errors.some((e) => e.includes("PsionicService")))
  assert.ok(result.errors.some((e) => e.includes("CoalesceHostPort")))
  assert.ok(result.errors.some((e) => e.includes("vendor/coax")))
  assert.ok(result.errors.some((e) => e.includes("@openagentsinc/coalesce")))
  assert.ok(result.errors.some((e) => e.includes('from "react"')))
})

test("docs-path.mjs resolves offline across standalone Effuse user apps", (t) => {
  const appDir = fs.mkdtempSync(path.join(os.tmpdir(), "effuse-user-app-"))
  t.after(() => {
    fs.rmSync(appDir, { recursive: true, force: true })
  })

  fs.mkdirSync(path.join(appDir, ".git"))
  fs.writeFileSync(
    path.join(appDir, "package.json"),
    JSON.stringify({ name: "my-chirper-app", private: true, type: "module" }, null, 2)
  )

  const nmEffuseDocs = path.join(appDir, "node_modules", "@openagentsinc", "effuse", "docs")
  fs.mkdirSync(nmEffuseDocs, { recursive: true })
  fs.writeFileSync(
    path.join(appDir, "node_modules", "@openagentsinc", "effuse", "package.json"),
    JSON.stringify({
      name: "@openagentsinc/effuse",
      version: "0.1.0",
      exports: { "./package.json": "./package.json" }
    })
  )
  fs.writeFileSync(path.join(nmEffuseDocs, "documentation.md"), "# Docs\n")
  fs.writeFileSync(path.join(nmEffuseDocs, "workflows.md"), "# Workflows\n")

  const appSkillDir = path.join(appDir, ".agents", "skills", "writing-effuse-apps")
  fs.cpSync(REAL_STARTER_SKILL_DIR, appSkillDir, { recursive: true })
  const docsPathScript = path.join(appSkillDir, "scripts", "docs-path.mjs")

  const resolvedEffuse = execFileSync(process.execPath, [docsPathScript], {
    cwd: appDir,
    encoding: "utf8",
    timeout: 10_000
  }).trim()
  assert.equal(fs.realpathSync(resolvedEffuse), fs.realpathSync(nmEffuseDocs))

  const resolvedTopic = execFileSync(process.execPath, [docsPathScript, "workflows"], {
    cwd: appDir,
    encoding: "utf8",
    timeout: 10_000
  }).trim()
  assert.equal(fs.realpathSync(resolvedTopic), fs.realpathSync(path.join(nmEffuseDocs, "workflows.md")))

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
