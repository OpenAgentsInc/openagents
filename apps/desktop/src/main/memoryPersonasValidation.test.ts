import { describe, expect, it } from "vitest";
import {
  normalizeEntityId,
  normalizeMemoryRecordForIpc,
  normalizePersonaRecordForIpc,
  normalizeSyncListOptions,
} from "./memoryPersonasValidation.ts";

describe("memoryPersonasValidation", () => {
  it("normalizes sync list options safely", () => {
    expect(normalizeSyncListOptions(undefined)).toEqual({});
    expect(normalizeSyncListOptions(null)).toEqual({});
    expect(normalizeSyncListOptions("invalid")).toEqual({});
    expect(normalizeSyncListOptions({ includeDeleted: true, since: 1234.9 })).toEqual({
      includeDeleted: true,
      since: 1234,
    });
    expect(normalizeSyncListOptions({ includeDeleted: "yes", since: -5 })).toEqual({});
  });

  it("validates entity IDs strictly", () => {
    expect(normalizeEntityId("  mem-1  ")).toBe("mem-1");
    expect(normalizeEntityId("")).toBeNull();
    expect(normalizeEntityId("   ")).toBeNull();
    expect(normalizeEntityId("a".repeat(201))).toBeNull();
    expect(normalizeEntityId(42)).toBeNull();
  });

  it("normalizes and secret-redacts MemoryRecord payloads", () => {
    const valid = normalizeMemoryRecordForIpc({
      id: "  mem-1 ",
      text: "  Use token sk-ant-api03-1234567890abcdef1234567890abcdef for testing  ",
      category: "preference",
      scope: "global",
      source: "  desktop-settings ",
      updatedAt: 1_700_000_000_000,
    });
    expect(valid).toEqual({
      id: "mem-1",
      text: "Use token [Redacted Anthropic key] for testing",
      category: "preference",
      scope: "global",
      source: "desktop-settings",
      updatedAt: 1_700_000_000_000,
    });

    expect(
      normalizeMemoryRecordForIpc({
        id: "mem-bad-cat",
        text: "Hello",
        category: "unknown",
        scope: "global",
      }),
    ).toBeNull();

    expect(
      normalizeMemoryRecordForIpc({
        id: "mem-bad-scope",
        text: "Hello",
        category: "fact",
        scope: "team:ops",
      }),
    ).toBeNull();

    expect(
      normalizeMemoryRecordForIpc({
        id: "mem-empty",
        text: "   ",
        category: "fact",
        scope: "global",
      }),
    ).toBeNull();
  });

  it("normalizes and secret-redacts AgentPersonaRecord payloads", () => {
    const valid = normalizePersonaRecordForIpc({
      id: "  persona-1 ",
      name: "  Chief of Staff  ",
      role: "  Personal Autopilot ",
      instructions: "Never expose ghp_1234567890abcdefghijklmnopqrstuvwxyz",
      icon: "sparkles",
      accentColor: "#EDEDED",
      defaultTarget: { kind: "paired-desktop", harness: "antigravity" },
      allowedConnectors: ["github", "github", "  calendar "],
      skillIds: ["morning-brief"],
      pinned: true,
      updatedAt: 1_700_000_000_000,
    });

    expect(valid).toEqual({
      id: "persona-1",
      name: "Chief of Staff",
      role: "Personal Autopilot",
      instructions: "Never expose [Redacted GitHub token]",
      icon: "sparkles",
      accentColor: "#EDEDED",
      defaultTarget: { kind: "paired-desktop", harness: "antigravity" },
      allowedConnectors: ["github", "calendar"],
      skillIds: ["morning-brief"],
      pinned: true,
      updatedAt: 1_700_000_000_000,
    });

    const maplePersona = normalizePersonaRecordForIpc({
      id: "persona-maple",
      name: "Maple Assistant",
      defaultTarget: { kind: "paired-desktop", harness: "maple", cwd: "/Users/dev/work" },
      updatedAt: 1_700_000_000_001,
    });
    expect(maplePersona?.defaultTarget).toEqual({
      kind: "paired-desktop",
      harness: "maple",
      cwd: "/Users/dev/work",
    });

    expect(
      normalizePersonaRecordForIpc({
        id: "persona-bad-target",
        name: "Bad",
        defaultTarget: { kind: "invalid" },
      }),
    ).toBeNull();

    expect(
      normalizePersonaRecordForIpc({
        id: "persona-bad-connectors",
        name: "Bad",
        allowedConnectors: [123],
      }),
    ).toBeNull();
  });
});
