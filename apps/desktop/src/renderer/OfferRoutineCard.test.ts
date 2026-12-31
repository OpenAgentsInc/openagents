import type { RoutineRecord } from "@openagentsinc/app-contracts";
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
import { ChatMarkdown } from "./ChatMarkdown.tsx";
import {
  enableRoutineFromOffer,
  OfferRoutineCard,
  type RoutineUpsertWriter,
} from "./OfferRoutineCard.tsx";

// Synthetic token built programmatically so static scanners never trigger.
const FAKE_GH_TOKEN = ["ghp", "1234567890abcdefghijklmnopqrstuvwxyz"].join("_");

describe("OfferRoutineCard rendering", () => {
  it("renders routine name, schedule, optional local check indicator, Enable routine CTA, and Not now dismiss", () => {
    const html = renderToStaticMarkup(
      createElement(OfferRoutineCard, {
        offer: {
          name: "PR Review Watch",
          cron: "*/30 9-18 * * 1-5",
          prompt: "Summarize review-requested GitHub PRs.",
          gateCommand: "gh search prs --review-requested=@me --state=open --json number --jq 'length | select(. > 0)'",
          description: "Checks review-requested PRs on weekdays.",
          timezone: "America/Chicago",
        },
      }),
    );

    expect(html).toContain('aria-label="Routine offer: PR Review Watch"');
    expect(html).toContain('data-routine-cron="*/30 9-18 * * 1-5"');
    expect(html).toContain(">PR Review Watch<");
    expect(html).toContain("*/30 9-18 * * 1-5 · America/Chicago");
    expect(html).toContain('title="Runs a local check before waking Autopilot"');
    expect(html).toContain(">Local check<");
    expect(html).not.toContain("$0 gate");
    expect(html).toContain("Checks review-requested PRs on weekdays.");
    expect(html).toContain(">Enable routine<");
    expect(html).toContain(">Not now<");
  });

  it("omits the local check indicator when no gateCommand is present", () => {
    const html = renderToStaticMarkup(
      createElement(OfferRoutineCard, {
        offer: {
          name: "Morning Brief",
          cron: "0 8 * * *",
          prompt: "Deliver my daily morning brief.",
        },
      }),
    );

    expect(html).toContain(">Morning Brief<");
    expect(html).toContain(">0 8 * * *<");
    expect(html).not.toContain("Local check");
    expect(html).not.toContain("$0 gate");
    expect(html).toContain(">Enable routine<");
    expect(html).toContain(">Not now<");
  });

  it("wires into ChatMarkdown for valid openagents-routine-offer fenced blocks", () => {
    const markdown = [
      "Want me to keep checking this every weekday morning?",
      "",
      "```openagents-routine-offer",
      JSON.stringify({
        name: "Weekday PR Watch",
        cron: "0 9 * * 1-5",
        prompt: "Check open PRs waiting on my review.",
        gateCommand: "echo 1",
      }),
      "```",
    ].join("\n");

    const html = renderToStaticMarkup(createElement(ChatMarkdown, { text: markdown }));
    expect(html).toContain('aria-label="Routine offer: Weekday PR Watch"');
    expect(html).toContain('data-routine-cron="0 9 * * 1-5"');
    expect(html).toContain(">Weekday PR Watch<");
    expect(html).toContain(">Local check<");
    expect(html).toContain(">Enable routine<");
  });

  it("falls back to a standard code block on invalid JSON, invalid cron, or embedded secrets", () => {
    const invalidJson = [
      "```openagents-routine-offer",
      "{not-valid-json",
      "```",
    ].join("\n");
    const htmlBadJson = renderToStaticMarkup(createElement(ChatMarkdown, { text: invalidJson }));
    expect(htmlBadJson).not.toContain("data-routine-cron=");
    expect(htmlBadJson).toContain('data-code-block="true"');

    const invalidCron = [
      "```openagents-routine-offer",
      '{"name":"Bad","cron":"99 99 * * *","prompt":"Hi"}',
      "```",
    ].join("\n");
    const htmlBadCron = renderToStaticMarkup(createElement(ChatMarkdown, { text: invalidCron }));
    expect(htmlBadCron).not.toContain("data-routine-cron=");
    expect(htmlBadCron).toContain('data-code-block="true"');

    const withSecret = [
      "```openagents-routine-offer",
      JSON.stringify({
        name: "Unsafe",
        cron: "0 9 * * *",
        prompt: `Use ${FAKE_GH_TOKEN} to query GitHub`,
      }),
      "```",
    ].join("\n");
    const htmlSecret = renderToStaticMarkup(createElement(ChatMarkdown, { text: withSecret }));
    expect(htmlSecret).not.toContain("data-routine-cron=");
    expect(htmlSecret).toContain('data-code-block="true"');
  });
});

describe("enableRoutineFromOffer (1-tap upsertRoutine persistence)", () => {
  it("calls upsertRoutine with a well-formed RoutineRecord and returns the saved routine", async () => {
    const upsertRoutine = vi.fn(async (record: RoutineRecord) => record);
    const writer: RoutineUpsertWriter = { upsertRoutine };

    const res = await enableRoutineFromOffer(
      {
        name: "EOD Repo Wrap",
        cron: "30 17 * * 1-5",
        prompt: "Summarize dirty repos and unpushed commits.",
        gateCommand: "git status --porcelain",
        timezone: "America/Chicago",
      },
      writer,
    );

    expect(upsertRoutine).toHaveBeenCalledTimes(1);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.routine).toMatchObject({
        title: "EOD Repo Wrap",
        cronExpression: "30 17 * * 1-5",
        timezone: "America/Chicago",
        prompt: "Summarize dirty repos and unpushed commits.",
        gateCommand: "git status --porcelain",
        enabled: true,
        approvalPolicy: "auto",
        target: { kind: "paired-desktop" },
      });
    }
  });

  it("fails closed when upsertRoutine returns null, throws, or bridge is unavailable", async () => {
    const nullWriter: RoutineUpsertWriter = {
      upsertRoutine: async () => null,
    };
    const resNull = await enableRoutineFromOffer(
      { name: "Test", cron: "0 8 * * *", prompt: "Run check" },
      nullWriter,
    );
    expect(resNull.ok).toBe(false);

    const throwingWriter: RoutineUpsertWriter = {
      upsertRoutine: async () => {
        throw new Error("sqlite busy");
      },
    };
    const resThrow = await enableRoutineFromOffer(
      { name: "Test", cron: "0 8 * * *", prompt: "Run check" },
      throwingWriter,
    );
    expect(resThrow.ok).toBe(false);

    const resMissing = await enableRoutineFromOffer(
      { name: "Test", cron: "0 8 * * *", prompt: "Run check" },
      null,
    );
    expect(resMissing.ok).toBe(false);
    if (!resMissing.ok) {
      expect(resMissing.error).toContain("unavailable");
    }
  });
});
