// @vitest-environment happy-dom
import { describe, expect, it } from "@effect/vitest"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { Effect, Layer } from "effect"
import { TestClock } from "effect/testing"
import { computeProjectCapacitySummary } from "@openagentsinc/shared/pro-work-and-surfaces.ts"
import {
  isToolAllowedForMemberRole,
  parseToolPatternList,
  type ConnectorMountRecord
} from "@openagentsinc/shared/scoped-connectors.ts"
import {
  ScopedConnectorsSection,
  ScopedConnectorsSectionEvents
} from "@openagentsinc/ui/workbench"
import { ProjectScopeTrackerModal } from "../client/components/ProjectScopeTrackerModal.ts"
import {
  ProjectWorkGraphQuery,
  UpsertProjectWorkItemCommand,
  WorkGraphMutationAck
} from "../client/queries/ProPrimitivesQueries.ts"
import { parseStoredResourceFilter } from "../server/connectors/ScopedConnectorStore.ts"

describe("Role-scoped custom MCP tool allowlists & Scope & Capacity Tracker (#14493)", () => {
  it("enforces per-role tool allowlist patterns, negations, and admin/owner defaults, and round-trips filter JSON", () => {
    const patterns = parseToolPatternList("sales_*, lookup_account, !sales_delete_*\nread_metrics")
    expect(patterns).toEqual(["sales_*", "lookup_account", "!sales_delete_*", "read_metrics"])

    const allowlist = { member: patterns }

    // Sales/member role: allowed on matching positive patterns, denied on explicit negation or unmatched tools
    expect(isToolAllowedForMemberRole(allowlist, "member", "sales_list_deals").allowed).toBe(true)
    expect(isToolAllowedForMemberRole(allowlist, "member", "lookup_account").allowed).toBe(true)
    expect(isToolAllowedForMemberRole(allowlist, "member", "read_metrics").allowed).toBe(true)
    expect(isToolAllowedForMemberRole(allowlist, "member", "sales_delete_deal").allowed).toBe(false)
    expect(isToolAllowedForMemberRole(allowlist, "member", "db_query_raw").allowed).toBe(false)

    // Owners and admins keep full access unless explicitly restricted under their own role key
    expect(isToolAllowedForMemberRole(allowlist, "owner", "db_query_raw").allowed).toBe(true)
    expect(isToolAllowedForMemberRole(allowlist, "admin", "sales_delete_deal").allowed).toBe(true)

    // Explicit restriction on admin is honored when configured
    const strictAllowlist = { ...allowlist, admin: ["!db_drop_*"] }
    expect(isToolAllowedForMemberRole(strictAllowlist, "admin", "db_drop_table").allowed).toBe(false)
    expect(isToolAllowedForMemberRole(strictAllowlist, "admin", "sales_delete_deal").allowed).toBe(true)

    // Round-trip through ScopedConnectorStore.parseStoredResourceFilter
    const rawJson = JSON.stringify({
      kind: "generic",
      resourceId: "https://sales-mcp.internal",
      resourceName: "Sales CRM MCP",
      roleToolAllowlist: allowlist
    })
    const parsed = parseStoredResourceFilter(rawJson)
    expect(parsed.kind).toBe("generic")
    if (parsed.kind === "generic") {
      expect(parsed.roleToolAllowlist).toEqual(allowlist)
    }
  })

  it.effect("edits custom_mcp member tool allowlists via ScopedConnectorsSection", () =>
    Effect.gen(function*() {
      const customMount: ConnectorMountRecord = {
        mountId: "mnt_sales_mcp",
        targetScope: "team",
        targetId: "team_sales",
        connectionId: "conn_sales_mcp",
        provider: "custom_mcp",
        alias: "sales-crm",
        displayName: "Sales CRM MCP",
        visibility: "team",
        accessMode: "read_write",
        enabled: true,
        liveToolsMounted: true,
        resourceFilter: {
          kind: "generic",
          resourceId: "https://sales-mcp.internal",
          resourceName: "Sales CRM MCP",
          roleToolAllowlist: {
            member: ["sales_*", "lookup_account"]
          }
        },
        createdByAccountId: "acct_owner",
        createdMs: 1_700_000_000_000,
        updatedMs: 1_700_000_000_000
      }

      const play = yield* HtmlPlay.make(ScopedConnectorsSection, {
        scope: "team",
        scopeId: "team_sales",
        scopeLabel: "Sales",
        connections: [],
        mounts: [customMount],
        inheritedTeamMounts: [],
        browsedItems: [],
        browsingConnectionId: null,
        loading: false,
        browsing: false,
        busyId: null,
        error: null,
        notice: null
      })

      yield* play.expect(Locator.text("Sales CRM MCP")).toExist()
      yield* play.expect(Locator.text("Member tools: sales_*, lookup_account")).toExist()

      yield* play.click(Locator.testId("scoped-mount-more-mnt_sales_mcp"))
      yield* TestClock.adjust("10 millis")
      yield* play.click(Locator.testId("scoped-mount-policy-btn-mnt_sales_mcp"))
      yield* TestClock.adjust("10 millis")
      yield* play.expect(Locator.testId("scoped-mount-allowlist-editor")).toExist()
      yield* play.type(
        Locator.testId("scoped-mount-allowlist-input"),
        "sales_*, read_*, !sales_delete_*"
      )
      yield* play.click(Locator.testId("scoped-mount-allowlist-save-btn"))
      yield* TestClock.adjust("10 millis")

      expect(play.root.emitted).toContainEqual(
        ScopedConnectorsSectionEvents.RequestedUpdateMountAllowlist({
          mountId: "mnt_sales_mcp",
          memberPatterns: ["sales_*", "read_*", "!sales_delete_*"]
        })
      )
    }).pipe(Effect.provide(TestHost.layer()))
  )

  it.effect("renders opt-in ProjectScopeTrackerModal with ProjectWorkGraphPanel and dispatches triage mutations", () => {
    const upserted: Array<{ readonly workItemId?: string | undefined; readonly disposition?: string | undefined }> = []
    const items = [
      {
        workItemId: "wrk_pos",
        projectId: "proj_gibson",
        revision: 1,
        kind: "milestone" as const,
        title: "POS Integration",
        body: "",
        state: "in_progress" as const,
        disposition: "keep_full" as const,
        relations: [],
        resources: [],
        labels: [],
        timeboxEstimateDays: 8,
        createdByAccountId: "acct_lead",
        createdMs: 1_700_000_000_000,
        updatedMs: 1_700_000_000_000
      },
      {
        workItemId: "wrk_loyalty",
        projectId: "proj_gibson",
        revision: 2,
        kind: "work" as const,
        title: "Custom Loyalty App",
        body: "",
        state: "open" as const,
        disposition: "keep_full" as const,
        relations: [],
        resources: [],
        labels: [],
        timeboxEstimateDays: 10,
        createdByAccountId: "acct_lead",
        createdMs: 1_700_000_000_000,
        updatedMs: 1_700_000_000_000
      }
    ]
    const capacity = computeProjectCapacitySummary(items, {
      availableEngineerDays: 20,
      riskBufferPct: 20,
      targetLaunchMs: Date.parse("2026-06-15T00:00:00Z")
    })

    const testLayer = Layer.mergeAll(
      ProjectWorkGraphQuery.toLayer(() =>
        Effect.succeed({
          projectId: "proj_gibson",
          items,
          capacity
        })
      ),
      UpsertProjectWorkItemCommand.toLayer((args) => {
        upserted.push({
          workItemId: args.workItemId,
          disposition: args.disposition
        })
        return Effect.succeed(WorkGraphMutationAck.Ok({ message: "Saved work item." }))
      })
    )

    return Effect.gen(function*() {
      const play = yield* HtmlPlay.make(ProjectScopeTrackerModal, {
        projectId: "proj_gibson",
        projectName: "Gibson Opening",
        open: true
      })

      yield* TestClock.adjust("20 millis")
      yield* play.expect(Locator.testId("project-scope-tracker-dialog")).toExist()
      yield* play.expect(Locator.testId("scope-tracker-budget-bar")).toExist()
      yield* play.expect(Locator.testId("project-work-capacity-badge")).toExist()
      yield* play.expect(Locator.text("Custom Loyalty App")).toExist()

      // Open budget editor
      yield* play.click(Locator.testId("scope-tracker-edit-budget-btn"))
      yield* TestClock.adjust("10 millis")
      yield* play.expect(Locator.testId("scope-tracker-days-input")).toExist()
      yield* play.expect(Locator.testId("scope-tracker-save-budget-btn")).toExist()

      // Click Defer on Custom Loyalty App in ProjectWorkGraphPanel
      yield* play.click(Locator.testId("work-disp-btn-wrk_loyalty-defer"))
      yield* TestClock.adjust("20 millis")
      expect(upserted.length).toBeGreaterThanOrEqual(1)
      expect(upserted[0]).toEqual({
        workItemId: "wrk_loyalty",
        disposition: "defer"
      })
    }).pipe(Effect.provide(Layer.mergeAll(TestHost.layer(), testLayer)))
  })
})
