import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  findStylexOverrideViolations,
  findUiJargonViolations,
  findUiModelStringJargonViolations,
  isUiKitDomReExportShim,
  LEGACY_OVERSIZED_MOBILE_SCREENS,
  MAX_DESKTOP_SIDEBAR_CSS_LOC,
  runDesignAudit,
  verifyAcpPromptTimeoutPolicy,
} from "../verify-design.mjs";

test("verify-design flags JSX elements mixing stylex.props(...) with separate className or style props", () => {
  const bad = `
    import * as stylex from "@stylexjs/stylex";
    export function Bad() {
      return <div {...stylex.props(sx.root)} className="oa-raw">hi</div>;
    }
  `;
  const badStyle = `
    import * as stylex from "@stylexjs/stylex";
    export function Bad2() {
      return <div {...stylex.props(sx.root)} style={{ color: "red" }}>hi</div>;
    }
  `;
  const good = `
    import * as stylex from "@stylexjs/stylex";
    export function Good() {
      const s = stylex.props(sx.root);
      return <div className={[s.className, "mono"].filter(Boolean).join(" ")} style={s.style}>hi</div>;
    }
  `;

  assert.equal(findStylexOverrideViolations(bad, "Bad.tsx").length, 1);
  assert.equal(findStylexOverrideViolations(badStyle, "Bad2.tsx").length, 1);
  assert.deepEqual(findStylexOverrideViolations(good, "Good.tsx"), []);
  assert.equal(
    isUiKitDomReExportShim(
      `export { MemoryPanel } from "@openagentsinc/ui-kit/dom";\n`,
      "MemoryPanel.tsx",
    ),
    true,
  );
  assert.equal(
    isUiKitDomReExportShim(
      `export { MemoryPanel } from "@openagentsinc/ui-kit/dom";\nexport function Local() { return <div />; }\n`,
      "Mixed.tsx",
    ),
    false,
  );
});

test("verify-design catches banned internal jargon in visible UI copy while ignoring code identifiers", () => {
  const bad = `
    export function BadPanel() {
      return (
        <div>
          <input placeholder="Optional $0 gate command" />
          <span title="Synced via OT-14 LWW">CDU-A4 ready</span>
        </div>
      );
    }
  `;
  const good = `
    export function GoodPanel({ gateCommand }: { gateCommand?: string }) {
      // Internal comment about OT-14 and CDU-A4
      return (
        <div>
          <input placeholder="Optional local check command" value={gateCommand} />
          <span title="Runs a local check before waking Autopilot">Local check</span>
        </div>
      );
    }
  `;

  assert.ok(findUiJargonViolations(bad, "BadPanel.tsx").length >= 3);
  assert.deepEqual(findUiJargonViolations(good, "GoodPanel.tsx"), []);
});

test("verify-design catches ($0 ...) and $0 gate jargon in .ts UI model and preset files", () => {
  const badModel = `
    export function formatStatus() {
      return { label: "Skipped ($0 gate)", description: "Checks PRs ($0 when empty)." };
    }
  `;
  const goodModel = `
    export function formatStatus() {
      return { label: "Skipped (no changes)", description: "Checks PRs (skips when quiet)." };
    }
  `;

  assert.ok(findUiModelStringJargonViolations(badModel, "routinesPanelLogic.ts").length >= 2);
  assert.deepEqual(findUiModelStringJargonViolations(goodModel, "routinesPanelLogic.ts"), []);
});

test("verify-design rejects any non-null default session/prompt idle timeout in acpBridge.ts", () => {
  assert.equal(
    verifyAcpPromptTimeoutPolicy(
      `export const DEFAULT_PROMPT_IDLE_TIMEOUT_MS: number | null = 300_000;`,
    ).length,
    1,
  );
  assert.deepEqual(
    verifyAcpPromptTimeoutPolicy(
      `export const DEFAULT_PROMPT_IDLE_TIMEOUT_MS: number | null = null;`,
    ),
    [],
  );
});

test("verify-design skips absent apps/mobile gracefully and audits Desktop renderer + acpBridge", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-verify-design-"));
  try {
    fs.mkdirSync(path.join(tmpDir, "apps/desktop/src/renderer"), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, "apps/desktop/src/main"), { recursive: true });
    fs.writeFileSync(
      path.join(tmpDir, "apps/desktop/src/renderer/CleanPanel.tsx"),
      `import * as stylex from "@stylexjs/stylex";\nconst sx = stylex.create({ root: { display: "flex" } });\nexport function CleanPanel() { return <div {...stylex.props(sx.root)}>OK</div>; }\n`,
    );
    fs.writeFileSync(
      path.join(tmpDir, "apps/desktop/src/renderer/styles.css"),
      `:root { color-scheme: dark; }\n`,
    );
    fs.writeFileSync(
      path.join(tmpDir, "apps/desktop/src/main/acpBridge.ts"),
      `export const DEFAULT_PROMPT_IDLE_TIMEOUT_MS: number | null = null;\n`,
    );

    const res = runDesignAudit(tmpDir);
    assert.equal(res.ok, true);
    assert.equal(res.stats.desktopTsxCount, 1);
    assert.equal(res.stats.mobileTsxCount, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("verify-design enforces MAX_DESKTOP_SIDEBAR_CSS_LOC downward ratchet", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-verify-sidebar-css-"));
  try {
    fs.mkdirSync(path.join(tmpDir, "apps/desktop/src/renderer"), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, "apps/desktop/src/main"), { recursive: true });
    fs.writeFileSync(
      path.join(tmpDir, "apps/desktop/src/main/acpBridge.ts"),
      `export const DEFAULT_PROMPT_IDLE_TIMEOUT_MS: number | null = null;\n`,
    );
    fs.writeFileSync(
      path.join(tmpDir, "apps/desktop/src/renderer/desktop-sidebar.css"),
      `${"/* line */\n".repeat(MAX_DESKTOP_SIDEBAR_CSS_LOC)}`,
    );
    let res = runDesignAudit(tmpDir);
    assert.equal(res.ok, false);
    assert.ok(
      res.violations.some((v) =>
        v.includes("apps/desktop/src/renderer/desktop-sidebar.css") && v.includes("ratchet ceiling"),
      ),
    );

    fs.writeFileSync(
      path.join(tmpDir, "apps/desktop/src/renderer/desktop-sidebar.css"),
      `:root { --oa-shell-canvas: var(--oa-surface-0); }\n`,
    );
    res = runDesignAudit(tmpDir);
    assert.equal(res.ok, true, res.violations.join("\n"));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("verify-design keeps LEGACY_OVERSIZED_MOBILE_SCREENS empty (0 oversized mobile screens)", () => {
  assert.equal(LEGACY_OVERSIZED_MOBILE_SCREENS.size, 0);
});
