import Foundation
import QuartzCore
import UIKit

// MARK: - #15092 Pure-GPU 3D JARVIS UI Navigation & Minimizable Floor-Grid Support

extension PureGpuZeratulViewController {

    private static let uicmdOpConfigSet: Int32 = 1
    private static let uicmdOpConfigExplain: Int32 = 2
    private static let uicmdOpPaneOpen: Int32 = 3
    private static let uicmdOpPaneBatch: Int32 = 4
    private static let uicmdOpPaneMove: Int32 = 5
    private static let uicmdOpPaneMaximize: Int32 = 6
    private static let uicmdOpPaneRestore: Int32 = 7
    private static let uicmdOpPaneMinimize: Int32 = 8
    private static let uicmdOpFileOpen: Int32 = 10
    private static let uicmdOpDocCreate: Int32 = 11
    private static let uicmdOpDocDelete: Int32 = 12
    private static let uicmdOpAssetSpawn3d: Int32 = 13

    private static let cfgVoice: Int32 = 1
    private static let cfgHandTracking: Int32 = 2
    private static let cfgThemeAccent: Int32 = 3
    private static let cfgReducedMotion: Int32 = 4
    private static let cfgPermissionDefault: Int32 = 5

    private static let statusOk: Int32 = 0
    private static let statusLockedConfig: Int32 = 1
    private static let statusUnsupportedSurface: Int32 = 2
    private static let statusRequiresConfirmation: Int32 = 3

    func bootstrapJarvisIfConfigured() {
        let env = ProcessInfo.processInfo.environment
        let flag = (env["OA_UI_JARVIS_ENABLED"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let disabled = flag == "0" || flag == "false" || flag == "off"
        let enabled = !disabled || env["PSIONIC_JARVIS_BOOT_UTTERANCES"] != nil
        cui3d_bridge_jarvis_reset(enabled)

        #if DEBUG
        if let bootScript = env["PSIONIC_JARVIS_BOOT_UTTERANCES"]?.trimmingCharacters(in: .whitespacesAndNewlines),
           !bootScript.isEmpty
        {
            Task { @MainActor in
                try? await Task.sleep(nanoseconds: 150_000_000)
                let steps = bootScript.split(separator: "|").map { String($0).trimmingCharacters(in: .whitespacesAndNewlines) }
                for step in steps where !step.isEmpty {
                    if step == "TAP_FLOOR_0" {
                        _ = cui3d_bridge_jarvis_restore_floor_slot(0)
                        self.appendJarvisSystemNote("Restored Browser pane from 3D floor grid.")
                    } else if step == "TAP_CONFIRM" {
                        let rc = cui3d_bridge_jarvis_confirm_pending()
                        if rc == Self.statusOk {
                            self.appendJarvisSystemNote("Confirmed: maximized PQ4A Model, replaced Notes.md")
                        }
                    } else {
                        _ = await self.handleJarvisUtteranceIfApplicable(step)
                    }
                    self.wakeRenderLoop()
                }
                self.writeSimulatorJarvisReceiptIfRequested()
            }
        }
        #endif
    }

    var activeJarvisAccentColor: SIMD4<Float> {
        let snap = cui3d_bridge_jarvis_snapshot()
        guard snap.jarvis_enabled != 0 && snap.accent_code != 0 else { return cAccent }
        return SIMD4<Float>(snap.accent_r, snap.accent_g, snap.accent_b, 1.0)
    }

    var shouldShowJarvisFloorDock: Bool {
        let snap = cui3d_bridge_jarvis_snapshot()
        guard snap.jarvis_enabled != 0 else { return false }
        return snap.floor_count > 0
            || snap.has_pending_confirm != 0
            || snap.can_undo != 0
            || snap.accent_code != 0
            || snap.pane_count != 4
    }

    var currentJarvisDockHeightPt: Float {
        guard shouldShowJarvisFloorDock else { return 0 }
        let snap = cui3d_bridge_jarvis_snapshot()
        return snap.has_pending_confirm != 0 ? 156.0 : 118.0
    }

    func appendJarvisSystemNote(_ text: String) {
        nodes.append(TranscriptNode(
            id: "jarvis_\(Int64(Date().timeIntervalSince1970 * 1000))_\(nodes.count)",
            kind: .system,
            text: text
        ))
        isFollowingTail = true
        scrollToBottomActive = true
        wakeRenderLoop()
    }

    private func paneTitle(for pane: cui3d_jarvis_pane_t) -> String {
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

    private func meshLabel(for meshId: Int32) -> String {
        switch meshId {
        case 1: return "dog"
        case 2: return "orb"
        case 3: return "cube"
        case 4: return "robot"
        default: return "totem"
        }
    }

    func handleJarvisUtteranceIfApplicable(_ raw: String) async -> Bool {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return false }

        if trimmed.lowercased() == "/jarvis on" {
            cui3d_bridge_jarvis_set_enabled(true)
            let sid = String(cString: cui3d_bridge_jarvis_schema_id())
            appendJarvisSystemNote("Enabled Pure-GPU 3D JARVIS UI Navigation (\(sid)).")
            return true
        }
        if trimmed.lowercased() == "/jarvis off" {
            cui3d_bridge_jarvis_set_enabled(false)
            appendJarvisSystemNote("Disabled JARVIS UI Navigation.")
            return true
        }

        let snap = cui3d_bridge_jarvis_snapshot()
        guard snap.jarvis_enabled != 0 else { return false }

        let norm = trimmed
            .replacingOccurrences(of: "ZeroTool", with: "Zeratul", options: .caseInsensitive)
            .replacingOccurrences(of: "Zera tool", with: "Zeratul", options: .caseInsensitive)
        let lower = norm.lowercased()

        // Hard negative coding prompt guard -> passthrough to Zeratul agent
        let codingKeywords = ["typescript", "vitest", "compile", "refactor", "bug in", "stack trace", "sql", "function ", "implement "]
        if codingKeywords.contains(where: { lower.contains($0) }) {
            return false
        }

        if (lower == "confirm" || lower == "yes") && snap.has_pending_confirm != 0 {
            let rc = cui3d_bridge_jarvis_confirm_pending()
            appendJarvisSystemNote(rc == Self.statusOk ? "Confirmed workspace changes." : "Nothing pending.")
            return true
        }
        if (lower == "cancel" || lower == "abort") && snap.has_pending_confirm != 0 {
            _ = cui3d_bridge_jarvis_cancel_pending()
            appendJarvisSystemNote("Cancelled destructive workspace action.")
            return true
        }
        if lower == "undo" || lower == "jarvis undo" {
            let ok = cui3d_bridge_jarvis_undo_last()
            appendJarvisSystemNote(ok ? "Undid last workspace action." : "Nothing to undo.")
            return true
        }
        if (lower.contains("restore browser") || lower.contains("restore dog") || lower.contains("restore pane") || lower == "restore")
            && snap.floor_count > 0
        {
            let ok = cui3d_bridge_jarvis_restore_floor_slot(0)
            appendJarvisSystemNote(ok ? "Restored pane from 3D floor grid." : "No minimized 3D floor pane to restore.")
            return true
        }

        if lower.contains("what can i configure") || lower.contains("configurable") || lower.contains("what's locked") {
            appendJarvisSystemNote("Configurable: voice_enabled, theme_accent, reduced_motion · Locked: permission_mode_default (bypassPermissions)")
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

        nodes.append(TranscriptNode(
            id: "jarvis_usr_\(Int64(Date().timeIntervalSince1970 * 1000))_\(nodes.count)",
            kind: .user,
            text: trimmed
        ))

        let rc = ops.withUnsafeBufferPointer { ptr -> Int32 in
            guard let base = ptr.baseAddress else { return 6 }
            return cui3d_bridge_jarvis_apply_ops(base, ptr.count, false)
        }

        let after = cui3d_bridge_jarvis_snapshot()
        if after.voice_enabled != 0 && !voiceModePinned {
            voiceModePinned = true
        } else if after.voice_enabled == 0 && lower.contains("voice") {
            voiceModePinned = false
        }

        switch rc {
        case Self.statusOk:
            let floorSummary = after.floor_count > 0 ? ", floor 3D \(meshLabel(for: after.floor_objs.0.mesh_id))" : ""
            appendJarvisSystemNote("Applied \(ops.count) UI op(s) · Panes: \(after.pane_count)\(floorSummary)")
        case Self.statusRequiresConfirmation:
            appendJarvisSystemNote("Confirm document deletion below to proceed.")
        case Self.statusLockedConfig:
            appendJarvisSystemNote("Refused: permission_mode_default is locked to bypassPermissions.")
        case Self.statusUnsupportedSurface:
            appendJarvisSystemNote("Refused: hand_tracking is unavailable on mobile_3d.")
        default:
            appendJarvisSystemNote("Refused workspace command (code \(rc)).")
        }
        return true
    }

    func renderJarvisPureGpuFloorDock(
        vw: Float,
        dockTop: Float,
        fullClip: SIMD4<Float>,
        atlas: Cui3dGlyphAtlas,
        pushSlab: (Float, Float, Float, Float, SIMD4<Float>, SIMD4<Float>, SIMD4<Float>, Float, Float, Float, Float, Float, Float, Float, Float) -> Void,
        pushText: (String, Float, Float, Cui3dGlyphAtlas.Style, SIMD4<Float>, SIMD4<Float>) -> Void
    ) {
        hitJarvisFloorRects.removeAll(keepingCapacity: true)
        hitJarvisConfirmAcceptRect = .zero
        hitJarvisConfirmCancelRect = .zero
        hitJarvisUndoRect = .zero

        let snap = cui3d_bridge_jarvis_snapshot()
        guard shouldShowJarvisFloorDock else { return }

        let accent = SIMD4<Float>(snap.accent_r, snap.accent_g, snap.accent_b, 1.0)
        var curY = dockTop
        let cardX: Float = 16
        let fullW = max(220, vw - 32)

        // Optional 1-tap Destructive Safety Confirmation Strip (Darklit v2: <= 3w buttons, 0 ALL-CAPS)
        if snap.has_pending_confirm != 0 {
            pushSlab(cardX, curY, fullW, 34, fullClip, cCard, cWarn, 10, 0.85, 0, 1, 0, 0, 0.55, 0.72)
            pushText("○ Confirm delete", cardX + 12, curY + 22, .sansSmall, cInk, fullClip)

            let acceptX = cardX + fullW - 142
            pushSlab(acceptX, curY + 4, 66, 26, fullClip, cBtnPrim, accent, 8, 0.85, 0, 2, 0, 0, 0.65, 0.72)
            pushText("Confirm", acceptX + 9, curY + 21.5, .sansSmall, cInk, fullClip)
            hitJarvisConfirmAcceptRect = CGRect(x: CGFloat(acceptX), y: CGFloat(curY + 4), width: 66, height: 26)

            let cancelX = cardX + fullW - 70
            pushSlab(cancelX, curY + 4, 62, 26, fullClip, cBtn, cMuted, 8, 0.85, 0, 2, 0, 0, 0.32, 0.72)
            pushText("Cancel", cancelX + 10, curY + 21.5, .sansSmall, cMuted, fullClip)
            hitJarvisConfirmCancelRect = CGRect(x: CGFloat(cancelX), y: CGFloat(curY + 4), width: 62, height: 26)

            curY += 38
        }

        // Pure-GPU 3D Floor Grid Dock (#000000 void ground + active panes + 3D floor-docked objects)
        let gridH: Float = 108
        pushSlab(cardX, curY, fullW, gridH, fullClip, SIMD4<Float>(0, 0, 0, 0.96), accent, 14, 0.85, 0, 1, 0, 0, 0.44, 0.72)

        // Header: Ring state + active panes count + Undo pill (< 2 mid-dots per string)
        let voiceBadge = snap.voice_enabled != 0 ? ", Voice On" : ""
        pushText("● Floor grid · \(snap.pane_count) panes\(voiceBadge)", cardX + 12, curY + 20, .sansSmall, accent, fullClip)

        if snap.can_undo != 0 {
            let undoX = cardX + fullW - 58
            pushSlab(undoX, curY + 5, 48, 22, fullClip, cBtn, cMuted, 7, 0.85, 0, 2, 0, 0, 0.34, 0.72)
            pushText("Undo", undoX + 9, curY + 20, .sansSmall, cInk, fullClip)
            hitJarvisUndoRect = CGRect(x: CGFloat(undoX), y: CGFloat(curY + 5), width: 48, height: 22)
        }

        // Subtle perspective horizon lines inside the Pure-GPU 3D floor dock
        let lineCol = SIMD4<Float>(accent.x, accent.y, accent.z, 0.14)
        pushSlab(cardX + 10, curY + 44, fullW - 20, 1, fullClip, lineCol, accent, 0, 0, 0, 6, 0, 0, 0, 0)
        pushSlab(cardX + 6, curY + 68, fullW - 12, 1, fullClip, lineCol, accent, 0, 0, 0, 6, 0, 0, 0, 0)
        pushSlab(cardX + 4, curY + 94, fullW - 8, 1, fullClip, lineCol, accent, 0, 0, 0, 6, 0, 0, 0, 0)

        // Active maximized indicator or floor-docked 3D object totems (`dog`, `orb`, `cube`, `robot`, `totem`)
        let panesTuple = [
            snap.panes.0, snap.panes.1, snap.panes.2, snap.panes.3,
            snap.panes.4, snap.panes.5, snap.panes.6, snap.panes.7
        ]
        let floorTuple = [
            snap.floor_objs.0, snap.floor_objs.1, snap.floor_objs.2,
            snap.floor_objs.3, snap.floor_objs.4, snap.floor_objs.5
        ]

        if snap.floor_count > 0 {
            let fCount = Int(min(6, snap.floor_count))
            let cardW: Float = 112
            let gapW: Float = 8
            for i in 0..<fCount {
                let f = floorTuple[i]
                let fx = cui3d_bridge_jarvis_floor_card_x(Int32(i), Int32(fCount), vw, cardW, gapW)
                let fy = curY + 34
                pushSlab(fx, fy, cardW, 64, fullClip, cWell, accent, 12, 0.9, 0, 2, 0, 0, 0.78, 0.72)
                // 3D floor ring + dog/totem silhouette glyph
                pushSlab(fx + 10, fy + 12, 14, 14, fullClip, cWell, accent, 7, 0.85, 0, 3, 0, 0, -1, 1.0)
                let mName = meshLabel(for: f.mesh_id)
                pushText("3D \(mName)", fx + 30, fy + 24, .sansBold, cInk, fullClip)
                pushText("Tap to restore", fx + 12, fy + 48, .sansSmall, accent, fullClip)
                hitJarvisFloorRects.append((i, CGRect(x: CGFloat(fx), y: CGFloat(fy), width: CGFloat(cardW), height: 64)))
            }
        } else {
            // Render compact active 3D pane chips along the floor stage
            var px = cardX + 12
            let py = curY + 52
            let pCount = Int(min(4, snap.pane_count))
            for i in 0..<pCount {
                let p = panesTuple[i]
                if p.state == 3 { continue }
                let title = paneTitle(for: p)
                let badge = p.state == 1 ? "▲ \(title)" : "○ \(title)"
                let w = min(110, atlas.measureWidth(badge, style: .sansSmall) + 20)
                if px + w > cardX + fullW - 8 { break }
                let isMax = (p.state == 1)
                pushSlab(px, py, w, 34, fullClip, cWell, isMax ? accent : cMuted, 9, 0.85, 0, 1, 0, 0, isMax ? 0.72 : 0.24, 0.72)
                pushText(badge, px + 10, py + 22, .sansSmall, isMax ? accent : cInk, fullClip)
                px += w + 6
            }
        }
    }

    #if DEBUG
    private func writeSimulatorJarvisReceiptIfRequested() {
        guard let outPath = ProcessInfo.processInfo.environment["PSIONIC_JARVIS_RECEIPT_PATH"],
              !outPath.isEmpty
        else { return }
        let snap = cui3d_bridge_jarvis_snapshot()
        let dict: [String: Any] = [
            "schema": String(cString: cui3d_bridge_jarvis_schema_id()),
            "surface": "mobile_3d",
            "pure_gpu_mtkview_only": true,
            "jarvis_enabled": snap.jarvis_enabled != 0,
            "voice_enabled": snap.voice_enabled != 0,
            "accent_code": snap.accent_code,
            "has_pending_confirm": snap.has_pending_confirm != 0,
            "pane_count": snap.pane_count,
            "floor_count": snap.floor_count,
            "first_floor_mesh_id": snap.floor_objs.0.mesh_id,
            "model_pane_state": snap.panes.1.state
        ]
        if let data = try? JSONSerialization.data(withJSONObject: dict, options: [.prettyPrinted]) {
            try? data.write(to: URL(fileURLWithPath: outPath))
        }
    }
    #endif
}
