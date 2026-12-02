import { Query } from "effect/ui"
import { Effect, Layer, Schema, Stream } from "effect"
import refs from "../../../confect/_generated/refs.ts"
import {
  makeManagedProviderAccount,
  MANAGED_PROVIDER_ACCOUNT_ID,
  ProviderAccountsListResult,
  type ProviderAccountPublic
} from "@openagentsinc/shared/provider-accounts.ts"
import { ConvexBrowserClient } from "../services/ConvexClientLayer.ts"
import { invokeDesktopRpcEffect } from "../services/DesktopBridge.ts"

export const ProviderAccountsTag = Query.Tag("openagents/ProviderAccounts")

export const ProviderAccountQueryError = Schema.TaggedStruct("ProviderAccountQueryError", {
  message: Schema.String
})
export type ProviderAccountQueryError = typeof ProviderAccountQueryError.Type

const toQueryError = (err: unknown): ProviderAccountQueryError => ({
  _tag: "ProviderAccountQueryError",
  message: err instanceof Error ? err.message : String(err)
})

const ensureManagedPresent = (
  accounts: ReadonlyArray<ProviderAccountPublic>,
  fallbackAccountId = "local"
): ReadonlyArray<ProviderAccountPublic> => {
  const hasManaged = accounts.some(
    (a) =>
      a.providerAccountId === MANAGED_PROVIDER_ACCOUNT_ID ||
      a.authKind === "managed_credits"
  )
  return hasManaged
    ? accounts
    : [makeManagedProviderAccount(fallbackAccountId, Date.now()), ...accounts]
}

const normalizeRawAccount = (raw: unknown): ProviderAccountPublic | null => {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const provider = r["provider"]
  const authKind = r["authKind"]
  const executionScope = r["executionScope"]
  const status = r["status"]
  const providerAccountId =
    typeof r["providerAccountId"] === "string" ? r["providerAccountId"].trim() : ""
  if (
    providerAccountId.length === 0 ||
    (provider !== "anthropic" &&
      provider !== "openai" &&
      provider !== "google" &&
      provider !== "openagents") ||
    (authKind !== "oauth_subscription" &&
      authKind !== "api_key" &&
      authKind !== "setup_token" &&
      authKind !== "vertex_adc" &&
      authKind !== "local_cli_discovered" &&
      authKind !== "managed_credits") ||
    (executionScope !== "cloud_and_local" &&
      executionScope !== "local_only" &&
      executionScope !== "cloud_only") ||
    (status !== "connected" &&
      status !== "needs_reauth" &&
      status !== "rate_limited" &&
      status !== "error" &&
      status !== "disconnected")
  ) {
    return null
  }
  const backend =
    r["backend"] === "first_party" || r["backend"] === "bedrock" || r["backend"] === "vertex"
      ? r["backend"]
      : undefined
  const models = Array.isArray(r["availableModels"])
    ? r["availableModels"].filter(
        (m): m is ProviderAccountPublic["availableModels"][number] =>
          typeof m === "object" &&
          m !== null &&
          typeof (m as Record<string, unknown>)["id"] === "string" &&
          typeof (m as Record<string, unknown>)["label"] === "string" &&
          typeof (m as Record<string, unknown>)["supportsEffort"] === "boolean" &&
          typeof (m as Record<string, unknown>)["supportsPlan"] === "boolean" &&
          typeof (m as Record<string, unknown>)["supportsVision"] === "boolean" &&
          typeof (m as Record<string, unknown>)["contextWindow"] === "number"
      )
    : []

  return {
    providerAccountId,
    accountId: typeof r["accountId"] === "string" ? r["accountId"] : "local",
    ...(typeof r["teamId"] === "string" && r["teamId"].length > 0 ? { teamId: r["teamId"] } : {}),
    provider,
    label: typeof r["label"] === "string" ? r["label"] : provider,
    authKind,
    ...(backend !== undefined ? { backend } : {}),
    executionScope: authKind === "local_cli_discovered" ? "local_only" : executionScope,
    ...(typeof r["desktopHostId"] === "string" && r["desktopHostId"].length > 0
      ? { desktopHostId: r["desktopHostId"] }
      : {}),
    ...(typeof r["desktopHostLabel"] === "string" && r["desktopHostLabel"].length > 0
      ? { desktopHostLabel: r["desktopHostLabel"] }
      : {}),
    ...(typeof r["hostOnline"] === "boolean" ? { hostOnline: r["hostOnline"] } : {}),
    identitySummary: typeof r["identitySummary"] === "string" ? r["identitySummary"] : "",
    availableModels: models,
    status,
    ...(typeof r["statusDetail"] === "string" && r["statusDetail"].length > 0
      ? { statusDetail: r["statusDetail"] }
      : {}),
    ...(typeof r["resetAtMs"] === "number" ? { resetAtMs: r["resetAtMs"] } : {}),
    updatedMs: typeof r["updatedMs"] === "number" ? r["updatedMs"] : Date.now()
  }
}

export const fetchProviderAccountsRest = (
  teamId?: string | null
): Effect.Effect<ProviderAccountsListResult, ProviderAccountQueryError> =>
  Effect.tryPromise({
    try: async () => {
      const cleanTeam = (teamId ?? "").trim()
      const url =
        cleanTeam.length > 0
          ? `/api/provider-accounts?teamId=${encodeURIComponent(cleanTeam)}`
          : "/api/provider-accounts"
      const res = await fetch(url, {
        method: "GET",
        headers: { accept: "application/json" },
        credentials: "same-origin",
        cache: "no-store"
      })
      if (!res.ok) {
        const errPayload = (await res.json().catch(() => null)) as { error?: string } | null
        throw new Error(
          errPayload?.error || `Failed to load connected accounts (HTTP ${res.status}).`
        )
      }
      const data = (await res.json()) as {
        readonly accounts?: ReadonlyArray<unknown>
        readonly checkedAtMs?: number
      }
      const parsed = (Array.isArray(data.accounts) ? data.accounts : [])
        .map(normalizeRawAccount)
        .filter((a): a is ProviderAccountPublic => a !== null)
      return {
        accounts: [...ensureManagedPresent(parsed)],
        checkedAtMs:
          typeof data.checkedAtMs === "number" && Number.isFinite(data.checkedAtMs)
            ? data.checkedAtMs
            : Date.now()
      }
    },
    catch: toQueryError
  })

export class ProviderAccountsQuery extends Query.StreamService<ProviderAccountsQuery>()(
  "openagents/ProviderAccountsQuery",
  {
    args: {
      refresh: Schema.Number,
      teamId: Schema.optional(Schema.NullOr(Schema.String))
    },
    success: ProviderAccountsListResult,
    error: ProviderAccountQueryError,
    tags: [ProviderAccountsTag],
    idleTimeToLive: "0 millis"
  }
) {
  static readonly layerBrowser = this.toLayer(({ teamId }) =>
    Stream.fromEffect(fetchProviderAccountsRest(teamId))
  )

  static readonly layerConvex: Layer.Layer<
    ProviderAccountsQuery,
    never,
    ConvexBrowserClient
  > = this.toLayer(
    Effect.gen(function*() {
      const convex = yield* ConvexBrowserClient
      return ({ teamId }) => {
        const cleanTeam = (teamId ?? "").trim()
        return Stream.unwrap(
          Effect.gen(function*() {
            const conn = yield* convex.getClient()
            if (conn === null) {
              return Stream.fromEffect(fetchProviderAccountsRest(cleanTeam || null))
            }
            return conn.client
              .reactiveQuery(refs.public.providerAccounts.list, {
                ...(cleanTeam.length > 0 ? { teamId: cleanTeam } : {})
              })
              .pipe(
                Stream.map((docs): ProviderAccountsListResult => {
                  const normalized = docs
                    .map(normalizeRawAccount)
                    .filter((a): a is ProviderAccountPublic => a !== null)
                  return {
                    accounts: [...ensureManagedPresent(normalized, conn.accountId)],
                    checkedAtMs: Date.now()
                  }
                }),
                Stream.orElseIfEmpty(() =>
                  Stream.fromEffect(fetchProviderAccountsRest(cleanTeam || null))
                ),
                Stream.catch(() =>
                  Stream.fromEffect(fetchProviderAccountsRest(cleanTeam || null))
                )
              )
          })
        )
      }
    })
  )

  /**
   * Real Desktop layer (ZERO `.layerSsr` stub): fetches cloud-synced connected accounts
   * from `/api/provider-accounts` AND merges optional passive local workstation accounts
   * reported by `DesktopBridge` (`providers.listAccounts`).
   */
  static readonly layerDesktop = this.toLayer(({ teamId }) =>
    Stream.fromEffect(
      Effect.gen(function*() {
        const [restRes, localRes] = yield* Effect.all([
          fetchProviderAccountsRest(teamId).pipe(Effect.orElseSucceed(() => null)),
          invokeDesktopRpcEffect<{ readonly accounts?: ReadonlyArray<unknown> }>(
            "providers.listAccounts",
            {}
          ).pipe(Effect.orElseSucceed(() => null))
        ])

        const merged = new Map<string, ProviderAccountPublic>()
        for (const acc of restRes?.accounts ?? []) {
          merged.set(acc.providerAccountId, acc)
        }
        for (const raw of localRes?.accounts ?? []) {
          const parsed = normalizeRawAccount(raw)
          if (parsed && !merged.has(parsed.providerAccountId)) {
            merged.set(parsed.providerAccountId, {
              ...parsed,
              hostOnline: true
            })
          }
        }

        const list = ensureManagedPresent(Array.from(merged.values()), "desktop")
        return {
          accounts: [...list],
          checkedAtMs: restRes?.checkedAtMs ?? Date.now()
        }
      })
    )
  )

  /**
   * Reactive Desktop layer: subscribes to cloud-synced provider accounts via Convex
   * `providerAccounts:list` (falling back gracefully to `/api/provider-accounts` REST
   * when Convex is unavailable, and swallowing offline/unauthenticated cloud errors)
   * while merging passive local workstation accounts from `DesktopBridge`
   * (`providers.listAccounts`).
   */
  static readonly layerDesktopConvex: Layer.Layer<
    ProviderAccountsQuery,
    never,
    ConvexBrowserClient
  > = this.toLayer(
    Effect.gen(function*() {
      const convex = yield* ConvexBrowserClient
      const readLocalAccounts = (): Effect.Effect<ReadonlyArray<ProviderAccountPublic>> =>
        invokeDesktopRpcEffect<{ readonly accounts?: ReadonlyArray<unknown> }>(
          "providers.listAccounts",
          {}
        ).pipe(
          Effect.map((res) =>
            (res?.accounts ?? [])
              .map(normalizeRawAccount)
              .filter((a): a is ProviderAccountPublic => a !== null)
              .map((a): ProviderAccountPublic => ({ ...a, hostOnline: true }))
          ),
          Effect.orElseSucceed((): ReadonlyArray<ProviderAccountPublic> => [])
        )

      const mergeCloudAndLocal = (
        cloudAccounts: ReadonlyArray<ProviderAccountPublic>,
        localAccounts: ReadonlyArray<ProviderAccountPublic>,
        fallbackAccountId: string,
        checkedAtMs: number
      ): ProviderAccountsListResult => {
        const merged = new Map<string, ProviderAccountPublic>()
        for (const acc of cloudAccounts) {
          merged.set(acc.providerAccountId, acc)
        }
        for (const acc of localAccounts) {
          if (!merged.has(acc.providerAccountId)) {
            merged.set(acc.providerAccountId, acc)
          }
        }
        return {
          accounts: [...ensureManagedPresent(Array.from(merged.values()), fallbackAccountId)],
          checkedAtMs
        }
      }

      const restMerged = (
        cleanTeam: string
      ): Effect.Effect<ProviderAccountsListResult> =>
        Effect.all([
          fetchProviderAccountsRest(cleanTeam || null).pipe(Effect.orElseSucceed(() => null)),
          readLocalAccounts()
        ]).pipe(
          Effect.map(([restRes, localAccounts]) =>
            mergeCloudAndLocal(
              restRes?.accounts ?? [],
              localAccounts,
              "desktop",
              restRes?.checkedAtMs ?? Date.now()
            )
          )
        )

      return ({ teamId }) => {
        const cleanTeam = (teamId ?? "").trim()
        return Stream.unwrap(
          Effect.gen(function*() {
            const conn = yield* convex.getClient()
            if (conn === null) {
              return Stream.fromEffect(restMerged(cleanTeam))
            }
            const localAccounts = yield* readLocalAccounts()
            return conn.client
              .reactiveQuery(refs.public.providerAccounts.list, {
                ...(cleanTeam.length > 0 ? { teamId: cleanTeam } : {})
              })
              .pipe(
                Stream.map((docs): ProviderAccountsListResult => {
                  const normalized = docs
                    .map(normalizeRawAccount)
                    .filter((a): a is ProviderAccountPublic => a !== null)
                  return mergeCloudAndLocal(
                    normalized,
                    localAccounts,
                    conn.accountId,
                    Date.now()
                  )
                }),
                Stream.orElseIfEmpty(() => Stream.fromEffect(restMerged(cleanTeam))),
                Stream.catch(() => Stream.fromEffect(restMerged(cleanTeam)))
              )
          })
        )
      }
    })
  )

  static readonly layerSsr = this.toLayer(() =>
    Stream.succeed({ accounts: [], checkedAtMs: 0 })
  )
}

export const ProviderAccountQueriesBrowser = ProviderAccountsQuery.layerBrowser
export const ProviderAccountQueriesConvexBrowser = ProviderAccountsQuery.layerConvex
export const ProviderAccountQueriesDesktop = ProviderAccountsQuery.layerDesktop
export const ProviderAccountQueriesDesktopConvex = ProviderAccountsQuery.layerDesktopConvex
export const ProviderAccountQueriesSsr = ProviderAccountsQuery.layerSsr
