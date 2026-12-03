import { Command, Mount, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import {
  DEFAULT_PREVIEW_VIEWPORT,
  partitionDiscoveredServers,
  PREVIEW_VIEWPORT_PRESETS,
  resolvePreviewViewport,
  rotatePreviewViewport,
  validatePreviewTargetUrl,
  type PreviewActionRequest,
  type PreviewContextChip,
  type PreviewSessionSnapshot
} from "@openagentsinc/shared/preview.ts"
import {
  DiscoveredPreviewServerSchema,
  ElementRectSchema,
  PickedElementInfoSchema,
  PreviewContextChipSchema,
  PreviewSessionSnapshotSchema,
  PreviewViewportModeSchema
} from "@openagentsinc/shared/preview-schema.ts"
import type { ImageAttachment } from "@openagentsinc/shared/wire.ts"
import { Badge } from "./Badge.ts"
import { Button } from "./Button.ts"
import { EmptyMessage } from "./EmptyMessage.ts"
import { Icon, type IconName } from "./Icon.ts"
import { LoadingIndicator } from "./Indicator.ts"
import { Input } from "./Input.ts"
import { dispatchComposerPreviewChip } from "./ai/composer/eventBus.ts"

/**
 * Monochrome Live App Preview Pane & Floating Mini-Player built 100% with
 * `@effect/ui` primitives and OpenAgents semantic design tokens.
 *
 * Features:
 * - Running dev-server discovery bar (auto-discovered loopback ports)
 * - Browser chrome (Back / Forward / Reload / Address bar / Element Picker /
 *   Region & Stroke Annotate / Screenshot / Float Mini-Player)
 * - Viewport preset switcher (Fill / Desktop / Tablet / Mobile + Rotate + live W × H)
 * - Visible Agent Cursor overlay & explicit Take control / Release control handoff
 * - Element Picker + Region & Freehand Stroke Annotation emitting structured
 *   selector + annotated screenshot ContextChips directly into the Composer
 * - Collapsible Console & Network inspection drawer
 */

const PointSchema = Schema.Struct({
  x: Schema.Number,
  y: Schema.Number
})

const InteractionModeSchema = Schema.Literals(["browse", "pick", "region", "stroke"])
const DrawerTabSchema = Schema.Literals(["none", "console", "network"])

export const PreviewPaneProps = Schema.Struct({
  sessionId: Schema.String,
  floating: Schema.optional(Schema.Boolean),
  initialServers: Schema.optional(Schema.Array(DiscoveredPreviewServerSchema)),
  initialSession: Schema.optional(Schema.NullOr(PreviewSessionSnapshotSchema)),
  disableAutoFetch: Schema.optional(Schema.Boolean),
  testId: Schema.optional(Schema.String)
})
export type PreviewPaneProps = typeof PreviewPaneProps.Type

const PreviewPaneModel = Schema.Struct({
  servers: Schema.Array(DiscoveredPreviewServerSchema),
  loadingServers: Schema.Boolean,
  serversMenuOpen: Schema.Boolean,
  showSystemPorts: Schema.Boolean,
  activeSession: Schema.NullOr(PreviewSessionSnapshotSchema),
  addressInput: Schema.String,
  busyAction: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  interactionMode: InteractionModeSchema,
  pickedElement: Schema.NullOr(PickedElementInfoSchema),
  regionDraft: Schema.NullOr(ElementRectSchema),
  dragAnchor: Schema.NullOr(PointSchema),
  strokes: Schema.Array(Schema.Array(PointSchema)),
  drawingStroke: Schema.Boolean,
  annotationNote: Schema.String,
  drawerTab: DrawerTabSchema,
  lastAttachedSummary: Schema.NullOr(Schema.String)
})

const PreviewApiResult = UiSchema.TaggedEnum({
  ServersLoaded: { servers: Schema.Array(DiscoveredPreviewServerSchema) },
  SessionUpdated: {
    session: PreviewSessionSnapshotSchema,
    picked: Schema.optional(PickedElementInfoSchema)
  },
  SessionClosed: {},
  Failed: { message: Schema.String }
})

const PreviewPaneMessage = UiSchema.TaggedEnum({
  RequestedRefreshServers: {},
  ToggledServersMenu: {},
  ClosedServersMenu: {},
  ToggledShowSystemPorts: {},
  UpdatedAddress: { value: Schema.String },
  SubmittedAddress: {},
  ClickedServer: { url: Schema.String },
  ClickedBack: {},
  ClickedForward: {},
  ClickedReload: {},
  SelectedViewportMode: { mode: PreviewViewportModeSchema },
  ClickedRotateViewport: {},
  ToggledControl: {},
  ToggledPickMode: {},
  ToggledAnnotateMode: {},
  SelectedInteractionMode: { mode: InteractionModeSchema },
  ClickedCaptureScreenshot: {},
  ToggledFloatMiniPlayer: {},
  ClickedStageAt: { x: Schema.Number, y: Schema.Number },
  StartedStageDrag: { x: Schema.Number, y: Schema.Number },
  MovedStageDrag: { x: Schema.Number, y: Schema.Number },
  EndedStageDrag: { x: Schema.Number, y: Schema.Number },
  UpdatedAnnotationNote: { value: Schema.String },
  ClearedAnnotations: {},
  ClickedAttachContextChip: {},
  ToggledDrawerTab: { tab: Schema.Literals(["console", "network"]) },
  DismissedError: {},
  SettledApi: { result: PreviewApiResult },
  ReceivedStreamSnapshot: { session: PreviewSessionSnapshotSchema }
})

export const PreviewPaneEvents = UiSchema.TaggedEnum({
  AttachedContextChip: { chip: PreviewContextChipSchema },
  ToggledFloating: {
    floating: Schema.Boolean,
    session: Schema.NullOr(PreviewSessionSnapshotSchema)
  },
  UpdatedSession: { session: Schema.NullOr(PreviewSessionSnapshotSchema) }
})
export type PreviewPaneEvents = typeof PreviewPaneEvents.Type

const extractErrorMessage = (data: unknown, fallback: string): string => {
  if (typeof data === "object" && data !== null && !Array.isArray(data)) {
    const rec = data as Record<string, unknown>
    if (typeof rec["error"] === "string" && rec["error"].trim().length > 0) {
      return rec["error"]
    }
  }
  return fallback
}

const DiscoverServersCmd = Command.make(
  "preview/DiscoverServers",
  { args: { sessionId: Schema.String }, mode: "switch" },
  ({ sessionId }) =>
    Effect.promise(async () => {
      try {
        const res = await fetch(`/api/preview/servers?sessionId=${encodeURIComponent(sessionId)}`, {
          credentials: "same-origin"
        })
        const json = (await res.json().catch(() => ({}))) as Record<string, unknown>
        if (!res.ok) {
          return PreviewPaneMessage.SettledApi({
            result: PreviewApiResult.Failed({
              message: extractErrorMessage(json, `Server discovery failed (${res.status}).`)
            })
          })
        }
        const servers = Array.isArray(json["servers"])
          ? (json["servers"] as Array<typeof DiscoveredPreviewServerSchema.Type>)
          : []
        return PreviewPaneMessage.SettledApi({
          result: PreviewApiResult.ServersLoaded({ servers })
        })
      } catch (e) {
        return PreviewPaneMessage.SettledApi({
          result: PreviewApiResult.Failed({
            message: e instanceof Error ? e.message : "Failed to discover dev servers."
          })
        })
      }
    })
)

const OpenPreviewSessionCmd = Command.make(
  "preview/OpenSession",
  {
    args: {
      sessionId: Schema.String,
      url: Schema.String,
      viewportMode: PreviewViewportModeSchema,
      width: Schema.Number,
      height: Schema.Number,
      rotated: Schema.Boolean
    },
    mode: "switch"
  },
  ({ sessionId, url, viewportMode, width, height, rotated }) =>
    Effect.promise(async () => {
      try {
        const res = await fetch("/api/preview/sessions", {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            sessionId,
            url,
            viewport: { mode: viewportMode, width, height, rotated }
          })
        })
        const json = (await res.json().catch(() => ({}))) as Record<string, unknown>
        if (!res.ok || !json["session"]) {
          return PreviewPaneMessage.SettledApi({
            result: PreviewApiResult.Failed({
              message: extractErrorMessage(json, `Failed to open preview (${res.status}).`)
            })
          })
        }
        return PreviewPaneMessage.SettledApi({
          result: PreviewApiResult.SessionUpdated({
            session: json["session"] as PreviewSessionSnapshot
          })
        })
      } catch (e) {
        return PreviewPaneMessage.SettledApi({
          result: PreviewApiResult.Failed({
            message: e instanceof Error ? e.message : "Failed to open preview."
          })
        })
      }
    })
)

const DispatchPreviewActionCmd = Command.make(
  "preview/DispatchAction",
  {
    args: {
      sessionId: Schema.String,
      previewId: Schema.String,
      actionJson: Schema.String
    },
    mode: "queue"
  },
  ({ sessionId, previewId, actionJson }) =>
    Effect.promise(async () => {
      try {
        const action = JSON.parse(actionJson) as PreviewActionRequest
        const res = await fetch(`/api/preview/sessions/${encodeURIComponent(previewId)}/action`, {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ sessionId, action })
        })
        const json = (await res.json().catch(() => ({}))) as Record<string, unknown>
        if (!res.ok || !json["session"]) {
          return PreviewPaneMessage.SettledApi({
            result: PreviewApiResult.Failed({
              message: extractErrorMessage(json, `Preview action failed (${res.status}).`)
            })
          })
        }
        const picked =
          json["picked"] && typeof json["picked"] === "object"
            ? (json["picked"] as typeof PickedElementInfoSchema.Type)
            : undefined
        return PreviewPaneMessage.SettledApi({
          result: PreviewApiResult.SessionUpdated({
            session: json["session"] as PreviewSessionSnapshot,
            ...(picked !== undefined ? { picked } : {})
          })
        })
      } catch (e) {
        return PreviewPaneMessage.SettledApi({
          result: PreviewApiResult.Failed({
            message: e instanceof Error ? e.message : "Preview action failed."
          })
        })
      }
    })
)

const makePreviewStreamSubscription = (sessionId: string, previewId: string) =>
  Subscription.make(
    `preview/Stream:${sessionId}:${previewId}`,
    Stream.callback<typeof PreviewPaneMessage.Type>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          if (typeof EventSource === "undefined") return null
          const url = `/api/preview/sessions/${encodeURIComponent(previewId)}/stream?sessionId=${encodeURIComponent(sessionId)}`
          const es = new EventSource(url, { withCredentials: true })
          const onEvent = (ev: MessageEvent) => {
            try {
              const parsed = JSON.parse(String(ev.data)) as Record<string, unknown>
              const session =
                parsed["session"] && typeof parsed["session"] === "object"
                  ? (parsed["session"] as PreviewSessionSnapshot)
                  : (parsed as unknown as PreviewSessionSnapshot)
              if (session && typeof session.id === "string") {
                Queue.offerUnsafe(queue, PreviewPaneMessage.ReceivedStreamSnapshot({ session }))
              }
            } catch {
              // ignore malformed SSE frame
            }
          }
          es.addEventListener("snapshot", onEvent)
          es.addEventListener("frame", onEvent)
          return es
        }),
        (es) =>
          Effect.sync(() => {
            es?.close()
          })
      )
    )
  )

type StagePointerEvent =
  | { readonly _tag: "Click"; readonly x: number; readonly y: number }
  | { readonly _tag: "Down"; readonly x: number; readonly y: number }
  | { readonly _tag: "Move"; readonly x: number; readonly y: number }
  | { readonly _tag: "Up"; readonly x: number; readonly y: number }

const AttachStagePointerMount = Mount.makeStream(
  "preview/StagePointer",
  {
    args: {
      viewportWidth: Schema.Number,
      viewportHeight: Schema.Number,
      mode: InteractionModeSchema
    }
  },
  (node: HTMLElement, args) =>
    Stream.callback<StagePointerEvent>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          let pointerActive = false
          const toViewportCoords = (ev: PointerEvent | MouseEvent) => {
            const rect = node.getBoundingClientRect()
            const w = rect.width > 0 ? rect.width : args.viewportWidth
            const h = rect.height > 0 ? rect.height : args.viewportHeight
            const rx = Math.max(0, Math.min(1, (ev.clientX - rect.left) / w))
            const ry = Math.max(0, Math.min(1, (ev.clientY - rect.top) / h))
            return {
              x: Math.round(rx * args.viewportWidth),
              y: Math.round(ry * args.viewportHeight)
            }
          }

          const onPointerDown = (ev: PointerEvent) => {
            if (args.mode === "region" || args.mode === "stroke") {
              ev.preventDefault()
              pointerActive = true
              const pt = toViewportCoords(ev)
              Queue.offerUnsafe(queue, { _tag: "Down", x: pt.x, y: pt.y })
            }
          }

          const onPointerMove = (ev: PointerEvent) => {
            if (!pointerActive) return
            if (args.mode === "region" || args.mode === "stroke") {
              ev.preventDefault()
              const pt = toViewportCoords(ev)
              Queue.offerUnsafe(queue, { _tag: "Move", x: pt.x, y: pt.y })
            }
          }

          const onPointerUp = (ev: PointerEvent) => {
            if (!pointerActive) return
            pointerActive = false
            if (args.mode === "region" || args.mode === "stroke") {
              ev.preventDefault()
              const pt = toViewportCoords(ev)
              Queue.offerUnsafe(queue, { _tag: "Up", x: pt.x, y: pt.y })
            }
          }

          const onClick = (ev: MouseEvent) => {
            if (args.mode === "browse" || args.mode === "pick") {
              const pt = toViewportCoords(ev)
              Queue.offerUnsafe(queue, { _tag: "Click", x: pt.x, y: pt.y })
            }
          }

          node.addEventListener("pointerdown", onPointerDown)
          node.addEventListener("pointermove", onPointerMove)
          node.addEventListener("pointerup", onPointerUp)
          node.addEventListener("click", onClick)

          return () => {
            node.removeEventListener("pointerdown", onPointerDown)
            node.removeEventListener("pointermove", onPointerMove)
            node.removeEventListener("pointerup", onPointerUp)
            node.removeEventListener("click", onClick)
          }
        }),
        (cleanup) => Effect.sync(cleanup)
      )
    )
)

const buildAnnotatedAttachment = (
  session: PreviewSessionSnapshot | null,
  label: string,
  rect: { readonly x: number; readonly y: number; readonly width: number; readonly height: number } | null
): ImageAttachment | undefined => {
  const frame = session?.frame
  if (!frame || frame.dataBase64.length === 0) return undefined
  const id = `prev_att_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`
  const safeName = `${label.replace(/[^a-z0-9._-]+/gi, "-").slice(0, 48) || "preview"}.${frame.mimeType === "image/png" ? "png" : "jpg"}`
  return {
    id,
    name: safeName,
    mimeType: frame.mimeType,
    data: frame.dataBase64,
    width: rect ? Math.max(1, Math.round(rect.width)) : frame.width,
    height: rect ? Math.max(1, Math.round(rect.height)) : frame.height,
    sizeBytes: Math.floor((frame.dataBase64.length * 3) / 4)
  }
}

const buildContextChipFromState = (
  model: typeof PreviewPaneModel.Type
): PreviewContextChip | null => {
  const session = model.activeSession
  const url = session?.url || model.addressInput.trim() || "http://localhost"
  const note = model.annotationNote.trim()
  const chipId = `chip_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`

  if (model.pickedElement !== null) {
    const el = model.pickedElement
    const label = el.selector || `<${el.tagName}>`
    const attachment = buildAnnotatedAttachment(session, label, el.rect)
    return {
      id: chipId,
      kind: "element",
      label,
      url: el.url || url,
      selector: el.selector,
      tagName: el.tagName,
      ...(el.textPreview ? { textPreview: el.textPreview } : {}),
      ...(note.length > 0 ? { note } : {}),
      rect: el.rect,
      ...(attachment !== undefined ? { imageAttachment: attachment } : {})
    }
  }

  if (model.regionDraft !== null && model.regionDraft.width >= 4 && model.regionDraft.height >= 4) {
    const r = model.regionDraft
    const label = `Region ${Math.round(r.width)}×${Math.round(r.height)} @ (${Math.round(r.x)}, ${Math.round(r.y)})`
    const attachment = buildAnnotatedAttachment(session, "preview-region", r)
    return {
      id: chipId,
      kind: "region",
      label,
      url,
      ...(note.length > 0 ? { note } : {}),
      rect: r,
      ...(attachment !== undefined ? { imageAttachment: attachment } : {})
    }
  }

  if (model.strokes.length > 0 || note.length > 0 || session?.frame !== null) {
    const label =
      model.strokes.length > 0
        ? `Annotated preview (${model.strokes.length} stroke${model.strokes.length === 1 ? "" : "s"})`
        : "Preview screenshot"
    const attachment = buildAnnotatedAttachment(session, "preview-annotation", null)
    return {
      id: chipId,
      kind: "annotation",
      label,
      url,
      ...(note.length > 0 ? { note } : {}),
      ...(attachment !== undefined ? { imageAttachment: attachment } : {})
    }
  }

  return null
}

const viewportIcon = (mode: string): IconName => {
  switch (mode) {
    case "tablet":
      return "tablet"
    case "mobile":
      return "smartphone"
    default:
      return "monitor"
  }
}

export const PreviewPane = Html.component({
  name: "PreviewPane",
  props: PreviewPaneProps,
  model: PreviewPaneModel,
  message: PreviewPaneMessage,
  events: PreviewPaneEvents,
  restore: false
}).make({
  init: ($) => {
    const initialServers = $.props.initialServers ? [...$.props.initialServers] : []
    const initialSession = $.props.initialSession ?? null
    const autoDiscover = !$.props.disableAutoFetch && $.props.sessionId.trim().length > 0
    const initialPreferredUrl =
      partitionDiscoveredServers(initialServers).devServers[0]?.server.url ??
      initialServers[0]?.url ??
      ""
    const initialModel: typeof PreviewPaneModel.Type = {
      servers: initialServers,
      loadingServers: autoDiscover && initialServers.length === 0,
      serversMenuOpen: false,
      showSystemPorts: false,
      activeSession: initialSession,
      addressInput: initialSession?.url ?? initialPreferredUrl,
      busyAction: false,
      error: null,
      interactionMode: "browse",
      pickedElement: null,
      regionDraft: null,
      dragAnchor: null,
      strokes: [],
      drawingStroke: false,
      annotationNote: "",
      drawerTab: "none",
      lastAttachedSummary: null
    }
    return autoDiscover
      ? $.set(initialModel).run(DiscoverServersCmd.make({ sessionId: $.props.sessionId }))
      : initialModel
  },

  subscriptions: ({ props, model }) =>
    !props.disableAutoFetch &&
    props.sessionId.trim().length > 0 &&
    model.activeSession !== null &&
    model.activeSession.status !== "closed"
      ? [makePreviewStreamSubscription(props.sessionId, model.activeSession.id)]
      : [],

  update: {
    RequestedRefreshServers: ($) =>
      $.props.disableAutoFetch || $.props.sessionId.trim().length === 0
        ? $.model
        : $.evolve({ loadingServers: true, error: null }).run(
          DiscoverServersCmd.make({ sessionId: $.props.sessionId })
        ),

    ToggledServersMenu: ($) => $.evolve({ serversMenuOpen: !$.model.serversMenuOpen }),

    ClosedServersMenu: ($) => $.evolve({ serversMenuOpen: false }),

    ToggledShowSystemPorts: ($) => $.evolve({ showSystemPorts: !$.model.showSystemPorts }),

    UpdatedAddress: ($, { value }) => $.evolve({ addressInput: value, error: null }),

    SubmittedAddress: ($) => {
      const raw = $.model.addressInput.trim()
      if (raw.length === 0) return $.model
      const validation = validatePreviewTargetUrl(raw)
      if (!validation.ok) {
        return $.evolve({ error: validation.error })
      }
      if ($.props.disableAutoFetch) {
        const current = $.model.activeSession
        const vp = current?.viewport ?? DEFAULT_PREVIEW_VIEWPORT
        const nextSession: PreviewSessionSnapshot = current
          ? {
            ...current,
            url: validation.url,
            status: "ready",
            updatedAtMs: Date.now()
          }
          : {
            id: `prev_local_${Date.now().toString(36)}`,
            sessionId: $.props.sessionId || "local",
            url: validation.url,
            title: validation.url,
            status: "ready",
            canGoBack: false,
            canGoForward: false,
            viewport: vp,
            controlOwner: "human",
            controllerId: "ui",
            controlGeneration: 1,
            agentCursor: null,
            backend: "cdp",
            frame: null,
            consoleLogs: [],
            networkLogs: [],
            updatedAtMs: Date.now()
          }
        return $.evolve({
          activeSession: nextSession,
          addressInput: validation.url,
          error: null
        }).emit(PreviewPaneEvents.UpdatedSession({ session: nextSession }))
      }
      const existing = $.model.activeSession
      if (existing) {
        return $.evolve({ busyAction: true, error: null }).run(
          DispatchPreviewActionCmd.make({
            sessionId: $.props.sessionId,
            previewId: existing.id,
            actionJson: JSON.stringify({
              type: "navigate",
              url: validation.url,
              actor: "human"
            } satisfies PreviewActionRequest)
          })
        )
      }
      const vp = DEFAULT_PREVIEW_VIEWPORT
      return $.evolve({ busyAction: true, error: null }).run(
        OpenPreviewSessionCmd.make({
          sessionId: $.props.sessionId,
          url: validation.url,
          viewportMode: vp.mode,
          width: vp.width,
          height: vp.height,
          rotated: vp.rotated
        })
      )
    },

    ClickedServer: ($, { url }) => {
      const validation = validatePreviewTargetUrl(url)
      if (!validation.ok) {
        return $.evolve({ error: validation.error })
      }
      if ($.props.disableAutoFetch) {
        const current = $.model.activeSession
        const nextSession: PreviewSessionSnapshot = current
          ? { ...current, url: validation.url, status: "ready", updatedAtMs: Date.now() }
          : {
            id: `prev_local_${Date.now().toString(36)}`,
            sessionId: $.props.sessionId || "local",
            url: validation.url,
            title: validation.url,
            status: "ready",
            canGoBack: false,
            canGoForward: false,
            viewport: DEFAULT_PREVIEW_VIEWPORT,
            controlOwner: "human",
            controllerId: "ui",
            controlGeneration: 1,
            agentCursor: null,
            backend: "cdp",
            frame: null,
            consoleLogs: [],
            networkLogs: [],
            updatedAtMs: Date.now()
          }
        return $.evolve({
          serversMenuOpen: false,
          addressInput: validation.url,
          activeSession: nextSession,
          error: null
        }).emit(PreviewPaneEvents.UpdatedSession({ session: nextSession }))
      }
      const vp = $.model.activeSession?.viewport ?? DEFAULT_PREVIEW_VIEWPORT
      if ($.model.activeSession) {
        return $.evolve({
          serversMenuOpen: false,
          addressInput: validation.url,
          busyAction: true,
          error: null
        }).run(
          DispatchPreviewActionCmd.make({
            sessionId: $.props.sessionId,
            previewId: $.model.activeSession.id,
            actionJson: JSON.stringify({
              type: "navigate",
              url: validation.url,
              actor: "human"
            } satisfies PreviewActionRequest)
          })
        )
      }
      return $.evolve({
        serversMenuOpen: false,
        addressInput: validation.url,
        busyAction: true,
        error: null
      }).run(
        OpenPreviewSessionCmd.make({
          sessionId: $.props.sessionId,
          url: validation.url,
          viewportMode: vp.mode,
          width: vp.width,
          height: vp.height,
          rotated: vp.rotated
        })
      )
    },

    ClickedBack: ($) => {
      if (!$.model.activeSession || $.props.disableAutoFetch) return $.model
      return $.evolve({ busyAction: true, error: null }).run(
        DispatchPreviewActionCmd.make({
          sessionId: $.props.sessionId,
          previewId: $.model.activeSession.id,
          actionJson: JSON.stringify({ type: "back", actor: "human" } satisfies PreviewActionRequest)
        })
      )
    },

    ClickedForward: ($) => {
      if (!$.model.activeSession || $.props.disableAutoFetch) return $.model
      return $.evolve({ busyAction: true, error: null }).run(
        DispatchPreviewActionCmd.make({
          sessionId: $.props.sessionId,
          previewId: $.model.activeSession.id,
          actionJson: JSON.stringify({ type: "forward", actor: "human" } satisfies PreviewActionRequest)
        })
      )
    },

    ClickedReload: ($) => {
      if (!$.model.activeSession || $.props.disableAutoFetch) return $.model
      return $.evolve({ busyAction: true, error: null }).run(
        DispatchPreviewActionCmd.make({
          sessionId: $.props.sessionId,
          previewId: $.model.activeSession.id,
          actionJson: JSON.stringify({ type: "reload", actor: "human" } satisfies PreviewActionRequest)
        })
      )
    },

    SelectedViewportMode: ($, { mode }) => {
      const nextViewport = resolvePreviewViewport({ mode })
      const session = $.model.activeSession
      if (!session) return $.model
      const updated: PreviewSessionSnapshot = {
        ...session,
        viewport: nextViewport,
        updatedAtMs: Date.now()
      }
      if ($.props.disableAutoFetch) {
        return $.evolve({ activeSession: updated }).emit(
          PreviewPaneEvents.UpdatedSession({ session: updated })
        )
      }
      return $.evolve({ activeSession: updated, busyAction: true, error: null })
        .emit(PreviewPaneEvents.UpdatedSession({ session: updated }))
        .run(
          DispatchPreviewActionCmd.make({
            sessionId: $.props.sessionId,
            previewId: session.id,
            actionJson: JSON.stringify({
              type: "viewport",
              mode: nextViewport.mode,
              width: nextViewport.width,
              height: nextViewport.height,
              rotated: nextViewport.rotated,
              actor: "human"
            } satisfies PreviewActionRequest)
          })
        )
    },

    ClickedRotateViewport: ($) => {
      const session = $.model.activeSession
      if (!session) return $.model
      const rotatedViewport = rotatePreviewViewport(session.viewport)
      const updated: PreviewSessionSnapshot = {
        ...session,
        viewport: rotatedViewport,
        updatedAtMs: Date.now()
      }
      if ($.props.disableAutoFetch) {
        return $.evolve({ activeSession: updated }).emit(
          PreviewPaneEvents.UpdatedSession({ session: updated })
        )
      }
      return $.evolve({ activeSession: updated, busyAction: true, error: null })
        .emit(PreviewPaneEvents.UpdatedSession({ session: updated }))
        .run(
          DispatchPreviewActionCmd.make({
            sessionId: $.props.sessionId,
            previewId: session.id,
            actionJson: JSON.stringify({
              type: "rotate",
              actor: "human"
            } satisfies PreviewActionRequest)
          })
        )
    },

    ToggledControl: ($) => {
      const session = $.model.activeSession
      if (!session) return $.model
      const nextOwner = session.controlOwner === "human" ? ("agent" as const) : ("human" as const)
      const updated: PreviewSessionSnapshot = {
        ...session,
        controlOwner: nextOwner,
        controllerId: nextOwner === "human" ? "ui" : null,
        controlGeneration: session.controlGeneration + 1,
        updatedAtMs: Date.now()
      }
      if ($.props.disableAutoFetch) {
        return $.evolve({ activeSession: updated }).emit(
          PreviewPaneEvents.UpdatedSession({ session: updated })
        )
      }
      return $.evolve({ activeSession: updated, busyAction: true, error: null })
        .emit(PreviewPaneEvents.UpdatedSession({ session: updated }))
        .run(
          DispatchPreviewActionCmd.make({
            sessionId: $.props.sessionId,
            previewId: session.id,
            actionJson: JSON.stringify(
              nextOwner === "human"
                ? ({ type: "take_control", controllerId: "ui" } satisfies PreviewActionRequest)
                : ({ type: "release_control", controllerId: "ui" } satisfies PreviewActionRequest)
            )
          })
        )
    },

    ToggledPickMode: ($) =>
      $.evolve({
        interactionMode: $.model.interactionMode === "pick" ? "browse" : "pick",
        lastAttachedSummary: null
      }),

    ToggledAnnotateMode: ($) =>
      $.evolve({
        interactionMode:
          $.model.interactionMode === "region" || $.model.interactionMode === "stroke"
            ? "browse"
            : "region",
        lastAttachedSummary: null
      }),

    SelectedInteractionMode: ($, { mode }) =>
      $.evolve({
        interactionMode: mode,
        dragAnchor: null,
        drawingStroke: false,
        lastAttachedSummary: null
      }),

    ClickedCaptureScreenshot: ($) => {
      const session = $.model.activeSession
      if (!session) return $.model
      if ($.props.disableAutoFetch) {
        const chip = buildContextChipFromState($.model)
        if (!chip) return $.model
        dispatchComposerPreviewChip(chip)
        return $.evolve({ lastAttachedSummary: `Attached ${chip.label}` }).emit(
          PreviewPaneEvents.AttachedContextChip({ chip })
        )
      }
      return $.evolve({ busyAction: true, error: null }).run(
        DispatchPreviewActionCmd.make({
          sessionId: $.props.sessionId,
          previewId: session.id,
          actionJson: JSON.stringify({ type: "screenshot" } satisfies PreviewActionRequest)
        })
      )
    },

    ToggledFloatMiniPlayer: ($) =>
      $.emit(
        PreviewPaneEvents.ToggledFloating({
          floating: !Boolean($.props.floating),
          session: $.model.activeSession
        })
      ),

    ClickedStageAt: ($, { x, y }) => {
      const session = $.model.activeSession
      if (!session) return $.model

      if ($.model.interactionMode === "pick") {
        if ($.props.disableAutoFetch) {
          const picked: typeof PickedElementInfoSchema.Type = {
            selector: `[data-preview-point="${x},${y}"]`,
            tagName: "button",
            classes: ["primary-action"],
            textPreview: `Picked element at (${x}, ${y})`,
            rect: {
              x: Math.max(0, x - 48),
              y: Math.max(0, y - 18),
              width: 96,
              height: 36
            },
            url: session.url
          }
          return $.evolve({ pickedElement: picked, lastAttachedSummary: null })
        }
        return $.evolve({ busyAction: true, error: null }).run(
          DispatchPreviewActionCmd.make({
            sessionId: $.props.sessionId,
            previewId: session.id,
            actionJson: JSON.stringify({ type: "pick", x, y } satisfies PreviewActionRequest)
          })
        )
      }

      if ($.model.interactionMode === "browse" && !$.props.disableAutoFetch) {
        return $.evolve({ busyAction: true, error: null }).run(
          DispatchPreviewActionCmd.make({
            sessionId: $.props.sessionId,
            previewId: session.id,
            actionJson: JSON.stringify({
              type: "click",
              x,
              y,
              actor: "human"
            } satisfies PreviewActionRequest)
          })
        )
      }

      return $.model
    },

    StartedStageDrag: ($, { x, y }) => {
      if ($.model.interactionMode === "region") {
        return $.evolve({
          dragAnchor: { x, y },
          regionDraft: { x, y, width: 1, height: 1 },
          pickedElement: null,
          lastAttachedSummary: null
        })
      }
      if ($.model.interactionMode === "stroke") {
        return $.evolve({
          drawingStroke: true,
          strokes: [...$.model.strokes, [{ x, y }]],
          lastAttachedSummary: null
        })
      }
      return $.model
    },

    MovedStageDrag: ($, { x, y }) => {
      if ($.model.interactionMode === "region" && $.model.dragAnchor !== null) {
        const ax = $.model.dragAnchor.x
        const ay = $.model.dragAnchor.y
        return $.evolve({
          regionDraft: {
            x: Math.min(ax, x),
            y: Math.min(ay, y),
            width: Math.abs(x - ax),
            height: Math.abs(y - ay)
          }
        })
      }
      if ($.model.interactionMode === "stroke" && $.model.drawingStroke && $.model.strokes.length > 0) {
        const nextStrokes = $.model.strokes.slice(0, -1)
        const current = $.model.strokes[$.model.strokes.length - 1]!
        return $.evolve({
          strokes: [...nextStrokes, [...current, { x, y }]]
        })
      }
      return $.model
    },

    EndedStageDrag: ($, { x, y }) => {
      if ($.model.interactionMode === "region" && $.model.dragAnchor !== null) {
        const ax = $.model.dragAnchor.x
        const ay = $.model.dragAnchor.y
        return $.evolve({
          dragAnchor: null,
          regionDraft: {
            x: Math.min(ax, x),
            y: Math.min(ay, y),
            width: Math.max(8, Math.abs(x - ax)),
            height: Math.max(8, Math.abs(y - ay))
          }
        })
      }
      if ($.model.interactionMode === "stroke" && $.model.drawingStroke) {
        return $.evolve({ drawingStroke: false })
      }
      return $.model
    },

    UpdatedAnnotationNote: ($, { value }) => $.evolve({ annotationNote: value }),

    ClearedAnnotations: ($) =>
      $.evolve({
        pickedElement: null,
        regionDraft: null,
        dragAnchor: null,
        strokes: [],
        drawingStroke: false,
        annotationNote: "",
        lastAttachedSummary: null
      }),

    ClickedAttachContextChip: ($) => {
      const chip = buildContextChipFromState($.model)
      if (!chip) return $.model
      dispatchComposerPreviewChip(chip)
      return $.evolve({
        pickedElement: null,
        regionDraft: null,
        strokes: [],
        annotationNote: "",
        interactionMode: "browse",
        lastAttachedSummary: `Attached: ${chip.label}`
      }).emit(PreviewPaneEvents.AttachedContextChip({ chip }))
    },

    ToggledDrawerTab: ($, { tab }) =>
      $.evolve({ drawerTab: $.model.drawerTab === tab ? "none" : tab }),

    DismissedError: ($) => $.evolve({ error: null }),

    SettledApi: ($, { result }) => {
      if (result._tag === "ServersLoaded") {
        const partitioned = partitionDiscoveredServers(result.servers)
        const firstUrl = partitioned.devServers[0]?.server.url
        return $.evolve({
          loadingServers: false,
          servers: [...result.servers],
          ...($.model.addressInput.trim().length === 0 && firstUrl ? { addressInput: firstUrl } : {})
        })
      }
      if (result._tag === "SessionUpdated") {
        return $.evolve({
          busyAction: false,
          error: null,
          activeSession: result.session,
          addressInput: result.session.url,
          ...(result.picked !== undefined ? { pickedElement: result.picked } : {})
        }).emit(PreviewPaneEvents.UpdatedSession({ session: result.session }))
      }
      if (result._tag === "SessionClosed") {
        return $.evolve({
          busyAction: false,
          activeSession: null
        }).emit(PreviewPaneEvents.UpdatedSession({ session: null }))
      }
      return $.evolve({
        loadingServers: false,
        busyAction: false,
        error: result.message
      })
    },

    ReceivedStreamSnapshot: ($, { session }) =>
      $.evolve({
        activeSession: session,
        ...(session.url && $.model.addressInput !== session.url ? { addressInput: session.url } : {})
      }).emit(PreviewPaneEvents.UpdatedSession({ session }))
  },

  view: (h, model) => {
    const props = h.props
    const session = model.activeSession
    const viewport = session?.viewport ?? DEFAULT_PREVIEW_VIEWPORT
    const humanControl = session?.controlOwner === "human"
    const isAnnotating =
      model.interactionMode === "pick" ||
      model.interactionMode === "region" ||
      model.interactionMode === "stroke"
    const canAttachChip =
      model.pickedElement !== null ||
      model.regionDraft !== null ||
      model.strokes.length > 0 ||
      model.annotationNote.trim().length > 0 ||
      session?.frame !== null
    const consoleLogs = session?.consoleLogs ?? []
    const networkLogs = session?.networkLogs ?? []
    const consoleErrorCount = consoleLogs.filter((c) => c.level === "error").length
    const { devServers, systemServers } = partitionDiscoveredServers(model.servers)

    const renderServerItem = (
      item: (typeof devServers)[number],
      idx: number,
      isSystem: boolean
    ) => {
      const srv = item.server
      const active = session?.url.startsWith(srv.url) === true
      return h.button
        .key(`srv-${isSystem ? "sys" : "dev"}-${idx}-${srv.port}-${srv.host}`)
        .class(
          [
            "w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-md text-left text-xs transition-colors cursor-pointer",
            active
              ? "bg-surface-secondary text-primary font-medium"
              : isSystem
                ? "text-tertiary hover:text-secondary hover:bg-surface-secondary/60"
                : "text-primary hover:bg-surface-secondary"
          ].join(" ")
        )
        .attrs({
          type: "button",
          role: "menuitem",
          "data-testid": `preview-server-${srv.port}`,
          "data-server-category": item.category,
          title: srv.title ? `${srv.title} (${srv.url})` : srv.url
        })
        .on("click", () => PreviewPaneMessage.ClickedServer({ url: srv.url }))
        .children(
          h.span.class("flex items-center gap-1.5 min-w-0 flex-1 font-mono").children(
            h.span.class("shrink-0 font-medium").children(`:${srv.port}`),
            srv.title
              ? h.span.class("truncate text-secondary").children(srv.title)
              : srv.processName
                ? h.span.class("truncate text-tertiary").children(srv.processName)
                : null
          ),
          h.span.class("flex items-center gap-1 shrink-0").children(
            srv.title && srv.processName
              ? h.span.class("font-mono text-[10px] text-tertiary").children(srv.processName)
              : null,
            active ? Icon(h, { name: "check", size: 11, className: "shrink-0 text-primary" }) : null
          )
        )
    }

    return h.div
      .class("flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto p-2")
      .attrs({ "data-testid": props.testId ?? "preview-pane" })
      .children(
        // 1. Preview Chrome & Compact URL Bar with Collapsible Servers Picker
        h.div
          .class("flex flex-wrap items-center gap-1")
          .attrs({ "data-testid": "preview-chrome-row" })
          .children(
            Button(h, {
              color: "secondary",
              variant: "ghost",
              size: "2xs",
              uniform: true,
              disabled: !session?.canGoBack,
              attrs: { "aria-label": "Back", "data-testid": "preview-back-btn" },
              onClick: PreviewPaneMessage.ClickedBack(),
              children: Icon(h, { name: "arrow-left", size: 12 })
            }),
            Button(h, {
              color: "secondary",
              variant: "ghost",
              size: "2xs",
              uniform: true,
              disabled: !session?.canGoForward,
              attrs: { "aria-label": "Forward", "data-testid": "preview-forward-btn" },
              onClick: PreviewPaneMessage.ClickedForward(),
              children: Icon(h, { name: "arrow-right", size: 12 })
            }),
            Button(h, {
              color: "secondary",
              variant: "ghost",
              size: "2xs",
              uniform: true,
              disabled: !session,
              attrs: { "aria-label": "Reload preview", "data-testid": "preview-reload-btn" },
              onClick: PreviewPaneMessage.ClickedReload(),
              children: Icon(h, { name: "refresh", size: 12 })
            }),
            // Compact Servers (N) Dropdown Picker pinned in the URL bar
            h.div
              .class("relative shrink-0")
              .attrs({ "data-testid": "preview-servers-bar" })
              .children(
                Button(h, {
                  color: model.serversMenuOpen ? "primary" : "secondary",
                  variant: model.serversMenuOpen ? "solid" : "outline",
                  size: "2xs",
                  className: "font-mono",
                  attrs: {
                    "aria-haspopup": "menu",
                    "aria-expanded": String(model.serversMenuOpen),
                    "data-testid": "preview-servers-trigger",
                    title:
                      systemServers.length > 0
                        ? `${devServers.length} dev server(s) detected (${systemServers.length} background port(s) hidden)`
                        : `${devServers.length} dev server(s) detected`
                  },
                  onClick: PreviewPaneMessage.ToggledServersMenu(),
                  children: [
                    Icon(h, { name: "globe", size: 11 }),
                    h.span(`Servers (${devServers.length})`),
                    Icon(h, { name: "chevron-down", size: 10 })
                  ]
                }),
                model.serversMenuOpen
                  ? h.div
                      .class(
                        "oa-preview-servers-popover absolute left-0 top-full mt-1 z-40 w-64 max-w-[calc(100vw-2rem)] rounded-lg border border-default bg-surface-elevated p-1.5 shadow-lg flex flex-col gap-1"
                      )
                      .attrs({
                        role: "menu",
                        "aria-label": "Discovered local servers",
                        "data-testid": "preview-servers-menu"
                      })
                      .children(
                        h.div.class("flex items-center justify-between gap-2 px-1.5 py-0.5").children(
                          h.div.class("flex items-center gap-1.5 font-mono text-[11px] font-medium text-secondary").children(
                            h.span("Dev Servers"),
                            Badge(h, {
                              color: "secondary",
                              variant: "soft",
                              size: "sm",
                              children: String(devServers.length)
                            })
                          ),
                          Button(h, {
                            color: "secondary",
                            variant: "ghost",
                            size: "2xs",
                            uniform: true,
                            loading: model.loadingServers,
                            attrs: {
                              "aria-label": "Refresh running dev servers",
                              "data-testid": "preview-refresh-servers-btn"
                            },
                            onClick: PreviewPaneMessage.RequestedRefreshServers(),
                            children: Icon(h, { name: "refresh", size: 11 })
                          })
                        ),
                        devServers.length === 0
                          ? h.div.class("px-2 py-1.5 text-xs text-tertiary").children(
                              model.loadingServers
                                ? "Scanning loopback dev servers…"
                                : "No web dev servers detected. Enter a localhost URL in the address bar."
                            )
                          : h.div.class("flex flex-col gap-0.5 max-h-48 overflow-y-auto").children(
                              ...devServers.map((item, idx) => renderServerItem(item, idx, false))
                            ),
                        systemServers.length > 0
                          ? h.div.class("pt-1 mt-0.5 border-t border-subtle flex flex-col gap-1").children(
                              h.button
                                .class(
                                  "w-full flex items-center justify-between gap-2 px-2 py-1 rounded-md text-left font-mono text-[11px] text-tertiary hover:text-secondary hover:bg-surface-secondary cursor-pointer"
                                )
                                .attrs({
                                  type: "button",
                                  "aria-expanded": model.showSystemPorts ? "true" : "false",
                                  "data-testid": "preview-show-system-ports-toggle"
                                })
                                .on("click", () => PreviewPaneMessage.ToggledShowSystemPorts())
                                .children(
                                  h.span(
                                    model.showSystemPorts
                                      ? `Hide system ports (${systemServers.length})`
                                      : `Show all system ports (${systemServers.length})`
                                  ),
                                  Icon(h, {
                                    name: model.showSystemPorts ? "chevron-up" : "chevron-down",
                                    size: 11
                                  })
                                ),
                              model.showSystemPorts
                                ? h.div
                                    .class("flex flex-col gap-0.5 max-h-44 overflow-y-auto")
                                    .attrs({ "data-testid": "preview-system-ports-list" })
                                    .children(
                                      ...systemServers.map((item, idx) =>
                                        renderServerItem(item, idx, true)
                                      )
                                    )
                                : null
                            )
                          : null
                      )
                  : null
              ),
            h.div.class("min-w-28 flex-1").children(
              Input(h, {
                value: model.addressInput,
                placeholder: "http://localhost:3000",
                size: "xs",
                variant: "outline",
                ariaLabel: "Preview URL",
                testId: "preview-url-input",
                onInput: (value) => PreviewPaneMessage.UpdatedAddress({ value }),
                onKeyDown: ({ key }) =>
                  key === "Enter" ? PreviewPaneMessage.SubmittedAddress() : undefined
              })
            ),
            Button(h, {
              color: "primary",
              variant: "solid",
              size: "2xs",
              loading: model.busyAction,
              attrs: { "data-testid": "preview-go-btn" },
              onClick: PreviewPaneMessage.SubmittedAddress(),
              children: "Go"
            }),
            Button(h, {
              color: model.interactionMode === "pick" ? "primary" : "secondary",
              variant: model.interactionMode === "pick" ? "solid" : "outline",
              size: "2xs",
              uniform: true,
              attrs: {
                "aria-label": "Pick element",
                "aria-pressed": model.interactionMode === "pick" ? "true" : "false",
                "data-testid": "preview-pick-toggle",
                title: "Element picker (click element to attach selector to Composer)"
              },
              onClick: PreviewPaneMessage.ToggledPickMode(),
              children: Icon(h, { name: "crosshair", size: 12 })
            }),
            Button(h, {
              color:
                model.interactionMode === "region" || model.interactionMode === "stroke"
                  ? "primary"
                  : "secondary",
              variant:
                model.interactionMode === "region" || model.interactionMode === "stroke"
                  ? "solid"
                  : "outline",
              size: "2xs",
              uniform: true,
              attrs: {
                "aria-label": "Annotate region or stroke",
                "aria-pressed":
                  model.interactionMode === "region" || model.interactionMode === "stroke"
                    ? "true"
                    : "false",
                "data-testid": "preview-annotate-toggle",
                title: "Region & freehand stroke annotation"
              },
              onClick: PreviewPaneMessage.ToggledAnnotateMode(),
              children: Icon(h, { name: "pencil", size: 12 })
            }),
            Button(h, {
              color: "secondary",
              variant: "outline",
              size: "2xs",
              uniform: true,
              disabled: !session,
              attrs: {
                "aria-label": "Capture screenshot",
                "data-testid": "preview-screenshot-btn",
                title: "Capture screenshot"
              },
              onClick: PreviewPaneMessage.ClickedCaptureScreenshot(),
              children: Icon(h, { name: "camera", size: 12 })
            }),
            Button(h, {
              color: props.floating ? "primary" : "secondary",
              variant: props.floating ? "solid" : "outline",
              size: "2xs",
              uniform: true,
              disabled: !session,
              attrs: {
                "aria-label": props.floating ? "Dock mini-player" : "Float mini-player",
                "aria-pressed": props.floating ? "true" : "false",
                "data-testid": "preview-float-btn",
                title: "Float mini-player over chat"
              },
              onClick: PreviewPaneMessage.ToggledFloatMiniPlayer(),
              children: Icon(h, { name: "picture-in-picture", size: 12 })
            })
          ),

        // 3. Viewport Preset & Control Handoff Toolbar
        h.div
          .class(
            "flex flex-wrap items-center justify-between gap-2 rounded-lg border border-subtle bg-surface-secondary px-2 py-1.5"
          )
          .attrs({ "data-testid": "preview-viewport-toolbar" })
          .children(
            h.div.class("flex flex-wrap items-center gap-1").children(
              ...PREVIEW_VIEWPORT_PRESETS.map((preset) => {
                const active = viewport.mode === preset.mode
                return Button(h, {
                  key: `vp-${preset.mode}`,
                  color: active ? "primary" : "secondary",
                  variant: active ? "solid" : "ghost",
                  size: "2xs",
                  attrs: {
                    "aria-pressed": active ? "true" : "false",
                    "data-testid": `preview-viewport-${preset.mode}`,
                    title: `${preset.label} (${preset.detail})`
                  },
                  onClick: PreviewPaneMessage.SelectedViewportMode({ mode: preset.mode }),
                  children: [
                    Icon(h, { name: viewportIcon(preset.mode), size: 11 }),
                    h.span(preset.label)
                  ]
                })
              }),
              Button(h, {
                color: "secondary",
                variant: "ghost",
                size: "2xs",
                uniform: true,
                disabled: !session,
                attrs: {
                  "aria-label": "Rotate viewport orientation",
                  "data-testid": "preview-rotate-btn",
                  title: "Rotate viewport"
                },
                onClick: PreviewPaneMessage.ClickedRotateViewport(),
                children: Icon(h, { name: "rotate-cw", size: 11 })
              }),
              h.span
                .class("ml-1 font-mono text-[11px] text-tertiary")
                .attrs({ "data-testid": "preview-viewport-dims" })
                .children(`${viewport.width} × ${viewport.height}`)
            ),

            session !== null
              ? h.div.class("flex items-center gap-1.5").children(
                h.span
                  .class("font-mono text-[11px] text-secondary")
                  .attrs({ "data-testid": "preview-control-status" })
                  .children(humanControl ? "You have control" : "Agent controlling"),
                Button(h, {
                  color: humanControl ? "primary" : "secondary",
                  variant: humanControl ? "solid" : "outline",
                  size: "2xs",
                  attrs: { "data-testid": "preview-control-toggle" },
                  onClick: PreviewPaneMessage.ToggledControl(),
                  children: [
                    Icon(h, { name: humanControl ? "mouse-pointer" : "hand", size: 11 }),
                    h.span(humanControl ? "Release control" : "Take control")
                  ]
                })
              )
              : null
          ),

        // 4. Error Banner / Attached Confirmation
        model.error !== null
          ? h.div
            .class(
              "flex items-center justify-between gap-2 rounded-lg border border-default bg-surface-secondary px-2.5 py-1.5 text-xs text-primary"
            )
            .attrs({ role: "alert", "data-testid": "preview-error" })
            .children(
              h.span.class("min-w-0 flex-1").children(model.error),
              Button(h, {
                color: "secondary",
                variant: "ghost",
                size: "2xs",
                uniform: true,
                attrs: { "aria-label": "Dismiss preview error" },
                onClick: PreviewPaneMessage.DismissedError(),
                children: Icon(h, { name: "x", size: 11 })
              })
            )
          : null,

        model.lastAttachedSummary !== null
          ? h.div
            .class(
              "flex items-center gap-1.5 rounded-lg border border-subtle bg-surface-secondary px-2.5 py-1 font-mono text-[11px] text-secondary"
            )
            .attrs({ role: "status", "data-testid": "preview-attached-status" })
            .children(
              Icon(h, { name: "check", size: 12 }),
              h.span(model.lastAttachedSummary)
            )
          : null,

        // 5. Element Picker & Region/Stroke Annotation Bar
        isAnnotating
          ? h.div
            .class("flex flex-col gap-2 rounded-lg border border-default bg-surface-secondary p-2")
            .attrs({ "data-testid": "preview-annotation-bar" })
            .children(
              h.div.class("flex flex-wrap items-center justify-between gap-1.5").children(
                h.div.class("flex items-center gap-1").children(
                  Button(h, {
                    color: model.interactionMode === "pick" ? "primary" : "secondary",
                    variant: model.interactionMode === "pick" ? "solid" : "ghost",
                    size: "2xs",
                    attrs: { "data-testid": "preview-mode-pick" },
                    onClick: PreviewPaneMessage.SelectedInteractionMode({ mode: "pick" }),
                    children: [Icon(h, { name: "crosshair", size: 11 }), h.span("Element")]
                  }),
                  Button(h, {
                    color: model.interactionMode === "region" ? "primary" : "secondary",
                    variant: model.interactionMode === "region" ? "solid" : "ghost",
                    size: "2xs",
                    attrs: { "data-testid": "preview-mode-region" },
                    onClick: PreviewPaneMessage.SelectedInteractionMode({ mode: "region" }),
                    children: [Icon(h, { name: "square", size: 11 }), h.span("Region")]
                  }),
                  Button(h, {
                    color: model.interactionMode === "stroke" ? "primary" : "secondary",
                    variant: model.interactionMode === "stroke" ? "solid" : "ghost",
                    size: "2xs",
                    attrs: { "data-testid": "preview-mode-stroke" },
                    onClick: PreviewPaneMessage.SelectedInteractionMode({ mode: "stroke" }),
                    children: [Icon(h, { name: "pencil", size: 11 }), h.span("Stroke")]
                  })
                ),
                h.div.class("flex items-center gap-1").children(
                  Button(h, {
                    color: "secondary",
                    variant: "ghost",
                    size: "2xs",
                    attrs: { "data-testid": "preview-clear-annotations-btn" },
                    onClick: PreviewPaneMessage.ClearedAnnotations(),
                    children: "Clear"
                  }),
                  Button(h, {
                    color: "primary",
                    variant: "solid",
                    size: "2xs",
                    disabled: !canAttachChip,
                    attrs: { "data-testid": "preview-attach-chip-btn" },
                    onClick: PreviewPaneMessage.ClickedAttachContextChip(),
                    children: "Attach to Composer"
                  })
                )
              ),
              model.pickedElement !== null
                ? h.div
                  .class("flex flex-wrap items-center gap-1.5 font-mono text-[11px] text-primary")
                  .attrs({ "data-testid": "preview-picked-summary" })
                  .children(
                    h.span.class("rounded border border-subtle bg-surface px-1.5 py-0.5").children(
                      model.pickedElement.selector
                    ),
                    model.pickedElement.textPreview
                      ? h.span.class("truncate text-tertiary").children(
                        `"${model.pickedElement.textPreview.slice(0, 60)}"`
                      )
                      : null
                  )
                : null,
              Input(h, {
                value: model.annotationNote,
                placeholder: "Add optional note for the agent…",
                size: "xs",
                variant: "outline",
                ariaLabel: "Preview annotation note",
                testId: "preview-annotation-note",
                onInput: (value) => PreviewPaneMessage.UpdatedAnnotationNote({ value })
              })
            )
          : null,

        // 6. Live Preview Viewport Stage + Overlays + Agent Cursor
        session === null
          ? h.div.class("flex flex-1 items-center justify-center py-8").children(
            EmptyMessage(h, {
              icon: "monitor",
              title: "No live preview active",
              description:
                "Select a discovered local dev server above or enter a localhost URL to launch a live preview."
            })
          )
          : h.div
            .class(
              "flex flex-1 items-center justify-center overflow-auto rounded-lg border border-subtle bg-surface-secondary p-2"
            )
            .children(
              h.div
                .class("oa-preview-stage")
                .attrs({
                  "data-testid": "preview-stage",
                  "data-viewport-mode": viewport.mode,
                  "data-interaction-mode": model.interactionMode
                })
                .style({
                  width: viewport.mode === "fill" ? "100%" : `${Math.min(viewport.width, 520)}px`,
                  aspectRatio: `${viewport.width} / ${viewport.height}`,
                  cursor:
                    model.interactionMode === "pick"
                      ? "crosshair"
                      : model.interactionMode === "region" || model.interactionMode === "stroke"
                        ? "crosshair"
                        : "default"
                })
                .on("click", () =>
                  props.disableAutoFetch &&
                  (model.interactionMode === "pick" || model.interactionMode === "browse")
                    ? PreviewPaneMessage.ClickedStageAt({
                      x: Math.round(viewport.width / 2),
                      y: Math.round(viewport.height / 2)
                    })
                    : undefined
                )
                .on("pointerdown", () =>
                  props.disableAutoFetch &&
                  (model.interactionMode === "region" || model.interactionMode === "stroke")
                    ? PreviewPaneMessage.StartedStageDrag({ x: 40, y: 40 })
                    : undefined
                )
                .on("pointermove", () =>
                  props.disableAutoFetch &&
                  (model.interactionMode === "region" || model.interactionMode === "stroke")
                    ? PreviewPaneMessage.MovedStageDrag({ x: 180, y: 140 })
                    : undefined
                )
                .on("pointerup", () =>
                  props.disableAutoFetch &&
                  (model.interactionMode === "region" || model.interactionMode === "stroke")
                    ? PreviewPaneMessage.EndedStageDrag({ x: 180, y: 140 })
                    : undefined
                )
                .onMount(
                  AttachStagePointerMount({
                    viewportWidth: viewport.width,
                    viewportHeight: viewport.height,
                    mode: model.interactionMode
                  }).pipe(
                    Mount.map((ev) => {
                      switch (ev._tag) {
                        case "Click":
                          return PreviewPaneMessage.ClickedStageAt({ x: ev.x, y: ev.y })
                        case "Down":
                          return PreviewPaneMessage.StartedStageDrag({ x: ev.x, y: ev.y })
                        case "Move":
                          return PreviewPaneMessage.MovedStageDrag({ x: ev.x, y: ev.y })
                        case "Up":
                          return PreviewPaneMessage.EndedStageDrag({ x: ev.x, y: ev.y })
                      }
                    })
                  )
                )
                .children(
                  // Screencast / Snapshot Frame
                  session.frame !== null
                    ? h.img
                      .class("block h-full w-full object-contain pointer-events-none")
                      .attrs({
                        src: `data:${session.frame.mimeType};base64,${session.frame.dataBase64}`,
                        alt: session.title || session.url,
                        draggable: "false",
                        "data-testid": "preview-frame-img"
                      })
                    : h.div
                      .class(
                        "flex h-full w-full flex-col items-center justify-center gap-2 p-4 text-center"
                      )
                      .attrs({ "data-testid": "preview-stage-placeholder" })
                      .children(
                        session.status === "loading"
                          ? LoadingIndicator(h, { size: 16, label: "Loading preview" })
                          : Icon(h, { name: "globe", size: 20, className: "text-tertiary" }),
                        h.span.class("font-mono text-xs text-primary").children(
                          session.title || session.url
                        ),
                        h.span.class("font-mono text-[11px] text-tertiary").children(
                          `${session.backend} · ${session.status}`
                        )
                      ),

                  // Element Picker Bounding Box Overlay
                  model.pickedElement !== null
                    ? h.div
                      .class(
                        "pointer-events-none absolute border-2 border-strong bg-surface/20"
                      )
                      .attrs({ "data-testid": "preview-picked-highlight" })
                      .style({
                        left: `${(model.pickedElement.rect.x / viewport.width) * 100}%`,
                        top: `${(model.pickedElement.rect.y / viewport.height) * 100}%`,
                        width: `${(model.pickedElement.rect.width / viewport.width) * 100}%`,
                        height: `${(model.pickedElement.rect.height / viewport.height) * 100}%`
                      })
                      .children(
                        h.span
                          .class(
                            "absolute -top-5 left-0 whitespace-nowrap rounded border border-default bg-surface px-1 py-0.5 font-mono text-[10px] text-primary"
                          )
                          .children(model.pickedElement.selector)
                      )
                    : null,

                  // Region Annotation Overlay
                  model.regionDraft !== null
                    ? h.div
                      .class(
                        "pointer-events-none absolute border-2 border-dashed border-strong bg-surface/20"
                      )
                      .attrs({ "data-testid": "preview-region-overlay" })
                      .style({
                        left: `${(model.regionDraft.x / viewport.width) * 100}%`,
                        top: `${(model.regionDraft.y / viewport.height) * 100}%`,
                        width: `${(model.regionDraft.width / viewport.width) * 100}%`,
                        height: `${(model.regionDraft.height / viewport.height) * 100}%`
                      })
                    : null,

                  // Freehand Stroke Annotation SVG Overlay
                  model.strokes.length > 0
                    ? h.svg
                      .class("pointer-events-none absolute inset-0 h-full w-full")
                      .attrs({
                        viewBox: `0 0 ${viewport.width} ${viewport.height}`,
                        preserveAspectRatio: "none",
                        "data-testid": "preview-stroke-overlay"
                      })
                      .children(
                        ...model.strokes.map((pts, idx) =>
                          h.path
                            .key(`stroke-${idx}`)
                            .attrs({
                              d: pts
                                .map((p, i) => `${i === 0 ? "M" : "L"}${p.x} ${p.y}`)
                                .join(" "),
                              fill: "none",
                              stroke: "currentColor",
                              "stroke-width": "3",
                              "stroke-linecap": "round",
                              "stroke-linejoin": "round"
                            })
                        )
                      )
                    : null,

                  // Visible Monochrome Agent Browser Cursor
                  session.agentCursor !== null
                    ? h.div
                      .class("oa-agent-cursor")
                      .attrs({
                        "data-testid": "agent-browser-cursor",
                        "data-cursor-phase": session.agentCursor.phase
                      })
                      .style({
                        left: `${Math.max(0, Math.min(100, (session.agentCursor.x / viewport.width) * 100))}%`,
                        top: `${Math.max(0, Math.min(100, (session.agentCursor.y / viewport.height) * 100))}%`
                      })
                      .children(
                        session.agentCursor.phase === "click"
                          ? h.span.class("oa-agent-cursor-pulse").attrs({ "aria-hidden": "true" })
                          : null,
                        h.span
                          .class(
                            "inline-flex items-center justify-center rounded-full border border-default bg-surface p-0.5 text-primary shadow"
                          )
                          .children(Icon(h, { name: "mouse-pointer", size: 11 })),
                        h.span
                          .class(
                            "whitespace-nowrap rounded border border-default bg-surface px-1.5 py-0.5 font-mono text-[10px] text-primary shadow"
                          )
                          .children(session.agentCursor.label || `Agent · ${session.agentCursor.phase}`)
                      )
                    : null
                )
            ),

        // 7. Collapsible Console & Network Drawer
        session !== null
          ? h.div
            .class("flex flex-col rounded-lg border border-subtle bg-surface-secondary")
            .attrs({ "data-testid": "preview-devtools-drawer" })
            .children(
              h.div.class("flex items-center justify-between gap-2 px-2 py-1").children(
                h.div.class("flex items-center gap-1").children(
                  Button(h, {
                    color: model.drawerTab === "console" ? "primary" : "secondary",
                    variant: model.drawerTab === "console" ? "solid" : "ghost",
                    size: "2xs",
                    attrs: { "data-testid": "preview-drawer-console" },
                    onClick: PreviewPaneMessage.ToggledDrawerTab({ tab: "console" }),
                    children: [
                      h.span(`Console (${consoleLogs.length})`),
                      consoleErrorCount > 0
                        ? h.span.class("ml-1 font-mono text-[10px]").children(`${consoleErrorCount} err`)
                        : null
                    ]
                  }),
                  Button(h, {
                    color: model.drawerTab === "network" ? "primary" : "secondary",
                    variant: model.drawerTab === "network" ? "solid" : "ghost",
                    size: "2xs",
                    attrs: { "data-testid": "preview-drawer-network" },
                    onClick: PreviewPaneMessage.ToggledDrawerTab({ tab: "network" }),
                    children: `Network (${networkLogs.length})`
                  })
                ),
                h.span.class("font-mono text-[10px] text-tertiary").children(session.backend)
              ),
              model.drawerTab === "console"
                ? h.div
                  .class(
                    "max-h-36 overflow-y-auto border-t border-subtle px-2 py-1.5 font-mono text-[11px]"
                  )
                  .attrs({ "data-testid": "preview-console-list" })
                  .children(
                    consoleLogs.length === 0
                      ? h.span.class("text-tertiary").children("No console messages.")
                      : h.div.class("flex flex-col gap-1").children(
                        ...consoleLogs.slice(-30).map((entry, idx) =>
                          h.div
                            .key(`c-${idx}-${entry.id}`)
                            .class("flex items-start gap-1.5 text-secondary")
                            .children(
                              h.span.class("shrink-0 uppercase text-tertiary").children(`[${entry.level}]`),
                              h.span.class("break-all text-primary").children(entry.text)
                            )
                        )
                      )
                  )
                : model.drawerTab === "network"
                  ? h.div
                    .class(
                      "max-h-36 overflow-y-auto border-t border-subtle px-2 py-1.5 font-mono text-[11px]"
                    )
                    .attrs({ "data-testid": "preview-network-list" })
                    .children(
                      networkLogs.length === 0
                        ? h.span.class("text-tertiary").children("No network requests recorded.")
                        : h.div.class("flex flex-col gap-1").children(
                          ...networkLogs.slice(-30).map((entry, idx) =>
                            h.div
                              .key(`n-${idx}-${entry.id}`)
                              .class("flex items-center justify-between gap-2 text-secondary")
                              .children(
                                h.span.class("truncate text-primary").children(
                                  `${entry.method} ${entry.url}`
                                ),
                                h.span.class("shrink-0 text-tertiary").children(
                                  entry.failed
                                    ? "ERR"
                                    : entry.status !== null
                                      ? String(entry.status)
                                      : "…"
                                )
                              )
                          )
                        )
                    )
                  : null
            )
          : null
      )
  }
})

// ---- Floating Preview Mini-Player ----

export const PreviewMiniPlayerProps = Schema.Struct({
  session: PreviewSessionSnapshotSchema
})
export type PreviewMiniPlayerProps = typeof PreviewMiniPlayerProps.Type

export const PreviewMiniPlayerEvents = UiSchema.TaggedEnum({
  RequestedExpand: {},
  RequestedClose: {},
  RequestedToggleControl: {}
})
export type PreviewMiniPlayerEvents = typeof PreviewMiniPlayerEvents.Type

const PreviewMiniPlayerMessage = UiSchema.TaggedEnum({
  ClickedExpand: {},
  ClickedClose: {},
  ClickedToggleControl: {}
})

export const PreviewMiniPlayer = Html.component({
  name: "PreviewMiniPlayer",
  props: PreviewMiniPlayerProps,
  model: Schema.Struct({}),
  message: PreviewMiniPlayerMessage,
  events: PreviewMiniPlayerEvents,
  restore: false
}).make({
  init: () => ({}),
  update: {
    ClickedExpand: ($) => $.emit(PreviewMiniPlayerEvents.RequestedExpand()),
    ClickedClose: ($) => $.emit(PreviewMiniPlayerEvents.RequestedClose()),
    ClickedToggleControl: ($) => $.emit(PreviewMiniPlayerEvents.RequestedToggleControl())
  },
  view: (h) => {
    const session = h.props.session
    const humanControl = session.controlOwner === "human"
    return h.aside
      .class("oa-preview-mini-player")
      .attrs({
        "aria-label": "Floating live preview mini-player",
        "data-testid": "preview-mini-player"
      })
      .children(
        h.div
          .class(
            "flex items-center justify-between gap-2 border-b border-subtle bg-surface-secondary px-2.5 py-1.5"
          )
          .children(
            h.div.class("flex min-w-0 items-center gap-1.5").children(
              Icon(h, { name: "monitor", size: 12, className: "shrink-0 text-tertiary" }),
              h.span.class("truncate font-mono text-[11px] text-primary").children(
                session.title || session.url
              )
            ),
            h.div.class("flex shrink-0 items-center gap-1").children(
              Button(h, {
                color: "secondary",
                variant: "ghost",
                size: "2xs",
                uniform: true,
                attrs: {
                  "aria-label": "Expand preview into inspector",
                  "data-testid": "mini-player-expand-btn"
                },
                onClick: PreviewMiniPlayerMessage.ClickedExpand(),
                children: Icon(h, { name: "maximize-2", size: 11 })
              }),
              Button(h, {
                color: "secondary",
                variant: "ghost",
                size: "2xs",
                uniform: true,
                attrs: {
                  "aria-label": "Close mini-player",
                  "data-testid": "mini-player-close-btn"
                },
                onClick: PreviewMiniPlayerMessage.ClickedClose(),
                children: Icon(h, { name: "x", size: 11 })
              })
            )
          ),
        h.div.class("relative aspect-[16/10] w-full bg-surface").children(
          session.frame !== null
            ? h.img
              .class("block h-full w-full object-contain")
              .attrs({
                src: `data:${session.frame.mimeType};base64,${session.frame.dataBase64}`,
                alt: session.title || session.url
              })
            : h.div.class("flex h-full w-full items-center justify-center font-mono text-[11px] text-tertiary").children(
              session.url
            ),
          session.agentCursor !== null
            ? h.span
              .class(
                "pointer-events-none absolute h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border border-default bg-surface"
              )
              .attrs({ "data-testid": "mini-player-agent-cursor" })
              .style({
                left: `${Math.max(0, Math.min(100, (session.agentCursor.x / session.viewport.width) * 100))}%`,
                top: `${Math.max(0, Math.min(100, (session.agentCursor.y / session.viewport.height) * 100))}%`
              })
            : null
        ),
        h.div
          .class(
            "flex items-center justify-between gap-2 border-t border-subtle bg-surface-secondary px-2.5 py-1.5"
          )
          .children(
            h.span.class("font-mono text-[10px] text-secondary").children(
              humanControl ? "You have control" : "Agent controlling"
            ),
            Button(h, {
              color: humanControl ? "primary" : "secondary",
              variant: humanControl ? "solid" : "outline",
              size: "2xs",
              attrs: { "data-testid": "mini-player-control-btn" },
              onClick: PreviewMiniPlayerMessage.ClickedToggleControl(),
              children: humanControl ? "Release" : "Take control"
            })
          )
      )
  }
})
