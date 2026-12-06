// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception — Agent Q Phase Q2 @effect/ui typed SlotMap registry)
/**
 * Agent Q Full-Stack `@effect/ui` Slot Registry (`packages/ui/src/slots/SlotRegistry.ts`).
 *
 * Implements `docs/agent-q/MASTER_SPEC.md` §4.5 `q.ui.slots`:
 * - Supports all four slot composition modes (`single`, `list`, `keyed`, `chain`) across all
 *   three context scopes (`root`, `session-maybe`, `session`).
 * - Every `register*` call returns a reversible `() => void` disposer so enabling/disabling a
 *   `q.*` plugin mounts and unmounts its UI views atomically without leaking DOM or listeners.
 */

export type QSlotMode = "single" | "list" | "keyed" | "chain"
export type QSlotContextScope = "root" | "session-maybe" | "session"

export interface QConversationHeaderActionItem {
  readonly id: string
  readonly label: string
  readonly icon?: string | undefined
  readonly order?: number | undefined
  readonly onSelect: (ctx: { readonly sessionId?: string | undefined }) => void
}

export interface QComposerControlItem {
  readonly id: string
  readonly label: string
  readonly badge?: string | undefined
  readonly order?: number | undefined
}

export interface QToolCallViewRenderer<Props = Readonly<Record<string, unknown>>, Rendered = unknown> {
  readonly toolName: string
  readonly render: (props: Props, ctx: { readonly sessionId: string }) => Rendered
}

export interface QRightSidebarTabItem<Rendered = unknown> {
  readonly id: string
  readonly title: string
  readonly badge?: string | undefined
  readonly order?: number | undefined
  readonly render: (ctx: { readonly sessionId?: string | undefined }) => Rendered
}

export interface QHudTelemetrySnapshot {
  readonly activeModel: string
  readonly costLabel: string
  readonly statusBadge?: string | undefined
  readonly classEReceiptsVerified?: number | undefined
  readonly taintState?: "clean" | "tainted" | undefined
}

export type QHudTelemetryTransform = (
  current: QHudTelemetrySnapshot,
  ctx: { readonly sessionId?: string | undefined }
) => QHudTelemetrySnapshot

export interface QCanonicalSlotMap {
  readonly "conversation.header.actions": {
    readonly mode: "list"
    readonly scope: "session-maybe"
    readonly value: QConversationHeaderActionItem
  }
  readonly "composer.controls": {
    readonly mode: "list"
    readonly scope: "session-maybe"
    readonly value: QComposerControlItem
  }
  readonly "tool.call.view": {
    readonly mode: "keyed"
    readonly scope: "session"
    readonly value: QToolCallViewRenderer
  }
  readonly "sidebar.right.tab": {
    readonly mode: "list"
    readonly scope: "session-maybe"
    readonly value: QRightSidebarTabItem
  }
  readonly "hud.telemetry": {
    readonly mode: "chain"
    readonly scope: "root"
    readonly value: QHudTelemetryTransform
  }
  readonly "banner.root": {
    readonly mode: "single"
    readonly scope: "root"
    readonly value: { readonly id: string; readonly text: string }
  }
}

export type QSlotId = keyof QCanonicalSlotMap

interface InternalEntry<T> {
  readonly token: symbol
  readonly pluginId: string
  readonly key?: string | undefined
  readonly order: number
  readonly value: T
}

export class QSlotRegistry {
  private readonly entries = new Map<QSlotId, Array<InternalEntry<unknown>>>()
  private readonly listeners = new Set<(changedSlot: QSlotId) => void>()

  subscribe(listener: (changedSlot: QSlotId) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private notify(slotId: QSlotId): void {
    for (const fn of this.listeners) {
      try {
        fn(slotId)
      } catch {
        // Isolate UI observer errors.
      }
    }
  }

  private insertEntry<K extends QSlotId>(
    slotId: K,
    pluginId: string,
    value: QCanonicalSlotMap[K]["value"],
    opts?: { readonly key?: string | undefined; readonly order?: number | undefined }
  ): () => void {
    const token = Symbol(`${pluginId}:${String(slotId)}`)
    let list = this.entries.get(slotId)
    if (!list) {
      list = []
      this.entries.set(slotId, list)
    }
    const entry: InternalEntry<unknown> = {
      token,
      pluginId,
      ...(opts?.key !== undefined ? { key: opts.key } : {}),
      order: opts?.order ?? 0,
      value
    }
    list.push(entry)
    this.notify(slotId)

    return () => {
      const cur = this.entries.get(slotId)
      if (!cur) return
      const idx = cur.findIndex((e) => e.token === token)
      if (idx >= 0) {
        cur.splice(idx, 1)
        this.notify(slotId)
      }
    }
  }

  registerSingle(
    pluginId: string,
    banner: QCanonicalSlotMap["banner.root"]["value"],
    order = 0
  ): () => void {
    return this.insertEntry("banner.root", pluginId, banner, { order })
  }

  resolveSingle(): QCanonicalSlotMap["banner.root"]["value"] | null {
    const list = this.entries.get("banner.root") as
      | ReadonlyArray<InternalEntry<QCanonicalSlotMap["banner.root"]["value"]>>
      | undefined
    if (!list || list.length === 0) return null
    const sorted = [...list].sort((a, b) => b.order - a.order)
    return sorted[0]?.value ?? null
  }

  registerList<K extends "conversation.header.actions" | "composer.controls" | "sidebar.right.tab">(
    slotId: K,
    pluginId: string,
    item: QCanonicalSlotMap[K]["value"]
  ): () => void {
    const order = (item as { readonly order?: number | undefined }).order ?? 0
    return this.insertEntry(slotId, pluginId, item, { order })
  }

  resolveList<K extends "conversation.header.actions" | "composer.controls" | "sidebar.right.tab">(
    slotId: K
  ): ReadonlyArray<QCanonicalSlotMap[K]["value"]> {
    const list = (this.entries.get(slotId) ?? []) as ReadonlyArray<
      InternalEntry<QCanonicalSlotMap[K]["value"]>
    >
    return [...list].sort((a, b) => a.order - b.order).map((e) => e.value)
  }

  registerKeyedToolRenderer(
    pluginId: string,
    renderer: QToolCallViewRenderer,
    order = 0
  ): () => void {
    return this.insertEntry("tool.call.view", pluginId, renderer, {
      key: renderer.toolName,
      order
    })
  }

  resolveKeyedToolRenderer(toolName: string): QToolCallViewRenderer | null {
    const list = (this.entries.get("tool.call.view") ?? []) as ReadonlyArray<
      InternalEntry<QToolCallViewRenderer>
    >
    const matching = list
      .filter((e) => e.key === toolName)
      .sort((a, b) => b.order - a.order)
    return matching[0]?.value ?? null
  }

  registerHudChain(
    pluginId: string,
    transform: QHudTelemetryTransform,
    order = 0
  ): () => void {
    return this.insertEntry("hud.telemetry", pluginId, transform, { order })
  }

  resolveHudChain(
    initial: QHudTelemetrySnapshot,
    ctx: { readonly sessionId?: string | undefined } = {}
  ): QHudTelemetrySnapshot {
    const list = (this.entries.get("hud.telemetry") ?? []) as ReadonlyArray<
      InternalEntry<QHudTelemetryTransform>
    >
    const ordered = [...list].sort((a, b) => a.order - b.order)
    let cur = initial
    for (const entry of ordered) {
      cur = entry.value(cur, ctx)
    }
    return cur
  }

  unregisterAllForPlugin(pluginId: string): number {
    let removed = 0
    for (const [slotId, list] of this.entries.entries()) {
      const before = list.length
      const kept = list.filter((e) => e.pluginId !== pluginId)
      if (kept.length !== before) {
        removed += before - kept.length
        this.entries.set(slotId, kept)
        this.notify(slotId)
      }
    }
    return removed
  }
}
