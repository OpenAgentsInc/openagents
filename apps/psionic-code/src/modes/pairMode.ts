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
  resolveDefaultServicePort,
  startPairedNetworkGateway,
  type MintedPairingOffer,
  type PairedDeviceRecord,
  type StartedPairedGateway
} from "@openagentsinc/agent/server/index.ts"
import { renderQrUnicodeHalfBlocks } from "@openagentsinc/shared/qr-unicode.ts"
import {
  PsionicDaemonServer,
  readDaemonStateFile,
  resolveDefaultDaemonDir
} from "../server/server.ts"

export interface RunPairModeOptions {
  readonly cwd?: string | undefined
  readonly homeDir?: string | undefined
  readonly daemonDir?: string | undefined
  readonly port?: number | undefined
  readonly extraUrls?: ReadonlyArray<string> | undefined
  readonly hostName?: string | undefined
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
  let keepAwakeProc: ChildProcess | undefined

  const cleanup = async (): Promise<void> => {
    if (keepAwakeProc && !keepAwakeProc.killed) {
      keepAwakeProc.kill("SIGTERM")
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
    if (activeState) {
      try {
        const probe = await fetch(`${activeState.url}/api/health`, {
          headers: { authorization: `Bearer ${activeState.token}` }
        })
        if (!probe.ok) activeState = undefined
      } catch {
        activeState = undefined
      }
    }

    const desiredPort = options.port ?? resolveDefaultServicePort()
    const startFreshOwnedServer = async (targetDir: string) => {
      ownedServer = new PsionicDaemonServer({
        daemonDir: targetDir,
        port: 0,
        defaultCwd: cwd,
        homeDir: options.homeDir,
        webServe: { enabled: true }
      })
      return await ownedServer.start()
    }

    if (!activeState) {
      activeState = await startFreshOwnedServer(daemonDir)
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
      const forwardHandler: (request: Request) => Promise<Response> =
        ownedServer?.requestHandler ??
        (async (request: Request) => {
          const parsed = new URL(request.url, "http://127.0.0.1")
          const targetUrl = `${state.url}${parsed.pathname}${parsed.search}`
          return await fetch(new Request(targetUrl, request))
        })
      try {
        gateway = await startPairedNetworkGateway({
          handler: forwardHandler,
          masterSecret: state.token,
          port: desiredPort
        })
        return gateway.port
      } catch {
        gateway = await startPairedNetworkGateway({
          handler: forwardHandler,
          masterSecret: state.token,
          port: 0
        })
        return gateway.port
      }
    }

    let gatewayPort = await bindGatewayForCurrentState()

    let pairRes = await fetch(`${activeState.url}/api/pair`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${activeState.token}`,
        "content-type": "application/json"
      },
      body: JSON.stringify({
        port: gatewayPort || DEFAULT_SERVICE_PORT_POSIX,
        ...(options.hostName ? { hostName: options.hostName } : {}),
        ...(options.extraUrls && options.extraUrls.length > 0
          ? { extraUrls: options.extraUrls }
          : {})
      })
    })
    if (pairRes.status === 404 && !ownedServer) {
      // Existing daemon predates Phase-1 `/api/pair` routes; launch a dedicated pairable host!
      if (gateway) {
        await gateway.close().catch(() => undefined)
        gateway = undefined
      }
      activeState = await startFreshOwnedServer(path.join(daemonDir, "pair-host"))
      gatewayPort = await bindGatewayForCurrentState()
      pairRes = await fetch(`${activeState.url}/api/pair`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${activeState.token}`,
          "content-type": "application/json"
        },
        body: JSON.stringify({
          port: gatewayPort || DEFAULT_SERVICE_PORT_POSIX,
          ...(options.hostName ? { hostName: options.hostName } : {}),
          ...(options.extraUrls && options.extraUrls.length > 0
            ? { extraUrls: options.extraUrls }
            : {})
        })
      })
    }
    if (!pairRes.ok) {
      writeErr(`Failed to mint pairing code (HTTP ${pairRes.status})\n`)
      await cleanup()
      return 1
    }
    const offer = (await pairRes.json()) as MintedPairingOffer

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
        offer.pairUri.length <= 240 ? offer.pairUri : offer.webConnectUrl
      const qrArt = renderQrUnicodeHalfBlocks(qrTarget, 1)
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
