import { spawn, spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { buildSignedNipExtStatusEvent } from "@openagentsinc/agent/plugin/revocationSubscriber.ts"
import {
  BinaryPinDriftError,
  clearBinaryPinsMemoryCacheForTests,
  verifyProgramBinaryPin
} from "@openagentsinc/agent/sandbox/binaryPins.ts"
import { getPublicKeyHex } from "@openagentsinc/shared/nip-schnorr.ts"
import { PLUGIN_MANIFEST_V2_SCHEMA } from "@openagentsinc/shared/plugin-vnext.ts"
import { afterEach, describe, expect, it } from "vitest"
import {
  analyzeBundleMultiChunkSccs,
  verifyZeroMultiChunkSccsPlugin
} from "../../web/scripts/vite-chunk-scc-gate.ts"
import {
  BUN_COMPILE_NO_ENV_OPTIONS_ARG,
  buildBunCompileArgs,
  buildMetaPackage,
  runBunCompileWithBytecodeFallback
} from "../scripts/build-npm.ts"
import { formatPluginCliHelp, runPluginCli } from "../src/plugins/cliController.ts"
import { installPluginFromDirectory } from "../src/plugins/reconciler.ts"
import { PluginSessionRuntime } from "../src/plugins/sessionRuntime.ts"
import { setHostPluginEnablement } from "../src/plugins/trustStore.ts"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const MONOREPO_ROOT = path.resolve(HERE, "../../..")
const tempDirs: Array<string> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  clearBinaryPinsMemoryCacheForTests()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("ARC-07 (#14950) — Bun Bytecode, Fast POSIX exec Launcher, Chunk SCC Gate & Live Revocation", () => {
  it("1. builds Bun compile args with --bytecode + --compile-exec-argv=--no-env-options and retries cleanly on unsupported cross-target bytecode", () => {
    const defaultArgs = buildBunCompileArgs({
      bunTarget: "bun-darwin-arm64",
      profile: "cloud",
      outExe: "/tmp/psionic-code",
      env: {}
    })
    expect(defaultArgs).toContain("--bytecode")
    expect(defaultArgs).toContain("--format=esm")
    expect(defaultArgs).toContain(BUN_COMPILE_NO_ENV_OPTIONS_ARG)

    const disabledArgs = buildBunCompileArgs({
      bunTarget: "bun-darwin-arm64",
      profile: "local-psionic",
      outExe: "/tmp/psionic-code",
      env: { PSIONIC_BUN_BYTECODE: "0" }
    })
    expect(disabledArgs).not.toContain("--bytecode")
    expect(disabledArgs).toContain(BUN_COMPILE_NO_ENV_OPTIONS_ARG)

    const attempts: Array<readonly string[]> = []
    const outDir = makeTempDir("arc07-bun-retry-")
    const outExe = path.join(outDir, "psionic-code.exe")
    fs.writeFileSync(outExe, "partial", "utf8")

    const outcome = runBunCompileWithBytecodeFallback({
      bunTarget: "bun-windows-x64",
      hostBunTarget: "bun-darwin-arm64",
      profile: "cloud",
      outExe,
      env: {},
      execBun: (args) => {
        attempts.push(args)
        if (args.includes("--bytecode")) {
          throw new Error("error: --bytecode is not supported when cross-compiling for target bun-windows-x64")
        }
        fs.writeFileSync(outExe, "compiled-ok", "utf8")
      }
    })

    expect(attempts.length).toBe(2)
    expect(attempts[0]).toContain("--bytecode")
    expect(attempts[1]).not.toContain("--bytecode")
    expect(attempts[1]).toContain(BUN_COMPILE_NO_ENV_OPTIONS_ARG)
    expect(outcome.usedBytecode).toBe(false)
    expect(outcome.retriedWithoutBytecode).toBe(true)
    expect(fs.readFileSync(outExe, "utf8")).toBe("compiled-ok")
  })

  it("2. execs native binary directly from bin/psi on POSIX with zero Node cold-start and falls back to META_SHIM_JS when absent", async () => {
    if (process.platform === "win32") return

    const outDir = makeTempDir("arc07-launcher-")
    const metaDir = buildMetaPackage(outDir, "0.5.0-test")
    const psiBin = path.join(metaDir, "bin", "psi")
    const cmdBin = path.join(metaDir, "bin", "psi.cmd")
    expect(fs.existsSync(psiBin)).toBe(true)
    expect(fs.existsSync(cmdBin)).toBe(true)
    expect(fs.readFileSync(cmdBin, "utf8")).toContain("psionic-code.js")

    const hostSlug = `${process.platform}-${process.arch}`
    const platformBinDir = path.join(outDir, `psionic-code-${hostSlug}`, "bin")
    fs.mkdirSync(platformBinDir, { recursive: true })
    const mockNativeBin = path.join(platformBinDir, "psionic-code")
    fs.writeFileSync(
      mockNativeBin,
      '#!/bin/sh\necho "SELF_PID=$$"\necho "BUNDLED_DIR=$OA_PSIONIC_BUNDLED_BIN_DIR"\nfor a in "$@"; do echo "ARG=$a"; done\n',
      { mode: 0o755 }
    )
    fs.chmodSync(mockNativeBin, 0o755)

    // Run with PATH="/bin:/usr/bin" (NO node on PATH!) and verify PID replacement (`exec`)
    const execRun = await new Promise<{
      readonly childPid: number
      readonly code: number | null
      readonly stdout: string
      readonly stderr: string
    }>((resolve) => {
      const child = spawn(psiBin, ["--flag", "two words"], {
        env: { PATH: "/bin:/usr/bin" },
        stdio: ["ignore", "pipe", "pipe"]
      })
      const childPid = child.pid ?? -1
      let stdout = ""
      let stderr = ""
      child.stdout.on("data", (c: Buffer) => {
        stdout += c.toString("utf8")
      })
      child.stderr.on("data", (c: Buffer) => {
        stderr += c.toString("utf8")
      })
      child.on("close", (code) => resolve({ childPid, code, stdout, stderr }))
    })

    expect(execRun.code).toBe(0)
    expect(execRun.stdout).toContain(`SELF_PID=${execRun.childPid}`)
    expect(execRun.stdout).toContain(`BUNDLED_DIR=${fs.realpathSync(platformBinDir)}`)
    expect(execRun.stdout).toContain("ARG=--flag")
    expect(execRun.stdout).toContain("ARG=two words")

    // Remove native binary -> falls back to Node META_SHIM_JS cleanly
    fs.rmSync(mockNativeBin, { force: true })
    const fallbackRes = spawnSync(psiBin, ["--version"], {
      encoding: "utf8",
      env: { ...process.env }
    })
    expect(fallbackRes.status).toBe(1)
    expect(fallbackRes.stderr).toContain(`native platform package '@openagentsinc/psionic-code-${hostSlug}'`)
  })

  it("3. supports `psi plugin accept-program <name> [path]` CLI re-trust with 0 forbidden help tokens", () => {
    const help = formatPluginCliHelp()
    expect(help).toContain("accept-program")
    expect(
      /\b(?:login|update|self-hosted-runner|provider|inkling|delegation|trace-seller)\b|--cloud\b|--trust-workspace\b/i.test(
        help
      )
    ).toBe(false)

    const tmp = makeTempDir("arc07-cli-pin-")
    const pinsFilePath = path.join(tmp, "pins.json")
    const exePath = path.join(tmp, "runner-bin")
    fs.writeFileSync(exePath, "#!/bin/sh\necho v1\n", { mode: 0o755 })
    fs.chmodSync(exePath, 0o755)

    const out1: Array<string> = []
    const rc1 = runPluginCli(["plugin", "accept-program", "runner-bin", exePath, "--json"], {
      cwd: tmp,
      homeDir: tmp,
      pinsFilePath,
      writeStdout: (s) => out1.push(s)
    })
    expect(rc1).toBe(0)
    const parsed1 = JSON.parse(out1.join("")) as { readonly ok: boolean; readonly sha256: string }
    expect(parsed1.ok).toBe(true)

    // Mutate executable -> verifyProgramBinaryPin blocks until re-accepted via CLI
    fs.writeFileSync(exePath, "#!/bin/sh\necho v2-drifted\n", { mode: 0o755 })
    fs.chmodSync(exePath, 0o755)
    expect(() => verifyProgramBinaryPin("runner-bin", exePath, { pinsFilePath })).toThrowError(
      BinaryPinDriftError
    )

    const rc2 = runPluginCli(["plugin", "accept-program", "runner-bin", exePath], {
      cwd: tmp,
      homeDir: tmp,
      pinsFilePath,
      writeStdout: () => {}
    })
    expect(rc2).toBe(0)
    expect(verifyProgramBinaryPin("runner-bin", exePath, { pinsFilePath })?.status).toBe(
      "verified_stat_cache"
    )
  })

  it("4. starts PluginRevocationSubscriber in PluginSessionRuntime when feed/fetcher is configured, unrefs its timer, and stops cleanly on dispose", async () => {
    const tmpWs = makeTempDir("arc07-rt-ws-")
    const tmpHome = makeTempDir("arc07-rt-home-")
    const srcPluginDir = makeTempDir("arc07-rt-src-")

    const curatorPrivKey = "44".repeat(32)
    const curatorPubkey = getPublicKeyHex(curatorPrivKey)

    fs.writeFileSync(
      path.join(srcPluginDir, "plugin.json"),
      JSON.stringify(
        {
          schema: PLUGIN_MANIFEST_V2_SCHEMA,
          pluginId: "acme/revocable-tool",
          namespace: "acme",
          name: "revocable-tool",
          version: "1.0.0",
          trustTier: "data",
          startupEstimatedTokens: 10
        },
        null,
        2
      ),
      "utf8"
    )

    const installed = installPluginFromDirectory(srcPluginDir, {
      homeDir: tmpHome,
      origin: "local",
      allowUnsignedLocal: true
    })
    setHostPluginEnablement(
      { pluginId: "acme/revocable-tool", scope: "user", enabled: true },
      { homeDir: tmpHome }
    )

    const signedRevocation = buildSignedNipExtStatusEvent({
      signerPrivateKeyHex: curatorPrivKey,
      createdAt: Math.floor(Date.now() / 1000),
      pluginId: "acme/revocable-tool",
      releaseDigest: installed.snapshot.releaseDigest,
      status: "revoked",
      reason: "Confirmed supply-chain compromise",
      authorityRole: "curator"
    })

    let pollCount = 0
    const runtime = new PluginSessionRuntime({
      sessionId: "arc07-sess-1",
      getCwd: () => tmpWs,
      homeDir: tmpHome,
      workspaceTrusted: true,
      getPermissionMode: () => "default",
      getConfiguredRules: () => [],
      trustedCuratorPubkeys: [curatorPubkey],
      revocationFeedUrl: "https://127.0.0.1:9443/revocations.json",
      revocationPollIntervalMs: 60_000,
      revocationFetcher: async ({ ifNoneMatch }) => {
        pollCount += 1
        if (ifNoneMatch === '"etag-v1"') {
          return { status: 304, etag: '"etag-v1"' }
        }
        return {
          status: 200,
          etag: '"etag-v1"',
          events: [signedRevocation.nostrEvent]
        }
      }
    })

    try {
      const sub = runtime.getRevocationSubscriber()
      expect(sub.isRunning()).toBe(true)
      expect(sub.hasActivePollTimer()).toBe(true)

      await sub.pollOnceAsync()
      expect(pollCount).toBeGreaterThanOrEqual(1)
      expect(
        sub.isPluginReleaseBlocked("acme/revocable-tool", installed.snapshot.releaseDigest)
      ).toBe(true)
      expect(runtime.getAdmittedSnapshots().map((s) => s.pluginId)).not.toContain(
        "acme/revocable-tool"
      )
    } finally {
      await runtime.disposeAsync()
    }

    expect(runtime.getRevocationSubscriber().hasActivePollTimer()).toBe(false)
    expect(runtime.getRevocationSubscriber().isRunning()).toBe(false)
  })

  it("5. enforces multiChunkSccs === 0 in verifyZeroMultiChunkSccsPlugin and scans desktop + psionic-code in check-architecture.mjs", async () => {
    const plugin = verifyZeroMultiChunkSccsPlugin()

    const acyclicBundle = {
      "assets/index.js": {
        type: "chunk" as const,
        fileName: "assets/index.js",
        imports: ["assets/vendor.js"],
        referencedFiles: ["assets/logo.svg"]
      },
      "assets/vendor.js": {
        type: "chunk" as const,
        fileName: "assets/vendor.js",
        imports: []
      }
    }
    expect(analyzeBundleMultiChunkSccs(acyclicBundle).multiChunkSccs).toEqual([])
    expect(() => plugin.generateBundle.call(undefined, {}, acyclicBundle)).not.toThrow()

    const cyclicBundle = {
      "assets/chunk-a.js": {
        type: "chunk" as const,
        fileName: "assets/chunk-a.js",
        imports: ["assets/chunk-b.js"]
      },
      "assets/chunk-b.js": {
        type: "chunk" as const,
        fileName: "assets/chunk-b.js",
        referencedFiles: ["assets/chunk-a.js"]
      }
    }
    expect(analyzeBundleMultiChunkSccs(cyclicBundle).multiChunkSccs).toEqual([
      ["assets/chunk-a.js", "assets/chunk-b.js"]
    ])
    expect(() => plugin.generateBundle.call(undefined, {}, cyclicBundle)).toThrow(
      /expected multiChunkSccs === 0/
    )

    const archModUrl = new URL(
      "../../web/scripts/check-architecture.mjs",
      import.meta.url
    ).href
    const archMod = (await import(archModUrl)) as {
      readonly auditDirectoryImportSccs: (
        root: string,
        rel: string
      ) => Promise<ReadonlyArray<ReadonlyArray<string>>>
      readonly MAX_PREEXISTING_PSIONIC_CODE_SCCS: number
    }
    const desktopSccs = await archMod.auditDirectoryImportSccs(MONOREPO_ROOT, "apps/desktop/src")
    expect(desktopSccs).toEqual([])
    const psionicSccs = await archMod.auditDirectoryImportSccs(
      MONOREPO_ROOT,
      "apps/psionic-code/src"
    )
    expect(psionicSccs.length).toBeLessThanOrEqual(archMod.MAX_PREEXISTING_PSIONIC_CODE_SCCS)
  })
})
