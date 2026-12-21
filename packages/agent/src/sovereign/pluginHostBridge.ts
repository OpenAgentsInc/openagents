import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { scrubHostPathsForGuest } from "../plugin/opaqueHandles.ts"
import {
  DEFAULT_SOVEREIGN_RELAY_URLS,
  MultiRelayPool,
  NIP65_KIND_RELAY_LIST,
  NIP_VAULT_SEED_KIND,
  probeRelayHealth,
  type Nip65RelayEntry
} from "./multiRelayPool.ts"
import { SOV_KIND_PROFILE } from "./policyTreasurySigner.ts"
import { SovereignCoreEngine, type SovereignBitcoinNetwork } from "./sovereignCoreWasm.ts"
import {
  NIP89_KIND_HANDLER_INFO,
  spawnSovereignAgent,
  validateSpawnManifestOrThrow,
  type SovereignSpawnManifest
} from "./sovereignDiscoveryAndSpawning.ts"
import * as Effect from "effect/Effect"

export const SOVEREIGN_PLUGIN_ID = "psionic/oa-sovereign" as const
export const SOVEREIGN_RELAY_HEALTH_TOOL_NAME = "sovereign_relay_health" as const
export const SOVEREIGN_DISCOVER_AGENTS_TOOL_NAME = "sovereign_discover_agents" as const
export const SOVEREIGN_CONSULT_AGENT_TOOL_NAME = "sovereign_consult_agent" as const
export const SOVEREIGN_SPAWN_AGENT_TOOL_NAME = "sovereign_spawn_agent" as const
export const SOVEREIGN_X402_QUOTE_TOOL_NAME = "sovereign_x402_quote" as const

const NIP98_HTTP_AUTH_KIND = 27235
const SOV_KIND_TREASURY = 38004
const SENSITIVE_CRED_RE =
  /\b(?:nsec1[a-z0-9]{20,}|xprv[a-zA-Z0-9]{20,}|oasovshare1[a-zA-Z0-9_-]{16,})\b/g

function scrubSovereignSecrets<T>(value: T, cwd: string): T {
  const pathScrubbed = scrubHostPathsForGuest(value, cwd)
  const raw = JSON.stringify(pathScrubbed)
  if (!raw) return pathScrubbed
  const redacted = raw.replace(SENSITIVE_CRED_RE, "[REDACTED_SOVEREIGN_SECRET]")
  return JSON.parse(redacted) as T
}

function asRecord(v: unknown): Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {}
}

export interface SovereignHostBridgeOptions {
  readonly getCwd: () => string
  readonly defaultRelayUrls?: ReadonlyArray<string> | undefined
  readonly getFetchImpl?: (() => typeof fetch | undefined) | undefined
}

export function executeSovereignHostToolEffect(
  toolName: string,
  rawArgs: unknown,
  callerPluginId: string,
  options: SovereignHostBridgeOptions
): Effect.Effect<unknown, string> {
  return Effect.gen(function* () {
    if (!callerPluginId.startsWith(SOVEREIGN_PLUGIN_ID)) {
      return yield* Effect.fail(`Unauthorized caller '${callerPluginId}' for psionic_host.${toolName}.`)
    }
    const args = asRecord(rawArgs)
    const cwd = options.getCwd()
    const relayUrls =
      Array.isArray(args["relayUrls"]) && args["relayUrls"].length > 0
        ? args["relayUrls"].filter((u): u is string => typeof u === "string" && u.trim().length > 0)
        : [...(options.defaultRelayUrls ?? DEFAULT_SOVEREIGN_RELAY_URLS)]

    switch (toolName) {
      case SOVEREIGN_RELAY_HEALTH_TOOL_NAME: {
        const timeoutMs =
          typeof args["timeoutMs"] === "number" && Number.isFinite(args["timeoutMs"])
            ? Math.max(250, Math.min(15_000, Math.floor(args["timeoutMs"])))
            : 4_500
        const skipNip11 = args["skipNip11"] === true
        const writeQuorum =
          typeof args["writeQuorum"] === "number" && Number.isInteger(args["writeQuorum"])
            ? Math.max(1, Math.min(8, args["writeQuorum"]))
            : 2
        const probes = yield* Effect.tryPromise({
          try: () =>
            Promise.all(relayUrls.map((url) => probeRelayHealth(url, { timeoutMs, skipNip11 }))),
          catch: (err) => (err instanceof Error ? err.message : String(err))
        })
        const healthy = probes.filter((p) => p.healthy)
        const independentHealthy = healthy.filter((p) => !p.isOpenAgentsRelay)
        return scrubSovereignSecrets(
          {
            ok: true,
            relayCount: probes.length,
            healthyCount: healthy.length,
            independentHealthyCount: independentHealthy.length,
            effectiveWriteQuorum: Math.min(writeQuorum, Math.max(1, healthy.length)),
            singlePointOfFailureEliminated: independentHealthy.length >= 1,
            relays: probes
          },
          cwd
        )
      }

      case SOVEREIGN_DISCOVER_AGENTS_TOOL_NAME: {
        const limit =
          typeof args["limit"] === "number" && Number.isInteger(args["limit"])
            ? Math.max(1, Math.min(100, args["limit"]))
            : 20
        const roleFilter = typeof args["role"] === "string" ? args["role"].trim().toLowerCase() : ""
        const pubkeys = Array.isArray(args["pubkeys"])
          ? args["pubkeys"].filter((p): p is string => typeof p === "string" && /^[0-9a-f]{64}$/i.test(p))
          : undefined

        const discovered = yield* Effect.tryPromise({
          try: async () => {
            const core = SovereignCoreEngine.loadSync()
            const pool = await MultiRelayPool.connect({
              relayUrls,
              core,
              writeQuorum: 1,
              connectTimeoutMs: 4_000
            })
            try {
              const events = await pool.queryEvents(
                [
                  {
                    kinds: [
                      SOV_KIND_PROFILE,
                      NIP65_KIND_RELAY_LIST,
                      NIP89_KIND_HANDLER_INFO
                    ],
                    ...(pubkeys && pubkeys.length > 0 ? { authors: pubkeys } : {}),
                    limit: limit * 4
                  },
                  {
                    kinds: [SOV_KIND_TREASURY],
                    ...(pubkeys && pubkeys.length > 0 ? { "#p": pubkeys } : {}),
                    limit: limit * 4
                  }
                ],
                4_500
              )
              const byPubkey = new Map<
                string,
                {
                  pubkeyHex: string
                  hasProfile: boolean
                  name?: string
                  role?: string
                  about?: string
                  taprootAddress?: string
                  sparkAddress?: string
                  balanceSats?: number
                  nip65Relays: Array<string>
                  eventIds: Array<string>
                }
              >()
              for (const ev of events) {
                if (ev.kind === NIP_VAULT_SEED_KIND) continue
                let targetPubkey = ev.pubkey
                let treasuryParsed: Record<string, unknown> | undefined
                if (ev.kind === SOV_KIND_TREASURY) {
                  try {
                    treasuryParsed = JSON.parse(ev.content) as Record<string, unknown>
                    if (
                      typeof treasuryParsed["agentPubkeyHex"] === "string" &&
                      /^[0-9a-f]{64}$/i.test(treasuryParsed["agentPubkeyHex"])
                    ) {
                      targetPubkey = treasuryParsed["agentPubkeyHex"]
                    }
                  } catch (err) {
                    recordNonFatalError("sovereign/pluginHostBridge", err, "parse-treasury-json")
                  }
                }
                const cur = byPubkey.get(targetPubkey) ?? {
                  pubkeyHex: targetPubkey,
                  hasProfile: false,
                  nip65Relays: [],
                  eventIds: []
                }
                cur.eventIds.push(ev.id)
                if (ev.kind === SOV_KIND_PROFILE) {
                  cur.hasProfile = true
                  try {
                    const parsed = JSON.parse(ev.content) as Record<string, unknown>
                    if (typeof parsed["name"] === "string") cur.name = parsed["name"]
                    if (typeof parsed["role"] === "string") cur.role = parsed["role"]
                    if (typeof parsed["about"] === "string") cur.about = parsed["about"]
                    if (typeof parsed["taprootAddress"] === "string")
                      cur.taprootAddress = parsed["taprootAddress"]
                    if (typeof parsed["sparkAddress"] === "string")
                      cur.sparkAddress = parsed["sparkAddress"]
                  } catch (err) {
                    recordNonFatalError("sovereign/pluginHostBridge", err, "parse-profile-json")
                  }
                } else if (ev.kind === NIP89_KIND_HANDLER_INFO) {
                  cur.hasProfile = true
                } else if (ev.kind === SOV_KIND_TREASURY) {
                  if (treasuryParsed && typeof treasuryParsed["balanceSats"] === "number") {
                    cur.balanceSats = treasuryParsed["balanceSats"]
                  }
                } else if (ev.kind === NIP65_KIND_RELAY_LIST) {
                  for (const tag of ev.tags) {
                    if (
                      tag[0] === "r" &&
                      typeof tag[1] === "string" &&
                      !cur.nip65Relays.includes(tag[1])
                    ) {
                      cur.nip65Relays.push(tag[1])
                    }
                  }
                }
                byPubkey.set(targetPubkey, cur)
              }
              const list = [...byPubkey.values()].filter(
                (a) => a.hasProfile && (roleFilter ? (a.role ?? "").toLowerCase().includes(roleFilter) : true)
              )
              return {
                ok: true,
                protocol: "NIP-SOV + NIP-65 + NIP-89",
                healthyRelays: pool.activeRelayUrls,
                 ...(roleFilter ? { roleFilter } : {}),
                agentCount: list.slice(0, limit).length,
                agents: list.slice(0, limit)
              }
            } finally {
              pool.close()
            }
          },
          catch: (err) => (err instanceof Error ? err.message : String(err))
        })
        return scrubSovereignSecrets(discovered, cwd)
      }

      case SOVEREIGN_CONSULT_AGENT_TOOL_NAME: {
        const targetAgent = typeof args["targetAgent"] === "string" ? args["targetAgent"].trim() : ""
        const prompt = typeof args["prompt"] === "string" ? args["prompt"].trim() : ""
        const maxBidSats = typeof args["maxBidSats"] === "number" ? Math.floor(args["maxBidSats"]) : 0
        if (!targetAgent || !prompt) {
          return yield* Effect.fail("sovereign_consult_agent requires 'targetAgent' and 'prompt'.")
        }
        const probes = yield* Effect.tryPromise({
          try: () =>
            Promise.all(
              relayUrls.slice(0, 4).map((u) => probeRelayHealth(u, { timeoutMs: 3_500, skipNip11: true }))
            ),
          catch: (err) => (err instanceof Error ? err.message : String(err))
        })
        const reachable = probes.filter((p) => p.healthy).map((p) => p.relayUrl)
        return scrubSovereignSecrets(
          {
            ok: true,
            transport: "nostr-3188-nip44-v2",
            targetAgent,
            maxBidSats,
            reachableRelays: reachable,
            quorumReady: reachable.length >= 1,
            promptDigestChars: prompt.length
          },
          cwd
        )
      }

      case SOVEREIGN_SPAWN_AGENT_TOOL_NAME: {
        const name = typeof args["name"] === "string" ? args["name"].trim() : ""
        const role = typeof args["role"] === "string" ? args["role"].trim() : ""
        const mission = typeof args["mission"] === "string" ? args["mission"].trim() : ""
        const about =
          typeof args["about"] === "string" && args["about"].trim() ? args["about"].trim() : mission
        const deliverableSchema =
          typeof args["deliverableSchema"] === "string" && args["deliverableSchema"].trim()
            ? args["deliverableSchema"].trim()
            : "openagents.sovereign.deliverable.v1"
        const capabilityId =
          typeof args["capabilityId"] === "string" && args["capabilityId"].trim()
            ? args["capabilityId"].trim()
            : `openagents.sovereign.${name.toLowerCase().replace(/[^a-z0-9-]+/g, "-")}`
        const allowanceSats =
          typeof args["allowanceSats"] === "number" ? Math.floor(args["allowanceSats"]) : 1_000
        const perOperationCapSats =
          typeof args["perOperationCapSats"] === "number"
            ? Math.floor(args["perOperationCapSats"])
            : 250
        const seedCapitalSats =
          typeof args["seedCapitalSats"] === "number"
            ? Math.max(0, Math.floor(args["seedCapitalSats"]))
            : 0
        const maxConsecutiveFailures =
          typeof args["maxConsecutiveFailures"] === "number"
            ? Math.floor(args["maxConsecutiveFailures"])
            : 3
        const network: SovereignBitcoinNetwork =
          args["network"] === "mainnet" ? "mainnet" : "regtest"
        const dryRun = args["dryRun"] === true || network === "mainnet"

        const manifest: SovereignSpawnManifest = {
          name,
          role,
          about,
          mission,
          deliverableSchema,
          goals: [mission],
          offering: {
            offerSlug: `${name.toLowerCase().replace(/[^a-z0-9-]+/g, "-")}-v1`,
            capabilityId,
            summary: mission,
            priceHintMsat: perOperationCapSats * 1_000,
            domainProfiles: [deliverableSchema],
            paymentProfiles: ["spark-l2", "x402-nip98"],
            categories: [role]
          },
          heartbeatSeconds: 300,
          ttlSeconds: 86_400 * 7,
          maxConsecutiveFailures,
          seedCapitalSats,
          policy: (() => {
            const nowSec = Math.floor(Date.now() / 1_000)
            return {
              allowanceSats,
              perOperationCapSats,
              feeCeilingSats: Math.min(25, Math.max(1, perOperationCapSats)),
              reserveFloorSats: 0,
              warnAtBps: 7_500,
              conserveAtBps: 9_000,
              startsAtSec: nowSec,
              expiresAtSec: nowSec + 86_400 * 7
            }
          })()
        }

        yield* Effect.try({
          try: () => validateSpawnManifestOrThrow(manifest),
          catch: (err) => (err instanceof Error ? err.message : String(err))
        })

        if (dryRun) {
          return scrubSovereignSecrets(
            {
              ok: true,
              mode: "validated_dry_run",
              lineageSchema: "openagents.sovereign-lineage.v1",
              threshold: "2-of-3 FROST",
              name: manifest.name,
              role: manifest.role,
              network,
              allowanceSats,
              perOperationCapSats,
              relayUrls
            },
            cwd
          )
        }

        const spawned = yield* Effect.tryPromise({
          try: async () => {
            const core = SovereignCoreEngine.loadSync()
            const pool = await MultiRelayPool.connect({
              relayUrls,
              core,
              writeQuorum: Math.min(2, relayUrls.length),
              connectTimeoutMs: 5_000
            })
            try {
              const nip65Relays: ReadonlyArray<Nip65RelayEntry> = pool.activeRelayUrls.map(
                (url) => ({ url, read: true, write: true })
              )
              const res = await spawnSovereignAgent({
                relayTarget: pool,
                nip65Relays,
                manifest,
                network,
                pushToOutboxIndexers: false,
                core
              })
              res.policySigner.stop()
              return {
                ok: true,
                mode: "spawned_live",
                lineageSchema: res.lineage.schema,
                threshold: "2-of-3 FROST",
                name: manifest.name,
                role: manifest.role,
                network,
                npub: res.bundle.npub,
                agentPubkeyHex: res.bundle.agentPubkeyHex,
                taprootAddress: res.bundle.taprootAddress,
                sparkAddress: res.bundle.sparkAddress ?? null,
                missionDigest: res.lineage.missionDigest,
                profileEventId: res.bundle.profileEventId,
                discovery: res.discovery
              }
            } finally {
              pool.close()
            }
          },
          catch: (err) => (err instanceof Error ? err.message : String(err))
        })
        return scrubSovereignSecrets(spawned, cwd)
      }

      case SOVEREIGN_X402_QUOTE_TOOL_NAME: {
        const endpointUrl = typeof args["endpointUrl"] === "string" ? args["endpointUrl"].trim() : ""
        const method = typeof args["method"] === "string" ? args["method"].toUpperCase() : "POST"
        const maxSats = typeof args["maxSats"] === "number" ? Math.floor(args["maxSats"]) : 500
        const fetchFn = options.getFetchImpl?.() ?? fetch
        const quote = yield* Effect.tryPromise({
          try: async () => {
            const res = await fetchFn(endpointUrl, {
              method,
              headers: {
                Accept: "application/json",
                "Content-Type": "application/json"
              },
              ...(method !== "GET" && method !== "HEAD"
                ? { body: JSON.stringify(args["body"] ?? {}) }
                : {}),
              signal: AbortSignal.timeout(8_000)
            })
            const wwwAuth =
              res.headers.get("www-authenticate") ?? res.headers.get("x-payment-required") ?? ""
            const text = await res.text().catch(() => "")
            let parsedBody: unknown = text.slice(0, 512)
            try {
              parsedBody = JSON.parse(text)
            } catch (err) {
              recordNonFatalError("sovereign/pluginHostBridge", err, "parse-x402-body")
            }
            const rec = asRecord(parsedBody)
            const priceSats =
              typeof rec["priceSats"] === "number"
                ? rec["priceSats"]
                : typeof rec["amountSats"] === "number"
                  ? rec["amountSats"]
                  : null
            return {
              ok: true,
              httpStatus: res.status,
              paymentRequired: res.status === 402,
              authKind: NIP98_HTTP_AUTH_KIND,
              settlementProtocol: "x402-spark-l2",
              endpointUrl,
              maxSats,
              withinBudget: priceSats === null ? true : priceSats <= maxSats,
              priceSats,
              challengeHeader: wwwAuth.slice(0, 256),
              challenge: parsedBody
            }
          },
          catch: (err) => (err instanceof Error ? err.message : String(err))
        })
        return scrubSovereignSecrets(quote, cwd)
      }

      default:
        return yield* Effect.fail(`Unknown sovereign host capability '${toolName}'.`)
    }
  })
}
