// Firm reason: 6 (Desktop consent-gated Local -> Pro selective sync promoter with pre-egress secret scan #14462 Wave T4).
import crypto from "node:crypto"
import { detectSecretInMemoryText } from "@openagentsinc/agent"
import {
  admitSyncPromotion,
  OA_SCHEMA_SYNC_PROMOTE,
  type RuntimeTrack,
  type SyncScopeKind
} from "@openagentsinc/shared/mode.ts"
import { defaultApiHttpBoundary } from "@openagentsinc/shared/effect-http-client.ts"
import type { LocalMemoryBridge } from "./localMemoryBridge.ts"
import type { LocalProjectsStore } from "./localProjectsStore.ts"
import type { LocalTranscriptsStore } from "./localTranscriptsStore.ts"

export interface LocalSyncPromoteInput {
  readonly track: RuntimeTrack
  readonly offlineForced: boolean
  readonly explicitUserConsent: boolean
  readonly scopeKind: SyncScopeKind
  readonly itemIds: ReadonlyArray<string>
  readonly apiOrigin: string
  readonly authHeaders?: Readonly<Record<string, string>> | undefined
  readonly idempotencyKey?: string | undefined
  readonly targetProjectId?: string | undefined
}

export interface LocalSyncPromoteResult {
  readonly ok: boolean
  readonly promotionId?: string | undefined
  readonly promotedIds: ReadonlyArray<string>
  readonly blockedLocally: ReadonlyArray<{ readonly itemId: string; readonly reason: string }>
  readonly skippedRemotely: ReadonlyArray<{ readonly itemId: string; readonly reason: string }>
  readonly error?: string | undefined
}

export interface LocalSyncPromoterDeps {
  readonly projects?: LocalProjectsStore | undefined
  readonly transcripts?: LocalTranscriptsStore | undefined
  readonly memory?: LocalMemoryBridge | undefined
  readonly fetchImpl?: typeof globalThis.fetch | undefined
}

interface CandidatePayload {
  readonly id: string
  readonly title: string
  readonly content: string
  readonly markedLocalOnly: boolean
}

/**
 * Promotes explicitly selected Local items (Projects, Transcripts, or Memory facts)
 * to Pro Cloud via `POST /api/sync/promote`.
 *
 * Hard invariants:
 * - Zero network calls when `track !== "pro"`, `offlineForced === true`, or `explicitUserConsent !== true`.
 * - Pre-egress local secret scan runs BEFORE any HTTP payload is constructed, so secrets never leave the device.
 * - Local `syncState` is only updated to `"synced"` after a confirmed server receipt.
 */
export function createLocalSyncPromoter(deps: LocalSyncPromoterDeps) {
  const fetchFn: (input: string, init?: RequestInit) => Promise<Response> = deps.fetchImpl
    ? (input, init) => deps.fetchImpl!(input, init)
    : (input, init) => defaultApiHttpBoundary.fetch(input, init)

  const collectCandidates = (
    scopeKind: SyncScopeKind,
    itemIds: ReadonlyArray<string>
  ): ReadonlyArray<CandidatePayload> => {
    const wanted = new Set(itemIds.map((id) => id.trim()).filter(Boolean))
    if (wanted.size === 0) return []
    const out: Array<CandidatePayload> = []

    if (scopeKind === "project" && deps.projects) {
      for (const proj of deps.projects.listProjects()) {
        if (!wanted.has(proj.projectId)) continue
        out.push({
          id: proj.projectId,
          title: proj.name,
          content: proj.instructions,
          markedLocalOnly: false
        })
      }
    } else if (scopeKind === "transcript" && deps.transcripts) {
      for (const id of wanted) {
        const rec = deps.transcripts.getTranscript(id)
        if (!rec) continue
        out.push({
          id: rec.transcriptId,
          title: `${rec.source}:${rec.modelTier}`,
          content: rec.text,
          markedLocalOnly: false
        })
      }
    } else if (scopeKind === "memory" && deps.memory) {
      for (const fact of deps.memory.listFacts()) {
        if (!wanted.has(fact.key)) continue
        out.push({
          id: fact.key,
          title: `${fact.scope}:${fact.key}`,
          content: fact.value,
          markedLocalOnly: false
        })
      }
    }
    return out
  }

  return {
    promote: async (input: LocalSyncPromoteInput): Promise<LocalSyncPromoteResult> => {
      if (input.track !== "pro" || input.offlineForced) {
        return {
          ok: false,
          promotedIds: [],
          blockedLocally: [],
          skippedRemotely: [],
          error: "deny_mode: Pro mode with offlineForced=false is required for cloud promotion."
        }
      }
      if (!input.explicitUserConsent) {
        return {
          ok: false,
          promotedIds: [],
          blockedLocally: [],
          skippedRemotely: [],
          error: "deny_consent: explicitUserConsent must be true to promote Local items."
        }
      }

      const candidates = collectCandidates(input.scopeKind, input.itemIds)
      if (candidates.length === 0) {
        return {
          ok: false,
          promotedIds: [],
          blockedLocally: [],
          skippedRemotely: [],
          error: "No matching Local items found to promote."
        }
      }

      const cleanItems: Array<CandidatePayload> = []
      const blockedLocally: Array<{ readonly itemId: string; readonly reason: string }> = []

      for (const item of candidates) {
        const secretHit =
          detectSecretInMemoryText(item.title) ?? detectSecretInMemoryText(item.content)
        const verdict = admitSyncPromotion({
          track: input.track,
          offlineForced: input.offlineForced,
          explicitUserConsent: input.explicitUserConsent,
          itemMarkedLocalOnly: item.markedLocalOnly,
          secretScanClean: secretHit === null,
          scopeKind: input.scopeKind
        })
        if (verdict !== "allow") {
          blockedLocally.push({
            itemId: item.id,
            reason: secretHit ? `secret_detected:${secretHit}` : verdict
          })
          continue
        }
        cleanItems.push(item)
      }

      if (cleanItems.length === 0) {
        return {
          ok: false,
          promotedIds: [],
          blockedLocally,
          skippedRemotely: [],
          error: "All selected items were blocked locally before upload."
        }
      }

      const origin = input.apiOrigin.replace(/\/+$/, "")
      const idempotencyKey =
        input.idempotencyKey?.trim() ||
        `prom_${input.scopeKind}_${crypto.randomUUID().slice(0, 12)}`

      const res = await fetchFn(`${origin}/api/sync/promote`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(input.authHeaders ?? {})
        },
        body: JSON.stringify({
          schema: OA_SCHEMA_SYNC_PROMOTE,
          scopeKind: input.scopeKind,
          itemIds: cleanItems.map((i) => i.id),
          explicitUserConsent: true,
          idempotencyKey,
          offlineForced: false,
          ...(input.targetProjectId ? { targetProjectId: input.targetProjectId } : {}),
          items: cleanItems
        })
      })

      if (!res.ok) {
        const text = await res.text().catch(() => "")
        return {
          ok: false,
          promotedIds: [],
          blockedLocally,
          skippedRemotely: [],
          error: `Remote promotion failed (HTTP ${res.status}): ${text.slice(0, 180)}`
        }
      }

      const body = (await res.json()) as {
        readonly ok?: boolean
        readonly promotionId?: string
        readonly results?: ReadonlyArray<{
          readonly itemId: string
          readonly promoted: boolean
          readonly reason?: string
        }>
      }

      const promotedIds: Array<string> = []
      const skippedRemotely: Array<{ readonly itemId: string; readonly reason: string }> = []
      for (const row of body.results ?? []) {
        if (row.promoted) {
          promotedIds.push(row.itemId)
          if (input.scopeKind === "project" && deps.projects) {
            deps.projects.updateProject(row.itemId, { syncState: "synced" })
          } else if (input.scopeKind === "transcript" && deps.transcripts) {
            deps.transcripts.markSyncState(row.itemId, "synced")
          }
        } else {
          skippedRemotely.push({
            itemId: row.itemId,
            reason: row.reason ?? "denied"
          })
        }
      }

      return {
        ok: promotedIds.length > 0,
        ...(body.promotionId ? { promotionId: body.promotionId } : {}),
        promotedIds,
        blockedLocally,
        skippedRemotely
      }
    }
  }
}
