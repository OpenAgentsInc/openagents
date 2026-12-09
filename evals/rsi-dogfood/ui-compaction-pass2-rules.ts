/**
 * Canonical 23-Target UI Benchmark Manifest & Generalizable Microcopy Compaction Rules
 * for Dogfood Run #2 Loop 2 (`rsi:ui-wordiness-pass2`, Issue #14620).
 *
 * Targets remaining UI bloat across Desktop native chrome (`apps/desktop/src/main/**`),
 * public docs (`apps/web/src/server/AgentReadyData.ts`), shared `@openagentsinc/ui`,
 * web client views (`apps/web/src/client/**`), and Gamebuilder (`apps/gamebuilder/**`).
 * Preserves 100% of existing Vitest/`.play.test.ts` assertions, `aria-*` attributes,
 * `ScreenControlInventory` (`docs/design/screens/`), and USD-only copy (`0` crypto strings).
 */

export interface UiPass2CopyReplacementRule {
  readonly relPath: string
  readonly find: string
  readonly replace: string
}

export interface UiPass2BenchmarkTarget {
  readonly targetId: string
  readonly relPath: string
  /** Optional `AgentReadyData.ts` virtual file key matching `wordiness-audit.mjs` (`(/docs)`, etc.). */
  readonly virtualAuditFile?: string | undefined
}

/**
 * 23 disjoint UI surface targets with non-zero baseline `wordinessScore`.
 * Stratified by `RsiBenchmarkSynthesizer` (`T1_repo_performance`) into
 * disjoint `Dev` (11), `Confirm` (7, sealed 403), and `Vault` (5, sealed 403).
 */
export const UI_PASS2_BENCHMARK_TARGETS_23: ReadonlyArray<UiPass2BenchmarkTarget> = [
  {
    targetId: "apps/desktop/src/main/vm/coworkVmManager.ts",
    relPath: "apps/desktop/src/main/vm/coworkVmManager.ts"
  },
  {
    targetId: "apps/desktop/src/main/computer-use/computerUseGate.ts",
    relPath: "apps/desktop/src/main/computer-use/computerUseGate.ts"
  },
  {
    targetId: "apps/desktop/src/main/auth.ts",
    relPath: "apps/desktop/src/main/auth.ts"
  },
  {
    targetId: "apps/web/src/server/AgentReadyData.ts (/docs/mcp)",
    relPath: "apps/web/src/server/AgentReadyData.ts",
    virtualAuditFile: "apps/web/src/server/AgentReadyData.ts (/docs/mcp)"
  },
  {
    targetId: "apps/web/src/server/AgentReadyData.ts (/docs/api)",
    relPath: "apps/web/src/server/AgentReadyData.ts",
    virtualAuditFile: "apps/web/src/server/AgentReadyData.ts (/docs/api)"
  },
  {
    targetId: "apps/web/src/server/AgentReadyData.ts (/docs)",
    relPath: "apps/web/src/server/AgentReadyData.ts",
    virtualAuditFile: "apps/web/src/server/AgentReadyData.ts (/docs)"
  },
  {
    targetId: "apps/web/src/client/qwen4-viz/scene-hybrid-moe.ts",
    relPath: "apps/web/src/client/qwen4-viz/scene-hybrid-moe.ts"
  },
  {
    targetId: "apps/web/src/client/app/views/swarmClientView.ts",
    relPath: "apps/web/src/client/app/views/swarmClientView.ts"
  },
  {
    targetId: "packages/ui/src/ai/Message.ts",
    relPath: "packages/ui/src/ai/Message.ts"
  },
  {
    targetId: "apps/web/src/client/qwen4-viz/scene-mtp-vision.ts",
    relPath: "apps/web/src/client/qwen4-viz/scene-mtp-vision.ts"
  },
  {
    targetId: "packages/ui/src/BlindVotingSprintPanel.ts",
    relPath: "packages/ui/src/BlindVotingSprintPanel.ts"
  },
  {
    targetId: "apps/web/src/client/qwen4-viz/scene-trunk-ple.ts",
    relPath: "apps/web/src/client/qwen4-viz/scene-trunk-ple.ts"
  },
  {
    targetId: "apps/gamebuilder/src/web/ui/CustomModsSection.ts",
    relPath: "apps/gamebuilder/src/web/ui/CustomModsSection.ts"
  },
  {
    targetId: "packages/ui/src/docs/docFixtures.ts",
    relPath: "packages/ui/src/docs/docFixtures.ts"
  },
  {
    targetId: "packages/ui/src/voice/VoiceStage.stories.ts",
    relPath: "packages/ui/src/voice/VoiceStage.stories.ts"
  },
  {
    targetId: "packages/ui/src/PreviewPane.ts",
    relPath: "packages/ui/src/PreviewPane.ts"
  },
  {
    targetId: "apps/desktop/src/main/menu.ts",
    relPath: "apps/desktop/src/main/menu.ts"
  },
  {
    targetId: "packages/ui/src/desktop-kit/PirateFaceSheets.stories.ts",
    relPath: "packages/ui/src/desktop-kit/PirateFaceSheets.stories.ts"
  },
  {
    targetId: "apps/desktop/src/main/ipc/splitRoutingIpc.ts",
    relPath: "apps/desktop/src/main/ipc/splitRoutingIpc.ts"
  },
  {
    targetId: "apps/desktop/src/main/desktop.ts",
    relPath: "apps/desktop/src/main/desktop.ts"
  },
  {
    targetId: "packages/ui/src/desktop-kit/EarnModeView.ts",
    relPath: "packages/ui/src/desktop-kit/EarnModeView.ts"
  },
  {
    targetId: "apps/desktop/src/main/vm/provisionCoworkVm.ts",
    relPath: "apps/desktop/src/main/vm/provisionCoworkVm.ts"
  },
  {
    targetId: "apps/gamebuilder/src/web/ui/HudApp.ts",
    relPath: "apps/gamebuilder/src/web/ui/HudApp.ts"
  }
] as const

export const UI_PASS2_UNIQUE_FILES: ReadonlyArray<string> = Array.from(
  new Set(UI_PASS2_BENCHMARK_TARGETS_23.map((t) => t.relPath))
)

export const UI_PASS2_COMPACTION_RULES: ReadonlyArray<UiPass2CopyReplacementRule> = [
  // 1. coworkVmManager.ts (-27 bloat, -4 walls)
  {
    relPath: "apps/desktop/src/main/vm/coworkVmManager.ts",
    find: 'message: `Cowork Linux micro-VM cannot boot: missing guest artifacts in "${readiness.vmRootDir}" (${readiness.missingArtifacts.join(", ")}). Provision an arm64 Linux kernel (vmlinuz) and rootfs image (rootfs.img.zst or rootfs.img) under ~/.openagents/vm/.`',
    replace:
      'message: `Cowork VM missing ${readiness.missingArtifacts.join(", ")} in "${readiness.vmRootDir}" — provision under ~/.openagents/vm/.`'
  },
  {
    relPath: "apps/desktop/src/main/vm/coworkVmManager.ts",
    find: "message: `Cowork micro-VM runner exited early before guest vsock handshake (code=${String(proc.exitCode)}, signal=${String(proc.signalCode)}). Stderr: ${stderrTail.trim()}`",
    replace:
      "message: `Cowork VM exited before handshake (code=${String(proc.exitCode)}, sig=${String(proc.signalCode)}) — ${stderrTail.trim()}`"
  },
  {
    relPath: "apps/desktop/src/main/vm/coworkVmManager.ts",
    find: "message: `Cowork micro-VM runner exited early before guest vsock handshake (code=${String(code)}, signal=${String(sig)}). Stderr: ${stderrTail.trim()}`",
    replace:
      "message: `Cowork VM exited before handshake (code=${String(code)}, sig=${String(sig)}) — ${stderrTail.trim()}`"
  },
  {
    relPath: "apps/desktop/src/main/vm/coworkVmManager.ts",
    find: "message: `Cowork micro-VM boot timed out after ${bootTimeoutMs} ms. Runner stderr: ${stderrTail.trim()}`",
    replace: "message: `Cowork VM boot timed out (${bootTimeoutMs} ms) — ${stderrTail.trim()}`"
  },

  // 2. computerUseGate.ts (-17 bloat, -1 filler)
  {
    relPath: "apps/desktop/src/main/computer-use/computerUseGate.ts",
    find: '"Refused: macOS Secure Event Input or AXSecureTextField password prompt is active; synthetic input aborted."',
    replace: '"Refused: macOS Secure Event Input or password prompt active."'
  },
  {
    relPath: "apps/desktop/src/main/computer-use/computerUseGate.ts",
    find: "detail: `Refused: physical human HID input detected ${Math.round(snapshot.lastHumanHidAgeMs)} ms ago (< ${idleWindowMs} ms safety window).`",
    replace:
      "detail: `Refused: human HID input ${Math.round(snapshot.lastHumanHidAgeMs)} ms ago (< ${idleWindowMs} ms window).`"
  },
  {
    relPath: "apps/desktop/src/main/computer-use/computerUseGate.ts",
    find: 'detail: `Refused: target PID ${proposal.targetPid} has not been granted native Computer Use consent for session "${proposal.sessionId}".`',
    replace:
      'detail: `Refused: PID ${proposal.targetPid} lacks Computer Use consent for "${proposal.sessionId}".`'
  },
  {
    relPath: "apps/desktop/src/main/computer-use/computerUseGate.ts",
    find: 'detail: `Refused: click-through perimeter sessionHalo indicator is not active for session "${proposal.sessionId}".`',
    replace: 'detail: `Refused: sessionHalo indicator inactive for "${proposal.sessionId}".`'
  },
  {
    relPath: "apps/desktop/src/main/computer-use/computerUseGate.ts",
    find: "detail: `Refused: target PID ${proposal.targetPid} has no verifiable window bounds on screen.`",
    replace: "detail: `Refused: PID ${proposal.targetPid} has no visible window bounds.`"
  },
  {
    relPath: "apps/desktop/src/main/computer-use/computerUseGate.ts",
    find: "detail: `Refused: target PID ${proposal.targetPid} windows are on an inactive macOS Space or off-screen.`",
    replace:
      "detail: `Refused: PID ${proposal.targetPid} windows are off-screen or on another Space.`"
  },
  {
    relPath: "apps/desktop/src/main/computer-use/computerUseGate.ts",
    find: "detail: `Refused: coordinates (${proposal.x}, ${proposal.y}) do not land inside any granted window for PID ${proposal.targetPid}.`",
    replace:
      "detail: `Refused: (${proposal.x}, ${proposal.y}) is outside granted windows for PID ${proposal.targetPid}.`"
  },
  {
    relPath: "apps/desktop/src/main/computer-use/computerUseGate.ts",
    find: '? `Refused (foreign_overlay_above_granted): target PID ${proposal.targetPid} at (${proposal.x}, ${proposal.y}) is occluded by foreign window "${topmostHit.ownerName}" (PID ${topmostHit.ownerPid}).`',
    replace:
      '? `Refused (foreign_overlay_above_granted): PID ${proposal.targetPid} occluded by "${topmostHit.ownerName}" (PID ${topmostHit.ownerPid}).`'
  },
  {
    relPath: "apps/desktop/src/main/computer-use/computerUseGate.ts",
    find: ': `Refused: coordinates (${proposal.x}, ${proposal.y}) hit foreign window "${topmostHit.ownerName}" (PID ${topmostHit.ownerPid}), expected PID ${proposal.targetPid}.`',
    replace:
      ': `Refused: (${proposal.x}, ${proposal.y}) hit "${topmostHit.ownerName}" (PID ${topmostHit.ownerPid}), not ${proposal.targetPid}.`'
  },
  {
    relPath: "apps/desktop/src/main/computer-use/computerUseGate.ts",
    find: 'detail: `Refused: keyboard input targets PID ${proposal.targetPid}, but frontmost active window belongs to PID ${String(frontmost?.ownerPid ?? "none")} ("${frontmost?.ownerName ?? "unknown"}").`',
    replace:
      'detail: `Refused: keyboard targets PID ${proposal.targetPid}; frontmost is PID ${String(frontmost?.ownerPid ?? "none")} ("${frontmost?.ownerName ?? "unknown"}").`'
  },

  // 3. auth.ts (-4 multi-sentence walls)
  {
    relPath: "apps/desktop/src/main/auth.ts",
    find: '? "Could not reach openagents.com. Check your connection and try again."',
    replace: '? "Could not reach openagents.com — check your connection."'
  },
  {
    relPath: "apps/desktop/src/main/auth.ts",
    find: 'extractErrorMessage(res.json, "Could not send log-in code. Try again.")',
    replace: 'extractErrorMessage(res.json, "Could not send log-in code — try again.")'
  },
  {
    relPath: "apps/desktop/src/main/auth.ts",
    find: `extractErrorMessage(res.json, "That code didn't work. Check it and try again.")`,
    replace: 'extractErrorMessage(res.json, "Invalid verification code — check and try again.")'
  },
  {
    relPath: "apps/desktop/src/main/auth.ts",
    find: '"Login state did not match. Try again."',
    replace: '"Login state mismatch — try again."'
  },
  {
    relPath: "apps/desktop/src/main/auth.ts",
    find: '? "Could not reach openagents.com. Try again."',
    replace: '? "Could not reach openagents.com — try again."'
  },
  {
    relPath: "apps/desktop/src/main/auth.ts",
    find: 'extractErrorMessage(exRes.json, "Log-in did not finish. Try again.")',
    replace: 'extractErrorMessage(exRes.json, "Log-in incomplete — try again.")'
  },

  // 4–6. AgentReadyData.ts (/docs, /docs/mcp, /docs/api)
  {
    relPath: "apps/web/src/server/AgentReadyData.ts",
    find: "One workspace across web, mobile, and desktop. Linux sandboxes or your Mac, MCP \\`2026-07-28\\`, and REST \\`v1\\`.",
    replace:
      "One workspace across web, mobile, and desktop — Linux sandboxes, local Mac, MCP \\`2026-07-28\\`, and REST \\`v1\\`."
  },
  {
    relPath: "apps/web/src/server/AgentReadyData.ts",
    find: "Use OAuth 2.1 (RFC 9728, RFC 8414, PKCE \\`S256\\`):",
    replace: "Use OAuth 2.1 with RFC 9728, RFC 8414, and PKCE \\`S256\\`:"
  },
  {
    relPath: "apps/web/src/server/AgentReadyData.ts",
    find: `| Surface | Endpoint | Auth | Card |
| --- | --- | --- | --- |
| **Control Plane** | \\\`POST \${o}/mcp\\\` | OAuth 2.1 | [\${o}/mcp/server-card](\${o}/mcp/server-card) |
| **Gateway** | \\\`POST \${o}/mcp/gateway\\\` | OAuth 2.1 | [\${o}/mcp/gateway/server-card](\${o}/mcp/gateway/server-card) |
| **Docs** | \\\`POST \${DOCS_ORIGIN}/mcp\\\` | None | [\${DOCS_ORIGIN}/.well-known/mcp/server-card.json](\${DOCS_ORIGIN}/.well-known/mcp/server-card.json) |`,
    replace: `- **Control Plane** — \\\`POST \${o}/mcp\\\` (OAuth 2.1) — [\${o}/mcp/server-card](\${o}/mcp/server-card)
- **Gateway** — \\\`POST \${o}/mcp/gateway\\\` (OAuth 2.1) — [\${o}/mcp/gateway/server-card](\${o}/mcp/gateway/server-card)
- **Docs** — \\\`POST \${DOCS_ORIGIN}/mcp\\\` (Public) — [\${DOCS_ORIGIN}/.well-known/mcp/server-card.json](\${DOCS_ORIGIN}/.well-known/mcp/server-card.json)`
  },
  {
    relPath: "apps/web/src/server/AgentReadyData.ts",
    find: `### Control Plane (\\\`POST \${o}/mcp\\\`)

Typed tools for conversations, desktop hosts, projects, memory ledger, connectors, and \\\`io.modelcontextprotocol/tasks\\\`.

### Gateway (\\\`POST \${o}/mcp/gateway\\\`)

Five tools (\\\`skills\\\`, \\\`search\\\`, \\\`describe\\\`, \\\`call\\\`, \\\`execute\\\`) across the control plane and mounted connectors.`,
    replace: `### Control Plane

\\\`POST \${o}/mcp\\\` — typed tools for conversations, desktop hosts, projects, memory ledger, connectors, and \\\`io.modelcontextprotocol/tasks\\\`.

### Progressive Gateway

\\\`POST \${o}/mcp/gateway\\\` — exposes \\\`skills\\\`, \\\`search\\\`, \\\`describe\\\`, \\\`call\\\`, and \\\`execute\\\` across mounted connectors.`
  },
  {
    relPath: "apps/web/src/server/AgentReadyData.ts",
    find: "- Breaking changes use a new major prefix. Deprecated routes stay live 90 days (RFC 8594).",
    replace:
      "- Breaking changes bump the major prefix; deprecated routes stay live 90 days (RFC 8594)."
  },
  {
    relPath: "apps/web/src/server/AgentReadyData.ts",
    find: "- \\`POST /api/auth/workos/magic/verify\\`: 10 / 600s per IP (5 / 600s, 15 / 3600s per email)",
    replace:
      "- \\`POST /api/auth/workos/magic/verify\\`: 10 / 600s per IP; 5 / 600s and 15 / 3600s per email"
  },

  // 7. scene-hybrid-moe.ts
  {
    relPath: "apps/web/src/client/qwen4-viz/scene-hybrid-moe.ts",
    find: '"40L HYBRID (30 GDN + 10 QSA)"',
    replace: '"40L HYBRID (30G+10Q)"'
  },
  {
    relPath: "apps/web/src/client/qwen4-viz/scene-hybrid-moe.ts",
    find: 'subtitle: "10 × (3 × GATED DELTANET -> 1 × QSA)"',
    replace: 'subtitle: "10×3 GATED DELTANET -> QSA"'
  },

  // 8. swarmClientView.ts (preserves SwarmClientUi.play.test.ts /2 categories · 3,600 peers/)
  {
    relPath: "apps/web/src/client/app/views/swarmClientView.ts",
    find: '`${pyramid.totals.categories} categories · ${pyramid.totals.peers.toLocaleString("en-US")} peers (${pyramid.hours}h)`',
    replace:
      '`${pyramid.totals.categories} categories · ${pyramid.totals.peers.toLocaleString("en-US")} peers`'
  },
  {
    relPath: "apps/web/src/client/app/views/swarmClientView.ts",
    find: "? `uTP enabled · Holepunch ${discovery.holepunchHits ?? 0}/${discovery.holepunchAttempts}`",
    replace: "? `uTP · Holepunch ${discovery.holepunchHits ?? 0}/${discovery.holepunchAttempts}`"
  },

  // 9. Message.ts (preserves line 195 Verification · ... · iter X/Y for GoalVerification.test.ts)
  {
    relPath: "packages/ui/src/ai/Message.ts",
    find: '`Stage B Verifier (${stageB.verdict}${stageB.readOnlyEnforced ? " · RO" : ""})`',
    replace: '`Stage B (${stageB.verdict}${stageB.readOnlyEnforced ? " · RO" : ""})`'
  },

  // 10. scene-mtp-vision.ts
  {
    relPath: "apps/web/src/client/qwen4-viz/scene-mtp-vision.ts",
    find: '"27L MMPROJ VISION + 3D M-ROPE"',
    replace: '"27L VISION + 3D M-ROPE"'
  },

  // 11. BlindVotingSprintPanel.ts
  {
    relPath: "packages/ui/src/BlindVotingSprintPanel.ts",
    find: "`${progress.voterVotesCast}/${progress.voterTargetVotes} votes (~${progress.estimatedMinutesRemaining}m left)`",
    replace:
      "`${progress.voterVotesCast}/${progress.voterTargetVotes} (~${progress.estimatedMinutesRemaining}m left)`"
  },
  {
    relPath: "packages/ui/src/BlindVotingSprintPanel.ts",
    find: "`${progress.teamVotesCollected}/${progress.teamTargetVotes} team (${teamPct}%)`",
    replace: "`${progress.teamVotesCollected}/${progress.teamTargetVotes} (${teamPct}%)`"
  },

  // 12. scene-trunk-ple.ts
  {
    relPath: "apps/web/src/client/qwen4-viz/scene-trunk-ple.ts",
    find: 'subtitle: "HC=4 · 4x2048=8192 TRUNK · LOWRANK=256"',
    replace: 'subtitle: "HC=4 — 4x2048=8192 TRUNK, LOWRANK=256"'
  },
  {
    relPath: "apps/web/src/client/qwen4-viz/scene-trunk-ple.ts",
    find: "subtitle: `BLK.1 PRE-ATTN · ${(f.hardware.pleMmapMb / 1024).toFixed(1)} GB MMAP · 0 MB VRAM`",
    replace:
      "subtitle: `BLK.1 PRE-ATTN — ${(f.hardware.pleMmapMb / 1024).toFixed(1)} GB MMAP, 0 MB VRAM`"
  },

  // 13. CustomModsSection.ts
  {
    relPath: "apps/gamebuilder/src/web/ui/CustomModsSection.ts",
    find: 'h.span("Share world to add mods")',
    replace: 'h.span("Share world for mods")'
  },

  // 14. docFixtures.ts
  {
    relPath: "packages/ui/src/docs/docFixtures.ts",
    find: 'title: "Pricing questions we have not answered yet"',
    replace: 'title: "Open pricing questions"'
  },

  // 15. VoiceStage.stories.ts
  {
    relPath: "packages/ui/src/voice/VoiceStage.stories.ts",
    find: 'description: "Voice disconnected. Try again."',
    replace: 'description: "Voice disconnected — try again."'
  },

  // 16. PreviewPane.ts
  {
    relPath: "packages/ui/src/PreviewPane.ts",
    find: "const label = `Region ${Math.round(r.width)}×${Math.round(r.height)} (${Math.round(r.x)},${Math.round(r.y)})`",
    replace:
      "const label = `${Math.round(r.width)}×${Math.round(r.height)} @${Math.round(r.x)},${Math.round(r.y)}`"
  },

  // 17. menu.ts
  {
    relPath: "apps/desktop/src/main/menu.ts",
    find: 'label: "Quick Side Question (/btw)…",',
    replace: 'label: "Side Question (/btw)…",'
  },
  {
    relPath: "apps/desktop/src/main/menu.ts",
    find: 'label: isMac ? "Reveal Workspace in Finder" : "Open Workspace Folder",',
    replace: 'label: isMac ? "Reveal in Finder" : "Open Folder",'
  },

  // 18. PirateFaceSheets.stories.ts
  {
    relPath: "packages/ui/src/desktop-kit/PirateFaceSheets.stories.ts",
    find: '{ value: "parakeet-tdt", label: "Parakeet TDT 0.6B v3 (2.5 GB)" }',
    replace: '{ value: "parakeet-tdt", label: "Parakeet TDT (2.5 GB)" }'
  },

  // 19. splitRoutingIpc.ts
  {
    relPath: "apps/desktop/src/main/ipc/splitRoutingIpc.ts",
    find: ': "Relay (upgrading Direct UDP in background)"',
    replace: ': "Relay — upgrading Direct UDP"'
  },

  // 20. desktop.ts
  {
    relPath: "apps/desktop/src/main/desktop.ts",
    find: 'title: "Choose a working directory for OpenAgents",',
    replace: 'title: "Choose OpenAgents folder",'
  },

  // 21. EarnModeView.ts
  {
    relPath: "packages/ui/src/desktop-kit/EarnModeView.ts",
    find: 'return "Seeds verified model files when your network is idle."',
    replace: 'return "Seeds verified model files on idle network."'
  },
  {
    relPath: "packages/ui/src/desktop-kit/EarnModeView.ts",
    find: 'return "Serves private encrypted inference when your GPU is idle."',
    replace: 'return "Serves encrypted inference on idle GPU."'
  },
  {
    relPath: "packages/ui/src/desktop-kit/EarnModeView.ts",
    find: 'return "Runs idle adapter training and parity verification checks."',
    replace: 'return "Runs idle adapter training and parity checks."'
  },
  {
    relPath: "packages/ui/src/desktop-kit/EarnModeView.ts",
    find: 'return "Runs authorized sandboxed security audits with signed scope approval."',
    replace: 'return "Runs sandboxed audits with signed scope."'
  },
  {
    relPath: "packages/ui/src/desktop-kit/EarnModeView.ts",
    find: 'return "Verifies independent software builds when your CPU is idle."',
    replace: 'return "Verifies reproducible builds on idle CPU."'
  },

  // 22. provisionCoworkVm.ts
  {
    relPath: "apps/desktop/src/main/vm/provisionCoworkVm.ts",
    find: 'message: "Could not find /lib/modules/*-virt inside linux-virt APK."',
    replace: 'message: "Missing /lib/modules/*-virt in linux-virt APK."'
  },
  {
    relPath: "apps/desktop/src/main/vm/provisionCoworkVm.ts",
    find: "message: `SHA-256 mismatch for downloaded ${item.url}: expected ${item.expectedSha256}, got ${actual}`",
    replace:
      "message: `SHA-256 mismatch for ${item.url} (${actual} != ${item.expectedSha256})`"
  },

  // 23. HudApp.ts
  {
    relPath: "apps/gamebuilder/src/web/ui/HudApp.ts",
    find: 'hint: "Ban, and undo their last 10 minutes"',
    replace: 'hint: "Ban and undo 10m"'
  },
  {
    relPath: "apps/gamebuilder/src/web/ui/HudApp.ts",
    find: '{ hint: "Protects the area around you" }',
    replace: '{ hint: "Protects nearby area" }'
  },
  {
    relPath: "apps/gamebuilder/src/web/ui/HudApp.ts",
    find: 'hint: locked ? "Lets guests in again" : "Removes everyone but owners"',
    replace: 'hint: locked ? "Allows guests" : "Owners only"'
  }
] as const

export const applyPass2CompactionRulesToText = (
  relPath: string,
  text: string,
  mode: "compact" | "restore_baseline"
): { readonly text: string; readonly changed: boolean; readonly appliedCount: number } => {
  let next = text
  let appliedCount = 0
  for (const rule of UI_PASS2_COMPACTION_RULES) {
    if (rule.relPath !== relPath) continue
    const from = mode === "compact" ? rule.find : rule.replace
    const to = mode === "compact" ? rule.replace : rule.find
    if (next.includes(from)) {
      next = next.split(from).join(to)
      appliedCount += 1
    }
  }
  return { text: next, changed: next !== text, appliedCount }
}
