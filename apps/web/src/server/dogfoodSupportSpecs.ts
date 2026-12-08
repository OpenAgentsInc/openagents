import { randomBytes } from "node:crypto"
import { Effect } from "effect"
import type { ActionScopeKind } from "@openagentsinc/shared/action-catalog.ts"
import { isHardCutoffDecision } from "@openagentsinc/shared/autonomous-substrate.ts"
import {
  admitSupportInboundDelivery,
  admitSupportPlaybookDistill,
  routeSupportResponseDecision
} from "@openagentsinc/shared/dogfood-systems.ts"
import {
  type ActionCallerContext,
  ActionInvokeError,
  type ActionInvokeServiceApi,
  type RegisteredActionHandlerSpec
} from "./ActionInvokeService.ts"
import type { InteractionServiceApi } from "./InteractionService.ts"
import { PersistedMap, type SubstratePersistenceAdapter } from "./substrateSqliteStore.ts"

const PLAYBOOK_PATH = "/workspace/docs/SUPPORT_PLAYBOOK.md"

export interface StoredSupportBootstrapDoc {
  readonly scope: ActionScopeKind
  readonly scopeId: string
  readonly ownerAccountId?: string | undefined
  readonly databaseSlug: string
  readonly scheduleId: string
  readonly playbookPath: string
  lastResolvedSeq: number
  lastDistilledSeq: number
  readonly bootstrappedAtMs: number
}

interface StoredInboundReceiptCacheDoc {
  readonly receiptKey: string
  readonly responsePayload: Record<string, unknown>
  readonly createdAtMs: number
}

interface StoredSupportThreadStateDoc {
  readonly threadId: string
  readonly scope: ActionScopeKind
  readonly scopeId: string
  consecutiveAutoReplies: number
  resolved: boolean
  humanVerified: boolean
  resolvedSeq: number
}

const objSchema = (required: ReadonlyArray<string> = []): Record<string, unknown> => ({
  type: "object",
  additionalProperties: true,
  ...(required.length > 0 ? { required } : {})
})

const sanitizeSlugSuffix = (raw: string): string => {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 20)
  return cleaned.length >= 2 ? cleaned : "ws"
}

export const makeDogfoodSupportSpecs = (deps: {
  readonly actionInvoke: ActionInvokeServiceApi
  readonly interactionService?: InteractionServiceApi | undefined
  readonly persistence?: SubstratePersistenceAdapter | undefined
  readonly onBootstrapRegistryReady?: (
    listFn: () => ReadonlyArray<StoredSupportBootstrapDoc>
  ) => void
}): ReadonlyArray<RegisteredActionHandlerSpec> => {
  const { actionInvoke, interactionService, persistence } = deps
  const store = persistence ?? actionInvoke.persistence

  const supportBootstraps = new PersistedMap<StoredSupportBootstrapDoc>(
    store,
    "dogfood_support.bootstraps"
  )
  deps.onBootstrapRegistryReady?.(() => Array.from(supportBootstraps.values()))
  const inboundReceipts = new PersistedMap<StoredInboundReceiptCacheDoc>(
    store,
    "dogfood_support.inbound_receipts"
  )
  const threadStates = new PersistedMap<StoredSupportThreadStateDoc>(
    store,
    "dogfood_support.thread_states"
  )

  const callAction = (
    caller: ActionCallerContext,
    scope: ActionScopeKind,
    scopeId: string,
    action: string,
    input: Record<string, unknown>
  ) =>
    actionInvoke
      .invoke({
        caller,
        request: {
          action,
          scope,
          scope_id: scopeId,
          input,
          options: { version: 1 }
        }
      })
      .pipe(Effect.map((env) => (env.result ?? {}) as Record<string, unknown>))

  const bootstrapAction = Effect.fn("DogfoodSupport.support_bootstrap")(function*({
    caller,
    input,
    scope,
    scopeId
  }: Parameters<RegisteredActionHandlerSpec["invoke"]>[0]) {
    const key = `${scope}:${scopeId}`
    const existing = supportBootstraps.get(key)
    if (existing) {
      return {
        already_bootstrapped: true,
        database_slug: existing.databaseSlug,
        schedule_id: existing.scheduleId,
        playbook_path: existing.playbookPath
      }
    }

    const suffix = sanitizeSlugSuffix(scopeId).replace(/-/g, "_")
    const databaseSlug = `support_ops_${suffix}`

    const dbRes = yield* callAction(caller, scope, scopeId, "openagents.database.create", {
      slug: databaseSlug,
      description: "Multi-Agent Support Ops, Feedback Clusters & Playbook Distillation ledger"
    })
    const dbObj = (dbRes["database"] ?? {}) as Record<string, unknown>
    const databaseId = String(dbObj["database_id"] ?? databaseSlug)

    yield* callAction(caller, scope, scopeId, "openagents.database.migrate", {
      database: databaseSlug,
      migration_name: "001_support_ops_tables",
      expected_schema_version: 0,
      sql: `
        CREATE TABLE inbound_receipts (
          receipt_id TEXT PRIMARY KEY,
          source TEXT NOT NULL,
          external_event_id TEXT NOT NULL,
          thread_id TEXT NOT NULL,
          route_decision TEXT NOT NULL,
          created_at_ms INTEGER NOT NULL,
          UNIQUE(source, external_event_id)
        );
        CREATE TABLE support_threads (
          thread_id TEXT PRIMARY KEY,
          source TEXT NOT NULL,
          cluster_slug TEXT NOT NULL,
          latest_message TEXT NOT NULL,
          route_decision TEXT NOT NULL,
          confidence_bps INTEGER NOT NULL,
          consecutive_auto_replies INTEGER NOT NULL,
          interaction_id TEXT,
          resolved INTEGER NOT NULL,
          human_verified INTEGER NOT NULL,
          resolved_seq INTEGER NOT NULL,
          resolution_summary TEXT,
          updated_at_ms INTEGER NOT NULL
        );
        CREATE TABLE feedback_clusters (
          cluster_slug TEXT PRIMARY KEY,
          sample_prompt TEXT NOT NULL,
          mention_count INTEGER NOT NULL,
          updated_at_ms INTEGER NOT NULL
        );
        CREATE TABLE playbook_runs (
          run_id TEXT PRIMARY KEY,
          playbook_revision INTEGER NOT NULL,
          distilled_thread_count INTEGER NOT NULL,
          created_at_ms INTEGER NOT NULL
        );
      `
    })

    const initialPlaybook = [
      "# OpenAgents Customer Support Playbook",
      "",
      "Canonical troubleshooting runbooks maintained by `system:support-ops`.",
      "",
      "## Playbook Entry: sdk-codegen-drift",
      "- **Symptom:** `openagents sdk generate --check` exits with code `1`.",
      "- **Resolution:** Re-run `openagents sdk generate --lang ts --out <dir>` against `/api/v1/catalog/export` and commit the updated client.",
      ""
    ].join("\n")

    const fileRes = yield* callAction(caller, scope, scopeId, "openagents.file.write", {
      path: PLAYBOOK_PATH,
      text: initialPlaybook,
      content_type: "text/markdown"
    })
    const playbookRevision =
      typeof fileRes["version"] === "number" ? Number(fileRes["version"]) : 1

    const schedRes = yield* callAction(caller, scope, scopeId, "openagents.schedule.create", {
      name: "support-playbook-distill-monday-9am",
      rrule: "FREQ=WEEKLY;BYDAY=MO;BYHOUR=9;BYMINUTE=0",
      timezone: "America/Chicago",
      payload: { system: "support-ops", job: "distill_playbook" }
    })
    const schedObj = (schedRes["schedule"] ?? {}) as Record<string, unknown>
    const scheduleId = String(schedObj["schedule_id"] ?? "")

    const minBalanceFloorUsdMicros =
      typeof input["min_balance_floor_usd_micros"] === "number" &&
      Number.isFinite(input["min_balance_floor_usd_micros"])
        ? Math.max(0, Math.trunc(input["min_balance_floor_usd_micros"]))
        : 0

    yield* callAction(caller, scope, scopeId, "openagents.guard.configure_cutoff", {
      tag: "system:support-ops",
      min_balance_floor_usd_micros: minBalanceFloorUsdMicros,
      tag_monthly_cap_usd_micros: 20_000_000,
      max_consecutive_failures: 5
    })

    yield* callAction(caller, scope, scopeId, "openagents.tag.assign", {
      tag: "system:support-ops",
      targets: [
        { resource_type: "database", resource_id: databaseId },
        { resource_type: "schedule", resource_id: scheduleId }
      ]
    })

    const doc: StoredSupportBootstrapDoc = {
      scope,
      scopeId,
      ownerAccountId: caller.accountId,
      databaseSlug,
      scheduleId,
      playbookPath: PLAYBOOK_PATH,
      lastResolvedSeq: 0,
      lastDistilledSeq: 0,
      bootstrappedAtMs: Date.now()
    }
    supportBootstraps.set(key, doc)

    return {
      already_bootstrapped: false,
      database_slug: databaseSlug,
      schedule_id: scheduleId,
      playbook_path: PLAYBOOK_PATH,
      playbook_revision: playbookRevision
    }
  })

  const ingestThreadAction = Effect.fn("DogfoodSupport.support_ingest_thread")(function*({
    caller,
    input,
    scope,
    scopeId
  }: Parameters<RegisteredActionHandlerSpec["invoke"]>[0]) {
    const boot = supportBootstraps.get(`${scope}:${scopeId}`)
    if (!boot) {
      return yield* Effect.fail(
        new ActionInvokeError({
          status: 409,
          code: "not_bootstrapped",
          message: "Run openagents.dogfood.support_bootstrap in this scope first."
        })
      )
    }

    const source = typeof input["source"] === "string" ? input["source"].trim() : "slack"
    const externalEventId =
      typeof input["external_event_id"] === "string" ? input["external_event_id"].trim() : ""
    const threadId = typeof input["thread_id"] === "string" ? input["thread_id"].trim() : ""
    const messageText = typeof input["message"] === "string" ? input["message"] : ""
    const isBotSelf = input["is_bot_self"] === true

    if (!source || !externalEventId || !threadId) {
      return yield* Effect.fail(
        new ActionInvokeError({
          status: 400,
          code: "invalid_input",
          message: "'source', 'external_event_id', and 'thread_id' are required."
        })
      )
    }

    const receiptCacheKey = `${scope}:${scopeId}:${source}:${externalEventId}`
    const cachedReceipt = inboundReceipts.get(receiptCacheKey)

    const threadKey = `${scope}:${scopeId}:${threadId}`
    const existingThread = threadStates.get(threadKey)
    const bodyBytes = Buffer.byteLength(messageText.trim(), "utf8")

    const admission = admitSupportInboundDelivery({
      isDuplicateReceipt: cachedReceipt !== undefined,
      isBotSelf,
      bodyBytes,
      consecutiveAutoReplies: existingThread?.consecutiveAutoReplies ?? 0
    })

    if (admission === "dedupe_cached" && cachedReceipt) {
      return {
        ...cachedReceipt.responsePayload,
        deduplicated: true
      }
    }
    if (admission === "reject_bot_self") {
      return yield* Effect.fail(
        new ActionInvokeError({
          status: 422,
          code: "bot_self_rejected",
          message: "Self-authored bot messages are ignored to prevent responder loops."
        })
      )
    }
    if (admission === "reject_empty_or_oversize") {
      return yield* Effect.fail(
        new ActionInvokeError({
          status: 400,
          code: "invalid_input",
          message: "Support message body must be 1..65536 UTF-8 bytes."
        })
      )
    }

    // 1. Search `/workspace/docs/SUPPORT_PLAYBOOK.md` via `openagents.kb.search`
    const kbRes = yield* callAction(caller, scope, scopeId, "openagents.kb.search", {
      query: messageText.trim(),
      limit: 5
    })
    const kbResults = Array.isArray(kbRes["results"])
      ? (kbRes["results"] as Array<Record<string, unknown>>)
      : []
    const playbookHit = kbResults.find((h) => h["path_or_type"] === PLAYBOOK_PATH)
    const playbookScore = typeof playbookHit?.["score"] === "number" ? Number(playbookHit["score"]) : 0

    // Also read full playbook to extract exact matching section when present
    const playbookRead = yield* callAction(caller, scope, scopeId, "openagents.file.read", {
      path: PLAYBOOK_PATH
    }).pipe(Effect.orElseSucceed(() => ({ text: "", version: 1 }) as Record<string, unknown>))
    const playbookText = typeof playbookRead["text"] === "string" ? playbookRead["text"] : ""

    // 2. Classify topic, billing mutation, and security sensitivity via `openagents.model.decide`
    const decideRes = yield* callAction(caller, scope, scopeId, "openagents.model.decide", {
      context: messageText.trim(),
      questions: [
        {
          id: "topic_cluster",
          kind: "choice",
          prompt: "Classify the primary customer support cluster.",
          options: [
            "sdk-codegen",
            "billing-credits",
            "security-auth",
            "mcp-connections",
            "general-workspace"
          ]
        },
        {
          id: "billing_mutation",
          kind: "boolean",
          prompt: "Does this ticket request a refund, credit adjustment, or account billing mutation?",
          positive_signals: ["refund", "chargeback", "billing", "invoice", "credit adjustment"]
        },
        {
          id: "security_sensitive",
          kind: "boolean",
          prompt: "Does this ticket report a credential leak, vulnerability, or unauthorized access?",
          positive_signals: ["leaked", "compromised", "vulnerability", "unauthorized", "revoke key"]
        }
      ]
    })

    const answers = Array.isArray(decideRes["answers"])
      ? (decideRes["answers"] as Array<Record<string, unknown>>)
      : []
    const findAnswer = (id: string) => answers.find((a) => a["id"] === id)

    const explicitCluster =
      typeof input["cluster_slug"] === "string" && input["cluster_slug"].trim().length > 0
        ? input["cluster_slug"].trim()
        : null
    const inferredCluster = String(findAnswer("topic_cluster")?.["value"] ?? "general-workspace")
    const clusterSlug = explicitCluster ?? inferredCluster

    const lowerMsg = messageText.toLowerCase()
    const billingOrAccountMutation =
      input["billing_or_account_mutation"] === true ||
      findAnswer("billing_mutation")?.["value"] === true ||
      /\b(refund|chargeback|invoice|credit adjustment)\b/.test(lowerMsg)
    const securitySensitive =
      input["security_sensitive"] === true ||
      findAnswer("security_sensitive")?.["value"] === true ||
      /\b(compromised|vulnerability|unauthorized|leaked token)\b/.test(lowerMsg)

    // Match playbook entries by significant query tokens (>= 4 chars)
    const significantTokens = lowerMsg
      .replace(/[^a-z0-9_-]+/g, " ")
      .split(/\s+/)
      .filter((t) => t.length >= 4 && !["with", "this", "that", "from", "when", "what", "have", "does"].includes(t))
    const lowerPlaybook = playbookText.toLowerCase()
    const matchedPlaybookTokens = significantTokens.filter((t) => lowerPlaybook.includes(t))
    const matchedPlaybook = matchedPlaybookTokens.length >= 2 && playbookScore > 0

    const confidenceBps =
      typeof input["confidence_bps"] === "number" && Number.isFinite(input["confidence_bps"])
        ? Math.max(0, Math.min(10_000, Math.trunc(input["confidence_bps"])))
        : matchedPlaybook
          ? 8_800
          : 5_500

    // 3. Evaluate USD spend cutoff for `system:support-ops`
    const cutoffCheck = yield* actionInvoke
      .invoke({
        caller,
        request: {
          action: "openagents.guard.evaluate_cutoff",
          scope,
          scope_id: scopeId,
          input: { tag: "system:support-ops" },
          options: { version: 1 }
        }
      })
      .pipe(
        Effect.map((env) => {
          const r = (env.result ?? {}) as Record<string, unknown>
          return !isHardCutoffDecision(String(r["decision"] ?? "allow") as any)
        }),
        Effect.orElseSucceed(() => true)
      )

    const loopCapTripped = admission === "loop_cap_escalate"
    const routeDecision = loopCapTripped
      ? "escalate_human"
      : routeSupportResponseDecision({
          confidenceBps,
          billingOrAccountMutation,
          securitySensitive,
          cutoffAllow: cutoffCheck
        })

    const nowMs = Date.now()
    let interactionId: string | null = null
    let draftedReply: string | null = null
    const nextConsecutiveAuto =
      routeDecision === "auto_reply"
        ? (existingThread?.consecutiveAutoReplies ?? 0) + 1
        : existingThread?.consecutiveAutoReplies ?? 0

    if (routeDecision === "auto_reply") {
      // Extract best matching Playbook section
      const sections = playbookText.split(/^## /m).slice(1)
      const bestSection =
        sections.find((sec) => {
          const lowerSec = sec.toLowerCase()
          return matchedPlaybookTokens.some((tok) => lowerSec.includes(tok))
        }) ?? sections[0] ?? ""
      draftedReply = `Based on ${PLAYBOOK_PATH}:\n\n## ${bestSection.trim()}`
    } else {
      const escalationKind =
        billingOrAccountMutation || securitySensitive ? "approval" : "question"
      if (interactionService && scope === "project") {
        const created = yield* interactionService
          .createInteraction(caller.accountId, scopeId, {
            kind: escalationKind,
            title: `Support Escalation [${clusterSlug}]: ${threadId}`,
            prompt: `Inbound ${source} ticket (${confidenceBps} bps${loopCapTripped ? ", auto-reply loop cap reached" : ""}${billingOrAccountMutation ? ", billing-sensitive" : ""}${securitySensitive ? ", security-sensitive" : ""}): "${messageText.trim().slice(0, 240)}"`,
            choices: [
              { id: "approve_resolution", label: "Send verified human response" },
              { id: "hold_investigate", label: "Hold for engineering triage" }
            ],
            allowFreeform: true
          })
          .pipe(Effect.orElseSucceed(() => null))
        interactionId =
          created?.interaction.interactionId ?? `ixn_sup_${randomBytes(4).toString("hex")}`
      } else {
        interactionId = `ixn_sup_${randomBytes(4).toString("hex")}`
      }
    }

    // 4. Persist receipt, thread state, and feedback cluster count in SQL
    const receiptId = `rcpt_${randomBytes(6).toString("hex")}`
    yield* callAction(caller, scope, scopeId, "openagents.database.execute", {
      database: boot.databaseSlug,
      sql: "INSERT INTO inbound_receipts (receipt_id, source, external_event_id, thread_id, route_decision, created_at_ms) VALUES (?, ?, ?, ?, ?, ?)",
      params: [receiptId, source, externalEventId, threadId, routeDecision, nowMs]
    })

    yield* callAction(caller, scope, scopeId, "openagents.database.execute", {
      database: boot.databaseSlug,
      sql: "INSERT OR REPLACE INTO support_threads (thread_id, source, cluster_slug, latest_message, route_decision, confidence_bps, consecutive_auto_replies, interaction_id, resolved, human_verified, resolved_seq, resolution_summary, updated_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      params: [
        threadId,
        source,
        clusterSlug,
        messageText.trim(),
        routeDecision,
        confidenceBps,
        nextConsecutiveAuto,
        interactionId,
        0,
        0,
        0,
        null,
        nowMs
      ]
    })

    const existingCluster = yield* callAction(caller, scope, scopeId, "openagents.database.query", {
      database: boot.databaseSlug,
      sql: "SELECT mention_count FROM feedback_clusters WHERE cluster_slug = ?",
      params: [clusterSlug]
    })
    const clusterRows = Array.isArray(existingCluster["rows"])
      ? (existingCluster["rows"] as Array<Record<string, unknown>>)
      : []
    const nextMentionCount =
      clusterRows.length > 0 ? Number(clusterRows[0]?.["mention_count"] ?? 0) + 1 : 1

    yield* callAction(caller, scope, scopeId, "openagents.database.execute", {
      database: boot.databaseSlug,
      sql: "INSERT OR REPLACE INTO feedback_clusters (cluster_slug, sample_prompt, mention_count, updated_at_ms) VALUES (?, ?, ?, ?)",
      params: [clusterSlug, messageText.trim().slice(0, 240), nextMentionCount, nowMs]
    })

    threadStates.set(threadKey, {
      threadId,
      scope,
      scopeId,
      consecutiveAutoReplies: nextConsecutiveAuto,
      resolved: false,
      humanVerified: false,
      resolvedSeq: 0
    })

    const responsePayload: Record<string, unknown> = {
      receipt_id: receiptId,
      deduplicated: false,
      thread_id: threadId,
      cluster_slug: clusterSlug,
      cluster_mention_count: nextMentionCount,
      route_decision: routeDecision,
      loop_cap_tripped: loopCapTripped,
      confidence_bps: confidenceBps,
      matched_playbook: matchedPlaybook,
      consecutive_auto_replies: nextConsecutiveAuto,
      drafted_reply: draftedReply,
      interaction_id: interactionId
    }
    inboundReceipts.set(receiptCacheKey, {
      receiptKey: receiptCacheKey,
      responsePayload,
      createdAtMs: nowMs
    })

    return responsePayload
  })

  const resolveThreadAction = Effect.fn("DogfoodSupport.support_resolve_thread")(function*({
    caller,
    input,
    scope,
    scopeId
  }: Parameters<RegisteredActionHandlerSpec["invoke"]>[0]) {
    const bootKey = `${scope}:${scopeId}`
    const boot = supportBootstraps.get(bootKey)
    if (!boot) {
      return yield* Effect.fail(
        new ActionInvokeError({
          status: 409,
          code: "not_bootstrapped",
          message: "Run openagents.dogfood.support_bootstrap in this scope first."
        })
      )
    }

    const threadId = typeof input["thread_id"] === "string" ? input["thread_id"].trim() : ""
    const resolutionSummary =
      typeof input["resolution_summary"] === "string" ? input["resolution_summary"].trim() : ""
    const humanVerified = input["human_verified"] !== false

    if (!threadId || !resolutionSummary) {
      return yield* Effect.fail(
        new ActionInvokeError({
          status: 400,
          code: "invalid_input",
          message: "'thread_id' and 'resolution_summary' are required."
        })
      )
    }

    const nextSeq = boot.lastResolvedSeq + 1
    boot.lastResolvedSeq = nextSeq
    supportBootstraps.set(bootKey, boot)

    const nowMs = Date.now()
    yield* callAction(caller, scope, scopeId, "openagents.database.execute", {
      database: boot.databaseSlug,
      sql: "UPDATE support_threads SET resolved = 1, human_verified = ?, resolved_seq = ?, resolution_summary = ?, consecutive_auto_replies = 0, updated_at_ms = ? WHERE thread_id = ?",
      params: [humanVerified ? 1 : 0, nextSeq, resolutionSummary, nowMs, threadId]
    })

    threadStates.set(`${scope}:${scopeId}:${threadId}`, {
      threadId,
      scope,
      scopeId,
      consecutiveAutoReplies: 0,
      resolved: true,
      humanVerified,
      resolvedSeq: nextSeq
    })

    return {
      thread_id: threadId,
      resolved: true,
      human_verified: humanVerified,
      resolved_seq: nextSeq
    }
  })

  const distillPlaybookAction = Effect.fn("DogfoodSupport.support_distill_playbook")(function*({
    caller,
    input,
    scope,
    scopeId
  }: Parameters<RegisteredActionHandlerSpec["invoke"]>[0]) {
    const bootKey = `${scope}:${scopeId}`
    const boot = supportBootstraps.get(bootKey)
    if (!boot) {
      return yield* Effect.fail(
        new ActionInvokeError({
          status: 409,
          code: "not_bootstrapped",
          message: "Run openagents.dogfood.support_bootstrap in this scope first."
        })
      )
    }

    const currentFile = yield* callAction(caller, scope, scopeId, "openagents.file.read", {
      path: PLAYBOOK_PATH
    })
    const currentRevision = Number(currentFile["latest_version"] ?? currentFile["version"] ?? 1)
    const currentText = typeof currentFile["text"] === "string" ? currentFile["text"] : ""

    const expectedRevision =
      typeof input["expected_revision"] === "number" && Number.isInteger(input["expected_revision"])
        ? input["expected_revision"]
        : null

    const resolvedQuery = yield* callAction(caller, scope, scopeId, "openagents.database.query", {
      database: boot.databaseSlug,
      sql: "SELECT thread_id, cluster_slug, latest_message, resolution_summary, resolved_seq FROM support_threads WHERE resolved = 1 AND human_verified = 1 AND resolved_seq > ? ORDER BY resolved_seq ASC",
      params: [boot.lastDistilledSeq]
    })
    const resolvedRows = Array.isArray(resolvedQuery["rows"])
      ? (resolvedQuery["rows"] as Array<Record<string, unknown>>)
      : []

    const distillDecision = admitSupportPlaybookDistill({
      resolvedVerifiedSinceLast: resolvedRows.length,
      expectedRevision,
      currentRevision
    })

    if (distillDecision === "conflict_revision") {
      return yield* Effect.fail(
        new ActionInvokeError({
          status: 409,
          code: "revision_conflict",
          message: `Playbook revision mismatch: expected ${String(expectedRevision)}, current is ${currentRevision}.`
        })
      )
    }
    if (distillDecision === "noop_none_resolved") {
      return {
        decision: "noop_none_resolved",
        playbook_path: PLAYBOOK_PATH,
        playbook_revision: currentRevision,
        distilled_count: 0
      }
    }

    const appendedBlocks = resolvedRows.map((row) => {
      const cluster = String(row["cluster_slug"] ?? "general")
      const symptom = String(row["latest_message"] ?? "").trim()
      const resolution = String(row["resolution_summary"] ?? "").trim()
      const tId = String(row["thread_id"] ?? "")
      return [
        `## Playbook Entry: ${cluster} (${tId})`,
        `- **Symptom:** ${symptom}`,
        `- **Resolution:** ${resolution}`,
        ""
      ].join("\n")
    })

    const nextPlaybookText = `${currentText.trimEnd()}\n\n${appendedBlocks.join("\n")}`
    const runId = `pbrun_${randomBytes(6).toString("hex")}`

    const lease = yield* callAction(caller, scope, scopeId, "openagents.file.acquire_lease", {
      path: PLAYBOOK_PATH,
      ttl_seconds: 120
    })
    const written = yield* callAction(caller, scope, scopeId, "openagents.file.write", {
      path: PLAYBOOK_PATH,
      lease_id: lease["lease_id"],
      release_lease: true,
      text: nextPlaybookText,
      content_type: "text/markdown",
      provenance: {
        function_id: "dogfood.support_distill_playbook",
        run_id: runId
      }
    })
    const newRevision = Number(written["version"] ?? currentRevision + 1)

    const maxSeq = resolvedRows.reduce(
      (acc, r) => Math.max(acc, Number(r["resolved_seq"] ?? 0)),
      boot.lastDistilledSeq
    )
    boot.lastDistilledSeq = maxSeq
    supportBootstraps.set(bootKey, boot)

    yield* callAction(caller, scope, scopeId, "openagents.database.execute", {
      database: boot.databaseSlug,
      sql: "INSERT INTO playbook_runs (run_id, playbook_revision, distilled_thread_count, created_at_ms) VALUES (?, ?, ?, ?)",
      params: [runId, newRevision, resolvedRows.length, Date.now()]
    })

    return {
      decision: "distilled",
      run_id: runId,
      playbook_path: PLAYBOOK_PATH,
      previous_revision: currentRevision,
      playbook_revision: newRevision,
      distilled_count: resolvedRows.length
    }
  })

  return [
    {
      name: "openagents.dogfood.support_bootstrap",
      version: 1,
      description:
        "Provision the tagged (`system:support-ops`) Support Ops SQL database, versioned /workspace/docs/SUPPORT_PLAYBOOK.md, Monday 9:00am schedule, and USD spend guard.",
      effect: "manage",
      idempotency: "idempotency_key",
      inputSchema: objSchema(),
      invoke: bootstrapAction
    },
    {
      name: "openagents.dogfood.support_ingest_thread",
      version: 1,
      description:
        "Ingest an inbound support message with idempotent (source, external_event_id) dedupe, kb.search playbook lookup, model.decide clustering, and confidence/sensitivity escalation.",
      effect: "use",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["source", "external_event_id", "thread_id", "message"]),
      invoke: ingestThreadAction
    },
    {
      name: "openagents.dogfood.support_resolve_thread",
      version: 1,
      description:
        "Record a verified human/agent support resolution in SQL so Monday playbook distillation compounds it into /workspace/docs/SUPPORT_PLAYBOOK.md.",
      effect: "write",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["thread_id", "resolution_summary"]),
      invoke: resolveThreadAction
    },
    {
      name: "openagents.dogfood.support_distill_playbook",
      version: 1,
      description:
        "Distill newly verified resolved support threads into /workspace/docs/SUPPORT_PLAYBOOK.md under single-writer file lease and expected_revision CAS.",
      effect: "use",
      idempotency: "idempotency_key",
      inputSchema: objSchema(),
      invoke: distillPlaybookAction
    }
  ]
}
