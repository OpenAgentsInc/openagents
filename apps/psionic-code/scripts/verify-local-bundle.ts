#!/usr/bin/env bun
/**
 * 4-Layer Automated v0.2 Local-Psionic Bundle Purity Gate.
 *
 * Verifies that the shipped `local-psionic` v0.2 build physically contains 0 bytes
 * of OpenAgents Cloud auth/WorkOS/gateway, BYOK cloud LLM providers, third-party local
 * probes (Ollama/LM Studio), remote-control bridge, self-hosted runner, egress proxy,
 * OTLP telemetry, self-updater, or dead GitHub tools, while shipping Terminal-Bench (`/bench`).
 *
 * Layers:
 *   1. Bun Metafile Graph Audit (`v02-metafile.json`)
 *   2. Plain-JS Bundle Case-Insensitive String Scan (`v02-inspect.js`)
 *   3. Compiled Native Binary Byte Scan (`dist/npm/psionic-code-*\/bin/psionic-code[.exe]`)
 *   4. Compiled Host Binary Live Smoke Tests (5/5, including live `-p "/bench help"`)
 *
 * Writes `dist/npm/purity-receipt.json` and exits non-zero on any failure.
 */
import { execFileSync, spawnSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import {
  assertLinuxSidecarGlibcCompatibility,
  inspectLinuxElfSymbolVersions
} from "../../../packages/agent/src/sidecars/binaryResolver.ts"

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url))
const APP_DIR = path.resolve(SCRIPT_DIR, "..")
const PKG_JSON = JSON.parse(fs.readFileSync(path.join(APP_DIR, "package.json"), "utf8")) as {
  readonly version: string
}

export const EXTERNAL_OPENTUI_NATIVE_PKGS = [
  "@opentui/core-darwin-arm64",
  "@opentui/core-darwin-x64",
  "@opentui/core-linux-x64",
  "@opentui/core-linux-arm64",
  "@opentui/core-linux-x64-musl",
  "@opentui/core-linux-arm64-musl",
  "@opentui/core-win32-x64",
  "@opentui/core-win32-arm64"
] as const

export const LOCAL_PSIONIC_DEFINE_ARGS: readonly string[] = [
  "--define",
  '__PSIONIC_BUILD_PROFILE__="local-psionic"',
  "--define",
  "__PSIONIC_FEATURE_CLOUD__=false",
  "--define",
  "__PSIONIC_FEATURE_REMOTE__=false",
  "--define",
  "__PSIONIC_FEATURE_OTEL__=false",
  "--define",
  "__PSIONIC_FEATURE_UPDATER__=false",
  "--define",
  "__PSIONIC_FEATURE_DEV_TBENCH__=true",
  "--define",
  "__PSIONIC_FEATURE_WORKSPACE_TRUST__=false",
  "--define",
  "__PSIONIC_FEATURE_DELEGATES__=false",
  "--define",
  "__PSIONIC_FEATURE_TRACE_SELLER__=false",
  "--define",
  "__PSIONIC_FEATURE_WALLET__=false",
  "--define",
  "__PSIONIC_FEATURE_EARN__=false"
]

export const FORBIDDEN_MODULE_PATTERNS: readonly string[] = [
  "src/auth/openagentsAuth.ts",
  "src/modes/authCli.ts",
  "src/modes/cloudSyncConfig.ts",
  "src/modes/shareMode.ts",
  "src/modes/updateCli.ts",
  "src/remote/",
  "src/proxy/",
  "src/telemetry/otel.ts",
  "src/chat/customProviders.ts",
  "src/chat/imageGenCloud.ts",
  "src/chat/rsiCloud.ts",
  "src/capabilities/cloud.live.ts",
  "src/capabilities/delegates.live.ts",
  "src/capabilities/wallet.live.ts",
  "src/modes/walletCli.ts",
  "src/wallet/",
  "src/tools/walletTools.ts",
  "src/tui/modals/walletModal.ts",
  "src/tui/modals/walletQr.ts",
  "packages/wallet/",
  "src/chat/delegationPolicy.ts",
  "src/chat/delegationRouter.ts",
  "src/chat/delegationCommands.ts",
  "src/chat/subagentHarnesses.ts",
  "src/chat/harnesses/",
  "apps/psionic-code/src/delegates/",
  "src/capabilities/traceSeller.live.ts",
  "src/capabilities/earn.live.ts",
  "src/earn/",
  "src/modes/earnCli.ts",
  "src/tui/earnTranscriptView.ts",
  "packages/shared/src/earn-concierge.ts",
  "packages/trace-seller/",
  "packages/shared/src/trace-broker.ts",
  "packages/agent/src/tools/githubTools.ts"
]

export const FORBIDDEN_BUNDLE_STRINGS: readonly string[] = [
  // OpenAgents Cloud / Auth / Updater
  "api.openagents.com",
  "openagents.com/api",
  "openagents.com/s/",
  "staging.openagents.com",
  "tunnel.openagents.com",
  "releases.openagents.com",
  "notify.openagents.com",
  "api.workos.com",
  "workos",
  "openagentsAuth",
  "runLoginCli",
  "runLogoutCli",
  "runWhoamiCli",
  "updateCli",
  "runUpdateCli",
  // Remote / Runner / Proxy / OTLP
  "RemoteControlBridge",
  "self-hosted-runner",
  "runSelfHostedRunnerCli",
  "egressProxy",
  "LazyOtlpExporter",
  "OTEL_EXPORTER_OTLP_ENDPOINT",
  "OTEL_EXPORTER_OTLP_HEADERS",
  // Cloud & Non-Psionic LLM Providers
  "api.anthropic.com",
  "api.openai.com",
  "openrouter.ai",
  "api.fireworks.ai",
  "opencode.ai/inference",
  "127.0.0.1:11434",
  "127.0.0.1:1234",
  // Non-PQ4A Local Model Probes & Kernels (PQ4A + DFlash2 only in v0.2)
  "inkling-kernels",
  "decision-metal.metal",
  "127.0.0.1:18794",
  "127.0.0.1:8094",
  "127.0.0.1:18197",
  // v0.3+ Pluggable Subagent Delegation & External Harnesses (0 bytes in v0.2)
  "update_delegation_policy",
  "get_delegation_policy",
  "delegation-policy.json",
  "antigravity-acp",
  "antigravityRuntime",
  "antigravityPool",
  "delegationAdvisor",
  // v0.4+ Trace Seller & Embedded Spark Wallet (0 bytes in v0.2 and v0.3)
  "trace_seller_sell",
  "spark_wallet_withdraw",
  "TraceSaleAgreementV1",
  "sell-traces",
  "data-broker",
  "EarnConciergeSession",
  "earn_confirm_trace_sale"
]

const FORBIDDEN_HELP_TOKENS: readonly string[] = [
  "login",
  "share",
  "--cloud",
  "update",
  "self-hosted-runner",
  "provider",
  "inkling",
  "--trust-workspace",
  "delegation",
  "trace-seller"
]

export interface SmokeTestCheck {
  readonly name: string
  readonly passed: boolean
  readonly exitCode: number | null
  readonly detail: string
}

export interface PurityReceipt {
  readonly ok: boolean
  readonly version: string
  readonly profile: "local-psionic"
  readonly generatedAt: string
  readonly layer1: {
    readonly ok: boolean
    readonly totalInputs: number
    readonly forbiddenModulesFound: ReadonlyArray<string>
  }
  readonly layer2: {
    readonly ok: boolean
    readonly bundleBytes: number
    readonly forbiddenStringsFound: ReadonlyArray<string>
  }
  readonly layer3: {
    readonly ok: boolean
    readonly binariesScanned: ReadonlyArray<string>
    readonly forbiddenStringsByBinary: Readonly<Record<string, ReadonlyArray<string>>>
  }
  readonly layer4: {
    readonly ok: boolean
    readonly hostBinaryPath: string | null
    readonly passedCount: number
    readonly totalCount: number
    readonly checks: ReadonlyArray<SmokeTestCheck>
  }
}

const WORKOS_NON_SCRUBBER_RE = /workos(?!_(?:api_key|client_secret|cookie_password))/

function scanStringMatches(haystackLower: string): ReadonlyArray<string> {
  const hits: Array<string> = []
  for (const needle of FORBIDDEN_BUNDLE_STRINGS) {
    const lower = needle.toLowerCase()
    if (lower === "workos") {
      // Allow secret-redactor env var names (`WORKOS_API_KEY`, `WORKOS_CLIENT_SECRET`,
      // `WORKOS_COOKIE_PASSWORD`) in shared secret scrubbers while blocking all WorkOS auth/UI strings.
      if (WORKOS_NON_SCRUBBER_RE.test(haystackLower)) {
        hits.push(needle)
      }
      continue
    }
    if (haystackLower.includes(lower)) {
      hits.push(needle)
    }
  }
  return hits
}

function discoverCompiledBinaries(outDir: string): ReadonlyArray<string> {
  if (!fs.existsSync(outDir)) return []
  const entries = fs.readdirSync(outDir, { withFileTypes: true })
  const bins: Array<string> = []
  const forbiddenSidecars = /^(?:psionic-inkling-serve|inkling-kernels|psionic-decision-serve|decision-metal)/i
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith("psionic-code-")) continue
    const binDir = path.join(outDir, entry.name, "bin")
    if (fs.existsSync(binDir)) {
      for (const fname of fs.readdirSync(binDir)) {
        if (fname.toLowerCase().endsWith(".ptxb")) {
          throw new Error(
            `[verify-local-bundle] Lazy CUDA kernel blob must not be bundled in base platform package ${entry.name}/bin/: ${fname} (#14990)`
          )
        }
        if (forbiddenSidecars.test(fname)) {
          throw new Error(
            `[verify-local-bundle] Forbidden non-PQ4A sidecar staged in ${entry.name}/bin/: ${fname}`
          )
        }
        if (
          entry.name.includes("linux") &&
          !fname.endsWith(".ptxb") &&
          !fname.endsWith(".cu") &&
          !fname.endsWith(".metal") &&
          !fname.endsWith(".so")
        ) {
          const fullBin = path.join(binDir, fname)
          if (fs.statSync(fullBin).isFile()) {
            const fullBuf = fs.readFileSync(fullBin)
            if (fullBuf.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46]))) {
              const elfInfo = inspectLinuxElfSymbolVersions(fullBuf)
              if (elfInfo.interpreter?.startsWith("/nix/store/")) {
                throw new Error(
                  `[verify-local-bundle] Unsanitized Nix ELF PT_INTERP (${elfInfo.interpreter}) in ${entry.name}/bin/${fname}`
                )
              }
              if (fname !== "psionic-code") {
                assertLinuxSidecarGlibcCompatibility(fullBuf, {
                  maxGlibc: "2.34",
                  allowLibstdcxxDynamic: false,
                  label: `verify-local-bundle:${entry.name}/bin/${fname}`
                })
              }
            }
          }
        }
      }
    }
    for (const exeName of ["psionic-code", "psionic-code.exe"]) {
      const candidate = path.join(binDir, exeName)
      if (fs.existsSync(candidate) && fs.statSync(candidate).size > 0) {
        bins.push(candidate)
      }
    }
  }
  return bins
}

function runSmokeTests(hostBinaryPath: string | null): {
  readonly ok: boolean
  readonly passedCount: number
  readonly totalCount: number
  readonly checks: ReadonlyArray<SmokeTestCheck>
} {
  if (!hostBinaryPath || !fs.existsSync(hostBinaryPath)) {
    return {
      ok: false,
      passedCount: 0,
      totalCount: 5,
      checks: [
        {
          name: "host-binary-present",
          passed: false,
          exitCode: null,
          detail: `Host compiled binary not found at ${hostBinaryPath ?? "(none)"}`
        }
      ]
    }
  }

  const runBin = (args: readonly string[]) =>
    spawnSync(hostBinaryPath, args, {
      encoding: "utf8",
      timeout: 15_000,
      env: {
        ...process.env,
        PSIONIC_CODE_NO_AUTO_START_LOCAL: "1",
        SSH_CONNECTION: "1"
      }
    })

  const checks: Array<SmokeTestCheck> = []

  // 1. --version exits 0
  const ver = runBin(["--version"])
  const verOk = ver.status === 0 && ver.stdout.includes(PKG_JSON.version)
  checks.push({
    name: "version-exits-0",
    passed: verOk,
    exitCode: ver.status,
    detail: verOk ? ver.stdout.trim() : `status=${ver.status} stdout=${ver.stdout.trim()} stderr=${ver.stderr.trim()}`
  })

  // 2. --help exits 0 with 0 mentions of forbidden commands/flags
  const help = runBin(["--help"])
  const helpLower = help.stdout.toLowerCase()
  const badHelpTokens = FORBIDDEN_HELP_TOKENS.filter((tok) => {
    if (tok.startsWith("--")) return helpLower.includes(tok)
    const re = new RegExp(`\\b${tok.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i")
    return re.test(help.stdout)
  })
  const helpOk = help.status === 0 && badHelpTokens.length === 0
  checks.push({
    name: "help-zero-cloud-mentions",
    passed: helpOk,
    exitCode: help.status,
    detail: helpOk
      ? `0 forbidden tokens in --help (${help.stdout.length} chars)`
      : `status=${help.status} forbidden help tokens: ${badHelpTokens.join(", ")}`
  })

  // 3. `login` and `--cloud` both exit 2
  const loginRes = runBin(["login"])
  const cloudRes = runBin(["--cloud"])
  const gatedOk = loginRes.status === 2 && cloudRes.status === 2
  checks.push({
    name: "gated-cli-exits-2",
    passed: gatedOk,
    exitCode: gatedOk ? 2 : (loginRes.status ?? cloudRes.status),
    detail: `login=${loginRes.status} (${loginRes.stderr.trim().slice(0, 80)}) · --cloud=${cloudRes.status} (${cloudRes.stderr.trim().slice(0, 80)})`
  })

  // 4. `-p "hi" --base-url https://api.openai.com/v1` fails closed with exit 2 and zero packets
  const remoteBaseRes = runBin(["-p", "hi", "--base-url", "https://api.openai.com/v1"])
  const remoteBaseOk =
    remoteBaseRes.status === 2 &&
    (remoteBaseRes.stderr.toLowerCase().includes("non-loopback") ||
      remoteBaseRes.stderr.toLowerCase().includes("blocked"))
  checks.push({
    name: "remote-base-url-fails-closed",
    passed: remoteBaseOk,
    exitCode: remoteBaseRes.status,
    detail: `status=${remoteBaseRes.status} stderr=${remoteBaseRes.stderr.trim().slice(0, 120)}`
  })

  // 5. Shipped Terminal-Bench `-p "/bench help"` executes cleanly (exit 0)
  const benchHelpRes = runBin([
    "-p",
    "/bench help",
    "--standalone",
    "--bare",
    "--no-session-persistence"
  ])
  const benchHelpOk =
    benchHelpRes.status === 0 && benchHelpRes.stdout.includes("Terminal-Bench")
  checks.push({
    name: "bench-help-exits-0",
    passed: benchHelpOk,
    exitCode: benchHelpRes.status,
    detail: benchHelpOk
      ? "shipped /bench help verified"
      : `status=${benchHelpRes.status} stdout=${benchHelpRes.stdout.trim().slice(0, 80)} stderr=${benchHelpRes.stderr.trim().slice(0, 80)}`
  })

  // 6. Zero-Core Bare Model Mode (`disabledPlugins: ["*"]`) disables non-kernel `/help` while keeping `/plugins` active
  const bareHelpRes = runBin([
    "-p",
    "/help",
    "--standalone",
    "--bare",
    "--settings",
    '{"disabledPlugins":["*"]}',
    "--no-session-persistence"
  ])
  const barePluginsRes = runBin([
    "-p",
    "/plugins",
    "--standalone",
    "--bare",
    "--settings",
    '{"disabledPlugins":["*"]}',
    "--no-session-persistence"
  ])
  const bareSmokeOk =
    bareHelpRes.status === 0 &&
    bareHelpRes.stdout.includes("is disabled") &&
    barePluginsRes.status === 0
  checks.push({
    name: "bare-model-zero-core-smoke",
    passed: bareSmokeOk,
    exitCode: bareHelpRes.status,
    detail: bareSmokeOk
      ? "zero-core disabledPlugins=['*'] verified (/help disabled, /plugins active)"
      : `helpStatus=${bareHelpRes.status} (${bareHelpRes.stdout.trim().slice(0, 60)}) pluginsStatus=${barePluginsRes.status}`
  })

  const passedCount = checks.filter((c) => c.passed).length
  return {
    ok: passedCount === checks.length,
    passedCount,
    totalCount: checks.length,
    checks
  }
}

export function verifyLocalBundle(options: {
  readonly outDir?: string | undefined
  readonly skipBinaryLayers?: boolean | undefined
} = {}): PurityReceipt {
  const outDir = options.outDir ?? path.join(APP_DIR, "dist", "npm")
  fs.mkdirSync(outDir, { recursive: true })

  const inspectOutDir = path.join(outDir, "v02-inspect-dir")
  const inspectJsPath = path.join(outDir, "v02-inspect.js")
  const metafilePath = path.join(outDir, "v02-metafile.json")
  fs.rmSync(inspectOutDir, { recursive: true, force: true })
  fs.mkdirSync(inspectOutDir, { recursive: true })

  // Layer 1 + Layer 2: Produce plain-JS bundle + metafile with exact v0.2 defines
  const inspectArgs = [
    "build",
    "--target=bun",
    ...LOCAL_PSIONIC_DEFINE_ARGS,
    ...EXTERNAL_OPENTUI_NATIVE_PKGS.flatMap((pkg) => ["--external", pkg]),
    `--metafile=${metafilePath}`,
    "--outdir",
    inspectOutDir,
    path.join(APP_DIR, "src", "cli.ts")
  ]
  execFileSync("bun", inspectArgs, { cwd: APP_DIR, stdio: "pipe" })

  // Concatenate all emitted JS chunks into v02-inspect.js so Layer 2 scans every chunk
  const jsFiles: Array<string> = []
  const collectJs = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        collectJs(full)
      } else if (entry.name.endsWith(".js") || entry.name.endsWith(".mjs")) {
        jsFiles.push(full)
      }
    }
  }
  collectJs(inspectOutDir)
  jsFiles.sort()
  const bundleText = jsFiles.map((f) => fs.readFileSync(f, "utf8")).join("\n")
  fs.writeFileSync(inspectJsPath, bundleText, "utf8")
  fs.rmSync(inspectOutDir, { recursive: true, force: true })

  // Layer 1: Metafile Graph Audit
  const metafile = JSON.parse(fs.readFileSync(metafilePath, "utf8")) as {
    readonly inputs?: Readonly<Record<string, unknown>>
  }
  const inputPaths = Object.keys(metafile.inputs ?? {}).map((p) => p.replaceAll("\\", "/"))
  const forbiddenModulesFound: Array<string> = []
  for (const inputPath of inputPaths) {
    for (const pattern of FORBIDDEN_MODULE_PATTERNS) {
      if (inputPath.includes(pattern)) {
        forbiddenModulesFound.push(inputPath)
        break
      }
    }
  }
  const layer1 = {
    ok: forbiddenModulesFound.length === 0,
    totalInputs: inputPaths.length,
    forbiddenModulesFound
  }

  // Layer 2: Plain-JS Bundle String Scan
  const forbiddenStringsFound = scanStringMatches(bundleText.toLowerCase())
  const layer2 = {
    ok: forbiddenStringsFound.length === 0,
    bundleBytes: Buffer.byteLength(bundleText, "utf8"),
    forbiddenStringsFound
  }

  // Layer 3: Compiled Native Binary Byte Scan
  const binaries = options.skipBinaryLayers ? [] : discoverCompiledBinaries(outDir)
  const forbiddenStringsByBinary: Record<string, ReadonlyArray<string>> = {}
  let layer3Ok = options.skipBinaryLayers === true || binaries.length > 0
  for (const binPath of binaries) {
    const rawBuf = fs.readFileSync(binPath)
    // latin1 preserves every raw ASCII byte 1:1 with zero UTF-8 decoding errors
    const binLower = rawBuf.toString("latin1").toLowerCase()
    const hits = scanStringMatches(binLower)
    const rel = path.relative(outDir, binPath)
    forbiddenStringsByBinary[rel] = hits
    if (hits.length > 0) {
      layer3Ok = false
    }
  }
  const layer3 = {
    ok: layer3Ok,
    binariesScanned: binaries.map((b) => path.relative(outDir, b)),
    forbiddenStringsByBinary
  }

  // Layer 4: Compiled Host Binary Live Smoke Test
  const hostSlug = `${process.platform}-${process.arch}`
  const hostExeName = process.platform === "win32" ? "psionic-code.exe" : "psionic-code"
  const hostBinaryPath = path.join(outDir, `psionic-code-${hostSlug}`, "bin", hostExeName)
  const layer4Result = options.skipBinaryLayers
    ? { ok: true, passedCount: 0, totalCount: 0, checks: [] as ReadonlyArray<SmokeTestCheck> }
    : runSmokeTests(fs.existsSync(hostBinaryPath) ? hostBinaryPath : null)
  const layer4 = {
    ok: layer4Result.ok,
    hostBinaryPath: fs.existsSync(hostBinaryPath) ? path.relative(outDir, hostBinaryPath) : null,
    passedCount: layer4Result.passedCount,
    totalCount: layer4Result.totalCount,
    checks: layer4Result.checks
  }

  const receipt: PurityReceipt = {
    ok: layer1.ok && layer2.ok && layer3.ok && layer4.ok,
    version: PKG_JSON.version,
    profile: "local-psionic",
    generatedAt: new Date().toISOString(),
    layer1,
    layer2,
    layer3,
    layer4
  }

  const receiptPath = path.join(outDir, "purity-receipt.json")
  fs.writeFileSync(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`, "utf8")
  return receipt
}

const isDirectExecution =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isDirectExecution) {
  let outDir = path.join(APP_DIR, "dist", "npm")
  let skipBinaryLayers = false
  for (let i = 2; i < process.argv.length; i += 1) {
    const arg = process.argv[i]
    if (arg === "--out-dir" && process.argv[i + 1]) {
      outDir = path.resolve(process.argv[i + 1]!)
      i += 1
    } else if (arg === "--skip-binary-layers") {
      skipBinaryLayers = true
    }
  }
  const receipt = verifyLocalBundle({ outDir, skipBinaryLayers })
  console.log(
    `[verify-local-bundle] version=${receipt.version} profile=${receipt.profile} ok=${receipt.ok}`
  )
  console.log(
    `  Layer 1 (metafile):  ${receipt.layer1.ok ? "PASS" : "FAIL"} (${receipt.layer1.forbiddenModulesFound.length} forbidden / ${receipt.layer1.totalInputs} inputs)`
  )
  if (receipt.layer1.forbiddenModulesFound.length > 0) {
    console.error("    Forbidden modules:", receipt.layer1.forbiddenModulesFound.join(", "))
  }
  console.log(
    `  Layer 2 (JS scan):   ${receipt.layer2.ok ? "PASS" : "FAIL"} (${receipt.layer2.forbiddenStringsFound.length} forbidden strings in ${receipt.layer2.bundleBytes} bytes)`
  )
  if (receipt.layer2.forbiddenStringsFound.length > 0) {
    console.error("    Forbidden JS strings:", receipt.layer2.forbiddenStringsFound.join(", "))
  }
  console.log(
    `  Layer 3 (bin scan):  ${receipt.layer3.ok ? "PASS" : "FAIL"} (${receipt.layer3.binariesScanned.length} binaries scanned)`
  )
  for (const [bin, hits] of Object.entries(receipt.layer3.forbiddenStringsByBinary)) {
    if (hits.length > 0) {
      console.error(`    Forbidden binary strings in ${bin}:`, hits.join(", "))
    }
  }
  console.log(
    `  Layer 4 (smoke):     ${receipt.layer4.ok ? "PASS" : "FAIL"} (${receipt.layer4.passedCount}/${receipt.layer4.totalCount} passed)`
  )
  for (const chk of receipt.layer4.checks) {
    console.log(`    [${chk.passed ? "PASS" : "FAIL"}] ${chk.name}: ${chk.detail}`)
  }
  if (!receipt.ok) {
    process.exit(1)
  }
}
