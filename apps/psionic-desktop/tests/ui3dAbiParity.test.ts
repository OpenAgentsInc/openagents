import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import {
  GLYPH_QUAD_INSTANCE_STRIDE_BYTES,
  GPU_DRAW_SLAB_HEADER_BYTES,
  UI3D_INSTANCE_STRIDE_BYTES
} from "../../../packages/ui/src/gpu/PureGpuGlyphAtlas.ts"
import { THEME_GPU_GLOBALS_BYTES } from "../../../packages/ui/src/gpu/ThemeUniforms.ts"

const testDir = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(testDir, "../../..")
const genDir = join(repoRoot, "runtime/local/ui/ui3d/generated")

describe("UI3D Single-Source ABI Parity (#15157 Workstream 1)", () => {
  it("passes scripts/gen-ui3d-abi.mjs --check with zero drift", () => {
    const out = execFileSync(process.execPath, [join(repoRoot, "scripts/gen-ui3d-abi.mjs"), "--check"], {
      cwd: repoRoot,
      encoding: "utf8"
    })
    expect(out).toContain("UI3D ABI parity OK")
  })

  it("locks TypeScript GPU stride constants to generated WGSL & Metal headers", () => {
    const wgsl = readFileSync(join(genDir, "coalesce_ui3d_types.wgsl.inc"), "utf8")
    const metal = readFileSync(join(genDir, "coalesce_ui3d_types.metal.inc"), "utf8")
    const cAsserts = readFileSync(join(genDir, "coalesce_ui3d_abi_asserts.h"), "utf8")

    expect(wgsl).toContain(`const THEME_GPU_GLOBALS_STRIDE_BYTES: u32 = ${THEME_GPU_GLOBALS_BYTES}u;`)
    expect(wgsl).toContain(`const UI3D_INSTANCE_STRIDE_BYTES: u32 = ${UI3D_INSTANCE_STRIDE_BYTES}u;`)
    expect(wgsl).toContain(`const GLYPH_QUAD_INSTANCE_STRIDE_BYTES: u32 = ${GLYPH_QUAD_INSTANCE_STRIDE_BYTES}u;`)
    expect(wgsl).toContain("const STROKE_INSTANCE_STRIDE_BYTES: u32 = 80u;")
    expect(wgsl).toContain("const TRI_INSTANCE_STRIDE_BYTES: u32 = 96u;")
    expect(wgsl).toContain("const IMAGE_INSTANCE_STRIDE_BYTES: u32 = 64u;")
    expect(wgsl).toContain("const CLIP_RECT_STRIDE_BYTES: u32 = 32u;")
    expect(wgsl).toContain("const HUD_FROST_QUAD_STRIDE_BYTES: u32 = 80u;")

    expect(metal).toContain(`static_assert(sizeof(ThemeGpuGlobals) == ${THEME_GPU_GLOBALS_BYTES},`)
    expect(metal).toContain(`static_assert(sizeof(Ui3dInstance) == ${UI3D_INSTANCE_STRIDE_BYTES},`)
    expect(metal).toContain(`static_assert(sizeof(GlyphQuadInstance) == ${GLYPH_QUAD_INSTANCE_STRIDE_BYTES},`)
    expect(metal).toContain("static_assert(sizeof(StrokeInstance) == 80,")
    expect(metal).toContain("static_assert(sizeof(TriInstance) == 96,")
    expect(metal).toContain("static_assert(sizeof(ImageInstance) == 64,")
    expect(metal).toContain("static_assert(sizeof(ClipRect) == 32,")
    expect(metal).toContain("static_assert(sizeof(HudFrostQuad) == 80,")

    expect(cAsserts).toContain(`_Static_assert(sizeof(cui3d_core_slab_header_t) == ${GPU_DRAW_SLAB_HEADER_BYTES},`)
    expect(cAsserts).toContain(`_Static_assert(sizeof(cui3d_core_instance_t) == ${UI3D_INSTANCE_STRIDE_BYTES},`)
  })
})
