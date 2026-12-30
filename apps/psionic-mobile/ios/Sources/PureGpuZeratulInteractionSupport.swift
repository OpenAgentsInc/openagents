import Foundation
import MetalKit
import QuartzCore
import UIKit

// MARK: - Touch, Scroll, Keyboard, Zealot Gym & SSE Log Reducer (`PureGpuZeratulViewController`)

extension PureGpuZeratulViewController {

    @objc func handlePan(_ g: UIPanGestureRecognizer) {
        if voiceCallOpen || menuOpen || modelsSheetOpen || zealotGymSheetOpen || activeHit == .micBtn || isVoiceDictating { return }
        let vel = g.velocity(in: view)
        let tr = g.translation(in: view)
        wakeRenderLoop()
        switch g.state {
        case .began:
            isDraggingScroll = true
            scrollToBottomActive = false
            panStartScrollY = scrollY
            scrollVel = 0
        case .changed:
            let next = panStartScrollY - Float(tr.y)
            scrollY = max(-24, min(maxScrollY + 24, next))
            let atBottom = (maxScrollY - scrollY) <= 48
            if vel.y > 40 {
                isFollowingTail = cui3d_bridge_zeratul_scroll_follow_next(isFollowingTail, atBottom, CUI3D_SCROLL_EVT_USER_SCROLL_UP)
            }
        case .ended, .cancelled:
            isDraggingScroll = false
            scrollVel = -Float(vel.y) * 0.65
            let atBottom = (maxScrollY - scrollY) <= 48
            isFollowingTail = cui3d_bridge_zeratul_scroll_follow_next(isFollowingTail, atBottom, CUI3D_SCROLL_EVT_USER_DRAG_SETTLE)
        default:
            break
        }
    }

    func hitTest(_ pt: CGPoint) -> HitTarget {
        if voiceCallOpen {
            if !hitCallShareOnceRect.isEmpty && hitCallShareOnceRect.insetBy(dx: -6, dy: -6).contains(pt) { return .voiceCallConsentShareOnce }
            if !hitCallDeclineRect.isEmpty && hitCallDeclineRect.insetBy(dx: -6, dy: -6).contains(pt) { return .voiceCallConsentDecline }
            if hitCallMuteRect.insetBy(dx: -6, dy: -6).contains(pt) { return .voiceCallMuteBtn }
            if hitCallVisualRect.insetBy(dx: -6, dy: -6).contains(pt) { return .voiceCallVisualBtn }
            if hitCallEndRect.insetBy(dx: -6, dy: -6).contains(pt) { return .voiceCallEndBtn }
            return .none
        }
        if modelsSheetOpen {
            if hitModelsCloseRect.insetBy(dx: -8, dy: -8).contains(pt) { return .modelsSheetClose }
            for row in hitModelsPackActionRects where row.rect.insetBy(dx: -6, dy: -6).contains(pt) {
                return .modelsSheetPackAction(row.idx)
            }
            if hitModelsDownloadAllRect.insetBy(dx: -6, dy: -6).contains(pt) { return .modelsSheetDownloadAll }
            if !modelsCardRect.contains(pt) { return .modelsSheetBackdrop }
            return .none
        }
        if zealotGymSheetOpen {
            if hitGymCloseRect.insetBy(dx: -8, dy: -8).contains(pt) { return .gymSheetClose }
            if hitGymRunRect.insetBy(dx: -6, dy: -6).contains(pt) { return .gymSheetRunBench }
            if !gymCardRect.contains(pt) { return .gymSheetBackdrop }
            return .none
        }
        if menuOpen {
            if hitMenuCloseRect.insetBy(dx: -8, dy: -8).contains(pt) { return .menuClose }
            if !hitMenuCloudLoginRect.isEmpty && hitMenuCloudLoginRect.contains(pt) { return .menuCloudLogin }
            if !hitMenuReconnectRect.isEmpty && hitMenuReconnectRect.contains(pt) { return .menuReconnect }
            if hitMenuPairNewRect.contains(pt) { return .menuPairNew }
            if !hitMenuUnpairRect.isEmpty && hitMenuUnpairRect.contains(pt) { return .menuUnpair }
            if hitMenuComputeAutoRect.contains(pt) { return .menuComputeAuto }
            if hitMenuComputeLocalRect.contains(pt) { return .menuComputeLocal }
            if hitMenuComputeCloudRect.contains(pt) { return .menuComputeCloud }
            if hitMenuComputeTeeRect.contains(pt) { return .menuComputeTee }
            if hitMenuVoiceModelRect.contains(pt) { return .menuVoiceModel }
            if !hitMenuVoiceSecondaryChipRect.isEmpty && hitMenuVoiceSecondaryChipRect.contains(pt) { return .menuVoiceSecondaryChip }
            if hitMenuVoiceStyleRect.contains(pt) { return .menuVoiceStyle }
            if hitMenuVoiceSendRect.contains(pt) { return .menuVoiceSendOnRelease }
            if hitMenuLocalModelsRect.contains(pt) { return .menuOpenLocalModels }
            if hitMenuVoiceCallRect.contains(pt) { return .menuOpenVoiceCall }
            if hitMenuZealotGymRect.contains(pt) { return .menuOpenZealotGym }
            if hitMenuLabRect.contains(pt) { return .menuOpenLab }
            if hitMenuClassicRect.contains(pt) { return .menuOpenClassicWeb }
            for row in hitMenuSessionRects where row.rect.contains(pt) {
                return .menuSelectSession(row.idx)
            }
            if !menuPanelRect.contains(pt) { return .menuBackdrop }
            return .none
        }
        if hitVoiceModeHdrRect.insetBy(dx: -6, dy: -6).contains(pt) { return .voiceModeHeaderBtn }
        if isVoiceDictating {
            if hitVoiceCancelRect.insetBy(dx: -8, dy: -8).contains(pt) { return .voiceCancelBtn }
            if hitVoiceDoneRect.insetBy(dx: -8, dy: -8).contains(pt) { return .voiceDoneBtn }
            if !hitJarvisConfirmAcceptRect.isEmpty && hitJarvisConfirmAcceptRect.insetBy(dx: -4, dy: -4).contains(pt) {
            return .jarvisConfirmAccept
        }
        if !hitJarvisConfirmCancelRect.isEmpty && hitJarvisConfirmCancelRect.insetBy(dx: -4, dy: -4).contains(pt) {
            return .jarvisConfirmCancel
        }
        if !hitJarvisUndoRect.isEmpty && hitJarvisUndoRect.insetBy(dx: -4, dy: -4).contains(pt) {
            return .jarvisUndoBtn
        }
        for jf in hitJarvisFloorRects where jf.rect.insetBy(dx: -4, dy: -4).contains(pt) {
            return .jarvisFloorSlot(jf.idx)
        }
        if !hitVoiceRibbonRect.isEmpty && hitVoiceRibbonRect.contains(pt) { return .voiceRibbonCard }
            return .none
        }
        if !hitJarvisConfirmAcceptRect.isEmpty && hitJarvisConfirmAcceptRect.insetBy(dx: -4, dy: -4).contains(pt) {
            return .jarvisConfirmAccept
        }
        if !hitJarvisConfirmCancelRect.isEmpty && hitJarvisConfirmCancelRect.insetBy(dx: -4, dy: -4).contains(pt) {
            return .jarvisConfirmCancel
        }
        if !hitJarvisUndoRect.isEmpty && hitJarvisUndoRect.insetBy(dx: -4, dy: -4).contains(pt) {
            return .jarvisUndoBtn
        }
        for jf in hitJarvisFloorRects where jf.rect.insetBy(dx: -4, dy: -4).contains(pt) {
            return .jarvisFloorSlot(jf.idx)
        }
        if !hitVoiceRibbonRect.isEmpty && hitVoiceRibbonRect.contains(pt) { return .voiceRibbonCard }
        if hitNewRect.insetBy(dx: -6, dy: -6).contains(pt) { return .newThreadBtn }
        if hitMenuRect.insetBy(dx: -6, dy: -6).contains(pt) { return .menuBtn }
        if !hitMicRect.isEmpty && hitMicRect.insetBy(dx: -6, dy: -6).contains(pt) { return .micBtn }
        if !hitSendRect.isEmpty && hitSendRect.insetBy(dx: -6, dy: -6).contains(pt) { return .sendOrStopBtn }
        if !hitUndoRect.isEmpty && hitUndoRect.insetBy(dx: -6, dy: -6).contains(pt) { return .voiceUndoPill }
        if !hitSuggestionAcceptRect.isEmpty && hitSuggestionAcceptRect.contains(pt) { return .acceptSuggestionBtn }
        if hitComposerRect.contains(pt) { return .composerInput }
        if !isFollowingTail && maxScrollY > 40 && hitLatestRect.insetBy(dx: -8, dy: -8).contains(pt) { return .latestPill }
        for a in hitAllowRects where a.rect.contains(pt) { return .approvalAllow(a.idx) }
        for d in hitDenyRects where d.rect.contains(pt) { return .approvalDeny(d.idx) }
        if hitRetryRect.contains(pt) { return .retryError }
        for fb in hitFallbackCloudRects where fb.rect.contains(pt) { return .fallbackCloudError(fb.idx) }
        for dm in hitDismissRects where dm.rect.contains(pt) { return .dismissError(dm.idx) }
        for inf in hitInfoRects where inf.rect.insetBy(dx: -8, dy: -8).contains(pt) { return .infoMsg(inf.idx) }
        for c in hitCopyRects where c.rect.insetBy(dx: -8, dy: -8).contains(pt) { return .copyMsg(c.idx) }
        for th in hitThinkingRects where th.rect.contains(pt) { return .thinkingToggle(th.idx) }
        for t in hitToolRects where t.rect.contains(pt) { return .toolToggle(t.idx) }
        if !hitWelcomeLocalModelsRect.isEmpty && hitWelcomeLocalModelsRect.contains(pt) { return .welcomeLocalModelsBtn }
        for chip in hitDemoChipRects where chip.rect.contains(pt) { return .demoChip(chip.idx) }
        return .none
    }

    func handleTouchesBegan(_ touches: Set<UITouch>) {
        guard let pt = touches.first?.location(in: view) else { return }
        wakeRenderLoop()
        let hit = hitTest(pt)
        activeHit = hit
        switch hit {
        case .voiceModeHeaderBtn: pressVoiceModeHdrT = 1; UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        case .newThreadBtn: pressNewT = 1; UIImpactFeedbackGenerator(style: .light).impactOccurred()
        case .menuBtn: pressMenuT = 1; UIImpactFeedbackGenerator(style: .light).impactOccurred()
        case .micBtn:
            pressMicT = 1
            UIImpactFeedbackGenerator(style: .medium).impactOccurred()
            beginDictationPress()
        case .voiceCancelBtn:
            pressVoiceCancelT = 1
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
        case .voiceDoneBtn:
            pressVoiceDoneT = 1
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
        case .voiceUndoPill:
            pressUndoT = 1
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
        case .sendOrStopBtn: pressSendT = 1; UIImpactFeedbackGenerator(style: .light).impactOccurred()
        case .latestPill: pressLatestT = 1; UIImpactFeedbackGenerator(style: .light).impactOccurred()
        case .composerInput: composerTextView.becomeFirstResponder()
        case .none:
            if isComposerFocused { composerTextView.resignFirstResponder() }
        default:
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
        }
    }

    func handleTouchesMoved(_ touches: Set<UITouch>) {
        guard activeHit == .micBtn, !voiceSlideCancelled, let pt = touches.first?.location(in: view) else { return }
        if pt.x < hitMicRect.minX - 60 {
            cancelMicLongPressTimer()
            voiceSlideCancelled = true
            pressMicT = 0
            UINotificationFeedbackGenerator().notificationOccurred(.warning)
            cancelDictation(reason: "slide_cancel")
        }
    }

    func handleTouchesEnded(_ touches: Set<UITouch>) {
        wakeRenderLoop()
        let hit = activeHit
        activeHit = .none
        pressNewT = 0; pressMenuT = 0; pressSendT = 0; pressMicT = 0; pressVoiceModeHdrT = 0
        pressVoiceCancelT = 0; pressVoiceDoneT = 0; pressUndoT = 0; pressLatestT = 0

        switch hit {
        case .voiceModeHeaderBtn:
            toggleVoiceModePinned()
        case .voiceRibbonCard:
            if isVoiceDictating {
                let myGen = voiceStartGen
                Task { @MainActor in await self.finishDictation(heldMs: nil, expectedGen: myGen) }
            } else {
                beginDictationSession(initialGesture: "tap")
            }
        case .newThreadBtn:
            composerTextView.resignFirstResponder()
            idleSessionPrewarmTask?.cancel()
            idleSessionPrewarmTask = nil
            if let old = activeStreamId {
                serverLink.closeSseStream(streamId: old)
                activeStreamId = nil
            }
            activeSessionId = nil
            activeSessionTitle = isStandaloneMode ? "On-Device" : "Psionic"
            clearComposerSuggestion()
            lastSuggestedNodeId = ""
            activeSessionUsingCloud = (computeTarget == "cloud" || computeTarget == "tee")
            activeCloudModelId = preferredCloudModelForTarget
            nodes = []
            approvals = []
            resetFenwickIndex()
            lastSeq = 0
            scrollY = 0
            scrollVel = 0
            sessionStatus = "idle"
            turnStartedAt = nil
            if !isStandaloneMode {
                ensureIdleSessionPrewarmed()
            }
        case .menuBtn:
            composerTextView.resignFirstResponder()
            reloadHostsFromVault()
            menuOpen = true
            updateComposerFrame()
            if isStandaloneMode {
                let localThreads = localDaemonHost.threadStore.listThreads(limit: 12)
                recentSessions = localThreads.map { t in
                    SessionSummary(sessionId: t.id, title: t.title, status: t.status, updatedMs: t.updatedAtMs)
                }
            } else {
                Task { @MainActor in
                    let cur = self.hosts.first(where: { $0.hostId == self.activeHostId }) ?? self.hosts.first
                    if cur == nil || cur?.reachability != "connected" {
                        _ = await self.serverLink.raceHosts(targetHostId: nil)
                        self.reloadHostsFromVault()
                    }
                    await self.refreshHostsAndSessions(preserveCurrent: true)
                }
            }
        case .menuBackdrop, .menuClose:
            menuOpen = false
            updateComposerFrame()
        case .menuCloudLogin:
            startOrToggleCloudLogin()
        case .menuReconnect:
            menuOpen = false
            updateComposerFrame()
            Task { @MainActor in await self.raceAndSync() }
        case .menuPairNew:
            openPairNewMac()
        case .menuUnpair:
            unpairActiveHost()
        case .menuComputeAuto:
            setComputeTarget("auto")
        case .menuComputeLocal:
            setComputeTarget("local")
        case .menuComputeCloud:
            setComputeTarget("cloud")
        case .menuComputeTee:
            setComputeTarget("tee")
        case .menuVoiceModel:
            switchOrPrepareVoiceModel()
        case .menuVoiceSecondaryChip:
            handleVoiceSecondaryMenuAction()
        case .menuVoiceStyle:
            cycleVoiceStyle()
        case .menuVoiceSendOnRelease:
            toggleVoiceSendOnRelease()
        case .menuSelectSession(let idx):
            menuOpen = false
            updateComposerFrame()
            if idx < recentSessions.count {
                let s = recentSessions[idx]
                if s.sessionId.hasPrefix("ios_") || isStandaloneMode {
                    openLocalStandaloneThread(threadId: s.sessionId)
                } else if let hid = activeHostId {
                    Task { @MainActor in await self.openSession(hostId: hid, sessionId: s.sessionId) }
                }
            }
        case .menuOpenLocalModels:
            menuOpen = false
            setLocalModelsSheetOpen(true)
        case .welcomeLocalModelsBtn:
            setLocalModelsSheetOpen(true)
        case .modelsSheetBackdrop, .modelsSheetClose:
            setLocalModelsSheetOpen(false)
        case .modelsSheetPackAction(let idx):
            if let pack = LocalModelsCoordinator.PackId(rawValue: idx) {
                let st = localModelsCoordinator.states[pack] ?? LocalModelsCoordinator.PackState()
                if st.downloading {
                    localModelsCoordinator.cancelDownload(pack: pack)
                } else if st.installed {
                    localModelsCoordinator.deletePack(pack)
                } else {
                    localModelsCoordinator.startDownload(pack: pack)
                }
            }
        case .modelsSheetDownloadAll:
            if localModelsCoordinator.isAnyDownloading {
                localModelsCoordinator.cancelAllDownloads()
            } else if localModelsCoordinator.installedCount < LocalModelsCoordinator.PackId.allCases.count {
                localModelsCoordinator.downloadAllMissing()
            }
        case .menuOpenVoiceCall:
            startZeratulVoiceCall(trigger: "menu_voice_call", heldMs: 700)
        case .menuOpenZealotGym:
            menuOpen = false
            setZealotGymSheetOpen(true)
        case .menuOpenLab:
            openComponentLab()
        case .menuOpenClassicWeb:
            menuOpen = false
            updateComposerFrame()
            onOpenClassicWeb?()
        case .gymSheetBackdrop, .gymSheetClose:
            setZealotGymSheetOpen(false)
        case .gymSheetRunBench:
            startRealZealotGymBenchmark()
        case .voiceCallMuteBtn:
            toggleZeratulVoiceCallMute()
        case .voiceCallVisualBtn:
            requestZeratulVisualConsent(kind: "screen")
        case .voiceCallEndBtn:
            endZeratulVoiceCall()
        case .voiceCallConsentShareOnce:
            respondZeratulVisualConsent(shareOnce: true)
        case .voiceCallConsentDecline:
            respondZeratulVisualConsent(shareOnce: false)
        case .jarvisFloorSlot(let idx):
            if cui3d_bridge_jarvis_restore_floor_slot(Int32(idx)) {
                appendJarvisSystemNote("Restored pane from 3D floor grid.")
            }
        case .jarvisConfirmAccept:
            if cui3d_bridge_jarvis_confirm_pending() == 0 {
                appendJarvisSystemNote("Confirmed workspace changes.")
            }
        case .jarvisConfirmCancel:
            if cui3d_bridge_jarvis_cancel_pending() {
                appendJarvisSystemNote("Cancelled destructive action.")
            }
        case .jarvisUndoBtn:
            if cui3d_bridge_jarvis_undo_last() {
                appendJarvisSystemNote("Undid last workspace action.")
            }
        case .micBtn:
            cancelMicLongPressTimer()
            if !voiceSlideCancelled {
                let downAt = voicePressDownAt ?? CACurrentMediaTime()
                let heldMs = max(1, Int64(((CACurrentMediaTime() - downAt) * 1000.0).rounded()))
                voicePressDownAt = nil
                if voiceEpoch == 0 && voiceState == "opening" {
                    voicePendingReleaseHeldMs = heldMs
                } else {
                    let myGen = voiceStartGen
                    Task { @MainActor in await self.finishDictation(heldMs: heldMs, expectedGen: myGen) }
                }
            }
        case .voiceCancelBtn:
            cancelDictation(reason: "user_cancel")
        case .voiceDoneBtn:
            if voiceEpoch == 0 && voiceState == "opening" {
                voicePendingReleaseHeldMs = 350
            } else {
                let myGen = voiceStartGen
                Task { @MainActor in await self.finishDictation(heldMs: nil, expectedGen: myGen) }
            }
        case .voiceUndoPill:
            if !undoLastDictation(), let snap = undoSnapshot {
                composerText = snap.previousText
                syncComposerMirrors(cursorUtf16: (snap.previousText as NSString).length)
                undoSnapshot = nil
                updateComposerFrame()
            }
        case .sendOrStopBtn:
            if sessionStatus == "running" && composerText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                Task { @MainActor in await self.abortActiveTurn() }
            } else {
                let msg = composerText
                composerText = ""
                syncComposerMirrors(cursorUtf16: 0)
                undoSnapshot = nil
                dictationUndoState.active = 0
                composerTextView.resignFirstResponder()
                updateComposerFrame()
                Task { @MainActor in await self.sendPromptToActiveSession(msg) }
            }
        case .latestPill:
            isFollowingTail = cui3d_bridge_zeratul_scroll_follow_next(isFollowingTail, false, CUI3D_SCROLL_EVT_USER_SCROLL_TO_BOTTOM)
            scrollVel = 0
            scrollToBottomActive = true
        case .thinkingToggle(let idx):
            if idx < nodes.count {
                nodes[idx].userToggledThinking = true
                nodes[idx].expanded.toggle()
            }
        case .toolToggle(let idx):
            if idx < nodes.count {
                nodes[idx].expanded.toggle()
            }
        case .infoMsg(let idx):
            if idx < nodes.count && nodes[idx].kind == .assistant {
                let wasNearBottom = (maxScrollY - scrollY) <= 48
                nodes[idx].infoExpanded.toggle()
                if nodes[idx].infoExpanded && wasNearBottom {
                    scrollToBottomActive = true
                }
            }
        case .acceptSuggestionBtn:
            if acceptComposerSuggestionIfPresent() {
                composerTextView.becomeFirstResponder()
            }
        case .copyMsg(let idx):
            if idx < nodes.count {
                UIPasteboard.general.string = nodes[idx].text
                copiedMsgId = nodes[idx].id
                copiedAt = CACurrentMediaTime()
                UINotificationFeedbackGenerator().notificationOccurred(.success)
            }
        case .retryError:
            let p = lastUserPrompt
            if !p.isEmpty {
                Task { @MainActor in await self.sendPromptToActiveSession(p) }
            }
        case .fallbackCloudError(let idx):
            if idx < nodes.count { nodes.remove(at: idx) }
            if computeTarget == "local" {
                computeTarget = "auto"
                UserDefaults.standard.set("auto", forKey: Self.computeTargetDefaultsKey)
            }
            activeSessionUsingCloud = true
            let p = lastUserPrompt
            Task { @MainActor in
                if let hid = self.activeHostId, let sid = self.activeSessionId {
                    _ = await self.switchActiveSessionToCloudPq4a(hostId: hid, sessionId: sid)
                }
                if !p.isEmpty {
                    await self.sendPromptToActiveSession(p)
                }
            }
        case .dismissError(let idx):
            if idx < nodes.count { nodes.remove(at: idx) }
        case .approvalAllow(let idx):
            Task { @MainActor in await self.settleApproval(index: idx, decision: "allow") }
        case .approvalDeny(let idx):
            Task { @MainActor in await self.settleApproval(index: idx, decision: "deny") }
        case .demoChip(let idx):
            if let chip = hitDemoChipRects.first(where: { $0.idx == idx }) {
                composerTextView.resignFirstResponder()
                let prompt = chip.prompt
                Task { @MainActor in await self.sendPromptToActiveSession(prompt) }
            }
        case .composerInput, .none:
            break
        }
    }

    func handleTouchesCancelled(_ touches: Set<UITouch>) {
        cancelMicLongPressTimer()
        wakeRenderLoop()
        let wasMic = (activeHit == .micBtn)
        activeHit = .none
        pressNewT = 0; pressMenuT = 0; pressSendT = 0; pressMicT = 0
        pressVoiceCancelT = 0; pressVoiceDoneT = 0; pressUndoT = 0; pressLatestT = 0
        if wasMic && isVoiceDictating {
            cancelDictation(reason: "touch_cancelled")
        }
    }

    func setLocalModelsSheetOpen(_ open: Bool) {
        modelsSheetOpen = open
        if open {
            zealotGymSheetOpen = false
            composerTextView.resignFirstResponder()
            localModelsCoordinator.refreshInstalledStates()
        }
        updateComposerFrame()
        wakeRenderLoop()
    }

    func setZealotGymSheetOpen(_ open: Bool) {
        zealotGymSheetOpen = open
        if open {
            composerTextView.resignFirstResponder()
            refreshZealotGymTelemetry(force: true)
        }
        updateComposerFrame()
        wakeRenderLoop()
    }

    func refreshZealotGymTelemetry(force: Bool = false) {
        let now = CACurrentMediaTime()
        if !force && (now - gymLastSampleTime) < 0.5 {
            return
        }
        gymLastSampleTime = now
        let availBytes = pmc_zealot_sample_avail_headroom_bytes()
        let dirtyBytes = pmc_zealot_sample_dirty_rss_bytes()
        gymAvailMb = max(0, Int(availBytes / (1024 * 1024)))
        let denom = max(Int64(1), availBytes + dirtyBytes)
        gymJetsamPct = UInt32(min(100, max(0, Int((dirtyBytes * 100) / denom))))

        switch ProcessInfo.processInfo.thermalState {
        case .nominal:
            gymThermalCode = 0; gymThermalLabel = "Nominal"
        case .fair:
            gymThermalCode = 1; gymThermalLabel = "Fair"
        case .serious:
            gymThermalCode = 2; gymThermalLabel = "Serious"
        case .critical:
            gymThermalCode = 3; gymThermalLabel = "Critical"
        @unknown default:
            gymThermalCode = 0; gymThermalLabel = "Nominal"
        }

        if !gymRunningBench {
            let st = zealotGymHost.getStatus(preferredBackend: nil)
            let loaded = (st["loaded"] as? Bool) ?? false
            let verified = (st["sha256Verified"] as? Bool) ?? false
            let stateStr = (st["state"] as? String) ?? "not_downloaded"
            if loaded && gymStage < 3 {
                gymStage = 3; gymProgressPct = 75
            } else if verified && gymStage < 2 {
                gymStage = 2; gymProgressPct = 50
            } else if stateStr == "downloading" {
                let dl = (st["downloadedBytes"] as? Int64) ?? 0
                let tot = max(Int64(1), (st["totalBytes"] as? Int64) ?? ZealotGymHost.totalExpectedBytes)
                gymStage = 1
                gymProgressPct = UInt32(min(99, max(1, Int((dl * 100) / tot))))
            }
        }
    }

    func startRealZealotGymBenchmark() {
        guard !gymRunningBench else { return }
        gymRunningBench = true
        gymStage = 1
        gymProgressPct = 25
        gymStageNote = ""
        refreshZealotGymTelemetry(force: true)
        wakeRenderLoop()

        Task { @MainActor [weak self] in
            guard let self else { return }
            do {
                let (_, status) = try await self.zealotGymHost.runBench(runLeakDrill: false, leakDrillOnly: false)
                self.gymRunningBench = false
                self.gymStage = 4
                self.gymProgressPct = 100
                let loadMs = (status["loadMs"] as? Double) ?? 0.0
                self.gymStageNote = loadMs > 0 ? String(format: "Stage 4/4 · %.0f ms", loadMs) : "Stage 4/4 · 100%"
            } catch let err as NSError {
                self.gymRunningBench = false
                if err.code == 412 {
                    self.gymStage = 0; self.gymProgressPct = 0; self.gymStageNote = "Stage 0/4 · Unloaded"
                } else {
                    self.gymStageNote = "Stage \(self.gymStage)/4 · Error"
                }
            }
            self.refreshZealotGymTelemetry(force: true)
            self.wakeRenderLoop()
        }
    }

    func currentComposerLineCount(maxWidthPt: CGFloat) -> UInt32 {
        if composerText.isEmpty { return 1 }
        var lines = 1
        let charsPerLine = max(16, Int((maxWidthPt - 28) / 8.2))
        for seg in composerText.split(separator: "\n", omittingEmptySubsequences: false) {
            let segLines = max(1, (seg.count + charsPerLine - 1) / charsPerLine)
            lines += segLines - 1
        }
        lines += composerText.filter { $0 == "\n" }.count
        return UInt32(min(5, max(1, lines)))
    }

    func textView(_ textView: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool {
        if text == "\t" && composerText.isEmpty && !composerSuggestion.isEmpty {
            _ = acceptComposerSuggestionIfPresent()
            return false
        }
        return true
    }

    func textViewDidChange(_ textView: UITextView) {
        composerText = textView.text ?? ""
        if !composerText.isEmpty && !composerSuggestion.isEmpty {
            clearComposerSuggestion()
        }
        if let marked = textView.markedTextRange {
            composerMarkedImeText = textView.text(in: marked) ?? ""
        } else {
            composerMarkedImeText = ""
        }
        if hasLegacyVoiceFixtureEnv {
            legacyVoiceTestField.text = composerText
        }
        updateComposerFrame()
        wakeRenderLoop()
    }

    func textViewDidBeginEditing(_ textView: UITextView) {
        isComposerFocused = true
        if activeSessionId == nil {
            ensureIdleSessionPrewarmed()
        }
        wakeRenderLoop()
    }

    func textViewDidEndEditing(_ textView: UITextView) {
        isComposerFocused = false
        composerMarkedImeText = ""
        wakeRenderLoop()
    }

    func simulateKeyboardHeightChange(_ nextHeight: CGFloat) {
        keyboardHeight = max(0, nextHeight)
        let atBottom = (maxScrollY - scrollY) <= 48
        isFollowingTail = cui3d_bridge_zeratul_scroll_follow_next(
            isFollowingTail,
            atBottom,
            CUI3D_SCROLL_EVT_KEYBOARD_SPRING
        )
        if isFollowingTail {
            scrollToBottomActive = true
        }
        updateComposerFrame()
        wakeRenderLoop()
    }

    @objc func handleKbWillChange(_ note: Notification) {
        guard let frame = note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect else { return }
        let local = view.convert(frame, from: nil)
        simulateKeyboardHeightChange(max(0, view.bounds.height - local.minY))
    }

    @objc func handleKbWillHide(_ note: Notification) {
        simulateKeyboardHeightChange(0)
    }

    func updateComposerFrame() {
        let vw = view.bounds.width
        let vh = view.bounds.height
        let bottomInset = max(view.safeAreaInsets.bottom, 10)
        let barBottom = vh - (keyboardHeight > 0 ? keyboardHeight + 6 : bottomInset + 6)
        let hasText = !composerText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        let trailingReserve: CGFloat = (hasText && sessionStatus != "running") ? 132 : 86
        let inpW = max(120, vw - trailingReserve)
        let lines = currentComposerLineCount(maxWidthPt: inpW)
        let compH = CGFloat(cui3d_bridge_zeratul_composer_height_pt(lines))
        hitComposerRect = CGRect(x: 16, y: barBottom - compH, width: inpW, height: compH)
        let reserveSuggestionPill: CGFloat = (composerText.isEmpty && !composerSuggestion.isEmpty) ? 60 : 0
        composerTextView.frame = CGRect(
            x: hitComposerRect.minX,
            y: hitComposerRect.minY,
            width: max(60, hitComposerRect.width - reserveSuggestionPill),
            height: hitComposerRect.height
        )
        let shouldHide = menuOpen || modelsSheetOpen || zealotGymSheetOpen || isVoiceDictating || voiceCallOpen
        composerTextView.isHidden = shouldHide
        if hasLegacyVoiceFixtureEnv {
            legacyVoiceTestField.frame = hitComposerRect
            legacyVoiceTestField.isHidden = shouldHide
        }
    }

    // MARK: - SSE Event Parsing

    static func parseSseJsonEntries(from body: String) -> [[String: Any]] {
        var out: [[String: Any]] = []
        for rawLine in body.split(whereSeparator: \.isNewline) {
            let line = rawLine.trimmingCharacters(in: .whitespaces)
            guard line.hasPrefix("data:") else { continue }
            var payload = String(line.dropFirst(5))
            if payload.hasPrefix(" ") { payload.removeFirst() }
            if let d = payload.data(using: .utf8),
               let obj = try? JSONSerialization.jsonObject(with: d) as? [String: Any]
            {
                out.append(obj)
            }
        }
        if out.isEmpty,
           let d = body.data(using: .utf8),
           let obj = try? JSONSerialization.jsonObject(with: d) as? [String: Any],
           let arr = obj["entries"] as? [[String: Any]]
        {
            return arr
        }
        return out
    }

    func handleSseFrame(_ frame: [String: Any]) {
        guard let sid = frame["streamId"] as? String, sid == activeStreamId else { return }
        guard let kind = frame["kind"] as? String, kind == "event" else { return }
        guard let raw = frame["data"] as? String,
              let d = raw.data(using: .utf8),
              let entry = try? JSONSerialization.jsonObject(with: d) as? [String: Any]
        else { return }
        applyLogEntries([entry], isInitialHydration: false)
    }

    private static func parseDouble(_ value: Any?) -> Double? {
        if let d = value as? Double { return d.isFinite ? d : nil }
        if let i = value as? Int { return Double(i) }
        if let n = value as? NSNumber { return n.doubleValue.isFinite ? n.doubleValue : nil }
        if let s = value as? String, let d = Double(s) { return d.isFinite ? d : nil }
        return nil
    }

    private static func parseInt(_ value: Any?) -> Int? {
        if let i = value as? Int { return i }
        if let d = value as? Double { return Int(d.rounded()) }
        if let n = value as? NSNumber { return n.intValue }
        if let s = value as? String, let i = Int(s) { return i }
        return nil
    }

    private func applyMetricsDict(_ dict: [String: Any], to idx: Int) {
        guard idx >= 0 && idx < nodes.count else { return }
        if let m = (dict["model"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !m.isEmpty {
            nodes[idx].metrics.model = m
        }
        if let ttft = Self.parseDouble(dict["ttftMs"] ?? dict["ttft_ms"] ?? dict["firstTokenMs"] ?? dict["timeToFirstTokenMs"]), ttft > 0 {
            nodes[idx].metrics.ttftMs = ttft
        }
        if let tps = Self.parseDouble(dict["tokensPerSecond"] ?? dict["tokens_per_second"] ?? dict["tokPerSec"] ?? dict["tok_per_sec"] ?? dict["tps"]), tps > 0 {
            nodes[idx].metrics.tokensPerSecond = tps
        }
        if let inp = Self.parseInt(dict["inputTokens"] ?? dict["input_tokens"] ?? dict["promptTokens"] ?? dict["prompt_tokens"]), inp > 0 {
            nodes[idx].metrics.inputTokens = inp
        }
        if let out = Self.parseInt(dict["outputTokens"] ?? dict["output_tokens"] ?? dict["completionTokens"] ?? dict["completion_tokens"]), out > 0 {
            nodes[idx].metrics.outputTokens = out
        }
        if let el = Self.parseDouble(dict["elapsedMs"] ?? dict["elapsed_ms"] ?? dict["durationMs"] ?? dict["duration_ms"]), el > 0 {
            nodes[idx].metrics.elapsedMs = el
        }
        if let usage = dict["usage"] as? [String: Any] {
            applyMetricsDict(usage, to: idx)
        }
        if let metrics = dict["metrics"] as? [String: Any] {
            applyMetricsDict(metrics, to: idx)
        }
        if let stats = dict["stats"] as? [String: Any] {
            applyMetricsDict(stats, to: idx)
        }
    }

    private func finalizeFallbackMetrics(for idx: Int, nowMs: Double) {
        guard idx >= 0 && idx < nodes.count && nodes[idx].kind == .assistant else { return }
        if nodes[idx].metrics.model.isEmpty {
            nodes[idx].metrics.model = activeSessionUsingCloud ? activeCloudModelId : Self.zeratulModelId
        }
        if nodes[idx].metrics.ttftMs == nil, currentTurnStartTsMs > 0 {
            let firstTs = nodes[idx].firstDeltaTsMs > 0 ? nodes[idx].firstDeltaTsMs : currentTurnFirstTokenTsMs
            if firstTs > currentTurnStartTsMs {
                let delta = firstTs - currentTurnStartTsMs
                if delta > 0 && delta < 300_000 {
                    nodes[idx].metrics.ttftMs = delta
                }
            }
        }
        if nodes[idx].metrics.elapsedMs == nil, currentTurnStartTsMs > 0, nowMs > currentTurnStartTsMs {
            let el = nowMs - currentTurnStartTsMs
            if el > 0 && el < 600_000 {
                nodes[idx].metrics.elapsedMs = el
            }
        }
        if nodes[idx].metrics.tokensPerSecond == nil {
            let estOut = nodes[idx].metrics.outputTokens ?? max(nodes[idx].deltaChunkCount, Int((Double(nodes[idx].text.count) / 4.0).rounded()))
            let genStart = nodes[idx].firstDeltaTsMs > 0 ? nodes[idx].firstDeltaTsMs : currentTurnStartTsMs
            let genEnd = nodes[idx].lastDeltaTsMs > genStart ? nodes[idx].lastDeltaTsMs : nowMs
            let genSec = (genEnd - genStart) / 1000.0
            if estOut > 0 && genSec >= 0.05 {
                nodes[idx].metrics.tokensPerSecond = Double(estOut) / genSec
            }
        }
    }

    func applyLogEntries(_ entries: [[String: Any]], isInitialHydration: Bool) {
        let now = CACurrentMediaTime()
        let nowMs = Date().timeIntervalSince1970 * 1000.0
        for entry in entries {
            let seq = (entry["seq"] as? Int) ?? 0
            if seq > 0 && seq <= lastSeq { continue }
            if seq > lastSeq { lastSeq = seq }
            let type = (entry["type"] as? String) ?? ""

            if type == "turn_start" {
                clearComposerSuggestion()
                sessionStatus = "running"
                if turnStartedAt == nil { turnStartedAt = CACurrentMediaTime() }
                currentTurnStartTsMs = isInitialHydration ? 0 : nowMs
                currentTurnFirstTokenTsMs = 0
                activeActivity = isStandaloneMode
                    ? "\(localDaemonHost.activeS2BackendLabel) · Starting..."
                    : "Thinking..."
                settleStreaming()
                if let p = entry["prompt"] as? String, !p.isEmpty {
                    lastUserPrompt = p
                    let alreadyOpt = nodes.last?.kind == .user && nodes.last?.text == p
                    if !alreadyOpt {
                        nodes.append(TranscriptNode(id: "u_\(seq)", kind: .user, text: p, firstSeenAt: isInitialHydration ? now - 10 : now))
                    }
                }
            } else if type == "turn_end" || type == "turn_complete" || type == "turn_aborted" {
                settleStreaming()
                voiceCallAwaitingReply = false
                if let aIdx = nodes.lastIndex(where: { $0.kind == .assistant }) {
                    applyMetricsDict(entry, to: aIdx)
                    if !isInitialHydration {
                        finalizeFallbackMetrics(for: aIdx, nowMs: nowMs)
                    }
                }
                if approvals.isEmpty {
                    sessionStatus = "idle"
                    turnStartedAt = nil
                }
                activeActivity = ""
                if !isInitialHydration && type != "turn_aborted" {
                    requestNextPromptSuggestionForActiveSession()
                }
            } else if type == "turn_error" {
                settleStreaming()
                let msg = (entry["error"] as? String) ?? (entry["message"] as? String) ?? "Turn error"
                let hasStreamingAssistant = nodes.contains(where: { $0.kind == .assistant && !$0.text.isEmpty })
                if !isInitialHydration,
                   !hasStreamingAssistant,
                   !activeSessionUsingCloud,
                   computeTarget == "auto",
                   !didAutoFallbackCurrentTurn,
                   !lastUserPrompt.isEmpty,
                   let hid = activeHostId,
                   let sid = activeSessionId,
                   Self.shouldFallbackLocalToCloudPq4a(status: 503, detail: msg)
                {
                    didAutoFallbackCurrentTurn = true
                    activeActivity = "Local busy · Switching to Cloud PQ4A..."
                    let retryPrompt = lastUserPrompt
                    Task { @MainActor in
                        if await self.switchActiveSessionToCloudPq4a(hostId: hid, sessionId: sid) {
                            if self.nodes.last?.kind == .user && self.nodes.last?.text == retryPrompt {
                                self.nodes.removeLast()
                            }
                            await self.sendPromptToActiveSession(retryPrompt)
                        } else {
                            self.sessionStatus = "error"
                            self.turnStartedAt = nil
                            self.activeActivity = ""
                            self.appendErrorNode(msg)
                        }
                    }
                    continue
                }
                sessionStatus = "error"
                turnStartedAt = nil
                activeActivity = ""
                if !nodes.contains(where: { $0.kind == .error && $0.text == msg }) {
                    appendErrorNode(msg)
                }
            } else if type == "turn_event", let ev = entry["event"] as? [String: Any] {
                let tag = (ev["_tag"] as? String) ?? ""
                if tag == "Delta" {
                    let delta = (ev["text"] as? String) ?? ""
                    guard !delta.isEmpty else { continue }
                    settleStreamingThinking(now: now, isInitialHydration: isInitialHydration)
                    sessionStatus = "running"
                    activeActivity = "Streaming..."
                    if !isInitialHydration && currentTurnFirstTokenTsMs == 0 {
                        currentTurnFirstTokenTsMs = nowMs
                    }
                    let lastBoundary = nodes.indices.reversed().first(where: { nodes[$0].kind == .user || nodes[$0].kind == .tool || nodes[$0].kind == .diff }) ?? -1
                    if let idx = nodes.indices.reversed().first(where: { $0 > lastBoundary && nodes[$0].kind == .assistant && nodes[$0].streaming }) {
                        nodes[idx].text += delta
                        if !isInitialHydration {
                            if nodes[idx].firstDeltaTsMs == 0 { nodes[idx].firstDeltaTsMs = nowMs }
                            nodes[idx].lastDeltaTsMs = nowMs
                            nodes[idx].deltaChunkCount += 1
                        }
                    } else {
                        var node = TranscriptNode(
                            id: "a_\(seq)",
                            kind: .assistant,
                            text: delta,
                            streaming: true,
                            firstSeenAt: isInitialHydration ? now - 10 : now
                        )
                        if !isInitialHydration {
                            node.firstDeltaTsMs = nowMs
                            node.lastDeltaTsMs = nowMs
                            node.deltaChunkCount = 1
                        }
                        nodes.append(node)
                    }
                    isFollowingTail = cui3d_bridge_zeratul_scroll_follow_next(isFollowingTail, true, CUI3D_SCROLL_EVT_STREAM_DELTA)
                    if isFollowingTail { scrollToBottomActive = true }
                    if voiceCallOpen && voiceCallAwaitingReply && !isInitialHydration {
                        voiceCallPhase = "speaking"
                        if let lastA = nodes.last(where: { $0.kind == .assistant }) {
                            voiceCallAssistantCaption = lastA.text
                        }
                        duplexHost.recordSpeakerPlaybackRmsQ15(2400)
                    }
                    wakeRenderLoop()
                } else if tag == "ReasoningDelta" {
                    let rDelta = (ev["text"] as? String) ?? ""
                    settleStreamingAssistant()
                    sessionStatus = "running"
                    activeActivity = isStandaloneMode
                    ? "\(localDaemonHost.activeS2BackendLabel) · Starting..."
                    : "Thinking..."
                    if !isInitialHydration && currentTurnFirstTokenTsMs == 0 {
                        currentTurnFirstTokenTsMs = nowMs
                    }
                    guard !rDelta.isEmpty else {
                        wakeRenderLoop()
                        continue
                    }
                    let lastBoundary = nodes.indices.reversed().first(where: { nodes[$0].kind == .user || nodes[$0].kind == .tool || nodes[$0].kind == .diff }) ?? -1
                    if let idx = nodes.indices.reversed().first(where: { $0 > lastBoundary && nodes[$0].kind == .thinking && nodes[$0].streaming }) {
                        nodes[idx].text += rDelta
                    } else {
                        var thNode = TranscriptNode(
                            id: "th_\(seq)",
                            kind: .thinking,
                            text: rDelta,
                            expanded: !isInitialHydration,
                            streaming: true,
                            firstSeenAt: isInitialHydration ? now - 10 : now
                        )
                        thNode.expandAnim = isInitialHydration ? 0.0 : 1.0
                        nodes.append(thNode)
                    }
                    wakeRenderLoop()
                } else if tag == "Done" {
                    settleStreamingThinking(now: now, isInitialHydration: isInitialHydration)
                    let fullReasoning = ((ev["reasoning"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                    let full = (ev["text"] as? String) ?? ""
                    let lastBoundary = nodes.indices.reversed().first(where: { nodes[$0].kind == .user || nodes[$0].kind == .tool || nodes[$0].kind == .diff }) ?? -1
                    if !fullReasoning.isEmpty {
                        if let thIdx = nodes.indices.reversed().first(where: { $0 > lastBoundary && nodes[$0].kind == .thinking }) {
                            if nodes[thIdx].text.count < fullReasoning.count {
                                nodes[thIdx].text = fullReasoning
                            }
                            nodes[thIdx].streaming = false
                            if !nodes[thIdx].userToggledThinking { nodes[thIdx].expanded = false }
                        } else {
                            let thNode = TranscriptNode(
                                id: "th_done_\(seq)",
                                kind: .thinking,
                                text: fullReasoning,
                                expanded: false,
                                streaming: false,
                                firstSeenAt: isInitialHydration ? now - 10 : now
                            )
                            if let aIdx = nodes.indices.reversed().first(where: { $0 > lastBoundary && nodes[$0].kind == .assistant }) {
                                nodes.insert(thNode, at: aIdx)
                            } else {
                                nodes.append(thNode)
                            }
                        }
                    }
                    var settledAssistantIdx: Int? = nil
                    if let idx = nodes.indices.reversed().first(where: { $0 > lastBoundary && nodes[$0].kind == .assistant && nodes[$0].streaming }) {
                        if !full.isEmpty { nodes[idx].text = full }
                        nodes[idx].streaming = false
                        settledAssistantIdx = idx
                    } else if !full.isEmpty {
                        nodes.append(TranscriptNode(id: "a_\(seq)", kind: .assistant, text: full, streaming: false, firstSeenAt: isInitialHydration ? now - 10 : now))
                        settledAssistantIdx = nodes.count - 1
                    }
                    if let aIdx = settledAssistantIdx {
                        applyMetricsDict(ev, to: aIdx)
                        if !isInitialHydration {
                            finalizeFallbackMetrics(for: aIdx, nowMs: nowMs)
                        }
                    }
                    activeActivity = ""
                    if approvals.isEmpty && !nodes.contains(where: { $0.kind == .tool && $0.toolStatus == "running" }) {
                        sessionStatus = "idle"
                        turnStartedAt = nil
                        if !isInitialHydration {
                            requestNextPromptSuggestionForActiveSession()
                        }
                    }
                    if voiceCallOpen && voiceCallAwaitingReply && !isInitialHydration && !full.isEmpty {
                        voiceCallPhase = "speaking"
                        voiceCallAssistantCaption = full
                        duplexHost.recordSpeakerPlaybackRmsQ15(2400)
                    }
                    voiceCallAwaitingReply = false
                    wakeRenderLoop()
                } else if tag == "Metrics" || tag == "Usage" {
                    if let aIdx = nodes.lastIndex(where: { $0.kind == .assistant }) {
                        applyMetricsDict(ev, to: aIdx)
                    }
                } else if tag == "ToolCallStart" {
                    settleStreamingThinking(now: now, isInitialHydration: isInitialHydration)
                    settleStreamingAssistant()
                    let cid = (ev["id"] as? String) ?? "tc_\(seq)"
                    let name = (ev["name"] as? String) ?? "tool"
                    let rawSummary = (ev["summary"] as? String) ?? (ev["preview"] as? String) ?? ""
                    let cmdFromArgs = Self.extractCommandFromRawArgs(ev["rawArgs"] as? String)
                    let displaySum = Self.formatToolSummary(name: name, summary: cmdFromArgs ?? rawSummary)
                    activeActivity = displaySum.isEmpty ? "Running \(name)..." : "Running \(name) · \(String(displaySum.prefix(24)))..."
                    sessionStatus = "running"
                    ingestExploratoryToolStep(
                        id: cid,
                        name: name,
                        summary: displaySum,
                        output: "",
                        status: "running",
                        rawCommand: cmdFromArgs,
                        firstSeenAt: isInitialHydration ? now - 10 : now
                    )
                } else if tag == "ToolCallResult" {
                    let cid = (ev["id"] as? String) ?? "tc_\(seq)"
                    let name = (ev["name"] as? String) ?? "tool"
                    let ok = (ev["ok"] as? Bool) ?? true
                    let preview = ((ev["preview"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                    let fullContent = ((ev["content"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                    let cmdFromArgs = Self.extractCommandFromRawArgs(ev["rawArgs"] as? String)
                    let combinedOut = !fullContent.isEmpty ? String(fullContent.prefix(1200)) : String(preview.prefix(600))
                    let toolCode = Self.mapToolKindCode(name)
                    if (toolCode == CUI3D_ZTOOL_EDIT || toolCode == CUI3D_ZTOOL_WRITE) && (preview.contains("\n+") || preview.contains("\n-") || preview.hasPrefix("+") || preview.hasPrefix("-")) {
                        var added = 0
                        var removed = 0
                        for ln in preview.split(separator: "\n") {
                            if ln.hasPrefix("+") && !ln.hasPrefix("+++") { added += 1 }
                            else if ln.hasPrefix("-") && !ln.hasPrefix("---") { removed += 1 }
                        }
                        let fp = (ev["filePath"] as? String) ?? (ev["path"] as? String) ?? name
                        ingestDiffCard(id: cid, filePath: fp, added: added, removed: removed, patch: preview, firstSeenAt: isInitialHydration ? now - 10 : now)
                    } else {
                        ingestExploratoryToolStep(
                            id: cid,
                            name: name,
                            summary: cmdFromArgs ?? "",
                            output: combinedOut,
                            status: ok ? "ok" : "error",
                            rawCommand: cmdFromArgs,
                            firstSeenAt: isInitialHydration ? now - 10 : now
                        )
                    }
                } else if tag == "TurnError" || tag == "Error" {
                    settleStreamingThinking(now: now, isInitialHydration: isInitialHydration)
                    let msg = (ev["message"] as? String) ?? (ev["error"] as? String) ?? "Turn error"
                    let hasStreamingAssistant = nodes.contains(where: { $0.kind == .assistant && $0.streaming })
                    if !isInitialHydration,
                       !hasStreamingAssistant,
                       !activeSessionUsingCloud,
                       computeTarget == "auto",
                       !didAutoFallbackCurrentTurn,
                       !lastUserPrompt.isEmpty,
                       let hid = activeHostId,
                       let sid = activeSessionId,
                       Self.shouldFallbackLocalToCloudPq4a(status: 503, detail: msg)
                    {
                        didAutoFallbackCurrentTurn = true
                        activeActivity = "Local busy · Switching to Cloud PQ4A..."
                        let retryPrompt = lastUserPrompt
                        Task { @MainActor in
                            if await self.switchActiveSessionToCloudPq4a(hostId: hid, sessionId: sid) {
                                if self.nodes.last?.kind == .user && self.nodes.last?.text == retryPrompt {
                                    self.nodes.removeLast()
                                }
                                await self.sendPromptToActiveSession(retryPrompt)
                            } else {
                                self.sessionStatus = "error"
                                self.turnStartedAt = nil
                                self.activeActivity = ""
                                self.appendErrorNode(msg)
                            }
                        }
                        continue
                    }
                    sessionStatus = "error"
                    turnStartedAt = nil
                    activeActivity = ""
                    appendErrorNode(msg)
                } else if tag == "SystemOneNotice" {
                    let comp = (ev["component"] as? String) ?? ""
                    let sum = (ev["summary"] as? String) ?? ""
                    if comp == "zeratul:status" && !sum.isEmpty {
                        activeActivity = sum
                    } else if comp == "zeratul:verify" {
                        activeActivity = "Verifying..."
                    }
                } else if tag == "ApprovalRequested" {
                    let aid = (ev["approvalID"] as? String) ?? (ev["id"] as? String) ?? "apr_\(seq)"
                    if !approvals.contains(where: { $0.approvalId == aid }) {
                        approvals.append(makePendingApproval(
                            approvalId: aid,
                            toolName: (ev["toolName"] as? String) ?? "tool",
                            summary: (ev["summary"] as? String) ?? "Permission requested",
                            command: (ev["rawArgs"] as? String) ?? ""
                        ))
                    }
                    sessionStatus = "waiting_approval"
                    activeActivity = "Needs approval"
                    wakeRenderLoop()
                } else if tag == "ApprovalResolved" {
                    if let aid = (ev["approvalID"] as? String) ?? (ev["id"] as? String) {
                        approvals.removeAll { $0.approvalId == aid }
                    }
                    wakeRenderLoop()
                }
            }
        }
    }

    func settleStreamingThinking(now: CFTimeInterval, isInitialHydration: Bool) {
        for i in nodes.indices where nodes[i].kind == .thinking && nodes[i].streaming {
            nodes[i].streaming = false
            if !isInitialHydration && nodes[i].thinkingDurationSec == nil {
                nodes[i].thinkingDurationSec = max(0.1, now - nodes[i].firstSeenAt)
            }
            if !nodes[i].userToggledThinking {
                nodes[i].expanded = false
            }
        }
    }

    func settleStreamingAssistant() {
        for i in nodes.indices where nodes[i].kind == .assistant && nodes[i].streaming {
            nodes[i].streaming = false
            nodes[i].layoutWidth = 0
        }
    }

    func settleStreaming() {
        let now = CACurrentMediaTime()
        settleStreamingThinking(now: now, isInitialHydration: false)
        settleStreamingAssistant()
        for i in nodes.indices {
            nodes[i].streaming = false
        }
    }

    func appendErrorNode(_ msg: String) {
        if isStandaloneMode && Self.isHostUnreachableMessage(msg) {
            return
        }
        nodes.append(TranscriptNode(id: "err_\(Int64(Date().timeIntervalSince1970 * 1000))", kind: .error, text: msg))
        scrollToBottomActive = true
        wakeRenderLoop()
    }
}
