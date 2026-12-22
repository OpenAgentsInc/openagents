import XCTest
@testable import PsionicMobile

final class PsionicMobileCoreTests: XCTestCase {
    func testCoaxRpcAdmission() {
        XCTAssertEqual(String(cString: pmc_bridge_schema_id()), "oa.psionic.mobile.v1")
        XCTAssertTrue(pmc_bridge_admit_rpc("boot.getInitSnapshot"))
        XCTAssertTrue(pmc_bridge_admit_rpc("boot.markInteractive"))
        XCTAssertTrue(pmc_bridge_admit_rpc("core.ping"))
        XCTAssertTrue(pmc_bridge_admit_rpc("device.haptic"))
        XCTAssertTrue(pmc_bridge_admit_rpc("hosts.list"))
        XCTAssertTrue(pmc_bridge_admit_rpc("hosts.previewPair"))
        XCTAssertTrue(pmc_bridge_admit_rpc("hosts.redeemPair"))
        XCTAssertTrue(pmc_bridge_admit_rpc("hosts.remove"))
        XCTAssertTrue(pmc_bridge_admit_rpc("hosts.race"))
        XCTAssertTrue(pmc_bridge_admit_rpc("hosts.diagnose"))
        XCTAssertTrue(pmc_bridge_admit_rpc("pair.scanQr"))
        XCTAssertTrue(pmc_bridge_admit_rpc("transport.request"))
        XCTAssertTrue(pmc_bridge_admit_rpc("transport.openSse"))
        XCTAssertTrue(pmc_bridge_admit_rpc("transport.closeSse"))
        XCTAssertFalse(pmc_bridge_admit_rpc("shell.exec"))
        XCTAssertFalse(pmc_bridge_admit_rpc(""))
    }

    func testCoaxSchemePathSafety() {
        XCTAssertTrue(pmc_bridge_admit_scheme_path("app", "index.html"))
        XCTAssertTrue(pmc_bridge_admit_scheme_path("app", "assets/PsionicSans-Variable.woff2"))
        XCTAssertFalse(pmc_bridge_admit_scheme_path("evil", "index.html"))
        XCTAssertFalse(pmc_bridge_admit_scheme_path("app", "../secret"))
        XCTAssertFalse(pmc_bridge_admit_scheme_path("app", "assets/kernel.wasm"))
    }

    func testCoaxBidiCandidateUrlAndWinnerGates() {
        XCTAssertTrue(pmc_bridge_label_is_clean("Mac Studio"))
        XCTAssertFalse(pmc_bridge_label_is_clean("Mac\u{202E}Evil"))
        XCTAssertTrue(pmc_bridge_admit_candidate_url("http://192.168.1.10:49375"))
        XCTAssertFalse(pmc_bridge_admit_candidate_url("http://user@192.168.1.10:49375"))
        XCTAssertTrue(pmc_bridge_should_replace_winner(false, 0, true, true, 4))
        XCTAssertFalse(pmc_bridge_should_replace_winner(false, 0, false, true, 4))
        XCTAssertFalse(pmc_bridge_should_replace_winner(false, 0, true, false, 4))
        XCTAssertTrue(pmc_bridge_can_inline_approve(false, true))
        XCTAssertFalse(pmc_bridge_can_inline_approve(true, true))
    }
}
