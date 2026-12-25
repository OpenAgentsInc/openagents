import Metal
import UIKit
import WebKit
import XCTest
@testable import PsionicMobile

final class ZeratulPureGpuTests: XCTestCase {
    @MainActor
    func testZeroWebViewSteadyStateAndLegacyFullModeCoercion() {
        XCTAssertEqual(cui3d_bridge_zeratul_coerce_ui_mode(0), 0)
        XCTAssertEqual(cui3d_bridge_zeratul_coerce_ui_mode(1), 0)
        XCTAssertEqual(cui3d_bridge_zeratul_coerce_ui_mode(99), 0)

        let vc = PureGpuZeratulViewController()
        vc.loadViewIfNeeded()
        vc.view.frame = CGRect(x: 0, y: 0, width: 393, height: 852)
        vc.view.layoutIfNeeded()

        func countWebViews(in root: UIView) -> Int {
            var total = (root is WKWebView) ? 1 : 0
            for sub in root.subviews {
                total += countWebViews(in: sub)
            }
            return total
        }
        XCTAssertEqual(countWebViews(in: vc.view), 0, "Steady-state Pure-GPU Zeratul must mount 0 WKWebViews")
        XCTAssertFalse(vc.composerTextView.isHidden)
    }

    @MainActor
    func testFenwick1000TurnVirtualizedLookupAndKeyboardSpringTailSeparation() {
        let vc = PureGpuZeratulViewController()
        vc.loadViewIfNeeded()
        vc.view.frame = CGRect(x: 0, y: 0, width: 393, height: 852)
        vc.view.layoutIfNeeded()

        vc.populateSyntheticTurnsForBenchmark(count: 1000)
        let totalPt = vc.fenwickTotalHeightPt(viewportWidthPt: 393)
        XCTAssertGreaterThan(totalPt, 40_000, "Expected 1,000 turns to exceed 40,000 pt virtual height")

        let midIdx = vc.fenwickFirstVisibleTurnIndex(scrollTopPt: totalPt * 0.5, viewportWidthPt: 393)
        XCTAssertGreaterThan(midIdx, 400)
        XCTAssertLessThan(midIdx, 600)

        // 1. While following tail, software keyboard spring preserves isFollowingTail == true
        XCTAssertTrue(vc.isFollowingTailState)
        vc.simulateKeyboardHeightChange(336)
        XCTAssertTrue(vc.isFollowingTailState, "Keyboard spring must never detach tail follow")
        vc.simulateKeyboardHeightChange(0)
        XCTAssertTrue(vc.isFollowingTailState)

        // 2. Explicit user scroll up detaches tail follow; keyboard spring preserves detached state
        vc.simulateUserScrollUp(toScrollY: 1200, viewportHeightPt: 852)
        XCTAssertFalse(vc.isFollowingTailState, "User upward scroll must detach tail follow")
        vc.simulateKeyboardHeightChange(320)
        XCTAssertFalse(vc.isFollowingTailState, "Keyboard spring while detached must preserve detached state")

        // 3. Tapping Latest re-attaches tail follow
        vc.tapScrollToLatest()
        XCTAssertTrue(vc.isFollowingTailState)
    }

    @MainActor
    func testCollapsibleToolBurstInlineDiffAndSingleWinnerApprovalBroker() {
        let vc = PureGpuZeratulViewController()
        vc.loadViewIfNeeded()
        vc.view.frame = CGRect(x: 0, y: 0, width: 393, height: 852)

        vc.ingestExploratoryToolStep(id: "t1", name: "Read", summary: "fenwick.coax", output: "ok")
        vc.ingestExploratoryToolStep(id: "t2", name: "Grep", summary: "scroll_follow_next", output: "4 hits")
        vc.ingestExploratoryToolStep(id: "t3", name: "Bash", summary: "coax test", output: "passed")
        XCTAssertEqual(vc.transcriptNodeCount, 1, "Consecutive Read/Grep/Bash calls must coalesce into 1 burst row")
        XCTAssertEqual(vc.transcriptBurstCount(at: 0), 3)
        XCTAssertFalse(vc.transcriptExpanded(at: 0))

        let collapsedH = vc.fenwickTotalHeightPt(viewportWidthPt: 393)
        vc.toggleTranscriptNodeExpanded(at: 0)
        XCTAssertTrue(vc.transcriptExpanded(at: 0))
        let expandedH = vc.fenwickTotalHeightPt(viewportWidthPt: 393)
        XCTAssertGreaterThan(expandedH, collapsedH)

        vc.ingestDiffCard(
            id: "d1",
            filePath: "vendor/coax/coax/lib/ui3d/zeratul_scene.coax",
            added: 12,
            removed: 3,
            patch: "+ zeratul_step_slab()\n- legacy_full_mode()"
        )
        XCTAssertEqual(vc.transcriptNodeCount, 2)

        // SingleWinnerApprovalBroker race exclusivity
        vc.enqueueApprovalForTest(approvalId: "apr_race_1", toolName: "Bash", summary: "rm -rf tmp", riskBps: 4500)
        XCTAssertEqual(vc.pendingApprovalCount, 1)
        let firstWins = vc.trySettleApprovalSync(approvalId: "apr_race_1", decision: "allow", epoch: 101)
        let duplicateLoses = vc.trySettleApprovalSync(approvalId: "apr_race_1", decision: "deny", epoch: 102)
        XCTAssertTrue(firstWins)
        XCTAssertFalse(duplicateLoses, "Second concurrent settlement on same approval must be rejected")
    }

    @MainActor
    func testSetRangeTextDictationInsertionUndoVoiceFeedAndMetalDrain100Cycles() {
        let vc = PureGpuZeratulViewController()
        vc.loadViewIfNeeded()
        vc.view.frame = CGRect(x: 0, y: 0, width: 393, height: 852)
        vc.view.layoutIfNeeded()

        vc.setComposerDraftAndSelection("Hello world", selectedRange: NSRange(location: 6, length: 5))
        vc.applyDictationAtSelection("Zeratul", nowMs: 1_000)
        XCTAssertEqual(vc.composerText, "Hello Zeratul")
        XCTAssertTrue(vc.hasActiveDictationUndo(nowMs: 5_000))

        let undid = vc.undoLastDictation(nowMs: 5_000)
        XCTAssertTrue(undid)
        XCTAssertEqual(vc.composerText, "Hello world")
        XCTAssertFalse(vc.hasActiveDictationUndo(nowMs: 5_001))

        // Zero-JSON in-process pmc_voice feed
        let bars: [UInt8] = [32, 64, 96, 128, 160, 192, 224, 255, 220, 180, 140, 100, 80, 60, 40, 20]
        vc.feedVoicePcmDirect(rmsQ15: 4096, barsQ8: bars, orbState: CUI3D_ZVOICE_LISTENING, isOpen: true)
        XCTAssertEqual(vc.zeratulState.voice.state_code, CUI3D_ZVOICE_LISTENING)
        XCTAssertGreaterThan(vc.zeratulState.voice.rms_level, 0.1)

        // Zealot Gym 3D sheet toggle hides native composer airlock
        vc.setZealotGymSheetOpen(true)
        XCTAssertTrue(vc.zealotGymSheetOpen)
        XCTAssertTrue(vc.composerTextView.isHidden)
        vc.setZealotGymSheetOpen(false)
        XCTAssertFalse(vc.composerTextView.isHidden)

        // 100 rapid background/foreground Metal drain cycles <= 150 ms
        guard let gate = vc.sceneHost?.drainGate,
              let dev = MTLCreateSystemDefaultDevice(),
              let queue = dev.makeCommandQueue()
        else {
            XCTFail("Expected Metal device and CoalesceMetalDrainGate")
            return
        }
        var maxDrainMs: Double = 0
        for _ in 0..<100 {
            if let cb = gate.beginCommandBuffer(from: queue) {
                cb.commit()
            }
            vc.handleWillResignActive()
            maxDrainMs = max(maxDrainMs, gate.lastDrainDurationMs)
            XCTAssertNil(gate.beginCommandBuffer(from: queue))
            vc.handleDidBecomeActive()
        }
        XCTAssertEqual(gate.backgroundCycleCount, 100)
        XCTAssertLessThanOrEqual(maxDrainMs, CoalesceMetalDrainGate.maxBackgroundDrainMs)
    }
}
