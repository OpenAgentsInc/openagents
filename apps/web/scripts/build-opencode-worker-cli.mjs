#!/usr/bin/env node
// Firm reason: 5 (Vite/Rolldown bundler producing standalone opencode-worker-cli.mjs for Cloud Run Linux sandboxes)
/**
 * Bundles `src/sandbox/opencode-worker-cli.ts` into a single standalone Node ESM
 * file (`opencode-worker-cli.mjs`) for Cloud Run sandboxes (`/opt/openagents-bridge`).
 *
 * Usage:
 *   node scripts/build-opencode-worker-cli.mjs [outDir]
 */
import path from "node:path"
import { fileURLToPath } from "node:url"
import { build } from "vite"

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const webRoot = path.resolve(scriptDir, "..")
const repoRoot = path.resolve(webRoot, "../..")
const outDir = path.resolve(process.argv[2] ?? path.join(webRoot, "dist/sandbox"))

await build({
  root: webRoot,
  configFile: false,
  logLevel: "warn",
  resolve: {
    alias: [
      {
        find: "@openagentsinc/effect-acp/transports",
        replacement: path.join(repoRoot, "packages/effect-acp/transports.ts")
      },
      {
        find: "@openagentsinc/effect-acp",
        replacement: path.join(repoRoot, "packages/effect-acp/index.ts")
      }
    ]
  },
  plugins: [
    {
      name: "stub-optional-native-addons",
      enforce: "pre",
      resolveId(id) {
        if (
          id === "ffi-rs" ||
          id.startsWith("@yuuang/") ||
          id === "@silvia-odwyer/photon-node" ||
          id.startsWith("@silvia-odwyer/photon-node/")
        ) {
          return `\0stub:${id}`
        }
        return null
      },
      load(id) {
        if (id.startsWith("\0stub:")) {
          return [
            "export const load = () => {};",
            "export const open = () => {};",
            "export const close = () => {};",
            "export const define = () => ({});",
            "export const DataType = {};",
            "export const PointerType = {};",
            "export const createPointer = () => null;",
            "export const freePointer = () => {};",
            "export const funcConstructor = () => null;",
            "export const isNullPointer = () => true;",
            "export const restorePointer = () => null;",
            "export const unwrapPointer = () => null;",
            "export const wrapPointer = () => null;",
            "export const arrayConstructor = () => null;",
            "export default {};"
          ].join("\n")
        }
        return null
      },
      renderChunk(code) {
        if (code.includes("photon_rs_bg.wasm")) {
          return code.replace(
            /[^\s;,=]+\.resolve\(\s*["']@silvia-odwyer\/photon-node\/photon_rs_bg\.wasm["']\s*\)/g,
            '""'
          )
        }
        return null
      }
    }
  ],
  build: {
    ssr: path.join(webRoot, "src/sandbox/opencode-worker-cli.ts"),
    outDir,
    emptyOutDir: false,
    target: "node22",
    rollupOptions: {
      external: [/^node:/],
      output: {
        entryFileNames: "opencode-worker-cli.mjs",
        format: "es",
        codeSplitting: false,
        banner:
          'import { fileURLToPath as __oa_fileURLToPath } from "node:url"; import { dirname as __oa_dirname } from "node:path"; const __filename = __oa_fileURLToPath(import.meta.url); const __dirname = __oa_dirname(__filename);'
      }
    }
  },
  ssr: {
    noExternal: true
  }
})
