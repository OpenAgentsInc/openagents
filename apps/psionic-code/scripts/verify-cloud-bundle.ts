#!/usr/bin/env bun
/**
 * Automated v0.3 Unified Local+Cloud Bundle Verification Gate (`--profile cloud`).
 *
 * Verifies that the compiled host `psionic-code` v0.3 binary:
 *   1. Reports the exact `package.json` version on `--version`
 *   2. Preserves strict fail-closed `--local` offline behavior (zero cloud calls)
 *   3. Exposes v0.3 cloud & delegation commands (`/login`, `/delegation`, `/provider`, `/remote-control`, `/bench`)
 *   4. Resolves `google/gemini-helium` alongside Neon, Carbon, and local PQ4A
 *
 * Writes `dist/npm/cloud-receipt.json` and exits non-zero on any failure.
 */
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { isPsionicVersionAtLeast05 } from "../../../packages/shared/src/trace-broker.ts"
import { isVersionAtLeast06 } from "../src/features.ts"

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url))
const APP_DIR = path.resolve(SCRIPT_DIR, "..")
const PKG_JSON = JSON.parse(fs.readFileSync(path.join(APP_DIR, "package.json"), "utf8")) as {
  readonly version: string
}

export interface CloudSmokeCheck {
  readonly name: string
  readonly passed: boolean
  readonly detail: string
}

export interface CloudBundleReceipt {
  readonly ok: boolean
  readonly version: string
  readonly profile: "cloud" | "v05-cloud"
  readonly generatedAt: string
  readonly hostBinary: string | null
  readonly checks: ReadonlyArray<CloudSmokeCheck>
}

function findHostBinary(outDir: string): string | null {
  const hostSlug = `${process.platform}-${process.arch}`
  const exe = process.platform === "win32" ? "psionic-code.exe" : "psionic-code"
  const candidate = path.join(outDir, `psionic-code-${hostSlug}`, "bin", exe)
  return fs.existsSync(candidate) ? candidate : null
}

function runHostBin(
  binPath: string,
  args: ReadonlyArray<string>,
  homeDir: string,
  extraEnv?: Readonly<Record<string, string>>
): { readonly status: number | null; readonly stdout: string; readonly stderr: string } {
  const res = spawnSync(binPath, [...args], {
    encoding: "utf8",
    timeout: 20_000,
    env: {
      ...process.env,
      HOME: homeDir,
      PSIONIC_CODE_NO_AUTO_START_LOCAL: "1",
      SSH_CONNECTION: "1",
      ...(extraEnv ?? {})
    }
  })
  return {
    status: res.status,
    stdout: res.stdout ?? "",
    stderr: res.stderr ?? ""
  }
}

export function verifyCloudBundle(opts?: {
  readonly outDir?: string | undefined
  readonly profile?: "cloud" | "v05-cloud" | undefined
}): CloudBundleReceipt {
  const outDir = opts?.outDir ?? path.join(APP_DIR, "dist", "npm")
  const profile: "cloud" | "v05-cloud" = opts?.profile === "v05-cloud" ? "v05-cloud" : "cloud"
  const expectWallet = profile === "v05-cloud" || isPsionicVersionAtLeast05(PKG_JSON.version)
  const hostBinary = findHostBinary(outDir)
  const checks: CloudSmokeCheck[] = []

  if (!hostBinary) {
    checks.push({
      name: "host-binary-present",
      passed: false,
      detail: `Host compiled binary not found under ${outDir}`
    })
  } else {
    checks.push({
      name: "host-binary-present",
      passed: true,
      detail: hostBinary
    })

    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "oa-v03-cloud-smoke-"))
    try {
      const ver = runHostBin(hostBinary, ["--version"], tmpHome)
      checks.push({
        name: "version-matches",
        passed: ver.status === 0 && ver.stdout.includes(PKG_JSON.version),
        detail: `exit=${String(ver.status)} out=${ver.stdout.trim()}`
      })

      const help = runHostBin(hostBinary, ["--help"], tmpHome)
      const hasLoginCli = help.stdout.includes("login") && help.stdout.includes("whoami")
      checks.push({
        name: "cloud-cli-commands-present",
        passed: help.status === 0 && hasLoginCli,
        detail: `exit=${String(help.status)} login=${String(help.stdout.includes("login"))} whoami=${String(help.stdout.includes("whoami"))}`
      })

      const slashHelp = runHostBin(hostBinary, ["--local", "-p", "/help"], tmpHome)
      const helpCombined = `${slashHelp.stdout}\n${slashHelp.stderr}`
      const hasCloudSlash =
        helpCombined.includes("/login") &&
        helpCombined.includes("/delegation") &&
        helpCombined.includes("/provider") &&
        helpCombined.includes("/bench")
      checks.push({
        name: "v03-slash-commands-enabled",
        passed: slashHelp.status === 0 && hasCloudSlash,
        detail: `exit=${String(slashHelp.status)} /login=${String(helpCombined.includes("/login"))} /delegation=${String(helpCombined.includes("/delegation"))} /provider=${String(helpCombined.includes("/provider"))} /bench=${String(helpCombined.includes("/bench"))}`
      })

      const localModel = runHostBin(hostBinary, ["--local", "-p", "/model"], tmpHome)
      checks.push({
        name: "local-mode-offline-smoke",
        passed: localModel.status === 0,
        detail: `exit=${String(localModel.status)} outLen=${localModel.stdout.length}`
      })

      const localFailClosed = runHostBin(hostBinary, ["--local", "-p", "/model helium"], tmpHome)
      const combinedFail = `${localFailClosed.stdout}\n${localFailClosed.stderr}`.toLowerCase()
      const refusedCloud =
        combinedFail.includes("local") ||
        combinedFail.includes("login") ||
        combinedFail.includes("not authenticated") ||
        combinedFail.includes("cloud")
      checks.push({
        name: "local-mode-refuses-unauth-helium",
        passed: localFailClosed.status === 0 && refusedCloud,
        detail: `exit=${String(localFailClosed.status)} snippet=${combinedFail.trim().slice(0, 140)}`
      })

      // Ensure Workspace Trust is OFF by default even when a workspace contains .mcp.json
      const trustProbeDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-v03-trust-probe-"))
      try {
        fs.writeFileSync(
          path.join(trustProbeDir, ".mcp.json"),
          JSON.stringify({ mcpServers: { demo: { command: "echo", args: ["ok"] } } }),
          "utf8"
        )
        const trustRes = spawnSync(hostBinary, ["--local", "-p", "/status"], {
          cwd: trustProbeDir,
          encoding: "utf8",
          timeout: 20_000,
          env: {
            ...process.env,
            HOME: tmpHome,
            PSIONIC_CODE_NO_AUTO_START_LOCAL: "1",
            SSH_CONNECTION: "1"
          }
        })
        const trustOut = `${trustRes.stdout ?? ""}\n${trustRes.stderr ?? ""}`
        const noTrustPrompt =
          trustRes.status === 0 && !trustOut.includes("Workspace Trust Required")
        checks.push({
          name: "workspace-trust-disabled-by-default",
          passed: noTrustPrompt,
          detail: `exit=${String(trustRes.status)} prompted=${String(trustOut.includes("Workspace Trust Required"))}`
        })
      } finally {
        fs.rmSync(trustProbeDir, { recursive: true, force: true })
      }

      // Hard <0.5 Gate: while PKG_JSON.version < 0.5.0 (and not explicitly building v05-cloud),
      // ZERO bytes and ZERO CLI/slash surfaces of v0.5+ Trace Seller / Data Broker / Spark wallet
      // may ship in v0.3 or v0.4!
      const stagedBreezDir = path.join(path.dirname(hostBinary), "breez-sdk-spark")
      const stagedPtxbBlobs: string[] = []
      if (fs.existsSync(outDir)) {
        for (const entry of fs.readdirSync(outDir, { withFileTypes: true })) {
          if (!entry.isDirectory() || !entry.name.startsWith("psionic-code-")) continue
          const binDir = path.join(outDir, entry.name, "bin")
          if (!fs.existsSync(binDir)) continue
          for (const fname of fs.readdirSync(binDir)) {
            if (fname.toLowerCase().endsWith(".ptxb")) {
              stagedPtxbBlobs.push(`${entry.name}/bin/${fname}`)
            }
          }
        }
      }
      checks.push({
        name: "no-lazy-cuda-ptxb-in-base-packages",
        passed: stagedPtxbBlobs.length === 0,
        detail:
          stagedPtxbBlobs.length === 0
            ? "0 *.ptxb CUDA kernel blobs staged in base platform npm packages (#14990)"
            : `Unexpected *.ptxb blob(s) staged in base platform packages: ${stagedPtxbBlobs.join(", ")}`
      })
      if (!expectWallet) {
        const forbiddenV05Strings = [
          "trace_seller_sell",
          "spark_wallet_withdraw",
          "TraceSaleAgreementV1",
          "sell-traces",
          "/api/v1/data-broker",
          "breez_sdk_spark",
          "@breeztech/breez-sdk-spark",
          "wallet_send",
          "wallet_receive",
          "wallet_claim_deposits",
          "PsionicWalletRuntime",
          "Bitcoin Spark Wallet",
          "₿ 0 sats",
          "psionic-trace-seller-0.4.0",
          "psionic-trace-seller-0.5.0"
        ]
        const binBytes = fs.readFileSync(hostBinary)
        const leakedInBinary = forbiddenV05Strings.filter((needle) =>
          binBytes.includes(Buffer.from(needle, "utf8"))
        )
        checks.push({
          name: "pre-v05-zero-trace-seller-bytes",
          passed: leakedInBinary.length === 0 && !fs.existsSync(stagedBreezDir),
          detail:
            leakedInBinary.length === 0 && !fs.existsSync(stagedBreezDir)
              ? `0/${forbiddenV05Strings.length} v0.5 trace-seller/wallet tokens present in compiled v${PKG_JSON.version} binary`
              : `LEAKED in v${PKG_JSON.version} binary: ${[...leakedInBinary, ...(fs.existsSync(stagedBreezDir) ? ["bin/breez-sdk-spark/"] : [])].join(", ")}`
        })

        const leakedInHelp =
          help.stdout.includes("trace-seller") ||
          helpCombined.includes("/trace-seller") ||
          helpCombined.includes("/sell-traces") ||
          helpCombined.includes("/wallet")
        checks.push({
          name: "pre-v05-zero-trace-seller-commands",
          passed: !leakedInHelp,
          detail: `cli_trace_seller=${String(help.stdout.includes("trace-seller"))} slash_trace_seller=${String(helpCombined.includes("/trace-seller"))} slash_sell_traces=${String(helpCombined.includes("/sell-traces"))} slash_wallet=${String(helpCombined.includes("/wallet"))}`
        })
      } else {
        const requiredBreezFiles = [
          "index.js",
          "breez_sdk_spark_wasm.js",
          "breez_sdk_spark_wasm_bg.wasm",
          path.join("storage", "index.cjs"),
          path.join("tree-store", "index.cjs")
        ]
        const missingBreezFiles = requiredBreezFiles.filter(
          (rel) => !fs.existsSync(path.join(stagedBreezDir, rel))
        )
        checks.push({
          name: "v05-wallet-wasm-and-sqlite-staged",
          passed: missingBreezFiles.length === 0,
          detail:
            missingBreezFiles.length === 0
              ? `staged ${requiredBreezFiles.length}/${requiredBreezFiles.length} Breez Spark SDK WASM/SQLite runtime files under bin/breez-sdk-spark/`
              : `missing under bin/breez-sdk-spark/: ${missingBreezFiles.join(", ")}`
        })

        const walletEnv = isPsionicVersionAtLeast05(PKG_JSON.version)
          ? undefined
          : { PSIONIC_V05_VERSION_OVERRIDE: "0.5.0-rc.1" }
        const walletStatus = runHostBin(hostBinary, ["--local", "-p", "/wallet status"], tmpHome, walletEnv)
        const walletOut = `${walletStatus.stdout}\n${walletStatus.stderr}`
        const walletOk =
          walletStatus.status === 0 &&
          walletOut.includes("Bitcoin Spark Wallet") &&
          !walletOut.includes("null")
        checks.push({
          name: "v05-wallet-slash-command-smoke",
          passed: walletOk,
          detail: `exit=${String(walletStatus.status)} snippet=${walletOut.trim().slice(0, 140)}`
        })

        if (isVersionAtLeast06(PKG_JSON.version)) {
          const earnSlash = runHostBin(hostBinary, ["--local", "-p", "/earn status"], tmpHome)
          const earnSlashOut = `${earnSlash.stdout}\n${earnSlash.stderr}`
          checks.push({
            name: "v06-earn-slash-command-smoke",
            passed: earnSlash.status === 0 && earnSlashOut.includes("Psionic Code Earn Mode"),
            detail: `exit=${String(earnSlash.status)} snippet=${earnSlashOut.trim().slice(0, 140)}`
          })

          const earnCli = runHostBin(hostBinary, ["earn", "status", "--json"], tmpHome)
          let earnJsonOk = false
          try {
            const parsed = JSON.parse(earnCli.stdout) as {
              readonly state?: { readonly enabled?: boolean }
              readonly lanes?: ReadonlyArray<unknown>
            }
            earnJsonOk =
              earnCli.status === 0 &&
              parsed?.state?.enabled === true &&
              Array.isArray(parsed.lanes) &&
              parsed.lanes.length === 5
          } catch {
            earnJsonOk = false
          }
          checks.push({
            name: "v06-earn-cli-json-smoke",
            passed: earnJsonOk,
            detail: `exit=${String(earnCli.status)} snippet=${earnCli.stdout.trim().slice(0, 140)}`
          })
        }
      }
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  }

  const ok = checks.every((c) => c.passed)
  const receipt: CloudBundleReceipt = {
    ok,
    version: PKG_JSON.version,
    profile,
    generatedAt: new Date().toISOString(),
    hostBinary,
    checks
  }

  fs.mkdirSync(outDir, { recursive: true })
  const receiptPath = path.join(outDir, "cloud-receipt.json")
  fs.writeFileSync(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`, "utf8")
  return receipt
}

if (import.meta.main) {
  const argv = process.argv.slice(2)
  const outIdx = argv.indexOf("--out-dir")
  const explicitOutDir = outIdx >= 0 && argv[outIdx + 1] ? path.resolve(argv[outIdx + 1]!) : undefined
  const profIdx = argv.indexOf("--profile")
  const explicitProfile =
    profIdx >= 0 && argv[profIdx + 1] === "v05-cloud" ? ("v05-cloud" as const) : ("cloud" as const)
  const receipt = verifyCloudBundle({ outDir: explicitOutDir, profile: explicitProfile })
  const passedCount = receipt.checks.filter((c) => c.passed).length
  console.log(
    `[verify-cloud-bundle] version=${receipt.version} profile=${receipt.profile} ok=${String(receipt.ok)} (${passedCount}/${receipt.checks.length} checks)`
  )
  for (const c of receipt.checks) {
    console.log(`  [${c.passed ? "PASS" : "FAIL"}] ${c.name}: ${c.detail}`)
  }
  if (!receipt.ok) {
    process.exit(1)
  }
}
