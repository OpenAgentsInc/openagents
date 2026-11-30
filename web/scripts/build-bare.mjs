import fs from "node:fs/promises"
import path from "node:path"

const outDir = path.join(process.cwd(), "dist", "bare")
const bareHtml = path.join(outDir, "bare.html")
const indexHtml = path.join(outDir, "index.html")
try {
  await fs.access(bareHtml)
  await fs.rename(bareHtml, indexHtml)
} catch {
  // already named index.html
}
console.log(`build:bare emitted bare @effect/ui bundle into ${outDir}`)
