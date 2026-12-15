import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import type { PsionicHardwareSelectionReport } from "@openagentsinc/agent/sidecars/catalog.ts"
import {
  buildLocalPsionicLaunchPlans,
  ensureLocalPsionicServer,
  formatProcessFailureLog,
  stopManagedPsionicServers,
  type InstalledLocalPsionicModel
} from "../src/chat/localPsionic.ts"
import { readStoredPreferences, saveStoredPreferences } from "../src/chat/preferences.ts"
import { parseCliArgs } from "../src/cli.ts"
import { needsFirstRunOnboarding, runFirstRunOnboarding, runModelsCli } from "../src/modes/setupCli.ts"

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
      let downloadedPackId = ""
      let downloadedCompanionIds: readonly string[] = []
      const outcome = await runFirstRunOnboarding({
        homeDir: tmp,
        env: {},
        probeHardwareFn: async () => makeMacHw(64),
        askFn: async () => "1",
        writeOut: (s) => {
          out += s
        },
        writeErr: (s) => {
          out += s
        },
        ensureBinariesFn: async () => ({ installed: true, binDir: path.join(tmp, ".openagents", "bin") }),
        downloadPackFn: async (planned, opts) => {
          downloadedPackId = planned.pack.id
          downloadedCompanionIds = planned.companions.map((c) => c.id)
          opts?.onProgress?.({
            stage: "done",
            itemLabel: "PQ4A verified and ready",
            itemIndex: 4,
            itemTotal: 4
          })
        }
      })

      expect(outcome).toEqual({ action: "local-ready", mode: "auto", model: "local/pq4a" })
      expect(downloadedPackId).toBe("pq4a")
      expect(downloadedCompanionIds).toContain("qwen4-pq4a-v24-lora")
      expect(downloadedCompanionIds).toContain("qwen4-dflash2-b8")
      expect(out).toContain("Download PQ4A locally (Recommended")
      expect(out).toContain("PirateFace + NostrFace")

      const prefs = readStoredPreferences(tmp)
      expect(prefs?.onboardingCompleted).toBe(true)
      expect(prefs?.model).toBe("local/pq4a")
      expect(prefs?.swarmSeeding).toBe(true)
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("lets users skip local download with `s` and go straight into Cloud mode", async () => {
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
      expect(out).toContain("inkling-2-mini")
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
})
