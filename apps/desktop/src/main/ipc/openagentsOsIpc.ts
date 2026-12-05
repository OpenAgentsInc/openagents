// Firm reason: 6 (Typed Electron main IDE invoke handlers wiring OpenAgents Desktop to OpenAgents OS services: oa-signer, oa-compositor, oa-vmm, oa-update).
import {
  OpenAgentsOsCompositorClient,
  OpenAgentsOsSignerClient,
  OpenAgentsOsVmmClient,
  queryOpenAgentsOsStatus,
  type OpenAgentsOsBridgeOptions,
  type OpenAgentsOsSignerDomain
} from "@openagentsinc/agent"
import type { DesktopOpenAgentsOsIdeMethod } from "../../shared/ipc.ts"

const OPENAGENTS_OS_IDE_METHODS = new Set<string>([
  "openagents-os:status",
  "openagents-os:signer-pubkey",
  "openagents-os:signer-mint-session",
  "openagents-os:compositor-info",
  "openagents-os:compositor-list",
  "openagents-os:vmm-list-runs",
  "openagents-os:vmm-order-run",
  "openagents-os:vmm-read-run-events",
  "openagents-os:vmm-stop-run"
])

export function isOpenAgentsOsIdeMethod(method: string): method is DesktopOpenAgentsOsIdeMethod {
  return OPENAGENTS_OS_IDE_METHODS.has(method)
}

function cleanStr(val: unknown): string {
  return typeof val === "string" ? val.trim() : ""
}

function hasControlChars(s: string): boolean {
  return /[\r\n\0]/.test(s)
}

function parseSignerDomain(raw: unknown, fallback: OpenAgentsOsSignerDomain): OpenAgentsOsSignerDomain {
  if (
    raw === "host_session" ||
    raw === "agent_vm" ||
    raw === "pylon_vm" ||
    raw === "untrusted_app"
  ) {
    return raw
  }
  return fallback
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export async function handleOpenAgentsOsIdeInvoke(
  method: DesktopOpenAgentsOsIdeMethod,
  params: Record<string, unknown>,
  options?: OpenAgentsOsBridgeOptions
): Promise<Record<string, unknown>> {
  const env = options?.env ?? process.env
  const timeoutMs = options?.timeoutMs

  try {
    switch (method) {
      case "openagents-os:status": {
        const status = await queryOpenAgentsOsStatus(options)
        return { ok: true, status }
      }

      case "openagents-os:signer-pubkey": {
        const client = new OpenAgentsOsSignerClient({
          socketPath: options?.paths?.signerSocketPath,
          timeoutMs,
          env
        })
        const reply = await client.pubkey()
        return {
          ok: reply.ok,
          verdict: reply.verdict,
          ...(reply.pubkey ? { pubkey: reply.pubkey } : {}),
          ...(reply.current_epoch !== undefined ? { current_epoch: reply.current_epoch } : {}),
          ...(reply.reason ? { reason: reply.reason } : {})
        }
      }

      case "openagents-os:signer-mint-session": {
        const domain = parseSignerDomain(params["domain"], "host_session")
        const scope = cleanStr(params["scope"]) || "desktop"
        if (scope.length > 128 || hasControlChars(scope)) {
          return { ok: false, error: "Invalid session token scope." }
        }
        const rawTtl =
          typeof params["ttlSeconds"] === "number" && Number.isFinite(params["ttlSeconds"])
            ? Math.trunc(params["ttlSeconds"])
            : 300
        const ttlSeconds = Math.max(1, Math.min(3600, rawTtl))
        const client = new OpenAgentsOsSignerClient({
          socketPath: options?.paths?.signerSocketPath,
          timeoutMs,
          env
        })
        let grantEpoch =
          typeof params["grantEpoch"] === "number" && Number.isInteger(params["grantEpoch"])
            ? params["grantEpoch"]
            : undefined
        if (grantEpoch === undefined) {
          const pk = await client.pubkey()
          grantEpoch = pk.current_epoch ?? 1
        }
        const reply = await client.mintSessionToken({
          domain,
          scope,
          ttlSeconds,
          grantEpoch
        })
        return {
          ok: reply.ok,
          verdict: reply.verdict,
          ...(reply.token ? { token: reply.token } : {}),
          ...(reply.granted_ttl_s !== undefined ? { granted_ttl_s: reply.granted_ttl_s } : {}),
          ...(reply.expires_at !== undefined ? { expires_at: reply.expires_at } : {}),
          ...(reply.current_epoch !== undefined ? { current_epoch: reply.current_epoch } : {}),
          ...(reply.reason ? { reason: reply.reason } : {})
        }
      }

      case "openagents-os:compositor-info": {
        const client = new OpenAgentsOsCompositorClient({
          socketPath: options?.paths?.compositorSocketPath,
          timeoutMs,
          env
        })
        const info = await client.info()
        return {
          ok: info.type === "info",
          info,
          ...(info.code ? { error: info.code } : {})
        }
      }

      case "openagents-os:compositor-list": {
        const client = new OpenAgentsOsCompositorClient({
          socketPath: options?.paths?.compositorSocketPath,
          timeoutMs,
          env
        })
        const list = await client.list()
        return {
          ok: list.type === "windows",
          session: list.session,
          windows: list.windows,
          ...(list.code ? { error: list.code } : {})
        }
      }

      case "openagents-os:vmm-list-runs": {
        const stateDir = cleanStr(params["stateDir"]) || options?.vmmStateDir
        if (stateDir && hasControlChars(stateDir)) {
          return { ok: false, error: "Invalid stateDir." }
        }
        const client = new OpenAgentsOsVmmClient({
          binaryPath: options?.paths?.vmmBinaryPath,
          stateDir,
          timeoutMs: options?.vmmTimeoutMs,
          env
        })
        const res = await client.listRuns({ ...(stateDir ? { stateDir } : {}) })
        return {
          ok: res.ok,
          runs: res.runs,
          ...(res.error ? { error: res.error } : {})
        }
      }

      case "openagents-os:vmm-order-run": {
        const runId = cleanStr(params["runId"])
        const tool = cleanStr(params["tool"])
        if (!runId || hasControlChars(runId) || runId.length > 64) {
          return { ok: false, error: "openagents-os:vmm-order-run requires a valid runId." }
        }
        if (!tool || hasControlChars(tool) || tool.length > 64) {
          return { ok: false, error: "openagents-os:vmm-order-run requires a valid tool." }
        }
        const stateDir = cleanStr(params["stateDir"]) || options?.vmmStateDir
        const vmId = cleanStr(params["vmId"]) || undefined
        const unixSock = cleanStr(params["unixSock"]) || undefined
        const host = cleanStr(params["host"]) || undefined
        if (
          (stateDir && hasControlChars(stateDir)) ||
          (vmId && hasControlChars(vmId)) ||
          (unixSock && hasControlChars(unixSock)) ||
          (host && hasControlChars(host))
        ) {
          return { ok: false, error: "Invalid control characters in VMM run parameters." }
        }
        const client = new OpenAgentsOsVmmClient({
          binaryPath: options?.paths?.vmmBinaryPath,
          stateDir,
          timeoutMs: options?.vmmTimeoutMs,
          env
        })
        const reply = await client.orderRun({
          runId,
          tool,
          ...(stateDir ? { stateDir } : {}),
          ...(vmId ? { vmId } : {}),
          ...(typeof params["cid"] === "number" && Number.isFinite(params["cid"])
            ? { cid: Math.trunc(params["cid"]) }
            : {}),
          ...(unixSock ? { unixSock } : {}),
          ...(typeof params["cmd"] === "string" ? { cmd: params["cmd"] } : {}),
          ...(typeof params["path"] === "string" ? { path: params["path"] } : {}),
          ...(typeof params["content"] === "string" ? { content: params["content"] } : {}),
          ...(host ? { host } : {}),
          ...(typeof params["port"] === "number" && Number.isFinite(params["port"])
            ? { port: Math.trunc(params["port"]) }
            : {}),
          ...(typeof params["message"] === "string" ? { message: params["message"] } : {}),
          ...(params["idempotent"] === true ? { idempotent: true } : {}),
          ...(typeof params["vmRamGb"] === "number" && Number.isFinite(params["vmRamGb"])
            ? { vmRamGb: Math.trunc(params["vmRamGb"]) }
            : {}),
          ...(typeof params["vmCpus"] === "number" && Number.isFinite(params["vmCpus"])
            ? { vmCpus: Math.trunc(params["vmCpus"]) }
            : {})
        })
        return reply as unknown as Record<string, unknown>
      }

      case "openagents-os:vmm-read-run-events": {
        const runId = cleanStr(params["runId"])
        if (!runId || hasControlChars(runId) || runId.length > 64) {
          return { ok: false, error: "openagents-os:vmm-read-run-events requires a valid runId." }
        }
        const stateDir = cleanStr(params["stateDir"]) || options?.vmmStateDir
        const client = new OpenAgentsOsVmmClient({
          binaryPath: options?.paths?.vmmBinaryPath,
          stateDir,
          timeoutMs: options?.vmmTimeoutMs,
          env
        })
        const reply = await client.readRunEvents({
          runId,
          ...(stateDir ? { stateDir } : {})
        })
        return reply as unknown as Record<string, unknown>
      }

      case "openagents-os:vmm-stop-run": {
        const runId = cleanStr(params["runId"])
        if (!runId || hasControlChars(runId) || runId.length > 64) {
          return { ok: false, error: "openagents-os:vmm-stop-run requires a valid runId." }
        }
        const stateDir = cleanStr(params["stateDir"]) || options?.vmmStateDir
        const client = new OpenAgentsOsVmmClient({
          binaryPath: options?.paths?.vmmBinaryPath,
          stateDir,
          timeoutMs: options?.vmmTimeoutMs,
          env
        })
        const reply = await client.stopRun({
          runId,
          ...(stateDir ? { stateDir } : {})
        })
        return reply as unknown as Record<string, unknown>
      }
    }
  } catch (err) {
    return { ok: false, error: errorMessage(err) }
  }
}
