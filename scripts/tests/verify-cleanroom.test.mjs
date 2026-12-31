import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  isExemptCleanroomPath,
  runCleanroomAudit,
  scanCleanroomContent,
} from "../verify-cleanroom.mjs";

test("verify-cleanroom flags third-party competitor product names, symbol prefixes, and filenames", () => {
  const sample = [
    "// Ported from T3 Code desktop",
    "const ref = 'https://t3.codes/docs';",
    "const mod = 'T3UIKit';",
    "// Grok Bot parity check and Grok Build sync",
    "// Adapted from Bitkit wallet (synonym.to) and vercel/streamdown",
    "// Inspired by Claude Duet, Claude Desktop, Cowork, Anysphere",
  ].join("\n");

  const hits = scanCleanroomContent(sample, "packages/wallet/src/bitkitWallet.test.ts");
  assert.ok(hits.some((h) => h.includes(":0:") && h.includes("'bitkit'")));
  assert.ok(hits.some((h) => h.includes("'t3 code'")));
  assert.ok(hits.some((h) => h.includes("'t3.codes'")));
  assert.ok(hits.some((h) => h.includes("'T3UIKit'")));
  assert.ok(hits.some((h) => h.includes("'grok bot'")));
  assert.ok(hits.some((h) => h.includes("'grok build'")));
  assert.ok(hits.some((h) => h.includes("'synonym.to'")));
  assert.ok(hits.some((h) => h.includes("'streamdown'")));
  assert.ok(hits.some((h) => h.includes("'claude duet'")));
  assert.ok(hits.some((h) => h.includes("'claude desktop'")));
  assert.ok(hits.some((h) => h.includes("'cowork'")));
  assert.ok(hits.some((h) => h.includes("'anysphere'")));
});

test("verify-cleanroom flags internal RE tracking codes and spec labels", () => {
  const sample = [
    "// CDU-A4 secret masking + GB-A1 masked credential card",
    "// Implemented per DGAP-03 and OT-14 Ed25519 host proof",
    "// Local-only Mode 1 with Zero-BYO connector pyramid",
  ].join("\n");

  const hits = scanCleanroomContent(sample, "packages/shared/src/app/hostSecurity.ts");
  assert.ok(hits.some((h) => h.includes("'CDU-A*'")));
  assert.ok(hits.some((h) => h.includes("'GB-A*'")));
  assert.ok(hits.some((h) => h.includes("'DGAP-*'")));
  assert.ok(hits.some((h) => h.includes("'OT-14'")));
  assert.ok(hits.some((h) => h.includes("'Mode 1'")));
  assert.ok(hits.some((h) => h.includes("'Zero-BYO'")));
});

test("verify-cleanroom allows clean runtime dependencies, ACP CLI IDs, and documented declaude carve-outs", () => {
  const clean = [
    "import remend from 'remend';",
    "import { app } from 'electron';",
    "import { NitroView } from 'nitro-ui-core';",
    "export const ACP_AGENTS = ['psionic-code', 'antigravity', 'opencode', 'droid'] as const;",
    "export function paginate(cursor: string | null, coworkerName: string) {",
    "  // new file mode 100644",
    "  return { cursor, coworkerName, remend, app, NitroView };",
    "}",
  ].join("\n");

  assert.deepEqual(scanCleanroomContent(clean, "apps/desktop/src/renderer/pagination.ts"), []);
  assert.equal(isExemptCleanroomPath("apps/psionic-code/src/declaude/audit.ts"), true);
  assert.equal(isExemptCleanroomPath("apps/web/src/server/declaude/messages.ts"), true);
  assert.deepEqual(
    scanCleanroomContent("// Inbound Claude Desktop export parser\n", "apps/psionic-code/src/declaude/export.ts"),
    [],
  );
});

test("runCleanroomAudit scans consolidated app roots + wallet engine files and ignores node_modules", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-cleanroom-"));
  try {
    fs.mkdirSync(path.join(tmpDir, "apps/desktop/src"), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, "apps/desktop/node_modules/pkg"), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, "packages/wallet/src"), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, "apps/desktop/src/clean.ts"), "export const ok = true;\n");
    fs.writeFileSync(
      path.join(tmpDir, "apps/desktop/node_modules/pkg/index.ts"),
      "// t3code bitkit OT-14 ignored inside node_modules\n",
    );
    fs.writeFileSync(
      path.join(tmpDir, "packages/wallet/src/moneyFormat.ts"),
      "export const format = () => '$0';\n",
    );

    const cleanResult = runCleanroomAudit(tmpDir);
    assert.equal(cleanResult.ok, true);
    assert.deepEqual(cleanResult.violations, []);
    assert.equal(cleanResult.stats.scannedFileCount, 2);

    fs.writeFileSync(path.join(tmpDir, "packages/wallet/src/amountInput.ts"), "// DGAP-09 regression\n");
    const dirtyResult = runCleanroomAudit(tmpDir);
    assert.equal(dirtyResult.ok, false);
    assert.equal(dirtyResult.violations.length, 1);
    assert.ok(dirtyResult.violations[0].includes("packages/wallet/src/amountInput.ts:1:"));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
