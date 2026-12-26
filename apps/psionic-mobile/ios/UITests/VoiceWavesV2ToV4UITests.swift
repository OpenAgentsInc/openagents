import Foundation
import XCTest

final class VoiceWavesV2ToV4UITests: XCTestCase {
    @MainActor
    private func saveShot(name: String) {
        let dir = ProcessInfo.processInfo.environment["PSIONIC_VOICE_SHOT_DIR"]
            ?? "/tmp/psionic-voice-shots"
        let shot = XCUIScreen.main.screenshot()
        try? FileManager.default.createDirectory(
            at: URL(fileURLWithPath: dir),
            withIntermediateDirectories: true
        )
        let out = URL(fileURLWithPath: dir).appendingPathComponent(name)
        try? shot.pngRepresentation.write(to: out)
    }

    @MainActor
    func testPureGpuZeratulLongPressVoiceCallConsentMuteAndEnd() throws {
        let app = XCUIApplication()
        app.launchEnvironment["PSIONIC_CLEAR_KEYCHAIN_ON_BOOT"] = "1"
        app.launchEnvironment["PSIONIC_FORCE_ZERATUL_PREVIEW"] = "1"
        app.launchEnvironment["PSIONIC_ZERATUL_DEMO_WORKBENCH"] = "1"
        app.launchEnvironment["PSIONIC_SIM_AUDIO_MOCK"] = "1"
        app.launch()

        XCTAssertTrue(app.staticTexts["Zeratul"].waitForExistence(timeout: 12))
        XCTAssertEqual(app.webViews.count, 0, "Expected 0 WKWebViews in Pure-GPU Zeratul")

        // 1. Long-press Mic (>= 650 ms) promotes directly into full-screen 120 Hz Pure-OLED Voice Call
        let micBtn = app.buttons["Dictate"]
        XCTAssertTrue(micBtn.waitForExistence(timeout: 6))
        micBtn.press(forDuration: 0.90)

        let endBtn = app.buttons["End"]
        XCTAssertTrue(endBtn.waitForExistence(timeout: 6), "Expected 120 Hz Zeratul Voice Call End button")
        XCTAssertTrue(app.staticTexts["Listening"].exists)
        XCTAssertTrue(app.buttons["Mute"].exists)
        XCTAssertTrue(app.buttons["Camera · Screen"].exists)
        saveShot(name: "ios-voice-01-call-listening.png")

        // 2. Toggle Mute -> Unmute -> Listening
        app.buttons["Mute"].tap()
        XCTAssertTrue(app.staticTexts["Muted"].waitForExistence(timeout: 3))
        XCTAssertTrue(app.buttons["Unmute"].exists)
        app.buttons["Unmute"].tap()
        XCTAssertTrue(app.staticTexts["Listening"].waitForExistence(timeout: 3))

        // 3. Request visual context -> verify Darklit v2 Share once / Decline card -> Share once
        app.buttons["Camera · Screen"].tap()
        let shareOnceBtn = app.buttons["Share once"]
        XCTAssertTrue(shareOnceBtn.waitForExistence(timeout: 4))
        XCTAssertTrue(app.buttons["Decline"].exists)
        saveShot(name: "ios-voice-02-share-once-consent.png")
        shareOnceBtn.tap()
        XCTAssertTrue(shareOnceBtn.waitForNonExistence(timeout: 4))

        // 4. End call -> returns cleanly to Pure-GPU Zeratul workbench (0% idle GPU, 0 WKWebViews)
        endBtn.tap()
        XCTAssertTrue(endBtn.waitForNonExistence(timeout: 4))
        XCTAssertEqual(app.webViews.count, 0)
        saveShot(name: "ios-voice-03-call-ended-zeratul.png")

        // 5. Open Menu -> verify Voice call entry present and retired Full toggle absent
        app.buttons["Menu"].tap()
        XCTAssertTrue(app.buttons["Voice call"].waitForExistence(timeout: 4))
        XCTAssertFalse(app.buttons["Full"].exists)
        saveShot(name: "ios-voice-04-menu-voice-call.png")
    }
}
