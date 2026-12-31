import { describe, expect, it, vi } from "vitest";
import {
  computeTrafficLightSafeZoneX,
  computeTrafficLightY,
  createHapticRateLimiter,
  DEFAULT_DESKTOP_BOOT_STATE,
  DESKTOP_BOOT_STATE_ARG_PREFIX,
  MAX_DESKTOP_BOOT_STATE_ENCODED_LENGTH,
  parseDesktopBootStateArgv,
  serializeDesktopBootState,
  validateTrafficLightPositionInput,
  type DesktopBootState,
} from "./windowChromeMath.ts";

describe("computeTrafficLightY", () => {
  it("matches baseline macOS traffic-light alignment at 100% zoom", () => {
    // baseY = 0 + Math.floor((40 - 16) / 2) = 12
    // yNative = Math.round((12 + 8) * 1 - 8) + 1 = 13
    expect(computeTrafficLightY({ headerHeight: 40, marginTop: 0, zoomFactor: 1 })).toBe(13);
  });

  it("compensates accurately across 80% - 150% Chromium zoom levels", () => {
    // baseY = 12 -> (12 + 8) = 20
    expect(computeTrafficLightY({ headerHeight: 40, marginTop: 0, zoomFactor: 0.8 })).toBe(9);
    expect(computeTrafficLightY({ headerHeight: 40, marginTop: 0, zoomFactor: 0.9 })).toBe(11);
    expect(computeTrafficLightY({ headerHeight: 40, marginTop: 0, zoomFactor: 1.1 })).toBe(15);
    expect(computeTrafficLightY({ headerHeight: 40, marginTop: 0, zoomFactor: 1.25 })).toBe(18);
    expect(computeTrafficLightY({ headerHeight: 40, marginTop: 0, zoomFactor: 1.5 })).toBe(23);
  });

  it("incorporates marginTop and odd header heights using Math.floor", () => {
    // baseY = 4 + Math.floor((45 - 16) / 2) = 4 + 14 = 18
    // yNative = Math.round((18 + 8) * 1.25 - 8) + 1 = Math.round(24.5) + 1 = 26
    expect(computeTrafficLightY({ headerHeight: 45, marginTop: 4, zoomFactor: 1.25 })).toBe(26);
  });

  it("clamps safely to >= 1 for tiny headers or low zoom", () => {
    expect(computeTrafficLightY({ headerHeight: 8, marginTop: 0, zoomFactor: 0.5 })).toBe(1);
    expect(computeTrafficLightY({ headerHeight: 0, marginTop: -20, zoomFactor: 1 })).toBe(1);
  });

  it("falls back cleanly when optional or non-finite values are supplied", () => {
    expect(computeTrafficLightY({ headerHeight: 40 })).toBe(13);
    expect(
      computeTrafficLightY({ headerHeight: Number.NaN, marginTop: Number.POSITIVE_INFINITY, zoomFactor: 0 }),
    ).toBe(13);
  });
});

describe("computeTrafficLightSafeZoneX", () => {
  it("computes CSS safe-zone width with default cluster width (52) and gutter (12)", () => {
    expect(computeTrafficLightSafeZoneX({ x: 14, zoomFactor: 1 })).toBe(78);
    expect(computeTrafficLightSafeZoneX({ x: 12, zoomFactor: 1 })).toBe(76);
  });

  it("scales inversely with Chromium zoomFactor across 80% - 150%", () => {
    expect(computeTrafficLightSafeZoneX({ x: 14, zoomFactor: 0.8 })).toBeCloseTo(97.5, 6);
    expect(computeTrafficLightSafeZoneX({ x: 14, zoomFactor: 1.25 })).toBeCloseTo(62.4, 6);
    expect(computeTrafficLightSafeZoneX({ x: 14, zoomFactor: 1.5 })).toBeCloseTo(52, 6);
  });

  it("supports custom buttonClusterWidth and gutter overrides", () => {
    expect(
      computeTrafficLightSafeZoneX({
        x: 16,
        zoomFactor: 1,
        buttonClusterWidth: 56,
        gutter: 16,
      }),
    ).toBe(88);
  });
});

describe("validateTrafficLightPositionInput", () => {
  it("accepts finite bounded inputs and fills optional defaults", () => {
    expect(
      validateTrafficLightPositionInput({
        x: 14,
        headerHeight: 40,
        marginTop: 2,
        zoomFactor: 1.25,
      }),
    ).toEqual({ x: 14, headerHeight: 40, marginTop: 2, zoomFactor: 1.25 });

    expect(validateTrafficLightPositionInput({ x: 14, headerHeight: 40 }, 1.1)).toEqual({
      x: 14,
      headerHeight: 40,
      marginTop: 0,
      zoomFactor: 1.1,
    });
  });

  it("rejects non-objects, non-finite numbers, and out-of-bounds values", () => {
    expect(validateTrafficLightPositionInput(null)).toBeNull();
    expect(validateTrafficLightPositionInput([])).toBeNull();
    expect(validateTrafficLightPositionInput({ x: -1, headerHeight: 40 })).toBeNull();
    expect(validateTrafficLightPositionInput({ x: 250, headerHeight: 40 })).toBeNull();
    expect(validateTrafficLightPositionInput({ x: 14, headerHeight: 10 })).toBeNull();
    expect(validateTrafficLightPositionInput({ x: 14, headerHeight: 500 })).toBeNull();
    expect(validateTrafficLightPositionInput({ x: 14, headerHeight: 40, marginTop: -5 })).toBeNull();
    expect(validateTrafficLightPositionInput({ x: 14, headerHeight: 40, zoomFactor: 0 })).toBeNull();
    expect(validateTrafficLightPositionInput({ x: 14, headerHeight: 40, zoomFactor: 10 })).toBeNull();
    expect(validateTrafficLightPositionInput({ x: Number.NaN, headerHeight: 40 })).toBeNull();
  });
});

describe("serializeDesktopBootState / parseDesktopBootStateArgv", () => {
  const sampleState: DesktopBootState = {
    shouldUseHighContrastColors: true,
    shouldDifferentiateWithoutColor: true,
    shouldUseDarkColors: true,
    backgroundColor: "#050505",
    themePreset: "obsidian",
    trafficLightSafeZoneX: 78,
  };

  it("round-trips a valid boot state through --oa-desktop-state=<base64url>", () => {
    const arg = serializeDesktopBootState(sampleState);
    expect(arg.startsWith(DESKTOP_BOOT_STATE_ARG_PREFIX)).toBe(true);
    const payload = arg.slice(DESKTOP_BOOT_STATE_ARG_PREFIX.length);
    expect(payload).not.toContain("+");
    expect(payload).not.toContain("/");
    expect(payload).not.toContain("=");

    const parsed = parseDesktopBootStateArgv(["/Applications/OpenAgents", "--foo=bar", arg]);
    expect(parsed).toEqual(sampleState);
    expect(Object.isFrozen(parsed)).toBe(true);
  });

  it("returns null when argv is empty, missing, or contains no matching switch", () => {
    expect(parseDesktopBootStateArgv(undefined)).toBeNull();
    expect(parseDesktopBootStateArgv(null)).toBeNull();
    expect(parseDesktopBootStateArgv([])).toBeNull();
    expect(parseDesktopBootStateArgv(["electron", "--other=123"])).toBeNull();
  });

  it("rejects malformed base64url, oversized payloads, invalid JSON, and schema violations", () => {
    expect(parseDesktopBootStateArgv([`${DESKTOP_BOOT_STATE_ARG_PREFIX}`])).toBeNull();
    expect(parseDesktopBootStateArgv([`${DESKTOP_BOOT_STATE_ARG_PREFIX}not!valid+base64`])).toBeNull();
    expect(
      parseDesktopBootStateArgv([
        `${DESKTOP_BOOT_STATE_ARG_PREFIX}${"A".repeat(MAX_DESKTOP_BOOT_STATE_ENCODED_LENGTH + 1)}`,
      ]),
    ).toBeNull();

    const badJsonArg = `${DESKTOP_BOOT_STATE_ARG_PREFIX}${Buffer.from("{bad", "utf8").toString("base64url")}`;
    expect(parseDesktopBootStateArgv([badJsonArg])).toBeNull();

    // Missing required field
    const missingField = Buffer.from(
      JSON.stringify({
        shouldUseHighContrastColors: false,
        shouldDifferentiateWithoutColor: false,
        shouldUseDarkColors: true,
        backgroundColor: "#050505",
        themePreset: "obsidian",
      }),
      "utf8",
    ).toString("base64url");
    expect(parseDesktopBootStateArgv([`${DESKTOP_BOOT_STATE_ARG_PREFIX}${missingField}`])).toBeNull();

    // Unexpected extra field (strict schema)
    const extraField = Buffer.from(
      JSON.stringify({ ...sampleState, extraKey: "evil" }),
      "utf8",
    ).toString("base64url");
    expect(parseDesktopBootStateArgv([`${DESKTOP_BOOT_STATE_ARG_PREFIX}${extraField}`])).toBeNull();

    // Invalid backgroundColor (CSS injection attempt)
    const badColor = Buffer.from(
      JSON.stringify({ ...sampleState, backgroundColor: "red; background:url(evil)" }),
      "utf8",
    ).toString("base64url");
    expect(parseDesktopBootStateArgv([`${DESKTOP_BOOT_STATE_ARG_PREFIX}${badColor}`])).toBeNull();

    // Out-of-bounds trafficLightSafeZoneX
    const badSafeZone = Buffer.from(
      JSON.stringify({ ...sampleState, trafficLightSafeZoneX: 9999 }),
      "utf8",
    ).toString("base64url");
    expect(parseDesktopBootStateArgv([`${DESKTOP_BOOT_STATE_ARG_PREFIX}${badSafeZone}`])).toBeNull();
  });

  it("throws when attempting to serialize an invalid DesktopBootState", () => {
    expect(() =>
      serializeDesktopBootState({
        ...DEFAULT_DESKTOP_BOOT_STATE,
        backgroundColor: "javascript:alert(1)",
      }),
    ).toThrow(RangeError);
    expect(() =>
      serializeDesktopBootState({
        ...DEFAULT_DESKTOP_BOOT_STATE,
        themePreset: "invalid preset with spaces!",
      }),
    ).toThrow(RangeError);
  });
});

describe("createHapticRateLimiter", () => {
  it("enforces at least 50ms cooldown between tactile feedback calls", () => {
    let now = 1000;
    const limiter = createHapticRateLimiter(50, () => now);
    const fn = vi.fn();

    expect(limiter.cooldownMs).toBe(50);
    expect(limiter.run(fn)).toBe(true);
    expect(fn).toHaveBeenCalledTimes(1);

    now = 1049;
    expect(limiter.run(fn)).toBe(false);
    expect(fn).toHaveBeenCalledTimes(1);

    now = 1050;
    expect(limiter.run(fn)).toBe(true);
    expect(fn).toHaveBeenCalledTimes(2);

    now = 1075;
    expect(limiter.tryAcquire()).toBe(false);

    limiter.reset();
    expect(limiter.tryAcquire()).toBe(true);
  });

  it("clamps requested cooldown below 50ms up to 50ms minimum", () => {
    const limiter = createHapticRateLimiter(10);
    expect(limiter.cooldownMs).toBe(50);
    expect(limiter.tryAcquire(100)).toBe(true);
    expect(limiter.tryAcquire(140)).toBe(false);
    expect(limiter.tryAcquire(150)).toBe(true);
  });

  it("honors larger custom cooldown values", () => {
    const limiter = createHapticRateLimiter(120);
    expect(limiter.cooldownMs).toBe(120);
    expect(limiter.tryAcquire(0)).toBe(true);
    expect(limiter.tryAcquire(119)).toBe(false);
    expect(limiter.tryAcquire(120)).toBe(true);
  });
});
