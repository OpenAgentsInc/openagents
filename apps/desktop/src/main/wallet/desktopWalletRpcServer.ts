// Firm reason: 6 (Authenticated loopback Desktop Wallet RPC server implementing openagents.desktop.wallet-rpc.v1 #14553).
import crypto from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { Context, Effect, Layer, ManagedRuntime } from "effect"
import {
  WALLET_RPC_SCHEMA_VERSION,
  WalletService,
  type WalletPolicy,
  type WalletLedger,
  type SparkDriver
} from "@openagentsinc/wallet"
import { DesktopServiceError } from "../effectErrors.ts"

export interface SpendApprovalPrompt {
  readonly destination: string
  readonly amountSats: number
  readonly feeSats: number
  readonly rail: string
  readonly reason: string
  readonly x402Challenge?: string | undefined
}

export interface DesktopWalletRpcServerOptions {
  /**
   * Non-bypassable interactive approval callback invoked on every `POST /v1/wallet/pay`.
   * Defaults to refusing (`false`) when no interactive UI prompt handler is supplied.
   */
  readonly requestUserApproval?: ((prompt: SpendApprovalPrompt) => Promise<boolean>) | undefined
  /** Path to write `{ url, token }` control descriptor for `apps/cli/wallet.coax` & agents. */
  readonly controlFilePath?: string | undefined
  /** Additional `{ url, token }` mirror paths (e.g. `~/.config/openagents/foreman-control.json` on macOS) written `0600` & unlinked on close. */
  readonly mirrorControlFilePaths?: ReadonlyArray<string> | undefined
  /** Override daily spend limit in satoshis (default 20,000 sats per `wallet-policy.coax`). */
  readonly dailyLimitSats?: number | undefined
  /** Override max fee cap in satoshis (default 500 sats). */
  readonly defaultFeeCapSats?: number | undefined
  /** Explicit host (always loopback; defaults to `127.0.0.1`). */
  readonly host?: string | undefined
  /** Explicit port (`0` for ephemeral OS-assigned port). */
  readonly port?: number | undefined
  /** Pre-provided Effect Layer supplying `WalletService`. */
  readonly walletLayer: Layer.Layer<WalletService, unknown, never>
}

export interface DesktopWalletRpcHandle {
  readonly url: string
  readonly token: string
  readonly controlFilePath: string
  readonly close: () => Promise<void>
}

export function defaultWalletControlFilePath(
  platform: NodeJS.Platform = process.platform,
  homeDir = os.homedir(),
  env: NodeJS.ProcessEnv = process.env
): string {
  const override = env["CODER_FOREMAN_CONTROL_FILE"]?.trim()
  if (override) return override
  if (platform === "darwin") {
    return path.join(homeDir, "Library", "Application Support", "Coder", "foreman-control.json")
  }
  if (platform === "win32") {
    const appData = env["APPDATA"]?.trim() || path.join(homeDir, "AppData", "Roaming")
    return path.join(appData, "OpenAgents", "foreman-control.json")
  }
  const xdg = env["XDG_CONFIG_HOME"]?.trim() || path.join(homeDir, ".config")
  return path.join(xdg, "openagents", "foreman-control.json")
}

function timingSafeBearerMatch(header: string | undefined, expectedToken: string): boolean {
  if (!header || !header.startsWith("Bearer ")) return false
  const got = Buffer.from(header.slice("Bearer ".length).trim(), "utf8")
  const exp = Buffer.from(expectedToken, "utf8")
  if (got.byteLength !== exp.byteLength) return false
  return crypto.timingSafeEqual(got, exp)
}

function readJsonBody(req: http.IncomingMessage, maxBytes = 16_384): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Array<Buffer> = []
    let total = 0
    req.on("data", (chunk: Buffer) => {
      total += chunk.byteLength
      if (total > maxBytes) {
        req.destroy()
        reject(new Error("Request body too large"))
        return
      }
      chunks.push(chunk)
    })
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8").trim()
      if (!raw) {
        resolve({})
        return
      }
      try {
        const parsed = JSON.parse(raw) as unknown
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          resolve(parsed as Record<string, unknown>)
        } else {
          reject(new Error("Expected JSON object body"))
        }
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)))
      }
    })
    req.on("error", reject)
  })
}

function writeJson(res: http.ServerResponse, status: number, body: Record<string, unknown>): void {
  const payload = `${JSON.stringify(body)}\n`
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(payload)
  })
  res.end(payload)
}

/**
 * Starts an authenticated loopback HTTP server exposing:
 *   - `GET  /v1/wallet/status`
 *   - `POST /v1/wallet/receive`
 *   - `POST /v1/wallet/quote`
 *   - `POST /v1/wallet/pay`
 *
 * Conforms strictly to `protocols/proto/coax-native/wallet-rpc-v1.json` and
 * `runtime/pay/wallet-rpc.coax` (`#authority`), keeping seeds strictly inside
 * Electron main memory and never exposing them on the loopback wire.
 */
export async function startDesktopWalletRpcServer(
  options: DesktopWalletRpcServerOptions
): Promise<DesktopWalletRpcHandle> {
  const token = crypto.randomBytes(24).toString("hex")
  const host = options.host ?? "127.0.0.1"
  const port = options.port ?? 0
  const dailyLimitSats = options.dailyLimitSats ?? 20_000
  const defaultFeeCapSats = options.defaultFeeCapSats ?? 500
  const controlFilePath = options.controlFilePath ?? defaultWalletControlFilePath()
  const requestUserApproval = options.requestUserApproval ?? (async () => false)

  const runtime = ManagedRuntime.make(options.walletLayer)

  const server = http.createServer(async (req, res) => {
    try {
      if (!timingSafeBearerMatch(req.headers["authorization"], token)) {
        writeJson(res, 401, {
          schema_version: WALLET_RPC_SCHEMA_VERSION,
          ok: false,
          status: "failed",
          error: "Unauthorized"
        })
        return
      }

      const method = req.method ?? "GET"
      const urlPath = (req.url ?? "/").split("?")[0]

      if (method === "GET" && urlPath === "/v1/wallet/status") {
        const result = await runtime.runPromise(
          Effect.result(Effect.flatMap(WalletService, (w) => w.status()))
        )
        if (result._tag === "Failure") {
          writeJson(res, 503, {
            schema_version: WALLET_RPC_SCHEMA_VERSION,
            ok: false,
            status: "not_ready",
            error: result.failure.message
          })
          return
        }
        const st = result.success
        writeJson(res, 200, {
          schema_version: WALLET_RPC_SCHEMA_VERSION,
          ok: true,
          status: st.observation.status === "ok" ? "ready" : "not_ready",
          balance_sats: Math.max(0, st.observation.balanceSats),
          ...(st.observation.sparkAddress ? { spark_address: st.observation.sparkAddress } : {}),
          daily_limit_sats: st.dailyLimitSats,
          daily_spent_sats: st.dailySpentSats,
          daily_remaining_sats: st.dailyRemainingSats
        })
        return
      }

      if (method === "POST" && urlPath === "/v1/wallet/receive") {
        const body = await readJsonBody(req)
        const rawKind = typeof body["kind"] === "string" ? body["kind"] : "lightning"
        const kind =
          rawKind === "spark" || rawKind === "bitcoin" ? rawKind : ("lightning" as const)
        const amountSats =
          typeof body["amount_sats"] === "number" && Number.isSafeInteger(body["amount_sats"])
            ? body["amount_sats"]
            : undefined
        const description =
          typeof body["description"] === "string" ? body["description"] : "OpenAgents"

        const result = await runtime.runPromise(
          Effect.result(
            Effect.flatMap(WalletService, (w) =>
              w.receive({
                kind,
                ...(amountSats !== undefined ? { amountSats } : {}),
                description
              })
            )
          )
        )
        if (result._tag === "Failure") {
          writeJson(res, 502, {
            schema_version: WALLET_RPC_SCHEMA_VERSION,
            ok: false,
            status: "failed",
            error: result.failure.message
          })
          return
        }
        writeJson(res, 200, {
          schema_version: WALLET_RPC_SCHEMA_VERSION,
          ok: true,
          status: "ready",
          kind: result.success.kind,
          payment_request: result.success.paymentRequest,
          fee_sats: result.success.feeSats
        })
        return
      }

      if (method === "POST" && urlPath === "/v1/wallet/quote") {
        const body = await readJsonBody(req)
        const destination = typeof body["destination"] === "string" ? body["destination"].trim() : ""
        if (!destination) {
          writeJson(res, 400, {
            schema_version: WALLET_RPC_SCHEMA_VERSION,
            ok: false,
            status: "failed",
            error: "destination is required"
          })
          return
        }
        const amountSats =
          typeof body["amount_sats"] === "number" && Number.isSafeInteger(body["amount_sats"])
            ? body["amount_sats"]
            : undefined

        const result = await runtime.runPromise(
          Effect.result(
            Effect.flatMap(WalletService, (w) =>
              w.quote({
                destination,
                ...(amountSats !== undefined ? { amountSats } : {})
              })
            )
          )
        )
        if (result._tag === "Failure") {
          const httpStatus =
            result.failure._tag === "WalletPolicyRefusedError" ? result.failure.httpStatus : 400
          writeJson(res, httpStatus, {
            schema_version: WALLET_RPC_SCHEMA_VERSION,
            ok: false,
            status:
              result.failure._tag === "WalletPolicyRefusedError" ? "refused_by_policy" : "failed",
            error: result.failure.message
          })
          return
        }
        const q = result.success
        writeJson(res, 200, {
          schema_version: WALLET_RPC_SCHEMA_VERSION,
          ok: true,
          status: "quoted",
          rail: q.rail,
          recipient: q.destination.slice(0, 64),
          amount_sats: q.amountSats,
          fee_sats: q.feeSats,
          expires_at: q.expiresAtSec,
          high_fee_warning: q.highFeeWarning
        })
        return
      }

      if (method === "POST" && urlPath === "/v1/wallet/pay") {
        const body = await readJsonBody(req)
        const destination = typeof body["destination"] === "string" ? body["destination"].trim() : ""
        if (!destination) {
          writeJson(res, 400, {
            schema_version: WALLET_RPC_SCHEMA_VERSION,
            ok: false,
            status: "failed",
            error: "destination is required"
          })
          return
        }
        const amountSats =
          typeof body["amount_sats"] === "number" && Number.isSafeInteger(body["amount_sats"])
            ? body["amount_sats"]
            : undefined
        const reason =
          typeof body["reason"] === "string" && body["reason"].trim().length > 0
            ? body["reason"].trim()
            : "desktop wallet RPC"
        const x402Challenge =
          typeof body["x402_challenge"] === "string" ? body["x402_challenge"] : undefined
        const idempotencyKey =
          typeof body["idempotency_key"] === "string" && body["idempotency_key"].trim().length > 0
            ? body["idempotency_key"].trim()
            : crypto.randomUUID()
        const feeCapSats =
          typeof body["fee_cap_sats"] === "number" && Number.isSafeInteger(body["fee_cap_sats"])
            ? body["fee_cap_sats"]
            : defaultFeeCapSats

        // Preview quote first so the user approval prompt shows exact rail, amount, and fee.
        const quoteRes = await runtime.runPromise(
          Effect.result(
            Effect.flatMap(WalletService, (w) =>
              w.quote({
                destination,
                ...(amountSats !== undefined ? { amountSats } : {})
              })
            )
          )
        )
        if (quoteRes._tag === "Failure") {
          // Route invalid BOLT11 through pay(approved=false) or fail cleanly with policy receipt
          const isPolicy = quoteRes.failure._tag === "WalletPolicyRefusedError"
          const httpStatus = isPolicy ? quoteRes.failure.httpStatus : 400
          writeJson(res, httpStatus, {
            schema_version: WALLET_RPC_SCHEMA_VERSION,
            ok: false,
            status: isPolicy ? "refused_by_policy" : "failed",
            error: quoteRes.failure.message
          })
          return
        }

        const preview = quoteRes.success
        const approved = await requestUserApproval({
          destination,
          amountSats: preview.amountSats,
          feeSats: preview.feeSats,
          rail: preview.rail,
          reason,
          ...(x402Challenge ? { x402Challenge } : {})
        })

        const payRes = await runtime.runPromise(
          Effect.result(
            Effect.flatMap(WalletService, (w) =>
              w.pay({
                destination,
                ...(amountSats !== undefined ? { amountSats } : {}),
                feeCapSats,
                dailyLimitSats,
                idempotencyKey,
                reason,
                approved
              })
            )
          )
        )

        if (payRes._tag === "Failure") {
          const err = payRes.failure
          if (err._tag === "WalletPolicyRefusedError") {
            const status =
              err.verdict === "needs_approval" ? "refused_by_user" : "refused_by_policy"
            writeJson(res, err.httpStatus, {
              schema_version: WALLET_RPC_SCHEMA_VERSION,
              ok: false,
              status,
              error: err.message,
              receipt: {
                timestamp: Math.floor(Date.now() / 1000),
                rail: preview.rail,
                recipient: destination.slice(0, 64),
                amount_sats: preview.amountSats,
                fee_sats: preview.feeSats,
                outcome: status,
                reason: err.verdict
              }
            })
            return
          }
          if (err._tag === "WalletOutcomeUnknownError") {
            writeJson(res, 202, {
              schema_version: WALLET_RPC_SCHEMA_VERSION,
              ok: false,
              status: "pending",
              idempotency_uuid: err.idempotencyUuid,
              error: err.message
            })
            return
          }
          writeJson(res, 502, {
            schema_version: WALLET_RPC_SCHEMA_VERSION,
            ok: false,
            status: "failed",
            error: err.message
          })
          return
        }

        const settled = payRes.success
        writeJson(res, 200, {
          schema_version: WALLET_RPC_SCHEMA_VERSION,
          ok: true,
          status: settled.status === "completed" ? "sent" : "pending",
          id: settled.paymentId,
          idempotency_uuid: settled.idempotencyUuid,
          receipt: {
            timestamp: settled.timestampSec,
            id: settled.paymentId,
            rail: settled.rail,
            recipient: destination.slice(0, 64),
            amount_sats: settled.amountSats,
            fee_sats: settled.feeSats,
            outcome: settled.status === "completed" ? "sent" : "pending",
            reason
          }
        })
        return
      }

      writeJson(res, 404, {
        schema_version: WALLET_RPC_SCHEMA_VERSION,
        ok: false,
        status: "failed",
        error: `Unknown route: ${method} ${urlPath}`
      })
    } catch (err) {
      writeJson(res, 500, {
        schema_version: WALLET_RPC_SCHEMA_VERSION,
        ok: false,
        status: "failed",
        error: err instanceof Error ? err.message : String(err)
      })
    }
  })

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(port, host, () => resolve())
  })

  const addr = server.address()
  const boundPort = typeof addr === "object" && addr ? addr.port : port
  const url = `http://${host}:${boundPort}`

  const allControlPaths = [
    controlFilePath,
    ...(options.mirrorControlFilePaths ?? []).filter(
      (p) => p && path.resolve(p) !== path.resolve(controlFilePath)
    )
  ]
  const descriptorJson = `${JSON.stringify({ url, token }, null, 2)}\n`

  // Write mode-0600 control descriptor(s) matching apps/cli/wallet.coax & ~/.config/openagents/foreman-control.json
  for (const targetControlPath of allControlPaths) {
    fs.mkdirSync(path.dirname(targetControlPath), { recursive: true, mode: 0o700 })
    const tmpControl = `${targetControlPath}.${process.pid}.tmp`
    fs.writeFileSync(tmpControl, descriptorJson, { mode: 0o600 })
    fs.chmodSync(tmpControl, 0o600)
    fs.renameSync(tmpControl, targetControlPath)
  }

  let closed = false
  return {
    url,
    token,
    controlFilePath,
    close: async () => {
      if (closed) return
      closed = true
      await new Promise<void>((resolve) => {
        server.close(() => resolve())
      })
      await runtime.dispose()
      for (const targetControlPath of allControlPaths) {
        try {
          if (fs.existsSync(targetControlPath)) {
            fs.unlinkSync(targetControlPath)
          }
        } catch {
          // best-effort cleanup
        }
      }
    }
  }
}

export class DesktopWalletRpcServerService extends Context.Service<
  DesktopWalletRpcServerService,
  DesktopWalletRpcHandle
>()("@openagentsinc/desktop/DesktopWalletRpcServerService") {}

export const makeDesktopWalletRpcServerLayer = (
  options: DesktopWalletRpcServerOptions
): Layer.Layer<DesktopWalletRpcServerService, DesktopServiceError> =>
  Layer.effect(
    DesktopWalletRpcServerService,
    Effect.acquireRelease(
      Effect.tryPromise({
        try: () => startDesktopWalletRpcServer(options),
        catch: (err) =>
          new DesktopServiceError({
            service: "DesktopWalletRpcServer",
            message: err instanceof Error ? err.message : String(err)
          })
      }),
      (handle) =>
        Effect.promise(() =>
          handle.close().catch(() => {
            // best-effort shutdown
          })
        )
    )
  )

// Re-export service tags for ergonomic composition in Electron main
export type { WalletPolicy, WalletLedger, SparkDriver }
