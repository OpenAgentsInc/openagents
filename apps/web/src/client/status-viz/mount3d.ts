/**
 * Imperative `@openagentsinc/effect-3d` canvas mount adapter for `StatusPage` (`openagents#14690`).
 *
 * Lazy-loads `./scene.ts` only in the browser (zero SSR cost), synchronizes live
 * `StatusSnapshot` updates and camera bookmarks, and deterministically disposes the
 * Effect `Scope` on unmount or view switch.
 */
import { Effect, Queue, Stream } from "effect"
import { Mount } from "effect/ui"
import type { StatusSnapshot } from "@openagentsinc/shared/status.ts"
import type { MountedStatusVizScene } from "./scene.ts"

export type Status3dCanvasSignal =
  | { readonly kind: "select"; readonly nodeId: string | null }
  | { readonly kind: "backend"; readonly backend: "webgpu" | "canvas2d" | "headless" }
  | { readonly kind: "fallback" }

interface PendingStatus3dState {
  readonly snapshot: StatusSnapshot
  readonly selectedNodeId: string | null
  readonly bookmarkIndex: number
  readonly frozen: boolean
}

let activeScene: MountedStatusVizScene | null = null
let pendingState: PendingStatus3dState | null = null

export const syncMountedStatus3dScene = (next: PendingStatus3dState): void => {
  pendingState = next
  if (!activeScene) return
  activeScene.updateSnapshot(next.snapshot, next.selectedNodeId)
  activeScene.setFrozen(next.frozen)
}

export const selectStatus3dNode = (nodeId: string | null): void => {
  if (pendingState) {
    pendingState = { ...pendingState, selectedNodeId: nodeId }
  }
  activeScene?.setSelectedNode(nodeId)
}

export const setStatus3dBookmark = (index: number): void => {
  if (pendingState) {
    pendingState = { ...pendingState, bookmarkIndex: index }
  }
  activeScene?.setBookmark(index)
}

export const AttachStatusEffect3dCanvas = Mount.makeStream(
  "openagents/AttachStatusEffect3dCanvas",
  {},
  (hostEl: HTMLElement) =>
    Stream.callback<Status3dCanvasSignal>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          let cancelled = false
          let mounted: MountedStatusVizScene | null = null

          void import("./scene.ts")
            .then(async (mod) => {
              if (cancelled || !pendingState) return
              const init = pendingState
              const scene = await mod.mountStatusVizScene(
                hostEl,
                {
                  onSelectDevice: (nodeId) => {
                    if (!cancelled) Queue.offerUnsafe(queue, { kind: "select", nodeId })
                  },
                  onBackendReady: (backend) => {
                    if (!cancelled) Queue.offerUnsafe(queue, { kind: "backend", backend })
                  }
                },
                {
                  initialSnapshot: init.snapshot,
                  initialSelectedNodeId: init.selectedNodeId
                }
              )
              if (cancelled) {
                await scene.dispose()
                return
              }
              mounted = scene
              activeScene = scene
              if (pendingState) {
                scene.updateSnapshot(pendingState.snapshot, pendingState.selectedNodeId)
                scene.setBookmark(pendingState.bookmarkIndex)
                scene.setFrozen(pendingState.frozen)
              }
            })
            .catch(() => {
              if (!cancelled) {
                Queue.offerUnsafe(queue, { kind: "fallback" })
              }
            })

          return () => {
            cancelled = true
            if (mounted) {
              if (activeScene === mounted) activeScene = null
              const toDispose = mounted
              mounted = null
              void toDispose.dispose().catch(() => {})
            }
          }
        }),
        (cleanup) => Effect.sync(cleanup)
      )
    )
)
