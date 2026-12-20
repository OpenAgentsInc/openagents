import { Mount, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import {
  clampHtmlRenderHeight,
  HTML_RENDER_DEFAULT_HEIGHT,
  prepareMonochromeHtmlRenderDocument
} from "@openagentsinc/shared/preview.ts"
import { HtmlRenderArtifactSchema } from "@openagentsinc/shared/preview-schema.ts"
import {
  detectCredentialInputHtml,
  isSecretInputTaintMessage,
  MAX_MCP_APP_BRIDGE_BYTES
} from "@openagentsinc/shared/mcp-apps.ts"
import { Button } from "../Button.ts"
import { Dialog } from "../Dialog.ts"
import { Icon } from "../Icon.ts"
import { Card } from "../Surface.ts"

export { detectCredentialInputHtml, isSecretInputTaintMessage }

/**
 * Pure `@effect/ui` monochrome inline host frame for verified `html_render`
 * visual replies.
 *
 * Security invariants:
 *  - Renders HTML inside `<iframe sandbox="allow-scripts" referrerpolicy="no-referrer">`
 *    (NEVER grants `allow-same-origin`).
 *  - Prepends strict default-deny CSP (`connect-src 'none'`, `img-src data:`,
 *    `font-src 'none'`, `frame-src 'none'`, `object-src 'none'`, `form-action 'none'`)
 *    and OpenAgents monochrome CSS variables via `prepareMonochromeHtmlRenderDocument`.
 *  - Filters `window` `message` events strictly to `event.source === iframe.contentWindow`.
 *  - Only forwards `https://` links via `ui/open-link`.
 */

export const HtmlRenderFrameProps = Schema.Struct({
  artifact: HtmlRenderArtifactSchema,
  theme: Schema.optional(Schema.Literals(["dark", "light"])),
  allowShare: Schema.optional(Schema.Boolean),
  shareTainted: Schema.optional(Schema.Boolean),
  testId: Schema.optional(Schema.String)
})
export type HtmlRenderFrameProps = typeof HtmlRenderFrameProps.Type

const HtmlRenderFrameModel = Schema.Struct({
  height: Schema.Number,
  fullscreenOpen: Schema.Boolean,
  zoomPercent: Schema.Number,
  shareTainted: Schema.Boolean,
  sharedCount: Schema.Number
})

export const HtmlRenderFrameMessage = UiSchema.TaggedEnum({
  ChangedHeight: { height: Schema.Number },
  ReceivedOpenLink: { url: Schema.String },
  DetectedSecretInputTaint: {},
  ClickedShare: {},
  OpenedFullscreen: {},
  ClosedFullscreen: {},
  ZoomedIn: {},
  ZoomedOut: {},
  ResetZoom: {}
})

export const HtmlRenderFrameEvents = UiSchema.TaggedEnum({
  RequestedOpenLink: { url: Schema.String }
})
export type HtmlRenderFrameEvents = typeof HtmlRenderFrameEvents.Type

const MIN_ZOOM = 50
const MAX_ZOOM = 200
const ZOOM_STEP = 25

const parseBridgeEvent = (
  raw: unknown
): { readonly method: string; readonly params: Record<string, unknown> } | null => {
  let candidate: unknown = raw
  if (typeof raw === "string") {
    if (new TextEncoder().encode(raw).byteLength > MAX_MCP_APP_BRIDGE_BYTES) return null
    try {
      candidate = JSON.parse(raw)
    } catch {
      return null
    }
  }
  if (typeof candidate !== "object" || candidate === null || Array.isArray(candidate)) return null
  const rec = candidate as Record<string, unknown>
  if (rec["jsonrpc"] !== "2.0" || typeof rec["method"] !== "string") return null
  const params =
    typeof rec["params"] === "object" && rec["params"] !== null && !Array.isArray(rec["params"])
      ? (rec["params"] as Record<string, unknown>)
      : {}
  return { method: rec["method"], params }
}

const HostHtmlRenderBridge = Mount.makeStream(
  "HostHtmlRenderBridge",
  {},
  (node: HTMLIFrameElement) =>
    Stream.callback<typeof HtmlRenderFrameMessage.Type>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          if (typeof window === "undefined") return null
          const handleMessage = (event: MessageEvent) => {
            if (!node.contentWindow || event.source !== node.contentWindow) return
            if (isSecretInputTaintMessage(event.data)) {
              Queue.offerUnsafe(queue, HtmlRenderFrameMessage.DetectedSecretInputTaint())
              return
            }
            const msg = parseBridgeEvent(event.data)
            if (!msg) return

            if (msg.method === "ui/size-changed") {
              const rawHeight = msg.params["height"]
              if (typeof rawHeight === "number" && Number.isFinite(rawHeight)) {
                Queue.offerUnsafe(
                  queue,
                  HtmlRenderFrameMessage.ChangedHeight({
                    height: clampHtmlRenderHeight(rawHeight)
                  })
                )
              }
              return
            }

            if (msg.method === "ui/open-link") {
              const url = typeof msg.params["url"] === "string" ? msg.params["url"] : ""
              if (/^https:\/\//i.test(url)) {
                try {
                  window.open(url, "_blank", "noopener,noreferrer")
                } catch {
                  // ignore popup blocker in headless environments
                }
                Queue.offerUnsafe(queue, HtmlRenderFrameMessage.ReceivedOpenLink({ url }))
              }
            }
          }
          window.addEventListener("message", handleMessage)
          return handleMessage
        }),
        (handleMessage) =>
          Effect.sync(() => {
            if (handleMessage && typeof window !== "undefined") {
              window.removeEventListener("message", handleMessage)
            }
          })
      )
    )
)

export const HtmlRenderFrame = Html.component({
  name: "HtmlRenderFrame",
  props: HtmlRenderFrameProps,
  model: HtmlRenderFrameModel,
  message: HtmlRenderFrameMessage,
  events: HtmlRenderFrameEvents,
  restore: false
}).make({
  init: ({ props }) => ({
    height: clampHtmlRenderHeight(props.artifact.height || HTML_RENDER_DEFAULT_HEIGHT),
    fullscreenOpen: false,
    zoomPercent: 100,
    shareTainted:
      props.shareTainted === true || detectCredentialInputHtml(props.artifact.html),
    sharedCount: 0
  }),
  update: {
    ChangedHeight: ($, { height }) =>
      $.evolve({ height: clampHtmlRenderHeight(height) }),
    ReceivedOpenLink: ($, { url }) =>
      $.emit(HtmlRenderFrameEvents.RequestedOpenLink({ url })),
    DetectedSecretInputTaint: ($) => $.evolve({ shareTainted: true }),
    ClickedShare: ($) => {
      if (
        $.model.shareTainted ||
        $.props.shareTainted === true ||
        detectCredentialInputHtml($.props.artifact.html)
      ) {
        return $.model
      }
      return $.evolve({ sharedCount: $.model.sharedCount + 1 })
    },
    OpenedFullscreen: ($) => $.evolve({ fullscreenOpen: true }),
    ClosedFullscreen: ($) => $.evolve({ fullscreenOpen: false }),
    ZoomedIn: ($) =>
      $.evolve({ zoomPercent: Math.min(MAX_ZOOM, $.model.zoomPercent + ZOOM_STEP) }),
    ZoomedOut: ($) =>
      $.evolve({ zoomPercent: Math.max(MIN_ZOOM, $.model.zoomPercent - ZOOM_STEP) }),
    ResetZoom: ($) => $.evolve({ zoomPercent: 100 })
  },
  view: (h, model) => {
    const props = h.props
    const artifact = props.artifact
    const theme = props.theme ?? "dark"
    const srcdoc = prepareMonochromeHtmlRenderDocument(artifact.html, { theme })
    const scale = model.zoomPercent / 100
    const isSharePoisoned =
      model.shareTainted ||
      props.shareTainted === true ||
      detectCredentialInputHtml(artifact.html)

    return Card(h, {
      elevation: "surface",
      className: "oa-html-render-card overflow-hidden rounded-xl border border-subtle my-2"
    })
      .attrs({
        "data-testid": props.testId ?? "html-render-frame",
        "data-render-id": artifact.id,
        ...(isSharePoisoned ? { "data-share-edit": "poisoned" } : {})
      })
      .children(
        h.div
          .class(
            "flex items-center justify-between gap-2 border-b border-subtle bg-surface-secondary px-3 py-1.5"
          )
          .children(
            h.div.class("flex min-w-0 items-center gap-2").children(
              Icon(h, { name: "eye", size: 14, className: "shrink-0 text-tertiary" }),
              h.span
                .class("truncate text-xs font-medium text-primary")
                .attrs({ "data-testid": "html-render-title" })
                .children(artifact.title),
              h.span
                .class(
                  "shrink-0 rounded border border-subtle px-1.5 py-0.5 text-xs text-tertiary"
                )
                .attrs({ "data-testid": "html-render-status" })
                .children(artifact.verifiedBy === "chromium" ? "verified" : "sandboxed"),
              artifact.consoleErrors.length > 0
                ? h.span
                  .class("shrink-0 text-xs text-secondary")
                  .attrs({ "data-testid": "html-render-console-errors" })
                  .children(`${artifact.consoleErrors.length} err`)
                : null
            ),
            h.div.class("flex shrink-0 items-center gap-1").children(
              props.allowShare === true
                ? Button(h, {
                    color: "secondary",
                    variant: "ghost",
                    size: "2xs",
                    disabled: isSharePoisoned,
                    attrs: {
                      "aria-label": `Share ${artifact.title}`,
                      "data-testid": "html-render-share-btn",
                      "data-share-action": "share",
                      ...(isSharePoisoned ? { "aria-disabled": "true" } : {})
                    },
                    ...(isSharePoisoned
                      ? {}
                      : { onClick: HtmlRenderFrameMessage.ClickedShare() }),
                    children: "Share"
                  })
                : null,
              Button(h, {
                color: "secondary",
                variant: "ghost",
                size: "2xs",
                attrs: {
                  "aria-label": `Open ${artifact.title} full screen`,
                  "data-testid": "html-render-fullscreen-btn"
                },
                onClick: HtmlRenderFrameMessage.OpenedFullscreen(),
                children: [
                  Icon(h, { name: "maximize-2", size: 14 }),
                  h.span("Expand")
                ]
              })
            )
          ),

        h.iframe
          .class("block w-full border-0 bg-transparent")
          .attrs({
            title: artifact.title,
            sandbox: "allow-scripts",
            referrerpolicy: "no-referrer",
            "data-testid": "html-render-iframe",
            srcdoc
          })
          .style({ height: `${model.height}px` })
          .onMount(HostHtmlRenderBridge()),

        Dialog(h, {
          key: `html-render-dialog-${artifact.id}`,
          open: model.fullscreenOpen,
          onClose: HtmlRenderFrameMessage.ClosedFullscreen(),
          title: artifact.title,
          size: "lg",
          testId: "html-render-dialog",
          children: h.div.class("flex flex-col gap-3").children(
            h.div
              .class(
                "flex items-center justify-between gap-2 border-b border-subtle pb-2"
              )
              .children(
                h.span.class("text-xs text-tertiary").children(
                  `${artifact.verifiedBy === "chromium" ? "Verified visual reply" : "Sandboxed visual reply"} · CSP isolated`
                ),
                h.div.class("flex items-center gap-1").children(
                  Button(h, {
                    color: "secondary",
                    variant: "outline",
                    size: "2xs",
                    uniform: true,
                    disabled: model.zoomPercent <= MIN_ZOOM,
                    attrs: {
                      "aria-label": "Zoom out",
                      "data-testid": "html-render-zoom-out"
                    },
                    onClick: HtmlRenderFrameMessage.ZoomedOut(),
                    children: Icon(h, { name: "minus", size: 14 })
                  }),
                  Button(h, {
                    color: "secondary",
                    variant: "ghost",
                    size: "2xs",
                    attrs: {
                      "aria-label": "Reset zoom",
                      "data-testid": "html-render-zoom-reset"
                    },
                    onClick: HtmlRenderFrameMessage.ResetZoom(),
                    children: h.span
                      .class("text-xs")
                      .children(`${model.zoomPercent}%`)
                  }),
                  Button(h, {
                    color: "secondary",
                    variant: "outline",
                    size: "2xs",
                    uniform: true,
                    disabled: model.zoomPercent >= MAX_ZOOM,
                    attrs: {
                      "aria-label": "Zoom in",
                      "data-testid": "html-render-zoom-in"
                    },
                    onClick: HtmlRenderFrameMessage.ZoomedIn(),
                    children: Icon(h, { name: "plus", size: 14 })
                  })
                )
              ),
            h.div
              .class(
                "max-h-[72vh] overflow-auto rounded-lg border border-subtle bg-surface"
              )
              .children(
                h.div
                  .style({
                    transform: `scale(${scale})`,
                    transformOrigin: "top left",
                    width: `${100 / scale}%`
                  })
                  .children(
                    h.iframe
                      .class("block w-full border-0 bg-transparent")
                      .attrs({
                        title: `${artifact.title} (full screen)`,
                        sandbox: "allow-scripts",
                        referrerpolicy: "no-referrer",
                        "data-testid": "html-render-dialog-iframe",
                        srcdoc
                      })
                      .style({
                        height: `${Math.max(420, model.height)}px`
                      })
                  )
              )
          )
        })
      )
  }
})
