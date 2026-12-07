import { createHmac } from "node:crypto"

export interface ObjectLinkFilter {
  readonly scheme?: "https" | "http" | undefined
  readonly host: string // exact host or "*.example.com"
  readonly path?: string | undefined
  readonly pathPattern?: string | undefined // '*' matches single segment
  readonly pathPrefix?: string | undefined
  readonly target?: {
    readonly param: string
    readonly filters: ReadonlyArray<ObjectLinkFilter>
  } | undefined
}

export interface ObjectCardView {
  readonly kind: "object" | "person" | "web_page"
  readonly key: string
  readonly objectType: "pull_request" | "issue" | "task" | "sentry_issue" | "sentry_feedback" | "document" | "deployment" | "person" | "web_page"
  readonly label: string
  readonly title: string
  readonly url: string
  readonly status?: string | undefined
  readonly facts: Readonly<Record<string, unknown>>
  readonly fetchedAtMs: number
}

export interface ObjectLinkReadContext {
  readonly viewerAccountId: string
  readonly cacheOnly: boolean
  readonly cache: Map<string, { value: unknown; expiresAtMs: number }>
  readonly assertNetworkAllowed: () => void
}

export interface ObjectLinkTypeRegistration {
  readonly pluginName: string
  readonly objectTypes: ReadonlyArray<ObjectCardView["objectType"]>
  readonly filters: ReadonlyArray<ObjectLinkFilter>
  readonly cacheOnlyReads?: boolean | undefined
  readonly cacheCards?: boolean | undefined
  readonly ttlMs?: number | undefined
  readonly label?: ((url: URL) => string) | undefined
  readonly prefetch?: ((ctx: ObjectLinkReadContext, urls: ReadonlyArray<URL>) => Promise<void>) | undefined
  readonly canView: (ctx: ObjectLinkReadContext, url: URL) => Promise<boolean>
  readonly resolve: (ctx: ObjectLinkReadContext, url: URL) => Promise<Omit<ObjectCardView, "fetchedAtMs"> | undefined>
}

const scoreFilterMatch = (filter: ObjectLinkFilter, url: URL): number => {
  const scheme = filter.scheme ?? "https"
  if (url.protocol !== `${scheme}:`) return -1

  if (filter.target) {
    const nestedRaw = url.searchParams.get(filter.target.param)
    if (!nestedRaw) return -1
    try {
      const nestedUrl = new URL(nestedRaw)
      const nestedScores = filter.target.filters.map((f) => scoreFilterMatch(f, nestedUrl))
      const bestNested = Math.max(...nestedScores)
      if (bestNested < 0) return -1
    } catch {
      return -1
    }
  }

  const hostLower = url.hostname.toLowerCase()
  const filterHost = filter.host.toLowerCase()
  let hostScore = -1
  if (hostLower === filterHost) {
    hostScore = 200
  } else if (
    filterHost.startsWith("*.") &&
    hostLower.endsWith(filterHost.slice(1)) &&
    hostLower !== filterHost.slice(2)
  ) {
    hostScore = 100
  }
  if (hostScore < 0) return -1

  const pathname = url.pathname
  if (filter.path !== undefined) {
    return pathname === filter.path ? hostScore + 30 : -1
  }
  if (filter.pathPattern !== undefined) {
    const segs = filter.pathPattern.split("/").filter(Boolean)
    const urlSegs = pathname.split("/").filter(Boolean)
    if (segs.length !== urlSegs.length) return -1
    for (let i = 0; i < segs.length; i++) {
      if (segs[i] !== "*" && segs[i] !== urlSegs[i]) return -1
    }
    return hostScore + 20
  }
  if (filter.pathPrefix !== undefined) {
    return pathname.startsWith(filter.pathPrefix) ? hostScore + 10 : -1
  }
  return hostScore
}

const filterSignature = (f: ObjectLinkFilter): string =>
  `${f.scheme ?? "https"}://${f.host.toLowerCase()}|${f.path ?? ""}|${f.pathPattern ?? ""}|${f.pathPrefix ?? ""}`

export interface TranscriptEventItem {
  readonly seq: number
  readonly turnId: string
  readonly authorAccountId?: string | undefined
  readonly kind: "user" | "assistant" | "tool" | "quiet_note"
  readonly text: string
  readonly createdAtMs: number
}

export interface PaginatedEventsResult {
  readonly events: ReadonlyArray<TranscriptEventItem>
  readonly previousCursor?: string | undefined
  readonly nextCursor?: string | undefined
  readonly unreadCursor?: string | undefined
  readonly appendCursor?: string | undefined
  readonly mailbox?: ReadonlyArray<string> | undefined
}

export interface WorkingHoursSchedule {
  readonly timezone: string // IANA timezone, e.g. "America/Chicago"
  readonly daysOfWeek: ReadonlyArray<number> // 1=Mon .. 5=Fri
  readonly startMinuteOfDay: number // default 9 * 60 = 540
  readonly endMinuteOfDay: number // default 18 * 60 = 1080
  readonly followSlackSchedule: boolean
}

export const DEFAULT_WORKING_HOURS_SCHEDULE: WorkingHoursSchedule = {
  timezone: "America/Los_Angeles",
  daysOfWeek: [1, 2, 3, 4, 5],
  startMinuteOfDay: 9 * 60,
  endMinuteOfDay: 18 * 60,
  followSlackSchedule: true
}

/**
 * Evaluates whether a Web/Mobile push notification should fire for a user,
 * respecting Slack-thread native notifications, open Inbox questions, Slack `dnd:read` snooze,
 * and the user's configured IANA timezone working hours.
 */
export const shouldDeliverUserPushNotification = (opts: {
  readonly isSlackThreadConversation: boolean
  readonly notificationKind: "reply" | "assigned_inbox_question" | "broadcast_notice"
  readonly hasOpenQuestionWaitingOnUser: boolean
  readonly startedByProviderEvent: boolean
  readonly slackSnoozeActive?: boolean | undefined
  readonly schedule?: WorkingHoursSchedule | undefined
  readonly nowMs?: number | undefined
}): { readonly deliver: boolean; readonly reason: string } => {
  if (opts.isSlackThreadConversation) {
    return { deliver: false, reason: "slack_thread_notifies_natively" }
  }
  if (opts.notificationKind === "broadcast_notice") {
    return { deliver: false, reason: "broadcast_notices_do_not_push" }
  }
  if (opts.notificationKind === "reply") {
    if (opts.hasOpenQuestionWaitingOnUser) {
      return { deliver: false, reason: "open_question_already_waiting_on_user" }
    }
    if (opts.startedByProviderEvent) {
      return { deliver: false, reason: "provider_event_reply_suppressed" }
    }
  }

  const sched = opts.schedule ?? DEFAULT_WORKING_HOURS_SCHEDULE
  if (sched.followSlackSchedule && opts.slackSnoozeActive === true) {
    return { deliver: false, reason: "paused_by_slack_dnd_schedule" }
  }

  const now = new Date(opts.nowMs ?? Date.now())
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: sched.timezone,
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false
    }).formatToParts(now)
    const wk = parts.find((p) => p.type === "weekday")?.value ?? "Mon"
    const hr = Number(parts.find((p) => p.type === "hour")?.value ?? "12") % 24
    const mn = Number(parts.find((p) => p.type === "minute")?.value ?? "0")
    const dayMap: Record<string, number> = {
      Sun: 0,
      Mon: 1,
      Tue: 2,
      Wed: 3,
      Thu: 4,
      Fri: 5,
      Sat: 6
    }
    const dayNum = dayMap[wk] ?? 1
    const curMin = hr * 60 + mn
    if (
      !sched.daysOfWeek.includes(dayNum) ||
      curMin < sched.startMinuteOfDay ||
      curMin >= sched.endMinuteOfDay
    ) {
      return { deliver: false, reason: "outside_working_hours" }
    }
  } catch {
    // Fallback to allow if invalid IANA timezone string
  }

  return { deliver: true, reason: "within_schedule" }
}

export const MCP_SCOPED_TOOLS_MAP: Readonly<Record<string, ReadonlyArray<string>>> = {
  "conversations:read": ["searchConversations", "getConversation", "listConversationMessages"],
  "conversations:manage": [
    "archiveConversation",
    "archiveDoneConversations",
    "pinConversation",
    "renameConversation",
    "setConversationAutoArchive",
    "setConversationSubscription",
    "markConversationRead",
    "stopConversation",
    "cancelQueuedMessages"
  ],
  "conversations:write": ["createConversation", "sendMessage"],
  "inbox_items:read": ["searchInboxItems", "getInboxItem"],
  "automations:read": [
    "searchAutomations",
    "getAutomation",
    "listAutomationRuns",
    "listAutomationVersions"
  ],
  "automations:manage": [
    "updateAutomation",
    "setAutomationLifecycle",
    "deleteAutomation",
    "activateAutomationVersion"
  ],
  "automations:write": ["createAutomation", "runAutomationNow"]
}

export const resolveAllowedMcpToolsForScopes = (opts: {
  readonly grantedScopes: ReadonlyArray<string>
  readonly isPersonalApiToken: boolean
  readonly grantIssuedAtMs: number
  readonly domainStillAllowed: boolean
  readonly nowMs?: number | undefined
}): { readonly allowed: boolean; readonly tools: ReadonlyArray<string>; readonly error?: string | undefined } => {
  if (opts.isPersonalApiToken) {
    return { allowed: false, tools: [], error: "Personal API tokens are not accepted on /api/mcp; complete OAuth 2.1 CIMD authorization." }
  }
  if (!opts.domainStillAllowed) {
    return { allowed: false, tools: [], error: "Account email domain is no longer in allowedDomains." }
  }
  const now = opts.nowMs ?? Date.now()
  if (now - opts.grantIssuedAtMs > 30 * 24 * 60 * 60 * 1000) {
    return { allowed: false, tools: [], error: "MCP OAuth connection reached its 30-day maximum lifetime; re-authenticate." }
  }
  const normalizedScopes =
    opts.grantedScopes.length === 0
      ? Object.keys(MCP_SCOPED_TOOLS_MAP)
      : opts.grantedScopes.map((s) => (s === "review_items:read" ? "inbox_items:read" : s))

  const tools = new Set<string>()
  for (const scope of normalizedScopes) {
    for (const tool of MCP_SCOPED_TOOLS_MAP[scope] ?? []) {
      tools.add(tool)
    }
  }
  return { allowed: true, tools: [...tools] }
}

export interface RepositoryCodeAnalyticsSummary {
  readonly repo: string
  readonly totalPullRequests: number
  readonly mergedPullRequests: number
  readonly mergeRatePct: number
  readonly medianMergeTimeMs: number | null
  readonly totalCostUsdMicros: number
}

export interface SlackObjectLinksAndAnalyticsService {
  readonly registerObjectLinkType: (reg: ObjectLinkTypeRegistration) => void
  readonly resolveObjectCards: (opts: {
    readonly viewerAccountId: string
    readonly urls: ReadonlyArray<string>
    readonly cacheOnly?: boolean | undefined
    readonly nowMs?: number | undefined
  }) => Promise<ReadonlyMap<string, ObjectCardView>>
  readonly notifyObjectChanged: (subjectKey: string) => number
  readonly signEventCursor: (conversationKey: string, seq: number) => string
  readonly verifyEventCursor: (conversationKey: string, cursor: string) => number | null
  readonly paginateConversationEvents: (opts: {
    readonly conversationKey: string
    readonly allEvents: ReadonlyArray<TranscriptEventItem>
    readonly pendingMailbox?: ReadonlyArray<string> | undefined
    readonly viewerAccountId: string
    readonly viewerLastReadSeq?: number | undefined
    readonly limit?: number | undefined
    readonly beforeCursor?: string | undefined
    readonly afterCursor?: string | undefined
    readonly aroundCursor?: string | undefined
    readonly includeMailbox?: boolean | undefined
  }) => PaginatedEventsResult
  readonly computeCodeAnalytics: (
    prs: ReadonlyArray<{
      readonly repo: string
      readonly requesterAccountId: string
      readonly state: "open" | "merged" | "closed"
      readonly createdAtMs: number
      readonly mergedAtMs?: number | undefined
      readonly costUsdMicros: number
    }>,
    filterActorAccountId?: string | undefined
  ) => {
    readonly totalPullRequests: number
    readonly mergedPullRequests: number
    readonly overallMergeRatePct: number
    readonly overallMedianMergeTimeMs: number | null
    readonly totalCostUsdMicros: number
    readonly byRepository: ReadonlyArray<RepositoryCodeAnalyticsSummary>
  }
}

export const makeSlackObjectLinksAndAnalyticsService = (opts: {
  readonly cursorSecret: string
}): SlackObjectLinksAndAnalyticsService => {
  const registrations: Array<ObjectLinkTypeRegistration> = []
  const seenSignatures = new Map<string, string>()
  const sharedCache = new Map<string, { value: unknown; expiresAtMs: number }>()
  const viewerCardCache = new Map<
    string,
    { card: ObjectCardView; subjectKey: string; expiresAtMs: number }
  >()

  const registerObjectLinkType: SlackObjectLinksAndAnalyticsService["registerObjectLinkType"] = (
    reg
  ) => {
    for (const f of reg.filters) {
      const sig = filterSignature(f)
      const prev = seenSignatures.get(sig)
      if (prev && prev !== reg.pluginName) {
        throw new Error(
          `Duplicate objectLinks filter "${sig}" claimed by both "${prev}" and "${reg.pluginName}".`
        )
      }
      seenSignatures.set(sig, reg.pluginName)
    }
    registrations.push(reg)
  }

  const findBestRegistration = (url: URL): ObjectLinkTypeRegistration | undefined => {
    let bestReg: ObjectLinkTypeRegistration | undefined
    let bestScore = -1
    for (const reg of registrations) {
      for (const f of reg.filters) {
        const sc = scoreFilterMatch(f, url)
        if (sc > bestScore) {
          bestScore = sc
          bestReg = reg
        }
      }
    }
    return bestReg
  }

  const resolveObjectCards: SlackObjectLinksAndAnalyticsService["resolveObjectCards"] = async (
    input
  ) => {
    const now = input.nowMs ?? Date.now()
    const cacheOnly = Boolean(input.cacheOnly)
    const out = new Map<string, ObjectCardView>()

    const ctx: ObjectLinkReadContext = {
      viewerAccountId: input.viewerAccountId,
      cacheOnly,
      cache: sharedCache,
      assertNetworkAllowed: () => {
        if (cacheOnly) {
          throw new Error("Upstream network calls are forbidden during cacheOnlyReads.")
        }
      }
    }

    const parsedByReg = new Map<ObjectLinkTypeRegistration, Array<URL>>()
    const fallbackUrls: Array<URL> = []

    for (const rawUrl of input.urls) {
      let u: URL
      try {
        u = new URL(rawUrl)
      } catch {
        continue
      }
      const cachedKey = `${input.viewerAccountId}:${u.href}`
      const cachedCard = viewerCardCache.get(cachedKey)
      if (cachedCard && cachedCard.expiresAtMs > now) {
        out.set(rawUrl, cachedCard.card)
        continue
      }

      const best = findBestRegistration(u)
      if (!best) {
        if (!cacheOnly && (u.protocol === "https:" || u.protocol === "http:")) {
          fallbackUrls.push(u)
        }
        continue
      }
      if (cacheOnly && !best.cacheOnlyReads) {
        continue
      }
      const list = parsedByReg.get(best) ?? []
      list.push(u)
      parsedByReg.set(best, list)
    }

    // Batch prefetch once per matched link type!
    for (const [reg, urls] of parsedByReg.entries()) {
      if (reg.prefetch) {
        await reg.prefetch(ctx, urls)
      }
      for (const u of urls) {
        const allowed = cacheOnly ? true : await reg.canView(ctx, u)
        if (!allowed) continue
        const resolved = await reg.resolve(ctx, u)
        if (!resolved) continue
        if (!reg.objectTypes.includes(resolved.objectType)) {
          throw new Error(
            `Plugin "${reg.pluginName}" returned undeclared objectType "${resolved.objectType}".`
          )
        }
        // Sentry user feedback privacy law: never expose reporter name, email, or IP!
        const safeFacts =
          resolved.objectType === "sentry_feedback"
            ? Object.fromEntries(
                Object.entries(resolved.facts).filter(
                  ([k]) =>
                    k !== "name" &&
                    k !== "email" &&
                    k !== "ip" &&
                    k !== "reporterEmail" &&
                    k !== "reporterName" &&
                    k !== "reporterIp"
                )
              )
            : resolved.facts

        const card: ObjectCardView = {
          ...resolved,
          facts: safeFacts,
          fetchedAtMs: now
        }
        out.set(u.href, card)
        const ttl = reg.ttlMs ?? 60_000
        if (ttl > 0 || reg.cacheCards) {
          viewerCardCache.set(`${input.viewerAccountId}:${u.href}`, {
            card,
            subjectKey: resolved.key,
            expiresAtMs: now + (ttl > 0 ? ttl : 60_000)
          })
        }
      }
    }

    for (const u of fallbackUrls) {
      out.set(u.href, {
        kind: "web_page",
        key: `web:${u.href}`,
        objectType: "web_page",
        label: u.hostname,
        title: u.pathname === "/" ? u.hostname : `${u.hostname}${u.pathname}`,
        url: u.href,
        facts: {},
        fetchedAtMs: now
      })
    }

    return out
  }

  const notifyObjectChanged: SlackObjectLinksAndAnalyticsService["notifyObjectChanged"] = (
    subjectKey
  ) => {
    let invalidated = 0
    for (const [k, v] of viewerCardCache.entries()) {
      if (v.subjectKey === subjectKey) {
        viewerCardCache.delete(k)
        invalidated += 1
      }
    }
    return invalidated
  }

  const signEventCursor: SlackObjectLinksAndAnalyticsService["signEventCursor"] = (
    conversationKey,
    seq
  ) => {
    const payload = Buffer.from(
      JSON.stringify({ c: conversationKey, s: seq }),
      "utf8"
    ).toString("base64url")
    const mac = createHmac("sha256", opts.cursorSecret).update(payload, "utf8").digest("base64url")
    return `${payload}.${mac}`
  }

  const verifyEventCursor: SlackObjectLinksAndAnalyticsService["verifyEventCursor"] = (
    conversationKey,
    cursor
  ) => {
    const dot = cursor.indexOf(".")
    if (dot <= 0) return null
    const payload = cursor.slice(0, dot)
    const mac = cursor.slice(dot + 1)
    const want = createHmac("sha256", opts.cursorSecret).update(payload, "utf8").digest("base64url")
    if (mac !== want) return null
    try {
      const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
        c: string
        s: number
      }
      return parsed.c === conversationKey && Number.isInteger(parsed.s) ? parsed.s : null
    } catch {
      return null
    }
  }

  const paginateConversationEvents: SlackObjectLinksAndAnalyticsService["paginateConversationEvents"] =
    (input) => {
      // Read mailbox BEFORE history so an in-flight message transitioning from mailbox -> history
      // is guaranteed to appear in at least one of the two!
      const mailboxSnapshot = input.includeMailbox ? [...(input.pendingMailbox ?? [])] : undefined
      const sorted = [...input.allEvents].sort((a, b) => a.seq - b.seq)
      const limit = Math.min(Math.max(input.limit ?? 150, 1), 1_000)

      // Compute viewer unread position (never before viewer's own latest message!)
      let viewerLatestOwnSeq = 0
      for (const ev of sorted) {
        if (ev.authorAccountId === input.viewerAccountId && ev.seq > viewerLatestOwnSeq) {
          viewerLatestOwnSeq = ev.seq
        }
      }
      const effectiveReadSeq = Math.max(input.viewerLastReadSeq ?? 0, viewerLatestOwnSeq)
      const firstUnread = sorted.find((e) => e.seq > effectiveReadSeq)

      let slice = sorted
      if (input.beforeCursor) {
        const seq = verifyEventCursor(input.conversationKey, input.beforeCursor)
        if (seq !== null) {
          const filtered = sorted.filter((e) => e.seq < seq)
          slice = filtered.slice(Math.max(0, filtered.length - limit))
        }
      } else if (input.afterCursor) {
        const seq = verifyEventCursor(input.conversationKey, input.afterCursor)
        if (seq !== null) {
          slice = sorted.filter((e) => e.seq > seq).slice(0, limit)
        }
      } else if (input.aroundCursor) {
        const seq = verifyEventCursor(input.conversationKey, input.aroundCursor)
        if (seq !== null) {
          const idx = sorted.findIndex((e) => e.seq >= seq)
          const center = idx === -1 ? sorted.length - 1 : idx
          const half = Math.floor(limit / 2)
          const start = Math.max(0, center - half + 1)
          slice = sorted.slice(start, start + limit)
        }
      } else {
        slice = sorted.slice(Math.max(0, sorted.length - limit))
      }

      const firstSeq = slice[0]?.seq
      const lastSeq = slice[slice.length - 1]?.seq
      const hasEarlier = firstSeq !== undefined && sorted.length > 0 && firstSeq > sorted[0]!.seq
      const hasNewer =
        lastSeq !== undefined && sorted.length > 0 && lastSeq < sorted[sorted.length - 1]!.seq

      return {
        events: slice,
        ...(hasEarlier && firstSeq !== undefined
          ? { previousCursor: signEventCursor(input.conversationKey, firstSeq) }
          : {}),
        ...(hasNewer && lastSeq !== undefined
          ? { nextCursor: signEventCursor(input.conversationKey, lastSeq) }
          : {}),
        ...(!input.afterCursor && firstUnread
          ? { unreadCursor: signEventCursor(input.conversationKey, firstUnread.seq) }
          : {}),
        ...(lastSeq !== undefined
          ? { appendCursor: signEventCursor(input.conversationKey, lastSeq) }
          : {}),
        ...(mailboxSnapshot !== undefined ? { mailbox: mailboxSnapshot } : {})
      }
    }

  const computeMedian = (values: ReadonlyArray<number>): number | null => {
    if (values.length === 0) return null
    const s = [...values].sort((a, b) => a - b)
    const mid = Math.floor(s.length / 2)
    return s.length % 2 === 1 ? s[mid]! : Math.round((s[mid - 1]! + s[mid]!) / 2)
  }

  const computeCodeAnalytics: SlackObjectLinksAndAnalyticsService["computeCodeAnalytics"] = (
    prs,
    filterActorAccountId
  ) => {
    const filtered =
      filterActorAccountId !== undefined
        ? prs.filter((p) => p.requesterAccountId === filterActorAccountId)
        : prs

    const byRepoMap = new Map<
      string,
      Array<(typeof filtered)[number]>
    >()
    const allMergeDurations: Array<number> = []
    let totalMerged = 0
    let totalCost = 0

    for (const p of filtered) {
      totalCost += p.costUsdMicros
      if (p.state === "merged") {
        totalMerged += 1
        if (p.mergedAtMs !== undefined && p.mergedAtMs >= p.createdAtMs) {
          allMergeDurations.push(p.mergedAtMs - p.createdAtMs)
        }
      }
      const r = p.repo.toLowerCase()
      const list = byRepoMap.get(r) ?? []
      list.push(p)
      byRepoMap.set(r, list)
    }

    const byRepository: Array<RepositoryCodeAnalyticsSummary> = [...byRepoMap.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([repo, items]) => {
        const merged = items.filter((i) => i.state === "merged")
        const durations = merged
          .filter((i) => i.mergedAtMs !== undefined && i.mergedAtMs >= i.createdAtMs)
          .map((i) => i.mergedAtMs! - i.createdAtMs)
        const repoCost = items.reduce((acc, i) => acc + i.costUsdMicros, 0)
        return {
          repo,
          totalPullRequests: items.length,
          mergedPullRequests: merged.length,
          mergeRatePct:
            items.length > 0 ? Math.round((merged.length * 1000) / items.length) / 10 : 0,
          medianMergeTimeMs: computeMedian(durations),
          totalCostUsdMicros: repoCost
        }
      })

    return {
      totalPullRequests: filtered.length,
      mergedPullRequests: totalMerged,
      overallMergeRatePct:
        filtered.length > 0 ? Math.round((totalMerged * 1000) / filtered.length) / 10 : 0,
      overallMedianMergeTimeMs: computeMedian(allMergeDurations),
      totalCostUsdMicros: totalCost,
      byRepository
    }
  }

  return {
    registerObjectLinkType,
    resolveObjectCards,
    notifyObjectChanged,
    signEventCursor,
    verifyEventCursor,
    paginateConversationEvents,
    computeCodeAnalytics
  }
}
