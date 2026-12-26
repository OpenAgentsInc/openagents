// @vitest-environment happy-dom
import { describe, expect, it } from "vitest"
import type { UiAsyncMeshRequest } from "@openagentsinc/shared/ui-jarvis.ts"
import { mountJarvisDesktop3dHost } from "./JarvisDesktop3dHost.ts"

describe("JarvisDesktop3dHost (#15092 — Darklit v2 + 3D Floor-Grid Minimizable Panes)", () => {
  it("enforces Darklit v2 (#000000 ground, 0 ALL-CAPS buttons/headings, <=3w buttons) and executes voice, hand-tracking, pink accent, and 3D dog floor minimize + click restore", async () => {
    const container = document.createElement("div")
    document.body.appendChild(container)
    const asyncMeshes: Array<UiAsyncMeshRequest> = []

    const host = mountJarvisDesktop3dHost(container, {
      enabled: true,
      fetchImpl: async () => new Response("offline", { status: 503 }),
      onRequestAsyncMesh: (req) => {
        asyncMeshes.push(req)
      }
    })

    // Darklit v2 ground & wordiness checks
    expect(host.root.style.backgroundColor).toBe("#000000")
    expect(host.floorCanvas.style.backgroundColor).toBe("#000000")
    const buttons = Array.from(host.root.querySelectorAll("button"))
    for (const btn of buttons) {
      const words = (btn.textContent ?? "").trim().split(/\s+/).filter(Boolean)
      expect(words.length).toBeLessThanOrEqual(3)
      for (const w of words) {
        if (w.length >= 3) {
          expect(w).not.toBe(w.toUpperCase())
        }
      }
    }

    // 1. Voice + hand tracking + pink theme
    const out1 = await host.submitUtterance("Do voice, turn on hand tracking, make it pink")
    expect(out1.ok).toBe(true)
    expect(host.getScene().config["voice_enabled"]?.value).toBe(true)
    expect(host.getScene().config["hand_tracking"]?.value).toBe(true)
    expect(host.getScene().config["theme_accent"]?.value).toBe("pink")

    // 2. Open new file + browser pane + minimize browser as 3D dog on floor grid
    const out2 = await host.submitUtterance(
      "Open up a new file for me. Open up a browser pane. Minimize it as a 3D model of a dog on the floor grid."
    )
    expect(out2.ok).toBe(true)
    const browserPane = host.getScene().panes.find((p) => p.kind === "browser")
    expect(browserPane).toBeDefined()
    expect(browserPane?.state).toBe("minimized_floor_3d")
    expect(host.getScene().floor_objects.length).toBe(1)
    expect(host.getScene().floor_objects[0]?.pane_id).toBe(browserPane?.id)
    expect(host.getScene().floor_objects[0]?.mesh_id).toBe("dog")

    // 3. Click the projected 3D dog hit-box on the floor grid canvas -> restores browser pane!
    const hits = host.getProjectedFloorHits()
    expect(hits.length).toBe(1)
    const dogHit = hits[0]!
    expect(dogHit.meshId).toBe("dog")
    const restoredOut = await host.clickFloorObjectAt(
      dogHit.x + dogHit.w * 0.5,
      dogHit.y + dogHit.h * 0.5
    )
    expect(restoredOut?.ok).toBe(true)
    expect(host.getScene().panes.find((p) => p.kind === "browser")?.state).toBe("normal")
    expect(host.getScene().floor_objects.length).toBe(0)

    // 4. Custom non-preset 3D mesh prompt spawns totem placeholder immediately & fires async mesh hook
    const outCustom = await host.submitUtterance(
      "Spawn a 3D origami crane on the floor grid"
    )
    expect(outCustom.ok).toBe(true)
    expect(asyncMeshes.length).toBe(1)
    expect(asyncMeshes[0]?.mesh_id).toBe("totem")

    // 5. Semantic maximize + destructive doc delete -> 1-tap Confirm bar -> Undo
    const outChain = await host.submitUtterance(
      "Blow up the pane that is showing the model. Delete that document. Make a new one."
    )
    expect(outChain.ok).toBe(false)
    expect(outChain.refusal?.kind).toBe("RequiresConfirmation")
    const confirmBar = host.root.querySelector("[data-testid='jarvis-confirm-bar']") as HTMLElement
    expect(confirmBar.style.display).toBe("flex")

    const confirmed = await host.confirmPending()
    expect(confirmed?.ok).toBe(true)
    expect(host.getScene().panes.find((p) => p.id === "p2")?.state).toBe("maximized")
    expect(host.getScene().panes.find((p) => p.id === "p4")).toBeUndefined()
    expect(host.getScene().panes.some((p) => p.kind === "doc")).toBe(true)

    // 6. Immutable base config lock refusal
    const outLocked = await host.submitUtterance("Set permission_mode_default to ask")
    expect(outLocked.ok).toBe(false)
    expect(outLocked.refusal?.kind).toBe("LockedConfig")
    expect(host.getScene().config["permission_mode_default"]?.value).toBe("bypassPermissions")

    // 7. Undo last action
    expect(await host.undoLast()).toBe(true)

    host.dispose()
    container.remove()
  })
})
