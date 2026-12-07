// Firm reason: 1 (Modular DesktopHostHub consult_read + DisclosurePolicy evaluation helper for ProGovernanceService, #14386).
import { Effect } from "effect"
import type {
  AcpConsultCitation,
  AcpConsultRequest,
  AcpConsultResponse,
  DisclosurePolicyRecord,
  DisclosureScopeKind
} from "@openagentsinc/shared/pro-governance.ts"
import type { DesktopHostHubApi } from "./DesktopHostHub.ts"
import type { InteractionServiceApi } from "./InteractionService.ts"
import type { MemoryLedgerStoreApi } from "./MemoryLedgerStore.ts"

export interface ExecuteDesktopAwareConsultDeps<TErr> {
  readonly interactionService: InteractionServiceApi
  readonly memoryLedger: MemoryLedgerStoreApi
  readonly desktopHostHub?: DesktopHostHubApi | null | undefined
  readonly checkApprovedInteraction: (
    accountId: string,
    projectId: string | undefined,
    approvedInteractionId: string | undefined
  ) => Effect.Effect<boolean>
  readonly makeError: (message: string, status: number, code: string) => TErr
}

export const scrubDisclosureSnippet = (
  rawText: string,
  redactedFields: ReadonlyArray<string>
): { readonly text: string; readonly count: number } => {
  let out = rawText
  let count = 0
  for (const field of redactedFields) {
    const clean = field.trim()
    if (!clean) continue
    const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    const re = new RegExp(`("${escaped}"\\s*:\\s*"|${escaped}\\s*[:=]\\s*)([^"\\s,;}\\]]+)`, "gi")
    out = out.replace(re, (_m, prefix: string) => {
      count += 1
      return `${prefix}[REDACTED]`
    })
  }
  return { text: out, count }
}

export const executeDesktopAwarePeerConsult = <TErr>(
  deps: ExecuteDesktopAwareConsultDeps<TErr>,
  input: {
    readonly callerAccountId: string
    readonly projectId: string
    readonly teamIds: ReadonlySet<string>
    readonly req: AcpConsultRequest
    readonly peerPolicy?: DisclosurePolicyRecord | undefined
    readonly projectPolicy?: DisclosurePolicyRecord | undefined
  }
): Effect.Effect<AcpConsultResponse, TErr> =>
  Effect.gen(function*() {
    const { callerAccountId, projectId, teamIds, req, peerPolicy, projectPolicy } = input
    const targetId = req.targetAccountId.trim().replace(/^@/, "")

    const allObserverGrants = [
      ...(peerPolicy?.observerGrants ?? []),
      ...(projectPolicy?.observerGrants ?? [])
    ]
    const matchingGrants = allObserverGrants.filter(
      (g) =>
        g.observerPrincipalId === callerAccountId ||
        g.observerPrincipalId === projectId ||
        g.observerPrincipalId === "*" ||
        teamIds.has(g.observerPrincipalId)
    )
    const autoAllowed = matchingGrants.some((g) => g.allowAutoConsult)

    // Compute allowedScopes intersection across policy + matching observer grants
    const explicitPolicyScopes = peerPolicy?.allowedScopes ?? projectPolicy?.allowedScopes
    const explicitGrantScopes = matchingGrants
      .map((g) => g.allowedScopes)
      .find((s): s is ReadonlyArray<DisclosureScopeKind> => Array.isArray(s) && s.length > 0)
    const allowedScopeSet: ReadonlySet<DisclosureScopeKind> = new Set(
      explicitPolicyScopes && explicitPolicyScopes.length > 0
        ? explicitPolicyScopes
        : explicitGrantScopes && explicitGrantScopes.length > 0
          ? explicitGrantScopes
          : (["user", "project", "team", "desktop"] as const)
    )

    const requireSignoffScopes = new Set<DisclosureScopeKind>([
      ...(peerPolicy?.requireSignoffScopes ?? []),
      ...(projectPolicy?.requireSignoffScopes ?? [])
    ])
    const requiresExplicitSignoff =
      !autoAllowed ||
      Array.from(requireSignoffScopes).some((sc) => allowedScopeSet.has(sc))

    const hasApprovedSignoff = yield* deps.checkApprovedInteraction(
      callerAccountId,
      projectId,
      req.approvedInteractionId
    )

    if (requiresExplicitSignoff && !hasApprovedSignoff) {
      const gatedLabel =
        requireSignoffScopes.size > 0
          ? ` (disclosure_signoff required for scopes: ${Array.from(requireSignoffScopes).join(", ")})`
          : ""
      const created = yield* deps.interactionService
        .createInteraction(callerAccountId, projectId, {
          kind: "review",
          recipientAccountId: targetId,
          recipientRef: `@${targetId}`,
          title: `disclosure_signoff: Context consultation request from ${callerAccountId}`,
          prompt: `${req.question.trim()}${gatedLabel}`,
          choices: [
            { id: "opt_approve", label: "Approve & share grounded context", recommended: true },
            { id: "opt_deny", label: "Decline" }
          ],
          allowFreeform: true,
          channel: "in_app",
          resumeMode: "confirm",
          ...(req.callerConversationId
            ? { targetKind: "conversation", targetId: req.callerConversationId }
            : { targetKind: "acp_delegation", targetId: projectId })
        })
        .pipe(
          Effect.mapError((e) => deps.makeError(e.message, e.status, "interaction_error"))
        )

      return {
        status: "pending_signoff" as const,
        targetAccountId: targetId,
        citations: [],
        signoffInteractionId: created.interaction.interactionId,
        redactedFieldCount: 0
      }
    }

    const maxRows = Math.max(
      1,
      Math.min(
        24,
        Math.floor(peerPolicy?.maxRows ?? projectPolicy?.maxRows ?? 8)
      )
    )
    const redactedFields = Array.from(
      new Set([
        ...(peerPolicy?.redactedFields ?? []),
        ...(projectPolicy?.redactedFields ?? [])
      ])
    )

    const [peerFacts, projFacts, desktopResult] = yield* Effect.all([
      allowedScopeSet.has("user")
        ? deps.memoryLedger
            .searchFacts(targetId, {
              scope: "user",
              ownerKey: targetId,
              query: req.question,
              limit: maxRows
            })
            .pipe(Effect.orElseSucceed(() => ({ facts: [], conflicts: [] })))
        : Effect.succeed({ facts: [], conflicts: [] }),
      allowedScopeSet.has("project")
        ? deps.memoryLedger
            .searchFacts(callerAccountId, {
              scope: "project",
              ownerKey: projectId,
              query: req.question,
              limit: maxRows
            })
            .pipe(Effect.orElseSucceed(() => ({ facts: [], conflicts: [] })))
        : Effect.succeed({ facts: [], conflicts: [] }),
      allowedScopeSet.has("desktop") && deps.desktopHostHub
        ? deps.desktopHostHub
            .invokeConsultRead(targetId, {
              request: {
                action: "search",
                query: req.question,
                source: "all",
                limit: maxRows
              },
              timeoutMs: 8_000
            })
            .pipe(Effect.orElseSucceed(() => null))
        : Effect.succeed(null)
    ])

    let redactedFieldCount = 0
    const scrub = (raw: string): string => {
      const r = scrubDisclosureSnippet(raw, redactedFields)
      redactedFieldCount += r.count
      return r.text
    }

    const rawCitations: Array<AcpConsultCitation> = []
    if (desktopResult && desktopResult.response.ok && Array.isArray(desktopResult.response.hits)) {
      for (const hit of desktopResult.response.hits) {
        rawCitations.push({
          sourceId: `desktop:${desktopResult.hostId}:${hit.chatId}`,
          sourceKind: "desktop_consult",
          title: scrub(hit.title || hit.chatId),
          snippet: scrub(hit.matchSnippet || hit.preview)
        })
      }
    }
    for (const r of peerFacts.facts) {
      rawCitations.push({
        sourceId: r.fact.factId,
        sourceKind: "peer_memory",
        title: scrub(r.fact.key),
        snippet: scrub(r.fact.text)
      })
    }
    for (const r of projFacts.facts) {
      rawCitations.push({
        sourceId: r.fact.factId,
        sourceKind: "project_memory",
        title: scrub(r.fact.key),
        snippet: scrub(r.fact.text)
      })
    }

    const citations = rawCitations.slice(0, maxRows)
    const synthesizedAnswer =
      citations.length > 0
        ? `Grounded context from @${targetId} (${citations.length} citation${citations.length === 1 ? "" : "s"}):\n` +
          citations.map((c, idx) => `${idx + 1}. **${c.title}**: ${c.snippet}`).join("\n")
        : `No matching standing notes found in @${targetId}'s authorized context for "${req.question}".`

    return {
      status: "answered" as const,
      targetAccountId: targetId,
      ...(desktopResult ? { desktopHostId: desktopResult.hostId } : {}),
      answer: synthesizedAnswer,
      citations,
      redactedFieldCount
    }
  })
