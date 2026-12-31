/**
 * Effuse Sync LiveQuery Registry Extensions & Domain D1/D4/D7 RPC Dispatchers
 * (`accounts:*`, `teams:*`, `publicProjects:*`, `environments:*`, `github:*`,
 * `providerAccounts:*`, `agentRuntimes:*`, `desktop:*` — `#15135`, `EC-M3a`).
 */
import { randomUUID } from "node:crypto"
import { builtInEnvironments } from "@openagentsinc/shared/environments.ts"
import { parseTeamCreditAccountId, teamCreditAccountId } from "@openagentsinc/shared/credits.ts"
import { NIP_REACH_PRESENCE_TTL_MS, type DesktopHostRight } from "@openagentsinc/shared/desktop-host.ts"
import {
  type AnyLiveQueryDefinition, AuthorizationError, type BroadcastHub, type DbApi,
  LiveQuery, type LiveQueryContext, type LiveQueryInvalidatorApi
} from "@openagentsinc/server-core/server"
import { Clock, Effect, Schema } from "effect"
import { DesktopHostError } from "../DesktopHostHub.ts"
import type { EncryptionKeyServiceApi } from "../crypto/EncryptionKeyService.ts"
import {
  type BlobRegistryApi, decodeRowFromSql, desktopAuditTable, desktopExecsTable,
  desktopGrantsTable, desktopHostsTable
} from "../db/index.ts"
import { buildPublicCreditStatus } from "../lib/creditLedgerTypes.ts"
import {
  D1_LIVE_QUERIES, d1Topics, makeD1AccountsRepository, makeD1AuthRepository,
  makeD1CreditsRepository, makeD1TeamsRepository, queryAccountUsageSummary, queryNetworkUsageSummary
} from "../domains/d1-accounts-billing/index.ts"
import {
  buildEffuseSessionEventStoreApi, D2_D3_LIVE_QUERIES, extractActorAccountId,
  findAccessibleConversationDocSql, getSessionSnapshotWireSql, makeE2eeDevicesRepository,
  resolveTeamRoleSql
} from "../domains/d2-d3-e2ee-conversations/index.ts"
import {
  createD4LiveQueries, D4_MIGRATIONS, desktopExecTopic, desktopHostPendingTopic,
  desktopHostsAccountTopic, ensureDomainMigrations, makeDesktopHostEffuseCore, upsertDomainDoc
} from "../domains/d4-d6-fleet-gateway-explorer/index.ts"
import {
  D7_LIVE_QUERIES, makeAgentRuntimesRepo, makeEnvironmentsRepo, makeGitHubVaultRepo,
  makeProviderAccountsRepo, type EnvironmentSeedPreset
} from "../domains/d7-d8-agents-vaults-ops/index.ts"

export class SyncRpcHttpError extends Schema.TaggedError<SyncRpcHttpError>()("SyncRpcHttpError", {
  status: Schema.Int,
  message: Schema.String,
  errorData: Schema.optional(Schema.Unknown)
}) {}

export const enrichConversationWire = (c: Record<string, unknown>) => ({
  ...c,
  externalId: c["externalId"] ?? c["id"] ?? "",
  accountId: c["accountId"] ?? c["account"] ?? "",
  lastEventSeq: c["lastEventSeq"] ?? c["lastEventId"] ?? 0,
  createdMs: c["createdMs"] ?? c["createdAtMs"] ?? 0,
  updatedMs: c["updatedMs"] ?? c["updatedAtMs"] ?? 0
})
export const enrichEventWire = (e: Record<string, unknown>, ownerAccountId: string) => ({
  ...e,
  accountId: e["accountId"] ?? ownerAccountId,
  conversationId: e["conversationId"] ?? e["conversation"] ?? "",
  turnId: e["turnId"] ?? e["turn"] ?? "",
  createdMs: e["createdMs"] ?? e["createdAtMs"] ?? 0
})
export const enrichTurnWire = (t: Record<string, unknown>) => ({
  ...t,
  turnId: t["turnId"] ?? t["id"] ?? "",
  accountId: t["accountId"] ?? t["account"] ?? "",
  conversationId: t["conversationId"] ?? t["conversation"] ?? "",
  createdMs: t["createdMs"] ?? t["createdAtMs"] ?? 0,
  updatedMs: t["updatedMs"] ?? t["updatedAtMs"] ?? 0
})

const BUILTIN_ENV_PRESETS: ReadonlyArray<EnvironmentSeedPreset> = builtInEnvironments().map((env) => ({
  id: env.id, name: env.name, description: env.description, image: env.image,
  repos: env.repos, setupCommand: env.setupCommand, isDefault: env.isDefault, updatedMs: env.updatedAtMs
}))

const listDesktopHostSummariesSql = (db: DbApi, acct: string, nowMs: number) =>
  Effect.gen(function* () {
    const q = db.quoteIdent
    const [hostRows, grantRows] = yield* Effect.all([
      db.query<Record<string, unknown>>(`SELECT * FROM ${q("desktop_hosts")} WHERE ${q("account_id")} = ? ORDER BY ${q("last_seen_ms")} DESC`, [acct]),
      db.query<Record<string, unknown>>(`SELECT * FROM ${q("desktop_grants")} WHERE ${q("account_id")} = ?`, [acct])
    ])
    const grants = grantRows.map((r) => decodeRowFromSql<Record<string, unknown>>(desktopGrantsTable, r))
    return hostRows.map((r) => {
      const h = decodeRowFromSql<Record<string, unknown>>(desktopHostsTable, r)
      const hostId = String(h["hostId"])
      const epoch = Number(h["epoch"])
      const lastSeenMs = Number(h["lastSeenMs"])
      const online = nowMs - lastSeenMs <= NIP_REACH_PRESENCE_TTL_MS
      const activeGrants = grants.filter((g) => g["hostId"] === hostId && Number(g["epoch"]) === epoch && g["revokedMs"] === undefined && Number(g["expiresMs"]) > nowMs)
      return {
        hostId, accountId: acct, label: String(h["label"]), hostname: String(h["hostname"]),
        platform: String(h["platform"]), arch: String(h["arch"]), generation: Number(h["generation"]),
        epoch, online, lastSeenMs, activeGrantCount: activeGrants.length, host: h, activeGrants
      }
    })
  })

export const buildExtendedWebLiveQueries = (
  db: DbApi,
  blobRegistry: BlobRegistryApi,
  getEncryption: () => EncryptionKeyServiceApi | undefined
): ReadonlyArray<AnyLiveQueryDefinition> => {
  const q = db.quoteIdent
  const d4Base = createD4LiveQueries({ db, blobRegistry })
  const d4Watch = d4Base.find((d) => d.name === "desktop:watchExec")!
  const d4Pending = d4Base.find((d) => d.name === "desktop:pendingExecs")!
  const reqActor = (name: string, ctx: LiveQueryContext<unknown>) => {
    const id = extractActorAccountId(ctx.actor)
    return id ? Effect.succeed(id) : Effect.fail(new AuthorizationError({ ability: name, resource: "LiveQuery", message: "Authentication required." }))
  }
  const authAcct = (requested: string | undefined, ctx: LiveQueryContext<unknown>): string | null => {
    const actorId = extractActorAccountId(ctx.actor)
    if (!actorId) return null
    const clean = (requested ?? "").trim()
    const isAdmin = Boolean((ctx.actor as { readonly isInternalAdmin?: boolean } | undefined)?.isInternalAdmin)
    if (clean.length > 0 && clean !== actorId && !isAdmin) return null
    return clean || actorId
  }

  return [
    ...D1_LIVE_QUERIES, ...D2_D3_LIVE_QUERIES, ...d4Base, ...D7_LIVE_QUERIES,
    LiveQuery.define({
      name: "conversations:list",
      argsSchema: Schema.Struct({
        accountId: Schema.optional(Schema.String), teamId: Schema.optional(Schema.String),
        projectId: Schema.optional(Schema.String), archived: Schema.optional(Schema.Boolean),
        includeArchived: Schema.optional(Schema.Boolean), limit: Schema.optional(Schema.Number)
      }),
      resultSchema: Schema.Array(Schema.Unknown),
      topics: (args, ctx) => {
        const a = authAcct(args.accountId, ctx)
        return !a ? [] : args.teamId?.trim() ? [`conversations:account:${a}`, `conversations:team:${args.teamId.trim()}`] : [`conversations:account:${a}`]
      },
      authorize: (args, ctx) => {
        const a = authAcct(args.accountId, ctx)
        return !a ? false : args.teamId?.trim() ? resolveTeamRoleSql(db, a, args.teamId.trim()).pipe(Effect.map((r) => r !== null), Effect.orElseSucceed(() => false)) : true
      },
      run: (args, ctx) => Effect.gen(function* () {
        const acct = authAcct(args.accountId, ctx)!
        const enc = getEncryption()
        const store = buildEffuseSessionEventStoreApi({ db, blobRegistry, ...(enc ? { encryptionService: enc } : {}) })
        const list = yield* store.listConversations(acct, { includeArchived: args.includeArchived === true || args.archived === true, limit: args.limit, teamId: args.teamId, projectId: args.projectId })
        const filtered = args.archived === true ? list.filter((c) => c.archived) : args.archived === false ? list.filter((c) => !c.archived) : list
        return filtered.map((c) => enrichConversationWire(c as unknown as Record<string, unknown>))
      })
    }),
    LiveQuery.define({
      name: "snapshots:getSessionSnapshot",
      argsSchema: Schema.Struct({ conversationId: Schema.String }),
      resultSchema: Schema.Unknown,
      topics: (args) => [`conversation:snapshot:${args.conversationId.trim()}`],
      authorize: (args, ctx) => {
        const a = extractActorAccountId(ctx.actor); const cid = args.conversationId.trim()
        return !a || !cid ? false : findAccessibleConversationDocSql(db, a, cid, false).pipe(Effect.map((d) => d !== null), Effect.orElseSucceed(() => false))
      },
      run: (args, ctx) => Effect.gen(function* () {
        const acct = yield* reqActor("snapshots:getSessionSnapshot", ctx)
        const enc = getEncryption()
        const snap = yield* getSessionSnapshotWireSql({ db, blobRegistry, ...(enc ? { options: { encryptionService: enc } } : {}), accountId: acct, conversationId: args.conversationId.trim() })
        const owner = snap.conversation?.account ?? acct
        return {
          conversation: snap.conversation ? enrichConversationWire(snap.conversation as unknown as Record<string, unknown>) : null,
          events: snap.events.map((e) => enrichEventWire(e as unknown as Record<string, unknown>, owner)),
          streamDeltas: snap.streamDeltas,
          latestTurn: snap.latestTurn ? enrichTurnWire(snap.latestTurn as unknown as Record<string, unknown>) : null
        }
      })
    }),
    LiveQuery.define({
      name: "e2eeDevices:listE2eeDevices",
      argsSchema: Schema.Struct({ accountId: Schema.optional(Schema.String), includeRevoked: Schema.optional(Schema.Boolean) }),
      resultSchema: Schema.Array(Schema.Unknown),
      topics: (args, ctx) => { const a = authAcct(args.accountId, ctx); return a ? [`e2ee:devices:${a}`] : [] },
      authorize: (args, ctx) => authAcct(args.accountId, ctx) !== null,
      run: (args, ctx) => makeE2eeDevicesRepository({ db }).listDevices(authAcct(args.accountId, ctx)!, { includeRevoked: args.includeRevoked })
    }),
    LiveQuery.define({
      name: "desktop:watchExec",
      argsSchema: Schema.Struct({ execId: Schema.String, accountId: Schema.optional(Schema.String) }),
      resultSchema: Schema.Unknown,
      topics: (args, ctx) => { const a = authAcct(args.accountId, ctx); return a ? [desktopExecTopic(a, args.execId)] : [] },
      authorize: (args, ctx) => authAcct(args.accountId, ctx) !== null,
      run: (args, ctx) => d4Watch.run({ accountId: authAcct(args.accountId, ctx)!, execId: args.execId }, ctx)
    }),
    LiveQuery.define({
      name: "desktop:pendingExecs",
      argsSchema: Schema.Struct({ hostId: Schema.String, accountId: Schema.optional(Schema.String) }),
      resultSchema: Schema.Array(Schema.Unknown),
      topics: (args, ctx) => { const a = authAcct(args.accountId, ctx); return a ? [desktopHostPendingTopic(a, args.hostId)] : [] },
      authorize: (args, ctx) => authAcct(args.accountId, ctx) !== null,
      run: (args, ctx) => d4Pending.run({ accountId: authAcct(args.accountId, ctx)!, hostId: args.hostId }, ctx)
    }),
    LiveQuery.define({
      name: "desktop:listHosts",
      argsSchema: Schema.Struct({ accountId: Schema.optional(Schema.String) }),
      resultSchema: Schema.Array(Schema.Unknown),
      topics: (args, ctx) => { const a = authAcct(args.accountId, ctx); return a ? [desktopHostsAccountTopic(a)] : [] },
      authorize: (args, ctx) => authAcct(args.accountId, ctx) !== null,
      run: (args, ctx) => Effect.flatMap(Clock.currentTimeMillis, (nowMs) => listDesktopHostSummariesSql(db, authAcct(args.accountId, ctx)!, nowMs))
    }),
    LiveQuery.define({
      name: "desktop:listAudit",
      argsSchema: Schema.Struct({ limit: Schema.optional(Schema.Number), accountId: Schema.optional(Schema.String) }),
      resultSchema: Schema.Array(Schema.Unknown),
      topics: (args, ctx) => { const a = authAcct(args.accountId, ctx); return a ? [desktopHostsAccountTopic(a)] : [] },
      authorize: (args, ctx) => authAcct(args.accountId, ctx) !== null,
      run: (args, ctx) => Effect.gen(function* () {
        const acct = authAcct(args.accountId, ctx)!
        const cap = Math.max(1, Math.min(200, Math.trunc(args.limit ?? 50)))
        const rows = yield* db.query<Record<string, unknown>>(`SELECT * FROM ${q("desktop_audit")} WHERE ${q("account_id")} = ? ORDER BY ${q("created_ms")} DESC LIMIT ?`, [acct, cap])
        return rows.map((r) => decodeRowFromSql<Record<string, unknown>>(desktopAuditTable, r))
      })
    }),
    LiveQuery.define({
      name: "accounts:getBalance",
      argsSchema: Schema.Struct({ teamId: Schema.optional(Schema.String), accountId: Schema.optional(Schema.String) }),
      resultSchema: Schema.Unknown,
      topics: (args, ctx) => { const a = extractActorAccountId(ctx.actor); return !a ? [] : [d1Topics.accountCredits(args.teamId?.trim() ? teamCreditAccountId(args.teamId.trim()) : args.accountId?.trim() || a)] },
      authorize: (_args, ctx) => extractActorAccountId(ctx.actor) !== null,
      run: (args, ctx) => Effect.flatMap(reqActor("accounts:getBalance", ctx), (a) => makeD1AccountsRepository({ db }).getBalance(a, args.teamId?.trim() ? teamCreditAccountId(args.teamId.trim()) : args.accountId?.trim() || a))
    }),
    LiveQuery.define({
      name: "accounts:getUsageSummary",
      argsSchema: Schema.Struct({ teamId: Schema.optional(Schema.String), timeZone: Schema.optional(Schema.String) }),
      resultSchema: Schema.Unknown,
      topics: (args, ctx) => { const a = extractActorAccountId(ctx.actor); return !a ? [] : [d1Topics.accountCredits(args.teamId?.trim() ? teamCreditAccountId(args.teamId.trim()) : a)] },
      authorize: (args, ctx) => Effect.gen(function* () {
        const a = extractActorAccountId(ctx.actor); if (!a) return false
        return args.teamId?.trim() ? (yield* makeD1TeamsRepository({ db }).getTeam(a, args.teamId.trim())) !== null : true
      }),
      run: (args, ctx) => Effect.gen(function* () {
        const a = yield* reqActor("accounts:getUsageSummary", ctx)
        const nowMs = yield* Clock.currentTimeMillis
        const cleanTeam = args.teamId?.trim() ?? ""
        const target = cleanTeam ? teamCreditAccountId(cleanTeam) : a
        const [usage, summary] = yield* Effect.all([queryAccountUsageSummary(db, target, nowMs, args.timeZone), makeD1CreditsRepository({ db }).getAccountSummary(target, nowMs)])
        const pub = buildPublicCreditStatus({ summary, scope: cleanTeam ? "team" : "personal", teamId: cleanTeam || null, githubConnected: false, githubLogin: null, nowMs })
        return { ...usage, updatedAtMs: nowMs, usdCreditsMicros: pub.balanceUsdMicros, creditsExpiresAtMs: pub.nearestExpiryMs, starterClaimed: pub.starterClaimed, starterCapReached: pub.starterCapReached }
      })
    }),
    LiveQuery.define({
      name: "accounts:getNetworkUsageSummary",
      argsSchema: Schema.Struct({ timeZone: Schema.optional(Schema.String) }),
      resultSchema: Schema.Unknown,
      topics: (_args, ctx) => { const a = extractActorAccountId(ctx.actor); return a ? [d1Topics.accountCredits(a), "usage:network"] : ["usage:network"] },
      authorize: (_args, ctx) => extractActorAccountId(ctx.actor) !== null,
      run: (args) => Effect.gen(function* () { const nowMs = yield* Clock.currentTimeMillis; return { ...(yield* queryNetworkUsageSummary(db, nowMs, args.timeZone)), updatedAtMs: nowMs } })
    }),
    LiveQuery.define({
      name: "teams:get",
      argsSchema: Schema.Struct({ teamId: Schema.String }),
      resultSchema: Schema.Unknown,
      topics: (args, ctx) => { const a = extractActorAccountId(ctx.actor); return a ? [d1Topics.team(args.teamId.trim()), d1Topics.teamsForAccount(a)] : [] },
      authorize: (_args, ctx) => extractActorAccountId(ctx.actor) !== null,
      run: (args, ctx) => Effect.flatMap(reqActor("teams:get", ctx), (a) => makeD1TeamsRepository({ db }).getTeam(a, parseTeamCreditAccountId(args.teamId.trim()) ?? args.teamId.trim()))
    })
  ]
}

export const dispatchDomainAccountTeamAndFleetRpc = (input: {
  readonly kind: "query" | "mutate"
  readonly path: string
  readonly args: Record<string, unknown>
  readonly actorAccountId: string
  readonly isInternalAdmin: boolean
  readonly db: DbApi
  readonly blobRegistry: BlobRegistryApi
  readonly broadcastHub: BroadcastHub
  readonly liveQueryInvalidator: LiveQueryInvalidatorApi
}): Effect.Effect<unknown, SyncRpcHttpError> =>
  Effect.gen(function* () {
    const { path, args, actorAccountId, isInternalAdmin, db, blobRegistry, broadcastHub, liveQueryInvalidator } = input
    const q = db.quoteIdent
    const nowMs = Math.round(yield* Clock.currentTimeMillis)
    const asStr = (k: string, fb = "") => (typeof args[k] === "string" ? String(args[k]).trim() : fb)
    const asNum = (k: string): number | undefined => (typeof args[k] === "number" && Number.isFinite(args[k]) ? Number(args[k]) : undefined)
    const resolveTargetAcct = (k = "accountId"): Effect.Effect<string, SyncRpcHttpError> => {
      const req = asStr(k)
      if (!req || req === actorAccountId || isInternalAdmin) return Effect.succeed(req || actorAccountId)
      return Effect.fail(new SyncRpcHttpError({ status: 403, message: "Forbidden: cross-account access denied." }))
    }

    const mapDomainErr = (err: unknown): SyncRpcHttpError => {
      if (err instanceof SyncRpcHttpError) return err
      if (err && typeof err === "object") {
        const rec = err as Record<string, unknown>
        const st = typeof rec["status"] === "number" ? rec["status"] : 500
        const msg = typeof rec["message"] === "string" ? rec["message"] : String(err)
        return new SyncRpcHttpError({ status: st, message: msg, errorData: rec })
      }
      return new SyncRpcHttpError({ status: 500, message: String(err) })
    }

    if (path.startsWith("accounts:")) {
      const accountsRepo = makeD1AccountsRepository({ db, liveQueryInvalidator })
      const creditsRepo = makeD1CreditsRepository({ db, liveQueryInvalidator })
      const teamsRepo = makeD1TeamsRepository({ db, liveQueryInvalidator })
      if (path === "accounts:me") {
        const acct = yield* resolveTargetAcct()
        const [profile, devices, referralStats] = yield* Effect.all([accountsRepo.me(acct), accountsRepo.listDevices(acct), accountsRepo.getReferralStats(acct)]).pipe(Effect.mapError(mapDomainErr))
        return { accountId: acct, profile, devices, referralStats }
      }
      if (path === "accounts:getBalance") {
        const teamId = asStr("teamId")
        const target = teamId ? teamCreditAccountId(teamId) : yield* resolveTargetAcct()
        return yield* accountsRepo.getBalance(actorAccountId, target).pipe(Effect.mapError(mapDomainErr))
      }
      if (path === "accounts:getCreditStatus") {
        const teamId = asStr("teamId") || (asStr("accountId") ? (parseTeamCreditAccountId(asStr("accountId")) ?? "") : "")
        let billingAcct = actorAccountId
        let teamName: string | null | undefined
        if (teamId) {
          const td = yield* teamsRepo.getTeam(actorAccountId, teamId).pipe(Effect.mapError(mapDomainErr))
          if (!td && !isInternalAdmin) return yield* new SyncRpcHttpError({ status: 403, message: "Forbidden: not a team member." })
          billingAcct = teamCreditAccountId(teamId); teamName = td?.team.name
        } else { billingAcct = yield* resolveTargetAcct() }
        const summary = yield* creditsRepo.getAccountSummary(billingAcct, nowMs).pipe(Effect.mapError(mapDomainErr))
        return buildPublicCreditStatus({ summary, scope: teamId ? "team" : "personal", teamId: teamId || null, ...(teamName !== undefined ? { teamName } : {}), githubConnected: false, githubLogin: null, nowMs })
      }
      if (path === "accounts:getUsageSummary") {
        const teamId = asStr("teamId")
        const target = teamId ? teamCreditAccountId(teamId) : yield* resolveTargetAcct()
        const [usage, summary] = yield* Effect.all([queryAccountUsageSummary(db, target, nowMs, asStr("timeZone") || undefined), creditsRepo.getAccountSummary(target, nowMs)]).pipe(Effect.mapError(mapDomainErr))
        const pub = buildPublicCreditStatus({ summary, scope: teamId ? "team" : "personal", teamId: teamId || null, githubConnected: false, githubLogin: null, nowMs })
        return { ...usage, updatedAtMs: nowMs, usdCreditsMicros: pub.balanceUsdMicros, creditsExpiresAtMs: pub.nearestExpiryMs, starterClaimed: pub.starterClaimed, starterCapReached: pub.starterCapReached }
      }
      if (path === "accounts:getNetworkUsageSummary") {
        return { ...(yield* queryNetworkUsageSummary(db, nowMs, asStr("timeZone") || undefined).pipe(Effect.mapError(mapDomainErr))), updatedAtMs: nowMs }
      }
      if (path === "accounts:upsertProfile") {
        const acct = yield* resolveTargetAcct()
        return yield* accountsRepo.upsertProfile({ accountId: acct, email: asStr("email") || undefined, displayName: asStr("displayName") || undefined, workosOrgId: asStr("workosOrgId") || undefined, updatedMs: nowMs }).pipe(Effect.mapError(mapDomainErr))
      }
      if (path === "accounts:revokeSessionInternal") {
        if (!isInternalAdmin) return yield* new SyncRpcHttpError({ status: 403, message: "Internal auth required." })
        return yield* makeD1AuthRepository({ db }).revokeSession({ sid: asStr("sid"), accountId: asStr("accountId") || actorAccountId, revokedAtMs: nowMs }).pipe(Effect.mapError(mapDomainErr))
      }
    }

    if (path === "teams:list") return yield* makeD1TeamsRepository({ db, liveQueryInvalidator }).listTeams(actorAccountId, asStr("email") || undefined).pipe(Effect.mapError(mapDomainErr))
    if (path === "teams:get" || path === "teams:getDetails") {
      const tid = parseTeamCreditAccountId(asStr("teamId")) ?? asStr("teamId")
      return yield* makeD1TeamsRepository({ db, liveQueryInvalidator }).getTeam(actorAccountId, tid).pipe(Effect.mapError(mapDomainErr))
    }
    if (path === "publicProjects:get") return yield* makeD1TeamsRepository({ db }).getPublicProjectBySlug(asStr("teamSlug"), asStr("projectSlug")).pipe(Effect.mapError(mapDomainErr))
    if (path === "environments:list") {
      const acct = yield* resolveTargetAcct()
      return yield* makeEnvironmentsRepo({ db, blobRegistry, liveQueryInvalidator }, BUILTIN_ENV_PRESETS).list(acct, { teamId: asStr("teamId") || undefined, projectId: asStr("projectId") || undefined, includeArchived: args["includeArchived"] === true }).pipe(Effect.mapError(mapDomainErr))
    }
    if (path === "github:getStatus") {
      const acct = yield* resolveTargetAcct()
      return yield* makeGitHubVaultRepo({ db, blobRegistry, liveQueryInvalidator }).getStatus(acct).pipe(Effect.mapError(mapDomainErr))
    }
    if (path === "providerAccounts:list") {
      const acct = yield* resolveTargetAcct()
      return yield* makeProviderAccountsRepo({ db, blobRegistry, liveQueryInvalidator }).listAccounts(acct, asStr("teamId") || undefined).pipe(Effect.mapError(mapDomainErr))
    }
    if (path === "providerAccounts:syncLocalDiscovered") {
      const acct = yield* resolveTargetAcct()
      return yield* makeProviderAccountsRepo({ db, blobRegistry, liveQueryInvalidator }).upsertLocalDiscovered({
        accountId: acct, desktopHostId: asStr("desktopHostId"), hostLabel: asStr("hostLabel") || undefined,
        accounts: (Array.isArray(args["accounts"]) ? args["accounts"] : []) as never, nowMs
      }).pipe(Effect.mapError(mapDomainErr))
    }
    if (path === "agentRuntimes:list") {
      const acct = yield* resolveTargetAcct()
      return yield* makeAgentRuntimesRepo({ db, blobRegistry, liveQueryInvalidator }).list(acct, { teamId: asStr("teamId") || undefined, desktopHostId: asStr("desktopHostId") || undefined }).pipe(Effect.mapError(mapDomainErr))
    }

    if (path.startsWith("desktop:")) {
      yield* ensureDomainMigrations(db, D4_MIGRATIONS).pipe(Effect.mapError(mapDomainErr))
      const acct = yield* resolveTargetAcct()
      const hub = makeDesktopHostEffuseCore({
        db, blobRegistry, broadcastHub, liveQueryInvalidator, mode: "effuse",
        makeHostError: (code, message, status) => new DesktopHostError(code, message, status ?? 400)
      })
      if (path === "desktop:listHosts") return yield* listDesktopHostSummariesSql(db, acct, nowMs).pipe(Effect.mapError(mapDomainErr))
      if (path === "desktop:listAudit") {
        const cap = Math.max(1, Math.min(200, Math.trunc(asNum("limit") ?? 50)))
        const rows = yield* db.query<Record<string, unknown>>(`SELECT * FROM ${q("desktop_audit")} WHERE ${q("account_id")} = ? ORDER BY ${q("created_ms")} DESC LIMIT ?`, [acct, cap]).pipe(Effect.mapError(mapDomainErr))
        return rows.map((r) => decodeRowFromSql<Record<string, unknown>>(desktopAuditTable, r))
      }
      if (path === "desktop:pendingExecs") {
        const d4p = createD4LiveQueries({ db, blobRegistry }).find((d) => d.name === "desktop:pendingExecs")!
        return yield* (d4p.run({ accountId: acct, hostId: asStr("hostId") }, { socketId: "rpc", actor: { id: acct, isInternalAdmin } }) as Effect.Effect<unknown, unknown>).pipe(Effect.mapError(mapDomainErr))
      }
      if (path === "desktop:watchExec") {
        const d4w = createD4LiveQueries({ db, blobRegistry }).find((d) => d.name === "desktop:watchExec")!
        return yield* (d4w.run({ accountId: acct, execId: asStr("execId") }, { socketId: "rpc", actor: { id: acct, isInternalAdmin } }) as Effect.Effect<unknown, unknown>).pipe(Effect.mapError(mapDomainErr))
      }
      if (path === "desktop:registerHost") {
        const rawRoots = Array.isArray(args["workspaceRoots"]) ? args["workspaceRoots"].map(String).filter(Boolean) : []
        const h = yield* hub.registerHost(acct, {
          hostId: asStr("hostId"), label: asStr("label") || "Desktop", hostname: asStr("hostname") || "localhost",
          platform: asStr("platform") || "darwin", arch: asStr("arch") || "arm64", generation: asNum("generation") ?? 1,
          workspaceRoots: rawRoots.length > 0 ? rawRoots : ["/"],
          capabilities: Array.isArray(args["capabilities"]) ? args["capabilities"].map(String) : [],
          ...(typeof args["daemonVersion"] === "string" ? { daemonVersion: args["daemonVersion"] } : {}),
          ...(typeof args["workerVersion"] === "string" ? { workerVersion: args["workerVersion"] } : {}),
          ...(typeof args["stagedVersion"] === "string" ? { stagedVersion: args["stagedVersion"] } : {}),
          ...(typeof args["drainState"] === "string" ? { drainState: args["drainState"] as never } : {}),
          ...(asNum("diskFreeGb") !== undefined ? { diskFreeGb: asNum("diskFreeGb")! } : {}),
          ...(asNum("uptimeMs") !== undefined ? { uptimeMs: asNum("uptimeMs")! } : {}),
          ...(typeof args["lastCrashSummary"] === "string" ? { lastCrashSummary: args["lastCrashSummary"] } : {}),
          ...(typeof args["updateStatus"] === "string" ? { updateStatus: args["updateStatus"] as never } : {}),
          ...(asNum("activeRuns") !== undefined ? { activeRuns: asNum("activeRuns")! } : {}),
          ...(asNum("maxRuns") !== undefined ? { maxRuns: asNum("maxRuns")! } : {}),
          ...(args["swarmSummary"] ? { swarmSummary: args["swarmSummary"] as never } : {})
        }).pipe(Effect.mapError(mapDomainErr))
        return { ...h, hostId: h.id }
      }
      if (path === "desktop:issueGrant") {
        const ttlSeconds = asNum("ttlSeconds") ?? (asNum("ttlMs") !== undefined ? Math.ceil(asNum("ttlMs")! / 1_000) : undefined)
        const g = yield* hub.issueGrant(acct, asStr("hostId"), {
          rights: (Array.isArray(args["rights"]) ? args["rights"].map(String) : ["terminal"]) as ReadonlyArray<DesktopHostRight>,
          workspaceRoots: Array.isArray(args["workspaceRoots"]) ? args["workspaceRoots"].map(String) : [],
          ...(ttlSeconds !== undefined ? { ttlSeconds } : {})
        }).pipe(Effect.mapError(mapDomainErr))
        return { ...g, grantId: g.id, issuedMs: g.issuedAtMs, expiresMs: g.expiresAtMs }
      }
      if (path === "desktop:heartbeatHost") {
        const hb = yield* hub.heartbeatHost(acct, asStr("hostId"), {
          capabilities: Array.isArray(args["capabilities"]) ? args["capabilities"].map(String) : undefined,
          ...(typeof args["daemonVersion"] === "string" ? { daemonVersion: args["daemonVersion"] } : {}),
          ...(typeof args["workerVersion"] === "string" ? { workerVersion: args["workerVersion"] } : {}),
          ...(typeof args["stagedVersion"] === "string" ? { stagedVersion: args["stagedVersion"] } : {}),
          ...(typeof args["drainState"] === "string" ? { drainState: args["drainState"] as never } : {}),
          ...(asNum("diskFreeGb") !== undefined ? { diskFreeGb: asNum("diskFreeGb")! } : {}),
          ...(asNum("uptimeMs") !== undefined ? { uptimeMs: asNum("uptimeMs")! } : {}),
          ...(typeof args["lastCrashSummary"] === "string" ? { lastCrashSummary: args["lastCrashSummary"] } : {}),
          ...(typeof args["updateStatus"] === "string" ? { updateStatus: args["updateStatus"] as never } : {}),
          ...(asNum("activeRuns") !== undefined ? { activeRuns: asNum("activeRuns")! } : {}),
          ...(asNum("maxRuns") !== undefined ? { maxRuns: asNum("maxRuns")! } : {}),
          ...(args["swarmSummary"] ? { swarmSummary: args["swarmSummary"] as never } : {})
        }).pipe(Effect.mapError(mapDomainErr))
        return { ...hb, ...hb.host, hostId: hb.host.id }
      }
      if (path === "desktop:revokeHost") {
        const reason = asStr("reason")
        return yield* hub.revokeHost(acct, asStr("hostId"), reason ? { reason } : {}).pipe(Effect.mapError(mapDomainErr))
      }
      if (path === "desktop:enqueueExec") {
        const hostId = asStr("hostId"); const grantId = asStr("grantId"); const command = asStr("command")
        if (!hostId || !grantId || !command) return yield* new SyncRpcHttpError({ status: 400, message: "hostId, grantId, and command are required." })
        const execId = asStr("execId") || `exec_${randomUUID()}`
        const epoch = asNum("epoch") ?? 1; const cwd = asStr("cwd") || "/"; const timeoutMs = Math.max(500, asNum("timeoutMs") ?? 60_000)
        const doc = {
          _id: `dexc_${execId}`, _creationTime: nowMs, accountId: acct, hostId, execId, grantId, epoch,
          status: "pending" as const, command, cwd, timeoutMs, exitCode: null, signal: null, stdout: "", stderr: "", truncated: false, createdMs: nowMs
        }
        yield* db.transaction(Effect.gen(function* () {
          yield* upsertDomainDoc(db, desktopExecsTable, doc, { nowMs })
          yield* liveQueryInvalidator.invalidateTopics([desktopHostPendingTopic(acct, hostId), desktopExecTopic(acct, execId)])
        })).pipe(Effect.mapError(mapDomainErr))
        return doc
      }
      if (path === "desktop:claimExec") {
        const execId = asStr("execId"); const claimedBy = asStr("claimedBy")
        const rows = yield* db.query<Record<string, unknown>>(`SELECT * FROM ${q("desktop_execs")} WHERE ${q("exec_id")} = ? AND ${q("account_id")} = ? LIMIT 1`, [execId, acct]).pipe(Effect.mapError(mapDomainErr))
        if (!rows[0]) return yield* new SyncRpcHttpError({ status: 404, message: "Desktop exec not found." })
        const existing = decodeRowFromSql<Record<string, unknown>>(desktopExecsTable, rows[0])
        if (existing["status"] !== "pending") return yield* new SyncRpcHttpError({ status: 409, message: `Desktop exec already ${String(existing["status"])}.` })
        const hostId = String(existing["hostId"] ?? claimedBy)
        const claimed = { ...existing, status: "claimed", claimedMs: nowMs }
        yield* db.transaction(Effect.gen(function* () {
          yield* upsertDomainDoc(db, desktopExecsTable, claimed, { nowMs })
          yield* liveQueryInvalidator.invalidateTopics([desktopHostPendingTopic(acct, hostId), desktopExecTopic(acct, execId)])
        })).pipe(Effect.mapError(mapDomainErr))
        return claimed
      }
      if (path === "desktop:completeExec") {
        const execId = asStr("execId")
        const rows = yield* db.query<Record<string, unknown>>(`SELECT * FROM ${q("desktop_execs")} WHERE ${q("exec_id")} = ? AND ${q("account_id")} = ? LIMIT 1`, [execId, acct]).pipe(Effect.mapError(mapDomainErr))
        if (!rows[0]) return yield* new SyncRpcHttpError({ status: 404, message: "Desktop exec not found." })
        const existing = decodeRowFromSql<Record<string, unknown>>(desktopExecsTable, rows[0])
        const hostId = String(existing["hostId"])
        yield* hub.submitExecResult(acct, hostId, execId, {
          status: (asStr("status") || "completed") as "completed" | "failed" | "refused" | "timeout",
          exitCode: args["exitCode"] === null || args["exitCode"] === undefined ? null : Number(args["exitCode"]),
          signal: typeof args["signal"] === "string" ? args["signal"] : null,
          stdout: typeof args["stdout"] === "string" ? args["stdout"] : "",
          ...(typeof args["stdoutStorageId"] === "string" ? { stdoutStorageId: args["stdoutStorageId"] } : {}),
          stderr: typeof args["stderr"] === "string" ? args["stderr"] : "",
          truncated: Boolean(args["truncated"]),
          durationMs: asNum("durationMs") ?? 0,
          ...(typeof args["refusalCode"] === "string" ? { refusalCode: args["refusalCode"] as never } : {}),
          ...(typeof args["error"] === "string" ? { error: args["error"] } : {})
        } as never).pipe(Effect.mapError(mapDomainErr))
        return { ok: true, execId }
      }
    }

    return yield* new SyncRpcHttpError({ status: 404, message: `Unknown sync RPC path "${path}".` })
  })
