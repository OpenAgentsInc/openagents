/** @jsxImportSource @openagentsinc/effect-3d */
import { mountGridHudShowcase } from "./showcase-scene.tsx"

const canvas = document.getElementById("viewport") as HTMLCanvasElement | null
if (canvas) {
  mountGridHudShowcase({
    canvas,
    statusBarEl: document.getElementById("hud-status"),
    controlsHostEl: document.getElementById("controls")
  })
}
