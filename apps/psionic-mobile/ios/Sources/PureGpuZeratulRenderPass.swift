import Foundation
import Metal
import MetalKit
import UIKit

// MARK: - MTKViewDelegate, Fenwick VList Render Pass & VoiceOver Overlay (`PureGpuZeratulViewController`)

extension PureGpuZeratulViewController {
    func mtkView(_ view: MTKView, drawableSizeWillChange size: CGSize) {}

    func stepSpring(_ p: inout Float, _ v: inout Float, target: Float, k: Float = 320, c: Float = 28, dt: Float) {
        let r = cui3d_bridge_spring_step(p, v, target, k, c, dt)
        p = r.pos; v = r.vel
    }

    func syncFenwickHeights(fullW: Float, gap: Float) -> (activeCount: Int, nodeCap: Int, showWaitCard: Bool, totalHeightPt: Float) {
        let nodeCap = min(nodes.count, Self.fenwickCapacity - 32)
        for i in 0..<nodeCap {
            let w = (nodes[i].kind == .user) ? min(fullW * 0.82, fullW - 28) : fullW
            ensureLayout(&nodes[i], cardW: w)
            let hPx = Int64(ceil(nodes[i].height + gap))
            if fenwickHeights[i + 1] != hPx {
                cui3d_bridge_zeratul_fenwick_set_height(
                    &fenwickTree,
                    fenwickTree.count,
                    &fenwickHeights,
                    fenwickHeights.count,
                    Int64(i + 1),
                    hPx
                )
            }
            let kindCode: UInt32
            switch nodes[i].kind {
            case .user: kindCode = CUI3D_ZTURN_USER
            case .assistant, .system: kindCode = CUI3D_ZTURN_ASSISTANT
            case .thinking, .tool: kindCode = CUI3D_ZTURN_TOOL_BURST
            case .diff: kindCode = CUI3D_ZTURN_DIFF_CARD
            case .error: kindCode = CUI3D_ZTURN_ERROR_CARD
            }
            coaxTurnItems[i] = cui3d_zeratul_turn_item_t(
                kind: kindCode,
                expanded: (nodes[i].expanded || nodes[i].streaming) ? 1 : 0,
                burst_count: UInt32(max(1, nodes[i].burstCount)),
                diff_added: UInt32(max(0, nodes[i].diffAdded)),
                diff_removed: UInt32(max(0, nodes[i].diffRemoved)),
                approval_state: CUI3D_ZAPPROVAL_PENDING,
                base_height_px: UInt32(max(36, Int(ceil(nodes[i].height)))),
                pad0: 0,
                turn_id: UInt64(i + 1)
            )
        }
        let hasActiveStream = nodes.contains(where: {
            ($0.kind == .assistant || $0.kind == .thinking) && $0.streaming && !$0.text.isEmpty
        })
        let showWaitCard = (sessionStatus == "running" && !hasActiveStream)
        var cursor = nodeCap
        if showWaitCard && cursor < Self.fenwickCapacity {
            if fenwickHeights[cursor + 1] != 54 {
                cui3d_bridge_zeratul_fenwick_set_height(&fenwickTree, fenwickTree.count, &fenwickHeights, fenwickHeights.count, Int64(cursor + 1), 54)
            }
            cursor += 1
        }
        for apr in approvals where cursor < Self.fenwickCapacity {
            if fenwickHeights[cursor + 1] != 120 {
                cui3d_bridge_zeratul_fenwick_set_height(&fenwickTree, fenwickTree.count, &fenwickHeights, fenwickHeights.count, Int64(cursor + 1), 120)
            }
            coaxTurnItems[cursor] = cui3d_zeratul_turn_item_t(
                kind: CUI3D_ZTURN_APPROVAL_CARD,
                expanded: 0,
                burst_count: 1,
                diff_added: 0,
                diff_removed: 0,
                approval_state: apr.broker.state,
                base_height_px: 110,
                pad0: 0,
                turn_id: apr.numericId
            )
            cursor += 1
        }
        if cursor < fenwickSyncedCount {
            for idx1 in (cursor + 1)...fenwickSyncedCount where fenwickHeights[idx1] != 0 {
                cui3d_bridge_zeratul_fenwick_set_height(&fenwickTree, fenwickTree.count, &fenwickHeights, fenwickHeights.count, Int64(idx1), 0)
            }
        }
        fenwickSyncedCount = cursor
        let totalPx = cursor == 0
            ? Int64(0)
            : cui3d_bridge_zeratul_fenwick_prefix(&fenwickTree, fenwickTree.count, Int64(cursor), Int64(cursor))
        return (cursor, nodeCap, showWaitCard, Float(totalPx))
    }

    func draw(in mtkView: MTKView) {
        guard let queue = commandQueue,
              let sceneHost,
              let atlas,
              let bgPipeline,
              let slabPipeline,
              let glyphPipeline,
              let slabBuffer,
              let glyphBuffer,
              let rpd = mtkView.currentRenderPassDescriptor,
              let drawable = mtkView.currentDrawable,
              let cmd = sceneHost.drainGate.beginCommandBuffer(from: queue),
              let enc = cmd.makeRenderCommandEncoder(descriptor: rpd)
        else { return }

        let now = CACurrentMediaTime()
        let dt = Float(max(min(now - lastFrameTime, 0.05), 0.001))
        lastFrameTime = now
        let elapsed = Float(now - startTime)
        let vw = Float(max(view.bounds.width, 1))
        let vh = Float(max(view.bounds.height, 1))
        let dpr = Float(atlas.dpr)
        let topSafe = Float(max(view.safeAreaInsets.top, 44))
        let bottomSafe = Float(max(view.safeAreaInsets.bottom, 12))
        let kb = Float(keyboardHeight)

        let showVoiceCard = (voiceModePinned || isVoiceDictating)
        stepSpring(&menuAnim, &menuVel, target: menuOpen ? 1 : 0, k: 280, c: 28, dt: dt)
        stepSpring(&modelsAnim, &modelsVel, target: modelsSheetOpen ? 1 : 0, k: 290, c: 28, dt: dt)
        stepSpring(&gymAnim, &gymVel, target: zealotGymSheetOpen ? 1 : 0, k: 290, c: 28, dt: dt)
        stepSpring(&voiceCallAnim, &voiceCallVel, target: voiceCallOpen ? 1 : 0, k: 300, c: 30, dt: dt)
        stepSpring(&voiceCardAnim, &voiceCardVel, target: showVoiceCard ? 1 : 0, k: 300, c: 28, dt: dt)
        stepSpring(&pressVoiceModeHdr, &pressVoiceModeHdrV, target: pressVoiceModeHdrT, dt: dt)
        stepSpring(&pressNew, &pressNewV, target: pressNewT, dt: dt)
        stepSpring(&pressMenu, &pressMenuV, target: pressMenuT, dt: dt)
        stepSpring(&pressSend, &pressSendV, target: pressSendT, dt: dt)
        stepSpring(&pressMic, &pressMicV, target: pressMicT, dt: dt)
        stepSpring(&pressVoiceCancel, &pressVoiceCancelV, target: pressVoiceCancelT, dt: dt)
        stepSpring(&pressVoiceDone, &pressVoiceDoneV, target: pressVoiceDoneT, dt: dt)
        stepSpring(&pressUndo, &pressUndoV, target: pressUndoT, dt: dt)
        stepSpring(&pressLatest, &pressLatestV, target: pressLatestT, dt: dt)
        var anyNodeSpringAnimating = false
        for i in nodes.indices {
            if nodes[i].kind == .thinking || nodes[i].kind == .tool || nodes[i].kind == .diff {
                let tgt: Float = (nodes[i].expanded || nodes[i].streaming) ? 1.0 : 0.0
                if abs(nodes[i].expandAnim - tgt) > 0.002 || abs(nodes[i].expandVel) > 0.005 {
                    var pos = nodes[i].expandAnim
                    var vel = nodes[i].expandVel
                    stepSpring(&pos, &vel, target: tgt, k: 260, c: 32.5, dt: dt)
                    if abs(pos - tgt) <= 0.002 && abs(vel) <= 0.005 {
                        nodes[i].expandAnim = tgt
                        nodes[i].expandVel = 0
                    } else {
                        nodes[i].expandAnim = pos
                        nodes[i].expandVel = vel
                        anyNodeSpringAnimating = true
                    }
                }
            }
            if nodes[i].kind == .assistant {
                let iTgt: Float = nodes[i].infoExpanded ? 1.0 : 0.0
                if abs(nodes[i].infoExpandAnim - iTgt) > 0.002 || abs(nodes[i].infoExpandVel) > 0.005 {
                    var pos = nodes[i].infoExpandAnim
                    var vel = nodes[i].infoExpandVel
                    stepSpring(&pos, &vel, target: iTgt, k: 260, c: 32.5, dt: dt)
                    if abs(pos - iTgt) <= 0.002 && abs(vel) <= 0.005 {
                        nodes[i].infoExpandAnim = iTgt
                        nodes[i].infoExpandVel = 0
                    } else {
                        nodes[i].infoExpandAnim = pos
                        nodes[i].infoExpandVel = vel
                        anyNodeSpringAnimating = true
                    }
                }
            }
        }
        for b in 0..<16 {
            let tgt: Float
            if voiceState == "transcribing" || voiceState == "opening" {
                tgt = 0.28 + 0.35 * (0.5 + 0.5 * sin(elapsed * 8.5 + Float(b) * 0.48))
            } else if voiceState == "listening" {
                let live = voiceBarsTarget[b]
                tgt = live > 0.02 ? live : (0.14 + 0.14 * (0.5 + 0.5 * sin(elapsed * 5.2 + Float(b) * 0.55)))
            } else {
                tgt = 0
            }
            voiceBarsSmooth[b] += (tgt - voiceBarsSmooth[b]) * min(dt * 18.0, 1.0)
        }
        if let snap = undoSnapshot, now >= snap.expiresAt {
            undoSnapshot = nil
            dictationUndoState.active = 0
        }

        let slabPtr = slabBuffer.contents().bindMemory(to: SlabInstance.self, capacity: maxSlabs)
        let glyphPtr = glyphBuffer.contents().bindMemory(to: GlyphInstance.self, capacity: maxGlyphs)
        let cjkPtr = cjkGlyphBuffer?.contents().bindMemory(to: cui3d_glyph_quad_t.self, capacity: maxCjkGlyphs)
        var sCount = 0
        var gCount = 0
        var cjkCount = 0

        let fullClip = SIMD4<Float>(0, 0, vw, vh)
        let headerBottom = topSafe + 52
        let hasDraftText = !composerText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        let estInpW = CGFloat(vw - ((hasDraftText && sessionStatus != "running") ? 132 : 86))
        let compLines = currentComposerLineCount(maxWidthPt: estInpW)
        let compHeightPt = cui3d_bridge_zeratul_composer_height_pt(compLines)
        let composerTop = vh - (kb > 0 ? kb + 6 : bottomSafe + 6) - compHeightPt
        let voiceCardH: Float = 92
        let voiceDockOffset: Float = voiceCardAnim * (voiceCardH + 10)
        let jarvisDockH: Float = currentJarvisDockHeightPt
        let scrollClip = SIMD4<Float>(0, headerBottom, vw, composerTop - 8 - voiceDockOffset - jarvisDockH)
        let scrollVisH = max(scrollClip.w - scrollClip.y, 120)

        @inline(__always) func pushSlab(
            x: Float, y: Float, w: Float, h: Float,
            clip: SIMD4<Float>, fill: SIMD4<Float>, accent: SIMD4<Float>,
            radius: Float = 14, bevel: Float = 0.85, press: Float = 0,
            kind: Float = 0, morph: Float = 0, sheen: Float = 0, border: Float = -1, ringProg: Float = 0.72
        ) {
            guard sCount < maxSlabs else { return }
            slabPtr[sCount] = SlabInstance(
                rect: SIMD4<Float>(x, y, w, h), clipRect: clip,
                fillColor: fill, accentColor: accent,
                params: SIMD4<Float>(radius, bevel, press, kind),
                extra: SIMD4<Float>(morph, sheen, border, ringProg)
            )
            sCount += 1
        }

        @inline(__always) func pushCjkScalar(
            _ sc: Unicode.Scalar, x: Float, baselineY: Float, color: SIMD4<Float>, clip: SIMD4<Float>
        ) -> Float {
            guard let cjkPtr, cjkCount < maxCjkGlyphs,
                  let tile = sceneHost.glyphAtlas.lookupOrPackRun(text: String(sc), isMono: false, sizePt: 14.5, dpr: CGFloat(dpr))
            else { return 14.5 }
            cjkPtr[cjkCount] = sceneHost.glyphAtlas.makeShiftedGlyphQuad(
                tile: tile,
                originPt: CGPoint(x: CGFloat(x), y: CGFloat(baselineY - Float(tile.sizePt.height) + 4.0)),
                shiftPt: .zero,
                dpr: dpr,
                color: color,
                clipRectPt: CGRect(x: CGFloat(clip.x), y: CGFloat(clip.y), width: CGFloat(max(1, clip.z - clip.x)), height: CGFloat(max(1, clip.w - clip.y)))
            )
            cjkCount += 1
            return Float(tile.sizePt.width)
        }

        @inline(__always) func pushText(
            _ text: String, x: Float, baselineY: Float,
            style: Cui3dGlyphAtlas.Style, color: SIMD4<Float>, clip: SIMD4<Float>
        ) {
            let sy = (baselineY * dpr).rounded() / dpr
            var cx = x
            for sc in text.unicodeScalars {
                let e = atlas.entry(for: sc, style: style)
                if e.sizePt.x > 0 && gCount < maxGlyphs {
                    let gx = ((cx + e.bearingPt.x) * dpr).rounded() / dpr
                    let gy = sy - e.bearingPt.y
                    glyphPtr[gCount] = GlyphInstance(
                        dstRect: SIMD4<Float>(gx, gy, e.sizePt.x, e.sizePt.y),
                        uvRect: e.uvRect, color: color, clipRect: clip
                    )
                    gCount += 1
                    cx += e.advancePt
                } else if sc.value > 0x24F {
                    cx += pushCjkScalar(sc, x: cx, baselineY: sy, color: color, clip: clip)
                } else {
                    cx += e.advancePt
                }
            }
        }

        let cardX: Float = 14
        let fullW: Float = max(vw - 28, 220)
        let gap: Float = 10
        let (activeFenwickCount, nodeCap, showWaitCard, totalH) = syncFenwickHeights(fullW: fullW, gap: gap)
        maxScrollY = max(0, totalH + 20 - scrollVisH)

        if !isDraggingScroll {
            if scrollToBottomActive || (isFollowingTail && sessionStatus == "running") {
                let diff = maxScrollY - scrollY
                if abs(diff) < 0.5 {
                    scrollY = maxScrollY; scrollVel = 0; scrollToBottomActive = false
                } else {
                    scrollY += diff * min(dt * 12.0, 1.0)
                }
            } else {
                scrollY += scrollVel * dt
                scrollVel *= pow(0.05, dt)
                if scrollY < 0 { scrollY += (0 - scrollY) * min(dt * 14, 1); scrollVel *= 0.6 }
                if scrollY > maxScrollY { scrollY += (maxScrollY - scrollY) * min(dt * 14, 1); scrollVel *= 0.6 }
            }
        }

        zeratulState.is_streaming = (sessionStatus == "running") ? 1 : 0
        zeratulState.is_following_tail = isFollowingTail ? 1 : 0
        zeratulState.menu_open = menuOpen ? 1 : 0
        zeratulState.composer_focused = isComposerFocused ? 1 : 0
        zeratulState.composer_lines = compLines
        zeratulState.draft_byte_len = UInt32(composerText.utf8.count)
        zeratulState.scroll_top_px = Int64(max(0, scrollY))
        zeratulState.keyboard_inset_pt = kb
        if zealotGymSheetOpen {
            refreshZealotGymTelemetry(force: false)
        }
        zeratulState.gym.is_open = zealotGymSheetOpen ? 1 : 0
        zeratulState.gym.stage = gymStage
        zeratulState.gym.progress_pct = gymProgressPct
        zeratulState.gym.jetsam_pct = gymJetsamPct
        zeratulState.gym.thermal_state = gymThermalCode
        zeratulState.undo = dictationUndoState
        var coaxLabelBytes: UInt32 = 0
        _ = cui3d_bridge_zeratul_step_slab(
            &zeratulState,
            &coaxTurnItems,
            coaxTurnItems.count,
            &fenwickTree,
            fenwickTree.count,
            Int64(activeFenwickCount),
            vw, vh, dpr,
            topSafe, bottomSafe,
            dt,
            &lastCoaxSlabHeader,
            &coaxSlabInstances,
            coaxSlabInstances.count,
            &coaxSlabA11y,
            coaxSlabA11y.count,
            &coaxSlabLabels,
            coaxSlabLabels.count,
            &coaxLabelBytes
        )

        hitThinkingRects.removeAll(keepingCapacity: true)
        hitToolRects.removeAll(keepingCapacity: true)
        hitCopyRects.removeAll(keepingCapacity: true)
        hitInfoRects.removeAll(keepingCapacity: true)
        hitDemoChipRects.removeAll(keepingCapacity: true)
        hitSuggestionAcceptRect = .zero
        hitDismissRects.removeAll(keepingCapacity: true)
        hitFallbackCloudRects.removeAll(keepingCapacity: true)
        hitAllowRects.removeAll(keepingCapacity: true)
        hitDenyRects.removeAll(keepingCapacity: true)
        hitRetryRect = .zero

        hitWelcomeLocalModelsRect = .zero
        if nodeCap == 0 && approvals.isEmpty {
            let showDemoChips = !isBusyBoot && isStandaloneMode && localDaemonHost.toolRuntime.repoWorkspace.hasMountedPack && scrollVisH >= 240
            let cy = scrollClip.y + scrollVisH * (showDemoChips ? 0.25 : 0.44)
            if isBusyBoot {
                // Zeron 5x3 AgentLoader squircle-flip grid while booting on-device stack
                pushSlab(x: vw * 0.5 - 15, y: cy - 30, w: 30, h: 18, clip: scrollClip, fill: cWell, accent: cAccent, kind: 12)
            } else {
                // Crisp Psionic brand emblem on calm OLED canvas
                pushSlab(x: vw * 0.5 - 16, y: cy - 38, w: 32, h: 32, clip: scrollClip, fill: SIMD4<Float>(0, 0, 0, 1), accent: cAccent, radius: 9, kind: 10, border: 0.42)
            }
            let hasS2Local = OnDeviceQwen3Host.shared.isModelInstalled
            let msg: String = {
                if isBusyBoot {
                    return !activeActivity.isEmpty ? activeActivity : "Loading on-device stack..."
                }
                if isStandaloneMode {
                    if localDaemonHost.isCloudLoggedIn { return "Cloud PQ4A ready." }
                    return hasS2Local ? "On-Device Zeratul ready." : "Zeratul ready."
                }
                return "Speak, and Zeratul shall act."
            }()
            let mw = atlas.measureWidth(msg, style: .sansBody)
            pushText(msg, x: (vw - mw) * 0.5, baselineY: cy + 16, style: .sansBody, color: cInk, clip: scrollClip)
            if !isBusyBoot && isStandaloneMode {
                let subText: String = {
                    if localDaemonHost.isCloudLoggedIn {
                        return hasS2Local ? "Cloud PQ4A + Local 1.7B ready" : "Cloud PQ4A · Local models optional"
                    }
                    if hasS2Local {
                        return "S1 Zealot 96M + S1.5 Dragoon 300M + S2 1.7B"
                    }
                    if let pct = localModelsCoordinator.aggregateDownloadPercent {
                        return "Downloading local models (\(pct)%)"
                    }
                    return "Log in for Cloud or download local models"
                }()
                let sub = truncatedText(subText, style: .sansSmall, maxWidth: vw - 36)
                let sw = atlas.measureWidth(sub, style: .sansSmall)
                pushText(sub, x: (vw - sw) * 0.5, baselineY: cy + 38, style: .sansSmall, color: cMuted, clip: scrollClip)

                var nextY = cy + 59
                if !hasS2Local {
                    let dlW = min(vw - 36, 260)
                    let dlX = (vw - dlW) * 0.5
                    let dlH: Float = 36
                    let dlY = cy + 50
                    let dlLabel = localModelsCoordinator.aggregateDownloadPercent.map { "Local Models · \($0)%" } ?? "Download local models"
                    pushSlab(x: dlX, y: dlY, w: dlW, h: dlH, clip: scrollClip, fill: cBtnPrim, accent: cAccent, radius: 10, kind: 2, border: 0.62)
                    let dw = atlas.measureWidth(dlLabel, style: .sansButton)
                    pushText(dlLabel, x: dlX + (dlW - dw) * 0.5, baselineY: dlY + 23, style: .sansButton, color: cIce, clip: scrollClip)
                    hitWelcomeLocalModelsRect = CGRect(x: CGFloat(dlX), y: CGFloat(dlY), width: CGFloat(dlW), height: CGFloat(dlH))
                    nextY = dlY + dlH + 22
                }

                if showDemoChips {
                    let rs = localDaemonHost.toolRuntime.repoWorkspace.currentSummary()
                    let overlaySuffix = (rs.modifiedCount + rs.addedCount + rs.deletedCount) > 0
                        ? " · \(rs.modifiedCount)M \(rs.addedCount)A \(rs.deletedCount)D"
                        : ""
                    let badgeText = truncatedText(
                        "\(rs.repo) · \(rs.fileCount) files · \(rs.shortSha)\(overlaySuffix)",
                        style: .sansSmall,
                        maxWidth: vw - 36
                    )
                    let bw = atlas.measureWidth(badgeText, style: .sansSmall)
                    pushText(badgeText, x: (vw - bw) * 0.5, baselineY: nextY, style: .sansSmall, color: cAccent, clip: scrollClip)

                    let demoPrompts: [(label: String, prompt: String)] = [
                        (
                            "Recent OpenAgents commits",
                            "Show the 10 most recent commits in OpenAgents using repo_log and summarize what changed in Psionic Mobile."
                        ),
                        (
                            "Map Zeratul on-device stack",
                            "Use repo_map and read to explain how ZeratulLocalDaemonHost and ZeratulMobileToolRuntime work in apps/psionic-mobile."
                        ),
                        (
                            "Edit & diff OpenAgents demo",
                            "Read AGENTS.md, create a brief CoW note in docs/mobile/ios-sandbox-demo.md summarizing the mounted repo, and show repo_diff."
                        )
                    ]
                    let chipW = min(vw - 36, 336)
                    let chipX = (vw - chipW) * 0.5
                    let chipH: Float = 40
                    let chipGap: Float = 9
                    var chipY = nextY + 19
                    for (idx, item) in demoPrompts.enumerated() {
                        if chipY + chipH > scrollClip.w - 8 { break }
                        let isPressed = (activeHit == .demoChip(idx))
                        pushSlab(
                            x: chipX, y: chipY, w: chipW, h: chipH,
                            clip: scrollClip,
                            fill: isPressed ? cBtnPrim : cCard,
                            accent: cAccent,
                            radius: 11, bevel: 0.45, kind: 0,
                            border: isPressed ? 0.65 : 0.28
                        )
                        let lbl = truncatedText(item.label, style: .sansBody, maxWidth: chipW - 38)
                        pushText(lbl, x: chipX + 14, baselineY: chipY + 25, style: .sansBody, color: cInk, clip: scrollClip)
                        let arrow = "→"
                        let aw = atlas.measureWidth(arrow, style: .sansBody)
                        pushText(arrow, x: chipX + chipW - 14 - aw, baselineY: chipY + 25, style: .sansBody, color: cAccent, clip: scrollClip)
                        hitDemoChipRects.append((idx: idx, prompt: item.prompt, rect: CGRect(x: CGFloat(chipX), y: CGFloat(chipY), width: CGFloat(chipW), height: CGFloat(chipH))))
                        chipY += chipH + chipGap
                    }
                }
            }
        } else {
            let firstVis1 = nodeCap > 0
                ? cui3d_bridge_zeratul_fenwick_first_visible(
                    &fenwickTree,
                    fenwickTree.count,
                    Int64(nodeCap),
                    max(0, Int64(scrollY - 24))
                )
                : 1
            let startIdx = max(0, min(nodeCap, Int(firstVis1) - 1))
            let prefixBefore = startIdx > 0
                ? Float(cui3d_bridge_zeratul_fenwick_prefix(&fenwickTree, fenwickTree.count, Int64(activeFenwickCount), Int64(startIdx)))
                : 0
            var curY: Float = headerBottom + 10 - scrollY + prefixBefore
            for i in startIdx..<nodeCap {
                let n = nodes[i]
                let h = n.height
                let top = curY
                curY += Float(fenwickHeights[i + 1])
                if top + h < scrollClip.y - 24 { continue }
                if top > scrollClip.w + 24 { break }

                if n.kind == .user {
                    let trimmedUser = n.text.trimmingCharacters(in: .whitespacesAndNewlines)
                    let cjkUserExtraW = Float(trimmedUser.unicodeScalars.filter { $0.value > 0x24F }.count) * 14.5
                    let textW = atlas.measureWidth(trimmedUser, style: .sansBody) + cjkUserExtraW
                    let uw = min(max(textW + 30, 68), fullW * 0.82)
                    let ux = vw - 14 - uw
                    // Authentic Zeron 18px rounded UserMessage bubble
                    pushSlab(x: ux, y: top, w: uw, h: h, clip: scrollClip, fill: cCardUser, accent: cIce, radius: 18, bevel: 0.0, kind: 0, border: 0.28)
                    for pg in n.placed {
                        let e = atlas.entry(for: pg.scalar, style: pg.style)
                        let sy = ((top + pg.y) * dpr).rounded() / dpr
                        if e.sizePt.x > 0 && gCount < maxGlyphs {
                            glyphPtr[gCount] = GlyphInstance(
                                dstRect: SIMD4<Float>(((ux + pg.x + e.bearingPt.x) * dpr).rounded() / dpr, sy - e.bearingPt.y, e.sizePt.x, e.sizePt.y),
                                uvRect: e.uvRect, color: pg.color, clipRect: scrollClip
                            )
                            gCount += 1
                        } else if pg.scalar.value > 0x24F {
                            _ = pushCjkScalar(pg.scalar, x: ux + pg.x, baselineY: sy, color: pg.color, clip: scrollClip)
                        }
                    }
                } else if n.kind == .thinking {
                    let showBody = n.expanded || n.streaming
                    let animReveal = max(0, min(1, n.expandAnim))
                    let showBodyVisual = showBody || animReveal > 0.02
                    pushSlab(x: cardX, y: top, w: fullW, h: h, clip: scrollClip, fill: cWell, accent: cAccent, radius: 11, bevel: 0.0, kind: 1, border: n.streaming ? 0.52 : 0.24)
                    if n.streaming {
                        pushSlab(x: cardX + 10, y: top + 13, w: 18, h: 11, clip: scrollClip, fill: cWell, accent: cIce, kind: 12)
                    } else {
                        pushSlab(x: cardX + 12, y: top + 12.5, w: 10, h: 10, clip: scrollClip, fill: cWell, accent: cAccent, kind: 3, morph: 0, ringProg: 1.0)
                    }

                    let toggleLbl = showBody ? "Hide" : "Show"
                    let toggleW = atlas.measureWidth(toggleLbl, style: .sansSmall)
                    let toggleX = cardX + fullW - 14 - toggleW
                    pushText(toggleLbl, x: toggleX, baselineY: top + 23, style: .sansSmall, color: cMuted, clip: scrollClip)
                    hitThinkingRects.append((i, CGRect(x: CGFloat(cardX), y: CGFloat(top), width: CGFloat(fullW), height: CGFloat(showBody ? 38 : h))))

                    let hdrPrefix: String
                    if n.streaming {
                        let liveSec = max(0.1, now - n.firstSeenAt)
                        hdrPrefix = String(format: "Thinking · %.1fs", liveSec)
                    } else if let dur = n.thinkingDurationSec {
                        hdrPrefix = String(format: "Thought · %.1fs", dur)
                    } else {
                        hdrPrefix = "Thought"
                    }
                    pushText(hdrPrefix, x: cardX + 30, baselineY: top + 23, style: .sansSmall, color: n.streaming ? cIce : cInk, clip: scrollClip)

                    if !showBodyVisual {
                        let flatPreview = n.text
                            .replacingOccurrences(of: "\n", with: " ")
                            .trimmingCharacters(in: .whitespacesAndNewlines)
                        if !flatPreview.isEmpty {
                            let prefixW = atlas.measureWidth(hdrPrefix, style: .sansSmall)
                            let previewX = cardX + 30 + prefixW + 8
                            let availW = toggleX - previewX - 10
                            if availW > 36 {
                                let snippet = truncatedText(flatPreview, style: .sansSmall, maxWidth: availW)
                                pushText(snippet, x: previewX, baselineY: top + 23, style: .sansSmall, color: cMuted, clip: scrollClip)
                            }
                        }
                    } else {
                        let bodyClip = SIMD4<Float>(scrollClip.x, max(scrollClip.y, top + 34), scrollClip.z, min(scrollClip.w, top + h - 4))
                        let barH = max(0, h - 44)
                        if barH > 4 && bodyClip.w > bodyClip.y + 2 {
                            pushSlab(x: cardX + 14, y: top + 34, w: 2, h: barH, clip: bodyClip, fill: SIMD4<Float>(cAccent.x, cAccent.y, cAccent.z, (n.streaming ? 0.72 : 0.35) * animReveal), accent: cAccent, radius: 1, kind: 6, border: 0)
                        }
                        var cxEnd: Float = cardX + 22
                        var cyEnd: Float = top + 46
                        if bodyClip.w > bodyClip.y + 2 {
                            for pg in n.placed {
                                let e = atlas.entry(for: pg.scalar, style: pg.style)
                                let sy = ((top + pg.y) * dpr).rounded() / dpr
                                let c = SIMD4<Float>(pg.color.x, pg.color.y, pg.color.z, pg.color.w * animReveal)
                                if e.sizePt.x > 0 && gCount < maxGlyphs {
                                    glyphPtr[gCount] = GlyphInstance(
                                        dstRect: SIMD4<Float>(((cardX + pg.x + e.bearingPt.x) * dpr).rounded() / dpr, sy - e.bearingPt.y, e.sizePt.x, e.sizePt.y),
                                        uvRect: e.uvRect, color: c, clipRect: bodyClip
                                    )
                                    gCount += 1
                                    cxEnd = cardX + pg.x + e.advancePt
                                } else if pg.scalar.value > 0x24F {
                                    let adv = pushCjkScalar(pg.scalar, x: cardX + pg.x, baselineY: sy, color: c, clip: bodyClip)
                                    cxEnd = cardX + pg.x + adv
                                }
                                cyEnd = sy
                            }
                        }
                        if n.streaming && bodyClip.w > bodyClip.y + 2 {
                            let pulse = 0.45 + 0.55 * sin(elapsed * 9.0)
                            pushSlab(x: cxEnd + 2, y: cyEnd - 10.5, w: 2.5, h: 12.5, clip: bodyClip, fill: SIMD4<Float>(cAccent.x, cAccent.y, cAccent.z, pulse), accent: cIce, radius: 1.2, kind: 6, border: 0)
                        }
                    }
                } else if n.kind == .assistant || n.kind == .system {
                    pushSlab(x: cardX, y: top, w: fullW, h: h, clip: scrollClip, fill: cCard, accent: cAccent, radius: 14, bevel: 0.85, kind: 0, border: n.streaming ? 0.52 : 0.24)
                    for ts in n.tableSlabs {
                        let ageMs = Float((now - ts.arrivedAt) * 1000)
                        let a = n.streaming ? cui3d_bridge_stream_token_alpha(ageMs) : 1.0
                        pushSlab(
                            x: cardX + ts.rect.x, y: top + ts.rect.y, w: ts.rect.z, h: ts.rect.w,
                            clip: scrollClip,
                            fill: SIMD4<Float>(ts.fill.x, ts.fill.y, ts.fill.z, ts.fill.w * a),
                            accent: SIMD4<Float>(ts.accent.x, ts.accent.y, ts.accent.z, ts.accent.w * a),
                            radius: ts.radius, bevel: 0, kind: 6, border: ts.border * a
                        )
                    }
                    for cp in n.codePills {
                        let ageMs = Float((now - cp.arrivedAt) * 1000)
                        let a = n.streaming ? cui3d_bridge_stream_token_alpha(ageMs) : 1.0
                        pushSlab(x: cardX + cp.rect.x, y: top + cp.rect.y, w: cp.rect.z, h: cp.rect.w, clip: scrollClip, fill: SIMD4<Float>(0.072, 0.076, 0.088, 0.94 * a), accent: SIMD4<Float>(0.55, 0.62, 0.72, a), radius: 4, kind: 6, border: 0.24 * a)
                    }
                    var cxEnd: Float = cardX + 14
                    var cyEnd: Float = top + 30
                    for pg in n.placed {
                        let e = atlas.entry(for: pg.scalar, style: pg.style)
                        let sy = ((top + pg.y) * dpr).rounded() / dpr
                        if e.sizePt.x > 0 && gCount < maxGlyphs {
                            glyphPtr[gCount] = GlyphInstance(
                                dstRect: SIMD4<Float>(((cardX + pg.x + e.bearingPt.x) * dpr).rounded() / dpr, sy - e.bearingPt.y, e.sizePt.x, e.sizePt.y),
                                uvRect: e.uvRect, color: pg.color, clipRect: scrollClip
                            )
                            gCount += 1
                            cxEnd = cardX + pg.x + e.advancePt
                        } else if pg.scalar.value > 0x24F {
                            let adv = pushCjkScalar(pg.scalar, x: cardX + pg.x, baselineY: sy, color: pg.color, clip: scrollClip)
                            cxEnd = cardX + pg.x + adv
                        }
                        cyEnd = sy
                    }
                    if n.streaming {
                        let pulse = 0.5 + 0.5 * sin(elapsed * 9.0)
                        pushSlab(x: cxEnd + 1.5, y: cyEnd - 12.5, w: 3.0, h: 15.5, clip: scrollClip, fill: SIMD4<Float>(cAccent.x, cAccent.y, cAccent.z, pulse), accent: cIce, radius: 1.5, kind: 6, border: 0)
                    } else {
                        let footerBaselineY = top + n.expandedHeight - 10
                        let isCopied = copiedMsgId == n.id && (now - copiedAt) < 1.5
                        let copyLbl = isCopied ? "Copied" : "Copy"
                        let copyW = atlas.measureWidth(copyLbl, style: .monoStat)
                        let copyX = cardX + fullW - 14 - copyW
                        pushText(copyLbl, x: copyX, baselineY: footerBaselineY, style: .monoStat, color: isCopied ? cOk : cMuted, clip: scrollClip)
                        hitCopyRects.append((i, CGRect(x: CGFloat(copyX - 8), y: CGFloat(footerBaselineY - 14), width: CGFloat(copyW + 16), height: 24)))

                        if n.kind == .assistant {
                            let infoLbl = "Info"
                            let infoW = atlas.measureWidth(infoLbl, style: .monoStat)
                            let infoX = copyX - 18 - infoW
                            pushText(infoLbl, x: infoX, baselineY: footerBaselineY, style: .monoStat, color: n.infoExpanded ? cAccent : cMuted, clip: scrollClip)
                            hitInfoRects.append((i, CGRect(x: CGFloat(infoX - 8), y: CGFloat(footerBaselineY - 14), width: CGFloat(infoW + 16), height: 24)))

                            let ia = max(0, min(1, n.infoExpandAnim))
                            if ia > 0.02 {
                                let barH = 26 * ia
                                let barY = top + n.expandedHeight + 2
                                let infoClip = SIMD4<Float>(scrollClip.x, max(scrollClip.y, barY), scrollClip.z, min(scrollClip.w, barY + barH))
                                if infoClip.w > infoClip.y + 2 {
                                    pushSlab(
                                        x: cardX + 12, y: barY, w: fullW - 24, h: max(2, barH),
                                        clip: infoClip,
                                        fill: SIMD4<Float>(cWell.x, cWell.y, cWell.z, 0.94 * ia),
                                        accent: SIMD4<Float>(cAccent.x, cAccent.y, cAccent.z, ia),
                                        radius: 7, kind: 1, border: 0.28 * ia
                                    )
                                    let fallbackMod = activeSessionUsingCloud ? activeCloudModelId : Self.zeratulModelId
                                    let summary = truncatedText(n.metrics.summaryLine(fallbackModel: fallbackMod), style: .monoStat, maxWidth: max(60, fullW - 44))
                                    pushText(
                                        summary,
                                        x: cardX + 20,
                                        baselineY: barY + 16.5,
                                        style: .monoStat,
                                        color: SIMD4<Float>(cIce.x, cIce.y, cIce.z, 0.88 * ia),
                                        clip: infoClip
                                    )
                                }
                            }
                        }
                    }
                } else if n.kind == .tool {
                    let ringCol = n.toolStatus == "running" ? cAccent : (n.toolStatus == "error" ? cAlert : cOk)
                    let animReveal = max(0, min(1, n.expandAnim))
                    pushSlab(x: cardX, y: top, w: fullW, h: h, clip: scrollClip, fill: cWell, accent: ringCol, radius: 9, bevel: 0.45, kind: 1, border: n.expanded ? 0.34 : 0.22)
                    pushSlab(x: cardX + 11, y: top + 12.5, w: 12, h: 12, clip: scrollClip, fill: cWell, accent: ringCol, kind: 3, morph: elapsed * (n.toolStatus == "running" ? 4.0 : 0), ringProg: n.toolStatus == "running" ? 0.62 : 1.0)
                    let canExpand = n.burstCount > 1 || !n.toolOutput.isEmpty || !n.text.isEmpty
                    let toggleLbl = canExpand ? (n.expanded ? "Hide" : "Show") : ""
                    let rightReserve: Float = toggleLbl.isEmpty ? 14 : (atlas.measureWidth(toggleLbl, style: .monoStat) + 22)
                    let isBash = (n.toolName.lowercased() == "bash" || n.toolName.lowercased() == "shell")
                    let rawTitle: String
                    if n.burstCount > 1 {
                        rawTitle = "Explored \(n.burstCount) steps · \(n.toolName)"
                    } else {
                        let cleaned = Self.formatToolSummary(name: n.toolName, summary: n.toolSummary.isEmpty ? n.text : n.toolSummary)
                        rawTitle = cleaned.isEmpty ? n.toolName : (isBash ? "$ \(cleaned)" : "\(n.toolName) · \(cleaned)")
                    }
                    let title = truncatedText(rawTitle, style: .monoStat, maxWidth: max(80, fullW - 30 - rightReserve))
                    pushText(title, x: cardX + 30, baselineY: top + 23, style: .monoStat, color: isBash && n.burstCount == 1 ? cIce : cInk, clip: scrollClip)
                    if !toggleLbl.isEmpty {
                        pushText(toggleLbl, x: cardX + fullW - 12 - atlas.measureWidth(toggleLbl, style: .monoStat), baselineY: top + 23, style: .monoStat, color: cMuted, clip: scrollClip)
                        hitToolRects.append((i, CGRect(x: CGFloat(cardX), y: CGFloat(top), width: CGFloat(fullW), height: 40)))
                    }
                    if animReveal > 0.02 {
                        let bodyClip = SIMD4<Float>(scrollClip.x, max(scrollClip.y, top + 34), scrollClip.z, min(scrollClip.w, top + h - 4))
                        if bodyClip.w > bodyClip.y + 2 {
                            pushSlab(x: cardX + 12, y: top + 34, w: fullW - 24, h: 1, clip: bodyClip, fill: SIMD4<Float>(1.0, 1.0, 1.0, 0.09 * animReveal), accent: cAccent, radius: 0, kind: 6, border: 0)
                            for pg in n.placed {
                                let e = atlas.entry(for: pg.scalar, style: pg.style)
                                if e.sizePt.x > 0 && gCount < maxGlyphs {
                                    let sy = ((top + pg.y) * dpr).rounded() / dpr
                                    let c = SIMD4<Float>(pg.color.x, pg.color.y, pg.color.z, pg.color.w * animReveal)
                                    glyphPtr[gCount] = GlyphInstance(
                                        dstRect: SIMD4<Float>(((cardX + pg.x + e.bearingPt.x) * dpr).rounded() / dpr, sy - e.bearingPt.y, e.sizePt.x, e.sizePt.y),
                                        uvRect: e.uvRect, color: c, clipRect: bodyClip
                                    )
                                    gCount += 1
                                }
                            }
                        }
                    }
                } else if n.kind == .diff {
                    pushSlab(x: cardX, y: top, w: fullW, h: h, clip: scrollClip, fill: cCard, accent: cAccent, radius: 12, bevel: 0.7, kind: 0, border: 0.34)
                    pushSlab(x: cardX + 12, y: top + 14, w: 13, h: 13, clip: scrollClip, fill: cWell, accent: cOk, kind: 3, ringProg: 1.0)
                    let fileTitle = truncatedText(n.diffFilePath, style: .monoStat, maxWidth: fullW - 140)
                    pushText(fileTitle, x: cardX + 32, baselineY: top + 25, style: .monoStat, color: cIce, clip: scrollClip)
                    let statStr = "+\(n.diffAdded) -\(n.diffRemoved)"
                    let sw = atlas.measureWidth(statStr, style: .monoStat)
                    pushText(statStr, x: cardX + fullW - 14 - sw, baselineY: top + 25, style: .monoStat, color: cOk, clip: scrollClip)
                    hitToolRects.append((i, CGRect(x: CGFloat(cardX), y: CGFloat(top), width: CGFloat(fullW), height: 40)))
                    let animReveal = max(0, min(1, n.expandAnim))
                    if animReveal > 0.02 {
                        let bodyClip = SIMD4<Float>(scrollClip.x, max(scrollClip.y, top + 36), scrollClip.z, min(scrollClip.w, top + h - 4))
                        if bodyClip.w > bodyClip.y + 2 {
                            pushSlab(x: cardX + 12, y: top + 36, w: fullW - 24, h: 1, clip: bodyClip, fill: SIMD4<Float>(1.0, 1.0, 1.0, 0.09 * animReveal), accent: cAccent, radius: 0, kind: 6, border: 0)
                            for pg in n.placed {
                                let e = atlas.entry(for: pg.scalar, style: pg.style)
                                if e.sizePt.x > 0 && gCount < maxGlyphs {
                                    let sy = ((top + pg.y) * dpr).rounded() / dpr
                                    let c = SIMD4<Float>(pg.color.x, pg.color.y, pg.color.z, pg.color.w * animReveal)
                                    glyphPtr[gCount] = GlyphInstance(
                                        dstRect: SIMD4<Float>(((cardX + pg.x + e.bearingPt.x) * dpr).rounded() / dpr, sy - e.bearingPt.y, e.sizePt.x, e.sizePt.y),
                                        uvRect: e.uvRect, color: c, clipRect: bodyClip
                                    )
                                    gCount += 1
                                }
                            }
                        }
                    }
                } else if n.kind == .error {
                    pushSlab(x: cardX, y: top, w: fullW, h: h, clip: scrollClip, fill: cCard, accent: cAlert, radius: 14, bevel: 0.7, kind: 0, border: 0.42)
                    pushSlab(x: cardX + 12, y: top + 13, w: 13, h: 13, clip: scrollClip, fill: cWell, accent: cAlert, kind: 3, ringProg: 1.0)
                    pushText("Turn error", x: cardX + 32, baselineY: top + 24, style: .sansBold, color: cInk, clip: scrollClip)
                    for pg in n.placed {
                        let e = atlas.entry(for: pg.scalar, style: pg.style)
                        if e.sizePt.x > 0 && gCount < maxGlyphs {
                            let sy = ((top + pg.y) * dpr).rounded() / dpr
                            glyphPtr[gCount] = GlyphInstance(
                                dstRect: SIMD4<Float>(((cardX + pg.x + e.bearingPt.x) * dpr).rounded() / dpr, sy - e.bearingPt.y, e.sizePt.x, e.sizePt.y),
                                uvRect: e.uvRect, color: pg.color, clipRect: scrollClip
                            )
                            gCount += 1
                        }
                    }
                    let by = top + h - 38
                    let retryW: Float = 66
                    pushSlab(x: cardX + 12, y: by, w: retryW, h: 28, clip: scrollClip, fill: cBtnPrim, accent: cAccent, radius: 8, kind: 2, border: 0.55)
                    pushText("Retry", x: cardX + 12 + (retryW - atlas.measureWidth("Retry", style: .sansSmall)) * 0.5, baselineY: by + 18, style: .sansSmall, color: cIce, clip: scrollClip)
                    hitRetryRect = CGRect(x: CGFloat(cardX + 12), y: CGFloat(by), width: CGFloat(retryW), height: 28)

                    var dismissX: Float = cardX + 86
                    if !activeSessionUsingCloud {
                        let cloudW: Float = 96
                        pushSlab(x: dismissX, y: by, w: cloudW, h: 28, clip: scrollClip, fill: cBtnPrim, accent: cOk, radius: 8, kind: 2, border: 0.62)
                        pushText("Cloud PQ4A", x: dismissX + (cloudW - atlas.measureWidth("Cloud PQ4A", style: .sansSmall)) * 0.5, baselineY: by + 18, style: .sansSmall, color: cOk, clip: scrollClip)
                        hitFallbackCloudRects.append((i, CGRect(x: CGFloat(dismissX), y: CGFloat(by), width: CGFloat(cloudW), height: 28)))
                        dismissX += cloudW + 8
                    }

                    let dismissW: Float = 72
                    pushSlab(x: dismissX, y: by, w: dismissW, h: 28, clip: scrollClip, fill: cBtn, accent: cMuted, radius: 8, kind: 2, border: 0.30)
                    pushText("Dismiss", x: dismissX + (dismissW - atlas.measureWidth("Dismiss", style: .sansSmall)) * 0.5, baselineY: by + 18, style: .sansSmall, color: cInk, clip: scrollClip)
                    hitDismissRects.append((i, CGRect(x: CGFloat(dismissX), y: CGFloat(by), width: CGFloat(dismissW), height: 28)))
                }
            }

            curY = headerBottom + 10 - scrollY + (
                nodeCap > 0
                    ? Float(cui3d_bridge_zeratul_fenwick_prefix(&fenwickTree, fenwickTree.count, Int64(activeFenwickCount), Int64(nodeCap)))
                    : 0
            )

            if showWaitCard {
                let h: Float = 44
                let top = curY
                curY += h + gap
                let elapsedSec = max(0, Int((CACurrentMediaTime() - (turnStartedAt ?? CACurrentMediaTime())).rounded(.down)))
                let baseStatus = activeActivity.isEmpty ? "Thinking..." : activeActivity
                let waitSuffix = elapsedSec >= 12 ? " · \(elapsedSec)s (GPU may be busy)" : (elapsedSec >= 2 ? " · \(elapsedSec)s" : "")
                let waitText = truncatedText(baseStatus + waitSuffix, style: .monoStat, maxWidth: fullW - 50)
                pushSlab(x: cardX, y: top, w: fullW, h: h, clip: scrollClip, fill: cCard, accent: cAccent, radius: 12, bevel: 0.0, kind: 0, border: 0.30)
                pushSlab(x: cardX + 12, y: top + 16.5, w: 18, h: 11, clip: scrollClip, fill: cWell, accent: cIce, kind: 12)
                pushText(waitText, x: cardX + 38, baselineY: top + 26, style: .monoStat, color: cInk, clip: scrollClip)
            }

            for (ai, apr) in approvals.enumerated() {
                let h: Float = 110
                let top = curY
                curY += h + gap
                pushSlab(x: cardX, y: top, w: fullW, h: h, clip: scrollClip, fill: cCard, accent: cWarn, radius: 14, bevel: 0.85, kind: 0, border: 0.45)
                pushSlab(x: cardX + 12, y: top + 12, w: 13, h: 13, clip: scrollClip, fill: cWell, accent: cWarn, kind: 3, morph: elapsed * 2.5, ringProg: 0.65)
                pushText("Approval · \(apr.toolName)", x: cardX + 32, baselineY: top + 23, style: .sansBold, color: cInk, clip: scrollClip)
                pushSlab(x: cardX + 12, y: top + 33, w: fullW - 24, h: 28, clip: scrollClip, fill: cWell, accent: cAccent, radius: 8, kind: 1, border: 0.20)
                pushText(String(apr.summary.prefix(44)), x: cardX + 20, baselineY: top + 51, style: .monoStat, color: cIce, clip: scrollClip)

                let bw = (fullW - 32) * 0.5
                let by = top + 69
                pushSlab(x: cardX + 12, y: by, w: bw, h: 30, clip: scrollClip, fill: cPrimarySolid, accent: cIce, radius: 8, bevel: 0.0, kind: 2, border: 0.28)
                pushText("Allow", x: cardX + 12 + (bw - atlas.measureWidth("Allow", style: .sansButton)) * 0.5, baselineY: by + 19.5, style: .sansButton, color: cPrimaryInk, clip: scrollClip)
                hitAllowRects.append((ai, CGRect(x: CGFloat(cardX + 12), y: CGFloat(by), width: CGFloat(bw), height: 30)))

                let dx = cardX + 20 + bw
                pushSlab(x: dx, y: by, w: bw, h: 30, clip: scrollClip, fill: cBtnDanger, accent: cAlert, radius: 8, kind: 2, border: 0.55)
                pushText("Deny", x: dx + (bw - atlas.measureWidth("Deny", style: .sansButton)) * 0.5, baselineY: by + 19.5, style: .sansButton, color: cAlert, clip: scrollClip)
                hitDenyRects.append((ai, CGRect(x: CGFloat(dx), y: CGFloat(by), width: CGFloat(bw), height: 30)))
            }
        }

        // Sticky Top Header Bar
        pushSlab(x: 0, y: 0, w: vw, h: headerBottom, clip: fullClip, fill: SIMD4<Float>(0.012, 0.013, 0.016, 0.94), accent: cAccent, radius: 0, bevel: 0, kind: 6, border: 0)
        pushSlab(x: 0, y: headerBottom - 1, w: vw, h: 1, clip: fullClip, fill: SIMD4<Float>(1.0, 1.0, 1.0, 0.09), accent: cAccent, radius: 0, kind: 6, border: 0)

        let hdrY = topSafe + 25
        let hostConnected = isStandaloneMode || hosts.first(where: { $0.hostId == activeHostId })?.reachability == "connected"
        let hdrRingCol = isVoiceDictating ? cAccent : (sessionStatus == "running" ? cAccent : (sessionStatus == "waiting_approval" ? cWarn : (hostConnected ? cOk : cMuted)))
        let hdrSpin = (sessionStatus == "running" || isVoiceDictating)
        pushSlab(x: 14, y: hdrY - 12, w: 24, h: 24, clip: fullClip, fill: SIMD4<Float>(0, 0, 0, 1), accent: cAccent, radius: 6.5, kind: 10, border: 0.42)
        pushSlab(x: 44, y: hdrY - 5, w: 10, h: 10, clip: fullClip, fill: cWell, accent: hdrRingCol, kind: 3, morph: elapsed * (hdrSpin ? 4.2 : 0), ringProg: hdrSpin ? 0.62 : 1.0)
        pushText("Psionic", x: 59, baselineY: hdrY + 6, style: .sansTitle, color: cInk, clip: fullClip)

        let voiceHdrX = vw - 134
        let newX = vw - 92
        let menuX = vw - 50

        let idleCloudLabel: String = {
            if isStandaloneMode {
                if computeTarget != "local", localDaemonHost.isCloudLoggedIn {
                    return "Cloud PQ4A"
                }
                return "Zeratul 1.7B"
            }
            guard activeSessionUsingCloud || computeTarget == "cloud" || computeTarget == "tee" else { return "Mac" }
            return (computeTarget == "tee" || activeCloudModelId == Self.cloudPq4aModelId) ? "Cloud TEE" : "Cloud PQ4A"
        }()
        let hdrStatus = isVoiceDictating
            ? (voiceState == "transcribing" ? "Decoding..." : "Listening...")
            : (!activeActivity.isEmpty ? activeActivity : idleCloudLabel)
        if !hdrStatus.isEmpty {
            let statusX: Float = 132
            let statusMaxW = max(0, voiceHdrX - statusX - 8)
            let clippedStatus = truncatedText(hdrStatus, style: .monoStat, maxWidth: statusMaxW)
            let hdrStatusClip = SIMD4<Float>(statusX - 2, 0, max(statusX + 8, voiceHdrX - 6), headerBottom)
            if !clippedStatus.isEmpty {
                pushText(clippedStatus, x: statusX, baselineY: hdrY + 5, style: .monoStat, color: cAccent, clip: hdrStatusClip)
            }
        }
        let vmActive = (voiceModePinned || isVoiceDictating)
        pushSlab(x: voiceHdrX, y: hdrY - 17, w: 34, h: 34, clip: fullClip, fill: vmActive ? cBtnPrim : cBtn, accent: vmActive ? cIce : cAccent, radius: 10, press: pressVoiceModeHdr, kind: 2, border: vmActive ? 0.68 : 0.42)
        pushSlab(x: voiceHdrX + 8, y: hdrY - 9, w: 18, h: 18, clip: fullClip, fill: vmActive ? cIce : cInk, accent: vmActive ? cIce : cInk, kind: 8, morph: 3.0, sheen: isVoiceDictating ? 1.0 : 0.0)
        hitVoiceModeHdrRect = CGRect(x: CGFloat(voiceHdrX), y: CGFloat(hdrY - 17), width: 34, height: 34)

        pushSlab(x: newX, y: hdrY - 17, w: 34, h: 34, clip: fullClip, fill: cBtn, accent: cAccent, radius: 10, bevel: 0.0, press: pressNew, kind: 2, border: 0.30)
        pushSlab(x: newX + 8, y: hdrY - 9, w: 18, h: 18, clip: fullClip, fill: cInk, accent: cInk, kind: 8, morph: 5.0)
        hitNewRect = CGRect(x: CGFloat(newX), y: CGFloat(hdrY - 17), width: 34, height: 34)

        pushSlab(x: menuX, y: hdrY - 17, w: 34, h: 34, clip: fullClip, fill: cBtn, accent: cAccent, radius: 10, bevel: 0.0, press: pressMenu, kind: 2, border: 0.30)
        pushSlab(x: menuX + 8, y: hdrY - 9, w: 18, h: 18, clip: fullClip, fill: cInk, accent: cInk, kind: 8, morph: 6.0)
        hitMenuRect = CGRect(x: CGFloat(menuX), y: CGFloat(hdrY - 17), width: 34, height: 34)

        let pillAnchorTop = composerTop - voiceDockOffset

        if !isFollowingTail && maxScrollY > 40 && !menuOpen {
            let lw: Float = 88
            let lx = (vw - lw) * 0.5
            let ly = pillAnchorTop - 38
            pushSlab(x: lx, y: ly, w: lw, h: 28, clip: fullClip, fill: cBtnPrim, accent: cAccent, radius: 14, press: pressLatest, kind: 2, border: 0.72)
            pushText("↓ Latest", x: lx + (lw - atlas.measureWidth("↓ Latest", style: .sansSmall)) * 0.5, baselineY: ly + 18, style: .sansSmall, color: cIce, clip: fullClip)
            hitLatestRect = CGRect(x: CGFloat(lx), y: CGFloat(ly), width: CGFloat(lw), height: 28)
        } else {
            hitLatestRect = .zero
        }

        if let snap = undoSnapshot, now < snap.expiresAt, !menuOpen, !isVoiceDictating {
            let uw: Float = 70
            let ux = vw - 16 - uw
            let uy = pillAnchorTop - 38
            pushSlab(x: ux, y: uy, w: uw, h: 28, clip: fullClip, fill: cBtn, accent: cAccent, radius: 14, press: pressUndo, kind: 2, border: 0.58)
            pushText("Undo", x: ux + (uw - atlas.measureWidth("Undo", style: .sansSmall)) * 0.5, baselineY: uy + 18, style: .sansSmall, color: cIce, clip: fullClip)
            hitUndoRect = CGRect(x: CGFloat(ux), y: CGFloat(uy), width: CGFloat(uw), height: 28)
        } else {
            hitUndoRect = .zero
        }

        let barBackdropTop = composerTop - 8 - voiceDockOffset
        pushSlab(x: 0, y: barBackdropTop, w: vw, h: vh - barBackdropTop, clip: fullClip, fill: SIMD4<Float>(0, 0, 0, 0.90), accent: cAccent, radius: 0, bevel: 0, kind: 6, border: 0)

        let liveSecs = max(Int(voiceElapsedMs / 1000), voiceState == "listening" ? Int(max(0, now - voiceListeningStartedAt)) : 0)
        let timeStr = String(format: "%d:%02d", liveSecs / 60, liveSecs % 60)

        if voiceCardAnim > 0.02 {
            let vcTop = composerTop - voiceDockOffset + 2
            let vcClip = SIMD4<Float>(0, headerBottom, vw, composerTop - 2)
            let vcAccent = (voiceState == "transcribing") ? cIce : (isVoiceDictating ? cAccent : cOk)
            pushSlab(
                x: cardX, y: vcTop, w: fullW, h: voiceCardH,
                clip: vcClip, fill: cCard, accent: vcAccent,
                radius: 16, bevel: 0.9, kind: 0, border: isVoiceDictating ? 0.54 : 0.28
            )
            pushSlab(
                x: cardX + 12, y: vcTop + 11, w: 14, h: 14,
                clip: vcClip, fill: cWell, accent: vcAccent,
                kind: 3, morph: elapsed * (isVoiceDictating ? 4.4 : 0),
                ringProg: isVoiceDictating ? 0.64 : 1.0
            )
            let vcTitle: String
            if let pct = voiceDownloadPct {
                vcTitle = "Preparing Whisper · \(pct)%"
            } else if voiceState == "transcribing" {
                vcTitle = "Decoding · On-device"
            } else if isVoiceDictating {
                vcTitle = voiceModePinned
                    ? "Voice Mode · Listening"
                    : (voiceMode == "tap" ? "Listening · Hands-free" : "Listening · Hold")
            } else {
                vcTitle = "Voice Mode · Tap to speak"
            }
            pushText(vcTitle, x: cardX + 32, baselineY: vcTop + 22.5, style: .sansBold, color: cInk, clip: vcClip)

            let badgeStr: String
            if isVoiceDictating {
                badgeStr = "\(timeStr) · \(voiceActiveModelShort)"
            } else if voiceLastDecodeMs > 0 {
                badgeStr = "\(voiceActiveModelShort) · \(voiceLastDecodeMs)ms"
            } else {
                badgeStr = "\(voiceActiveModelShort) · GPU"
            }
            let bw = atlas.measureWidth(badgeStr, style: .monoStat)
            pushSlab(x: cardX + fullW - 12 - bw - 12, y: vcTop + 8, w: bw + 12, h: 20, clip: vcClip, fill: cWell, accent: cAccent, radius: 6, kind: 6, border: 0.36)
            pushText(badgeStr, x: cardX + fullW - 12 - bw - 6, baselineY: vcTop + 21.5, style: .monoStat, color: cAccent, clip: vcClip)

            pushSlab(
                x: cardX + 12, y: vcTop + 34, w: fullW - 24, h: 46,
                clip: vcClip, fill: cWell, accent: cAccent, radius: 10, kind: 5,
                morph: isVoiceDictating ? 0.88 : 0.34, border: 0.24
            )
            hitVoiceRibbonRect = CGRect(x: CGFloat(cardX), y: CGFloat(vcTop), width: CGFloat(fullW), height: CGFloat(voiceCardH))
        } else {
            hitVoiceRibbonRect = .zero
        }

        if jarvisDockH > 0 {
            let dockTop = composerTop - voiceDockOffset - jarvisDockH
            renderJarvisPureGpuFloorDock(
                vw: vw,
                dockTop: dockTop,
                fullClip: fullClip,
                atlas: atlas,
                pushSlab: { x, y, w, h, clip, fill, acc, rad, bev, prs, knd, mrp, shn, brd, rng in
                    pushSlab(x: x, y: y, w: w, h: h, clip: clip, fill: fill, accent: acc, radius: rad, bevel: bev, press: prs, kind: knd, morph: mrp, sheen: shn, border: brd, ringProg: rng)
                },
                pushText: { txt, x, by, st, col, clip in
                    pushText(txt, x: x, baselineY: by, style: st, color: col, clip: clip)
                }
            )
        } else {
            hitJarvisFloorRects.removeAll(keepingCapacity: true)
            hitJarvisConfirmAcceptRect = .zero
            hitJarvisConfirmCancelRect = .zero
            hitJarvisUndoRect = .zero
        }

        if isVoiceDictating {
            hitMicRect = .zero
            hitSendRect = .zero
            hitComposerRect = .zero

            let cancelX: Float = 16
            pushSlab(x: cancelX, y: composerTop, w: 44, h: 44, clip: fullClip, fill: cBtnDanger, accent: cAlert, radius: 22, press: pressVoiceCancel, kind: 2, border: 0.65)
            pushSlab(x: cancelX + 12, y: composerTop + 12, w: 20, h: 20, clip: fullClip, fill: cAlert, accent: cAlert, kind: 8, morph: 2.0)
            hitVoiceCancelRect = CGRect(x: CGFloat(cancelX), y: CGFloat(composerTop), width: 44, height: 44)

            let centerPillX: Float = 68
            let centerPillW: Float = max(140, vw - 136)
            pushSlab(x: centerPillX, y: composerTop, w: centerPillW, h: 44, clip: fullClip, fill: cWell, accent: cAccent, radius: 22, kind: 1, border: 0.56)

            let hintText: String
            let hintCol: SIMD4<Float>
            if !voicePartialPreview.isEmpty {
                var tail = voicePartialPreview
                let maxW = max(80, centerPillW - 32)
                while tail.count > 6 && atlas.measureWidth("…" + tail, style: .sansBody) > maxW {
                    tail.removeFirst()
                }
                hintText = (tail.count < voicePartialPreview.count) ? ("…" + tail) : tail
                hintCol = cIce
            } else if voiceState == "transcribing" {
                hintText = "Transcribing on-device…"
                hintCol = cIce
            } else if voiceMode == "hold" {
                hintText = "← Slide left to cancel"
                hintCol = cMuted
            } else if voiceModePinned || voiceSendOnRelease {
                hintText = "Tap ✓ to send to Zeratul"
                hintCol = cAccent
            } else {
                hintText = "Tap ✓ to insert"
                hintCol = cAccent
            }
            let hw = atlas.measureWidth(hintText, style: .sansSmall)
            pushText(hintText, x: centerPillX + max(16, (centerPillW - hw) * 0.5), baselineY: composerTop + 26.5, style: .sansSmall, color: hintCol, clip: SIMD4<Float>(centerPillX + 12, composerTop, centerPillX + centerPillW - 12, composerTop + 44))

            let doneX = vw - 60
            pushSlab(x: doneX, y: composerTop, w: 44, h: 44, clip: fullClip, fill: cBtnPrim, accent: cOk, radius: 22, press: pressVoiceDone, kind: 2, border: 0.72)
            pushSlab(x: doneX + 11, y: composerTop + 11, w: 22, h: 22, clip: fullClip, fill: cOk, accent: cOk, kind: 8, morph: 1.0)
            hitVoiceDoneRect = CGRect(x: CGFloat(doneX), y: CGFloat(composerTop), width: 44, height: 44)
        } else {
            hitVoiceCancelRect = .zero
            hitVoiceDoneRect = .zero

            let trimmedEmpty = composerText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            let isRunning = (sessionStatus == "running")
            let showGhostMic = (!trimmedEmpty && !isRunning)
            let inpW = vw - (showGhostMic ? 132 : 86)

            pushSlab(x: 16, y: composerTop, w: inpW, h: compHeightPt, clip: fullClip, fill: cCard, accent: cAccent, radius: 22, bevel: 0.45, kind: 0, border: isComposerFocused ? 0.68 : 0.28)
            let activeDraftDisplay = composerMarkedImeText.isEmpty ? composerText : (composerText + composerMarkedImeText)
            if activeDraftDisplay.isEmpty {
                let hasGhost = !composerSuggestion.isEmpty
                let ghostText = hasGhost ? composerSuggestion : "Ask or hold mic…"
                let badgeW: Float = hasGhost ? 48 : 0
                let ghostClip = SIMD4<Float>(26, composerTop, max(60, 16 + inpW - badgeW - 14), composerTop + compHeightPt)
                pushText(
                    ghostText,
                    x: 30,
                    baselineY: composerTop + 27,
                    style: .sansBody,
                    color: hasGhost ? SIMD4<Float>(cMuted.x, cMuted.y, cMuted.z, 0.84) : cMuted,
                    clip: ghostClip
                )
                if hasGhost {
                    let bx = 16 + inpW - badgeW - 8
                    let by = composerTop + (compHeightPt - 24) * 0.5
                    // Authentic Zeron Kbd keycap (Kind 14)
                    pushSlab(
                        x: bx, y: by, w: badgeW, h: 24,
                        clip: fullClip,
                        fill: cBtn,
                        accent: SIMD4<Float>(1.0, 1.0, 1.0, 0.22),
                        radius: 6, kind: 14, border: 0.72
                    )
                    let lbl = "Use ⇥"
                    pushText(
                        lbl,
                        x: bx + (badgeW - atlas.measureWidth(lbl, style: .monoStat)) * 0.5,
                        baselineY: by + 15.5,
                        style: .monoStat,
                        color: cInk,
                        clip: fullClip
                    )
                    hitSuggestionAcceptRect = CGRect(x: CGFloat(bx - 6), y: CGFloat(composerTop), width: CGFloat(badgeW + 14), height: CGFloat(compHeightPt))
                }
                if isComposerFocused && sin(elapsed * 6.5) > 0 {
                    pushSlab(x: 30, y: composerTop + 13, w: 1.8, h: 18, clip: fullClip, fill: cAccent, accent: cIce, radius: 1, kind: 6, border: 0)
                }
            } else {
                let maxTextW = max(80, inpW - 34)
                let rawLines = activeDraftDisplay.split(separator: "\n", omittingEmptySubsequences: false).suffix(Int(compLines))
                var lineY = composerTop + 27
                var lastLineRightX: Float = 30
                for rawLn in rawLines {
                    var ln = String(rawLn)
                    while ln.count > 4 && atlas.measureWidth("…" + ln, style: .sansBody) > maxTextW && atlas.measureWidth(ln, style: .sansBody) > maxTextW {
                        ln.removeFirst()
                    }
                    pushText(ln, x: 30, baselineY: lineY, style: .sansBody, color: cInk, clip: SIMD4<Float>(26, composerTop, 16 + inpW - 14, composerTop + compHeightPt))
                    lastLineRightX = 30 + atlas.measureWidth(ln, style: .sansBody) + 2
                    lineY += 20
                }
                if isComposerFocused && sin(elapsed * 6.5) > 0 {
                    pushSlab(x: min(lastLineRightX, 16 + inpW - 16), y: lineY - 34, w: 1.8, h: 18, clip: fullClip, fill: cAccent, accent: cIce, radius: 1, kind: 6, border: 0)
                }
            }
            let btnTop = composerTop + compHeightPt - 44
            hitComposerRect = CGRect(x: 16, y: CGFloat(composerTop), width: CGFloat(inpW), height: CGFloat(compHeightPt))

            if trimmedEmpty && !isRunning {
                let micX = vw - 60
                // Solid Psionic cyan circular primary CTA button
                pushSlab(x: micX, y: btnTop, w: 44, h: 44, clip: fullClip, fill: cPrimarySolid, accent: cIce, radius: 22, bevel: 0.4, press: pressMic, kind: 2, border: 0.25)
                pushSlab(x: micX + 10, y: btnTop + 10, w: 24, h: 24, clip: fullClip, fill: cPrimaryInk, accent: cPrimaryInk, kind: 8, morph: 0.0)
                hitMicRect = CGRect(x: CGFloat(micX), y: CGFloat(btnTop), width: 44, height: 44)
                hitSendRect = .zero
            } else {
                if showGhostMic {
                    let ghostX = vw - 106
                    pushSlab(x: ghostX, y: btnTop, w: 40, h: 44, clip: fullClip, fill: cBtn, accent: cAccent, radius: 20, bevel: 0.0, press: pressMic, kind: 2, border: 0.30)
                    pushSlab(x: ghostX + 9, y: btnTop + 11, w: 22, h: 22, clip: fullClip, fill: cInk, accent: cInk, kind: 8, morph: 0.0)
                    hitMicRect = CGRect(x: CGFloat(ghostX), y: CGFloat(btnTop), width: 40, height: 44)
                } else {
                    hitMicRect = .zero
                }
                let sendX = vw - 60
                let showStop = (isRunning && trimmedEmpty)
                pushSlab(x: sendX, y: btnTop, w: 44, h: 44, clip: fullClip, fill: showStop ? cBtnDanger : cPrimarySolid, accent: showStop ? cAlert : cIce, radius: 22, bevel: 0.4, press: pressSend, kind: 2, border: showStop ? 0.70 : 0.25)
                if showStop {
                    pushSlab(x: sendX + 15.5, y: btnTop + 15.5, w: 13, h: 13, clip: fullClip, fill: cAlert, accent: cAlert, radius: 3, kind: 6, border: 0)
                } else {
                    pushSlab(x: sendX + 11, y: btnTop + 11, w: 22, h: 22, clip: fullClip, fill: cPrimaryInk, accent: cPrimaryInk, kind: 8, morph: 4.0)
                }
                hitSendRect = CGRect(x: CGFloat(sendX), y: CGFloat(btnTop), width: 44, height: 44)
            }
        }

        // Slide-over 3D Menu Drawer ("•••")
        let menuSlabStart = sCount
        let menuGlyphStart = gCount
        hitMenuSessionRects.removeAll(keepingCapacity: true)
        if menuAnim > 0.01 {
            pushSlab(x: 0, y: 0, w: vw, h: vh, clip: fullClip, fill: SIMD4<Float>(0, 0, 0, 0.68 * menuAnim), accent: cAccent, radius: 0, kind: 6, border: 0)
            let pw: Float = min(vw * 0.82, 320)
            let px: Float = vw - pw * menuAnim
            menuPanelRect = CGRect(x: CGFloat(px), y: 0, width: CGFloat(pw), height: CGFloat(vh))
            pushSlab(x: px, y: 0, w: pw + 2, h: vh, clip: fullClip, fill: SIMD4<Float>(0.024, 0.026, 0.031, 0.99), accent: cAccent, radius: 0, bevel: 0, kind: 6, border: 0)
            pushSlab(x: px, y: 0, w: 1, h: vh, clip: fullClip, fill: SIMD4<Float>(1.0, 1.0, 1.0, 0.10), accent: cAccent, radius: 0, bevel: 0, kind: 6, border: 0)

            let mx = px + 18
            let mw = pw - 36
            var my = topSafe + 16
            pushText("Menu", x: mx, baselineY: my + 20, style: .sansTitle, color: cInk, clip: fullClip)
            let closeX = px + pw - 56
            pushSlab(x: closeX, y: my, w: 38, h: 28, clip: fullClip, fill: cBtn, accent: cMuted, radius: 8, kind: 2, border: 0.32)
            pushText("Done", x: closeX + 5.5, baselineY: my + 18, style: .monoStat, color: cInk, clip: fullClip)
            hitMenuCloseRect = CGRect(x: CGFloat(closeX), y: CGFloat(my), width: 38, height: 28)

            my += 44
            let curHost = hosts.first(where: { $0.hostId == activeHostId }) ?? hosts.first
            let cloudVault = KeychainHostVault.shared.loadCloudVault()
            let hasCloud = !(cloudVault?.accessToken.isEmpty ?? true)
            pushSlab(x: mx, y: my, w: mw, h: 108, clip: fullClip, fill: cWell, accent: isStandaloneMode ? cOk : cAccent, radius: 12, kind: 1, border: 0.28)
            let hostTitle = isStandaloneMode
                ? (hasCloud ? "Standalone iOS · Cloud PQ4A" : (OnDeviceQwen3Host.shared.isModelInstalled ? "Standalone iOS · Local 1.7B" : "Standalone iOS"))
                : (curHost?.name ?? "Standalone iOS")
            pushText(truncatedText(hostTitle, style: .sansBold, maxWidth: mw - 24), x: mx + 12, baselineY: my + 24, style: .sansBold, color: cInk, clip: fullClip)
            let hStat: String = {
                if isStandaloneMode {
                    if let email = cloudVault?.email, !email.isEmpty {
                        return "\(email) · openagents/pq4a"
                    }
                    if OnDeviceQwen3Host.shared.isModelInstalled {
                        return curHost != nil ? "Local 1.7B ready · \(curHost!.name) offline" : "Local weights installed (\(localModelsCoordinator.installedCount)/3)"
                    }
                    return "Local models opt-in · \(localModelsCoordinator.installedCount)/3 installed"
                }
                return curHost.map { "\($0.reachability)\($0.rttMs.map { " · \($0)ms" } ?? "")" } ?? "standalone"
            }()
            pushText(truncatedText(hStat, style: .monoStat, maxWidth: mw - 24), x: mx + 12, baselineY: my + 42, style: .monoStat, color: isStandaloneMode ? cOk : cAccent, clip: fullClip)

            let hbY = my + 58
            let hbW = (mw - 32) / 3
            if isStandaloneMode {
                let loginLbl = hasCloud ? "Log out" : "Log in"
                let loginFill = hasCloud ? cBtn : cBtnPrim
                let loginAcc = hasCloud ? cMuted : cOk
                pushSlab(x: mx + 8, y: hbY, w: hbW, h: 32, clip: fullClip, fill: loginFill, accent: loginAcc, radius: 8, kind: 2, border: hasCloud ? 0.36 : 0.62)
                pushText(loginLbl, x: mx + 8 + (hbW - atlas.measureWidth(loginLbl, style: .monoStat)) * 0.5, baselineY: hbY + 19.5, style: .monoStat, color: hasCloud ? cInk : cOk, clip: fullClip)
                hitMenuCloudLoginRect = CGRect(x: CGFloat(mx + 8), y: CGFloat(hbY), width: CGFloat(hbW), height: 32)

                pushSlab(x: mx + 16 + hbW, y: hbY, w: hbW, h: 32, clip: fullClip, fill: cBtnPrim, accent: cAccent, radius: 8, kind: 2, border: 0.52)
                pushText("Pair", x: mx + 16 + hbW + (hbW - atlas.measureWidth("Pair", style: .monoStat)) * 0.5, baselineY: hbY + 19.5, style: .monoStat, color: cIce, clip: fullClip)
                hitMenuPairNewRect = CGRect(x: CGFloat(mx + 16 + hbW), y: CGFloat(hbY), width: CGFloat(hbW), height: 32)

                if curHost != nil {
                    pushSlab(x: mx + 24 + hbW * 2, y: hbY, w: hbW, h: 32, clip: fullClip, fill: cBtn, accent: cAccent, radius: 8, kind: 2, border: 0.38)
                    pushText("Retry Mac", x: mx + 24 + hbW * 2 + (hbW - atlas.measureWidth("Retry Mac", style: .monoStat)) * 0.5, baselineY: hbY + 19.5, style: .monoStat, color: cInk, clip: fullClip)
                    hitMenuReconnectRect = CGRect(x: CGFloat(mx + 24 + hbW * 2), y: CGFloat(hbY), width: CGFloat(hbW), height: 32)
                    hitMenuUnpairRect = .zero
                } else {
                    hitMenuReconnectRect = .zero
                    hitMenuUnpairRect = .zero
                }
            } else {
                hitMenuCloudLoginRect = .zero
                pushSlab(x: mx + 8, y: hbY, w: hbW, h: 32, clip: fullClip, fill: cBtn, accent: cAccent, radius: 8, kind: 2, border: 0.38)
                pushText("Retry", x: mx + 8 + (hbW - atlas.measureWidth("Retry", style: .monoStat)) * 0.5, baselineY: hbY + 19.5, style: .monoStat, color: cInk, clip: fullClip)
                hitMenuReconnectRect = CGRect(x: CGFloat(mx + 8), y: CGFloat(hbY), width: CGFloat(hbW), height: 32)

                pushSlab(x: mx + 16 + hbW, y: hbY, w: hbW, h: 32, clip: fullClip, fill: cBtnPrim, accent: cAccent, radius: 8, kind: 2, border: 0.52)
                pushText("Pair", x: mx + 16 + hbW + (hbW - atlas.measureWidth("Pair", style: .monoStat)) * 0.5, baselineY: hbY + 19.5, style: .monoStat, color: cIce, clip: fullClip)
                hitMenuPairNewRect = CGRect(x: CGFloat(mx + 16 + hbW), y: CGFloat(hbY), width: CGFloat(hbW), height: 32)

                pushSlab(x: mx + 24 + hbW * 2, y: hbY, w: hbW, h: 32, clip: fullClip, fill: cBtnDanger, accent: cAlert, radius: 8, kind: 2, border: 0.45)
                pushText("Unpair", x: mx + 24 + hbW * 2 + (hbW - atlas.measureWidth("Unpair", style: .monoStat)) * 0.5, baselineY: hbY + 19.5, style: .monoStat, color: cAlert, clip: fullClip)
                hitMenuUnpairRect = CGRect(x: CGFloat(mx + 24 + hbW * 2), y: CGFloat(hbY), width: CGFloat(hbW), height: 32)
            }

            my += 114
            // Inference compute target card: Auto | Local | Cloud (fast TPU) | TEE (H100 CC)
            let usingCloudBadge = activeSessionUsingCloud || computeTarget == "cloud" || computeTarget == "tee"
            let isTeeBadge = usingCloudBadge && (computeTarget == "tee" || activeCloudModelId == Self.cloudPq4aModelId)
            pushSlab(x: mx, y: my, w: mw, h: 68, clip: fullClip, fill: cWell, accent: usingCloudBadge ? cOk : cAccent, radius: 12, kind: 1, border: 0.28)
            pushText("Inference", x: mx + 12, baselineY: my + 21, style: .sansBold, color: cInk, clip: fullClip)
            let infBadgeLbl = usingCloudBadge ? (isTeeBadge ? "Cloud TEE" : "Cloud TPU") : "Local GPU"
            let infBadgeW = atlas.measureWidth(infBadgeLbl, style: .monoStat)
            let infPillW = infBadgeW + 14
            let infPillX = mx + mw - 8 - infPillW
            pushSlab(x: infPillX, y: my + 7, w: infPillW, h: 20, clip: fullClip, fill: cBtn, accent: usingCloudBadge ? cOk : cAccent, radius: 6, kind: 2, border: 0.38)
            pushText(infBadgeLbl, x: infPillX + 7, baselineY: my + 20.5, style: .monoStat, color: usingCloudBadge ? cOk : cAccent, clip: fullClip)

            // Zeron Segmented Control (`Auto | Local | Cloud | TEE`) inside sunken track
            let cbY = my + 32
            pushSlab(x: mx + 8, y: cbY, w: mw - 16, h: 30, clip: fullClip, fill: cWell, accent: cMuted, radius: 8, bevel: 0.0, kind: 1, border: 0.22)
            let cbW = (mw - 24) / 4
            let computeTabs: [(key: String, label: String)] = [
                ("auto", "Auto"),
                ("local", "Local"),
                ("cloud", "Cloud"),
                ("tee", "TEE")
            ]
            for (ti, tab) in computeTabs.enumerated() {
                let tx = mx + 10 + Float(ti) * (cbW + 1.33)
                let sel = (computeTarget == tab.key)
                let isCloudTab = (tab.key == "cloud" || tab.key == "tee")
                let tabAcc = (isCloudTab && sel) ? cOk : cAccent
                if sel {
                    pushSlab(x: tx, y: cbY + 2, w: cbW, h: 26, clip: fullClip, fill: cBtnPrim, accent: tabAcc, radius: 6, bevel: 0.0, kind: 2, border: 0.62)
                }
                let tw = atlas.measureWidth(tab.label, style: .monoStat)
                pushText(tab.label, x: tx + (cbW - tw) * 0.5, baselineY: cbY + 19, style: .monoStat, color: sel ? (isCloudTab ? cOk : cInk) : cMuted, clip: fullClip)
                let rect = CGRect(x: CGFloat(tx), y: CGFloat(cbY), width: CGFloat(cbW), height: 30)
                if tab.key == "auto" { hitMenuComputeAutoRect = rect }
                else if tab.key == "local" { hitMenuComputeLocalRect = rect }
                else if tab.key == "cloud" { hitMenuComputeCloudRect = rect }
                else { hitMenuComputeTeeRect = rect }
            }

            my += 76
            let secondaryChipLbl: String? = (voiceWaitingCellularModelId != nil)
                ? "Use mobile data"
                : (voiceDowngradeRecommended ? "Use 110M" : nil)
            let voiceCardH: Float = secondaryChipLbl != nil ? 104 : 72
            pushSlab(x: mx, y: my, w: mw, h: voiceCardH, clip: fullClip, fill: cWell, accent: cAccent, radius: 12, kind: 1, border: 0.28)
            pushText("Voice", x: mx + 12, baselineY: my + 21, style: .sansBold, color: cInk, clip: fullClip)
            let mBadgeLbl = voiceDownloadPct.map { "Pack \($0)%" } ?? voiceActiveModelShort
            let modelBadgeW = atlas.measureWidth(mBadgeLbl, style: .monoStat)
            let mPillW = modelBadgeW + 14
            let mPillX = mx + mw - 8 - mPillW
            pushSlab(x: mPillX, y: my + 7, w: mPillW, h: 20, clip: fullClip, fill: cBtn, accent: cAccent, radius: 6, kind: 2, border: 0.36)
            pushText(mBadgeLbl, x: mPillX + 7, baselineY: my + 20.5, style: .monoStat, color: cAccent, clip: fullClip)
            hitMenuVoiceModelRect = CGRect(x: CGFloat(mPillX), y: CGFloat(my + 7), width: CGFloat(mPillW), height: 20)

            let vbY = my + 33
            let styleW = (mw - 24) * 0.44
            let autoW = (mw - 24) * 0.56
            let styleTitle = voiceStyle == "prose" ? "Style: Prose" : (voiceStyle == "verbatim" ? "Style: Raw" : "Style: Code")
            pushSlab(x: mx + 8, y: vbY, w: styleW, h: 29, clip: fullClip, fill: cBtn, accent: cAccent, radius: 8, kind: 2, border: 0.38)
            pushText(styleTitle, x: mx + 8 + (styleW - atlas.measureWidth(styleTitle, style: .monoStat)) * 0.5, baselineY: vbY + 18.5, style: .monoStat, color: cInk, clip: fullClip)
            hitMenuVoiceStyleRect = CGRect(x: CGFloat(mx + 8), y: CGFloat(vbY), width: CGFloat(styleW), height: 29)

            let sendXMenu = mx + 16 + styleW
            pushSlab(x: sendXMenu, y: vbY, w: autoW, h: 29, clip: fullClip, fill: cBtn, accent: voiceSendOnRelease ? cAccent : cMuted, radius: 8, bevel: 0.0, kind: 2, border: 0.28)
            pushText("Auto-send", x: sendXMenu + 10, baselineY: vbY + 18.5, style: .monoStat, color: cInk, clip: fullClip)
            // Real Zeron Switch (`34x18` pill track + circular white thumb, Kind 11)
            pushSlab(x: sendXMenu + autoW - 42, y: vbY + 5.5, w: 34, h: 18, clip: fullClip, fill: cWell, accent: cAccent, radius: 9, kind: 11, morph: voiceSendOnRelease ? 1.0 : 0.0)
            hitMenuVoiceSendRect = CGRect(x: CGFloat(sendXMenu), y: CGFloat(vbY), width: CGFloat(autoW), height: 29)

            if let secLbl = secondaryChipLbl {
                let secY = vbY + 35
                pushSlab(x: mx + 8, y: secY, w: mw - 16, h: 28, clip: fullClip, fill: cBtnPrim, accent: cWarn, radius: 8, kind: 2, border: 0.52)
                pushText(secLbl, x: mx + 8 + ((mw - 16) - atlas.measureWidth(secLbl, style: .monoStat)) * 0.5, baselineY: secY + 18, style: .monoStat, color: cIce, clip: fullClip)
                hitMenuVoiceSecondaryChipRect = CGRect(x: CGFloat(mx + 8), y: CGFloat(secY), width: CGFloat(mw - 16), height: 28)
            } else {
                hitMenuVoiceSecondaryChipRect = .zero
            }

            let modelsY = vh - bottomSafe - 220
            let vcallY = vh - bottomSafe - 178
            let gymY = vh - bottomSafe - 136
            let labY = vh - bottomSafe - 94
            my += voiceCardH + 8
            if my + 58 < modelsY {
                pushText("Recent chats", x: mx, baselineY: my + 12, style: .sansSmall, color: cMuted, clip: fullClip)
                my += 20
                let maxSessions = max(0, min(4, Int((modelsY - my - 6) / 39)))
                for (si, s) in recentSessions.prefix(maxSessions).enumerated() {
                    let isSel = s.sessionId == activeSessionId
                    pushSlab(x: mx, y: my, w: mw, h: 34, clip: fullClip, fill: isSel ? cBtnPrim : cWell, accent: isSel ? cAccent : cMuted, radius: 9, kind: 1, border: isSel ? 0.55 : 0.16)
                    pushText(String(s.title.prefix(26)), x: mx + 12, baselineY: my + 21.5, style: .sansSmall, color: isSel ? cIce : cInk, clip: fullClip)
                    hitMenuSessionRects.append((si, CGRect(x: CGFloat(mx), y: CGFloat(my), width: CGFloat(mw), height: 34)))
                    my += 39
                }
            }

            let modelsBadge: String = {
                if let pct = localModelsCoordinator.aggregateDownloadPercent {
                    return "Local Models · \(pct)%"
                }
                return "Local Models · \(localModelsCoordinator.installedCount)/3"
            }()
            pushSlab(x: mx, y: modelsY, w: mw, h: 36, clip: fullClip, fill: cBtnPrim, accent: localModelsCoordinator.installedCount == 3 ? cOk : cAccent, radius: 10, kind: 2, border: 0.66)
            pushText(modelsBadge, x: mx + (mw - atlas.measureWidth(modelsBadge, style: .sansButton)) * 0.5, baselineY: modelsY + 22.5, style: .sansButton, color: localModelsCoordinator.installedCount == 3 ? cOk : cIce, clip: fullClip)
            hitMenuLocalModelsRect = CGRect(x: CGFloat(mx), y: CGFloat(modelsY), width: CGFloat(mw), height: 36)

            pushSlab(x: mx, y: vcallY, w: mw, h: 36, clip: fullClip, fill: cBtnPrim, accent: cAccent, radius: 10, kind: 2, border: 0.60)
            pushText("Voice call", x: mx + (mw - atlas.measureWidth("Voice call", style: .sansButton)) * 0.5, baselineY: vcallY + 22.5, style: .sansButton, color: cIce, clip: fullClip)
            hitMenuVoiceCallRect = CGRect(x: CGFloat(mx), y: CGFloat(vcallY), width: CGFloat(mw), height: 36)

            pushSlab(x: mx, y: gymY, w: mw, h: 36, clip: fullClip, fill: cBtnPrim, accent: cOk, radius: 10, kind: 2, border: 0.58)
            pushText("Zealot Gym", x: mx + (mw - atlas.measureWidth("Zealot Gym", style: .sansButton)) * 0.5, baselineY: gymY + 22.5, style: .sansButton, color: cOk, clip: fullClip)
            hitMenuZealotGymRect = CGRect(x: CGFloat(mx), y: CGFloat(gymY), width: CGFloat(mw), height: 36)

            pushSlab(x: mx, y: labY, w: mw, h: 36, clip: fullClip, fill: cBtnPrim, accent: cAccent, radius: 10, kind: 2, border: 0.56)
            pushText("3D UI Lab", x: mx + (mw - atlas.measureWidth("3D UI Lab", style: .sansButton)) * 0.5, baselineY: labY + 22.5, style: .sansButton, color: cIce, clip: fullClip)
            hitMenuLabRect = CGRect(x: CGFloat(mx), y: CGFloat(labY), width: CGFloat(mw), height: 36)

            let classicY = vh - bottomSafe - 50
            pushSlab(x: mx, y: classicY, w: mw, h: 36, clip: fullClip, fill: cBtn, accent: cMuted, radius: 10, kind: 2, border: 0.28)
            pushText("Open classic web", x: mx + (mw - atlas.measureWidth("Open classic web", style: .sansSmall)) * 0.5, baselineY: classicY + 22, style: .sansSmall, color: cMuted, clip: fullClip)
            hitMenuClassicRect = CGRect(x: CGFloat(mx), y: CGFloat(classicY), width: CGFloat(mw), height: 36)
        }

        // Layer 3.5: Dedicated Opt-In Local Models Download Window (separate downloads, user opt-in only)
        hitModelsPackActionRects.removeAll(keepingCapacity: true)
        if modelsAnim > 0.01 {
            pushSlab(x: 0, y: 0, w: vw, h: vh, clip: fullClip, fill: SIMD4<Float>(0, 0, 0, 0.76 * modelsAnim), accent: cAccent, radius: 0, kind: 6, border: 0)
            let mwCard = min(vw - 24, 356)
            let mhCard: Float = 390
            let mxCard = (vw - mwCard) * 0.5
            let myCard = (vh - mhCard) * 0.5 + (1.0 - modelsAnim) * 28.0
            modelsCardRect = CGRect(x: CGFloat(mxCard), y: CGFloat(myCard), width: CGFloat(mwCard), height: CGFloat(mhCard))
            pushSlab(x: mxCard, y: myCard, w: mwCard, h: mhCard, clip: fullClip, fill: cCard, accent: cAccent, radius: 18, bevel: 0.9, kind: 0, border: 0.58)
            pushSlab(x: mxCard + 16, y: myCard + 18, w: 14, h: 14, clip: fullClip, fill: cWell, accent: localModelsCoordinator.installedCount == 3 ? cOk : cAccent, kind: 3, ringProg: Float(max(1, localModelsCoordinator.installedCount)) / 3.0)
            pushText("Local Models", x: mxCard + 38, baselineY: myCard + 30, style: .sansTitle, color: cInk, clip: fullClip)
            let mCloseX = mxCard + mwCard - 54
            pushSlab(x: mCloseX, y: myCard + 13, w: 38, h: 28, clip: fullClip, fill: cBtn, accent: cMuted, radius: 8, kind: 2, border: 0.34)
            pushText("Done", x: mCloseX + 5.5, baselineY: myCard + 31, style: .monoStat, color: cInk, clip: fullClip)
            hitModelsCloseRect = CGRect(x: CGFloat(mCloseX), y: CGFloat(myCard + 13), width: 38, height: 28)

            pushText("Optional offline weights · Wi-Fi recommended", x: mxCard + 16, baselineY: myCard + 50, style: .sansSmall, color: cMuted, clip: fullClip)

            var rowY = myCard + 62
            let rowW = mwCard - 28
            let rowH: Float = 76
            let btnW: Float = 84
            for pack in LocalModelsCoordinator.PackId.allCases {
                let st = localModelsCoordinator.states[pack] ?? LocalModelsCoordinator.PackState()
                let rowAcc = st.installed ? cOk : (st.error != nil ? cAlert : cAccent)
                pushSlab(x: mxCard + 14, y: rowY, w: rowW, h: rowH, clip: fullClip, fill: cWell, accent: rowAcc, radius: 11, kind: 1, border: st.downloading ? 0.56 : 0.24)
                pushText(pack.title, x: mxCard + 24, baselineY: rowY + 22, style: .sansBold, color: cInk, clip: fullClip)
                pushText(truncatedText(pack.subtitle, style: .monoStat, maxWidth: rowW - btnW - 28), x: mxCard + 24, baselineY: rowY + 39, style: .monoStat, color: cMuted, clip: fullClip)

                let statusLine: String
                let statusCol: SIMD4<Float>
                if st.downloading {
                    let pct = Int((st.progressFraction * 100.0).rounded())
                    let spd = st.speedMbps > 0.05 ? String(format: " · %.1f MB/s", st.speedMbps) : ""
                    statusLine = "\(pct)% · \(LocalModelsCoordinator.formatBytes(st.downloadedBytes))\(spd)"
                    statusCol = cIce
                } else if let err = st.error, !err.isEmpty {
                    statusLine = truncatedText(err, style: .monoStat, maxWidth: rowW - btnW - 28)
                    statusCol = cAlert
                } else if st.installed {
                    statusLine = "Downloaded · SHA-256 verified"
                    statusCol = cOk
                } else {
                    statusLine = "Not downloaded"
                    statusCol = cMuted
                }
                pushText(truncatedText(statusLine, style: .monoStat, maxWidth: rowW - btnW - 28), x: mxCard + 24, baselineY: rowY + 56, style: .monoStat, color: statusCol, clip: fullClip)

                let progFrac: Float = st.installed ? 1.0 : (st.downloading ? max(0.04, st.progressFraction) : 0.0)
                if progFrac > 0.0 {
                    pushSlab(x: mxCard + 24, y: rowY + rowH - 11, w: rowW - 20, h: 4, clip: fullClip, fill: cCard, accent: st.installed ? cOk : cAccent, radius: 2, kind: 15, morph: progFrac)
                }

                let actX = mxCard + 14 + rowW - btnW - 8
                let actY = rowY + 14
                let actLbl = st.downloading ? "Cancel" : (st.installed ? "Remove" : "Download")
                let actFill = st.downloading ? cBtnDanger : (st.installed ? cBtn : cBtnPrim)
                let actAcc = st.downloading ? cAlert : (st.installed ? cMuted : cAccent)
                let actTextCol = st.downloading ? cAlert : (st.installed ? cMuted : cIce)
                pushSlab(x: actX, y: actY, w: btnW, h: 30, clip: fullClip, fill: actFill, accent: actAcc, radius: 8, kind: 2, border: 0.48)
                pushText(actLbl, x: actX + (btnW - atlas.measureWidth(actLbl, style: .monoStat)) * 0.5, baselineY: actY + 19, style: .monoStat, color: actTextCol, clip: fullClip)
                hitModelsPackActionRects.append((pack.rawValue, CGRect(x: CGFloat(actX), y: CGFloat(actY), width: CGFloat(btnW), height: 30)))

                rowY += rowH + 8
            }

            let diskText = "Disk \(LocalModelsCoordinator.formatBytes(localModelsCoordinator.totalInstalledBytes)) · Excluded from backup"
            pushText(diskText, x: mxCard + 16, baselineY: myCard + mhCard - 54, style: .monoStat, color: cMuted, clip: fullClip)

            let allInstalled = (localModelsCoordinator.installedCount == LocalModelsCoordinator.PackId.allCases.count)
            let anyDownloading = localModelsCoordinator.isAnyDownloading
            let ctaLbl = anyDownloading ? "Cancel downloads" : (allInstalled ? "All 3 models ready" : "Download all (1.40 GB)")
            let ctaFill = anyDownloading ? cBtnDanger : (allInstalled ? cWell : cPrimarySolid)
            let ctaAcc = anyDownloading ? cAlert : (allInstalled ? cOk : cIce)
            let ctaCol = anyDownloading ? cAlert : (allInstalled ? cOk : cPrimaryInk)
            pushSlab(x: mxCard + 14, y: myCard + mhCard - 44, w: mwCard - 28, h: 34, clip: fullClip, fill: ctaFill, accent: ctaAcc, radius: 10, bevel: 0.0, kind: 2, border: 0.36)
            pushText(ctaLbl, x: mxCard + 14 + (mwCard - 28 - atlas.measureWidth(ctaLbl, style: .sansButton)) * 0.5, baselineY: myCard + mhCard - 22, style: .sansButton, color: ctaCol, clip: fullClip)
            hitModelsDownloadAllRect = CGRect(x: CGFloat(mxCard + 14), y: CGFloat(myCard + mhCard - 44), width: CGFloat(mwCard - 28), height: 34)
        }

        // Layer 3: On-device Zealot Gym 3D Telemetry Sheet (<= 35 words, 0 ALL-CAPS, USD $ credits only)
        if gymAnim > 0.01 {
            pushSlab(x: 0, y: 0, w: vw, h: vh, clip: fullClip, fill: SIMD4<Float>(0, 0, 0, 0.72 * gymAnim), accent: cAccent, radius: 0, kind: 6, border: 0)
            let gw = min(vw - 32, 340)
            let gh: Float = 238
            let gx = (vw - gw) * 0.5
            let gy = (vh - gh) * 0.5 + (1.0 - gymAnim) * 28.0
            gymCardRect = CGRect(x: CGFloat(gx), y: CGFloat(gy), width: CGFloat(gw), height: CGFloat(gh))
            pushSlab(x: gx, y: gy, w: gw, h: gh, clip: fullClip, fill: cCard, accent: cAccent, radius: 18, bevel: 0.9, kind: 0, border: 0.58)
            pushSlab(x: gx + 16, y: gy + 18, w: 14, h: 14, clip: fullClip, fill: cWell, accent: cOk, kind: 3, ringProg: 1.0)
            pushText("Zealot Gym", x: gx + 38, baselineY: gy + 30, style: .sansTitle, color: cInk, clip: fullClip)
            let gCloseX = gx + gw - 54
            pushSlab(x: gCloseX, y: gy + 13, w: 38, h: 28, clip: fullClip, fill: cBtn, accent: cMuted, radius: 8, kind: 2, border: 0.34)
            pushText("Done", x: gCloseX + 5.5, baselineY: gy + 31, style: .monoStat, color: cInk, clip: fullClip)
            hitGymCloseRect = CGRect(x: CGFloat(gCloseX), y: CGFloat(gy + 13), width: 38, height: 28)

            let stageLine = gymStageNote.isEmpty ? "Stage \(gymStage)/4 · \(gymProgressPct)%" : gymStageNote
            let memCol = gymThermalCode >= 2 ? cAlert : cAccent
            let rows: [(String, SIMD4<Float>)] = [
                ("FeZealotQ8 · ZCT1", cIce),
                (stageLine, gymStage == 4 ? cOk : cIce),
                ("Free \(gymAvailMb) MB · \(gymThermalLabel)", memCol),
                ("Budget $0.00 · Local", cMuted)
            ]
            var ry = gy + 56
            for (lbl, col) in rows {
                pushSlab(x: gx + 14, y: ry, w: gw - 28, h: 26, clip: fullClip, fill: cWell, accent: col, radius: 7, kind: 1, border: 0.22)
                pushText(lbl, x: gx + 24, baselineY: ry + 17.5, style: .monoStat, color: col, clip: fullClip)
                ry += 30
            }
            let runLbl = gymRunningBench ? "Running…" : "Run bench"
            // Zeron ProgressBar (`Kind 15`) showing live Zealot Gym stage progress
            let gymFrac = max(0.06, min(1.0, Float(gymProgressPct) / 100.0))
            pushSlab(x: gx + 14, y: gy + gh - 54, w: gw - 28, h: 6, clip: fullClip, fill: cWell, accent: gymStage == 4 ? cOk : cAccent, radius: 3, kind: 15, morph: gymFrac)
            pushSlab(x: gx + 14, y: gy + gh - 42, w: gw - 28, h: 32, clip: fullClip, fill: cPrimarySolid, accent: cIce, radius: 9, bevel: 0.0, kind: 2, border: 0.28)
            pushText(runLbl, x: gx + 14 + (gw - 28 - atlas.measureWidth(runLbl, style: .sansButton)) * 0.5, baselineY: gy + gh - 21, style: .sansButton, color: cPrimaryInk, clip: fullClip)
            hitGymRunRect = CGRect(x: CGFloat(gx + 14), y: CGFloat(gy + gh - 42), width: CGFloat(gw - 28), height: 32)
        }

        // Layer 4: Wave V4 (#15076) Full-Screen 120 Hz Pure-OLED `#000000` `voice_orb` Zeratul Voice Call (<= 35 words, 0 ALL-CAPS)
        if voiceCallAnim > 0.01 {
            // Pure-OLED `#000000` ground
            pushSlab(x: 0, y: 0, w: vw, h: vh, clip: fullClip, fill: SIMD4<Float>(0, 0, 0, min(1.0, voiceCallAnim * 1.04)), accent: cAccent, radius: 0, kind: 6, border: 0)

            let phaseLbl = voiceCallMuted ? "Muted" : (voiceCallPhase == "speaking" ? "Speaking" : (voiceCallPhase == "thinking" ? "Thinking" : "Listening"))
            let orbCol = voiceCallMuted ? cMuted : (voiceCallPhase == "speaking" ? cOk : (voiceCallPhase == "thinking" ? cWarn : cAccent))
            let ringProg: Float = (voiceCallPhase == "thinking" && !reducedMotion) ? 0.68 : 1.0
            let hdrY = topSafe + 8
            pushSlab(x: 20, y: hdrY + 5, w: 14, h: 14, clip: fullClip, fill: cWell, accent: orbCol, kind: 3, morph: elapsed * 3.4, ringProg: ringProg)
            pushText("Zeratul", x: 42, baselineY: hdrY + 18, style: .sansTitle, color: cInk, clip: fullClip)
            let pw = atlas.measureWidth(phaseLbl, style: .sansSmall)
            pushText(phaseLbl, x: vw - 22 - pw, baselineY: hdrY + 17.5, style: .sansSmall, color: orbCol, clip: fullClip)

            // Central 120 Hz 3D `voice_orb` (Kind 9)
            let orbDiam = min(vw * 0.62, 248)
            let orbX = (vw - orbDiam) * 0.5
            let orbY = max(hdrY + 46, (vh - orbDiam) * 0.40)
            let liveEn: Float = voiceCallMuted ? 0.04 : max(0.18, min(0.95, 0.22 + voiceEnergyLive * 0.75))
            pushSlab(x: orbX, y: orbY, w: orbDiam, h: orbDiam, clip: fullClip, fill: cWell, accent: orbCol, radius: orbDiam * 0.5, kind: 9, morph: liveEn, sheen: voiceCallPhase == "speaking" ? 2 : (voiceCallPhase == "thinking" ? 1 : 0))

            // Live streaming caption line
            let activeCaption = !voiceCallAssistantCaption.isEmpty ? voiceCallAssistantCaption : voiceCallUserCaption
            if !activeCaption.isEmpty {
                let clippedCap = String(activeCaption.suffix(52))
                let cw = atlas.measureWidth(clippedCap, style: .sansBody)
                let capY = orbY + orbDiam + 28
                pushText(clippedCap, x: max(20, (vw - cw) * 0.5), baselineY: capY, style: .sansBody, color: cIce, clip: SIMD4<Float>(16, capY - 22, vw - 16, capY + 10))
            }

            // Optional one-time `Share once / Decline` visual consent card
            if let vKind = voiceCallVisualConsentKind {
                let cardW = min(vw - 36, 320)
                let cardH: Float = 96
                let cardX = (vw - cardW) * 0.5
                let cardY = vh - bottomSafe - 178
                pushSlab(x: cardX, y: cardY, w: cardW, h: cardH, clip: fullClip, fill: cCard, accent: cAccent, radius: 16, bevel: 0.85, kind: 0, border: 0.58)
                let titleTxt = vKind == "camera" ? "Share camera once?" : "Share screen once?"
                pushText(titleTxt, x: cardX + 18, baselineY: cardY + 28, style: .sansBold, color: cInk, clip: fullClip)
                let bW = (cardW - 44) * 0.5
                let bY = cardY + 46
                pushSlab(x: cardX + 16, y: bY, w: bW, h: 36, clip: fullClip, fill: cBtnPrim, accent: cOk, radius: 10, kind: 2, border: 0.65)
                pushText("Share once", x: cardX + 16 + (bW - atlas.measureWidth("Share once", style: .sansButton)) * 0.5, baselineY: bY + 23, style: .sansButton, color: cOk, clip: fullClip)
                hitCallShareOnceRect = CGRect(x: CGFloat(cardX + 16), y: CGFloat(bY), width: CGFloat(bW), height: 36)

                let decX = cardX + 28 + bW
                pushSlab(x: decX, y: bY, w: bW, h: 36, clip: fullClip, fill: cBtn, accent: cMuted, radius: 10, kind: 2, border: 0.34)
                pushText("Decline", x: decX + (bW - atlas.measureWidth("Decline", style: .sansButton)) * 0.5, baselineY: bY + 23, style: .sansButton, color: cInk, clip: fullClip)
                hitCallDeclineRect = CGRect(x: CGFloat(decX), y: CGFloat(bY), width: CGFloat(bW), height: 36)
            } else {
                hitCallShareOnceRect = .zero
                hitCallDeclineRect = .zero
            }

            // Bottom 3 Darklit v2 controls: `Mute` / `Unmute`, `Camera · Screen`, `End`
            let barY = vh - bottomSafe - 62
            let gapX: Float = 10
            let muteW: Float = 88
            let endW: Float = 84
            let visW = max(118, min(168, vw - 36 - muteW - endW - gapX * 2))
            let totalBarW = muteW + visW + endW + gapX * 2
            let startX = (vw - totalBarW) * 0.5

            let muteLbl = voiceCallMuted ? "Unmute" : "Mute"
            pushSlab(x: startX, y: barY, w: muteW, h: 46, clip: fullClip, fill: voiceCallMuted ? cBtnPrim : cBtn, accent: voiceCallMuted ? cWarn : cAccent, radius: 23, kind: 2, border: 0.52)
            pushText(muteLbl, x: startX + (muteW - atlas.measureWidth(muteLbl, style: .sansButton)) * 0.5, baselineY: barY + 28, style: .sansButton, color: voiceCallMuted ? cWarn : cInk, clip: fullClip)
            hitCallMuteRect = CGRect(x: CGFloat(startX), y: CGFloat(barY), width: CGFloat(muteW), height: 46)

            let visX = startX + muteW + gapX
            pushSlab(x: visX, y: barY, w: visW, h: 46, clip: fullClip, fill: cBtn, accent: cAccent, radius: 23, kind: 2, border: 0.46)
            pushText("Camera · Screen", x: visX + (visW - atlas.measureWidth("Camera · Screen", style: .sansSmall)) * 0.5, baselineY: barY + 27.5, style: .sansSmall, color: cIce, clip: fullClip)
            hitCallVisualRect = CGRect(x: CGFloat(visX), y: CGFloat(barY), width: CGFloat(visW), height: 46)

            let endX = visX + visW + gapX
            pushSlab(x: endX, y: barY, w: endW, h: 46, clip: fullClip, fill: cBtnDanger, accent: cAlert, radius: 23, kind: 2, border: 0.72)
            pushText("End", x: endX + (endW - atlas.measureWidth("End", style: .sansButton)) * 0.5, baselineY: barY + 28, style: .sansButton, color: cAlert, clip: fullClip)
            hitCallEndRect = CGRect(x: CGFloat(endX), y: CGFloat(barY), width: CGFloat(endW), height: 46)
        } else {
            hitCallMuteRect = .zero
            hitCallVisualRect = .zero
            hitCallEndRect = .zero
            hitCallShareOnceRect = .zero
            hitCallDeclineRect = .zero
        }

        let uniformVoiceEnergy: Float = isVoiceDictating
            ? max(0.24, min(0.95, 0.24 + voiceEnergyLive * 0.72))
            : (voiceModePinned ? 0.16 : (sessionStatus == "running" ? 0.30 : 0.06))
        let useLiveSpectrum = isVoiceDictating
        let dynAccent = activeJarvisAccentColor
        var uniforms = Uniforms(
            viewportPt: SIMD2<Float>(vw, vh),
            time: elapsed,
            reducedMotion: reducedMotion ? 1.0 : 0.0,
            accentR: dynAccent.x, accentG: dynAccent.y, accentB: dynAccent.z,
            voiceEnergy: uniformVoiceEnergy,
            voiceBars0: useLiveSpectrum ? SIMD4<Float>(voiceBarsSmooth[0], voiceBarsSmooth[1], voiceBarsSmooth[2], voiceBarsSmooth[3]) : SIMD4<Float>(-1, -1, -1, -1),
            voiceBars1: useLiveSpectrum ? SIMD4<Float>(voiceBarsSmooth[4], voiceBarsSmooth[5], voiceBarsSmooth[6], voiceBarsSmooth[7]) : SIMD4<Float>(-1, -1, -1, -1),
            voiceBars2: useLiveSpectrum ? SIMD4<Float>(voiceBarsSmooth[8], voiceBarsSmooth[9], voiceBarsSmooth[10], voiceBarsSmooth[11]) : SIMD4<Float>(-1, -1, -1, -1),
            voiceBars3: useLiveSpectrum ? SIMD4<Float>(voiceBarsSmooth[12], voiceBarsSmooth[13], voiceBarsSmooth[14], voiceBarsSmooth[15]) : SIMD4<Float>(-1, -1, -1, -1)
        )

        enc.setRenderPipelineState(bgPipeline)
        enc.setFragmentBytes(&uniforms, length: MemoryLayout<Uniforms>.stride, index: 0)
        enc.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)

        if menuSlabStart > 0 {
            enc.setRenderPipelineState(slabPipeline)
            enc.setVertexBytes(&uniforms, length: MemoryLayout<Uniforms>.stride, index: 0)
            enc.setVertexBuffer(slabBuffer, offset: 0, index: 1)
            enc.setFragmentBytes(&uniforms, length: MemoryLayout<Uniforms>.stride, index: 0)
            enc.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 6, instanceCount: menuSlabStart)
        }
        if menuGlyphStart > 0 {
            enc.setRenderPipelineState(glyphPipeline)
            enc.setVertexBytes(&uniforms, length: MemoryLayout<Uniforms>.stride, index: 0)
            enc.setVertexBuffer(glyphBuffer, offset: 0, index: 1)
            enc.setFragmentTexture(atlas.texture, index: 0)
            enc.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 6, instanceCount: menuGlyphStart)
        }
        if cjkCount > 0, let cjkPipe = sceneHost.glyphPipeline, let cjkTex = sceneHost.glyphAtlas.texture, let cjkBuf = cjkGlyphBuffer {
            var cjkGlobals = cui3d_bridge_theme_globals(2, vw * dpr, vh * dpr, dpr, elapsed, dt, reducedMotion ? 1 : 0, uniformVoiceEnergy)
            enc.setRenderPipelineState(cjkPipe)
            enc.setVertexBytes(&cjkGlobals, length: MemoryLayout<cui3d_theme_globals_t>.stride, index: 0)
            enc.setVertexBuffer(cjkBuf, offset: 0, index: 1)
            enc.setFragmentTexture(cjkTex, index: 0)
            enc.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 6, instanceCount: cjkCount)
        }

        let menuSlabs = sCount - menuSlabStart
        let menuGlyphs = gCount - menuGlyphStart
        if menuSlabs > 0 {
            enc.setRenderPipelineState(slabPipeline)
            enc.setVertexBytes(&uniforms, length: MemoryLayout<Uniforms>.stride, index: 0)
            enc.setVertexBuffer(slabBuffer, offset: menuSlabStart * MemoryLayout<SlabInstance>.stride, index: 1)
            enc.setFragmentBytes(&uniforms, length: MemoryLayout<Uniforms>.stride, index: 0)
            enc.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 6, instanceCount: menuSlabs)
        }
        if menuGlyphs > 0 {
            enc.setRenderPipelineState(glyphPipeline)
            enc.setVertexBytes(&uniforms, length: MemoryLayout<Uniforms>.stride, index: 0)
            enc.setVertexBuffer(glyphBuffer, offset: menuGlyphStart * MemoryLayout<GlyphInstance>.stride, index: 1)
            enc.setFragmentTexture(atlas.texture, index: 0)
            enc.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 6, instanceCount: menuGlyphs)
        }

        enc.endEncoding()
        sceneHost.recordGpuTimestamps(commandBuffer: cmd)
        cmd.present(drawable)
        cmd.commit()

        syncAccessibilityOverlay(vw: vw, vh: vh, headerBottom: headerBottom)

        let springsSettled = !anyNodeSpringAnimating
            && abs(menuAnim - (menuOpen ? 1 : 0)) < 0.005
            && abs(modelsAnim - (modelsSheetOpen ? 1 : 0)) < 0.005
            && abs(gymAnim - (zealotGymSheetOpen ? 1 : 0)) < 0.005
            && abs(voiceCallAnim - (voiceCallOpen ? 1 : 0)) < 0.005
            && abs(voiceCardAnim - (showVoiceCard ? 1 : 0)) < 0.005
        let isIdleFrame = springsSettled
            && !localModelsCoordinator.isAnyDownloading
            && !isDraggingScroll
            && abs(scrollVel) < 0.5
            && !scrollToBottomActive
            && sessionStatus != "running"
            && !isVoiceDictating
            && !voiceModePinned
            && (!voiceCallOpen || reducedMotion)
            && !isBusyBoot
            && !isComposerFocused
        if isIdleFrame && cui3d_bridge_zeratul_is_static(&zeratulState) {
            if staticFrameAllowance > 0 {
                staticFrameAllowance -= 1
            } else {
                mtkView.isPaused = true
            }
        } else {
            staticFrameAllowance = 3
        }
    }

    func syncAccessibilityOverlay(vw: Float, vh: Float, headerBottom: Float) {
        let hasUndo = (undoSnapshot != nil && !menuOpen && !modelsSheetOpen && !zealotGymSheetOpen && !isVoiceDictating)
        let lastNodeText = nodes.last?.text ?? ""
        let expandedCount = nodes.reduce(0) { $0 + ($1.expanded ? 1 : 0) }
        let sig = "\(Int(vw))x\(Int(vh))|\(menuOpen)|\(modelsSheetOpen)|\(localModelsCoordinator.installedCount)|\(localModelsCoordinator.aggregateDownloadPercent ?? -1)|\(zealotGymSheetOpen)|\(voiceCallOpen)|\(voiceCallPhase)|\(voiceCallMuted)|\(voiceCallVisualConsentKind ?? "")|\(voiceCallUserCaption.count)|\(voiceCallAssistantCaption.count)|\(voiceCallBargeCount)|\(voicePartialPreview.count)|\(voiceActiveModelShort)|\(Int((menuAnim * 20).rounded()))|\(Int((modelsAnim * 20).rounded()))|\(Int((gymAnim * 20).rounded()))|\(computeTarget)|\(activeSessionUsingCloud)|\(activeCloudModelId)|\(voiceModePinned)|\(Int((voiceCardAnim * 20).rounded()))|\(voiceState)|\(voiceStyle)|\(voiceSendOnRelease)|\(composerText.count)|\(sessionStatus)|\(hasUndo)|\(nodes.count)|\(expandedCount)|\(Int(scrollY.rounded()))|\(approvals.count)|\(lastNodeText.count)|\(isFollowingTail)|\(hitThinkingRects.count)"
        guard sig != lastA11ySignature else { return }
        lastA11ySignature = sig

        var els: [Any] = []
        func makeEl(label: String, id: String, rect: CGRect, traits: UIAccessibilityTraits = .button, value: String? = nil) -> UIAccessibilityElement {
            let el = UIAccessibilityElement(accessibilityContainer: view as Any)
            el.accessibilityLabel = label
            el.accessibilityIdentifier = id
            el.accessibilityTraits = traits
            el.accessibilityFrameInContainerSpace = rect
            el.accessibilityValue = value
            return el
        }

        if voiceCallOpen {
            let phaseLbl = voiceCallMuted ? "Muted" : (voiceCallPhase == "speaking" ? "Speaking" : (voiceCallPhase == "thinking" ? "Thinking" : "Listening"))
            els.append(makeEl(label: "Zeratul", id: "zeratul-call-heading", rect: CGRect(x: 20, y: 48, width: 120, height: 28), traits: [.header, .staticText]))
            els.append(makeEl(label: phaseLbl, id: "zeratul-call-phase", rect: CGRect(x: CGFloat(vw - 110), y: 48, width: 90, height: 28), traits: .staticText, value: "barge=\(voiceCallBargeCount)"))
            let activeCaption = !voiceCallAssistantCaption.isEmpty ? voiceCallAssistantCaption : voiceCallUserCaption
            if !activeCaption.isEmpty {
                els.append(makeEl(label: activeCaption, id: "zeratul-call-caption", rect: CGRect(x: 20, y: CGFloat(vh * 0.62), width: CGFloat(vw - 40), height: 32), traits: .staticText))
            }
            if let vKind = voiceCallVisualConsentKind {
                let titleTxt = vKind == "camera" ? "Share camera once?" : "Share screen once?"
                els.append(makeEl(label: titleTxt, id: "zeratul-call-consent-title", rect: CGRect(x: 32, y: CGFloat(vh - 230), width: 220, height: 28), traits: .staticText))
                els.append(makeEl(label: "Share once", id: "zeratul-call-share-once", rect: hitCallShareOnceRect))
                els.append(makeEl(label: "Decline", id: "zeratul-call-decline", rect: hitCallDeclineRect))
            }
            els.append(makeEl(label: voiceCallMuted ? "Unmute" : "Mute", id: "zeratul-call-mute", rect: hitCallMuteRect))
            els.append(makeEl(label: "Camera · Screen", id: "zeratul-call-visual", rect: hitCallVisualRect))
            els.append(makeEl(label: "End", id: "zeratul-call-end", rect: hitCallEndRect))
            view.accessibilityElements = els
            return
        }

        if modelsSheetOpen {
            els.append(makeEl(label: "Local Models", id: "zeratul-models-heading", rect: CGRect(x: modelsCardRect.minX + 16, y: modelsCardRect.minY + 12, width: 180, height: 28), traits: [.header, .staticText]))
            for row in hitModelsPackActionRects {
                if let pack = LocalModelsCoordinator.PackId(rawValue: row.idx) {
                    let st = localModelsCoordinator.states[pack] ?? LocalModelsCoordinator.PackState()
                    let action = st.downloading ? "Cancel" : (st.installed ? "Remove" : "Download")
                    els.append(makeEl(label: "\(action) \(pack.title)", id: "zeratul-models-pack-\(row.idx)", rect: row.rect))
                }
            }
            let allInstalled = (localModelsCoordinator.installedCount == LocalModelsCoordinator.PackId.allCases.count)
            let ctaLbl = localModelsCoordinator.isAnyDownloading ? "Cancel downloads" : (allInstalled ? "All 3 models ready" : "Download all")
            els.append(makeEl(label: ctaLbl, id: "zeratul-models-download-all", rect: hitModelsDownloadAllRect))
            els.append(makeEl(label: "Done", id: "zeratul-models-close", rect: hitModelsCloseRect))
            view.accessibilityElements = els
            return
        }

        if zealotGymSheetOpen {
            let stageLine = gymStageNote.isEmpty ? "Stage \(gymStage)/4 · \(gymProgressPct)%" : gymStageNote
            els.append(makeEl(label: "Zealot Gym", id: "zeratul-gym-heading", rect: CGRect(x: gymCardRect.minX + 16, y: gymCardRect.minY + 12, width: 160, height: 28), traits: [.header, .staticText]))
            els.append(makeEl(label: "FeZealotQ8 · ZCT1", id: "zeratul-gym-checkpoint", rect: CGRect(x: gymCardRect.minX + 14, y: gymCardRect.minY + 56, width: gymCardRect.width - 28, height: 26), traits: .staticText))
            els.append(makeEl(label: stageLine, id: "zeratul-gym-stage", rect: CGRect(x: gymCardRect.minX + 14, y: gymCardRect.minY + 86, width: gymCardRect.width - 28, height: 26), traits: .staticText))
            els.append(makeEl(label: "Free \(gymAvailMb) MB · \(gymThermalLabel)", id: "zeratul-gym-headroom", rect: CGRect(x: gymCardRect.minX + 14, y: gymCardRect.minY + 116, width: gymCardRect.width - 28, height: 26), traits: .staticText))
            els.append(makeEl(label: gymRunningBench ? "Running…" : "Run bench", id: "zeratul-gym-run", rect: hitGymRunRect))
            els.append(makeEl(label: "Done", id: "zeratul-gym-close", rect: hitGymCloseRect))
            view.accessibilityElements = els
            return
        }

        if menuOpen {
            els.append(makeEl(label: "Menu", id: "zeratul-menu-heading", rect: CGRect(x: menuPanelRect.minX + 18, y: 54, width: 100, height: 28), traits: [.header, .staticText]))
            els.append(makeEl(label: "Close sheet", id: "zeratul-menu-close", rect: hitMenuCloseRect))
            els.append(makeEl(label: "Inference Auto", id: "zeratul-compute-auto", rect: hitMenuComputeAutoRect, value: computeTarget == "auto" ? "1" : "0"))
            els.append(makeEl(label: "Inference Local", id: "zeratul-compute-local", rect: hitMenuComputeLocalRect, value: computeTarget == "local" ? "1" : "0"))
            els.append(makeEl(label: "Inference Cloud PQ4A", id: "zeratul-compute-cloud", rect: hitMenuComputeCloudRect, value: computeTarget == "cloud" ? "1" : "0"))
            els.append(makeEl(label: "Inference Cloud TEE", id: "zeratul-compute-tee", rect: hitMenuComputeTeeRect, value: computeTarget == "tee" ? "1" : "0"))
            els.append(makeEl(label: "Voice model \(voiceActiveModelShort)", id: "zeratul-voice-model", rect: hitMenuVoiceModelRect))
            let styleTitle = voiceStyle == "prose" ? "Style: Prose" : (voiceStyle == "verbatim" ? "Style: Raw" : "Style: Code")
            els.append(makeEl(label: styleTitle, id: "zeratul-voice-style", rect: hitMenuVoiceStyleRect))
            els.append(makeEl(label: "Send on release", id: "zeratul-voice-send-on-release", rect: hitMenuVoiceSendRect, value: voiceSendOnRelease ? "1" : "0"))
            els.append(makeEl(label: "Reconnect", id: "zeratul-menu-reconnect", rect: hitMenuReconnectRect))
            els.append(makeEl(label: "Pair new Mac", id: "zeratul-menu-pair", rect: hitMenuPairNewRect))
            els.append(makeEl(label: "Unpair", id: "zeratul-menu-unpair", rect: hitMenuUnpairRect))
            els.append(makeEl(label: "Local Models", id: "zeratul-menu-local-models", rect: hitMenuLocalModelsRect))
            els.append(makeEl(label: "Voice call", id: "zeratul-menu-voice-call", rect: hitMenuVoiceCallRect))
            els.append(makeEl(label: "Zealot Gym", id: "zeratul-menu-zealot-gym", rect: hitMenuZealotGymRect))
            els.append(makeEl(label: "3D UI Lab", id: "zeratul-menu-lab", rect: hitMenuLabRect))
            els.append(makeEl(label: "Open classic web", id: "zeratul-menu-classic-web", rect: hitMenuClassicRect))
            view.accessibilityElements = els
            return
        }

        els.append(makeEl(label: "Zeratul", id: "zeratul-header-title", rect: CGRect(x: 34, y: CGFloat(headerBottom - 40), width: 110, height: 30), traits: .staticText))
        els.append(makeEl(label: "Voice mode", id: "zeratul-voice-mode-btn", rect: hitVoiceModeHdrRect, value: voiceModePinned ? "1" : "0"))
        els.append(makeEl(label: "New chat", id: "zeratul-new-chat", rect: hitNewRect))
        els.append(makeEl(label: "Menu", id: "zeratul-menu-btn", rect: hitMenuRect))

        for t in hitToolRects.suffix(4) where t.idx < nodes.count {
            let n = nodes[t.idx]
            if n.kind == .diff {
                els.append(makeEl(label: "Diff \(n.diffFilePath) +\(n.diffAdded) -\(n.diffRemoved)", id: "zeratul-diff-\(t.idx)", rect: t.rect))
            } else {
                let lbl = n.burstCount > 1 ? "Explored \(n.burstCount) steps" : "Tool \(n.toolName)"
                els.append(makeEl(label: lbl, id: "zeratul-tool-burst-\(t.idx)", rect: t.rect, value: n.expanded ? "expanded" : "collapsed"))
            }
        }
        for a in hitAllowRects {
            els.append(makeEl(label: "Allow", id: "zeratul-approval-allow-\(a.idx)", rect: a.rect))
        }
        for d in hitDenyRects {
            els.append(makeEl(label: "Deny", id: "zeratul-approval-deny-\(d.idx)", rect: d.rect))
        }
        if !hitWelcomeLocalModelsRect.isEmpty {
            els.append(makeEl(label: "Download local models", id: "zeratul-welcome-local-models", rect: hitWelcomeLocalModelsRect))
        }
        if !hitLatestRect.isEmpty {
            els.append(makeEl(label: "Latest", id: "zeratul-scroll-latest", rect: hitLatestRect))
        }

        if let last = nodes.last {
            els.append(makeEl(label: last.text, id: "zeratul-last-message", rect: CGRect(x: 16, y: CGFloat(headerBottom + 16), width: CGFloat(vw - 32), height: 64), traits: .staticText))
        }
        if let th = hitThinkingRects.last, th.idx < nodes.count {
            let expanded = nodes[th.idx].expanded || nodes[th.idx].streaming
            els.append(makeEl(
                label: expanded ? "Hide thinking trace" : "Show thinking trace",
                id: "zeratul-thinking-toggle",
                rect: th.rect,
                value: expanded ? "1" : "0"
            ))
        }
        if let fb = hitFallbackCloudRects.last {
            els.append(makeEl(label: "Cloud PQ4A", id: "zeratul-error-cloud-fallback", rect: fb.rect))
        }

        if hasUndo && !hitUndoRect.isEmpty {
            els.append(makeEl(label: "Undo", id: "zeratul-voice-undo", rect: hitUndoRect))
        }
        for jf in hitJarvisFloorRects {
            els.append(makeEl(label: "Restore 3D pane", id: "zeratul-jarvis-floor-\(jf.idx)", rect: jf.rect))
        }
        if !hitJarvisConfirmAcceptRect.isEmpty {
            els.append(makeEl(label: "Confirm", id: "zeratul-jarvis-confirm", rect: hitJarvisConfirmAcceptRect))
        }

        if isVoiceDictating {
            if !voicePartialPreview.isEmpty {
                els.append(makeEl(label: voicePartialPreview, id: "zeratul-voice-partial", rect: CGRect(x: 68, y: CGFloat(vh - 90), width: CGFloat(max(140, vw - 136)), height: 44), traits: .staticText))
            }
            els.append(makeEl(label: "Cancel", id: "zeratul-voice-cancel", rect: hitVoiceCancelRect))
            els.append(makeEl(label: "Done", id: "zeratul-voice-done", rect: hitVoiceDoneRect))
        } else {
            els.append(composerTextView)
            if hasLegacyVoiceFixtureEnv {
                els.append(legacyVoiceTestField)
            }
            if !hitMicRect.isEmpty {
                els.append(makeEl(label: "Dictate", id: "zeratul-composer-mic", rect: hitMicRect))
            }
            if !hitSendRect.isEmpty {
                let lbl = (sessionStatus == "running" && composerText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    ? "Stop generation"
                    : "Send message"
                els.append(makeEl(label: lbl, id: "zeratul-composer-send", rect: hitSendRect))
            }
        }
        view.accessibilityElements = els
    }
}
