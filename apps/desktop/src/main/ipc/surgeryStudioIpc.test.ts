import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { describe, expect, it } from "vitest"
import {
  handleSurgeryStudioIdeInvoke,
  inspectSafetensorsLoRaFileOnDisk,
  isSurgeryStudioIdeMethod
} from "./surgeryStudioIpc.ts"

describe("surgeryStudioIpc", () => {
  it("recognizes all Surgery Studio IPC methods", () => {
    expect(isSurgeryStudioIdeMethod("surgeryStudioGetSnapshot")).toBe(true)
    expect(isSurgeryStudioIdeMethod("surgeryStudioInspectAdapter")).toBe(true)
    expect(isSurgeryStudioIdeMethod("surgeryStudioCommissionJob")).toBe(true)
    expect(isSurgeryStudioIdeMethod("surgeryStudioSetPopout")).toBe(true)
    expect(isSurgeryStudioIdeMethod("unrelatedMethod")).toBe(false)
  })

  it("handles snapshot, popout, and USD-denominated job commissioning", async () => {
    let popoutOpen = false
    const fakeCtx = {
      ensureRuntime: () =>
        ({
          qwen4Local: {
            getServerSnapshot: () => ({
              activeLoraPath: null,
              activeSurgicalScorecard: null
            })
          },
          surgeryPopout: {
            isOpen: () => popoutOpen,
            setPoppedOut: (want: boolean) => {
              popoutOpen = want
              return popoutOpen
            },
            closeIfOpen: () => {
              popoutOpen = false
            }
          }
        }) as never
    } as never

    const popRes = await handleSurgeryStudioIdeInvoke(fakeCtx, "surgeryStudioSetPopout", {
      poppedOut: true
    })
    expect(popRes["ok"]).toBe(true)
    expect(popRes["poppedOut"]).toBe(true)

    const snapRes = await handleSurgeryStudioIdeInvoke(fakeCtx, "surgeryStudioGetSnapshot", {
      modelFamily: "qwen4",
      selectedArmId: "arm3_psionic"
    })
    expect(snapRes["ok"]).toBe(true)
    const snap = snapRes["snapshot"] as Record<string, unknown>
    expect(snap["modelFamily"]).toBe("qwen4")
    expect(Array.isArray(snap["gates"])).toBe(true)
    expect(Array.isArray(snap["arms"])).toBe(true)

    const jobRes = await handleSurgeryStudioIdeInvoke(fakeCtx, "surgeryStudioCommissionJob", {
      modelFamily: "qwen4",
      varKeep: 0.85,
      maxRank: 32,
      maxKlNats: 0.05,
      usdCapCents: 1200
    })
    expect(jobRes["ok"]).toBe(true)
    const job = jobRes["job"] as Record<string, unknown>
    expect(job["usdCapCents"]).toBe(1200)
    expect(job["modelFamily"]).toBe("qwen4")
  })

  it("inspects the real on-disk Spellbreaker Qwen4 safetensors LoRA when present", async () => {
    const realPath = path.join(
      os.homedir(),
      ".openagents",
      "models",
      "qwen4-35b-a3b",
      "spellbreaker-lora",
      "adapter_model.safetensors"
    )
    if (!fs.existsSync(realPath)) {
      return
    }
    const res = await inspectSafetensorsLoRaFileOnDisk(realPath, "qwen4")
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.parsed.pairCount).toBe(100)
    expect(res.parsed.rank).toBe(32)
    expect(res.parsed.hasMoeOrGateEdits).toBe(false)
    expect(res.parsed.normsComputedFromWeights).toBe(true)
    expect(res.parsed.layers.length).toBe(41)
    expect(res.parsed.layers[40]?.edited).toBe(false)
  })
})
