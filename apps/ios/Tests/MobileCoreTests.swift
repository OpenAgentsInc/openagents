// Firm reason: 6 (XCTest unit suite verifying OpenAgents iOS Cloud Mode: #authority Coax Cloud Chat v2, durable submit/stop, Tier 1 Cloud Tools allowlist, Auto placement, Full Auto, Bi-Directional Voice Duplex, WKWebView host/bridge security, and MobileCloudSessionBridge).
import Foundation
import XCTest
@testable import OpenAgents

@MainActor
final class MobileCoreTests: XCTestCase {
    func testCloudChatV2ComputeProvenanceAndMetaCodecs() throws {
        // #authority cc_compute_valid: local compute MUST have 0 msat cost.
        XCTAssertTrue(CloudCore.isValidCompute("local", costMsat: 0))
        XCTAssertFalse(CloudCore.isValidCompute("local", costMsat: 1))
        XCTAssertTrue(CloudCore.isValidCompute("cloud", costMsat: 0))
        XCTAssertTrue(CloudCore.isValidCompute("cloud", costMsat: 250))
        XCTAssertTrue(CloudCore.isValidCompute("sandbox", costMsat: 5625))
        XCTAssertFalse(CloudCore.isValidCompute("bogus", costMsat: 0))

        // #authority cc_meta_write encodes closed pin/rename/archive mutations.
        let metaData = try XCTUnwrap(CloudCore.encodeMeta(
            operation: "ios:meta:1",
            title: "Cloud Thread",
            pinned: true,
            archived: false
        ))
        let metaJSON = try XCTUnwrap(JSONSerialization.jsonObject(with: metaData) as? [String: Any])
        XCTAssertEqual(metaJSON["schema"] as? String, ["openagents", "chat", "meta", "v2"].joined(separator: "."))
        XCTAssertEqual(metaJSON["operation_id"] as? String, "ios:meta:1")
        XCTAssertEqual(metaJSON["title"] as? String, "Cloud Thread")
        XCTAssertEqual(metaJSON["pinned"] as? Bool, true)
        XCTAssertEqual(metaJSON["archived"] as? Bool, false)
    }

    func testDurableSubmitAndStopCodecs() throws {
        // Fresh durable turn (no conversation ID => expected_revision must be 0).
        let fresh = try XCTUnwrap(CloudCore.encodeSubmit(
            operation: "ios:sub:1",
            conversation: "",
            revision: 0,
            project: "prj_0123456789abcdef0123456789abcdef",
            projectRevision: 3,
            prompt: "Run coax test on enrolled computer"
        ))
        let freshJSON = try XCTUnwrap(JSONSerialization.jsonObject(with: fresh) as? [String: Any])
        XCTAssertEqual(freshJSON["schema"] as? String, ["openagents", "chat", "submit", "v2alpha1"].joined(separator: "."))
        XCTAssertEqual(freshJSON["conversation_id"] as? String, "")
        XCTAssertEqual(freshJSON["expected_revision"] as? Int, 0)
        XCTAssertEqual(freshJSON["project_id"] as? String, "prj_0123456789abcdef0123456789abcdef")
        XCTAssertEqual(freshJSON["expected_project_revision"] as? Int, 3)

        // Existing conversation requires valid cnv_<32hex> and revision >= 1.
        XCTAssertNil(CloudCore.encodeSubmit(
            operation: "ios:sub:bad",
            conversation: "not_a_conv_id",
            revision: 1,
            prompt: "hi"
        ))
        let followUp = try XCTUnwrap(CloudCore.encodeSubmit(
            operation: "ios:sub:2",
            conversation: "cnv_0123456789abcdef0123456789abcdef",
            revision: 2,
            prompt: "Follow up"
        ))
        let followJSON = try XCTUnwrap(JSONSerialization.jsonObject(with: followUp) as? [String: Any])
        XCTAssertEqual(followJSON["conversation_id"] as? String, "cnv_0123456789abcdef0123456789abcdef")
        XCTAssertEqual(followJSON["expected_revision"] as? Int, 2)

        let uuidConv = "550e8400-e29b-41d4-a716-446655440000"
        let uuidProj = "660e8400-e29b-41d4-a716-446655440000"
        let uuidTurn = "770e8400-e29b-41d4-a716-446655440000"
        let uuidFollow = try XCTUnwrap(CloudCore.encodeSubmit(
            operation: "ios:sub:uuid",
            conversation: uuidConv,
            revision: 3,
            project: uuidProj,
            projectRevision: 1,
            prompt: "UUID follow up"
        ))
        let uuidFollowJSON = try XCTUnwrap(JSONSerialization.jsonObject(with: uuidFollow) as? [String: Any])
        XCTAssertEqual(uuidFollowJSON["conversation_id"] as? String, uuidConv)
        XCTAssertEqual(uuidFollowJSON["project_id"] as? String, uuidProj)

        let uuidStop = try XCTUnwrap(CloudCore.encodeStop(operation: "ios:stop:uuid", turn: uuidTurn))
        let uuidStopJSON = try XCTUnwrap(JSONSerialization.jsonObject(with: uuidStop) as? [String: Any])
        XCTAssertEqual(uuidStopJSON["turn_id"] as? String, uuidTurn)

        // Durable turn stop request validation (legacy trn_ remains supported).
        let stop = try XCTUnwrap(CloudCore.encodeStop(
            operation: "ios:stop:1",
            turn: "trn_0123456789abcdef0123456789abcdef"
        ))
        let stopJSON = try XCTUnwrap(JSONSerialization.jsonObject(with: stop) as? [String: Any])
        XCTAssertEqual(stopJSON["schema"] as? String, ["openagents", "chat", "stop", "v2alpha1"].joined(separator: "."))
        XCTAssertEqual(stopJSON["turn_id"] as? String, "trn_0123456789abcdef0123456789abcdef")
        XCTAssertNil(CloudCore.encodeStop(operation: "ios:stop:2", turn: "invalid_turn"))
    }

    func testTier1CloudToolsAllowlistSchemaAndPlacementClassifier() throws {
        // Tier 1 read-only allowlist enforced by Coax tool-wire.coax.
        for allowed in ["web_search", "web_fetch", "github_tree", "github_read_file", "github_search_code", "github_list_issues", "github_get_pr"] {
            XCTAssertTrue(CloudCore.isCloudToolAllowed(allowed), "Expected Tier 1 tool \(allowed) to be allowed")
        }
        for refused in ["bash", "shell", "write_file", "rm", ""] {
            XCTAssertFalse(CloudCore.isCloudToolAllowed(refused), "Expected non-Tier-1 tool \(refused) to be refused")
        }

        let tools = CloudCore.webToolsObjects()
        XCTAssertEqual(tools.count, 7)

        // Auto placement prompt classification via Coax placement-policy.coax.
        XCTAssertEqual(CloudCore.classifyPrompt("Explain how Bitcoin Taproot Assets work"), CloudCore.workReadOnly)
        XCTAssertEqual(CloudCore.classifyPrompt("Run coax test and fix the build error"), CloudCore.workCodeExec)
    }

    func testAccountCreditFormattingAndGitHubStatusParsing() {
        XCTAssertEqual(CloudUsageSnapshot.formatUsd(micros: 420_000), "$0.42")
        XCTAssertEqual(CloudUsageSnapshot.formatTokens(50_000), "50.0k")

        let credits = MobileAccountController.parseCreditFields([
            "credit_msat": 25_000_000,
            "promo_micros": 5_000_000,
            "promo_expires_at": "2027-02-25T00:00:00Z",
        ])
        XCTAssertEqual(credits.creditMsat, 25_000_000)
        XCTAssertEqual(credits.promoMicros, 5_000_000)
        XCTAssertEqual(credits.promoExpiresAt, "2027-02-25T00:00:00Z")

        let gh1 = MobileAccountController.parseGitHubStatus(["connected": true, "login": "AtlantisPleb"])
        XCTAssertTrue(gh1.connected)
        XCTAssertEqual(gh1.login, "AtlantisPleb")
        let gh2 = MobileAccountController.parseGitHubStatus(["connected": true, "username": "ada"])
        XCTAssertTrue(gh2.connected)
        XCTAssertEqual(gh2.login, "ada")
        let gh3 = MobileAccountController.parseGitHubStatus(["connected": false])
        XCTAssertFalse(gh3.connected)
        XCTAssertEqual(gh3.login, "")
    }

    func testFullAutoAndBiDirectionalVoiceDuplexPolicies() {
        XCTAssertEqual(CloudCore.fullAutoDecidePrompt(fullAuto: true, autoAnswerQuestions: true, kind: 0), 1)
        XCTAssertEqual(CloudCore.fullAutoDecidePrompt(fullAuto: true, autoAnswerQuestions: true, kind: 1), 1)
        XCTAssertEqual(CloudCore.fullAutoDecidePrompt(fullAuto: true, autoAnswerQuestions: false, kind: 1), 0)
        XCTAssertEqual(CloudCore.fullAutoDecidePrompt(fullAuto: false, autoAnswerQuestions: true, kind: 0), 0)
        XCTAssertFalse(CloudCore.fullAutoShouldGate(fullAuto: true, approvalMode: true))
        XCTAssertTrue(CloudCore.fullAutoShouldGate(fullAuto: false, approvalMode: true))

        // VAD silence auto-send & 3-frame barge-in via #authority voice-duplex.coax.
        var vd: [Int64] = [1, 0, 0, 0, 1200, 800, 2200]
        XCTAssertEqual(CloudCore.voiceDuplexVadStep(state: &vd, rmsBp: 1500, dtMs: 100), 0)
        XCTAssertEqual(CloudCore.voiceDuplexVadStep(state: &vd, rmsBp: 100, dtMs: 600), 0)
        XCTAssertEqual(CloudCore.voiceDuplexVadStep(state: &vd, rmsBp: 100, dtMs: 700), 1)

        var vdSpeak: [Int64] = [3, 0, 0, 0, 1200, 800, 2200]
        XCTAssertEqual(CloudCore.voiceDuplexVadStep(state: &vdSpeak, rmsBp: 3000, dtMs: 50), 0)
        XCTAssertEqual(CloudCore.voiceDuplexVadStep(state: &vdSpeak, rmsBp: 3000, dtMs: 50), 0)
        XCTAssertEqual(CloudCore.voiceDuplexVadStep(state: &vdSpeak, rmsBp: 3000, dtMs: 50), 2)

        let sanitized = VoiceDictationController.sanitizeForSpeech("**Done!** Check https://openagents.com/docs and:\n```swift\nlet x = 1\n```")
        XCTAssertFalse(sanitized.contains("*"))
        XCTAssertFalse(sanitized.contains("```"))
        XCTAssertFalse(sanitized.contains("https://"))
        XCTAssertTrue(sanitized.contains("Code block omitted"))

        var streamBuf = "First sentence is ready. Second sentence is still streaming"
        let firstBatch = VoiceDictationController.extractCompleteSentences(from: &streamBuf, flushAll: false)
        XCTAssertEqual(firstBatch, ["First sentence is ready."])
        XCTAssertEqual(streamBuf, "Second sentence is still streaming")
        let finalBatch = VoiceDictationController.extractCompleteSentences(from: &streamBuf, flushAll: true)
        XCTAssertEqual(finalBatch, ["Second sentence is still streaming"])
    }

    func testEffectUIMobileWebViewHostAndBridgeInvariants() throws {
        // Shared effect/ui WKWebView is the sole iOS surface (legacy Coax GPU fallback retired in #14260).
        XCTAssertEqual(MobileWebSchemeHandler.mimeType(for: "html"), "text/html; charset=utf-8")
        XCTAssertEqual(MobileWebSchemeHandler.mimeType(for: "js"), "application/javascript; charset=utf-8")
        XCTAssertEqual(MobileWebSchemeHandler.mimeType(for: "css"), "text/css; charset=utf-8")
        XCTAssertEqual(MobileWebSchemeHandler.mimeType(for: "json"), "application/json; charset=utf-8")
        XCTAssertEqual(MobileWebSchemeHandler.mimeType(for: "svg"), "image/svg+xml")

        // MobileBridgeHost strictly allows relative /api/ paths and blocks arbitrary origins or traversal.
        let okUrl = try MobileBridgeHost.validatedApiURL(from: "/api/v1/conversations?limit=50")
        XCTAssertTrue(okUrl.absoluteString.hasSuffix("/api/v1/conversations?limit=50"))
        XCTAssertThrowsError(try MobileBridgeHost.validatedApiURL(from: "https://evil.example/api/auth/me"))
        XCTAssertThrowsError(try MobileBridgeHost.validatedApiURL(from: "//evil.example/api/auth/me"))
        XCTAssertThrowsError(try MobileBridgeHost.validatedApiURL(from: "/etc/passwd"))
        XCTAssertThrowsError(try MobileBridgeHost.validatedApiURL(from: "/api/auth/me\r\nX-Inject: 1"))

        // Bundled WebUI static SPA exists inside the main iOS app bundle.
        let webUIRoot = try XCTUnwrap(Bundle.main.resourceURL?.appendingPathComponent("WebUI", isDirectory: true))
        let indexHtmlURL = webUIRoot.appendingPathComponent("index.html")
        XCTAssertTrue(FileManager.default.fileExists(atPath: indexHtmlURL.path))
        XCTAssertTrue(FileManager.default.fileExists(atPath: webUIRoot.appendingPathComponent("manifest.json").path))
        let indexHtml = try String(contentsOf: indexHtmlURL, encoding: .utf8)
        XCTAssertTrue(indexHtml.contains("http-equiv=\"Content-Security-Policy\""))
        XCTAssertFalse(indexHtml.contains("data-mobile-os=\"ios\""))

        // Strict main-frame + openagents://app securityOrigin verification on WKScriptMessage bridge (#14315).
        XCTAssertTrue(
            MobileBridgeHost.isTrustedScriptMessageOrigin(
                isMainFrame: true,
                securityProtocol: "openagents",
                securityHost: "app"
            )
        )
        XCTAssertTrue(
            MobileBridgeHost.isTrustedScriptMessageOrigin(
                isMainFrame: true,
                securityProtocol: "OPENAGENTS",
                securityHost: "APP"
            )
        )
        XCTAssertFalse(
            MobileBridgeHost.isTrustedScriptMessageOrigin(
                isMainFrame: false,
                securityProtocol: "openagents",
                securityHost: "app"
            )
        )
        XCTAssertFalse(
            MobileBridgeHost.isTrustedScriptMessageOrigin(
                isMainFrame: true,
                securityProtocol: "https",
                securityHost: "app"
            )
        )
        XCTAssertFalse(
            MobileBridgeHost.isTrustedScriptMessageOrigin(
                isMainFrame: true,
                securityProtocol: "openagents",
                securityHost: "evil"
            )
        )
        XCTAssertFalse(
            MobileBridgeHost.isTrustedScriptMessageOrigin(
                isMainFrame: true,
                securityProtocol: "",
                securityHost: ""
            )
        )

        // Default-deny navigation policy for subframes and non-openagents/about/blob schemes (#14315).
        XCTAssertEqual(
            MobileWebViewController.evaluateNavigationDecision(
                url: URL(string: "openagents://app/index.html"),
                isTargetMainFrame: true,
                isSourceMainFrame: true
            ),
            .allow
        )
        XCTAssertEqual(
            MobileWebViewController.evaluateNavigationDecision(
                url: URL(string: "about:srcdoc"),
                isTargetMainFrame: false,
                isSourceMainFrame: true
            ),
            .allow
        )
        XCTAssertEqual(
            MobileWebViewController.evaluateNavigationDecision(
                url: URL(string: "blob:openagents://app/1234"),
                isTargetMainFrame: false,
                isSourceMainFrame: true
            ),
            .allow
        )
        XCTAssertEqual(
            MobileWebViewController.evaluateNavigationDecision(
                url: nil,
                isTargetMainFrame: true,
                isSourceMainFrame: true
            ),
            .cancel
        )
        XCTAssertEqual(
            MobileWebViewController.evaluateNavigationDecision(
                url: URL(string: "openagents://evil/index.html"),
                isTargetMainFrame: true,
                isSourceMainFrame: true
            ),
            .cancel
        )
        XCTAssertEqual(
            MobileWebViewController.evaluateNavigationDecision(
                url: URL(string: "openagents://app/index.html"),
                isTargetMainFrame: false,
                isSourceMainFrame: true
            ),
            .cancel
        )
        XCTAssertEqual(
            MobileWebViewController.evaluateNavigationDecision(
                url: URL(string: "data:text/html,<h1>x</h1>"),
                isTargetMainFrame: false,
                isSourceMainFrame: true
            ),
            .cancel
        )
        XCTAssertEqual(
            MobileWebViewController.evaluateNavigationDecision(
                url: URL(string: "javascript:alert(1)"),
                isTargetMainFrame: true,
                isSourceMainFrame: true
            ),
            .cancel
        )
        XCTAssertEqual(
            MobileWebViewController.evaluateNavigationDecision(
                url: URL(string: "https://evil.example/subframe"),
                isTargetMainFrame: false,
                isSourceMainFrame: true
            ),
            .cancel
        )
        XCTAssertEqual(
            MobileWebViewController.evaluateNavigationDecision(
                url: URL(string: "https://evil.example/popup"),
                isTargetMainFrame: true,
                isSourceMainFrame: false
            ),
            .cancel
        )
        let extURL = try XCTUnwrap(URL(string: "https://openagents.com/docs"))
        XCTAssertEqual(
            MobileWebViewController.evaluateNavigationDecision(
                url: extURL,
                isTargetMainFrame: true,
                isSourceMainFrame: true
            ),
            .openExternalAndCancel(extURL)
        )

        XCTAssertEqual(MobileBridgeHost.bareHandlerName, "oaDesktop")
    }

    func testAppSSEFrameParserAndSessionSnapshotDiffer() throws {
        // 1. Byte-safe SSE parser preserves frame boundaries, ignores pings, and handles split UTF-8.
        var sse = AppSSEFrameParser()
        let rawSSE = ": ping\r\n\r\nevent: snapshot\r\nid: 1\r\ndata: {\"ok\":true,\r\ndata: \"emoji\":\"🚀\"}\r\n\r\n"
        var frames: [AppSSEFrame] = []
        for byte in Data(rawSSE.utf8) {
            if let f = sse.append(byte: byte) { frames.append(f) }
        }
        XCTAssertEqual(frames.count, 1)
        XCTAssertEqual(frames[0].event, "snapshot")
        XCTAssertEqual(frames[0].data, "{\"ok\":true,\n\"emoji\":\"🚀\"}")

        // 2. Streaming thought deltas -> incremental reply deltas -> finished with zero duplication.
        let startSnap = try XCTUnwrap(AppSessionSnapshot.parse([
            "sessionId": "conv-1",
            "seq": 1,
            "status": "running",
            "activeTurn": 1,
            "messages": [
                ["id": "m1", "role": "user", "turn": 1, "thinking": "", "text": "Who are you", "tools": [], "ending": NSNull(), "streaming": false],
            ],
        ]))
        var differ = AppSessionSnapshotDiffer.fromTurnStartSnapshot(startSnap)

        let snap1 = try XCTUnwrap(AppSessionSnapshot.parse([
            "sessionId": "conv-1",
            "seq": 2,
            "status": "running",
            "activeTurn": 1,
            "messages": [
                ["id": "m1", "role": "user", "turn": 1, "thinking": "", "text": "Who are you", "tools": [], "ending": NSNull(), "streaming": false],
                [
                    "id": "m2", "role": "assistant", "turn": 1, "thinking": "Thinking...", "text": "",
                    "tools": [],
                    "activity": [
                        ["id": "a1", "kind": "thought", "text": "Thinking", "running": true],
                    ],
                    "ending": NSNull(), "streaming": true,
                ],
            ],
        ]))
        let ev1 = differ.apply(snap1)
        XCTAssertEqual(ev1.count, 1)
        XCTAssertEqual(ev1[0]["kind"] as? String, "thought")
        XCTAssertEqual(ev1[0]["text"] as? String, "Thinking")

        let snap2 = try XCTUnwrap(AppSessionSnapshot.parse([
            "sessionId": "conv-1",
            "seq": 3,
            "status": "running",
            "activeTurn": 1,
            "messages": [
                ["id": "m1", "role": "user", "turn": 1, "thinking": "", "text": "Who are you", "tools": [], "ending": NSNull(), "streaming": false],
                [
                    "id": "m2", "role": "assistant", "turn": 1, "thinking": "Thinking more.", "text": "I'm OpenAgents",
                    "tools": [],
                    "activity": [
                        ["id": "a1", "kind": "thought", "text": "Thinking more.", "running": false],
                    ],
                    "ending": NSNull(), "streaming": true,
                ],
            ],
        ]))
        let ev2 = differ.apply(snap2)
        XCTAssertEqual(ev2.map { $0["kind"] as? String }, ["thought", "reply"])
        XCTAssertEqual(ev2[0]["text"] as? String, " more.")
        XCTAssertEqual(ev2[1]["text"] as? String, "I'm OpenAgents")

        // Re-applying identical snapshot emits zero duplicate events (idempotent on reconnect).
        XCTAssertTrue(differ.apply(snap2).isEmpty)

        let snap3 = try XCTUnwrap(AppSessionSnapshot.parse([
            "sessionId": "conv-1",
            "seq": 4,
            "status": "ready",
            "activeTurn": 1,
            "messages": [
                ["id": "m1", "role": "user", "turn": 1, "thinking": "", "text": "Who are you", "tools": [], "ending": NSNull(), "streaming": false],
                [
                    "id": "m2", "role": "assistant", "turn": 1, "thinking": "Thinking more.", "text": "I'm OpenAgents!",
                    "tools": [],
                    "activity": [
                        ["id": "a1", "kind": "thought", "text": "Thinking more.", "running": false],
                    ],
                    "ending": "finished", "streaming": false,
                ],
            ],
        ]))
        let ev3 = differ.apply(snap3)
        XCTAssertEqual(ev3.map { $0["kind"] as? String }, ["reply", "ended"])
        XCTAssertEqual(ev3[0]["text"] as? String, "!")
        XCTAssertEqual(ev3[1]["ending"] as? String, "finished")
        XCTAssertTrue(differ.isFinished)

        // 3. Follow-up turn #2 ignores turn #1 assistant message and diffs multi-step tools cleanly.
        let turn2Start = try XCTUnwrap(AppSessionSnapshot.parse([
            "sessionId": "conv-1",
            "seq": 5,
            "status": "running",
            "activeTurn": 2,
            "messages": [
                ["id": "m1", "role": "user", "turn": 1, "thinking": "", "text": "Who are you", "tools": [], "ending": NSNull(), "streaming": false],
                ["id": "m2", "role": "assistant", "turn": 1, "thinking": "", "text": "I'm OpenAgents!", "tools": [], "ending": "finished", "streaming": false],
                ["id": "m3", "role": "user", "turn": 2, "thinking": "", "text": "List files", "tools": [], "ending": NSNull(), "streaming": false],
            ],
        ]))
        var differ2 = AppSessionSnapshotDiffer.fromTurnStartSnapshot(turn2Start)
        XCTAssertTrue(differ2.apply(turn2Start).isEmpty)

        let turn2Running = try XCTUnwrap(AppSessionSnapshot.parse([
            "sessionId": "conv-1",
            "seq": 6,
            "status": "running",
            "activeTurn": 2,
            "messages": [
                ["id": "m1", "role": "user", "turn": 1, "thinking": "", "text": "Who are you", "tools": [], "ending": NSNull(), "streaming": false],
                ["id": "m2", "role": "assistant", "turn": 1, "thinking": "", "text": "I'm OpenAgents!", "tools": [], "ending": "finished", "streaming": false],
                ["id": "m3", "role": "user", "turn": 2, "thinking": "", "text": "List files", "tools": [], "ending": NSNull(), "streaming": false],
                [
                    "id": "m4", "role": "assistant", "turn": 2, "thinking": "", "text": "",
                    "tools": [],
                    "activity": [
                        ["id": "s1", "kind": "said", "text": "Checking files.", "running": false],
                        ["id": "c1", "kind": "command", "command": "ls -la", "running": true],
                    ],
                    "ending": NSNull(), "streaming": true,
                ],
            ],
        ]))
        let t2Ev1 = differ2.apply(turn2Running)
        XCTAssertEqual(t2Ev1.map { $0["kind"] as? String }, ["reply", "ask"])
        XCTAssertEqual(t2Ev1[0]["text"] as? String, "Checking files.")
        XCTAssertEqual(t2Ev1[1]["command"] as? String, "ls -la")

        let turn2Done = try XCTUnwrap(AppSessionSnapshot.parse([
            "sessionId": "conv-1",
            "seq": 7,
            "status": "ready",
            "activeTurn": 2,
            "messages": [
                ["id": "m1", "role": "user", "turn": 1, "thinking": "", "text": "Who are you", "tools": [], "ending": NSNull(), "streaming": false],
                ["id": "m2", "role": "assistant", "turn": 1, "thinking": "", "text": "I'm OpenAgents!", "tools": [], "ending": "finished", "streaming": false],
                ["id": "m3", "role": "user", "turn": 2, "thinking": "", "text": "List files", "tools": [], "ending": NSNull(), "streaming": false],
                [
                    "id": "m4", "role": "assistant", "turn": 2, "thinking": "", "text": "Found README.md.",
                    "tools": [],
                    "activity": [
                        ["id": "s1", "kind": "said", "text": "Checking files.", "running": false],
                        ["id": "c1", "kind": "command", "command": "ls -la", "exit": 0, "timedOut": false, "output": "README.md", "running": false],
                        ["id": "v1", "kind": "view", "path": "README.md", "found": true, "running": false],
                    ],
                    "ending": "finished", "streaming": false,
                ],
            ],
        ]))
        let t2Ev2 = differ2.apply(turn2Done)
        XCTAssertEqual(t2Ev2.map { $0["kind"] as? String }, ["command", "view", "reply", "ended"])
        XCTAssertEqual(t2Ev2[0]["output"] as? String, "README.md")
        XCTAssertEqual(t2Ev2[1]["path"] as? String, "README.md")
        XCTAssertEqual(t2Ev2[2]["text"] as? String, "Found README.md.")
        XCTAssertEqual(t2Ev2[3]["ending"] as? String, "finished")

        // 4. Fallback synthesis from thinking + tools when `activity` is absent.
        let legacySnap = try XCTUnwrap(AppSessionSnapshot.parse([
            "sessionId": "conv-legacy",
            "seq": 2,
            "status": "ready",
            "activeTurn": 1,
            "messages": [
                [
                    "id": "m-legacy", "role": "assistant", "turn": 1,
                    "thinking": "Reasoning text", "text": "Final answer",
                    "tools": [
                        ["id": "t1", "kind": "command", "command": "pwd", "path": "", "found": true, "exit": 0, "timedOut": false, "output": "/workspace"],
                    ],
                    "ending": "finished", "streaming": false,
                ],
            ],
        ]))
        var legacyDiffer = AppSessionSnapshotDiffer(targetTurn: 1, baselineAssistantCount: 0)
        let legacyEvs = legacyDiffer.apply(legacySnap)
        XCTAssertEqual(legacyEvs.map { $0["kind"] as? String }, ["thought", "command", "reply", "ended"])

        // 5. Error turn does not duplicate lastError into reply prose.
        let errSnap = try XCTUnwrap(AppSessionSnapshot.parse([
            "sessionId": "conv-err",
            "seq": 2,
            "status": "error",
            "activeTurn": 1,
            "lastError": "Sandbox unavailable",
            "messages": [
                [
                    "id": "m-err", "role": "assistant", "turn": 1,
                    "thinking": "", "text": "Sandbox unavailable", "tools": [],
                    "ending": "failed", "streaming": false,
                ],
            ],
        ]))
        var errDiffer = AppSessionSnapshotDiffer(targetTurn: 1, baselineAssistantCount: 0)
        let errEvs = errDiffer.apply(errSnap)
        XCTAssertEqual(errEvs.map { $0["kind"] as? String }, ["ended"])
        XCTAssertEqual(errEvs[0]["ending"] as? String, "error")
        XCTAssertEqual(errEvs[0]["text"] as? String, "Sandbox unavailable")
    }

    func testMobileCloudSessionBridgeBlocksUnauthedInference() {
        let unauthedAuth = AppAuth(
            origin: "https://openagents.com",
            store: InMemoryTokenStore(tokens: nil),
            device: nil
        )
        let acct = MobileAccountController(auth: unauthedAuth)
        let bridge = MobileCloudSessionBridge(account: acct)
        var events: [[String: Any]] = []
        bridge.onAppEvent = { events.append($0) }

        // Strict zero-unauthed-inference: submitPrompt MUST refuse and emit signed_out.
        XCTAssertFalse(bridge.submitPrompt("Who are you"))
        XCTAssertEqual(events.last?["kind"] as? String, "auth")
        XCTAssertEqual(events.last?["state"] as? String, "signed_out")

        // Safe session ID validation rejects traversal/whitespace.
        XCTAssertTrue(MobileCloudSessionBridge.isSafeSessionId("550e8400-e29b-41d4-a716-446655440000"))
        XCTAssertFalse(MobileCloudSessionBridge.isSafeSessionId("../etc/passwd"))
        XCTAssertFalse(MobileCloudSessionBridge.isSafeSessionId(""))
    }

    func testMobileIdeModelStatsAndApprovalBridge() throws {
        let snap = try XCTUnwrap(AppSessionSnapshot.parse([
            "sessionId": "550e8400-e29b-41d4-a716-446655440000",
            "seq": 4,
            "status": "ready",
            "activeTurn": 2,
            "cwd": "/workspace/openagents",
            "model": "google/gemini-4-carbon",
            "stats": [
                "inputTokens": 4200,
                "outputTokens": 1100,
                "reasoningTokens": 300,
                "cacheReadTokens": 800,
                "costUsd": 0.0125,
            ],
            "messages": [],
        ]))
        XCTAssertEqual(snap.cwd, "/workspace/openagents")
        XCTAssertEqual(snap.model, "google/gemini-4-carbon")
        XCTAssertEqual(snap.stats?.inputTokens, 4200)
        XCTAssertEqual(snap.stats?.outputTokens, 1100)
        XCTAssertEqual(snap.stats?.reasoningTokens, 300)
        XCTAssertEqual(snap.stats?.cacheReadTokens, 800)
        XCTAssertEqual(snap.stats?.costUsd ?? 0, 0.0125, accuracy: 0.0001)

        let unauthedAuth = AppAuth(
            origin: "https://openagents.com",
            store: InMemoryTokenStore(tokens: nil),
            device: nil
        )
        let acct = MobileAccountController(auth: unauthedAuth)
        let bridge = MobileCloudSessionBridge(account: acct)
        var ideEvents: [[String: Any]] = []
        bridge.onIdeEvent = { ideEvents.append($0) }

        let origModel = bridge.selectedModel
        let origApprovals = bridge.interactiveApprovals
        defer {
            bridge.setSelectedModel(origModel)
            bridge.setInteractiveApprovals(origApprovals)
        }

        bridge.setSelectedModel("agent-q/agent-q")
        XCTAssertEqual(bridge.selectedModel, "agent-q/agent-q")
        // Non-Agent-Q / unknown model IDs are ignored safely (#14457).
        bridge.setSelectedModel("google/gemini-4-hydrogen")
        XCTAssertEqual(bridge.selectedModel, "agent-q/agent-q")
        bridge.setSelectedModel("invalid/model")
        XCTAssertEqual(bridge.selectedModel, "agent-q/agent-q")

        bridge.setInteractiveApprovals(true)
        XCTAssertTrue(bridge.interactiveApprovals)

        bridge.setConversation("550e8400-e29b-41d4-a716-446655440000")
        XCTAssertEqual(bridge.activeConversationID, "550e8400-e29b-41d4-a716-446655440000")
        bridge.setConversation("")
        XCTAssertNil(bridge.activeConversationID)
        XCTAssertEqual(ideEvents.last?["kind"] as? String, "session")
        XCTAssertEqual(ideEvents.last?["sessionId"] as? String, "")
    }

    @MainActor
    func testMobileColorThemeSpecAndEnvironmentTargetPersistence() {
        let origTheme = MobileColorThemeSpec.loadPersisted()
        defer { MobileColorThemeSpec.savePersisted(origTheme) }

        // Darklit is the only theme: every old name maps to the #000000 ground, always dark.
        for legacy in MobileColorThemeSpec.legacyIds.union(["darklit", "does-not-exist", ""]) {
            let spec = MobileColorThemeSpec.resolve(legacy)
            XCTAssertEqual(spec.id, "darklit")
            XCTAssertTrue(spec.isDark)
            XCTAssertEqual(spec.polarity, "dark")
            XCTAssertEqual(spec.red, 0.0)
            XCTAssertEqual(spec.green, 0.0)
            XCTAssertEqual(spec.blue, 0.0)
        }
        XCTAssertEqual(MobileColorThemeSpec.resolve(nil), MobileColorThemeSpec.darklit)

        let shell = MobileShellState()
        shell.setColorTheme("light")
        XCTAssertEqual(shell.activeColorTheme.id, "darklit")
        XCTAssertTrue(shell.activeColorTheme.isDark)
        XCTAssertEqual(MobileColorThemeSpec.loadPersisted().id, "darklit")

        shell.previewColorTheme("dark-midnight")
        XCTAssertEqual(shell.activeColorTheme, MobileColorThemeSpec.darklit)

        // Environment & desktop target selection persists cleanly on MobileCloudSessionBridge.
        let unauthedAuth = AppAuth(
            origin: "https://openagents.com",
            store: InMemoryTokenStore(tokens: nil),
            device: nil
        )
        let acct = MobileAccountController(auth: unauthedAuth)
        let bridge = MobileCloudSessionBridge(account: acct)
        let origEnv = bridge.activeEnvironmentId
        let origTarget = bridge.activeExecutionTarget
        let origHost = bridge.activeDesktopHostId ?? ""
        let origCwd = bridge.activeDesktopCwd ?? ""
        defer {
            bridge.setEnvironment(environmentId: origEnv, executionTarget: origTarget, desktopHostId: origHost, desktopCwd: origCwd)
        }

        bridge.setEnvironment(environmentId: "env_custom_1", executionTarget: "cloud", desktopHostId: "", desktopCwd: "")
        XCTAssertEqual(bridge.activeEnvironmentId, "env_custom_1")
        XCTAssertEqual(bridge.activeExecutionTarget, "cloud")
        XCTAssertNil(bridge.activeDesktopHostId)
        XCTAssertNil(bridge.activeDesktopCwd)

        let cloudBody = bridge.buildCreateConversationBody()
        XCTAssertEqual(cloudBody["sourceDevice"] as? String, "ios")
        XCTAssertEqual(cloudBody["executionTarget"] as? String, "cloud")
        XCTAssertEqual(cloudBody["environmentId"] as? String, "env_custom_1")
        XCTAssertNil(cloudBody["desktopHostId"])

        bridge.setEnvironment(environmentId: "env_custom_1", executionTarget: "desktop", desktopHostId: "host_mac_1", desktopCwd: "/Users/chris/work/openagents")
        XCTAssertEqual(bridge.activeExecutionTarget, "desktop")
        XCTAssertEqual(bridge.activeDesktopHostId, "host_mac_1")
        XCTAssertEqual(bridge.activeDesktopCwd, "/Users/chris/work/openagents")

        let desktopBody = bridge.buildCreateConversationBody()
        XCTAssertEqual(desktopBody["sourceDevice"] as? String, "ios")
        XCTAssertEqual(desktopBody["executionTarget"] as? String, "desktop")
        XCTAssertEqual(desktopBody["desktopHostId"] as? String, "host_mac_1")
        XCTAssertNil(desktopBody["environmentId"])

        // Cloud API allowlist parity includes /api/chat/environments/v1 (#14349), /api/desktop/pair (#14351), /api/sync/promote (#14354).
        XCTAssertTrue(MobileCloudSessionBridge.isAllowedCloudApiPath("/api/chat/environments/v1"))
        XCTAssertTrue(MobileCloudSessionBridge.isAllowedCloudApiPath("/api/desktop/hosts"))
        XCTAssertTrue(MobileCloudSessionBridge.isAllowedCloudApiPath("/api/desktop/pair/approve"))
        XCTAssertTrue(MobileCloudSessionBridge.isAllowedCloudApiPath("/api/sync/promote"))

        // APNs device token hex encoding (#14438) & generated Darklit tokens (#14439).
        XCTAssertEqual(TurnNotifications.encodeDeviceTokenHex(Data([0xde, 0xad, 0xbe, 0xef, 0x01])), "deadbeef01")
        XCTAssertEqual(DarklitTokens.voidRgb.red, 0.0)
        XCTAssertEqual(DarklitTokens.voidRgb.green, 0.0)
        XCTAssertEqual(DarklitTokens.voidRgb.blue, 0.0)
        XCTAssertTrue(MobileCloudSessionBridge.isAllowedCloudApiPath("/api/desktop/token"))
        XCTAssertTrue(MobileCloudSessionBridge.isAllowedCloudApiPath("/api/sessions/conv_1/handoff-target"))
        XCTAssertTrue(MobileCloudSessionBridge.isAllowedCloudApiPath("/api/v1/conversations?limit=50"))
        XCTAssertTrue(MobileCloudSessionBridge.isAllowedCloudApiPath("/api/v1/conversations/conv_1"))
        XCTAssertTrue(MobileCloudSessionBridge.isAllowedCloudApiPath("/api/mesh"))
        XCTAssertTrue(MobileCloudSessionBridge.isAllowedCloudApiPath("/api/mesh/overview"))
        XCTAssertTrue(MobileCloudSessionBridge.isAllowedCloudApiPath("/api/mesh?tab=earn"))
        XCTAssertTrue(MobileCloudSessionBridge.isAllowedCloudApiPath("/api/xp/swarm/claim"))
        XCTAssertTrue(MobileCloudSessionBridge.isAllowedCloudApiPath("/api/credits/status"))
        XCTAssertTrue(MobileCloudSessionBridge.isAllowedCloudApiPath("/api/v1/credits/ledger?limit=24"))
        XCTAssertTrue(MobileCloudSessionBridge.isAllowedCloudApiPath("/api/v1/chat/completions"))
        XCTAssertFalse(MobileCloudSessionBridge.isAllowedCloudApiPath("/api/admin/secret"))
        XCTAssertFalse(MobileCloudSessionBridge.isAllowedCloudApiPath("/api/environments/../secret"))
        XCTAssertFalse(MobileCloudSessionBridge.isAllowedCloudApiPath("/api/mesh/../admin"))

        // Wave T4 Local Direct Pairing state transitions (#14462).
        let origLocalOrigin = bridge.localPairedOrigin
        let origLocalToken = bridge.localPairingToken
        defer {
            if let origLocalOrigin {
                bridge.setLocalPairedHost(origin: origLocalOrigin, pairingToken: origLocalToken)
            } else {
                bridge.clearLocalPairedHost()
            }
        }
        var appEvents: [[String: Any]] = []
        bridge.onAppEvent = { appEvents.append($0) }

        bridge.setLocalPairedHost(origin: "http://100.64.0.12:47110/", pairingToken: "tok_local_1")
        XCTAssertTrue(bridge.isLocalDirectPaired)
        XCTAssertEqual(bridge.runtimeTrack, "local")
        XCTAssertEqual(bridge.localPairedOrigin, "http://100.64.0.12:47110")
        XCTAssertEqual(appEvents.last?["kind"] as? String, "mode_state")
        XCTAssertEqual(appEvents.last?["track"] as? String, "local")

        bridge.clearLocalPairedHost()
        XCTAssertFalse(bridge.isLocalDirectPaired)
        XCTAssertEqual(bridge.runtimeTrack, "pro")
        XCTAssertNil(bridge.localPairedOrigin)
        XCTAssertEqual(appEvents.last?["track"] as? String, "pro")
    }

    @MainActor
    func testPairedMacPlanQuestionModeToggleAndLargeSnapshotOffload() throws {
        let unauthedAuth = AppAuth(
            origin: "https://openagents.com",
            store: InMemoryTokenStore(tokens: nil),
            device: nil
        )
        let acct = MobileAccountController(auth: unauthedAuth)
        let bridge = MobileCloudSessionBridge(account: acct)
        let origMode = bridge.permissionMode
        defer { bridge.setPermissionMode(origMode) }

        var ideEvents: [[String: Any]] = []
        bridge.onIdeEvent = { ideEvents.append($0) }

        bridge.setPermissionMode("plan")
        XCTAssertEqual(bridge.permissionMode, "plan")
        XCTAssertEqual(ideEvents.last?["kind"] as? String, "permission_mode")
        XCTAssertEqual(ideEvents.last?["permissionMode"] as? String, "plan")

        let toggled = bridge.togglePlanMode()
        XCTAssertEqual(toggled, "auto")
        XCTAssertEqual(bridge.permissionMode, "auto")

        // Plan approval & Request Changes payloads
        let planApprove = MobileCloudSessionBridge.buildPermitReplyPayload(
            ticket: 42,
            approved: true,
            option: "approve_plan",
            why: nil
        )
        XCTAssertEqual(planApprove["answer"] as? Bool, true)
        XCTAssertEqual(planApprove["ticket"] as? Int, 42)
        XCTAssertEqual(planApprove["option"] as? String, "approve_plan")

        let planReject = MobileCloudSessionBridge.buildPermitReplyPayload(
            ticket: 43,
            approved: false,
            option: nil,
            why: "Split migration into two steps"
        )
        XCTAssertEqual(planReject["answer"] as? Bool, false)
        XCTAssertEqual(planReject["why"] as? String, "Split migration into two steps")

        // Paired Mac ask_question permit emits structured question_asked with options
        let questionSnapJSON: [String: Any] = [
            "sessionId": "550e8400-e29b-41d4-a716-446655440000",
            "seq": 9,
            "status": "running",
            "activeTurn": 1,
            "cwd": "/Users/dev/repo",
            "model": "gemini-4-neon",
            "pendingPermit": [
                "ticket": 77,
                "kind": "ask_question",
                "question": true,
                "title": "Which database driver should we target?",
                "command": "",
                "options": ["node:sqlite (Recommended)", "Postgres"],
            ],
            "messages": [
                [
                    "id": "msg-large",
                    "role": "assistant",
                    "turn": 1,
                    "thinking": "",
                    "text": String(repeating: "A", count: 120_000),
                    "streaming": true,
                ],
            ],
        ]
        let snapData = try JSONSerialization.data(withJSONObject: questionSnapJSON)
        XCTAssertGreaterThan(snapData.count, 100_000)
        let parsedSnap = try XCTUnwrap(AppSessionSnapshot.parse(data: snapData))
        bridge.applySnapshotForTesting(
            parsedSnap,
            conversationId: "550e8400-e29b-41d4-a716-446655440000",
            clientConversationId: "550e8400-e29b-41d4-a716-446655440000"
        )
        let qEvent = ideEvents.first { ($0["kind"] as? String) == "question_asked" }
        XCTAssertNotNil(qEvent)
        let reqObj = qEvent?["request"] as? [String: Any]
        XCTAssertEqual(reqObj?["ticket"] as? Int, 77)
        XCTAssertEqual(reqObj?["options"] as? [String], ["node:sqlite (Recommended)", "Postgres"])
    }

    @MainActor
    func testDevSparkWalletBridgeAndCoaxC11Policy() async {
        // 1. Direct Coax #authority C11 policy checks compiled into gallery.c
        XCTAssertEqual(oa_cc_wallet_may_send(1, 1000, 10, 50, 5000, 100, 200), 0)
        XCTAssertEqual(oa_cc_wallet_may_send(1, 1000, 60, 50, 5000, 100, 200), 1)
        XCTAssertEqual(oa_cc_wallet_rpc_spend_admit(true, false, 1000, 10, 50, 5000, 100, 200), 2)
        XCTAssertEqual(oa_cc_wallet_wb_status(2, 0), 2)
        XCTAssertEqual(oa_cc_wallet_wb_value(2, 0), -1)

        // 2. Deterministic RFC-4122 UUIDv5 TransferId normalization
        let receiptKey = String(repeating: "a", count: 64) + "-worker"
        let u1 = SparkBridgeHost.normalizeTransferId(receiptKey)
        let u2 = SparkBridgeHost.normalizeTransferId(receiptKey)
        XCTAssertEqual(u1, u2)
        XCTAssertEqual(u1.count, 36)
        XCTAssertNotNil(UUID(uuidString: u1))

        // 3. Dev flag disabled fails closed
        let host = SparkBridgeHost(transport: SimulatedDevSparkTransport(initialBalanceSats: 10_000))
        host.setEnabledForTests(false)
        let disabled = await host.handle(method: "wallet.status", params: [:])
        XCTAssertEqual(disabled["ok"] as? Bool, false)
        XCTAssertEqual(disabled["status"] as? String, "disabled")

        // 4. Dev flag enabled exercises status, receive, quote, denied pay, approved pay, and P2MR sweep
        host.setEnabledForTests(true)
        let st = await host.handle(method: "wallet.status", params: [:])
        XCTAssertEqual(st["ok"] as? Bool, true)
        XCTAssertEqual(st["balanceSats"] as? Int64, 10_000)

        let dest = "spark1pgssy689z40w8qrgawmakt5c054rfjvffjwpj9anaa390d9xmtksl36wetzhxk"
        let denied = await host.handle(
            method: "wallet.pay",
            params: ["destination": dest, "amountSats": 200, "approved": false]
        )
        XCTAssertEqual(denied["ok"] as? Bool, false)
        XCTAssertEqual(denied["status"] as? String, "refused_by_user")

        let paid = await host.handle(
            method: "wallet.pay",
            params: ["destination": dest, "amountSats": 200, "approved": true, "idempotencyKey": receiptKey]
        )
        XCTAssertEqual(paid["ok"] as? Bool, true)
        XCTAssertEqual(paid["status"] as? String, "sent")
        XCTAssertEqual(paid["idempotencyUuid"] as? String, u1)

        let p2mrGood = await host.handle(
            method: "wallet.verifyP2mrSweep",
            params: [
                "destAddress": "bc1zqypqxpq9qcrsszg2pvxq6rs0zqg3yyc5z5tpwxqergd3c8g7rusqxtka2c",
                "balanceSat": 100_000,
                "feeSat": 1000,
                "maxFeeBps": 500,
            ]
        )
        XCTAssertEqual(p2mrGood["admitted"] as? Bool, true)

        let p2mrBad = await host.handle(
            method: "wallet.verifyP2mrSweep",
            params: [
                "destAddress": "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4",
                "balanceSat": 100_000,
                "feeSat": 1000,
                "maxFeeBps": 500,
            ]
        )
        XCTAssertEqual(p2mrBad["admitted"] as? Bool, false)
    }

    func testSarahPsionicVoiceBridgeWavAndEndpoints() {
        let pcm = Data(repeating: 0x11, count: 3200)
        let wav = SarahPsionicVoiceBridge.wrapPcm16AsWav(pcm16: pcm, sampleRate: 16_000, channels: 1)
        XCTAssertEqual(wav.count, 44 + 3200)
        XCTAssertEqual(String(data: wav.subdata(in: 0..<4), encoding: .ascii), "RIFF")
        XCTAssertEqual(String(data: wav.subdata(in: 8..<12), encoding: .ascii), "WAVE")
        XCTAssertEqual(String(data: wav.subdata(in: 36..<40), encoding: .ascii), "data")

        let bridge = SarahPsionicVoiceBridge()
        let prevHost = UserDefaults.standard.string(forKey: SarahPsionicVoiceBridge.hostUrlDefaultsKey)
        let prevPreset = UserDefaults.standard.string(forKey: SarahPsionicVoiceBridge.voicePresetDefaultsKey)
        defer {
            if let prevHost {
                UserDefaults.standard.set(prevHost, forKey: SarahPsionicVoiceBridge.hostUrlDefaultsKey)
            } else {
                UserDefaults.standard.removeObject(forKey: SarahPsionicVoiceBridge.hostUrlDefaultsKey)
            }
            if let prevPreset {
                UserDefaults.standard.set(prevPreset, forKey: SarahPsionicVoiceBridge.voicePresetDefaultsKey)
            } else {
                UserDefaults.standard.removeObject(forKey: SarahPsionicVoiceBridge.voicePresetDefaultsKey)
            }
        }

        bridge.setHostURL(nil)
        let urls = bridge.candidateBaseURLs()
        XCTAssertTrue(urls.contains(SarahPsionicVoiceBridge.defaultTailscaleURL))
        #if targetEnvironment(simulator)
        XCTAssertEqual(urls.first, SarahPsionicVoiceBridge.defaultSimulatorURL)
        #endif

        bridge.setHostURL("https://custom.tailnet.ts.net:8443/")
        XCTAssertEqual(bridge.candidateBaseURLs().first, "https://custom.tailnet.ts.net:8443")

        bridge.setVoicePreset("csm:conversational_a")
        XCTAssertEqual(bridge.voicePreset, "csm:conversational_a")
        XCTAssertEqual(bridge.statePayload()["voiceName"] as? String, "csm:conversational_a")
        XCTAssertEqual(bridge.statePayload()["mode"] as? String, "psionic_ios_native")
    }

    func testSarahPsionicVoiceBridgeLiveMacTurnWhenReachable() async throws {
        let bridge = SarahPsionicVoiceBridge()
        bridge.setHostURL(nil)
        let health = await bridge.probeHealth(timeoutSeconds: 3.0)
        guard (health["ok"] as? Bool) == true else {
            throw XCTSkip("Local/Tailscale Mac Psionic Sarah server not reachable in this environment.")
        }
        XCTAssertEqual(health["qwen4Online"] as? Bool, true)
        XCTAssertEqual(health["kokoroReady"] as? Bool, true)

        var receivedTurn: [String: Any]?
        bridge.onTurnResult = { turn in
            receivedTurn = turn
        }
        let turn = await bridge.sendTextTurn("Check my Mac volume.", voicePreset: SarahPsionicVoiceBridge.defaultVoicePreset)
        XCTAssertEqual(turn["ok"] as? Bool, true, "Live Mac turn failed: \(turn)")
        let reply = (turn["reply"] as? String) ?? ""
        XCTAssertFalse(reply.isEmpty, "Expected non-empty Sarah reply")
        XCTAssertEqual(turn["hasAudio"] as? Bool, true, "Expected 24 kHz WAV audio from Kokoro-82M")
        XCTAssertNotNil(receivedTurn)
        bridge.stopSession()

        // Also verify real Tailscale HTTPS TLS endpoint (used by physical iPhone / TestFlight builds).
        let tsBridge = SarahPsionicVoiceBridge()
        tsBridge.setHostURL(SarahPsionicVoiceBridge.defaultTailscaleURL)
        defer { tsBridge.setHostURL(nil) }
        let tsHealth = await tsBridge.probeHealth(timeoutSeconds: 5.0)
        XCTAssertEqual(tsHealth["ok"] as? Bool, true, "Tailscale HTTPS health probe failed: \(tsHealth)")
        XCTAssertEqual(tsHealth["baseUrl"] as? String, SarahPsionicVoiceBridge.defaultTailscaleURL)
    }
}

private final class InMemoryTokenStore: TokenStore, @unchecked Sendable {
    private let lock = NSLock()
    private var stored: AppAuth.Tokens?
    init(tokens: AppAuth.Tokens?) { self.stored = tokens }
    func load() -> AppAuth.Tokens? { lock.lock(); defer { lock.unlock() }; return stored }
    func save(_ tokens: AppAuth.Tokens) { lock.lock(); defer { lock.unlock() }; stored = tokens }
    func clear() { lock.lock(); defer { lock.unlock() }; stored = nil }
}
