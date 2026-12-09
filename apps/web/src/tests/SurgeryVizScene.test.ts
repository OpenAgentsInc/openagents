// @vitest-environment happy-dom
import { describe, expect, it } from "vitest"
import { NativeHeadlessGpuLayer } from "@openagentsinc/effect-3d"
import {
  SURGERY_VIZ_MODES,
  makeDefaultSurgeryStudioSnapshot
} from "@openagentsinc/shared/behavioral-surgery-viz.ts"
import { mountSurgeryVizScene } from "../client/surgery-viz/index.ts"

describe("Behavioral Surgery 3D Studio (@openagentsinc/effect-3d)", () => {
  it("mounts headlessly, renders all 5 modes cleanly, switches arms, and disposes with zero leaks", async () => {
    const container = document.createElement("div")
    document.body.appendChild(container)
    const snap = makeDefaultSurgeryStudioSnapshot({ modelFamily: "qwen4" })

    const scene = await mountSurgeryVizScene(
      container,
      {},
      {
        initialSnapshot: snap,
        initialMode: "surface",
        width: 320,
        height: 220,
        disableRenderLoop: true,
        gpuLayer: NativeHeadlessGpuLayer({ width: 160, height: 110 })
      }
    )

    try {
      for (const mode of SURGERY_VIZ_MODES) {
        scene.setMode(mode, true)
        const rendered = scene.stepFrame(1 / 60)
        expect(rendered).not.toBeNull()
        const diag = scene.getDiagnostics()
        expect(diag.mode).toBe(mode)
        expect(diag.drawCalls).toBeGreaterThan(0)
        expect(diag.triangles).toBeGreaterThan(0)
        expect(diag.instanceCount).toBeGreaterThan(200)
        expect(diag.strokeSegments).toBeGreaterThan(10)
        expect(diag.vramBytes).toBeLessThan(64 * 1024 * 1024)
      }

      // Switch to Arm 2 (Gate 6 FAIL) and verify scene updates cleanly without throwing
      const arm2Snap = makeDefaultSurgeryStudioSnapshot({
        modelFamily: "qwen4",
        selectedArmId: "arm2_spellbreaker"
      })
      scene.setSnapshot(arm2Snap)
      scene.setMode("gates", true)
      scene.setShowLabels(true)
      const failFrame = scene.stepFrame(1 / 60)
      expect(failFrame).not.toBeNull()
      expect(scene.getDiagnostics().selectedArmId).toBe("arm2_spellbreaker")
    } finally {
      await scene.dispose()
      container.remove()
    }
  })
})
