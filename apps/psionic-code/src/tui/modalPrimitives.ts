/**
 * Layer 7 — Shared Leaf Modal Contracts for Wave 1 & Wave 3 Interactive TUI Overlays.
 *
 * Defines stable, OpenTUI-friendly modal stack, key-handling, action-hint, and
 * tabbed-frame interfaces so leaf modal modules (`trustDialog`, `rewindModal`,
 * `planApprovalModal`, `questionModal`, `permissionsModal`, `tasksModal`,
 * `diffModal`, `contextModal`, `doctorModal`, `mcpManagerModal`, etc.) compile
 * cleanly against a shared contract without editing `chatApp.ts`.
 */
import { BoxRenderable, type CliRenderer, type KeyEvent, type Renderable } from "@opentui/core"
import type { PsionicThemeTokens } from "./theme.ts"

export const MODAL_OVERLAY_Z_INDEX = 3000

export type ModalOverlayPriority = "blocking" | "modal" | "sheet" | "popover"

export interface ModalActionHint {
  readonly key: string
  readonly label: string
  readonly emphasized?: boolean | undefined
}

export interface ModalTabSpec<TTabId extends string = string> {
  readonly id: TTabId
  readonly label: string
  readonly badge?: string | undefined
  readonly disabled?: boolean | undefined
}

export interface TabbedModalFrame<TTabId extends string = string> {
  readonly title: string
  readonly subtitle?: string | undefined
  readonly tabs: ReadonlyArray<ModalTabSpec<TTabId>>
  readonly activeTabId: TTabId
  readonly hints: ReadonlyArray<ModalActionHint>
  readonly width?: number | undefined
  readonly height?: number | undefined
  readonly scrollOffset?: number | undefined
}

export type ModalKeyResult<TResult = unknown> =
  | { readonly handled: false }
  | { readonly handled: true; readonly close?: false | undefined; readonly redraw?: boolean | undefined }
  | { readonly handled: true; readonly close: true; readonly result?: TResult | undefined }

export type ModalKeyInput = Pick<
  KeyEvent,
  "name" | "sequence" | "ctrl" | "meta" | "shift"
> & {
  readonly raw?: string | undefined
}

export interface ModalOverlayDescriptor<TState = unknown, TResult = unknown> {
  readonly id: string
  readonly kind: string
  readonly title: string
  readonly priority: ModalOverlayPriority
  /** If true, Esc / click-outside cannot dismiss the modal (e.g. Workspace Trust gate). */
  readonly dismissible: boolean
  readonly getState: () => TState
  readonly handleKey: (key: ModalKeyInput) => ModalKeyResult<TResult>
  readonly onClose?: ((result: TResult | undefined) => void) | undefined
  readonly onResize?: ((cols: number, rows: number) => void) | undefined
}

export interface ModalStackEntry {
  readonly descriptor: ModalOverlayDescriptor<unknown, unknown>
  readonly openedAt: number
}

export interface ModalStackControllerOptions {
  readonly renderer?: CliRenderer | undefined
  readonly onOpenStateChange?: ((open: boolean) => void) | undefined
}

export interface ModalStackController {
  readonly attachRenderer: (renderer: CliRenderer | undefined) => void
  readonly push: <TState, TResult>(
    descriptor: ModalOverlayDescriptor<TState, TResult>
  ) => void
  readonly pop: (result?: unknown) => ModalStackEntry | undefined
  readonly closeById: (id: string, result?: unknown) => boolean
  readonly clear: () => void
  readonly top: () => ModalStackEntry | undefined
  readonly list: () => ReadonlyArray<ModalStackEntry>
  readonly isOpen: () => boolean
  readonly hasBlocking: () => boolean
  readonly dispatchKey: (key: ModalKeyInput) => ModalKeyResult
  readonly notifyResize: (cols: number, rows: number) => void
}

const PRIORITY_ORDER: Readonly<Record<ModalOverlayPriority, number>> = {
  popover: 0,
  sheet: 1,
  modal: 2,
  blocking: 3
}

function isRenderableMountedInRoot(root: Renderable, candidate: Renderable): boolean {
  if (candidate.isDestroyed) return false
  for (const child of root.getChildren()) {
    if (child === candidate) return true
    if ("getChildren" in child && isRenderableMountedInRoot(child, candidate)) return true
  }
  return false
}

/**
 * Suppress hardware terminal cursor bleed when a modal overlay covers the physical cursor cell.
 */
export function suppressModalCursorBleed(
  renderer: CliRenderer,
  box: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
): void {
  const cursor = renderer.getCursorState()
  const x = cursor.x - 1
  const y = cursor.y - 1
  if (
    !cursor.visible ||
    x < box.x ||
    x >= box.x + box.width ||
    y < box.y ||
    y >= box.y + box.height
  ) {
    return
  }
  renderer.setCursorPosition(cursor.x, cursor.y, false)
}

/**
 * Configure an OpenTUI `BoxRenderable` as a `position: "absolute"` `zIndex: 3000` modal
 * overlay container with `renderAfter` hardware-cursor bleed suppression.
 */
export function configureModalOverlayContainer(
  renderer: CliRenderer,
  container: BoxRenderable,
  theme?: PsionicThemeTokens,
  options?: {
    readonly absolute?: boolean | undefined
    readonly top?: number | undefined
    readonly left?: number | undefined
    readonly right?: number | undefined
  }
): BoxRenderable {
  container.zIndex = MODAL_OVERLAY_Z_INDEX
  if (options?.absolute !== false) {
    container.position = "absolute"
    container.top = options?.top ?? 1
    container.left = options?.left ?? 2
    container.right = options?.right ?? 2
  }
  if (theme) {
    container.backgroundColor = theme.surface.ground
  }
  container.renderAfter = function renderAfterModalOverlay() {
    suppressModalCursorBleed(renderer, this)
  }
  return container
}

/**
 * Create a floating `position: "absolute"` `zIndex: 3000` modal overlay container mounted
 * onto `host` (defaults to `renderer.root`) so opening/closing modals causes zero `scrollBox`
 * layout reflows and preserves exact transcript scroll offset.
 */
export function createModalOverlayContainer(
  renderer: CliRenderer,
  theme?: PsionicThemeTokens,
  options?: {
    readonly host?: BoxRenderable | undefined
    readonly id?: string | undefined
    readonly top?: number | undefined
    readonly left?: number | undefined
    readonly right?: number | undefined
  }
): BoxRenderable {
  const box = new BoxRenderable(renderer, {
    id: options?.id ?? "psionic-modal-z-overlay",
    position: "absolute",
    zIndex: MODAL_OVERLAY_Z_INDEX,
    top: options?.top ?? 1,
    left: options?.left ?? 2,
    right: options?.right ?? 2,
    visible: false,
    flexDirection: "column",
    ...(theme ? { backgroundColor: theme.surface.ground } : {}),
    renderAfter() {
      suppressModalCursorBleed(renderer, this)
    }
  })
  const host = options?.host ?? renderer.root
  host.add(box)
  return box
}

/**
 * Create a lightweight, deterministic modal stack controller ordered by priority
 * (`blocking` > `modal` > `sheet` > `popover`, LIFO within equal priority) with
 * automatic `renderer.currentFocusedRenderable` save/restore on open/close.
 */
export function createModalStackController(
  options?: ModalStackControllerOptions
): ModalStackController {
  const stack: Array<ModalStackEntry> = []
  let attachedRenderer: CliRenderer | undefined = options?.renderer
  let savedFocus: Renderable | null = null

  const captureFocusBeforeFirstOpen = (): void => {
    if (!attachedRenderer || attachedRenderer.isDestroyed) return
    const current = attachedRenderer.currentFocusedRenderable
    if (current && !current.isDestroyed) {
      savedFocus = current
      current.blur()
    } else {
      savedFocus = null
    }
  }

  const restoreFocusWhenStackEmpty = (): void => {
    if (stack.length > 0) return
    const target = savedFocus
    savedFocus = null
    if (!target || target.isDestroyed) return
    if (!attachedRenderer || attachedRenderer.isDestroyed) return
    if (!isRenderableMountedInRoot(attachedRenderer.root, target)) return
    target.focus()
  }

  const sortStack = (): void => {
    stack.sort(
      (a, b) =>
        PRIORITY_ORDER[a.descriptor.priority] - PRIORITY_ORDER[b.descriptor.priority] ||
        a.openedAt - b.openedAt
    )
  }

  let seq = 0

  return {
    attachRenderer(renderer: CliRenderer | undefined): void {
      attachedRenderer = renderer
    },

    push<TState, TResult>(descriptor: ModalOverlayDescriptor<TState, TResult>): void {
      const wasEmpty = stack.length === 0
      if (wasEmpty) {
        captureFocusBeforeFirstOpen()
      }
      const existingIdx = stack.findIndex((entry) => entry.descriptor.id === descriptor.id)
      if (existingIdx !== -1) {
        stack.splice(existingIdx, 1)
      }
      seq += 1
      stack.push({
        descriptor: descriptor as ModalOverlayDescriptor<unknown, unknown>,
        openedAt: seq
      })
      sortStack()
      if (wasEmpty) options?.onOpenStateChange?.(true)
    },

    pop(result?: unknown): ModalStackEntry | undefined {
      const removed = stack.pop()
      if (removed) {
        removed.descriptor.onClose?.(result)
        if (stack.length === 0) {
          restoreFocusWhenStackEmpty()
          options?.onOpenStateChange?.(false)
        }
      }
      return removed
    },

    closeById(id: string, result?: unknown): boolean {
      const idx = stack.findIndex((entry) => entry.descriptor.id === id)
      if (idx === -1) return false
      const [removed] = stack.splice(idx, 1)
      removed?.descriptor.onClose?.(result)
      if (stack.length === 0) {
        restoreFocusWhenStackEmpty()
        options?.onOpenStateChange?.(false)
      }
      return true
    },

    clear(): void {
      const hadAny = stack.length > 0
      while (stack.length > 0) {
        const removed = stack.pop()
        removed?.descriptor.onClose?.(undefined)
      }
      if (hadAny) {
        restoreFocusWhenStackEmpty()
        options?.onOpenStateChange?.(false)
      }
    },

    top(): ModalStackEntry | undefined {
      return stack.length > 0 ? stack[stack.length - 1] : undefined
    },

    list(): ReadonlyArray<ModalStackEntry> {
      return [...stack]
    },

    isOpen(): boolean {
      return stack.length > 0
    },

    hasBlocking(): boolean {
      return stack.some((entry) => entry.descriptor.priority === "blocking")
    },

    dispatchKey(key: ModalKeyInput): ModalKeyResult {
      const current = stack.length > 0 ? stack[stack.length - 1] : undefined
      if (!current) return { handled: false }
      const outcome = current.descriptor.handleKey(key)
      if (outcome.handled && outcome.close) {
        const idx = stack.indexOf(current)
        if (idx !== -1) {
          stack.splice(idx, 1)
        }
        current.descriptor.onClose?.(outcome.result)
        if (stack.length === 0) {
          restoreFocusWhenStackEmpty()
          options?.onOpenStateChange?.(false)
        }
        return outcome
      }
      if (!outcome.handled && key.name === "escape" && current.descriptor.dismissible) {
        const idx = stack.indexOf(current)
        if (idx !== -1) {
          stack.splice(idx, 1)
        }
        current.descriptor.onClose?.(undefined)
        if (stack.length === 0) {
          restoreFocusWhenStackEmpty()
          options?.onOpenStateChange?.(false)
        }
        return { handled: true, close: true, result: undefined }
      }
      return outcome
    },

    notifyResize(cols: number, rows: number): void {
      for (const entry of stack) {
        entry.descriptor.onResize?.(cols, rows)
      }
    }
  }
}

/**
 * Cycle to the next or previous enabled tab in a `TabbedModalFrame`.
 */
export function cycleModalTab<TTabId extends string>(
  tabs: ReadonlyArray<ModalTabSpec<TTabId>>,
  currentId: TTabId,
  direction: 1 | -1
): TTabId {
  const enabled = tabs.filter((tab) => !tab.disabled)
  if (enabled.length === 0) return currentId
  const idx = enabled.findIndex((tab) => tab.id === currentId)
  if (idx === -1) return enabled[0]!.id
  const nextIdx = (idx + direction + enabled.length) % enabled.length
  return enabled[nextIdx]!.id
}

/**
 * Format footer action hints into a compact single-line status bar string.
 */
export function formatModalActionHints(hints: ReadonlyArray<ModalActionHint>): string {
  return hints.map((hint) => `${hint.key} ${hint.label}`).join(" · ")
}
