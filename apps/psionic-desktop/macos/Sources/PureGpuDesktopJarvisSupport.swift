import AppKit
import Foundation

// MARK: - #15092 Pure-GPU Desktop 3D JARVIS UI Navigation & Floor-Grid Minimizable Panes

extension PureGpuDesktopEngine {

    private static let uicmdOpConfigSet: Int32 = 1
    private static let uicmdOpPaneOpen: Int32 = 3
    private static let uicmdOpPaneBatch: Int32 = 4
    private static let uicmdOpPaneMaximize: Int32 = 6
    private static let uicmdOpPaneMinimize: Int32 = 8
    private static let uicmdOpFileOpen: Int32 = 10
    private static let uicmdOpDocCreate: Int32 = 11
    private static let uicmdOpDocDelete: Int32 = 12

    private static let cfgVoice: Int32 = 1
    private static let cfgHandTracking: Int32 = 2
    private static let cfgThemeAccent: Int32 = 3
    private static let cfgPermissionDefault: Int32 = 5

    private static let statusOk: Int32 = 0
    private static let statusLockedConfig: Int32 = 1
    private static let statusUnsupportedSurface: Int32 = 2
    private static let statusRequiresConfirmation: Int32 = 3

    func bootstrapDesktopJarvis() {
        let env = ProcessInfo.processInfo.environment
        let flag = (env["OA_UI_JARVIS_ENABLED"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let disabled = flag == "0" || flag == "false" || flag == "off"
        let enabled = !disabled || env["PSIONIC_JARVIS_BOOT_UTTERANCES"] != nil
        cui3d_bridge_jarvis_reset(enabled)

        if let bootScript = env["PSIONIC_JARVIS_BOOT_UTTERANCES"]?.trimmingCharacters(in: .whitespacesAndNewlines),
           !bootScript.isEmpty
        {
            let steps = bootScript.split(separator: "|").map { String($0).trimmingCharacters(in: .whitespacesAndNewlines) }
            for step in steps where !step.isEmpty {
                if step == "CLICK_FLOOR_0" {
                    handleJarvisFloorSlotClick(0)
                } else if step == "CLICK_CONFIRM" {
                    handleJarvisConfirmAccept()
                } else {
                    _ = handleDesktopJarvisUtteranceIfApplicable(step)
                }
            }
        }
    }

    func activeDesktopJarvisAccentColor(base: SIMD4<Float>) -> SIMD4<Float> {
        let snap = cui3d_bridge_jarvis_snapshot()
        guard snap.jarvis_enabled != 0 && snap.accent_code != 0 else { return base }
        return SIMD4<Float>(snap.accent_r, snap.accent_g, snap.accent_b, 1.0)
    }

    func resetDesktopJarvisAccentToDefault() {
        let snap = cui3d_bridge_jarvis_snapshot()
        guard snap.jarvis_enabled != 0 && snap.accent_code != 0 else { return }
        var op = cui3d_jarvis_op_t()
        op.op = Self.uicmdOpConfigSet
        op.key_id = Self.cfgThemeAccent
        op.value_code = 0
        _ = withUnsafePointer(to: &op) { ptr in
            cui3d_bridge_jarvis_apply_ops(ptr, 1, false)
        }
    }

    var shouldShowDesktopJarvisDock: Bool {
        let snap = cui3d_bridge_jarvis_snapshot()
        guard snap.jarvis_enabled != 0 else { return false }
        return snap.floor_count > 0
            || snap.has_pending_confirm != 0
            || snap.can_undo != 0
            || snap.accent_code != 0
            || snap.pane_count != 4
    }

    var currentDesktopJarvisDockHeightPt: Float {
        guard shouldShowDesktopJarvisDock else { return 0 }
        let snap = cui3d_bridge_jarvis_snapshot()
        return snap.has_pending_confirm != 0 ? 168.0 : 128.0
    }

    private func desktopJarvisPaneTitle(for pane: cui3d_jarvis_pane_t) -> String {
        switch pane.pane_id {
        case 1: return "Zeratul"
        case 2: return "PQ4A Model"
        case 3: return "app.ts"
        case 4: return "Notes.md"
        default:
            switch pane.kind {
            case 1: return "untitled.ts"
            case 2: return "Browser"
            case 3: return "Terminal"
            case 4: return "Model 3D"
            case 5: return "Untitled Doc"
            default: return "Pane \(pane.pane_id)"
            }
        }
    }

    private func desktopJarvisMeshLabel(for meshId: Int32) -> String {
        switch meshId {
        case 1: return "dog"
        case 2: return "orb"
        case 3: return "cube"
        case 4: return "robot"
        default: return "totem"
        }
    }

    func appendDesktopJarvisNote(userPrompt: String?, reply: String) {
        let nowMs = Int64(Date().timeIntervalSince1970 * 1000)
        if liveZeratulEnabled {
            if let userPrompt, !userPrompt.isEmpty {
                zeratulItems.append(ZeratulTranscriptItem(
                    id: "jarvis_u_\(nowMs)_\(zeratulItems.count)",
                    kind: .user,
                    title: "You",
                    text: userPrompt,
                    expanded: true,
                    expandAnim: 1.0,
                    startedAt: simClock
                ))
            }
            zeratulItems.append(ZeratulTranscriptItem(
                id: "jarvis_a_\(nowMs)_\(zeratulItems.count)",
                kind: .assistant,
                title: "JARVIS · 3D UI",
                text: reply,
                expanded: true,
                expandAnim: 1.0,
                startedAt: simClock
            ))
            isFollowingTail = true
            scrollToBottomActive = true
        } else {
            if let userPrompt, !userPrompt.isEmpty {
                cards.append(ChatStreamCard(
                    isUser: true,
                    label: "You",
                    tokens: [StyledToken(text: userPrompt, style: .sansBody, colorKind: .ink, isPill: false, isNewline: false)],
                    revealedTokens: 1,
                    tokenTimes: [simClock],
                    isStreaming: false,
                    streamStart: simClock
                ))
            }
            cards.append(ChatStreamCard(
                isUser: false,
                label: "JARVIS · 3D UI",
                tokens: [StyledToken(text: reply, style: .sansBody, colorKind: .ice, isPill: false, isNewline: false)],
                revealedTokens: 1,
                tokenTimes: [simClock],
                isStreaming: false,
                streamStart: simClock
            ))
            isFollowingTail = true
            scrollToBottomActive = true
        }
    }

    func handleJarvisFloorSlotClick(_ idx: Int) {
        let ok = cui3d_bridge_jarvis_restore_floor_slot(Int32(idx))
        if ok {
            appendDesktopJarvisNote(userPrompt: nil, reply: "Restored pane from 3D floor grid.")
        }
    }

    func handleJarvisConfirmAccept() {
        let rc = cui3d_bridge_jarvis_confirm_pending()
        appendDesktopJarvisNote(
            userPrompt: nil,
            reply: rc == Self.statusOk ? "Confirmed workspace changes." : "Nothing pending confirmation."
        )
    }

    func handleJarvisConfirmCancel() {
        _ = cui3d_bridge_jarvis_cancel_pending()
        appendDesktopJarvisNote(userPrompt: nil, reply: "Cancelled destructive workspace action.")
    }

    func handleJarvisUndoClick() {
        let ok = cui3d_bridge_jarvis_undo_last()
        appendDesktopJarvisNote(userPrompt: nil, reply: ok ? "Undid last workspace action." : "Nothing to undo.")
    }

    func handleDesktopJarvisUtteranceIfApplicable(_ raw: String) -> Bool {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return false }

        if trimmed.lowercased() == "/jarvis on" {
            cui3d_bridge_jarvis_set_enabled(true)
            let sid = String(cString: cui3d_bridge_jarvis_schema_id())
            appendDesktopJarvisNote(userPrompt: trimmed, reply: "Enabled Pure-GPU 3D JARVIS UI Navigation (\(sid)).")
            return true
        }
        if trimmed.lowercased() == "/jarvis off" {
            cui3d_bridge_jarvis_set_enabled(false)
            appendDesktopJarvisNote(userPrompt: trimmed, reply: "Disabled JARVIS UI Navigation.")
            return true
        }

        let snap = cui3d_bridge_jarvis_snapshot()
        guard snap.jarvis_enabled != 0 else { return false }

        let norm = trimmed
            .replacingOccurrences(of: "ZeroTool", with: "Zeratul", options: .caseInsensitive)
            .replacingOccurrences(of: "Zera tool", with: "Zeratul", options: .caseInsensitive)
        let lower = norm.lowercased()

        // Hard negative coding prompt guard -> passthrough to Zeratul coding agent
        let codingKeywords = ["typescript", "vitest", "compile", "refactor", "bug in", "stack trace", "sql", "function ", "implement "]
        if codingKeywords.contains(where: { lower.contains($0) }) {
            return false
        }

        if (lower == "confirm" || lower == "yes") && snap.has_pending_confirm != 0 {
            let rc = cui3d_bridge_jarvis_confirm_pending()
            appendDesktopJarvisNote(userPrompt: trimmed, reply: rc == Self.statusOk ? "Confirmed workspace changes." : "Nothing pending.")
            return true
        }
        if (lower == "cancel" || lower == "abort") && snap.has_pending_confirm != 0 {
            _ = cui3d_bridge_jarvis_cancel_pending()
            appendDesktopJarvisNote(userPrompt: trimmed, reply: "Cancelled destructive workspace action.")
            return true
        }
        if lower == "undo" || lower == "jarvis undo" {
            let ok = cui3d_bridge_jarvis_undo_last()
            appendDesktopJarvisNote(userPrompt: trimmed, reply: ok ? "Undid last workspace action." : "Nothing to undo.")
            return true
        }
        if (lower.contains("restore browser") || lower.contains("restore dog") || lower.contains("restore pane") || lower == "restore")
            && snap.floor_count > 0
        {
            let ok = cui3d_bridge_jarvis_restore_floor_slot(0)
            appendDesktopJarvisNote(userPrompt: trimmed, reply: ok ? "Restored pane from 3D floor grid." : "No minimized 3D floor pane to restore.")
            return true
        }
        if lower.contains("what can i configure") || lower.contains("configurable") || lower.contains("what's locked") {
            appendDesktopJarvisNote(
                userPrompt: trimmed,
                reply: "Configurable: voice_enabled, theme_accent (pink, amber, emerald, cyan), reduced_motion · Locked: permission_mode_default (bypassPermissions)."
            )
            return true
        }

        var ops: [cui3d_jarvis_op_t] = []
        func pushOp(_ build: (inout cui3d_jarvis_op_t) -> Void) {
            guard ops.count < 4 else { return }
            var op = cui3d_jarvis_op_t()
            build(&op)
            ops.append(op)
        }

        if lower.contains("permission_mode_default") {
            pushOp {
                $0.op = Self.uicmdOpConfigSet
                $0.key_id = Self.cfgPermissionDefault
                $0.value_code = 99
            }
        }
        if lower.contains("hand tracking") || lower.contains("hand-tracking") {
            pushOp {
                $0.op = Self.uicmdOpConfigSet
                $0.key_id = Self.cfgHandTracking
                $0.value_code = 1
            }
        }
        if lower.contains("do voice") || lower.contains("turn on voice") || lower.contains("enable voice") {
            pushOp {
                $0.op = Self.uicmdOpConfigSet
                $0.key_id = Self.cfgVoice
                $0.value_code = 1
            }
        } else if lower.contains("turn off voice") || lower.contains("disable voice") || lower.contains("stop voice") {
            pushOp {
                $0.op = Self.uicmdOpConfigSet
                $0.key_id = Self.cfgVoice
                $0.value_code = 0
            }
        }

        let asksTheme = lower.contains("make it ") || lower.contains("turn it ") || lower.contains("theme") || lower.contains("accent") || lower.contains("color") || lower == "pink" || lower == "amber" || lower == "emerald" || lower == "cyan"
        if asksTheme && lower.contains("pink") {
            pushOp {
                $0.op = Self.uicmdOpConfigSet
                $0.key_id = Self.cfgThemeAccent
                $0.value_code = 1
            }
        } else if asksTheme && lower.contains("amber") {
            pushOp {
                $0.op = Self.uicmdOpConfigSet
                $0.key_id = Self.cfgThemeAccent
                $0.value_code = 2
            }
        } else if asksTheme && lower.contains("emerald") {
            pushOp {
                $0.op = Self.uicmdOpConfigSet
                $0.key_id = Self.cfgThemeAccent
                $0.value_code = 3
            }
        } else if lower.contains("reset theme") || (asksTheme && (lower.contains("cyan") || lower.contains("default") || lower.contains("blue"))) {
            pushOp {
                $0.op = Self.uicmdOpConfigSet
                $0.key_id = Self.cfgThemeAccent
                $0.value_code = 0
            }
        }

        if lower.contains("every third pane") || lower.contains("every 3rd pane") {
            pushOp {
                $0.op = Self.uicmdOpPaneBatch
                $0.every_nth = 3
                $0.offset = 2
                $0.filter_kind = -1
                $0.filter_zone = -1
                $0.batch_sub_op = Self.uicmdOpPaneMinimize
                $0.min_mode = 0
            }
        }
        if lower.contains("new file") || lower.contains("open up a file") {
            pushOp {
                $0.op = Self.uicmdOpFileOpen
                $0.zone = 0
                $0.alias_id = -1
            }
        }
        if lower.contains("browser") {
            pushOp {
                $0.op = Self.uicmdOpPaneOpen
                $0.pane_kind = 2
                $0.zone = 1
                $0.alias_id = -2
            }
            if lower.contains("minimize") {
                let mesh: Int32 = lower.contains("dog") ? 1 : (lower.contains("orb") ? 2 : (lower.contains("cube") ? 3 : (lower.contains("robot") ? 4 : 5)))
                pushOp {
                    $0.op = Self.uicmdOpPaneMinimize
                    $0.target_id = -2
                    $0.min_mode = 1
                    $0.mesh_id = mesh
                    $0.grid_x = 0
                    $0.grid_z = 0
                }
            }
        }
        if lower.contains("blow up") || lower.contains("maximize") {
            let modelPaneId: Int32 = lower.contains("model") ? 2 : 1
            pushOp {
                $0.op = Self.uicmdOpPaneMaximize
                $0.target_id = modelPaneId
            }
        }
        if lower.contains("delete that document") || lower.contains("delete document") {
            pushOp {
                $0.op = Self.uicmdOpDocDelete
                $0.target_id = 4
                $0.confirm_flag = 1
            }
            if lower.contains("make a new one") || lower.contains("new document") {
                pushOp {
                    $0.op = Self.uicmdOpDocCreate
                    $0.zone = 2
                    $0.alias_id = -3
                }
            }
        }

        guard !ops.isEmpty else { return false }

        let rc = ops.withUnsafeBufferPointer { ptr -> Int32 in
            guard let base = ptr.baseAddress else { return 6 }
            return cui3d_bridge_jarvis_apply_ops(base, ptr.count, false)
        }
        let after = cui3d_bridge_jarvis_snapshot()
        voiceSpectrumLive = (after.voice_enabled != 0)

        let reply: String
        switch rc {
        case Self.statusOk:
            let floorSummary = after.floor_count > 0 ? " · Floor 3D: \(desktopJarvisMeshLabel(for: after.floor_objs.0.mesh_id))" : ""
            reply = "Applied \(ops.count) UI op(s) · Panes: \(after.pane_count)\(floorSummary)"
        case Self.statusRequiresConfirmation:
            reply = "Confirm document deletion in the 3D floor bar below to proceed."
        case Self.statusLockedConfig:
            reply = "Refused: permission_mode_default is locked to bypassPermissions."
        case Self.statusUnsupportedSurface:
            reply = "Refused: hand_tracking is unavailable on this surface."
        default:
            reply = "Refused workspace command (code \(rc))."
        }
        appendDesktopJarvisNote(userPrompt: trimmed, reply: reply)
        return true
    }

    func renderDesktopJarvisFloorDock(
        dockX: Float,
        dockTop: Float,
        dockW: Float,
        fullClip: SIMD4<Float>,
        cCard: SIMD4<Float>,
        cWell: SIMD4<Float>,
        cBtn: SIMD4<Float>,
        cBtnPrim: SIMD4<Float>,
        cInk: SIMD4<Float>,
        cMuted: SIMD4<Float>,
        cWarn: SIMD4<Float>,
        pushSlab: (Float, Float, Float, Float, SIMD4<Float>, SIMD4<Float>, SIMD4<Float>, Float, Float, Float, Float, Float, Float, Float) -> Void,
        pushText: (String, Float, Float, Cui3dGlyphAtlas.Style, SIMD4<Float>, SIMD4<Float>) -> Void,
        registerHit: (HitTarget, Float, Float, Float, Float, NSAccessibility.Role, String) -> Void
    ) {
        guard shouldShowDesktopJarvisDock else { return }
        let snap = cui3d_bridge_jarvis_snapshot()
        let accent = SIMD4<Float>(snap.accent_r, snap.accent_g, snap.accent_b, 1.0)
        var curY = dockTop

        // 1-step Destructive Confirmation Bar
        if snap.has_pending_confirm != 0 {
            pushSlab(dockX, curY, dockW, 34, fullClip, cCard, cWarn, 10, 0.85, 0, 1, 0, 0.55, 0.72)
            pushText("○ Confirm delete document", dockX + 14, curY + 21.5, .sansSmall, cInk, fullClip)

            let acceptX = dockX + dockW - 148
            pushSlab(acceptX, curY + 4, 68, 26, fullClip, cBtnPrim, accent, 8, 0.85, 0, 2, 0, 0.65, 0.72)
            pushText("Confirm", acceptX + 10, curY + 21, .sansSmall, cInk, fullClip)
            registerHit(.jarvisConfirmAccept, acceptX, curY + 4, 68, 26, .button, "Confirm workspace action")

            let cancelX = dockX + dockW - 72
            pushSlab(cancelX, curY + 4, 62, 26, fullClip, cBtn, cMuted, 8, 0.85, 0, 2, 0, 0.32, 0.72)
            pushText("Cancel", cancelX + 10, curY + 21, .sansSmall, cMuted, fullClip)
            registerHit(.jarvisConfirmCancel, cancelX, curY + 4, 62, 26, .button, "Cancel workspace action")

            curY += 40
        }

        // Pure-GPU 3D Floor Grid Dock
        let gridH: Float = 118
        pushSlab(dockX, curY, dockW, gridH, fullClip, SIMD4<Float>(0.008, 0.009, 0.012, 0.96), accent, 14, 0.85, 0, 1, 0, 0.48, 0.72)

        let voiceBadge = snap.voice_enabled != 0 ? ", Voice On" : ""
        pushText("● 3D Floor grid · \(snap.pane_count) panes\(voiceBadge)", dockX + 14, curY + 21, .sansSmall, accent, fullClip)

        if snap.can_undo != 0 {
            let undoX = dockX + dockW - 64
            pushSlab(undoX, curY + 6, 52, 22, fullClip, cBtn, accent, 7, 0.85, 0, 2, 0, 0.42, 0.72)
            pushText("Undo", undoX + 11, curY + 20.5, .sansSmall, cInk, fullClip)
            registerHit(.jarvisUndo, undoX, curY + 6, 52, 22, .button, "Undo last JARVIS UI command")
        }

        // Perspective 3D floor grid horizon lines
        let lineCol = SIMD4<Float>(accent.x, accent.y, accent.z, 0.18)
        pushSlab(dockX + 24, curY + 46, dockW - 48, 1, fullClip, lineCol, accent, 0, 0, 0, 6, 0, 0, 0)
        pushSlab(dockX + 14, curY + 72, dockW - 28, 1, fullClip, lineCol, accent, 0, 0, 0, 6, 0, 0, 0)
        pushSlab(dockX + 8, curY + 102, dockW - 16, 1, fullClip, lineCol, accent, 0, 0, 0, 6, 0, 0, 0)

        let panesTuple = [
            snap.panes.0, snap.panes.1, snap.panes.2, snap.panes.3,
            snap.panes.4, snap.panes.5, snap.panes.6, snap.panes.7
        ]
        let floorTuple = [
            snap.floor_objs.0, snap.floor_objs.1, snap.floor_objs.2,
            snap.floor_objs.3, snap.floor_objs.4, snap.floor_objs.5
        ]

        // Render active pane chips along top-right/left strip
        var chipX = dockX + 14
        let chipY = curY + 30
        let pCount = Int(min(6, snap.pane_count))
        for i in 0..<pCount {
            let p = panesTuple[i]
            if p.state == 3 { continue }
            let title = desktopJarvisPaneTitle(for: p)
            let badge = p.state == 1 ? "▲ \(title)" : "○ \(title)"
            let bw = min(132, atlas.measureWidth(badge, style: .monoStat) + 18)
            if chipX + bw > dockX + dockW - 76 { break }
            pushSlab(chipX, chipY, bw, 20, fullClip, cWell, p.state == 1 ? accent : cMuted, 6, 0.7, 0, 6, 0, p.state == 1 ? 0.65 : 0.25, 0)
            pushText(badge, chipX + 8, chipY + 13.5, .monoStat, p.state == 1 ? accent : cInk, fullClip)
            chipX += bw + 6
        }

        // Render floor-docked 3D minimizable pane objects (`dog`, `orb`, `cube`, `robot`, `totem`)
        if snap.floor_count > 0 {
            let fCount = Int(min(6, snap.floor_count))
            let cardW: Float = 152
            let gapW: Float = 10
            let totalW = Float(fCount) * cardW + Float(max(0, fCount - 1)) * gapW
            let startX = dockX + (dockW - totalW) * 0.5
            let fy = curY + 56
            for i in 0..<fCount {
                let f = floorTuple[i]
                let fx = startX + Float(i) * (cardW + gapW)
                let mName = desktopJarvisMeshLabel(for: f.mesh_id)
                pushSlab(fx, fy, cardW, 54, fullClip, cWell, accent, 12, 0.9, 0, 2, 0, 0.80, 0.72)

                // Stylized 3D wireframe silhouette on the floor grid (e.g. 3D dog torso + head + tail + legs)
                let gx = fx + 12
                let gy = fy + 16
                if f.mesh_id == 1 {
                    // 3D wireframe dog silhouette
                    pushSlab(gx + 6, gy + 8, 18, 7, fullClip, accent, accent, 2, 0, 0, 6, 0, 0, 0)   // torso
                    pushSlab(gx + 22, gy + 2, 7, 7, fullClip, accent, accent, 2, 0, 0, 6, 0, 0, 0)   // head
                    pushSlab(gx + 27, gy + 5, 4, 3, fullClip, accent, accent, 1, 0, 0, 6, 0, 0, 0)   // snout
                    pushSlab(gx + 2, gy + 5, 5, 2, fullClip, accent, accent, 1, 0, 0, 6, 0, 0, 0)    // tail
                    pushSlab(gx + 8, gy + 15, 2.5, 7, fullClip, accent, accent, 1, 0, 0, 6, 0, 0, 0) // back leg
                    pushSlab(gx + 19, gy + 15, 2.5, 7, fullClip, accent, accent, 1, 0, 0, 6, 0, 0, 0)// front leg
                } else {
                    pushSlab(gx + 8, gy + 4, 16, 16, fullClip, cWell, accent, 8, 0.85, 0, 3, 0, -1, 1.0)
                }

                pushText("3D \(mName)", fx + 48, fy + 22, .sansBold, cInk, fullClip)
                pushText("Click to restore", fx + 48, fy + 40, .sansSmall, accent, fullClip)
                registerHit(.jarvisFloorSlot(i), fx, fy, cardW, 54, .button, "Restore 3D \(mName) pane")
            }
        }
    }
}
