#!/usr/bin/env node
/**
 * Stages native darwin-arm64 Psionic inference sidecars, `.metal` kernels, and
 * optional Breez Spark WASM runtime into `apps/desktop/resources/psionic-bin/`
 * so `electron-builder` ships them under `OpenAgents.app/Contents/Resources/psionic-bin/`
 * via `extraResources` (never inside `app.asar`).
 *
 * Modes:
 *   - Default (optional): stages whatever binaries/kernels are present locally,
 *     writes `manifest.json` with SHA-256 digests, and exits 0 even if none are
 *     present so CI builds without local Metal binaries stay green.
 *   - `--strict`: fails with exit code 1 if any required sidecar or `.metal` kernel
 *     is missing from the source directory.
 *
 * Env:
 *   - `OA_PSIONIC_SIDECAR_SOURCE_DIR`: explicit directory containing compiled binaries
 *     (defaults to `~/.openagents/bin`).
 */
import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import url from "node:url";

const SCRIPT_DIR = path.dirname(url.fileURLToPath(import.meta.url));
const DESKTOP_DIR = path.resolve(SCRIPT_DIR, "..");
const REPO_ROOT = path.resolve(DESKTOP_DIR, "../..");
const DEFAULT_DEST_DIR = path.join(DESKTOP_DIR, "resources", "psionic-bin");
const DEFAULT_SOURCE_DIR = path.join(os.homedir(), ".openagents", "bin");

export const PSIONIC_SIDECAR_FILES = Object.freeze([
  { name: "psionic-qwen4-serve", executable: true, required: true },
  { name: "qwen4-kernels.metal", executable: false, required: true },
  { name: "psionic-glimmer-serve", executable: true, required: true },
  { name: "glimmer-kernels.metal", executable: false, required: true },
  { name: "psionic-nemochonk-serve", executable: true, required: true },
  { name: "nemochonk-kernels.metal", executable: false, required: true },
  { name: "psionic-zealot-gate-serve", executable: true, required: true },
  { name: "zealot-gate-metal.metal", executable: false, required: true },
  { name: "psionic-dragoon-serve", executable: true, required: true },
  { name: "openagents-swarm", executable: true, required: true },
]);

function sha256File(filePath) {
  const hash = crypto.createHash("sha256");
  hash.update(fs.readFileSync(filePath));
  return hash.digest("hex");
}

function resolveBreezSdkNodejsDir() {
  const walletPkgJson = path.join(REPO_ROOT, "packages", "wallet", "package.json");
  const candidates = [];
  if (fs.existsSync(walletPkgJson)) {
    try {
      const walletReq = createRequire(fs.realpathSync(walletPkgJson));
      const breezPkgJson = walletReq.resolve("@breeztech/breez-sdk-spark/package.json");
      candidates.push(path.join(path.dirname(breezPkgJson), "nodejs"));
    } catch {
      // Optional dependency not installed.
    }
  }
  candidates.push(
    path.join(REPO_ROOT, "packages", "wallet", "node_modules", "@breeztech", "breez-sdk-spark", "nodejs"),
    path.join(REPO_ROOT, "node_modules", "@breeztech", "breez-sdk-spark", "nodejs"),
  );

  for (const dir of candidates) {
    if (
      fs.existsSync(path.join(dir, "breez_sdk_spark_wasm_bg.wasm")) &&
      fs.existsSync(path.join(dir, "index.js")) &&
      fs.existsSync(path.join(dir, "storage", "index.cjs")) &&
      fs.existsSync(path.join(dir, "tree-store", "index.cjs"))
    ) {
      return dir;
    }
  }
  return null;
}

function stageBreezSdkSpark(destDir, stagedFiles) {
  const srcNodejs = resolveBreezSdkNodejsDir();
  if (!srcNodejs) return false;

  const targetRoot = path.join(destDir, "breez-sdk-spark");
  fs.mkdirSync(targetRoot, { recursive: true });

  const rootFiles = [
    "index.js",
    "index.mjs",
    "package.json",
    "breez_sdk_spark_wasm.js",
    "breez_sdk_spark_wasm_bg.wasm",
  ];
  for (const file of rootFiles) {
    const src = path.join(srcNodejs, file);
    if (!fs.existsSync(src)) return false;
    const dst = path.join(targetRoot, file);
    fs.copyFileSync(src, dst);
    const stat = fs.statSync(dst);
    stagedFiles.push({
      path: `breez-sdk-spark/${file}`,
      sizeBytes: stat.size,
      sha256: sha256File(dst),
      executable: false,
    });
  }

  for (const subdir of ["storage", "tree-store"]) {
    const srcSub = path.join(srcNodejs, subdir);
    const dstSub = path.join(targetRoot, subdir);
    fs.mkdirSync(dstSub, { recursive: true });
    for (const file of ["index.cjs", "errors.cjs", "migrations.cjs", "package.json"]) {
      const src = path.join(srcSub, file);
      if (!fs.existsSync(src)) return false;
      const dst = path.join(dstSub, file);
      fs.copyFileSync(src, dst);
      const stat = fs.statSync(dst);
      stagedFiles.push({
        path: `breez-sdk-spark/${subdir}/${file}`,
        sizeBytes: stat.size,
        sha256: sha256File(dst),
        executable: false,
      });
    }
  }
  return true;
}

export function stagePsionicSidecars(options = {}) {
  const strict = Boolean(options.strict);
  const sourceDir = path.resolve(
    options.sourceDir || process.env.OA_PSIONIC_SIDECAR_SOURCE_DIR?.trim() || DEFAULT_SOURCE_DIR,
  );
  const destDir = path.resolve(options.destDir || DEFAULT_DEST_DIR);

  fs.rmSync(destDir, { recursive: true, force: true });
  fs.mkdirSync(destDir, { recursive: true });

  const stagedFiles = [];
  const missingFiles = [];

  for (const entry of PSIONIC_SIDECAR_FILES) {
    const src = path.join(sourceDir, entry.name);
    if (!fs.existsSync(src)) {
      missingFiles.push(entry.name);
      continue;
    }
    const stat = fs.statSync(src);
    if (!stat.isFile() || stat.size === 0) {
      missingFiles.push(entry.name);
      continue;
    }
    const dst = path.join(destDir, entry.name);
    fs.copyFileSync(src, dst);
    if (entry.executable && process.platform !== "win32") {
      fs.chmodSync(dst, 0o755);
    }
    stagedFiles.push({
      path: entry.name,
      sizeBytes: stat.size,
      sha256: sha256File(dst),
      executable: entry.executable,
    });
  }

  const breezStaged = stageBreezSdkSpark(destDir, stagedFiles);

  if (strict && missingFiles.length > 0) {
    throw new Error(
      `[stage-psionic-sidecars] Missing required sidecar file(s) in ${sourceDir}: ${missingFiles.join(", ")}`,
    );
  }

  const totalBytes = stagedFiles.reduce((acc, f) => acc + f.sizeBytes, 0);
  const manifest = {
    schemaVersion: 1,
    platform: `${process.platform}-${process.arch}`,
    generatedAt: new Date().toISOString(),
    sourceDir,
    breezSdkSparkStaged: breezStaged,
    fileCount: stagedFiles.length,
    totalBytes,
    missing: missingFiles,
    files: stagedFiles,
  };
  const manifestPath = path.join(destDir, "manifest.json");
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

  return {
    destDir,
    manifestPath,
    stagedFiles,
    missingFiles,
    breezStaged,
    totalBytes,
  };
}

const isMainModule =
  process.argv[1] && path.resolve(process.argv[1]) === url.fileURLToPath(import.meta.url);

if (isMainModule) {
  const args = new Set(process.argv.slice(2));
  const strict = args.has("--strict");
  try {
    const res = stagePsionicSidecars({ strict });
    const mb = (res.totalBytes / (1024 * 1024)).toFixed(2);
    console.log(
      `[stage-psionic-sidecars] Staged ${res.stagedFiles.length} file(s) (${mb} MiB)${res.breezStaged ? " + breez-sdk-spark" : ""} into ${res.destDir}` +
        (res.missingFiles.length > 0
          ? ` (${res.missingFiles.length} optional/missing: ${res.missingFiles.join(", ")})`
          : ""),
    );
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
