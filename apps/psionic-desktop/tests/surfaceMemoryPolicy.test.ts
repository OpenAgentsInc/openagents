import { execFileSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const testDir = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(testDir, "..", "..", "..")
const coaxBin = join(repoRoot, "vendor", "coax", "coax", "bin", "coax")
const policyPath = join(repoRoot, "runtime", "local", "coalesce", "surface-memory-policy.coax")
const coalesceSpecPath = join(repoRoot, "docs", "mobile", "coalesce-spec.md")
const skillPath = join(repoRoot, ".agents", "skills", "coalesce-ui-and-gpu", "SKILL.md")

describe("Apple Silicon 293.5 MiB AGX Metal baseline & surface-memory-policy.coax (#15157 W2)", () => {
  it("defines canonical #authority surface roles, backends, empirical AGX baseline constants, and admission procedures", () => {
    expect(existsSync(policyPath)).toBe(true)
    const src = readFileSync(policyPath, "utf8")

    expect(src.startsWith("#authority;")).toBe(true)
    expect(src).toContain('return "oa.coalesce.surface-memory-policy.v1";')

    const expectedConstants = [
      "SURFACE_ROLE_PRIMARY_WINDOW  :: 0;",
      "SURFACE_ROLE_COMPANION_HUD   :: 1;",
      "SURFACE_ROLE_MENUBAR_POPOVER :: 2;",
      "SURFACE_ROLE_VOICE_PILL      :: 3;",
      "SURFACE_ROLE_COMPUTE_DAEMON  :: 4;",
      "SURFACE_BACKEND_FULL_GPU      :: 0;",
      "SURFACE_BACKEND_SHARED_DEVICE :: 1;",
      "SURFACE_BACKEND_FLAT_2D_CG    :: 2;",
      "AGX_METAL_PER_PROCESS_MIB     :: 294;",
      "COMPANION_FLAT_2D_BUDGET_MIB  :: 25;",
      "COMPANION_MAX_AREA_PT2        :: 400000;",
    ]
    for (const constantDecl of expectedConstants) {
      expect(src).toContain(constantDecl)
    }

    expect(src).toContain("surface_select_backend :: (")
    expect(src).toContain("surface_admit_footprint :: (")
  })

  it("passes Coax #test verification for runtime/local/coalesce/surface-memory-policy.coax", () => {
    expect(existsSync(coaxBin)).toBe(true)
    const out = execFileSync(coaxBin, ["test", "runtime/local/coalesce/surface-memory-policy.coax"], {
      cwd: repoRoot,
      encoding: "utf8",
      timeout: 30_000,
    })
    expect(out).toContain("2 checks, 2 passed, 0 failed")
  })

  it("documents the 293.5 MiB AGX baseline rule and surface-memory-policy.coax in Coalesce spec and GPU skill", () => {
    const spec = readFileSync(coalesceSpecPath, "utf8")
    const skill = readFileSync(skillPath, "utf8")

    for (const doc of [spec, skill]) {
      expect(doc).toContain("293.5 MiB")
      expect(doc).toContain("AGX_METAL_PER_PROCESS_MIB")
      expect(doc).toContain("surface-memory-policy.coax")
      expect(doc).toContain("surface_select_backend")
      expect(doc).toContain("surface_admit_footprint")
      expect(doc).toContain("SURFACE_BACKEND_FULL_GPU")
      expect(doc).toContain("SURFACE_BACKEND_SHARED_DEVICE")
      expect(doc).toContain("SURFACE_BACKEND_FLAT_2D_CG")
    }
  })
})
