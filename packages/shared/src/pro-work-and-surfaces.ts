// Firm reason: 1 (Shared Effect Schemas, capacity rollup math, /surface MCP App HTML synthesizer, and revisioned library bridge contracts for Wave 4).
import * as Schema from "effect/Schema"
import { MCP_APP_MIME_TYPE } from "./mcp-apps.ts"

export const WorkItemKindSchema = Schema.Literals([
  "work",
  "initiative",
  "project",
  "milestone",
  "cycle",
  "decision"
])
export type WorkItemKind = typeof WorkItemKindSchema.Type

export const WorkItemStateSchema = Schema.Literals([
  "open",
  "in_progress",
  "blocked",
  "resolved",
  "cancelled",
  "superseded",
  "archived"
])
export type WorkItemState = typeof WorkItemStateSchema.Type

export const WorkItemDispositionSchema = Schema.Literals([
  "keep_full",
  "keep_reduced",
  "defer",
  "cut",
  "accepted",
  "rejected"
])
export type WorkItemDisposition = typeof WorkItemDispositionSchema.Type

export const WorkRelationTypeSchema = Schema.Literals([
  "parent",
  "blocks",
  "related",
  "duplicate",
  "supersedes"
])
export type WorkRelationType = typeof WorkRelationTypeSchema.Type

export const WorkRelationSchema = Schema.Struct({
  type: WorkRelationTypeSchema,
  targetWorkItemId: Schema.String,
  evidenceRefs: Schema.optional(Schema.Array(Schema.String))
})
export type WorkRelation = typeof WorkRelationSchema.Type

export const WorkExternalSourceSchema = Schema.Struct({
  system: Schema.Literals(["github", "linear", "nostr_nip34", "spec_import"]),
  externalId: Schema.String,
  url: Schema.optional(Schema.String),
  revision: Schema.optional(Schema.String)
})
export type WorkExternalSource = typeof WorkExternalSourceSchema.Type

export const WorkItemRecordSchema = Schema.Struct({
  workItemId: Schema.String,
  projectId: Schema.String,
  teamId: Schema.optional(Schema.String),
  revision: Schema.Number,
  kind: WorkItemKindSchema,
  title: Schema.String,
  body: Schema.String,
  accountableAccountId: Schema.optional(Schema.String),
  state: WorkItemStateSchema,
  disposition: Schema.optional(WorkItemDispositionSchema),
  frame: Schema.optional(Schema.String),
  acceptance: Schema.optional(Schema.String),
  relations: Schema.Array(WorkRelationSchema),
  resources: Schema.Array(Schema.String),
  labels: Schema.Array(Schema.String),
  dueAtMs: Schema.optional(Schema.Number),
  timeboxEstimateDays: Schema.optional(Schema.Number),
  externalSource: Schema.optional(WorkExternalSourceSchema),
  createdByAccountId: Schema.String,
  createdMs: Schema.Number,
  updatedMs: Schema.Number
})
export type WorkItemRecord = typeof WorkItemRecordSchema.Type

export const ProjectCapacitySettingsSchema = Schema.Struct({
  targetLaunchMs: Schema.optional(Schema.Number),
  availableEngineerDays: Schema.Number,
  riskBufferPct: Schema.Number
})
export type ProjectCapacitySettings = typeof ProjectCapacitySettingsSchema.Type

export const ProjectCapacityRollupSchema = Schema.Struct({
  targetLaunchMs: Schema.NullOr(Schema.Number),
  availableEngineerDays: Schema.Number,
  riskBufferPct: Schema.Number,
  effectiveCapacityDays: Schema.Number,
  committedDays: Schema.Number,
  deferredDays: Schema.Number,
  cutDays: Schema.Number,
  unscopedDays: Schema.Number,
  remainingDays: Schema.Number,
  overCapacity: Schema.Boolean,
  countsByDisposition: Schema.Struct({
    keep_full: Schema.Number,
    keep_reduced: Schema.Number,
    defer: Schema.Number,
    cut: Schema.Number,
    accepted: Schema.Number,
    rejected: Schema.Number,
    untriaged: Schema.Number
  })
})
export type ProjectCapacityRollup = typeof ProjectCapacityRollupSchema.Type

export const ProjectWorkGraphResponseSchema = Schema.Struct({
  projectId: Schema.String,
  items: Schema.Array(WorkItemRecordSchema),
  capacity: ProjectCapacityRollupSchema
})
export type ProjectWorkGraphResponse = typeof ProjectWorkGraphResponseSchema.Type

export const UpsertWorkItemRequestSchema = Schema.Struct({
  workItemId: Schema.optional(Schema.String),
  expectedRevision: Schema.optional(Schema.Number),
  kind: Schema.optional(WorkItemKindSchema),
  title: Schema.String,
  body: Schema.optional(Schema.String),
  accountableAccountId: Schema.optional(Schema.String),
  state: Schema.optional(WorkItemStateSchema),
  disposition: Schema.optional(WorkItemDispositionSchema),
  frame: Schema.optional(Schema.String),
  acceptance: Schema.optional(Schema.String),
  relations: Schema.optional(Schema.Array(WorkRelationSchema)),
  resources: Schema.optional(Schema.Array(Schema.String)),
  labels: Schema.optional(Schema.Array(Schema.String)),
  dueAtMs: Schema.optional(Schema.Number),
  timeboxEstimateDays: Schema.optional(Schema.Number),
  externalSource: Schema.optional(WorkExternalSourceSchema),
  capacityPatch: Schema.optional(
    Schema.Struct({
      targetLaunchMs: Schema.optional(Schema.Number),
      availableEngineerDays: Schema.optional(Schema.Number),
      riskBufferPct: Schema.optional(Schema.Number)
    })
  )
})
export type UpsertWorkItemRequest = typeof UpsertWorkItemRequestSchema.Type

// ---- Revisioned Project Library (`artv_`) & `MCP Apps` Bridge ----

export const LibraryRevisionRecordSchema = Schema.Struct({
  revisionId: Schema.String,
  itemId: Schema.String,
  projectId: Schema.String,
  revision: Schema.Number,
  title: Schema.String,
  mimeType: Schema.String,
  content: Schema.String,
  summary: Schema.String,
  sha256: Schema.String,
  byteLength: Schema.Number,
  mcpAppMetaJson: Schema.optional(Schema.String),
  bridgeActionSummary: Schema.optional(Schema.String),
  sourceConversationId: Schema.optional(Schema.String),
  actorAccountId: Schema.String,
  createdMs: Schema.Number
})
export type LibraryRevisionRecord = typeof LibraryRevisionRecordSchema.Type

export const ReplaceLibraryDocumentRequestSchema = Schema.Struct({
  expectedRevision: Schema.optional(Schema.Number),
  title: Schema.String,
  mimeType: Schema.optional(Schema.String),
  content: Schema.String,
  summary: Schema.optional(Schema.String),
  kind: Schema.optional(Schema.Literals(["upload", "artifact"])),
  mcpAppMetaJson: Schema.optional(Schema.String),
  sourceConversationId: Schema.optional(Schema.String)
})
export type ReplaceLibraryDocumentRequest = typeof ReplaceLibraryDocumentRequestSchema.Type

export const LibraryBridgeInteractionPatchSchema = Schema.Struct({
  interactionId: Schema.String,
  choiceId: Schema.optional(Schema.String),
  freeformText: Schema.optional(Schema.String)
})

export const LibraryBridgeWorkPatchSchema = Schema.Struct({
  workItemId: Schema.String,
  disposition: Schema.optional(WorkItemDispositionSchema),
  state: Schema.optional(WorkItemStateSchema),
  timeboxEstimateDays: Schema.optional(Schema.Number)
})

export const LibraryBridgeActionRequestSchema = Schema.Struct({
  action: Schema.Literals(["resolve_interactions", "submit_turn", "patch_work_items"]),
  expectedRevision: Schema.optional(Schema.Number),
  summaryNote: Schema.optional(Schema.String),
  interactions: Schema.optional(Schema.Array(LibraryBridgeInteractionPatchSchema)),
  workPatches: Schema.optional(Schema.Array(LibraryBridgeWorkPatchSchema)),
  turnText: Schema.optional(Schema.String),
  targetConversationId: Schema.optional(Schema.String),
  nextContent: Schema.optional(Schema.String)
})
export type LibraryBridgeActionRequest = typeof LibraryBridgeActionRequestSchema.Type

export const LibraryBridgeActionResponseSchema = Schema.Struct({
  ok: Schema.Boolean,
  action: Schema.Literals(["resolve_interactions", "submit_turn", "patch_work_items"]),
  itemId: Schema.String,
  revision: LibraryRevisionRecordSchema,
  resolvedInteractionIds: Schema.Array(Schema.String),
  patchedWorkItemIds: Schema.Array(Schema.String),
  submittedConversationId: Schema.NullOr(Schema.String)
})
export type LibraryBridgeActionResponse = typeof LibraryBridgeActionResponseSchema.Type

// ---- Pure Capacity Rollup & `/surface` Synthesizer ----

export const computeProjectCapacitySummary = (
  items: ReadonlyArray<WorkItemRecord>,
  settings?: Partial<ProjectCapacitySettings> | undefined
): ProjectCapacityRollup => {
  const availableEngineerDays = Math.max(0, Number(settings?.availableEngineerDays ?? 60))
  const riskBufferPct = Math.max(0, Math.min(80, Number(settings?.riskBufferPct ?? 15)))
  const effectiveCapacityDays =
    Math.round(availableEngineerDays * (1 - riskBufferPct / 100) * 100) / 100

  let committedDays = 0
  let deferredDays = 0
  let cutDays = 0
  let unscopedDays = 0

  const counts = {
    keep_full: 0,
    keep_reduced: 0,
    defer: 0,
    cut: 0,
    accepted: 0,
    rejected: 0,
    untriaged: 0
  }

  for (const item of items) {
    if (item.state === "archived" || item.state === "cancelled" || item.state === "superseded") {
      continue
    }
    const est = Math.max(0, Number(item.timeboxEstimateDays ?? 0))
    const disp = item.disposition
    if (!disp) {
      counts.untriaged += 1
      unscopedDays += est
    } else {
      counts[disp] += 1
      if (disp === "keep_full" || disp === "keep_reduced" || disp === "accepted") {
        committedDays += est
      } else if (disp === "defer") {
        deferredDays += est
      } else if (disp === "cut" || disp === "rejected") {
        cutDays += est
      }
    }
  }

  const roundedCommitted = Math.round(committedDays * 100) / 100
  const remainingDays = Math.round((effectiveCapacityDays - roundedCommitted) * 100) / 100

  return {
    targetLaunchMs: settings?.targetLaunchMs ?? null,
    availableEngineerDays,
    riskBufferPct,
    effectiveCapacityDays,
    committedDays: roundedCommitted,
    deferredDays: Math.round(deferredDays * 100) / 100,
    cutDays: Math.round(cutDays * 100) / 100,
    unscopedDays: Math.round(unscopedDays * 100) / 100,
    remainingDays,
    overCapacity: remainingDays < 0,
    countsByDisposition: counts
  }
}

export interface ParsedSurfaceSlashCommand {
  readonly title: string
  readonly prompt: string
  readonly options: ReadonlyArray<string>
}

export const parseSurfaceSlashCommand = (rawText: string): ParsedSurfaceSlashCommand | null => {
  const trimmed = rawText.trim()
  const match = /^\/surface\s+([\s\S]+)$/i.exec(trimmed)
  if (!match?.[1]) return null
  const body = match[1].trim()
  if (!body) return null

  const sepIdx = body.indexOf("::")
  const title = (sepIdx !== -1 ? body.slice(0, sepIdx) : body.split("\n")[0] ?? body)
    .trim()
    .slice(0, 120)
  const prompt = (sepIdx !== -1 ? body.slice(sepIdx + 2) : body).trim()

  const pipeParts = prompt
    .split("|")
    .map((p) => p.trim())
    .filter((p) => p.length > 0 && p.length <= 100)

  const options =
    pipeParts.length >= 2
      ? pipeParts.slice(0, 6)
      : ["Keep Full Scope", "Keep Reduced Scope", "Defer Next Cycle", "Cut"]

  return {
    title: title || "Interactive Decision Surface",
    prompt: prompt || title,
    options
  }
}

const escapeHtml = (s: string): string =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")

export const renderInteractiveDecisionSurfaceHtml = (input: {
  readonly title: string
  readonly prompt: string
  readonly options: ReadonlyArray<string>
  readonly revision?: number | undefined
  readonly decisionNote?: string | undefined
}): { readonly mimeType: typeof MCP_APP_MIME_TYPE; readonly html: string } => {
  const rev = input.revision ?? 1
  const optionButtons = input.options
    .map(
      (opt, idx) =>
        `<button type="button" class="opt-btn" data-opt="${escapeHtml(opt)}"><span class="idx">${idx + 1}</span><span>${escapeHtml(opt)}</span></button>`
    )
    .join("\n        ")

  const decisionBanner = input.decisionNote
    ? `<div class="banner">Recorded (r${rev}): ${escapeHtml(input.decisionNote)}</div>`
    : ""

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(input.title)}</title>
  <style>
    :root { color-scheme: dark; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 20px;
      font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", sans-serif;
      background: #09090b;
      color: #fafafa;
    }
    .surface {
      max-width: 680px;
      margin: 0 auto;
      border: 1px solid #27272a;
      border-radius: 10px;
      background: #121215;
      padding: 20px;
    }
    .eyebrow {
      display: flex;
      justify-content: space-between;
      font-size: 11px;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: #a1a1aa;
      margin-bottom: 8px;
    }
    h1 { font-size: 17px; font-weight: 600; margin: 0 0 8px; color: #fafafa; }
    p { font-size: 13px; line-height: 1.55; color: #d4d4d8; margin: 0 0 16px; }
    .banner {
      padding: 10px 12px;
      border-radius: 8px;
      background: #18181b;
      border: 1px solid #3f3f46;
      font-size: 12px;
      color: #e4e4e7;
      margin-bottom: 14px;
    }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 8px; }
    .opt-btn {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 10px 12px;
      border-radius: 8px;
      border: 1px solid #27272a;
      background: #18181b;
      color: #f4f4f5;
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
      text-align: left;
    }
    .opt-btn:hover { border-color: #71717a; background: #27272a; }
    .idx {
      display: inline-flex;
      width: 18px;
      height: 18px;
      align-items: center;
      justify-content: center;
      border-radius: 4px;
      background: #27272a;
      font-size: 11px;
      color: #a1a1aa;
    }
    .status { margin-top: 12px; font-size: 11px; color: #a1a1aa; min-height: 16px; }
  </style>
</head>
<body>
  <div class="surface">
    <div class="eyebrow">
      <span>OpenAgents Live Decision Surface</span>
      <span>r${rev}</span>
    </div>
    <h1>${escapeHtml(input.title)}</h1>
    <p>${escapeHtml(input.prompt)}</p>
    ${decisionBanner}
    <div class="grid">
      ${optionButtons}
    </div>
    <div class="status" id="status">Select an option to send a structured decision back to the host session.</div>
  </div>
  <script>
    window.parent.postMessage({ jsonrpc: "2.0", id: "init_1", method: "ui/initialize", params: {} }, "*");
    document.querySelectorAll(".opt-btn").forEach(function(btn) {
      btn.addEventListener("click", function() {
        var choice = btn.getAttribute("data-opt") || "";
        document.getElementById("status").textContent = "Sent decision to session: " + choice;
        window.parent.postMessage({
          jsonrpc: "2.0",
          id: "act_" + Date.now(),
          method: "ui/message",
          params: { text: "[Surface Decision: ${escapeHtml(input.title)}] Selected: " + choice }
        }, "*");
      });
    });
  </script>
</body>
</html>`

  return { mimeType: MCP_APP_MIME_TYPE, html }
}
