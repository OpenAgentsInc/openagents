import type { ActionScopeKind } from "@openagentsinc/shared/action-catalog.ts"
import type {
  BrowserBatchStepSpec,
  BrowserBatchStepVerb,
  BrowserLandmarkExpectation
} from "@openagentsinc/shared/workspace-browser.ts"
import { ActionInvokeError } from "./ActionInvokeService.ts"
import type { BrowserSessionVaultError } from "./BrowserSessionVault.ts"

export interface StoredBrowserProfileLeaseDoc {
  readonly leaseId: string
  readonly sessionId: string
  readonly scope: ActionScopeKind
  readonly scopeId: string
  readonly holderId: string
  expiresAtMs: number
  readonly createdAtMs: number
  updatedAtMs: number
}

export interface StoredBrowserSnapshotElement {
  readonly ref: string
  readonly role: string
  readonly label: string
  readonly text?: string | undefined
}

export interface StoredBrowserDomFixtureDoc {
  readonly sessionId: string
  readonly currentOrigin: string
  readonly elements: ReadonlyArray<StoredBrowserSnapshotElement>
  readonly updatedAtMs: number
}

export interface StoredBrowserRecipeDoc {
  readonly recipeSlug: string
  readonly scope: ActionScopeKind
  readonly scopeId: string
  readonly ownerAccountId: string
  readonly sessionId: string | null
  readonly origin: string
  readonly steps: ReadonlyArray<BrowserBatchStepSpec>
  readonly expectedLandmarks: ReadonlyArray<BrowserLandmarkExpectation>
  readonly minExtractedRows: number
  readonly emitDriftEvent: boolean
  readonly createdAtMs: number
  updatedAtMs: number
}

export interface StoredPendingBrowserApproval {
  readonly approvalId: string
  readonly scope: ActionScopeKind
  readonly scopeId: string
  readonly accountId: string
  readonly sessionId: string
  readonly holderId: string
  readonly pausedAtIndex: number
  readonly remainingSteps: ReadonlyArray<BrowserBatchStepSpec>
  readonly approvalCard: Record<string, unknown>
  readonly createdAtMs: number
}

export const VALID_STEP_OPS = new Set<string>([
  "navigate",
  "snapshot",
  "click",
  "fill",
  "select",
  "extract_text",
  "wait_for"
])

export const RECIPE_SLUG_RE = /^[a-z0-9][a-z0-9-]{1,62}$/

export const objSchema = (required: ReadonlyArray<string> = []): Record<string, unknown> => ({
  type: "object",
  additionalProperties: true,
  ...(required.length > 0 ? { required } : {})
})

export const mapVaultError = (err: BrowserSessionVaultError): ActionInvokeError =>
  new ActionInvokeError({
    status: err.status >= 400 && err.status < 600 ? err.status : 500,
    code: err.code,
    message: err.message
  })

export const parseStepSpec = (raw: unknown, idx: number): BrowserBatchStepSpec | ActionInvokeError => {
  if (typeof raw !== "object" || raw === null) {
    return new ActionInvokeError({
      status: 400,
      code: "invalid_input",
      message: `Step ${idx} must be a JSON object.`
    })
  }
  const r = raw as Record<string, unknown>
  const op = typeof r["op"] === "string" ? r["op"].trim().toLowerCase() : ""
  if (!VALID_STEP_OPS.has(op)) {
    return new ActionInvokeError({
      status: 400,
      code: "invalid_input",
      message: `Step ${idx} has unsupported op '${op}'; expected navigate|snapshot|click|fill|select|extract_text|wait_for.`
    })
  }
  return {
    op: op as BrowserBatchStepVerb,
    ...(typeof r["url"] === "string" ? { url: r["url"].trim() } : {}),
    ...(typeof r["ref"] === "string" ? { ref: r["ref"].trim() } : {}),
    ...(typeof r["selector"] === "string" ? { selector: r["selector"].trim() } : {}),
    ...(typeof r["label"] === "string" ? { label: r["label"].trim() } : {}),
    ...(typeof r["field_type"] === "string" ? { field_type: r["field_type"].trim() } : {}),
    ...(typeof r["value"] === "string" ? { value: r["value"] } : {}),
    ...(typeof r["approval_token"] === "string"
      ? { approval_token: r["approval_token"].trim() }
      : {})
  }
}
