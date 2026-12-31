import {
  buildRoutineInputFromPreset,
  isPresetInstalled,
  ROUTINE_PRESETS,
} from "@openagentsinc/shared/app";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@stylexjs/stylex", () => ({
  create: <T extends Record<string, unknown>>(styles: T) => styles,
  defineVars: <T extends Record<string, unknown>>(vars: T) => vars,
  defineConsts: <T extends Record<string, unknown>>(consts: T) => consts,
  createTheme: <T extends Record<string, unknown>>(_vars: unknown, overrides: T) => overrides,
  keyframes: () => "oa-anim",
  props: (...styles: unknown[]) => ({
    className: styles.filter(Boolean).length > 0 ? "stylex" : undefined,
  }),
}));
import {
  formatRoutineNextRun,
  formatRoutineSchedule,
  formatRoutineStatus,
  formatRunDuration,
  formatTargetLabel,
  RoutinesPanel,
  validateNewRoutineForm,
} from "./RoutinesPanel.tsx";

describe("RoutinesPanel formatting helpers", () => {
  it("formats all routine and run statuses with restrained labels and tones", () => {
    expect(formatRoutineStatus("succeeded")).toEqual({ label: "Completed", tone: "ok" });
    expect(formatRoutineStatus("completed")).toEqual({ label: "Completed", tone: "ok" });
    expect(formatRoutineStatus("skipped-gate")).toEqual({
      label: "Skipped (no changes)",
      tone: "muted",
    });
    expect(formatRoutineStatus("failed")).toEqual({ label: "Failed", tone: "error" });
    expect(formatRoutineStatus("running")).toEqual({ label: "Running…", tone: "active" });
    expect(formatRoutineStatus("awaiting-approval")).toEqual({
      label: "Awaiting decision",
      tone: "warn",
    });
    expect(formatRoutineStatus(undefined)).toEqual({ label: "Idle", tone: "muted" });
  });

  it("formats cron schedule with optional timezone", () => {
    expect(formatRoutineSchedule("0 8 * * 1-5", "America/Los_Angeles")).toBe(
      "0 8 * * 1-5 · America/Los_Angeles",
    );
    expect(formatRoutineSchedule("  */15 * * * *  ", "   ")).toBe("*/15 * * * *");
    expect(formatRoutineSchedule("30 7 * * *")).toBe("30 7 * * *");
  });

  it("formats next run timestamps across paused, due, minutes, hours, and multi-day spans", () => {
    const now = Date.UTC(2026, 11, 31, 8, 0, 0);
    expect(formatRoutineNextRun(now + 60_000, false, now)).toBe("Paused");
    expect(formatRoutineNextRun(undefined, true, now)).toBe("Unscheduled");
    expect(formatRoutineNextRun(now - 5_000, true, now)).toBe("Due now");
    expect(formatRoutineNextRun(now + 12 * 60_000, true, now)).toBe("In 12m");
    expect(formatRoutineNextRun(now + 2 * 60 * 60_000, true, now)).toBe("In 2h");
    expect(formatRoutineNextRun(now + 95 * 60_000, true, now)).toBe("In 1h 35m");

    const multiDay = formatRoutineNextRun(now + 3 * 24 * 60 * 60_000, true, now);
    expect(multiDay.length).toBeGreaterThan(0);
    expect(multiDay).not.toBe("Unscheduled");
  });

  it("formats run durations across running, ms, seconds, and minutes", () => {
    expect(formatRunDuration(1_000, undefined)).toBe("running");
    expect(formatRunDuration(1_000, 1_450)).toBe("450ms");
    expect(formatRunDuration(1_000, 4_250)).toBe("3.3s");
    expect(formatRunDuration(0, 125_000)).toBe("2m 5s");
  });

  it("formats execution target labels concisely", () => {
    expect(formatTargetLabel({ kind: "auto-hybrid" })).toBe("Auto");
    expect(formatTargetLabel({ kind: "paired-desktop" })).toBe("Local Mac");
    expect(formatTargetLabel({ kind: "cloud-eve" })).toBe("Cloud");
  });
});

describe("validateNewRoutineForm", () => {
  it("accepts a valid routine form with optional gateCommand and normalizes whitespace", () => {
    const res = validateNewRoutineForm({
      title: "  PR Triage  ",
      cronExpression: "  */30   9-17 * *   1-5 ",
      prompt: "  Summarize open PRs needing review.  ",
      gateCommand: "  gh pr list --json number  ",
      targetKind: "paired-desktop",
      timezone: "America/New_York",
    });

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value).toEqual({
        title: "PR Triage",
        cronExpression: "*/30 9-17 * * 1-5",
        prompt: "Summarize open PRs needing review.",
        gateCommand: "gh pr list --json number",
        target: { kind: "paired-desktop" },
        timezone: "America/New_York",
      });
    }
  });

  it("omits blank gateCommand and defaults timezone when omitted", () => {
    const res = validateNewRoutineForm({
      title: "Daily Brief",
      cronExpression: "0 8 * * *",
      prompt: "Give me my morning brief.",
      gateCommand: "   ",
      targetKind: "auto-hybrid",
    });

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.gateCommand).toBeUndefined();
      expect(res.value.timezone.length).toBeGreaterThan(0);
      expect(res.value.target).toEqual({ kind: "auto-hybrid" });
    }
  });

  it("rejects missing title, overly long title, invalid cron, or missing prompt", () => {
    expect(
      validateNewRoutineForm({
        title: "   ",
        cronExpression: "0 8 * * *",
        prompt: "Check inbox",
        targetKind: "cloud-eve",
      }).ok,
    ).toBe(false);

    expect(
      validateNewRoutineForm({
        title: "a".repeat(201),
        cronExpression: "0 8 * * *",
        prompt: "Check inbox",
        targetKind: "cloud-eve",
      }).ok,
    ).toBe(false);

    expect(
      validateNewRoutineForm({
        title: "Bad cron field count",
        cronExpression: "0 8 * *",
        prompt: "Check inbox",
        targetKind: "cloud-eve",
      }).ok,
    ).toBe(false);

    expect(
      validateNewRoutineForm({
        title: "Out of bounds hour",
        cronExpression: "0 25 * * *",
        prompt: "Check inbox",
        targetKind: "cloud-eve",
      }).ok,
    ).toBe(false);

    expect(
      validateNewRoutineForm({
        title: "Missing prompt",
        cronExpression: "0 8 * * *",
        prompt: "   ",
        targetKind: "cloud-eve",
      }).ok,
    ).toBe(false);
  });
});

describe("RoutinesPanel rendering", () => {
  it("renders initial empty state with single primary New routine CTA and Presets hairline list", () => {
    const html = renderToStaticMarkup(createElement(RoutinesPanel, {}));
    expect(html).toContain('aria-label="Scheduled routines"');
    expect(html).toContain(">Routines<");
    expect(html).toContain(">New routine<");
    expect(html).toContain("No scheduled routines yet.");
    expect(html).toContain('aria-label="Routine presets"');
    expect(html).toContain(">Presets<");
    for (const preset of ROUTINE_PRESETS) {
      expect(html).toContain(preset.title);
    }
    expect(html).toContain(">Add<");
  });
});

describe("RoutinesPanel preset integration", () => {
  it("validates every shared preset through validateNewRoutineForm", () => {
    for (const preset of ROUTINE_PRESETS) {
      const res = validateNewRoutineForm({
        title: preset.title,
        cronExpression: preset.cronExpression,
        prompt: preset.prompt,
        gateCommand: preset.gateCommand,
        targetKind: preset.target.kind,
        timezone: "America/Los_Angeles",
      });
      expect(res.ok).toBe(true);
    }
  });

  it("detects installed presets cleanly from built UpsertRoutineInput records", () => {
    const installed = ROUTINE_PRESETS.slice(0, 2).map((p) =>
      buildRoutineInputFromPreset(p.id, "UTC", 1_735_600_000_000),
    );
    expect(isPresetInstalled(ROUTINE_PRESETS[0]!, installed)).toBe(true);
    expect(isPresetInstalled(ROUTINE_PRESETS[1]!, installed)).toBe(true);
    expect(isPresetInstalled(ROUTINE_PRESETS[2]!, installed)).toBe(false);
    expect(isPresetInstalled(ROUTINE_PRESETS[3]!, installed)).toBe(false);
  });
});
