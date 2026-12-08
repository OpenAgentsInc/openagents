import { randomBytes } from "node:crypto"
import { Effect } from "effect"
import type { ActionScopeKind } from "@openagentsinc/shared/action-catalog.ts"
import {
  classifyFleetNodeHealth,
  computeAtifBreachMask,
  decodeAtifBreachReasons,
  evaluateAtifFrictionVerdict,
  type FleetNodeHealthClassification,
  shouldPageReliabilityIncident
} from "@openagentsinc/shared/dogfood-systems.ts"
import {
  type ActionCallerContext,
  ActionInvokeError,
  type ActionInvokeServiceApi,
  type RegisteredActionHandlerSpec
} from "./ActionInvokeService.ts"
import type { InteractionServiceApi } from "./InteractionService.ts"
import { PersistedMap, type SubstratePersistenceAdapter } from "./substrateSqliteStore.ts"

export interface StoredReliabilityBootstrapDoc {
  readonly scope: ActionScopeKind
  readonly scopeId: string
  readonly ownerAccountId?: string | undefined
  readonly databaseSlug: string
  readonly probeScheduleId: string
  readonly atifScheduleId: string
  readonly websiteSlug: string
  readonly bootstrappedAtMs: number
}

interface StoredNodeIncidentStateDoc {
  readonly nodeId: string
  readonly scope: ActionScopeKind
  readonly scopeId: string
  lastClassification: FleetNodeHealthClassification
  lastIncidentEpochS: number | null
  lastInteractionId: string | null
  quarantined: boolean
  runbookNote: string
}

const SEVERITY_RANK: Readonly<Record<FleetNodeHealthClassification, number>> = {
  healthy: 0,
  degraded: 1,
  quarantine_node: 2,
  escalate_incident: 3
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

const escapeHtml = (raw: string): string =>
  raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")

const formatUsdMicros = (micros: number): string =>
  `$${(Math.max(0, micros) / 1_000_000).toFixed(2)}`

const buildRunbookRemediation = (
  nodeKind: string,
  classification: FleetNodeHealthClassification,
  heartbeatAgeS: number,
  diskFreeMib: number,
  errorRateBps: number
): string => {
  if (classification === "healthy") return "No action needed; heartbeat and error budget nominal."
  const steps: Array<string> = [`[${classification}] ${nodeKind} remediation:`]
  if (heartbeatAgeS >= 300) {
    steps.push("1. Verify executor daemon heartbeat & network reachability.")
  }
  if (diskFreeMib < 4_096) {
    steps.push("2. Prune stale workspace caches / build artifacts to restore >= 4 GiB free disk.")
  }
  if (errorRateBps >= 250) {
    steps.push("3. Drain new placements, inspect recent 5xx spans, and recycle worker runtime.")
  }
  return steps.join(" ")
}

export const makeDogfoodReliabilitySpecs = (deps: {
  readonly actionInvoke: ActionInvokeServiceApi
  readonly interactionService?: InteractionServiceApi | undefined
  readonly persistence?: SubstratePersistenceAdapter | undefined
  readonly onBootstrapRegistryReady?: (
    listFn: () => ReadonlyArray<StoredReliabilityBootstrapDoc>
  ) => void
}): ReadonlyArray<RegisteredActionHandlerSpec> => {
  const { actionInvoke, interactionService, persistence } = deps
  const store = persistence ?? actionInvoke.persistence

  const reliabilityBootstraps = new PersistedMap<StoredReliabilityBootstrapDoc>(
    store,
    "dogfood_reliability.bootstraps"
  )
  deps.onBootstrapRegistryReady?.(() => Array.from(reliabilityBootstraps.values()))
  const nodeIncidentStates = new PersistedMap<StoredNodeIncidentStateDoc>(
    store,
    "dogfood_reliability.node_states"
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

  const bootstrapAction = Effect.fn("DogfoodReliability.reliability_bootstrap")(function*({
    caller,
    input,
    scope,
    scopeId
  }: Parameters<RegisteredActionHandlerSpec["invoke"]>[0]) {
    const key = `${scope}:${scopeId}`
    const existing = reliabilityBootstraps.get(key)
    if (existing) {
      return {
        already_bootstrapped: true,
        database_slug: existing.databaseSlug,
        probe_schedule_id: existing.probeScheduleId,
        atif_schedule_id: existing.atifScheduleId,
        website_slug: existing.websiteSlug,
        serve_path: `/sites/${existing.websiteSlug}`
      }
    }

    const suffix = sanitizeSlugSuffix(scopeId)
    const databaseSlug = `reliability_${suffix.replace(/-/g, "_")}`
    const websiteSlug =
      typeof input["website_slug"] === "string" && input["website_slug"].trim().length >= 2
        ? input["website_slug"].trim()
        : `reliability-${suffix}`

    const dbRes = yield* callAction(caller, scope, scopeId, "openagents.database.create", {
      slug: databaseSlug,
      description: "Fleet, Pylon & ATIF-v1.8 Reliability Triage SQL ledger"
    })
    const dbObj = (dbRes["database"] ?? {}) as Record<string, unknown>
    const databaseId = String(dbObj["database_id"] ?? databaseSlug)

    yield* callAction(caller, scope, scopeId, "openagents.database.migrate", {
      database: databaseSlug,
      migration_name: "001_reliability_tables",
      expected_schema_version: 0,
      sql: `
        CREATE TABLE fleet_heartbeats (
          probe_id TEXT PRIMARY KEY,
          node_id TEXT NOT NULL,
          node_kind TEXT NOT NULL,
          heartbeat_age_s INTEGER NOT NULL,
          consecutive_failures INTEGER NOT NULL,
          disk_free_mib INTEGER NOT NULL,
          error_rate_bps INTEGER NOT NULL,
          classification TEXT NOT NULL,
          quarantined INTEGER NOT NULL,
          runbook_note TEXT NOT NULL,
          recorded_at_ms INTEGER NOT NULL
        );
        CREATE TABLE incident_ledger (
          incident_id TEXT PRIMARY KEY,
          node_id TEXT NOT NULL,
          classification TEXT NOT NULL,
          interaction_id TEXT NOT NULL,
          created_at_s INTEGER NOT NULL
        );
        CREATE TABLE atif_daily_scorecards (
          report_date TEXT PRIMARY KEY,
          rework_rate_bps INTEGER NOT NULL,
          tool_failure_rate_bps INTEGER NOT NULL,
          empty_reply_count INTEGER NOT NULL,
          polling_loop_count INTEGER NOT NULL,
          median_usd_micros INTEGER NOT NULL,
          breach_mask INTEGER NOT NULL,
          verdict TEXT NOT NULL,
          recorded_at_ms INTEGER NOT NULL
        );
      `
    })

    const probeSched = yield* callAction(caller, scope, scopeId, "openagents.schedule.create", {
      name: "fleet-pylon-probe-15m",
      rrule: "FREQ=MINUTELY;INTERVAL=15",
      timezone: "UTC",
      payload: { system: "fleet-reliability", job: "probe_fleet" }
    })
    const probeSchedObj = (probeSched["schedule"] ?? {}) as Record<string, unknown>
    const probeScheduleId = String(probeSchedObj["schedule_id"] ?? "")

    const atifSched = yield* callAction(caller, scope, scopeId, "openagents.schedule.create", {
      name: "atif-daily-scorecard-730am",
      rrule: "FREQ=DAILY;BYHOUR=7;BYMINUTE=30",
      timezone: "America/Chicago",
      payload: { system: "fleet-reliability", job: "record_atif" }
    })
    const atifSchedObj = (atifSched["schedule"] ?? {}) as Record<string, unknown>
    const atifScheduleId = String(atifSchedObj["schedule_id"] ?? "")

    yield* callAction(caller, scope, scopeId, "openagents.event.create", {
      event_type: "reliability.node_quarantined",
      description: "Emitted when a build host, workspace machine, or Pylon executor is quarantined."
    })
    yield* callAction(caller, scope, scopeId, "openagents.event.create", {
      event_type: "reliability.atif_regression",
      description: "Emitted when daily ATIF-v1.8 transcript friction breaches rolling 7-day thresholds."
    })

    yield* callAction(caller, scope, scopeId, "openagents.guard.configure_cutoff", {
      tag: "system:fleet-reliability",
      min_balance_floor_usd_micros: 1_000_000,
      tag_monthly_cap_usd_micros: 15_000_000,
      max_consecutive_failures: 5
    })

    const siteRes = yield* callAction(caller, scope, scopeId, "openagents.website.create", {
      slug: websiteSlug,
      display_name: "OpenAgents Fleet & ATIF-v1.8 Reliability Status"
    })
    const siteObj = (siteRes["website"] ?? {}) as Record<string, unknown>
    const websiteId = String(siteObj["website_id"] ?? websiteSlug)

    const initialHtml = [
      "<!doctype html><html><body>",
      "<h1>OpenAgents Fleet &amp; ATIF-v1.8 Reliability Scorecard</h1>",
      "<p>Status: Bootstrapped ($0.00 USD baseline)</p>",
      "</body></html>"
    ].join("\n")

    yield* callAction(caller, scope, scopeId, "openagents.website.upsert_route", {
      website: websiteSlug,
      path_prefix: "/scorecard",
      access_mode: "public",
      target_kind: "static",
      content_type: "text/html; charset=utf-8",
      body: initialHtml
    })
    yield* callAction(caller, scope, scopeId, "openagents.website.publish", {
      website: websiteSlug,
      published: true
    })

    yield* callAction(caller, scope, scopeId, "openagents.tag.assign", {
      tag: "system:fleet-reliability",
      targets: [
        { resource_type: "database", resource_id: databaseId },
        { resource_type: "schedule", resource_id: probeScheduleId },
        { resource_type: "schedule", resource_id: atifScheduleId },
        { resource_type: "website", resource_id: websiteId }
      ]
    })

    const doc: StoredReliabilityBootstrapDoc = {
      scope,
      scopeId,
      ownerAccountId: caller.accountId,
      databaseSlug,
      probeScheduleId,
      atifScheduleId,
      websiteSlug,
      bootstrappedAtMs: Date.now()
    }
    reliabilityBootstraps.set(key, doc)

    return {
      already_bootstrapped: false,
      database_slug: databaseSlug,
      probe_schedule_id: probeScheduleId,
      atif_schedule_id: atifScheduleId,
      website_slug: websiteSlug,
      serve_path: `/sites/${websiteSlug}`
    }
  })

  const probeFleetAction = Effect.fn("DogfoodReliability.reliability_probe_fleet")(function*({
    caller,
    input,
    scope,
    scopeId
  }: Parameters<RegisteredActionHandlerSpec["invoke"]>[0]) {
    const boot = reliabilityBootstraps.get(`${scope}:${scopeId}`)
    if (!boot) {
      return yield* Effect.fail(
        new ActionInvokeError({
          status: 409,
          code: "not_bootstrapped",
          message: "Run openagents.dogfood.reliability_bootstrap in this scope first."
        })
      )
    }

    const rawNodes = Array.isArray(input["nodes"]) ? input["nodes"] : []
    if (rawNodes.length === 0) {
      return yield* Effect.fail(
        new ActionInvokeError({
          status: 400,
          code: "invalid_input",
          message: "'nodes' must be a non-empty array of heartbeat records."
        })
      )
    }

    const cooldownSeconds =
      typeof input["cooldown_seconds"] === "number" && Number.isFinite(input["cooldown_seconds"])
        ? Math.trunc(input["cooldown_seconds"])
        : 900
    const nowEpochS =
      typeof input["now_epoch_s"] === "number" && Number.isFinite(input["now_epoch_s"])
        ? Math.trunc(input["now_epoch_s"])
        : Math.floor(Date.now() / 1_000)
    const nowMs = nowEpochS * 1_000

    const evaluated: Array<Record<string, unknown>> = []
    let quarantinedCount = 0
    let escalatedCount = 0
    let suppressedCount = 0

    for (const raw of rawNodes) {
      if (typeof raw !== "object" || raw === null) continue
      const r = raw as Record<string, unknown>
      const nodeId = typeof r["node_id"] === "string" ? r["node_id"].trim() : ""
      if (!nodeId) continue
      const nodeKind = typeof r["node_kind"] === "string" ? r["node_kind"].trim() : "pylon_executor"
      const heartbeatAgeS = Math.max(0, Math.trunc(Number(r["heartbeat_age_seconds"] ?? 0)))
      const consecutiveFailures = Math.max(
        0,
        Math.trunc(Number(r["consecutive_probe_failures"] ?? 0))
      )
      const diskFreeMib = Math.max(0, Math.trunc(Number(r["disk_free_mib"] ?? 8_192)))
      const errorRateBps = Math.max(0, Math.min(10_000, Math.trunc(Number(r["error_rate_bps"] ?? 0))))

      const classification = classifyFleetNodeHealth({
        heartbeatAgeSeconds: heartbeatAgeS,
        consecutiveProbeFailures: consecutiveFailures,
        diskFreeMib,
        errorRateBps
      })
      const quarantined =
        classification === "quarantine_node" || classification === "escalate_incident"
      const runbookNote = buildRunbookRemediation(
        nodeKind,
        classification,
        heartbeatAgeS,
        diskFreeMib,
        errorRateBps
      )

      const stateKey = `${scope}:${scopeId}:${nodeId}`
      const prior = nodeIncidentStates.get(stateKey)
      const severityUpgraded = prior
        ? SEVERITY_RANK[classification] > SEVERITY_RANK[prior.lastClassification]
        : false

      let pageDecision: "none" | "suppress" | "escalate" = "none"
      let interactionId: string | null = null

      if (quarantined) {
        quarantinedCount += 1
        yield* callAction(caller, scope, scopeId, "openagents.event.dispatch", {
          event_type: "reliability.node_quarantined",
          data: {
            node_id: nodeId,
            node_kind: nodeKind,
            classification,
            runbook_note: runbookNote
          }
        })

        const decision = shouldPageReliabilityIncident({
          hasPriorIncident: prior?.lastIncidentEpochS !== null && prior?.lastIncidentEpochS !== undefined,
          lastIncidentEpochSeconds: prior?.lastIncidentEpochS ?? 0,
          nowEpochSeconds: nowEpochS,
          cooldownSeconds,
          severityUpgraded
        })
        pageDecision = decision

        if (decision === "escalate") {
          escalatedCount += 1
          if (interactionService && scope === "project") {
            const created = yield* interactionService
              .createInteraction(caller.accountId, scopeId, {
                kind: "question",
                title: `Fleet Reliability Alert: ${nodeId} (${classification})`,
                prompt: `${runbookNote} Confirm remediation for ${nodeId}.`,
                choices: [
                  { id: "drain_and_recycle", label: "Drain & recycle node" },
                  { id: "acknowledge_hold", label: "Keep quarantined for inspection" }
                ],
                allowFreeform: true
              })
              .pipe(Effect.orElseSucceed(() => null))
            interactionId =
              created?.interaction.interactionId ?? `ixn_rel_${randomBytes(4).toString("hex")}`
          } else {
            interactionId = `ixn_rel_${randomBytes(4).toString("hex")}`
          }

          const incidentId = `inc_${randomBytes(6).toString("hex")}`
          yield* callAction(caller, scope, scopeId, "openagents.database.execute", {
            database: boot.databaseSlug,
            sql: "INSERT INTO incident_ledger (incident_id, node_id, classification, interaction_id, created_at_s) VALUES (?, ?, ?, ?, ?)",
            params: [incidentId, nodeId, classification, interactionId, nowEpochS]
          })
        } else {
          suppressedCount += 1
        }
      }

      const nextState: StoredNodeIncidentStateDoc = {
        nodeId,
        scope,
        scopeId,
        lastClassification: classification,
        lastIncidentEpochS:
          pageDecision === "escalate" ? nowEpochS : (prior?.lastIncidentEpochS ?? null),
        lastInteractionId: interactionId ?? prior?.lastInteractionId ?? null,
        quarantined,
        runbookNote
      }
      nodeIncidentStates.set(stateKey, nextState)

      const probeId = `probe_${randomBytes(6).toString("hex")}`
      yield* callAction(caller, scope, scopeId, "openagents.database.execute", {
        database: boot.databaseSlug,
        sql: "INSERT INTO fleet_heartbeats (probe_id, node_id, node_kind, heartbeat_age_s, consecutive_failures, disk_free_mib, error_rate_bps, classification, quarantined, runbook_note, recorded_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        params: [
          probeId,
          nodeId,
          nodeKind,
          heartbeatAgeS,
          consecutiveFailures,
          diskFreeMib,
          errorRateBps,
          classification,
          quarantined ? 1 : 0,
          runbookNote,
          nowMs
        ]
      })

      evaluated.push({
        node_id: nodeId,
        node_kind: nodeKind,
        classification,
        quarantined,
        page_decision: pageDecision,
        interaction_id: interactionId,
        runbook_note: runbookNote
      })
    }

    return {
      evaluated_count: evaluated.length,
      quarantined_count: quarantinedCount,
      escalated_count: escalatedCount,
      suppressed_count: suppressedCount,
      nodes: evaluated
    }
  })

  const recordAtifAction = Effect.fn("DogfoodReliability.reliability_record_atif")(function*({
    caller,
    input,
    scope,
    scopeId
  }: Parameters<RegisteredActionHandlerSpec["invoke"]>[0]) {
    const boot = reliabilityBootstraps.get(`${scope}:${scopeId}`)
    if (!boot) {
      return yield* Effect.fail(
        new ActionInvokeError({
          status: 409,
          code: "not_bootstrapped",
          message: "Run openagents.dogfood.reliability_bootstrap in this scope first."
        })
      )
    }

    // Strict v1 USD-only policy check: reject non-USD cost fields if supplied
    for (const k of Object.keys(input)) {
      if (/sats|bitcoin|lightning/i.test(k)) {
        return yield* Effect.fail(
          new ActionInvokeError({
            status: 422,
            code: "usd_only_violation",
            message: "ATIF-v1.8 scorecards accept USD micro-credits (median_usd_micros) only."
          })
        )
      }
    }

    const reportDate =
      typeof input["report_date"] === "string" && /^\d{4}-\d{2}-\d{2}$/.test(input["report_date"].trim())
        ? input["report_date"].trim()
        : new Date().toISOString().slice(0, 10)
    const reworkRateBps = Math.max(0, Math.min(10_000, Math.trunc(Number(input["rework_rate_bps"] ?? 0))))
    const toolFailureRateBps = Math.max(
      0,
      Math.min(10_000, Math.trunc(Number(input["tool_failure_rate_bps"] ?? 0)))
    )
    const emptyReplyCount = Math.max(0, Math.trunc(Number(input["empty_reply_count"] ?? 0)))
    const pollingLoopCount = Math.max(0, Math.trunc(Number(input["polling_loop_count"] ?? 0)))
    const medianUsdMicros = Math.max(0, Math.trunc(Number(input["median_usd_micros"] ?? 0)))

    // Compute 7-day rolling baseline from prior SQL rows
    const priorQuery = yield* callAction(caller, scope, scopeId, "openagents.database.query", {
      database: boot.databaseSlug,
      sql: "SELECT rework_rate_bps, tool_failure_rate_bps, median_usd_micros FROM atif_daily_scorecards WHERE report_date < ? ORDER BY report_date DESC LIMIT 7",
      params: [reportDate]
    })
    const priorRows = Array.isArray(priorQuery["rows"])
      ? (priorQuery["rows"] as Array<Record<string, unknown>>)
      : []

    const avgField = (field: string): number => {
      if (priorRows.length === 0) return 0
      const sum = priorRows.reduce((acc, row) => acc + Number(row[field] ?? 0), 0)
      return Math.round(sum / priorRows.length)
    }

    const baselineReworkBps = avgField("rework_rate_bps")
    const baselineToolFailureBps = avgField("tool_failure_rate_bps")
    const baselineUsdMicros = avgField("median_usd_micros")

    const breachMask = computeAtifBreachMask({
      reworkRateBps,
      baselineReworkBps,
      toolFailureRateBps,
      baselineToolFailureBps,
      emptyReplyCount,
      pollingLoopCount,
      medianUsdMicros,
      baselineUsdMicros
    })
    const verdict = evaluateAtifFrictionVerdict(breachMask)
    const breachReasons = decodeAtifBreachReasons(breachMask)
    const nowMs = Date.now()

    yield* callAction(caller, scope, scopeId, "openagents.database.execute", {
      database: boot.databaseSlug,
      sql: "INSERT OR REPLACE INTO atif_daily_scorecards (report_date, rework_rate_bps, tool_failure_rate_bps, empty_reply_count, polling_loop_count, median_usd_micros, breach_mask, verdict, recorded_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      params: [
        reportDate,
        reworkRateBps,
        toolFailureRateBps,
        emptyReplyCount,
        pollingLoopCount,
        medianUsdMicros,
        breachMask,
        verdict,
        nowMs
      ]
    })

    let interactionId: string | null = null
    if (verdict === "regression_alert") {
      yield* callAction(caller, scope, scopeId, "openagents.event.dispatch", {
        event_type: "reliability.atif_regression",
        data: {
          report_date: reportDate,
          verdict,
          breach_mask: breachMask,
          breach_reasons: breachReasons,
          median_usd: formatUsdMicros(medianUsdMicros)
        }
      })

      if (interactionService && scope === "project") {
        const created = yield* interactionService
          .createInteraction(caller.accountId, scopeId, {
            kind: "question",
            title: `ATIF-v1.8 Daily Regression (${reportDate})`,
            prompt: `Daily ATIF-v1.8 scorecard breached thresholds (${breachReasons.join(", ")}). Median session spend: ${formatUsdMicros(medianUsdMicros)} USD.`,
            choices: [
              { id: "open_autopsy", label: "Trigger session autopsy & freeze model bump" },
              { id: "ack_known", label: "Acknowledge known benchmark run" }
            ],
            allowFreeform: true
          })
          .pipe(Effect.orElseSucceed(() => null))
        interactionId =
          created?.interaction.interactionId ?? `ixn_atif_${randomBytes(4).toString("hex")}`
      } else {
        interactionId = `ixn_atif_${randomBytes(4).toString("hex")}`
      }
    }

    const scorecardHtml = [
      "<!doctype html>",
      '<html lang="en"><head><meta charset="utf-8" /><title>ATIF-v1.8 Reliability Scorecard</title></head><body>',
      `<h1>OpenAgents ATIF-v1.8 Daily Scorecard (${escapeHtml(reportDate)})</h1>`,
      `<p>Verdict: <strong>${escapeHtml(verdict)}</strong></p>`,
      "<ul>",
      `  <li>Rework rate: ${(reworkRateBps / 100).toFixed(2)}% (7d baseline: ${(baselineReworkBps / 100).toFixed(2)}%)</li>`,
      `  <li>Tool failure rate: ${(toolFailureRateBps / 100).toFixed(2)}% (7d baseline: ${(baselineToolFailureBps / 100).toFixed(2)}%)</li>`,
      `  <li>Empty replies: ${emptyReplyCount}</li>`,
      `  <li>Polling loops: ${pollingLoopCount}</li>`,
      `  <li>Median session spend: ${formatUsdMicros(medianUsdMicros)} USD (7d baseline: ${formatUsdMicros(baselineUsdMicros)} USD)</li>`,
      "</ul>",
      breachReasons.length > 0
        ? `<p>Breaches: ${escapeHtml(breachReasons.join(", "))}</p>`
        : "<p>All ATIF-v1.8 transcript quality invariants nominal.</p>",
      "</body></html>"
    ].join("\n")

    const lintRes = yield* callAction(
      caller,
      scope,
      scopeId,
      "openagents.website.lint_public_payload",
      { content: scorecardHtml }
    )
    if (lintRes["ok"] === false) {
      return yield* Effect.fail(
        new ActionInvokeError({
          status: 422,
          code: "public_leak_detected",
          message: "ATIF scorecard failed public leak check."
        })
      )
    }

    yield* callAction(caller, scope, scopeId, "openagents.website.upsert_route", {
      website: boot.websiteSlug,
      path_prefix: "/scorecard",
      access_mode: "public",
      target_kind: "static",
      content_type: "text/html; charset=utf-8",
      body: scorecardHtml
    })

    return {
      schema: "ATIF-v1.8",
      report_date: reportDate,
      verdict,
      breach_mask: breachMask,
      breach_reasons: breachReasons,
      baseline: {
        days: priorRows.length,
        rework_rate_bps: baselineReworkBps,
        tool_failure_rate_bps: baselineToolFailureBps,
        median_usd_micros: baselineUsdMicros
      },
      median_usd_formatted: formatUsdMicros(medianUsdMicros),
      interaction_id: interactionId,
      scorecard_path: `/sites/${boot.websiteSlug}/scorecard`
    }
  })

  return [
    {
      name: "openagents.dogfood.reliability_bootstrap",
      version: 1,
      description:
        "Provision the tagged (`system:fleet-reliability`) Fleet, Pylon & ATIF-v1.8 Reliability Triage SQL database, 15m/7:30am RRULE schedules, events, USD spend guard, and status site.",
      effect: "manage",
      idempotency: "idempotency_key",
      inputSchema: objSchema(),
      invoke: bootstrapAction
    },
    {
      name: "openagents.dogfood.reliability_probe_fleet",
      version: 1,
      description:
        "Classify fleet/machine/Pylon heartbeats via #authority policy, quarantine unhealthy nodes with runbook notes, and emit cooldown-deduplicated escalations.",
      effect: "use",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["nodes"]),
      invoke: probeFleetAction
    },
    {
      name: "openagents.dogfood.reliability_record_atif",
      version: 1,
      description:
        "Record a daily USD-only ATIF-v1.8 transcript-friction summary against the 7-day SQL baseline, fire regression alerts, and update /sites/<slug>/scorecard.",
      effect: "use",
      idempotency: "idempotency_key",
      inputSchema: objSchema(),
      invoke: recordAtifAction
    }
  ]
}
