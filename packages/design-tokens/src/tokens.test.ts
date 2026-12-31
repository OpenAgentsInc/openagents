import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import {
  CODER_NOIR,
  CODER_NOIR_SYNTAX,
  HIT_TARGET,
  NOIR_Z_INDEX,
  noirZIndex,
  RADIUS,
  SCREEN_MARGIN,
  SPACING,
  THEME,
  themeToCssVariables,
} from "./index.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));

function parseStylexExports(filePath: string) {
  const source = fs.readFileSync(filePath, "utf8");
  const sf = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const groups = new Map<
    string,
    { callee: string; keys: Map<string, ts.Expression> }
  >();

  for (const stmt of sf.statements) {
    if (
      !ts.isVariableStatement(stmt) ||
      !stmt.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
    ) {
      continue;
    }
    for (const decl of stmt.declarationList.declarations) {
      if (
        !ts.isIdentifier(decl.name) ||
        !decl.initializer ||
        !ts.isCallExpression(decl.initializer)
      ) {
        continue;
      }
      const callee = decl.initializer.expression.getText(sf);
      const firstArg = decl.initializer.arguments[0];
      if (!firstArg || !ts.isObjectLiteralExpression(firstArg)) continue;
      const keys = new Map<string, ts.Expression>();
      for (const prop of firstArg.properties) {
        if (!ts.isPropertyAssignment(prop)) continue;
        const propName =
          ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name)
            ? prop.name.text
            : null;
        if (propName) {
          keys.set(propName, prop.initializer);
        }
      }
      groups.set(decl.name.text, { callee, keys });
    }
  }
  return { groups, sf };
}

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
    expect(vars["--oa-card-edge"]).toBe(CODER_NOIR.cardEdge);
    expect(vars["--oa-card-edge-strong"]).toBe(CODER_NOIR.cardEdgeStrong);
    expect(vars["--oa-specular"]).toBe(CODER_NOIR.specular);
    expect(vars["--oa-hover"]).toBe(CODER_NOIR.hover);
    expect(vars["--oa-row-selected"]).toBe(CODER_NOIR.rowSelected);
    expect(vars["--oa-ink-disabled"]).toBe(CODER_NOIR.disabled);
    expect(vars["--oa-focus-ring"]).toBe(CODER_NOIR.focusRing);
    expect(vars["--oa-backdrop"]).toBe(CODER_NOIR.backdrop);
    expect(vars["--oa-backdrop-strong"]).toBe(CODER_NOIR.backdropStrong);
  });

  it("defines strictly monotonic z-index stacking strata with zero collisions", () => {
    expect(noirZIndex).toBe(NOIR_Z_INDEX);
    const values = Object.values(NOIR_Z_INDEX);
    expect(values.length).toBe(34);
    for (let i = 1; i < values.length; i += 1) {
      expect(values[i]!).toBeGreaterThan(values[i - 1]!);
    }
    expect(NOIR_Z_INDEX.base).toBe(0);
    expect(NOIR_Z_INDEX.elevated).toBe(10);
    expect(NOIR_Z_INDEX.stickyBar).toBe(30);
    expect(NOIR_Z_INDEX.sidebarBackdrop).toBeLessThan(NOIR_Z_INDEX.sidebar);
    expect(NOIR_Z_INDEX.sidebar).toBeLessThan(NOIR_Z_INDEX.sidebarHandle);
    expect(NOIR_Z_INDEX.popoverBackdrop).toBeLessThan(NOIR_Z_INDEX.popover);
    expect(NOIR_Z_INDEX.popover).toBeLessThan(NOIR_Z_INDEX.toast);
    expect(NOIR_Z_INDEX.commandMenu).toBeLessThan(NOIR_Z_INDEX.dialog);
    expect(NOIR_Z_INDEX.dialog).toBeLessThan(NOIR_Z_INDEX.toastAboveDialog);
    expect(NOIR_Z_INDEX.toastAboveDialog).toBeLessThan(NOIR_Z_INDEX.popoverBackdropInDialog);
    expect(NOIR_Z_INDEX.popoverBackdropInDialog).toBeLessThan(NOIR_Z_INDEX.popoverInDialog);
    expect(NOIR_Z_INDEX.dndDragLayer).toBeLessThan(NOIR_Z_INDEX.tooltip);
    expect(NOIR_Z_INDEX.fullWindow).toBe(1300);
  });

  it("exports unified StyleX contracts (noirElevation, noirZIndex, noirBorder, noirLayout, noirCursor)", () => {
    const { groups, sf } = parseStylexExports(path.join(HERE, "tokens.stylex.ts"));

    const elevation = groups.get("noirElevation");
    expect(elevation?.callee).toBe("stylex.defineVars");
    expect([...(elevation?.keys.keys() ?? [])]).toEqual([
      "shadowFocus",
      "shadowBorder",
      "shadowLow",
      "shadowMedium",
      "shadowHigh",
      "shadowInset",
    ]);

    const border = groups.get("noirBorder");
    expect(border?.callee).toBe("stylex.defineVars");
    expect([...(border?.keys.keys() ?? [])]).toEqual([
      "thinPixel",
      "borderFaintThin",
      "borderThin",
      "borderSolidThin",
      "borderStrongThin",
      "borderFaintAlphaThin",
      "borderAlphaThin",
      "borderSolidAlphaThin",
      "borderStrongAlphaThin",
    ]);
    const thinPixelText = border?.keys.get("thinPixel")?.getText(sf) ?? "";
    expect(thinPixelText).toContain('"1px"');
    expect(thinPixelText).toContain('"0.5px"');

    const layout = groups.get("noirLayout");
    expect(layout?.callee).toBe("stylex.defineVars");
    expect([...(layout?.keys.keys() ?? [])]).toEqual([
      "headerHeight",
      "subHeaderHeight",
      "sidebarItemHeight",
      "sidebarItemTouchHeight",
      "modalTopOffset",
    ]);

    const cursor = groups.get("noirCursor");
    expect(cursor?.callee).toBe("stylex.defineVars");
    expect([...(cursor?.keys.keys() ?? [])]).toEqual([
      "control",
      "external",
      "resizeCol",
      "resizeRow",
    ]);

    const motion = groups.get("noirMotion");
    expect(motion?.callee).toBe("stylex.defineVars");
    expect(motion?.keys.get("hoverIn")?.getText(sf)).toBe('"0s"');
    expect(motion?.keys.get("hoverOut")?.getText(sf)).toBe('"150ms"');

    const typeTokens = groups.get("noirType");
    expect(typeTokens?.callee).toBe("stylex.defineVars");
    expect(typeTokens?.keys.get("sans")?.getText(sf)).toContain("OpenAgents Upright Emoji");
    expect(typeTokens?.keys.get("mono")?.getText(sf)).toContain("OpenAgents Upright Emoji");

    const zIndex = groups.get("noirZIndex");
    expect(zIndex?.callee).toBe("stylex.defineConsts");
    const parsedZ: Record<string, number> = {};
    for (const [k, expr] of zIndex?.keys.entries() ?? []) {
      expect(ts.isNumericLiteral(expr)).toBe(true);
      parsedZ[k] = Number(expr.getText(sf));
    }
    expect(parsedZ).toEqual(NOIR_Z_INDEX);

    const colors = groups.get("noirColors");
    expect(colors?.callee).toBe("stylex.defineVars");
    for (const key of [
      "backdrop",
      "backdropStrong",
      "shadowTint",
      "hoverStrong",
      "blueBg",
      "blueBorder",
    ]) {
      expect(colors?.keys.has(key)).toBe(true);
    }

    const diff = groups.get("noirDiff");
    expect(diff?.callee).toBe("stylex.defineVars");
    expect([...(diff?.keys.keys() ?? [])]).toEqual([
      "addedBg",
      "addedInlineBg",
      "addedGutterBg",
      "addedGutterFg",
      "removedBg",
      "removedInlineBg",
      "removedGutterBg",
      "removedGutterFg",
      "hunkBg",
      "hunkFg",
      "contextBg",
      "blankBg",
      "movedBg",
      "findMatchBg",
      "findMatchActiveBg",
      "findMatchBorder",
      "hatchPattern",
      "inlinePaddingBlock",
    ]);
  });
});
