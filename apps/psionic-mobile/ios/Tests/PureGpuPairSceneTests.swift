import Metal
import UIKit
import XCTest
@testable import PsionicMobile

final class PureGpuPairSceneTests: XCTestCase {
    func testFourTargetStructAbiSizesAndCameraZeroPixelDrift() {
        XCTAssertEqual(MemoryLayout<cui3d_theme_globals_t>.stride, 192)
        XCTAssertEqual(MemoryLayout<cui3d_instance_t>.stride, 96)
        XCTAssertEqual(MemoryLayout<cui3d_glyph_quad_t>.stride, 64)
        XCTAssertEqual(MemoryLayout<cui3d_input_airlock_rect_t>.stride, 32)
        XCTAssertEqual(MemoryLayout<cui3d_a11y_node_rect_t>.stride, 48)
        XCTAssertEqual(MemoryLayout<cui3d_slab_header_t>.stride, 64)

        let globals = cui3d_bridge_theme_globals(2, 1179, 2556, 3.0, 0.5, 0.0083, 0, 0.0)
        XCTAssertEqual(globals.camera_pos_focal.z, 5.45, accuracy: 0.0001)
        XCTAssertEqual(globals.camera_pos_focal.w, 1.92, accuracy: 0.0001)
        XCTAssertEqual(globals.accent_tint.x, 0.420, accuracy: 0.001)

        let rect = cui3d_bridge_project_world_rect(0, 0.54, 0, 0.70, 0.16, 0.04, 393, 852)
        let midX = rect.x + rect.z * 0.5
        let midY = rect.y + rect.w * 0.5
        XCTAssertTrue(cui3d_bridge_hit_test_world_rect(midX, midY, 0, 0.54, 0, 0.70, 0.16, 0.04, 393, 852, 0))
        // 10 pt press pad boundary
        XCTAssertTrue(cui3d_bridge_hit_test_world_rect(rect.x - 9.95, midY, 0, 0.54, 0, 0.70, 0.16, 0.04, 393, 852, 10))
        XCTAssertFalse(cui3d_bridge_hit_test_world_rect(rect.x - 10.05, midY, 0, 0.54, 0, 0.70, 0.16, 0.04, 393, 852, 10))
        // 36 pt release margin boundary
        XCTAssertTrue(cui3d_bridge_hit_test_world_rect(rect.x - 35.95, midY, 0, 0.54, 0, 0.70, 0.16, 0.04, 393, 852, 36))
        XCTAssertFalse(cui3d_bridge_hit_test_world_rect(rect.x - 36.05, midY, 0, 0.54, 0, 0.70, 0.16, 0.04, 393, 852, 36))
    }

    @MainActor
    func testCoreTextGlyphAtlasZeroWarmFrameReRasterizeAndVoiceScene120Hz() {
        let dev = MTLCreateSystemDefaultDevice()
        let atlas = CoalesceCoreTextGlyphAtlas(device: dev)
        let t1 = atlas.lookupOrPackRun(text: "psi pair · 日本語ホスト 🚀", isMono: true, sizePt: 16, dpr: 3.0)
        XCTAssertNotNil(t1)
        let initialRasterCount = atlas.rasterizeCount
        XCTAssertEqual(initialRasterCount, 1)

        // Warm frame lookup hits cache with 0 re-rasterizations and pixel-snapped TextRun.shifted!
        for i in 0..<120 {
            let cached = atlas.lookupOrPackRun(text: "psi pair · 日本語ホスト 🚀", isMono: true, sizePt: 16, dpr: 3.0)
            XCTAssertNotNil(cached)
            let quad = atlas.makeShiftedGlyphQuad(
                tile: cached!,
                originPt: CGPoint(x: 24, y: 120),
                shiftPt: CGPoint(x: 0.01, y: CGFloat(i % 3) * 0.45),
                dpr: 3.0,
                color: SIMD4<Float>(0.42, 0.765, 0.847, 1.0),
                clipRectPt: CGRect(x: 0, y: 0, width: 393, height: 852)
            )
            XCTAssertEqual(quad.dst_rect.x, 24.0, accuracy: 0.0001)
        }
        XCTAssertEqual(atlas.rasterizeCount, initialRasterCount)

        // 120 Hz VoiceScene slab check
        var vst = cui3d_bridge_voice_init(0)
        XCTAssertTrue(cui3d_bridge_voice_is_static(&vst))
        cui3d_bridge_voice_set_open(&vst, 1, 3)
        let bars: [UInt8] = [32, 64, 96, 128, 160, 192, 224, 255, 224, 192, 160, 128, 96, 64, 48, 32]
        bars.withUnsafeBufferPointer { ptr in
            cui3d_bridge_voice_ingest_pcm(&vst, 18000, ptr.baseAddress, ptr.count)
        }
        var hdr = cui3d_slab_header_t()
        var insts = [cui3d_instance_t](
            repeating: cui3d_instance_t(
                rect: cui3d_v4_t(x: 0, y: 0, z: 0, w: 0),
                clip_rect: cui3d_v4_t(x: 0, y: 0, z: 0, w: 0),
                fill_color: cui3d_v4_t(x: 0, y: 0, z: 0, w: 0),
                accent_color: cui3d_v4_t(x: 0, y: 0, z: 0, w: 0),
                params: cui3d_v4_t(x: 0, y: 0, z: 0, w: 0),
                extra: cui3d_v4_t(x: 0, y: 0, z: 0, w: 0)
            ),
            count: 24
        )
        var a11y = [cui3d_a11y_node_rect_t](
            repeating: cui3d_a11y_node_rect_t(x_pt: 0, y_pt: 0, w_pt: 0, h_pt: 0, role: 0, flags: 0, label_offset: 0, label_len: 0, node_id: 0, pad0: 0),
            count: 8
        )
        var labels = [UInt8](repeating: 0, count: 256)
        var used: UInt32 = 0
        let ok = cui3d_bridge_voice_step_slab(
            &vst, 393, 852, 3.0, 2, 1.0 / 120.0,
            &hdr, &insts, insts.count, &a11y, a11y.count, &labels, labels.count, &used
        )
        XCTAssertTrue(ok)
        XCTAssertEqual(hdr.magic, CUI3D_SLAB_MAGIC)
        XCTAssertEqual(hdr.instance_count, 17)
    }

    @MainActor
    func testHundredBackgroundForegroundCyclesDrainWithin150msWithZeroDead10cc() {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 393, height: 852))
        let vc = PureGpuPairViewController(isModal: false)
        window.rootViewController = vc
        window.makeKeyAndVisible()
        vc.loadViewIfNeeded()
        vc.view.frame = window.bounds
        vc.view.layoutIfNeeded()
        vc.handleDidBecomeActive()

        guard let host = vc.sceneHost,
              let dev = MTLCreateSystemDefaultDevice(),
              let queue = dev.makeCommandQueue()
        else {
            XCTFail("Expected CoalesceSceneHost and Metal device on PureGpuPairViewController")
            return
        }

        var maxDrainMs = 0.0
        for _ in 0..<100 {
            if let inFlight = host.drainGate.beginCommandBuffer(from: queue) {
                inFlight.commit()
            }
            vc.metalView?.draw()
            vc.handleWillResignActive()
            XCTAssertFalse(host.drainGate.isSubmissionOpen)
            XCTAssertTrue(vc.metalView?.isPaused ?? true)
            maxDrainMs = max(maxDrainMs, host.drainGate.lastDrainDurationMs)
            XCTAssertLessThanOrEqual(host.drainGate.lastDrainDurationMs, 150.0)

            // Verify any stray command buffer or draw attempt while backgrounded is rejected cleanly!
            XCTAssertNil(host.drainGate.beginCommandBuffer(from: queue))
            vc.metalView?.draw()
            vc.handleDidBecomeActive()
            XCTAssertTrue(host.drainGate.isSubmissionOpen)
        }
        window.isHidden = true
        window.rootViewController = nil
        XCTAssertEqual(host.drainGate.backgroundCycleCount, 100)
        XCTAssertGreaterThanOrEqual(host.drainGate.rejectedWhileClosedCount, 100)
        XCTAssertLessThanOrEqual(maxDrainMs, 150.0)
    }

    func testThreeXDprModalCancelAndLanRowsAndLandscapeConfirmCancelParity() {
        // 1. 3x DPR Modal Cancel & LAN row rect parity vs PureGpuPairShaders.metal
        var modalSt = cui3d_bridge_pair_init(1, 0)
        var hdr = cui3d_slab_header_t()
        var insts = [cui3d_instance_t](repeating: cui3d_instance_t(), count: 24)
        var glyphs = [cui3d_glyph_quad_t](repeating: cui3d_glyph_quad_t(), count: 64)
        var a11y = [cui3d_a11y_node_rect_t](repeating: cui3d_a11y_node_rect_t(), count: 24)
        var labels = [UInt8](repeating: 0, count: 1024)
        var labelUsed: UInt32 = 0

        let dpr: Float = 3.0
        let resPx = SIMD2<Float>(1179.0, 2556.0)
        let vwPt = resPx.x / dpr // 393 pt
        let vhPt = resPx.y / dpr // 852 pt
        let topInPt: Float = 59.0
        let rightInPt: Float = 0.0

        _ = cui3d_bridge_pair_step_slab(
            &modalSt, vwPt, vhPt, dpr, topInPt, rightInPt, 34.0, 0.0,
            2, 0.016, &hdr, &insts, 24, &glyphs, 64, &a11y, 24, &labels, 1024, &labelUsed
        )
        // Shader modal Cancel formula: mPos = (vpPt.x - rightInPt - 96, topInPt + 10), mSize = (80, 40)
        let modalA11y = a11y[0 ..< Int(hdr.a11y_count)].first { $0.node_id == 100 }
        XCTAssertNotNil(modalA11y)
        if let m = modalA11y {
            XCTAssertEqual(m.x_pt, vwPt - rightInPt - 96.0, accuracy: 0.001)
            XCTAssertEqual(m.y_pt, topInPt + 10.0, accuracy: 0.001)
            XCTAssertEqual(m.w_pt, 80.0, accuracy: 0.001)
            XCTAssertEqual(m.h_pt, 40.0, accuracy: 0.001)
        }

        // LAN rows at 3x DPR
        modalSt.mode = 3
        modalSt.lan_count = 3
        _ = cui3d_bridge_pair_step_slab(
            &modalSt, vwPt, vhPt, dpr, topInPt, rightInPt, 34.0, 0.0,
            2, 0.016, &hdr, &insts, 24, &glyphs, 64, &a11y, 24, &labels, 1024, &labelUsed
        )
        let s: Float = 0.78
        let scalePt = (1.92 / 5.45) * (vhPt * 0.5)
        let cardTopPt = vhPt * 0.5 - (0.18 + 0.720 * s) * scalePt
        let cardLeftPt = vwPt * 0.5 - (0.900 * s) * scalePt
        let cardWidthPt = (1.800 * s) * scalePt
        for r in 0..<3 {
            let rowNode = a11y[0 ..< Int(hdr.a11y_count)].first { $0.node_id == UInt64(401 + r) }
            XCTAssertNotNil(rowNode)
            if let rn = rowNode {
                XCTAssertEqual(rn.x_pt, cardLeftPt + 12.0, accuracy: 0.01)
                XCTAssertEqual(rn.y_pt, cardTopPt + 38.0 + Float(r) * 35.0, accuracy: 0.01)
                XCTAssertEqual(rn.w_pt, max(cardWidthPt - 24.0, 24.0), accuracy: 0.01)
                XCTAssertEqual(rn.h_pt, 31.0, accuracy: 0.01)
            }
        }

        // 2. Landscape (852x393) Confirm Cancel interior tap returns CANCEL_SUBMODE (7), never REDEEM_PAIR (6)
        var confSt = cui3d_bridge_pair_init(0, 0)
        confSt.mode = 2
        _ = cui3d_bridge_pair_step_slab(
            &confSt, 852.0, 393.0, 3.0, 0.0, 44.0, 21.0, 44.0,
            2, 0.016, &hdr, &insts, 24, &glyphs, 64, &a11y, 24, &labels, 1024, &labelUsed
        )
        let pairBtn = insts[1]
        let cancelBtn = insts[2]
        XCTAssertGreaterThanOrEqual(cancelBtn.rect.y - (pairBtn.rect.y + pairBtn.rect.w), 4.0)
        let tapX = cancelBtn.rect.x + cancelBtn.rect.z * 0.5
        let tapY = cancelBtn.rect.y + 2.0
        _ = cui3d_bridge_pair_pointer_down(&confSt, 852.0, 393.0, 3.0, 0.0, 44.0, 21.0, 44.0, tapX, tapY)
        let act = cui3d_bridge_pair_pointer_up(&confSt, 852.0, 393.0, 3.0, 0.0, 44.0, 21.0, 44.0, tapX, tapY)
        XCTAssertEqual(act, 7) // CUI3D_PAIR_ACT_CANCEL_SUBMODE
        XCTAssertEqual(confSt.mode, 0)
    }
}
