/**
 * The doc editor as an effect/ui view (docs/team-docs/README.md).
 *
 * `DocEditor` renders the page statically, so a server render, a test host
 * and the first paint all show the content, then mounts ProseMirror over it
 * in a browser. The host owns the network: it passes the steps it receives
 * as args and gets what the editor wants to send as events.
 */
import { Mount } from "effect/ui"
import type { Html } from "effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import type { TeamDocImage, TeamDocStep } from "@openagentsinc/shared/team-docs.ts"
import { safeDocHref } from "./docEditorState.ts"
import { createDocEditor } from "./docEditorView.ts"
import type { UiSlot } from "../types.ts"

export const DocImageArg = Schema.Struct({
  imageId: Schema.String,
  url: Schema.String,
  mimeType: Schema.String
})

export const DocStepArg = Schema.Struct({
  version: Schema.Number,
  stepJson: Schema.String,
  clientId: Schema.String
})

/** How an upload the editor asked for ended. */
export const DocUploadResult = Schema.Struct({
  uploadId: Schema.String,
  /** Null when the upload failed. */
  imageId: Schema.NullOr(Schema.String),
  url: Schema.NullOr(Schema.String)
})
export type DocUploadResult = typeof DocUploadResult.Type

export type DocEditorEvent =
  /** ProseMirror is up. The static render is no longer shown. */
  | { readonly _tag: "Ready" }
  /** Steps the server has not confirmed. Push them, one push at a time. */
  | {
    readonly _tag: "Sendable"
    readonly version: number
    readonly steps: ReadonlyArray<string>
    readonly clientId: string
  }
  /** Every step is confirmed. */
  | { readonly _tag: "Settled" }
  /** Load the doc again and raise `loadNonce`. */
  | { readonly _tag: "NeedsReload" }
  /** Upload `file`, then answer in `uploads` with the same `uploadId`. */
  | { readonly _tag: "ImageFile"; readonly uploadId: string; readonly file: File }
  /** The doc uses an image the image list doesn't have. */
  | { readonly _tag: "MissingImage"; readonly imageId: string }

const newClientId = (): string =>
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `client-${Math.random().toString(36).slice(2)}`

export const AttachDocEditor = Mount.makeStream(
  "oa-docs/DocEditor",
  {
    args: {
      docJson: Schema.String,
      version: Schema.Number,
      /** Raise it to replace the editor's content with `docJson` at `version`. */
      loadNonce: Schema.Number,
      canWrite: Schema.Boolean,
      images: Schema.Array(DocImageArg),
      /** The newest batch from `stepsSince`. Batches may overlap. */
      remoteVersion: Schema.Number,
      remoteSteps: Schema.Array(DocStepArg),
      uploads: Schema.Array(DocUploadResult),
      ariaLabel: Schema.String,
      autoFocus: Schema.Boolean
    }
  },
  (host: HTMLElement, initial, changes) =>
    Stream.callback<DocEditorEvent>((queue) =>
      Effect.gen(function*() {
        if (typeof document === "undefined") return
        let args = initial
        let uploadSeq = 0
        const clientId = newClientId()
        const waiting = new Map<
          string,
          {
            readonly resolve: (value: { imageId: string; url?: string | undefined }) => void
            readonly reject: (reason: Error) => void
          }
        >()
        const settleUploads = (results: ReadonlyArray<DocUploadResult>) => {
          for (const result of results) {
            const pending = waiting.get(result.uploadId)
            if (pending === undefined) continue
            waiting.delete(result.uploadId)
            if (result.imageId === null) pending.reject(new Error("upload failed"))
            else pending.resolve({ imageId: result.imageId, ...(result.url !== null ? { url: result.url } : {}) })
          }
        }

        host.textContent = ""
        const editor = createDocEditor(host, {
          docJson: initial.docJson,
          version: initial.version,
          clientId,
          canWrite: initial.canWrite,
          images: initial.images,
          ariaLabel: initial.ariaLabel,
          autoFocus: initial.autoFocus,
          onSendable: (sendable) =>
            Queue.offerUnsafe(
              queue,
              sendable === null ? { _tag: "Settled" } : { _tag: "Sendable", ...sendable }
            ),
          onReload: () => Queue.offerUnsafe(queue, { _tag: "NeedsReload" }),
          onImageFile: (file) =>
            new Promise((resolve, reject) => {
              uploadSeq += 1
              const uploadId = `${clientId}:${uploadSeq}`
              waiting.set(uploadId, { resolve, reject })
              Queue.offerUnsafe(queue, { _tag: "ImageFile", uploadId, file })
            }),
          onMissingImage: (imageId) => Queue.offerUnsafe(queue, { _tag: "MissingImage", imageId })
        })
        host.setAttribute("data-pm-mounted", "true")
        Queue.offerUnsafe(queue, { _tag: "Ready" })
        editor.receive({ version: initial.remoteVersion, steps: initial.remoteSteps })

        yield* Effect.forkScoped(
          Stream.runForEach(changes, (next) =>
            Effect.sync(() => {
              const prev = args
              args = next
              if (next.loadNonce !== prev.loadNonce) editor.reload(next.docJson, next.version)
              if (next.canWrite !== prev.canWrite) editor.setCanWrite(next.canWrite)
              if (next.images !== prev.images) editor.setImages(next.images)
              if (next.ariaLabel !== prev.ariaLabel) editor.view.dom.setAttribute("aria-label", next.ariaLabel)
              settleUploads(next.uploads)
              editor.receive({ version: next.remoteVersion, steps: next.remoteSteps })
            })
          )
        )

        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            for (const pending of waiting.values()) pending.reject(new Error("closed"))
            waiting.clear()
            editor.destroy()
            host.removeAttribute("data-pm-mounted")
          })
        )
      })
    )
)

// ---------------------------------------------------------------------------
// Static render: the same markup as the editor, without ProseMirror
// ---------------------------------------------------------------------------

interface DocJsonMark {
  readonly type?: string
  readonly attrs?: Readonly<Record<string, unknown>>
}

interface DocJsonNode {
  readonly type?: string
  readonly attrs?: Readonly<Record<string, unknown>>
  readonly content?: ReadonlyArray<DocJsonNode>
  readonly text?: string
  readonly marks?: ReadonlyArray<DocJsonMark>
}

const parseDocJson = (docJson: string): DocJsonNode => {
  try {
    const parsed: unknown = JSON.parse(docJson)
    return typeof parsed === "object" && parsed !== null ? (parsed as DocJsonNode) : {}
  } catch {
    return {}
  }
}

const staticText = <Msg>(h: Html.H<Msg>, node: DocJsonNode): UiSlot<Msg> => {
  let out: UiSlot<Msg> = node.text ?? ""
  for (const mark of node.marks ?? []) {
    if (mark.type === "strong") out = h.strong.children(out)
    else if (mark.type === "em") out = h.em.children(out)
    else if (mark.type === "code") out = h.code.children(out)
    else if (mark.type === "link") {
      const href = safeDocHref(mark.attrs?.["href"])
      out = h.a
        .attrs(href !== null ? { href, target: "_blank", rel: "noopener noreferrer" } : {})
        .children(out)
    }
  }
  return out
}

const staticNodes = <Msg>(
  h: Html.H<Msg>,
  nodes: ReadonlyArray<DocJsonNode> | undefined,
  urls: ReadonlyMap<string, string>,
  path: string
): ReadonlyArray<UiSlot<Msg>> =>
  (nodes ?? []).map((node, index): UiSlot<Msg> => {
    const key = `${path}${index}`
    const inner = () => staticNodes(h, node.content, urls, `${key}.`)
    switch (node.type) {
      case "text":
        return staticText(h, node)
      case "hard_break":
        return h.br.key(key)
      case "paragraph":
        return h.p.key(key).children(...inner())
      case "heading": {
        const level = Number(node.attrs?.["level"])
        return (level === 3 ? h.h3 : level === 2 ? h.h2 : h.h1).key(key).children(...inner())
      }
      case "blockquote":
        return h.blockquote.key(key).children(...inner())
      case "code_block":
        return h.pre.key(key).children(h.code.children(...inner()))
      case "horizontal_rule":
        return h.hr.key(key)
      case "bullet_list":
        return h.ul.key(key).children(...inner())
      case "ordered_list":
        return h.ol
          .key(key)
          .attrs({ start: Number(node.attrs?.["order"]) > 1 ? String(node.attrs?.["order"]) : undefined })
          .children(...inner())
      case "list_item":
        return h.li.key(key).children(...inner())
      case "image": {
        const imageId = String(node.attrs?.["imageId"] ?? "")
        const caption = String(node.attrs?.["caption"] ?? "")
        const url = urls.get(imageId)
        return h.figure
          .key(key)
          .class("oa-doc-figure")
          .attrs({ "data-image-id": imageId, "data-state": url !== undefined ? "ready" : "waiting" })
          .children(
            url !== undefined
              ? h.img.class("oa-doc-image").attrs({ src: url, alt: String(node.attrs?.["alt"] ?? "") || caption })
              : h.div.class("oa-doc-image-wait").attrs({ role: "img", "aria-label": "Image" }),
            caption.length > 0 ? h.figcaption.class("oa-doc-caption").children(caption) : null
          )
      }
      default:
        return null
    }
  })

export interface DocStaticOptions {
  readonly docJson: string
  readonly images: ReadonlyArray<TeamDocImage>
  readonly className?: string | undefined
}

/** A doc as plain markup: what a reader, a server render and a test see. */
export const DocStatic = <Msg>(h: Html.H<Msg>, options: DocStaticOptions) => {
  const urls = new Map(options.images.map((image) => [image.imageId, image.url]))
  return h.div
    .class(options.className ? `oa-doc-content ${options.className}` : "oa-doc-content")
    .attrs({ "data-static": "true" })
    .children(...staticNodes(h, parseDocJson(options.docJson).content, urls, "n"))
}

// ---------------------------------------------------------------------------
// The view
// ---------------------------------------------------------------------------

export interface DocEditorViewOptions<Msg> {
  /** Unique per open doc: a new key mounts a new editor. */
  readonly key: string
  readonly docJson: string
  readonly version: number
  readonly loadNonce?: number | undefined
  readonly canWrite: boolean
  readonly images: ReadonlyArray<TeamDocImage>
  readonly remoteVersion?: number | undefined
  readonly remoteSteps?: ReadonlyArray<TeamDocStep> | undefined
  readonly uploads?: ReadonlyArray<DocUploadResult> | undefined
  /** The accessible name of the page, usually the doc's title. */
  readonly ariaLabel: string
  readonly autoFocus?: boolean | undefined
  /** Off once the editor reports `Ready`, to skip rendering the page twice. */
  readonly showStatic?: boolean | undefined
  readonly testId?: string | undefined
  readonly onEvent: (event: DocEditorEvent) => Msg
}

export const DocEditor = <Msg>(h: Html.H<Msg>, options: DocEditorViewOptions<Msg>) =>
  h.div
    .key(options.key)
    .class("oa-doc-editor")
    .attrs({
      "data-read-only": options.canWrite ? undefined : "true",
      "data-testid": options.testId
    })
    .children(
      h.div
        .key("doc-editor-host")
        .class("oa-doc-editor-host")
        .onMount(
          AttachDocEditor({
            docJson: options.docJson,
            version: options.version,
            loadNonce: options.loadNonce ?? 0,
            canWrite: options.canWrite,
            images: [...options.images],
            remoteVersion: options.remoteVersion ?? options.version,
            remoteSteps: [...(options.remoteSteps ?? [])],
            uploads: [...(options.uploads ?? [])],
            ariaLabel: options.ariaLabel,
            autoFocus: options.autoFocus === true
          }).pipe(Mount.map((event) => options.onEvent(event)))
        ),
      options.showStatic === false
        ? null
        : DocStatic(h, {
          docJson: options.docJson,
          images: options.images,
          className: "oa-doc-static"
        })
    )
