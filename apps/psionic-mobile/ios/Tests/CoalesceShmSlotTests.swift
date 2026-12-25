import Foundation
import WebKit
import XCTest
@testable import PsionicMobile

@MainActor
final class CoalesceShmSlotTests: XCTestCase {
    override func setUp() {
        super.setUp()
        pmc_shm_clear_slots()
    }

    override func tearDown() {
        pmc_shm_clear_slots()
        super.tearDown()
    }

    func testCoaxCshmAdmissionAndNativeSlotFencing() {
        XCTAssertTrue(pmc_coalesce_admit_rpc("gpu.surface.set"))
        XCTAssertTrue(pmc_coalesce_admit_rpc("pair.openNative"))
        XCTAssertFalse(pmc_coalesce_admit_rpc("shell.exec"))
        XCTAssertTrue(pmc_coalesce_admit_scheme_path("shm", "psionic.embed.0"))
        XCTAssertFalse(pmc_coalesce_admit_scheme_path("shm", "../escape"))
        XCTAssertEqual(String(cString: coalesce_edge_bridge_schema_id()), "oa.coalesce.edge-decoder.v1")
        XCTAssertTrue(coalesce_edge_bridge_admit_pack_size(2 * 1024 * 1024, 512 * 1024))

        let floats: [Float] = [1.25, -2.5, 3.75, 8.0]
        var committedGen: UInt64 = 0
        let putOk = floats.withUnsafeBytes { rawBuf in
            pmc_shm_put_slot(
                "psionic.embed.0",
                3, // f32
                3, // readonly_mmap | gpu_shared
                0,
                rawBuf.bindMemory(to: UInt8.self).baseAddress,
                rawBuf.count,
                4,
                1,
                &committedGen
            )
        }
        XCTAssertTrue(putOk)
        XCTAssertEqual(committedGen, 1)

        var rawPtr: UnsafeMutablePointer<UInt8>? = nil
        var outLen: Int = 0
        var activeGen: UInt64 = 0
        var dtype: UInt8 = 0
        var flags: UInt8 = 0
        var dim0: UInt32 = 0
        var dim1: UInt32 = 0

        let statusOk = pmc_shm_read_slot(
            "psionic.embed.0",
            1,
            true,
            &rawPtr,
            &outLen,
            &activeGen,
            &dtype,
            &flags,
            &dim0,
            &dim1
        )
        XCTAssertEqual(statusOk, 200)
        XCTAssertEqual(activeGen, 1)
        XCTAssertEqual(dtype, 3)
        XCTAssertEqual(outLen, 32 + 16)
        if let rawPtr {
            var vGen: UInt64 = 0
            var vDtype: UInt8 = 0
            var vBytes: UInt32 = 0
            XCTAssertTrue(pmc_coalesce_verify_cshm_frame(rawPtr, outLen, &vGen, &vDtype, &vBytes))
            XCTAssertEqual(vGen, 1)
            XCTAssertEqual(vDtype, 3)
            XCTAssertEqual(vBytes, 16)
            pmc_shm_free_bytes(rawPtr)
        }

        // Bump generation -> reading gen=1 must return 409 Conflict
        var gen2: UInt64 = 0
        let put2 = floats.withUnsafeBytes { rawBuf in
            pmc_shm_put_slot(
                "psionic.embed.0",
                3,
                3,
                0,
                rawBuf.bindMemory(to: UInt8.self).baseAddress,
                rawBuf.count,
                4,
                1,
                &gen2
            )
        }
        XCTAssertTrue(put2)
        XCTAssertEqual(gen2, 2)

        var stalePtr: UnsafeMutablePointer<UInt8>? = nil
        var staleLen: Int = 0
        var reportedActive: UInt64 = 0
        let staleStatus = pmc_shm_read_slot(
            "psionic.embed.0",
            1,
            false,
            &stalePtr,
            &staleLen,
            &reportedActive,
            nil,
            nil,
            nil,
            nil
        )
        XCTAssertEqual(staleStatus, 409)
        XCTAssertEqual(reportedActive, 2)
    }

    func testWkWebViewPsionicShmZeroBase64Float32RoundTripAnd409StaleFence() async throws {
        let tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("CoalesceShmTests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tempDir) }

        let indexHtml = """
        <!doctype html><html><head><meta charset="utf-8"></head><body>shm-e2e</body></html>
        """
        try Data(indexHtml.utf8).write(to: tempDir.appendingPathComponent("index.html"))

        let sourceFloats: [Float] = [0.5, -1.5, 4.25, 16.0, -32.5, 64.125]
        var gen1: UInt64 = 0
        let wrote1 = sourceFloats.withUnsafeBytes { rawBuf in
            pmc_shm_put_slot(
                "voice.vad.ring",
                3,
                2,
                0,
                rawBuf.bindMemory(to: UInt8.self).baseAddress,
                rawBuf.count,
                UInt32(sourceFloats.count),
                1,
                &gen1
            )
        }
        XCTAssertTrue(wrote1)
        XCTAssertEqual(gen1, 1)

        let config = WKWebViewConfiguration()
        config.setURLSchemeHandler(MobileWebSchemeHandler(rootURL: tempDir), forURLScheme: "psionic")
        let webView = WKWebView(frame: CGRect(x: 0, y: 0, width: 320, height: 240), configuration: config)

        webView.load(URLRequest(url: URL(string: "psionic://app/index.html")!))
        for _ in 0..<50 {
            if !webView.isLoading { break }
            try await Task.sleep(nanoseconds: 40_000_000)
        }

        let jsReadGen1 = """
        const r = await fetch("psionic://shm/voice.vad.ring?gen=1");
        const buf = await r.arrayBuffer();
        const arr = Array.from(new Float32Array(buf));
        return {
          status: r.status,
          gen: r.headers.get("X-Coalesce-Shm-Gen"),
          dtype: r.headers.get("X-Coalesce-Shm-Dtype"),
          byteLength: buf.byteLength,
          values: arr
        };
        """
        let res1 = try await webView.callAsyncJavaScript(jsReadGen1, arguments: [:], in: nil, contentWorld: .page) as? [String: Any]
        XCTAssertEqual(res1?["status"] as? Int, 200)
        XCTAssertEqual(res1?["gen"] as? String, "1")
        XCTAssertEqual(res1?["dtype"] as? String, "3")
        XCTAssertEqual(res1?["byteLength"] as? Int, sourceFloats.count * 4)
        let gotValues = (res1?["values"] as? [NSNumber])?.map { $0.floatValue } ?? []
        XCTAssertEqual(gotValues, sourceFloats)

        // Advance native slot to gen=2 -> fetching gen=1 from WKWebView must return HTTP 409!
        let nextFloats: [Float] = [9.0, 8.0, 7.0, 6.0, 5.0, 4.0]
        var gen2: UInt64 = 0
        _ = nextFloats.withUnsafeBytes { rawBuf in
            pmc_shm_put_slot(
                "voice.vad.ring",
                3,
                2,
                0,
                rawBuf.bindMemory(to: UInt8.self).baseAddress,
                rawBuf.count,
                UInt32(nextFloats.count),
                1,
                &gen2
            )
        }
        XCTAssertEqual(gen2, 2)

        let jsReadStale = """
        const stale = await fetch("psionic://shm/voice.vad.ring?gen=1");
        const fresh = await fetch("psionic://shm/voice.vad.ring?gen=2");
        const freshVals = Array.from(new Float32Array(await fresh.arrayBuffer()));
        return {
          staleStatus: stale.status,
          staleActiveGen: stale.headers.get("X-Coalesce-Shm-Gen"),
          freshStatus: fresh.status,
          freshVals
        };
        """
        let res2 = try await webView.callAsyncJavaScript(jsReadStale, arguments: [:], in: nil, contentWorld: .page) as? [String: Any]
        XCTAssertEqual(res2?["staleStatus"] as? Int, 409)
        XCTAssertEqual(res2?["staleActiveGen"] as? String, "2")
        XCTAssertEqual(res2?["freshStatus"] as? Int, 200)
        let freshVals = (res2?["freshVals"] as? [NSNumber])?.map { $0.floatValue } ?? []
        XCTAssertEqual(freshVals, nextFloats)
    }
}
