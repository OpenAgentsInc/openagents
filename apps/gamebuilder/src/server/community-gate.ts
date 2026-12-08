/**
 * Server-side Community & Classroom Access Gating for OpenAgents GameBuilder.
 *
 * Provides pluggable HTTP-backed entitlement verifiers for Twitch Helix subscribers,
 * YouTube channel memberships, Patreon patrons, and Google Classroom course rosters,
 * plus rotating class join codes, drop-in guest seats, signed short-lived seat tickets,
 * and instant revocation / class-end disconnection.
 */

import crypto from "node:crypto"
import { Schema } from "effect"
import {
  AccessGatePolicySchema,
  DEFAULT_ACCESS_GATE_POLICY,
  evaluateAccessGate,
  fromWorldSnapshot,
  getActorRole,
  isActorBanned,
  isAdminRole,
  normalizeGateHandle,
  signCommunitySeatTicket,
  verifyCommunitySeatTicket,
  type AccessGateEvaluation,
  type AccessGatePolicy,
  type CommunityProvider,
  type CommunitySeatTicketPayload,
  type Role,
  type WorldCommand,
  type WorldSimState,
  type WorldSnapshot
} from "@openagentsinc/worlds"

export interface EntitlementCheckRequest {
  readonly provider: CommunityProvider
  readonly channelOrCourseId: string
  readonly requiredTier?: string | undefined
  readonly accessToken?: string | undefined
  readonly userId?: string | undefined
  readonly handle?: string | undefined
}

export interface EntitlementCheckResult {
  readonly eligible: boolean
  readonly provider: CommunityProvider
  readonly channelOrCourseId: string
  readonly handle?: string | undefined
  readonly tier?: string | undefined
  readonly reason?: string | undefined
}

export interface ClassroomRosterSyncRequest {
  readonly courseId: string
  readonly accessToken?: string | undefined
}

export interface ClassroomRosterSyncResult {
  readonly courseId: string
  readonly handles: ReadonlyArray<string>
  readonly studentCount: number
}

export interface CommunityEntitlementVerifier {
  verifyEntitlement(req: EntitlementCheckRequest): Promise<EntitlementCheckResult>
  syncClassroomRoster?(req: ClassroomRosterSyncRequest): Promise<ClassroomRosterSyncResult>
}

export interface HttpVerifierOptions {
  readonly fetchImpl?: typeof fetch | undefined
  readonly twitchClientId?: string | undefined
}

const mapTwitchTier = (raw: string | undefined): string => {
  if (raw === "3000") return "3"
  if (raw === "2000") return "2"
  if (raw === "1000") return "1"
  return raw ?? "1"
}

const verifyTwitchHelixSubscriber = async (
  fetchImpl: typeof fetch,
  twitchClientId: string,
  req: EntitlementCheckRequest
): Promise<EntitlementCheckResult> => {
  if (!req.accessToken || !req.userId) {
    return {
      eligible: false,
      provider: "twitch",
      channelOrCourseId: req.channelOrCourseId,
      reason: "Twitch OAuth access token and userId are required."
    }
  }
  const url = `https://api.twitch.tv/helix/subscriptions/user?broadcaster_id=${encodeURIComponent(req.channelOrCourseId)}&user_id=${encodeURIComponent(req.userId)}`
  const res = await fetchImpl(url, {
    headers: {
      Authorization: `Bearer ${req.accessToken}`,
      "Client-Id": twitchClientId
    },
    signal: AbortSignal.timeout(8000)
  })
  if (res.status === 404) {
    return {
      eligible: false,
      provider: "twitch",
      channelOrCourseId: req.channelOrCourseId,
      reason: "No active Twitch subscription found for this channel."
    }
  }
  if (!res.ok) {
    return {
      eligible: false,
      provider: "twitch",
      channelOrCourseId: req.channelOrCourseId,
      reason: `Twitch verification failed (HTTP ${res.status}).`
    }
  }
  const body = (await res.json()) as {
    data?: ReadonlyArray<{ tier?: string; user_login?: string; broadcaster_id?: string }>
  }
  const sub = body.data?.[0]
  if (!sub) {
    return {
      eligible: false,
      provider: "twitch",
      channelOrCourseId: req.channelOrCourseId,
      reason: "No active Twitch subscription found."
    }
  }
  return {
    eligible: true,
    provider: "twitch",
    channelOrCourseId: sub.broadcaster_id ?? req.channelOrCourseId,
    handle: sub.user_login ?? req.handle,
    tier: mapTwitchTier(sub.tier)
  }
}

const verifyYouTubeMembership = async (
  fetchImpl: typeof fetch,
  req: EntitlementCheckRequest
): Promise<EntitlementCheckResult> => {
  if (!req.accessToken) {
    return {
      eligible: false,
      provider: "youtube",
      channelOrCourseId: req.channelOrCourseId,
      reason: "YouTube OAuth access token is required."
    }
  }
  const filterParam = req.userId ? `&filterByMemberChannelId=${encodeURIComponent(req.userId)}` : ""
  const url = `https://www.googleapis.com/youtube/v3/members?part=snippet&mode=all_current${filterParam}`
  const res = await fetchImpl(url, {
    headers: { Authorization: `Bearer ${req.accessToken}` },
    signal: AbortSignal.timeout(8000)
  })
  if (!res.ok) {
    return {
      eligible: false,
      provider: "youtube",
      channelOrCourseId: req.channelOrCourseId,
      reason: `YouTube membership verification failed (HTTP ${res.status}).`
    }
  }
  const body = (await res.json()) as {
    items?: ReadonlyArray<{
      snippet?: {
        creatorChannelId?: string
        memberDetails?: { channelId?: string; displayName?: string }
        membershipsDetails?: { highestAccessibleLevelDisplayName?: string }
      }
    }>
  }
  const match = body.items?.find((item) => {
    const creator = item.snippet?.creatorChannelId
    const member = item.snippet?.memberDetails?.channelId
    const creatorOk = !req.channelOrCourseId || !creator || creator === req.channelOrCourseId
    const memberOk = !req.userId || !member || member === req.userId
    return creatorOk && memberOk
  })
  if (!match) {
    return {
      eligible: false,
      provider: "youtube",
      channelOrCourseId: req.channelOrCourseId,
      reason: "No active YouTube channel membership found."
    }
  }
  return {
    eligible: true,
    provider: "youtube",
    channelOrCourseId: match.snippet?.creatorChannelId ?? req.channelOrCourseId,
    handle: match.snippet?.memberDetails?.displayName ?? req.handle,
    tier: match.snippet?.membershipsDetails?.highestAccessibleLevelDisplayName ?? "1"
  }
}

const verifyPatreonPatron = async (
  fetchImpl: typeof fetch,
  req: EntitlementCheckRequest
): Promise<EntitlementCheckResult> => {
  if (!req.accessToken) {
    return {
      eligible: false,
      provider: "patreon",
      channelOrCourseId: req.channelOrCourseId,
      reason: "Patreon OAuth access token is required."
    }
  }
  const url =
    "https://www.patreon.com/api/oauth2/v2/identity?include=memberships.currently_entitled_tiers,memberships.campaign&fields[member]=patron_status,currently_entitled_amount_cents&fields[tier]=title,amount_cents"
  const res = await fetchImpl(url, {
    headers: { Authorization: `Bearer ${req.accessToken}` },
    signal: AbortSignal.timeout(8000)
  })
  if (!res.ok) {
    return {
      eligible: false,
      provider: "patreon",
      channelOrCourseId: req.channelOrCourseId,
      reason: `Patreon verification failed (HTTP ${res.status}).`
    }
  }
  const body = (await res.json()) as {
    data?: { attributes?: { full_name?: string; vanity?: string } }
    included?: ReadonlyArray<{
      type?: string
      id?: string
      attributes?: { patron_status?: string; title?: string; currently_entitled_amount_cents?: number }
      relationships?: {
        campaign?: { data?: { id?: string } }
        currently_entitled_tiers?: { data?: ReadonlyArray<{ id?: string }> }
      }
    }>
  }
  const included = body.included ?? []
  const tierTitles = new Map<string, string>()
  for (const item of included) {
    if (item.type === "tier" && item.id && item.attributes?.title) {
      tierTitles.set(item.id, item.attributes.title)
    }
  }
  const activeMember = included.find((item) => {
    if (item.type !== "member") return false
    if (item.attributes?.patron_status !== "active_patron") return false
    const campId = item.relationships?.campaign?.data?.id
    return !req.channelOrCourseId || !campId || campId === req.channelOrCourseId
  })
  if (!activeMember) {
    return {
      eligible: false,
      provider: "patreon",
      channelOrCourseId: req.channelOrCourseId,
      reason: "No active Patreon membership found for this creator."
    }
  }
  const firstTierId = activeMember.relationships?.currently_entitled_tiers?.data?.[0]?.id
  return {
    eligible: true,
    provider: "patreon",
    channelOrCourseId: activeMember.relationships?.campaign?.data?.id ?? req.channelOrCourseId,
    handle: body.data?.attributes?.vanity ?? body.data?.attributes?.full_name ?? req.handle,
    tier: (firstTierId ? tierTitles.get(firstTierId) : undefined) ?? "patron"
  }
}

const syncGoogleClassroomRosterHttp = async (
  fetchImpl: typeof fetch,
  req: ClassroomRosterSyncRequest
): Promise<ClassroomRosterSyncResult> => {
  if (!req.accessToken) {
    throw new Error("Google Classroom OAuth access token is required to sync course roster.")
  }
  const handles = new Set<string>()
  let pageToken: string | undefined
  for (let page = 0; page < 10; page++) {
    const query = pageToken ? `?pageToken=${encodeURIComponent(pageToken)}` : ""
    const url = `https://classroom.googleapis.com/v1/courses/${encodeURIComponent(req.courseId)}/students${query}`
    const res = await fetchImpl(url, {
      headers: { Authorization: `Bearer ${req.accessToken}` },
      signal: AbortSignal.timeout(8000)
    })
    if (!res.ok) {
      throw new Error(`Google Classroom roster sync failed (HTTP ${res.status}).`)
    }
    const body = (await res.json()) as {
      students?: ReadonlyArray<{
        userId?: string
        profile?: { emailAddress?: string; name?: { fullName?: string } }
      }>
      nextPageToken?: string
    }
    for (const student of body.students ?? []) {
      const email = student.profile?.emailAddress
      const userId = student.userId
      if (email) handles.add(normalizeGateHandle(email))
      else if (userId) handles.add(normalizeGateHandle(userId))
    }
    pageToken = body.nextPageToken
    if (!pageToken) break
  }
  const list = Array.from(handles)
  return { courseId: req.courseId, handles: list, studentCount: list.length }
}

export const createHttpCommunityVerifier = (
  options: HttpVerifierOptions = {}
): CommunityEntitlementVerifier => {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  const twitchClientId = options.twitchClientId ?? process.env.TWITCH_CLIENT_ID ?? ""

  return {
    async verifyEntitlement(req: EntitlementCheckRequest): Promise<EntitlementCheckResult> {
      switch (req.provider) {
        case "twitch":
          return verifyTwitchHelixSubscriber(fetchImpl, twitchClientId, req)
        case "youtube":
          return verifyYouTubeMembership(fetchImpl, req)
        case "patreon":
          return verifyPatreonPatron(fetchImpl, req)
        case "google_classroom": {
          if (!req.accessToken) {
            return {
              eligible: false,
              provider: "google_classroom",
              channelOrCourseId: req.channelOrCourseId,
              reason: "Google Classroom OAuth access token is required."
            }
          }
          try {
            const roster = await syncGoogleClassroomRosterHttp(fetchImpl, {
              courseId: req.channelOrCourseId,
              accessToken: req.accessToken
            })
            const candidate = normalizeGateHandle(req.handle ?? req.userId ?? "")
            const matched = Boolean(candidate && roster.handles.includes(candidate))
            return {
              eligible: matched,
              provider: "google_classroom",
              channelOrCourseId: req.channelOrCourseId,
              handle: req.handle ?? req.userId,
              reason: matched ? undefined : "Account is not enrolled on this Google Classroom roster."
            }
          } catch (err) {
            return {
              eligible: false,
              provider: "google_classroom",
              channelOrCourseId: req.channelOrCourseId,
              reason: err instanceof Error ? err.message : "Google Classroom verification failed."
            }
          }
        }
      }
    },
    syncClassroomRoster(req: ClassroomRosterSyncRequest): Promise<ClassroomRosterSyncResult> {
      return syncGoogleClassroomRosterHttp(fetchImpl, req)
    }
  }
}

export const generateClassJoinCode = (): string => {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
  const bytes = crypto.randomBytes(6)
  let out = ""
  for (let i = 0; i < 6; i++) out += alphabet[bytes[i]! % alphabet.length]!
  return out
}

export const rotateClassCode = (
  policy: AccessGatePolicy | undefined,
  ttlMs = 60 * 60 * 1000,
  nowMs = Date.now()
): AccessGatePolicy => {
  const base = policy ?? DEFAULT_ACCESS_GATE_POLICY
  return {
    ...base,
    mode: "classroom_roster",
    provider: base.provider ?? "google_classroom",
    classCode: generateClassJoinCode(),
    classCodeExpiresAtMs: nowMs + ttlMs,
    allowGuestSeats: true
  }
}

export const endClassSessionPolicy = (
  policy: AccessGatePolicy | undefined
): AccessGatePolicy => {
  const base = policy ?? DEFAULT_ACCESS_GATE_POLICY
  const next: AccessGatePolicy = {
    mode: base.mode === "open" ? "classroom_roster" : base.mode,
    ...(base.provider !== undefined ? { provider: base.provider } : {}),
    ...(base.channelOrCourseId !== undefined ? { channelOrCourseId: base.channelOrCourseId } : {}),
    ...(base.requiredTier !== undefined ? { requiredTier: base.requiredTier } : {}),
    allowedHandles: [...base.allowedHandles],
    allowGuestSeats: false,
    revokedActorIds: [...base.revokedActorIds]
  }
  return next
}

export interface CommunityGateServiceOptions {
  readonly ticketSecret: string
  readonly verifier?: CommunityEntitlementVerifier | undefined
  readonly ticketTtlMs?: number | undefined
  readonly defaultClassCodeTtlMs?: number | undefined
}

export interface VerifySeatInput {
  readonly actorId?: string | undefined
  readonly displayName?: string | undefined
  readonly pubKey?: string | undefined
  readonly handle?: string | undefined
  readonly provider?: CommunityProvider | undefined
  readonly accessToken?: string | undefined
  readonly userId?: string | undefined
  readonly classCode?: string | undefined
  readonly inviteCode?: string | undefined
  readonly seatTicket?: string | undefined
}

export type VerifySeatOutcome =
  | {
      readonly ok: true
      readonly status: 200
      readonly worldId: string
      readonly actorId: string
      readonly displayName: string
      readonly role: Role
      readonly seatKind: "owner" | "member" | "guest"
      readonly seatTicket: string
      readonly expiresAtMs: number
      readonly evaluation: AccessGateEvaluation
    }
  | {
      readonly ok: false
      readonly status: 403
      readonly code: string
      readonly error: string
      readonly instructions?: string | undefined
    }

export class CommunityGateService {
  readonly ticketSecret: string
  readonly verifier: CommunityEntitlementVerifier
  readonly ticketTtlMs: number
  readonly defaultClassCodeTtlMs: number

  private readonly activeSeats = new Map<string, Map<string, CommunitySeatTicketPayload>>()

  constructor(options: CommunityGateServiceOptions) {
    this.ticketSecret = options.ticketSecret
    this.verifier = options.verifier ?? createHttpCommunityVerifier()
    this.ticketTtlMs = options.ticketTtlMs ?? 15 * 60 * 1000
    this.defaultClassCodeTtlMs = options.defaultClassCodeTtlMs ?? 60 * 60 * 1000
  }

  recordActiveSeat(worldId: string, payload: CommunitySeatTicketPayload): void {
    let byActor = this.activeSeats.get(worldId)
    if (!byActor) {
      byActor = new Map()
      this.activeSeats.set(worldId, byActor)
    }
    byActor.set(payload.actorId, payload)
  }

  revokeTrackedSeats(worldId: string, actorIds: ReadonlyArray<string>): void {
    const byActor = this.activeSeats.get(worldId)
    if (!byActor) return
    for (const id of actorIds) byActor.delete(id)
  }

  issueTicketForSeat(
    worldId: string,
    payload: Omit<CommunitySeatTicketPayload, "worldId" | "issuedAtMs" | "expMs">,
    nowMs = Date.now()
  ): { readonly seatTicket: string; readonly expiresAtMs: number; readonly payload: CommunitySeatTicketPayload } {
    const expMs = nowMs + this.ticketTtlMs
    const full: CommunitySeatTicketPayload = {
      ...payload,
      worldId,
      issuedAtMs: nowMs,
      expMs
    }
    const seatTicket = signCommunitySeatTicket(this.ticketSecret, full)
    this.recordActiveSeat(worldId, full)
    return { seatTicket, expiresAtMs: expMs, payload: full }
  }

  async verifyAndIssueSeat(
    state: WorldSimState,
    input: VerifySeatInput,
    nowMs = Date.now()
  ): Promise<VerifySeatOutcome> {
    const worldId = state.manifest.worldId
    const policy = state.manifest.accessGate
    const isDropInGuest =
      !input.actorId &&
      policy?.mode === "classroom_roster" &&
      Boolean(input.classCode && input.classCode.trim())
    const actorId = input.actorId?.trim() || (isDropInGuest ? `guest_${crypto.randomBytes(5).toString("hex")}` : `usr_${crypto.randomBytes(5).toString("hex")}`)
    const displayName = (input.displayName ?? (isDropInGuest ? "Student" : "Explorer")).trim().slice(0, 28) || "Explorer"
    const pubKey = input.pubKey?.trim() || (isDropInGuest ? `guest:${actorId}` : `ed25519:${actorId}`)

    if (isActorBanned(state, actorId, pubKey)) {
      return { ok: false, status: 403, code: "BANNED", error: "Access denied." }
    }
    const role = getActorRole(state, actorId)
    if (state.manifest.accessState === "locked" && !isAdminRole(role)) {
      return {
        ok: false,
        status: 403,
        code: "WORLD_LOCKED",
        error: "World is locked.",
        instructions: "Wait for the host to unlock this world."
      }
    }

    let verifiedTicket: CommunitySeatTicketPayload | undefined
    if (input.seatTicket) {
      const checked = verifyCommunitySeatTicket(this.ticketSecret, input.seatTicket, worldId, actorId, nowMs)
      if (checked.ok) verifiedTicket = checked.payload
    }

    const inviteMatches =
      Boolean(input.inviteCode) &&
      input.inviteCode!.trim().toUpperCase() === state.manifest.inviteCode.trim().toUpperCase()

    // First run pure evaluation (covers owner bypass, open worlds, valid cached tickets, allowlist, class code)
    let evaluation = evaluateAccessGate(policy, {
      actorId,
      role,
      handle: input.handle ?? displayName,
      inviteCodeProvided: inviteMatches,
      classCodeProvided: input.classCode,
      verifiedTicket,
      nowMs
    })

    let verifiedProvider: CommunityProvider | undefined = verifiedTicket?.provider
    let verifiedChannelOrCourseId: string | undefined = verifiedTicket?.channelOrCourseId
    let verifiedTier: string | undefined = verifiedTicket?.tier
    let verifierReason: string | undefined

    // If not yet allowed and policy expects a community/classroom provider, consult the entitlement verifier
    if (
      !evaluation.allowed &&
      evaluation.code !== "REVOKED" &&
      policy &&
      (policy.mode === "community_role" || policy.mode === "classroom_roster") &&
      (policy.provider || input.provider) &&
      (input.accessToken || input.userId || input.handle)
    ) {
      const provider = policy.provider ?? input.provider!
      const channelOrCourseId = policy.channelOrCourseId ?? ""
      const check = await this.verifier.verifyEntitlement({
        provider,
        channelOrCourseId,
        requiredTier: policy.requiredTier,
        accessToken: input.accessToken,
        userId: input.userId,
        handle: input.handle ?? displayName
      })
      verifierReason = check.reason
      if (check.eligible) {
        verifiedProvider = check.provider
        verifiedChannelOrCourseId = check.channelOrCourseId
        verifiedTier = check.tier
        evaluation = evaluateAccessGate(policy, {
          actorId,
          role,
          handle: check.handle ?? input.handle ?? displayName,
          inviteCodeProvided: inviteMatches,
          classCodeProvided: input.classCode,
          verifiedProvider: check.provider,
          verifiedChannelOrCourseId: check.channelOrCourseId,
          verifiedTier: check.tier,
          isVerifiedMember: true,
          nowMs
        })
      }
    }

    if (!evaluation.allowed || evaluation.seatKind === "none") {
      return {
        ok: false,
        status: 403,
        code: evaluation.code,
        error: evaluation.reason ?? verifierReason ?? "Access denied by world gate.",
        ...(evaluation.instructions !== undefined ? { instructions: evaluation.instructions } : {})
      }
    }

    const issued = this.issueTicketForSeat(
      worldId,
      {
        actorId,
        displayName,
        pubKey,
        gateMode: policy?.mode ?? "open",
        seatKind: evaluation.seatKind,
        ...(verifiedProvider !== undefined ? { provider: verifiedProvider } : {}),
        ...(verifiedChannelOrCourseId !== undefined ? { channelOrCourseId: verifiedChannelOrCourseId } : {}),
        ...(verifiedTier !== undefined ? { tier: verifiedTier } : {}),
        ...(evaluation.code === "CLASSROOM_CODE_GUEST" && policy?.classCode
          ? { classCode: policy.classCode }
          : verifiedTicket?.classCode !== undefined
            ? { classCode: verifiedTicket.classCode }
            : {})
      },
      nowMs
    )

    return {
      ok: true,
      status: 200,
      worldId,
      actorId,
      displayName,
      role,
      seatKind: evaluation.seatKind,
      seatTicket: issued.seatTicket,
      expiresAtMs: issued.expiresAtMs,
      evaluation
    }
  }

  validateWsSeat(
    state: WorldSimState,
    actorId: string,
    seatTicket: string | undefined,
    isResume: boolean,
    nowMs = Date.now()
  ): { readonly allowed: boolean; readonly reason?: string | undefined; readonly seatKind?: "owner" | "member" | "guest" | undefined } {
    const role = getActorRole(state, actorId)
    if (isAdminRole(role)) {
      return { allowed: true, seatKind: "owner" }
    }
    const policy = state.manifest.accessGate
    const worldId = state.manifest.worldId

    if (policy?.revokedActorIds.includes(actorId)) {
      this.revokeTrackedSeats(worldId, [actorId])
      return {
        allowed: false,
        reason: "Access to this world has been revoked. Ask the host or teacher to restore access."
      }
    }

    if (!policy || policy.mode === "open") {
      return { allowed: true, seatKind: "member" }
    }

    let verifiedTicket: CommunitySeatTicketPayload | undefined
    if (seatTicket) {
      const checked = verifyCommunitySeatTicket(this.ticketSecret, seatTicket, worldId, actorId, nowMs)
      if (!checked.ok) {
        return { allowed: false, reason: `${checked.reason} Verify membership to reconnect.` }
      }
      verifiedTicket = checked.payload
    } else if (isResume) {
      verifiedTicket = this.activeSeats.get(worldId)?.get(actorId)
    }

    const evaluation = evaluateAccessGate(policy, {
      actorId,
      role,
      handle: state.members[actorId]?.displayName ?? state.players[actorId]?.displayName,
      verifiedTicket,
      nowMs
    })

    if (!evaluation.allowed || evaluation.seatKind === "none") {
      const detail = evaluation.instructions
        ? `${evaluation.reason ?? "Access denied."} ${evaluation.instructions}`
        : (evaluation.reason ?? "Access denied by community gate.")
      return { allowed: false, reason: detail }
    }

    if (verifiedTicket) {
      this.recordActiveSeat(worldId, verifiedTicket)
    }
    return { allowed: true, seatKind: evaluation.seatKind }
  }

  findIneligibleActiveSeats(
    worldId: string,
    state: WorldSimState,
    activeActorIds: Iterable<string>,
    nowMs = Date.now()
  ): ReadonlyArray<string> {
    const policy = state.manifest.accessGate
    if (!policy) return []
    const kicked: Array<string> = []
    const byActor = this.activeSeats.get(worldId)

    for (const actorId of activeActorIds) {
      const role = getActorRole(state, actorId)
      if (isAdminRole(role)) continue
      const tracked = byActor?.get(actorId)
      const evalRes = evaluateAccessGate(policy, {
        actorId,
        role,
        handle: state.members[actorId]?.displayName ?? state.players[actorId]?.displayName,
        verifiedTicket: tracked,
        nowMs
      })
      if (!evalRes.allowed) {
        kicked.push(actorId)
        byActor?.delete(actorId)
      }
    }
    return kicked
  }

  async syncClassroomRoster(
    policy: AccessGatePolicy | undefined,
    req: { readonly courseId: string; readonly accessToken?: string | undefined; readonly handles?: ReadonlyArray<string> | undefined }
  ): Promise<{ readonly policy: AccessGatePolicy; readonly studentCount: number; readonly handles: ReadonlyArray<string> }> {
    const base = policy ?? DEFAULT_ACCESS_GATE_POLICY
    let syncedHandles: ReadonlyArray<string> = req.handles ?? []
    if (!req.handles && this.verifier.syncClassroomRoster) {
      const res = await this.verifier.syncClassroomRoster({
        courseId: req.courseId,
        accessToken: req.accessToken
      })
      syncedHandles = res.handles
    }
    const merged = Array.from(
      new Set([...base.allowedHandles, ...syncedHandles].map(normalizeGateHandle).filter(Boolean))
    )
    const nextPolicy: AccessGatePolicy = {
      ...base,
      mode: "classroom_roster",
      provider: "google_classroom",
      channelOrCourseId: req.courseId,
      allowedHandles: merged
    }
    return { policy: nextPolicy, studentCount: merged.length, handles: merged }
  }
}

export interface GateRouteHost {
  readonly communityGate: CommunityGateService
  getWorldSnapshot(worldId: string): Promise<WorldSnapshot | null>
  ensureWorldLoaded(worldId: string): Promise<unknown>
  handleClientCommand(
    worldId: string,
    ws: null,
    cmd: WorldCommand
  ): Promise<{ readonly ok: boolean; readonly reason?: string | undefined; readonly kickedActors?: ReadonlyArray<string> | undefined }>
}

export const handleCommunityGateHttpRoute = async (
  host: GateRouteHost,
  worldId: string,
  action: string,
  method: string,
  body: Record<string, unknown>
): Promise<{ readonly status: number; readonly body: unknown }> => {
  const snap = await host.getWorldSnapshot(worldId)
  if (!snap) return { status: 404, body: { error: "World not found" } }
  const simState = fromWorldSnapshot(snap)

  if (method === "GET" && action === "status") {
    return {
      status: 200,
      body: {
        worldId,
        policy: simState.manifest.accessGate ?? DEFAULT_ACCESS_GATE_POLICY
      }
    }
  }

  if (method === "POST" && action === "verify") {
    const outcome = await host.communityGate.verifyAndIssueSeat(simState, {
      actorId: typeof body.actorId === "string" ? body.actorId : undefined,
      displayName: typeof body.displayName === "string" ? body.displayName : undefined,
      pubKey: typeof body.pubKey === "string" ? body.pubKey : undefined,
      handle: typeof body.handle === "string" ? body.handle : undefined,
      provider: typeof body.provider === "string" ? (body.provider as CommunityProvider) : undefined,
      accessToken: typeof body.accessToken === "string" ? body.accessToken : undefined,
      userId: typeof body.userId === "string" ? body.userId : undefined,
      classCode: typeof body.classCode === "string" ? body.classCode : undefined,
      inviteCode: typeof body.inviteCode === "string" ? body.inviteCode : undefined,
      seatTicket: typeof body.seatTicket === "string" ? body.seatTicket : undefined
    })
    if (!outcome.ok) {
      return {
        status: outcome.status,
        body: {
          ok: false,
          code: outcome.code,
          error: outcome.error,
          ...(outcome.instructions !== undefined ? { instructions: outcome.instructions } : {})
        }
      }
    }
    await host.ensureWorldLoaded(worldId)
    return {
      status: 200,
      body: {
        ok: true,
        worldId,
        actorId: outcome.actorId,
        displayName: outcome.displayName,
        role: outcome.role,
        seatKind: outcome.seatKind,
        seatTicket: outcome.seatTicket,
        expiresAtMs: outcome.expiresAtMs,
        code: outcome.evaluation.code,
        wsPath: `/ws/${encodeURIComponent(worldId)}`
      }
    }
  }

  const actorId = typeof body.actorId === "string" && body.actorId ? body.actorId : simState.manifest.ownerActorId
  const actorName = typeof body.actorName === "string" && body.actorName ? body.actorName : simState.manifest.ownerName
  const role = getActorRole(simState, actorId)
  if (!isAdminRole(role)) {
    return { status: 403, body: { error: "Only Owner or Co-Owner can manage world access gating." } }
  }

  if (method === "POST" && action === "policy") {
    const policy = Schema.decodeUnknownSync(AccessGatePolicySchema)(body.policy)
    const res = await host.handleClientCommand(worldId, null, {
      kind: "SetAccessGate",
      commandId: `gate_${crypto.randomBytes(4).toString("hex")}`,
      actorId,
      actorName,
      wallTimeMs: Date.now(),
      accessGate: policy,
      kickIneligible: body.kickIneligible !== false
    })
    return {
      status: res.ok ? 200 : 400,
      body: { ok: res.ok, policy, kickedActors: res.kickedActors ?? [], reason: res.reason }
    }
  }

  if (method === "POST" && action === "class-code") {
    const modeAction = body.action === "end" ? "end" : "rotate"
    const ttlMinutes = typeof body.ttlMinutes === "number" && body.ttlMinutes > 0 ? body.ttlMinutes : 60
    const nextPolicy =
      modeAction === "end"
        ? endClassSessionPolicy(simState.manifest.accessGate)
        : rotateClassCode(simState.manifest.accessGate, ttlMinutes * 60 * 1000)
    const res = await host.handleClientCommand(worldId, null, {
      kind: "SetAccessGate",
      commandId: `cls_${crypto.randomBytes(4).toString("hex")}`,
      actorId,
      actorName,
      wallTimeMs: Date.now(),
      accessGate: nextPolicy,
      kickIneligible: true
    })
    return {
      status: res.ok ? 200 : 400,
      body: {
        ok: res.ok,
        action: modeAction,
        classCode: nextPolicy.classCode ?? null,
        classCodeExpiresAtMs: nextPolicy.classCodeExpiresAtMs ?? null,
        kickedActors: res.kickedActors ?? [],
        policy: nextPolicy,
        reason: res.reason
      }
    }
  }

  if (method === "POST" && action === "roster-sync") {
    const courseId =
      typeof body.courseId === "string" && body.courseId.trim()
        ? body.courseId.trim()
        : simState.manifest.accessGate?.channelOrCourseId ?? ""
    if (!courseId) {
      return { status: 400, body: { error: "courseId is required to sync classroom roster." } }
    }
    const handles = Array.isArray(body.handles)
      ? body.handles.filter((h): h is string => typeof h === "string")
      : undefined
    const synced = await host.communityGate.syncClassroomRoster(simState.manifest.accessGate, {
      courseId,
      accessToken: typeof body.accessToken === "string" ? body.accessToken : undefined,
      handles
    })
    const res = await host.handleClientCommand(worldId, null, {
      kind: "SetAccessGate",
      commandId: `roster_${crypto.randomBytes(4).toString("hex")}`,
      actorId,
      actorName,
      wallTimeMs: Date.now(),
      accessGate: synced.policy,
      kickIneligible: body.kickIneligible !== false
    })
    return {
      status: res.ok ? 200 : 400,
      body: {
        ok: res.ok,
        courseId,
        studentCount: synced.studentCount,
        allowedHandles: synced.handles,
        policy: synced.policy,
        reason: res.reason
      }
    }
  }

  if (method === "POST" && action === "revoke") {
    const base = simState.manifest.accessGate ?? DEFAULT_ACCESS_GATE_POLICY
    const idsToRevoke: Array<string> = []
    if (typeof body.actorIdToRevoke === "string" && body.actorIdToRevoke.trim()) {
      idsToRevoke.push(body.actorIdToRevoke.trim())
    }
    if (typeof body.targetActorId === "string" && body.targetActorId.trim()) {
      idsToRevoke.push(body.targetActorId.trim())
    }
    if (Array.isArray(body.actorIds)) {
      for (const id of body.actorIds) {
        if (typeof id === "string" && id.trim()) idsToRevoke.push(id.trim())
      }
    }
    const endClass = body.endClass === true
    let nextPolicy: AccessGatePolicy = endClass ? endClassSessionPolicy(base) : { ...base }
    if (idsToRevoke.length > 0) {
      nextPolicy = {
        ...nextPolicy,
        revokedActorIds: Array.from(new Set([...nextPolicy.revokedActorIds, ...idsToRevoke]))
      }
    }
    host.communityGate.revokeTrackedSeats(worldId, idsToRevoke)
    const res = await host.handleClientCommand(worldId, null, {
      kind: "SetAccessGate",
      commandId: `rev_${crypto.randomBytes(4).toString("hex")}`,
      actorId,
      actorName,
      wallTimeMs: Date.now(),
      accessGate: nextPolicy,
      kickIneligible: true
    })
    return {
      status: res.ok ? 200 : 400,
      body: {
        ok: res.ok,
        revokedActorIds: nextPolicy.revokedActorIds,
        kickedActors: res.kickedActors ?? [],
        policy: nextPolicy,
        reason: res.reason
      }
    }
  }

  return { status: 404, body: { error: "Unknown gate action" } }
}
