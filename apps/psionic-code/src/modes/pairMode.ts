/**
 * `psi pair` — Mode-1 Direct / LAN / Tailscale / Tunnel Mobile Pairing CLI (`Wave D1`).
 *
 * Starts (or attaches to) `PsionicDaemonServer` + `PairedNetworkGateway` on port `49375`
 * (`28895` Win32), mints a preview-safe single-use pairing code via `POST /api/pair`,
 * prints a scannable Unicode QR code + `psioniccode://pair?...` deep link + browser link,
 * and supports `--revoke <deviceId>`, `--devices`, `--keep-awake`, and `--once`.
 *
 * Zero interior `Effect.run*` calls and zero cloud URL literals (`verify:purity` clean).
 */
import path from "node:path"
import { spawn, type ChildProcess } from "node:child_process"
import {
  DEFAULT_SERVICE_PORT_POSIX,
  provisionOrReuseRemoteTunnel,
  resolveDefaultServicePort,
  startManagedRemoteTunnel,
  startPairedNetworkGateway,
  type ManagedRemoteTunnelHandle,
  type MintedPairingOffer,
  type PairedDeviceRecord,
  type RemoteTunnelEndpointConfig,
  type StartedPairedGateway
} from "@openagentsinc/agent/server/index.ts"
import { QR_MAX_BYTE_LENGTH, renderQrUnicodeHalfBlocks } from "@openagentsinc/shared/qr-unicode.ts"
import type { AgentPermissionMode } from "../chat/permissions.ts"
import type { ReasoningEffortProfile } from "../chat/preferences.ts"
import type { ExecutionMode } from "../chat/provider.ts"
import {
  PsionicDaemonServer,
  readDaemonStateFile,
  resolveDefaultDaemonDir
} from "../server/server.ts"
import { readServiceGatewayStateSync } from "./serviceMode.ts"

export interface RunPairModeOptions {
  readonly cwd?: string | undefined
  readonly homeDir?: string | undefined
  readonly daemonDir?: string | undefined
  readonly port?: number | undefined
  readonly mode?: ExecutionMode | undefined
  readonly model?: string | undefined
  readonly baseUrl?: string | undefined
  readonly executionStrategy?: "kv-append" | "zeratul-crafted" | undefined
  readonly permissionMode?: AgentPermissionMode | undefined
  readonly reasoningEffort?: ReasoningEffortProfile | undefined
  readonly extraUrls?: ReadonlyArray<string> | undefined
  readonly hostName?: string | undefined
  readonly remote?: boolean | undefined
  readonly tunnelEndpoint?: RemoteTunnelEndpointConfig | undefined
  readonly mdnsBindPort?: number | undefined
  readonly mdnsMulticastIpv4?: string | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly revokeDeviceId?: string | undefined
  readonly listDevices?: boolean | undefined
  readonly keepAwake?: boolean | undefined
  readonly once?: boolean | undefined
  readonly json?: boolean | undefined
  readonly writeStdout?: ((chunk: string) => void) | undefined
  readonly writeStderr?: ((chunk: string) => void) | undefined
  readonly stopSignal?: AbortSignal | undefined
}

export async function runPairMode(options: RunPairModeOptions = {}): Promise<number> {
  const writeOut = options.writeStdout ?? ((c: string) => process.stdout.write(c))
  const writeErr = options.writeStderr ?? ((c: string) => process.stderr.write(c))
  const daemonDir = options.daemonDir ?? resolveDefaultDaemonDir(options.homeDir)
  const cwd = options.cwd ?? process.cwd()

  let ownedServer: PsionicDaemonServer | undefined
  let gateway: StartedPairedGateway | undefined
  let managedTunnel: ManagedRemoteTunnelHandle | undefined
  let keepAwakeProc: ChildProcess | undefined

  const cleanup = async (): Promise<void> => {
    if (keepAwakeProc && !keepAwakeProc.killed) {
      keepAwakeProc.kill("SIGTERM")
    }
    if (managedTunnel) {
      await managedTunnel.close().catch(() => undefined)
      managedTunnel = undefined
    }
    if (gateway) {
      await gateway.close().catch(() => undefined)
      gateway = undefined
    }
    if (ownedServer) {
      await ownedServer.stop().catch(() => undefined)
      ownedServer = undefined
    }
  }

  try {
    let activeState = readDaemonStateFile(daemonDir)
    let hadHealthyExternalDaemon = false
    if (activeState) {
      try {
        const probe = await fetch(`${activeState.url}/api/health`, {
          headers: { authorization: `Bearer ${activeState.token}` },
          signal: AbortSignal.timeout(2_000)
        })
        if (!probe.ok) {
          activeState = undefined
        } else {
          const healthBody = (await probe.json().catch(() => ({}))) as {
            readonly shuttingDown?: boolean
            readonly status?: string
          }
          if (healthBody.shuttingDown === true || healthBody.status === "shutting_down") {
            activeState = undefined
          } else {
            hadHealthyExternalDaemon = true
          }
        }
      } catch {
        activeState = undefined
      }
    }

    let resolvedTunnelEndpoint: RemoteTunnelEndpointConfig | undefined
    let provisionedTunnelHost: string | undefined
    let provisionedTunnelUrl: string | undefined

    if (options.remote === true) {
      resolvedTunnelEndpoint = options.tunnelEndpoint
      if (
        !resolvedTunnelEndpoint &&
        typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" &&
        __PSIONIC_FEATURE_CLOUD__
      ) {
        const { cloudCapabilities } = await import("#capabilities/cloud")
        resolvedTunnelEndpoint = cloudCapabilities.resolveRemoteTunnelEndpoint(process.env)
      }
      if (!resolvedTunnelEndpoint) {
        writeErr("Remote blind TLS tunnel is not available in local-only mode.\n")
        return 2
      }
      const provisioned = await provisionOrReuseRemoteTunnel({
        stateDir: daemonDir,
        endpoint: resolvedTunnelEndpoint,
        fetchImpl: options.fetchImpl
      })
      provisionedTunnelHost = provisioned.record.routeHostname
      provisionedTunnelUrl = provisioned.record.publicUrl
    }

    const desiredPort = options.port ?? resolveDefaultServicePort()
    const startFreshOwnedServer = async (
      targetDir: string,
      opts?: { readonly writeServiceFile?: boolean | undefined }
    ) => {
      ownedServer = new PsionicDaemonServer({
        daemonDir: targetDir,
        port: 0,
        defaultCwd: cwd,
        homeDir: options.homeDir,
        mode: options.mode,
        model: options.model,
        baseUrl: options.baseUrl,
        executionStrategy: options.executionStrategy,
        permissionMode: options.permissionMode,
        reasoningEffort: options.reasoningEffort,
        writeServiceFile: opts?.writeServiceFile,
        webServe: {
          enabled: true,
          ...(provisionedTunnelHost ? { allowHosts: [provisionedTunnelHost] } : {})
        }
      })
      return await ownedServer.start()
    }

    const hasExplicitInferenceOverrides =
      options.mode !== undefined ||
      options.model !== undefined ||
      options.baseUrl !== undefined ||
      options.executionStrategy !== undefined
    const preferDedicatedOwnedServer =
      (options.port !== undefined || hasExplicitInferenceOverrides) &&
      !options.once &&
      !options.listDevices &&
      !options.revokeDeviceId

    if (!activeState || preferDedicatedOwnedServer) {
      // Long-lived explicit `--port` pair gateways own their own private daemon sharing
      // `host-identity.json` and `paired-devices.json` without claiming `service.json`,
      // so external CLI upgrades (`psionic-code@rc`) never send `/api/shutdown` to the
      // mobile gateway and short-lived external daemons can never wedge it with 503.
      activeState = await startFreshOwnedServer(daemonDir, {
        writeServiceFile: preferDedicatedOwnedServer ? false : !hadHealthyExternalDaemon
      })
    }

    if (options.listDevices) {
      const res = await fetch(`${activeState.url}/api/pair/devices`, {
        headers: { authorization: `Bearer ${activeState.token}` }
      })
      if (res.status === 404 && !ownedServer) {
        activeState = await startFreshOwnedServer(path.join(daemonDir, "pair-host"))
      }
      const finalRes =
        res.status === 404
          ? await fetch(`${activeState.url}/api/pair/devices`, {
              headers: { authorization: `Bearer ${activeState.token}` }
            })
          : res
      const payload = (await finalRes.json()) as { devices?: ReadonlyArray<PairedDeviceRecord> }
      if (options.json) {
        writeOut(
          `${JSON.stringify({ ok: finalRes.ok, devices: payload.devices ?? [] }, null, 2)}\n`
        )
      } else {
        const list = payload.devices ?? []
        if (list.length === 0) {
          writeOut("No paired mobile devices.\n")
        } else {
          for (const d of list) {
            writeOut(`${d.deviceId}\t${d.deviceName}\texpires=${d.expiresAt}\n`)
          }
        }
      }
      if (options.once !== false) await cleanup()
      return finalRes.ok ? 0 : 1
    }

    if (options.revokeDeviceId) {
      const res = await fetch(`${activeState.url}/api/pair/revoke`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${activeState.token}`,
          "content-type": "application/json"
        },
        body: JSON.stringify({ deviceId: options.revokeDeviceId })
      })
      const payload = await res.json()
      if (options.json) {
        writeOut(`${JSON.stringify(payload, null, 2)}\n`)
      } else if (res.ok) {
        writeOut(`Revoked paired device ${options.revokeDeviceId}.\n`)
      } else {
        writeErr(`Failed to revoke device: ${JSON.stringify(payload)}\n`)
      }
      await cleanup()
      return res.ok ? 0 : 1
    }

    const bindGatewayForCurrentState = async (): Promise<number> => {
      const state = activeState!
      const parsedStatePort = Number.parseInt(new URL(state.url, "http://127.0.0.1").port, 10)
      const daemonPort =
        Number.isInteger(parsedStatePort) && parsedStatePort > 0 ? parsedStatePort : undefined
      const hasExplicitGatewayOverrides =
        options.port !== undefined ||
        options.mdnsBindPort !== undefined ||
        options.mdnsMulticastIpv4 !== undefined
      const existingGw = hasExplicitGatewayOverrides
        ? undefined
        : readServiceGatewayStateSync(daemonDir)
      if (existingGw && existingGw.gatewayPort > 0 && existingGw.daemonUrl === state.url) {
        try {
          const gwProbe = await fetch(`http://127.0.0.1:${existingGw.gatewayPort}/api/health`, {
            headers: { authorization: `Bearer ${state.token}` },
            signal: AbortSignal.timeout(1_500)
          })
          if (gwProbe.ok) {
            return existingGw.gatewayPort
          }
        } catch {
          // Existing service gateway unreachable; bind fresh gateway below
        }
      }
      let failoverPromise: Promise<void> | undefined
      const ensureOwnedFailover = async (
        forceReplace = false
      ): Promise<((request: Request) => Promise<Response>) | undefined> => {
        if (!forceReplace && ownedServer?.requestHandler) return ownedServer.requestHandler
        if (!failoverPromise) {
          const staleServer = forceReplace ? ownedServer : undefined
          if (forceReplace) {
            ownedServer = undefined
          }
          failoverPromise = (async () => {
            if (staleServer) {
              await staleServer.stop().catch(() => undefined)
            }
            const nextState = await startFreshOwnedServer(daemonDir, { writeServiceFile: false })
            activeState = nextState
          })()
            .catch(() => undefined)
            .finally(() => {
              failoverPromise = undefined
            })
        }
        await failoverPromise
        return ownedServer?.requestHandler
      }

      const isShuttingDownResponse = async (res: Response): Promise<boolean> => {
        if (res.status !== 503) return false
        const text = await res.clone().text().catch(() => "")
        return text.includes("ServerShuttingDownError") || /shutting down/i.test(text)
      }

      const forwardHandler: (request: Request) => Promise<Response> = async (request: Request) => {
        const parsed = new URL(request.url, "http://127.0.0.1")
        const targetUrl = `${state.url}${parsed.pathname}${parsed.search}`
        const hasBody = request.method !== "GET" && request.method !== "HEAD"
        const bufferedBody = hasBody ? await request.arrayBuffer() : undefined
        const buildUpstreamRequest = (url: string): Request =>
          new Request(url, {
            method: request.method,
            headers: request.headers,
            ...(bufferedBody !== undefined ? { body: bufferedBody } : {})
          })

        if (ownedServer?.requestHandler) {
          const ownedRes = await ownedServer.requestHandler(buildUpstreamRequest(request.url))
          if (await isShuttingDownResponse(ownedRes)) {
            const fallbackHandler = await ensureOwnedFailover(true)
            if (fallbackHandler) {
              return await fallbackHandler(buildUpstreamRequest(request.url))
            }
          }
          return ownedRes
        }

        try {
          const upstreamRes = await fetch(buildUpstreamRequest(targetUrl), { redirect: "manual" })
          if (await isShuttingDownResponse(upstreamRes)) {
            const fallbackHandler = await ensureOwnedFailover(false)
            if (fallbackHandler) {
              return await fallbackHandler(buildUpstreamRequest(request.url))
            }
          }
          return upstreamRes
        } catch (err) {
          const fallbackHandler = await ensureOwnedFailover(false)
          if (fallbackHandler) {
            return await fallbackHandler(buildUpstreamRequest(request.url))
          }
          throw err
        }
      }
      let resolvedServerId: string | undefined
      try {
        const healthRes = await fetch(`${state.url}/api/health`, {
          headers: { authorization: `Bearer ${state.token}` }
        })
        if (healthRes.ok) {
          const healthJson = (await healthRes.json()) as { id?: string }
          if (typeof healthJson.id === "string" && healthJson.id.trim().length > 0) {
            resolvedServerId = healthJson.id.trim()
          }
        }
      } catch {
        // Optional mDNS serverId discovery
      }
      const mdnsOpts = resolvedServerId
        ? {
            serverId: resolvedServerId,
            ...(options.hostName ? { hostName: options.hostName } : {}),
            version: state.version,
            ...(options.mdnsBindPort !== undefined ? { bindPort: options.mdnsBindPort } : {}),
            ...(options.mdnsMulticastIpv4 !== undefined
              ? { multicastIpv4: options.mdnsMulticastIpv4 }
              : {})
          }
        : false

      try {
        gateway = await startPairedNetworkGateway({
          handler: forwardHandler,
          masterSecret: state.token,
          port: desiredPort,
          daemonPort,
          mdns: mdnsOpts
        })
        return gateway.port
      } catch {
        gateway = await startPairedNetworkGateway({
          handler: forwardHandler,
          masterSecret: state.token,
          port: 0,
          daemonPort,
          mdns: mdnsOpts
        })
        return gateway.port
      }
    }

    let gatewayPort = await bindGatewayForCurrentState()

    const mergedExtraUrls = [
      ...(options.remote === false ? [] : provisionedTunnelUrl ? [provisionedTunnelUrl] : []),
      ...(options.extraUrls ?? [])
    ]

    const requestPairOffer = async (portNum: number) =>
      await fetch(`${activeState!.url}/api/pair`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${activeState!.token}`,
          "content-type": "application/json"
        },
        body: JSON.stringify({
          port: portNum || DEFAULT_SERVICE_PORT_POSIX,
          ...(options.hostName ? { hostName: options.hostName } : {}),
          ...(provisionedTunnelUrl && options.remote !== false
            ? { tunnelPublicUrl: provisionedTunnelUrl }
            : {}),
          ...(mergedExtraUrls.length > 0 ? { extraUrls: mergedExtraUrls } : {})
        })
      })

    let pairRes = await requestPairOffer(gatewayPort)
    if (pairRes.status === 404 && !ownedServer) {
      // Existing daemon predates Phase-1 `/api/pair` routes; launch a dedicated pairable host!
      if (gateway) {
        await gateway.close().catch(() => undefined)
        gateway = undefined
      }
      activeState = await startFreshOwnedServer(path.join(daemonDir, "pair-host"))
      gatewayPort = await bindGatewayForCurrentState()
      pairRes = await requestPairOffer(gatewayPort)
    }
    if (!pairRes.ok) {
      writeErr(`Failed to mint pairing code (HTTP ${pairRes.status})\n`)
      await cleanup()
      return 1
    }
    const offer = (await pairRes.json()) as MintedPairingOffer

    if (options.remote === true && resolvedTunnelEndpoint && !options.once) {
      managedTunnel = await startManagedRemoteTunnel({
        stateDir: daemonDir,
        localTargetPort: gatewayPort,
        endpoint: resolvedTunnelEndpoint,
        fetchImpl: options.fetchImpl
      })
    } else if (options.remote === true && resolvedTunnelEndpoint && options.once) {
      // Verify live bridge connectivity once before printing QR & exiting cleanly
      managedTunnel = await startManagedRemoteTunnel({
        stateDir: daemonDir,
        localTargetPort: gatewayPort,
        endpoint: resolvedTunnelEndpoint,
        fetchImpl: options.fetchImpl
      })
    }

    if (options.keepAwake && process.platform === "darwin") {
      try {
        keepAwakeProc = spawn("/usr/bin/caffeinate", ["-di"], { stdio: "ignore" })
        keepAwakeProc.unref()
      } catch {
        // Ignore if caffeinate unavailable
      }
    }

    if (options.json) {
      writeOut(`${JSON.stringify({ ok: true, gatewayPort, ...offer }, null, 2)}\n`)
    } else {
      const qrTarget =
        Buffer.byteLength(offer.pairUri, "utf8") <= QR_MAX_BYTE_LENGTH
          ? offer.pairUri
          : offer.webConnectUrl
      const qrArt = renderQrUnicodeHalfBlocks(qrTarget, 2)
      writeOut(`\nPsionic Code Mobile Pairing (${offer.hostName})\n\n`)
      writeOut(`${qrArt}\n\n`)
      writeOut(`  Verify code:  ${offer.confirmationCode}\n`)
      writeOut(`  Mobile URI:   ${offer.pairUri}\n`)
      writeOut(`  Connect URL:  ${offer.webConnectUrl}\n`)
      writeOut(`  Expires at:   ${offer.expiresAt}\n`)
      for (const c of offer.candidateUrls) {
        writeOut(`  Route [${c.kind}]: ${c.url}\n`)
      }
      if (!options.once) {
        writeOut("\nWaiting for Psionic Code Mobile to connect (Ctrl+C to stop)...\n")
      }
    }

    if (options.once) {
      await cleanup()
      return 0
    }

    await new Promise<void>((resolve) => {
      const onStop = (): void => resolve()
      process.once("SIGINT", onStop)
      process.once("SIGTERM", onStop)
      options.stopSignal?.addEventListener("abort", onStop, { once: true })
    })
    await cleanup()
    return 0
  } catch (err) {
    writeErr(`${err instanceof Error ? err.message : String(err)}\n`)
    await cleanup()
    return 1
  }
}
