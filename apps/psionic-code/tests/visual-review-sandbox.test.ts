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
          "dark,light,light-ansi",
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
          readonly html: string
          readonly nonEmptyLines: number
          readonly error?: string | undefined
        }>
        readonly errors: ReadonlyArray<unknown>
      }

      expect(manifest.storyCount).toBeGreaterThanOrEqual(40)
      expect(manifest.errors).toEqual([])
      expect(manifest.frames.length).toBe(manifest.storyCount * 3 * 2)
      const blankFrames = manifest.frames.filter((f) => f.nonEmptyLines < 2)
      expect(blankFrames).toEqual([])

      // Automated visual quality invariants across every rendered state & theme
      for (const frame of manifest.frames) {
        const plain = frame.html.replace(/<[^>]+>/g, "")
        expect(plain, `${frame.storyId} literal garbage`).not.toMatch(/\[object Object\]|\bundefined\b|\bNaN\b/)
        expect(plain, `${frame.storyId} row overlap`).not.toContain("⏺ ⎿")
        if (frame.storyId === "shortcut-overlay") {
          expect(plain).not.toMatch(/\b0 active bindings\b/)
        }
        if (frame.storyId === "trust-dialog") {
          expect(plain).toContain("[MCP]")
          expect(plain).toContain("[Hooks]")
        }
        if (frame.themeId.startsWith("light")) {
          // Ensure no white-on-light invisible text spans
          const spanMatches = frame.html.matchAll(/style="([^"]+)">([^<]+)<\/span>/g)
          for (const m of spanMatches) {
            const style = m[1] ?? ""
            const text = (m[2] ?? "").trim()
            if (!text) continue
            const fg = style.match(/color:rgb\((\d+),(\d+),(\d+)\)/)
            const bg = style.match(/background:rgb\((\d+),(\d+),(\d+)\)/)
            if (fg) {
              const [fr, fgC, fb] = [Number(fg[1]), Number(fg[2]), Number(fg[3])]
              const [br, bgC, bb] = bg ? [Number(bg[1]), Number(bg[2]), Number(bg[3])] : [250, 250, 250]
              expect(
                Math.min(fr, fgC, fb) > 220 && Math.min(br, bgC, bb) > 210,
                `Low-contrast white-on-light span in ${frame.storyId} (${frame.themeId}): ${text}`
              ).toBe(false)
            }
          }
        }
      }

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
