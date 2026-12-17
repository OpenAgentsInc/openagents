/**
 * Imperative `RenderSlot` and `KeyedListSlot` lifecycle helpers for `@opentui/core`.
 *
 * Eliminates native `libopentui` Yoga/scene node leaks caused by raw
 * `container.remove(child)` loops without `child.destroyRecursively()`, while
 * running registered child cleanup callbacks *before* node destruction to
 * prevent use-after-free timer/spinner mutations.
 */
import type { Renderable } from "@opentui/core"

export interface SlotChildLike {
  readonly isDestroyed?: boolean | undefined
  destroyRecursively?: (() => void) | undefined
  destroy?: (() => void) | undefined
}

export interface SlotContainerLike<TChild extends SlotChildLike = Renderable> {
  readonly isDestroyed?: boolean | undefined
  add(child: TChild, index?: number): unknown
  insertBefore?(child: TChild, anchor?: TChild): unknown
  remove(child: TChild): void
  getChildren(): ReadonlyArray<TChild>
}

export type SlotCreateResult<TChild extends SlotChildLike> =
  | TChild
  | { readonly node: TChild; readonly cleanup?: (() => void) | undefined }

const registeredNodeCleanups = new WeakMap<SlotChildLike, Array<() => void>>()

export function registerNodeCleanup(node: SlotChildLike, cleanup: () => void): void {
  const list = registeredNodeCleanups.get(node) ?? []
  list.push(cleanup)
  registeredNodeCleanups.set(node, list)
}

function runRegisteredCleanups(node: SlotChildLike, extraCleanup?: (() => void) | undefined): void {
  if (extraCleanup) {
    try {
      extraCleanup()
    } catch {
      // Isolate cleanup errors before node destruction
    }
  }
  const list = registeredNodeCleanups.get(node)
  if (!list || list.length === 0) return
  registeredNodeCleanups.delete(node)
  for (const fn of list) {
    try {
      fn()
    } catch {
      // Isolate cleanup errors before node destruction
    }
  }
}

export function evictChildFromContainer<TChild extends SlotChildLike>(
  container: SlotContainerLike<TChild>,
  child: TChild,
  options?: { readonly destroy?: boolean | undefined; readonly cleanup?: (() => void) | undefined }
): boolean {
  runRegisteredCleanups(child, options?.cleanup)
  if (!container.isDestroyed) {
    try {
      container.remove(child)
    } catch {
      // Child may already be detached
    }
  }
  if (options?.destroy !== false && !child.isDestroyed) {
    if (typeof child.destroyRecursively === "function") {
      child.destroyRecursively()
    } else {
      child.destroy?.()
    }
    return true
  }
  return false
}

function unwrapCreateResult<TChild extends SlotChildLike>(
  created: SlotCreateResult<TChild>
): { readonly node: TChild; readonly cleanup?: (() => void) | undefined } {
  if (typeof created === "object" && created !== null && "node" in created) {
    return created
  }
  return { node: created }
}

export class RenderSlot<
  TChild extends SlotChildLike = Renderable,
  TContainer extends SlotContainerLike<TChild> = SlotContainerLike<TChild>
> {
  private readonly container: TContainer
  private readonly destroyOnEvict: boolean
  private currentKey: string | undefined
  private currentNode: TChild | undefined
  private currentCleanup: (() => void) | undefined
  private evictedCount = 0

  constructor(
    container: TContainer,
    options?: { readonly destroyOnEvict?: boolean | undefined }
  ) {
    this.container = container
    this.destroyOnEvict = options?.destroyOnEvict !== false
  }

  getKey(): string | undefined {
    return this.currentKey
  }

  getNode(): TChild | undefined {
    return this.currentNode
  }

  getEvictedCount(): number {
    return this.evictedCount
  }

  mount(
    key: string,
    create: () => SlotCreateResult<TChild>,
    options?: { readonly forceRemount?: boolean | undefined }
  ): TChild {
    if (
      !options?.forceRemount &&
      this.currentKey === key &&
      this.currentNode !== undefined &&
      !this.currentNode.isDestroyed
    ) {
      const children = this.container.getChildren()
      if (children.length === 1 && children[0] === this.currentNode) {
        return this.currentNode
      }
    }
    this.clear()
    const { node, cleanup } = unwrapCreateResult(create())
    this.currentKey = key
    this.currentNode = node
    this.currentCleanup = cleanup
    if (!this.container.isDestroyed) {
      this.container.add(node)
    }
    return node
  }

  swapPersistent(key: string, target: TChild): void {
    const children = this.container.getChildren()
    if (this.currentKey === key && children.length === 1 && children[0] === target) {
      this.currentNode = target
      return
    }
    for (const child of [...children]) {
      if (child !== target) {
        evictChildFromContainer(this.container, child, { destroy: false })
      }
    }
    if (!this.container.getChildren().includes(target) && !this.container.isDestroyed) {
      this.container.add(target)
    }
    this.currentKey = key
    this.currentNode = target
    this.currentCleanup = undefined
  }

  renderInto(renderFn: (container: TContainer) => (() => void) | void): void {
    this.clear()
    const cleanup = renderFn(this.container)
    const mounted = this.container.getChildren()
    this.currentKey = mounted.length > 0 ? "__imperative__" : undefined
    this.currentNode = mounted[0]
    this.currentCleanup = typeof cleanup === "function" ? cleanup : undefined
  }

  clear(): void {
    const trackedNode = this.currentNode
    const trackedCleanup = this.currentCleanup
    this.currentKey = undefined
    this.currentNode = undefined
    this.currentCleanup = undefined

    const children = [...this.container.getChildren()]
    let handledTracked = false
    for (const child of children) {
      const isTracked = child === trackedNode
      if (isTracked) handledTracked = true
      if (
        evictChildFromContainer(this.container, child, {
          destroy: this.destroyOnEvict,
          ...(isTracked ? { cleanup: trackedCleanup } : {})
        })
      ) {
        this.evictedCount += 1
      }
    }
    if (!handledTracked && trackedNode !== undefined) {
      if (
        evictChildFromContainer(this.container, trackedNode, {
          destroy: this.destroyOnEvict,
          cleanup: trackedCleanup
        })
      ) {
        this.evictedCount += 1
      }
    } else if (!handledTracked && trackedCleanup) {
      try {
        trackedCleanup()
      } catch {
        // Ignore cleanup failure
      }
    }
  }
}

export interface KeyedChildSpec<TItem, TChild extends SlotChildLike = Renderable> {
  readonly key: string
  readonly item: TItem
  readonly create: (item: TItem) => SlotCreateResult<TChild>
  readonly update?: ((node: TChild, nextItem: TItem, prevItem: TItem) => void) | undefined
}

interface MountedKeyedEntry<TItem, TChild extends SlotChildLike> {
  item: TItem
  readonly node: TChild
  readonly cleanup?: (() => void) | undefined
}

export class KeyedListSlot<TItem, TChild extends SlotChildLike = Renderable> {
  private readonly container: SlotContainerLike<TChild>
  private readonly entries = new Map<string, MountedKeyedEntry<TItem, TChild>>()
  private orderedKeys: Array<string> = []
  private evictedCount = 0

  constructor(container: SlotContainerLike<TChild>) {
    this.container = container
  }

  getKeys(): ReadonlyArray<string> {
    return [...this.orderedKeys]
  }

  getNodes(): ReadonlyArray<TChild> {
    return this.orderedKeys.flatMap((k) => {
      const entry = this.entries.get(k)
      return entry ? [entry.node] : []
    })
  }

  getEvictedCount(): number {
    return this.evictedCount
  }

  reconcile(specs: ReadonlyArray<KeyedChildSpec<TItem, TChild>>): ReadonlyArray<TChild> {
    const nextKeySet = new Set(specs.map((s) => s.key))
    const knownNodes = new Set<TChild>()

    for (const [key, entry] of [...this.entries.entries()]) {
      if (!nextKeySet.has(key) || entry.node.isDestroyed) {
        this.entries.delete(key)
        if (evictChildFromContainer(this.container, entry.node, { destroy: true, cleanup: entry.cleanup })) {
          this.evictedCount += 1
        }
      } else {
        knownNodes.add(entry.node)
      }
    }

    for (const stray of [...this.container.getChildren()]) {
      if (!knownNodes.has(stray)) {
        if (evictChildFromContainer(this.container, stray, { destroy: true })) {
          this.evictedCount += 1
        }
      }
    }

    const nextKeys: Array<string> = []
    const nextNodes: Array<TChild> = []
    for (let i = 0; i < specs.length; i += 1) {
      const spec = specs[i]!
      let entry = this.entries.get(spec.key)
      if (entry && !entry.node.isDestroyed) {
        spec.update?.(entry.node, spec.item, entry.item)
        entry.item = spec.item
      } else {
        const created = unwrapCreateResult(spec.create(spec.item))
        entry = { item: spec.item, node: created.node, cleanup: created.cleanup }
        this.entries.set(spec.key, entry)
      }
      const currentChildren = this.container.getChildren()
      if (currentChildren[i] !== entry.node && !this.container.isDestroyed) {
        const anchor = currentChildren[i]
        if (anchor && typeof this.container.insertBefore === "function") {
          this.container.insertBefore(entry.node, anchor)
        } else {
          this.container.add(entry.node, i)
        }
      }
      nextKeys.push(spec.key)
      nextNodes.push(entry.node)
    }

    this.orderedKeys = nextKeys
    return nextNodes
  }

  clear(): void {
    for (const key of [...this.orderedKeys].reverse()) {
      const entry = this.entries.get(key)
      if (!entry) continue
      this.entries.delete(key)
      if (evictChildFromContainer(this.container, entry.node, { destroy: true, cleanup: entry.cleanup })) {
        this.evictedCount += 1
      }
    }
    this.orderedKeys = []
    for (const stray of [...this.container.getChildren()]) {
      if (evictChildFromContainer(this.container, stray, { destroy: true })) {
        this.evictedCount += 1
      }
    }
  }
}
