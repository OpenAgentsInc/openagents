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
        vc.nodes = []
        vc.lastSeq = 0
        vc.resetFenwickIndex()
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

    @MainActor
    func testMessageInfoDrawerTabSuggestionAndTailSettlingParity() {
        let vc = PureGpuZeratulViewController()
        vc.loadViewIfNeeded()
        vc.nodes = []
        vc.lastSeq = 0
        vc.resetFenwickIndex()
        vc.view.frame = CGRect(x: 0, y: 0, width: 393, height: 852)
        vc.view.layoutIfNeeded()

        // 1. SSE tail-settling: intermediate assistant settles before ToolCallStart; final Done lands at tail with metrics
        vc.applyLogEntries([
            ["seq": 1, "type": "turn_start", "prompt": "Check repo status"],
            ["seq": 2, "type": "turn_event", "event": ["_tag": "Delta", "text": "Checking git status..."]],
            ["seq": 3, "type": "turn_event", "event": ["_tag": "ToolCallStart", "id": "tc_1", "name": "bash", "summary": "git status"]],
            ["seq": 4, "type": "turn_event", "event": ["_tag": "ToolCallResult", "id": "tc_1", "name": "bash", "ok": true, "preview": "clean"]],
            ["seq": 5, "type": "turn_event", "event": [
                "_tag": "Done",
                "text": "| Branch | State |\n|---|---|\n| `main` | clean |",
                "model": "openagents/pq4a",
                "ttftMs": 420.0,
                "tokensPerSecond": 112.4,
                "inputTokens": 320,
                "outputTokens": 48,
                "elapsedMs": 860.0
            ]]
        ], isInitialHydration: true)

        XCTAssertEqual(vc.nodes.last?.kind, .assistant)
        XCTAssertFalse(vc.nodes.last?.streaming ?? true)
        let tailIdx = vc.nodes.count - 1
        XCTAssertFalse(vc.nodes[tailIdx].infoExpanded, "Info metadata drawer must be hidden by default")

        let collapsedTotal = vc.fenwickTotalHeightPt(viewportWidthPt: 393)
        vc.toggleTranscriptNodeInfoExpanded(at: tailIdx, immediate: true)
        XCTAssertTrue(vc.nodes[tailIdx].infoExpanded)
        let expandedTotal = vc.fenwickTotalHeightPt(viewportWidthPt: 393)
        XCTAssertGreaterThan(expandedTotal, collapsedTotal + 25.0)
        let summary = vc.nodes[tailIdx].metrics.summaryLine(fallbackModel: "openagents/pq4a")
        XCTAssertTrue(summary.contains("112.4 tok/s"))
        XCTAssertTrue(summary.contains("420ms TTFT"))
        XCTAssertFalse(vc.nodes[tailIdx].tableSlabs.isEmpty, "GFM markdown table must emit GPU table slabs")

        // 2. Follow-up ghost suggestion acceptance fills composer and clears suggestion
        vc.composerText = ""
        vc.composerSuggestion = "Show the last 5 commits on main"
        XCTAssertTrue(vc.acceptComposerSuggestionIfPresent())
        XCTAssertEqual(vc.composerText, "Show the last 5 commits on main")
        XCTAssertTrue(vc.composerSuggestion.isEmpty)
    }

    @MainActor
    func testStandaloneIosModeWithoutPairedMacRunsToolsPersistsThreadAndSuggestsFollowUp() async {
        let tmpDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("psionic-standalone-test-\(UUID().uuidString)", isDirectory: true)
        let store = ZeratulLocalThreadStore(rootDirectory: tmpDir.appendingPathComponent("threads", isDirectory: true))
        let tools = ZeratulMobileToolRuntime(workspaceRoot: tmpDir.appendingPathComponent("ws", isDirectory: true))
        let host = ZeratulLocalDaemonHost(threadStore: store, toolRuntime: tools)

        // 1. Real sandboxed tools: list_dir, js_eval, write (diff), read, device_status (GFM table)
        let lsRes = await tools.execute(name: "list_dir", arguments: ["path": "."], pairedHostCount: 0, zealotLoaded: false, activeS2Label: "zeratul-ios")
        XCTAssertTrue(lsRes.ok)
        XCTAssertTrue(lsRes.content.contains("README.md"))

        let jsRes = await tools.execute(name: "js_eval", arguments: ["code": "6 * 7"], pairedHostCount: 0, zealotLoaded: false, activeS2Label: "zeratul-ios")
        XCTAssertTrue(jsRes.ok)
        XCTAssertEqual(jsRes.content, "42")

        let writeRes = await tools.execute(name: "write", arguments: ["path": "hello.txt", "content": "Hello standalone iOS\n"], pairedHostCount: 0, zealotLoaded: false, activeS2Label: "zeratul-ios")
        XCTAssertTrue(writeRes.ok)
        XCTAssertTrue(writeRes.preview.contains("+Hello standalone iOS"))

        let stRes = await tools.execute(name: "device_status", arguments: [:], pairedHostCount: 0, zealotLoaded: false, activeS2Label: "zeratul-ios")
        XCTAssertTrue(stRes.ok)
        XCTAssertTrue(stRes.content.contains("| Metric | Value |"))

        // 2. Real in-process Zeratul turn + persistence into ZeratulLocalThreadStore
        let thread = store.createThread(title: "Standalone Test", workspacePath: tools.workspaceRoot.path)
        let vc = PureGpuZeratulViewController()
        vc.loadViewIfNeeded()
        XCTAssertFalse(vc.isBusyBoot, "App must boot straight into Standalone iOS without a blocking Connecting... screen")
        vc.nodes = []
        vc.lastSeq = 0
        vc.resetFenwickIndex()
        vc.view.frame = CGRect(x: 0, y: 0, width: 393, height: 852)
        vc.view.layoutIfNeeded()
        vc.isStandaloneMode = true
        vc.activeSessionId = thread.id

        let exp = expectation(description: "Standalone iOS turn completes")
        host.runTurn(
            threadId: thread.id,
            prompt: "Show device status",
            computeTarget: "local",
            pairedHostCount: 0,
            zealotLoaded: false,
            scrubPrompt: { $0 },
            emit: { entry in
                vc.applyLogEntries([entry], isInitialHydration: false)
                if (entry["type"] as? String) == "turn_complete" {
                    exp.fulfill()
                }
            }
        )
        await fulfillment(of: [exp], timeout: 5.0)

        XCTAssertEqual(vc.sessionStatus, "idle")
        XCTAssertEqual(vc.nodes.last?.kind, .assistant)
        XCTAssertTrue(vc.nodes.last?.text.contains("Standalone Zeratul") ?? false)
        XCTAssertGreaterThanOrEqual(store.loadEvents(threadId: thread.id).count, 4)

        let nextPrompt = await host.suggestNextPrompt(
            lastUserPrompt: "Show device status",
            lastAssistantResponse: vc.nodes.last?.text ?? "",
            toolNames: ["device_status"]
        )
        XCTAssertNotNil(nextPrompt)
        XCTAssertFalse(nextPrompt?.isEmpty ?? true)

        // 3. Offline paired Mac MUST NEVER append a "Could not connect" / "is offline" error card
        vc.hosts = [PureGpuZeratulViewController.HostRow(hostId: "offline-mac", name: "My MacBook Pro", reachability: "offline", rttMs: nil)]
        vc.activeHostId = "offline-mac"
        vc.isStandaloneMode = true
        vc.ensureIdleSessionPrewarmed()
        XCTAssertNil(vc.idleSessionPrewarmTask, "Must not prewarm offline Mac session in Standalone mode")
        vc.appendErrorNode("Could not connect to the server.")
        vc.appendErrorNode("My MacBook Pro is offline.")
        XCTAssertFalse(vc.nodes.contains(where: { $0.kind == .error }), "Host-unreachable errors must never appear under local responses")

        // 4. Real 3-tier bundled Zeratul stack verification (#15093, #15094, #15095):
        //    (a) S1 Zealot-96M + 8 ZCT1 v3.4c cartridges bundled & live
        XCTAssertNotNil(ZealotGymHost.bundledModelDirectoryURL(), "Zealot/ must be bundled inside PsionicMobile.app")
        let s1Ok = await ZealotGymHost.shared.ensureLoaded()
        XCTAssertTrue(s1Ok, "S1 Zealot-96M must load from app bundle")
        XCTAssertGreaterThanOrEqual(Int(pmc_zealot_cartridge_count()), 8, "All 8 active ZCT1 v3.4c cartridges must mount")
        let s1Pre = await ZealotGymHost.shared.runS1PreTurn(
            prompt: "List the files in my workspace and read README.md",
            workspaceFiles: ["README.md", "notes.md"]
        )
        XCTAssertTrue(s1Pre.loaded)
        XCTAssertEqual(s1Pre.safetyVerdict, "allow")
        XCTAssertFalse(s1Pre.routeVerdict.isEmpty)
        XCTAssertGreaterThan(s1Pre.latencyMs, 0.0)

        //    (b) S1.5 Dragoon-Compact-300M NEON bundled & live compaction with verbatim error retention
        XCTAssertTrue(OnDeviceDragoonHost.shared.isBundledModelPresent, "Dragoon/ must be bundled inside PsionicMobile.app")
        let dgLoaded = await OnDeviceDragoonHost.shared.ensureLoaded()
        XCTAssertTrue(dgLoaded, "S1.5 Dragoon-Compact-300M must load from app bundle")
        let sampleLog = "PASS a.test.ts\nPASS b.test.ts\nFAIL router.ts:88 AssertionError: expected 200 got 503\nerror: 1 failed (exit code 1)\n"
        let dgRes = await OnDeviceDragoonHost.shared.compact(goal: "fix failing router test", toolOutput: sampleLog)
        XCTAssertNotNil(dgRes, "S1.5 Dragoon compact must succeed")
        XCTAssertTrue(dgRes?.compactedText.contains("AssertionError") ?? false, "Dragoon compact must preserve verbatim error line")
        XCTAssertGreaterThan(dgRes?.tokensPerSec ?? 0, 5.0)

        //    (c) S2 Qwen3-1.7B-Q4_0 Metal real multi-round `<tool_call>` Zeratul agent loop!
        XCTAssertTrue(OnDeviceQwen3Host.shared.isBundledModelPresent, "zeratul-edge.gguf must be bundled inside PsionicMobile.app")
        let llmExp = expectation(description: "3-tier Zeratul executes multi-round tool calls and grounded summary")
        let llmThread = store.createThread(title: "3-Tier Zeratul Tool Loop Test", workspacePath: tools.workspaceRoot.path)
        vc.nodes = []
        vc.lastSeq = 0
        vc.resetFenwickIndex()
        vc.activeSessionId = llmThread.id
        var seenToolCalls: [String] = []
        host.runTurn(
            threadId: llmThread.id,
            prompt: "List the files in my workspace and read README.md, then summarize what it says in one sentence.",
            computeTarget: "local",
            pairedHostCount: 0,
            zealotLoaded: true,
            scrubPrompt: { $0 },
            emit: { entry in
                if (entry["type"] as? String) == "turn_event",
                   let ev = entry["event"] as? [String: Any],
                   (ev["_tag"] as? String) == "ToolCallStart",
                   let tname = ev["name"] as? String
                {
                    seenToolCalls.append(tname)
                }
                vc.applyLogEntries([entry], isInitialHydration: false)
                if (entry["type"] as? String) == "turn_complete" {
                    llmExp.fulfill()
                }
            }
        )
        await fulfillment(of: [llmExp], timeout: 45.0)
        XCTAssertEqual(vc.sessionStatus, "idle")
        XCTAssertFalse(seenToolCalls.isEmpty, "S2 Qwen3-1.7B must emit real <tool_call> invocations (saw \(seenToolCalls))")
        let assistantNodes = vc.nodes.filter { $0.kind == .assistant }
        XCTAssertEqual(assistantNodes.count, 1, "Must never duplicate the assistant response card (saw \(assistantNodes.count))")
        XCTAssertEqual(vc.nodes.last?.kind, .assistant, "No stray Thought card may appear after the final assistant response")
        let reply = vc.nodes.last?.text ?? ""
        XCTAssertFalse(reply.isEmpty, "3-tier Zeratul must emit a real grounded assistant reply")
        XCTAssertFalse(reply.lowercased().contains("not bundled"), "Must never say weights are not bundled")
        XCTAssertFalse(reply.lowercased().contains("apple intelligence"), "Must never impersonate Apple Intelligence")
        XCTAssertGreaterThan(vc.nodes.last?.metrics.tokensPerSecond ?? 0, 1.0)

        //    (d) repo_log must forgive repo-slug path filters (e.g. "OpenAgentsInc/opensources")
        let bogusSlugLog = await tools.execute(
            name: "repo_log",
            arguments: ["limit": 10, "path": "OpenAgentsInc/opensources"],
            pairedHostCount: 0,
            zealotLoaded: true,
            activeS2Label: "Zeratul"
        )
        if tools.repoWorkspace.hasMountedPack {
            XCTAssertTrue(bogusSlugLog.ok)
            XCTAssertFalse(bogusSlugLog.content.contains("No recent commits recorded"), "repo_log must fall back cleanly instead of returning empty commits on bogus slug filter")
        }

        //    (e) write ToolCallStart -> ToolCallResult must convert the running .tool node into a settled .diff card
        vc.applyLogEntries([
            ["seq": 9001, "type": "turn_event", "event": [
                "_tag": "ToolCallStart", "id": "diff_conv_1", "name": "write", "summary": "demo.md", "rawArgs": "{\"path\":\"demo.md\"}"
            ]],
            ["seq": 9002, "type": "turn_event", "event": [
                "_tag": "ToolCallResult", "id": "diff_conv_1", "name": "write", "ok": true,
                "filePath": "demo.md", "preview": "--- a/demo.md\n+++ b/demo.md\n@@ -0,0 +1,2 @@\n+Line 1\n+Line 2"
            ]]
        ], isInitialHydration: false)
        let convNode = vc.nodes.first(where: { $0.id == "diff_conv_1" })
        XCTAssertEqual(convNode?.kind, .diff, "write ToolCallResult with unified diff must convert running .tool into .diff card")
        XCTAssertEqual(convNode?.toolStatus, "ok", "Converted .diff card must not stay stuck in running spinner state")
        XCTAssertEqual(convNode?.diffAdded, 2)

        // 5. JARVIS UI Navigation enabled by default, zero dock clutter at rest, real pink + 3D dog floor dock & restore
        XCTAssertEqual(cui3d_bridge_jarvis_snapshot().jarvis_enabled, 1, "JARVIS UI nav must be enabled by default")
        XCTAssertFalse(vc.shouldShowJarvisFloorDock, "3D floor dock must stay hidden at rest")
        let handledCoding = await vc.handleJarvisUtteranceIfApplicable("Write a TypeScript function to sum numbers")
        XCTAssertFalse(handledCoding, "Coding prompts must pass through to Zeratul agent")
        let handledPink = await vc.handleJarvisUtteranceIfApplicable("Do voice, make it pink")
        XCTAssertTrue(handledPink)
        XCTAssertEqual(cui3d_bridge_jarvis_snapshot().accent_code, 1)
        let handledDog = await vc.handleJarvisUtteranceIfApplicable("Open up a browser pane. Minimize it as a 3D model of a dog on the floor grid")
        XCTAssertTrue(handledDog)
        XCTAssertEqual(cui3d_bridge_jarvis_snapshot().floor_count, 1)
        XCTAssertEqual(cui3d_bridge_jarvis_snapshot().floor_objs.0.mesh_id, 1)
        XCTAssertTrue(vc.shouldShowJarvisFloorDock)
        XCTAssertTrue(cui3d_bridge_jarvis_restore_floor_slot(0))
        XCTAssertEqual(cui3d_bridge_jarvis_snapshot().floor_count, 0)
        cui3d_bridge_jarvis_reset(true)

        try? FileManager.default.removeItem(at: tmpDir)
    }

    @MainActor
    func testMountedOarp1ConstrainedToolSelection20PromptMultiRoundSuiteAndMaxRoundsCeiling() async {
        // 1. Verify Cloud PQ4A tool schemas have 16/16 strict:true + additionalProperties:false
        let schemas = ZeratulMobileToolRuntime.openAiToolSchemas
        XCTAssertEqual(schemas.count, 16, "Expected 16 canonical Zeratul tool schemas")
        var canonicalNames = Set<String>()
        let nTools = zll_bridge_tool_count()
        for tid in Int32(1)..<nTools {
            var buf = [CChar](repeating: 0, count: 64)
            _ = zll_bridge_tool_name(tid, &buf, buf.count)
            canonicalNames.insert(String(cString: buf))
        }
        XCTAssertEqual(canonicalNames.count, 16)
        for item in schemas {
            let fn = item["function"] as? [String: Any]
            let name = fn?["name"] as? String ?? ""
            XCTAssertTrue(canonicalNames.contains(name), "Schema tool '\(name)' must be in #authority ZllToolId enum")
            XCTAssertEqual(fn?["strict"] as? Bool, true, "Tool '\(name)' must set strict:true")
            let params = fn?["parameters"] as? [String: Any]
            XCTAssertEqual(params?["additionalProperties"] as? Bool, false, "Tool '\(name)' must set additionalProperties:false")
        }

        // 2. Verify unknown tool fallback error message reports legal tools cleanly (no "requires a paired Mac" lie)
        let tmpDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("psionic-oarp1-20p-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: tmpDir) }
        let wsDir = tmpDir.appendingPathComponent("Workspaces", isDirectory: true)
        let cacheDir = tmpDir.appendingPathComponent("Caches", isDirectory: true)
        let repoWs = RepoPackWorkspace(workspacesRoot: wsDir, cachesRoot: cacheDir, autoMountBundledDemo: true)
        XCTAssertTrue(repoWs.hasMountedPack, "Bundled OARP1 demo pack must mount for 20-prompt suite")

        let tools = ZeratulMobileToolRuntime(
            workspaceRoot: tmpDir.appendingPathComponent("fallback", isDirectory: true),
            repoWorkspace: repoWs
        )
        let unknownRes = await tools.execute(
            name: "repo_peek",
            arguments: [:],
            pairedHostCount: 0,
            zealotLoaded: true,
            activeS2Label: "Zeratul"
        )
        XCTAssertFalse(unknownRes.ok)
        XCTAssertFalse(unknownRes.content.lowercased().contains("paired mac"), "Unknown tool error must never claim it requires a paired Mac")
        XCTAssertTrue(unknownRes.content.contains("Legal on-device tools:"))
        XCTAssertTrue(unknownRes.content.contains("repo_map"))
        XCTAssertTrue(unknownRes.content.contains("web_fetch"))

        // 3. Run real 20-prompt multi-round suite on mounted OARP1 with bundled S1 Zealot + S2 Qwen3-1.7B Metal!
        XCTAssertTrue(OnDeviceQwen3Host.shared.isBundledModelPresent, "zeratul-edge.gguf must be bundled")
        let store = ZeratulLocalThreadStore(rootDirectory: tmpDir.appendingPathComponent("threads", isDirectory: true))
        let host = ZeratulLocalDaemonHost(threadStore: store, toolRuntime: tools)

        let prompts: [(prompt: String, maxRounds: Int)] = [
            ("Show recent commits", 3),
            ("Peek at AGENTS.md", 3),
            ("Inspect repo architecture and key directories", 2),
            ("What files are in apps/psionic-mobile/ios/Sources?", 3),
            ("Read README.md and summarize the project", 3),
            ("Search for ZeratulLocalDaemonHost across the repo", 3),
            ("Find Swift files in apps/psionic-mobile", 3),
            ("Check if there are any local CoW edits in the repo", 2),
            ("Summarize the latest 5 commits on main", 3),
            ("Look up package.json and describe the workspace", 3),
            ("Inspect apps/psionic-mobile/ios/project.yml", 2),
            ("Where is pmc_qwen3_score_choices defined?", 3),
            ("What tools exist in ZeratulMobileToolRuntime.swift?", 2),
            ("Show top-level folders in the mounted repository", 3),
            ("Inspect runtime/local/mobile/zeratul-local-loop.coax", 2),
            ("Check device status and mounted repo health", 2),
            ("Find Coax files under runtime/local/mobile", 3),
            ("Peek at docs/README.md if present", 2),
            ("Explain how OARP1 repo packs work in this repo", 2),
            ("Give a one-sentence overview of OpenAgents", 2)
        ]
        XCTAssertEqual(prompts.count, 20)

        var totalToolCalls = 0
        var unknownToolCalls: [String] = []
        var emptyReplies: [String] = []

        for (idx, item) in prompts.enumerated() {
            let thread = store.createThread(title: "OARP1 Prompt \(idx + 1)", workspacePath: tools.workspaceRoot.path)
            let exp = expectation(description: "OARP1 prompt \(idx + 1) completes: \(item.prompt)")
            var doneText = ""
            var turnTools: [String] = []

            host.runTurn(
                threadId: thread.id,
                prompt: item.prompt,
                computeTarget: "local",
                pairedHostCount: 0,
                zealotLoaded: true,
                maxRounds: item.maxRounds,
                scrubPrompt: { $0 },
                emit: { entry in
                    if (entry["type"] as? String) == "turn_event",
                       let ev = entry["event"] as? [String: Any],
                       let tag = ev["_tag"] as? String
                    {
                        if tag == "ToolCallStart", let tname = ev["name"] as? String {
                            turnTools.append(tname)
                            totalToolCalls += 1
                            if !canonicalNames.contains(tname) {
                                unknownToolCalls.append("[\(idx + 1)] \(tname)")
                            }
                        } else if tag == "Done", let txt = ev["text"] as? String {
                            doneText = txt
                        }
                    }
                    if (entry["type"] as? String) == "turn_complete" {
                        exp.fulfill()
                    }
                }
            )
            await fulfillment(of: [exp], timeout: 60.0)

            let trimmed = doneText.trimmingCharacters(in: .whitespacesAndNewlines)
            if trimmed.isEmpty || trimmed == "(No output generated)" {
                emptyReplies.append("[\(idx + 1)] \(item.prompt)")
            }
            XCTAssertFalse(trimmed.contains("<tool_call"), "Stage C forbid_tool_open must never leak <tool_call> (prompt \(idx + 1))")
            XCTAssertLessThanOrEqual(turnTools.count, max(1, item.maxRounds - 1), "Must respect maxRounds=\(item.maxRounds) ceiling (prompt \(idx + 1))")
        }

        XCTAssertTrue(unknownToolCalls.isEmpty, "Expected 0 unknown tool names across 20 prompts, saw: \(unknownToolCalls)")
        XCTAssertTrue(emptyReplies.isEmpty, "Expected 0 empty / '(No output generated)' replies across 20 prompts, saw: \(emptyReplies)")
        XCTAssertGreaterThan(totalToolCalls, 0, "Expected real constrained on-device tool calls across the 20-prompt OARP1 suite")
    }
}
