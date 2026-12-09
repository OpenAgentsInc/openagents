#!/usr/bin/env node
// Firm reason: 5 (Vite/Rolldown bundler & freshness verifier producing standalone public CLIs from strict TypeScript, #14322).
/**
 * Deterministic standalone CLI/daemon bundler for `apps/web/public/`:
 *   - `src/standalone/desktop-host-bridge.ts` -> `public/desktop-host-bridge.mjs`
 *   - `src/standalone/openagents-mcp.ts`      -> `public/openagents-mcp.mjs`
 *   - `src/standalone/oa-desktop.ts`          -> `public/oa-desktop.cjs`
 *   - `src/standalone/oa-chats.ts`            -> `public/oa-chats.cjs`
 *   - `src/standalone/oa-mcp.ts`              -> `public/oa-mcp.cjs`
 *   - `src/standalone/oa-pro.ts`              -> `public/oa-pro.cjs`
 *
 * Usage:
 *   node scripts/build-standalone-clis.mjs          # Build & write artifacts into apps/web/public/
 *   node scripts/build-standalone-clis.mjs --check  # Verify apps/web/public/* are byte-for-byte fresh
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { build } from "vite"

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const webRoot = path.resolve(scriptDir, "..")
const publicDir = path.join(webRoot, "public")
const checkOnly = process.argv.slice(2).includes("--check")

const TARGETS = [
  {
    entry: "src/standalone/desktop-host-bridge.ts",
    outFile: "desktop-host-bridge.mjs",
    format: "es",
    header:
      "#!/usr/bin/env node\n// Firm reason: 6 (Bundled standalone desktop-host-bridge daemon from strict TypeScript source, #14322).",
    footer: ""
  },
  {
    entry: "src/standalone/openagents-mcp.ts",
    outFile: "openagents-mcp.mjs",
    format: "es",
    header:
      "#!/usr/bin/env node\n// Firm reason: 6 (Bundled standalone openagents-mcp stdio server from strict TypeScript source, #14322).",
    footer: ""
  },
  {
    entry: "src/standalone/oa-desktop.ts",
    outFile: "oa-desktop.cjs",
    format: "cjs",
    header:
      "#!/usr/bin/env node\n// Firm reason: 6 (Bundled standalone oa-desktop CLI from strict TypeScript source, #14322).",
    footer: [
      'if (typeof require === "function" && typeof module === "object" && require.main === module) {',
      "  exports.runCli(process.argv.slice(2))",
      "    .then((code) => process.exit(code))",
      "    .catch((err) => {",
      '      process.stderr.write(`oa-desktop error: ${err instanceof Error ? err.message : String(err)}\\n`);',
      "      process.exit(1);",
      "    });",
      "}"
    ].join("\n")
  },
  {
    entry: "src/standalone/oa-chats.ts",
    outFile: "oa-chats.cjs",
    format: "cjs",
    header:
      "#!/usr/bin/env node\n// Firm reason: 6 (Bundled standalone oa-chats CLI from strict TypeScript source, #14322).",
    footer: [
      'if (typeof require === "function" && typeof module === "object" && require.main === module) {',
      "  exports.runCli(process.argv.slice(2))",
      "    .then((code) => process.exit(code))",
      "    .catch((err) => {",
      '      process.stderr.write(`oa-chats error: ${err instanceof Error ? err.message : String(err)}\\n`);',
      "      process.exit(1);",
      "    });",
      "}"
    ].join("\n")
  },
  {
    entry: "src/standalone/oa-mcp.ts",
    outFile: "oa-mcp.cjs",
    format: "cjs",
    header:
      "#!/usr/bin/env node\n// Firm reason: 6 (Bundled standalone oa-mcp CLI from strict TypeScript source, #14322).",
    footer: [
      'if (typeof require === "function" && typeof module === "object" && require.main === module) {',
      "  exports.runCli(process.argv.slice(2))",
      "    .then((code) => { process.exitCode = code; })",
      "    .catch((err) => {",
      '      process.stderr.write(`${err instanceof Error ? err.message : String(err)}\\n`);',
      "      process.exitCode = 1;",
      "    });",
      "}"
    ].join("\n")
  },
  {
    entry: "src/standalone/oa-pro.ts",
    outFile: "oa-pro.cjs",
    format: "cjs",
    header:
      "#!/usr/bin/env node\n// Firm reason: 6 (Bundled standalone oa-pro CLI from strict TypeScript source, #14383).",
    footer: [
      'if (typeof require === "function" && typeof module === "object" && require.main === module) {',
      "  exports.runCli(process.argv.slice(2))",
      "    .then((code) => { process.exitCode = code; })",
      "    .catch((err) => {",
      '      process.stderr.write(`${err instanceof Error ? err.message : String(err)}\\n`);',
      "      process.exitCode = 1;",
      "    });",
      "}"
    ].join("\n")
  }
]

const normalizeEmittedBundle = (rawCode, header, footer) => {
  const withoutShebang = rawCode
    .replace(/^#!.*\r?\n/, "")
    .replace(/\r\n/g, "\n")
    .replace(/\{\n\t+type: "array",\n\t+items: \{ type: "([a-z]+)" \}\n\t+\}/g, '{ type: "array", items: { type: "$1" } }')
    .replace(/\{\n\t+(readOnlyHint: (?:true|false)),\n\t+(destructiveHint: (?:true|false)),\n\t+(idempotentHint: (?:true|false)),\n\t+(openWorldHint: (?:true|false))\n\t+\}/g, "{ $1, $2, $3, $4 }")
    .trim()
  const parts = [header, withoutShebang]
  if (footer) parts.push(footer)
  return `${parts.join("\n")}\n`
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-standalone-clis-"))

try {
  const builtOutputs = new Map()

  for (const target of TARGETS) {
    await build({
      root: webRoot,
      configFile: false,
      logLevel: "error",
      build: {
        ssr: path.join(webRoot, target.entry),
        outDir: tmpDir,
        emptyOutDir: false,
        target: "node24",
        minify: false,
        sourcemap: false,
        rollupOptions: {
          external: [/^node:/, "convex/browser", "convex/server"],
          output: {
            entryFileNames: target.outFile,
            format: target.format,
            codeSplitting: false,
            comments: false
          }
        }
      },
      ssr: {
        noExternal: true
      }
    })

    const rawBuilt = fs.readFileSync(path.join(tmpDir, target.outFile), "utf8")
    const normalized = normalizeEmittedBundle(rawBuilt, target.header, target.footer)
    builtOutputs.set(target.outFile, Buffer.from(normalized, "utf8"))
  }

  if (checkOnly) {
    const stale = []
    for (const target of TARGETS) {
      const destPath = path.join(publicDir, target.outFile)
      const expected = builtOutputs.get(target.outFile)
      if (!fs.existsSync(destPath)) {
        stale.push(`${target.outFile} (missing)`)
        continue
      }
      const actual = fs.readFileSync(destPath)
      if (!actual.equals(expected)) {
        stale.push(`${target.outFile} (out of date)`)
      }
    }
    if (stale.length > 0) {
      console.error(
        `check:standalone FAILED — stale standalone CLI artifacts in apps/web/public/:\n  - ${stale.join("\n  - ")}\nRun \`pnpm --dir apps/web run build:standalone\` to regenerate.`
      )
      process.exit(1)
    }
    console.log(
      `check:standalone passed (${TARGETS.length} standalone CLI bundles byte-for-byte fresh)`
    )
  } else {
    fs.mkdirSync(publicDir, { recursive: true })
    for (const target of TARGETS) {
      const destPath = path.join(publicDir, target.outFile)
      const buf = builtOutputs.get(target.outFile)
      fs.writeFileSync(destPath, buf, { mode: 0o755 })
      fs.chmodSync(destPath, 0o755)
      const lines = buf.toString("utf8").split("\n").length - 1
      console.log(`Built public/${target.outFile} (${lines} lines, ${buf.byteLength} bytes)`)
    }
  }
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true })
}
