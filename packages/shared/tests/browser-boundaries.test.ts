// Firm reason: 6 (Approved packages/shared TypeScript Effect v4 workspace exception #14321)
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const srcRoot = path.join(pkgRoot, "src")
const nodeSubdir = path.join(srcRoot, "node")
const testingSubdir = path.join(srcRoot, "testing")

const BARE_NODE_BUILTINS = new Set([
  "assert",
  "buffer",
  "child_process",
  "cluster",
  "crypto",
  "dgram",
  "dns",
  "events",
  "fs",
  "fs/promises",
  "http",
  "http2",
  "https",
  "inspector",
  "module",
  "net",
  "os",
  "path",
  "path/posix",
  "path/win32",
  "perf_hooks",
  "process",
  "readline",
  "repl",
  "stream",
  "stream/promises",
  "stream/web",
  "timers",
  "timers/promises",
  "tls",
  "tty",
  "url",
  "util",
  "v8",
  "vm",
  "wasi",
  "worker_threads",
  "zlib"
])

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
  return results.sort()
}

function extractModuleSpecifiers(source: string): Array<string> {
  const specs: Array<string> = []
  const staticRe = /(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?["']([^"']+)["']/g
  let match: RegExpExecArray | null
  while ((match = staticRe.exec(source)) !== null) {
    if (match[1]) specs.push(match[1])
  }
  const dynamicRe = /(?:import|require)\s*\(\s*["']([^"']+)["']\s*\)/g
  while ((match = dynamicRe.exec(source)) !== null) {
    if (match[1]) specs.push(match[1])
  }
  return specs
}

describe("@openagentsinc/shared isomorphic browser & package boundaries", () => {
  it("enforces zero node:* or Node built-in imports in all non-src/node/ modules", () => {
    const allFiles = collectTsFiles(srcRoot)
    const browserFiles = allFiles.filter(
      (file) =>
        file !== nodeSubdir &&
        !file.startsWith(`${nodeSubdir}${path.sep}`) &&
        file !== testingSubdir &&
        !file.startsWith(`${testingSubdir}${path.sep}`) &&
        !file.endsWith(".test.ts") &&
        !file.endsWith(".tear.ts")
    )
    expect(browserFiles.length).toBeGreaterThan(70)

    const violations: Array<string> = []
    for (const file of browserFiles) {
      const rel = path.relative(pkgRoot, file).replaceAll(path.sep, "/")
      const source = fs.readFileSync(file, "utf8")
      for (const spec of extractModuleSpecifiers(source)) {
        if (spec.startsWith("node:") || BARE_NODE_BUILTINS.has(spec)) {
          violations.push(`${rel} -> ${spec}`)
        }
        if (spec.startsWith("./node/") || spec.includes("/node/")) {
          violations.push(`${rel} imports Node-only subpath ${spec}`)
        }
        if (spec.startsWith("./testing/") || spec.includes("/testing/")) {
          violations.push(`${rel} imports test-only subpath ${spec}`)
        }
      }
    }

    expect(
      violations,
      "Browser-reachable @openagentsinc/shared modules must never import node:* built-ins or ./node/* modules"
    ).toEqual([])
  })

  it("enforces zero Node Buffer usage inside isomorphic crypto/ATIF/Schnorr modules", () => {
    for (const rel of ["src/sha256.ts", "src/atif-traces.ts", "src/nip-schnorr.ts"]) {
      const source = fs.readFileSync(path.join(pkgRoot, rel), "utf8")
      const codeLines = source
        .split("\n")
        .filter((line) => !line.trimStart().startsWith("//") && !line.trimStart().startsWith("*"))
        .join("\n")
      expect(codeLines, `${rel} must not reference Node Buffer global`).not.toMatch(/\bBuffer\b/)
    }
  })

  it("isolates Node-only helpers under src/node/ and declares explicit ./node/* subpath exports", () => {
    const expectedNodeFiles = [
      "desktop-chat-history.ts",
      "inference-compression.ts",
      "notify-relay-node.ts"
    ]
    for (const file of expectedNodeFiles) {
      expect(
        fs.existsSync(path.join(nodeSubdir, file)),
        `src/node/${file} must exist`
      ).toBe(true)
      expect(
        fs.existsSync(path.join(srcRoot, file)),
        `src/${file} must not remain at root of src/`
      ).toBe(false)
    }

    const pkgJson = JSON.parse(fs.readFileSync(path.join(pkgRoot, "package.json"), "utf8")) as {
      readonly exports: Record<string, string>
    }
    expect(pkgJson.exports["./node/*"]).toBe("./src/node/*.ts")
    expect(pkgJson.exports["./node/*.ts"]).toBe("./src/node/*.ts")
  })

  it("enforces zero upward imports to apps or higher-layer workspace packages", () => {
    const allowedLowerLayerPackages = new Set(["@openagentsinc/app-contracts"])
    const allFiles = collectTsFiles(srcRoot)
    const violations: Array<string> = []
    for (const file of allFiles) {
      const rel = path.relative(pkgRoot, file).replaceAll(path.sep, "/")
      const source = fs.readFileSync(file, "utf8")
      for (const spec of extractModuleSpecifiers(source)) {
        const pkgBase = spec.startsWith("@openagentsinc/")
          ? spec.split("/").slice(0, 2).join("/")
          : null
        if (
          (pkgBase !== null && !allowedLowerLayerPackages.has(pkgBase)) ||
          spec.includes("/apps/") ||
          spec.includes("/packages/")
        ) {
          violations.push(`${rel} -> ${spec}`)
        }
      }
    }
    expect(violations).toEqual([])
  })
})
