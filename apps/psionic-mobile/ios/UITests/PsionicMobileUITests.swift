import XCTest

final class PsionicMobileUITests: XCTestCase {
    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    @MainActor
    func testDarklitHelloWorldAndCoaxPingRoundTrip() throws {
        let app = XCUIApplication()
        app.launch()

        XCTAssertTrue(app.staticTexts["Psionic Code"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["Hello world"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["Psionic Sans + Mono"].waitForExistence(timeout: 5))

        let pingButton = app.buttons["Ping Coax"]
        XCTAssertTrue(pingButton.waitForExistence(timeout: 5))
        pingButton.tap()

        let updatedAck = app.staticTexts.containing(NSPredicate(format: "label CONTAINS '2'")).firstMatch
        XCTAssertTrue(updatedAck.waitForExistence(timeout: 5))
    }
}
