#!/usr/bin/env bun
/**
 * Build publishable npm packages for Psionic Code:
 *   1. `@openagentsinc/psionic-code-<os>-<arch>` — platform optionalDependency bundling
 *      compiled Bun CLI binary + Psionic inference binaries + kernels + `openagents-swarm`
 *   2. `@openagentsinc/psionic-code` — meta-package with Node 18+-compatible `bin/psionic-code.js`
 *   3. `psionic-code` — unscoped npm alias wrapper (`npx psionic-code`, `npm i -g psionic-code`)
 *
 * Usage:
 *   bun apps/psionic-code/scripts/build-npm.ts [--out-dir dist/npm] [--bin-dir ~/.openagents/bin] [--pack]
 */
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url))
const APP_DIR = path.resolve(SCRIPT_DIR, "..")
const PKG_JSON = JSON.parse(fs.readFileSync(path.join(APP_DIR, "package.json"), "utf8")) as {
  readonly version: string
  readonly license: string
  readonly description: string
}

interface PlatformTargetSpec {
  readonly slug: string
  readonly os: NodeJS.Platform
  readonly cpu: string
  readonly npmName: string
  readonly exeExt: string
  readonly nativeFiles: readonly string[]
  readonly optionalNativeFiles: readonly string[]
}

const PLATFORM_TARGETS: readonly PlatformTargetSpec[] = [
  {
    slug: "darwin-arm64",
    os: "darwin",
    cpu: "arm64",
    npmName: "@openagentsinc/psionic-code-darwin-arm64",
    exeExt: "",
    nativeFiles: ["psionic-qwen4-serve", "qwen4-kernels.metal", "openagents-swarm"],
    optionalNativeFiles: ["psionic-inkling-serve", "inkling-kernels.metal"]
  },
  {
    slug: "linux-x64",
    os: "linux",
    cpu: "x64",
    npmName: "@openagentsinc/psionic-code-linux-x64",
    exeExt: "",
    nativeFiles: ["openagents-swarm"],
    optionalNativeFiles: [
      "psionic-qwen4-serve",
      "qwen4-kernels-cuda.ptxb",
      "psionic-inkling-serve",
      "inkling-kernels-cuda.ptxb"
    ]
  },
  {
    slug: "linux-arm64",
    os: "linux",
    cpu: "arm64",
    npmName: "@openagentsinc/psionic-code-linux-arm64",
    exeExt: "",
    nativeFiles: ["openagents-swarm"],
    optionalNativeFiles: [
      "psionic-qwen4-serve",
      "qwen4-kernels-cuda.ptxb",
      "psionic-inkling-serve",
      "inkling-kernels-cuda.ptxb"
    ]
  },
  {
    slug: "win32-x64",
    os: "win32",
    cpu: "x64",
    npmName: "@openagentsinc/psionic-code-win32-x64",
    exeExt: ".exe",
    nativeFiles: [],
    optionalNativeFiles: [
      "psionic-qwen4-serve.exe",
      "qwen4-kernels-cuda.ptxb",
      "psionic-inkling-serve.exe",
      "inkling-kernels-cuda.ptxb",
      "openagents-swarm.exe"
    ]
  },
  {
    slug: "darwin-x64",
    os: "darwin",
    cpu: "x64",
    npmName: "@openagentsinc/psionic-code-darwin-x64",
    exeExt: "",
    nativeFiles: [],
    optionalNativeFiles: []
  }
]

function parseArgs(argv: readonly string[]): {
  readonly outDir: string
  readonly binDir: string
  readonly pack: boolean
  readonly currentOnly: boolean
} {
  let outDir = path.join(APP_DIR, "dist", "npm")
  let binDir = path.join(os.homedir(), ".openagents", "bin")
  let pack = false
  let currentOnly = true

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
    }
  }
  return { outDir, binDir, pack, currentOnly }
}

const META_SHIM_JS = `#!/usr/bin/env node
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const slug = \`\${process.platform}-\${process.arch}\`;
const pkgName = \`@openagentsinc/psionic-code-\${slug}\`;
const binName = process.platform === "win32" ? "psionic-code.exe" : "psionic-code";

let binDir = "";
let binPath = "";
try {
  const pkgJsonPath = require.resolve(\`\${pkgName}/package.json\`);
  binDir = path.join(path.dirname(pkgJsonPath), "bin");
  binPath = path.join(binDir, binName);
} catch {
  // Handled below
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

function buildPlatformPackage(
  spec: PlatformTargetSpec,
  outDir: string,
  binDir: string,
  version: string
): string {
  const pkgDir = path.join(outDir, `psionic-code-${spec.slug}`)
  const targetBinDir = path.join(pkgDir, "bin")
  fs.rmSync(pkgDir, { recursive: true, force: true })
  fs.mkdirSync(targetBinDir, { recursive: true })

  const outExe = path.join(targetBinDir, `psionic-code${spec.exeExt}`)
  const bunTarget = `bun-${spec.os === "win32" ? "windows" : spec.os}-${spec.cpu}`
  execFileSync(
    "bun",
    ["build", "--compile", `--target=${bunTarget}`, path.join(APP_DIR, "src", "cli.ts"), "--outfile", outExe],
    { cwd: APP_DIR, stdio: "inherit" }
  )

  const staged: string[] = [`psionic-code${spec.exeExt}`]
  for (const file of [...spec.nativeFiles, ...spec.optionalNativeFiles]) {
    const src = path.join(binDir, file)
    const isKernel = file.endsWith(".metal") || file.endsWith(".ptxb") || file.endsWith(".cu")
    if (copyIfPresent(src, path.join(targetBinDir, file), !isKernel)) {
      staged.push(file)
    }
  }

  const pkgJson = {
    name: spec.npmName,
    version,
    license: PKG_JSON.license,
    description: `Native platform binary + Psionic Metal/CUDA & BEP 52 swarm sidecars for Psionic Code (${spec.slug}).`,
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

function buildMetaPackage(outDir: string, version: string): string {
  const pkgDir = path.join(outDir, "scoped-psionic-code")
  const targetBinDir = path.join(pkgDir, "bin")
  fs.rmSync(pkgDir, { recursive: true, force: true })
  fs.mkdirSync(targetBinDir, { recursive: true })

  const shimPath = path.join(targetBinDir, "psionic-code.js")
  fs.writeFileSync(shimPath, META_SHIM_JS, { mode: 0o755 })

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
    bin: {
      "psionic-code": "./bin/psionic-code.js",
      psi: "./bin/psionic-code.js"
    },
    exports: {
      "./bin/psionic-code.js": "./bin/psionic-code.js"
    },
    files: ["bin/", "README.md"],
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
  console.log(`[build-npm] staged @openagentsinc/psionic-code@${version}`)
  return pkgDir
}

function buildUnscopedAliasPackage(outDir: string, version: string): string {
  const pkgDir = path.join(outDir, "psionic-code")
  const targetBinDir = path.join(pkgDir, "bin")
  fs.rmSync(pkgDir, { recursive: true, force: true })
  fs.mkdirSync(targetBinDir, { recursive: true })

  const shimPath = path.join(targetBinDir, "psionic-code.js")
  fs.writeFileSync(shimPath, ALIAS_SHIM_JS, { mode: 0o755 })

  const pkgJson = {
    name: "psionic-code",
    version,
    license: PKG_JSON.license,
    type: "module",
    description: `${PKG_JSON.description} (unscoped alias for @openagentsinc/psionic-code)`,
    bin: {
      "psionic-code": "./bin/psionic-code.js",
      psi: "./bin/psionic-code.js"
    },
    files: ["bin/", "README.md"],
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
  console.log(`[build-npm] staged unscoped alias psionic-code@${version}`)
  return pkgDir
}

const opts = parseArgs(process.argv.slice(2))
fs.mkdirSync(opts.outDir, { recursive: true })

const currentSlug = `${process.platform}-${process.arch}`
const targets = opts.currentOnly
  ? PLATFORM_TARGETS.filter((t) => t.slug === currentSlug)
  : PLATFORM_TARGETS

const builtDirs: string[] = []
for (const spec of targets) {
  builtDirs.push(buildPlatformPackage(spec, opts.outDir, opts.binDir, PKG_JSON.version))
}
builtDirs.push(buildMetaPackage(opts.outDir, PKG_JSON.version))
builtDirs.push(buildUnscopedAliasPackage(opts.outDir, PKG_JSON.version))

if (opts.pack) {
  for (const dir of builtDirs) {
    execFileSync("npm", ["pack", "--pack-destination", opts.outDir], {
      cwd: dir,
      stdio: "inherit"
    })
  }
}
