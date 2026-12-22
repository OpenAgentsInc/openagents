import XCTest
@testable import PsionicMobile

final class PsionicMobileCoreTests: XCTestCase {
    func testCoaxRpcAdmission() {
        XCTAssertEqual(String(cString: pmc_bridge_schema_id()), "oa.psionic.mobile.v1")
        XCTAssertTrue(pmc_bridge_admit_rpc("boot.getInitSnapshot"))
        XCTAssertTrue(pmc_bridge_admit_rpc("boot.markInteractive"))
        XCTAssertTrue(pmc_bridge_admit_rpc("core.ping"))
        XCTAssertTrue(pmc_bridge_admit_rpc("device.haptic"))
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

    func testCoaxDevOriginLockAndPingSequence() {
        XCTAssertTrue(pmc_bridge_admit_dev_origin(true, "http://127.0.0.1:5184"))
        XCTAssertFalse(pmc_bridge_admit_dev_origin(false, "http://127.0.0.1:5184"))
        XCTAssertEqual(pmc_bridge_ping_ack(1), 2)
        XCTAssertEqual(pmc_bridge_ping_ack(-1), -1)
    }
}
