// Firm reason: 1 (Unit tests for Wave 4 capacity dial math, /surface parser, and MCP App live decision surface generation).
import { describe, expect, it } from "vitest"
import {
  computeProjectCapacitySummary,
  parseSurfaceSlashCommand,
  renderInteractiveDecisionSurfaceHtml,
  type WorkItemRecord
} from "../src/pro-work-and-surfaces.ts"

describe("pro-work-and-surfaces (Wave 4)", () => {
  it("computes committed, deferred, cut, and risk-buffered engineer-day capacity accurately", () => {
    const items: ReadonlyArray<WorkItemRecord> = [
      {
        workItemId: "work_1",
        projectId: "prj_1",
        revision: 1,
        kind: "work",
        title: "Reservation flow",
        body: "",
        state: "in_progress",
        disposition: "keep_full",
        relations: [],
        resources: [],
        labels: [],
        timeboxEstimateDays: 20,
        createdByAccountId: "acct_1",
        createdMs: 1_000,
        updatedMs: 1_000
      },
      {
        workItemId: "work_2",
        projectId: "prj_1",
        revision: 1,
        kind: "work",
        title: "Messaging onboarding",
        body: "",
        state: "open",
        disposition: "keep_reduced",
        relations: [],
        resources: [],
        labels: [],
        timeboxEstimateDays: 18,
        createdByAccountId: "acct_1",
        createdMs: 1_000,
        updatedMs: 1_000
      },
      {
        workItemId: "work_3",
        projectId: "prj_1",
        revision: 1,
        kind: "work",
        title: "Phase 2 analytics",
        body: "",
        state: "open",
        disposition: "defer",
        relations: [],
        resources: [],
        labels: [],
        timeboxEstimateDays: 15,
        createdByAccountId: "acct_1",
        createdMs: 1_000,
        updatedMs: 1_000
      }
    ]

    const rollup = computeProjectCapacitySummary(items, {
      availableEngineerDays: 50,
      riskBufferPct: 20
    })
    // 50 * (1 - 0.20) = 40 effective days; committed = 20 + 18 = 38 days -> 2 days remaining
    expect(rollup.effectiveCapacityDays).toBe(40)
    expect(rollup.committedDays).toBe(38)
    expect(rollup.deferredDays).toBe(15)
    expect(rollup.remainingDays).toBe(2)
    expect(rollup.overCapacity).toBe(false)
  })

  it("parses /surface slash commands and renders text/html;profile=mcp-app canvases", () => {
    const parsed = parseSurfaceSlashCommand(
      "/surface Messaging Rollout :: Human Inbox Day 1 | Draft Sidecar | Full Autonomous"
    )
    expect(parsed).toEqual({
      title: "Messaging Rollout",
      prompt: "Human Inbox Day 1 | Draft Sidecar | Full Autonomous",
      options: ["Human Inbox Day 1", "Draft Sidecar", "Full Autonomous"]
    })

    const surface = renderInteractiveDecisionSurfaceHtml({
      title: parsed!.title,
      prompt: parsed!.prompt,
      options: parsed!.options,
      revision: 2,
      decisionNote: "Human Inbox Day 1"
    })
    expect(surface.mimeType).toBe("text/html;profile=mcp-app")
    expect(surface.html).toContain("r2")
    expect(surface.html).toContain("ui/initialize")
    expect(surface.html).toContain("tools/call")
    expect(surface.html).toContain("surface_bridge")
  })
})
