// Firm reason: 6 (XCUITest suite launching the native pure-black OpenAgents Cloud iOS app on Simulator and verifying the @effect/ui WKWebView Login Gate, signed-in Cloud shell layout invariants, Sidebar, Projects, Settings, Voice view, Composer, and Sign Out back to Login Gate).
import XCTest

final class OpenAgentsUITests: XCTestCase {
    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    @MainActor
    func testSignedOutShowsStrictLoginGateOnly() {
        let app = XCUIApplication()
        app.launchArguments = ["-OAResetStateForTests"]
        app.launch()

        let webView = app.webViews["mobile.webui.webview"]
        XCTAssertTrue(webView.waitForExistence(timeout: 15), "Expected WKWebView host to load")

        // Signed-out root shows ONLY the full-screen WorkOS Login Gate (Google, Apple, Email).
        let googleBtn = app.buttons["Continue with Google"]
        let appleBtn = app.buttons["Continue with Apple"]
        let emailField = app.textFields["Email address"]
        let continueBtn = app.buttons["Continue"]
        XCTAssertTrue(googleBtn.waitForExistence(timeout: 15), "Expected Continue with Google button")
        XCTAssertTrue(appleBtn.exists, "Expected Continue with Apple button")
        XCTAssertTrue(emailField.exists, "Expected Email address input")
        XCTAssertTrue(continueBtn.exists, "Expected Continue button")

        // Zero GitHub login anywhere.
        XCTAssertFalse(app.buttons["Continue with GitHub"].exists)

        // Strict auth gate: ZERO chat, sidebar, or composer visible before sign-in.
        XCTAssertFalse(app.buttons["Show sidebar"].exists)
        XCTAssertFalse(app.textViews["Message"].exists)
        XCTAssertFalse(app.buttons["Submit"].exists)
    }

    @MainActor
    func testSignedInPureBlackOpenAgentsCloudShellAndSignOutReturnsToLoginGate() {
        let app = XCUIApplication()
        app.launchArguments = ["-OAResetStateForTests", "-OADemoPreview", "1"]
        app.launch()

        let webView = app.webViews["mobile.webui.webview"]
        XCTAssertTrue(webView.waitForExistence(timeout: 15), "Expected WKWebView host to load")

        // Signed-in Cloud workspace renders top bar (Show sidebar, Voice, Model picker) and full-width Composer.
        let sidebarBtn = app.buttons["Show sidebar"]
        XCTAssertTrue(sidebarBtn.waitForExistence(timeout: 15), "Expected Show sidebar header button")
        XCTAssertFalse(app.buttons["Continue with Google"].exists)

        let voiceBtn = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Voice")).firstMatch
        XCTAssertTrue(voiceBtn.waitForExistence(timeout: 5), "Expected Voice header button")

        let modelSelect = app.otherElements["Model"]
        XCTAssertTrue(modelSelect.waitForExistence(timeout: 5), "Expected Model selector in header")

        let composer = app.textViews["Message"]
        XCTAssertTrue(composer.waitForExistence(timeout: 5), "Expected Message composer")
        let submitBtn = app.buttons["Submit"]
        XCTAssertTrue(submitBtn.exists, "Expected Submit button")

        // Layout invariants:
        // 1. Model selector sits inside the top header band (same vertical band as Show sidebar), never pushed below it.
        XCTAssertLessThan(
            abs(modelSelect.frame.midY - sidebarBtn.frame.midY),
            20.0,
            "Model selector (\(modelSelect.frame)) must align vertically inside header with Show sidebar (\(sidebarBtn.frame))"
        )
        // 2. Composer spans the full mobile viewport width (never crushed by a flex-flow topbar).
        let screenWidth = app.windows.firstMatch.frame.width
        XCTAssertGreaterThan(
            submitBtn.frame.maxX,
            screenWidth - 40.0,
            "Submit button (\(submitBtn.frame)) must sit near the right edge of screen (\(screenWidth)pt)"
        )

        // Open Voice view and verify Model picker hides cleanly, then return to chat.
        voiceBtn.tap()
        let backToChatBtn = app.buttons["Back to chat"]
        XCTAssertTrue(backToChatBtn.waitForExistence(timeout: 5), "Expected Back to chat button in Voice view")
        XCTAssertFalse(modelSelect.exists, "Model selector should hide on non-chat views")
        backToChatBtn.tap()
        XCTAssertTrue(composer.waitForExistence(timeout: 5), "Expected return to chat composer")

        // Open Sidebar, navigate to Projects, and return to chat.
        sidebarBtn.tap()
        let newChatBtn = app.buttons["New chat"]
        let projectsBtn = app.buttons["Projects"]
        let environmentsBtn = app.buttons["Environments"]
        XCTAssertTrue(newChatBtn.waitForExistence(timeout: 5), "Expected New chat sidebar item")
        XCTAssertTrue(projectsBtn.exists, "Expected Projects sidebar item")
        XCTAssertTrue(environmentsBtn.exists, "Expected Environments sidebar item")
        projectsBtn.tap()
        XCTAssertTrue(backToChatBtn.waitForExistence(timeout: 5), "Expected Back to chat in Projects view")
        backToChatBtn.tap()
        XCTAssertTrue(composer.waitForExistence(timeout: 5), "Expected return to chat after Projects")

        // Open Sidebar -> Environments, verify Cloud Sandboxes & Machines tabs and New Environment button, return to chat.
        sidebarBtn.tap()
        XCTAssertTrue(environmentsBtn.waitForExistence(timeout: 5), "Expected Environments sidebar item")
        environmentsBtn.tap()
        let envHeading = app.staticTexts["Environments & Machines"]
        XCTAssertTrue(envHeading.waitForExistence(timeout: 5), "Expected Environments & Machines heading")
        let newEnvBtn = app.buttons["New Environment"]
        XCTAssertTrue(newEnvBtn.exists, "Expected New Environment button")
        let machinesTab = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Machines")).firstMatch
        XCTAssertTrue(machinesTab.exists, "Expected Machines tab in Environments view")
        machinesTab.tap()
        let genCmdBtn = app.buttons["Generate Command"]
        XCTAssertTrue(genCmdBtn.waitForExistence(timeout: 5), "Expected Connect a Desktop Machine card in Machines tab")
        backToChatBtn.tap()
        XCTAssertTrue(composer.waitForExistence(timeout: 5), "Expected return to chat after Environments")

        // Type into the composer and confirm Submit becomes enabled.
        composer.tap()
        composer.typeText("hello mobile")
        XCTAssertTrue(submitBtn.isEnabled, "Expected Submit button to enable after typing")

        // Open Sidebar -> Account menu -> verify Environments & Machines + Settings -> Log out.
        sidebarBtn.tap()
        let accountMenuBtn = app.descendants(matching: .any)
            .matching(NSPredicate(format: "label CONTAINS %@", "Account menu for"))
            .firstMatch
        XCTAssertTrue(accountMenuBtn.waitForExistence(timeout: 5), "Expected Account menu trigger in sidebar")
        // Verify sidebar footer is fully visible within the WebView viewport (never clipped off bottom).
        XCTAssertLessThanOrEqual(
            accountMenuBtn.frame.maxY,
            webView.frame.maxY + 2.0,
            "Sidebar account footer (\(accountMenuBtn.frame)) must remain visible inside WebView (\(webView.frame))"
        )
        accountMenuBtn.tap()

        let envMenuItem = app.descendants(matching: .any)
            .matching(NSPredicate(format: "label CONTAINS %@", "Environments & Machines"))
            .firstMatch
        XCTAssertTrue(envMenuItem.waitForExistence(timeout: 5), "Expected Environments & Machines in account menu")

        let settingsMenuItem = app.descendants(matching: .any)
            .matching(NSPredicate(format: "label == %@", "Settings"))
            .firstMatch
        XCTAssertTrue(settingsMenuItem.waitForExistence(timeout: 5), "Expected Settings item in account menu")
        settingsMenuItem.tap()

        // Darklit is the only theme: Settings has no Appearance theme picker.
        let logOutBtn = app.buttons["Log out"]
        XCTAssertTrue(logOutBtn.waitForExistence(timeout: 5), "Expected Log out button in Settings")
        XCTAssertFalse(app.staticTexts["Appearance"].exists, "Settings must not show a theme picker")
        logOutBtn.tap()

        // Logging out returns immediately to the strict full-screen Login Gate.
        XCTAssertTrue(app.buttons["Continue with Google"].waitForExistence(timeout: 8), "Expected Login Gate after log out")
        XCTAssertFalse(app.buttons["Show sidebar"].exists)
    }

    @MainActor
    func testSarahPsionicVoiceConnectsAndRespondsInSimulator() {
        let app = XCUIApplication()
        app.launchArguments = ["-OAResetStateForTests", "-OADemoPreview", "1"]
        app.launch()

        let webView = app.webViews["mobile.webui.webview"]
        XCTAssertTrue(webView.waitForExistence(timeout: 15), "Expected WKWebView host to load")

        // Tap the composer Voice button (aria-label="Voice", aria-pressed="false" -> exposed as switch/toggle in WKWebView).
        let voiceBtn = webView.descendants(matching: .any)["Voice"].firstMatch
        XCTAssertTrue(
            voiceBtn.waitForExistence(timeout: 12),
            "Expected Voice toggle in composer; switches=\(app.switches.allElementsBoundByIndex.map(\.label)) buttons=\(app.buttons.allElementsBoundByIndex.map(\.label))"
        )
        voiceBtn.tap()

        // Wait for the inline Sarah voice bar to reach Connected ("End voice" button + "Listening" status).
        let endVoiceBtn = webView.descendants(matching: .any)["End voice"].firstMatch
        XCTAssertTrue(
            endVoiceBtn.waitForExistence(timeout: 15),
            "Expected inline Sarah voice bar with End voice button; texts=\(app.staticTexts.allElementsBoundByIndex.map(\.label)) buttons=\(app.buttons.allElementsBoundByIndex.map(\.label))"
        )
        let listeningLabel = webView.staticTexts["Listening"].firstMatch
        XCTAssertTrue(
            listeningLabel.waitForExistence(timeout: 10),
            "Expected Sarah voice bar to show Listening; texts=\(app.staticTexts.allElementsBoundByIndex.map(\.label))"
        )

        // Send a real turn via composer while Sarah voice is active (exercises Mac Qwen4 + volume tool + Kokoro 24 kHz audio).
        let composer = webView.textViews.firstMatch
        XCTAssertTrue(composer.waitForExistence(timeout: 5), "Expected composer text input")
        composer.tap()
        composer.typeText("Check my Mac volume.")
        let submitBtn = app.buttons["Submit"].firstMatch
        XCTAssertTrue(submitBtn.waitForExistence(timeout: 5), "Expected Submit button")
        submitBtn.tap()

        // Verify Sarah responds with live volume transcript (contains "%") inside the voice bar.
        let pctPredicate = NSPredicate(format: "label CONTAINS %@", "%")
        let replyText = webView.staticTexts.matching(pctPredicate).firstMatch
        XCTAssertTrue(
            replyText.waitForExistence(timeout: 25),
            "Expected Sarah live volume reply containing %; staticTexts=\(app.staticTexts.allElementsBoundByIndex.map(\.label))"
        )

        let shot = XCUIScreen.main.screenshot()
        let attachment = XCTAttachment(screenshot: shot)
        attachment.name = "SarahPsionicLiveVoiceReply"
        attachment.lifetime = .keepAlways
        add(attachment)

        endVoiceBtn.tap()
    }
}
