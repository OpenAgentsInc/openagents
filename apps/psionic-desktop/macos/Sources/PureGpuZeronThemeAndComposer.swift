import AppKit
import Foundation

// MARK: - Psionic × UNN Sci-Fi HUD Tokens over Zeron ZGX Ergonomic Base
// Grounded in `packages/ui/src/Theme.ts` (`PSIONIC_TOKENS`) + `~/work/re/huds/` (UNN / Halo Wars 2 / Oblivion / Star Citizen / Andor S2)

enum ZeronDark {
    static let window       = SIMD4<Float>(0.012, 0.022, 0.042, 1.0)   // Deep obsidian-navy void #03060B
    static let composerBg   = SIMD4<Float>(0.027, 0.055, 0.102, 0.93)  // UNN electrochromic switchglass #070E1A
    static let composerEdge = SIMD4<Float>(0.420, 0.765, 0.847, 0.36)  // PSIONIC_TOKENS.tint #6BC3D8
    static let menuSolid    = SIMD4<Float>(0.031, 0.059, 0.110, 0.96)  // Elevated switchglass overlay #080F1C
    static let overlay      = SIMD4<Float>(0.027, 0.052, 0.098, 0.94)  // Tactical glass panel
    static let cardBg       = SIMD4<Float>(0.025, 0.049, 0.092, 0.90)  // Recessed HUD card #060D17
    static let wellSunken   = SIMD4<Float>(0.014, 0.028, 0.054, 0.95)  // Deep telemetry well #04070E
    static let bubbleBg     = SIMD4<Float>(0.051, 0.114, 0.196, 0.76)  // UNN blue-glass user prompt slate
    static let surfaceBase  = SIMD4<Float>(0.220, 0.741, 0.973, 0.060) // Subtle cyan glass wash
    static let hoverWash    = SIMD4<Float>(0.220, 0.741, 0.973, 0.125) // Cyan Z-elevation hover tint
    static let selectedWash = SIMD4<Float>(0.220, 0.741, 0.973, 0.210) // Active cyan selection fill

    static let border       = SIMD4<Float>(0.420, 0.765, 0.847, 0.28)  // PSIONIC_TOKENS.border
    static let borderSubtle = SIMD4<Float>(0.420, 0.765, 0.847, 0.14)  // Fine HUD structural hairline
    static let borderStrong = SIMD4<Float>(0.498, 0.847, 1.000, 0.78)  // Electric ice-cyan active rim #7FD8FF
    static let treeLine     = SIMD4<Float>(0.420, 0.765, 0.847, 0.34)  // UNN circuit-node activity branch

    static let textPrimary   = SIMD4<Float>(0.945, 0.965, 0.985, 1.0)  // Crisp cool glacier-white #F1F6FB
    static let textSecondary = SIMD4<Float>(0.686, 0.816, 0.910, 0.80) // UNN ice-slate secondary
    static let textTertiary  = SIMD4<Float>(0.478, 0.651, 0.780, 0.62) // Technical telemetry cyan-grey
    static let textDisabled  = SIMD4<Float>(0.360, 0.502, 0.620, 0.42) // Dim coordinate readout

    static let primaryBg    = SIMD4<Float>(0.055, 0.145, 0.208, 0.98)  // PSIONIC_TOKENS.sendBg #0E2535
    static let primaryHover = SIMD4<Float>(0.086, 0.220, 0.314, 1.00)  // Illuminated cyan-glass button
    static let primaryInk   = SIMD4<Float>(0.624, 0.859, 0.929, 1.00)  // PSIONIC_TOKENS.sendFg #9FDBED

    static let accent       = SIMD4<Float>(0.420, 0.765, 0.847, 1.0)   // PSIONIC_TOKENS.tint #6BC3D8
    static let accentBright = SIMD4<Float>(0.498, 0.847, 1.000, 1.0)   // Electric ice-cyan #7FD8FF
    static let accentWash   = SIMD4<Float>(0.420, 0.765, 0.847, 0.18)
    static let violet       = SIMD4<Float>(0.769, 0.655, 0.906, 1.0)   // PSIONIC_TOKENS.synKeyword #C4A7E7
    static let success      = SIMD4<Float>(0.290, 0.871, 0.502, 1.0)   // PSIONIC_TOKENS.semOk #4ADE80
    static let successWash  = SIMD4<Float>(0.290, 0.871, 0.502, 0.15)
    static let warning      = SIMD4<Float>(0.898, 0.663, 0.298, 1.0)   // PSIONIC_TOKENS.accentWarm #E5A94C (Halo Wars 2 amber)
    static let warningWash  = SIMD4<Float>(0.898, 0.663, 0.298, 0.16)
    static let danger       = SIMD4<Float>(0.941, 0.392, 0.345, 1.0)   // PSIONIC_TOKENS.semAlert #F06458 (Andor S2 alert red)
    static let dangerWash   = SIMD4<Float>(0.941, 0.392, 0.345, 0.17)
    static let info         = SIMD4<Float>(0.447, 0.812, 0.894, 1.0)   // PSIONIC_TOKENS.synType #72CFE4

    // Canonical PSIONIC_TOKENS syntax palette (`packages/ui/src/Theme.ts`)
    static func syntax(_ c: MinimalCodeColor, alpha: Float) -> SIMD4<Float> {
        switch c {
        case .keyword:      return SIMD4<Float>(0.769, 0.655, 0.906, alpha) // synKeyword  #c4a7e7
        case .functionName: return SIMD4<Float>(0.659, 0.835, 0.898, alpha) // synFn       #a8d5e5
        case .typeName:     return SIMD4<Float>(0.447, 0.812, 0.894, alpha) // synType     #72cfe4
        case .stringLit:    return SIMD4<Float>(0.525, 0.831, 0.643, alpha) // synString   #86d4a4
        case .numberLit:    return SIMD4<Float>(0.910, 0.690, 0.329, alpha) // synNumber   #e8b054
        case .comment:      return SIMD4<Float>(0.478, 0.608, 0.710, 0.68 * alpha)
        case .punct:        return SIMD4<Float>(0.560, 0.720, 0.830, 0.62 * alpha)
        case .plain:        return SIMD4<Float>(0.918, 0.945, 0.972, 0.92 * alpha)
        }
    }

    static func withAlpha(_ c: SIMD4<Float>, _ a: Float) -> SIMD4<Float> {
        SIMD4<Float>(c.x, c.y, c.z, c.w * a)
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
        if let trigger = TBenchWorkbenchPickerState.detectComposerTrigger(composerText) {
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
            // Keep open only if opened via chip (empty composerText); close when user types unrelated text
            if !composerText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                tbenchWorkbench.close()
            }
        }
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

    func handleZeronPopoverAction(index: Int) {
        if minimalChat.zeronAddMenuOpen {
            minimalChat.zeronAddMenuOpen = false
            switch index {
            case 0:
                openTBenchWorkbenchPicker(query: "")
            case 1:
                _ = tryHandleFenixSandboxCommand("fenix")
            case 2:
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

    /// Returns the top Y coordinate of any open floating popover above the composer so
    /// Pass-3 transcript glyphs clip cleanly above it (zero bleed-through in our 3-pass Metal pipeline).
    func computeZeronActivePopoverTopY(vh: Float, colW: Float) -> Float? {
        let footerH: Float = 26
        let bottomMargin: Float = 12
        let pillH = max(49, minimalChat.zeronComposerH)
        let footerY = vh - bottomMargin - footerH
        let pillY = footerY - 8 - pillH
        let maxTopY = Self.windowDragBarHeightPt + 12

        if tbenchWorkbench.isOpen {
            ensureTBenchCatalogPopulated()
            let visibleCount = min(max(tbenchWorkbench.filteredTasks.count, 1), 7)
            let desiredH: Float = 42 + 32 + Float(visibleCount) * 46 + 26 + 12
            let anchorBottomY = pillY - 10
            let availH = max(200, anchorBottomY - maxTopY)
            let popH = min(desiredH, availH)
            return anchorBottomY - popH
        }
        if minimalChat.zeronAddMenuOpen {
            return pillY - (3 * 32 + 12) - 8
        }
        if minimalChat.zeronModelMenuOpen {
            return pillY - (2 * 34 + 12) - 8
        }
        if minimalChat.zeronContextHoverOpen {
            return pillY - 66 - 8
        }
        if minimalChat.zeronRepoMenuOpen {
            let repoPopH: Float = fenixSandbox.hasDirtyOverlay ? 114 : 84
            return pillY - repoPopH - 8
        }
        return nil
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

        // Zeron composer_layout.luau exact dimensions: ONE_LINE=47 + 2px border = 49pt compact
        let footerH: Float = 26
        let bottomMargin: Float = 12
        let hasText = !composerText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        let approvalHeadH: Float = dockedApproval != nil ? 68 : 0
        let draftW = composerText.isEmpty ? 0 : atlas.measureWidth(composerText, style: .sansBody)
        let compactRoom = colW - 2 - 47 - 80
        let wantsExpanded = (dockedApproval != nil) || composerText.contains("\n") || (draftW > compactRoom)
        let targetH: Float = wantsExpanded ? (86 + approvalHeadH) : 49
        if minimalChat.zeronComposerH <= 1 {
            minimalChat.zeronComposerH = targetH
        } else {
            minimalChat.zeronComposerH += (targetH - minimalChat.zeronComposerH) * (reducedMotion ? 1.0 : 0.32)
            if abs(targetH - minimalChat.zeronComposerH) < 0.5 { minimalChat.zeronComposerH = targetH }
        }

        let pillH = minimalChat.zeronComposerH
        let footerY = vh - bottomMargin - footerH + riseOffset
        let pillY = footerY - 8 - pillH

        // Floating Jump-to-Latest circular button (`↓`) when scrolled up
        if !minimalChat.isFollowingTail && minimalChat.maxScrollY > 40 && !tbenchWorkbench.isOpen {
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
        let micX = sendX - 6 - ctrlSz

        // Leading `+` button
        let addHov: Float = (currentHoveredHit == .zeronComposerAdd || minimalChat.zeronAddMenuOpen) ? 1.0 : 0.0
        if addHov > 0.1 {
            pushSlab(leadX, bottomRowY, ctrlSz, ctrlSz, fullClip, ZeronDark.withAlpha(ZeronDark.hoverWash, fadeA), .zero, ctrlSz * 0.5, 0, 0, 12, 0, 0, 0, 0)
        }
        pushSlab(leadX + 6, bottomRowY + 6, 16, 16, fullClip, .zero, ZeronDark.withAlpha(addHov > 0.1 ? ZeronDark.textPrimary : ZeronDark.textSecondary, fadeA), 0, 0, 0, 15, ZeronIconId.plus.rawValue, 0, 0, 0)
        registerHit(.zeronComposerAdd, leadX, bottomRowY, ctrlSz, ctrlSz, .button, "Composer menu")

        // Trailing Mic button
        let micHov: Float = (currentHoveredHit == .zeronComposerVoice || voiceSpectrumLive) ? 1.0 : 0.0
        if micHov > 0.1 {
            let mFill = voiceSpectrumLive ? ZeronDark.accentWash : ZeronDark.hoverWash
            pushSlab(micX, bottomRowY, ctrlSz, ctrlSz, fullClip, ZeronDark.withAlpha(mFill, fadeA), .zero, ctrlSz * 0.5, 0, 0, 12, 0, 0, 0, 0)
        }
        let micInk = voiceSpectrumLive ? ZeronDark.accent : (micHov > 0.1 ? ZeronDark.textPrimary : ZeronDark.textSecondary)
        pushSlab(micX + 6, bottomRowY + 6, 16, 16, fullClip, .zero, ZeronDark.withAlpha(micInk, fadeA), 0, 0, 0, 15, ZeronIconId.microphone.rawValue, 0, 0, 0)
        registerHit(.zeronComposerVoice, micX, bottomRowY, ctrlSz, ctrlSz, .button, "Toggle voice input")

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
        let totalDraftW = composerText.isEmpty ? 0 : atlas.measureWidth(composerText, style: .sansBody)
        let scrollOffset: Float = max(0, totalDraftW - (usableTextW - 6))

        if composerText.isEmpty {
            let hasGhost = (minimalChat.mode == .live && !composerSuggestion.isEmpty)
            let ghostText = hasGhost ? composerSuggestion : "Ask Zeratul or type /tbench…"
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
            pushText(composerText, textOriginX - scrollOffset, composerBaselineY, .sansBody, ZeronDark.withAlpha(ZeronDark.textPrimary, fadeA), textClip, 0)
        }

        if isComposerFocused && selLen == 0 {
            let caretX = min(max(((textOriginX + caretAdvancePt - scrollOffset) * dpr).rounded() / dpr, textOriginX), textRightEdge - 4)
            lastComposerCaretRectPt = CGRect(x: CGFloat(caretX), y: CGFloat(caretY), width: 1.8, height: CGFloat(caretH))
            let blinkVisible = reducedMotion || (sin(Float(simClock) * 6.0) >= -0.20)
            if blinkVisible {
                pushSlab(caretX, caretY, 1.8, caretH, textClip, ZeronDark.withAlpha(ZeronDark.accentBright, fadeA), .zero, 0.8, 0, 0, 6, 0, 0, 0, 0)
            }
        }

        let inputHitW = max(40, micX - (leadX + ctrlSz + 2))
        registerHit(.composerInput, leadX + ctrlSz + 2, pillY, inputHitW, pillH, .textField, "Ask Zeratul or type /tbench")
        hitComposerInputRect = CGRect(x: CGFloat(leadX + ctrlSz + 2), y: CGFloat(pillY), width: CGFloat(inputHitW), height: CGFloat(pillH))
        let editorHeight: Float = max(ceil(bodyMetrics.ascent + bodyMetrics.descent + 4.0), 20.0)
        hitComposerTextInnerRect = CGRect(
            x: CGFloat(textOriginX),
            y: CGFloat(textBandTop + (textBandH - editorHeight) * 0.5),
            width: CGFloat(usableTextW),
            height: CGFloat(editorHeight)
        )

        // ---- Zeron Composer Footer Toolbar (below pill) ----
        var leftX = colX + 4

        // 1. Permission Chip (Shield icon + Allow all / mode)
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

        // 2. Fenix Repo / Branch Chip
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

        // 3. Terminal-Bench Workbench Chip (opens /tbench picker; shows warm count or active task!)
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

        // Right Cluster: Context Usage Ring (`12x12` Kind 15 icon 13) + Model Picker Chip
        let ctxRingSz: Float = 24
        let ctxX = colX + colW - ctxRingSz - 2
        let usedTok = zeratulItems.reduce(0) { $0 + $1.metrics.inputTokens + $1.metrics.outputTokens }
        let ctxFrac = min(max(Float(usedTok) / 128_000.0, usedTok > 0 ? 0.06 : 0.0), 1.0)
        let ctxInk = ctxFrac >= 0.9 ? ZeronDark.danger : (ctxFrac >= 0.75 ? ZeronDark.warning : ZeronDark.textSecondary)
        if currentHoveredHit == .zeronComposerContext || minimalChat.zeronContextHoverOpen {
            pushSlab(ctxX, footerY + 1, ctxRingSz, 24, fullClip, ZeronDark.withAlpha(ZeronDark.hoverWash, fadeA), .zero, 6, 0, 0, 12, 0, 0, 0, 0)
        }
        pushSlab(ctxX + 6, footerY + 7, 12, 12, fullClip, ZeronDark.withAlpha(ZeronDark.borderStrong, fadeA), ZeronDark.withAlpha(ctxInk, fadeA), 0, 0, 0, 15, ZeronIconId.contextRing.rawValue, ctxFrac, 0, 0)
        registerHit(.zeronComposerContext, ctxX, footerY + 1, ctxRingSz, 24, .button, "Context usage")

        let modelLbl = activeSessionModel.isEmpty ? "Zeratul · PQ4A" : (activeSessionModel.contains("zeratul") ? "Zeratul · PQ4A" : activeSessionModel)
        let modelW = min(176, atlas.measureWidth(modelLbl, style: .sansSmall) + 42)
        let modelX = ctxX - modelW - 4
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
            let items: [(ZeronIconId, String)] = [
                (.terminal, "Terminal-Bench tasks (/tbench)"),
                (.gitBranch, "Fenix repo status"),
                (.plus, "New chat session")
            ]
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
                pushSlab(mx + 14, ry + 7, 15, 15, fullClip, .zero, ZeronDark.withAlpha(idx == 0 ? ZeronDark.accent : ZeronDark.textSecondary, fadeA), 0, 0, 0, 15, entry.0.rawValue, 0, 0, 0)
                pushText(entry.1, mx + 36, ry + 19.5, .sansSmall, ZeronDark.withAlpha(ZeronDark.textPrimary, fadeA), fullClip, 0)
                registerHit(.zeronPopoverAction(idx), mx + 6, ry, mw - 12, 30, .button, entry.1)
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
