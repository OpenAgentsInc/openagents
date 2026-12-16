import { execFileSync } from "node:child_process"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { describe, expect, it } from "vitest"

const PKG_DIR = path.resolve(import.meta.dirname, "..")

describe("Psionic Code v0.2 Admin Visual Review Sandbox", () => {
  it("generates zero-error true-color HTML gallery for all 43 visual states across wide & narrow viewports (Bun)", () => {
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-visual-review-test-"))
    try {
      execFileSync(
        "bun",
        [
          path.join(PKG_DIR, "scripts", "tui-review-gallery.ts"),
          "--themes",
          "dark,light",
          "--out",
          outDir
        ],
        {
          cwd: PKG_DIR,
          stdio: "pipe",
          timeout: 60_000
        }
      )

      const htmlPath = path.join(outDir, "index.html")
      const manifestPath = path.join(outDir, "manifest.json")
      expect(fs.existsSync(htmlPath)).toBe(true)
      expect(fs.existsSync(manifestPath)).toBe(true)

      const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as {
        readonly storyCount: number
        readonly frames: ReadonlyArray<{
          readonly storyId: string
          readonly themeId: string
          readonly viewportId: string
          readonly nonEmptyLines: number
          readonly error?: string | undefined
        }>
        readonly errors: ReadonlyArray<unknown>
      }

      expect(manifest.storyCount).toBeGreaterThanOrEqual(40)
      expect(manifest.errors).toEqual([])
      expect(manifest.frames.length).toBe(manifest.storyCount * 2 * 2)
      const blankFrames = manifest.frames.filter((f) => f.nonEmptyLines < 2)
      expect(blankFrames).toEqual([])

      const html = fs.readFileSync(htmlPath, "utf8")
      expect(html).toContain("Psionic Code v0.2 — Admin Visual Review Sandbox")
      expect(html).toContain("welcome-card")
      expect(html).toContain("guard-worktree-exit")
      expect(html).toContain("Export Report")
    } finally {
      fs.rmSync(outDir, { recursive: true, force: true })
    }
  })

  it("lists all stories via tui-storybook.ts --list and validates sandbox-session.sh --dry-run", () => {
    const listOut = execFileSync("bun", [path.join(PKG_DIR, "scripts", "tui-storybook.ts"), "--list"], {
      cwd: PKG_DIR,
      encoding: "utf8",
      timeout: 30_000
    })
    expect(listOut).toContain("welcome-card")
    expect(listOut).toContain("context-modal")
    expect(listOut).toContain("guard-bypass-permissions")

    const dryOut = execFileSync("bash", [path.join(PKG_DIR, "scripts", "sandbox-session.sh"), "--dry-run"], {
      cwd: PKG_DIR,
      encoding: "utf8",
      timeout: 30_000
    })
    expect(dryOut).toContain("DRY_RUN_WORKSPACE=")
    expect(dryOut).toContain("DRY_RUN_CONFIG=")
    expect(dryOut).toContain("Suggested Admin Walkthrough:")
  })
})
