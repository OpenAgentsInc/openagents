import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"
import {
  countSentences,
  countWords,
  detectFillerHits,
  extractFromHtml,
  extractFromMarkdown,
  extractFromSwift,
  extractFromTypeScript,
  looksLikeHumanCopy,
  runAudit,
  scoreString
} from "../wordiness-audit.mjs"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const CLI_PATH = path.resolve(__dirname, "../wordiness-audit.mjs")

test("countWords ignores punctuation separators and collapses URLs", () => {
  assert.equal(countWords("Connect GitHub"), 2)
  assert.equal(countWords("Version 1.0 · macOS 14+ · Notarized"), 5)
  assert.equal(countWords("Visit https://openagents.com/docs now"), 3)
  assert.equal(countWords("   · — →   "), 0)
})

test("countSentences distinguishes single vs multi-sentence UI chrome", () => {
  assert.equal(countSentences("Connect GitHub to claim $100."), 1)
  assert.equal(
    countSentences("Local models run at $0.00 per turn. Cloud credits apply only to cloud models."),
    2
  )
  assert.equal(countSentences("v1.0.0 runs locally on macOS."), 1)
})

test("detectFillerHits catches throat-clearing, middot cramming, and long parentheticals", () => {
  const hits = detectFillerHits(
    "Click here to seamlessly connect (limited to the first 50 open beta testers)."
  )
  const ids = hits.map((h) => h.id)
  assert.ok(ids.includes("throat-click"))
  assert.ok(ids.includes("buzzword-padding"))
  assert.ok(ids.includes("long-parenthetical"))

  const middot = detectFillerHits("Version 1.0 · Apple Silicon · macOS 14+ · Notarized")
  assert.ok(middot.some((h) => h.id === "middot-cram"))
})

test("looksLikeHumanCopy rejects CSS classes, URLs, paths, SVG, and XML prompt tags", () => {
  assert.equal(looksLikeHumanCopy("flex items-center justify-between gap-2 text-xs", "label"), false)
  assert.equal(looksLikeHumanCopy("https://openagents.com/docs", "description"), false)
  assert.equal(looksLikeHumanCopy("/api/v1/sessions", "label"), false)
  assert.equal(looksLikeHumanCopy("M12 4v11m-4.5 4.5", "label"), false)
  assert.equal(looksLikeHumanCopy("<delegation_hint>The user mentioned @claude</delegation_hint>", "label"), false)
  assert.equal(looksLikeHumanCopy("Connect GitHub to claim credits.", "description"), true)
})

test("extractFromTypeScript extracts UI copy slots while ignoring class/attrs/logs/schemas", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-wordiness-ts-"))
  try {
    const file = path.join(tmp, "SampleView.ts")
    fs.writeFileSync(
      file,
      `
      import { Schema } from "effect"
      const Mode = Schema.Literals(["local", "cloud"])
      export const render = (h: any, ok: boolean) => {
        console.log("Internal debug log should never be counted as UI copy")
        const creditsDescription = ok
          ? "Local models run on your GPU at $0.00 per turn. Cloud credits apply only to cloud models."
          : "No credits left."
        return h.div
          .class("flex items-center gap-2 text-xs text-secondary")
          .attrs({ "data-testid": "sample-card", "aria-label": "Credits status panel" })
          .children(
            h.h2.children("Cloud Credits"),
            h.p.children(creditsDescription),
            Button(h, { children: "Connect GitHub to claim $100", placeholder: "Paste key" })
          )
      }
      `
    )
    const recs = extractFromTypeScript(file, "apps/web/src/client/app/views/SampleView.ts", "web-app")
    const texts = recs.map((r) => r.text)
    assert.ok(texts.includes("Cloud Credits"))
    assert.ok(texts.includes("Connect GitHub to claim $100"))
    assert.ok(texts.includes("No credits left."))
    assert.ok(texts.some((t) => t.startsWith("Local models run on your GPU")))
    assert.ok(!texts.some((t) => t.includes("Internal debug log")))
    assert.ok(!texts.some((t) => t.includes("flex items-center")))
    assert.ok(!texts.includes("sample-card"))

    const a11y = recs.find((r) => r.text === "Credits status panel")
    assert.equal(a11y?.slot, "a11y")

    const scored = scoreString(recs.find((r) => tStarts(r, "Local models run")))
    assert.equal(scored.isWall, true)
    assert.ok(scored.excess > 0)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

function tStarts(rec, prefix) {
  return rec.text.startsWith(prefix)
}

test("extractFromSwift, extractFromHtml, and extractFromMarkdown parse native and web assets", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-wordiness-multi-"))
  try {
    const swiftFile = path.join(tmp, "Notify.swift")
    fs.writeFileSync(
      swiftFile,
      `content.title = "OpenAgents"\ncontent.body = "OpenAgents is waiting for your approval."\n`
    )
    const swiftRecs = extractFromSwift(swiftFile, "apps/ios/Sources/Notify.swift", "mobile-native")
    assert.equal(swiftRecs.length, 2)

    const htmlFile = path.join(tmp, "index.html")
    fs.writeFileSync(
      htmlFile,
      `<html><head><title>OpenAgents</title><meta name="description" content="One workspace for web and desktop." /></head><body></body></html>`
    )
    const htmlRecs = extractFromHtml(htmlFile, "apps/web/index.html", "website-marketing")
    assert.equal(htmlRecs.length, 2)

    const mdFile = path.join(tmp, "index.md")
    fs.writeFileSync(mdFile, `---\ntitle: OpenAgents\n---\n# OpenAgents\n\nOne agent workspace.\n`)
    const mdRecs = extractFromMarkdown(mdFile, "apps/web/public/index.md", "website-marketing")
    assert.ok(mdRecs.some((r) => r.text === "One agent workspace."))
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test("CLI supports --json, --max-words gate, and --baseline comparison", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-wordiness-cli-"))
  try {
    const baselinePath = path.join(tmp, "baseline.json")
    const out = execFileSync(process.execPath, [CLI_PATH, "--surface", "desktop-native", "--write-baseline", baselinePath, "--json"], {
      encoding: "utf8"
    })
    const parsed = JSON.parse(out)
    assert.ok(parsed.totals.totalWords > 0)
    assert.ok(fs.existsSync(baselinePath))

    const reportText = execFileSync(
      process.execPath,
      [CLI_PATH, "--surface", "desktop-native", "--baseline", baselinePath],
      { encoding: "utf8" }
    )
    assert.match(reportText, /Baseline Delta: \+0 words \(0\.0%\)/)

    let failed = false
    try {
      execFileSync(process.execPath, [CLI_PATH, "--surface", "desktop-native", "--max-words", "1"], {
        stdio: "pipe"
      })
    } catch {
      failed = true
    }
    assert.equal(failed, true, "--max-words should exit non-zero when budget is exceeded")
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test("runAudit returns non-empty multi-surface repo metrics", () => {
  const report = runAudit()
  assert.ok(report.totals.totalWords > 5000)
  assert.ok(report.surfaces["website-marketing"])
  assert.ok(report.surfaces["web-app"])
  assert.ok(report.surfaces["ui-kit"])
  assert.ok(report.surfaces["desktop-native"])
  assert.ok(report.surfaces["mobile-native"])
})
