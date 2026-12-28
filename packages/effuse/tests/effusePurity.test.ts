/**
 * Static Purity & Client/Server Subpath Isolation Gate (`@openagentsinc/effuse`).
 *
 * Verifies:
 * 1. `packages/effuse/{src,package.json}` has `0` imports or identifier/path references to
 *    `@openagentsinc/coalesce`, `@openagentsinc/shared`, `vendor/coax`, `vendor/psionic`,
 *    `runtime/local/coalesce`, `CoalesceHostPort`, `CoalesceBinaryPort`, `CoalesceSurfacePort`,
 *    `PsionicService`, `OA3E`, `PMU1`, `Zeratul`, `AppleFm`, `.swift`, `.kt`, `Swift`, or `Kotlin`.
 * 2. `packages/effuse/src/index.ts`, `packages/effuse/src/clientValidation.ts`, and
 *    `packages/effuse/src/page/**` have `0` imports from `node:*` and `0` imports from `server`.
 * 3. `packages/effuse/package.json` has `dependencies` strictly limited to `effect`.
 */
import * as fs from "node:fs"
import * as path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const testsDir = path.dirname(fileURLToPath(import.meta.url))
const pkgRoot = path.resolve(testsDir, "..")
const srcRoot = path.join(pkgRoot, "src")

function collectFiles(dir: string): Array<string> {
  const results: Array<string> = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      results.push(...collectFiles(full))
    } else if (entry.isFile() && /\.(ts|tsx|mts|cts|js|mjs|json)$/.test(entry.name)) {
      results.push(full)
    }
  }
  return results.sort((a, b) => a.localeCompare(b))
}

const FORBIDDEN_PATTERNS: ReadonlyArray<{ readonly label: string; readonly regex: RegExp }> = [
  { label: "@openagentsinc/coalesce", regex: /@openagentsinc\/coalesce\b/ },
  { label: "@openagentsinc/shared", regex: /@openagentsinc\/shared\b/ },
  { label: "vendor/coax", regex: /vendor\/coax\b/ },
  { label: "vendor/psionic", regex: /vendor\/psionic\b/ },
  { label: "runtime/local/coalesce", regex: /runtime\/local\/coalesce\b/ },
  { label: "CoalesceHostPort", regex: /\bCoalesceHostPort\b/ },
  { label: "CoalesceBinaryPort", regex: /\bCoalesceBinaryPort\b/ },
  { label: "CoalesceSurfacePort", regex: /\bCoalesceSurfacePort\b/ },
  { label: "PsionicService", regex: /\bPsionicService\b/ },
  { label: "OA3E", regex: /\bOA3E\b|\boa3e\b/ },
  { label: "PMU1", regex: /\bPMU1\b|\bpmu1\b/ },
  { label: "Zeratul", regex: /\bZeratul\b/ },
  { label: "AppleFm", regex: /\bAppleFm\b/ },
  { label: ".swift", regex: /\.swift\b/ },
  { label: ".kt", regex: /\.kt\b/ },
  { label: "Swift", regex: /\bSwift\b/ },
  { label: "Kotlin", regex: /\bKotlin\b/ }
]

describe("@openagentsinc/effuse Zero-Coax / Zero-Psionic / Zero-Coalesce Purity & Client Isolation", () => {
  it("contains 0 forbidden Coalesce/Shared/Coax/Psionic/Native references across packages/effuse/{src,package.json}", () => {
    const pkgJsonPath = path.join(pkgRoot, "package.json")
    const srcFiles = collectFiles(srcRoot)
    expect(srcFiles.length).toBeGreaterThanOrEqual(40)

    const allAudited = [pkgJsonPath, ...srcFiles]
    const violations: Array<string> = []

    for (const filePath of allAudited) {
      const rel = path.relative(pkgRoot, filePath)
      const content = fs.readFileSync(filePath, "utf8")
      for (const rule of FORBIDDEN_PATTERNS) {
        const match = rule.regex.exec(content)
        if (match) {
          violations.push(`${rel}: matched forbidden ${rule.label} ("${match[0]}")`)
        }
      }
    }

    expect(violations).toEqual([])

    const pkgJson = JSON.parse(fs.readFileSync(pkgJsonPath, "utf8")) as {
      readonly dependencies?: Record<string, string>
    }
    expect(Object.keys(pkgJson.dependencies ?? {})).toEqual(["effect"])

    const readme = fs.readFileSync(path.join(pkgRoot, "README.md"), "utf8")
    expect(readme).toContain("Disambiguation:")
    expect(readme).toContain("docs/mobile/effect-native-audit.md")
  })

  it("enforces 0 node:* imports and 0 server imports in client entrypoints (src/index.ts, src/clientValidation.ts, src/liveClient.ts, src/rpcClient.ts, src/page/**)", () => {
    const clientFiles = [
      path.join(srcRoot, "index.ts"),
      path.join(srcRoot, "clientValidation.ts"),
      path.join(srcRoot, "liveClient.ts"),
      path.join(srcRoot, "rpcClient.ts"),
      ...collectFiles(path.join(srcRoot, "page"))
    ]
    expect(clientFiles.length).toBeGreaterThanOrEqual(4)

    const importFromRegex =
      /\b(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']\s*\)/g

    const clientViolations: Array<string> = []
    for (const filePath of clientFiles) {
      const rel = path.relative(pkgRoot, filePath)
      const source = fs.readFileSync(filePath, "utf8")
      for (const match of source.matchAll(importFromRegex)) {
        const spec = match[1] ?? match[2] ?? ""
        if (spec.startsWith("node:")) {
          clientViolations.push(`${rel}: forbidden node:* import "${spec}"`)
        }
        if (
          spec === "./server" ||
          spec.startsWith("./server/") ||
          spec === "../server" ||
          spec.startsWith("../server/")
        ) {
          clientViolations.push(`${rel}: forbidden server import "${spec}"`)
        }
      }
    }

    expect(clientViolations).toEqual([])
  })
})
