// Firm reason: 6 (Desktop Local <-> Cloud explicit thread handoff bridge, SQLite hydration store, and pre-egress secret scrubbing, #14603 U3).
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { DatabaseSync } from "node:sqlite"
import * as Schema from "effect/Schema"
import { scrubSplitEgressText } from "@openagentsinc/agent/sandbox/secretScrubber.ts"
import { defaultApiHttpBoundary } from "@openagentsinc/shared/effect-http-client.ts"
import type { OpenAgentsMode } from "@openagentsinc/shared/openagents-mode.ts"
import {
  CloudToLocalHydrationBundleV1Schema,
  LocalToCloudPromotionReceiptV1Schema,
  OPENAGENTS_HANDOFF_CLOUD_TO_LOCAL_SCHEMA_ID,
  OPENAGENTS_HANDOFF_LOCAL_TO_CLOUD_SCHEMA_ID,
  admitLocalToCloudPromotion,
  admitOptInCloudEscalation,
  buildLocalToCloudPreview,
  type BuildLocalToCloudPreviewResult,
  type CloudToLocalHydrationBundleV1,
  type HandoffMessage,
  type HandoffProjectContext,
  type HandoffSymbolicStateLedger,
  type LocalToCloudPromotionReceiptV1,
  type OptInCloudEscalationDecision,
  type OptInCloudEscalationInput
} from "@openagentsinc/shared/openagents-handoff.ts"

export interface LocalHandoffThreadRecord {
  readonly localThreadId: string
  readonly cloudConversationId: string | null
  readonly title: string
  readonly mode: OpenAgentsMode
  readonly messages: ReadonlyArray<HandoffMessage>
  readonly symbolicLedger: HandoffSymbolicStateLedger | null
  readonly projectContext: HandoffProjectContext | null
  readonly updatedAtMs: number
}

export interface LocalThreadHandoffStore {
  readonly dbPath: string
  readonly upsertThread: (record: LocalHandoffThreadRecord) => LocalHandoffThreadRecord
  readonly getThread: (localThreadId: string) => LocalHandoffThreadRecord | null
  readonly listThreads: () => ReadonlyArray<LocalHandoffThreadRecord>
  readonly close: () => void
}

const parseJsonOrNull = <T>(raw: string | null): T | null => {
  if (!raw || raw.trim().length === 0) return null
  try {
    return JSON.parse(raw) as T
  } catch {
    return null
  }
}

export function createLocalThreadHandoffStore(dbPath: string): LocalThreadHandoffStore {
  if (dbPath !== ":memory:") {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true })
  }
  const db = new DatabaseSync(dbPath)
  db.exec(`
    CREATE TABLE IF NOT EXISTS local_handoff_threads (
      local_thread_id TEXT PRIMARY KEY,
      cloud_conversation_id TEXT,
      title TEXT NOT NULL,
      mode TEXT NOT NULL,
      messages_json TEXT NOT NULL,
      symbolic_ledger_json TEXT,
      project_context_json TEXT,
      updated_at_ms INTEGER NOT NULL
    )
  `)

  const rowToRecord = (row: Record<string, unknown>): LocalHandoffThreadRecord => ({
    localThreadId: String(row["local_thread_id"] ?? ""),
    cloudConversationId:
      typeof row["cloud_conversation_id"] === "string" && row["cloud_conversation_id"].length > 0
        ? row["cloud_conversation_id"]
        : null,
    title: String(row["title"] ?? ""),
    mode: row["mode"] === "cloud" ? "cloud" : "local",
    messages:
      parseJsonOrNull<ReadonlyArray<HandoffMessage>>(
        typeof row["messages_json"] === "string" ? row["messages_json"] : null
      ) ?? [],
    symbolicLedger: parseJsonOrNull<HandoffSymbolicStateLedger>(
      typeof row["symbolic_ledger_json"] === "string" ? row["symbolic_ledger_json"] : null
    ),
    projectContext: parseJsonOrNull<HandoffProjectContext>(
      typeof row["project_context_json"] === "string" ? row["project_context_json"] : null
    ),
    updatedAtMs: Number(row["updated_at_ms"] ?? 0)
  })

  const upsertStmt = db.prepare(`
    INSERT INTO local_handoff_threads (
      local_thread_id,
      cloud_conversation_id,
      title,
      mode,
      messages_json,
      symbolic_ledger_json,
      project_context_json,
      updated_at_ms
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(local_thread_id) DO UPDATE SET
      cloud_conversation_id = excluded.cloud_conversation_id,
      title = excluded.title,
      mode = excluded.mode,
      messages_json = excluded.messages_json,
      symbolic_ledger_json = excluded.symbolic_ledger_json,
      project_context_json = excluded.project_context_json,
      updated_at_ms = excluded.updated_at_ms
  `)

  const getStmt = db.prepare(`SELECT * FROM local_handoff_threads WHERE local_thread_id = ?`)
  const listStmt = db.prepare(`SELECT * FROM local_handoff_threads ORDER BY updated_at_ms DESC`)

  return {
    dbPath,
    upsertThread: (record) => {
      upsertStmt.run(
        record.localThreadId,
        record.cloudConversationId,
        record.title,
        record.mode,
        JSON.stringify(record.messages),
        record.symbolicLedger ? JSON.stringify(record.symbolicLedger) : null,
        record.projectContext ? JSON.stringify(record.projectContext) : null,
        record.updatedAtMs
      )
      return record
    },
    getThread: (localThreadId) => {
      const row = getStmt.get(localThreadId) as Record<string, unknown> | undefined
      return row ? rowToRecord(row) : null
    },
    listThreads: () => {
      const rows = listStmt.all() as ReadonlyArray<Record<string, unknown>>
      return rows.map(rowToRecord)
    },
    close: () => {
      db.close()
    }
  }
}

export interface DesktopLocalToCloudPromoteInput {
  readonly localThreadId: string
  readonly title?: string | undefined
  readonly explicitUserConfirmed: boolean
  readonly hasAuthenticatedSession: boolean
  readonly offlineForced?: boolean | undefined
  readonly messageIds: ReadonlyArray<string>
  readonly messages?: ReadonlyArray<HandoffMessage> | undefined
  readonly includeSymbolicLedger: boolean
  readonly symbolicLedger?: HandoffSymbolicStateLedger | undefined
  readonly includeProjectContext: boolean
  readonly projectContext?: HandoffProjectContext | undefined
  readonly maxUsdCostMicros: number
  readonly estimatedCostUsdMicros?: number | undefined
  readonly balanceUsdMicros: number
  readonly apiOrigin: string
  readonly authHeaders?: Readonly<Record<string, string>> | undefined
  readonly idempotencyKey?: string | undefined
}

export interface DesktopLocalToCloudPromoteResult {
  readonly ok: boolean
  readonly httpStatus: number
  readonly verdict: string
  readonly receipt?: LocalToCloudPromotionReceiptV1 | undefined
  readonly preview?: BuildLocalToCloudPreviewResult | undefined
  readonly error?: string | undefined
}

export interface DesktopCloudToLocalHydrateInput {
  readonly cloudConversationId: string
  readonly localThreadId?: string | undefined
  readonly includeSymbolicLedger?: boolean | undefined
  readonly apiOrigin?: string | undefined
  readonly authHeaders?: Readonly<Record<string, string>> | undefined
  readonly offlineBundle?: CloudToLocalHydrationBundleV1 | undefined
  readonly ledgerFilePath?: string | undefined
}

export interface DesktopCloudToLocalHydrateResult {
  readonly ok: boolean
  readonly httpStatus: number
  readonly bundle?: CloudToLocalHydrationBundleV1 | undefined
  readonly storedThread?: LocalHandoffThreadRecord | undefined
  readonly error?: string | undefined
}

export interface DesktopThreadHandoffBridgeDeps {
  readonly store: LocalThreadHandoffStore
  readonly fetchImpl?: typeof globalThis.fetch | undefined
}

/**
 * Desktop Local <-> Cloud explicit thread handoff bridge (#14603 U3).
 *
 * Hard invariants:
 * - Zero cloud network calls while resting in Local or when `explicitUserConfirmed !== true`,
 *   `hasAuthenticatedSession !== true`, `offlineForced === true`, or USD spend cap/balance fails.
 * - Pre-egress secret scrubbing (`scrubSplitEgressText`) runs locally BEFORE serializing any
 *   HTTP request body so raw credentials never leave the machine.
 * - `Cloud -> Local` hydration writes messages + `QSymbolicStateLedger` into local SQLite
 *   (and optional disk ledger file) for `$0.00` offline Agent Q continuation.
 */
export function createDesktopThreadHandoffBridge(deps: DesktopThreadHandoffBridgeDeps) {
  const fetchFn: (input: string, init?: RequestInit) => Promise<Response> = deps.fetchImpl
    ? (input, init) => deps.fetchImpl!(input, init)
    : (input, init) => defaultApiHttpBoundary.fetch(input, init)

  const previewLocalToCloud = (input: {
    readonly localThreadId: string
    readonly messageIds: ReadonlyArray<string>
    readonly messages?: ReadonlyArray<HandoffMessage> | undefined
    readonly includeSymbolicLedger: boolean
    readonly symbolicLedger?: HandoffSymbolicStateLedger | undefined
    readonly includeProjectContext: boolean
    readonly projectContext?: HandoffProjectContext | undefined
  }): BuildLocalToCloudPreviewResult => {
    const existing = deps.store.getThread(input.localThreadId)
    const messages = input.messages ?? existing?.messages ?? []
    const symbolicLedger = input.symbolicLedger ?? existing?.symbolicLedger ?? undefined
    const projectContext = input.projectContext ?? existing?.projectContext ?? undefined
    return buildLocalToCloudPreview(
      {
        messageIds: input.messageIds,
        messages,
        includeSymbolicLedger: input.includeSymbolicLedger,
        symbolicLedger,
        includeProjectContext: input.includeProjectContext,
        projectContext
      },
      scrubSplitEgressText
    )
  }

  const promoteLocalToCloud = async (
    input: DesktopLocalToCloudPromoteInput
  ): Promise<DesktopLocalToCloudPromoteResult> => {
    const preview = previewLocalToCloud({
      localThreadId: input.localThreadId,
      messageIds: input.messageIds,
      messages: input.messages,
      includeSymbolicLedger: input.includeSymbolicLedger,
      symbolicLedger: input.symbolicLedger,
      includeProjectContext: input.includeProjectContext,
      projectContext: input.projectContext
    })

    const estimatedCostUsdMicros = input.estimatedCostUsdMicros ?? 0
    const admission = admitLocalToCloudPromotion({
      hasAuthenticatedSession: input.hasAuthenticatedSession,
      explicitUserConfirmed: input.explicitUserConfirmed,
      offlineForced: input.offlineForced,
      selectedMessageCount: preview.selectedMessages.length,
      balanceUsdMicros: input.balanceUsdMicros,
      estimatedCostUsdMicros,
      maxUsdCostMicros: input.maxUsdCostMicros
    })

    // Fail-closed locally BEFORE issuing any cloud HTTP request!
    if (!admission.allowed) {
      return {
        ok: false,
        httpStatus: admission.httpStatus,
        verdict: admission.verdict,
        preview,
        error: admission.reason
      }
    }

    const origin = input.apiOrigin.replace(/\/+$/, "")
    const idempotencyKey =
      input.idempotencyKey?.trim() || `handoff_${input.localThreadId}_${crypto.randomUUID().slice(0, 8)}`
    const existing = deps.store.getThread(input.localThreadId)
    const title = input.title?.trim() || existing?.title || input.localThreadId

    // Only secret-scrubbed, explicitly selected messages & ledger cross the wire.
    const res = await fetchFn(`${origin}/v1/handoff/local-to-cloud`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(input.authHeaders ?? {})
      },
      body: JSON.stringify({
        schema: OPENAGENTS_HANDOFF_LOCAL_TO_CLOUD_SCHEMA_ID,
        localThreadId: input.localThreadId,
        title,
        explicitUserConfirmed: true,
        hasAuthenticatedSession: true,
        offlineForced: false,
        messageIds: preview.selectedMessages.map((m) => m.id),
        messages: preview.selectedMessages,
        includeSymbolicLedger: preview.symbolicLedger !== undefined,
        ...(preview.symbolicLedger !== undefined ? { symbolicLedger: preview.symbolicLedger } : {}),
        includeProjectContext: preview.projectContext !== undefined,
        ...(preview.projectContext !== undefined ? { projectContext: preview.projectContext } : {}),
        previewSummary: preview.previewSummary,
        maxUsdCostMicros: input.maxUsdCostMicros,
        estimatedCostUsdMicros,
        balanceUsdMicros: input.balanceUsdMicros,
        idempotencyKey
      })
    })

    if (!res.ok) {
      const errBody = (await res.json().catch(() => null)) as {
        readonly verdict?: string
        readonly error?: string
      } | null
      return {
        ok: false,
        httpStatus: res.status,
        verdict: errBody?.verdict ?? "remote_rejected",
        preview,
        error: errBody?.error ?? `Cloud handoff rejected (HTTP ${res.status})`
      }
    }

    const rawJson = await res.json()
    const parsedReceipt = Schema.decodeUnknownOption(LocalToCloudPromotionReceiptV1Schema)(rawJson)
    if (parsedReceipt._tag === "None") {
      return {
        ok: false,
        httpStatus: 502,
        verdict: "invalid_receipt",
        preview,
        error: "Cloud returned invalid LocalToCloudPromotionReceiptV1 payload."
      }
    }

    const receipt = parsedReceipt.value
    deps.store.upsertThread({
      localThreadId: input.localThreadId,
      cloudConversationId: receipt.cloudConversationId,
      title,
      mode: "cloud",
      messages: existing?.messages ?? preview.selectedMessages,
      symbolicLedger: existing?.symbolicLedger ?? preview.symbolicLedger ?? null,
      projectContext: existing?.projectContext ?? preview.projectContext ?? null,
      updatedAtMs: receipt.promotedAtMs
    })

    return {
      ok: true,
      httpStatus: 200,
      verdict: "allow",
      receipt,
      preview
    }
  }

  const hydrateCloudToLocal = async (
    input: DesktopCloudToLocalHydrateInput
  ): Promise<DesktopCloudToLocalHydrateResult> => {
    let rawBundle: unknown = input.offlineBundle
    if (!rawBundle) {
      if (!input.apiOrigin) {
        return {
          ok: false,
          httpStatus: 400,
          error: "apiOrigin or offlineBundle is required to hydrate a Cloud thread locally."
        }
      }
      const origin = input.apiOrigin.replace(/\/+$/, "")
      const res = await fetchFn(`${origin}/v1/handoff/cloud-to-local`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(input.authHeaders ?? {})
        },
        body: JSON.stringify({
          schema: OPENAGENTS_HANDOFF_CLOUD_TO_LOCAL_SCHEMA_ID,
          cloudConversationId: input.cloudConversationId,
          ...(input.localThreadId ? { localThreadId: input.localThreadId } : {}),
          includeSymbolicLedger: input.includeSymbolicLedger !== false
        })
      })
      if (!res.ok) {
        const errBody = (await res.json().catch(() => null)) as { readonly error?: string } | null
        return {
          ok: false,
          httpStatus: res.status,
          error: errBody?.error ?? `Cloud hydration failed (HTTP ${res.status})`
        }
      }
      rawBundle = await res.json()
    }

    const parsed = Schema.decodeUnknownOption(CloudToLocalHydrationBundleV1Schema)(rawBundle)
    if (parsed._tag === "None") {
      return {
        ok: false,
        httpStatus: 502,
        error: "Invalid CloudToLocalHydrationBundleV1 payload."
      }
    }

    const bundle = parsed.value
    const storedThread = deps.store.upsertThread({
      localThreadId: bundle.localThreadId,
      cloudConversationId: bundle.cloudConversationId,
      title: bundle.title,
      mode: "local",
      messages: bundle.messages,
      symbolicLedger: bundle.symbolicLedger ?? null,
      projectContext: bundle.projectContext ?? null,
      updatedAtMs: bundle.hydratedAtMs
    })

    if (input.ledgerFilePath && bundle.symbolicLedger) {
      await fs.promises.mkdir(path.dirname(input.ledgerFilePath), { recursive: true })
      await fs.promises.writeFile(
        input.ledgerFilePath,
        JSON.stringify(bundle.symbolicLedger, null, 2),
        "utf8"
      )
    }

    return {
      ok: true,
      httpStatus: 200,
      bundle,
      storedThread
    }
  }

  const evaluateLocalEscalation = (
    input: OptInCloudEscalationInput
  ): OptInCloudEscalationDecision => admitOptInCloudEscalation(input)

  return {
    previewLocalToCloud,
    promoteLocalToCloud,
    hydrateCloudToLocal,
    evaluateLocalEscalation
  }
}
