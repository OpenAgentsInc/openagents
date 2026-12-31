import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  extractExportedNames,
  extractFixtureKeys,
  extractUiKitRegistry,
  runUiKitAudit,
} from "../verify-ui-kit.mjs";

function scaffoldValidUiKit(root) {
  fs.mkdirSync(path.join(root, "packages/ui-kit/src/contracts"), { recursive: true });
  fs.mkdirSync(path.join(root, "packages/ui-kit/src/dom"), { recursive: true });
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

test("verify-ui-kit AST extractors parse registry, DOM exports, and fixture keys accurately", () => {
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

test("runUiKitAudit passes on a valid StyleX component with contract, fixture, and story", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-uikit-ok-"));
  try {
    scaffoldValidUiKit(tmpDir);
    const result = runUiKitAudit(tmpDir);
    assert.equal(result.ok, true, result.violations.join("\n"));
    assert.deepEqual(result.stats, { registryCount: 1, domTsxCount: 1, storyFileCount: 1 });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("runUiKitAudit catches missing DOM export, missing fixture, missing story, StyleX override, and jargon", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-uikit-fail-"));
  try {
    scaffoldValidUiKit(tmpDir);
    // Add an unexported/unfixtured/un-storied component
    fs.writeFileSync(
      path.join(tmpDir, "packages/ui-kit/src/contracts/index.ts"),
      `export const UI_KIT_REGISTRY = [
        { id: "switch", name: "Switch", category: "primitives", platforms: ["dom"] },
        { id: "missing-card", name: "MissingCard", category: "agent", platforms: ["dom"] },
      ] as const;\n`,
    );
    // Break StyleX override + add banned jargon
    fs.writeFileSync(
      path.join(tmpDir, "packages/ui-kit/src/dom/Switch.tsx"),
      `import * as stylex from "@stylexjs/stylex";
      const sx = stylex.create({ track: { display: "flex" } });
      export function Switch() { return <button {...stylex.props(sx.track)} className="bad">$0 gate</button>; }\n`,
    );

    const result = runUiKitAudit(tmpDir);
    assert.equal(result.ok, false);
    assert.ok(result.violations.some((v) => v.includes("Missing DOM export 'MissingCard'")));
    assert.ok(result.violations.some((v) => v.includes("Missing UI_KIT_FIXTURES entry 'missing-card'")));
    assert.ok(result.violations.some((v) => v.includes("Missing story file referencing 'MissingCard'")));
    assert.ok(result.violations.some((v) => v.includes("separate 'className' prop")));
    assert.ok(result.violations.some((v) => v.includes("Banned UI jargon '$0 gate'")));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
