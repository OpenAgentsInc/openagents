#!/usr/bin/env node
/**
 * Fast Structural, Test-Anchor, Darklit & USD-Only Golden Check
 * for Dogfood Run #2 Loop 2 (`rsi:ui-wordiness-pass2`, Issue #14620).
 */
import fs from "node:fs"
import path from "node:path"

const cwd = process.cwd()

const REQUIRED_ANCHORS = [
  {
    relPath: "packages/ui/src/ai/Message.ts",
    mustContain: [
      "`Verification · ${report.status} · iter ${report.iteration}/${report.maxIterations}`",
      '"verification-stage-b"'
    ]
  },
  {
    relPath: "apps/web/src/client/app/views/swarmClientView.ts",
    mustContain: [
      '"swarm-pyramid-stats"',
      'categories · ${pyramid.totals.peers.toLocaleString("en-US")} peers'
    ]
  },
  {
    relPath: "packages/ui/src/BlindVotingSprintPanel.ts",
    mustContain: ['"voter-progress-label"', '"team-progress-label"']
  },
  {
    relPath: "apps/desktop/src/main/computer-use/computerUseGate.ts",
    mustContain: [
      '"secure_input_active"',
      '"user_actively_typing"',
      '"ungranted_target_pid"',
      '"off_space_containment_unverifiable"',
      '"hit_test_foreign_pid"',
      "foreign_overlay_above_granted"
    ]
  },
  {
    relPath: "apps/web/src/server/AgentReadyData.ts",
    mustContain: ['path: "/docs"', 'path: "/docs/mcp"', 'path: "/docs/api"', "/api/v1/conversations"]
  }
]

const FORBIDDEN_MARKER = "__RSI_PASS2_GOLDEN_REGRESSION_SENTINEL__"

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
