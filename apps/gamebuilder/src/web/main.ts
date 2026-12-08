import "@openagentsinc/ui/styles/layers.css"
import "@openagentsinc/ui/styles/fonts.css"
import "@openagentsinc/ui/styles/tokens-standalone.css"
// The kit does not export its primitives sheet on its own yet, so this reads it by path.
import "@openagentsinc/ui/styles/darklit-primitives.css"
import "./styles.css"
import { Effect, Layer, ManagedRuntime, Scope } from "effect"
import { UnifiedControls } from "./controls.ts"
import { getRawNativeHostBridge, importWorldZipViaHost } from "./native-bridge.ts"
import { GameBuilderViewportRenderer } from "./renderer.ts"
import { GameBuilderClientSession, fetchRuntimeContentPack } from "./client-session.ts"
import { uploadCustomGlbAssetApi } from "./ui/CustomModsSection.ts"
import { mountGameBuilderHud } from "./ui/HudApp.ts"

const mainRuntime = ManagedRuntime.make(Layer.empty)

const boot = async () => {
  const canvas = document.getElementById("viewport") as HTMLCanvasElement
  const hudRoot = document.getElementById("hud-root") as HTMLElement

  const contentPack = await fetchRuntimeContentPack()
  const renderer = new GameBuilderViewportRenderer(canvas)
  const rendererStatus = await renderer.init(contentPack.botGlbPath)

  const session = new GameBuilderClientSession()
  await session.init(rendererStatus, contentPack)

  const controls = new UnifiedControls()
  controls.attach(canvas, {
    onPlace: () => session.placeSelectedPiece(controls.state.yaw),
    onBreak: () => session.breakTargetedPiece(),
    onOpenChest: () => session.openNearestChest(),
    onInspect: () => void session.inspectTarget(session.state.targetedPieceId),
    onSelectSlot: (idx) => {
      controls.setSelectedSlot(idx)
      session.selectSlot(idx)
    }
  })

  const fileInput = document.createElement("input")
  fileInput.type = "file"
  fileInput.accept = ".zip,.e3dworld.zip"
  fileInput.style.display = "none"
  document.body.appendChild(fileInput)
  fileInput.addEventListener("change", () => {
    const file = fileInput.files?.[0]
    if (file) void session.importZipFile(file)
    fileInput.value = ""
  })

  const glbInput = document.createElement("input")
  glbInput.type = "file"
  glbInput.accept = ".glb"
  glbInput.style.display = "none"
  document.body.appendChild(glbInput)
  glbInput.addEventListener("change", () => {
    const file = glbInput.files?.[0]
    if (file && session.state.mode === "online") {
      void uploadCustomGlbAssetApi(
        session.state.world.manifest.worldId,
        session.state.identity.actorId,
        file
      ).then((res) => {
        if (res.ok && res.snapshot) {
          session.applyCustomContentSnapshot(res.snapshot, res.notice)
        } else if (res.error) {
          session.notify(res.error, "warn")
        }
      })
    }
    glbInput.value = ""
  })

  window.addEventListener("dragover", (e) => {
    e.preventDefault()
    session.setDragActive(true)
  })
  window.addEventListener("dragleave", (e) => {
    if (e.relatedTarget === null) session.setDragActive(false)
  })
  window.addEventListener("drop", (e) => {
    e.preventDefault()
    session.setDragActive(false)
    const file = e.dataTransfer?.files?.[0]
    if (file) void session.importZipFile(file)
  })

  const triggerImportZip = () => {
    const nativeHost = getRawNativeHostBridge()
    if (nativeHost && typeof nativeHost.importWorldZip === "function") {
      void importWorldZipViaHost().then((imported) => {
        if (!imported) return
        const buf = imported.bytes.buffer.slice(
          imported.bytes.byteOffset,
          imported.bytes.byteOffset + imported.bytes.byteLength
        ) as ArrayBuffer
        const file = new File([buf], imported.filename, { type: "application/zip" })
        void session.importZipFile(file)
      })
      return
    }
    fileInput.click()
  }

  const hud = await mainRuntime.runPromise(
    Effect.gen(function*() {
      const hudScope = yield* Scope.make()
      return yield* mountGameBuilderHud(
        hudRoot,
        session,
        controls,
        triggerImportZip,
        hudScope,
        () => glbInput.click()
      )
    })
  )

  session.subscribe(() => {
    hud.send({ _tag: "Sync" } as never)
  })

  let activeTouchId: number | null = null
  const updateTouchStick = (zone: HTMLElement, clientX: number, clientY: number) => {
    const rect = zone.getBoundingClientRect()
    const cx = rect.left + rect.width / 2
    const cy = rect.top + rect.height / 2
    const maxR = rect.width * 0.42
    const dx = Math.max(-maxR, Math.min(maxR, clientX - cx))
    const dy = Math.max(-maxR, Math.min(maxR, clientY - cy))
    controls.setTouchStick(dx / maxR, dy / maxR)
    const knob = document.getElementById("touch-stick-knob")
    if (knob) {
      knob.style.transform = `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px))`
    }
  }

  document.addEventListener(
    "touchstart",
    (e) => {
      const zone = document.getElementById("touch-stick-zone")
      if (!zone) return
      for (const touch of Array.from(e.changedTouches)) {
        if (zone.contains(touch.target as Node)) {
          activeTouchId = touch.identifier
          updateTouchStick(zone, touch.clientX, touch.clientY)
        }
      }
    },
    { passive: true }
  )
  document.addEventListener(
    "touchmove",
    (e) => {
      if (activeTouchId === null) return
      const zone = document.getElementById("touch-stick-zone")
      if (!zone) return
      for (const touch of Array.from(e.changedTouches)) {
        if (touch.identifier === activeTouchId) {
          updateTouchStick(zone, touch.clientX, touch.clientY)
        }
      }
    },
    { passive: true }
  )
  document.addEventListener("touchend", (e) => {
    if (activeTouchId === null) return
    for (const touch of Array.from(e.changedTouches)) {
      if (touch.identifier === activeTouchId) {
        activeTouchId = null
        controls.setTouchStick(0, 0)
        const knob = document.getElementById("touch-stick-knob")
        if (knob) knob.style.transform = "translate(-50%, -50%)"
      }
    }
  })

  let lastTime = performance.now()
  const frame = async (now: number) => {
    const dtSec = Math.min(0.1, Math.max(0.001, (now - lastTime) / 1000))
    lastTime = now

    controls.pollGamepad(dtSec)
    session.stepInput(
      dtSec,
      controls.state.moveX,
      controls.state.moveZ,
      controls.state.jump,
      controls.state.yaw,
      controls.state.pitch
    )

    const renderWorld = session.getRenderWorld(dtSec, now)
    await renderer.renderWorld(
      renderWorld,
      session.state.identity.actorId,
      controls.state.yaw,
      controls.state.pitch,
      session.state.targetedPieceId,
      dtSec,
      session.state.contentPack,
      session.optimisticPieces.getPendingPieceIds()
    )
    session.updateRendererStatus(renderer.status)
    requestAnimationFrame((t) => void frame(t))
  }
  requestAnimationFrame((t) => void frame(t))
}

void boot().catch((err) => {
  void mainRuntime.runPromise(Effect.logError("[openagents-gamebuilder] boot failed", err))
  const root = document.getElementById("hud-root")
  if (root) {
    const ring = document.createElement("span")
    ring.className = "oa-ring"
    ring.dataset.state = "semantic"
    ring.dataset.tone = "alert"
    ring.setAttribute("aria-hidden", "true")
    const text = document.createElement("span")
    text.textContent = "GameBuilder could not start. Reload the page."
    const box = document.createElement("div")
    box.className = "gb-boot-error"
    box.setAttribute("role", "alert")
    box.append(ring, text)
    root.replaceChildren(box)
  }
})
