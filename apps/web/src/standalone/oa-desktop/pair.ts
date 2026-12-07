// Firm reason: 6 (Standalone oa-desktop pair subcommand for 6-digit / QR & Local Direct pairing #14351).
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { renderTerminalQr } from "./qr.ts"

export interface PairCliOptions {
  readonly origin: string
  readonly localOrigin: string | null
  readonly p2pEndpointId: string | null
  readonly workspace: string
  readonly timeoutSec: number
  readonly pollIntervalMs: number
  readonly noPoll: boolean
  readonly json: boolean
  readonly envFile: string
}

export interface PairInitResponse {
  readonly code: string
  readonly formattedCode: string
  readonly pollToken: string
  readonly qrPayload: string
  readonly expiresAtMs: number
}

export type PairClaimResponse =
  | { readonly status: "pending"; readonly expiresAtMs: number }
  | {
      readonly status: "approved"
      readonly token: string
      readonly origin: string
      readonly expiresAtMs: number
      readonly command: string
    }

export const pairCliUsageText = (): string =>
  "  oa-desktop pair [--origin URL] [--local-origin URL] [--p2p-endpoint ID] [--workspace PATH] [--timeout-sec N] [--no-poll] [--json]\n"

export const parsePairArgs = (
  argv: ReadonlyArray<string>,
  env: NodeJS.ProcessEnv = process.env
): PairCliOptions => {
  let origin = (env["OA_ORIGIN"] || env["OPENAGENTS_ORIGIN"] || "https://openagents.com")
    .trim()
    .replace(/\/+$/, "")
  let localOrigin: string | null = (env["OA_LOCAL_PAIR_ORIGIN"] || "").trim() || null
  let p2pEndpointId: string | null = (env["OA_P2P_ENDPOINT_ID"] || "").trim() || null
  let workspace = process.cwd()
  let timeoutSec = 300
  let pollIntervalMs = 2_000
  let noPoll = false
  let json = false
  let envFile = path.join(os.homedir(), ".openagents", "desktop-bridge", "bridge.env")

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === "--origin" && argv[i + 1]) {
      origin = argv[++i]!.trim().replace(/\/+$/, "")
    } else if (arg === "--local-origin" && argv[i + 1]) {
      localOrigin = argv[++i]!.trim().replace(/\/+$/, "") || null
    } else if (arg === "--p2p-endpoint" && argv[i + 1]) {
      p2pEndpointId = argv[++i]!.trim() || null
    } else if (arg === "--workspace" && argv[i + 1]) {
      workspace = path.resolve(argv[++i]!)
    } else if (arg === "--timeout-sec" && argv[i + 1]) {
      const parsed = Number.parseInt(argv[++i]!, 10)
      if (Number.isFinite(parsed) && parsed > 0) timeoutSec = Math.min(600, parsed)
    } else if (arg === "--poll-ms" && argv[i + 1]) {
      const parsed = Number.parseInt(argv[++i]!, 10)
      if (Number.isFinite(parsed) && parsed >= 100) pollIntervalMs = parsed
    } else if (arg === "--env-file" && argv[i + 1]) {
      envFile = path.resolve(argv[++i]!)
    } else if (arg === "--no-poll") {
      noPoll = true
    } else if (arg === "--json") {
      json = true
    }
  }

  return {
    origin,
    localOrigin,
    p2pEndpointId,
    workspace,
    timeoutSec,
    pollIntervalMs,
    noPoll,
    json,
    envFile
  }
}

export const writePairedBridgeEnvFile = (
  envFile: string,
  creds: {
    readonly origin: string
    readonly token: string
    readonly workspace: string
  }
): void => {
  fs.mkdirSync(path.dirname(envFile), { recursive: true })
  const lines = [
    `OA_ORIGIN=${JSON.stringify(creds.origin)}`,
    `OA_DESKTOP_TOKEN=${JSON.stringify(creds.token)}`,
    `OA_WORKSPACE=${JSON.stringify(creds.workspace)}`
  ]
  fs.writeFileSync(envFile, `${lines.join("\n")}\n`, { mode: 0o600 })
}

export const runPairSubcommand = async (
  argv: ReadonlyArray<string>,
  deps?: {
    readonly fetchImpl?: typeof fetch | undefined
    readonly stdout?: ((text: string) => void) | undefined
    readonly stderr?: ((text: string) => void) | undefined
    readonly sleep?: ((ms: number) => Promise<void>) | undefined
  }
): Promise<number> => {
  const writeOut = deps?.stdout ?? ((t: string) => process.stdout.write(t))
  const writeErr = deps?.stderr ?? ((t: string) => process.stderr.write(t))
  if (argv.includes("-h") || argv.includes("--help")) {
    writeErr(`Usage:\n${pairCliUsageText()}`)
    return 0
  }

  const opts = parsePairArgs(argv)
  const fetchFn = deps?.fetchImpl ?? globalThis.fetch
  const sleepFn = deps?.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))

  const initResp = await fetchFn(`${opts.origin}/api/desktop/pair/init`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      hostname: os.hostname(),
      platform: process.platform,
      arch: process.arch,
      workspaceRoots: [opts.workspace],
      ...(opts.localOrigin ? { localOrigin: opts.localOrigin } : {}),
      ...(opts.p2pEndpointId ? { p2pEndpointId: opts.p2pEndpointId } : {})
    })
  })
  if (!initResp.ok) {
    writeErr(`pair: failed to start pairing session (HTTP ${initResp.status})\n`)
    return 1
  }
  const init = (await initResp.json()) as PairInitResponse

  const qrBlock = (() => {
    try {
      return `${renderTerminalQr(init.qrPayload)}\n`
    } catch {
      return ""
    }
  })()

  if (opts.noPoll) {
    if (opts.json) {
      writeOut(`${JSON.stringify({ ok: true, ...init }, null, 2)}\n`)
    } else {
      writeOut(
        `${qrBlock}` +
          `Pair code: ${init.formattedCode}\n` +
          `QR / deep link: ${init.qrPayload}\n` +
          (opts.localOrigin ? `Local Direct: ${opts.localOrigin}\n` : "") +
          (opts.p2pEndpointId ? `P2P EndpointId: ${opts.p2pEndpointId}\n` : "") +
          `Open OpenAgents on your phone -> Environments -> + -> Pair -> Scan QR or enter code.\n`
      )
    }
    return 0
  }

  if (!opts.json) {
    writeOut(
      `${qrBlock}` +
        `Pair code: ${init.formattedCode}\n` +
        `QR / deep link: ${init.qrPayload}\n` +
        (opts.localOrigin ? `Local Direct: ${opts.localOrigin}\n` : "") +
        (opts.p2pEndpointId ? `P2P EndpointId: ${opts.p2pEndpointId}\n` : "") +
        `Waiting for approval on your phone (expires in ${opts.timeoutSec}s)...\n`
    )
  }

  const deadlineMs = Date.now() + opts.timeoutSec * 1_000
  while (Date.now() < deadlineMs) {
    const claimResp = await fetchFn(`${opts.origin}/api/desktop/pair/claim`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ pollToken: init.pollToken })
    })
    if (claimResp.status === 404 || claimResp.status === 410) {
      writeErr("pair: pairing code expired.\n")
      return 1
    }
    if (claimResp.ok) {
      const claim = (await claimResp.json()) as PairClaimResponse
      if (claim.status === "approved") {
        writePairedBridgeEnvFile(opts.envFile, {
          origin: claim.origin || opts.origin,
          token: claim.token,
          workspace: opts.workspace
        })
        if (opts.json) {
          writeOut(
            `${JSON.stringify(
              {
                ok: true,
                status: "approved",
                origin: claim.origin || opts.origin,
                envFile: opts.envFile,
                expiresAtMs: claim.expiresAtMs
              },
              null,
              2
            )}\n`
          )
        } else {
          writeOut(
            `Paired! Credentials saved to ${opts.envFile}.\n` +
              `Start the bridge with: node ~/.openagents/bin/desktop-host-bridge.mjs --workspace "${opts.workspace}"\n`
          )
        }
        return 0
      }
    }
    await sleepFn(opts.pollIntervalMs)
  }

  writeErr("pair: timed out waiting for mobile approval.\n")
  return 1
}
