// Canonical ~/.openagents/earn/earn.toml reader/writer for Electron Desktop (#14691).
// Mirrors #authority runtime/local/earn-policy.coax so CLI, openagents-host, Desktop,
// and /mesh share one single source of truth for Earn Mode policy and governors.
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

export type EarnTomlMode = "only_me" | "both_me_first" | "dedicated" | "overnight_bare"

export type EarnTomlTier =
  | "open"
  | "hardened-os"
  | "measured-bare-metal"
  | "tee"
  | "tee-gpu"
  | "tee-cloud"

export interface EarnTomlClasses {
  readonly pirate: boolean
  readonly pylon: boolean
  readonly wizard: boolean
  readonly rogue: boolean
  readonly builder: boolean
}

export interface EarnTomlConfig {
  readonly enabled: boolean
  readonly mode: EarnTomlMode
  readonly disk_max_gib: number
  readonly upload_mbps: number
  readonly gpu_idle_after_sec: number
  readonly gpu_power_cap_w: number
  readonly only_on_ac: boolean
  readonly max_gpu_temp_c: number
  readonly hours: string
  readonly min_tier: EarnTomlTier
  readonly max_tier: EarnTomlTier
  readonly classes: EarnTomlClasses
}

export interface EarnTomlPatch {
  readonly enabled?: boolean | undefined
  readonly mode?: EarnTomlMode | undefined
  readonly disk_max_gib?: number | undefined
  readonly upload_mbps?: number | undefined
  readonly gpu_idle_after_sec?: number | undefined
  readonly gpu_power_cap_w?: number | undefined
  readonly only_on_ac?: boolean | undefined
  readonly max_gpu_temp_c?: number | undefined
  readonly hours?: string | undefined
  readonly min_tier?: EarnTomlTier | undefined
  readonly max_tier?: EarnTomlTier | undefined
  readonly classes?: Partial<EarnTomlClasses> | undefined
}

const VALID_MODES = new Set<EarnTomlMode>([
  "only_me",
  "both_me_first",
  "dedicated",
  "overnight_bare"
])

const VALID_TIERS: readonly EarnTomlTier[] = [
  "open",
  "hardened-os",
  "measured-bare-metal",
  "tee",
  "tee-gpu",
  "tee-cloud"
]

export function defaultEarnTomlConfig(): EarnTomlConfig {
  return {
    enabled: true,
    mode: "both_me_first",
    disk_max_gib: 100,
    upload_mbps: 50,
    gpu_idle_after_sec: 120,
    gpu_power_cap_w: 250,
    only_on_ac: true,
    max_gpu_temp_c: 80,
    hours: "00-24",
    min_tier: "open",
    max_tier: "tee-cloud",
    classes: {
      pirate: true,
      pylon: true,
      wizard: false,
      rogue: false,
      builder: true
    }
  }
}

export function resolveEarnTomlPath(
  env: NodeJS.ProcessEnv = process.env,
  homeDir?: string | undefined
): string {
  const override = env["OPENAGENTS_EARN_CONFIG"]?.trim()
  if (override && override.length > 0) {
    return override
  }
  const home = homeDir?.trim() || env["HOME"]?.trim() || os.homedir()
  return path.join(home, ".openagents", "earn", "earn.toml")
}

function parseBool(raw: string): boolean | null {
  if (raw === "true" || raw === "on" || raw === "1") return true
  if (raw === "false" || raw === "off" || raw === "0") return false
  return null
}

function parseUint(raw: string): number | null {
  if (!/^\d{1,9}$/.test(raw)) return null
  return Number.parseInt(raw, 10)
}

function unquote(raw: string): string | null {
  if (raw.startsWith('"')) {
    if (raw.length < 2 || !raw.endsWith('"')) return null
    return raw.slice(1, -1)
  }
  return raw
}

function normalizeMode(raw: string): EarnTomlMode | null {
  if (raw === "both") return "both_me_first"
  if (raw === "overnight-bare") return "overnight_bare"
  if (VALID_MODES.has(raw as EarnTomlMode)) return raw as EarnTomlMode
  return null
}

function normalizeTier(raw: string): EarnTomlTier | null {
  return VALID_TIERS.includes(raw as EarnTomlTier) ? (raw as EarnTomlTier) : null
}

function validHours(raw: string): string | null {
  if (raw === "always") return "00-24"
  if (!/^\d{2}-\d{2}$/.test(raw)) return null
  const st = Number.parseInt(raw.slice(0, 2), 10)
  const en = Number.parseInt(raw.slice(3, 5), 10)
  if (st < 0 || st > 23 || en < 0 || en > 24 || st === en) return null
  return raw
}

export function parseEarnToml(text: string): EarnTomlConfig | null {
  const base = defaultEarnTomlConfig()
  let enabled = base.enabled
  let mode: EarnTomlMode = base.mode
  let disk_max_gib = base.disk_max_gib
  let upload_mbps = base.upload_mbps
  let gpu_idle_after_sec = base.gpu_idle_after_sec
  let gpu_power_cap_w = base.gpu_power_cap_w
  let only_on_ac = base.only_on_ac
  let max_gpu_temp_c = base.max_gpu_temp_c
  let hours = base.hours
  let min_tier: EarnTomlTier = base.min_tier
  let max_tier: EarnTomlTier = base.max_tier
  const classes = { ...base.classes }

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line.length === 0 || line.startsWith("#") || line.startsWith("[")) continue
    const eq = line.indexOf("=")
    if (eq <= 0) return null
    const key = line.slice(0, eq).trim()
    const val = unquote(line.slice(eq + 1).trim())
    if (val === null) return null

    switch (key) {
      case "enabled": {
        const b = parseBool(val)
        if (b === null) return null
        enabled = b
        break
      }
      case "mode": {
        const m = normalizeMode(val)
        if (!m) return null
        mode = m
        break
      }
      case "disk_max_gib": {
        const v = parseUint(val)
        if (v === null || v < 1 || v > 65536) return null
        disk_max_gib = v
        break
      }
      case "upload_mbps": {
        const v = parseUint(val)
        if (v === null || v < 1 || v > 100000) return null
        upload_mbps = v
        break
      }
      case "gpu_idle_after_sec": {
        const v = parseUint(val)
        if (v === null || v < 0 || v > 86400) return null
        gpu_idle_after_sec = v
        break
      }
      case "gpu_power_cap_w": {
        const v = parseUint(val)
        if (v === null || v < 0 || v > 1500) return null
        gpu_power_cap_w = v
        break
      }
      case "only_on_ac": {
        const b = parseBool(val)
        if (b === null) return null
        only_on_ac = b
        break
      }
      case "max_gpu_temp_c": {
        const v = parseUint(val)
        if (v === null || (v !== 0 && (v < 40 || v > 100))) return null
        max_gpu_temp_c = v
        break
      }
      case "hours": {
        const h = validHours(val)
        if (!h) return null
        hours = h
        break
      }
      case "min_tier": {
        const t = normalizeTier(val)
        if (!t) return null
        min_tier = t
        break
      }
      case "max_tier": {
        const t = normalizeTier(val)
        if (!t) return null
        max_tier = t
        break
      }
      case "pirate":
      case "pylon":
      case "wizard":
      case "rogue":
      case "builder": {
        const b = parseBool(val)
        if (b === null) return null
        classes[key] = b
        break
      }
      default:
        return null
    }
  }

  if (VALID_TIERS.indexOf(min_tier) > VALID_TIERS.indexOf(max_tier)) {
    return null
  }

  return {
    enabled,
    mode,
    disk_max_gib,
    upload_mbps,
    gpu_idle_after_sec,
    gpu_power_cap_w,
    only_on_ac,
    max_gpu_temp_c,
    hours,
    min_tier,
    max_tier,
    classes
  }
}

export function formatEarnToml(cfg: EarnTomlConfig): string {
  return [
    "[earn]",
    `enabled = ${cfg.enabled ? "true" : "false"}`,
    `mode = "${cfg.mode}"`,
    "",
    "[limits]",
    `disk_max_gib = ${cfg.disk_max_gib}`,
    `upload_mbps = ${cfg.upload_mbps}`,
    `gpu_idle_after_sec = ${cfg.gpu_idle_after_sec}`,
    `gpu_power_cap_w = ${cfg.gpu_power_cap_w}`,
    `only_on_ac = ${cfg.only_on_ac ? "true" : "false"}`,
    `max_gpu_temp_c = ${cfg.max_gpu_temp_c}`,
    `hours = "${cfg.hours}"`,
    `min_tier = "${cfg.min_tier}"`,
    `max_tier = "${cfg.max_tier}"`,
    "",
    "[classes]",
    `pirate = ${cfg.classes.pirate ? "true" : "false"}`,
    `pylon = ${cfg.classes.pylon ? "true" : "false"}`,
    `wizard = ${cfg.classes.wizard ? "true" : "false"}`,
    `rogue = ${cfg.classes.rogue ? "true" : "false"}`,
    `builder = ${cfg.classes.builder ? "true" : "false"}`,
    ""
  ].join("\n")
}

export function isEarnPylonEnabled(cfg: EarnTomlConfig): boolean {
  return cfg.enabled && cfg.mode !== "only_me" && cfg.classes.pylon
}

export function isEarnPirateEnabled(cfg: EarnTomlConfig): boolean {
  return cfg.enabled && cfg.mode !== "only_me" && cfg.classes.pirate
}

export function readEarnTomlIfPresent(filePath = resolveEarnTomlPath()): EarnTomlConfig | null {
  try {
    if (!fs.existsSync(filePath)) return null
    const raw = fs.readFileSync(filePath, "utf8")
    return parseEarnToml(raw)
  } catch {
    return null
  }
}

export function readEarnTomlOrDefault(filePath = resolveEarnTomlPath()): EarnTomlConfig {
  return readEarnTomlIfPresent(filePath) ?? defaultEarnTomlConfig()
}

export function writeEarnToml(cfg: EarnTomlConfig, filePath = resolveEarnTomlPath()): void {
  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}`
  fs.writeFileSync(tmpPath, formatEarnToml(cfg), { encoding: "utf8", mode: 0o600 })
  fs.renameSync(tmpPath, filePath)
  try {
    fs.chmodSync(filePath, 0o600)
  } catch {
    // Best-effort chmod on non-POSIX filesystems
  }
}

export function syncEarnTomlPatch(
  patch: EarnTomlPatch,
  filePath = resolveEarnTomlPath()
): EarnTomlConfig {
  const prev = readEarnTomlOrDefault(filePath)
  const next: EarnTomlConfig = {
    enabled: patch.enabled ?? prev.enabled,
    mode: patch.mode ?? prev.mode,
    disk_max_gib:
      patch.disk_max_gib !== undefined
        ? Math.max(1, Math.min(65536, Math.round(patch.disk_max_gib)))
        : prev.disk_max_gib,
    upload_mbps:
      patch.upload_mbps !== undefined
        ? Math.max(1, Math.min(100000, Math.round(patch.upload_mbps)))
        : prev.upload_mbps,
    gpu_idle_after_sec:
      patch.gpu_idle_after_sec !== undefined
        ? Math.max(0, Math.min(86400, Math.round(patch.gpu_idle_after_sec)))
        : prev.gpu_idle_after_sec,
    gpu_power_cap_w:
      patch.gpu_power_cap_w !== undefined
        ? Math.max(0, Math.min(1500, Math.round(patch.gpu_power_cap_w)))
        : prev.gpu_power_cap_w,
    only_on_ac: patch.only_on_ac ?? prev.only_on_ac,
    max_gpu_temp_c:
      patch.max_gpu_temp_c !== undefined
        ? patch.max_gpu_temp_c === 0
          ? 0
          : Math.max(40, Math.min(100, Math.round(patch.max_gpu_temp_c)))
        : prev.max_gpu_temp_c,
    hours: patch.hours && validHours(patch.hours) ? validHours(patch.hours)! : prev.hours,
    min_tier: patch.min_tier ?? prev.min_tier,
    max_tier: patch.max_tier ?? prev.max_tier,
    classes: {
      pirate: patch.classes?.pirate ?? prev.classes.pirate,
      pylon: patch.classes?.pylon ?? prev.classes.pylon,
      wizard: patch.classes?.wizard ?? prev.classes.wizard,
      rogue: patch.classes?.rogue ?? prev.classes.rogue,
      builder: patch.classes?.builder ?? prev.classes.builder
    }
  }
  writeEarnToml(next, filePath)
  return next
}
