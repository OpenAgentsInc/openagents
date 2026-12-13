/**
 * Pure projections mapping OpenAgents durable workflows (`effect/workflow`,
 * `@openagentsinc/shared/workflows.ts`) and project routines into
 * `@openagentsinc/ui` `DataflowGraphSpec` (`openagents.dataflow-graph.v1`, #14699).
 *
 * Evidence law: edges light only from completed durable `Activity` receipts or
 * active execution; open `ask` approval gates mark writable pins and blockers.
 */
import type {
  WorkflowDefinitionSummary,
  WorkflowQuestionView,
  WorkflowRunView,
  WorkflowStepSpec,
  WorkflowStepStatus
} from "@openagentsinc/shared/workflows.ts"
import {
  DATAFLOW_GRAPH_SCHEMA_VERSION,
  type DataflowGraphSpec,
  type DataflowLink,
  type DataflowRing,
  type DataflowUnit
} from "./DataflowGraphCore.ts"

export interface WorkflowDataflowProjectionInput {
  readonly workflow?: WorkflowDefinitionSummary | null | undefined
  readonly steps?: ReadonlyArray<WorkflowStepSpec> | undefined
  readonly run?: WorkflowRunView | null | undefined
  readonly questions?: ReadonlyArray<WorkflowQuestionView> | undefined
}

const stepStatusRing = (
  status: WorkflowStepStatus | undefined,
  hasOpenQuestion: boolean
): DataflowRing => {
  if (hasOpenQuestion) return "warn"
  switch (status) {
    case "running":
      return "working"
    case "completed":
      return "ok"
    case "failed":
      return "alert"
    case "cancelled":
    default:
      return "idle"
  }
}

export const projectWorkflowRunToDataflowGraph = (
  input: WorkflowDataflowProjectionInput
): DataflowGraphSpec => {
  const workflow = input.workflow ?? null
  const run = input.run ?? null
  const questions = input.questions ?? run?.openQuestions ?? []
  const openByStep = new Map(questions.map((q) => [q.stepName, q] as const))

  const units: Array<DataflowUnit> = []
  const links: Array<DataflowLink> = []

  // Column 0: Triggers
  const triggers = workflow?.triggers ?? []
  const triggerIds: Array<string> = []
  if (triggers.length > 0) {
    for (const trigger of triggers) {
      const id = `trigger:${trigger.id}`
      triggerIds.push(id)
      units.push({
        id,
        label: trigger.label,
        subtitle: trigger.kind,
        kind: "source",
        ring: run !== null ? "ok" : workflow?.enabled ? "info" : "idle",
        column: 0,
        outputs: [{ id: "payload", name: "Payload", type: "payload" }]
      })
    }
  } else {
    triggerIds.push("trigger:manual")
    units.push({
      id: "trigger:manual",
      label: "Trigger",
      subtitle: run ? run.status : "Manual",
      kind: "source",
      ring: run !== null ? "ok" : "idle",
      column: 0,
      outputs: [{ id: "payload", name: "Payload", type: "payload" }]
    })
  }

  // Columns 1..N: Steps (prefer live run steps, fall back to static definition steps)
  const runSteps = run?.steps ?? []
  const defSteps = input.steps ?? []
  const stepEntries: ReadonlyArray<{
    readonly id: string
    readonly name: string
    readonly kind: string
    readonly status?: WorkflowStepStatus | undefined
    readonly subtitle?: string | undefined
  }> =
    runSteps.length > 0
      ? runSteps.map((s, idx) => ({
          id: `step:${idx}:${s.name}`,
          name: s.name,
          kind: s.kind,
          status: s.status,
          subtitle: s.model ?? s.kind
        }))
      : defSteps.map((s, idx) => ({
          id: `step:${idx}:${s.name}`,
          name: s.name,
          kind: s.kind,
          status: undefined,
          subtitle: s.kind === "agent" ? (s.model ?? "agent") : s.kind
        }))

  let prevUnitIds = triggerIds
  let prevCompleted = run !== null
  let prevRef = run !== null ? `run:${run.runId}` : null

  stepEntries.forEach((step, idx) => {
    const openQ = openByStep.get(step.name)
    const isGate = step.kind === "ask" || openQ !== undefined
    const ring = stepStatusRing(step.status, openQ !== undefined)
    const stepReceipt =
      run !== null && step.status === "completed"
        ? `activity:${run.runId}:${step.name}`
        : null

    units.push({
      id: step.id,
      label: step.name,
      subtitle: openQ ? "Waiting" : step.subtitle,
      kind: isGate ? "gate" : "process",
      ring,
      column: idx + 1,
      inputs: [{ id: "in", name: "In", type: "payload", writable: isGate }],
      outputs: [{ id: "out", name: "Out", type: isGate ? "approval" : "schema" }],
      evidenceRefs: stepReceipt ? [stepReceipt] : [],
      blockerRefs: openQ ? [`ask:${openQ.runId}:${openQ.stepName}`] : []
    })

    for (const prevId of prevUnitIds) {
      const fromPin = prevId.startsWith("trigger:") ? "payload" : "out"
      links.push({
        id: `link-${prevId}-${step.id}`,
        from: { unitId: prevId, pinId: fromPin },
        to: { unitId: step.id, pinId: "in" },
        status: openQ ? "warn" : step.status === "failed" ? "blocked" : undefined,
        flowRate: step.status === "running" ? 1 : 0,
        evidenceRefs: prevCompleted && prevRef ? [prevRef] : [],
        blockerRefs:
          step.status === "failed" && run
            ? [`step:${run.runId}:${step.name}`]
            : []
      })
    }

    prevUnitIds = [step.id]
    prevCompleted = step.status === "completed"
    prevRef = stepReceipt
  })

  // Final Column: Outcome sink
  const outcomeCol = stepEntries.length + 1
  const outcomeRing: DataflowRing =
    run === null
      ? "idle"
      : run.status === "completed"
        ? "ok"
        : run.status === "running"
          ? "working"
          : run.status === "waiting" || run.status === "paused"
            ? "warn"
            : run.status === "cancelled" || run.status === "stopped"
              ? "alert"
              : "idle"

  units.push({
    id: "workflow:outcome",
    label: "Outcome",
    subtitle: run ? run.status : "Ready",
    kind: "sink",
    ring: outcomeRing,
    column: outcomeCol,
    inputs: [{ id: "in", name: "Result", type: "schema" }]
  })

  for (const prevId of prevUnitIds) {
    const fromPin = prevId.startsWith("trigger:") ? "payload" : "out"
    links.push({
      id: `link-${prevId}-outcome`,
      from: { unitId: prevId, pinId: fromPin },
      to: { unitId: "workflow:outcome", pinId: "in" },
      flowRate: run?.status === "running" ? 1 : 0,
      evidenceRefs:
        run !== null && run.status === "completed" && prevCompleted && prevRef
          ? [prevRef]
          : []
    })
  }

  return {
    schemaVersion: DATAFLOW_GRAPH_SCHEMA_VERSION,
    id: workflow?.workflowId ?? run?.workflowId ?? "workflow",
    title: workflow?.name ?? run?.workflowName ?? "Workflow",
    units,
    links
  }
}

export interface ProjectRoutineDataflowItem {
  readonly id: string
  readonly name: string
  readonly scheduleLabel: string
  readonly cronExpression: string
  readonly enabled: boolean
  readonly lastStatus: string
}

export const projectProjectRoutinesToDataflowGraph = (
  routines: ReadonlyArray<ProjectRoutineDataflowItem>
): DataflowGraphSpec => {
  const units: Array<DataflowUnit> = []
  const links: Array<DataflowLink> = []

  const enabledCount = routines.filter((r) => r.enabled).length

  units.push({
    id: "routines:scheduler",
    label: "Cron",
    subtitle: `${enabledCount}/${routines.length}`,
    kind: "source",
    ring: enabledCount > 0 ? "ok" : "idle",
    column: 0,
    outputs: routines.map((r) => ({
      id: `trig-${r.id}`,
      name: r.name,
      type: "cron"
    }))
  })

  for (const routine of routines) {
    const st = routine.lastStatus.toLowerCase()
    const isRunning = st === "running"
    const isOk = st === "completed" || st === "ok" || st === "success"
    const isFailed = st === "failed" || st === "error"
    const ring: DataflowRing = isFailed
      ? "alert"
      : isRunning
        ? "working"
        : isOk || routine.enabled
          ? "ok"
          : "idle"

    units.push({
      id: routine.id,
      label: routine.name,
      subtitle: routine.scheduleLabel || routine.cronExpression,
      kind: "process",
      ring,
      column: 1,
      inputs: [{ id: "in", name: "Cron", type: "cron", writable: true }],
      outputs: [{ id: "out", name: "Run", type: "receipt" }],
      testId: `routine-graph-node-${routine.id}`
    })

    links.push({
      id: `link-cron-${routine.id}`,
      from: { unitId: "routines:scheduler", pinId: `trig-${routine.id}` },
      to: { unitId: routine.id, pinId: "in" },
      flowRate: isRunning ? 1 : 0,
      evidenceRefs: routine.enabled ? [`routine:${routine.id}`] : []
    })

    links.push({
      id: `link-out-${routine.id}`,
      from: { unitId: routine.id, pinId: "out" },
      to: { unitId: "routines:outcomes", pinId: "in" },
      status: isFailed ? "blocked" : undefined,
      flowRate: isRunning ? 1 : 0,
      evidenceRefs: isOk ? [`routine-run:${routine.id}`] : [],
      blockerRefs: isFailed ? [`routine-fail:${routine.id}`] : []
    })
  }

  units.push({
    id: "routines:outcomes",
    label: "Runs",
    kind: "sink",
    ring: routines.some((r) => r.lastStatus.toLowerCase() === "failed")
      ? "alert"
      : routines.some((r) => r.lastStatus.toLowerCase() === "running")
        ? "working"
        : routines.some((r) => r.lastStatus.toLowerCase() === "completed" || r.lastStatus.toLowerCase() === "ok")
          ? "ok"
          : "idle",
    column: 2,
    inputs: [{ id: "in", name: "Receipt", type: "receipt" }]
  })

  return {
    schemaVersion: DATAFLOW_GRAPH_SCHEMA_VERSION,
    id: "project-routines-dataflow",
    title: "Routines",
    units,
    links
  }
}
