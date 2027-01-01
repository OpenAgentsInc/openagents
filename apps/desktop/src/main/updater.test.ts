import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  app: {
    getVersion: () => "1.0.0-rc18",
    isPackaged: true,
  },
}));

import { compareSemver } from "./updater.ts";

describe("Desktop updater semver comparison", () => {
  it("compares prerelease rc numbers numerically", () => {
    expect(compareSemver("1.0.0-rc19", "1.0.0-rc18")).toBeGreaterThan(0);
    expect(compareSemver("1.0.0-rc10", "1.0.0-rc9")).toBeGreaterThan(0);
    expect(compareSemver("1.0.0-rc18", "1.0.0-rc19")).toBeLessThan(0);
    expect(compareSemver("1.0.0-rc19", "1.0.0-rc19")).toBe(0);
  });

  it("ranks stable release above prerelease of same core version", () => {
    expect(compareSemver("1.0.0", "1.0.0-rc19")).toBeGreaterThan(0);
    expect(compareSemver("1.0.0-rc19", "1.0.0")).toBeLessThan(0);
    expect(compareSemver("1.0.1-rc1", "1.0.0")).toBeGreaterThan(0);
  });
});
