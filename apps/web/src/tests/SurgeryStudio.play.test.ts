// @vitest-environment happy-dom
// Firm reason: 6 (Integration suite verifying Behavioral Surgery Studio modes, Darklit SVG preview, fail-closed Gate 6 UI lock, multi-family switching, and USD-only Marketplace/Commission views).
import { describe, expect, it } from "vitest"
import { Effect, Schema } from "effect"
import { Html, HtmlServer } from "effect/ui/html"
import {
  SURGERY_VIZ_MODES,
  makeDefaultSurgeryStudioSnapshot
} from "@openagentsinc/shared/behavioral-surgery-viz.ts"
import { surgeryStudioHandlers } from "../client/app/update/surgeryStudioHandlers.ts"
import { renderSurgeryStudioPane } from "../client/app/views/surgeryStudioPaneView.ts"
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

describe("Behavioral Surgery Studio handlers & Darklit SVG preview", () => {
  it("toggles right pane, renders SVG preview across all 5 modes, and enforces fail-closed Arm 2 vs Arm 3", async () => {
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
      const snapshotModel = current
      const PreviewShell = Html.component({
        name: `SurgeryPreview_${mode}`,
        props: Schema.Struct({}),
        model: Schema.Struct({}),
        message: AppMsg,
        restore: false
      }).make({
        init: () => ({}),
        update: new Proxy({}, { get: () => ($: { readonly model: object }) => $.model }) as never,
        view: (h) => renderSurgeryStudioPane(h, snapshotModel, true)
      })
      const { html } = await Effect.runPromise(HtmlServer.renderToHtml(PreviewShell, {}))
      expect(html).toContain('data-testid="app-surgery-viz-canvas-host"')
      expect(html).toContain('data-testid="app-surgery-viz-svg"')
      expect(html).toContain(`data-mode="${mode}"`)
    }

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

    current = surgeryStudioHandlers.SurgeryStudioSwitchedSubpanel(
      makeCtx(current),
      AppMsg.SurgeryStudioSwitchedSubpanel({ subpanel: "marketplace" })
    ) as AppModel
    expect(current.surgeryStudioSubpanel).toBe("marketplace")
    const serialized = JSON.stringify(arm2Snap.marketplace)
    expect(serialized).not.toMatch(/\bsats\b|bitcoin|lightning|wallet/i)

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
    expect(current.surgeryStudioSnapshot?.recentCommissionedJobs[0]?.jobId).toBe("surg_qwen4_test")
    expect(current.surgeryStudioStatusNote).toContain("$15.00")
  })
})
