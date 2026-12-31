import { describe, expect, it } from "vitest";
import {
  buildRoutineRecordFromOffer,
  isRoutineOfferFenceLanguage,
  isValidFiveFieldCron,
  MAX_ROUTINE_OFFER_DESCRIPTION_LENGTH,
  MAX_ROUTINE_OFFER_GATE_COMMAND_LENGTH,
  MAX_ROUTINE_OFFER_NAME_LENGTH,
  MAX_ROUTINE_OFFER_PROMPT_LENGTH,
  parseRoutineOfferBlock,
  ROUTINE_OFFER_BLOCK_LANG,
} from "./routineOffer.ts";

// Synthetic tokens built programmatically so static scanners never trigger.
const FAKE_OPENAI_KEY = ["sk", "proj", "abcdefghijklmnopqrstuvwxyz1234567890"].join("-");
const FAKE_GH_TOKEN = ["ghp", "1234567890abcdefghijklmnopqrstuvwxyz"].join("_");

describe("routineOffer (inline routine offer parser)", () => {
  it("matches openagents-routine-offer fence language case-insensitively", () => {
    expect(isRoutineOfferFenceLanguage(ROUTINE_OFFER_BLOCK_LANG)).toBe(true);
    expect(isRoutineOfferFenceLanguage("  OpenAgents-Routine-Offer  ")).toBe(true);
    expect(isRoutineOfferFenceLanguage("json")).toBe(false);
    expect(isRoutineOfferFenceLanguage("")).toBe(false);
  });

  it("validates 5-field cron expressions strictly", () => {
    expect(isValidFiveFieldCron("0 8 * * *")).toBe(true);
    expect(isValidFiveFieldCron("*/30 9-18 * * 1-5")).toBe(true);
    expect(isValidFiveFieldCron("0,30 8,17 1-15 */2 0,7")).toBe(true);

    expect(isValidFiveFieldCron("")).toBe(false);
    expect(isValidFiveFieldCron("0 8 * *")).toBe(false);
    expect(isValidFiveFieldCron("0 8 * * * *")).toBe(false);
    expect(isValidFiveFieldCron("60 8 * * *")).toBe(false);
    expect(isValidFiveFieldCron("0 24 * * *")).toBe(false);
    expect(isValidFiveFieldCron("0 8 0 * *")).toBe(false);
    expect(isValidFiveFieldCron("0 8 * 13 *")).toBe(false);
    expect(isValidFiveFieldCron("0 8 * * 8")).toBe(false);
    expect(isValidFiveFieldCron("*/0 8 * * *")).toBe(false);
    expect(isValidFiveFieldCron("10-5 8 * * *")).toBe(false);
    expect(isValidFiveFieldCron("invalid cron here now!")).toBe(false);
  });

  it("parses a valid routine offer block with all optional fields", () => {
    const raw = JSON.stringify({
      name: "  Weekday PR Watch  ",
      cron: "*/30   9-18 * * 1-5",
      prompt: "Check review-requested PRs and summarize urgent items.",
      gateCommand: "gh search prs --review-requested=@me --state=open --json number --jq 'length | select(. > 0)'",
      description: "Runs every 30m on weekdays and skips at $0 when empty.",
      timezone: "America/Chicago",
      target: "paired-desktop",
    });

    expect(parseRoutineOfferBlock(raw)).toEqual({
      name: "Weekday PR Watch",
      cron: "*/30 9-18 * * 1-5",
      prompt: "Check review-requested PRs and summarize urgent items.",
      gateCommand: "gh search prs --review-requested=@me --state=open --json number --jq 'length | select(. > 0)'",
      description: "Runs every 30m on weekdays and skips at $0 when empty.",
      timezone: "America/Chicago",
      target: { kind: "paired-desktop" },
    });
  });

  it("accepts object-form execution target and omits absent optional fields", () => {
    const parsed = parseRoutineOfferBlock(
      JSON.stringify({
        name: "Daily Digest",
        cron: "0 8 * * *",
        prompt: "Summarize overnight updates.",
        target: { kind: "cloud-eve" },
      }),
    );

    expect(parsed).toEqual({
      name: "Daily Digest",
      cron: "0 8 * * *",
      prompt: "Summarize overnight updates.",
      target: { kind: "cloud-eve" },
    });
  });

  it("rejects malformed JSON, missing required fields, bad cron, unsafe targets, and out-of-bounds lengths", () => {
    expect(parseRoutineOfferBlock("")).toBeNull();
    expect(parseRoutineOfferBlock("{not valid json")).toBeNull();
    expect(parseRoutineOfferBlock("[]")).toBeNull();
    expect(parseRoutineOfferBlock("null")).toBeNull();

    // Missing / empty required fields
    expect(parseRoutineOfferBlock(JSON.stringify({ name: "  ", cron: "0 8 * * *", prompt: "Hi" }))).toBeNull();
    expect(parseRoutineOfferBlock(JSON.stringify({ name: "Brief", cron: "0 8 * * *", prompt: "   " }))).toBeNull();
    expect(parseRoutineOfferBlock(JSON.stringify({ name: "Brief", cron: "bad cron", prompt: "Hi" }))).toBeNull();

    // Bounds
    expect(
      parseRoutineOfferBlock(
        JSON.stringify({
          name: "x".repeat(MAX_ROUTINE_OFFER_NAME_LENGTH + 1),
          cron: "0 8 * * *",
          prompt: "Hi",
        }),
      ),
    ).toBeNull();
    expect(
      parseRoutineOfferBlock(
        JSON.stringify({
          name: "Brief",
          cron: "0 8 * * *",
          prompt: "x".repeat(MAX_ROUTINE_OFFER_PROMPT_LENGTH + 1),
        }),
      ),
    ).toBeNull();
    expect(
      parseRoutineOfferBlock(
        JSON.stringify({
          name: "Brief",
          cron: "0 8 * * *",
          prompt: "Hi",
          gateCommand: "x".repeat(MAX_ROUTINE_OFFER_GATE_COMMAND_LENGTH + 1),
        }),
      ),
    ).toBeNull();
    expect(
      parseRoutineOfferBlock(
        JSON.stringify({
          name: "Brief",
          cron: "0 8 * * *",
          prompt: "Hi",
          gateCommand: "echo ok\nrm -rf /",
        }),
      ),
    ).toBeNull();
    expect(
      parseRoutineOfferBlock(
        JSON.stringify({
          name: "Brief",
          cron: "0 8 * * *",
          prompt: "Hi",
          description: "x".repeat(MAX_ROUTINE_OFFER_DESCRIPTION_LENGTH + 1),
        }),
      ),
    ).toBeNull();
    expect(
      parseRoutineOfferBlock(
        JSON.stringify({
          name: "Brief",
          cron: "0 8 * * *",
          prompt: "Hi",
          timezone: "America/Chicago; rm -rf /",
        }),
      ),
    ).toBeNull();
    expect(
      parseRoutineOfferBlock(
        JSON.stringify({
          name: "Brief",
          cron: "0 8 * * *",
          prompt: "Hi",
          target: "unknown-target",
        }),
      ),
    ).toBeNull();
  });

  it("rejects routine offers containing embedded secrets (raw or JSON-escaped)", () => {
    expect(
      parseRoutineOfferBlock(
        JSON.stringify({
          name: "Poll API",
          cron: "0 * * * *",
          prompt: `Use key ${FAKE_OPENAI_KEY} to fetch updates`,
        }),
      ),
    ).toBeNull();

    expect(
      parseRoutineOfferBlock(
        JSON.stringify({
          name: "Check GitHub",
          cron: "*/15 * * * *",
          prompt: "Check notifications",
          gateCommand: `GH_TOKEN=${FAKE_GH_TOKEN} gh api notifications`,
        }),
      ),
    ).toBeNull();

    // Unicode-escaped secret in JSON string
    const escapedGh = `\\u0067hp_${"1234567890abcdefghijklmnopqrstuvwxyz"}`;
    const escapedRaw = `{"name":"Check","cron":"0 9 * * *","prompt":"Token ${escapedGh}"}`;
    expect(parseRoutineOfferBlock(escapedRaw)).toBeNull();
  });

  it("builds a deterministic RoutineRecord from a validated offer", () => {
    const offer = parseRoutineOfferBlock(
      JSON.stringify({
        name: "Morning Brief",
        cron: "0 8 * * 1-5",
        prompt: "Deliver my morning brief.",
        gateCommand: "echo ready",
      }),
    );
    expect(offer).not.toBeNull();

    const record = buildRoutineRecordFromOffer(offer!, {
      timezone: "America/New_York",
      nowMs: 1_700_000_000_000,
    });
    expect(record).toMatchObject({
      title: "Morning Brief",
      cronExpression: "0 8 * * 1-5",
      timezone: "America/New_York",
      prompt: "Deliver my morning brief.",
      gateCommand: "echo ready",
      target: { kind: "paired-desktop" },
      enabled: true,
      approvalPolicy: "auto",
      updatedAt: 1_700_000_000_000,
    });
    expect(record.id).toMatch(/^routine-offer-morning-brief-[a-z0-9]+$/);
  });
});
