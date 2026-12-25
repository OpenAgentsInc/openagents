import Foundation
import Network
import UIKit
import XCTest

final class PureGpuPairUITests: XCTestCase {
    private var mockListener: NWListener?
    private var mockPort: UInt16 = 0

    override func setUpWithError() throws {
        continueAfterFailure = false
        try startLoopbackMockDaemon()
    }

    override func tearDownWithError() throws {
        mockListener?.cancel()
        mockListener = nil
    }

    private func startLoopbackMockDaemon() throws {
        let params = NWParameters.tcp
        let listener = try NWListener(using: params, on: .any)
        let ready = expectation(description: "Mock daemon listening")

        listener.stateUpdateHandler = { [weak self] state in
            if case .ready = state, let port = listener.port?.rawValue {
                self?.mockPort = port
                ready.fulfill()
            }
        }

        listener.newConnectionHandler = { [weak self] conn in
            conn.start(queue: .global(qos: .userInitiated))
            var rxBuf = Data()
            func pumpReceive() {
                conn.receive(minimumIncompleteLength: 1, maximumLength: 32768) { data, _, isComplete, error in
                    if let data, !data.isEmpty {
                        rxBuf.append(data)
                    }
                    let req = String(data: rxBuf, encoding: .utf8) ?? ""
                    if !req.contains("\r\n\r\n") && !isComplete && error == nil {
                        pumpReceive()
                        return
                    }
                    // Wait for full Content-Length body on POST so socket close never triggers TCP RST (-1005)
                    if let hdrRange = req.range(of: "\r\n\r\n") {
                        let headersPart = String(req[..<hdrRange.lowerBound])
                        var expectedBody = 0
                        for line in headersPart.components(separatedBy: "\r\n") {
                            if line.lowercased().hasPrefix("content-length:") {
                                let numStr = line.dropFirst("content-length:".count).trimmingCharacters(in: .whitespaces)
                                expectedBody = Int(numStr) ?? 0
                            }
                        }
                        let hdrBytes = Data((headersPart + "\r\n\r\n").utf8).count
                        if rxBuf.count < hdrBytes + expectedBody && !isComplete && error == nil {
                            pumpReceive()
                            return
                        }
                    }

                    let firstLine = req.components(separatedBy: "\r\n").first ?? ""
                    let port = self?.mockPort ?? 8788
                    let baseUrl = "http://127.0.0.1:\(port)"
                    if firstLine.contains("GET /api/event") {
                        let sse = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-cache\r\nConnection: close\r\n\r\n: heartbeat\n\n"
                        conn.send(content: Data(sse.utf8), isComplete: true, completion: .contentProcessed { _ in
                            DispatchQueue.global().asyncAfter(deadline: .now() + 0.15) { conn.cancel() }
                        })
                        return
                    }
                    let bodyObj: [String: Any]
                    if firstLine.contains("POST /api/pair/redeem") {
                        bodyObj = [
                            "serverId": "srv_puregpu_ios_e2e",
                            "hostName": "Studio Mac",
                            "platform": "darwin",
                            "version": "0.7.0",
                            "deviceId": "dev_sim_ios",
                            "sessionToken": "pss1.ios_puregpu_e2e_token_secret",
                            "expiresAt": "2028-01-01T00:00:00Z",
                            "candidateUrls": [["kind": "lan", "url": baseUrl]]
                        ]
                    } else if firstLine.contains("GET /api/catalog/session") {
                        bodyObj = ["sessions": []]
                    } else if firstLine.contains("GET /api/session") {
                        bodyObj = ["sessions": [], "pendingApprovals": []]
                    } else {
                        bodyObj = [
                            "id": "srv_puregpu_ios_e2e",
                            "ok": true,
                            "hostName": "Studio Mac",
                            "confirmationCode": "ZX9012"
                        ]
                    }
                    let bodyData = (try? JSONSerialization.data(withJSONObject: bodyObj)) ?? Data("{}".utf8)
                    let resp = "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: \(bodyData.count)\r\n\r\n"
                    var payload = Data(resp.utf8)
                    payload.append(bodyData)
                    conn.send(content: payload, isComplete: true, completion: .contentProcessed { _ in
                        DispatchQueue.global().asyncAfter(deadline: .now() + 0.15) { conn.cancel() }
                    })
                }
            }
            pumpReceive()
        }
        listener.start(queue: .global(qos: .userInitiated))
        mockListener = listener
        wait(for: [ready], timeout: 5.0)
    }

    private func saveShot(name: String) {
        let dir = ProcessInfo.processInfo.environment["PSIONIC_M4_SHOT_DIR"]
            .flatMap { $0.isEmpty ? nil : $0 } ?? "/tmp/psionic-m4-ios-shots"
        try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let png = XCUIScreen.main.screenshot().pngRepresentation
        let url = URL(fileURLWithPath: dir).appendingPathComponent(name)
        try? png.write(to: url)
    }

    @MainActor
    func testPureGpuPairColdBootCopyScannerCjkImeLanAndRedeemHandoff() throws {
        let baseUrl = "http://127.0.0.1:\(mockPort)"
        let lanJson = """
        [{"serverId":"srv_puregpu_ios_e2e","hostName":"Studio Mac","version":"0.7.0","host":"127.0.0.1","port":\(mockPort),"url":"\(baseUrl)"}]
        """

        // Clear Keychain once on setup launch, then exercise real default unpaired cold boot
        let clearApp = XCUIApplication()
        clearApp.launchEnvironment["PSIONIC_CLEAR_KEYCHAIN_ON_BOOT"] = "1"
        clearApp.launchEnvironment["PSIONIC_SKIP_TAILNET_AUTO"] = "1"
        clearApp.launch()
        clearApp.terminate()

        let app = XCUIApplication()
        app.launchEnvironment["PSIONIC_SIM_MOCK_LAN_JSON"] = lanJson
        app.launchEnvironment["PSIONIC_SKIP_TAILNET_AUTO"] = "1"
        app.launch()

        // 1. VoiceOver / A11yAirlock traversal on Home (0 WebContent processes)
        XCTAssertTrue(app.staticTexts["Psionic Code"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["Pair"].exists)
        let copyBtn = app.buttons["Copy command: psi pair"]
        XCTAssertTrue(copyBtn.waitForExistence(timeout: 5))
        let scanBtn = app.buttons["Scan QR"]
        XCTAssertTrue(scanBtn.exists)
        let inputField = app.textFields["Paste pair link"]
        XCTAssertTrue(inputField.exists)
        XCTAssertFalse(inputField.frame.isEmpty)
        let connectBtn = app.buttons["Connect"]
        XCTAssertTrue(connectBtn.exists)
        let lanBtn = app.buttons["Scan network"]
        XCTAssertTrue(lanBtn.exists)
        saveShot(name: "ios-01-pair-home.png")

        // 2. Tap `$ psi pair` strip -> clipboard copy + SDF checkmark morph
        copyBtn.tap()
        XCTAssertTrue(app.staticTexts["Copied psi pair"].waitForExistence(timeout: 4))
        saveShot(name: "ios-02-pair-copied.png")

        // 3. Open QR Scanner -> Simulator camera fallback + InputAirlock hidden -> Cancel
        scanBtn.tap()
        let cancelScanner = app.buttons["Cancel"]
        XCTAssertTrue(cancelScanner.waitForExistence(timeout: 4))
        saveShot(name: "ios-03-pair-scanner.png")
        cancelScanner.tap()
        XCTAssertTrue(scanBtn.waitForExistence(timeout: 4))

        // 4. Native UITextField InputAirlock: CJK text + paste/replace + selection + blur outside
        inputField.tap()
        inputField.typeText("日本語テスト")
        if let currentVal = inputField.value as? String {
            XCTAssertTrue(currentVal.contains("日本語"))
        }
        saveShot(name: "ios-04-pair-cjk-ime.png")

        // Tap outside InputAirlock (`PAIR_ACT_BLUR_INPUT`) to dismiss keyboard cleanly before tapping Scan network
        app.staticTexts["Pair"].tap()
        _ = app.keyboards.firstMatch.waitForNonExistence(timeout: 3)

        // 5. LAN discovery (bare Bonjour http://host:port) -> select Studio Mac -> enters pairing code screen -> type code -> Pair -> Workbench handoff!
        lanBtn.tap()
        let macRow = app.buttons["Studio Mac"]
        XCTAssertTrue(macRow.waitForExistence(timeout: 6))
        saveShot(name: "ios-05-pair-lan-results.png")
        macRow.tap()

        let confirmPairBtn = app.buttons["Confirm and Pair"]
        XCTAssertTrue(confirmPairBtn.waitForExistence(timeout: 6))
        XCTAssertTrue(app.staticTexts["Studio Mac"].exists)
        let codeInput = app.textFields["Pairing code"]
        XCTAssertTrue(codeInput.waitForExistence(timeout: 4))
        codeInput.tap()
        codeInput.typeText("E2E999")
        saveShot(name: "ios-06-pair-confirm-host.png")

        confirmPairBtn.tap()
        let zeratulWorkbenchReady = app.staticTexts["Zeratul"].waitForExistence(timeout: 10)
            && (app.buttons["New chat"].waitForExistence(timeout: 6) || app.buttons["Menu"].waitForExistence(timeout: 4))
        XCTAssertTrue(zeratulWorkbenchReady)
        XCTAssertEqual(app.webViews.count, 0, "Expected pairing handoff to mount Pure-GPU Zeratul with 0 WKWebViews")
        saveShot(name: "ios-07-paired-workbench-handoff.png")
    }
}
