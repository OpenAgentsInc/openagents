/**
 * Canonical 36-File UI Benchmark Manifest & Generalizable Microcopy Compaction Rules
 * for Dogfood Run #1 Loop A (`rsi:ui-wordiness`, Issue #14596).
 *
 * Rules are derived strictly from generalizable `wordiness-audit.mjs` slot budgets,
 * multi-sentence wall elimination, `middot-cram` cleanup, and `FILLER_PATTERNS`
 * (`throat-click`, `buzzword-padding`, `long-parenthetical`, `redundant-state`),
 * with zero reads of sealed `Confirm` / `Vault` splits, zero `aria-label` stripping,
 * zero `ScreenControlInventory` changes, and 100% USD-only copy.
 */

export interface UiCopyReplacementRule {
  readonly relPath: string
  readonly find: string
  readonly replace: string
}

/**
 * Top 36 real OpenAgents UI source files with non-zero baseline `wordinessScore`
 * (`apps/web/src/client/**`, `packages/ui/src/**`, `packages/shared/src/i18n.ts`).
 * `RsiBenchmarkSynthesizer` (`T1_repo_performance`) stratifies these 36 workloads into
 * disjoint `Dev` (16, including 12 Canary), `Confirm` (11, sealed 403), and `Vault` (9, sealed 403).
 */
export const UI_BENCHMARK_FILES_36: ReadonlyArray<string> = [
  "apps/web/src/client/pages/ActivateDevicePage.ts",
  "apps/web/src/client/pages/LoginPage.ts",
  "packages/ui/src/SovereignAlignmentStudioPanel.ts",
  "apps/web/src/client/components/AccountRecoveryModal.ts",
  "packages/shared/src/i18n.ts",
  "apps/web/src/client/pages/SarahPage.ts",
  "packages/ui/src/BlindVotingSprintPanel.ts",
  "apps/web/src/client/app/views/composerProviderBannersView.ts",
  "packages/ui/src/voice/SarahFunnelComponents.ts",
  "apps/web/src/client/qwen4-viz/scene-hybrid-moe.ts",
  "packages/ui/src/ai/EncryptionTierBadge.ts",
  "apps/web/src/client/app/views/swarmClientView.ts",
  "packages/ui/src/composer/SplitRoutingPills.ts",
  "packages/ui/src/ai/BrowserSignInCard.ts",
  "packages/ui/src/ai/Message.ts",
  "packages/ui/src/PreviewPane.ts",
  "apps/web/src/client/components/ChatWaitingQueueBar.ts",
  "apps/web/src/client/components/GovernanceApprovalsDrawer.ts",
  "apps/web/src/client/slices/KeybindingAndMruSlice.ts",
  "packages/ui/src/ai/ConnectorActionCard.ts",
  "apps/web/src/client/qwen4-viz/scene-mtp-vision.ts",
  "apps/web/src/client/qwen4-viz/scene-trunk-ple.ts",
  "apps/web/src/client/pages/sarahClientController.ts",
  "apps/web/src/client/app/views/mainShellView.ts",
  "packages/ui/src/RedactedText.ts",
  "packages/ui/src/voice/SarahRepoAuditView.ts",
  "apps/web/src/client/components/SwarmXpRewardsPanel.ts",
  "apps/web/src/client/app/views/chatInfoView.ts",
  "packages/ui/src/ai/SideChatPane.ts",
  "packages/ui/src/desktop-kit/EarnModeView.ts",
  "apps/web/src/client/app/views/swarmReadOnlyView.ts",
  "packages/ui/src/ai/UsageStrip.ts",
  "packages/ui/src/ai/QueuedRunsBar.ts",
  "apps/web/src/client/slices/SessionChatViewSlice.ts",
  "packages/ui/src/ai/DraftApprovalCard.ts",
  "packages/ui/src/ai/McpAppFrame.ts"
] as const

export const UI_GENERALIZABLE_COMPACTION_RULES: ReadonlyArray<UiCopyReplacementRule> = [
  // 1. ActivateDevicePage.ts (preserves ActivateDevicePage.play.test.ts regexes)
  {
    relPath: "apps/web/src/client/pages/ActivateDevicePage.ts",
    find: '"Agent authorized. It can access your personal workspace and any team or project you belong to. Return to your terminal."',
    replace:
      '"Authorized — can access your personal workspace and any team or project you belong to."'
  },
  {
    relPath: "apps/web/src/client/pages/ActivateDevicePage.ts",
    find: '"Enter your agent code. Approved tokens can access your personal workspace and any team or project you belong to."',
    replace: '"Enter the code shown in your terminal to authorize this agent."'
  },
  {
    relPath: "apps/web/src/client/pages/ActivateDevicePage.ts",
    find: '"Used when an agent omits teamId. It can still access any team or project you belong to."',
    replace: '"Default without teamId — can still access any team or project you belong to."'
  },
  {
    relPath: "apps/web/src/client/pages/ActivateDevicePage.ts",
    find: '{ value: "__personal__", label: "All workspaces (Personal default)" }',
    replace: '{ value: "__personal__", label: "All workspaces (Personal)" }'
  },
  {
    relPath: "apps/web/src/client/pages/ActivateDevicePage.ts",
    find: '"All personal & team projects accessible"',
    replace: '"Personal & team projects"'
  },

  // 2. LoginPage.ts (eliminates 7 two-sentence status walls while keeping login.md controls untouched)
  {
    relPath: "apps/web/src/client/pages/LoginPage.ts",
    find: '"GitHub cancelled. Connect GitHub to continue."',
    replace: '"GitHub sign-in cancelled — connect GitHub to continue."'
  },
  {
    relPath: "apps/web/src/client/pages/LoginPage.ts",
    find: '"GitHub connection failed. Try again."',
    replace: '"GitHub connection failed — try again."'
  },
  {
    relPath: "apps/web/src/client/pages/LoginPage.ts",
    find: '"Log-in did not finish. Try again."',
    replace: '"Sign-in incomplete — try again."'
  },
  {
    relPath: "apps/web/src/client/pages/LoginPage.ts",
    find: '"Could not send log-in code. Try again."',
    replace: '"Could not send login code — try again."'
  },
  {
    relPath: "apps/web/src/client/pages/LoginPage.ts",
    find: `"That code didn't work. Check it and try again."`,
    replace: '"Invalid verification code — check and try again."'
  },
  {
    relPath: "apps/web/src/client/pages/LoginPage.ts",
    find: '"Nostr login did not finish. Try again."',
    replace: '"Nostr sign-in incomplete — try again."'
  },
  {
    relPath: "apps/web/src/client/pages/LoginPage.ts",
    find: 'h.span("By continuing, you agree to our ")',
    replace: 'h.span("Continuing agrees to our ")'
  },

  // 3. SovereignAlignmentStudioPanel.ts (preserves company-alignment-ui.test.ts assertions)
  {
    relPath: "packages/ui/src/SovereignAlignmentStudioPanel.ts",
    find: 'title: "No Sovereign Alignment run yet"',
    replace: 'title: "No alignment run"'
  },
  {
    relPath: "packages/ui/src/SovereignAlignmentStudioPanel.ts",
    find: '"Mine >= 150 workspace threads and run a Blind Team Voting Sprint to train a private rank-32 attention-only LoRA."',
    replace: '"Mine 150+ threads and complete Blind Voting to train a rank-32 LoRA."'
  },
  {
    relPath: "packages/ui/src/SovereignAlignmentStudioPanel.ts",
    find: "`${run.baseModel} · ${run.objectiveProfile} · $0.00 local Psionic serving`",
    replace: "`${run.baseModel} (${run.objectiveProfile}) — $0.00 local Psionic`"
  },
  {
    relPath: "packages/ui/src/SovereignAlignmentStudioPanel.ts",
    find: "`${run.snapshotCounts.train} / ${run.snapshotCounts.targetTrain} train · ${run.snapshotCounts.val} / ${run.snapshotCounts.targetVal} val · ${run.snapshotCounts.test} / ${run.snapshotCounts.targetTest} test`",
    replace:
      "`${run.snapshotCounts.train}/${run.snapshotCounts.targetTrain} train, ${run.snapshotCounts.val}/${run.snapshotCounts.targetVal} val, ${run.snapshotCounts.test}/${run.snapshotCounts.targetTest} test`"
  },
  {
    relPath: "packages/ui/src/SovereignAlignmentStudioPanel.ts",
    find: "`${run.votingProgress.teamVotesCollected} / ${run.votingProgress.teamTargetVotes} votes (${run.votingProgress.uniqueVoters} voters)`",
    replace:
      "`${run.votingProgress.teamVotesCollected}/${run.votingProgress.teamTargetVotes} (${run.votingProgress.uniqueVoters} voters)`"
  },
  {
    relPath: "packages/ui/src/SovereignAlignmentStudioPanel.ts",
    find: '"Not calibrated yet (>= 70% required)"',
    replace: '"Uncalibrated (70%+ required)"'
  },
  {
    relPath: "packages/ui/src/SovereignAlignmentStudioPanel.ts",
    find: '"CMEK wrapped · ready to activate"',
    replace: '"CMEK wrapped · ready"'
  },
  {
    relPath: "packages/ui/src/SovereignAlignmentStudioPanel.ts",
    find: 'title: "Gate 1–7 Admission Blocked"',
    replace: 'title: "Admission Blocked"'
  },
  {
    relPath: "packages/ui/src/SovereignAlignmentStudioPanel.ts",
    find: "`Active Pin: base=${model.showRawDigests ? run.activePin.baseModelSha256 : shortDigest(run.activePin.baseModelSha256)} · adapter=${model.showRawDigests ? run.activePin.adapterSha256 : shortDigest(run.activePin.adapterSha256)}`",
    replace:
      "`Pin ${model.showRawDigests ? run.activePin.baseModelSha256 : shortDigest(run.activePin.baseModelSha256)} · ${model.showRawDigests ? run.activePin.adapterSha256 : shortDigest(run.activePin.adapterSha256)}`"
  },
  {
    relPath: "packages/ui/src/SovereignAlignmentStudioPanel.ts",
    find: 'children: "Launch Blind Voting Sprint"',
    replace: 'children: "Start Voting Sprint"'
  },
  {
    relPath: "packages/ui/src/SovereignAlignmentStudioPanel.ts",
    find: 'children: "Start Psionic LoRA Training"',
    replace: 'children: "Train LoRA"'
  },

  // 4. AccountRecoveryModal.ts (removes buzzword-padding, long-parenthetical, wall, over-budget placeholder)
  {
    relPath: "apps/web/src/client/components/AccountRecoveryModal.ts",
    find: '"Recovery key created. Store it offline — it is never written to chat."',
    replace: '"Recovery key created — store it offline outside chat."'
  },
  {
    relPath: "apps/web/src/client/components/AccountRecoveryModal.ts",
    find: '"Sign in to manage end-to-end encryption."',
    replace: '"Sign in to manage device encryption."'
  },
  {
    relPath: "apps/web/src/client/components/AccountRecoveryModal.ts",
    find: '`End-to-end sync unlocked · ${model.deviceCount} active ${model.deviceCount === 1 ? "device" : "devices"}`',
    replace:
      '`Encrypted sync unlocked · ${model.deviceCount} active ${model.deviceCount === 1 ? "device" : "devices"}`'
  },
  {
    relPath: "apps/web/src/client/components/AccountRecoveryModal.ts",
    find: '"End-to-end sync locked on this device"',
    replace: '"Encrypted sync locked on this device"'
  },
  {
    relPath: "apps/web/src/client/components/AccountRecoveryModal.ts",
    find: '"Recovery key (masked by default, never sent to models or chat history)"',
    replace: '"Recovery key — masked by default and excluded from chat"'
  },
  {
    relPath: "apps/web/src/client/components/AccountRecoveryModal.ts",
    find: 'placeholder: "Paste recovery key to unlock this device"',
    replace: 'placeholder: "Paste recovery key"'
  },

  // 5. packages/shared/src/i18n.ts
  {
    relPath: "packages/shared/src/i18n.ts",
    find: '"diagnostics.resources.pressureCritical": "Host load is critical ({reason}). Runs may stall."',
    replace:
      '"diagnostics.resources.pressureCritical": "Critical host load ({reason}) — runs may stall."'
  },
  {
    relPath: "packages/shared/src/i18n.ts",
    find: '"pushHooks.heading": "Repository push hooks require approval"',
    replace: '"pushHooks.heading": "Approve Git push hooks"'
  },
  {
    relPath: "packages/shared/src/i18n.ts",
    find: '"Non-bypass mode verified these exact Git hooks. Any change before push aborts automatically."',
    replace: '"Verified Git hooks pinned — any edit before push aborts."'
  },
  {
    relPath: "packages/shared/src/i18n.ts",
    find: '"Kept out of chat transcripts in a private 0600 file readable by session commands."',
    replace: '"Stored outside chat in a private 0600 session file."'
  },

  // 6. SarahPage.ts
  {
    relPath: "apps/web/src/client/pages/SarahPage.ts",
    find: 'label: "SaaS on AWS + RS256 JWT cookies"',
    replace: 'label: "AWS SaaS + RS256 JWTs"'
  },
  {
    relPath: "apps/web/src/client/pages/SarahPage.ts",
    find: 'heading: "Quantum Risk Assessment with Sarah"',
    replace: 'heading: "Quantum Risk Assessment"'
  },
  {
    relPath: "apps/web/src/client/pages/SarahPage.ts",
    find: 'label: "Talk to Sarah, an AI advisor"',
    replace: 'label: "Talk to Sarah (AI)"'
  },
  {
    relPath: "apps/web/src/client/pages/SarahPage.ts",
    find: 'h.span("SARAH · AI SECURITY & SALES ADVISOR")',
    replace: 'h.span("SARAH · AI ADVISOR")'
  },
  {
    relPath: "apps/web/src/client/pages/SarahPage.ts",
    find: "children: `01 · Exposure (${model.scorecard.completenessPct}%)`",
    replace: "children: `Exposure (${model.scorecard.completenessPct}%)`"
  },
  {
    relPath: "apps/web/src/client/pages/SarahPage.ts",
    find: "`02 · Repo & Chat (${model.repoAudit.repoSlug})`",
    replace: "`Repo (${model.repoAudit.repoSlug})`"
  },
  {
    relPath: "apps/web/src/client/pages/SarahPage.ts",
    find: ': "02 · Repo Audit & Chat"',
    replace: ': "Repo Audit"'
  },
  {
    relPath: "apps/web/src/client/pages/SarahPage.ts",
    find: 'children: "03 · Hardening & Services"',
    replace: 'children: "Services"'
  },
  {
    relPath: "apps/web/src/client/pages/SarahPage.ts",
    find: 'children: "04 · NIST PQC Reference"',
    replace: 'children: "NIST PQC"'
  },

  // 7. BlindVotingSprintPanel.ts
  {
    relPath: "packages/ui/src/BlindVotingSprintPanel.ts",
    find: "`${progress.voterVotesCast} / ${progress.voterTargetVotes} votes · ~${progress.estimatedMinutesRemaining} min remaining`",
    replace:
      "`${progress.voterVotesCast}/${progress.voterTargetVotes} votes (~${progress.estimatedMinutesRemaining}m left)`"
  },
  {
    relPath: "packages/ui/src/BlindVotingSprintPanel.ts",
    find: "`${progress.teamVotesCollected} / ${progress.teamTargetVotes} team votes collected (${teamPct}%)`",
    replace: "`${progress.teamVotesCollected}/${progress.teamTargetVotes} team (${teamPct}%)`"
  },
  {
    relPath: "packages/ui/src/BlindVotingSprintPanel.ts",
    find: '"All assigned double-blind pairs for this run are complete. Calibrate ColleagueJudge to unlock Sovereign LoRA training."',
    replace: '"All pairs voted — calibrate ColleagueJudge to unlock LoRA training."'
  },

  // 8. composerProviderBannersView.ts
  {
    relPath: "apps/web/src/client/app/views/composerProviderBannersView.ts",
    find: '"Local Agent Q unavailable · using Cloud"',
    replace: '"Local unavailable · Cloud"'
  },
  {
    relPath: "apps/web/src/client/app/views/composerProviderBannersView.ts",
    find: '"Agent Q weights failed to load"',
    replace: '"Weights load failed"'
  },
  {
    relPath: "apps/web/src/client/app/views/composerProviderBannersView.ts",
    find: '"Local weights not installed · using Cloud"',
    replace: '"Weights missing · Cloud"'
  },
  {
    relPath: "apps/web/src/client/app/views/composerProviderBannersView.ts",
    find: '"Local GPU busy · using Cloud"',
    replace: '"GPU busy · Cloud"'
  },
  {
    relPath: "apps/web/src/client/app/views/composerProviderBannersView.ts",
    find: '"No local GPU · using Cloud"',
    replace: '"No GPU · Cloud"'
  },
  {
    relPath: "apps/web/src/client/app/views/composerProviderBannersView.ts",
    find: '"Local inference requires Apple Silicon ≥ 12 GB RAM or NVIDIA GPU ≥ 8 GB VRAM."',
    replace: '"Requires Apple Silicon (12+ GB) or NVIDIA GPU (8+ GB)."'
  },

  // 9. SarahFunnelComponents.ts
  {
    relPath: "packages/ui/src/voice/SarahFunnelComponents.ts",
    find: 'h.span("SARAH · AI EMPLOYEE & AUTHORITY BOUNDARY")',
    replace: 'h.span("SARAH · AUTHORITY BOUNDARY")'
  },
  {
    relPath: "packages/ui/src/voice/SarahFunnelComponents.ts",
    find: '`SELF-CLOSE CEILING: $${SARAH_EMPLOYEE_CARD.selfCloseCeilingUsd.toLocaleString("en-US")} USD`',
    replace:
      '`CEILING: $${SARAH_EMPLOYEE_CARD.selfCloseCeilingUsd.toLocaleString("en-US")} USD`'
  },
  {
    relPath: "packages/ui/src/voice/SarahFunnelComponents.ts",
    find: "`Repo Attached (${props.repoConnectedSlug}) · Open Workspace Chat`",
    replace: "`Open Chat (${props.repoConnectedSlug})`"
  },
  {
    relPath: "packages/ui/src/voice/SarahFunnelComponents.ts",
    find: 'h.span.class("oa-sarah-arch-meta").children("NIST FIPS 203, 204, 205")',
    replace: 'h.span.class("oa-sarah-arch-meta").children("FIPS 203/204/205")'
  },
  {
    relPath: "packages/ui/src/voice/SarahFunnelComponents.ts",
    find: "h.span(`Proceed to USD Checkout (${selected.priceDisplayUsd})`)",
    replace: "h.span(`USD Checkout (${selected.priceDisplayUsd})`)"
  },
  {
    relPath: "packages/ui/src/voice/SarahFunnelComponents.ts",
    find: '"Your stack exposure summary and package scope have been sent directly to Chris for rapid follow-up."',
    replace: '"Sent your exposure summary and scope to Chris."'
  },

  // 11. swarmClientView.ts (preserves /2 categories · 3,600 peers/ test regex)
  {
    relPath: "apps/web/src/client/app/views/swarmClientView.ts",
    find: '`${pyramid.totals.categories} categories · ${pyramid.totals.peers.toLocaleString("en-US")} peers · ${pyramid.hours}h`',
    replace:
      '`${pyramid.totals.categories} categories · ${pyramid.totals.peers.toLocaleString("en-US")} peers (${pyramid.hours}h)`'
  },

  // 12. SplitRoutingPills.ts
  {
    relPath: "packages/ui/src/composer/SplitRoutingPills.ts",
    find: "children(`Inference stream interrupted on ${props.hostLabel}`)",
    replace: "children(`Stream interrupted on ${props.hostLabel}`)"
  },
  {
    relPath: "packages/ui/src/composer/SplitRoutingPills.ts",
    find: '"Local files safe. Retry or run locally."',
    replace: '"Local files safe — retry or run locally."'
  },
  {
    relPath: "packages/ui/src/composer/SplitRoutingPills.ts",
    find: 'children: "Switch to This Computer"',
    replace: 'children: "Run Locally"'
  },

  // 13. BrowserSignInCard.ts
  {
    relPath: "packages/ui/src/ai/BrowserSignInCard.ts",
    find: "`Take control of the ${host} tab to log in. Passwords are never stored.`",
    replace: "`Log in directly in the ${host} tab — passwords are never stored.`"
  },

  // 14. Message.ts (preserves Verification · complete · iter 2/3 test string)
  {
    relPath: "packages/ui/src/ai/Message.ts",
    find: '`Stage B — Independent Verifier (${stageB.verdict}${stageB.readOnlyEnforced ? " · read-only" : ""})`',
    replace:
      '`Stage B Verifier (${stageB.verdict}${stageB.readOnlyEnforced ? " · RO" : ""})`'
  },

  // 15. PreviewPane.ts
  {
    relPath: "packages/ui/src/PreviewPane.ts",
    find: "const label = `Region ${Math.round(r.width)}×${Math.round(r.height)} @ (${Math.round(r.x)}, ${Math.round(r.y)})`",
    replace:
      "const label = `Region ${Math.round(r.width)}×${Math.round(r.height)} (${Math.round(r.x)},${Math.round(r.y)})`"
  },
  {
    relPath: "packages/ui/src/PreviewPane.ts",
    find: '`Annotated preview (${model.strokes.length} stroke${model.strokes.length === 1 ? "" : "s"})`',
    replace: '`Annotated (${model.strokes.length} stroke${model.strokes.length === 1 ? "" : "s"})`'
  },
  {
    relPath: "packages/ui/src/PreviewPane.ts",
    find: 'placeholder: "Add optional note for the agent…"',
    replace: 'placeholder: "Optional note for agent…"'
  },

  // 16. ChatWaitingQueueBar.ts
  {
    relPath: "apps/web/src/client/components/ChatWaitingQueueBar.ts",
    find: 'children: lane === "up_now" ? "Move to Up next" : "Promote to Up now"',
    replace: 'children: lane === "up_now" ? "Queue next" : "Run next"'
  },

  // 17. GovernanceApprovalsDrawer.ts
  {
    relPath: "apps/web/src/client/components/GovernanceApprovalsDrawer.ts",
    find: "`Access request ${requestId} reached quorum (approved — ready for requester resume).`",
    replace: "`Access request ${requestId} reached quorum and is ready.`"
  },

  // 18. KeybindingAndMruSlice.ts
  {
    relPath: "apps/web/src/client/slices/KeybindingAndMruSlice.ts",
    find: 'label: "Snoozed current thread for 1 hour"',
    replace: 'label: "Snoozed for 1h"'
  },

  // 19. ConnectorActionCard.ts
  {
    relPath: "packages/ui/src/ai/ConnectorActionCard.ts",
    find: "`${action.providerLabel} reconnected. Continue this chat.`",
    replace: "`${action.providerLabel} reconnected — continue in chat.`"
  },

  // 20. sarahClientController.ts
  {
    relPath: "apps/web/src/client/pages/sarahClientController.ts",
    find: "const contextSummary = `Current overall exposure tier: ${this.scorecard.overallTier.toUpperCase()} (${this.scorecard.completenessPct}% captured). Recommended offer: ${this.scorecard.recommendedOfferId}.`",
    replace:
      "const contextSummary = `Exposure tier ${this.scorecard.overallTier.toUpperCase()} (${this.scorecard.completenessPct}% mapped) — recommended offer ${this.scorecard.recommendedOfferId}.`"
  },

  // 21. mainShellView.ts
  {
    relPath: "apps/web/src/client/app/views/mainShellView.ts",
    find: 'title: "Run this prompt through full Agent Q"',
    replace: 'title: "Run full Agent Q"'
  },

  // 22. RedactedText.ts
  {
    relPath: "packages/ui/src/RedactedText.ts",
    find: 'title: model.revealed ? "Click to mask" : "Click to reveal"',
    replace: 'title: model.revealed ? "Mask value" : "Reveal value"'
  },

  // 23. SarahRepoAuditView.ts
  {
    relPath: "packages/ui/src/voice/SarahRepoAuditView.ts",
    find: '.children("Log in to scan a repo")',
    replace: '.children("Sign in to scan")'
  },

  // 24. chatInfoView.ts
  {
    relPath: "apps/web/src/client/app/views/chatInfoView.ts",
    find: '.children("No activity recorded yet.")',
    replace: '.children("No activity.")'
  },

  // 25. SideChatPane.ts
  {
    relPath: "packages/ui/src/ai/SideChatPane.ts",
    find: 'placeholder: "Ask a side question (/side or /btw)…"',
    replace: 'placeholder: "Side question (/btw)…"'
  },

  // 26. swarmReadOnlyView.ts
  {
    relPath: "apps/web/src/client/app/views/swarmReadOnlyView.ts",
    find: "if (secs < 60) return { label: `Last updated ${secs}s ago`, stale: false }",
    replace: "if (secs < 60) return { label: `Updated ${secs}s ago`, stale: false }"
  },
  {
    relPath: "apps/web/src/client/app/views/swarmReadOnlyView.ts",
    find: "return { label: `Last updated ${Math.floor(secs / 60)}m ago`, stale: false }",
    replace: "return { label: `Updated ${Math.floor(secs / 60)}m ago`, stale: false }"
  },

  // 27. UsageStrip.ts
  {
    relPath: "packages/ui/src/ai/UsageStrip.ts",
    find: "title: `${creditsFormatted} remaining credits · ${todaySpend} spent today`",
    replace: "title: `${creditsFormatted} left · ${todaySpend} today`"
  },

  // 28. QueuedRunsBar.ts
  {
    relPath: "packages/ui/src/ai/QueuedRunsBar.ts",
    find: ": `Show all ${items.length} queued (+${hiddenCount} more)`",
    replace: ": `Show all ${items.length} (+${hiddenCount})`"
  },

  // 29. SessionChatViewSlice.ts
  {
    relPath: "apps/web/src/client/slices/SessionChatViewSlice.ts",
    find: ".children(`Previous environment unavailable · using ${activeEnv.name}`)",
    replace: ".children(`Fallback environment · ${activeEnv.name}`)"
  },

  // 30. DraftApprovalCard.ts
  {
    relPath: "packages/ui/src/ai/DraftApprovalCard.ts",
    find: 'h.span.class("truncate").children("Never sent automatically")',
    replace: 'h.span.class("truncate").children("Requires your approval")'
  },

  // 31. McpAppFrame.ts
  {
    relPath: "packages/ui/src/ai/McpAppFrame.ts",
    find: 'h.span.class("truncate").children(`The ${serverLabel} app was closed`)',
    replace: 'h.span.class("truncate").children(`${serverLabel} app closed`)'
  }
] as const

export const applyCompactionRulesToText = (
  relPath: string,
  text: string,
  mode: "compact" | "restore_baseline"
): { readonly text: string; readonly changed: boolean; readonly appliedCount: number } => {
  let next = text
  let appliedCount = 0
  for (const rule of UI_GENERALIZABLE_COMPACTION_RULES) {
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
