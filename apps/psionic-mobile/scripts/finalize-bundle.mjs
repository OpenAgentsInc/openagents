import crypto from "node:crypto"
import fs from "node:fs/promises"
import path from "node:path"
import { computeMobileRuntimeFingerprint, hasForbiddenOtaExtension } from "./pmu1-format.mjs"

const root = process.cwd()
const repoRoot = path.resolve(root, "../..")
const outDir = path.join(root, "dist")

// Strict OpenAgents API-only CSP: zero direct Google/Vertex/third-party font endpoints.
const PSIONIC_MOBILE_CSP = [
  "default-src 'self' psionic: https://appassets.psionic.openagents.com",
  "script-src 'self' psionic: https://appassets.psionic.openagents.com",
  "style-src 'self' psionic: https://appassets.psionic.openagents.com 'unsafe-inline'",
  "img-src 'self' psionic: https://appassets.psionic.openagents.com data: blob: https: http:",
  "media-src 'self' psionic: https://appassets.psionic.openagents.com data: blob: https: http:",
  "font-src 'self' psionic: https://appassets.psionic.openagents.com data:",
  "connect-src 'self' psionic: psionic://app https://appassets.psionic.openagents.com https://openagents.com wss://openagents.com https://staging.openagents.com wss://staging.openagents.com",
  "object-src 'none'",
  "base-uri 'self' psionic: https://appassets.psionic.openagents.com",
  "form-action 'self'"
].join("; ")

const indexHtml = path.join(outDir, "index.html")
const rawHtml = await fs.readFile(indexHtml, "utf8")
if (!rawHtml.includes('http-equiv="Content-Security-Policy"')) {
  const headMatch = /<head>/i.exec(rawHtml)
  if (!headMatch) {
    throw new Error(`finalize-bundle: missing <head> in ${indexHtml}`)
  }
  const insertAt = headMatch.index + headMatch[0].length
  const cspMetaTag = `\n    <meta http-equiv="Content-Security-Policy" content="${PSIONIC_MOBILE_CSP}" />`
  await fs.writeFile(
    indexHtml,
    `${rawHtml.slice(0, insertAt)}${cspMetaTag}${rawHtml.slice(insertAt)}`,
    "utf8"
  )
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
  if (hasForbiddenOtaExtension(file)) {
    throw new Error(`finalize-bundle: forbidden binary artifact in WebUI bundle: ${file}`)
  }
  const rel = path.relative(outDir, file).split(path.sep).join("/")
  const buf = await fs.readFile(file)
  if (file.endsWith(".css")) {
    const cssText = buf.toString("utf8")
    if (cssText.includes("@theme") || cssText.includes("@utility")) {
      throw new Error(
        `finalize-bundle: uncompiled Tailwind v4 @theme/@utility found in ${rel} (ensure @import "tailwindcss" precedes @openagentsinc/ui/styles/mobile.css)`
      )
    }
    if (!cssText.includes("--font-sans:") || !cssText.includes("--font-mono:")) {
      throw new Error(
        `finalize-bundle: missing compiled --font-sans / --font-mono custom properties in ${rel}`
      )
    }
  }
  totalBytes += buf.byteLength
  manifestFiles[rel] = {
    bytes: buf.byteLength,
    sha256: crypto.createHash("sha256").update(buf).digest("hex")
  }
}

const hasSans = Object.keys(manifestFiles).some((k) => k.includes("PsionicSans"))
const hasMono = Object.keys(manifestFiles).some((k) => k.includes("PsionicMono"))
const hasProto = Object.keys(manifestFiles).some((k) => k.includes("Protomolecule"))
if (!hasSans || !hasMono || !hasProto) {
  throw new Error(
    `finalize-bundle: expected PsionicSans, PsionicMono, and Protomolecule fonts in bundle (found: ${Object.keys(manifestFiles).join(", ")})`
  )
}

const runtimeFingerprint = computeMobileRuntimeFingerprint(repoRoot)
const rawEmbeddedGen = Number.parseInt(process.env.PSIONIC_EMBEDDED_GENERATION ?? "1", 10)
const embeddedGeneration = Number.isFinite(rawEmbeddedGen) && rawEmbeddedGen >= 0 ? rawEmbeddedGen : 1

await fs.writeFile(
  path.join(outDir, "manifest.json"),
  `${JSON.stringify(
    {
      formatVersion: 1,
      embeddedGeneration,
      runtimeFingerprint,
      totalBytes,
      files: manifestFiles
    },
    null,
    2
  )}\n`,
  "utf8"
)

console.log(
  `psionic-mobile: bundled ${Object.keys(manifestFiles).length} files (${(totalBytes / 1024).toFixed(1)} KB, gen=${embeddedGeneration}, fp=${runtimeFingerprint.slice(0, 12)}…, Psionic Sans + Mono + Protomolecule verified)`
)
