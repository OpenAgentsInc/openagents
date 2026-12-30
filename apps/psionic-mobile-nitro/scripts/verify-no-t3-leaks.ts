#!/usr/bin/env node
/**
 * CI Guard: Ensures zero residual upstream brand or symbol leaks in
 * `apps/psionic-mobile-nitro/` and `patches/nitro-ui-*@0.6.1.patch`.
 *
 * The sole permitted mention of the upstream repository is MIT attribution in
 * `apps/psionic-mobile-nitro/THIRD_PARTY_NOTICES.md`.
 */
import fs from "node:fs";
import path from "node:path";

const appRoot = path.resolve(import.meta.dirname, "..");
const repoRoot = path.resolve(appRoot, "../..");

const FORBIDDEN =
  /\b(?:t3code|t3tools|t3nitro|nitrotrial|T3UIKit|T3Platform|T3Markdown|T3ReviewDiff|T3Terminal|T3Highlights|T3Voice|T3Clerk|T3Intents|T3AppEvents|T3StartupPrefetch|T3OSIntegrations|T3SocksListener|T3SplitDisplayModeChanged|T3VT|ARK85ZXQ4Z)\b|t3\.codes|t3lo\.test|app-t3|t3_highlights|t3_custom_title|ic_t3_|t3\.widget|t3\.intents|t3\.incomingShare|t3_kind/i;

const SKIP_DIRS = new Set([
  "node_modules",
  ".nitro",
  ".git",
  "vendor",
  "vendor-sources",
  "nitrogen",
  "build",
  "DerivedData",
  ".gradle",
]);

const SKIP_FILES = new Set([
  "THIRD_PARTY_NOTICES.md",
  "verify-no-t3-leaks.ts",
]);

const TEXT_EXTS = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".mjs",
  ".cjs",
  ".json",
  ".swift",
  ".kt",
  ".kts",
  ".java",
  ".c",
  ".cc",
  ".cpp",
  ".h",
  ".hpp",
  ".m",
  ".mm",
  ".xml",
  ".plist",
  ".entitlements",
  ".gradle",
  ".cmake",
  ".sh",
  ".md",
  ".patch",
  ".pbxproj",
  ".yml",
  ".yaml",
  ".properties",
]);

const violations: Array<{ file: string; line: number; match: string; preview: string }> = [];

function scanFile(filePath: string): void {
  const base = path.basename(filePath);
  if (SKIP_FILES.has(base)) return;
  const ext = path.extname(base).toLowerCase();
  if (!TEXT_EXTS.has(ext) && base !== "Package.swift" && base !== "CMakeLists.txt") return;

  const content = fs.readFileSync(filePath, "utf8");
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const hit = FORBIDDEN.exec(line);
    if (hit) {
      violations.push({
        file: path.relative(repoRoot, filePath),
        line: i + 1,
        match: hit[0],
        preview: line.trim().slice(0, 140),
      });
    }
  }
}

function walk(dir: string): void {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full);
    } else if (entry.isFile()) {
      scanFile(full);
    }
  }
}

// 1. Scan apps/psionic-mobile-nitro/**
walk(appRoot);

// 2. Scan patches/nitro-ui-*@0.6.1.patch
const patchesDir = path.join(repoRoot, "patches");
if (fs.existsSync(patchesDir)) {
  for (const name of fs.readdirSync(patchesDir)) {
    if (name.startsWith("nitro-ui-") && name.endsWith(".patch")) {
      scanFile(path.join(patchesDir, name));
    }
  }
}

if (violations.length > 0) {
  console.error(`FAIL: Found ${violations.length} forbidden upstream brand/symbol leak(s):`);
  for (const v of violations.slice(0, 50)) {
    console.error(`  ${v.file}:${v.line} [${v.match}] -> ${v.preview}`);
  }
  process.exit(1);
}

console.log("OK: verify-no-t3-leaks passed (0 leaks across apps/psionic-mobile-nitro and patches/nitro-ui-*).");
