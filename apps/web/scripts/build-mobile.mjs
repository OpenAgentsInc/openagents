import crypto from "node:crypto"
import fs from "node:fs/promises"
import path from "node:path"

const root = process.cwd()
const outDir = path.join(root, "dist", "mobile")

const mobileHtml = path.join(outDir, "mobile.html")
const indexHtml = path.join(outDir, "index.html")
try {
  await fs.access(mobileHtml)
  await fs.rename(mobileHtml, indexHtml)
} catch {
  // already named index.html
}

const walk = async (dir) => {
  const entries = await fs.readdir(dir, { withFileTypes: true })
  const out = []
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      out.push(...(await walk(full)))
    } else if (entry.isFile() && entry.name !== "manifest.json") {
      out.push(full)
    }
  }
  return out.sort()
}

const files = await walk(outDir)
const manifestFiles = {}
let totalBytes = 0
let emittedCount = 0
for (const file of files) {
  // iOS apps/openagents-ios/check.sh forbids .wasm assets inside the app bundle.
  if (file.endsWith(".wasm")) {
    await fs.unlink(file)
    continue
  }
  const rel = path.relative(outDir, file).split(path.sep).join("/")
  const buf = await fs.readFile(file)
  totalBytes += buf.byteLength
  emittedCount += 1
  manifestFiles[rel] = {
    bytes: buf.byteLength,
    sha256: crypto.createHash("sha256").update(buf).digest("hex")
  }
}

const manifest = {
  schema: "oa.mobile.webui.manifest.v1",
  builtAt: new Date().toISOString(),
  totalBytes,
  files: manifestFiles
}

await fs.writeFile(
  path.join(outDir, "manifest.json"),
  `${JSON.stringify(manifest, null, 2)}\n`,
  "utf8"
)

console.log(
  `build:mobile emitted ${emittedCount} files (${(totalBytes / 1024).toFixed(1)} KB) into dist/mobile/`
)
