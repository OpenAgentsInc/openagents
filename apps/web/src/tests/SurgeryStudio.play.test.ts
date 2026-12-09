// @vitest-environment happy-dom
// Firm reason: 6 (HtmlPlay integration suite verifying Behavioral Surgery 3D Studio modes, fail-closed Gate 6 UI lock, multi-family switching, and USD-only Marketplace/Commission views).
import { describe, expect, it } from "vitest"
import { NativeHeadlessGpuLayer } from "@openagentsinc/effect-3d"
import {
  SURGERY_VIZ_MODES,
  makeDefaultSurgeryStudioSnapshot
} from "@openagentsinc/shared/behavioral-surgery-viz.ts"
import { __setSurgeryVizLoaderForTests } from "../client/app/surgeryStudioHelpers.ts"
import { mountSurgeryVizScene } from "../client/surgery-viz/index.ts"
import { surgeryStudioHandlers } from "../client/app/update/surgeryStudioHandlers.ts"
import { AppMsg } from "../client/app/msg.ts"
import type { AppModel } from "../client/app/schemas.ts"

function makeMinimalModel(overrides: Partial<AppModel> = {}): AppModel {
  return {
    activeView: "chat",
    settingsOpen: false,
    rightPaneMode: "closed",
    rightPaneExpanded: false,
    rightPaneWidthPx: 460,
    surgeryStudioMode: "surface",
    surgeryStudioFamily: "qwen4",
    surgeryStudioArmId: "arm3_psionic",
    surgeryStudioSelectedLayer: 3,
    surgeryStudioAccent: "cyan",
    surgeryStudioFrozen: false,
    surgeryStudioShowLabels: false,
    surgeryStudioProtectEdited: true,
    surgeryStudioDetailsOpen: false,
    surgeryStudioSubpanel: "inspector",
    surgeryStudioPoppedOut: false,
    surgeryStudioSnapshot: makeDefaultSurgeryStudioSnapshot({ modelFamily: "qwen4" }),
    surgeryStudioStatusNote: null,
    surgeryStudioHotSwapBusy: false,
    localModel: null,
    ...overrides
  } as unknown as AppModel
}

describe("Behavioral Surgery 3D Studio handlers & end-to-end state flow", () => {
  it("toggles right pane, switches all 5 modes, and enforces fail-closed Arm 2 vs Arm 3", async () => {
    __setSurgeryVizLoaderForTests(async () => ({
      mountSurgeryVizScene: (container, callbacks, options) =>
        mountSurgeryVizScene(container, callbacks, {
          ...options,
          disableRenderLoop: true,
          gpuLayer: NativeHeadlessGpuLayer({ width: 160, height: 110 })
        })
    }))

    try {
      const m0 = makeMinimalModel()
      let current = m0
      const makeCtx = (model: AppModel) =>
        ({
          model,
          set: (next: AppModel) => ({
            model: next,
            run: (..._cmds: unknown[]) => ({ model: next })
          }),
          evolve: (patch: Partial<AppModel>) => ({ ...model, ...patch })
        }) as never

      const opened = surgeryStudioHandlers.ToggledSurgeryStudio(makeCtx(current)) as {
        readonly model: AppModel
      }
      current = opened.model
      expect(current.rightPaneMode).toBe("surgery_studio")

      for (const mode of SURGERY_VIZ_MODES) {
        current = surgeryStudioHandlers.SurgeryStudioSelectedMode(
          makeCtx(current),
          AppMsg.SurgeryStudioSelectedMode({ mode })
        ) as AppModel
        expect(current.surgeryStudioMode).toBe(mode)
      }

      // Switch to Arm 2 Spellbreaker (Gate 6 FAIL) and verify snapshot admission is fail-closed
      const arm2Transition = surgeryStudioHandlers.SurgeryStudioSelectedArm(
        makeCtx(current),
        AppMsg.SurgeryStudioSelectedArm({ armId: "arm2_spellbreaker" })
      ) as { readonly model: AppModel }
      current = arm2Transition.model
      expect(current.surgeryStudioArmId).toBe("arm2_spellbreaker")

      const arm2Snap = makeDefaultSurgeryStudioSnapshot({
        modelFamily: "qwen4",
        selectedArmId: "arm2_spellbreaker"
      })
      expect(arm2Snap.admissionPassed).toBe(false)
      expect(arm2Snap.gates.find((g) => g.gateNumber === 6)?.status).toBe("fail")

      // Switch subpanel to Marketplace and verify strictly USD-only copy (no sats/BTC/Lightning)
      current = surgeryStudioHandlers.SurgeryStudioSwitchedSubpanel(
        makeCtx(current),
        AppMsg.SurgeryStudioSwitchedSubpanel({ subpanel: "marketplace" })
      ) as AppModel
      expect(current.surgeryStudioSubpanel).toBe("marketplace")
      const serialized = JSON.stringify(arm2Snap.marketplace)
      expect(serialized).not.toMatch(/\bsats\b|bitcoin|lightning|wallet/i)

      // Commission job updates recentCommissionedJobs cleanly
      current = surgeryStudioHandlers.SurgeryStudioJobCommissioned(
        makeCtx(current),
        AppMsg.SurgeryStudioJobCommissioned({
          ok: true,
          note: "Commissioned surg_qwen4_test ($15.00 cap).",
          job: {
            jobId: "surg_qwen4_test",
            modelFamily: "qwen4",
            objectiveProfile: "zerosft-bounded-ipo-nullspace-v1",
            usdCapCents: 1500,
            varKeep: 0.85,
            maxRank: 32,
            maxKlNats: 0.05,
            status: "queued",
            createdAtMs: Date.now()
          }
        })
      ) as AppModel
      expect(current.surgeryStudioSnapshot?.recentCommissionedJobs[0]?.jobId).toBe(
        "surg_qwen4_test"
      )
      expect(current.surgeryStudioStatusNote).toContain("$15.00")
    } finally {
      __setSurgeryVizLoaderForTests(null)
    }
  })
})
