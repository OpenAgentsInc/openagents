// Firm reason: 1 (Consent-gated Local -> Pro selective sync promotion routes #14462 Wave T4).
import crypto from "node:crypto"
import { Effect, Schema } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import {
  admitSyncPromotion,
  OA_SCHEMA_SYNC_PROMOTE,
  SyncScopeKindSchema,
  type SyncPromotionVerdict,
  type SyncScopeKind
} from "@openagentsinc/shared/mode.ts"
import { Auth, AuthError } from "../Auth.ts"
import { declareRoute, type DeclaredRouteSpec } from "./routeAuth.ts"

const ROUTE_SYNC_PROMOTE: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/sync/promote",
  authScope: "authenticated",
  summary: "Promote explicitly consented Local items to Pro cloud storage with secret-scan and local-only enforcement"
}

const ROUTE_LIST_SYNC_PROMOTED: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/sync/promoted",
  authScope: "authenticated",
  summary: "List explicitly promoted Local -> Pro sync records for the signed-in account"
}

export const SYNC_PROMOTE_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = [
  ROUTE_SYNC_PROMOTE,
  ROUTE_LIST_SYNC_PROMOTED
]

const PromoteItemPayloadSchema = Schema.Struct({
  id: Schema.String,
  title: Schema.optional(Schema.String),
  content: Schema.optional(Schema.String),
  markedLocalOnly: Schema.optional(Schema.Boolean)
})

const SyncPromoteHttpBodySchema = Schema.Struct({
  schema: Schema.optional(Schema.Literal(OA_SCHEMA_SYNC_PROMOTE)),
  scopeKind: SyncScopeKindSchema,
  itemIds: Schema.Array(Schema.String),
  explicitUserConsent: Schema.Boolean,
  idempotencyKey: Schema.String,
  offlineForced: Schema.optional(Schema.Boolean),
  targetProjectId: Schema.optional(Schema.String),
  items: Schema.optional(Schema.Array(PromoteItemPayloadSchema))
})

const SECRET_PATTERNS: ReadonlyArray<{ readonly label: string; readonly re: RegExp }> = [
  { label: "openai_key", re: /\bsk-[A-Za-z0-9_-]{16,}\b/ },
  { label: "stripe_key", re: /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b/ },
  { label: "github_pat", re: /\b(?:ghp|gho|ghu|ghs|github_pat)_[A-Za-z0-9_]{16,}\b/ },
  { label: "aws_access_key", re: /\bAKIA[0-9A-Z]{16}\b/ },
  { label: "private_key_pem", re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/ },
  { label: "nostr_nsec", re: /\bnsec1[02-9ac-hj-np-z]{20,}\b/ }
]

export function detectSecretInSyncPayload(text: string): string | null {
  for (const pat of SECRET_PATTERNS) {
    if (pat.re.test(text)) return pat.label
  }
  return null
}

export interface PromotedItemResult {
  readonly itemId: string
  readonly scopeKind: SyncScopeKind
  readonly verdict: SyncPromotionVerdict
  readonly promoted: boolean
  readonly reason?: string | undefined
}

export interface SyncPromoteReceipt {
  readonly schema: typeof OA_SCHEMA_SYNC_PROMOTE
  readonly ok: boolean
  readonly promotionId: string
  readonly idempotencyKey: string
  readonly scopeKind: SyncScopeKind
  readonly promotedCount: number
  readonly skippedCount: number
  readonly results: ReadonlyArray<PromotedItemResult>
  readonly createdMs: number
}

export interface PromotedSyncRecord {
  readonly accountId: string
  readonly itemId: string
  readonly scopeKind: SyncScopeKind
  readonly title: string
  readonly content: string
  readonly targetProjectId: string | null
  readonly promotionId: string
  readonly promotedMs: number
}

export interface SyncPromoteMemoryStore {
  readonly getReceipt: (accountId: string, idempotencyKey: string) => SyncPromoteReceipt | null
  readonly saveReceipt: (accountId: string, receipt: SyncPromoteReceipt) => void
  readonly upsertRecord: (record: PromotedSyncRecord) => void
  readonly listRecords: (accountId: string, scopeKind?: SyncScopeKind) => ReadonlyArray<PromotedSyncRecord>
}

export function createSyncPromoteMemoryStore(): SyncPromoteMemoryStore {
  const receiptsByAccount = new Map<string, Map<string, SyncPromoteReceipt>>()
  const recordsByAccount = new Map<string, Map<string, PromotedSyncRecord>>()

  return {
    getReceipt: (accountId, idempotencyKey) =>
      receiptsByAccount.get(accountId)?.get(idempotencyKey) ?? null,
    saveReceipt: (accountId, receipt) => {
      let m = receiptsByAccount.get(accountId)
      if (!m) {
        m = new Map()
        receiptsByAccount.set(accountId, m)
      }
      m.set(receipt.idempotencyKey, receipt)
    },
    upsertRecord: (record) => {
      let m = recordsByAccount.get(record.accountId)
      if (!m) {
        m = new Map()
        recordsByAccount.set(record.accountId, m)
      }
      m.set(`${record.scopeKind}:${record.itemId}`, record)
    },
    listRecords: (accountId, scopeKind) => {
      const items = [...(recordsByAccount.get(accountId)?.values() ?? [])].sort(
        (a, b) => b.promotedMs - a.promotedMs
      )
      return scopeKind ? items.filter((r) => r.scopeKind === scopeKind) : items
    }
  }
}

const sharedSyncPromoteStore = createSyncPromoteMemoryStore()

const jsonResponse = (
  body: unknown,
  status = 200
): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  HttpServerResponse.json(body, {
    status,
    headers: { "cache-control": "no-store" }
  }).pipe(Effect.orDie)

export const makeSyncPromoteRoutes = (
  store: SyncPromoteMemoryStore = sharedSyncPromoteStore
) =>
  HttpRouter.addAll(
    Effect.gen(function*() {
      const auth = yield* Auth

      const resolvePrincipal = (request: HttpServerRequest.HttpServerRequest) =>
        auth.resolveHeaders(
          request.headers as Record<string, string | undefined>,
          request.method
        )

      return [
        declareRoute(
          ROUTE_SYNC_PROMOTE,
          (request: HttpServerRequest.HttpServerRequest) =>
            Effect.gen(function*() {
              const principal = yield* resolvePrincipal(request)
              const raw = yield* request.json.pipe(Effect.catch(() => Effect.succeed(null)))
              const parsed = Schema.decodeUnknownOption(SyncPromoteHttpBodySchema)(raw)
              if (parsed._tag === "None") {
                return yield* jsonResponse(
                  {
                    ok: false,
                    error:
                      "Expected { scopeKind, itemIds, explicitUserConsent, idempotencyKey }."
                  },
                  400
                )
              }
              const body = parsed.value
              const idempotencyKey = body.idempotencyKey.trim()
              if (!idempotencyKey) {
                return yield* jsonResponse({ ok: false, error: "idempotencyKey is required." }, 400)
              }

              if (!body.explicitUserConsent) {
                return yield* jsonResponse(
                  {
                    ok: false,
                    verdict: "deny_consent",
                    error:
                      "Explicit user consent is required before promoting Local items to Pro cloud sync."
                  },
                  400
                )
              }

              if (body.offlineForced === true) {
                return yield* jsonResponse(
                  {
                    ok: false,
                    verdict: "deny_mode",
                    error: "Sync promotion is blocked while offlineForced is enabled."
                  },
                  403
                )
              }

              const existing = store.getReceipt(principal.accountId, idempotencyKey)
              if (existing) {
                return yield* jsonResponse({ ...existing, replayed: true })
              }

              const payloadById = new Map(
                (body.items ?? []).map((item) => [item.id, item] as const)
              )
              const uniqueIds = [...new Set(body.itemIds.map((id) => id.trim()).filter(Boolean))]
              if (uniqueIds.length === 0) {
                return yield* jsonResponse(
                  { ok: false, error: "At least one itemId is required for selective promotion." },
                  400
                )
              }

              const promotionId = `prom_${crypto.randomUUID().slice(0, 12)}`
              const nowMs = Date.now()
              const results: Array<PromotedItemResult> = []
              let promotedCount = 0
              let skippedCount = 0

              for (const itemId of uniqueIds) {
                const payload = payloadById.get(itemId)
                const textToScan = `${payload?.title ?? ""}\n${payload?.content ?? ""}`
                const secretHit = detectSecretInSyncPayload(textToScan)
                const verdict = admitSyncPromotion({
                  track: "pro",
                  offlineForced: false,
                  explicitUserConsent: body.explicitUserConsent,
                  itemMarkedLocalOnly: payload?.markedLocalOnly === true,
                  secretScanClean: secretHit === null,
                  scopeKind: body.scopeKind
                })
                if (verdict !== "allow") {
                  skippedCount += 1
                  results.push({
                    itemId,
                    scopeKind: body.scopeKind,
                    verdict,
                    promoted: false,
                    reason: secretHit ? `secret_detected:${secretHit}` : verdict
                  })
                  continue
                }
                promotedCount += 1
                store.upsertRecord({
                  accountId: principal.accountId,
                  itemId,
                  scopeKind: body.scopeKind,
                  title: payload?.title?.trim() || itemId,
                  content: payload?.content ?? "",
                  targetProjectId: body.targetProjectId?.trim() || null,
                  promotionId,
                  promotedMs: nowMs
                })
                results.push({
                  itemId,
                  scopeKind: body.scopeKind,
                  verdict: "allow",
                  promoted: true
                })
              }

              const receipt: SyncPromoteReceipt = {
                schema: OA_SCHEMA_SYNC_PROMOTE,
                ok: promotedCount > 0,
                promotionId,
                idempotencyKey,
                scopeKind: body.scopeKind,
                promotedCount,
                skippedCount,
                results,
                createdMs: nowMs
              }
              store.saveReceipt(principal.accountId, receipt)
              return yield* jsonResponse(receipt, promotedCount > 0 ? 200 : 422)
            }).pipe(
              Effect.catch((err) => {
                if (err instanceof AuthError) {
                  return jsonResponse({ ok: false, error: err.message }, err.status)
                }
                return jsonResponse({ ok: false, error: String(err) }, 500)
              })
            )
        ),

        declareRoute(
          ROUTE_LIST_SYNC_PROMOTED,
          (request: HttpServerRequest.HttpServerRequest) =>
            Effect.gen(function*() {
              const principal = yield* resolvePrincipal(request)
              const url = new URL(request.url, "http://localhost")
              const rawScope = url.searchParams.get("scope")
              const parsedScope = rawScope
                ? Schema.decodeUnknownOption(SyncScopeKindSchema)(rawScope)
                : null
              const scope = parsedScope && parsedScope._tag === "Some" ? parsedScope.value : undefined
              const items = store.listRecords(principal.accountId, scope)
              return yield* jsonResponse({
                ok: true,
                count: items.length,
                items
              })
            }).pipe(
              Effect.catch((err) => {
                if (err instanceof AuthError) {
                  return jsonResponse({ ok: false, error: err.message }, err.status)
                }
                return jsonResponse({ ok: false, error: String(err) }, 500)
              })
            )
        )
      ]
    })
  )

export const SyncPromoteRoutes = makeSyncPromoteRoutes()
