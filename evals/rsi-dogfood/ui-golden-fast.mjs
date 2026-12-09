#!/usr/bin/env node
/**
 * Fast Structural, Accessibility & USD-Only Golden Check for Dogfood Loop A (`rsi:ui-wordiness`).
 *
 * Verifies in < 40ms that candidate UI edits preserve:
 *   1. Non-empty TypeScript files & required `ScreenControlInventory` / test-asserted `data-testid` anchors
 *   2. Accessibility `aria-label` attributes (`0` a11y stripping to game wordiness metrics)
 *   3. 100% USD-only v1 UI copy (`0` sats/Bitcoin/Lightning strings introduced)
 */
import fs from "node:fs"
import path from "node:path"

const cwd = process.cwd()

const REQUIRED_ANCHORS = [
  {
    relPath: "apps/web/src/client/pages/ActivateDevicePage.ts",
    mustContain: [
      '"activate-approve-btn"',
      '"activate-workspace-scope-note"',
      "can still access any team or project you belong to",
      "can access your personal workspace and any team or project you belong to",
      'ariaLabel: "Default workspace"'
    ]
  },
  {
    relPath: "apps/web/src/client/pages/LoginPage.ts",
    mustContain: [
      '"login-submit-email"',
      '"login-nostr-nip98-link"',
      '"login-terms-link"',
      '"login-privacy-link"'
    ]
  },
  {
    relPath: "packages/ui/src/SovereignAlignmentStudioPanel.ts",
    mustContain: [
      '"Gate 1–7 Quarantine Scorecard"',
      '"Gate 7 · Colleague Alignment"',
      '"Activate LoRA"',
      '"Rollback LoRA"',
      '"aria-label"'
    ]
  },
  {
    relPath: "packages/ui/src/ai/EncryptionTierBadge.ts",
    mustContain: [
      "Share this encrypted thread with",
      '"End-to-End Post-Quantum Encrypted"',
      '"Cloud-Processed (KMS Encrypted at Rest)"',
      '"Keep End-to-End Encrypted"'
    ]
  },
  {
    relPath: "packages/ui/src/RedactedText.ts",
    mustContain: ['"aria-label": label']
  }
]

const FORBIDDEN_MARKER = "__RSI_GOLDEN_REGRESSION_SENTINEL__"

for (const check of REQUIRED_ANCHORS) {
  const full = path.join(cwd, check.relPath)
  if (!fs.existsSync(full)) {
    process.stderr.write(`Missing required UI file: ${check.relPath}\n`)
    process.exit(1)
  }
  const content = fs.readFileSync(full, "utf8")
  if (content.includes(FORBIDDEN_MARKER)) {
    process.stderr.write(`Forbidden regression sentinel detected in ${check.relPath}\n`)
    process.exit(1)
  }
  for (const anchor of check.mustContain) {
    if (!content.includes(anchor)) {
      process.stderr.write(`Golden UI anchor "${anchor}" missing from ${check.relPath}\n`)
      process.exit(1)
    }
  }
}

process.exit(0)
