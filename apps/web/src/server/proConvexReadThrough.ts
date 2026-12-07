// Firm reason: 1 (Modular ConvexAdminClient read-through hydrators for OpenAgents Pro services, preserving layerMemory fallback and <= 1500-line ceilings, #14387).
import { Effect } from "effect"
import type { AttentionRoutingRule } from "@openagentsinc/shared/interactions.ts"
import type { ProResourceOwnerScope } from "@openagentsinc/shared/pro-context.ts"
import type {
  DisclosurePolicyRecord,
  DisclosureScopeKind,
  ObserverGrantRule
} from "@openagentsinc/shared/pro-governance.ts"
import type {
  LibraryRevisionRecord,
  WorkItemRecord
} from "@openagentsinc/shared/pro-work-and-surfaces.ts"
import type { ConvexAdminClientApi } from "./ConvexAdminClient.ts"
import type { StoredMemoryStoreDoc } from "./proContextIngestion.ts"

export const hydrateAttentionRulesFromConvex = (
  convexClient: ConvexAdminClientApi | null | undefined,
  accountId: string
): Effect.Effect<ReadonlyArray<AttentionRoutingRule>> => {
  if (!convexClient) return Effect.succeed([])
  return convexClient
    .query<ReadonlyArray<Record<string, unknown>>>(
      "projectPrimitives:listAttentionRoutingRulesInternal",
      { accountId, limit: 150 }
    )
    .pipe(
      Effect.map((rows) =>
        rows.map((r): AttentionRoutingRule => ({
          ruleId: String(r["ruleId"] ?? ""),
          accountId: String(r["accountId"] ?? accountId),
          senderPattern: String(r["senderPattern"] ?? ""),
          ...(typeof r["subjectContains"] === "string"
            ? { subjectContains: r["subjectContains"] }
            : {}),
          targetProjectId: String(r["targetProjectId"] ?? ""),
          ...(typeof r["targetConversationId"] === "string"
            ? { targetConversationId: r["targetConversationId"] }
            : {}),
          autoInject: Boolean(r["autoInject"] ?? true),
          enabled: Boolean(r["enabled"] ?? true),
          hitCount: Number(r["hitCount"] ?? 0),
          createdMs: Number(r["createdMs"] ?? 0),
          updatedMs: Number(r["updatedMs"] ?? 0)
        }))
      ),
      Effect.catch(() => Effect.succeed([]))
    )
}

export const hydrateWorkItemsFromConvex = (
  convexClient: ConvexAdminClientApi | null | undefined,
  projectId: string
): Effect.Effect<ReadonlyArray<WorkItemRecord>> => {
  if (!convexClient) return Effect.succeed([])
  return convexClient
    .query<ReadonlyArray<Record<string, unknown>>>(
      "projectPrimitives:listWorkItemsByProjectInternal",
      { projectId, limit: 200 }
    )
    .pipe(
      Effect.map((rows) =>
        rows.map((r): WorkItemRecord => ({
          workItemId: String(r["workItemId"] ?? ""),
          projectId: String(r["projectId"] ?? projectId),
          ...(typeof r["teamId"] === "string" ? { teamId: r["teamId"] } : {}),
          revision: Number(r["revision"] ?? 1),
          kind: (r["kind"] as WorkItemRecord["kind"]) ?? "work",
          title: String(r["title"] ?? ""),
          body: String(r["body"] ?? ""),
          ...(typeof r["accountableAccountId"] === "string"
            ? { accountableAccountId: r["accountableAccountId"] }
            : {}),
          state: (r["state"] as WorkItemRecord["state"]) ?? "open",
          ...(typeof r["disposition"] === "string"
            ? { disposition: r["disposition"] as NonNullable<WorkItemRecord["disposition"]> }
            : {}),
          ...(typeof r["frame"] === "string" ? { frame: r["frame"] } : {}),
          ...(typeof r["acceptance"] === "string" ? { acceptance: r["acceptance"] } : {}),
          relations: Array.isArray(r["relations"])
            ? (r["relations"] as WorkItemRecord["relations"])
            : [],
          resources: Array.isArray(r["resources"])
            ? r["resources"].filter((x): x is string => typeof x === "string")
            : [],
          labels: Array.isArray(r["labels"])
            ? r["labels"].filter((x): x is string => typeof x === "string")
            : [],
          ...(typeof r["dueAtMs"] === "number" ? { dueAtMs: r["dueAtMs"] } : {}),
          ...(typeof r["timeboxEstimateDays"] === "number"
            ? { timeboxEstimateDays: r["timeboxEstimateDays"] }
            : {}),
          createdByAccountId: String(r["createdByAccountId"] ?? r["accountableAccountId"] ?? "acct_convex"),
          createdMs: Number(r["createdMs"] ?? 0),
          updatedMs: Number(r["updatedMs"] ?? 0)
        }))
      ),
      Effect.catch(() => Effect.succeed([]))
    )
}

export const hydrateLibraryRevisionsFromConvex = (
  convexClient: ConvexAdminClientApi | null | undefined,
  projectId: string,
  itemId: string
): Effect.Effect<ReadonlyArray<LibraryRevisionRecord>> => {
  if (!convexClient) return Effect.succeed([])
  return convexClient
    .query<ReadonlyArray<Record<string, unknown>>>(
      "projectPrimitives:listLibraryRevisionsInternal",
      { itemId, limit: 100 }
    )
    .pipe(
      Effect.map((rows) =>
        rows
          .filter((r) => String(r["projectId"] ?? projectId) === projectId)
          .map((r): LibraryRevisionRecord => ({
            revisionId: String(r["revisionId"] ?? ""),
            itemId: String(r["itemId"] ?? itemId),
            projectId: String(r["projectId"] ?? projectId),
            revision: Number(r["revision"] ?? 1),
            title: String(r["title"] ?? ""),
            mimeType: String(r["mimeType"] ?? "text/markdown"),
            content: String(r["content"] ?? ""),
            summary: String(r["summary"] ?? ""),
            sha256: String(r["sha256"] ?? ""),
            byteLength: Number(r["byteLength"] ?? 0),
            ...(typeof r["mcpAppMetaJson"] === "string"
              ? { mcpAppMetaJson: r["mcpAppMetaJson"] }
              : {}),
            ...(typeof r["bridgeActionSummary"] === "string"
              ? { bridgeActionSummary: r["bridgeActionSummary"] }
              : {}),
            ...(typeof r["sourceConversationId"] === "string"
              ? { sourceConversationId: r["sourceConversationId"] }
              : {}),
            actorAccountId: String(r["createdByAccountId"] ?? r["actorAccountId"] ?? ""),
            createdMs: Number(r["createdMs"] ?? 0)
          }))
      ),
      Effect.catch(() => Effect.succeed([]))
    )
}

export const hydrateMemoryStoresFromConvex = (
  convexClient: ConvexAdminClientApi | null | undefined,
  ownerScope: ProResourceOwnerScope,
  ownerId: string
): Effect.Effect<ReadonlyArray<StoredMemoryStoreDoc>> => {
  if (!convexClient) return Effect.succeed([])
  return convexClient
    .query<ReadonlyArray<Record<string, unknown>>>(
      "contextStores:listMemoryStoresByOwnerInternal",
      { ownerScope, ownerId, includeArchived: true }
    )
    .pipe(
      Effect.map((rows) =>
        rows.map((r): StoredMemoryStoreDoc => ({
          memoryStoreId: String(r["memoryStoreId"] ?? ""),
          ownerScope: (r["ownerScope"] as ProResourceOwnerScope) ?? ownerScope,
          ownerId: String(r["ownerId"] ?? ownerId),
          ...(typeof r["projectId"] === "string" ? { projectId: r["projectId"] } : {}),
          ...(typeof r["teamId"] === "string" ? { teamId: r["teamId"] } : {}),
          name: String(r["name"] ?? ""),
          description: String(r["description"] ?? ""),
          status: r["status"] === "archived" ? "archived" : "active",
          metadata:
            typeof r["metadata"] === "object" && r["metadata"] !== null
              ? (r["metadata"] as Record<string, string>)
              : {},
          createdMs: Number(r["createdMs"] ?? 0),
          updatedMs: Number(r["updatedMs"] ?? 0),
          ...(typeof r["archivedMs"] === "number" ? { archivedMs: r["archivedMs"] } : {})
        }))
      ),
      Effect.catch(() => Effect.succeed([]))
    )
}

export const hydrateDisclosurePolicyFromConvex = (
  convexClient: ConvexAdminClientApi | null | undefined,
  scope: ProResourceOwnerScope,
  scopeId: string
): Effect.Effect<DisclosurePolicyRecord | null> => {
  if (!convexClient) return Effect.succeed(null)
  return convexClient
    .query<Record<string, unknown> | null>("capabilitiesAndVaults:getDisclosurePolicyInternal", {
      scope,
      scopeId
    })
    .pipe(
      Effect.map((row): DisclosurePolicyRecord | null => {
        if (!row) return null
        let parsedRules: {
          readonly allowedScopes?: ReadonlyArray<DisclosureScopeKind>
          readonly redactedFields?: ReadonlyArray<string>
          readonly maxRows?: number
          readonly requireSignoffScopes?: ReadonlyArray<DisclosureScopeKind>
        } = {}
        let parsedGrants: ReadonlyArray<ObserverGrantRule> = []
        try {
          if (typeof row["rulesJson"] === "string") {
            parsedRules = JSON.parse(row["rulesJson"]) as typeof parsedRules
          }
        } catch {
          parsedRules = {}
        }
        try {
          if (typeof row["observerGrantsJson"] === "string") {
            parsedGrants = JSON.parse(row["observerGrantsJson"]) as ReadonlyArray<ObserverGrantRule>
          }
        } catch {
          parsedGrants = []
        }
        return {
          policyId: String(row["policyId"] ?? ""),
          scope,
          scopeId,
          issuerAccountId: String(row["issuerAccountId"] ?? ""),
          ...(Array.isArray(parsedRules.allowedScopes)
            ? { allowedScopes: [...parsedRules.allowedScopes] }
            : {}),
          redactedFields: Array.isArray(parsedRules.redactedFields)
            ? parsedRules.redactedFields.filter((x): x is string => typeof x === "string")
            : [],
          ...(typeof parsedRules.maxRows === "number" ? { maxRows: parsedRules.maxRows } : {}),
          ...(Array.isArray(parsedRules.requireSignoffScopes)
            ? { requireSignoffScopes: [...parsedRules.requireSignoffScopes] }
            : {}),
          observerGrants: Array.isArray(parsedGrants) ? [...parsedGrants] : [],
          requireSignoffForExternal: Boolean(row["requireSignoffForExternal"] ?? true),
          updatedMs: Number(row["updatedMs"] ?? 0)
        }
      }),
      Effect.catch(() => Effect.succeed(null))
    )
}

export const hydrateAgentsFromConvex = (
  convexClient: ConvexAdminClientApi | null | undefined,
  ownerScope: ProResourceOwnerScope,
  ownerId: string
): Effect.Effect<ReadonlyArray<Record<string, unknown>>> => {
  if (!convexClient) return Effect.succeed([])
  return convexClient
    .query<ReadonlyArray<Record<string, unknown>>>("managedAgents:listAgentsByOwnerInternal", {
      ownerScope,
      ownerId,
      includeArchived: true
    })
    .pipe(Effect.catch(() => Effect.succeed([])))
}

export const hydrateWorkspaceFilesFromConvex = (
  convexClient: ConvexAdminClientApi | null | undefined,
  ownerScope: ProResourceOwnerScope,
  ownerId: string
): Effect.Effect<ReadonlyArray<Record<string, unknown>>> => {
  if (!convexClient) return Effect.succeed([])
  return convexClient
    .query<ReadonlyArray<Record<string, unknown>>>("platformApi:listWorkspaceFilesInternal", {
      ownerScope,
      ownerId
    })
    .pipe(Effect.catch(() => Effect.succeed([])))
}
