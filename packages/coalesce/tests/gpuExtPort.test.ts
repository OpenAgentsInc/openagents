/**
 * Workstream 7 (#15157): Custom-GPU Escape Hatches (`gpu_ext.coax` <-> `CoalesceSurfacePort.ts`)
 *
 * Verifies:
 *   1. Custom fragment material slots (`1..=8` -> `QUAD_MATERIAL_BASE + slot`) + 64-bit packed `ShaderReloadStatus`.
 *   2. Zero-copy external GPU texture slots (`ImageId.external`, `0x8000_0000 | slot`, `1..=64`).
 *   3. Compositor-locked embedded surfaces (`SurfacePlacementContract`, `computeSurfacePlacement`,
 *      `needsCompositorLockstep` with exact `0.25 pt` threshold).
 *   4. Canonical `#authority` Coax suite (`./vendor/coax/coax/bin/coax test runtime/local/ui/ui3d/gpu_ext.coax`).
 */
import { execFileSync } from "node:child_process"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import {
  computeSurfacePlacement,
  createExternalTextureBinding,
  encodeMaterialKind,
  EXT_SOURCE_IOSURFACE,
  EXT_SOURCE_METAL_TEXTURE,
  EXT_SOURCE_PIXEL_BUFFER,
  EXT_SOURCE_VK_IMAGE,
  EXT_SOURCE_WEBGPU_TEXTURE,
  EXTERNAL_TEXTURE_SOURCE_CODES,
  externalImageSlot,
  IMAGE_EXTERNAL_BIT,
  IMAGE_MAX_EXTERNAL,
  imageIdExternal,
  isExternalImageId,
  isMaterialKind,
  type MaterialSlotRegistration,
  materialSlotFromKind,
  needsCompositorLockstep,
  packShaderReloadStatus,
  QUAD_MATERIAL_BASE,
  QUAD_MAX_MATERIALS,
  SHADER_RELOAD_COMPILING,
  SHADER_RELOAD_ERR,
  SHADER_RELOAD_IDLE,
  SHADER_RELOAD_OK,
  shaderReloadStateName,
  SURFACE_LOCKSTEP_THRESHOLD_PT,
  SURFACE_PLACEMENT_BYTES,
  type SurfacePlacementContract,
  unpackShaderReloadStatus
} from "../src/index.ts"

const testDir = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(testDir, "../../..")

describe("Workstream 7 (#15157): Custom-GPU Escape Hatches", () => {
  it("encodes, validates, and decodes PaintRect.material slots 1..=8 matching gpu_ext.coax", () => {
    expect(QUAD_MATERIAL_BASE).toBe(64)
    expect(QUAD_MAX_MATERIALS).toBe(8)

    expect(encodeMaterialKind(0)).toBe(0)
    expect(encodeMaterialKind(9)).toBe(0)
    expect(encodeMaterialKind(-1)).toBe(0)
    expect(encodeMaterialKind(1.5)).toBe(0)
    expect(isMaterialKind(0)).toBe(false)
    expect(isMaterialKind(64)).toBe(false)
    expect(isMaterialKind(73)).toBe(false)
    expect(materialSlotFromKind(0)).toBe(0)
    expect(materialSlotFromKind(64)).toBe(0)
    expect(materialSlotFromKind(73)).toBe(0)

    for (let slot = 1; slot <= QUAD_MAX_MATERIALS; slot += 1) {
      const kind = encodeMaterialKind(slot)
      expect(kind).toBe(QUAD_MATERIAL_BASE + slot)
      expect(isMaterialKind(kind)).toBe(true)
      expect(materialSlotFromKind(kind)).toBe(slot)
    }

    const registration: MaterialSlotRegistration = {
      slot: 3,
      wgslSource: "@fragment fn fs_main() -> @location(0) vec4<f32> { return vec4<f32>(1.0); }",
      entryPoint: "fs_main",
      status: {
        gen: 42,
        state: SHADER_RELOAD_OK,
        elapsedMs: 18,
        msgLen: 0
      }
    }
    expect(encodeMaterialKind(registration.slot)).toBe(67)
    expect(shaderReloadStateName(registration.status!.state)).toBe("ok")
  })

  it("bit-packs and unpacks 64-bit ShaderReloadStatus with exact field widths and overflow masking", () => {
    expect(SHADER_RELOAD_IDLE).toBe(0)
    expect(SHADER_RELOAD_COMPILING).toBe(1)
    expect(SHADER_RELOAD_OK).toBe(2)
    expect(SHADER_RELOAD_ERR).toBe(3)
    expect(shaderReloadStateName(SHADER_RELOAD_IDLE)).toBe("idle")
    expect(shaderReloadStateName(SHADER_RELOAD_COMPILING)).toBe("compiling")
    expect(shaderReloadStateName(SHADER_RELOAD_OK)).toBe("ok")
    expect(shaderReloadStateName(SHADER_RELOAD_ERR)).toBe("err")

    expect(
      packShaderReloadStatus({ gen: 0, state: SHADER_RELOAD_IDLE, elapsedMs: 0, msgLen: 0 })
    ).toBe(0n)

    const allMax = packShaderReloadStatus({
      gen: 0xffff,
      state: 0xf,
      elapsedMs: 0xffffff,
      msgLen: 0xfffff
    })
    expect(allMax).toBe(0xffff_ffff_ffff_ffffn)
    expect(unpackShaderReloadStatus(allMax)).toEqual({
      gen: 0xffff,
      state: 0xf,
      elapsedMs: 0xffffff,
      msgLen: 0xfffff
    })

    const mixed = packShaderReloadStatus({
      gen: 0x1234,
      state: SHADER_RELOAD_ERR,
      elapsedMs: 0x654321,
      msgLen: 0x98765
    })
    expect(mixed).toBe(0x1234n | (3n << 16n) | (0x654321n << 20n) | (0x98765n << 44n))
    expect(unpackShaderReloadStatus(mixed)).toEqual({
      gen: 0x1234,
      state: SHADER_RELOAD_ERR,
      elapsedMs: 0x654321,
      msgLen: 0x98765
    })

    // Overflow bits do not bleed into neighbor fields
    const masked = packShaderReloadStatus({
      gen: 0x0003_0005,
      state: 0x0000_0011,
      elapsedMs: 0x0f00_0007,
      msgLen: 0x0030_0009
    })
    expect(unpackShaderReloadStatus(masked)).toEqual({
      gen: 5,
      state: SHADER_RELOAD_COMPILING,
      elapsedMs: 7,
      msgLen: 9
    })
  })

  it("encodes and validates zero-copy ExternalTextureBinding slots 1..=64 matching 0x8000_0000 | slot", () => {
    expect(IMAGE_EXTERNAL_BIT).toBe(0x8000_0000)
    expect(IMAGE_MAX_EXTERNAL).toBe(64)
    expect(EXTERNAL_TEXTURE_SOURCE_CODES).toEqual({
      metal_texture: EXT_SOURCE_METAL_TEXTURE,
      pixel_buffer: EXT_SOURCE_PIXEL_BUFFER,
      iosurface: EXT_SOURCE_IOSURFACE,
      vk_image: EXT_SOURCE_VK_IMAGE,
      webgpu_texture: EXT_SOURCE_WEBGPU_TEXTURE
    })

    expect(imageIdExternal(0)).toBe(0)
    expect(imageIdExternal(65)).toBe(0)
    expect(imageIdExternal(-1)).toBe(0)
    expect(imageIdExternal(2.5)).toBe(0)

    expect(isExternalImageId(0)).toBe(false)
    expect(isExternalImageId(1)).toBe(false)
    expect(isExternalImageId(64)).toBe(false)
    expect(isExternalImageId(0x7fff_ffff)).toBe(false)
    expect(isExternalImageId(0x8000_0000)).toBe(false)
    expect(isExternalImageId(0x8000_0041)).toBe(false)
    expect(isExternalImageId(0xffff_ffff)).toBe(false)
    expect(externalImageSlot(0x8000_0000)).toBe(0)
    expect(externalImageSlot(0x8000_0041)).toBe(0)

    for (let slot = 1; slot <= IMAGE_MAX_EXTERNAL; slot += 1) {
      const id = imageIdExternal(slot)
      expect(id).toBe((0x8000_0000 | slot) >>> 0)
      expect(isExternalImageId(id)).toBe(true)
      expect(externalImageSlot(id)).toBe(slot)
    }

    expect(createExternalTextureBinding({ slot: 0, sourceKind: "iosurface" })).toBeUndefined()
    expect(createExternalTextureBinding({ slot: 65, sourceKind: "metal_texture" })).toBeUndefined()
    expect(
      createExternalTextureBinding({
        slot: 12,
        sourceKind: "iosurface",
        width: 1920,
        height: 1080
      })
    ).toEqual({
      slot: 12,
      sourceKind: "iosurface",
      imageId: (0x8000_0000 | 12) >>> 0,
      width: 1920,
      height: 1080
    })
  })

  it("computes SurfacePlacementContract visibility and compositor lockstep 1:1 with gpu_ext.coax", () => {
    expect(SURFACE_PLACEMENT_BYTES).toBe(64)
    expect(SURFACE_LOCKSTEP_THRESHOLD_PT).toBe(0.25)

    const base: SurfacePlacementContract = computeSurfacePlacement({
      slotId: 1,
      rect: [10, 20, 300, 200],
      radii: [8, 8, 8, 8],
      clip: [0, 0, 1000, 800],
      opacity: 1,
      overlay: false
    })
    expect(base.visible).toBe(true)
    expect(base.overlay).toBe(false)

    // Non-positive or non-finite rect / clip / opacity -> visible = false
    expect(
      computeSurfacePlacement({
        slotId: 1,
        rect: [10, 20, 0, 200],
        radii: [8, 8, 8, 8],
        clip: [0, 0, 1000, 800],
        opacity: 1
      }).visible
    ).toBe(false)
    expect(
      computeSurfacePlacement({
        slotId: 1,
        rect: [Number.NaN, 20, 300, 200],
        radii: [8, 8, 8, 8],
        clip: [0, 0, 1000, 800],
        opacity: 1
      }).visible
    ).toBe(false)
    expect(
      computeSurfacePlacement({
        slotId: 1,
        rect: [10, 20, 300, 200],
        radii: [8, 8, 8, 8],
        clip: [0, 0, Number.POSITIVE_INFINITY, 800],
        opacity: 1
      }).visible
    ).toBe(false)
    expect(
      computeSurfacePlacement({
        slotId: 1,
        rect: [10, 20, 300, 200],
        radii: [8, 8, 8, 8],
        clip: [0, 0, 1000, 800],
        opacity: 0
      }).visible
    ).toBe(false)

    const hidden = computeSurfacePlacement({
      slotId: 1,
      rect: [10, 20, 300, 200],
      radii: [8, 8, 8, 8],
      clip: [0, 0, 1000, 800],
      opacity: 0
    })
    const hiddenMoved = computeSurfacePlacement({
      slotId: 1,
      rect: [500, 600, 100, 100],
      radii: [16, 16, 16, 16],
      clip: [50, 50, 200, 200],
      opacity: 0
    })

    expect(needsCompositorLockstep(base, base)).toBe(false)
    expect(needsCompositorLockstep(hidden, base)).toBe(true)
    expect(needsCompositorLockstep(base, hidden)).toBe(true)
    expect(needsCompositorLockstep(hidden, hiddenMoved)).toBe(false)

    // Sub-threshold movement (0.24 pt) stays below 0.25 pt lockstep threshold
    const subThreshold: SurfacePlacementContract = {
      ...base,
      rect: [10.24, 19.76, 300.24, 199.76],
      radii: [8.24, 7.76, 8.24, 7.76],
      clip: [0.24, -0.24, 1000.24, 799.76]
    }
    expect(needsCompositorLockstep(base, subThreshold)).toBe(false)

    // Exact 0.25 pt delta (+0.25 and -0.25) on every rect/radii/clip edge triggers lockstep
    for (const key of ["rect", "radii", "clip"] as const) {
      for (let i = 0; i < 4; i += 1) {
        for (const delta of [0.25, -0.25]) {
          const movedTuple: [number, number, number, number] = [...base[key]]
          movedTuple[i] += delta
          const next: SurfacePlacementContract = { ...base, [key]: movedTuple }
          expect(needsCompositorLockstep(base, next)).toBe(true)
        }
      }
    }
  })

  it("passes canonical Coax #authority suite runtime/local/ui/ui3d/gpu_ext.coax", () => {
    const coaxBin = join(repoRoot, "vendor/coax/coax/bin/coax")
    const out = execFileSync(coaxBin, ["test", "runtime/local/ui/ui3d/gpu_ext.coax"], {
      cwd: repoRoot,
      encoding: "utf8"
    })
    expect(out).toContain("0 failed")
    expect(out).toContain("custom material slot encoding")
    expect(out).toContain("ShaderReloadStatus packs and unpacks")
    expect(out).toContain("ImageId.external zero-copy texture slot")
    expect(out).toContain("surface_needs_compositor_lockstep")
  })
})
