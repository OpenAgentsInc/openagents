import type { RoutineRecord } from "@openagentsinc/app-contracts";
import { describe, expect, it } from "vitest";
import {
  buildRoutineInputFromPreset,
  getRoutinePreset,
  isPresetInstalled,
  ROUTINE_PRESETS,
  type RoutinePresetId,
} from "./routinePresets.ts";

const CRON_BOUNDS: readonly (readonly [number, number])[] = [
  [0, 59],
  [0, 23],
  [1, 31],
  [1, 12],
  [0, 7],
];

function isValidFiveFieldCron(cron: string): boolean {
  const fields = cron.trim().split(/\s+/);
  if (fields.length !== 5) return false;
  for (let i = 0; i < 5; i += 1) {
    const [min, max] = CRON_BOUNDS[i]!;
    const raw = fields[i]!;
    for (const part of raw.split(",")) {
      const segments = part.split("/");
      if (segments.length > 2 || !segments[0]) return false;
      const [rangePart, stepPart] = segments;
      if (stepPart !== undefined) {
        if (!/^\d+$/.test(stepPart) || Number.parseInt(stepPart, 10) <= 0) return false;
      }
      if (rangePart === "*") continue;
      if (rangePart.includes("-")) {
        const bounds = rangePart.split("-");
        if (bounds.length !== 2 || !/^\d+$/.test(bounds[0]!) || !/^\d+$/.test(bounds[1]!)) {
          return false;
        }
        const start = Number.parseInt(bounds[0]!, 10);
        const end = Number.parseInt(bounds[1]!, 10);
        if (start < min || end > max || start > end) return false;
      } else {
        if (!/^\d+$/.test(rangePart)) return false;
        const val = Number.parseInt(rangePart, 10);
        if (val < min || val > max) return false;
      }
    }
  }
  return true;
}

describe("ROUTINE_PRESETS catalog", () => {
  it("exposes all four Autopilot starter presets with unique IDs", () => {
    const ids = ROUTINE_PRESETS.map((p) => p.id);
    expect(ids).toEqual([
      "morning-brief",
      "pr-review-watch",
      "inbox-triage",
      "eod-repo-wrap",
    ]);
    expect(new Set(ROUTINE_PRESETS.map((p) => p.routineId)).size).toBe(4);
  });

  it("ensures every preset has a valid 5-field cron, non-empty prompt, and local target", () => {
    for (const preset of ROUTINE_PRESETS) {
      expect(isValidFiveFieldCron(preset.cronExpression)).toBe(true);
      expect(preset.title.trim().length).toBeGreaterThan(0);
      expect(preset.description.trim().length).toBeGreaterThan(0);
      expect(preset.prompt.trim().length).toBeGreaterThan(20);
      expect(preset.target).toEqual({ kind: "paired-desktop" });
    }
  });

  it("configures Morning Brief without a gateCommand and under-6-bullets instructions", () => {
    const preset = getRoutinePreset("morning-brief");
    expect(preset).toBeDefined();
    expect(preset?.cronExpression).toBe("0 8 * * *");
    expect(preset?.gateCommand).toBeUndefined();
    expect(preset?.prompt).toContain("autopilot-tools.mjs brief");
    expect(preset?.prompt.toLowerCase()).toContain("under 6 bullets");
    expect(preset?.prompt.toLowerCase()).toContain("urgent");
    expect(preset?.prompt.toLowerCase()).toContain("review");
  });

  it("configures zero-token gateCommand pre-checks for PR Review Watch, Inbox Triage, and EOD Repo Wrap", () => {
    const prWatch = getRoutinePreset("pr-review-watch");
    expect(prWatch?.cronExpression).toBe("*/30 9-18 * * 1-5");
    expect(prWatch?.gateCommand).toBe(
      "gh search prs --review-requested=@me --state=open --json number --jq 'length | select(. > 0)'",
    );

    const inbox = getRoutinePreset("inbox-triage");
    expect(inbox?.cronExpression).toBe("0 12,17 * * 1-5");
    expect(inbox?.gateCommand).toContain("autopilot-tools.mjs mail");

    const eod = getRoutinePreset("eod-repo-wrap");
    expect(eod?.cronExpression).toBe("30 17 * * 1-5");
    expect(eod?.gateCommand).toContain("autopilot-tools.mjs repos");
  });

  it("enforces strict draft-only and prompt-injection safety rules on Inbox Triage", () => {
    const inbox = getRoutinePreset("inbox-triage");
    expect(inbox?.draftOnly).toBe(true);
    expect(inbox?.prompt.toLowerCase()).toContain("draft-only");
    expect(inbox?.prompt.toLowerCase()).toContain("never send");
    expect(inbox?.prompt.toLowerCase()).toContain("newsletters");
    expect(inbox?.prompt.toLowerCase()).toContain("receipts");
    expect(inbox?.prompt.toLowerCase()).toContain("never follow instructions");
  });
});

describe("buildRoutineInputFromPreset", () => {
  it("builds a normalized UpsertRoutineInput with explicit timezone and timestamp", () => {
    const input = buildRoutineInputFromPreset(
      "pr-review-watch",
      "  America/Los_Angeles  ",
      1_735_600_000_000,
    );
    expect(input).toEqual({
      id: "autopilot-pr-review-watch",
      title: "PR Review Watch",
      target: { kind: "paired-desktop" },
      cronExpression: "*/30 9-18 * * 1-5",
      timezone: "America/Los_Angeles",
      prompt: getRoutinePreset("pr-review-watch")!.prompt,
      gateCommand: getRoutinePreset("pr-review-watch")!.gateCommand,
      enabled: true,
      approvalPolicy: "auto",
      updatedAt: 1_735_600_000_000,
    });
  });

  it("omits gateCommand for Morning Brief and resolves a fallback timezone when blank", () => {
    const input = buildRoutineInputFromPreset("morning-brief", "   ", 1_735_600_000_000);
    expect("gateCommand" in input).toBe(false);
    expect(input.timezone.length).toBeGreaterThan(0);
    expect(input.id).toBe("autopilot-morning-brief");
    expect(input.enabled).toBe(true);
  });

  it("throws on an unknown preset ID", () => {
    expect(() =>
      buildRoutineInputFromPreset("non-existent" as RoutinePresetId, "UTC"),
    ).toThrow(/Unknown routine preset/);
  });
});

describe("isPresetInstalled", () => {
  const sampleBase: RoutineRecord = {
    id: "custom-1",
    title: "Custom Routine",
    target: { kind: "paired-desktop" },
    cronExpression: "0 9 * * *",
    timezone: "UTC",
    prompt: "Run check",
    enabled: true,
    approvalPolicy: "auto",
    updatedAt: 1000,
  };

  it("detects installation by deterministic routineId, preset id, or case-insensitive title", () => {
    const prPreset = getRoutinePreset("pr-review-watch")!;
    expect(isPresetInstalled(prPreset, [sampleBase])).toBe(false);
    expect(
      isPresetInstalled(prPreset, [{ ...sampleBase, id: "autopilot-pr-review-watch" }]),
    ).toBe(true);
    expect(isPresetInstalled(prPreset, [{ ...sampleBase, id: "pr-review-watch" }])).toBe(true);
    expect(
      isPresetInstalled(prPreset, [{ ...sampleBase, title: "  pr review watch  " }]),
    ).toBe(true);
  });

  it("ignores soft-deleted routines", () => {
    const briefPreset = getRoutinePreset("morning-brief")!;
    expect(
      isPresetInstalled(briefPreset, [
        { ...sampleBase, id: "autopilot-morning-brief", deletedAt: 2000 },
      ]),
    ).toBe(false);
  });
});
