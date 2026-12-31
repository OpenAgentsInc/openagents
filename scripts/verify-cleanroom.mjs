#!/usr/bin/env node
/**
 * OpenAgents App Clean-Room CI Gate.
 *
 * Enforces zero third-party competitor / inspiration references and zero internal
 * reverse-engineering tracking codes across consolidated OpenAgents Desktop, Mobile,
 * and shared app packages.
 *
 * Explicit inbound customer-migration carve-out:
 *   - `apps/psionic-code/src/declaude/`
 *   - `apps/web/src/server/declaude/`
 *   These strictly one-way inbound parsers migrate user workspaces/exports onto Psionic
 *   and OpenAgents Cloud and are exempted from clean-room brand scanning.
 */
import fs from "node:fs";
import path from "node:path";
import url from "node:url";

const SCRIPT_DIR = path.dirname(url.fileURLToPath(import.meta.url));
export const DEFAULT_REPO_ROOT = path.resolve(SCRIPT_DIR, "..");

export const SCAN_ROOTS = [
  "apps/desktop",
  "apps/mobile",
  "apps/storybook",
  "apps/web/api",
  "apps/web/src/server/cloudAgentVercel",
  "packages/design-tokens",
  "packages/ui-kit",
  "packages/app-contracts",
  "packages/client-runtime",
  "packages/shared/src/app",
];

/** Prefix-matched consolidated wallet engine files inside `packages/wallet/src/`. */
export const WALLET_SCAN_DIR = "packages/wallet/src";
export const WALLET_SCAN_PREFIXES = [
  "amountInput",
  "moneyFormat",
  "scannerParse",
  "sparkSendKey",
];

/** Documented one-way inbound customer-migration parser carve-outs. */
export const INBOUND_MIGRATION_CARVE_OUT_PREFIXES = [
  "apps/psionic-code/src/declaude/",
  "apps/web/src/server/declaude/",
];

export const SKIP_DIR_NAMES = new Set([
  "node_modules",
  ".nitro",
  "dist",
  ".git",
  "build",
  "DerivedData",
  "nitrogen",
  "vendor",
  "Vendor",
  ".tear-failures",
  ".electron-runtime",
  "release",
  "storybook-static",
]);

export const SKIP_REL_PATHS = new Set([
  "THIRD_PARTY_NOTICES.md",
  "CLAUDE.md",
  "scripts/verify-cleanroom.mjs",
  "scripts/tests/verify-cleanroom.test.mjs",
  "scripts/verify-design.mjs",
  "scripts/tests/verify-design.test.mjs",
]);

const TEXT_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".swift",
  ".kt",
  ".kts",
  ".java",
  ".m",
  ".mm",
  ".c",
  ".cc",
  ".cpp",
  ".h",
  ".hpp",
  ".inc",
  ".json",
  ".jsonc",
  ".plist",
  ".xml",
  ".md",
  ".mdx",
  ".txt",
  ".patch",
  ".yml",
  ".yaml",
  ".toml",
  ".css",
  ".scss",
  ".html",
  ".svg",
  ".sh",
  ".rb",
  ".py",
  ".gradle",
  ".cmake",
  ".coax",
  ".podspec",
  ".xcconfig",
  ".pbxproj",
  ".entitlements",
]);

export const FORBIDDEN_CLEANROOM_PATTERNS = [
  // Third-party reference product names & symbol prefixes
  { label: "t3code", re: /t3code/i },
  { label: "t3tools", re: /t3tools/i },
  { label: "t3 code", re: /\bt3\s+code\b/i },
  { label: "t3nitro", re: /t3nitro/i },
  { label: "T3UIKit", re: /T3UIKit/i },
  { label: "T3Platform", re: /T3Platform/i },
  { label: "T3Markdown", re: /T3Markdown/i },
  { label: "T3ReviewDiff", re: /T3ReviewDiff/i },
  { label: "T3Terminal", re: /T3Terminal/i },
  { label: "T3Highlights", re: /T3Highlights/i },
  { label: "T3Voice", re: /T3Voice/i },
  { label: "T3Clerk", re: /T3Clerk/i },
  { label: "t3.codes", re: /t3\.codes/i },
  { label: "grok bot", re: /\bgrok\s+bot\b/i },
  { label: "grok build", re: /\bgrok\s+build\b/i },
  { label: "anysphere", re: /anysphere/i },
  { label: "claude duet", re: /\bclaude\s+duet\b/i },
  { label: "claude desktop", re: /\bclaude\s+desktop\b/i },
  { label: "cowork", re: /\bcowork\b/i },
  { label: "bitkit", re: /bitkit/i },
  { label: "synonym.to", re: /synonym\.to/i },
  { label: "streamdown", re: /streamdown/i },
  // Internal RE tracking codes & spec labels
  { label: "CDU-A*", re: /\bCDU-A\d+\b/i },
  { label: "GB-A*", re: /\bGB-A\d+\b/i },
  { label: "DGAP-*", re: /\bDGAP-\d+\b/i },
  { label: "OT-14", re: /\bOT-14\b/i },
  { label: "Mode 1", re: /\bMode\s+1\b/i },
  { label: "Zero-BYO", re: /\bZero-BYO\b/i },
];

function normalizeRelPath(relPath) {
  return relPath.split(path.sep).join("/");
}

function isScannableFile(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return TEXT_EXTENSIONS.has(ext);
}

export function isExemptCleanroomPath(relPath) {
  const normalized = normalizeRelPath(relPath);
  if (SKIP_REL_PATHS.has(normalized)) return true;
  return INBOUND_MIGRATION_CARVE_OUT_PREFIXES.some((prefix) =>
    normalized.startsWith(prefix),
  );
}

function collectScannableFiles(repoRoot) {
  const files = [];
  const seen = new Set();

  function addFile(absPath) {
    const rel = normalizeRelPath(path.relative(repoRoot, absPath));
    if (seen.has(rel) || isExemptCleanroomPath(rel) || !isScannableFile(absPath)) {
      return;
    }
    seen.add(rel);
    files.push({ absPath, relPath: rel });
  }

  function walk(absPath) {
    if (!fs.existsSync(absPath)) return;
    const stat = fs.statSync(absPath);
    if (stat.isFile()) {
      addFile(absPath);
      return;
    }
    if (!stat.isDirectory()) return;

    for (const entry of fs.readdirSync(absPath, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (SKIP_DIR_NAMES.has(entry.name)) continue;
        walk(path.join(absPath, entry.name));
      } else if (entry.isFile()) {
        addFile(path.join(absPath, entry.name));
      }
    }
  }

  for (const root of SCAN_ROOTS) {
    walk(path.join(repoRoot, root));
  }

  const walletDir = path.join(repoRoot, WALLET_SCAN_DIR);
  if (fs.existsSync(walletDir)) {
    for (const entry of fs.readdirSync(walletDir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      if (WALLET_SCAN_PREFIXES.some((prefix) => entry.name.startsWith(prefix))) {
        addFile(path.join(walletDir, entry.name));
      }
    }
  }

  files.sort((a, b) => a.relPath.localeCompare(b.relPath));
  return files;
}

/**
 * Pure scanner over a single file's relative path and text contents.
 * Returns human-readable violation strings (`relPath:line: ...`).
 */
export function scanCleanroomContent(content, relPath) {
  const normalizedRel = normalizeRelPath(relPath);
  if (isExemptCleanroomPath(normalizedRel)) {
    return [];
  }

  const violations = [];
  for (const { label, re } of FORBIDDEN_CLEANROOM_PATTERNS) {
    if (re.test(normalizedRel)) {
      violations.push(
        `${normalizedRel}:0: Forbidden clean-room term '${label}' in file path.`,
      );
    }
  }

  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line) continue;
    for (const { label, re } of FORBIDDEN_CLEANROOM_PATTERNS) {
      if (re.test(line)) {
        const snippet = line.trim().slice(0, 120);
        violations.push(
          `${normalizedRel}:${i + 1}: Forbidden clean-room term '${label}': ${JSON.stringify(snippet)}`,
        );
      }
    }
  }

  return violations;
}

export function runCleanroomAudit(repoRoot = DEFAULT_REPO_ROOT) {
  const files = collectScannableFiles(repoRoot);
  const violations = [];

  for (const { absPath, relPath } of files) {
    const content = fs.readFileSync(absPath, "utf8");
    violations.push(...scanCleanroomContent(content, relPath));
  }

  return {
    ok: violations.length === 0,
    violations,
    stats: {
      scannedFileCount: files.length,
    },
  };
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(url.fileURLToPath(import.meta.url))
) {
  const result = runCleanroomAudit(DEFAULT_REPO_ROOT);
  if (!result.ok) {
    console.error(
      `[verify-cleanroom] FAILED with ${result.violations.length} violation(s) across ${result.stats.scannedFileCount} scanned files:`,
    );
    for (const v of result.violations) {
      console.error(`  - ${v}`);
    }
    process.exit(1);
  }
  console.log(
    `[verify-cleanroom] OK: ${result.stats.scannedFileCount} files verified with 0 clean-room violations.`,
  );
}
