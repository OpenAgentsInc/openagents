/**
 * The doc editor in the DOM: a ProseMirror view on the team doc schema, with
 * the image figure, image paste and drop, link paste and the selection menu.
 *
 * `createDocEditor` is framework-free. `DocEditor.ts` mounts it in effect/ui.
 */
import { dropCursor } from "prosemirror-dropcursor"
import { gapCursor } from "prosemirror-gapcursor"
import type { Node as ProseMirrorNode } from "prosemirror-model"
import { NodeSelection, Plugin, PluginKey, Selection, TextSelection, type EditorState } from "prosemirror-state"
import { Decoration, DecorationSet, EditorView, type NodeView } from "prosemirror-view"
import {
  isTeamDocImageMimeType,
  type TeamDocImage,
  type TeamDocStepsSince
} from "@openagentsinc/shared/team-docs.ts"
import { openImageLightbox, type ImageLightboxItem } from "./imageLightbox.ts"
import {
  DOC_REMOTE_META,
  createDocEditorState,
  docCanWrite,
  docMarkActive,
  docSendable,
  insertDocImage,
  linkPasteTransaction,
  receiveDocSteps,
  safeDocHref,
  setDocCanWrite,
  setDocLink,
  toggleDocMark,
  type DocMarkName,
  type DocSendable
} from "./docEditorState.ts"

export interface DocEditorOptions {
  readonly docJson: string
  readonly version: number
  readonly clientId: string
  readonly canWrite: boolean
  readonly images: ReadonlyArray<TeamDocImage>
  /** The accessible name of the page, usually the doc's title. */
  readonly ariaLabel: string
  readonly autoFocus?: boolean | undefined
  /** Called with the steps the server has not confirmed, or null when there are none. */
  readonly onSendable: (sendable: DocSendable | null) => void
  /** The content was replaced or the steps have a gap: load the doc and call `reload`. */
  readonly onReload: () => void
  /** Uploads a pasted or dropped image. `url` shows it before the doc's image list has it. */
  readonly onImageFile: (file: File) => Promise<{ readonly imageId: string; readonly url?: string | undefined }>
  /** An image in the doc has no address yet: refresh the doc's image list. */
  readonly onMissingImage?: ((imageId: string) => void) | undefined
}

export interface DocEditorHandle {
  readonly view: EditorView
  /** Applies a batch from `stepsSince`. Batches may overlap. */
  readonly receive: (batch: TeamDocStepsSince) => void
  readonly setImages: (images: ReadonlyArray<TeamDocImage>) => void
  readonly setCanWrite: (canWrite: boolean) => void
  /** Replaces the whole state with a freshly loaded doc. Unsent steps are dropped. */
  readonly reload: (docJson: string, version: number) => void
  readonly sendable: () => DocSendable | null
  /** Uploads and inserts image files, as a paste does. */
  readonly insertImageFiles: (files: ReadonlyArray<File>, pos?: number | undefined) => void
  readonly focus: () => void
  readonly destroy: () => void
}

// ---------------------------------------------------------------------------
// Images
// ---------------------------------------------------------------------------

interface ImageRegistry {
  readonly urls: Map<string, string>
  readonly views: Set<DocImageView>
  readonly asked: Set<string>
  readonly onMissing: (imageId: string) => void
}

const waitBox = (label: string): HTMLElement => {
  const box = document.createElement("div")
  box.className = "oa-doc-image-wait"
  box.setAttribute("role", "img")
  box.setAttribute("aria-label", label)
  box.setAttribute("contenteditable", "false")
  return box
}

/** `<figure><img><figcaption>`: the address comes from the doc's image list, the caption is edited in place. */
class DocImageView implements NodeView {
  readonly dom: HTMLElement
  private readonly img: HTMLImageElement
  private readonly wait: HTMLElement
  private readonly caption: HTMLElement
  private node: ProseMirrorNode
  private shownUrl = ""
  private readonly view: EditorView
  private readonly getPos: () => number | undefined
  private readonly registry: ImageRegistry

  constructor(
    node: ProseMirrorNode,
    view: EditorView,
    getPos: () => number | undefined,
    registry: ImageRegistry
  ) {
    this.node = node
    this.view = view
    this.getPos = getPos
    this.registry = registry
    this.dom = document.createElement("figure")
    this.dom.className = "oa-doc-figure"
    this.img = document.createElement("img")
    this.img.className = "oa-doc-image"
    this.img.draggable = false
    this.img.title = "Click to zoom"
    this.img.addEventListener("click", (event) => {
      if (this.shownUrl.length === 0) return
      event.preventDefault()
      event.stopPropagation()
      this.openLightbox()
    })
    this.img.addEventListener("error", () => {
      this.dom.setAttribute("data-state", "waiting")
      this.askForUrl()
    })
    this.wait = waitBox("Image")
    this.caption = document.createElement("figcaption")
    this.caption.className = "oa-doc-caption"
    this.caption.setAttribute("data-placeholder", "Caption")
    this.caption.setAttribute("aria-label", "Caption")
    this.caption.addEventListener("input", () => this.commitCaption())
    this.caption.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== "Escape") return
      event.preventDefault()
      const pos = this.getPos()
      if (pos === undefined) return
      const after = Selection.near(this.view.state.doc.resolve(pos + this.node.nodeSize), 1)
      this.view.dispatch(this.view.state.tr.setSelection(after))
      this.view.focus()
    })
    this.caption.addEventListener("paste", (event) => {
      event.preventDefault()
      const text = (event.clipboardData?.getData("text/plain") ?? "").replace(/\s+/g, " ")
      if (text.length > 0) document.execCommand("insertText", false, text)
    })
    this.dom.append(this.img, this.wait, this.caption)
    registry.views.add(this)
    this.sync()
  }

  private openLightbox(): void {
    const items: Array<ImageLightboxItem> = []
    let initialIndex = 0
    const figures = Array.from(this.view.dom.querySelectorAll<HTMLElement>("figure.oa-doc-figure"))
    for (const figure of figures) {
      const imageEl = figure.querySelector<HTMLImageElement>("img.oa-doc-image")
      const src = imageEl?.getAttribute("src") ?? ""
      if (src.length === 0) continue
      if (figure === this.dom) initialIndex = items.length
      const captionEl = figure.querySelector<HTMLElement>("figcaption.oa-doc-caption")
      items.push({
        src,
        alt: imageEl?.alt ?? "",
        caption: captionEl?.textContent?.trim() ?? ""
      })
    }
    if (items.length === 0) {
      items.push({
        src: this.shownUrl,
        alt: this.img.alt,
        caption: String(this.node.attrs["caption"] ?? "")
      })
    }
    openImageLightbox({ items, initialIndex })
  }

  private askForUrl(): void {
    const id = String(this.node.attrs["imageId"])
    if (this.registry.asked.has(id)) return
    this.registry.asked.add(id)
    this.registry.onMissing(id)
  }

  private commitCaption(): void {
    const pos = this.getPos()
    if (pos === undefined || !docCanWrite(this.view.state)) return
    const text = (this.caption.textContent ?? "").replace(/\s+/g, " ").slice(0, 300)
    if (text === String(this.node.attrs["caption"])) return
    this.view.dispatch(this.view.state.tr.setNodeAttribute(pos, "caption", text))
  }

  sync(): void {
    const id = String(this.node.attrs["imageId"])
    const url = this.registry.urls.get(id) ?? ""
    const caption = String(this.node.attrs["caption"])
    const editable = docCanWrite(this.view.state)
    this.dom.setAttribute("data-image-id", id)
    if (url !== this.shownUrl) {
      this.shownUrl = url
      if (url.length > 0) {
        this.img.src = url
        this.dom.setAttribute("data-state", "ready")
      } else {
        this.img.removeAttribute("src")
      }
    }
    if (url.length === 0) {
      this.dom.setAttribute("data-state", "waiting")
      this.askForUrl()
    }
    this.img.alt = String(this.node.attrs["alt"]) || caption
    this.caption.setAttribute("contenteditable", editable ? "true" : "false")
    if (this.caption.textContent !== caption && document.activeElement !== this.caption) {
      this.caption.textContent = caption
    }
  }

  update(node: ProseMirrorNode): boolean {
    if (node.type !== this.node.type) return false
    this.node = node
    this.sync()
    return true
  }

  selectNode(): void {
    this.dom.classList.add("ProseMirror-selectednode")
  }

  deselectNode(): void {
    this.dom.classList.remove("ProseMirror-selectednode")
  }

  stopEvent(event: Event): boolean {
    if (!(event.target instanceof Node)) return false
    if (this.caption.contains(event.target)) return true
    if (event.type === "click" && event.target === this.img && this.shownUrl.length > 0) return true
    return false
  }

  ignoreMutation(): boolean {
    return true
  }

  destroy(): void {
    this.registry.views.delete(this)
  }
}

// ---------------------------------------------------------------------------
// Uploads in flight
// ---------------------------------------------------------------------------

interface UploadAction {
  readonly add?: { readonly id: string; readonly pos: number }
  readonly fail?: { readonly id: string }
  readonly remove?: { readonly id: string }
}

const uploadKey = new PluginKey<DecorationSet>("oaDocUploads")

const uploadsPlugin = (): Plugin => {
  const failed = new Set<string>()
  const boxes = new Map<string, HTMLElement>()
  return new Plugin<DecorationSet>({
    key: uploadKey,
    state: {
      init: () => DecorationSet.empty,
      apply: (tr, current) => {
        let set = current.map(tr.mapping, tr.doc)
        const action = tr.getMeta(uploadKey) as UploadAction | undefined
        const drop = (id: string) => {
          set = set.remove(set.find(undefined, undefined, (spec) => spec["id"] === id))
          failed.delete(id)
          boxes.delete(id)
        }
        if (action?.add !== undefined) {
          const { id, pos } = action.add
          const box = waitBox("Uploading")
          box.textContent = "Uploading"
          boxes.set(id, box)
          set = set.add(tr.doc, [Decoration.widget(pos, box, { id, side: -1, key: id })])
        }
        if (action?.fail !== undefined) {
          failed.add(action.fail.id)
          const box = boxes.get(action.fail.id)
          if (box !== undefined) {
            box.textContent = "Couldn't upload"
            box.setAttribute("aria-label", "Couldn't upload")
            box.setAttribute("data-state", "failed")
          }
        }
        if (action?.remove !== undefined) drop(action.remove.id)
        // A failed upload's note leaves with the next thing the person types.
        if (tr.docChanged && tr.getMeta(DOC_REMOTE_META) !== true && action === undefined) {
          for (const id of [...failed]) drop(id)
        }
        return set
      }
    },
    props: {
      decorations: (state) => uploadKey.getState(state)
    }
  })
}

const imageFilesOf = (data: DataTransfer | null): ReadonlyArray<File> =>
  data === null ? [] : Array.from(data.files).filter((file) => isTeamDocImageMimeType(file.type))

// ---------------------------------------------------------------------------
// The selection menu: bold, italic, code, link
// ---------------------------------------------------------------------------

const svgIcon = (paths: ReadonlyArray<string>): SVGSVGElement => {
  const ns = "http://www.w3.org/2000/svg"
  const svg = document.createElementNS(ns, "svg")
  svg.setAttribute("viewBox", "0 0 24 24")
  svg.setAttribute("width", "14")
  svg.setAttribute("height", "14")
  svg.setAttribute("fill", "none")
  svg.setAttribute("stroke", "currentColor")
  svg.setAttribute("stroke-width", "1.75")
  svg.setAttribute("stroke-linecap", "round")
  svg.setAttribute("stroke-linejoin", "round")
  svg.setAttribute("aria-hidden", "true")
  for (const d of paths) {
    const path = document.createElementNS(ns, "path")
    path.setAttribute("d", d)
    svg.appendChild(path)
  }
  return svg
}

class DocBubble {
  private readonly dom: HTMLElement
  private readonly marks: HTMLElement
  private readonly linkInput: HTMLInputElement
  private readonly buttons = new Map<DocMarkName | "link", HTMLButtonElement>()
  private linking = false
  private readonly view: EditorView
  private readonly host: HTMLElement

  constructor(view: EditorView, host: HTMLElement) {
    this.view = view
    this.host = host
    this.dom = document.createElement("div")
    this.dom.className = "oa-doc-bubble"
    this.dom.setAttribute("role", "toolbar")
    this.dom.setAttribute("aria-label", "Format")
    this.dom.hidden = true
    this.marks = document.createElement("div")
    this.marks.className = "oa-doc-bubble-marks"
    const add = (name: DocMarkName | "link", label: string, content: Node | string) => {
      const button = document.createElement("button")
      button.type = "button"
      button.className = "oa-doc-bubble-btn"
      button.setAttribute("aria-label", label)
      button.setAttribute("data-mark", name)
      button.append(content)
      button.addEventListener("mousedown", (event) => {
        event.preventDefault()
        this.press(name)
      })
      this.buttons.set(name, button)
      this.marks.appendChild(button)
    }
    add("strong", "Bold", "B")
    add("em", "Italic", "I")
    add("code", "Code", svgIcon(["M16 18l6-6-6-6", "M8 6l-6 6 6 6"]))
    add(
      "link",
      "Link",
      svgIcon([
        "M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71",
        "M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"
      ])
    )
    this.linkInput = document.createElement("input")
    this.linkInput.type = "url"
    this.linkInput.className = "oa-doc-bubble-link"
    this.linkInput.placeholder = "Link"
    this.linkInput.setAttribute("aria-label", "Link address")
    this.linkInput.hidden = true
    this.linkInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault()
        const value = this.linkInput.value.trim()
        if (value.length > 0) setDocLink(value)(this.view.state, this.view.dispatch)
        this.endLinking()
      } else if (event.key === "Escape") {
        event.preventDefault()
        this.endLinking()
      }
    })
    this.linkInput.addEventListener("blur", () => {
      if (this.linking) this.endLinking(false)
    })
    this.dom.append(this.marks, this.linkInput)
    host.appendChild(this.dom)
    view.dom.addEventListener("blur", this.onBlur)
    view.dom.addEventListener("focus", this.onFocus)
  }

  private readonly onBlur = () => {
    queueMicrotask(() => {
      if (!this.linking) this.dom.hidden = true
    })
  }

  private readonly onFocus = () => this.update()

  private press(name: DocMarkName | "link"): void {
    if (name !== "link") {
      toggleDocMark(name)(this.view.state, this.view.dispatch)
      return
    }
    if (docMarkActive(this.view.state, "link")) {
      setDocLink(null)(this.view.state, this.view.dispatch)
      return
    }
    this.linking = true
    this.marks.hidden = true
    this.linkInput.hidden = false
    this.linkInput.value = ""
    this.linkInput.focus()
  }

  private endLinking(refocus = true): void {
    this.linking = false
    this.linkInput.hidden = true
    this.marks.hidden = false
    if (refocus) this.view.focus()
    else this.dom.hidden = true
  }

  update(): void {
    if (this.linking) return
    const state = this.view.state
    const { selection } = state
    const show =
      selection instanceof TextSelection &&
      !selection.empty &&
      docCanWrite(state) &&
      !selection.$from.parent.type.spec.code &&
      this.view.hasFocus()
    if (!show) {
      this.dom.hidden = true
      return
    }
    for (const [name, button] of this.buttons) {
      button.setAttribute("aria-pressed", docMarkActive(state, name) ? "true" : "false")
    }
    this.dom.hidden = false
    const start = this.view.coordsAtPos(selection.from)
    const end = this.view.coordsAtPos(selection.to)
    const hostBox = this.host.getBoundingClientRect()
    const width = this.dom.offsetWidth
    const height = this.dom.offsetHeight
    const center = (Math.min(start.left, end.left) + Math.max(start.right, end.right)) / 2 - hostBox.left
    const left = Math.max(0, Math.min(hostBox.width - width, center - width / 2))
    const above = Math.min(start.top, end.top) - hostBox.top - height - 8
    const top = above >= 0 || hostBox.top + above >= 0 ? above : Math.max(start.bottom, end.bottom) - hostBox.top + 8
    this.dom.style.left = `${Math.round(left)}px`
    this.dom.style.top = `${Math.round(top)}px`
  }

  destroy(): void {
    this.view.dom.removeEventListener("blur", this.onBlur)
    this.view.dom.removeEventListener("focus", this.onFocus)
    this.dom.remove()
  }
}

// ---------------------------------------------------------------------------
// The editor
// ---------------------------------------------------------------------------

/** One quiet line in an empty doc. */
const emptyHint = (): Plugin =>
  new Plugin({
    props: {
      decorations: (state) => {
        const first = state.doc.firstChild
        if (!docCanWrite(state) || state.doc.childCount !== 1 || first === null) return null
        if (first.type.name !== "paragraph" || first.content.size !== 0) return null
        return DecorationSet.create(state.doc, [
          Decoration.node(0, first.nodeSize, { class: "oa-doc-empty", "data-placeholder": "Start writing" })
        ])
      }
    }
  })

export const createDocEditor = (host: HTMLElement, options: DocEditorOptions): DocEditorHandle => {
  let uploadSeq = 0
  let lastSent = ""
  const registry: ImageRegistry = {
    urls: new Map(options.images.map((image) => [image.imageId, image.url])),
    views: new Set(),
    asked: new Set(),
    onMissing: (imageId) => options.onMissingImage?.(imageId)
  }

  const insertImageFiles = (files: ReadonlyArray<File>, pos?: number | undefined): void => {
    if (!docCanWrite(view.state)) return
    for (const file of files) {
      if (!isTeamDocImageMimeType(file.type)) continue
      uploadSeq += 1
      const id = `upload-${uploadSeq}`
      view.dispatch(
        view.state.tr.setMeta(uploadKey, { add: { id, pos: pos ?? view.state.selection.from } } satisfies UploadAction)
      )
      options.onImageFile(file).then(
        ({ imageId, url }) => {
          if (view.isDestroyed) return
          if (url !== undefined) registry.urls.set(imageId, url)
          const found = uploadKey.getState(view.state)?.find(undefined, undefined, (spec) => spec["id"] === id)[0]
          const tr = insertDocImage(view.state, { imageId, alt: file.name }, found?.from)
          view.dispatch(tr.setMeta(uploadKey, { remove: { id } } satisfies UploadAction))
        },
        () => {
          if (view.isDestroyed) return
          view.dispatch(view.state.tr.setMeta(uploadKey, { fail: { id } } satisfies UploadAction))
        }
      )
    }
  }

  const pasteAndClicks = new Plugin({
    props: {
      handlePaste: (current, event) => {
        const files = imageFilesOf(event.clipboardData)
        if (files.length > 0) {
          insertImageFiles(files)
          return true
        }
        const text = event.clipboardData?.getData("text/plain") ?? ""
        const tr = linkPasteTransaction(current.state, text)
        if (tr === null) return false
        current.dispatch(tr)
        return true
      },
      handleDrop: (current, event, _slice, moved) => {
        if (moved) return false
        const files = imageFilesOf(event.dataTransfer)
        if (files.length === 0) return false
        event.preventDefault()
        const at = current.posAtCoords({ left: event.clientX, top: event.clientY })
        insertImageFiles(files, at?.pos)
        return true
      },
      handleClick: (current, pos, event) => {
        if (!current.editable || !(event.metaKey || event.ctrlKey)) return false
        const mark = current.state.doc.resolve(pos).marks().find((item) => item.type.name === "link")
        const href = safeDocHref(mark?.attrs["href"])
        if (href === null) return false
        window.open(href, "_blank", "noopener,noreferrer")
        return true
      }
    }
  })

  const viewPlugins: ReadonlyArray<Plugin> = [
    pasteAndClicks,
    uploadsPlugin(),
    emptyHint(),
    dropCursor({ width: 2, color: "currentColor" }),
    gapCursor(),
    new Plugin({ view: (current) => new DocBubble(current, host) })
  ]

  const makeState = (docJson: string, version: number, canWrite: boolean): EditorState =>
    createDocEditorState({ docJson, version, clientId: options.clientId, canWrite, plugins: viewPlugins })

  const emitSendable = (): void => {
    const sendable = docSendable(view.state)
    const signature = sendable === null ? "" : `${sendable.version}:${sendable.steps.length}:${sendable.steps.at(-1) ?? ""}`
    if (signature === lastSent) return
    lastSent = signature
    options.onSendable(sendable)
  }

  const view: EditorView = new EditorView(host, {
    state: makeState(options.docJson, options.version, options.canWrite),
    attributes: (state) => ({
      class: "oa-doc-content",
      role: "textbox",
      "aria-multiline": "true",
      "aria-label": options.ariaLabel,
      "aria-readonly": docCanWrite(state) ? "false" : "true",
      spellcheck: "true"
    }),
    nodeViews: {
      image: (node, current, getPos) => new DocImageView(node, current, getPos, registry)
    },
    markViews: {
      link: (mark) => {
        const anchor = document.createElement("a")
        const href = safeDocHref(mark.attrs["href"])
        if (href !== null) {
          anchor.href = href
          anchor.target = "_blank"
          anchor.rel = "noopener noreferrer"
        }
        return { dom: anchor }
      }
    },
    dispatchTransaction: (tr) => {
      if (view.isDestroyed) return
      view.updateState(view.state.apply(tr))
      if (tr.docChanged || tr.getMeta(DOC_REMOTE_META) === true) emitSendable()
    }
  })

  if (options.autoFocus === true) {
    queueMicrotask(() => {
      if (!view.isDestroyed) view.focus()
    })
  }

  return {
    view,
    receive: (batch) => {
      if (view.isDestroyed) return
      const result = receiveDocSteps(view.state, batch)
      if (result._tag === "applied") view.dispatch(result.tr)
      else if (result._tag === "reload") options.onReload()
    },
    setImages: (images) => {
      for (const image of images) {
        if (registry.urls.get(image.imageId) !== image.url) registry.asked.delete(image.imageId)
        registry.urls.set(image.imageId, image.url)
      }
      for (const imageView of registry.views) imageView.sync()
    },
    setCanWrite: (canWrite) => {
      if (view.isDestroyed || docCanWrite(view.state) === canWrite) return
      view.dispatch(setDocCanWrite(view.state, canWrite))
      for (const imageView of registry.views) imageView.sync()
    },
    reload: (docJson, version) => {
      if (view.isDestroyed) return
      view.updateState(makeState(docJson, version, docCanWrite(view.state)))
      emitSendable()
    },
    sendable: () => docSendable(view.state),
    insertImageFiles,
    focus: () => view.focus(),
    destroy: () => {
      if (!view.isDestroyed) view.destroy()
    }
  }
}

/** The selection a test or a story sets: the whole node at `pos`. */
export const selectDocNode = (view: EditorView, pos: number): void => {
  view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, pos)))
}
