import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { isCloudFeatureEnabled } from "../src/features.ts"
import type { PsionicHardwareSelectionReport } from "@openagentsinc/agent/sidecars/catalog.ts"
import {
  buildLocalPsionicLaunchPlans,
  computeLoraPoolVramMb,
  discoverInstalledLocalDecisionServer,
  ensureLocalPsionicServer,
  formatProcessFailureLog,
  stopManagedPsionicServers,
  type InstalledLocalPsionicModel
} from "../src/chat/localPsionic.ts"
import { readStoredPreferences, saveStoredPreferences } from "../src/chat/preferences.ts"
import { parseCliArgs } from "../src/cli.ts"
import {
  isProviderlessLocalSlashPrompt,
  needsFirstRunOnboarding,
  renderDownloadProgressLine,
  runFirstRunOnboarding,
  runModelsCli
} from "../src/modes/setupCli.ts"
import { stripAnsi } from "../src/tui/psionicLoader.ts"

function makeMacHw(ramGB: number, freeDiskGB = 120): PsionicHardwareSelectionReport {
  return {
    platform: "darwin",
    arch: "arm64",
    backend: "metal",
    systemRamGB: ramGB,
    systemRamMB: ramGB * 1024,
    workingSetMB: Math.round(ramGB * 1024 * 0.75),
    gpuVramTotalGB: 0,
    gpuVramTotalMB: 0,
    gpuVramFreeMB: 0,
    freeDiskBytes: freeDiskGB * 1024 ** 3,
    unifiedMemory: true
  }
}

describe("Psionic Code First-Run Onboarding & Setup/Models CLI", () => {
  it("parses `setup` and `models [list|install <pack>]` CLI subcommands", () => {
    expect(parseCliArgs(["setup"]).mode).toBe("setup")
    const mList = parseCliArgs(["models", "list"])
    expect(mList.mode).toBe("models")
    expect(mList.modelsSubcommand).toBe("list")

    const mInstall = parseCliArgs(["models", "install", "pq4a"])
    expect(mInstall.mode).toBe("models")
    expect(mInstall.modelsSubcommand).toBe("install")
    expect(mInstall.modelsPackId).toBe("pq4a")
  })

  it("gates first-run onboarding accurately across fresh, completed, non-TTY, and CI runs", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-psi-onboard-gate-"))
    try {
      expect(needsFirstRunOnboarding({ homeDir: tmp, env: {}, isTty: true })).toBe(true)
      expect(needsFirstRunOnboarding({ homeDir: tmp, env: {}, isTty: false })).toBe(false)
      expect(needsFirstRunOnboarding({ homeDir: tmp, env: { CI: "true" }, isTty: true })).toBe(false)
      expect(
        needsFirstRunOnboarding({
          homeDir: tmp,
          env: {},
          baseUrl: "http://127.0.0.1:8093",
          isTty: true
        })
      ).toBe(false)

      saveStoredPreferences({ onboardingCompleted: true, mode: "cloud" }, tmp)
      expect(needsFirstRunOnboarding({ homeDir: tmp, env: {}, isTty: true })).toBe(false)
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("prompts capable users to download PQ4A + DFlash2 locally first and saves preferences", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-psi-onboard-pq4a-"))
    try {
      let out = ""
      let menuOut = ""
      const downloadedPackIds: Array<string> = []
      const downloadedCompanionIds: Array<string> = []
      const outcome = await runFirstRunOnboarding({
        homeDir: tmp,
        env: {},
        probeHardwareFn: async () => makeMacHw(64),
        askFn: async (prompt) => {
          menuOut = `${out}${prompt}`
          return "1"
        },
        writeOut: (s) => {
          out += s
        },
        writeErr: (s) => {
          out += s
        },
        ensureBinariesFn: async () => ({ installed: true, binDir: path.join(tmp, ".openagents", "bin") }),
        downloadPackFn: async (planned, opts) => {
          downloadedPackIds.push(planned.pack.id)
          downloadedCompanionIds.push(...planned.companions.map((c) => c.id))
          opts?.onProgress?.({
            stage: "done",
            itemLabel: `${planned.pack.shortName} verified and ready`,
            itemIndex: 1,
            itemTotal: 1
          })
        }
      })

      expect(outcome).toEqual({
        action: "local-ready",
        mode: isCloudFeatureEnabled() ? "auto" : "local",
        model: "psionic/zeratul"
      })
      expect(downloadedPackIds).toEqual(["pq4a"])
      expect(downloadedCompanionIds).toContain("qwen4-pq4a-v35-lora")
      expect(downloadedCompanionIds).toContain("qwen4-dflash2-b8")
      expect(out).toContain("[1] PQ4A + DFlash2")
      expect(out).toContain("PQ4A ready")
      // Keep onboarding menu ultra-concise (well under 35 words before install begins)
      const menuWords = stripAnsi(menuOut)
        .replace(/[^A-Za-z0-9$.+-]+/g, " ")
        .trim()
        .split(/\s+/)
        .filter(Boolean)
      expect(menuWords.length).toBeLessThanOrEqual(35)

      // Progress bar must stay strictly <= 78 visible columns (zero line-wrap flood) and erase line
      const swarmLine = renderDownloadProgressLine(
        {
          stage: "base",
          itemLabel: "Qwen4-35B-A3B-Q4_K_M-00001-of-00003.gguf",
          itemIndex: 1,
          itemTotal: 3,
          progress: {
            variantId: "qwen4-35b-a3b-q4_k_m",
            phase: "downloading",
            downloadedBytes: 18 * 1024 ** 3,
            totalBytes: 30.6 * 1024 ** 3,
            bytesPerSec: 55.9 * 1024 * 1024,
            etaSeconds: 232,
            verifyPct: 0,
            source: "swarm",
            connectedPeers: 14,
            seeders: 5
          }
        },
        7,
        true,
        78
      )
      expect(swarmLine.startsWith("\r\x1b[K")).toBe(true)
      expect(Array.from(stripAnsi(swarmLine).replace(/\r/g, "")).length).toBeLessThanOrEqual(78)

      const doneLine = renderDownloadProgressLine(
        {
          stage: "done",
          itemLabel: "✓ Qwen4-35B-A3B-Q4_K_M.gguf verified",
          itemIndex: 1,
          itemTotal: 3
        },
        8,
        true,
        78
      )
      expect(doneLine.startsWith("\r\x1b[K")).toBe(true)
      expect(doneLine.endsWith("\n")).toBe(true)

      const prefs = readStoredPreferences(tmp)
      expect(prefs?.onboardingCompleted).toBe(true)
      expect(prefs?.model).toBe("psionic/zeratul")
      expect(prefs?.swarmSeeding).toBe(true)
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it.skipIf(!isCloudFeatureEnabled())(
    "lets users skip local download with `s` and go straight into Cloud mode",
    async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-psi-onboard-cloud-"))
    try {
      const answers = ["s", "1"]
      let loginCalled = false
      const outcome = await runFirstRunOnboarding({
        homeDir: tmp,
        env: {},
        probeHardwareFn: async () => makeMacHw(64),
        askFn: async () => answers.shift() ?? "1",
        writeOut: () => {},
        writeErr: () => {},
        runCloudLoginFn: async () => {
          loginCalled = true
          return 0
        }
      })

      expect(loginCalled).toBe(true)
      expect(outcome).toEqual({ action: "cloud-ready", mode: "cloud" })
      const prefs = readStoredPreferences(tmp)
      expect(prefs?.onboardingCompleted).toBe(true)
      expect(prefs?.mode).toBe("cloud")
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("exits cleanly without throwing when Ctrl+C aborts the Choice [1] readline prompt", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-psi-onboard-abort-"))
    try {
      let out = ""
      const abortErr = Object.assign(new Error("Aborted with Ctrl+C"), {
        name: "AbortError",
        code: "ABORT_ERR"
      })
      const outcome = await runFirstRunOnboarding({
        homeDir: tmp,
        env: {},
        probeHardwareFn: async () => makeMacHw(64),
        askFn: async () => {
          throw abortErr
        },
        writeOut: (s) => {
          out += s
        },
        writeErr: () => {}
      })

      expect(outcome).toEqual({ action: "cancelled" })
      expect(out.endsWith("\n")).toBe(true)
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("exits cleanly when readline closes with ERR_USE_AFTER_CLOSE during onboarding", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-psi-onboard-closed-"))
    try {
      const closedErr = Object.assign(new Error("readline was closed"), {
        code: "ERR_USE_AFTER_CLOSE"
      })
      const outcome = await runFirstRunOnboarding({
        homeDir: tmp,
        env: {},
        probeHardwareFn: async () => makeMacHw(64),
        askFn: async () => {
          throw closedErr
        },
        writeOut: () => {},
        writeErr: () => {}
      })

      expect(outcome).toEqual({ action: "cancelled" })
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("lists available packs via `psionic-code models list`", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-psi-models-list-"))
    try {
      let out = ""
      const code = await runModelsCli({
        subcommand: "list",
        homeDir: tmp,
        env: {},
        writeOut: (s) => {
          out += s
        },
        writeErr: () => {}
      })
      expect(code).toBe(0)
      expect(out).toContain("pq4a")
      expect(out.toLowerCase()).not.toContain("inkling")
      expect(out.toLowerCase()).not.toContain("decision-8b")
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("omits --dflash2 on older psionic-qwen4-serve builds and retries without --max-slots on exit code 2", async () => {
    const legacyUsage =
      "Usage: psionic-qwen4-serve --model <path.gguf> [--kernels <k>] [--mtp <mtp.gguf>] [--mmproj <mmproj.gguf>] [--lora <adapter>] [--host 127.0.0.1] [--port 8091] [--ctx-size N] [--draft-k 2] [--prefix-slots 4] [--auto-prefix-cache]"
    const specBase: InstalledLocalPsionicModel = {
      id: "local/pq4a",
      label: "PQ4A — Psionic Qwen 4 Abliterated (Local · downloads 86 MB LoRA)",
      binaryPath: "/tmp/fake-qwen4-serve",
      kernelsPath: "/tmp/qwen4-kernels.ptxb",
      modelPath: "/tmp/qwen4.gguf",
      mtpPath: "/tmp/mtp.gguf",
      dflashDir: "/tmp/dflash2",
      mmprojPath: "/tmp/mmproj.gguf",
      loraPath: "/tmp/lora.safetensors",
      loraInstalled: true,
      port: 18993,
      kind: "pq4a"
    }

    const plans = buildLocalPsionicLaunchPlans(specBase, "/tmp/lora.safetensors", legacyUsage)
    expect(plans[0]!.args).not.toContain("--dflash2")
    expect(plans[0]!.args).toContain("--mtp")
    expect(plans[0]!.args).toContain("--max-slots")
    expect(plans[1]!.label).toBe("compat")
    expect(plans[1]!.args).toContain("--mtp")
    expect(plans[1]!.args).not.toContain("--max-slots")

    expect(formatProcessFailureLog(`Usage: foo ${"x".repeat(500)}`)).toMatch(/^Usage: foo/)
    expect(formatProcessFailureLog("Usage: foo\nerror: unknown option --max-slots\n")).toBe(
      "error: unknown option --max-slots"
    )

    // Real subprocess test: script exits with code 2 if --dflash2 or --max-slots is passed,
    // and succeeds once ensureLocalPsionicServer automatically falls back to compat flags.
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-psi-legacy-serve-"))
    const fakeBin = path.join(tmp, "psionic-qwen4-serve")
    const loraFile = path.join(tmp, "adapter_model.safetensors")
    const readyFile = path.join(tmp, "ready.args")
    fs.writeFileSync(loraFile, "fake-lora")
    fs.writeFileSync(
      fakeBin,
      [
        "#!/usr/bin/env sh",
        'for a in "$@"; do',
        '  if [ "$a" = "--help" ]; then',
        `    echo "${legacyUsage}" >&2`,
        "    exit 2",
        "  fi",
        '  if [ "$a" = "--dflash2" ] || [ "$a" = "--max-slots" ]; then',
        `    echo "${legacyUsage}" >&2`,
        "    exit 2",
        "  fi",
        "done",
        `printf '%s\\n' "$*" > "${readyFile}"`,
        "sleep 30"
      ].join("\n"),
      { mode: 0o755 }
    )

    try {
      const progress: Array<string> = []
      const fakeFetch = (async (input: string | URL | Request) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
        if (url.endsWith("/health") && fs.existsSync(readyFile)) {
          return new Response(JSON.stringify({ status: "ok" }), { status: 200 })
        }
        throw new Error("not ready")
      }) as typeof fetch

      const url = await ensureLocalPsionicServer(
        {
          ...specBase,
          binaryPath: fakeBin,
          loraPath: loraFile,
          port: 18994
        },
        {
          homeDir: tmp,
          fetchImpl: fakeFetch,
          timeoutMs: 8_000,
          onProgress: (m) => progress.push(m)
        }
      )

      expect(url).toBe("http://127.0.0.1:18994/v1")
      const spawnedArgs = fs.readFileSync(readyFile, "utf8")
      expect(spawnedArgs).not.toContain("--dflash2")
      expect(spawnedArgs).not.toContain("--max-slots")
      expect(spawnedArgs).toContain("--mtp /tmp/mtp.gguf")
      expect(spawnedArgs).toContain(`--lora ${loraFile}`)
      expect(progress.some((m) => m.includes("compat mode"))).toBe(true)
    } finally {
      stopManagedPsionicServers()
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("sizes QWEN4_LORA_VRAM_MB >= 128 MiB for PQ4A LoRA and validates complete Decision-8B downloads", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-psi-lora-decision-"))
    try {
      const loraPath = path.join(tmp, "adapter_model.safetensors")
      // Sparse 90,439,680-byte file matching the exact PQ4A v24_L11_24 LoRA size
      const fd = fs.openSync(loraPath, "w")
      fs.ftruncateSync(fd, 90_439_680)
      fs.closeSync(fd)

      expect(computeLoraPoolVramMb(loraPath, {})).toBe("128")
      expect(computeLoraPoolVramMb(loraPath, { QWEN4_LORA_VRAM_MB: "64" })).toBe("128")
      expect(computeLoraPoolVramMb(loraPath, { QWEN4_LORA_VRAM_MB: "256" })).toBe("256")
      expect(computeLoraPoolVramMb(undefined, {})).toBeUndefined()

      // Decision-8B is disabled in Psionic Code v0.2 (PQ4A-only)
      expect(discoverInstalledLocalDecisionServer(tmp, {})).toBeUndefined()
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("R2-4: bypasses first-run onboarding when --bare or providerless built-in local slash commands are passed", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-psi-r2-4-bare-"))
    try {
      expect(needsFirstRunOnboarding({ homeDir: tmp, env: {}, isTty: true })).toBe(true)
      expect(needsFirstRunOnboarding({ homeDir: tmp, env: {}, isTty: true, bare: true })).toBe(false)
      expect(
        needsFirstRunOnboarding({ homeDir: tmp, env: { PSIONIC_BARE: "1" }, isTty: true })
      ).toBe(false)

      for (const cmd of ["/bench help", "/bench list", "/help", "/version", "/status", "/doctor", "/clear"]) {
        expect(isProviderlessLocalSlashPrompt(cmd)).toBe(true)
        expect(
          needsFirstRunOnboarding({ homeDir: tmp, env: {}, isTty: true, prompt: cmd })
        ).toBe(false)
      }
      expect(isProviderlessLocalSlashPrompt("/bench solve-real-task")).toBe(false)
      expect(isProviderlessLocalSlashPrompt("explain main.ts")).toBe(false)

      const skippedOutcome = await runFirstRunOnboarding({
        homeDir: tmp,
        env: {},
        bare: true,
        askFn: async () => {
          throw new Error("should not prompt when --bare is set")
        }
      })
      expect(skippedOutcome.action).not.toBe("cancelled")
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})
