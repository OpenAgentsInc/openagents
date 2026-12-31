import fsSync from "node:fs"
import os from "node:os"
import path from "node:path"
import { Data, Effect } from "effect"
import {
  isProjectedNativeRuntimeId,
  type AgentRuntimeRecord,
  type AgentRuntimeStatus,
  type ResolvedRuntimeLaunchSpec,
  type RuntimeHealthCheckResult,
  type RuntimeHostProbeResult,
  type RuntimeProbeCliEntry
} from "@openagentsinc/shared/agent-runtimes.ts"
import { redactProviderSecrets } from "@openagentsinc/shared/provider-security.ts"
import { detectHostPlatformTarget } from "./AcpRegistryService.ts"
import { AgentRuntimeError, type AgentRuntimeStoreApi } from "./AgentRuntimeStore.ts"
import type { DesktopHostHubApi } from "./DesktopHostHub.ts"

const DESKTOP_ACP_RUNTIME_PROBE_CMD = '__oa_acp_runtime__ {"action":"probe"}'
const DEFAULT_HTTP_PROBE_TIMEOUT_MS = 5_000

export interface KnownProbeCliSpec {
  readonly id: string
  readonly command: string
  readonly registryAgentId?: string | undefined
  readonly presetId?: string | undefined
}

export const KNOWN_PROBE_CLIS: ReadonlyArray<KnownProbeCliSpec> = [
  { id: "grok-build", command: "grok", registryAgentId: "grok-build" },
  { id: "hermes", command: "hermes", presetId: "hermes" },
  { id: "openclaw", command: "openclaw", presetId: "openclaw" },
  { id: "muse-code", command: "muse", registryAgentId: "muse-code" },
  { id: "devin", command: "devin", registryAgentId: "devin" },
  { id: "claude-acp", command: "claude", registryAgentId: "claude-acp" },
  { id: "codex-acp", command: "codex", registryAgentId: "codex-acp" },
  { id: "gemini", command: "gemini", registryAgentId: "gemini" },
  { id: "antigravity", command: "agy", presetId: "antigravity" },
  { id: "maple", command: "maple-agent", presetId: "maple" },
  { id: "opencode", command: "opencode", registryAgentId: "opencode" },
  { id: "goose", command: "goose", registryAgentId: "goose" },
  { id: "kiro", command: "kiro", registryAgentId: "kiro" },
  { id: "cursor", command: "cursor", registryAgentId: "cursor" },
  { id: "npx", command: "npx" },
  { id: "uvx", command: "uvx" }
]

export interface PathProbeOptions {
  readonly pathEnv?: string | undefined
  readonly homeDir?: string | undefined
  readonly existsSync?: ((p: string) => boolean) | undefined
  readonly statSync?: ((p: string) => { isFile: () => boolean }) | undefined
  readonly accessSync?: ((p: string, mode?: number) => void) | undefined
}

const SAFE_CLI_NAME_RE = /^[a-zA-Z0-9._-]{1,64}$/

export const findExecutableOnPath = (
  command: string,
  opts?: PathProbeOptions
): string | null => {
  const clean = command.trim()
  if (clean.length === 0 || /[\0\r\n]/.test(clean)) return null
  const existsFn = opts?.existsSync ?? fsSync.existsSync
  const statFn = opts?.statSync ?? fsSync.statSync
  const accessFn = opts?.accessSync ?? fsSync.accessSync

  const checkFile = (candidate: string): string | null => {
    try {
      if (!existsFn(candidate)) return null
      const st = statFn(candidate)
      if (!st.isFile()) return null
      if (process.platform !== "win32") {
        accessFn(candidate, fsSync.constants.X_OK)
      }
      return candidate
    } catch {
      return null
    }
  }

  if (path.isAbsolute(clean) || clean.includes("/") || clean.includes("\\")) {
    return checkFile(clean)
  }

  const rawPath = opts?.pathEnv !== undefined ? opts.pathEnv : (process.env["PATH"] ?? "")
  const homeDir = opts?.homeDir !== undefined ? opts.homeDir : os.homedir()
  const dirs = rawPath.split(path.delimiter).filter((d) => d.length > 0)
  const managedAgyCandidates: Array<string> = []
  if (homeDir && (clean === "agy" || clean === "antigravity")) {
    const activeJsonPath = path.join(homeDir, ".openagents", "runtimes", "antigravity", "active.json")
    try {
      if (existsFn(activeJsonPath)) {
        const parsed = JSON.parse(fsSync.readFileSync(activeJsonPath, "utf8")) as {
          readonly binaryPath?: unknown
        }
        if (typeof parsed.binaryPath === "string" && parsed.binaryPath.trim().length > 0) {
          managedAgyCandidates.push(parsed.binaryPath.trim())
        }
      }
    } catch {
      // ignore malformed active.json in path probe
    }
    managedAgyCandidates.push(path.join(homeDir, ".gemini", "bin", clean))
  }
  const mapleAppCandidates: Array<string> = []
  if (clean === "maple-agent") {
    const explicitBin =
      opts?.pathEnv === undefined ? process.env["MAPLE_AGENT_BIN"]?.trim() ?? "" : ""
    if (explicitBin) mapleAppCandidates.push(explicitBin)
    mapleAppCandidates.push(
      "/Applications/Maple Work.app/Contents/MacOS/maple-agent",
      ...(homeDir
        ? [path.join(homeDir, "Applications", "Maple Work.app", "Contents", "MacOS", "maple-agent")]
        : []),
      "/Applications/Maple Work Dev.app/Contents/MacOS/maple-agent",
      "/Applications/Maple Agent.app/Contents/MacOS/maple-agent",
      ...(homeDir ? [path.join(homeDir, ".local", "maple-agent.app", "AppRun")] : [])
    )
  }
  const candidates = [
    ...managedAgyCandidates,
    ...dirs.map((d) => path.join(d, clean)),
    ...(homeDir ? [path.join(homeDir, ".local", "bin", clean)] : []),
    `/opt/homebrew/bin/${clean}`,
    `/usr/local/bin/${clean}`,
    ...mapleAppCandidates
  ]
  for (const candidate of candidates) {
    const found = checkFile(candidate)
    if (found !== null) return found
  }
  return null
}

const buildRequestedCliList = (
  extraCommands?: ReadonlyArray<string> | undefined
): ReadonlyArray<KnownProbeCliSpec> => {
  const specs: Array<KnownProbeCliSpec> = [...KNOWN_PROBE_CLIS]
  const seen = new Set(specs.map((s) => s.command.toLowerCase()))
  for (const raw of extraCommands ?? []) {
    const clean = raw.trim()
    if (!SAFE_CLI_NAME_RE.test(clean)) continue
    const lower = clean.toLowerCase()
    if (seen.has(lower)) continue
    seen.add(lower)
    specs.push({ id: lower, command: clean })
  }
  return specs
}

export class RuntimeHealthProbeError extends Data.TaggedError("RuntimeHealthProbeError")<{
  readonly message: string
}> {
  constructor(message: string) {
    super({ message })
  }
}

export type HostProbeHook = (input: {
  readonly accountId: string
  readonly hostScope: "cloud" | "desktop"
  readonly desktopHostId?: string | undefined
  readonly commands?: ReadonlyArray<string> | undefined
}) => Effect.Effect<RuntimeHostProbeResult, RuntimeHealthProbeError | string>

export const probeHostForRuntimes = (input: {
  readonly accountId: string
  readonly hostScope: "cloud" | "desktop"
  readonly desktopHostId?: string | undefined
  readonly commands?: ReadonlyArray<string> | undefined
  readonly desktopHub?: DesktopHostHubApi | undefined
  readonly pathProbeOpts?: PathProbeOptions | undefined
  readonly probeHostHook?: HostProbeHook | undefined
}): Effect.Effect<RuntimeHostProbeResult, RuntimeHealthProbeError> =>
  Effect.gen(function*() {
    if (input.probeHostHook) {
      return yield* input.probeHostHook({
        accountId: input.accountId,
        hostScope: input.hostScope,
        ...(input.desktopHostId !== undefined ? { desktopHostId: input.desktopHostId } : {}),
        ...(input.commands !== undefined ? { commands: input.commands } : {})
      }).pipe(
        Effect.mapError((err) =>
          err instanceof RuntimeHealthProbeError ? err : new RuntimeHealthProbeError(err)
        )
      )
    }

    const specs = buildRequestedCliList(input.commands)

    if (input.hostScope === "desktop") {
      if (!input.desktopHub) {
        return {
          hostScope: "desktop",
          hostId: input.desktopHostId ?? null,
          hostLabel: null,
          platform: "unknown",
          online: false,
          installedCount: 0,
          clis: specs.map((spec) => ({
            id: spec.id,
            command: spec.command,
            installed: false,
            resolvedPath: null,
            source: "desktop_bridge",
            ...(spec.registryAgentId ? { registryAgentId: spec.registryAgentId } : {}),
            ...(spec.presetId ? { presetId: spec.presetId } : {})
          })),
          notes: [
            "Desktop host bridge is not configured on this control plane. Pair a workstation or target cloud placement."
          ]
        }
      }

      const listed = yield* input.desktopHub
        .listHosts(input.accountId)
        .pipe(Effect.orElseSucceed(() => ({ hosts: [], audit: [] })))
      const selector = input.desktopHostId?.trim().toLowerCase() ?? ""
      const matched =
        selector.length > 0
          ? listed.hosts.find(
              (h) =>
                h.id.toLowerCase() === selector ||
                h.label.toLowerCase() === selector ||
                h.hostname.toLowerCase() === selector ||
                h.label.toLowerCase().includes(selector)
            )
          : listed.hosts.find((h) => h.online) ?? listed.hosts[0]

      if (!matched) {
        return {
          hostScope: "desktop",
          hostId: input.desktopHostId ?? null,
          hostLabel: null,
          platform: "unknown",
          online: false,
          installedCount: 0,
          clis: specs.map((spec) => ({
            id: spec.id,
            command: spec.command,
            installed: false,
            resolvedPath: null,
            source: "desktop_bridge",
            ...(spec.registryAgentId ? { registryAgentId: spec.registryAgentId } : {}),
            ...(spec.presetId ? { presetId: spec.presetId } : {})
          })),
          notes: [
            selector.length > 0
              ? `No paired desktop host matched "${input.desktopHostId}".`
              : "No paired desktop host found for this account."
          ]
        }
      }

      const notes: Array<string> = []
      const hostPlatform = `${matched.platform}-${matched.arch}`
      const discoveredByCmd = new Map<
        string,
        { readonly resolvedPath: string | null; readonly source: "desktop_bridge" | "capability_tag" }
      >()

      // Inspect advertised capability tags (`tool:<name>` and `cli:<provider>:...`)
      for (const cap of matched.capabilities) {
        if (cap.startsWith("tool:")) {
          const toolName = cap.slice(5).trim().toLowerCase()
          if (toolName.length > 0) {
            discoveredByCmd.set(toolName, { resolvedPath: null, source: "capability_tag" })
          }
        } else if (cap.startsWith("cli:")) {
          const parts = cap.split(":")
          const cliId = (parts[1] ?? "").trim().toLowerCase()
          if (cliId.length > 0) {
            discoveredByCmd.set(cliId, { resolvedPath: null, source: "capability_tag" })
          }
        }
      }

      if (!matched.online) {
        notes.push(`Desktop host "${matched.label || matched.hostname}" is currently offline.`)
      } else if (matched.activeGrants.length > 0) {
        const probeExec = yield* input.desktopHub
          .execCommand(input.accountId, {
            hostId: matched.id,
            command: DESKTOP_ACP_RUNTIME_PROBE_CMD,
            timeoutMs: 8_000
          })
          .pipe(Effect.result)

        if (probeExec._tag === "Success" && probeExec.success.status === "completed") {
          try {
            const parsed = JSON.parse(probeExec.success.stdout.trim()) as {
              readonly ok?: boolean
              readonly runtimes?: ReadonlyArray<{
                readonly id?: string
                readonly command?: string
                readonly resolvedPath?: string
                readonly installed?: boolean
              }>
            }
            if (parsed.ok === true && Array.isArray(parsed.runtimes)) {
              for (const rt of parsed.runtimes) {
                if (rt.installed === false) continue
                const cmdKey = (rt.command ?? rt.id ?? "").trim().toLowerCase()
                if (cmdKey.length > 0) {
                  discoveredByCmd.set(cmdKey, {
                    resolvedPath: typeof rt.resolvedPath === "string" ? rt.resolvedPath : null,
                    source: "desktop_bridge"
                  })
                }
              }
            }
          } catch {
            notes.push("Desktop host probe returned non-JSON output; using advertised host capabilities.")
          }
        } else {
          notes.push("Live desktop CLI probe unavailable; reporting advertised host capability tags.")
        }
      } else {
        notes.push(
          `Desktop host "${matched.label || matched.hostname}" has no active grant; reporting advertised capability tags.`
        )
      }

      const clis: Array<RuntimeProbeCliEntry> = specs.map((spec) => {
        const hit =
          discoveredByCmd.get(spec.command.toLowerCase()) ??
          discoveredByCmd.get(spec.id.toLowerCase())
        return {
          id: spec.id,
          command: spec.command,
          installed: hit !== undefined,
          resolvedPath: hit?.resolvedPath ?? null,
          source: hit?.source ?? "desktop_bridge",
          ...(spec.registryAgentId ? { registryAgentId: spec.registryAgentId } : {}),
          ...(spec.presetId ? { presetId: spec.presetId } : {})
        }
      })

      return {
        hostScope: "desktop",
        hostId: matched.id,
        hostLabel: matched.label || matched.hostname,
        platform: hostPlatform,
        online: matched.online,
        installedCount: clis.filter((c) => c.installed).length,
        clis,
        notes
      }
    }

    // Cloud / local runtime host PATH scan
    const clis: Array<RuntimeProbeCliEntry> = specs.map((spec) => {
      const resolvedPath = findExecutableOnPath(spec.command, input.pathProbeOpts)
      return {
        id: spec.id,
        command: spec.command,
        installed: resolvedPath !== null,
        resolvedPath,
        source: "path",
        ...(spec.registryAgentId ? { registryAgentId: spec.registryAgentId } : {}),
        ...(spec.presetId ? { presetId: spec.presetId } : {})
      }
    })

    return {
      hostScope: "cloud",
      hostId: null,
      hostLabel: "Cloud Sandbox",
      platform: detectHostPlatformTarget(),
      online: true,
      installedCount: clis.filter((c) => c.installed).length,
      clis,
      notes: []
    }
  })

export type RuntimeHealthProbeHook = (input: {
  readonly runtime: AgentRuntimeRecord
  readonly launchSpec: ResolvedRuntimeLaunchSpec | null
}) => Effect.Effect<{
  readonly ok: boolean
  readonly status: AgentRuntimeStatus
  readonly detail: string
  readonly diagnostics?: ReadonlyArray<string> | undefined
  readonly recommendedAction?: string | undefined
}>

const probeHttpEndpointReachability = async (
  rawEndpoint: string,
  fetchFn: typeof fetch,
  timeoutMs = DEFAULT_HTTP_PROBE_TIMEOUT_MS
): Promise<{
  readonly ok: boolean
  readonly status: AgentRuntimeStatus
  readonly detail: string
  readonly diagnostics: ReadonlyArray<string>
  readonly recommendedAction?: string | undefined
}> => {
  let probeUrl = rawEndpoint.trim()
  try {
    const parsed = new URL(probeUrl)
    if (parsed.protocol === "wss:") {
      parsed.protocol = "https:"
      probeUrl = parsed.toString()
    } else if (parsed.protocol === "ws:") {
      parsed.protocol = "http:"
      probeUrl = parsed.toString()
    }
  } catch {
    return {
      ok: false,
      status: "degraded",
      detail: "Endpoint URL is invalid.",
      diagnostics: ["Configure a valid https:// or wss:// runtime endpoint URL."],
      recommendedAction: "Update the runtime endpoint URL and run health check again."
    }
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetchFn(probeUrl, {
      method: "HEAD",
      signal: controller.signal
    })
    if (res.status === 401 || res.status === 403) {
      return {
        ok: false,
        status: "auth_required",
        detail: `Endpoint responded HTTP ${res.status} (authentication required).`,
        diagnostics: [`Remote endpoint ${probeUrl} rejected unauthenticated probe with HTTP ${res.status}.`],
        recommendedAction: "Call runtimes_authenticate to supply credentials via SecretRequestCard or 1Password."
      }
    }
    if (res.status >= 500) {
      return {
        ok: false,
        status: "degraded",
        detail: `Remote endpoint returned HTTP ${res.status}.`,
        diagnostics: [`Endpoint ${probeUrl} returned server error HTTP ${res.status}.`],
        recommendedAction: "Verify the remote runtime service health and retry."
      }
    }
    return {
      ok: true,
      status: "connected",
      detail: `Endpoint reachable (HTTP ${res.status}).`,
      diagnostics: [`Verified network reachability to ${probeUrl} (HTTP ${res.status}).`]
    }
  } catch (err) {
    const msg = redactProviderSecrets(err instanceof Error ? err.message : String(err))
    return {
      ok: false,
      status: "offline",
      detail: `Unable to reach remote endpoint: ${msg}`,
      diagnostics: [`Probe to ${probeUrl} failed: ${msg}`],
      recommendedAction: "Verify the remote gateway is running, reachable, and using valid TLS."
    }
  } finally {
    clearTimeout(timer)
  }
}

export const runRuntimeHealthCheck = (input: {
  readonly accountId: string
  readonly runtimeId: string
  readonly runtimeStore: AgentRuntimeStoreApi
  readonly desktopHub?: DesktopHostHubApi | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly pathProbeOpts?: PathProbeOptions | undefined
  readonly healthProbeHook?: RuntimeHealthProbeHook | undefined
  readonly persistStatus?: boolean | undefined
}): Effect.Effect<
  {
    readonly result: RuntimeHealthCheckResult
    readonly runtime: AgentRuntimeRecord
  },
  AgentRuntimeError
> =>
  Effect.gen(function*() {
    const startedAt = Date.now()
    const cleanId = input.runtimeId.trim()
    if (cleanId.length === 0) {
      return yield* Effect.fail(new AgentRuntimeError("runtimeId is required.", 400, "invalid_input"))
    }
    const runtime = yield* input.runtimeStore.getRuntime(input.accountId, cleanId)
    if (!runtime) {
      return yield* Effect.fail(
        new AgentRuntimeError(`Agent runtime "${cleanId}" not found.`, 404, "not_found")
      )
    }

    const launchSpecRes = yield* input.runtimeStore
      .resolveLaunchSpec(input.accountId, cleanId)
      .pipe(Effect.result)
    const launchSpec = launchSpecRes._tag === "Success" ? launchSpecRes.success : null
    const launchErr = launchSpecRes._tag === "Failure" ? launchSpecRes.failure.message : null

    let ok = false
    let nextStatus: AgentRuntimeStatus = runtime.status
    let detail = ""
    let diagnostics: Array<string> = []
    let recommendedAction: string | undefined

    if (input.healthProbeHook) {
      const custom = yield* input.healthProbeHook({ runtime, launchSpec })
      ok = custom.ok
      nextStatus = custom.status
      detail = redactProviderSecrets(custom.detail)
      diagnostics = (custom.diagnostics ?? []).map((d) => redactProviderSecrets(d))
      recommendedAction = custom.recommendedAction
    } else if (launchErr !== null) {
      ok = false
      nextStatus = "degraded"
      detail = `Launch resolution failed: ${redactProviderSecrets(launchErr)}`
      diagnostics = [detail]
      recommendedAction = "Re-check the runtime configuration or reinstall from the ACP Registry."
    } else if (runtime.kind === "native") {
      ok = runtime.status === "connected"
      nextStatus = runtime.status
      detail =
        runtime.status === "connected"
          ? "Native provider account is connected."
          : runtime.lastError || `Native provider status is ${runtime.status}.`
      diagnostics = [detail]
      if (!ok) {
        recommendedAction = "Re-authenticate this provider under Connected Accounts."
      }
    } else if (
      runtime.kind === "acp_remote" ||
      runtime.kind === "remote_api" ||
      runtime.kind === "remote_ws" ||
      runtime.kind === "openai_compat" ||
      runtime.kind === "a2a"
    ) {
      const endpoint = launchSpec?.endpointUrl ?? ""
      if (!endpoint) {
        ok = false
        nextStatus = "degraded"
        detail = "Remote runtime is missing an endpoint URL."
        diagnostics = [detail]
        recommendedAction = "Update the runtime endpoint URL."
      } else {
        const httpRes = yield* Effect.promise(() =>
          probeHttpEndpointReachability(endpoint, input.fetchImpl ?? globalThis.fetch)
        )
        ok = httpRes.ok
        nextStatus = httpRes.status
        detail = httpRes.detail
        diagnostics = [...httpRes.diagnostics]
        recommendedAction = httpRes.recommendedAction
      }
    } else {
      // `acp_registry` or `acp_local`
      const cmd = launchSpec?.command ?? ""
      if (runtime.hostScope === "desktop" && input.desktopHub) {
        const listed = yield* input.desktopHub
          .listHosts(input.accountId)
          .pipe(Effect.orElseSucceed(() => ({ hosts: [], audit: [] })))
        const matchedHost = runtime.desktopHostId
          ? listed.hosts.find((h) => h.id === runtime.desktopHostId)
          : listed.hosts.find((h) => h.online) ?? listed.hosts[0]
        if (matchedHost && !matchedHost.online) {
          ok = false
          nextStatus = "offline"
          detail = `Paired desktop host "${matchedHost.label || matchedHost.hostname}" is offline.`
          diagnostics = [detail]
          recommendedAction = "Bring the paired workstation online and retry health check."
        } else {
          const foundCmd = cmd ? findExecutableOnPath(cmd, input.pathProbeOpts) : null
          if (runtime.status === "auth_required") {
            ok = false
            nextStatus = "auth_required"
            detail = "Runtime requires authentication before launching turns."
            diagnostics = [
              `Resolved launch command: ${cmd} ${(launchSpec?.args ?? []).join(" ")}`.trim()
            ]
            recommendedAction =
              "Use runtimes_authenticate to collect credentials safely via SecretRequestCard, OAuth URL, or Terminal Auth."
          } else {
            ok = true
            nextStatus = "connected"
            detail = matchedHost
              ? `Desktop host "${matchedHost.label || matchedHost.hostname}" is online (${cmd || runtime.kind}).`
              : foundCmd
                ? `Executable "${cmd}" resolved at ${foundCmd}.`
                : `Launch specification resolved (${cmd || runtime.kind}).`
            diagnostics = [detail]
          }
        }
      } else {
        const isRelativeBinary = cmd.startsWith("./") || cmd.startsWith("../")
        const foundCmd = !isRelativeBinary && cmd ? findExecutableOnPath(cmd, input.pathProbeOpts) : null
        if (runtime.status === "auth_required") {
          ok = false
          nextStatus = "auth_required"
          detail = "Runtime requires authentication before starting turns."
          diagnostics = [
            `Launch command: ${cmd} ${(launchSpec?.args ?? []).join(" ")}`.trim(),
            ...(launchSpec && launchSpec.redactedSecretKeys.length > 0
              ? [`Required secret keys: ${launchSpec.redactedSecretKeys.join(", ")}`]
              : [])
          ]
          recommendedAction =
            "Call runtimes_authenticate to request credentials via SecretRequestCard, OAuth URL, or Terminal Auth."
        } else if (launchSpec?.requiresInstall && isRelativeBinary) {
          ok = true
          nextStatus = "connected"
          detail = `ACP Registry distribution ready (${launchSpec.distributionKind ?? "binary"} · ${launchSpec.platform ?? "auto"}).`
          diagnostics = [
            `Command: ${cmd} ${(launchSpec.args ?? []).join(" ")}`.trim(),
            ...(launchSpec.sha256 ? [`SHA-256 verified manifest: ${launchSpec.sha256.slice(0, 16)}…`] : [])
          ]
        } else if (foundCmd !== null) {
          ok = true
          nextStatus = "connected"
          detail = `Executable "${cmd}" is available at ${foundCmd}.`
          diagnostics = [detail]
        } else if (cmd === "npx" || cmd === "uvx") {
          ok = false
          nextStatus = "degraded"
          detail = `Package runner "${cmd}" was not found on PATH.`
          diagnostics = [`Unable to locate "${cmd}" executable on PATH.`]
          recommendedAction = `Install ${cmd} on the target host or select a prebuilt binary distribution.`
        } else {
          ok = false
          nextStatus = "degraded"
          detail = `Command "${cmd || runtime.displayName}" was not found on PATH.`
          diagnostics = [`Executable "${cmd}" was not found on PATH for hostScope=${runtime.hostScope}.`]
          recommendedAction =
            runtime.kind === "acp_registry"
              ? "Run runtimes_install (with confirmation) to install the verified ACP Registry archive."
              : `Install "${cmd}" on the target host or update the runtime command.`
        }
      }
    }

    const checkedAtMs = Date.now()
    const latencyMs = Math.max(0, checkedAtMs - startedAt)

    let updatedRuntime = runtime
    if (input.persistStatus !== false && !isProjectedNativeRuntimeId(runtime.runtimeId)) {
      updatedRuntime = yield* input.runtimeStore
        .setRuntimeStatus(input.accountId, runtime.runtimeId, {
          status: nextStatus,
          ...(ok ? { clearLastError: true } : { lastError: detail }),
          lastCheckedAtMs: checkedAtMs
        })
        .pipe(Effect.orElseSucceed(() => runtime))
    }

    const result: RuntimeHealthCheckResult = {
      runtimeId: runtime.runtimeId,
      displayName: runtime.displayName,
      ok,
      status: nextStatus,
      latencyMs,
      checkedAtMs,
      transportKind: runtime.transportConfig.kind,
      hostScope: runtime.hostScope,
      detail,
      diagnostics,
      ...(recommendedAction !== undefined ? { recommendedAction } : {})
    }

    return { result, runtime: updatedRuntime }
  })
