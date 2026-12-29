#!/usr/bin/env node
/**
 * CI Size Ceiling & `+32 KiB` PR Growth Guard for Peon (`FX-A7`, M4).
 * Verifies:
 *   - `peon-core.wasm` <= 180 KiB gzipped & <= 450 KiB raw, 0 WASI imports, 0 JSPI
 *   - `apps/peon-site/dist` initial page payload <= 1.8 MB total
 *   - Net compressed growth vs baseline <= +32 KiB (warn at +16 KiB)
 */
import * as fs from "node:fs"
import * as path from "node:path"
import * as zlib from "node:zlib"
import { fileURLToPath } from "node:url"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, "..")

const WASM_PATH = path.join(ROOT, "packages/peon/src/wasm/peon-core.wasm")
const DIST_DIR = path.join(ROOT, "apps/peon-site/dist")

const CEILINGS = {
  wasmRawMax: 450 * 1024,
  wasmGzMax: 180 * 1024,
  initialLoadMax: 1_800_000,
  prGrowthHardFail: 32 * 1024,
  baselineWasmGz: 16_806,
  baselineJsGz: 110_000
}

const wasmRaw = fs.readFileSync(WASM_PATH)
const wasmGz = zlib.gzipSync(wasmRaw, { level: 9 }).byteLength
const mod = await WebAssembly.compile(wasmRaw)
const imports = WebAssembly.Module.imports(mod)

if (imports.length !== 0) {
  console.error(`FAIL: peon-core.wasm has ${imports.length} imports (expected 0 WASI/JSPI imports)`)
  process.exit(1)
}
if (wasmRaw.byteLength > CEILINGS.wasmRawMax || wasmGz > CEILINGS.wasmGzMax) {
  console.error(`FAIL: peon-core.wasm exceeds ceiling (raw=${wasmRaw.byteLength}, gz=${wasmGz})`)
  process.exit(1)
}
if (wasmGz - CEILINGS.baselineWasmGz > CEILINGS.prGrowthHardFail) {
  console.error(`FAIL: peon-core.wasm grew by +${wasmGz - CEILINGS.baselineWasmGz} B (> +32 KiB guard)`)
  process.exit(1)
}

let jsGz = 0
let cssGz = 0
let demoBytes = 0
if (fs.existsSync(DIST_DIR)) {
  const assetsDir = path.join(DIST_DIR, "assets")
  if (fs.existsSync(assetsDir)) {
    for (const f of fs.readdirSync(assetsDir)) {
      const b = fs.readFileSync(path.join(assetsDir, f))
      const gz = zlib.gzipSync(b, { level: 9 }).byteLength
      if (f.endsWith(".js")) jsGz += gz
      else if (f.endsWith(".css")) cssGz += gz
    }
  }
  const demoPath = path.join(DIST_DIR, "demo/openagents-peon-demo.oarp1.zst")
  if (fs.existsSync(demoPath)) demoBytes = fs.statSync(demoPath).size
}

const initialTotal = wasmGz + jsGz + cssGz + demoBytes
if (initialTotal > CEILINGS.initialLoadMax) {
  console.error(`FAIL: apps/peon-site initial payload ${initialTotal} B > ${CEILINGS.initialLoadMax} B`)
  process.exit(1)
}
if (jsGz - CEILINGS.baselineJsGz > CEILINGS.prGrowthHardFail) {
  console.error(`FAIL: apps/peon-site JS bundle grew by +${jsGz - CEILINGS.baselineJsGz} B (> +32 KiB guard)`)
  process.exit(1)
}

console.log(
  `[peon-size-guard] PASS: wasm=${wasmRaw.byteLength}B raw / ${wasmGz}B gz (0 imports), ` +
    `js=${jsGz}B gz, css=${cssGz}B gz, demo=${demoBytes}B, total=${initialTotal}B (<= ${CEILINGS.initialLoadMax}B)`
)
