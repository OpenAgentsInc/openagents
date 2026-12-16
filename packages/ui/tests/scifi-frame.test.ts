import { describe, expect, it } from "vitest"
import {
  createFrameCornersPaths,
  createFrameKranoxPaths,
  createFrameLinesPaths,
  createFrameNefrexPaths,
  createFrameNeroPaths,
  createFrameOctagonPaths,
  evaluateFrameDimension,
  formatFramePath,
  styleFrameClipKranox,
  styleFrameClipOctagon
} from "../src/frames/geometry.ts"

describe("Arwes-adapted SciFiFrame geometry engine", () => {
  it("evaluates percentage and arithmetic expressions safely without eval()", () => {
    expect(evaluateFrameDimension(600, 16)).toBe(16)
    expect(evaluateFrameDimension(600, "100% - 32")).toBe(568)
    expect(evaluateFrameDimension(600, "50% + 0.5")).toBe(300.5)
    expect(evaluateFrameDimension(600, "100% - 20 + 4")).toBe(584)
    expect(evaluateFrameDimension(400, "(100% - 40) / 2")).toBe(180)
    expect(() => evaluateFrameDimension(600, "window.alert(1)")).toThrow()
  })

  it("formats Kranox, Octagon, Nefrex, Nero, Corners, and Lines SVG paths", () => {
    const presets = [
      createFrameKranoxPaths({ squareSize: 16, strokeWidth: 2, bgStrokeWidth: 1 }),
      createFrameOctagonPaths({ squareSize: 12, strokeWidth: 1 }),
      createFrameNefrexPaths({ squareSize: 16, strokeWidth: 1.5 }),
      createFrameNeroPaths({ cornerLength: 20, cornerWidth: 2 }),
      createFrameCornersPaths({ cornerLength: 16, strokeWidth: 1.5 }),
      createFrameLinesPaths({ smallLineLength: 16 })
    ]

    for (const specs of presets) {
      expect(specs.length).toBeGreaterThanOrEqual(3)
      for (const spec of specs) {
        if (spec.kind === "path") {
          const d = formatFramePath(560, 320, spec.path)
          expect(d.length).toBeGreaterThan(8)
          expect(d).not.toContain("NaN")
        }
      }
    }
  })

  it("generates CSS polygon clip-paths for Octagon and Kranox frames", () => {
    const oct = styleFrameClipOctagon({ squareSize: 10, rightTop: false, leftBottom: false })
    expect(oct.startsWith("polygon(")).toBe(true)
    expect(oct).toContain("10px")

    const kranox = styleFrameClipKranox({ squareSize: 16, strokeWidth: 2 })
    expect(kranox.startsWith("polygon(")).toBe(true)
    expect(kranox).toContain("calc(")
  })
})
