/**
 * `psi service` — Cross-Platform User-Level Always-On Daemon Installer & Lifecycle
 * Manager (`#15042`).
 *
 * Manages native user-session service definitions (`0` root privileges):
 * - macOS (`darwin`): `~/Library/LaunchAgents/com.openagents.psionic-service.plist`
 *   (`KeepAlive: true`, `ProcessType: Interactive`, bounded log rotation, `0` idle
 *   GPU/Metal model loading per `#14688`).
 * - Linux (`linux`): `~/.config/systemd/user/psionic-service.service` (`systemctl --user`).
 * - Windows (`win32`): Scheduled Task `OpenAgents\PsionicService` on port `28895`.
 *
 * Runs `PsionicDaemonServer` (`127.0.0.1` loopback + `0600` `service.json` + SQLite
 * `catalog.sqlite`) alongside `PairedNetworkGateway` (`:49375` POSIX / `:28895` Win32),
 * writing `0600` `service-gateway.json` so `psi` TUI, `OpenAgents.app`, and
 * `Psionic Code Mobile` share one live `SessionHost`.
 *
 * Zero interior `Effect.run*` calls and zero cloud URL literals (`verify:purity` clean).
 */
import { spawn, spawnSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  DEFAULT_SERVICE_PORT_POSIX,
  DEFAULT_SERVICE_PORT_WIN32,
  resolveDefaultServicePort,
  startPairedNetworkGateway,
  type StartedPairedGateway
} from "@openagentsinc/agent/server/index.ts"
import {
  PsionicDaemonServer,
  readDaemonStateFile,
  resolveDefaultDaemonDir
} from "../server/server.ts"

export const MACOS_LAUNCH_AGENT_LABEL = "com.openagents.psionic-service" as const
export const LINUX_SYSTEMD_UNIT_NAME = "psionic-service.service" as const
export const WINDOWS_SCHTASK_NAME = "OpenAgents\\PsionicService" as const
export const MAX_SERVICE_LOG_BYTES = 5 * 1024 * 1024 // 5 MiB bounded log file

export type ServiceSubcommand =
  | "install"
  | "uninstall"
  | "start"
  | "stop"
  | "status"
  | "logs"

export interface PersistedServiceGatewayState {
  readonly pid: number
  readonly daemonUrl: string
  readonly serverId: string
  readonly gatewayPort: number
  readonly startedAt: string
}

export interface ServiceExecResult {
  readonly status: number
  readonly stdout: string
  readonly stderr: string
}

export type ServiceExecFn = (
  cmd: string,
  args: ReadonlyArray<string>,
  options?: { readonly timeoutMs?: number | undefined }
) => ServiceExecResult

export interface RunServiceModeOptions {
  readonly subcommand?: ServiceSubcommand | undefined
  readonly foreground?: boolean | undefined
  readonly lines?: number | undefined
  readonly port?: number | undefined
  readonly cwd?: string | undefined
  readonly homeDir?: string | undefined
  readonly daemonDir?: string | undefined
  readonly platform?: NodeJS.Platform | undefined
  readonly uid?: number | undefined
  readonly programArgs?: ReadonlyArray<string> | undefined
  readonly execImpl?: ServiceExecFn | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly json?: boolean | undefined
  readonly installSignalHandlers?: boolean | undefined
  readonly stopSignal?: AbortSignal | undefined
  readonly writeStdout?: ((chunk: string) => void) | undefined
  readonly writeStderr?: ((chunk: string) => void) | undefined
}

export interface ServiceStatusSnapshot {
  readonly ok: true
  readonly installed: boolean
  readonly running: boolean
  readonly platform: NodeJS.Platform
  readonly serviceLabel: string
  readonly unitPath: string
  readonly logPath: string
  readonly pid: number | null
  readonly serverId: string | null
  readonly version: string | null
  readonly url: string | null
  readonly gatewayPort: number | null
  readonly activeSessions: number
  readonly totalSessions: number
}

function defaultExec(
  cmd: string,
  args: ReadonlyArray<string>,
  options?: { readonly timeoutMs?: number | undefined }
): ServiceExecResult {
  const res = spawnSync(cmd, [...args], {
    encoding: "utf8",
    timeout: options?.timeoutMs ?? 15_000,
    env: { ...process.env, SSH_CONNECTION: "1" }
  })
  return {
    status: res.status ?? (res.error ? 1 : 0),
    stdout: res.stdout ?? "",
    stderr: res.stderr ?? (res.error ? res.error.message : "")
  }
}

export function resolveServiceUnitPath(
  platform: NodeJS.Platform = process.platform,
  homeDir: string = os.homedir(),
  daemonDir?: string
): string {
  const resolvedHome = path.resolve(homeDir)
  if (platform === "darwin") {
    return path.join(resolvedHome, "Library", "LaunchAgents", `${MACOS_LAUNCH_AGENT_LABEL}.plist`)
  }
  if (platform === "linux") {
    return path.join(resolvedHome, ".config", "systemd", "user", LINUX_SYSTEMD_UNIT_NAME)
  }
  const baseDaemon = daemonDir ?? resolveDefaultDaemonDir(resolvedHome)
  return path.join(baseDaemon, "psionic-service-runner.cmd")
}

export function resolveServiceLabel(platform: NodeJS.Platform = process.platform): string {
  if (platform === "darwin") return MACOS_LAUNCH_AGENT_LABEL
  if (platform === "linux") return LINUX_SYSTEMD_UNIT_NAME
  if (platform === "win32") return WINDOWS_SCHTASK_NAME
  return MACOS_LAUNCH_AGENT_LABEL
}

export function resolveServiceLogPath(daemonDir: string): string {
  return path.join(daemonDir, "logs", "psionic-service.log")
}

export function resolveServiceGatewayFilePath(daemonDir: string): string {
  return path.join(daemonDir, "service-gateway.json")
}

export function rotateServiceLogIfNeededSync(
  logPath: string,
  maxBytes: number = MAX_SERVICE_LOG_BYTES
): void {
  try {
    fs.mkdirSync(path.dirname(logPath), { recursive: true, mode: 0o700 })
    if (!fs.existsSync(logPath)) return
    const st = fs.statSync(logPath)
    if (st.size <= maxBytes) return
    const backupPath = `${logPath}.1`
    try {
      fs.rmSync(backupPath, { force: true })
    } catch {
      // Ignore missing backup
    }
    fs.renameSync(logPath, backupPath)
  } catch {
    // Best-effort log rotation
  }
}

export function writeServiceGatewayStateSync(
  daemonDir: string,
  state: PersistedServiceGatewayState
): void {
  fs.mkdirSync(daemonDir, { recursive: true, mode: 0o700 })
  const target = resolveServiceGatewayFilePath(daemonDir)
  const tmp = `${target}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`
  fs.writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600
  })
  fs.renameSync(tmp, target)
  try {
    fs.chmodSync(target, 0o600)
  } catch {
    // Best effort on Win32
  }
}

export function readServiceGatewayStateSync(
  daemonDir: string
): PersistedServiceGatewayState | undefined {
  try {
    const target = resolveServiceGatewayFilePath(daemonDir)
    if (!fs.existsSync(target)) return undefined
    const parsed = JSON.parse(fs.readFileSync(target, "utf8")) as Partial<PersistedServiceGatewayState>
    if (
      typeof parsed.pid === "number" &&
      typeof parsed.daemonUrl === "string" &&
      typeof parsed.serverId === "string" &&
      typeof parsed.gatewayPort === "number" &&
      parsed.gatewayPort > 0
    ) {
      return {
        pid: parsed.pid,
        daemonUrl: parsed.daemonUrl,
        serverId: parsed.serverId,
        gatewayPort: parsed.gatewayPort,
        startedAt: typeof parsed.startedAt === "string" ? parsed.startedAt : ""
      }
    }
  } catch {
    // Ignore corrupt/missing file
  }
  return undefined
}

function removeServiceGatewayStateIfOwnedSync(daemonDir: string, pid: number): void {
  try {
    const existing = readServiceGatewayStateSync(daemonDir)
    if (existing?.pid === pid) {
      fs.rmSync(resolveServiceGatewayFilePath(daemonDir), { force: true })
    }
  } catch {
    // Best effort
  }
}

function escapeXml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;")
}

function quoteSystemdArg(arg: string): string {
  if (/^[A-Za-z0-9_./:@=-]+$/.test(arg)) return arg
  return `"${arg.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`
}

export function resolveCurrentCliProgramArgs(options?: {
  readonly port?: number | undefined
  readonly daemonDir?: string | undefined
}): ReadonlyArray<string> {
  const execPath = process.execPath
  const scriptArg = process.argv[1]
  const base: Array<string> = []
  if (
    scriptArg &&
    (scriptArg.endsWith(".ts") || scriptArg.endsWith(".js") || scriptArg.endsWith(".mjs")) &&
    fs.existsSync(scriptArg)
  ) {
    base.push(execPath)
    if (path.basename(execPath).startsWith("node")) {
      base.push("--experimental-strip-types")
    }
    base.push(path.resolve(scriptArg))
  } else {
    base.push(execPath)
  }
  base.push("service", "start", "--foreground")
  if (options?.port !== undefined && options.port > 0) {
    base.push("--port", String(options.port))
  }
  if (options?.daemonDir) {
    base.push("--daemon-dir", path.resolve(options.daemonDir))
  }
  return base
}

export function buildMacosLaunchAgentPlist(input: {
  readonly label?: string | undefined
  readonly programArgs: ReadonlyArray<string>
  readonly homeDir: string
  readonly logPath: string
  readonly pathEnv?: string | undefined
}): string {
  const label = input.label ?? MACOS_LAUNCH_AGENT_LABEL
  const pathVal =
    input.pathEnv ??
    process.env["PATH"] ??
    "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
  const argsXml = input.programArgs
    .map((arg) => `    <string>${escapeXml(arg)}</string>`)
    .join("\n")

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    "<dict>",
    "  <key>Label</key>",
    `  <string>${escapeXml(label)}</string>`,
    "  <key>ProgramArguments</key>",
    "  <array>",
    argsXml,
    "  </array>",
    "  <key>RunAtLoad</key>",
    "  <true/>",
    "  <key>KeepAlive</key>",
    "  <true/>",
    "  <key>ProcessType</key>",
    "  <string>Interactive</string>",
    "  <key>WorkingDirectory</key>",
    `  <string>${escapeXml(path.resolve(input.homeDir))}</string>`,
    "  <key>StandardOutPath</key>",
    `  <string>${escapeXml(path.resolve(input.logPath))}</string>`,
    "  <key>StandardErrorPath</key>",
    `  <string>${escapeXml(path.resolve(input.logPath))}</string>`,
    "  <key>EnvironmentVariables</key>",
    "  <dict>",
    "    <key>HOME</key>",
    `    <string>${escapeXml(path.resolve(input.homeDir))}</string>`,
    "    <key>PATH</key>",
    `    <string>${escapeXml(pathVal)}</string>`,
    "    <key>SSH_CONNECTION</key>",
    "    <string>1</string>",
    "  </dict>",
    "</dict>",
    "</plist>",
    ""
  ].join("\n")
}

export function buildLinuxSystemdUserUnit(input: {
  readonly programArgs: ReadonlyArray<string>
  readonly homeDir: string
  readonly logPath: string
  readonly pathEnv?: string | undefined
}): string {
  const execStart = input.programArgs.map(quoteSystemdArg).join(" ")
  const pathVal =
    input.pathEnv ??
    process.env["PATH"] ??
    "/usr/local/bin:/usr/bin:/bin"
  return [
    "[Unit]",
    "Description=Psionic Code User Session & Mobile Pairing Service",
    "After=network.target",
    "",
    "[Service]",
    "Type=simple",
    `WorkingDirectory=${quoteSystemdArg(path.resolve(input.homeDir))}`,
    `ExecStart=${execStart}`,
    "Restart=always",
    "RestartSec=2",
    `Environment="HOME=${path.resolve(input.homeDir).replaceAll('"', '\\"')}"`,
    `Environment="PATH=${pathVal.replaceAll('"', '\\"')}"`,
    'Environment="SSH_CONNECTION=1"',
    `StandardOutput=append:${path.resolve(input.logPath)}`,
    `StandardError=append:${path.resolve(input.logPath)}`,
    "",
    "[Install]",
    "WantedBy=default.target",
    ""
  ].join("\n")
}

export function buildWindowsRunnerScript(input: {
  readonly programArgs: ReadonlyArray<string>
  readonly logPath: string
}): string {
  const hasPortFlag = input.programArgs.includes("--port")
  const effectiveArgs = hasPortFlag
    ? input.programArgs
    : [...input.programArgs, "--port", String(DEFAULT_SERVICE_PORT_WIN32)]
  const quoted = effectiveArgs
    .map((a) => `"${a.replaceAll('"', '""')}"`)
    .join(" ")
  const escapedLog = path.resolve(input.logPath).replaceAll('"', '""')
  return [
    "@echo off",
    "set SSH_CONNECTION=1",
    `${quoted} >> "${escapedLog}" 2>&1`,
    ""
  ].join("\r\n")
}

async function probeServiceHealth(
  daemonDir: string,
  fetchImpl: typeof fetch = fetch
): Promise<{
  readonly state: NonNullable<ReturnType<typeof readDaemonStateFile>>
  readonly health: {
    readonly id: string
    readonly version: string
    readonly pid: number
    readonly activeSessions: number
    readonly totalSessions: number
  }
  readonly gatewayPort: number | null
} | null> {
  const state = readDaemonStateFile(daemonDir)
  if (!state) return null
  try {
    const res = await fetchImpl(`${state.url}/api/health`, {
      headers: {
        authorization: `Bearer ${state.token}`,
        connection: "close"
      },
      signal: AbortSignal.timeout(2_500)
    })
    if (!res.ok) return null
    const health = (await res.json()) as {
      readonly id?: string
      readonly version?: string
      readonly pid?: number
      readonly activeSessions?: number
      readonly totalSessions?: number
    }
    const gw = readServiceGatewayStateSync(daemonDir)
    let verifiedGatewayPort: number | null = null
    if (gw && gw.gatewayPort > 0) {
      try {
        const gwRes = await fetchImpl(`http://127.0.0.1:${gw.gatewayPort}/api/health`, {
          headers: {
            authorization: `Bearer ${state.token}`,
            connection: "close"
          },
          signal: AbortSignal.timeout(1_500)
        })
        if (gwRes.ok) {
          verifiedGatewayPort = gw.gatewayPort
        }
      } catch {
        // Gateway not reachable on recorded port
      }
    }
    return {
      state,
      health: {
        id: typeof health.id === "string" ? health.id : `srv_${state.pid}`,
        version: typeof health.version === "string" ? health.version : state.version,
        pid: typeof health.pid === "number" ? health.pid : state.pid,
        activeSessions: typeof health.activeSessions === "number" ? health.activeSessions : 0,
        totalSessions: typeof health.totalSessions === "number" ? health.totalSessions : 0
      },
      gatewayPort: verifiedGatewayPort
    }
  } catch {
    return null
  }
}

async function waitForServiceReady(
  daemonDir: string,
  timeoutMs: number,
  fetchImpl: typeof fetch = fetch
): Promise<Awaited<ReturnType<typeof probeServiceHealth>>> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const probed = await probeServiceHealth(daemonDir, fetchImpl)
    if (probed) return probed
    await new Promise((r) => setTimeout(r, 120))
  }
  return await probeServiceHealth(daemonDir, fetchImpl)
}

async function requestGracefulDaemonShutdown(
  daemonDir: string,
  fetchImpl: typeof fetch = fetch
): Promise<boolean> {
  const state = readDaemonStateFile(daemonDir)
  if (!state) return false
  try {
    const res = await fetchImpl(`${state.url}/api/shutdown`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${state.token}`,
        connection: "close"
      },
      signal: AbortSignal.timeout(2_500)
    })
    if (!res.ok) return false
  } catch {
    return false
  }
  const deadline = Date.now() + 3_000
  while (Date.now() < deadline) {
    const alive = await probeServiceHealth(daemonDir, fetchImpl)
    if (!alive) return true
    await new Promise((r) => setTimeout(r, 100))
  }
  return false
}

export async function inspectServiceStatus(options: {
  readonly homeDir?: string | undefined
  readonly daemonDir?: string | undefined
  readonly platform?: NodeJS.Platform | undefined
  readonly fetchImpl?: typeof fetch | undefined
} = {}): Promise<ServiceStatusSnapshot> {
  const platform = options.platform ?? process.platform
  const homeDir = options.homeDir ?? os.homedir()
  const daemonDir = options.daemonDir ?? resolveDefaultDaemonDir(homeDir)
  const unitPath = resolveServiceUnitPath(platform, homeDir, daemonDir)
  const logPath = resolveServiceLogPath(daemonDir)
  const installed = fs.existsSync(unitPath)
  const probed = await probeServiceHealth(daemonDir, options.fetchImpl)

  return {
    ok: true,
    installed,
    running: probed !== null,
    platform,
    serviceLabel: resolveServiceLabel(platform),
    unitPath,
    logPath,
    pid: probed?.health.pid ?? null,
    serverId: probed?.health.id ?? null,
    version: probed?.health.version ?? null,
    url: probed?.state.url ?? null,
    gatewayPort: probed?.gatewayPort ?? null,
    activeSessions: probed?.health.activeSessions ?? 0,
    totalSessions: probed?.health.totalSessions ?? 0
  }
}

export async function runServiceForeground(options: RunServiceModeOptions = {}): Promise<number> {
  const writeOut = options.writeStdout ?? ((c: string) => process.stdout.write(c))
  const writeErr = options.writeStderr ?? ((c: string) => process.stderr.write(c))
  const homeDir = options.homeDir ?? os.homedir()
  const daemonDir = options.daemonDir ?? resolveDefaultDaemonDir(homeDir)
  const logPath = resolveServiceLogPath(daemonDir)
  const cwd = options.cwd ?? homeDir
  const desiredGatewayPort =
    options.port ??
    (options.platform === "win32"
      ? DEFAULT_SERVICE_PORT_WIN32
      : options.platform
        ? DEFAULT_SERVICE_PORT_POSIX
        : resolveDefaultServicePort())

  rotateServiceLogIfNeededSync(logPath)
  const logRotateTimer = setInterval(() => {
    rotateServiceLogIfNeededSync(logPath)
  }, 60_000)
  logRotateTimer.unref?.()

  // Zero idle GPU/Metal model loading (#14688): start SessionHost + PairedNetworkGateway only.
  const server = new PsionicDaemonServer({
    daemonDir,
    homeDir,
    defaultCwd: cwd,
    port: 0,
    webServe: { enabled: true }
  })

  let gateway: StartedPairedGateway | undefined
  try {
    const state = await server.start()
    const requestHandler: (request: Request) => Promise<Response> =
      server.requestHandler ??
      (async (request: Request) => {
        const parsed = new URL(request.url, "http://127.0.0.1")
        return await fetch(new Request(`${state.url}${parsed.pathname}${parsed.search}`, request), {
          redirect: "manual"
        })
      })

    let serverId = `srv_${state.pid}`
    let daemonVersion = state.version
    try {
      const hRes = await requestHandler(
        new Request("http://127.0.0.1/api/health", {
          headers: { authorization: `Bearer ${state.token}` }
        })
      )
      if (hRes.ok) {
        const hj = (await hRes.json()) as { readonly id?: string; readonly version?: string }
        if (typeof hj.id === "string" && hj.id.length > 0) {
          serverId = hj.id
        }
        if (typeof hj.version === "string" && hj.version.length > 0) {
          daemonVersion = hj.version
        }
      }
    } catch {
      // Keep fallback serverId and version
    }

    const daemonPort = state.port
    const mdnsConfig = {
      serverId,
      version: daemonVersion,
      hostName: os.hostname()
    }

    try {
      gateway = await startPairedNetworkGateway({
        handler: requestHandler,
        masterSecret: state.token,
        port: desiredGatewayPort,
        daemonPort,
        mdns: mdnsConfig
      })
    } catch {
      gateway = await startPairedNetworkGateway({
        handler: requestHandler,
        masterSecret: state.token,
        port: 0,
        daemonPort,
        mdns: mdnsConfig
      })
    }

    writeServiceGatewayStateSync(daemonDir, {
      pid: process.pid,
      daemonUrl: state.url,
      serverId,
      gatewayPort: gateway.port,
      startedAt: state.startedAt
    })

    if (options.json) {
      writeOut(
        `${JSON.stringify({
          ok: true,
          started: true,
          pid: state.pid,
          serverId,
          url: state.url,
          gatewayPort: gateway.port
        })}\n`
      )
    } else {
      writeOut(
        `Psionic service running (pid ${state.pid}, loopback ${state.url}, mobile gateway :${gateway.port})\n`
      )
    }

    let cleanupSignals: (() => void) | undefined
    try {
      if (!options.stopSignal?.aborted) {
        const waiters: Array<Promise<void>> = [server.waitForShutdown()]
        if (options.installSignalHandlers !== false) {
          waiters.push(
            new Promise<void>((resolve) => {
              const onSig = (): void => resolve()
              process.once("SIGINT", onSig)
              process.once("SIGTERM", onSig)
              cleanupSignals = () => {
                process.off("SIGINT", onSig)
                process.off("SIGTERM", onSig)
              }
            })
          )
        }
        if (options.stopSignal) {
          const sig = options.stopSignal
          waiters.push(
            new Promise<void>((resolve) => {
              const onAbort = (): void => resolve()
              sig.addEventListener("abort", onAbort, { once: true })
              const prev = cleanupSignals
              cleanupSignals = () => {
                prev?.()
                sig.removeEventListener("abort", onAbort)
              }
            })
          )
        }
        await Promise.race(waiters)
      }
    } finally {
      cleanupSignals?.()
    }

    return 0
  } catch (err) {
    writeErr(`Psionic service error: ${err instanceof Error ? err.message : String(err)}\n`)
    return 1
  } finally {
    clearInterval(logRotateTimer)
    removeServiceGatewayStateIfOwnedSync(daemonDir, process.pid)
    if (gateway) {
      await gateway.close().catch(() => undefined)
    }
    await server.stop().catch(() => undefined)
  }
}

function spawnDetachedServiceFallback(
  programArgs: ReadonlyArray<string>,
  homeDir: string,
  logPath: string
): void {
  rotateServiceLogIfNeededSync(logPath)
  const [cmd, ...args] = programArgs
  if (!cmd) return
  const outFd = fs.openSync(logPath, "a", 0o600)
  try {
    const child = spawn(cmd, args, {
      cwd: homeDir,
      detached: true,
      stdio: ["ignore", outFd, outFd],
      env: { ...process.env, HOME: homeDir, SSH_CONNECTION: "1" }
    })
    child.unref()
  } finally {
    fs.closeSync(outFd)
  }
}

export async function runServiceMode(options: RunServiceModeOptions = {}): Promise<number> {
  if (options.foreground === true) {
    return await runServiceForeground(options)
  }

  const sub: ServiceSubcommand = options.subcommand ?? "status"
  const writeOut = options.writeStdout ?? ((c: string) => process.stdout.write(c))
  const writeErr = options.writeStderr ?? ((c: string) => process.stderr.write(c))
  const platform = options.platform ?? process.platform
  const homeDir = path.resolve(options.homeDir ?? os.homedir())
  const daemonDir = path.resolve(options.daemonDir ?? resolveDefaultDaemonDir(homeDir))
  const execImpl = options.execImpl ?? defaultExec
  const fetchImpl = options.fetchImpl ?? fetch
  const uid =
    options.uid ?? (typeof process.getuid === "function" ? process.getuid() : 501)
  const unitPath = resolveServiceUnitPath(platform, homeDir, daemonDir)
  const logPath = resolveServiceLogPath(daemonDir)
  const programArgs =
    options.programArgs ??
    resolveCurrentCliProgramArgs({
      port: options.port,
      daemonDir: options.daemonDir
    })

  if (sub === "status") {
    const snap = await inspectServiceStatus({
      homeDir,
      daemonDir,
      platform,
      fetchImpl
    })
    if (options.json) {
      writeOut(`${JSON.stringify(snap, null, 2)}\n`)
    } else {
      const stateWord = snap.running ? `running (pid ${snap.pid})` : "stopped"
      const installWord = snap.installed ? "installed" : "not installed"
      writeOut(`Psionic service: ${stateWord}, ${installWord}\n`)
      writeOut(`  Unit:    ${snap.unitPath}\n`)
      if (snap.url) {
        writeOut(`  URL:     ${snap.url}\n`)
      }
      if (snap.gatewayPort) {
        writeOut(`  Gateway: :${snap.gatewayPort} (${snap.activeSessions} active / ${snap.totalSessions} total sessions)\n`)
      }
      writeOut(`  Logs:    ${snap.logPath}\n`)
    }
    return 0
  }

  if (sub === "logs") {
    const lineLimit = Math.max(1, Math.min(2_000, options.lines ?? 80))
    const exists = fs.existsSync(logPath)
    const rawText = exists ? fs.readFileSync(logPath, "utf8") : ""
    const allLines = rawText.length > 0 ? rawText.trimEnd().split(/\r?\n/) : []
    const tail = allLines.slice(-lineLimit)
    if (options.json) {
      writeOut(`${JSON.stringify({ ok: true, logPath, exists, lines: tail }, null, 2)}\n`)
    } else if (tail.length === 0) {
      writeOut(`No service logs yet (${logPath}).\n`)
    } else {
      writeOut(`${tail.join("\n")}\n`)
    }
    return 0
  }

  if (sub === "install") {
    rotateServiceLogIfNeededSync(logPath)
    fs.mkdirSync(path.dirname(unitPath), { recursive: true })

    if (platform === "darwin") {
      const plist = buildMacosLaunchAgentPlist({
        programArgs,
        homeDir,
        logPath
      })
      fs.writeFileSync(unitPath, plist, { encoding: "utf8", mode: 0o644 })
      const guiDomain = `gui/${uid}`
      execImpl("launchctl", ["bootout", `${guiDomain}/${MACOS_LAUNCH_AGENT_LABEL}`])
      const bootRes = execImpl("launchctl", ["bootstrap", guiDomain, unitPath])
      if (bootRes.status !== 0) {
        // Fallback for non-GUI / SSH sessions where `gui/<uid>` requires `load -w` or detached start
        const loadRes = execImpl("launchctl", ["load", "-w", unitPath])
        if (loadRes.status !== 0 && !options.execImpl) {
          spawnDetachedServiceFallback(programArgs, homeDir, logPath)
        }
      } else {
        execImpl("launchctl", ["kickstart", "-k", `${guiDomain}/${MACOS_LAUNCH_AGENT_LABEL}`])
      }
    } else if (platform === "linux") {
      const unit = buildLinuxSystemdUserUnit({
        programArgs,
        homeDir,
        logPath
      })
      fs.writeFileSync(unitPath, unit, { encoding: "utf8", mode: 0o644 })
      execImpl("systemctl", ["--user", "daemon-reload"])
      const enRes = execImpl("systemctl", ["--user", "enable", "--now", LINUX_SYSTEMD_UNIT_NAME])
      if (enRes.status !== 0 && !options.execImpl) {
        spawnDetachedServiceFallback(programArgs, homeDir, logPath)
      }
    } else if (platform === "win32") {
      const cmdScript = buildWindowsRunnerScript({
        programArgs,
        logPath
      })
      fs.writeFileSync(unitPath, cmdScript, { encoding: "utf8" })
      execImpl("schtasks", [
        "/Create",
        "/TN",
        WINDOWS_SCHTASK_NAME,
        "/SC",
        "ONLOGON",
        "/RL",
        "LIMITED",
        "/F",
        "/TR",
        `"${unitPath}"`
      ])
      const runRes = execImpl("schtasks", ["/Run", "/TN", WINDOWS_SCHTASK_NAME])
      if (runRes.status !== 0 && !options.execImpl) {
        spawnDetachedServiceFallback(programArgs, homeDir, logPath)
      }
    } else {
      writeErr(`Unsupported platform '${platform}' for psi service install.\n`)
      return 1
    }

    const ready = options.execImpl
      ? await probeServiceHealth(daemonDir, fetchImpl)
      : await waitForServiceReady(daemonDir, 8_000, fetchImpl)
    const snap = await inspectServiceStatus({ homeDir, daemonDir, platform, fetchImpl })
    if (options.json) {
      writeOut(`${JSON.stringify(snap, null, 2)}\n`)
    } else {
      writeOut(
        `Installed Psionic service at ${unitPath}${ready ? ` (running pid ${ready.health.pid}, gateway :${ready.gatewayPort ?? resolveDefaultServicePort(platform)})` : ""}.\n`
      )
    }
    return 0
  }

  if (sub === "uninstall") {
    if (platform === "darwin") {
      const guiDomain = `gui/${uid}`
      execImpl("launchctl", ["bootout", `${guiDomain}/${MACOS_LAUNCH_AGENT_LABEL}`])
      execImpl("launchctl", ["unload", "-w", unitPath])
    } else if (platform === "linux") {
      execImpl("systemctl", ["--user", "disable", "--now", LINUX_SYSTEMD_UNIT_NAME])
    } else if (platform === "win32") {
      execImpl("schtasks", ["/End", "/TN", WINDOWS_SCHTASK_NAME])
      execImpl("schtasks", ["/Delete", "/TN", WINDOWS_SCHTASK_NAME, "/F"])
    }

    if (fs.existsSync(unitPath)) {
      fs.rmSync(unitPath, { force: true })
    }
    if (platform === "linux") {
      execImpl("systemctl", ["--user", "daemon-reload"])
    }
    await requestGracefulDaemonShutdown(daemonDir, fetchImpl)

    if (options.json) {
      writeOut(`${JSON.stringify({ ok: true, uninstalled: true, unitPath }, null, 2)}\n`)
    } else {
      writeOut(`Uninstalled Psionic service (${unitPath}).\n`)
    }
    return 0
  }

  if (sub === "start") {
    const existing = await probeServiceHealth(daemonDir, fetchImpl)
    if (existing && existing.gatewayPort !== null) {
      const snap = await inspectServiceStatus({ homeDir, daemonDir, platform, fetchImpl })
      if (options.json) {
        writeOut(`${JSON.stringify(snap, null, 2)}\n`)
      } else {
        writeOut(`Psionic service already running (pid ${existing.health.pid}, gateway :${existing.gatewayPort}).\n`)
      }
      return 0
    }
    if (existing && existing.gatewayPort === null) {
      // Upgrade plain loopback daemon to full service with mobile gateway
      await requestGracefulDaemonShutdown(daemonDir, fetchImpl)
    }

    const installed = fs.existsSync(unitPath)
    if (installed && platform === "darwin") {
      const guiDomain = `gui/${uid}`
      execImpl("launchctl", ["bootstrap", guiDomain, unitPath])
      const ks = execImpl("launchctl", ["kickstart", "-k", `${guiDomain}/${MACOS_LAUNCH_AGENT_LABEL}`])
      if (ks.status !== 0 && !options.execImpl) {
        spawnDetachedServiceFallback(programArgs, homeDir, logPath)
      }
    } else if (installed && platform === "linux") {
      const sr = execImpl("systemctl", ["--user", "start", LINUX_SYSTEMD_UNIT_NAME])
      if (sr.status !== 0 && !options.execImpl) {
        spawnDetachedServiceFallback(programArgs, homeDir, logPath)
      }
    } else if (installed && platform === "win32") {
      const wr = execImpl("schtasks", ["/Run", "/TN", WINDOWS_SCHTASK_NAME])
      if (wr.status !== 0 && !options.execImpl) {
        spawnDetachedServiceFallback(programArgs, homeDir, logPath)
      }
    } else if (!options.execImpl) {
      spawnDetachedServiceFallback(programArgs, homeDir, logPath)
    }

    if (!options.execImpl) {
      await waitForServiceReady(daemonDir, 8_000, fetchImpl)
    }
    const snap = await inspectServiceStatus({ homeDir, daemonDir, platform, fetchImpl })
    if (options.json) {
      writeOut(`${JSON.stringify(snap, null, 2)}\n`)
    } else {
      writeOut(
        snap.running
          ? `Started Psionic service (pid ${snap.pid}, gateway :${snap.gatewayPort ?? resolveDefaultServicePort(platform)}).\n`
          : "Requested Psionic service start.\n"
      )
    }
    return snap.running || Boolean(options.execImpl) ? 0 : 1
  }

  if (sub === "stop") {
    const installed = fs.existsSync(unitPath)
    if (installed && platform === "darwin") {
      const guiDomain = `gui/${uid}`
      execImpl("launchctl", ["bootout", `${guiDomain}/${MACOS_LAUNCH_AGENT_LABEL}`])
    } else if (installed && platform === "linux") {
      execImpl("systemctl", ["--user", "stop", LINUX_SYSTEMD_UNIT_NAME])
    } else if (installed && platform === "win32") {
      execImpl("schtasks", ["/End", "/TN", WINDOWS_SCHTASK_NAME])
    }
    const stoppedHttp = await requestGracefulDaemonShutdown(daemonDir, fetchImpl)
    if (options.json) {
      writeOut(`${JSON.stringify({ ok: true, stopped: installed || stoppedHttp }, null, 2)}\n`)
    } else {
      writeOut("Stopped Psionic service.\n")
    }
    return 0
  }

  writeErr(`Unknown service subcommand '${String(sub)}'. Expected install|uninstall|start|stop|status|logs.\n`)
  return 2
}
