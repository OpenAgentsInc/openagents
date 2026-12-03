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

        // Open Sidebar -> Account menu -> verify Environments & Machines + Settings -> Appearance theme switching -> Sign out.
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

        // Verify Appearance theme picker and live Light <-> Dark switching (cards use role="radio").
        let appearanceHeading = app.staticTexts["Appearance"]
        XCTAssertTrue(appearanceHeading.waitForExistence(timeout: 5), "Expected Appearance section in Settings")
        let lightThemeOption = app.descendants(matching: .any)
            .matching(NSPredicate(format: "label == %@", "Light"))
            .firstMatch
        XCTAssertTrue(lightThemeOption.waitForExistence(timeout: 5), "Expected Light theme card in Appearance")
        lightThemeOption.tap()
        let noirThemeOption = app.descendants(matching: .any)
            .matching(NSPredicate(format: "label == %@", "Institute Noir"))
            .firstMatch
        XCTAssertTrue(noirThemeOption.waitForExistence(timeout: 5), "Expected Institute Noir theme card in Appearance")
        noirThemeOption.tap()

        let signOutBtn = app.buttons["Sign out"]
        XCTAssertTrue(signOutBtn.waitForExistence(timeout: 5), "Expected Sign out button in Settings")
        signOutBtn.tap()

        // Signing out returns immediately to the strict full-screen Login Gate.
        XCTAssertTrue(app.buttons["Continue with Google"].waitForExistence(timeout: 8), "Expected Login Gate after sign out")
        XCTAssertFalse(app.buttons["Show sidebar"].exists)
    }
}
