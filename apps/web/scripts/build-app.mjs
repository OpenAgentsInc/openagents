import fs from "node:fs/promises"
import path from "node:path"

const outDir = path.join(process.cwd(), "dist", "app")
const appHtml = path.join(outDir, "app.html")
const indexHtml = path.join(outDir, "index.html")
try {
  await fs.access(appHtml)
  await fs.rename(appHtml, indexHtml)
} catch {
  // already named index.html
}
console.log(`build:app emitted @openagentsinc/ui app bundle into ${outDir}`)
