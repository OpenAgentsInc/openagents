/**
 * Wave 3 (`TC-06`, `#14959`) — Live Session `X402ClearingBroker` ↔ `WalletSpendPolicyCard` Caps
 * ↔ `NIP-ATIF` (`3198`) Lineage ↔ `PluginRevocationSubscriber` (`3185`) ↔ `LastHopCredentialProxy` Bridge.
 *
 * Strictly uses `#capabilities/wallet` and `#capabilities/trace-seller` subpath imports so
 * `local-psionic` (`verify:purity`) ships `0` wallet/cloud bytes and `check-architecture.mjs` sees `0` cycles.
 */
import fs from "node:fs"
import http from "node:http"
import path from "node:path"
import { traceSellerCapabilities } from "#capabilities/trace-seller"
import { walletCapabilities } from "#capabilities/wallet"
import {
  OpaqueCapabilityError,
  type OpaqueHttpResponse,
  type OpaqueHttpTransport
} from "@openagentsinc/agent/plugin/opaqueHandles.ts"
import type { PluginRevocationSubscriber } from "@openagentsinc/agent/plugin/revocationSubscriber.ts"
import {
  encodePlaceholderHeaderValue,
  type LastHopCredentialProxyHandle
} from "@openagentsinc/agent/sandbox/lastHopCredentialProxy.ts"
import type {
  NostrFaceWebSocketFactory,
  NostrFaceWebSocketLike
} from "@openagentsinc/agent/sidecars/nostrfaceClient.ts"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import {
  decodeNipAtifLineageV1Jcs,
  isNonZeroLowerHex64,
  validatePluginGrantRecord,
  type PluginGrantRecord,
  type PluginManifestV2
} from "@openagentsinc/shared/plugin-vnext.ts"
import * as Effect from "effect/Effect"
import { DEFAULT_TRUSTED_FIRST_PARTY_SIGNERS } from "./blobStore.ts"
import {
  getLiveWalletClearingBridge,
  listCuratedAtifLineages,
  type WalletSpendPolicyCaps
} from "./clearingRuntimeHooks.ts"
import { loadPluginManifestFile, resolvePluginManifestPath } from "./manifest.ts"
import type { ReconciledPluginCatalog } from "./reconciler.ts"
import type { SessionCredentialVaultManager } from "./sessionCredentialVault.ts"

const DEFAULT_FALLBACK_PLUGIN_AUTHOR = "a1".repeat(32)
const LASTHOP_OPAQUE_HTTP_TIMEOUT_MS = 15_000

export function resolveActiveWalletSpendPolicyCaps(
  explicitPolicy?: WalletSpendPolicyCaps | undefined
): WalletSpendPolicyCaps | undefined {
  if (explicitPolicy) {
    return explicitPolicy
  }
  if (!walletCapabilities.walletEnabled) {
    return undefined
  }
  const liveBridge = getLiveWalletClearingBridge()
  if (!liveBridge || !liveBridge.isEnabled()) {
    return undefined
  }
  const snap = liveBridge.getSpendPolicyCaps()
  if (!snap || snap.initialized !== true) {
    return undefined
  }
  return snap
}

export function deriveSessionGrantFromWalletPolicy(input: {
  readonly pluginId: string
  readonly releaseDigest: string
  readonly allowedHosts: ReadonlyArray<string>
  readonly existingGrant?: PluginGrantRecord | null | undefined
  readonly policyCaps: WalletSpendPolicyCaps
  readonly nowSec?: number | undefined
}): PluginGrantRecord {
  const spent24h = Math.max(0, Math.trunc(input.policyCaps.spentLast24hSats ?? 0))
  const dailyLimitSats = Math.max(0, Math.trunc(input.policyCaps.dailySpendLimitSats))
  const remainingDailySats =
    input.policyCaps.remainingDailySats !== undefined
      ? Math.max(0, Math.trunc(input.policyCaps.remainingDailySats))
      : Math.max(0, dailyLimitSats - spent24h)
  const autoApproveSats = Math.max(0, Math.trunc(input.policyCaps.autoApproveMaxSats))
  const maxSingleSendSats = Math.max(0, Math.trunc(input.policyCaps.maxSingleSendSats))
  const effectiveCallSats = Math.min(autoApproveSats, maxSingleSendSats, remainingDailySats)

  const walletMaxCallMsat = effectiveCallSats * 1_000
  const walletMaxTurnUsdMicros = remainingDailySats * 1_000

  const hasExplicitExistingBudget =
    input.existingGrant !== null &&
    input.existingGrant !== undefined &&
    input.existingGrant.maxCallMsat > 0 &&
    input.existingGrant.maxTurnUsdMicros > 0

  const maxCallMsat = hasExplicitExistingBudget
    ? Math.min(input.existingGrant!.maxCallMsat, walletMaxCallMsat)
    : walletMaxCallMsat
  const maxTurnUsdMicros = hasExplicitExistingBudget
    ? Math.min(input.existingGrant!.maxTurnUsdMicros, walletMaxTurnUsdMicros)
    : walletMaxTurnUsdMicros

  const mergedHosts = new Set<string>(["127.0.0.1", "localhost"])
  for (const h of input.existingGrant?.allowedHosts ?? []) {
    const clean = h.trim().toLowerCase()
    if (clean) mergedHosts.add(clean)
  }
  for (const h of input.allowedHosts) {
    const clean = h.trim().toLowerCase()
    if (clean) mergedHosts.add(clean)
  }

  return validatePluginGrantRecord({
    pluginId: input.pluginId.trim().toLowerCase(),
    releaseDigest: input.releaseDigest.trim().toLowerCase(),
    grantedScopes: input.existingGrant?.grantedScopes ?? ["x402:per-call"],
    allowedHosts: [...mergedHosts],
    maxCallMsat,
    maxTurnUsdMicros,
    approvedCapabilities: input.existingGrant?.approvedCapabilities ?? [],
    grantedAtMs:
      input.existingGrant?.grantedAtMs ??
      Math.max(1, Math.trunc(input.nowSec !== undefined ? input.nowSec * 1_000 : Date.now()))
  })
}

function extractCoordPubkey(nipExtCoord: string | null | undefined): string | undefined {
  if (!nipExtCoord) return undefined
  const parts = nipExtCoord.split(":")
  if (parts.length === 3 && parts[0] === "3184" && isNonZeroLowerHex64(parts[1])) {
    return parts[1].toLowerCase()
  }
  return undefined
}

export function parseConfiguredRevocationRelays(
  explicitRelays?: ReadonlyArray<string> | undefined,
  env: Readonly<Record<string, string | undefined>> = process.env
): ReadonlyArray<string> {
  const out = new Set<string>()
  for (const r of explicitRelays ?? []) {
    const clean = r.trim()
    if (clean) out.add(clean)
  }
  const rawEnv = env["PSIONIC_PLUGIN_REVOCATION_RELAYS"]?.trim() ?? ""
  if (rawEnv.length > 0) {
    for (const part of rawEnv.split(/[,\s]+/)) {
      const clean = part.trim()
      if (
        clean.startsWith("wss://") ||
        clean.startsWith("ws://127.0.0.1:") ||
        clean.startsWith("ws://localhost:")
      ) {
        out.add(clean)
      }
    }
  }
  return [...out]
}

export function parseConfiguredTrustedCurators(
  explicitCurators?: ReadonlyArray<string> | undefined,
  env: Readonly<Record<string, string | undefined>> = process.env
): ReadonlyArray<string> {
  const out = new Set<string>(DEFAULT_TRUSTED_FIRST_PARTY_SIGNERS)
  for (const pub of explicitCurators ?? []) {
    const clean = pub.trim().toLowerCase()
    if (isNonZeroLowerHex64(clean)) out.add(clean)
  }
  const rawEnv = env["PSIONIC_PLUGIN_TRUSTED_CURATORS"]?.trim() ?? ""
  if (rawEnv.length > 0) {
    for (const part of rawEnv.split(/[,\s]+/)) {
      const clean = part.trim().toLowerCase()
      if (isNonZeroLowerHex64(clean)) out.add(clean)
    }
  }
  return [...out]
}

export function makeDefaultRelayWebSocketFactory(): NostrFaceWebSocketFactory {
  return (url: string): NostrFaceWebSocketLike => {
    const ws = new WebSocket(url)
    return ws as unknown as NostrFaceWebSocketLike
  }
}

export function syncCatalogPluginsIntoClearingAndRevocation(input: {
  readonly catalog: ReconciledPluginCatalog
  readonly revocationSubscriber: PluginRevocationSubscriber
  readonly credentialVault?: SessionCredentialVaultManager | undefined
  readonly explicitWalletPolicy?: WalletSpendPolicyCaps | undefined
}): void {
  const vaultMgr = input.credentialVault
  const hasMeteredOrUpstreamPlugins =
    Boolean(vaultMgr) &&
    (vaultMgr!.hasPendingProxyWork() ||
      vaultMgr!.hasConfiguredUpstreams() ||
      input.explicitWalletPolicy !== undefined ||
      input.catalog.entries.some((e) => e.effectiveSnapshot.pricing.mode === "per-call"))

  const policyCaps = hasMeteredOrUpstreamPlugins
    ? resolveActiveWalletSpendPolicyCaps(
        input.explicitWalletPolicy ?? vaultMgr?.getEffectiveWalletSpendPolicy()
      )
    : undefined

  const broker = hasMeteredOrUpstreamPlugins && vaultMgr ? vaultMgr.getClearingBroker() : undefined
  const bundleLineageFiles: Array<string> = []

  for (const entry of input.catalog.entries) {
    const snap = entry.effectiveSnapshot
    let manifest: PluginManifestV2 | undefined
    if (entry.blobDir) {
      const manifestPath = resolvePluginManifestPath(entry.blobDir)
      if (manifestPath) {
        try {
          manifest = loadPluginManifestFile(manifestPath, { allowLegacyV1: true })
        } catch {
          manifest = undefined
        }
      }
      if (broker) {
        bundleLineageFiles.push(path.join(entry.blobDir, "nip-atif-3198.jcs.json"))
        const atifSubdir = path.join(entry.blobDir, "atif")
        if (fs.existsSync(atifSubdir)) {
          try {
            for (const item of fs.readdirSync(atifSubdir)) {
              if (item.endsWith(".jcs.json")) {
                bundleLineageFiles.push(path.join(atifSubdir, item))
              }
            }
          } catch {
            // ignore unreadable atif subdir
          }
        }
      }
    }

    const coordAuthor = extractCoordPubkey(snap.nipExtCoord)
    const resolvedAuthor =
      coordAuthor ??
      (manifest?.signerPubkey && isNonZeroLowerHex64(manifest.signerPubkey)
        ? manifest.signerPubkey.toLowerCase()
        : snap.signerPubkey && isNonZeroLowerHex64(snap.signerPubkey)
          ? snap.signerPubkey.toLowerCase()
          : DEFAULT_FALLBACK_PLUGIN_AUTHOR)

    input.revocationSubscriber.registerPluginAuthority({
      pluginId: snap.pluginId,
      releaseDigest: snap.releaseDigest,
      authorPubkey: resolvedAuthor,
      snapshot: snap
    })

    if (broker) {
      try {
        broker.registerPlugin({
          pluginId: snap.pluginId,
          releaseDigest: snap.releaseDigest,
          authorPubkey: resolvedAuthor,
          pricing: snap.pricing,
          dependencies: manifest?.dependencies ?? []
        })
      } catch (err) {
        recordNonFatalError("sessionClearingBridge.registerBrokerPlugin", err)
      }
    }

    if (vaultMgr && entry.installed && entry.enabled) {
      const upstreamCfg = vaultMgr.getPluginUpstream(snap.pluginId)
      const baseGrant = vaultMgr.getBasePluginGrant(snap.pluginId) ?? entry.grant
      const upstreamHosts: Array<string> = []
      if (upstreamCfg) {
        try {
          upstreamHosts.push(new URL(upstreamCfg.upstreamUrl).hostname.toLowerCase())
        } catch {
          // ignore malformed upstream URL
        }
        for (const h of baseGrant?.allowedHosts ?? upstreamCfg.grant?.allowedHosts ?? []) {
          upstreamHosts.push(h)
        }
      }
      if (policyCaps) {
        const derivedGrant = deriveSessionGrantFromWalletPolicy({
          pluginId: snap.pluginId,
          releaseDigest: snap.releaseDigest,
          allowedHosts: upstreamHosts,
          existingGrant: baseGrant,
          policyCaps
        })
        vaultMgr.applyWalletDerivedGrant(snap.pluginId, derivedGrant)
      } else if (baseGrant) {
        vaultMgr.getSpendTracker().setPluginGrant(baseGrant)
      }
    }
  }

  if (broker) {
    if (traceSellerCapabilities.traceSellerEnabled) {
      for (const lineage of listCuratedAtifLineages()) {
        try {
          broker.registerAtifLineage(lineage)
        } catch (err) {
          recordNonFatalError("sessionClearingBridge.registerCuratedAtifLineage", err)
        }
      }
    }
    for (const lineageFile of bundleLineageFiles) {
      if (!fs.existsSync(lineageFile)) continue
      try {
        const parsedLineage = decodeNipAtifLineageV1Jcs(fs.readFileSync(lineageFile, "utf8"))
        broker.registerAtifLineage(parsedLineage)
      } catch (err) {
        recordNonFatalError("sessionClearingBridge.readBundleAtifLineage", err)
      }
    }
  }
}

const STRIPPED_OPAQUE_HTTP_HEADERS = new Set([
  "x-psionic-target-url",
  "x-openagents-plugin-id",
  "x-psionic-plugin-id"
])

function isConfinedMcpUpPathForPlugin(pathname: string, cleanPluginId: string): boolean {
  const segments = pathname.split("/")
  for (const seg of segments) {
    let decoded = seg
    try {
      decoded = decodeURIComponent(seg)
    } catch {
      return false
    }
    if (decoded === "..") {
      return false
    }
  }
  const rawPrefix = `/mcp/up/${cleanPluginId}`
  const encodedPrefix = `/mcp/up/${encodeURIComponent(cleanPluginId)}`
  const lowerPath = pathname.toLowerCase()
  return (
    lowerPath === rawPrefix ||
    lowerPath.startsWith(`${rawPrefix}/`) ||
    lowerPath === encodedPrefix.toLowerCase() ||
    lowerPath.startsWith(`${encodedPrefix.toLowerCase()}/`)
  )
}

export function makeLastHopOpaqueHttpTransport(
  proxyHandle: LastHopCredentialProxyHandle,
  loopbackBearerToken?: string | undefined,
  boundPluginId?: string | undefined
): OpaqueHttpTransport {
  const cleanBoundPluginId = boundPluginId?.trim().toLowerCase() || undefined
  const proxyOriginUrl = new URL(proxyHandle.baseUrl)
  return (req) =>
    Effect.tryPromise({
      try: () =>
        new Promise<OpaqueHttpResponse>((resolve, reject) => {
          const parsedUrl = new URL(req.url)
          const effectivePluginId =
            cleanBoundPluginId ?? req.pluginId?.trim().toLowerCase() ?? undefined
          if (parsedUrl.origin !== proxyOriginUrl.origin) {
            reject(
              new OpaqueCapabilityError({
                code: "host_not_allowed",
                ...(effectivePluginId !== undefined ? { capabilityKey: effectivePluginId } : {}),
                message: `Opaque HTTP handle origin '${parsedUrl.origin}' does not match LastHop proxy '${proxyOriginUrl.origin}'.`
              })
            )
            return
          }
          if (
            effectivePluginId &&
            !isConfinedMcpUpPathForPlugin(parsedUrl.pathname, effectivePluginId)
          ) {
            reject(
              new OpaqueCapabilityError({
                code: "host_not_allowed",
                capabilityKey: effectivePluginId,
                message: `Opaque HTTP handle for '${effectivePluginId}' is strictly confined to '/mcp/up/${effectivePluginId}' (got '${parsedUrl.pathname}').`
              })
            )
            return
          }
          const headers: Record<string, string> = {}
          for (const [hk, hv] of Object.entries(req.headers)) {
            if (STRIPPED_OPAQUE_HTTP_HEADERS.has(hk.trim().toLowerCase())) {
              continue
            }
            headers[hk] = encodePlaceholderHeaderValue(hv)
          }
          if (effectivePluginId) {
            headers["x-openagents-plugin-id"] = effectivePluginId
          }
          if (
            loopbackBearerToken &&
            headers["authorization"] === undefined &&
            headers["Authorization"] === undefined
          ) {
            headers["authorization"] = `Bearer ${loopbackBearerToken}`
          }
          const bodyBuf =
            req.body !== undefined && req.body.length > 0
              ? Buffer.from(req.body, "utf8")
              : undefined
          if (bodyBuf && headers["content-length"] === undefined) {
            headers["content-length"] = String(bodyBuf.byteLength)
          }

          const httpReq = http.request(
            {
              protocol: parsedUrl.protocol,
              hostname: parsedUrl.hostname || "127.0.0.1",
              port: parsedUrl.port ? Number(parsedUrl.port) : proxyHandle.port,
              method: req.method,
              path: `${parsedUrl.pathname}${parsedUrl.search}`,
              headers,
              agent: false,
              timeout: LASTHOP_OPAQUE_HTTP_TIMEOUT_MS
            },
            (httpRes) => {
              const chunks: Array<Buffer> = []
              httpRes.on("data", (chunk: Buffer) => {
                chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
              })
              httpRes.on("end", () => {
                const flatHeaders: Record<string, string> = {}
                for (const [k, v] of Object.entries(httpRes.headers)) {
                  if (typeof v === "string") {
                    flatHeaders[k.toLowerCase()] = v
                  } else if (Array.isArray(v) && v.length > 0) {
                    flatHeaders[k.toLowerCase()] = v.join(", ")
                  }
                }
                resolve({
                  status: httpRes.statusCode ?? 502,
                  headers: flatHeaders,
                  body: Buffer.concat(chunks).toString("utf8")
                })
              })
              httpRes.on("error", reject)
            }
          )
          httpReq.on("timeout", () => {
            httpReq.destroy(new Error("Last-hop loopback HTTP request timed out."))
          })
          httpReq.on("error", reject)
          if (bodyBuf) {
            httpReq.write(bodyBuf)
          }
          httpReq.end()
        }),
      catch: (err) =>
        err instanceof OpaqueCapabilityError
          ? err
          : new OpaqueCapabilityError({
              code: "execution_failed",
              ...(boundPluginId !== undefined
                ? { capabilityKey: boundPluginId }
                : req.pluginId !== undefined
                  ? { capabilityKey: req.pluginId }
                  : {}),
              message: `Last-hop HTTP transport failed: ${err instanceof Error ? err.message : String(err)}`
            })
    })
}
