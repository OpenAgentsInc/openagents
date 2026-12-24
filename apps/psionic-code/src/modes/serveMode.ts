/**
 * `psi --serve` Unified Loopback Daemon Mode (`#14967`).
 *
 * Starts `PsionicDaemonServer` bound strictly to `127.0.0.1` (`0o600` `service.json`),
 * serving:
 * - `PsionicApi` REST + Dual-Tier SSE (`/api/*` & `/session*`, `/event`, `/health`)
 * - Streamable HTTP MCP (`POST /mcp` & `GET /mcp`)
 * - Session-gated Darklit v2 Web UI (`GET /`, `POST /auth/session`, `DELETE /auth/session`)
 *   unless disabled via `--no-web`
 *
 * Lazy-imported by `src/cli.ts` (`0` cold-start overhead, `0` Turn-0 prompt tokens,
 * `0` interior `Effect.run*` calls, `0` TUI renderable imports).
 */
import type { StdinLikeStream } from "@openagentsinc/agent/server/index.ts"
import type { AgentPermissionMode } from "../chat/permissions.ts"
import type { ReasoningEffortProfile } from "../chat/preferences.ts"
import { resolveKnownCloudModel, type ExecutionMode } from "../chat/provider.ts"
import { PsionicDaemonServer, resolveDefaultDaemonDir } from "../server/server.ts"

export interface RunServeModeOptions {
  readonly cwd?: string | undefined
  readonly homeDir?: string | undefined
  readonly daemonDir?: string | undefined
  readonly port?: number | undefined
  readonly noWeb?: boolean | undefined
  readonly allowHosts?: ReadonlyArray<string> | undefined
  readonly standalone?: boolean | undefined
  readonly json?: boolean | undefined
  readonly mode?: ExecutionMode | undefined
  readonly model?: string | undefined
  readonly baseUrl?: string | undefined
  readonly executionStrategy?: "kv-append" | "zeratul-crafted" | undefined
  readonly systemPrompt?: string | undefined
  readonly permissionMode?: AgentPermissionMode | undefined
  readonly reasoningEffort?: ReasoningEffortProfile | undefined
  readonly stdin?: StdinLikeStream | undefined
  readonly writeStdout?: ((chunk: string) => void) | undefined
  readonly writeStderr?: ((chunk: string) => void) | undefined
  readonly installSignalHandlers?: boolean | undefined
  readonly stopSignal?: AbortSignal | undefined
}

function validateAllowHostToken(raw: string): string | undefined {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return "Empty --allow-host value"
  if (trimmed.includes("*")) return `Wildcard --allow-host '${trimmed}' is forbidden`
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) {
    return `--allow-host expects a host or host:port (not a URL): '${trimmed}'`
  }
  if (/[\s@/?#\\]/.test(trimmed)) {
    return `Invalid characters in --allow-host '${trimmed}'`
  }
  return undefined
}

export async function runServeMode(options: RunServeModeOptions = {}): Promise<number> {
  const writeOut = options.writeStdout ?? ((chunk: string) => process.stdout.write(chunk))
  const writeErr = options.writeStderr ?? ((chunk: string) => process.stderr.write(chunk))
  const allowHosts = (options.allowHosts ?? [])
    .map((h) => h.trim())
    .filter((h) => h.length > 0)

  for (const hostEntry of allowHosts) {
    const err = validateAllowHostToken(hostEntry)
    if (err) {
      writeErr(`${err}\n`)
      return 2
    }
  }

  const webEnabled = options.noWeb !== true
  const daemonDir = options.daemonDir ?? resolveDefaultDaemonDir(options.homeDir)
  const effectiveCwd = options.cwd ?? process.cwd()

  const isExplicitCloudModel =
    options.mode === "cloud" ||
    (options.model !== undefined && resolveKnownCloudModel(options.model) !== undefined)

  const server = new PsionicDaemonServer({
    daemonDir,
    port: options.port ?? 0,
    defaultCwd: effectiveCwd,
    homeDir: options.homeDir,
    mode: options.mode,
    model: options.model,
    baseUrl: options.baseUrl,
    executionStrategy: options.executionStrategy,
    permissionMode: options.permissionMode,
    reasoningEffort: options.reasoningEffort,
    stdinLease: options.standalone === true,
    stdin: options.stdin,
    webServe: {
      enabled: webEnabled,
      ...(allowHosts.length > 0 ? { allowHosts } : {})
    },
    ...((options.model || options.baseUrl) && !isExplicitCloudModel
      ? {
          defaultEndpoint: {
            provider: "psionic-pq4a",
            protocol: "openai",
            baseUrl: options.baseUrl ?? "http://127.0.0.1:8093/v1",
            model: options.model ?? "local/pq4a",
            ...(options.executionStrategy !== undefined
              ? { executionStrategy: options.executionStrategy }
              : {})
          }
        }
      : {}),
    defaultSessionOptions: {
      headless: false,
      ...(options.permissionMode ? { permissionMode: options.permissionMode } : {}),
      ...(options.reasoningEffort ? { reasoningEffort: options.reasoningEffort } : {}),
      ...(options.systemPrompt ? { customSystemPrompt: options.systemPrompt } : {})
    }
  })

  let state: Awaited<ReturnType<PsionicDaemonServer["start"]>>
  try {
    state = await server.start()
  } catch (err) {
    writeErr(`Failed to start loopback daemon: ${err instanceof Error ? err.message : String(err)}\n`)
    return 1
  }

  const mcpUrl = `${state.url}/mcp`
  const restApiUrl = `${state.url}/api`
  const stateFile = server.statePath

  if (options.json) {
    writeOut(
      `${JSON.stringify({
        started: true,
        mode: "serve",
        url: state.url,
        webUrl: webEnabled ? `${state.url}/` : null,
        mcpUrl,
        restApiUrl,
        webEnabled,
        allowHosts,
        pid: state.pid,
        stateFile,
        authBootstrap: `Read token from 0600 ${stateFile} for Web UI Log in or Authorization: Bearer <token>`
      })}\n`
    )
  } else {
    const webLine = webEnabled
      ? `${state.url}/ (Log in with bootstrap token${allowHosts.length > 0 ? `; allow-host: ${allowHosts.join(", ")}` : ""})`
      : "disabled (--no-web, strict bearer-only mode)"
    writeOut(
      [
        `Psionic unified loopback daemon listening on ${state.url} (pid ${state.pid})`,
        `  Web UI:    ${webLine}`,
        `  MCP HTTP:  ${mcpUrl}`,
        `  REST API:  ${restApiUrl}/health`,
        `  Bootstrap: Read "token" from 0600 ${stateFile} for Web UI Log in or Authorization: Bearer <token>`
      ].join("\n") + "\n"
    )
  }

  let cleanupSignals: (() => void) | undefined
  try {
    if (options.stopSignal?.aborted) {
      return 0
    }
    const waiters: Array<Promise<void>> = [server.waitForShutdown()]

    if (options.installSignalHandlers !== false) {
      waiters.push(
        new Promise<void>((resolve) => {
          const onSig = (): void => resolve()
          process.once("SIGINT", onSig)
          process.once("SIGTERM", onSig)
          cleanupSignals = (): void => {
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
          const prevCleanup = cleanupSignals
          cleanupSignals = (): void => {
            prevCleanup?.()
            sig.removeEventListener("abort", onAbort)
          }
        })
      )
    }

    await Promise.race(waiters)
  } finally {
    cleanupSignals?.()
    await server.stop()
  }

  return 0
}
