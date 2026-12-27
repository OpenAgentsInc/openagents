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
    func testWaveV2Pq8PackSeedLoadPartialsAndRepoVocabRescoring() throws {
        let env = ProcessInfo.processInfo.environment
        let seedPath = env["PSIONIC_VOICE_SEED_MODEL_PATH"]
            ?? "/tmp/oa-lane2-e2e-seed/psionic-parakeet-tdt-110m-q8.pq8"
        let wavPath = env["PSIONIC_AUDIO_FIXTURE"]
            ?? "/tmp/oa-lane2-e2e-seed/repo-vocab-speech.wav"
        guard FileManager.default.fileExists(atPath: seedPath),
              FileManager.default.fileExists(atPath: wavPath)
        else {
            throw XCTSkip("Missing seeded .pq8 pack or WAV fixture at \(seedPath) / \(wavPath)")
        }

        let app = XCUIApplication()
        app.launchEnvironment["PSIONIC_CLEAR_KEYCHAIN_ON_BOOT"] = "1"
        app.launchEnvironment["PSIONIC_FORCE_ZERATUL_PREVIEW"] = "1"
        app.launchEnvironment["PSIONIC_ZERATUL_DEMO_WORKBENCH"] = "1"
        app.launchEnvironment["PSIONIC_VOICE_SEED_MODEL_PATH"] = seedPath
        app.launchEnvironment["PSIONIC_AUDIO_FIXTURE"] = wavPath
        app.launch()

        XCTAssertTrue(app.staticTexts["Zeratul"].waitForExistence(timeout: 12))
        XCTAssertEqual(app.webViews.count, 0, "Expected 0 WKWebViews in Pure-GPU Zeratul")

        // 1. Tap Dictate -> starts real .pq8 Parakeet TDT 110M dictation on seeded WAV fixture
        let micBtn = app.buttons["Dictate"]
        XCTAssertTrue(micBtn.waitForExistence(timeout: 6))
        micBtn.tap()

        let doneBtn = app.buttons["Done"]
        XCTAssertTrue(doneBtn.waitForExistence(timeout: 8), "Expected active dictation Done control")

        // 2. Wait for real live {stable, tentative} partial words decoded from .pq8 Parakeet 110M
        let partialEl = app.staticTexts["zeratul-voice-partial"]
        XCTAssertTrue(partialEl.waitForExistence(timeout: 12), "Expected live .pq8 partial preview text")
        XCTAssertFalse(partialEl.label.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        saveShot(name: "ios-v2-01-pq8-live-partial.png")

        // 3. Finish dictation -> verify 4-nat TDT repo-identifier rescoring inserted into composer
        doneBtn.tap()
        let composer = app.textViews["Message composer"]
        XCTAssertTrue(composer.waitForExistence(timeout: 10))
        let deadline = Date().addingTimeInterval(12)
        var finalText = ""
        while Date() < deadline {
            finalText = (composer.value as? String) ?? ""
            if !finalText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                break
            }
            Thread.sleep(forTimeInterval: 0.2)
        }
        XCTAssertFalse(finalText.isEmpty, "Expected non-empty .pq8 Parakeet TDT transcript in composer")
        XCTAssertTrue(
            finalText.contains("Coax") || finalText.contains("Psionic") || finalText.contains("Fenwick") || finalText.contains("Coalesce"),
            "Expected 4-nat TDT repo-identifier rescoring in final transcript, got: \(finalText)"
        )
        XCTAssertEqual(app.webViews.count, 0, "Zero WebKit/JSC regression after .pq8 dictation")
        saveShot(name: "ios-v2-02-pq8-rescored-composer.png")

        // 4. Open Menu -> verify Parakeet 110M active model badge & zero retired Full toggle
        app.buttons["Menu"].tap()
        let packBadge = app.buttons["zeratul-voice-model"]
        XCTAssertTrue(packBadge.waitForExistence(timeout: 5))
        XCTAssertTrue(packBadge.label.contains("Parakeet 110M"), "Expected Parakeet 110M active pack, got: \(packBadge.label)")
        XCTAssertFalse(app.buttons["Full"].exists)
        saveShot(name: "ios-v2-03-pq8-pack-menu.png")
    }

    @MainActor
    func testPureGpuZeratulLongPressVoiceCallConsentMuteAndEnd() throws {
        let app = XCUIApplication()
        app.launchEnvironment["PSIONIC_CLEAR_KEYCHAIN_ON_BOOT"] = "1"
        app.launchEnvironment["PSIONIC_FORCE_ZERATUL_PREVIEW"] = "1"
        app.launchEnvironment["PSIONIC_ZERATUL_DEMO_WORKBENCH"] = "1"
        app.launchEnvironment["PSIONIC_SIM_AUDIO_MOCK"] = "1"
        app.launchEnvironment["PSIONIC_SIM_VOICE_CALL_DEMO_TURN"] = "1"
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

        // 2. Verify live caption turn transitions to Speaking with assistant caption
        XCTAssertTrue(app.staticTexts["Speaking"].waitForExistence(timeout: 8), "Expected Speaking phase during live caption turn")
        let captionEl = app.staticTexts["zeratul-call-caption"]
        XCTAssertTrue(captionEl.waitForExistence(timeout: 4), "Expected live voice call caption")
        saveShot(name: "ios-voice-02-call-speaking-caption.png")

        // 3. Verify real #authority echo barge-in cancels Speaking and returns to Listening with barge=1
        let phaseEl = app.staticTexts["zeratul-call-phase"]
        let bargeDeadline = Date().addingTimeInterval(8)
        var barged = false
        while Date() < bargeDeadline {
            if phaseEl.label == "Listening" && ((phaseEl.value as? String)?.contains("barge=1") == true) {
                barged = true
                break
            }
            Thread.sleep(forTimeInterval: 0.15)
        }
        XCTAssertTrue(barged, "Expected real #authority barge-in to cancel Speaking -> Listening (phase=\(phaseEl.label), value=\(String(describing: phaseEl.value)))")
        saveShot(name: "ios-voice-03-call-barged-in.png")

        // 4. Toggle Mute -> Unmute -> Listening
        app.buttons["Mute"].tap()
        XCTAssertTrue(app.staticTexts["Muted"].waitForExistence(timeout: 3))
        XCTAssertTrue(app.buttons["Unmute"].exists)
        app.buttons["Unmute"].tap()
        XCTAssertTrue(app.staticTexts["Listening"].waitForExistence(timeout: 3))

        // 5. Request visual context -> verify Darklit v2 Share once / Decline card -> Share once
        app.buttons["Camera · Screen"].tap()
        let shareOnceBtn = app.buttons["Share once"]
        XCTAssertTrue(shareOnceBtn.waitForExistence(timeout: 4))
        XCTAssertTrue(app.buttons["Decline"].exists)
        saveShot(name: "ios-voice-04-share-once-consent.png")
        shareOnceBtn.tap()
        XCTAssertTrue(shareOnceBtn.waitForNonExistence(timeout: 4))

        // 6. End call -> returns cleanly to Pure-GPU Zeratul workbench (0% idle GPU, 0 WKWebViews)
        endBtn.tap()
        XCTAssertTrue(endBtn.waitForNonExistence(timeout: 4))
        XCTAssertEqual(app.webViews.count, 0)
        saveShot(name: "ios-voice-05-call-ended-zeratul.png")

        // 7. Open Menu -> verify Voice call entry present and retired Full toggle absent
        app.buttons["Menu"].tap()
        XCTAssertTrue(app.buttons["Voice call"].waitForExistence(timeout: 4))
        XCTAssertFalse(app.buttons["Full"].exists)
        saveShot(name: "ios-voice-06-menu-voice-call.png")
    }
}
