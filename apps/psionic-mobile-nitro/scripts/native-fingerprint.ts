#!/usr/bin/env node
/**
 * Computes a deterministic SHA-256 native fingerprint (`psi-nitro-v1`) covering all native
 * Swift, Objective-C++, C/C++, Kotlin, Gradle, CMake, Xcode, and Nitro patch inputs.
 * Used by CI and local scripts to decide whether native binaries must be rebuilt.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const appRoot = path.resolve(import.meta.dirname, "..");
const repoRoot = path.resolve(appRoot, "../..");

const SKIP_DIRS = new Set([
  "node_modules",
  ".nitro",
  ".git",
  ".gradle",
  "build",
  "DerivedData",
  "xcuserdata",
  "vendor",
  "vendor-native",
  "Vendor",
  "nitrogen",
]);

const INCLUDE_EXTS = new Set([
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
  ".plist",
  ".entitlements",
  ".pbxproj",
  ".xcscheme",
  ".gradle",
  ".cmake",
  ".xml",
  ".json",
  ".patch",
  ".properties",
  ".sh",
]);

const files: string[] = [];

function walk(dir: string, filterFn?: (fullPath: string) => boolean): void {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full, filterFn);
    } else if (entry.isFile()) {
      if (filterFn && !filterFn(full)) continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (
        INCLUDE_EXTS.has(ext) ||
        entry.name === "Package.swift" ||
        entry.name === "CMakeLists.txt" ||
        entry.name.endsWith(".nitro.ts")
      ) {
        files.push(full);
      }
    }
  }
}

for (const top of ["app.json", "package.json", "vendor-sources/MANIFEST.json"]) {
  const full = path.join(appRoot, top);
  if (fs.existsSync(full)) files.push(full);
}

walk(path.join(appRoot, "ios"));
walk(path.join(appRoot, "android"));
walk(path.join(appRoot, "Modules"));
walk(path.join(appRoot, "scripts"));

const patchesDir = path.join(repoRoot, "patches");
if (fs.existsSync(patchesDir)) {
  for (const name of fs.readdirSync(patchesDir)) {
    if (name.startsWith("nitro-ui-") && name.endsWith(".patch")) {
      files.push(path.join(patchesDir, name));
    }
  }
}

files.sort();

const hash = crypto.createHash("sha256");
hash.update("psi-nitro-v1\n");
for (const filePath of files) {
  const rel = path.relative(repoRoot, filePath).replaceAll(path.sep, "/");
  hash.update(rel);
  hash.update("\0");
  hash.update(fs.readFileSync(filePath));
  hash.update("\0");
}

const digest = hash.digest("hex");
if (process.argv.includes("--json")) {
  console.log(JSON.stringify({ schema: "psi-nitro-v1", files: files.length, sha256: digest }, null, 2));
} else {
  console.log(`psi-nitro-v1:${digest} (${files.length} files)`);
}
