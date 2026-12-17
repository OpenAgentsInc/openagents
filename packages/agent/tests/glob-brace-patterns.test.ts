import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Effect } from "effect"
import { describe, expect, it } from "vitest"
import { createWorkspaceTools, globToRegExp } from "../src/tools/workspaceTools.ts"

describe("globToRegExp & glob tool brace expansion (#14787)", () => {
  describe("globToRegExp", () => {
    it("expands brace alternatives containing path separators (/)", () => {
      const rx = globToRegExp("{AGENTS.md,INVARIANTS.md,docs/REPO-MAP.md,README.md}")
      expect(rx.test("AGENTS.md")).toBe(true)
      expect(rx.test("INVARIANTS.md")).toBe(true)
      expect(rx.test("docs/REPO-MAP.md")).toBe(true)
      expect(rx.test("README.md")).toBe(true)

      expect(rx.test("docs/OTHER.md")).toBe(false)
      expect(rx.test("subdir/AGENTS.md")).toBe(false)
      expect(rx.test("packages/agent/README.md")).toBe(false)
    })

    it("supports *, **, **/, and ? wildcards inside brace alternatives with /", () => {
      const pkgRx = globToRegExp("{apps/*/package.json,packages/*/package.json}")
      expect(pkgRx.test("apps/web/package.json")).toBe(true)
      expect(pkgRx.test("apps/desktop/package.json")).toBe(true)
      expect(pkgRx.test("packages/agent/package.json")).toBe(true)
      expect(pkgRx.test("packages/ui/package.json")).toBe(true)
      expect(pkgRx.test("apps/web/nested/package.json")).toBe(false)
      expect(pkgRx.test("vendor/coax/package.json")).toBe(false)

      const deepRx = globToRegExp("{apps/**/package.json,packages/*/src/?.ts}")
      expect(deepRx.test("apps/package.json")).toBe(true)
      expect(deepRx.test("apps/web/package.json")).toBe(true)
      expect(deepRx.test("apps/web/sub/package.json")).toBe(true)
      expect(deepRx.test("packages/agent/src/a.ts")).toBe(true)
      expect(deepRx.test("packages/agent/src/ab.ts")).toBe(false)
    })

    it("supports nested brace groups and multiple brace groups", () => {
      const nested = globToRegExp(
        "{apps/{web,desktop}/package.json,packages/{agent,ui}/src/*.{ts,tsx}}"
      )
      expect(nested.test("apps/web/package.json")).toBe(true)
      expect(nested.test("apps/desktop/package.json")).toBe(true)
      expect(nested.test("apps/ios/package.json")).toBe(false)
      expect(nested.test("packages/agent/src/index.ts")).toBe(true)
      expect(nested.test("packages/ui/src/Button.tsx")).toBe(true)
      expect(nested.test("packages/ui/src/Button.css")).toBe(false)
    })

    it("supports empty alternatives and escapes regex metacharacters inside braces", () => {
      const optionalSuffix = globToRegExp("config/app{,.local}.json")
      expect(optionalSuffix.test("config/app.json")).toBe(true)
      expect(optionalSuffix.test("config/app.local.json")).toBe(true)
      expect(optionalSuffix.test("config/app.prod.json")).toBe(false)

      const specialChars = globToRegExp("{routes/[id]/page.tsx,utils/a+b(1).ts}")
      expect(specialChars.test("routes/[id]/page.tsx")).toBe(true)
      expect(specialChars.test("utils/a+b(1).ts")).toBe(true)
      expect(specialChars.test("routes/x/page.tsx")).toBe(false)
    })

    it("handles malformed, unclosed, empty, stray, and excessively nested braces safely", () => {
      const unclosed = globToRegExp("{a,b/c")
      expect(unclosed.test("{a,b/c")).toBe(true)
      expect(unclosed.test("a")).toBe(false)

      const strayClose = globToRegExp("a,b/c}")
      expect(strayClose.test("a,b/c}")).toBe(true)

      const empty = globToRegExp("foo/{}/bar.ts")
      expect(empty.test("foo/{}/bar.ts")).toBe(true)
      expect(empty.test("foo//bar.ts")).toBe(false)

      const partiallyUnclosed = globToRegExp("{outer,{a,b/c}")
      expect(partiallyUnclosed.test("{outer,a")).toBe(true)
      expect(partiallyUnclosed.test("{outer,b/c")).toBe(true)
      expect(partiallyUnclosed.test("outer")).toBe(false)

      const extraClose = globToRegExp("{a,b}}")
      expect(extraClose.test("a}")).toBe(true)
      expect(extraClose.test("b}")).toBe(true)

      const deepUnclosed = "{".repeat(64) + "a"
      expect(() => globToRegExp(deepUnclosed)).not.toThrow()
      expect(globToRegExp(deepUnclosed).test(deepUnclosed)).toBe(true)

      const deepBalanced = "{".repeat(40) + "a,b" + "}".repeat(40)
      expect(() => globToRegExp(deepBalanced)).not.toThrow()
    })
  })

  describe("glob workspace tool end-to-end (rg and pure-JS fallback)", () => {
    it("matches brace patterns containing / and nested braces in both rg and fallback modes", async () => {
      const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-14787-glob-"))
      const tools = new Map(createWorkspaceTools().map((t) => [t.name, t]))
      const glob = tools.get("glob")!

      try {
        const filesToCreate = [
          "AGENTS.md",
          "INVARIANTS.md",
          "README.md",
          "docs/REPO-MAP.md",
          "docs/OTHER.md",
          "subdir/AGENTS.md",
          "apps/web/package.json",
          "apps/desktop/package.json",
          "apps/web/nested/package.json",
          "packages/agent/package.json",
          "packages/ui/package.json",
          "packages/agent/src/index.ts",
          "packages/ui/src/Button.tsx",
          "vendor/coax/package.json"
        ]
        for (const rel of filesToCreate) {
          const abs = path.join(wsDir, rel)
          fs.mkdirSync(path.dirname(abs), { recursive: true })
          fs.writeFileSync(abs, `// ${rel}\n`, "utf8")
        }

        for (const disableRipgrepForGlob of [false, true]) {
          const ctx = {
            cwd: wsDir,
            sessionId: "glob-14787",
            agentId: "a1",
            disableRipgrepForGlob
          }

          const docsRes = await Effect.runPromise(
            glob.executeRaw(
              JSON.stringify({
                pattern: "{AGENTS.md,INVARIANTS.md,docs/REPO-MAP.md,README.md}"
              }),
              ctx
            )
          )
          expect(docsRes.ok).toBe(true)
          const docsMatches = docsRes.content.split("\n").slice(1).sort()
          expect(docsMatches).toEqual([
            "AGENTS.md",
            "INVARIANTS.md",
            "README.md",
            "docs/REPO-MAP.md"
          ])

          const pkgRes = await Effect.runPromise(
            glob.executeRaw(
              JSON.stringify({
                pattern: "{apps/*/package.json,packages/*/package.json}"
              }),
              ctx
            )
          )
          expect(pkgRes.ok).toBe(true)
          const pkgMatches = pkgRes.content.split("\n").slice(1).sort()
          expect(pkgMatches).toEqual([
            "apps/desktop/package.json",
            "apps/web/package.json",
            "packages/agent/package.json",
            "packages/ui/package.json"
          ])

          const nestedRes = await Effect.runPromise(
            glob.executeRaw(
              JSON.stringify({
                pattern: "{apps/{web,desktop}/package.json,packages/{agent,ui}/src/*.{ts,tsx}}"
              }),
              ctx
            )
          )
          expect(nestedRes.ok).toBe(true)
          const nestedMatches = nestedRes.content.split("\n").slice(1).sort()
          expect(nestedMatches).toEqual([
            "apps/desktop/package.json",
            "apps/web/package.json",
            "packages/agent/src/index.ts",
            "packages/ui/src/Button.tsx"
          ])

          const unclosedRes = await Effect.runPromise(
            glob.executeRaw(
              JSON.stringify({
                pattern: "{AGENTS.md,docs/REPO-MAP.md"
              }),
              ctx
            )
          )
          expect(unclosedRes.ok).toBe(true)
          expect(unclosedRes.content).toContain("No files matched")
        }
      } finally {
        fs.rmSync(wsDir, { recursive: true, force: true })
      }
    })
  })
})
