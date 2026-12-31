import { describe, expect, it } from "vitest";
import {
  computeEffortBars,
  DEFAULT_AGY_EFFORT,
  DEFAULT_AGY_MODEL_ID,
  groupAgyModels,
  resolveAgyCliSelection,
} from "./agyModels.ts";

describe("groupAgyModels", () => {
  it("filters out Argon, Hydrogen, and <4 models and pins Gemini Neon Medium as default", () => {
    const families = groupAgyModels([
      { id: "gemini-4-carbon-medium", label: "Gemini Carbon (Medium)" },
      { id: "gemini-4-argon-high", label: "Gemini Argon (High)" },
      { id: "gemini-4-hydrogen-medium", label: "Gemini Hydrogen (Medium)" },
      { id: "gemini-3.8-flash-high", label: "Gemini 3.8 Flash (High)" },
      { id: "gemini-3.1-pro-high", label: "Gemini 3.1 Pro (High)" },
      { id: "gemini-pro-orchestrator", label: "Orchestrator" },
      { id: "gemini-helium-high", label: "Gemini Helium (High)" },
      { id: "gemini-4-neon-high", label: "Gemini Neon (High)" },
      { id: "gemini-4-neon-xhigh", label: "Gemini Neon (Extra High)" },
      { id: "gemini-4-neon-low", label: "Gemini Neon (Low)" },
      { id: "gemini-4-neon-medium", label: "Gemini Neon (Medium)" },
    ]);

    expect(families.map((f) => f.familyId)).toEqual([
      "gemini-4-neon",
      "gemini-4-carbon",
      "gemini-helium",
    ]);

    const neon = families[0]!;
    expect(neon.label).toBe("Gemini Neon");
    expect(neon.efforts).toEqual(["low", "medium", "high", "xhigh"]);
    expect(neon.defaultEffort).toBe("medium");

    expect(
      resolveAgyCliSelection(families, DEFAULT_AGY_MODEL_ID, DEFAULT_AGY_EFFORT),
    ).toEqual({
      model: "gemini-4-neon-medium",
      effort: "medium",
    });

    expect(resolveAgyCliSelection(families, "", "medium")).toEqual({
      model: "gemini-4-neon-medium",
      effort: "medium",
    });
  });

  it("computes rising EffortGlyph bar counts", () => {
    expect(computeEffortBars(["low", "medium", "high", "xhigh"], "low")).toEqual({
      count: 4,
      filled: 1,
    });
    expect(computeEffortBars(["low", "medium", "high", "xhigh"], "high")).toEqual({
      count: 4,
      filled: 3,
    });
    expect(computeEffortBars(["none", "low", "medium", "high"], "none")).toEqual({
      count: 3,
      filled: 0,
    });
  });
});
