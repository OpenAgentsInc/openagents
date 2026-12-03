import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const srcRoot = path.join(pkgRoot, "src")
const stylesRoot = path.join(pkgRoot, "styles")

function collectTsFiles(dir: string): Array<string> {
  const results: Array<string> = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      results.push(...collectTsFiles(full))
    } else if (entry.isFile() && entry.name.endsWith(".ts")) {
      results.push(full)
    }
  }
  return results
}

function extractStaticImports(source: string): Array<string> {
  const imports: Array<string> = []
  const re = /(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?["']([^"']+)["']/g
  let match: RegExpExecArray | null
  while ((match = re.exec(source)) !== null) {
    if (match[1]) imports.push(match[1])
  }
  return imports
}

function collectTransitiveGraph(entryAbs: string): Set<string> {
  const visited = new Set<string>()
  const queue: Array<string> = [entryAbs]

  while (queue.length > 0) {
    const current = queue.pop()!
    if (visited.has(current)) continue
    visited.add(current)

    if (!fs.existsSync(current) || !current.endsWith(".ts")) continue
    const source = fs.readFileSync(current, "utf8")
    for (const spec of extractStaticImports(source)) {
      if (spec.startsWith(".")) {
        const resolved = path.resolve(path.dirname(current), spec)
        if (fs.existsSync(resolved)) {
          queue.push(resolved)
        } else if (fs.existsSync(`${resolved}.ts`)) {
          queue.push(`${resolved}.ts`)
        }
      } else {
        visited.add(`pkg:${spec}`)
      }
    }
  }
  return visited
}

describe("@openagentsinc/ui package & bundle boundaries", () => {
  it("enforces zero upward app imports anywhere under packages/ui/src", () => {
    const files = collectTsFiles(srcRoot)
    expect(files.length).toBeGreaterThan(80)
    const violations: Array<string> = []
    for (const file of files) {
      const source = fs.readFileSync(file, "utf8")
      for (const spec of extractStaticImports(source)) {
        if (
          spec.startsWith("@openagentsinc/web") ||
          spec.startsWith("@openagentsinc/desktop") ||
          spec.includes("/apps/")
        ) {
          violations.push(`${path.relative(pkgRoot, file)} -> ${spec}`)
        }
      }
    }
    expect(violations).toEqual([])
  })

  it("isolates ghostty .wasm strictly to @openagentsinc/ui/terminal (0 wasm in root/core/primitives/ai/composer)", () => {
    const nonTerminalEntries = [
      "src/index.ts",
      "src/contracts/index.ts",
      "src/tokens/index.ts",
      "src/icons/index.ts",
      "src/dom/index.ts",
      "src/primitives/index.ts",
      "src/ai/index.ts",
      "src/composer/index.ts",
      "src/workbench/index.ts",
      "src/desktop-kit/index.ts",
      "src/voice/index.ts"
    ]
    for (const rel of nonTerminalEntries) {
      const graph = collectTransitiveGraph(path.join(pkgRoot, rel))
      const wasmHits = [...graph].filter((node) => node.includes("ghostty") || node.endsWith(".wasm"))
      expect(wasmHits, `${rel} must not transitively import ghostty/wasm`).toEqual([])
    }
  })

  it("isolates prosemirror-* strictly to @openagentsinc/ui/composer/prosemirror (0 prosemirror in root, ai, primitives & core composer)", () => {
    const nonProseMirrorEntries = [
      "src/index.ts",
      "src/contracts/index.ts",
      "src/tokens/index.ts",
      "src/icons/index.ts",
      "src/dom/index.ts",
      "src/primitives/index.ts",
      "src/ai/index.ts",
      "src/composer/index.ts",
      "src/workbench/index.ts",
      "src/desktop-kit/index.ts",
      "src/voice/index.ts"
    ]
    for (const rel of nonProseMirrorEntries) {
      const graph = collectTransitiveGraph(path.join(pkgRoot, rel))
      const pmHits = [...graph].filter((node) => node.includes("prosemirror"))
      expect(pmHits, `${rel} must not transitively import prosemirror-*`).toEqual([])
    }
  })

  it("ships layered CSS entrypoints with @layer oa.*, no route CSS, and no wildcard exports", () => {
    const pkgJson = JSON.parse(fs.readFileSync(path.join(pkgRoot, "package.json"), "utf8")) as {
      readonly exports: Record<string, unknown>
    }
    const wildcardExports = Object.keys(pkgJson.exports).filter((key) => key.includes("*"))
    expect(wildcardExports, "packages/ui/package.json must not expose wildcard exports").toEqual([])

    const layers = fs.readFileSync(path.join(stylesRoot, "layers.css"), "utf8")
    expect(layers).toContain("oa.reset, oa.tokens, oa.themes")
    expect(layers).toContain("oa.primitives, oa.ai, oa.composer, oa.workbench, oa.utilities")

    for (const routeCss of ["home-countdown.css", "login.css", "public-projects.css"]) {
      expect(
        fs.existsSync(path.join(stylesRoot, routeCss)),
        `${routeCss} belongs in apps/web/src/styles/, not packages/ui/styles/`
      ).toBe(false)
    }

    const indexCss = fs.readFileSync(path.join(stylesRoot, "index.css"), "utf8")
    const bareCss = fs.readFileSync(path.join(stylesRoot, "app.css"), "utf8")
    const mobileCss = fs.readFileSync(path.join(stylesRoot, "mobile.css"), "utf8")

    expect(indexCss).toContain('@import "./layers.css"')
    expect(bareCss).toContain('@import "./layers.css"')
    expect(mobileCss).toContain('@import "./layers.css"')

    expect(bareCss).not.toContain("home-countdown.css")
    expect(bareCss).not.toContain("public-projects.css")
    expect(mobileCss).not.toContain("desktop-kit.css")
    expect(mobileCss).not.toContain("ide-workbench.css")
    expect(mobileCss).not.toContain("desktop-chrome.css")

    const layeredFiles = [
      "base.css",
      "globals.css",
      "variables-primitive.css",
      "variables-semantic.css",
      "variables-components.css",
      "color-themes.css",
      "components.css",
      "ai-elements.css",
      "oa-composer.css",
      "sidebar.css",
      "ide-workbench.css",
      "app-shell.css",
      "desktop-kit.css",
      "desktop-chrome.css"
    ]
    for (const file of layeredFiles) {
      const css = fs.readFileSync(path.join(stylesRoot, file), "utf8")
      expect(css, `${file} must declare @layer oa.*`).toMatch(/@layer\s+oa\./)
    }
    const ideCss = fs.readFileSync(path.join(stylesRoot, "ide-workbench.css"), "utf8")
    expect(ideCss, "ide-workbench.css must not use !important").not.toContain("!important")
  })

  it("enforces zero direct fetch(), localStorage, or app feature-flag imports outside dom/ ports", () => {
    const files = collectTsFiles(srcRoot)
    const violations: Array<string> = []
    for (const file of files) {
      const rel = path.relative(srcRoot, file).replaceAll(path.sep, "/")
      if (rel.startsWith("dom/") || rel.startsWith("terminal/ghostty/")) continue
      const source = fs.readFileSync(file, "utf8")
      if (/(?<![.\w])fetch\s*\(/.test(source) || /\bglobalThis\.fetch\s*\(/.test(source)) {
        violations.push(`${rel}: direct fetch() call (route through dom/httpTransport.ts uiFetch)`)
      }
      if (/\blocalStorage\b/.test(source)) {
        violations.push(`${rel}: direct localStorage access (route through dom/storageAdapter.ts getUiStorage)`)
      }
      if (source.includes("@openagentsinc/shared/workspace-flags.ts")) {
        violations.push(`${rel}: imports app feature flag workspace-flags.ts (accept explicit prop instead)`)
      }
    }
    expect(violations).toEqual([])
  })

  it("enforces zero raw HTML controls (h.button/input/textarea/select) in ai/, desktop-kit/, and workbench/", () => {
    const rawControlRe = /\bh\.(button|input|textarea|select)\b/
    const violations: Array<string> = []
    for (const sub of ["ai", "desktop-kit", "voice", "workbench"]) {
      const dir = path.join(srcRoot, sub)
      if (!fs.existsSync(dir)) continue
      for (const file of collectTsFiles(dir)) {
        const lines = fs.readFileSync(file, "utf8").split("\n")
        for (let idx = 0; idx < lines.length; idx++) {
          const line = lines[idx] ?? ""
          if (rawControlRe.test(line)) {
            violations.push(`${path.relative(pkgRoot, file)}:${idx + 1}: ${line.trim()}`)
          }
        }
      }
    }
    expect(violations, "use primitives/ controls instead of raw h.button/input/textarea/select").toEqual([])
  })
})
