import Foundation
import Network
import XCTest

final class ZeratulPureGpuUITests: XCTestCase {
    @MainActor
    private func saveShot(name: String) {
        let dir = ProcessInfo.processInfo.environment["PSIONIC_E2E_SHOT_DIR"]
            ?? "/tmp/psionic-m5-ios-shots"
        let shot = XCUIScreen.main.screenshot()
        try? FileManager.default.createDirectory(
            at: URL(fileURLWithPath: dir),
            withIntermediateDirectories: true
        )
        let out = URL(fileURLWithPath: dir).appendingPathComponent(name)
        try? shot.pngRepresentation.write(to: out)
    }

    @MainActor
    func testPureGpuZeratulWorkbenchLiveStreamBurstDiffApprovalCjkAndZealotGym() throws {
        let stub = try ZeratulLoopbackDaemonStub()
        defer { stub.stop() }

        let app = XCUIApplication()
        app.launchEnvironment["PSIONIC_CLEAR_KEYCHAIN_ON_BOOT"] = "1"
        app.launchEnvironment["PSIONIC_CLEAR_OTA_ON_BOOT"] = "1"
        app.launchEnvironment["PSIONIC_CLEAR_WEB_STORAGE_ON_BOOT"] = "1"
        app.launchEnvironment["PSIONIC_PURE_GPU_ZERATUL_PAIR_URI"] = stub.pairUri
        app.launch()

        // 1. Steady-state paired Zeratul mounts Pure-GPU Metal with 0 WKWebView instances
        XCTAssertTrue(app.staticTexts["Zeratul"].waitForExistence(timeout: 12))
        XCTAssertEqual(app.webViews.count, 0, "Expected 0 WKWebViews in Pure-GPU Zeratul steady state")

        let burstBtn = app.buttons["Explored 3 steps"]
        XCTAssertTrue(burstBtn.waitForExistence(timeout: 8), "Expected coalesced 3-step tool burst row")
        let allowBtn = app.buttons["Allow"]
        XCTAssertTrue(allowBtn.waitForExistence(timeout: 6), "Expected SingleWinnerApprovalBroker Allow button")
        saveShot(name: "ios-01-zeratul-paired-steady.png")

        // 2. Toggle collapsible exploratory tool burst -> expands 3D burst row
        burstBtn.tap()
        Thread.sleep(forTimeInterval: 0.25)
        saveShot(name: "ios-02-zeratul-burst-expanded.png")

        // 3. Settle pending approval via SingleWinnerApprovalBroker Allow button
        allowBtn.tap()
        XCTAssertTrue(allowBtn.waitForNonExistence(timeout: 5))
        saveShot(name: "ios-03-zeratul-approval-settled.png")

        // 4. Native multi-line UITextView InputAirlock: CJK IME + multi-line + live SSE streaming reply
        let composer = app.textViews["Message composer"]
        XCTAssertTrue(composer.waitForExistence(timeout: 6))
        composer.tap()
        composer.typeText("日本語テスト\nVerify Fenwick O(log N)")
        saveShot(name: "ios-04-zeratul-multiline-cjk-composer.png")

        let sendBtn = app.buttons["Send message"]
        XCTAssertTrue(sendBtn.waitForExistence(timeout: 4))
        sendBtn.tap()

        let deadline = Date().addingTimeInterval(10)
        while Date() < deadline && stub.submittedPrompts.isEmpty {
            Thread.sleep(forTimeInterval: 0.2)
        }
        XCTAssertEqual(stub.submittedPrompts.count, 1)
        XCTAssertTrue(stub.submittedPrompts[0].contains("日本語テスト"))
        XCTAssertTrue(stub.lastSubmittedBody.contains("bypassPermissions"))

        let streamedReply = app.staticTexts.matching(
            NSPredicate(format: "label CONTAINS 'Fenwick BIT verified'")
        ).firstMatch
        XCTAssertTrue(streamedReply.waitForExistence(timeout: 8))
        saveShot(name: "ios-05-zeratul-streamed-turn.png")

        // 5. Menu drawer (verify retired Full toggle absent) -> open Zealot Gym 3D Telemetry Sheet
        app.buttons["Menu"].tap()
        XCTAssertTrue(app.staticTexts["Menu"].waitForExistence(timeout: 4))
        XCTAssertFalse(app.buttons["Full"].exists, "Retired Full mode toggle must not appear in Zeratul Menu")
        saveShot(name: "ios-06-zeratul-menu.png")

        let gymMenuBtn = app.buttons["Zealot Gym"]
        XCTAssertTrue(gymMenuBtn.waitForExistence(timeout: 4))
        gymMenuBtn.tap()

        XCTAssertTrue(app.staticTexts["Zealot Gym"].waitForExistence(timeout: 4))
        XCTAssertTrue(app.staticTexts["FeZealotQ8 · ZCT1"].exists)
        XCTAssertFalse(app.staticTexts["Jetsam 42% · Nominal"].exists, "Hardcoded Jetsam 42% must never appear")
        saveShot(name: "ios-07-zeratul-zealot-gym-3d.png")

        app.buttons["Done"].tap()
        XCTAssertTrue(app.staticTexts["Zeratul"].waitForExistence(timeout: 4))
        XCTAssertEqual(app.webViews.count, 0)
        app.terminate()
    }

    @MainActor
    func testPureGpuZeratul1000TurnFenwickVListAndVoiceModeRibbon() throws {
        let app = XCUIApplication()
        app.launchEnvironment["PSIONIC_FORCE_ZERATUL_PREVIEW"] = "1"
        app.launchEnvironment["PSIONIC_ZERATUL_DEMO_WORKBENCH"] = "1"
        app.launchEnvironment["PSIONIC_OPEN_ZERATUL_VOICE_MODE"] = "1"
        app.launch()

        XCTAssertTrue(app.staticTexts["Zeratul"].waitForExistence(timeout: 10))
        XCTAssertEqual(app.webViews.count, 0)
        Thread.sleep(forTimeInterval: 0.35)
        saveShot(name: "ios-08-zeratul-1000-turn-voice-120hz.png")
        app.terminate()
    }
}

private final class ZeratulStubState: @unchecked Sendable {
    private let lock = NSLock()
    private var prompts: [String] = []
    private var lastBody: String = ""
    private var sseConns: [NWConnection] = []
    private var seq: Int = 20

    var submittedPrompts: [String] {
        lock.lock(); defer { lock.unlock() }
        return prompts
    }
    var lastSubmittedBody: String {
        lock.lock(); defer { lock.unlock() }
        return lastBody
    }

    func registerSse(_ conn: NWConnection) {
        lock.lock(); defer { lock.unlock() }
        sseConns.append(conn)
    }

    func recordPromptAndBroadcast(_ rawBody: String) {
        lock.lock()
        lastBody = rawBody
        var promptText = rawBody
        if let d = rawBody.data(using: .utf8),
           let obj = try? JSONSerialization.jsonObject(with: d) as? [String: Any],
           let p = obj["prompt"] as? String
        {
            promptText = p
        }
        prompts.append(promptText)
        let s1 = seq + 1; let s2 = seq + 2; let s3 = seq + 3; let s4 = seq + 4
        seq += 4
        let conns = sseConns
        lock.unlock()

        let escaped = promptText
            .replacingOccurrences(of: "\\", with: "\\\\")
            .replacingOccurrences(of: "\"", with: "\\\"")
            .replacingOccurrences(of: "\n", with: "\\n")
        let frames = [
            "data: {\"seq\":\(s1),\"type\":\"turn_start\",\"prompt\":\"\(escaped)\"}\n\n",
            "data: {\"seq\":\(s2),\"type\":\"turn_event\",\"event\":{\"_tag\":\"Delta\",\"text\":\"Fenwick BIT verified in \"}}\n\n",
            "data: {\"seq\":\(s3),\"type\":\"turn_event\",\"event\":{\"_tag\":\"Done\",\"text\":\"Fenwick BIT verified in `O(log N)` across 1,000 turns.\"}}\n\n",
            "data: {\"seq\":\(s4),\"type\":\"turn_end\"}\n\n"
        ].joined()
        let payload = Data(frames.utf8)
        for c in conns {
            c.send(content: payload, completion: .contentProcessed { _ in })
        }
    }
}

private final class ZeratulLoopbackDaemonStub: @unchecked Sendable {
    private let listener: NWListener
    private let queue = DispatchQueue(label: "com.openagents.psioniccode.uitests.zeratulstub")
    private let state = ZeratulStubState()
    let port: UInt16

    var submittedPrompts: [String] { state.submittedPrompts }
    var lastSubmittedBody: String { state.lastSubmittedBody }
    var pairUri: String {
        let base = "http://127.0.0.1:\(port)"
        let enc = base.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? base
        return "psioniccode://pair?c=zeratule2e&u=\(enc)"
    }

    init() throws {
        let l = try NWListener(using: .tcp, on: .any)
        let ready = DispatchSemaphore(value: 0)
        l.stateUpdateHandler = { st in
            if case .ready = st { ready.signal() }
            else if case .failed = st { ready.signal() }
        }
        let q = queue
        let st = state
        l.newConnectionHandler = { conn in
            conn.start(queue: q)
            Self.serve(conn: conn, state: st, portProvider: { l.port?.rawValue ?? 0 })
        }
        l.start(queue: queue)
        _ = ready.wait(timeout: .now() + 5)
        guard let p = l.port?.rawValue, p > 0 else {
            throw NSError(domain: "ZeratulLoopbackDaemonStub", code: 1)
        }
        self.listener = l
        self.port = p
    }

    func stop() { listener.cancel() }

    private static func serve(
        conn: NWConnection,
        state: ZeratulStubState,
        portProvider: @escaping @Sendable () -> UInt16,
        accumulated: Data = Data()
    ) {
        conn.receive(minimumIncompleteLength: 1, maximumLength: 32_768) { data, _, isComplete, _ in
            var buf = accumulated
            if let data, !data.isEmpty { buf.append(data) }
            guard !buf.isEmpty else { conn.cancel(); return }
            let sep = Data("\r\n\r\n".utf8)
            guard let sepRange = buf.range(of: sep) else {
                if !isComplete && buf.count < 65_536 {
                    Self.serve(conn: conn, state: state, portProvider: portProvider, accumulated: buf)
                } else { conn.cancel() }
                return
            }
            let headerStr = String(data: buf.subdata(in: 0..<sepRange.lowerBound), encoding: .utf8) ?? ""
            var expectedLen = 0
            for ln in headerStr.components(separatedBy: "\r\n") where ln.lowercased().hasPrefix("content-length:") {
                expectedLen = Int(ln.dropFirst("content-length:".count).trimmingCharacters(in: .whitespaces)) ?? 0
            }
            if buf.count - sepRange.upperBound < expectedLen && !isComplete {
                Self.serve(conn: conn, state: state, portProvider: portProvider, accumulated: buf)
                return
            }
            let rawBody = String(data: buf.subdata(in: sepRange.upperBound..<buf.count), encoding: .utf8) ?? ""
            let first = headerStr.components(separatedBy: "\r\n").first ?? ""
            let parts = first.split(separator: " ")
            let method = parts.first.map(String.init) ?? "GET"
            let rawTarget = parts.count > 1 ? String(parts[1]) : "/"
            let path = rawTarget.split(separator: "?").first.map(String.init) ?? "/"
            let query = rawTarget.contains("?") ? String(rawTarget.split(separator: "?").last ?? "") : ""
            let baseUrl = "http://127.0.0.1:\(portProvider())"

            if path.hasSuffix("/log") && query.contains("follow=true") {
                let hdr = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-cache\r\nConnection: keep-alive\r\n\r\n: ok\n\n"
                state.registerSse(conn)
                conn.send(content: Data(hdr.utf8), completion: .contentProcessed { _ in })
                return
            }

            let bodyJson: String
            if path.hasPrefix("/auth/connect/") {
                bodyJson = "{\"hostName\":\"Studio Mac\",\"confirmationCode\":\"424242\",\"candidateUrls\":[{\"kind\":\"lan\",\"url\":\"\(baseUrl)\"}]}"
            } else if path == "/api/pair/redeem" {
                bodyJson = "{\"serverId\":\"srv_z_stub\",\"hostName\":\"Studio Mac\",\"platform\":\"darwin\",\"version\":\"0.7.0\",\"deviceId\":\"dev_z\",\"sessionToken\":\"pss1.zeratul_token\",\"expiresAt\":\"2028-12-31T00:00:00Z\",\"candidateUrls\":[{\"kind\":\"lan\",\"url\":\"\(baseUrl)\"}]}"
            } else if path == "/api/health" {
                bodyJson = "{\"ok\":true,\"id\":\"srv_z_stub\",\"version\":\"0.7.0\"}"
            } else if path == "/api/session" && method == "GET" {
                bodyJson = "{\"sessions\":[{\"id\":\"ses_z_1\",\"title\":\"Zeratul\",\"status\":\"idle\",\"updatedAtMs\":1700000000000}]}"
            } else if path == "/api/session/ses_z_1" && method == "GET" {
                bodyJson = "{\"id\":\"ses_z_1\",\"title\":\"Zeratul\",\"status\":\"waiting_approval\",\"model\":\"psionic/zeratul\"}"
            } else if path == "/api/session/ses_z_1/log" {
                bodyJson = [
                    "data: {\"seq\":1,\"type\":\"turn_start\",\"prompt\":\"Audit Fenwick & Zeratul 3D\"}",
                    "data: {\"seq\":2,\"type\":\"turn_event\",\"event\":{\"_tag\":\"ToolCallResult\",\"id\":\"t1\",\"name\":\"Read\",\"ok\":true,\"preview\":\"fenwick.coax: 1..120\"}}",
                    "data: {\"seq\":3,\"type\":\"turn_event\",\"event\":{\"_tag\":\"ToolCallResult\",\"id\":\"t2\",\"name\":\"Grep\",\"ok\":true,\"preview\":\"scroll_follow_next: 4 matches\"}}",
                    "data: {\"seq\":4,\"type\":\"turn_event\",\"event\":{\"_tag\":\"ToolCallResult\",\"id\":\"t3\",\"name\":\"Bash\",\"ok\":true,\"preview\":\"coax test: 22 passed\"}}",
                    "data: {\"seq\":5,\"type\":\"turn_event\",\"event\":{\"_tag\":\"ToolCallResult\",\"id\":\"t4\",\"name\":\"Edit\",\"filePath\":\"ui3d/zeratul_scene.coax\",\"ok\":true,\"preview\":\"+ zeratul_step_slab()\\n+ zeratul_approval_settle()\\n- legacy_full_mode()\"}}",
                    "data: {\"seq\":6,\"type\":\"turn_event\",\"event\":{\"_tag\":\"ApprovalRequested\",\"approvalID\":\"apr_live_1\",\"toolName\":\"Bash\",\"summary\":\"git status --short\"}}"
                ].joined(separator: "\n") + "\n"
            } else if path.hasSuffix("/prompt") && method == "POST" {
                state.recordPromptAndBroadcast(rawBody)
                bodyJson = "{\"accepted\":true}"
            } else {
                bodyJson = "{\"ok\":true}"
            }

            let bytes = Data(bodyJson.utf8)
            let hdr = "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: \(bytes.count)\r\nConnection: close\r\n\r\n"
            var resp = Data(hdr.utf8)
            resp.append(bytes)
            conn.send(content: resp, completion: .contentProcessed { _ in conn.cancel() })
        }
    }
}
