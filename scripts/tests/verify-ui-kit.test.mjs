import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  extractExportedNames,
  extractFixtureKeys,
  extractUiKitRegistry,
  findNativeDomLeakViolations,
  findRawStyleLiteralViolations,
  runUiKitAudit,
} from "../verify-ui-kit.mjs";

function scaffoldValidUiKit(root) {
  fs.mkdirSync(path.join(root, "packages/ui-kit/src/contracts"), { recursive: true });
  fs.mkdirSync(path.join(root, "packages/ui-kit/src/dom"), { recursive: true });
  fs.mkdirSync(path.join(root, "packages/ui-kit/src/native"), { recursive: true });
  fs.mkdirSync(path.join(root, "packages/ui-kit/src/fixtures"), { recursive: true });
  fs.mkdirSync(path.join(root, "apps/storybook/src/stories"), { recursive: true });

  fs.writeFileSync(
    path.join(root, "packages/ui-kit/src/contracts/index.ts"),
    `export const UI_KIT_REGISTRY = [
      { id: "switch", name: "Switch", category: "primitives", platforms: ["dom", "native"] },
    ] as const;\n`,
  );
  fs.writeFileSync(
    path.join(root, "packages/ui-kit/src/dom/index.ts"),
    `export { Switch, type SwitchProps } from "./Switch.tsx";\n`,
  );
  fs.writeFileSync(
    path.join(root, "packages/ui-kit/src/dom/Switch.tsx"),
    `import * as stylex from "@stylexjs/stylex";
    const sx = stylex.create({ track: { display: "flex" } });
    export function Switch() { return <button type="button" role="switch" aria-checked={true} {...stylex.props(sx.track)} />; }\n`,
  );
  fs.writeFileSync(
    path.join(root, "packages/ui-kit/src/native/index.ts"),
    `export { Switch, type SwitchProps } from "./Switch.tsx";\n`,
  );
  fs.writeFileSync(
    path.join(root, "packages/ui-kit/src/native/Switch.tsx"),
    `import { View } from "nitro-ui-renderer";
    export function Switch() { return <View />; }\n`,
  );
  fs.writeFileSync(
    path.join(root, "packages/ui-kit/src/fixtures/index.ts"),
    `export const UI_KIT_FIXTURES = { "switch": { default: { checked: true } } } as const;\n`,
  );
  fs.writeFileSync(
    path.join(root, "apps/storybook/src/stories/Switch.stories.tsx"),
    `import { Switch } from "@openagentsinc/ui-kit/dom";
    import { UI_KIT_FIXTURES } from "@openagentsinc/ui-kit/fixtures";
    export default { component: Switch };
    export const Default = { args: UI_KIT_FIXTURES["switch"].default };\n`,
  );
}

test("verify-ui-kit AST extractors parse registry, DOM/Native exports, and fixture keys accurately", () => {
  const reg = extractUiKitRegistry(
    `export const UI_KIT_REGISTRY = [
      { id: "switch", name: "Switch", category: "primitives", platforms: ["dom", "native"] },
      { id: "memory-panel", name: "MemoryPanel", category: "autopilot", platforms: ["dom"] },
    ] as const;`,
  );
  assert.equal(reg.length, 2);
  assert.deepEqual(reg[0], {
    id: "switch",
    name: "Switch",
    category: "primitives",
    platforms: ["dom", "native"],
  });

  const exports = extractExportedNames(
    `export { Switch, type SwitchProps } from "./Switch.tsx";\nexport type { MemoryPanelProps } from "./MemoryPanel.tsx";\nexport function MemoryPanel() {}\n`,
  );
  assert.equal(exports.has("Switch"), true);
  assert.equal(exports.has("SwitchProps"), false);
  assert.equal(exports.has("MemoryPanel"), true);
  assert.equal(exports.has("MemoryPanelProps"), false);

  const fixtures = extractFixtureKeys(
    `export const UI_KIT_FIXTURES = { "switch": { default: {} }, "memory-panel": { default: {} } } satisfies Record<string, unknown>;`,
  );
  assert.equal(fixtures.has("switch"), true);
  assert.equal(fixtures.has("memory-panel"), true);
});

test("runUiKitAudit passes on valid DOM StyleX + Native Nitro UI parity with contract, fixture, and story", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-uikit-ok-"));
  try {
    scaffoldValidUiKit(tmpDir);
    const result = runUiKitAudit(tmpDir);
    assert.equal(result.ok, true, result.violations.join("\n"));
    assert.deepEqual(result.stats, {
      registryCount: 1,
      domTsxCount: 1,
      nativeTsxCount: 1,
      storyFileCount: 1,
    });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("runUiKitAudit catches missing DOM/Native exports, DOM leakage into Native, StyleX overrides, and jargon", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-uikit-fail-"));
  try {
    scaffoldValidUiKit(tmpDir);
    fs.writeFileSync(
      path.join(tmpDir, "packages/ui-kit/src/contracts/index.ts"),
      `export const UI_KIT_REGISTRY = [
        { id: "switch", name: "Switch", category: "primitives", platforms: ["dom", "native"] },
        { id: "missing-card", name: "MissingCard", category: "agent", platforms: ["dom", "native"] },
      ] as const;\n`,
    );
    // Break StyleX override + add banned jargon on DOM
    fs.writeFileSync(
      path.join(tmpDir, "packages/ui-kit/src/dom/Switch.tsx"),
      `import * as stylex from "@stylexjs/stylex";
      const sx = stylex.create({ track: { display: "flex" } });
      export function Switch() { return <button {...stylex.props(sx.track)} className="bad">$0 gate</button>; }\n`,
    );
    // Leak StyleX + DOM tag into Native
    fs.writeFileSync(
      path.join(tmpDir, "packages/ui-kit/src/native/Switch.tsx"),
      `import * as stylex from "@stylexjs/stylex";
      export function Switch() { return <div />; }\n`,
    );

    const result = runUiKitAudit(tmpDir);
    assert.equal(result.ok, false);
    assert.ok(result.violations.some((v) => v.includes("Missing DOM export 'MissingCard'")));
    assert.ok(result.violations.some((v) => v.includes("Missing Native export 'MissingCard'")));
    assert.ok(result.violations.some((v) => v.includes("Missing Native Nitro UI component module")));
    assert.ok(result.violations.some((v) => v.includes("Missing UI_KIT_FIXTURES entry 'missing-card'")));
    assert.ok(result.violations.some((v) => v.includes("Missing story file referencing 'MissingCard'")));
    assert.ok(result.violations.some((v) => v.includes("separate 'className' prop")));
    assert.ok(result.violations.some((v) => v.includes("Banned UI jargon '$0 gate'")));
    assert.ok(result.violations.some((v) => v.includes("must not import DOM/StyleX module '@stylexjs/stylex'")));
    assert.ok(result.violations.some((v) => v.includes("must not render DOM HTML tag '<div>'")));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("findNativeDomLeakViolations rejects react-dom, tokens.stylex, and HTML tags", () => {
  const leaks = findNativeDomLeakViolations(
    `import { createPortal } from "react-dom";
    import { noirColors } from "@openagentsinc/design-tokens/tokens.stylex";
    export function Bad() { return <span>{String(Boolean(createPortal && noirColors))}</span>; }`,
    "packages/ui-kit/src/native/Bad.tsx",
  );
  assert.equal(leaks.length, 3);
});

test("findRawStyleLiteralViolations flags raw hex, rgb/rgba, boxShadow strings, and magic zIndex > 1", () => {
  const bad = `
    import * as stylex from "@stylexjs/stylex";
    const sx = stylex.create({
      card: {
        color: "#ededed",
        backgroundColor: {
          default: "rgba(255, 255, 255, 0.08)",
          ":hover": "rgb(10, 10, 10)",
        },
        boxShadow: "0 12px 32px rgba(0, 0, 0, 0.65)",
        zIndex: 60,
      },
    });
  `;
  const violations = findRawStyleLiteralViolations(bad, "packages/ui-kit/src/dom/Bad.tsx");
  assert.ok(violations.some((v) => v.includes("Raw hex color literal")));
  assert.ok(violations.some((v) => v.includes("Raw CSS color function literal")));
  assert.ok(violations.some((v) => v.includes("Raw boxShadow literal")));
  assert.ok(violations.some((v) => v.includes("Magic numeric zIndex literal (60)")));

  const good = `
    import * as stylex from "@stylexjs/stylex";
    import { noirColors, noirElevation, noirZIndex } from "@openagentsinc/design-tokens/tokens.stylex";
    const sx = stylex.create({
      card: {
        color: noirColors.ink,
        backgroundColor: noirColors.hover,
        boxShadow: noirElevation.shadowMedium,
        zIndex: noirZIndex.popover,
      },
      reset: {
        boxShadow: "none",
        zIndex: 1,
      },
    });
  `;
  assert.deepEqual(findRawStyleLiteralViolations(good, "packages/ui-kit/src/dom/Good.tsx"), []);
});

test("runUiKitAudit enforces raw literal rules on DOM .ts/.tsx files while exempting noirThemes.ts", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-uikit-raw-"));
  try {
    scaffoldValidUiKit(tmpDir);
    fs.writeFileSync(
      path.join(tmpDir, "packages/ui-kit/src/dom/noirThemes.ts"),
      `export const theme = { border: "#3D3D3D", hover: "rgba(237, 237, 237, 0.12)" };\n`,
    );
    let result = runUiKitAudit(tmpDir);
    assert.equal(result.ok, true, result.violations.join("\n"));

    fs.writeFileSync(
      path.join(tmpDir, "packages/ui-kit/src/dom/panelStyles.ts"),
      `export const s = { boxShadow: "0 4px 12px #000", zIndex: 90 };\n`,
    );
    result = runUiKitAudit(tmpDir);
    assert.equal(result.ok, false);
    assert.ok(result.violations.some((v) => v.includes("panelStyles.ts") && v.includes("boxShadow")));
    assert.ok(result.violations.some((v) => v.includes("panelStyles.ts") && v.includes("zIndex")));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
