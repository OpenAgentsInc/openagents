import { Schema } from "effect"

export const WorkflowTableNameSchema = Schema.Literals([
  "workflow_runs",
  "workflow_steps",
  "workflow_waits",
  "workflow_tokens",
  "workflow_inbox"
])
export type WorkflowTableName = typeof WorkflowTableNameSchema.Type

export const WORKFLOW_TABLE_LIST: ReadonlyArray<WorkflowTableName> = [
  "workflow_runs",
  "workflow_steps",
  "workflow_waits",
  "workflow_tokens",
  "workflow_inbox"
]

export const WorkflowSqlDialectSchema = Schema.Literals(["sqlite", "postgres", "mysql"])
export type WorkflowSqlDialect = typeof WorkflowSqlDialectSchema.Type

export const WORKFLOW_DIALECT_OPTIONS: ReadonlyArray<{
  readonly id: WorkflowSqlDialect
  readonly label: string
  readonly txNote: string
}> = [
  { id: "sqlite", label: "SQLite", txNote: "BEGIN IMMEDIATE writer lock" },
  { id: "postgres", label: "PostgreSQL", txNote: "FOR UPDATE SKIP LOCKED" },
  { id: "mysql", label: "MySQL", txNote: "FOR UPDATE row lease" }
]

export const WorkflowSimStateSchema = Schema.Struct({
  dialect: WorkflowSqlDialectSchema,
  phase: Schema.Literals([
    "idle",
    "waiting_sleep",
    "waiting_token",
    "completed"
  ]),
  virtualClockHours: Schema.Number,
  runAttempt: Schema.Number,
  sideEffectsExecuted: Schema.Number,
  stepsReplayedFromSql: Schema.Number,
  duplicateSideEffects: Schema.Number,
  idleWorkers: Schema.Number,
  lastEvent: Schema.String,
  selectedTable: WorkflowTableNameSchema
})
export type WorkflowSimState = typeof WorkflowSimStateSchema.Type

export const INITIAL_WORKFLOW_SIM_STATE: WorkflowSimState = {
  dialect: "sqlite",
  phase: "waiting_sleep",
  virtualClockHours: 0,
  runAttempt: 1,
  sideEffectsExecuted: 1,
  stepsReplayedFromSql: 0,
  duplicateSideEffects: 0,
  idleWorkers: 0,
  lastEvent: "Started run_01: memoized verify-account, parked on 3d sleep with 0 idle workers.",
  selectedTable: "workflow_steps"
}

export function stepWorkflowSimulation(
  state: WorkflowSimState,
  action: "start" | "replay_crash" | "sleep_3d" | "resume_token" | "reset"
): WorkflowSimState {
  if (action === "reset") {
    return {
      ...state,
      phase: "idle",
      virtualClockHours: 0,
      runAttempt: 0,
      sideEffectsExecuted: 0,
      stepsReplayedFromSql: 0,
      duplicateSideEffects: 0,
      idleWorkers: 0,
      lastEvent: "Tables cleared. Ready to start durable workflow.",
      selectedTable: state.selectedTable
    }
  }

  if (action === "start") {
    return {
      ...state,
      phase: "waiting_sleep",
      virtualClockHours: 0,
      runAttempt: 1,
      sideEffectsExecuted: 1,
      stepsReplayedFromSql: 0,
      duplicateSideEffects: 0,
      idleWorkers: 0,
      lastEvent: "Started run_01 ($100.00): verify-account persisted, suspended on 72h wait.",
      selectedTable: "workflow_runs"
    }
  }

  if (action === "replay_crash") {
    if (state.phase === "idle") {
      return stepWorkflowSimulation(state, "start")
    }
    const memoizedStepsCount =
      state.phase === "waiting_sleep"
        ? 1
        : state.phase === "waiting_token"
          ? 2
          : 3
    return {
      ...state,
      runAttempt: state.runAttempt + 1,
      stepsReplayedFromSql: state.stepsReplayedFromSql + memoizedStepsCount,
      duplicateSideEffects: 0,
      idleWorkers: 0,
      lastEvent: `Crash replay #${state.runAttempt + 1}: read ${memoizedStepsCount} step(s) from workflow_steps (0 duplicate side effects).`,
      selectedTable: "workflow_steps"
    }
  }

  if (action === "sleep_3d") {
    const base = state.phase === "idle" ? stepWorkflowSimulation(state, "start") : state
    if (base.phase === "completed") {
      return {
        ...base,
        virtualClockHours: base.virtualClockHours + 72,
        lastEvent: "VirtualClock +72h: run_01 is already completed.",
        selectedTable: "workflow_waits"
      }
    }
    return {
      ...base,
      phase: "waiting_token",
      virtualClockHours: Math.max(72, base.virtualClockHours + 72),
      runAttempt: base.runAttempt + 1,
      stepsReplayedFromSql: base.stepsReplayedFromSql + 1,
      duplicateSideEffects: 0,
      idleWorkers: 0,
      lastEvent: "VirtualClock +72h: cooling-off-3d woken, minted HMAC token wftok_run_01_finance.",
      selectedTable: "workflow_tokens"
    }
  }

  let base = state
  if (base.phase === "idle") {
    base = stepWorkflowSimulation(base, "start")
  }
  if (base.phase === "waiting_sleep") {
    base = stepWorkflowSimulation(base, "sleep_3d")
  }
  if (base.phase === "completed") {
    return {
      ...base,
      lastEvent: "Token wftok_run_01_finance already consumed (idempotent 200).",
      selectedTable: "workflow_tokens"
    }
  }
  return {
    ...base,
    phase: "completed",
    runAttempt: base.runAttempt + 1,
    sideEffectsExecuted: 2,
    stepsReplayedFromSql: base.stepsReplayedFromSql + 2,
    duplicateSideEffects: 0,
    idleWorkers: 0,
    lastEvent: "Consumed wftok_run_01_finance + inbox note -> credited $100.00 (0 idle workers).",
    selectedTable: "workflow_runs"
  }
}

export interface WorkflowTableDump {
  readonly counts: Readonly<Record<WorkflowTableName, number>>
  readonly rowsJson: string
}

export function buildWorkflowTableDump(state: WorkflowSimState): WorkflowTableDump {
  const clockIso = (offsetHours: number): string => {
    const ms = Date.UTC(2026, 11, 26, 12, 0, 0) + offsetHours * 3_600_000
    return new Date(ms).toISOString()
  }

  if (state.phase === "idle") {
    return {
      counts: {
        workflow_runs: 0,
        workflow_steps: 0,
        workflow_waits: 0,
        workflow_tokens: 0,
        workflow_inbox: 0
      },
      rowsJson: `// ${state.selectedTable} on ${state.dialect} (0 rows)\n[]`
    }
  }

  const runs = [
    {
      id: "run_01",
      workflow_name: "billing.credit-grant",
      dialect: state.dialect,
      status: state.phase,
      attempt: state.runAttempt,
      input_json: '{"accountId":"acct_ada","amountUsd":"$100.00"}',
      output_json:
        state.phase === "completed" ? '{"granted":true,"creditedUsd":"$100.00"}' : null,
      lease_owner: null,
      updated_at: clockIso(state.virtualClockHours)
    }
  ]

  const steps: Array<Record<string, unknown>> = [
    {
      run_id: "run_01",
      step_key: "verify-account",
      step_index: 0,
      status: "completed",
      attempts: 1,
      output_json: '{"eligible":true,"currency":"USD"}'
    }
  ]
  if (state.phase === "waiting_token" || state.phase === "completed") {
    steps.push({
      run_id: "run_01",
      step_key: "cooling-off-3d",
      step_index: 1,
      status: "completed",
      attempts: 1,
      output_json: "null"
    })
  }
  if (state.phase === "completed") {
    steps.push({
      run_id: "run_01",
      step_key: "credit-usd-ledger",
      step_index: 2,
      status: "completed",
      attempts: 1,
      output_json: '{"ledgerTx":"led_901","creditedUsd":"$100.00"}'
    })
  }

  const waits = [
    {
      id: "wfwait_run_01_1_1",
      run_id: "run_01",
      step_key: "cooling-off-3d",
      wake_at: clockIso(72),
      status: state.phase === "waiting_sleep" ? "waiting" : "woken"
    }
  ]

  const tokens =
    state.phase === "waiting_token" || state.phase === "completed"
      ? [
          {
            token_id: "wftok_run_01_finance",
            run_id: "run_01",
            token_name: "finance-approval",
            status: state.phase === "completed" ? "consumed" : "pending",
            payload_json:
              state.phase === "completed" ? '{"approved":true,"reviewer":"@cfo"}' : null,
            expires_at: clockIso(72 + 168)
          }
        ]
      : []

  const inbox =
    state.phase === "waiting_token" || state.phase === "completed"
      ? [
          {
            id: "wfinbox_run_01_1",
            run_id: "run_01",
            inbox_name: "audit-notes",
            message_json: '{"note":"Enterprise onboarding verified"}',
            consumed_by_step: state.phase === "completed" ? "read-audit-inbox" : null
          }
        ]
      : []

  const tableMap: Readonly<Record<WorkflowTableName, ReadonlyArray<unknown>>> = {
    workflow_runs: runs,
    workflow_steps: steps,
    workflow_waits: waits,
    workflow_tokens: tokens,
    workflow_inbox: inbox
  }

  const activeRows = tableMap[state.selectedTable]
  return {
    counts: {
      workflow_runs: runs.length,
      workflow_steps: steps.length,
      workflow_waits: waits.length,
      workflow_tokens: tokens.length,
      workflow_inbox: inbox.length
    },
    rowsJson: JSON.stringify(activeRows, null, 2)
  }
}
