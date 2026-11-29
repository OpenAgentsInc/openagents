import crypto from "node:crypto"
import fs from "node:fs/promises"
import path from "node:path"

const root = process.cwd()
const outDir = path.join(root, "dist", "desktop")

const desktopHtml = path.join(outDir, "desktop.html")
const indexHtml = path.join(outDir, "index.html")
try {
  await fs.access(desktopHtml)
  await fs.rename(desktopHtml, indexHtml)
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
for (const file of files) {
  const rel = path.relative(outDir, file).split(path.sep).join("/")
  const buf = await fs.readFile(file)
  totalBytes += buf.byteLength
  manifestFiles[rel] = {
    bytes: buf.byteLength,
    sha256: crypto.createHash("sha256").update(buf).digest("hex")
  }
}

const manifest = {
  schema: "oa.desktop.webui.manifest.v1",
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
  `build:desktop emitted ${files.length} files (${(totalBytes / 1024).toFixed(1)} KB) into dist/desktop/`
)
