import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import {
  defaultEarnTomlConfig,
  formatEarnToml,
  isEarnPirateEnabled,
  isEarnPylonEnabled,
  parseEarnToml,
  readEarnTomlIfPresent,
  syncEarnTomlPatch,
  writeEarnToml
} from "./earnConfig.ts"

describe("earnConfig (~/.openagents/earn/earn.toml)", () => {
  it("matches runtime/local/earn-policy.coax defaults and round-trips TOML", () => {
    const def = defaultEarnTomlConfig()
    expect(def.enabled).toBe(true)
    expect(def.mode).toBe("both_me_first")
    expect(def.only_on_ac).toBe(true)
    expect(def.max_gpu_temp_c).toBe(80)
    expect(isEarnPylonEnabled(def)).toBe(true)
    expect(isEarnPirateEnabled(def)).toBe(true)

    const formatted = formatEarnToml(def)
    const parsed = parseEarnToml(formatted)
    expect(parsed).toEqual(def)
  })

  it("rejects out-of-bounds thermal caps and malformed TOML fail-closed", () => {
    expect(parseEarnToml("max_gpu_temp_c = 39\n")).toBeNull()
    expect(parseEarnToml("max_gpu_temp_c = 101\n")).toBeNull()
    expect(parseEarnToml("max_gpu_temp_c = 0\n")?.max_gpu_temp_c).toBe(0)
    expect(parseEarnToml("only_on_ac = false\n")?.only_on_ac).toBe(false)
    expect(parseEarnToml("unknown_key = true\n")).toBeNull()
  })

  it("persists 0600 earn.toml and applies partial patches without clobbering limits", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-earn-cfg-"))
    const filePath = path.join(dir, "earn", "earn.toml")
    try {
      expect(readEarnTomlIfPresent(filePath)).toBeNull()
      writeEarnToml({ ...defaultEarnTomlConfig(), disk_max_gib: 250, max_gpu_temp_c: 75 }, filePath)
      const stat = fs.statSync(filePath)
      expect(stat.mode & 0o777).toBe(0o600)

      const patched = syncEarnTomlPatch(
        { enabled: true, mode: "dedicated", classes: { pylon: false, wizard: true } },
        filePath
      )
      expect(patched.disk_max_gib).toBe(250)
      expect(patched.max_gpu_temp_c).toBe(75)
      expect(patched.mode).toBe("dedicated")
      expect(patched.classes.pylon).toBe(false)
      expect(patched.classes.wizard).toBe(true)
      expect(isEarnPylonEnabled(patched)).toBe(false)
      expect(isEarnPirateEnabled(patched)).toBe(true)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
