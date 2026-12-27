import CryptoKit
import Foundation
import UIKit
import XCTest
@testable import PsionicMobile

@MainActor
final class MobileWasmSandboxTests: XCTestCase {
    private var tempRoot: URL!

    override func setUpWithError() throws {
        try super.setUpWithError()
        tempRoot = FileManager.default.temporaryDirectory
            .appendingPathComponent("psionic-wasi-sandbox-tests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: tempRoot, withIntermediateDirectories: true)
    }

    override func tearDownWithError() throws {
        if let tempRoot {
            try? FileManager.default.removeItem(at: tempRoot)
        }
        try super.tearDownWithError()
    }

    private func makeDemoWorkspace() -> RepoPackWorkspace {
        let ws = tempRoot.appendingPathComponent("Workspaces", isDirectory: true)
        let caches = tempRoot.appendingPathComponent("Caches", isDirectory: true)
        return RepoPackWorkspace(workspacesRoot: ws, cachesRoot: caches, autoMountBundledDemo: true)
    }

    func testZeroWebViewsOnBootBeforeFirstTier1Call() {
        let host = MobileWasmSandboxHost()
        XCTAssertEqual(host.activeWebViewCount, 0, "Zero WKWebViews may be allocated before first Tier-1 WASI call")
        XCTAssertEqual(WasmCartridgeStore.canonicalCatalog.count, 5)
        XCTAssertTrue(WasmCartridgeStore.canonicalCatalog.contains(where: { $0.id == "psionic-rc.wasm" }))
        XCTAssertTrue(WasmCartridgeStore.canonicalCatalog.contains(where: { $0.id == "sqlite3.wasm" }))
    }

    func testPmw1Ed25519VerificationTamperAndSizeCapRefusal() throws {
        let key = Curve25519.Signing.PrivateKey()
        let pubHex = key.publicKey.rawRepresentation.map { String(format: "%02x", $0) }.joined()
        let wasm = WasmCartridgeStore.buildPsionicRcCartridge()
        let expectedSha = WasmCartridgeStore.sha256Hex(wasm)

        let signed = try WasmCartridgeStore.encodeSignedPmw1(
            id: "psionic-rc.wasm",
            wasmBytes: wasm,
            privateKey: key
        )

        // Valid signed PMW1 succeeds
        let verified = try WasmCartridgeStore.verifyCartridge(
            cartridgeId: "psionic-rc.wasm",
            rawBytes: signed,
            expectedSha256: expectedSha,
            trustedPubkeysHex: [pubHex],
            requireSignedPmw1: true
        )
        XCTAssertTrue(verified.signedPmw1)
        XCTAssertEqual(verified.sha256, expectedSha)
        XCTAssertTrue(verified.exports.contains("memory"))
        XCTAssertTrue(verified.exports.contains("_start"))

        // 1-byte tamper rejected before compilation
        var tampered = signed
        tampered[tampered.count - 1] ^= 0xff
        XCTAssertThrowsError(
            try WasmCartridgeStore.verifyCartridge(
                cartridgeId: "psionic-rc.wasm",
                rawBytes: tampered,
                expectedSha256: expectedSha,
                trustedPubkeysHex: [pubHex],
                requireSignedPmw1: true
            )
        ) { err in
            XCTAssertEqual(err as? WasmCartridgeStore.VerificationError, .invalidSignature)
        }

        // maxArtifactBytes cap enforced
        XCTAssertThrowsError(
            try WasmCartridgeStore.verifyCartridge(
                cartridgeId: "psionic-rc.wasm",
                rawBytes: signed,
                expectedSha256: expectedSha,
                maxArtifactBytes: 64
            )
        ) { err in
            if case .artifactTooLarge = err as? WasmCartridgeStore.VerificationError {
                // expected
            } else {
                XCTFail("Expected artifactTooLarge, got \(err)")
            }
        }
    }

    func testOfflineWasiPsionicRcAndSqlite3OverBundledDemoPackReturnsCleanCowfsDiffCard() async throws {
        let ws = makeDemoWorkspace()
        XCTAssertTrue(ws.hasMountedPack, "Bundled openagents-demo.oarp1.zst must mount offline")
        XCTAssertNotNil(ws.readFile("AGENTS.md"))

        let host = MobileWasmSandboxHost()
        XCTAssertEqual(host.activeWebViewCount, 0)

        let key = Curve25519.Signing.PrivateKey()
        let pubHex = key.publicKey.rawRepresentation.map { String(format: "%02x", $0) }.joined()

        // 1. Run signed PMW1 `psionic-rc.wasm` reading AGENTS.md & emitting `fenix-rc-audit.txt`
        let rcWasm = WasmCartridgeStore.buildPsionicRcCartridge(
            inputPath: "AGENTS.md",
            outputPath: "fenix-rc-audit.txt",
            outputContent: "psionic-rc: audited OpenAgentsInc/openagents AGENTS.md offline\n",
            stdoutMessage: "psionic-rc: audited AGENTS.md\n"
        )
        let rcSigned = try WasmCartridgeStore.encodeSignedPmw1(
            id: "psionic-rc.wasm",
            wasmBytes: rcWasm,
            privateKey: key
        )
        let rcRes = try await host.runCartridge(
            cartridgeId: "psionic-rc.wasm",
            rawCartridgeData: rcSigned,
            expectedSha256: WasmCartridgeStore.sha256Hex(rcWasm),
            trustedPubkeysHex: [pubHex],
            requireSignedPmw1: true,
            workspace: ws,
            commitOnSuccess: true
        )
        XCTAssertTrue(rcRes.ok, "psionic-rc.wasm failed: \(rcRes.stderr)")
        XCTAssertEqual(rcRes.exitCode, 0)
        XCTAssertEqual(rcRes.stdout, "psionic-rc: audited AGENTS.md\n")
        XCTAssertEqual(rcRes.writtenPaths, ["fenix-rc-audit.txt"])
        XCTAssertTrue(rcRes.diffCard.summary.contains("A fenix-rc-audit.txt"))
        XCTAssertTrue(rcRes.diffCard.patch.contains("+psionic-rc: audited OpenAgentsInc/openagents AGENTS.md offline"))
        XCTAssertEqual(host.activeWebViewCount, 1)

        // 2. Run signed PMW1 `sqlite3.wasm` emitting `fenix-sqlite-report.sql`
        let sqlWasm = WasmCartridgeStore.buildSqlite3SummaryCartridge(
            outputPath: "fenix-sqlite-report.sql",
            outputContent: "-- sqlite3.wasm Fenix cowfs report\nSELECT count(*) FROM repo_files; -- verified\n",
            stdoutMessage: "sqlite3: report committed\n"
        )
        let sqlSigned = try WasmCartridgeStore.encodeSignedPmw1(
            id: "sqlite3.wasm",
            wasmBytes: sqlWasm,
            privateKey: key
        )
        let sqlRes = try await host.runCartridge(
            cartridgeId: "sqlite3.wasm",
            rawCartridgeData: sqlSigned,
            expectedSha256: WasmCartridgeStore.sha256Hex(sqlWasm),
            trustedPubkeysHex: [pubHex],
            requireSignedPmw1: true,
            workspace: ws,
            commitOnSuccess: true
        )
        XCTAssertTrue(sqlRes.ok, "sqlite3.wasm failed: \(sqlRes.stderr)")
        XCTAssertEqual(sqlRes.exitCode, 0)
        XCTAssertEqual(sqlRes.stdout, "sqlite3: report committed\n")
        XCTAssertEqual(sqlRes.writtenPaths, ["fenix-sqlite-report.sql"])
        XCTAssertGreaterThanOrEqual(sqlRes.diffCard.changedFiles, 2)
        XCTAssertTrue(sqlRes.diffCard.summary.contains("A fenix-sqlite-report.sql"))

        // 3. Verify `connect-src 'none'` CSP blocks outbound network fetch inside the sandbox
        let netProbe = try await host.probeNetworkFetchBlocked(url: "https://example.com/")
        XCTAssertTrue(netProbe.blocked, "CSP connect-src 'none' MUST block outbound fetch(), got: \(netProbe.errorMessage)")

        // 4. Verify `willResignActive` notification tears down WKWebView in <= 150 ms
        let t0 = CFAbsoluteTimeGetCurrent()
        NotificationCenter.default.post(name: UIApplication.willResignActiveNotification, object: nil)
        // Yield briefly to let the MainActor notification task execute
        try await Task.sleep(nanoseconds: 30_000_000)
        let totalElapsedMs = (CFAbsoluteTimeGetCurrent() - t0) * 1000.0
        XCTAssertEqual(host.activeWebViewCount, 0, "willResignActive MUST destroy hidden WKWebView")
        XCTAssertLessThanOrEqual(host.lastTeardownMs, 150.0, "Teardown must complete in <= 150 ms, got \(host.lastTeardownMs) ms")
        XCTAssertLessThanOrEqual(totalElapsedMs, 150.0)
    }
}
