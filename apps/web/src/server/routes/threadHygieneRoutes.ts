/**
 * Authenticated Thread Hygiene, Side-Chat (`/side` & `/btw`), and Global Full-Text Search routes:
 * - `POST /api/sessions/:id/fork` — Fork conversation from any turn or assistant message
 * - `POST /api/sessions/:id/settle` — Settle / unsettle thread & close idle PTY terminals
 * - `POST /api/sessions/:id/snooze` — Snooze (preset / custom timestamp) or wake thread
 * - `POST /api/sessions/:id/archive` — Archive or restore thread
 * - `POST /api/sessions/:id/read` — Mark thread read or unread
 * - `POST /api/sessions/auto-settle` — Auto-settle inactive threads (N days) or PR-merged thread
 * - `POST /api/sessions/:id/side-chat` — Create / append ephemeral or persistent `/side` / `/btw` side chat
 * - `POST /api/sessions/:id/side-chat/:sideChatId/promote` — Promote a side chat to a standalone thread
 * - `GET  /api/search` — Full-text search (`"exact phrase"` + tokens) across conversations, projects, PRs & settings
 */
import { Effect } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import {
  foldCloudEventsToSnapshot,
  makeConversationId,
  makeTurnId
} from "@openagentsinc/shared/cloud-wire.ts"
import {
  buildSearchSnippet,
  isThreadSettled,
  isThreadSnoozed,
  matchesParsedSearchQuery,
  parseSearchQuery,
  parseSnoozeUntilMs,
  type GlobalSearchHit,
  type GlobalSearchResponse
} from "@openagentsinc/shared/thread-hygiene.ts"
import { Auth, AuthError, resolvePrincipalSessionId, type AuthPrincipal } from "../Auth.ts"
import { ProjectWorkspaceStore } from "../ProjectWorkspaceStore.ts"
import { EventStoreError, SessionEventStore } from "../SessionEventStore.ts"
import { SyncTokenService } from "../SyncTokenService.ts"
import { TeamProjectStore } from "../TeamProjectStore.ts"
import { TerminalService } from "../TerminalService.ts"
import { declareRoute, type DeclaredRouteSpec } from "./routeAuth.ts"

const ROUTE_FORK: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/sessions/:id/fork",
  authScope: "authenticated",
  summary: "Fork a conversation from any turn or assistant message into a new branched conversation"
}

const ROUTE_SETTLE: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/sessions/:id/settle",
  authScope: "authenticated",
  summary: "Settle or unsettle a conversation, toggle auto-settle opt-out, and close idle PTY terminals on settle"
}

const ROUTE_SNOOZE: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/sessions/:id/snooze",
  authScope: "authenticated",
  summary: "Snooze a conversation using a preset or custom timestamp, or wake a snoozed conversation"
}

const ROUTE_ARCHIVE: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/sessions/:id/archive",
  authScope: "authenticated",
  summary: "Archive or restore a conversation"
}

const ROUTE_READ: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/sessions/:id/read",
  authScope: "authenticated",
  summary: "Mark a conversation as read or unread"
}

const ROUTE_AUTO_SETTLE: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/sessions/auto-settle",
  authScope: "authenticated",
  summary: "Run auto-settle for inactive threads (configurable days) or a merged pull request"
}

const ROUTE_SIDE_CHAT: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/sessions/:id/side-chat",
  authScope: "authenticated",
  summary: "Create or append to a side chat (/side or /btw) linked to a parent thread with shared context"
}

const ROUTE_SIDE_CHAT_PROMOTE: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/sessions/:id/side-chat/:sideChatId/promote",
  authScope: "authenticated",
  summary: "Promote a side chat into a full standalone conversation"
}

const ROUTE_GLOBAL_SEARCH: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/search",
  authScope: "authenticated",
  summary: "Full-text search across conversations (titles + messages), projects, pull requests, and settings"
}

export const THREAD_HYGIENE_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = [
  ROUTE_FORK,
  ROUTE_SETTLE,
  ROUTE_SNOOZE,
  ROUTE_ARCHIVE,
  ROUTE_READ,
  ROUTE_AUTO_SETTLE,
  ROUTE_SIDE_CHAT,
  ROUTE_SIDE_CHAT_PROMOTE,
  ROUTE_GLOBAL_SEARCH
]

const NO_STORE_HEADERS = { "cache-control": "no-store" } as const

const toLowercaseHeaders = (
  headers: Readonly<Record<string, string | ReadonlyArray<string> | undefined>>
): Record<string, string | undefined> => {
  const out: Record<string, string | undefined> = {}
  for (const [k, v] of Object.entries(headers)) {
    out[k.toLowerCase()] = Array.isArray(v) ? v.join(", ") : typeof v === "string" ? v : undefined
  }
  return out
}

const jsonResponse = (body: unknown, status = 200) =>
  HttpServerResponse.json(body, { status, headers: NO_STORE_HEADERS }).pipe(Effect.orDie)

const jsonError = (status: number, error: string) => jsonResponse({ error }, status)

const mapAnyError = (err: unknown) => {
  if (err instanceof AuthError) {
    return jsonError(err.status, err.message)
  }
  if (err instanceof EventStoreError) {
    return jsonError(err.status, err.message)
  }
  const msg = err instanceof Error ? err.message : String(err)
  return jsonError(500, msg)
}

interface SettingsCatalogEntry {
  readonly id: string
  readonly section: string
  readonly title: string
  readonly subtitle: string
  readonly keywords: string
}

const SETTINGS_CATALOG: ReadonlyArray<SettingsCatalogEntry> = [
  {
    id: "setting:general",
    section: "general",
    title: "General Settings",
    subtitle: "Workspace defaults, models, and thread hygiene",
    keywords: "general workspace model defaults auto settle inactive days thread hygiene activity log zen mode minimap screen reader announcer"
  },
  {
    id: "setting:keybindings",
    section: "keybindings",
    title: "Keyboard Shortcuts & Keybindings",
    subtitle: "Customize shortcuts, chords, F6 focus cycling, and command bindings",
    keywords: "keybindings keyboard shortcuts hotkeys bind f6 focus zen mode find command palette side chat undo reopen tab"
  },
  {
    id: "setting:account",
    section: "account",
    title: "Account & Authentication",
    subtitle: "Profile, GitHub integration, and active sessions",
    keywords: "account profile github login sign out session auth"
  },
  {
    id: "setting:providers",
    section: "providers",
    title: "Providers & Subscriptions",
    subtitle: "Connected AI provider accounts, models, and quotas",
    keywords: "providers anthropic openai google gemini codex claude subscriptions api key oauth"
  },
  {
    id: "setting:environments",
    section: "environments",
    title: "Environments & Sandboxes",
    subtitle: "Cloud sandbox templates, repos, and setup scripts",
    keywords: "environments sandboxes containers repos setup command"
  },
  {
    id: "setting:billing",
    section: "billing",
    title: "Usage & Billing",
    subtitle: "Account balance, usage telemetry, and invoices",
    keywords: "billing credits usage balance cost msat spend"
  },
  {
    id: "setting:teams",
    section: "teams",
    title: "Teams & Workspaces",
    subtitle: "Team membership, roles, and shared projects",
    keywords: "teams members invite roles shared workspace"
  },
  {
    id: "setting:mobile",
    section: "mobile",
    title: "Mobile Push & Live Activities",
    subtitle: "Push notifications, quiet hours, and connected devices",
    keywords: "mobile ios android push notifications live activities quiet hours"
  }
]

const closeIdleSessionTerminals = (
  terminalService: typeof TerminalService.Service,
  sessionId: string
): Effect.Effect<ReadonlyArray<string>> =>
  Effect.gen(function*() {
    if (!terminalService.attached) return []
    const listed = yield* terminalService
      .listTerminals(sessionId)
      .pipe(Effect.catch(() => Effect.succeed({ sessionId, terminals: [] })))
    const closedIds: Array<string> = []
    for (const term of listed.terminals) {
      if (term.status === "exited" || term.status === "running") {
        const res = yield* terminalService
          .closeTerminal(sessionId, term.terminalId)
          .pipe(Effect.catch(() => Effect.succeed({ closed: false })))
        if (res.closed) closedIds.push(term.terminalId)
      }
    }
    return closedIds
  })

const buildParentContextSummary = (
  title: string,
  events: ReadonlyArray<Parameters<typeof foldCloudEventsToSnapshot>[2][number]>
): string => {
  const snap = foldCloudEventsToSnapshot("parent", null, events)
  const recent = snap.messages.slice(-4)
  if (recent.length === 0) {
    return title.trim().length > 0 ? `Parent thread: ${title.trim()}` : ""
  }
  const lines: Array<string> = []
  if (title.trim().length > 0) lines.push(`Parent thread: ${title.trim()}`)
  for (const m of recent) {
    const snippet = (m.text || "").replace(/\s+/g, " ").trim().slice(0, 240)
    if (snippet.length > 0) {
      lines.push(`${m.role === "user" ? "User" : "Assistant"}: ${snippet}`)
    }
  }
  return lines.join("\n")
}

export const ThreadHygieneRoutes = HttpRouter.addAll(
  Effect.gen(function*() {
    const auth = yield* Auth
    const syncTokens = yield* SyncTokenService
    const store = yield* SessionEventStore
    const teamProjectStore = yield* TeamProjectStore
    const projectWorkspaceStore = yield* ProjectWorkspaceStore
    const terminalService = yield* TerminalService

    const authenticate = (
      req: HttpServerRequest.HttpServerRequest
    ): Effect.Effect<AuthPrincipal, AuthError> =>
      Effect.gen(function*() {
        const headers = toLowercaseHeaders(req.headers)
        return yield* auth.resolveHeaders(headers, req.method).pipe(
          Effect.catch((err) => {
            const authHeader = headers["authorization"] ?? ""
            if (authHeader.toLowerCase().startsWith("bearer ")) {
              const token = authHeader.slice(7).trim()
              if (token.length > 0) {
                return syncTokens.verifySyncToken(token).pipe(
                  Effect.map(
                    (verified): AuthPrincipal => ({
                      accountId: verified.claims.sub,
                      sessionId: verified.claims.sid,
                      kind: "person",
                      authMethod: "bearer",
                      label: verified.claims.name || "sync-token",
                      ...(verified.claims.email ? { email: verified.claims.email } : {})
                    })
                  ),
                  Effect.catch(() => Effect.fail(err))
                )
              }
            }
            return Effect.fail(err)
          })
        )
      })

    const readJsonBody = (
      req: HttpServerRequest.HttpServerRequest
    ): Effect.Effect<Record<string, unknown>> =>
      req.json.pipe(
        Effect.map((v) =>
          v && typeof v === "object" && !Array.isArray(v)
            ? (v as Record<string, unknown>)
            : {}
        ),
        Effect.catch(() => Effect.succeed({} as Record<string, unknown>))
      )

    const resolveSessionParam = (principal: AuthPrincipal) =>
      HttpRouter.params.pipe(
        Effect.map((p) => (p["id"] ?? "").trim() || resolvePrincipalSessionId(principal))
      )

    return [
      declareRoute(ROUTE_FORK, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const sessionId = yield* resolveSessionParam(principal)
          const body = yield* readJsonBody(req)
          const turnId = typeof body["turnId"] === "string" ? body["turnId"].trim() : undefined
          const messageId =
            typeof body["messageId"] === "string" ? body["messageId"].trim() : undefined
          const title = typeof body["title"] === "string" ? body["title"].trim() : undefined

          const result = yield* store.forkConversation(principal.accountId, sessionId, {
            ...(turnId ? { turnId } : {}),
            ...(messageId ? { messageId } : {}),
            ...(title ? { title } : {})
          })
          return yield* jsonResponse(result, 201)
        }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(ROUTE_SETTLE, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const sessionId = yield* resolveSessionParam(principal)
          const body = yield* readJsonBody(req)
          const settled = body["settled"] !== false
          const autoSettleOptOut =
            typeof body["autoSettleOptOut"] === "boolean" ? body["autoSettleOptOut"] : undefined
          const now = Date.now()

          const existing = yield* store.getConversation(principal.accountId, sessionId)
          if (!existing) {
            return yield* jsonError(404, "Conversation not found")
          }

          const updated = yield* store.updateConversationMeta(principal.accountId, sessionId, {
            settledAtMs: settled ? now : null,
            ...(settled ? { snoozedUntilMs: null } : {}),
            ...(autoSettleOptOut !== undefined ? { autoSettleOptOut } : {})
          })

          const closedTerminalIds = settled
            ? yield* closeIdleSessionTerminals(terminalService, sessionId)
            : []

          return yield* jsonResponse({
            conversation: updated,
            settled,
            closedTerminalIds
          })
        }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(ROUTE_SNOOZE, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const sessionId = yield* resolveSessionParam(principal)
          const body = yield* readJsonBody(req)

          const existing = yield* store.getConversation(principal.accountId, sessionId)
          if (!existing) {
            return yield* jsonError(404, "Conversation not found")
          }

          const parsed = parseSnoozeUntilMs({
            ...(typeof body["preset"] === "string" ? { preset: body["preset"] } : {}),
            ...(typeof body["untilMs"] === "number" || body["untilMs"] === null
              ? { untilMs: body["untilMs"] as number | null }
              : {}),
            ...(typeof body["untilIso"] === "string" || body["untilIso"] === null
              ? { untilIso: body["untilIso"] as string | null }
              : {}),
            ...(typeof body["wake"] === "boolean" ? { wake: body["wake"] } : {})
          })
          if (!parsed.ok) {
            return yield* jsonError(400, parsed.error)
          }

          const updated = yield* store.updateConversationMeta(principal.accountId, sessionId, {
            snoozedUntilMs: parsed.untilMs
          })
          return yield* jsonResponse({
            conversation: updated,
            snoozedUntilMs: parsed.untilMs
          })
        }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(ROUTE_ARCHIVE, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const sessionId = yield* resolveSessionParam(principal)
          const body = yield* readJsonBody(req)
          const archived = body["archived"] !== false
          const now = Date.now()

          const existing = yield* store.getConversation(principal.accountId, sessionId)
          if (!existing) {
            return yield* jsonError(404, "Conversation not found")
          }

          const updated = yield* store.updateConversationMeta(principal.accountId, sessionId, {
            archived,
            archivedAtMs: archived ? now : null
          })
          const closedTerminalIds = archived
            ? yield* closeIdleSessionTerminals(terminalService, sessionId)
            : []
          return yield* jsonResponse({
            conversation: updated,
            archived,
            closedTerminalIds
          })
        }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(ROUTE_READ, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const sessionId = yield* resolveSessionParam(principal)
          const body = yield* readJsonBody(req)
          const unread = body["unread"] === true
          const now = Date.now()

          const existing = yield* store.getConversation(principal.accountId, sessionId)
          if (!existing) {
            return yield* jsonError(404, "Conversation not found")
          }

          if (!unread && existing.unread !== true) {
            return yield* jsonResponse({
              conversation: existing,
              unread: false
            })
          }

          const updated = yield* store.updateConversationMeta(principal.accountId, sessionId, {
            unread,
            ...(unread ? {} : { lastReadAtMs: now })
          })
          return yield* jsonResponse({
            conversation: updated,
            unread
          })
        }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(ROUTE_AUTO_SETTLE, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const body = yield* readJsonBody(req)
          const prMerged = body["prMerged"] === true
          const nowMs = typeof body["nowMs"] === "number" ? body["nowMs"] : undefined

          const result = prMerged
            ? yield* store.autoSettleByPrMerge(principal.accountId, {
                ...(typeof body["conversationId"] === "string"
                  ? { conversationId: body["conversationId"] }
                  : {}),
                ...(typeof body["branchName"] === "string"
                  ? { branchName: body["branchName"] }
                  : {}),
                ...(typeof body["projectId"] === "string"
                  ? { projectId: body["projectId"] }
                  : {}),
                ...(nowMs !== undefined ? { nowMs } : {})
              })
            : yield* store.autoSettleInactiveConversations(principal.accountId, {
                ...(typeof body["inactiveDays"] === "number"
                  ? { inactiveDays: body["inactiveDays"] }
                  : {}),
                ...(nowMs !== undefined ? { nowMs } : {})
              })

          const closedTerminalsByConversation: Record<string, ReadonlyArray<string>> = {}
          for (const convId of result.settledConversationIds) {
            const closed = yield* closeIdleSessionTerminals(terminalService, convId)
            if (closed.length > 0) closedTerminalsByConversation[convId] = closed
          }

          return yield* jsonResponse({
            ...result,
            closedTerminalsByConversation
          })
        }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(ROUTE_SIDE_CHAT, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const parentId = yield* resolveSessionParam(principal)
          const body = yield* readJsonBody(req)
          const prompt = typeof body["prompt"] === "string" ? body["prompt"].trim() : ""
          const requestedTitle = typeof body["title"] === "string" ? body["title"].trim() : ""
          const existingSideChatId =
            typeof body["sideChatId"] === "string" ? body["sideChatId"].trim() : ""
          const persistPrompt = body["persistPrompt"] === true

          const parent = yield* store.getConversation(principal.accountId, parentId)
          const parentEvents = parent
            ? yield* store.listEvents(principal.accountId, parent.id, 0, 200).pipe(
                Effect.catch(() => Effect.succeed([]))
              )
            : []
          const contextSummary = buildParentContextSummary(parent?.title ?? "", parentEvents)

          let sideChat =
            existingSideChatId.length > 0
              ? yield* store.getConversation(principal.accountId, existingSideChatId)
              : null

          if (!sideChat) {
            const sideId = existingSideChatId || makeConversationId()
            const derivedTitle =
              requestedTitle ||
              (prompt.length > 0
                ? prompt.slice(0, 64)
                : parent?.title
                  ? `Side: ${parent.title.slice(0, 48)}`
                  : "Side chat")
            sideChat = yield* store.createConversation(principal.accountId, {
              id: sideId,
              title: derivedTitle,
              workspace: parent?.workspace ?? "",
              sourceDevice: "web",
              ...(parent?.teamId ? { teamId: parent.teamId } : {}),
              ...(parent?.projectId ? { projectId: parent.projectId } : {}),
              ...(parent?.branchName ? { branchName: parent.branchName } : {}),
              parentSessionId: parentId,
              isSideChat: true
            })
          }

          if (persistPrompt && prompt.length > 0) {
            const turnId = makeTurnId()
            yield* store.appendEvent(principal.accountId, {
              conversation: sideChat.id,
              turn: turnId,
              event: { kind: "user_message", text: prompt },
              compute: "cloud",
              sourceDevice: "web",
              workspace: sideChat.workspace
            })
          }

          return yield* jsonResponse(
            {
              conversation: sideChat,
              parentSessionId: parentId,
              contextSummary
            },
            201
          )
        }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(ROUTE_SIDE_CHAT_PROMOTE, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const parentId = yield* resolveSessionParam(principal)
          const params = yield* HttpRouter.params
          const sideChatId = (params["sideChatId"] ?? "").trim()
          if (sideChatId.length === 0) {
            return yield* jsonError(400, "Missing sideChatId")
          }
          const body = yield* readJsonBody(req)
          const title = typeof body["title"] === "string" ? body["title"].trim() : ""

          const existing = yield* store.getConversation(principal.accountId, sideChatId)
          if (!existing) {
            return yield* jsonError(404, "Side chat not found")
          }

          const promoted = yield* store.updateConversationMeta(principal.accountId, sideChatId, {
            isSideChat: false,
            ...(title.length > 0 ? { title } : {})
          })

          return yield* jsonResponse({
            conversation: promoted,
            promotedFromParentId: existing.parentSessionId ?? parentId
          })
        }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(ROUTE_GLOBAL_SEARCH, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const url = new URL(req.url, "http://localhost")
          const rawQuery = (url.searchParams.get("q") ?? "").trim()
          const includeArchived = url.searchParams.get("includeArchived") !== "0"
          const limitRaw = Number(url.searchParams.get("limit") ?? "40")
          const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(Math.floor(limitRaw), 1), 100) : 40
          const parsed = parseSearchQuery(rawQuery)
          const now = Date.now()

          // 1. Conversations (titles + full-text message/turn content)
          const convHits = yield* store.searchConversations(principal.accountId, rawQuery, {
            includeArchived,
            limit: Math.min(limit, 50)
          })

          const hits: Array<GlobalSearchHit> = []
          let convCount = 0
          let projectCount = 0
          let prCount = 0
          let settingCount = 0

          for (const hit of convHits) {
            convCount += 1
            const conv = hit.conversation
            const settled = isThreadSettled(conv)
            const snoozed = isThreadSnoozed(conv, now)
            hits.push({
              id: `conv:${conv.id}`,
              kind: "conversation",
              title: conv.title.trim() || "Untitled session",
              subtitle:
                hit.matchSource === "message"
                  ? "Matched in transcript"
                  : conv.branchName
                    ? `Branch ${conv.branchName}`
                    : conv.workspace || "Conversation",
              ...(hit.snippet ? { snippet: hit.snippet } : {}),
              ...(hit.matchTerm ? { matchTerm: hit.matchTerm } : {}),
              conversationId: conv.id,
              ...(conv.projectId ? { projectId: conv.projectId } : {}),
              archived: conv.archived,
              settled,
              snoozed,
              updatedAtMs: conv.updatedAtMs,
              score: hit.score
            })
          }

          // 2. Projects & 3. Pull Requests across accessible projects
          const projects = yield* teamProjectStore
            .listProjects(principal.accountId, { includeArchived })
            .pipe(Effect.catch(() => Effect.succeed([])))

          for (const proj of projects) {
            const projHay = `${proj.name} ${proj.slug} ${proj.description ?? ""} ${proj.repos.map((r) => r.slug).join(" ")}`
            if (parsed.isEmpty || matchesParsedSearchQuery(projHay, parsed)) {
              projectCount += 1
              const snip = buildSearchSnippet(
                proj.description || proj.repos.map((r) => r.slug).join(", ") || proj.slug,
                parsed,
                120
              )
              hits.push({
                id: `project:${proj.id}`,
                kind: "project",
                title: proj.name,
                subtitle: proj.repos[0]?.slug || proj.slug,
                ...(snip.snippet ? { snippet: snip.snippet } : {}),
                ...(snip.matchTerm ? { matchTerm: snip.matchTerm } : {}),
                projectId: proj.id,
                archived: proj.archived,
                updatedAtMs: proj.updatedAtMs,
                score: parsed.isEmpty ? 20 : 85
              })
            }

            const ws = yield* projectWorkspaceStore
              .getWorkspace(principal.accountId, proj.id)
              .pipe(Effect.catch(() => Effect.succeed(null)))
            if (ws) {
              for (const pr of ws.pullRequests) {
                const prHay = `${pr.title} #${pr.prNumber} ${pr.repoSlug} ${pr.branchName} ${pr.status}`
                if (!parsed.isEmpty && matchesParsedSearchQuery(prHay, parsed)) {
                  prCount += 1
                  const snip = buildSearchSnippet(
                    `${pr.repoSlug}#${pr.prNumber} (${pr.status}) — ${pr.title}`,
                    parsed,
                    120
                  )
                  hits.push({
                    id: `pr:${pr.id}`,
                    kind: "pull_request",
                    title: `#${pr.prNumber} ${pr.title}`,
                    subtitle: `${pr.repoSlug} · ${pr.status}`,
                    ...(snip.snippet ? { snippet: snip.snippet } : {}),
                    ...(snip.matchTerm ? { matchTerm: snip.matchTerm } : {}),
                    projectId: pr.projectId,
                    ...(pr.conversationId ? { conversationId: pr.conversationId } : {}),
                    prNumber: pr.prNumber,
                    repoSlug: pr.repoSlug,
                    updatedAtMs: pr.updatedAtMs,
                    score: 80
                  })
                }
              }
            }
          }

          // 4. Settings sections
          for (const entry of SETTINGS_CATALOG) {
            const hay = `${entry.title} ${entry.subtitle} ${entry.keywords}`
            if (!parsed.isEmpty && matchesParsedSearchQuery(hay, parsed)) {
              settingCount += 1
              hits.push({
                id: entry.id,
                kind: "setting",
                title: entry.title,
                subtitle: entry.subtitle,
                settingSection: entry.section,
                score: 70
              })
            }
          }

          hits.sort((a, b) => {
            if (b.score !== a.score) return b.score - a.score
            return (b.updatedAtMs ?? 0) - (a.updatedAtMs ?? 0)
          })

          const payload: GlobalSearchResponse = {
            query: rawQuery,
            phrases: [...parsed.phrases],
            tokens: [...parsed.tokens],
            hits: hits.slice(0, limit),
            counts: {
              conversations: convCount,
              projects: projectCount,
              pullRequests: prCount,
              settings: settingCount
            }
          }
          return yield* jsonResponse(payload)
        }).pipe(Effect.catch(mapAnyError))
      )
    ]
  })
)
