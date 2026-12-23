#!/usr/bin/env node
/**
 * Repository-wide Psionic-only typeface enforcement gate.
 *
 * Fails with exit code 1 if ANY of the following exist in the repository:
 *   1. Non-Psionic font binary files (`.woff`, `.woff2`, `.ttf`, `.otf`, `.eot`, `.ttc`)
 *   2. Third-party font npm dependencies (`@fontsource/*`, `geist`, `inter-ui`, etc.)
 *   3. External font CDN links (`fonts.googleapis.com`, `fonts.gstatic.com`, `rsms.me/inter`, `use.typekit.net`)
 *   4. `@font-face` blocks declaring any `font-family` other than `"Psionic Sans"` or `"Psionic Mono"`
 *   5. CSS / HTML / SVG / TS / Canvas font declarations naming non-Psionic or OS fallback fonts
 *      (`Inter`, `Geist`, `JetBrains Mono`, `Berkeley Mono`, `Fira Code`, `IBM Plex`, `Space Grotesk`,
 *       `Plus Jakarta`, `Monaspace`, `SF Pro`, `SF Mono`, `SFMono-Regular`, `Menlo`, `Monaco`,
 *       `Consolas`, `Courier`, `Segoe UI`, `Roboto`, `Helvetica`, `Arial`, `BlinkMacSystemFont`,
 *       `-apple-system`, `system-ui`, `ui-sans-serif`, `ui-monospace`) or bare generic `sans-serif` /
 *      `monospace` without `"Psionic Sans"` / `"Psionic Mono"` or `var(--...)`.
 */

import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
export const DEFAULT_ROOT = path.resolve(__dirname, "..")

const ALLOWED_FONT_BINARY_RE = /^(?:Psionic(?:Sans|Mono)(?:-[A-Za-z0-9._-]+)?\.(?:woff2|ttf)|Protomolecule\.otf)$/
const FONT_EXT_RE = /\.(?:woff2?|ttf|otf|eot|ttc)$/i
const CODE_EXT_RE = /\.(?:ts|tsx|js|mjs|cjs|css|html|svg)$/i

const BANNED_FONT_DEP_RE =
  /^(?:@fontsource\/|geist(?:-font)?$|inter(?:-ui)?$|jetbrains-mono$|fira-code$|ibm-plex|space-grotesk$|plus-jakarta)/i

const EXTERNAL_FONT_CDN_RE =
  /(?:fonts\.googleapis\.com|fonts\.gstatic\.com|rsms\.me\/inter|use\.typekit\.net)/i

export const BANNED_NAMED_FONT_RE =
  /(?:(?<![A-Za-z0-9_-])(?:-apple-system|BlinkMacSystemFont|ui-sans-serif|ui-monospace|system-ui|SFMono(?:-Regular)?)(?![A-Za-z0-9_-])|\b(?:Inter(?:\s+Variable|\s+var)?|Geist(?:\s*Mono|\s*Sans)?|JetBrains\s*Mono|Berkeley\s*Mono|Fira\s*Code|IBM\s*Plex(?:\s*Mono|\s*Sans)?|Space\s*Grotesk|Plus\s*Jakarta(?:\s*Sans)?|Monaspace(?:\s*(?:Argon|Krypton|Neon|Radon|Xenon))?|Cascadia\s*(?:Code|Mono)|Inconsolata|Source\s*(?:Code|Sans)\s*Pro|Roboto(?:\s*Mono)?|Ubuntu(?:\s*Mono)?|SF\s*(?:Mono|Pro(?:\s*(?:Display|Text))?)|Menlo|Monaco|Consolas|Courier(?:\s*New)?|Liberation\s*(?:Mono|Sans)|DejaVu\s*Sans(?:\s*Mono)?|Segoe\s*UI|Helvetica(?:\s*Neue)?|Arial|Verdana)\b)/i

const FONT_DECL_RE =
  /(?:(?<![\w-])(?:font-family|--(?:active-|dk-)?font-(?:sans|mono|prose)|--mono)\s*:\s*([^;}{"\n]+|"[^"]*"[^;}{\n]*|'[^']*'[^;}{\n]*)|(?:\bfontFamily|\bfontStack)\s*:\s*(["'`][^"'`\n]+["'`])|\bfont-family=(["'][^"'\n]+["'])|\bctx\.font\s*=\s*(["'`][^"'`\n]+["'`])|(?<![\w-])font\s*:\s*([^;}{\n]+))/gi

const ALLOWED_FONT_FACE_FAMILY_RE = /^["']?(?:Psionic (?:Sans|Mono)|Protomolecule)["']?$/

const SKIP_PREFIXES = [
  "vendor/",
  "node_modules/",
  "dist/",
  "build/",
  ".vercel/",
  ".alchemy/",
  "docs/research/",
  "docs/books/",
  "docs/audits/"
]

const SKIP_EXACT = new Set([
  "scripts/check-psionic-fonts.mjs",
  "scripts/design-lint.mjs",
  "scripts/fonts/build-psionic-fonts.py",
  "scripts/tests/check-psionic-fonts.test.mjs",
  "scripts/tests/design-lint.test.mjs"
])

function stripComments(relPath, source) {
  if (relPath.endsWith(".css")) {
    return source.replace(/\/\*[\s\S]*?\*\//g, "")
  }
  if (/\.(?:ts|tsx|js|mjs|cjs)$/.test(relPath)) {
    return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "")
  }
  if (/\.(?:html|svg)$/.test(relPath)) {
    return source.replace(/<!--[\s\S]*?-->/g, "")
  }
  return source
}

export function scanSourceForFontViolations(relPath, rawSource) {
  const violations = []
  const source = stripComments(relPath, rawSource)

  if (EXTERNAL_FONT_CDN_RE.test(source)) {
    violations.push(`${relPath}: external third-party font CDN URL is forbidden`)
  }

  for (const m of source.matchAll(/@font-face\s*\{([^}]*)\}/gi)) {
    const body = m[1] ?? ""
    const fam = /font-family\s*:\s*([^;}\n]+)/i.exec(body)
    if (!fam || !ALLOWED_FONT_FACE_FAMILY_RE.test(fam[1].trim())) {
      violations.push(
        `${relPath}: @font-face must declare "Psionic Sans" or "Psionic Mono" (found ${fam ? fam[1].trim() : "missing font-family"})`
      )
    }
  }

  const withoutFontFace = source.replace(/@font-face\s*\{[^}]*\}/gi, " ")
  for (const m of withoutFontFace.matchAll(FONT_DECL_RE)) {
    const rawVal = (m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5] ?? "").trim()
    if (!rawVal) continue
    // Ignore unrelated JS properties such as `font: true` or template expressions without font names
    if (m[5] !== undefined && !/(?:sans-serif|monospace|serif|Psionic|-apple-system|system-ui|Inter|JetBrains|Menlo|Consolas)/i.test(rawVal)) {
      continue
    }
    if (BANNED_NAMED_FONT_RE.test(rawVal)) {
      violations.push(`${relPath}: non-Psionic font in declaration \`${rawVal.slice(0, 110)}\``)
      continue
    }
    const unquoted = rawVal.replace(/^["'`]|["'`]$/g, "").trim()
    if (/^(?:sans-serif|monospace|serif)$/i.test(unquoted)) {
      violations.push(
        `${relPath}: bare generic font \`${unquoted}\` without "Psionic Sans" / "Psionic Mono" or var(--font-*)`
      )
    }
  }

  return violations
}

function listRepoFiles(root) {
  try {
    const out = execFileSync("git", ["-C", root, "ls-files", "-z"], {
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"]
    })
    return out.split("\0").filter(Boolean)
  } catch {
    const results = []
    const walk = (dir) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.name === ".git" || e.name === "node_modules" || e.name === "dist" || e.name === ".vercel") continue
        const full = path.join(dir, e.name)
        if (e.isDirectory()) walk(full)
        else results.push(path.relative(root, full).split(path.sep).join("/"))
      }
    }
    walk(root)
    return results
  }
}

export function checkRepositoryFonts(root = DEFAULT_ROOT) {
  const violations = []
  const relFiles = listRepoFiles(root)

  for (const rel of relFiles) {
    if (SKIP_PREFIXES.some((p) => rel.startsWith(p))) continue
    if (SKIP_EXACT.has(rel)) continue

    const full = path.join(root, rel)
    if (!fs.existsSync(full)) continue
    const base = path.basename(rel)

    if (FONT_EXT_RE.test(base)) {
      if (!ALLOWED_FONT_BINARY_RE.test(base)) {
        violations.push(`${rel}: non-Psionic font binary (only PsionicSans* and PsionicMono* .woff2/.ttf allowed)`)
      }
      continue
    }

    if (base === "package.json") {
      try {
        const pkg = JSON.parse(fs.readFileSync(full, "utf8"))
        for (const section of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) {
          const deps = pkg[section]
          if (!deps || typeof deps !== "object") continue
          for (const depName of Object.keys(deps)) {
            if (BANNED_FONT_DEP_RE.test(depName)) {
              violations.push(`${rel}: banned non-Psionic font dependency "${depName}" in ${section}`)
            }
          }
        }
      } catch {
        // Ignore malformed fixture JSON if any
      }
      continue
    }

    if (CODE_EXT_RE.test(base)) {
      const content = fs.readFileSync(full, "utf8")
      violations.push(...scanSourceForFontViolations(rel, content))
    }
  }

  return { fileCount: relFiles.length, violations }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const rootArg = process.argv[2] ? path.resolve(process.argv[2]) : DEFAULT_ROOT
  const { fileCount, violations } = checkRepositoryFonts(rootArg)
  if (violations.length > 0) {
    console.error(`check-psionic-fonts FAILED (${violations.length} violation${violations.length === 1 ? "" : "s"}):`)
    for (const v of violations) console.error(`  - ${v}`)
    process.exit(1)
  }
  console.log(`check-psionic-fonts OK (${fileCount} tracked files scanned, 0 non-Psionic font violations)`)
}
