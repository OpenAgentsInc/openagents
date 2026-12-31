import { describe, expect, it } from "vitest";
import {
  CODER_NOIR,
  CODER_NOIR_SYNTAX,
  HIT_TARGET,
  RADIUS,
  SCREEN_MARGIN,
  SPACING,
  THEME,
  themeToCssVariables,
} from "./index.ts";

describe("@openagentsinc/design-tokens", () => {
  it("exposes pure neutral Coder Noir obsidian surfaces and ink ramp", () => {
    expect(CODER_NOIR.shell).toBe("#050505");
    expect(CODER_NOIR.background).toBe("#0A0A0A");
    expect(THEME.bg).toBe(CODER_NOIR.background);
    expect(THEME.inkPrimary).toBe("#EDEDED");
    expect(CODER_NOIR_SYNTAX.keyword).toBe(CODER_NOIR.magenta);
  });

  it("enforces the canonical 9-step spacing scale and 44pt minimum hit target", () => {
    expect(Object.values(SPACING)).toEqual([0, 4, 8, 12, 16, 24, 32, 48, 64]);
    expect(SCREEN_MARGIN.feed).toBe(16);
    expect(RADIUS.container).toBe(12);
    expect(HIT_TARGET).toBe(44);
  });

  it("projects THEME tokens into --oa-* CSS custom properties", () => {
    const vars = themeToCssVariables();
    expect(vars["--oa-bg"]).toBe("#0A0A0A");
    expect(vars["--oa-surface-0"]).toBe("#050505");
    expect(vars["--oa-ink-primary"]).toBe("#EDEDED");
  });
});
