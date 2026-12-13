import { describe, expect, it } from "vitest"
import { computeDataflowGraphLayout, DATAFLOW_GRAPH_SCHEMA_VERSION } from "./DataflowGraphCore.ts"
import {
  projectProjectRoutinesToDataflowGraph,
  projectWorkflowRunToDataflowGraph
} from "./workflowDataflowProjection.ts"

describe("workflowDataflowProjection (#14699)", () => {
  it("projects durable effect/workflow run and open approval gate into evidence-lit DataflowGraph", () => {
    const spec = projectWorkflowRunToDataflowGraph({
      workflow: {
        workflowId: "wf-pr-review",
        projectId: "proj-1",
        name: "PR Review",
        version: 1,
        description: "Review PRs",
        enabled: true,
        concurrency: null,
        triggers: [{ id: "tr-1", kind: "github_pr", label: "PR Opened" }],
        asks: {},
        createdAtMs: 1,
        updatedAtMs: 2
      },
      steps: [
        { kind: "agent", name: "Analyze", model: "qwen4" },
        { kind: "ask", name: "Approve", title: "Merge?" },
        { kind: "agent", name: "Deploy", model: "qwen4" }
      ],
      run: {
        runId: "run-9",
        workflowId: "wf-pr-review",
        workflowName: "PR Review",
        workflowVersion: 1,
        projectId: "proj-1",
        idempotencyKey: "k-1",
        parentRunId: null,
        status: "waiting",
        detail: null,
        title: "PR #42",
        tags: [],
        subject: null,
        payloadJson: "{}",
        resultJson: null,
        openQuestions: [],
        pauses: 1,
        resumesAtMs: null,
        steps: [
          {
            name: "Analyze",
            kind: "agent",
            status: "completed",
            attempts: 1,
            startedAtMs: 10,
            endedAtMs: 20,
            detail: null,
            resultJson: "{}",
            said: null,
            model: "qwen4"
          },
          {
            name: "Approve",
            kind: "ask",
            status: "running",
            attempts: 1,
            startedAtMs: 21,
            endedAtMs: null,
            detail: null,
            resultJson: null,
            said: null
          }
        ],
        startedAtMs: 10,
        endedAtMs: null,
        updatedAtMs: 22
      },
      questions: [
        {
          runId: "run-9",
          workflowId: "wf-pr-review",
          workflowName: "PR Review",
          projectId: "proj-1",
          stepName: "Approve",
          title: "Merge PR #42?",
          choices: [{ value: "approve" }, { value: "reject" }],
          links: [],
          askedAtMs: 21
        }
      ]
    })

    expect(spec.schemaVersion).toBe(DATAFLOW_GRAPH_SCHEMA_VERSION)
    const layout = computeDataflowGraphLayout(spec)
    expect(layout.allUnits.length).toBe(4) // trigger + 2 run steps + outcome

    const approveUnit = layout.allUnits.find((u) => u.unit.label === "Approve")!
    expect(approveUnit.unit.kind).toBe("gate")
    expect(approveUnit.unit.ring).toBe("warn")
    expect(approveUnit.inputs[0]?.pin.writable).toBe(true)

    // Trigger -> Analyze lit from run receipt; Approve -> Outcome stays inactive (not yet completed)
    const toAnalyze = layout.links.find((l) => l.link.to.unitId.includes("Analyze"))!
    expect(toAnalyze.status).toBe("evidence_backed")

    const toOutcome = layout.links.find((l) => l.link.to.unitId === "workflow:outcome")!
    expect(toOutcome.status).toBe("inactive")
  })

  it("projects project routines into Cron -> Routines -> Runs DataflowGraph with truthful receipts", () => {
    const spec = projectProjectRoutinesToDataflowGraph([
      {
        id: "r-1",
        name: "Nightly Eval",
        scheduleLabel: "Daily",
        cronExpression: "0 9 * * *",
        enabled: true,
        lastStatus: "completed"
      },
      {
        id: "r-2",
        name: "Triage",
        scheduleLabel: "Hourly",
        cronExpression: "0 * * * *",
        enabled: false,
        lastStatus: "idle"
      }
    ])

    const layout = computeDataflowGraphLayout(spec)
    expect(layout.allUnits).toHaveLength(4)

    const outDone = layout.links.find((l) => l.link.id === "link-out-r-1")!
    expect(outDone.status).toBe("evidence_backed")

    const outIdle = layout.links.find((l) => l.link.id === "link-out-r-2")!
    expect(outIdle.status).toBe("inactive")
    expect(outIdle.flowing).toBe(false)
  })
})
