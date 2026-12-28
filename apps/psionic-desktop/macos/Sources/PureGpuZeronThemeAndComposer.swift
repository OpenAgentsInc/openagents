import AppKit
import Foundation

// MARK: - Psionic × UNN Sci-Fi HUD Tokens over Zeron ZGX Ergonomic Base
// Grounded in `packages/ui/src/Theme.ts` (`PSIONIC_TOKENS`) + `~/work/re/huds/` (UNN / Halo Wars 2 / Oblivion / Star Citizen / Andor S2)

enum ZeronDark {
    private static let pal: cui3d_palette_t = cui3d_desktop_bridge_palette(CUI3D_CORE_THEME_PSIONIC_UNN)
    private static func v(_ c: cui3d_core_v4_t) -> SIMD4<Float> { SIMD4<Float>(c.x, c.y, c.z, c.w) }

    static let window        = v(pal.window)
    static let composerBg    = v(pal.composer_bg)
    static let composerEdge  = v(pal.composer_edge)
    static let menuSolid     = v(pal.menu_solid)
    static let overlay       = v(pal.overlay)
    static let cardBg        = v(pal.card_bg)
    static let wellSunken    = v(pal.well_sunken)
    static let bubbleBg      = v(pal.bubble_bg)
    static let surfaceBase   = v(pal.surface_base)
    static let hoverWash     = v(pal.hover_wash)
    static let selectedWash  = v(pal.selected_wash)

    static let border        = v(pal.border)
    static let borderSubtle  = v(pal.border_subtle)
    static let borderStrong  = v(pal.border_strong)
    static let treeLine      = v(pal.tree_line)

    static let textPrimary   = v(pal.text_primary)
    static let textSecondary = v(pal.text_secondary)
    static let textTertiary  = v(pal.text_tertiary)
    static let textDisabled  = v(pal.text_disabled)

    static let primaryBg     = v(pal.primary_bg)
    static let primaryHover  = v(pal.primary_hover)
    static let primaryInk    = v(pal.primary_ink)

    static let accent        = v(pal.accent)
    static let accentBright  = v(pal.accent_bright)
    static let accentWash    = v(pal.accent_wash)
    static let violet        = v(pal.violet)
    static let success       = v(pal.success)
    static let successWash   = v(pal.success_wash)
    static let warning       = v(pal.warning)
    static let warningWash   = v(pal.warning_wash)
    static let danger        = v(pal.danger)
    static let dangerWash    = v(pal.danger_wash)
    static let info          = v(pal.info)

    // Canonical PSIONIC_TOKENS syntax palette via Coax C11 `tokens.coax`
    static func syntax(_ c: MinimalCodeColor, alpha: Float) -> SIMD4<Float> {
        let code: UInt32
        switch c {
        case .keyword:      code = CUI3D_CORE_SYN_KEYWORD
        case .functionName: code = CUI3D_CORE_SYN_FUNCTION
        case .typeName:     code = CUI3D_CORE_SYN_TYPE
        case .stringLit:    code = CUI3D_CORE_SYN_STRING
        case .numberLit:    code = CUI3D_CORE_SYN_NUMBER
        case .comment:      code = CUI3D_CORE_SYN_COMMENT
        case .punct:        code = CUI3D_CORE_SYN_PUNCT
        case .plain:        code = CUI3D_CORE_SYN_PLAIN
        }
        return v(cui3d_desktop_bridge_syntax_color(code, alpha))
    }

    static func withAlpha(_ c: SIMD4<Float>, _ a: Float) -> SIMD4<Float> {
        v(cui3d_desktop_bridge_with_alpha(cui3d_core_v4_t(x: c.x, y: c.y, z: c.z, w: c.w), a))
    }
}

/// Kind 15 vector icon IDs matching `PureGpuDesktopShaders.metal` lines 439-578.
enum ZeronIconId: Float {
    case plus = 0
    case arrowUp = 1
    case stopSquare = 2
    case microphone = 3
    case chevron = 4
    case terminal = 5
    case document = 6
    case pen = 7
    case search = 8
    case copyCheck = 9
    case shield = 10
    case gitBranch = 11
    case sparkle = 12
    case contextRing = 13
    case arrowDown = 14
    case infoCircle = 15
    case closeX = 16
    case wrapText = 17
    case checklist = 18
    case panelLeft = 19
    case folder = 20
}

// MARK: - Built-In Curated Fallback Catalog (instant render before first daemon HTTP reply)

extension TBenchWorkbenchCatalogSnapshot {
    static let curatedOfflineFallback: TBenchWorkbenchCatalogSnapshot = {
        let groups: [TBenchWorkbenchGroup] = [
            TBenchWorkbenchGroup(id: "near-solo", title: "System-1 Near-Solo (1–2 Assertions Shy)", shortLabel: "Near-Solo", description: "Where local PQ4A almost closes solo vs. exact Zealot escalation turn."),
            TBenchWorkbenchGroup(id: "context-and-loops", title: "Context, Dragoon-Compact & Loop Hygiene", shortLabel: "Context", description: "Long-horizon tool loops exposing duplicate probes, cache, and compaction."),
            TBenchWorkbenchGroup(id: "tassadar-and-math", title: "Tassadar (exec_vm) & Exact Reasoning", shortLabel: "Tassadar", description: "Exact arithmetic and MILP scheduling tasks."),
            TBenchWorkbenchGroup(id: "frontier-escalation", title: "Frontier Difficulty & Early S2 Policy", shortLabel: "Frontier", description: "Native compilation and 3D CAD early escalation benchmarks."),
            TBenchWorkbenchGroup(id: "fast-smoke", title: "Fast 1–3 Min Smoke Anchors (TB 2.0)", shortLabel: "Smoke (4)", description: "Rapid local TB 2.0 anchors.")
        ]
        func mk(_ slug: String, _ suite: String, _ split: String, _ domain: String, _ group: String, _ order: Int?, _ head: String, _ teaches: String, _ est: String) -> TBenchWorkbenchTask {
            TBenchWorkbenchTask(
                slug: slug, suite: suite, split: split, domain: domain, group: group,
                starterPresetOrder: order, headline: head, whatItTeaches: teaches,
                baselineSignal: head, estimatedMinutes: est, warmStatus: .cold,
                envImageWarm: false, verifierImageWarm: false, imageSizeLabel: nil,
                taskDirPresent: true, lastWarmError: nil
            )
        }
        let tasks: [TBenchWorkbenchTask] = [
            mk("interleaved-vigenere", "tb4", "tb41_dev", "Security", "near-solo", 1, "5/6 criteria at $0.00 pure-local", "Fast crypto scripting edge case.", "3–5m"),
            mk("uefi-bootkit", "tb4", "tb41_dev", "Security", "near-solo", 2, "6/8 criteria at $0.00 pure-local", "Low-level binary/boot forensics.", "4–6m"),
            mk("session-window-debug", "tb4", "tb41_dev", "Software", "near-solo", nil, "4/9 criteria pure-local", "Multi-file state bug-hunt.", "4–6m"),
            mk("vllm-deepseek-streaming", "tb4", "tb41_dev", "ML", "context-and-loops", 3, "49 tool calls · 3/7 pure-local", "Streaming SSE debug + probe dedup.", "5–7m"),
            mk("payments-pipeline-fix", "tb4", "tb41_dev", "Software", "context-and-loops", 5, "Multi-service Kafka + Compose stack", "Multi-container logs & offsets.", "5–7m"),
            mk("layout-config-recreation", "tb4", "tb41_dev", "Media", "context-and-loops", 4, "1/12 pure-local → 10/12 Compact + S2", "Sharpest Compact + Neon A/B signal.", "4–6m"),
            mk("glycan-ms2-elucidation", "tb4", "tb41_dev", "Science", "tassadar-and-math", nil, "2/12 pure-local · exact MS2 arithmetic", "Combinatorial mass-spec search.", "5–7m"),
            mk("ks-solver-cpp", "tb4", "tb41_dev", "Science", "tassadar-and-math", nil, "23,367 decode tokens pure-local", "C++ numerical solver token burn.", "5–7m"),
            mk("production-planning", "tb4", "tb41_dev", "Operations", "tassadar-and-math", 6, "1/20 criteria · tight MILP constraints", "Exact-constraint MILP scheduling.", "5–7m"),
            mk("vf2-speedup-networkx", "tb4", "tb41_dev", "Software", "frontier-escalation", nil, "C/Cython graph isomorphism speedup", "Native Cython build + perf gate.", "5–7m"),
            mk("freecad-impeller", "tb4", "tb41_dev", "Hardware", "frontier-escalation", nil, "3D CAD boolean geometry · 0/2 local", "Early Zealot escalation litmus test.", "5–7m"),
            mk("db-wal-recovery", "tb2", "tb2_anchor12_dev", "Database", "fast-smoke", nil, "Reliable $0.00 pure-local WAL solve", "SQLite WAL binary recovery anchor.", "1–2m"),
            mk("nginx-request-logging", "tb2", "tb2_anchor12_dev", "Systems", "fast-smoke", nil, "Multi-step service config (8/8)", "Service config + log verification.", "1–3m"),
            mk("sqlite-with-gcov", "tb2", "tb2_anchor12_dev", "Build", "fast-smoke", nil, "C compilation + gcov coverage (3/3)", "Native build + gcov instrumentation.", "1–3m"),
            mk("llm-inference-batching-scheduler", "tb2", "tb2_anchor12_dev", "ML", "fast-smoke", nil, "Python batching scheduler (6/6)", "Clean Python scheduling anchor.", "2–3m")
        ]
        return TBenchWorkbenchCatalogSnapshot(
            schema: "openagents.tbench.workbench-catalog.v1",
            generatedAt: "",
            runtimeReady: false,
            runtimeEndpoint: nil,
            runtimeError: "Syncing with daemon…",
            warmCount: 0,
            totalCount: tasks.count,
            starterPresetSlugs: [
                "interleaved-vigenere", "uefi-bootkit", "vllm-deepseek-streaming",
                "layout-config-recreation", "payments-pipeline-fix", "production-planning"
            ],
            groups: groups,
            tasks: tasks
        )
    }()
}

// MARK: - TBench Workbench Sync & Zeron Popover Handlers on PureGpuDesktopEngine

extension PureGpuDesktopEngine {
    func ensureTBenchCatalogPopulated() {
        if tbenchWorkbench.catalog.tasks.isEmpty {
            tbenchWorkbench.catalog = .curatedOfflineFallback
        }
    }

    func openTBenchWorkbenchPicker(query: String = "") {
        ensureTBenchCatalogPopulated()
        tbenchWorkbench.open(query: query)
        refreshTBenchWorkbenchCatalogAsync(refresh: false)
    }

    func handleComposerTextChangedForTBench() {
        guard activeScreen == .minimalChat else { return }
        if isPluginEnabled(DesktopPluginId.tbench),
           let trigger = TBenchWorkbenchPickerState.detectComposerTrigger(composerText)
        {
            let wasOpen = tbenchWorkbench.isOpen
            ensureTBenchCatalogPopulated()
            tbenchWorkbench.isOpen = true
            tbenchWorkbench.searchQuery = trigger.query
            if !trigger.query.isEmpty && tbenchWorkbench.activeTab == .starter6 {
                tbenchWorkbench.activeTab = .all
            }
            tbenchWorkbench.selectedIndex = 0
            if !wasOpen {
                refreshTBenchWorkbenchCatalogAsync(refresh: false)
            }
        } else if tbenchWorkbench.isOpen {
            if !isPluginEnabled(DesktopPluginId.tbench) || !composerText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                tbenchWorkbench.close()
            }
        }
        updateSlashMenuForComposerText()
    }

    func refreshTBenchWorkbenchCatalogAsync(refresh: Bool = false) {
        guard !tbenchWorkbench.isLoading else { return }
        tbenchWorkbench.isLoading = true
        Task { @MainActor [weak self] in
            guard let self else { return }
            defer { self.tbenchWorkbench.isLoading = false }
            do {
                let snap = try await self.daemonClient.fetchTBenchWorkbenchCatalog(refresh: refresh)
                self.tbenchWorkbench.catalog = snap
                self.tbenchWorkbench.lastError = nil
            } catch {
                self.ensureTBenchCatalogPopulated()
                self.tbenchWorkbench.lastError = error.localizedDescription
            }
        }
    }

    func refreshActiveTBenchSessionTelemetryAsync() {
        guard let sid = activeSessionId, !sid.isEmpty else { return }
        Task { @MainActor [weak self] in
            guard let self else { return }
            if let tel = try? await self.daemonClient.fetchTBenchSessionTelemetry(sessionId: sid) {
                if tel.containerState != "idle" || tel.activeTaskSlug != nil {
                    self.tbenchWorkbench.sessionTelemetry = tel
                }
            }
        }
    }

    func triggerTBenchWorkbenchPrewarmFromUi() {
        let preset: String
        switch tbenchWorkbench.activeTab {
        case .fastSmoke: preset = "smoke4"
        case .all: preset = "all15"
        default: preset = "starter6"
        }
        Task { @MainActor [weak self] in
            guard let self else { return }
            if let job = try? await self.daemonClient.prewarmTBenchWorkbench(preset: preset, includeVerifier: true, wait: false) {
                self.tbenchWorkbench.prewarmJob = job
                self.refreshTBenchWorkbenchCatalogAsync(refresh: true)
            }
        }
    }

    private func buildComposerAddMenuItems() -> [(id: String, icon: ZeronIconId, label: String)] {
        var items: [(id: String, icon: ZeronIconId, label: String)] = []
        if isPluginEnabled(DesktopPluginId.tbench) {
            items.append(("tbench", .terminal, "Terminal-Bench tasks (/tbench)"))
        }
        if isPluginEnabled(DesktopPluginId.fenixSandbox) {
            items.append(("fenix", .gitBranch, "Fenix repo status"))
        }
        items.append(("plugins", .sparkle, "Manage plugins (/plugins)"))
        items.append(("new", .plus, "New chat session"))
        return items
    }

    func handleZeronPopoverAction(index: Int) {
        if minimalChat.zeronAddMenuOpen {
            minimalChat.zeronAddMenuOpen = false
            let items = buildComposerAddMenuItems()
            guard index >= 0 && index < items.count else { return }
            switch items[index].id {
            case "tbench":
                openTBenchWorkbenchPicker(query: "")
            case "fenix":
                _ = tryHandleFenixSandboxCommand("fenix")
            case "plugins":
                openPluginsControlCenter()
            case "new":
                startNewLiveMinimalChatSession()
            default:
                break
            }
        } else if minimalChat.zeronModelMenuOpen {
            minimalChat.zeronModelMenuOpen = false
            let sid = activeSessionId
            switch index {
            case 0:
                userPinnedLocalMetal = true
                activeSessionModel = ZeratulDaemonClient.zeratulModelId
                activeSessionProvider = "psionic-local"
                zeratulActivity = "Switching to Local Metal PQ4A (:8093)…"
                Task { @MainActor [weak self] in
                    guard let self else { return }
                    let ensured = await self.daemonClient.ensureStackReady(
                        action: self.stackStatus.qwen4WarmOn8093 ? "check" : "takeover",
                        allowDaemonRestart: false
                    )
                    self.stackStatus = await self.daemonClient.probeStackStatus()
                    if ensured.s2Mode == "local" {
                        let localBase = ensured.s2BaseUrl ?? "http://127.0.0.1:8093/v1"
                        self.lockConflictPrompt = nil
                        if let sid, !sid.isEmpty {
                            if let applied = await self.daemonClient.updateSessionModel(
                                sessionId: sid,
                                model: ZeratulDaemonClient.zeratulModelId,
                                provider: "psionic-local",
                                baseUrl: localBase
                            ) {
                                self.activeSessionModel = applied.model
                                self.activeSessionProvider = applied.provider
                            }
                        }
                        self.zeratulActivity = "Local Metal PQ4A (:8093)"
                    } else if ensured.contested {
                        self.lockConflictPrompt = ZeratulLockConflictPrompt(
                            holderPid: ensured.holderPid,
                            holderCmd: ensured.holderCmd.isEmpty ? "psionic-qwen4-serve" : ensured.holderCmd,
                            reason: ensured.reason ?? "Local Metal PQ4A is busy with another process"
                        )
                    }
                }
            case 1:
                userPinnedLocalMetal = false
                activeSessionModel = "openagents/pq4a"
                activeSessionProvider = "openagents"
                if let sid, !sid.isEmpty {
                    Task { @MainActor [weak self] in
                        if let applied = await self?.daemonClient.updateSessionModel(
                            sessionId: sid,
                            model: "openagents/pq4a",
                            provider: "openagents"
                        ) {
                            self?.activeSessionModel = applied.model
                            self?.activeSessionProvider = applied.provider
                        }
                    }
                }
            default:
                break
            }
        }
    }

    /// Returns the top Y coordinate of any open floating popover above the composer via Coax C11 `composer_chrome.coax`
    /// so Pass-3 transcript glyphs clip cleanly above it (zero bleed-through in our 3-pass Metal pipeline).
    func computeZeronActivePopoverTopY(vh: Float, colW: Float) -> Float? {
        let kind: UInt32
        var taskCount: UInt32 = 0
        if tbenchWorkbench.isOpen {
            ensureTBenchCatalogPopulated()
            kind = CUI3D_DESKTOP_POPOVER_TBENCH
            taskCount = UInt32(max(tbenchWorkbench.filteredTasks.count, 1))
        } else if slashMenu.isOpen && !slashMenu.filteredCommands.isEmpty {
            let footerH: Float = 26.0
            let bottomMargin: Float = 12.0
            let pillY = vh - bottomMargin - footerH - 8.0 - minimalChat.zeronComposerH
            let popH = computeSlashPopoverHeight(vh: vh)
            return max(Self.windowDragBarHeightPt + 8.0, pillY - 8.0 - popH)
        } else if minimalChat.zeronAddMenuOpen {
            kind = CUI3D_DESKTOP_POPOVER_ADD
        } else if minimalChat.zeronModelMenuOpen {
            kind = CUI3D_DESKTOP_POPOVER_MODEL
        } else if minimalChat.zeronContextHoverOpen {
            kind = CUI3D_DESKTOP_POPOVER_CONTEXT
        } else if minimalChat.zeronRepoMenuOpen {
            kind = CUI3D_DESKTOP_POPOVER_REPO
        } else {
            return nil
        }
        let topY = cui3d_desktop_bridge_compute_active_popover_top_y(
            vh,
            Self.windowDragBarHeightPt,
            minimalChat.zeronComposerH,
            kind,
            taskCount,
            fenixSandbox.hasDirtyOverlay ? 1 : 0
        )
        return topY >= 0.0 ? topY : nil
    }

    // MARK: - Zeron ZGX Unified Floating Composer, Footer, Popovers & Chat-Centric TBench Picker

    func renderZeronComposerAndOverlays(
        vw: Float,
        vh: Float,
        dpr: Float,
        colX: Float,
        colW: Float,
        streamBottom: Float,
        fadeA: Float,
        fullClip: SIMD4<Float>,
        pushSlab: (Float, Float, Float, Float, SIMD4<Float>, SIMD4<Float>, SIMD4<Float>, Float, Float, Float, Float, Float, Float, Float, Float) -> Void,
        pushText: (String, Float, Float, Cui3dGlyphAtlas.Style, SIMD4<Float>, SIMD4<Float>, Float) -> Void,
        registerHit: (HitTarget, Float, Float, Float, Float, NSAccessibility.Role, String) -> Void
    ) {
        let reveal = minimalChat.revealAnim
        let riseOffset: Float = (1.0 - reveal) * 24.0

        // Soft bottom fade scrim above composer (Kind 12 extra.w = 2.0 bottom-to-top fade)
        let scrimH: Float = 26
        pushSlab(
            colX - 16, streamBottom - scrimH, colW + 32, scrimH,
            fullClip,
            ZeronDark.withAlpha(ZeronDark.window, 0.92 * fadeA),
            ZeronDark.border,
            0, 0, 0, 12, 0, 0, 0, 2.0
        )

        // Docked approval inside composer header if any live approval is pending
        let dockedApproval: (index: Int, approval: ZeratulLiveApproval)? =
            (minimalChat.mode == .live && !liveApprovals.isEmpty) ? (0, liveApprovals[0]) : nil

        // Zeron composer_layout.luau exact dimensions via Coax C11 `composer_chrome.coax` (`49pt` compact <-> `86 + approvalHeadH`)
        let footerH: Float = 26
        let bottomMargin: Float = 12
        let hasText = !composerText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        let approvalHeadH: Float = dockedApproval != nil ? 68 : 0
        let draftW = composerText.isEmpty ? 0 : atlas.measureWidth(composerText, style: .sansBody)
        let compStep = cui3d_desktop_bridge_composer_height_step(
            minimalChat.zeronComposerH,
            colW,
            draftW,
            composerText.contains("\n") ? 1 : 0,
            dockedApproval != nil ? 1 : 0,
            reducedMotion ? 1 : 0
        )
        let wantsExpanded = (compStep.wants_expanded != 0)
        minimalChat.zeronComposerH = compStep.composer_h_pt

        let pillH = minimalChat.zeronComposerH
        let footerY = vh - bottomMargin - footerH + riseOffset
        let pillY = footerY - 8 - pillH

        // Floating Jump-to-Latest circular button (`↓`) when scrolled up
        if !minimalChat.isFollowingTail && minimalChat.maxScrollY > 40 && !tbenchWorkbench.isOpen && !slashMenu.isOpen {
            let jSz: Float = 32
            let jX = colX + (colW - jSz) * 0.5
            let jY = pillY - jSz - 10
            let jHov: Float = currentHoveredHit == .zeronJumpLatest ? 0.45 : 0.0
            pushSlab(jX, jY, jSz, jSz, fullClip, ZeronDark.withAlpha(ZeronDark.menuSolid, fadeA), ZeronDark.withAlpha(ZeronDark.borderStrong, fadeA), jSz * 0.5, 14, jHov, 12, 0, 0, 0.85, 0)
            pushSlab(jX + 8, jY + 8, 16, 16, fullClip, .zero, ZeronDark.withAlpha(ZeronDark.textPrimary, fadeA), 0, 0, 0, 15, ZeronIconId.arrowDown.rawValue, 0, 0, 0)
            registerHit(.zeronJumpLatest, jX, jY, jSz, jSz, .button, "Jump to latest")
        }

        // Outer Psionic Chamfered Switchglass Composer Deck (Kind 12 Mode 2: 45° chamfer, ice-cyan specular rim, corner reticles on focus)
        let borderStrength: Float = isComposerFocused ? 1.0 : 0.72
        let edgeColor = isComposerFocused ? ZeronDark.withAlpha(ZeronDark.borderStrong, fadeA) : ZeronDark.withAlpha(ZeronDark.composerEdge, fadeA)
        let deckChamfer: Float = (pillH <= 54) ? 12.0 : 11.0
        pushSlab(
            colX, pillY, colW, pillH,
            fullClip,
            ZeronDark.withAlpha(ZeronDark.composerBg, fadeA),
            edgeColor,
            deckChamfer, 22, isComposerFocused ? 0.12 : 0.0, 12, 2.0, 0, borderStrength, 0
        )

        // Docked live approval header inside expanded composer
        if let da = dockedApproval {
            let hdrY = pillY + 10
            pushText("APPROVAL · \(da.approval.toolName)", colX + 16, hdrY + 13, .sansSmall, ZeronDark.withAlpha(ZeronDark.warning, fadeA), fullClip, 0)
            let sumClip = SIMD4<Float>(colX + 16, hdrY + 16, colX + colW - 150, hdrY + 42)
            pushText(da.approval.summary, colX + 16, hdrY + 32, .monoStat, ZeronDark.withAlpha(ZeronDark.textSecondary, fadeA), sumClip, 0)

            let denyW: Float = 56
            let allowW: Float = 62
            let allowX = colX + colW - 14 - allowW
            let denyX = allowX - 8 - denyW
            let btnY = hdrY + 10
            pushSlab(denyX, btnY, denyW, 26, fullClip, ZeronDark.withAlpha(ZeronDark.dangerWash, fadeA), ZeronDark.withAlpha(ZeronDark.danger, fadeA), 7, 0, currentHoveredHit == .liveDeny(da.index) ? 0.35 : 0, 12, 0, 0, 0.5, 0)
            pushText("Deny", denyX + (denyW - atlas.measureWidth("Deny", style: .sansSmall)) * 0.5, btnY + 17, .sansSmall, ZeronDark.withAlpha(ZeronDark.danger, fadeA), fullClip, 0)
            registerHit(.liveDeny(da.index), denyX, btnY, denyW, 26, .button, "Deny \(da.approval.toolName)")

            pushSlab(allowX, btnY, allowW, 26, fullClip, ZeronDark.withAlpha(ZeronDark.primaryBg, fadeA), .zero, 7, 0, currentHoveredHit == .liveApprove(da.index) ? 0.35 : 0, 12, 0, 0, 0, 0)
            pushText("Allow", allowX + (allowW - atlas.measureWidth("Allow", style: .sansSmall)) * 0.5, btnY + 17, .sansSmall, ZeronDark.withAlpha(ZeronDark.primaryInk, fadeA), fullClip, 0)
            registerHit(.liveApprove(da.index), allowX, btnY, allowW, 26, .button, "Allow \(da.approval.toolName)")

            pushSlab(colX + 14, pillY + approvalHeadH - 2, colW - 28, 1, fullClip, ZeronDark.withAlpha(ZeronDark.borderSubtle, fadeA), .zero, 0, 0, 0, 6, 0, 0, 0, 0)
        }

        // Control positions matching composer_layout.luau (`CONTROL=28`, `INSET_LINE=9.5`, send `32x32`)
        let ctrlSz: Float = 28
        let sendSz: Float = 32
        let inset: Float = 10.0
        let bottomRowY = pillY + pillH - inset - ctrlSz
        let leadX = colX + inset
        let sendX = colX + colW - inset - sendSz
        let sendY = pillY + pillH - (inset - 2) - sendSz
        let showVoice = isPluginEnabled(DesktopPluginId.voice)
        let micX = showVoice ? (sendX - 6 - ctrlSz) : sendX

        // Leading `+` button
        let addHov: Float = (currentHoveredHit == .zeronComposerAdd || minimalChat.zeronAddMenuOpen) ? 1.0 : 0.0
        if addHov > 0.1 {
            pushSlab(leadX, bottomRowY, ctrlSz, ctrlSz, fullClip, ZeronDark.withAlpha(ZeronDark.hoverWash, fadeA), .zero, ctrlSz * 0.5, 0, 0, 12, 0, 0, 0, 0)
        }
        pushSlab(leadX + 6, bottomRowY + 6, 16, 16, fullClip, .zero, ZeronDark.withAlpha(addHov > 0.1 ? ZeronDark.textPrimary : ZeronDark.textSecondary, fadeA), 0, 0, 0, 15, ZeronIconId.plus.rawValue, 0, 0, 0)
        registerHit(.zeronComposerAdd, leadX, bottomRowY, ctrlSz, ctrlSz, .button, "Composer menu")

        // Trailing Mic button (ONLY when `psionic/oa-voice` plugin is enabled)
        if showVoice {
            let micHov: Float = (currentHoveredHit == .zeronComposerVoice || voiceSpectrumLive) ? 1.0 : 0.0
            if micHov > 0.1 {
                let mFill = voiceSpectrumLive ? ZeronDark.accentWash : ZeronDark.hoverWash
                pushSlab(micX, bottomRowY, ctrlSz, ctrlSz, fullClip, ZeronDark.withAlpha(mFill, fadeA), .zero, ctrlSz * 0.5, 0, 0, 12, 0, 0, 0, 0)
            }
            let micInk = voiceSpectrumLive ? ZeronDark.accent : (micHov > 0.1 ? ZeronDark.textPrimary : ZeronDark.textSecondary)
            pushSlab(micX + 6, bottomRowY + 6, 16, 16, fullClip, .zero, ZeronDark.withAlpha(micInk, fadeA), 0, 0, 0, 15, ZeronIconId.microphone.rawValue, 0, 0, 0)
            registerHit(.zeronComposerVoice, micX, bottomRowY, ctrlSz, ctrlSz, .button, "Toggle voice input")
        }

        // Trailing Psionic Cyan-Glass Send / Crimson Stop Tactical Action Button (`PSIONIC_TOKENS.sendBg/sendFg`)
        let showStop = (minimalChat.mode == .live && zeratulTurnStatus == "running" && !hasText)
        let sendActive = showStop || hasText || minimalChat.sendFlashAnim > 0.1
        let sendHov: Float = currentHoveredHit == .sendButton ? 1.0 : 0.0
        let sendBg: SIMD4<Float> = showStop
            ? ZeronDark.dangerWash
            : (sendActive ? (sendHov > 0.5 ? ZeronDark.primaryHover : ZeronDark.primaryBg) : ZeronDark.surfaceBase)
        let sendEdge: SIMD4<Float> = showStop
            ? ZeronDark.danger
            : (sendActive ? ZeronDark.accentBright : ZeronDark.borderSubtle)
        let sendGlyphInk: SIMD4<Float> = showStop
            ? ZeronDark.danger
            : (sendActive ? ZeronDark.primaryInk : ZeronDark.textTertiary)
        pushSlab(sendX, sendY, sendSz, sendSz, fullClip, ZeronDark.withAlpha(sendBg, fadeA), ZeronDark.withAlpha(sendEdge, fadeA), 7, 0, minimalChat.sendFlashAnim * 0.35 + sendHov * 0.25, 12, 2.0, 0, sendActive ? 0.95 : 0.55, 0)
        let sendIcon: ZeronIconId = showStop ? .stopSquare : .arrowUp
        pushSlab(sendX + 8, sendY + 8, 16, 16, fullClip, .zero, ZeronDark.withAlpha(sendGlyphInk, fadeA), 0, 0, 0, 15, sendIcon.rawValue, 0, 0, 0)
        registerHit(.sendButton, sendX, sendY, sendSz, sendSz, .button, showStop ? "Stop" : "Send")

        // Text Field Area inside Composer Pill
        let textOriginX: Float = wantsExpanded ? (colX + 16) : (leadX + ctrlSz + 8)
        let textRightEdge: Float = wantsExpanded ? (colX + colW - 16) : (micX - 8)
        let usableTextW: Float = max(textRightEdge - textOriginX, 80)
        let bodyMetrics = atlas.verticalMetrics(for: .sansBody)
        let textBandTop: Float = wantsExpanded ? (pillY + approvalHeadH + 12) : pillY
        let textBandH: Float = wantsExpanded ? max(24, bottomRowY - textBandTop - 4) : pillH
        let composerBaselineY: Float = ((textBandTop + (textBandH + bodyMetrics.capHeight) * 0.5) * dpr).rounded() / dpr
        let caretH: Float = ((bodyMetrics.ascent + bodyMetrics.descent + 2.0) * dpr).rounded() / dpr
        let caretY: Float = ((composerBaselineY - bodyMetrics.ascent - 1.0) * dpr).rounded() / dpr

        let textClip = SIMD4<Float>(textOriginX - 2, textBandTop + 2, textRightEdge, textBandTop + textBandH - 2)
        let nsDraftLen = (composerText as NSString).length
        let selLoc = min(max(0, composerSelectionUtf16.location), nsDraftLen)
        let selLen = min(max(0, composerSelectionUtf16.length), nsDraftLen - selLoc)
        let caretUtf16 = selLoc + selLen
        let caretAdvancePt = composerText.isEmpty ? 0 : atlas.measureUtf16Prefix(composerText, utf16Count: caretUtf16, style: .sansBody)
        let selStartAdvancePt = (composerText.isEmpty || selLoc == 0) ? 0 : atlas.measureUtf16Prefix(composerText, utf16Count: selLoc, style: .sansBody)
        let totalDraftW = composerText.isEmpty ? 0 : atlas.measureWidth(composerText, style: .sansBody)
        let maxScrollOffset: Float = max(0, totalDraftW - (usableTextW - 8))
        var scrollOffset = min(max(0, lastComposerScrollOffsetPt), maxScrollOffset)
        if caretAdvancePt - scrollOffset > usableTextW - 8 {
            scrollOffset = min(maxScrollOffset, caretAdvancePt - (usableTextW - 8))
        } else if caretAdvancePt - scrollOffset < 4 {
            scrollOffset = max(0, caretAdvancePt - 4)
        }
        if composerText.isEmpty { scrollOffset = 0 }
        lastComposerTextOriginXPt = textOriginX
        lastComposerScrollOffsetPt = scrollOffset

        if composerText.isEmpty {
            let hasGhost = (minimalChat.mode == .live && !composerSuggestion.isEmpty)
            let defaultPh = isPluginEnabled(DesktopPluginId.tbench) ? "Ask Zeratul or type /tbench…" : "Ask anything…"
            let ghostText = hasGhost ? composerSuggestion : defaultPh
            let tabBadgeW: Float = hasGhost ? 44 : 0
            let ghostClip = hasGhost
                ? SIMD4<Float>(textClip.x, textClip.y, max(textClip.x + 20, textRightEdge - tabBadgeW - 10), textClip.w)
                : textClip
            pushText(ghostText, textOriginX, composerBaselineY, .sansBody, ZeronDark.withAlpha(hasGhost ? ZeronDark.textSecondary : ZeronDark.textTertiary, fadeA), ghostClip, 0)
            if hasGhost {
                let bx = textRightEdge - tabBadgeW - 2
                let by = textBandTop + (textBandH - 20) * 0.5
                pushSlab(bx, by, tabBadgeW, 20, fullClip, ZeronDark.withAlpha(ZeronDark.surfaceBase, fadeA), ZeronDark.withAlpha(ZeronDark.border, fadeA), 5, 0, 0, 12, 0, 0, 0.7, 0)
                pushText("Tab ⇥", bx + (tabBadgeW - atlas.measureWidth("Tab ⇥", style: .monoStat)) * 0.5, by + 13.5, .monoStat, ZeronDark.withAlpha(ZeronDark.textTertiary, fadeA), fullClip, 0)
            }
        } else {
            if isComposerFocused && selLen > 0 {
                let sx0 = max(textOriginX, textOriginX + selStartAdvancePt - scrollOffset)
                let sx1 = min(textRightEdge, textOriginX + caretAdvancePt - scrollOffset)
                if sx1 > sx0 + 1.0 {
                    pushSlab(sx0, caretY, sx1 - sx0, caretH, textClip, ZeronDark.withAlpha(ZeronDark.selectedWash, fadeA), .zero, 3.0, 0, 0, 6, 0, 0, 0, 0)
                }
            }
            pushText(composerText, textOriginX - scrollOffset, composerBaselineY, .sansBody, ZeronDark.withAlpha(ZeronDark.textPrimary, fadeA), textClip, 0)
        }

        if isComposerFocused && selLen == 0 {
            let caretX = min(max(((textOriginX + caretAdvancePt - scrollOffset) * dpr).rounded() / dpr, textOriginX), textRightEdge - 4)
            lastComposerCaretRectPt = CGRect(x: CGFloat(caretX), y: CGFloat(caretY), width: 1.8, height: CGFloat(caretH))
            let blinkVisible = reducedMotion || isMetalIdlePaused || lastStaticPauseEligible || (sin(Float(simClock) * 6.0) >= -0.20)
            if blinkVisible {
                pushSlab(caretX, caretY, 1.8, caretH, textClip, ZeronDark.withAlpha(ZeronDark.accentBright, fadeA), .zero, 0.8, 0, 0, 6, 0, 0, 0, 0)
            }
        }

        let inputHitW = max(40, micX - (leadX + ctrlSz + 2))
        registerHit(.composerInput, leadX + ctrlSz + 2, pillY, inputHitW, pillH, .textField, "Ask anything")
        hitComposerInputRect = CGRect(x: CGFloat(leadX + ctrlSz + 2), y: CGFloat(pillY), width: CGFloat(inputHitW), height: CGFloat(pillH))
        let editorHeight: Float = max(ceil(bodyMetrics.ascent + bodyMetrics.descent + 4.0), 20.0)
        let airlockRect = cui3d_desktop_bridge_composer_airlock_rect(
            colX,
            colW,
            pillY,
            pillH,
            approvalHeadH,
            wantsExpanded ? 1 : 0,
            isComposerFocused ? 1 : 0,
            editorHeight
        )
        hitComposerTextInnerRect = CGRect(
            x: CGFloat(airlockRect.x_pt),
            y: CGFloat(airlockRect.y_pt),
            width: CGFloat(airlockRect.w_pt),
            height: CGFloat(airlockRect.h_pt)
        )

        // ---- Plugin-Gated Composer Footer Toolbar (below pill) ----
        var leftX = colX + 4

        if pluginRegistry.bareModelMode {
            // Unbreakable Zero-Core Bare Model escape hatch (`04-zero-core-all-plugins-audit.md` §2.3)
            let bareLbl = "Bare model · Plugins"
            let bareW = atlas.measureWidth(bareLbl, style: .sansSmall) + 28
            let bareHov: Float = currentHoveredHit == .pluginsOpenButton ? 1.0 : 0.0
            pushSlab(leftX, footerY + 1, bareW, 24, fullClip, ZeronDark.withAlpha(bareHov > 0.1 ? ZeronDark.hoverWash : ZeronDark.surfaceBase, fadeA), ZeronDark.withAlpha(ZeronDark.warning, 0.48 * fadeA), 6, 0, 0, 12, 0, 0, 0.75, 0)
            pushSlab(leftX + 6, footerY + 6, 13, 13, fullClip, .zero, ZeronDark.withAlpha(ZeronDark.warning, fadeA), 0, 0, 0, 15, ZeronIconId.sparkle.rawValue, 0, 0, 0)
            pushText(bareLbl, leftX + 23, footerY + 16.5, .sansSmall, ZeronDark.withAlpha(ZeronDark.warning, fadeA), fullClip, 0)
            registerHit(.pluginsOpenButton, leftX, footerY + 1, bareW, 24, .button, "Open Plugins Control Center")
            leftX += bareW + 6
        } else if pluginRegistry.hasAnyToolPlugin {
            // 1. Permission Chip (ONLY when tool-bearing plugins are enabled; defaults to Allow all)
            let permLbl = permissionMode.uiLabel
            let permW = atlas.measureWidth(permLbl, style: .sansSmall) + 28
            let permHov: Float = currentHoveredHit == .zeronComposerPermission ? 1.0 : 0.0
            if permHov > 0.1 {
                pushSlab(leftX, footerY + 1, permW, 24, fullClip, ZeronDark.withAlpha(ZeronDark.hoverWash, fadeA), .zero, 6, 0, 0, 12, 0, 0, 0, 0)
            }
            pushSlab(leftX + 6, footerY + 6, 14, 14, fullClip, .zero, ZeronDark.withAlpha(ZeronDark.textSecondary, fadeA), 0, 0, 0, 15, ZeronIconId.shield.rawValue, 0, 0, 0)
            pushText(permLbl, leftX + 23, footerY + 16.5, .sansSmall, ZeronDark.withAlpha(permHov > 0.1 ? ZeronDark.textPrimary : ZeronDark.textSecondary, fadeA), fullClip, 0)
            registerHit(.zeronComposerPermission, leftX, footerY + 1, permW, 24, .button, "Permission mode \(permLbl)")
            leftX += permW + 6
        }

        // 2. Fenix Repo / Branch Chip (ONLY when `psionic/oa-fenix-sandbox` is enabled)
        if isPluginEnabled(DesktopPluginId.fenixSandbox) {
            let repoShort = fenixSandbox.summary.repo.split(separator: "/").last.map(String.init) ?? "openagents"
            let repoLbl = fenixSandbox.hasDirtyOverlay ? "\(repoShort) *" : repoShort
            let repoW = min(140, atlas.measureWidth(repoLbl, style: .sansSmall) + 28)
            let repoHov: Float = (currentHoveredHit == .fenixRepoBadge || minimalChat.zeronRepoMenuOpen) ? 1.0 : 0.0
            if repoHov > 0.1 {
                pushSlab(leftX, footerY + 1, repoW, 24, fullClip, ZeronDark.withAlpha(minimalChat.zeronRepoMenuOpen ? ZeronDark.selectedWash : ZeronDark.hoverWash, fadeA), .zero, 6, 0, 0, 12, 0, 0, 0, 0)
            }
            let repoInk = fenixSandbox.hasDirtyOverlay ? ZeronDark.warning : (repoHov > 0.1 ? ZeronDark.textPrimary : ZeronDark.textSecondary)
            pushSlab(leftX + 6, footerY + 6, 14, 14, fullClip, .zero, ZeronDark.withAlpha(repoInk, fadeA), 0, 0, 0, 15, ZeronIconId.gitBranch.rawValue, 0, 0, 0)
            pushText(repoLbl, leftX + 23, footerY + 16.5, .sansSmall, ZeronDark.withAlpha(repoInk, fadeA), SIMD4<Float>(leftX, footerY, leftX + repoW, footerY + 26), 0)
            registerHit(.fenixRepoBadge, leftX, footerY + 1, repoW, 24, .button, "Fenix repo \(repoShort)")
            leftX += repoW + 6
        }

        // 3. Terminal-Bench Workbench Chip (ONLY when `psionic/oa-tbench` is enabled)
        if isPluginEnabled(DesktopPluginId.tbench) {
            let warmCount = tbenchWorkbench.catalog.warmCount
            let totalCount = max(tbenchWorkbench.catalog.totalCount, 15)
            let tbChipLbl: String
            if let activeChip = tbenchWorkbench.sessionTelemetry?.compactStatusChip {
                tbChipLbl = activeChip
            } else if warmCount > 0 {
                tbChipLbl = "TBench · \(warmCount)/\(totalCount) warm"
            } else {
                tbChipLbl = "TBench"
            }
            let tbChipW = min(310, atlas.measureWidth(tbChipLbl, style: .sansSmall) + 30)
            let tbHov: Float = (currentHoveredHit == .tbenchChip || tbenchWorkbench.isOpen) ? 1.0 : 0.0
            let tbFill = tbenchWorkbench.isOpen ? ZeronDark.selectedWash : (tbHov > 0.1 ? ZeronDark.hoverWash : ZeronDark.surfaceBase)
            let tbEdge = tbenchWorkbench.isOpen ? ZeronDark.accentBright : (warmCount > 0 ? ZeronDark.withAlpha(ZeronDark.success, 0.45) : ZeronDark.border)
            pushSlab(leftX, footerY + 1, tbChipW, 24, fullClip, ZeronDark.withAlpha(tbFill, fadeA), ZeronDark.withAlpha(tbEdge, fadeA), 5, 0, tbHov * 0.2, 12, 2.0, 0, 0.85, 0)
            let tbInk = tbenchWorkbench.isOpen ? ZeronDark.textPrimary : (warmCount > 0 ? ZeronDark.success : ZeronDark.textSecondary)
            pushSlab(leftX + 6, footerY + 6, 14, 14, fullClip, .zero, ZeronDark.withAlpha(tbInk, fadeA), 0, 0, 0, 15, ZeronIconId.terminal.rawValue, 0, 0, 0)
            pushText(tbChipLbl, leftX + 23, footerY + 16.5, .sansSmall, ZeronDark.withAlpha(tbenchWorkbench.isOpen ? ZeronDark.textPrimary : ZeronDark.textSecondary, fadeA), SIMD4<Float>(leftX, footerY, leftX + tbChipW - 4, footerY + 26), 0)
            registerHit(.tbenchChip, leftX, footerY + 1, tbChipW, 24, .button, "Open Terminal-Bench Workbench")
        }

        // Right Cluster: Context Usage Ring (ONLY when thread has tokens) + Model Picker Chip (irreducible)
        let usedTok = zeratulItems.reduce(0) { $0 + $1.metrics.inputTokens + $1.metrics.outputTokens }
        let ctxFrac = min(max(Float(usedTok) / 128_000.0, usedTok > 0 ? 0.06 : 0.0), 1.0)
        let ctxInk = ctxFrac >= 0.9 ? ZeronDark.danger : (ctxFrac >= 0.75 ? ZeronDark.warning : ZeronDark.textSecondary)
        var rightEdgeX = colX + colW - 2
        if usedTok > 0 {
            let ctxRingSz: Float = 24
            let ctxX = rightEdgeX - ctxRingSz
            if currentHoveredHit == .zeronComposerContext || minimalChat.zeronContextHoverOpen {
                pushSlab(ctxX, footerY + 1, ctxRingSz, 24, fullClip, ZeronDark.withAlpha(ZeronDark.hoverWash, fadeA), .zero, 6, 0, 0, 12, 0, 0, 0, 0)
            }
            pushSlab(ctxX + 6, footerY + 7, 12, 12, fullClip, ZeronDark.withAlpha(ZeronDark.borderStrong, fadeA), ZeronDark.withAlpha(ctxInk, fadeA), 0, 0, 0, 15, ZeronIconId.contextRing.rawValue, ctxFrac, 0, 0)
            registerHit(.zeronComposerContext, ctxX, footerY + 1, ctxRingSz, 24, .button, "Context usage")
            rightEdgeX = ctxX - 4
        }

        let modelLbl = activeSessionModel.isEmpty ? "Zeratul · PQ4A" : (activeSessionModel.contains("zeratul") ? "Zeratul · PQ4A" : activeSessionModel)
        let modelW = min(176, atlas.measureWidth(modelLbl, style: .sansSmall) + 42)
        let modelX = rightEdgeX - modelW
        let modelHov: Float = (currentHoveredHit == .zeronComposerModel || minimalChat.zeronModelMenuOpen) ? 1.0 : 0.0
        if modelHov > 0.1 {
            pushSlab(modelX, footerY + 1, modelW, 24, fullClip, ZeronDark.withAlpha(ZeronDark.hoverWash, fadeA), .zero, 6, 0, 0, 12, 0, 0, 0, 0)
        }
        pushSlab(modelX + 6, footerY + 6, 13, 13, fullClip, .zero, ZeronDark.withAlpha(ZeronDark.accent, fadeA), 0, 0, 0, 15, ZeronIconId.sparkle.rawValue, 0, 0, 0)
        pushText(modelLbl, modelX + 22, footerY + 16.5, .sansSmall, ZeronDark.withAlpha(modelHov > 0.1 ? ZeronDark.textPrimary : ZeronDark.textSecondary, fadeA), SIMD4<Float>(modelX, footerY, modelX + modelW - 18, footerY + 26), 0)
        pushSlab(modelX + modelW - 15, footerY + 8, 10, 10, fullClip, .zero, ZeronDark.withAlpha(ZeronDark.textTertiary, fadeA), 0, 0, 0, 15, ZeronIconId.chevron.rawValue, Float.pi * 0.5, 0, 0)
        registerHit(.zeronComposerModel, modelX, footerY + 1, modelW, 24, .button, "Select model")

        // ---- Floating Overlays above Composer Pill ----
        if minimalChat.zeronRepoMenuOpen {
            let dirty = fenixSandbox.hasDirtyOverlay
            let rw: Float = 310
            let rh: Float = dirty ? 114 : 84
            let rx = colX + 76
            let ry = pillY - rh - 8
            minimalChat.zeronActivePopoverRect = CGRect(x: CGFloat(rx), y: CGFloat(ry), width: CGFloat(rw), height: CGFloat(rh))
            let popClip = SIMD4<Float>(rx + 8, ry + 4, rx + rw - 8, ry + rh - 4)
            pushSlab(rx, ry, rw, rh, fullClip, ZeronDark.withAlpha(ZeronDark.menuSolid, fadeA), ZeronDark.withAlpha(dirty ? ZeronDark.warning : ZeronDark.borderStrong, fadeA), 10, 22, 0, 12, 1.0, 0, 0.88, 0)

            let s = fenixSandbox.summary
            let repoShort = s.repo.split(separator: "/").last.map(String.init) ?? "openagents"
            let title = "\(repoShort) · \(s.shortSha)"
            pushSlab(rx + 12, ry + 13, 14, 14, fullClip, .zero, ZeronDark.withAlpha(dirty ? ZeronDark.warning : ZeronDark.accent, fadeA), 0, 0, 0, 15, ZeronIconId.gitBranch.rawValue, 0, 0, 0)
            pushText(title, rx + 32, ry + 24, .sansBold, ZeronDark.withAlpha(ZeronDark.textPrimary, fadeA), popClip, 0)

            let home = FileManager.default.homeDirectoryForCurrentUser.path
            let displayCwd = workspaceCwd.hasPrefix(home) ? ("~" + workspaceCwd.dropFirst(home.count)) : workspaceCwd
            pushText(displayCwd, rx + 12, ry + 44, .monoStat, ZeronDark.withAlpha(ZeronDark.textSecondary, fadeA), popClip, 0)

            let ovText = dirty
                ? "CoW overlay: \(s.modifiedCount)M · \(s.addedCount)A · \(s.deletedCount)D"
                : "Working tree clean · \(s.fileCount) files indexed"
            let ovCol = dirty ? ZeronDark.warning : ZeronDark.success
            pushText(ovText, rx + 12, ry + 64, .monoStat, ZeronDark.withAlpha(ovCol, fadeA), popClip, 0)

            if dirty {
                let btnY = ry + 78
                let diffW: Float = 86
                let resetW: Float = 96
                let diffHov = currentHoveredHit == .fenixDiffButton
                pushSlab(rx + 12, btnY, diffW, 24, fullClip, ZeronDark.withAlpha(diffHov ? ZeronDark.hoverWash : ZeronDark.surfaceBase, fadeA), ZeronDark.withAlpha(ZeronDark.border, fadeA), 6, 0, 0, 12, 0, 0, 0.8, 0)
                pushText("Show Diff", rx + 12 + (diffW - atlas.measureWidth("Show Diff", style: .sansSmall)) * 0.5, btnY + 16, .sansSmall, ZeronDark.withAlpha(ZeronDark.textPrimary, fadeA), fullClip, 0)
                registerHit(.fenixDiffButton, rx + 12, btnY, diffW, 24, .button, "Show CoW diff")

                let rstX = rx + 12 + diffW + 8
                let rstHov = currentHoveredHit == .fenixResetButton
                pushSlab(rstX, btnY, resetW, 24, fullClip, ZeronDark.withAlpha(rstHov ? ZeronDark.dangerWash : ZeronDark.surfaceBase, fadeA), ZeronDark.withAlpha(ZeronDark.danger, 0.45 * fadeA), 6, 0, 0, 12, 0, 0, 0.8, 0)
                pushText("Reset CoW", rstX + (resetW - atlas.measureWidth("Reset CoW", style: .sansSmall)) * 0.5, btnY + 16, .sansSmall, ZeronDark.withAlpha(ZeronDark.danger, fadeA), fullClip, 0)
                registerHit(.fenixResetButton, rstX, btnY, resetW, 24, .button, "Reset CoW overlay")
            }
        }

        if minimalChat.zeronContextHoverOpen {
            let cw: Float = 210
            let ch: Float = 66
            let cx = colX + colW - cw
            let cy = pillY - ch - 8
            minimalChat.zeronActivePopoverRect = CGRect(x: CGFloat(cx), y: CGFloat(cy), width: CGFloat(cw), height: CGFloat(ch))
            pushSlab(cx, cy, cw, ch, fullClip, ZeronDark.withAlpha(ZeronDark.menuSolid, fadeA), ZeronDark.withAlpha(ZeronDark.borderStrong, fadeA), 10, 20, 0, 12, 1.0, 0, 0.88, 0)
            pushText("Context window", cx + 12, cy + 20, .sansSmall, ZeronDark.withAlpha(ZeronDark.textTertiary, fadeA), fullClip, 0)
            let pctStr = "\(Int((ctxFrac * 100).rounded()))%"
            pushText(pctStr, cx + cw - 12 - atlas.measureWidth(pctStr, style: .monoStat), cy + 20, .monoStat, ZeronDark.withAlpha(ctxInk, fadeA), fullClip, 0)
            // Andor S2 Segmented Tick-Bar Meter (Kind 12 Mode 3, BG3D-08)
            let meterCol = ctxFrac >= 0.9 ? ZeronDark.danger : (ctxFrac >= 0.75 ? ZeronDark.warning : ZeronDark.accentBright)
            pushSlab(cx + 12, cy + 27, cw - 24, 11, fullClip, ZeronDark.withAlpha(ZeronDark.surfaceBase, fadeA), ZeronDark.withAlpha(meterCol, fadeA), 2, 0, 0, 12, 3.0, max(ctxFrac, 0.04), 0.7, 0)
            pushText("\(usedTok) / 128,000 tokens", cx + 12, cy + 54, .monoStat, ZeronDark.withAlpha(ZeronDark.textSecondary, fadeA), fullClip, 0)
        }

        if minimalChat.zeronAddMenuOpen {
            let items = buildComposerAddMenuItems()
            let mw: Float = 244
            let mh: Float = Float(items.count) * 32 + 12
            let mx = colX
            let my = pillY - mh - 8
            minimalChat.zeronActivePopoverRect = CGRect(x: CGFloat(mx), y: CGFloat(my), width: CGFloat(mw), height: CGFloat(mh))
            pushSlab(mx, my, mw, mh, fullClip, ZeronDark.withAlpha(ZeronDark.menuSolid, fadeA), ZeronDark.withAlpha(ZeronDark.borderStrong, fadeA), 10, 22, 0, 12, 1.0, 0, 0.88, 0)
            for (idx, entry) in items.enumerated() {
                let ry = my + 6 + Float(idx) * 32
                let hov = currentHoveredHit == .zeronPopoverAction(idx)
                if hov {
                    pushSlab(mx + 6, ry, mw - 12, 30, fullClip, ZeronDark.withAlpha(ZeronDark.selectedWash, fadeA), .zero, 7, 0, 0, 12, 0, 0, 0, 0)
                }
                pushSlab(mx + 14, ry + 7, 15, 15, fullClip, .zero, ZeronDark.withAlpha(entry.id == "plugins" || idx == 0 ? ZeronDark.accent : ZeronDark.textSecondary, fadeA), 0, 0, 0, 15, entry.icon.rawValue, 0, 0, 0)
                pushText(entry.label, mx + 36, ry + 19.5, .sansSmall, ZeronDark.withAlpha(ZeronDark.textPrimary, fadeA), fullClip, 0)
                registerHit(.zeronPopoverAction(idx), mx + 6, ry, mw - 12, 30, .button, entry.label)
            }
        }

        if minimalChat.zeronModelMenuOpen {
            let items: [(String, String, Bool)] = [
                ("Zeratul · PQ4A", "Local Metal", activeSessionProvider != "openagents"),
                ("OpenAgents · PQ4A", "Cloud TEE", activeSessionProvider == "openagents")
            ]
            let mw: Float = 232
            let mh: Float = Float(items.count) * 34 + 12
            let mx = colX + colW - mw
            let my = pillY - mh - 8
            minimalChat.zeronActivePopoverRect = CGRect(x: CGFloat(mx), y: CGFloat(my), width: CGFloat(mw), height: CGFloat(mh))
            pushSlab(mx, my, mw, mh, fullClip, ZeronDark.withAlpha(ZeronDark.menuSolid, fadeA), ZeronDark.withAlpha(ZeronDark.borderStrong, fadeA), 10, 22, 0, 12, 1.0, 0, 0.88, 0)
            for (idx, item) in items.enumerated() {
                let ry = my + 6 + Float(idx) * 34
                let hov = currentHoveredHit == .zeronPopoverAction(idx)
                if hov || item.2 {
                    pushSlab(mx + 6, ry, mw - 12, 32, fullClip, ZeronDark.withAlpha(item.2 ? ZeronDark.selectedWash : ZeronDark.hoverWash, fadeA), ZeronDark.withAlpha(item.2 ? ZeronDark.accentBright : ZeronDark.border, fadeA), 5, 0, 0, 12, 2.0, item.2 ? 1.0 : 0.0, item.2 ? 0.7 : 0.35, 0)
                }
                pushText(item.0, mx + 14, ry + 20, .sansSmall, ZeronDark.withAlpha(ZeronDark.textPrimary, fadeA), fullClip, 0)
                let rw = atlas.measureWidth(item.1, style: .monoStat)
                pushText(item.1, mx + mw - 14 - rw, ry + 20, .monoStat, ZeronDark.withAlpha(ZeronDark.textTertiary, fadeA), fullClip, 0)
                registerHit(.zeronPopoverAction(idx), mx + 6, ry, mw - 12, 32, .button, item.0)
            }
        }

        // ---- Chat-Centric Terminal-Bench Task Picker Popover ----
        if tbenchWorkbench.isOpen {
            renderTBenchWorkbenchPickerPopover(
                colX: colX,
                colW: colW,
                anchorBottomY: pillY - 10,
                maxTopY: Self.windowDragBarHeightPt + 12,
                fadeA: fadeA,
                fullClip: fullClip,
                pushSlab: pushSlab,
                pushText: pushText,
                registerHit: registerHit
            )
        } else if slashMenu.isOpen {
            renderZeronSlashCommandPreviewPopover(
                colX: colX,
                colW: colW,
                anchorBottomY: pillY - 8,
                vh: vh,
                fadeA: fadeA,
                fullClip: fullClip,
                pushSlab: pushSlab,
                pushText: pushText,
                registerHit: registerHit
            )
        }
    }

    private func renderTBenchWorkbenchPickerPopover(
        colX: Float,
        colW: Float,
        anchorBottomY: Float,
        maxTopY: Float,
        fadeA: Float,
        fullClip: SIMD4<Float>,
        pushSlab: (Float, Float, Float, Float, SIMD4<Float>, SIMD4<Float>, SIMD4<Float>, Float, Float, Float, Float, Float, Float, Float, Float) -> Void,
        pushText: (String, Float, Float, Cui3dGlyphAtlas.Style, SIMD4<Float>, SIMD4<Float>, Float) -> Void,
        registerHit: (HitTarget, Float, Float, Float, Float, NSAccessibility.Role, String) -> Void
    ) {
        ensureTBenchCatalogPopulated()
        let tasks = tbenchWorkbench.filteredTasks
        let visibleCount = min(max(tasks.count, 1), 7)
        let headerH: Float = 42
        let tabsH: Float = 32
        let rowH: Float = 46
        let footerStripH: Float = 26
        let desiredH = headerH + tabsH + Float(visibleCount) * rowH + footerStripH + 12
        let availH = max(200, anchorBottomY - maxTopY)
        let popH = min(desiredH, availH)
        let popW = colW
        let popX = colX
        let popY = anchorBottomY - popH
        minimalChat.zeronActivePopoverRect = CGRect(x: CGFloat(popX), y: CGFloat(popY), width: CGFloat(popW), height: CGFloat(popH))

        // Elevated Psionic Corner-Bracket Switchglass Workbench Card (Kind 12 Mode 1)
        pushSlab(popX, popY, popW, popH, fullClip, ZeronDark.withAlpha(ZeronDark.menuSolid, fadeA), ZeronDark.withAlpha(ZeronDark.borderStrong, fadeA), 10, 26, 0, 12, 1.0, 0, 0.92, 0)

        // Header Row: Terminal icon + Title + Runtime Warmth Summary + Prewarm + Close
        pushSlab(popX + 14, popY + 13, 16, 16, fullClip, .zero, ZeronDark.withAlpha(ZeronDark.accent, fadeA), 0, 0, 0, 15, ZeronIconId.terminal.rawValue, 0, 0, 0)
        pushText("Terminal-Bench Workbench", popX + 36, popY + 25, .sansBold, ZeronDark.withAlpha(ZeronDark.textPrimary, fadeA), fullClip, 0)

        let cat = tbenchWorkbench.catalog
        let warmSummary = cat.runtimeReady
            ? "\(cat.runtimeEndpoint ?? "Docker") · \(cat.warmCount)/\(cat.totalCount) warm"
            : (cat.runtimeError ?? "Syncing…")
        let titleEndX = popX + 36 + atlas.measureWidth("Terminal-Bench Workbench", style: .sansBold) + 12

        // Close button (`×`)
        let closeSz: Float = 24
        let closeX = popX + popW - 12 - closeSz
        let closeY = popY + 9
        if currentHoveredHit == .tbenchClosePicker {
            pushSlab(closeX, closeY, closeSz, closeSz, fullClip, ZeronDark.withAlpha(ZeronDark.hoverWash, fadeA), .zero, 6, 0, 0, 12, 0, 0, 0, 0)
        }
        pushSlab(closeX + 6, closeY + 6, 12, 12, fullClip, .zero, ZeronDark.withAlpha(ZeronDark.textSecondary, fadeA), 0, 0, 0, 15, ZeronIconId.closeX.rawValue, 0, 0, 0)
        registerHit(.tbenchClosePicker, closeX, closeY, closeSz, closeSz, .button, "Close Terminal-Bench picker")

        // Prewarm preset button
        let isWarming = tbenchWorkbench.prewarmJob?.active == true
        let pwLbl = isWarming ? "Warming…" : "Prewarm"
        let pwW = atlas.measureWidth(pwLbl, style: .sansSmall) + 20
        let pwX = closeX - pwW - 8
        let pwHov = currentHoveredHit == .tbenchPrewarmButton
        pushSlab(pwX, closeY, pwW, 24, fullClip, ZeronDark.withAlpha(pwHov ? ZeronDark.selectedWash : ZeronDark.surfaceBase, fadeA), ZeronDark.withAlpha(ZeronDark.border, fadeA), 6, 0, 0, 12, 0, 0, 0.85, 0)
        pushText(pwLbl, pwX + 10, closeY + 15.5, .sansSmall, ZeronDark.withAlpha(isWarming ? ZeronDark.warning : ZeronDark.textPrimary, fadeA), fullClip, 0)
        registerHit(.tbenchPrewarmButton, pwX, closeY, pwW, 24, .button, "Prewarm Terminal-Bench images")

        let summaryClip = SIMD4<Float>(titleEndX, popY + 4, pwX - 8, popY + headerH)
        if summaryClip.z > summaryClip.x + 20 {
            pushText(warmSummary, titleEndX, popY + 25, .monoStat, ZeronDark.withAlpha(cat.runtimeReady ? ZeronDark.success : ZeronDark.textTertiary, fadeA), summaryClip, 0)
        }

        // Group Filter Tabs
        let tabY = popY + headerH
        var tabX = popX + 12
        for (ti, tab) in TBenchWorkbenchFilterTab.allCases.enumerated() {
            let lbl = tab.label
            let tw = atlas.measureWidth(lbl, style: .sansSmall) + 16
            if tabX + tw > popX + popW - 12 { break }
            let isSel = (tbenchWorkbench.activeTab == tab)
            let isHov = (currentHoveredHit == .tbenchTab(ti))
            if isSel || isHov {
                pushSlab(tabX, tabY + 2, tw, 24, fullClip, ZeronDark.withAlpha(isSel ? ZeronDark.selectedWash : ZeronDark.hoverWash, fadeA), .zero, 6, 0, 0, 12, 0, 0, 0, 0)
            }
            pushText(lbl, tabX + 8, tabY + 17.5, .sansSmall, ZeronDark.withAlpha(isSel ? ZeronDark.textPrimary : ZeronDark.textSecondary, fadeA), fullClip, 0)
            registerHit(.tbenchTab(ti), tabX, tabY + 2, tw, 24, .button, "Filter \(lbl)")
            tabX += tw + 4
        }
        pushSlab(popX + 12, tabY + tabsH - 1, popW - 24, 1, fullClip, ZeronDark.withAlpha(ZeronDark.borderSubtle, fadeA), .zero, 0, 0, 0, 6, 0, 0, 0, 0)

        // Task Rows
        let listTopY = tabY + tabsH + 4
        let listBottomY = popY + popH - footerStripH - 4
        let listClip = SIMD4<Float>(popX + 8, listTopY, popX + popW - 8, listBottomY)

        if tasks.isEmpty {
            pushText("No matching open tasks (Ch. 247 confirm/vault tasks are sealed).", popX + 16, listTopY + 24, .sansSmall, ZeronDark.withAlpha(ZeronDark.textTertiary, fadeA), listClip, 0)
        } else {
            for (ri, task) in tasks.enumerated() {
                let ry = listTopY + Float(ri) * rowH
                if ry + rowH > listBottomY + 2 { break }
                let isSel = (ri == tbenchWorkbench.selectedIndex)
                let isHov = (currentHoveredHit == .tbenchTaskRow(ri))
                if isSel || isHov {
                    pushSlab(popX + 10, ry + 1, popW - 20, rowH - 3, listClip, ZeronDark.withAlpha(isHov ? ZeronDark.selectedWash : ZeronDark.hoverWash, fadeA), ZeronDark.withAlpha(isSel ? ZeronDark.accentBright : ZeronDark.border, fadeA), 5, 0, 0, 12, 2.0, isSel ? 1.0 : 0.0, isSel ? 0.65 : 0.35, 0)
                }

                // Right-aligned Warmth Pill
                let badgeTxt = task.warmBadgeText
                let badgeW = atlas.measureWidth(badgeTxt, style: .monoStat) + 16
                let badgeX = popX + popW - 18 - badgeW
                let badgeY = ry + 11
                let badgeFill: SIMD4<Float>
                let badgeInk: SIMD4<Float>
                switch task.warmStatus {
                case .warm:
                    badgeFill = ZeronDark.successWash; badgeInk = ZeronDark.success
                case .warming:
                    badgeFill = ZeronDark.warningWash; badgeInk = ZeronDark.warning
                case .error:
                    badgeFill = ZeronDark.dangerWash; badgeInk = ZeronDark.danger
                case .cold:
                    badgeFill = ZeronDark.surfaceBase; badgeInk = ZeronDark.textTertiary
                }
                pushSlab(badgeX, badgeY, badgeW, 21, listClip, ZeronDark.withAlpha(badgeFill, fadeA), ZeronDark.withAlpha(badgeInk, 0.32 * fadeA), 6, 0, 0, 12, 0, 0, 0.7, 0)
                pushText(badgeTxt, badgeX + 8, badgeY + 14, .monoStat, ZeronDark.withAlpha(badgeInk, fadeA), listClip, 0)

                // Slug + Domain/Suite + Headline
                let rowTextClip = SIMD4<Float>(popX + 18, ry, badgeX - 10, ry + rowH)
                pushText(task.slug, popX + 18, ry + 18, .sansBold, ZeronDark.withAlpha(ZeronDark.textPrimary, fadeA), rowTextClip, 0)
                let slugEndX = popX + 18 + atlas.measureWidth(task.slug, style: .sansBold) + 8
                let metaStr = "\(task.suite.upperCaseLabel) · \(task.domain) · \(task.estimatedMinutes)"
                pushText(metaStr, slugEndX, ry + 18, .monoStat, ZeronDark.withAlpha(ZeronDark.textTertiary, fadeA), rowTextClip, 0)
                pushText(task.headline, popX + 18, ry + 35, .sansSmall, ZeronDark.withAlpha(ZeronDark.textSecondary, fadeA), rowTextClip, 0)

                registerHit(.tbenchTaskRow(ri), popX + 10, ry + 1, popW - 20, rowH - 3, .button, "Start Terminal-Bench task \(task.slug)")
            }
        }

        // Footer Hint Strip
        let fy = popY + popH - footerStripH
        pushSlab(popX + 12, fy, popW - 24, 1, fullClip, ZeronDark.withAlpha(ZeronDark.borderSubtle, fadeA), .zero, 0, 0, 0, 6, 0, 0, 0, 0)
        pushText("Click any task or press Enter to launch in chat · Ch. 247 open splits only", popX + 14, fy + 17, .monoStat, ZeronDark.withAlpha(ZeronDark.textTertiary, fadeA), fullClip, 0)
    }
}

private extension String {
    var upperCaseLabel: String { uppercased() }
}
