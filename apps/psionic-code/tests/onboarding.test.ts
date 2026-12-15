import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import type { PsionicHardwareSelectionReport } from "@openagentsinc/agent/sidecars/catalog.ts"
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
})
