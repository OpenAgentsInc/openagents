import { describe, expect, it } from "vitest";
import type { BrowserDeviceAuthChallenge } from "./cloudAccount.ts";
import {
  PLAN_LADDER_ORDER,
  buildPlanLadderItems,
  computeDevicePollSchedule,
  formatAccountSubtitle,
  initialsForName,
  resolveAuthStep,
} from "./accountCreditsModel.ts";

describe("accountCreditsModel", () => {
  describe("initialsForName", () => {
    it("uses first letter of first two words for multi-word display names", () => {
      expect(initialsForName("Christopher David", "chris@openagents.com")).toBe("CD");
      expect(initialsForName("  ada   lovelace  ", "ada@example.com")).toBe("AL");
    });

    it("uses first two characters for single-word names and falls back to email or OA", () => {
      expect(initialsForName("Satoshi", "satoshi@example.com")).toBe("SA");
      expect(initialsForName("", "chris@openagents.com")).toBe("CH");
      expect(initialsForName("   ", "")).toBe("OA");
    });
  });

  describe("formatAccountSubtitle", () => {
    it("returns plain email when handle is missing or blank", () => {
      expect(formatAccountSubtitle("chris@openagents.com")).toBe("chris@openagents.com");
      expect(formatAccountSubtitle("chris@openagents.com", null)).toBe("chris@openagents.com");
      expect(formatAccountSubtitle("chris@openagents.com", "   ")).toBe("chris@openagents.com");
    });

    it("appends a single @-prefixed handle when present", () => {
      expect(formatAccountSubtitle("chris@openagents.com", "chris")).toBe(
        "chris@openagents.com · @chris",
      );
      expect(formatAccountSubtitle("chris@openagents.com", "@@chris")).toBe(
        "chris@openagents.com · @chris",
      );
    });
  });

  describe("buildPlanLadderItems", () => {
    it("returns all plan tiers in canonical order with exactly one active tier", () => {
      const items = buildPlanLadderItems("super");
      expect(items.map((item) => item.id)).toEqual(PLAN_LADDER_ORDER);
      expect(items.filter((item) => item.active).map((item) => item.id)).toEqual(["super"]);
      expect(items.find((item) => item.id === "free")?.label).toBe("Free $0 + $5");
      expect(items.find((item) => item.id === "ultra")?.label).toBe("Ultra $200");
    });
  });

  describe("computeDevicePollSchedule", () => {
    it("enforces a 2500ms floor on poll interval and a 600s cap on expiry", () => {
      expect(computeDevicePollSchedule({ intervalSec: 1, expiresInSec: 900 })).toEqual({
        intervalMs: 2500,
        maxDurationMs: 600_000,
      });
      expect(computeDevicePollSchedule({ intervalSec: 5, expiresInSec: 120 })).toEqual({
        intervalMs: 5000,
        maxDurationMs: 120_000,
      });
      expect(computeDevicePollSchedule({ intervalSec: 0, expiresInSec: -10 })).toEqual({
        intervalMs: 2500,
        maxDurationMs: 0,
      });
    });
  });

  describe("resolveAuthStep", () => {
    const sampleChallenge: BrowserDeviceAuthChallenge = {
      deviceCode: "dev_123",
      userCode: "ABCD-EFGH",
      verificationUri: "https://openagents.com/device",
      verificationUriComplete: "https://openagents.com/device?code=ABCD-EFGH",
      expiresInSec: 300,
      intervalSec: 5,
    };

    it("prioritizes device challenge over code step and email step", () => {
      expect(resolveAuthStep({ deviceChallenge: sampleChallenge, codeSent: true })).toBe("device");
      expect(resolveAuthStep({ deviceChallenge: sampleChallenge, codeSent: false })).toBe("device");
      expect(resolveAuthStep({ deviceChallenge: null, codeSent: true })).toBe("code");
      expect(resolveAuthStep({ deviceChallenge: null, codeSent: false })).toBe("email");
    });
  });
});
