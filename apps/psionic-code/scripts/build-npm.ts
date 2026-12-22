#!/usr/bin/env bun
/**
 * Build publishable npm packages for Psionic Code:
 *   1. `@openagentsinc/psionic-code-<os>-<arch>` — platform optionalDependency bundling
 *      compiled Bun CLI binary + `@opentui/core` native FFI library (`libopentui.*`)
 *      + Psionic inference binaries + kernels + `openagents-swarm`
 *   2. `@openagentsinc/psionic-code` — meta-package with Node 18+-compatible `bin/psionic-code.js`
 *   3. `psionic-code` — unscoped npm alias wrapper (`npx psionic-code`, `npm i -g psionic-code`)
 *
 * Usage:
 *   bun apps/psionic-code/scripts/build-npm.ts [--out-dir dist/npm] [--bin-dir ~/.openagents/bin] [--all-targets] [--pack] [--compress zstd|gzip|none] [--emit-checksums] [--release-base-url URL]
 */
import { execFileSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import { createRequire } from "node:module"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import zlib from "node:zlib"
import {
  PSIONIC_SIDECAR_RELEASE,
  sanitizeLinuxElfFileInPlace
} from "../../../packages/agent/src/sidecars/binaryResolver.ts"
import {
  EXTERNAL_OPENTUI_NATIVE_PKGS,
  LOCAL_PSIONIC_DEFINE_ARGS,
  verifyLocalBundle
} from "./verify-local-bundle.ts"
import { verifyCloudBundle } from "./verify-cloud-bundle.ts"
import { isPsionicVersionAtLeast05 } from "../../../packages/shared/src/trace-broker.ts"
import { isVersionAtLeast06 } from "../src/features.ts"

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url))
const APP_DIR = path.resolve(SCRIPT_DIR, "..")
const PKG_JSON = JSON.parse(fs.readFileSync(path.join(APP_DIR, "package.json"), "utf8")) as {
  readonly version: string
  readonly license: string
  readonly description: string
  readonly homepage?: string
  readonly keywords?: ReadonlyArray<string>
  readonly dependencies: Readonly<Record<string, string>>
}
const OPENTUI_VERSION = PKG_JSON.dependencies["@opentui/core"] ?? "0.9.18"

export interface PlatformTargetSpec {
  readonly slug: string
  readonly os: NodeJS.Platform
  readonly cpu: string
  readonly npmName: string
  readonly exeExt: string
  readonly opentuiPkg: string
  readonly opentuiLibFile: string
  readonly nativeFiles: readonly string[]
  readonly optionalNativeFiles: readonly string[]
}

/**
 * Precompiled CUDA PTX/CUBIN kernel blobs (`*.ptxb`, ~331 MiB combined) are NEVER
 * bundled inside base `@openagentsinc/psionic-code-<platform>` npm packages so
 * Cloud-only / headless / CI `npx` installs stay lean (#14990). They are fetched
 * lazily with SHA-256 verification on `setup`, `models install <pack>`, or first
 * local CUDA sidecar launch into `~/.openagents/bin/`.
 */
export const LAZY_CUDA_KERNEL_FILES = [
  "qwen4-kernels-cuda.ptxb",
  "glimmer-kernels-cuda.ptxb",
  "nemochonk-kernels-cuda.ptxb"
] as const

export function isLazyCudaKernelFile(fileName: string): boolean {
  return path.basename(fileName).toLowerCase().endsWith(".ptxb")
}

export function assertPlatformPackageExcludesLazyCudaKernels(pkgDir: string): void {
  const binDir = path.join(pkgDir, "bin")
  if (!fs.existsSync(binDir)) return
  const offending = fs.readdirSync(binDir).filter((name) => isLazyCudaKernelFile(name))
  if (offending.length > 0) {
    throw new Error(
      `[build-npm] Refusing to bundle lazy CUDA kernel blob(s) in base platform package (${pkgDir}): ${offending.join(", ")}`
    )
  }
}

export const PLATFORM_TARGETS: readonly PlatformTargetSpec[] = [
  {
    slug: "darwin-arm64",
    os: "darwin",
    cpu: "arm64",
    npmName: "@openagentsinc/psionic-code-darwin-arm64",
    exeExt: "",
    opentuiPkg: "@opentui/core-darwin-arm64",
    opentuiLibFile: "libopentui.dylib",
    nativeFiles: [
      "psionic-qwen4-serve",
      "qwen4-kernels.metal",
      "psionic-nemochonk-serve",
      "nemochonk-kernels.metal",
      "psionic-glimmer-serve",
      "glimmer-kernels.metal",
      "openagents-swarm"
    ],
    optionalNativeFiles: []
  },
  {
    slug: "darwin-x64",
    os: "darwin",
    cpu: "x64",
    npmName: "@openagentsinc/psionic-code-darwin-x64",
    exeExt: "",
    opentuiPkg: "@opentui/core-darwin-x64",
    opentuiLibFile: "libopentui.dylib",
    nativeFiles: [],
    optionalNativeFiles: ["openagents-swarm"]
  },
  {
    slug: "linux-x64",
    os: "linux",
    cpu: "x64",
    npmName: "@openagentsinc/psionic-code-linux-x64",
    exeExt: "",
    opentuiPkg: "@opentui/core-linux-x64",
    opentuiLibFile: "libopentui.so",
    nativeFiles: [
      "openagents-swarm",
      "psionic-qwen4-serve",
      "psionic-nemochonk-serve",
      "psionic-glimmer-serve"
    ],
    optionalNativeFiles: []
  },
  {
    slug: "linux-arm64",
    os: "linux",
    cpu: "arm64",
    npmName: "@openagentsinc/psionic-code-linux-arm64",
    exeExt: "",
    opentuiPkg: "@opentui/core-linux-arm64",
    opentuiLibFile: "libopentui.so",
    nativeFiles: ["openagents-swarm"],
    optionalNativeFiles: [
      "psionic-qwen4-serve",
      "psionic-nemochonk-serve",
      "psionic-glimmer-serve"
    ]
  },
  {
    slug: "win32-x64",
    os: "win32",
    cpu: "x64",
    npmName: "@openagentsinc/psionic-code-win32-x64",
    exeExt: ".exe",
    opentuiPkg: "@opentui/core-win32-x64",
    opentuiLibFile: "opentui.dll",
    nativeFiles: [],
    optionalNativeFiles: [
      "psionic-qwen4-serve.exe",
      "psionic-nemochonk-serve.exe",
      "psionic-glimmer-serve.exe",
      "openagents-swarm.exe"
    ]
  }
]

export type BuildReleaseCompression = "none" | "gzip" | "zstd"

export interface ChecksumManifestEntry {
  readonly slug: string
  readonly fileName: string
  readonly relativePath: string
  readonly sha256: string
  readonly sizeBytes: number
  readonly compression: BuildReleaseCompression
  readonly url?: string | undefined
}

export interface ReleaseChecksumsManifest {
  readonly version: string
  readonly publishedAt: string
  readonly generatedAt: string
  readonly releaseNotesUrl: string
  readonly files: ReadonlyArray<ChecksumManifestEntry>
  readonly assets: Readonly<
    Record<
      string,
      {
        readonly url: string
        readonly sha256: string
        readonly compression: BuildReleaseCompression
        readonly sizeBytes: number
      }
    >
  >
}

export function computeFileSha256(filePath: string): string {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex")
}

export function compressBinaryArtifact(
  inputPath: string,
  outputPath: string,
  compression: BuildReleaseCompression
): {
  readonly outputPath: string
  readonly compression: BuildReleaseCompression
  readonly sha256: string
  readonly sizeBytes: number
} {
  fs.mkdirSync(path.dirname(outputPath), { recursive: true })
  const raw = fs.readFileSync(inputPath)
  let outBuf: Buffer
  if (compression === "none") {
    outBuf = raw
  } else if (compression === "gzip") {
    outBuf = zlib.gzipSync(raw, { level: 9 })
  } else {
    const maybeZstd = (zlib as unknown as { zstdCompressSync?: (buf: Buffer) => Buffer })
      .zstdCompressSync
    if (typeof maybeZstd === "function") {
      outBuf = Buffer.from(maybeZstd(raw))
    } else {
      outBuf = Buffer.from(
        execFileSync("zstd", ["-19", "-c"], {
          input: raw,
          stdio: ["pipe", "pipe", "pipe"],
          maxBuffer: 256 * 1024 * 1024
        })
      )
    }
  }
  fs.writeFileSync(outputPath, outBuf)
  const sha256 = crypto.createHash("sha256").update(outBuf).digest("hex")
  return {
    outputPath,
    compression,
    sha256,
    sizeBytes: outBuf.length
  }
}

export function writeChecksumsManifest(
  outDir: string,
  version: string,
  entries: ReadonlyArray<ChecksumManifestEntry>,
  releaseBaseUrl = `https://releases.openagents.com/psionic-code/v${version}`
): string {
  const normalizedBase = releaseBaseUrl.replace(/\/+$/, "")
  const assets: Record<
    string,
    {
      readonly url: string
      readonly sha256: string
      readonly compression: BuildReleaseCompression
      readonly sizeBytes: number
    }
  > = {}
  for (const entry of entries) {
    assets[entry.slug] = {
      url: entry.url ?? `${normalizedBase}/${entry.fileName}`,
      sha256: entry.sha256,
      compression: entry.compression,
      sizeBytes: entry.sizeBytes
    }
  }
  const nowIso = new Date().toISOString()
  const manifest: ReleaseChecksumsManifest = {
    version,
    publishedAt: nowIso,
    generatedAt: nowIso,
    releaseNotesUrl: "https://openagents.com/changelog",
    files: entries,
    assets
  }
  const manifestPath = path.join(outDir, "checksums.json")
  fs.mkdirSync(outDir, { recursive: true })
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8")
  return manifestPath
}

export type NpmBuildProfile = "local-psionic" | "dev" | "cloud" | "v04-cloud" | "v05-cloud"

export function isWalletEnabledForProfile(
  profile: NpmBuildProfile,
  version: string = PKG_JSON.version
): boolean {
  if (profile === "v05-cloud") return true
  if (profile === "cloud" || profile === "v04-cloud") {
    return isPsionicVersionAtLeast05(version)
  }
  return false
}

export function buildProfileCompileArgs(profile: NpmBuildProfile): readonly string[] {
  // Workspace Trust is strictly opt-in via runtime `PSIONIC_FEATURE_WORKSPACE_TRUST=1` across ALL build profiles.
  const workspaceTrustDefine = "__PSIONIC_FEATURE_WORKSPACE_TRUST__=false"
  if (profile === "cloud" || profile === "v04-cloud" || profile === "v05-cloud") {
    const enableV05TraceSeller =
      profile === "v05-cloud" ||
      profile === "v04-cloud" ||
      isPsionicVersionAtLeast05(PKG_JSON.version)
    const enableV05Wallet = isWalletEnabledForProfile(profile, PKG_JSON.version)
    const enableV06Earn = isVersionAtLeast06(PKG_JSON.version)
    return [
      "--conditions=psionic-cloud",
      "--conditions=psionic-delegates",
      "--conditions=psionic-dev-tbench",
      ...(enableV05TraceSeller ? ["--conditions=psionic-trace-seller"] : []),
      ...(enableV05Wallet
        ? ["--conditions=psionic-wallet", "--external", "@breeztech/breez-sdk-spark"]
        : []),
      ...(enableV06Earn ? ["--conditions=psionic-earn"] : []),
      "--define",
      '__PSIONIC_BUILD_PROFILE__="cloud"',
      "--define",
      "__PSIONIC_FEATURE_CLOUD__=true",
      "--define",
      "__PSIONIC_FEATURE_DELEGATES__=true",
      "--define",
      `__PSIONIC_FEATURE_TRACE_SELLER__=${enableV05TraceSeller ? "true" : "false"}`,
      "--define",
      `__PSIONIC_FEATURE_WALLET__=${enableV05Wallet ? "true" : "false"}`,
      "--define",
      `__PSIONIC_FEATURE_EARN__=${enableV06Earn ? "true" : "false"}`,
      "--define",
      "__PSIONIC_FEATURE_REMOTE__=true",
      "--define",
      "__PSIONIC_FEATURE_OTEL__=true",
      "--define",
      "__PSIONIC_FEATURE_UPDATER__=true",
      "--define",
      "__PSIONIC_FEATURE_DEV_TBENCH__=true",
      "--define",
      workspaceTrustDefine
    ]
  }
  if (profile === "dev") {
    return [
      "--conditions=psionic-dev-tbench",
      "--define",
      '__PSIONIC_BUILD_PROFILE__="dev"',
      "--define",
      "__PSIONIC_FEATURE_CLOUD__=false",
      "--define",
      "__PSIONIC_FEATURE_TRACE_SELLER__=false",
      "--define",
      "__PSIONIC_FEATURE_WALLET__=false",
      "--define",
      "__PSIONIC_FEATURE_EARN__=false",
      "--define",
      "__PSIONIC_FEATURE_REMOTE__=false",
      "--define",
      "__PSIONIC_FEATURE_OTEL__=false",
      "--define",
      "__PSIONIC_FEATURE_UPDATER__=false",
      "--define",
      "__PSIONIC_FEATURE_DEV_TBENCH__=true",
      "--define",
      workspaceTrustDefine
    ]
  }
  return LOCAL_PSIONIC_DEFINE_ARGS
}

function parseArgs(argv: readonly string[]): {
  readonly outDir: string
  readonly binDir: string
  readonly pack: boolean
  readonly currentOnly: boolean
  readonly compress: BuildReleaseCompression
  readonly emitChecksums: boolean
  readonly releaseBaseUrl?: string | undefined
  readonly profile: NpmBuildProfile
} {
  let outDir = path.join(APP_DIR, "dist", "npm")
  let binDir = path.join(os.homedir(), ".openagents", "bin")
  let pack = false
  let currentOnly = true
  let compress: BuildReleaseCompression = "none"
  let emitChecksums = false
  let releaseBaseUrl: string | undefined
  let profile: NpmBuildProfile = "cloud"

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === "--out-dir" && argv[i + 1]) {
      outDir = path.resolve(argv[i + 1]!)
      i += 1
    } else if (arg === "--bin-dir" && argv[i + 1]) {
      binDir = path.resolve(argv[i + 1]!)
      i += 1
    } else if (arg === "--pack") {
      pack = true
    } else if (arg === "--all-targets") {
      currentOnly = false
    } else if (arg === "--emit-checksums") {
      emitChecksums = true
    } else if (arg === "--release-base-url" && argv[i + 1]) {
      releaseBaseUrl = argv[i + 1]
      i += 1
    } else if (arg === "--profile" || arg?.startsWith("--profile=")) {
      const hasEq = arg.includes("=")
      const raw = (hasEq ? arg.slice("--profile=".length) : argv[i + 1])?.trim().toLowerCase()
      if (
        raw === "local-psionic" ||
        raw === "dev" ||
        raw === "cloud" ||
        raw === "v04-cloud" ||
        raw === "v05-cloud"
      ) {
        profile = raw
      } else {
        throw new Error(
          `Invalid --profile '${raw ?? ""}'. Expected: local-psionic, dev, cloud, v04-cloud, or v05-cloud.`
        )
      }
      if (!hasEq) i += 1
    } else if (arg === "--compress" || arg?.startsWith("--compress=")) {
      const hasEq = arg.includes("=")
      const next = hasEq ? arg.slice("--compress=".length) : argv[i + 1]
      const lower = next?.trim().toLowerCase()
      if (lower === "zstd" || lower === "gzip" || lower === "none") {
        compress = lower
        if (!hasEq) i += 1
      } else {
        compress = "zstd"
      }
      emitChecksums = true
    }
  }
  return { outDir, binDir, pack, currentOnly, compress, emitChecksums, releaseBaseUrl, profile }
}

export const POSIX_PSI_LAUNCHER_SH = `#!/bin/sh
set -eu

SOURCE="$0"
while [ -L "$SOURCE" ]; do
  LINK_DIR=$(CDPATH= cd -P -- "$(dirname -- "$SOURCE")" && pwd -P)
  TARGET=$(readlink "$SOURCE")
  case "$TARGET" in
    /*) SOURCE="$TARGET" ;;
    *) SOURCE="$LINK_DIR/$TARGET" ;;
  esac
done
SCRIPT_DIR=$(CDPATH= cd -P -- "$(dirname -- "$SOURCE")" && pwd -P)
PKG_DIR=$(CDPATH= cd -P -- "$SCRIPT_DIR/.." && pwd -P)

if [ -n "\${OA_PSIONIC_NATIVE_BIN:-}" ] && [ -f "\${OA_PSIONIC_NATIVE_BIN}" ] && [ -x "\${OA_PSIONIC_NATIVE_BIN}" ]; then
  OA_PSIONIC_BUNDLED_BIN_DIR=$(CDPATH= cd -P -- "$(dirname -- "$OA_PSIONIC_NATIVE_BIN")" && pwd -P)
  export OA_PSIONIC_BUNDLED_BIN_DIR
  exec "$OA_PSIONIC_NATIVE_BIN" "$@"
fi

UNAME_S=$(uname -s 2>/dev/null || echo "")
UNAME_M=$(uname -m 2>/dev/null || echo "")
OS_SLUG=""
ARCH_SLUG=""
case "$UNAME_S" in
  Darwin) OS_SLUG="darwin" ;;
  Linux) OS_SLUG="linux" ;;
esac
case "$UNAME_M" in
  arm64|aarch64) ARCH_SLUG="arm64" ;;
  x86_64|amd64) ARCH_SLUG="x64" ;;
esac

if [ -n "$OS_SLUG" ] && [ -n "$ARCH_SLUG" ]; then
  SLUG="\${OS_SLUG}-\${ARCH_SLUG}"
  for CAND in \\
    "$PKG_DIR/../psionic-code-\${SLUG}/bin/psionic-code" \\
    "$PKG_DIR/node_modules/@openagentsinc/psionic-code-\${SLUG}/bin/psionic-code" \\
    "$PKG_DIR/../@openagentsinc/psionic-code-\${SLUG}/bin/psionic-code"
  do
    if [ -f "$CAND" ] && [ -x "$CAND" ]; then
      OA_PSIONIC_BUNDLED_BIN_DIR=$(CDPATH= cd -P -- "$(dirname -- "$CAND")" && pwd -P)
      export OA_PSIONIC_BUNDLED_BIN_DIR
      exec "$CAND" "$@"
    fi
  done

  SEARCH_DIR="$PKG_DIR"
  while :; do
    CAND="$SEARCH_DIR/node_modules/@openagentsinc/psionic-code-\${SLUG}/bin/psionic-code"
    if [ -f "$CAND" ] && [ -x "$CAND" ]; then
      OA_PSIONIC_BUNDLED_BIN_DIR=$(CDPATH= cd -P -- "$(dirname -- "$CAND")" && pwd -P)
      export OA_PSIONIC_BUNDLED_BIN_DIR
      exec "$CAND" "$@"
    fi
    PARENT_DIR=$(dirname -- "$SEARCH_DIR")
    if [ "$PARENT_DIR" = "$SEARCH_DIR" ]; then
      break
    fi
    SEARCH_DIR="$PARENT_DIR"
  done
fi

exec node "$SCRIPT_DIR/psionic-code.js" "$@"
`

export const WINDOWS_PSI_CMD_LAUNCHER = [
  "@ECHO off",
  "SETLOCAL",
  'SET "SCRIPT_DIR=%~dp0"',
  'IF EXIST "%SCRIPT_DIR%..\\..\\psionic-code-win32-x64\\bin\\psionic-code.exe" (',
  '  SET "OA_PSIONIC_BUNDLED_BIN_DIR=%SCRIPT_DIR%..\\..\\psionic-code-win32-x64\\bin"',
  '  "%SCRIPT_DIR%..\\..\\psionic-code-win32-x64\\bin\\psionic-code.exe" %*',
  "  EXIT /B %ERRORLEVEL%",
  ")",
  'IF EXIST "%SCRIPT_DIR%..\\node_modules\\@openagentsinc\\psionic-code-win32-x64\\bin\\psionic-code.exe" (',
  '  SET "OA_PSIONIC_BUNDLED_BIN_DIR=%SCRIPT_DIR%..\\node_modules\\@openagentsinc\\psionic-code-win32-x64\\bin"',
  '  "%SCRIPT_DIR%..\\node_modules\\@openagentsinc\\psionic-code-win32-x64\\bin\\psionic-code.exe" %*',
  "  EXIT /B %ERRORLEVEL%",
  ")",
  'node "%SCRIPT_DIR%psionic-code.js" %*',
  "EXIT /B %ERRORLEVEL%",
  ""
].join("\r\n")

const WINDOWS_POSTINSTALL_MJS = `import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

if (process.platform === "win32") {
  const binDir = path.dirname(fileURLToPath(import.meta.url));
  const pkgDir = path.resolve(binDir, "..");
  const jsRelFromBin = (dotBinDir) => path.relative(dotBinDir, path.join(binDir, "psionic-code.js")).split("/").join("\\\\");
  const candidateDotBins = [
    path.resolve(pkgDir, "..", ".bin"),
    path.resolve(pkgDir, "..", "..", ".bin"),
  ];
  for (const dotBin of candidateDotBins) {
    if (!fs.existsSync(dotBin)) continue;
    const relJs = jsRelFromBin(dotBin);
    const cmdBody = ["@ECHO off", "SETLOCAL", \`node "%~dp0\\\\\${relJs}" %*\`, "EXIT /B %ERRORLEVEL%", ""].join("\\r\\n");
    for (const name of ["psi.cmd", "psionic-code.cmd"]) {
      const target = path.join(dotBin, name);
      if (fs.existsSync(target)) {
        try { fs.writeFileSync(target, cmdBody, "utf8"); } catch {}
      }
    }
  }
}
`

export const META_SHIM_JS = `#!/usr/bin/env node
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const selfDir = path.dirname(fileURLToPath(import.meta.url));
const slug = \`\${process.platform}-\${process.arch}\`;
const pkgName = \`@openagentsinc/psionic-code-\${slug}\`;
const binName = process.platform === "win32" ? "psionic-code.exe" : "psionic-code";

let binDir = "";
let binPath = "";
if (process.env.OA_PSIONIC_NATIVE_BIN && fs.existsSync(process.env.OA_PSIONIC_NATIVE_BIN)) {
  binPath = process.env.OA_PSIONIC_NATIVE_BIN;
  binDir = path.dirname(binPath);
} else {
  try {
    const pkgJsonPath = require.resolve(\`\${pkgName}/package.json\`);
    binDir = path.join(path.dirname(pkgJsonPath), "bin");
    binPath = path.join(binDir, binName);
  } catch {
    const siblingBinDir = path.resolve(selfDir, "..", "..", \`psionic-code-\${slug}\`, "bin");
    const siblingBin = path.join(siblingBinDir, binName);
    if (fs.existsSync(siblingBin)) {
      binDir = siblingBinDir;
      binPath = siblingBin;
    }
  }
}

if (!binPath || !fs.existsSync(binPath)) {
  process.stderr.write(
    \`psionic-code: native platform package '\${pkgName}' is not installed for \${slug}.\\n\` +
      \`Reinstall without --no-optional: npm install -g psionic-code\\n\`
  );
  process.exit(1);
}

const child = spawn(binPath, process.argv.slice(2), {
  stdio: "inherit",
  env: {
    ...process.env,
    OA_PSIONIC_BUNDLED_BIN_DIR: binDir,
  },
});

for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(sig, () => {
    try {
      child.kill(sig);
    } catch {
      // already exited
    }
  });
}

child.on("exit", (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
  } else {
    process.exit(code ?? 0);
  }
});
`

const ALIAS_SHIM_JS = `#!/usr/bin/env node
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const entry = require.resolve("@openagentsinc/psionic-code/bin/psionic-code.js");
await import(pathToFileURL(entry).href);
`

function copyIfPresent(src: string, dest: string, executable: boolean): boolean {
  if (!fs.existsSync(src)) return false
  fs.copyFileSync(src, dest)
  if (executable && process.platform !== "win32") {
    fs.chmodSync(dest, 0o755)
  }
  return true
}

/**
 * Resolve or download the exact target's `@opentui/core-<os>-<arch>` native FFI library
 * (`libopentui.dylib`, `libopentui.so`, or `opentui.dll`) so compiled standalone binaries
 * never need `node_modules/@opentui` at runtime.
 */
function resolveBreezSdkNodejsDir(): string {
  const walletPkgJson = path.resolve(APP_DIR, "..", "..", "packages", "wallet", "package.json")
  const candidateRoots: Array<string> = []
  if (fs.existsSync(walletPkgJson)) {
    try {
      const walletReq = createRequire(fs.realpathSync(walletPkgJson))
      const breezPkgJson = walletReq.resolve("@breeztech/breez-sdk-spark/package.json")
      candidateRoots.push(path.join(path.dirname(breezPkgJson), "nodejs"))
    } catch {
      // Fall through to direct candidate paths
    }
  }
  candidateRoots.push(
    path.resolve(APP_DIR, "..", "..", "packages", "wallet", "node_modules", "@breeztech", "breez-sdk-spark", "nodejs"),
    path.join(APP_DIR, "node_modules", "@breeztech", "breez-sdk-spark", "nodejs"),
    path.resolve(APP_DIR, "..", "..", "node_modules", "@breeztech", "breez-sdk-spark", "nodejs")
  )
  for (const dir of candidateRoots) {
    if (
      fs.existsSync(path.join(dir, "breez_sdk_spark_wasm_bg.wasm")) &&
      fs.existsSync(path.join(dir, "index.js")) &&
      fs.existsSync(path.join(dir, "storage", "index.cjs")) &&
      fs.existsSync(path.join(dir, "tree-store", "index.cjs"))
    ) {
      return dir
    }
  }
  throw new Error(
    `[build-npm] could not locate @breeztech/breez-sdk-spark/nodejs (WASM + SQLite storage) for v0.5+ wallet packaging.`
  )
}

function stageBreezSdkSparkRuntime(targetBinDir: string): void {
  const srcNodejs = resolveBreezSdkNodejsDir()
  const destDir = path.join(targetBinDir, "breez-sdk-spark")
  fs.rmSync(destDir, { recursive: true, force: true })
  fs.mkdirSync(destDir, { recursive: true })

  for (const file of [
    "index.js",
    "index.mjs",
    "package.json",
    "breez_sdk_spark_wasm.js",
    "breez_sdk_spark_wasm_bg.wasm"
  ]) {
    const src = path.join(srcNodejs, file)
    if (!fs.existsSync(src)) {
      throw new Error(`[build-npm] missing required Breez Spark SDK file: ${src}`)
    }
    fs.copyFileSync(src, path.join(destDir, file))
  }

  for (const subdir of ["storage", "tree-store"] as const) {
    const srcSub = path.join(srcNodejs, subdir)
    const destSub = path.join(destDir, subdir)
    fs.mkdirSync(destSub, { recursive: true })
    for (const file of ["index.cjs", "errors.cjs", "migrations.cjs", "package.json"]) {
      const src = path.join(srcSub, file)
      if (!fs.existsSync(src)) {
        throw new Error(`[build-npm] missing required Breez Spark SDK ${subdir} file: ${src}`)
      }
      fs.copyFileSync(src, path.join(destSub, file))
    }
  }
}

function resolveOpenTuiNativeLib(spec: PlatformTargetSpec): string {
  const corePkgJsonPath = path.join(APP_DIR, "node_modules", "@opentui", "core", "package.json")
  if (fs.existsSync(corePkgJsonPath)) {
    try {
      const coreReq = createRequire(fs.realpathSync(corePkgJsonPath))
      const targetPkgJsonPath = coreReq.resolve(`${spec.opentuiPkg}/package.json`)
      const targetPkgJson = JSON.parse(fs.readFileSync(targetPkgJsonPath, "utf8")) as {
        readonly version?: string
      }
      const libPath = path.join(path.dirname(targetPkgJsonPath), spec.opentuiLibFile)
      if (targetPkgJson.version === OPENTUI_VERSION && fs.existsSync(libPath)) {
        return libPath
      }
    } catch {
      // Cross-target optionalDependency not installed locally; fall through to local/tarball lookup.
    }
  }

  const localCandidates = [
    path.join(APP_DIR, "node_modules", spec.opentuiPkg, spec.opentuiLibFile),
    path.join(APP_DIR, "node_modules", "@opentui", "core", "node_modules", spec.opentuiPkg, spec.opentuiLibFile),
    path.resolve(APP_DIR, "..", "..", "node_modules", spec.opentuiPkg, spec.opentuiLibFile)
  ]
  for (const cand of localCandidates) {
    if (!fs.existsSync(cand)) continue
    try {
      const candPkgJsonPath = path.join(path.dirname(cand), "package.json")
      const candPkgJson = JSON.parse(fs.readFileSync(candPkgJsonPath, "utf8")) as {
        readonly version?: string
      }
      if (candPkgJson.version === OPENTUI_VERSION) return cand
    } catch {
      // Ignore candidate without matching package.json
    }
  }

  const cacheDir = path.join(
    os.homedir(),
    ".cache",
    "openagents",
    "opentui-native",
    OPENTUI_VERSION,
    spec.slug
  )
  const cachedLib = path.join(cacheDir, spec.opentuiLibFile)
  if (fs.existsSync(cachedLib) && fs.statSync(cachedLib).size > 0) {
    return cachedLib
  }

  fs.mkdirSync(cacheDir, { recursive: true })
  const shortPkg = spec.opentuiPkg.replace(/^@opentui\//, "")
  const tgzUrl = `https://registry.npmjs.org/${spec.opentuiPkg}/-/${shortPkg}-${OPENTUI_VERSION}.tgz`
  const tmpTgz = path.join(cacheDir, `${shortPkg}-${OPENTUI_VERSION}.tgz`)
  const tmpExtract = path.join(cacheDir, "extract")
  fs.rmSync(tmpExtract, { recursive: true, force: true })
  fs.mkdirSync(tmpExtract, { recursive: true })

  try {
    console.log(`[build-npm] fetching ${spec.opentuiPkg}@${OPENTUI_VERSION} native FFI lib…`)
    execFileSync("curl", ["-fsSL", "--retry", "2", "--max-time", "60", "-o", tmpTgz, tgzUrl], {
      stdio: "inherit"
    })
    execFileSync("tar", ["-C", tmpExtract, "-xzf", tmpTgz], { stdio: "inherit" })
    const extracted = path.join(tmpExtract, "package", spec.opentuiLibFile)
    if (!fs.existsSync(extracted)) {
      throw new Error(`Expected ${spec.opentuiLibFile} inside ${tgzUrl}`)
    }
    fs.copyFileSync(extracted, cachedLib)
    return cachedLib
  } finally {
    fs.rmSync(tmpTgz, { force: true })
    fs.rmSync(tmpExtract, { recursive: true, force: true })
  }
}

function resolvePinnedPsionicReleaseDir(spec: PlatformTargetSpec): string | null {
  const asset = PSIONIC_SIDECAR_RELEASE.assets[spec.slug]
  if (!asset) return null
  const cacheDir = path.join(
    os.homedir(),
    ".cache",
    "openagents",
    "psionic-release",
    PSIONIC_SIDECAR_RELEASE.tag,
    spec.slug
  )
  const stampFile = path.join(cacheDir, ".sha256")
  if (fs.existsSync(stampFile) && fs.readFileSync(stampFile, "utf8").trim() === asset.sha256) {
    return cacheDir
  }

  fs.rmSync(cacheDir, { recursive: true, force: true })
  fs.mkdirSync(cacheDir, { recursive: true })
  const url = `https://github.com/${PSIONIC_SIDECAR_RELEASE.repo}/releases/download/${PSIONIC_SIDECAR_RELEASE.tag}/${asset.filename}`
  const tmpTgz = path.join(cacheDir, asset.filename)
  try {
    console.log(`[build-npm] fetching ${PSIONIC_SIDECAR_RELEASE.tag} sidecar bundle (${spec.slug})…`)
    execFileSync("curl", ["-fsSL", "--retry", "2", "--max-time", "120", "-o", tmpTgz, url], {
      stdio: "inherit"
    })
    const actualSha = crypto.createHash("sha256").update(fs.readFileSync(tmpTgz)).digest("hex")
    if (actualSha !== asset.sha256) {
      throw new Error(
        `SHA-256 mismatch for ${asset.filename} (expected ${asset.sha256}, got ${actualSha})`
      )
    }
    execFileSync("tar", ["-C", cacheDir, "-xzf", tmpTgz], { stdio: "inherit" })
    fs.writeFileSync(stampFile, `${asset.sha256}\n`)
    return cacheDir
  } finally {
    fs.rmSync(tmpTgz, { force: true })
  }
}

function resolveNativeSidecarPath(
  spec: PlatformTargetSpec,
  binDir: string,
  fileName: string
): string | null {
  // Always prefer the pinned OpenAgentsInc/psionic GitHub Release tarball first so stale local
  // ~/.openagents/bin/<slug> files never silently shadow a newly bumped PSIONIC_SIDECAR_RELEASE!
  const releaseDir = resolvePinnedPsionicReleaseDir(spec)
  if (releaseDir) {
    const fromRelease = path.join(releaseDir, fileName)
    if (fs.existsSync(fromRelease) && fs.statSync(fromRelease).size > 0) {
      return fromRelease
    }
  }
  const hostSlug = `${process.platform}-${process.arch}`
  const candidates = [
    path.join(binDir, spec.slug, fileName),
    path.join(APP_DIR, "..", "..", "runtime", "local", "build", `stage-${spec.slug}`, fileName),
    ...(spec.slug === hostSlug ? [path.join(binDir, fileName)] : [])
  ]
  for (const cand of candidates) {
    if (fs.existsSync(cand) && fs.statSync(cand).size > 0) {
      return cand
    }
  }
  return null
}

export const BUN_COMPILE_NO_ENV_OPTIONS_ARG = "--compile-exec-argv=--no-env-options" as const

export function isBunBytecodeEnabled(
  env: Readonly<Record<string, string | undefined>> = process.env
): boolean {
  return env["PSIONIC_BUN_BYTECODE"] !== "0"
}

export interface BuildBunCompileArgsOptions {
  readonly bunTarget: string
  readonly profile: NpmBuildProfile
  readonly outExe: string
  readonly entrypointPath?: string | undefined
  readonly enableBytecode?: boolean | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
}

export function buildBunCompileArgs(options: BuildBunCompileArgsOptions): readonly string[] {
  const useBytecode =
    options.enableBytecode ?? isBunBytecodeEnabled(options.env ?? process.env)
  return [
    "build",
    "--compile",
    ...(useBytecode ? ["--bytecode", "--format=esm"] : []),
    BUN_COMPILE_NO_ENV_OPTIONS_ARG,
    `--target=${options.bunTarget}`,
    ...buildProfileCompileArgs(options.profile),
    ...EXTERNAL_OPENTUI_NATIVE_PKGS.flatMap((pkg) => ["--external", pkg]),
    options.entrypointPath ?? path.join(APP_DIR, "src", "cli.ts"),
    "--outfile",
    options.outExe
  ]
}

export function isUnsupportedBunBytecodeError(err: unknown): boolean {
  const rec = err as {
    readonly message?: unknown
    readonly stderr?: unknown
    readonly stdout?: unknown
  } | null
  const toText = (v: unknown): string =>
    Buffer.isBuffer(v) ? v.toString("utf8") : typeof v === "string" ? v : ""
  const combined = `${toText(rec?.message)}\n${toText(rec?.stderr)}\n${toText(rec?.stdout)}`.toLowerCase()
  if (!combined.includes("bytecode")) return false
  return (
    combined.includes("unsupported") ||
    combined.includes("not supported") ||
    combined.includes("cross-compil") ||
    combined.includes("cannot") ||
    combined.includes("failed") ||
    combined.includes("target") ||
    combined.includes("format")
  )
}

export function runBunCompileWithBytecodeFallback(
  options: BuildBunCompileArgsOptions & {
    readonly cwd?: string | undefined
    readonly hostBunTarget?: string | undefined
    readonly execBun?: ((args: readonly string[]) => void) | undefined
  }
): {
  readonly usedBytecode: boolean
  readonly retriedWithoutBytecode: boolean
  readonly args: readonly string[]
} {
  const cwd = options.cwd ?? APP_DIR
  const hostTarget =
    options.hostBunTarget ??
    `bun-${process.platform === "win32" ? "windows" : process.platform}-${process.arch}`
  const isCrossTarget = options.bunTarget !== hostTarget
  const defaultExec = (args: readonly string[]): void => {
    const out = execFileSync("bun", [...args], {
      cwd,
      stdio: ["ignore", "pipe", "pipe"]
    })
    if (out.byteLength > 0) {
      process.stdout.write(out)
    }
  }
  const execBun = options.execBun ?? defaultExec
  const initialBytecode =
    options.enableBytecode ?? isBunBytecodeEnabled(options.env ?? process.env)
  const primaryArgs = buildBunCompileArgs({
    ...options,
    enableBytecode: initialBytecode
  })

  try {
    execBun(primaryArgs)
    return {
      usedBytecode: initialBytecode,
      retriedWithoutBytecode: false,
      args: primaryArgs
    }
  } catch (err) {
    if (!initialBytecode || (!isCrossTarget && !isUnsupportedBunBytecodeError(err))) {
      const rec = err as { readonly stderr?: unknown; readonly stdout?: unknown } | null
      if (Buffer.isBuffer(rec?.stdout) && rec.stdout.byteLength > 0) process.stdout.write(rec.stdout)
      if (Buffer.isBuffer(rec?.stderr) && rec.stderr.byteLength > 0) process.stderr.write(rec.stderr)
      throw err
    }
    fs.rmSync(options.outExe, { force: true })
    console.warn(
      `[build-npm] --bytecode unsupported on ${options.bunTarget}; retrying cleanly without --bytecode (preserving ${BUN_COMPILE_NO_ENV_OPTIONS_ARG})…`
    )
    const fallbackArgs = buildBunCompileArgs({
      ...options,
      enableBytecode: false
    })
    execBun(fallbackArgs)
    return {
      usedBytecode: false,
      retriedWithoutBytecode: true,
      args: fallbackArgs
    }
  }
}

function buildPlatformPackage(
  spec: PlatformTargetSpec,
  outDir: string,
  binDir: string,
  version: string,
  profile: NpmBuildProfile = "cloud"
): string {
  const pkgDir = path.join(outDir, `psionic-code-${spec.slug}`)
  const targetBinDir = path.join(pkgDir, "bin")
  fs.rmSync(pkgDir, { recursive: true, force: true })
  fs.mkdirSync(targetBinDir, { recursive: true })

  const outExe = path.join(targetBinDir, `psionic-code${spec.exeExt}`)
  const bunTarget = `bun-${spec.os === "win32" ? "windows" : spec.os}-${spec.cpu}`
  runBunCompileWithBytecodeFallback({
    bunTarget,
    profile,
    outExe,
    cwd: APP_DIR
  })

  const staged: string[] = [`psionic-code${spec.exeExt}`]

  // Stage target-matched @opentui/core native FFI library (`libopentui.{dylib,so,dll}`)
  const opentuiLibSrc = resolveOpenTuiNativeLib(spec)
  const opentuiLibDest = path.join(targetBinDir, spec.opentuiLibFile)
  fs.copyFileSync(opentuiLibSrc, opentuiLibDest)
  if (spec.os !== "win32") {
    fs.chmodSync(opentuiLibDest, 0o755)
  }
  staged.push(spec.opentuiLibFile)

  // Stage @breeztech/breez-sdk-spark WASM + SQLite runtime strictly in v0.5+ wallet builds.
  if (isWalletEnabledForProfile(profile, version)) {
    stageBreezSdkSparkRuntime(targetBinDir)
    staged.push("breez-sdk-spark/")
  }

  const requiredSet = new Set(spec.nativeFiles)
  for (const file of [...spec.nativeFiles, ...spec.optionalNativeFiles]) {
    if (isLazyCudaKernelFile(file)) {
      throw new Error(
        `[build-npm] Refusing to stage lazy CUDA kernel blob '${file}' into base platform package ${spec.npmName} (#14990).`
      )
    }
    const src = resolveNativeSidecarPath(spec, binDir, file)
    if (!src) {
      if (requiredSet.has(file)) {
        throw new Error(
          `[build-npm] missing required native sidecar '${file}' for ${spec.slug} (checked ${path.join(binDir, spec.slug)} and pinned release ${PSIONIC_SIDECAR_RELEASE.tag})`
        )
      }
      continue
    }
    const isKernel = file.endsWith(".metal") || file.endsWith(".ptxb") || file.endsWith(".cu")
    const destPath = path.join(targetBinDir, file)
    if (copyIfPresent(src, destPath, !isKernel)) {
      if (spec.os === "linux" && !isKernel) {
        if (sanitizeLinuxElfFileInPlace(destPath)) {
          console.log(`[build-npm] sanitized Nix ELF interpreter -> FHS on ${spec.slug}/${file}`)
        }
      }
      staged.push(file)
    }
  }

  assertPlatformPackageExcludesLazyCudaKernels(pkgDir)

  const pkgJson = {
    name: spec.npmName,
    version,
    license: PKG_JSON.license,
    description: `Native platform binary + OpenTUI FFI + Psionic/swarm sidecars for Psionic Code (${spec.slug}).`,
    os: [spec.os],
    cpu: [spec.cpu],
    files: ["bin/"],
    repository: {
      type: "git",
      url: "https://github.com/OpenAgentsInc/openagents.git",
      directory: "apps/psionic-code"
    }
  }
  fs.writeFileSync(path.join(pkgDir, "package.json"), `${JSON.stringify(pkgJson, null, 2)}\n`)
  console.log(`[build-npm] staged ${spec.npmName}@${version}: ${staged.join(", ")}`)
  return pkgDir
}

function stageCrossPlatformLauncherBins(targetBinDir: string, jsShimSource: string): void {
  const shimJsPath = path.join(targetBinDir, "psionic-code.js")
  fs.writeFileSync(shimJsPath, jsShimSource, { mode: 0o755 })
  for (const posixName of ["psi", "psionic-code"] as const) {
    const posixPath = path.join(targetBinDir, posixName)
    fs.writeFileSync(posixPath, POSIX_PSI_LAUNCHER_SH, { mode: 0o755 })
    if (process.platform !== "win32") {
      fs.chmodSync(posixPath, 0o755)
    }
  }
  for (const cmdName of ["psi.cmd", "psionic-code.cmd"] as const) {
    fs.writeFileSync(path.join(targetBinDir, cmdName), WINDOWS_PSI_CMD_LAUNCHER, "utf8")
  }
  fs.writeFileSync(path.join(targetBinDir, "postinstall.mjs"), WINDOWS_POSTINSTALL_MJS, "utf8")
}

export function buildMetaPackage(outDir: string, version: string): string {
  const pkgDir = path.join(outDir, "scoped-psionic-code")
  const targetBinDir = path.join(pkgDir, "bin")
  fs.rmSync(pkgDir, { recursive: true, force: true })
  fs.mkdirSync(targetBinDir, { recursive: true })

  stageCrossPlatformLauncherBins(targetBinDir, META_SHIM_JS)

  const optionalDependencies: Record<string, string> = {}
  for (const spec of PLATFORM_TARGETS) {
    optionalDependencies[spec.npmName] = version
  }

  const pkgJson = {
    name: "@openagentsinc/psionic-code",
    version,
    license: PKG_JSON.license,
    type: "module",
    description: PKG_JSON.description,
    homepage: PKG_JSON.homepage ?? "https://openagents.com/psionic-code",
    ...(PKG_JSON.keywords ? { keywords: PKG_JSON.keywords } : {}),
    bin: {
      "psionic-code": "./bin/psionic-code",
      psi: "./bin/psi"
    },
    exports: {
      "./bin/psi": "./bin/psi",
      "./bin/psionic-code": "./bin/psionic-code",
      "./bin/psionic-code.js": "./bin/psionic-code.js"
    },
    scripts: {
      postinstall: "node ./bin/postinstall.mjs"
    },
    files: ["bin/", "README.md", "LICENSE"],
    engines: {
      node: ">=18.0.0"
    },
    optionalDependencies,
    repository: {
      type: "git",
      url: "https://github.com/OpenAgentsInc/openagents.git",
      directory: "apps/psionic-code"
    }
  }
  fs.writeFileSync(path.join(pkgDir, "package.json"), `${JSON.stringify(pkgJson, null, 2)}\n`)
  if (fs.existsSync(path.join(APP_DIR, "README.md"))) {
    fs.copyFileSync(path.join(APP_DIR, "README.md"), path.join(pkgDir, "README.md"))
  }
  const repoLicense = path.resolve(APP_DIR, "..", "..", "LICENSE")
  if (fs.existsSync(repoLicense)) {
    fs.copyFileSync(repoLicense, path.join(pkgDir, "LICENSE"))
  }
  console.log(`[build-npm] staged @openagentsinc/psionic-code@${version}`)
  return pkgDir
}

export function buildUnscopedAliasPackage(outDir: string, version: string): string {
  const pkgDir = path.join(outDir, "psionic-code")
  const targetBinDir = path.join(pkgDir, "bin")
  fs.rmSync(pkgDir, { recursive: true, force: true })
  fs.mkdirSync(targetBinDir, { recursive: true })

  stageCrossPlatformLauncherBins(targetBinDir, ALIAS_SHIM_JS)

  const pkgJson = {
    name: "psionic-code",
    version,
    license: PKG_JSON.license,
    type: "module",
    description: PKG_JSON.description,
    homepage: PKG_JSON.homepage ?? "https://openagents.com/psionic-code",
    ...(PKG_JSON.keywords ? { keywords: PKG_JSON.keywords } : {}),
    bin: {
      "psionic-code": "./bin/psionic-code",
      psi: "./bin/psi"
    },
    scripts: {
      postinstall: "node ./bin/postinstall.mjs"
    },
    files: ["bin/", "README.md", "LICENSE"],
    engines: {
      node: ">=18.0.0"
    },
    dependencies: {
      "@openagentsinc/psionic-code": version
    },
    repository: {
      type: "git",
      url: "https://github.com/OpenAgentsInc/openagents.git",
      directory: "apps/psionic-code"
    }
  }
  fs.writeFileSync(path.join(pkgDir, "package.json"), `${JSON.stringify(pkgJson, null, 2)}\n`)
  if (fs.existsSync(path.join(APP_DIR, "README.md"))) {
    fs.copyFileSync(path.join(APP_DIR, "README.md"), path.join(pkgDir, "README.md"))
  }
  const repoLicense = path.resolve(APP_DIR, "..", "..", "LICENSE")
  if (fs.existsSync(repoLicense)) {
    fs.copyFileSync(repoLicense, path.join(pkgDir, "LICENSE"))
  }
  console.log(`[build-npm] staged unscoped alias psionic-code@${version}`)
  return pkgDir
}

const isDirectExecution =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isDirectExecution) {
  const opts = parseArgs(process.argv.slice(2))
  fs.mkdirSync(opts.outDir, { recursive: true })

  const currentSlug = `${process.platform}-${process.arch}`
  const targets = opts.currentOnly
    ? PLATFORM_TARGETS.filter((t) => t.slug === currentSlug)
    : PLATFORM_TARGETS

  const builtDirs: string[] = []
  const checksumEntries: ChecksumManifestEntry[] = []
  for (const spec of targets) {
    const pkgDir = buildPlatformPackage(
      spec,
      opts.outDir,
      opts.binDir,
      PKG_JSON.version,
      opts.profile
    )
    builtDirs.push(pkgDir)

    if (opts.emitChecksums || opts.compress !== "none") {
      const binFile = path.join(pkgDir, "bin", `psionic-code${spec.exeExt}`)
      const ext =
        opts.compress === "zstd" ? ".zst" : opts.compress === "gzip" ? ".gz" : ""
      const artifactFileName = `psionic-code-${PKG_JSON.version}-${spec.slug}${spec.exeExt}${ext}`
      const releasesDir = path.join(opts.outDir, "releases")
      const outArtifact = path.join(releasesDir, artifactFileName)
      const packaged = compressBinaryArtifact(binFile, outArtifact, opts.compress)
      checksumEntries.push({
        slug: spec.slug,
        fileName: artifactFileName,
        relativePath: path.relative(opts.outDir, packaged.outputPath),
        sha256: packaged.sha256,
        sizeBytes: packaged.sizeBytes,
        compression: packaged.compression
      })
    }
  }
  builtDirs.push(buildMetaPackage(opts.outDir, PKG_JSON.version))
  builtDirs.push(buildUnscopedAliasPackage(opts.outDir, PKG_JSON.version))

  if (opts.profile === "local-psionic") {
    console.log(`[build-npm] running 4-layer v0.2 local-Psionic bundle purity gate…`)
    const receipt = verifyLocalBundle({ outDir: opts.outDir })
    console.log(
      `[build-npm] purity gate: layer1=${receipt.layer1.ok ? "PASS" : "FAIL"} (${receipt.layer1.forbiddenModulesFound.length} forbidden) · ` +
        `layer2=${receipt.layer2.ok ? "PASS" : "FAIL"} (${receipt.layer2.forbiddenStringsFound.length} forbidden) · ` +
        `layer3=${receipt.layer3.ok ? "PASS" : "FAIL"} (${receipt.layer3.binariesScanned.length} bin) · ` +
        `layer4=${receipt.layer4.ok ? "PASS" : "FAIL"} (${receipt.layer4.passedCount}/${receipt.layer4.totalCount} smoke)`
    )
    if (!receipt.ok) {
      if (receipt.layer1.forbiddenModulesFound.length > 0) {
        console.error(
          `[build-npm] PURITY FAIL (Layer 1 forbidden modules): ${receipt.layer1.forbiddenModulesFound.join(", ")}`
        )
      }
      if (receipt.layer2.forbiddenStringsFound.length > 0) {
        console.error(
          `[build-npm] PURITY FAIL (Layer 2 forbidden JS strings): ${receipt.layer2.forbiddenStringsFound.join(", ")}`
        )
      }
      for (const [bin, hits] of Object.entries(receipt.layer3.forbiddenStringsByBinary)) {
        if (hits.length > 0) {
          console.error(
            `[build-npm] PURITY FAIL (Layer 3 forbidden binary strings in ${bin}): ${hits.join(", ")}`
          )
        }
      }
      for (const chk of receipt.layer4.checks) {
        if (!chk.passed) {
          console.error(`[build-npm] PURITY FAIL (Layer 4 smoke ${chk.name}): ${chk.detail}`)
        }
      }
      process.exit(1)
    }
    console.log(
      `[build-npm] wrote verified purity receipt: ${path.join(opts.outDir, "purity-receipt.json")}`
    )
  } else if (opts.profile === "cloud" || opts.profile === "v05-cloud") {
    console.log(
      `[build-npm] running ${opts.profile === "v05-cloud" ? "v0.5" : "v0.3"} unified Local+Cloud bundle verification gate…`
    )
    const receipt = verifyCloudBundle({
      outDir: opts.outDir,
      profile: opts.profile
    })
    const passedCount = receipt.checks.filter((c) => c.passed).length
    console.log(
      `[build-npm] cloud gate: ${receipt.ok ? "PASS" : "FAIL"} (${passedCount}/${receipt.checks.length} smoke)`
    )
    if (!receipt.ok) {
      for (const chk of receipt.checks) {
        if (!chk.passed) {
          console.error(`[build-npm] CLOUD GATE FAIL (${chk.name}): ${chk.detail}`)
        }
      }
      process.exit(1)
    }
    console.log(
      `[build-npm] wrote verified cloud receipt: ${path.join(opts.outDir, "cloud-receipt.json")}`
    )
  }

  if (opts.emitChecksums && checksumEntries.length > 0) {
    const checksumsPath = writeChecksumsManifest(
      opts.outDir,
      PKG_JSON.version,
      checksumEntries,
      opts.releaseBaseUrl
    )
    console.log(`[build-npm] wrote release checksums manifest: ${checksumsPath}`)
  }

  if (opts.pack) {
    for (const dir of builtDirs) {
      execFileSync("npm", ["pack", "--pack-destination", opts.outDir], {
        cwd: dir,
        stdio: "inherit"
      })
    }
  }
}
