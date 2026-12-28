import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { describe, expect } from "vitest"
import {
  auditClaudeRepo,
  DeclaudeAuditReportSchema,
  migrateClaudeRepo
} from "../src/declaude/index.ts"

const safeSegment = gen.constantFrom("api", "web", "core", "billing", "worker", "infra")

function snapshotRepo(root: string): Record<string, string> {
  const out: Record<string, string> = {}
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === ".git") continue
      const full = path.join(dir, entry.name)
      const rel = path.relative(root, full).replaceAll("\\", "/")
      if (entry.isDirectory()) walk(full)
      else if (entry.isFile()) out[rel] = fs.readFileSync(full, "utf8")
    }
  }
  walk(root)
  return out
}

describe("Declaude PBT invariants (@anomaly/tear)", () => {
  propTest(
    "audit schema validity, dry-run zero-mutation, non-destructive apply, and double-apply idempotency",
    property(
      gen.record({
        hasRootClaude: gen.bool(),
        nestedDirs: gen.uniqueArray(safeSegment, { minLength: 0, maxLength: 3 }),
        ruleCount: gen.int({ min: 0, max: 3 }),
        settingsKind: gen.constantFrom("none", "valid-hooks", "malformed", "clean"),
        hasMcp: gen.bool(),
        hasClaudeSkill: gen.bool()
      }),
      async (spec, cx) => {
        cx.collect(`settings:${spec.settingsKind}`)
        const root = fs.mkdtempSync(path.join(os.tmpdir(), "oa-declaude-pbt-"))
        try {
          fs.mkdirSync(path.join(root, ".git"), { recursive: true })
          fs.writeFileSync(path.join(root, ".git", "HEAD"), "ref: refs/heads/main\n", "utf8")

          if (spec.hasRootClaude) {
            fs.writeFileSync(path.join(root, "CLAUDE.md"), "# Root Claude\nFollow repo rules.\n", "utf8")
          }
          for (const sub of spec.nestedDirs) {
            const subDir = path.join(root, "packages", sub)
            fs.mkdirSync(subDir, { recursive: true })
            fs.writeFileSync(path.join(subDir, "CLAUDE.md"), `# ${sub}\nLocal rule.\n`, "utf8")
          }
          for (let i = 0; i < spec.ruleCount; i += 1) {
            const rulesDir = path.join(root, ".claude", "rules")
            fs.mkdirSync(rulesDir, { recursive: true })
            fs.writeFileSync(
              path.join(rulesDir, `rule-${i}.md`),
              `---\npaths:\n  - packages/${i}/**/*.ts\n---\nRule ${i}\n`,
              "utf8"
            )
          }
          if (spec.settingsKind !== "none") {
            fs.mkdirSync(path.join(root, ".claude"), { recursive: true })
            const settingsBody =
              spec.settingsKind === "malformed"
                ? "{ broken json"
                : spec.settingsKind === "valid-hooks"
                  ? JSON.stringify({
                      model: "claude-opus-5.6",
                      hooks: {
                        PreToolUse: [
                          {
                            matcher: "Bash",
                            hooks: [{ type: "command", command: "echo $CLAUDE_PROJECT_DIR && exit 2" }]
                          }
                        ]
                      }
                    })
                  : JSON.stringify({ customKey: true })
            fs.writeFileSync(path.join(root, ".claude", "settings.json"), settingsBody, "utf8")
          }
          if (spec.hasMcp) {
            fs.writeFileSync(
              path.join(root, ".mcp.json"),
              JSON.stringify({
                mcpServers: {
                  demo: { command: "node", args: ["server.js"], env: { API_TOKEN: "${API_TOKEN}" } }
                }
              }),
              "utf8"
            )
          }
          if (spec.hasClaudeSkill) {
            const skillDir = path.join(root, ".claude", "skills", "check")
            fs.mkdirSync(skillDir, { recursive: true })
            fs.writeFileSync(
              path.join(skillDir, "SKILL.md"),
              "---\nname: check\ndescription: Check skill\n---\nRun checks.\n",
              "utf8"
            )
          }

          const before = snapshotRepo(root)

          // 1. Audit report satisfies schema & arithmetic invariants
          const audit = await Effect.runPromise(auditClaudeRepo(root))
          expect(() => Schema.decodeUnknownSync(DeclaudeAuditReportSchema)(audit)).not.toThrow()
          expect(audit.summary.readinessScore).toBeGreaterThanOrEqual(0)
          expect(audit.summary.readinessScore).toBeLessThanOrEqual(100)
          expect(
            audit.summary.readyNative + audit.summary.autoMigratable + audit.summary.manualReview
          ).toBe(audit.summary.totalItems)

          if (spec.settingsKind === "malformed") {
            expect(audit.items.some((i) => i.flags.includes("malformed-json"))).toBe(true)
          }
          if (spec.settingsKind === "valid-hooks") {
            expect(audit.items.some((i) => i.path === ".claude/settings.json#hooks")).toBe(true)
          }

          // 2. Dry-run never mutates any file on disk
          const dryRun = await Effect.runPromise(migrateClaudeRepo(root, { dryRun: true }))
          expect(dryRun.dryRun).toBe(true)
          expect(dryRun.actions.every((a) => !a.changed)).toBe(true)
          expect(snapshotRepo(root)).toEqual(before)

          // 3. Apply never alters or deletes any pre-existing file
          await Effect.runPromise(migrateClaudeRepo(root, { apply: true }))
          const afterFirst = snapshotRepo(root)
          for (const [rel, original] of Object.entries(before)) {
            expect(afterFirst[rel]).toBe(original)
          }

          // 4. Second apply is strictly idempotent (zero changes, identical tree)
          const second = await Effect.runPromise(migrateClaudeRepo(root, { apply: true }))
          expect(second.actions.every((a) => a.kind === "skip" && !a.changed)).toBe(true)
          expect(snapshotRepo(root)).toEqual(afterFirst)
        } finally {
          fs.rmSync(root, { recursive: true, force: true })
        }
      }
    )
  )
})
