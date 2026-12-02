import { Schema } from "effect"
import { ImageAttachment } from "./wire.ts"

/**
 * Effect `Schema` definitions for Live App Previews, Element Picker ContextChips,
 * and Inline `html_render` Visual Replies (for `@effect/ui` components & MCP tools).
 */

export const PreviewViewportModeSchema = Schema.Literals([
  "fill",
  "desktop",
  "tablet",
  "mobile",
  "custom"
])
export type PreviewViewportModeSchema = typeof PreviewViewportModeSchema.Type

export const PreviewViewportSchema = Schema.Struct({
  mode: PreviewViewportModeSchema,
  width: Schema.Number,
  height: Schema.Number,
  rotated: Schema.Boolean
})

export const PreviewTargetPlaneSchema = Schema.Literals([
  "cloud_sandbox",
  "desktop_host",
  "local"
])

export const DiscoveredPreviewServerSchema = Schema.Struct({
  port: Schema.Number,
  host: Schema.String,
  url: Schema.String,
  pid: Schema.NullOr(Schema.Number),
  processName: Schema.NullOr(Schema.String),
  title: Schema.optional(Schema.String),
  protocol: Schema.Literals(["http", "https"]),
  source: PreviewTargetPlaneSchema
})

export const PreviewAgentCursorSchema = Schema.Struct({
  x: Schema.Number,
  y: Schema.Number,
  phase: Schema.Literals(["move", "click", "type"]),
  label: Schema.optional(Schema.String),
  sequence: Schema.Number,
  updatedAtMs: Schema.Number
})

export const PreviewConsoleEntrySchema = Schema.Struct({
  id: Schema.String,
  level: Schema.Literals(["log", "info", "warning", "error"]),
  text: Schema.String,
  timestampMs: Schema.Number,
  url: Schema.optional(Schema.String)
})

export const PreviewNetworkEntrySchema = Schema.Struct({
  id: Schema.String,
  method: Schema.String,
  url: Schema.String,
  status: Schema.NullOr(Schema.Number),
  resourceType: Schema.optional(Schema.String),
  durationMs: Schema.optional(Schema.Number),
  failed: Schema.optional(Schema.Boolean),
  timestampMs: Schema.Number
})

export const ElementRectSchema = Schema.Struct({
  x: Schema.Number,
  y: Schema.Number,
  width: Schema.Number,
  height: Schema.Number
})

export const PickedElementInfoSchema = Schema.Struct({
  selector: Schema.String,
  tagName: Schema.String,
  id: Schema.optional(Schema.String),
  classes: Schema.Array(Schema.String),
  textPreview: Schema.String,
  role: Schema.optional(Schema.String),
  ariaLabel: Schema.optional(Schema.String),
  rect: ElementRectSchema,
  outerHtmlSnippet: Schema.optional(Schema.String),
  url: Schema.String
})

export const PreviewContextChipSchema = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(["element", "region", "annotation"]),
  label: Schema.String,
  url: Schema.String,
  selector: Schema.optional(Schema.String),
  tagName: Schema.optional(Schema.String),
  textPreview: Schema.optional(Schema.String),
  note: Schema.optional(Schema.String),
  rect: Schema.optional(ElementRectSchema),
  imageAttachment: Schema.optional(ImageAttachment)
})
export type PreviewContextChipSchema = typeof PreviewContextChipSchema.Type

export const PreviewFrameSnapshotSchema = Schema.Struct({
  dataBase64: Schema.String,
  mimeType: Schema.Literals(["image/jpeg", "image/png"]),
  width: Schema.Number,
  height: Schema.Number,
  seq: Schema.Number,
  timestampMs: Schema.Number
})

export const PreviewSessionSnapshotSchema = Schema.Struct({
  id: Schema.String,
  sessionId: Schema.String,
  url: Schema.String,
  title: Schema.String,
  status: Schema.Literals(["idle", "loading", "ready", "error", "closed"]),
  error: Schema.optional(Schema.String),
  canGoBack: Schema.Boolean,
  canGoForward: Schema.Boolean,
  viewport: PreviewViewportSchema,
  controlOwner: Schema.Literals(["agent", "human"]),
  controllerId: Schema.NullOr(Schema.String),
  controlGeneration: Schema.Number,
  agentCursor: Schema.NullOr(PreviewAgentCursorSchema),
  backend: Schema.Literals(["cdp", "tunnel", "http_snapshot"]),
  frame: Schema.NullOr(PreviewFrameSnapshotSchema),
  consoleLogs: Schema.Array(PreviewConsoleEntrySchema),
  networkLogs: Schema.Array(PreviewNetworkEntrySchema),
  updatedAtMs: Schema.Number
})

export const HtmlRenderArtifactSchema = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  html: Schema.String,
  height: Schema.Number,
  width: Schema.optional(Schema.Number),
  verified: Schema.Boolean,
  verifiedBy: Schema.Literals(["chromium", "static"]),
  consoleErrors: Schema.Array(Schema.String),
  inlinedAssets: Schema.Number,
  csp: Schema.String,
  createdAtMs: Schema.Number
})
export type HtmlRenderArtifactSchema = typeof HtmlRenderArtifactSchema.Type
