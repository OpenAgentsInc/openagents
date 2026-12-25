import CryptoKit
import Foundation
import WebKit
import XCTest
@testable import PsionicMobile

@MainActor
final class OtaPmu1WgslTests: XCTestCase {
    private static func wrapRawZstdFrame(_ raw: Data) -> Data {
        var out = Data()
        // RFC 8878 Zstandard Magic: 0xFD2FB528 LE
        out.append(contentsOf: [0x28, 0xB5, 0x2F, 0xFD])
        // Frame_Header_Descriptor: FCS_Field_Size=2 (4B), Single_Segment_Flag=1 -> 0xA0
        out.append(0xA0)
        let len32 = UInt32(raw.count)
        out.append(UInt8(len32 & 0xFF))
        out.append(UInt8((len32 >> 8) & 0xFF))
        out.append(UInt8((len32 >> 16) & 0xFF))
        out.append(UInt8((len32 >> 24) & 0xFF))
        // Block_Header (3B LE): Last_Block=1, Block_Type=0 (Raw_Block), Block_Size=raw.count
        let bh = (len32 << 3) | 1
        out.append(UInt8(bh & 0xFF))
        out.append(UInt8((bh >> 8) & 0xFF))
        out.append(UInt8((bh >> 16) & 0xFF))
        out.append(raw)
        return out
    }

    private static func sha256Hex(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    private static func base64Url(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    private static func publishSignedGen(
        cdnDir: URL,
        generation: Int64,
        runtimeFp: String,
        files: [String: Data],
        signingKey: Curve25519.Signing.PrivateKey
    ) throws {
        let casDir = cdnDir.appendingPathComponent("cas", isDirectory: true)
        try FileManager.default.createDirectory(at: casDir, withIntermediateDirectories: true)

        let sortedPaths = files.keys.sorted()
        var totalBytes: Int64 = 0
        var manifestFiles: [String: [String: Any]] = [:]
        var canonicalLines: [String] = [
            "pmu1-manifest-v1",
            "PMU1",
            String(generation),
            runtimeFp
        ]

        for rel in sortedPaths {
            totalBytes += Int64(files[rel]!.count)
        }
        canonicalLines.append(String(totalBytes))

        for rel in sortedPaths {
            let raw = files[rel]!
            let rawSha = sha256Hex(raw)
            let zst = wrapRawZstdFrame(raw)
            let zstSha = sha256Hex(zst)
            try zst.write(to: casDir.appendingPathComponent("\(rawSha).zst"), options: .atomic)
            manifestFiles[rel] = [
                "sha256": rawSha,
                "bytes": raw.count,
                "zstdSha256": zstSha,
                "zstdBytes": zst.count
            ]
            canonicalLines.append("\(rel):\(rawSha):\(raw.count):\(zstSha):\(zst.count)")
        }

        let canonical = canonicalLines.joined(separator: "\n")
        let sig = try signingKey.signature(for: Data(canonical.utf8))
        let manifestObj: [String: Any] = [
            "schema": "oa.psionic.mobile.pmu1.v1",
            "format": "PMU1",
            "generation": generation,
            "runtimeFingerprint": runtimeFp,
            "totalBytes": totalBytes,
            "ed25519Signature": base64Url(sig),
            "files": manifestFiles
        ]
        let jsonData = try JSONSerialization.data(withJSONObject: manifestObj, options: [.prettyPrinted])
        try jsonData.write(to: cdnDir.appendingPathComponent("latest.pmu1.json"), options: .atomic)
    }

    func testLiveWkWebViewPmu1WgslPromotionPsb1DraftContinuationAndTwoStrikeRollback() async throws {
        let rootDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("M8OtaWgsl-\(UUID().uuidString)", isDirectory: true)
        let embeddedDir = rootDir.appendingPathComponent("embedded", isDirectory: true)
        let storageDir = rootDir.appendingPathComponent("storage", isDirectory: true)
        let cdnDir = rootDir.appendingPathComponent("cdn", isDirectory: true)
        try FileManager.default.createDirectory(
            at: embeddedDir.appendingPathComponent("shaders", isDirectory: true),
            withIntermediateDirectories: true
        )
        try FileManager.default.createDirectory(at: storageDir, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: cdnDir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: rootDir) }

        let fp = String(repeating: "a", count: 64)
        let embIndex = Data("<!doctype html><html><body><h1 id=\"chrome\">Gen 1 Embedded</h1></body></html>".utf8)
        let embWgsl = Data("@fragment fn fs_main() -> @location(0) vec4<f32> { return vec4<f32>(0.1, 0.1, 0.1, 1.0); }".utf8)
        try embIndex.write(to: embeddedDir.appendingPathComponent("index.html"))
        try embWgsl.write(to: embeddedDir.appendingPathComponent("shaders/orb.wgsl"))

        let embManifest: [String: Any] = [
            "embeddedGeneration": 1,
            "runtimeFingerprint": fp,
            "files": [
                "index.html": ["bytes": embIndex.count, "sha256": Self.sha256Hex(embIndex)],
                "shaders/orb.wgsl": ["bytes": embWgsl.count, "sha256": Self.sha256Hex(embWgsl)]
            ]
        ]
        try JSONSerialization.data(withJSONObject: embManifest)
            .write(to: embeddedDir.appendingPathComponent("manifest.json"))

        let privKey = Curve25519.Signing.PrivateKey()
        let pubKeyData = privKey.publicKey.rawRepresentation

        let ota = OtaSupervisor(
            embeddedWebRoot: embeddedDir,
            storageRoot: storageDir,
            testPubkey32Override: pubKeyData,
            defaultFeedUrl: cdnDir.absoluteString,
            enforceHttpsOverride: false
        )
        _ = ota.selectAndArmBootSlot()

        let config = WKWebViewConfiguration()
        config.setURLSchemeHandler(
            MobileWebSchemeHandler(
                rootURLProvider: { ota.activeWebRootURL() },
                fallbackRootURL: embeddedDir
            ),
            forURLScheme: "psionic"
        )
        let webView = WKWebView(frame: CGRect(x: 0, y: 0, width: 390, height: 844), configuration: config)

        final class NavWaiter: NSObject, WKNavigationDelegate {
            private var continuation: CheckedContinuation<Void, Error>?
            func load(_ webView: WKWebView, url: URL) async throws {
                webView.navigationDelegate = self
                try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Void, Error>) in
                    self.continuation = cont
                    webView.load(URLRequest(url: url))
                }
            }
            func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
                continuation?.resume()
                continuation = nil
            }
            func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
                continuation?.resume(throwing: error)
                continuation = nil
            }
            func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
                continuation?.resume(throwing: error)
                continuation = nil
            }
        }
        let navWaiter = NavWaiter()

        func reloadAndInspect() async throws -> [String: Any] {
            let uniqueUrl = URL(string: "psionic://app/index.html?t=\(UUID().uuidString)")!
            try await navWaiter.load(webView, url: uniqueUrl)
            let js = """
            const h1 = document.getElementById("chrome")?.textContent ?? "";
            const r = await fetch("psionic://app/shaders/orb.wgsl", { cache: "no-store" });
            const wgsl = await r.text();
            return { chrome: h1, wgslStatus: r.status, wgsl };
            """
            return (try await webView.callAsyncJavaScript(js, arguments: [:], in: nil, contentWorld: .page) as? [String: Any]) ?? [:]
        }

        let snap1 = try await reloadAndInspect()
        XCTAssertEqual(snap1["chrome"] as? String, "Gen 1 Embedded")

        // Verify #authority binary-magic rejection when disguising Wasm (\x00asm) as shaders/orb.wgsl
        let disguisedWasm = Data([0x00, 0x61, 0x73, 0x6D, 0x01, 0x00, 0x00, 0x00])
        XCTAssertFalse(
            disguisedWasm.withUnsafeBytes { ptr in
                coalesce_edge_pmu_admit_asset("shaders/orb.wgsl", ptr.bindMemory(to: UInt8.self).baseAddress, disguisedWasm.count)
            }
        )
        try Self.publishSignedGen(
            cdnDir: cdnDir,
            generation: 2,
            runtimeFp: fp,
            files: [
                "index.html": embIndex,
                "shaders/orb.wgsl": disguisedWasm
            ],
            signingKey: privKey
        )
        do {
            _ = try await ota.checkAndStage(overrideFeedUrl: cdnDir.absoluteString)
            XCTFail("Expected disguised Wasm magic in shaders/orb.wgsl to be rejected by #authority policy")
        } catch {
            // Expected rejection!
        }

        // Publish signed Gen 2 updating UI chrome + .wgsl shader + .coaxscene while preserving PSB1 draft!
        let gen2Index = Data("<!doctype html><html><body><h1 id=\"chrome\">Gen 2 Live WGSL</h1></body></html>".utf8)
        let gen2Wgsl = Data("@fragment fn fs_main() -> @location(0) vec4<f32> { return vec4<f32>(0.0, 0.95, 0.55, 1.0); }".utf8)
        let gen2Scene = Data("{\"version\":1,\"scene\":\"pair_orb\"}".utf8)
        try Self.publishSignedGen(
            cdnDir: cdnDir,
            generation: 2,
            runtimeFp: fp,
            files: [
                "index.html": gen2Index,
                "scenes/pair.coaxscene": gen2Scene,
                "shaders/orb.wgsl": gen2Wgsl
            ],
            signingKey: privKey
        )

        let stage2 = try await ota.checkAndStage(overrideFeedUrl: cdnDir.absoluteString)
        XCTAssertTrue(stage2.updated)
        XCTAssertEqual(stage2.stagedGeneration, 2)

        // Unsent draft WITHOUT PSB1 continuation defers live reload
        let deferred = ota.applyStagedIfIdle(
            voiceActive: false,
            turnActive: false,
            approvalPending: false,
            hasUnsentDraft: true
        )
        XCTAssertFalse(deferred.outcome.applied)

        // Save PSB1 schema-watermarked continuation -> safe-boundary live swap succeeds!
        let draftText = "Keep unsent composer draft across PMU1 WGSL hot swap"
        let psb1Wire = try ota.savePsb1Continuation(
            composerDraft: draftText,
            scrollOffsetPx: 1280,
            activeSessionCursor: "sess_ios_m8"
        )
        XCTAssertEqual(String(decoding: psb1Wire.prefix(4), as: UTF8.self), "PSB1")

        let applied2 = ota.applyStagedIfIdle(
            voiceActive: false,
            turnActive: false,
            approvalPending: false,
            hasUnsentDraft: true
        )
        XCTAssertTrue(applied2.outcome.applied)
        XCTAssertEqual(applied2.outcome.activeGeneration, 2)

        let snap2 = try await reloadAndInspect()
        XCTAssertEqual(snap2["chrome"] as? String, "Gen 2 Live WGSL")
        XCTAssertTrue((snap2["wgsl"] as? String ?? "").contains("0.95"))

        // Two-condition health gate: WGSL compile OK alone must keep staged_ota armed until markInteractive()!
        let preProm = ota.reportShaderCompilationResult(ok: true, elapsedMs: 65)
        XCTAssertFalse(preProm.rolledBack)
        XCTAssertEqual(preProm.status.bootSlot, "staged_ota")

        // Confirming boot.markInteractive satisfies both conditions -> promotes Gen 2 to active_ota!
        ota.markInteractive()
        let promSnap = ota.statusSnapshot()
        XCTAssertEqual(promSnap.activeGeneration, 2)
        XCTAssertEqual(promSnap.bootSlot, "active_ota")
        XCTAssertEqual(ota.restorePsb1Continuation()?.composerDraft, draftText)

        // Publish broken WGSL Gen 3 -> 2 strikes automatically roll back to Gen 2 & quarantine Gen 3 + shader digest!
        let badIndex = Data("<!doctype html><html><body><h1 id=\"chrome\">Gen 3 Broken Shader</h1></body></html>".utf8)
        let badWgsl = Data("@fragment fn fs_main(SYNTAX_ERROR {{{".utf8)
        let badWgslSha = Self.sha256Hex(badWgsl)
        try Self.publishSignedGen(
            cdnDir: cdnDir,
            generation: 3,
            runtimeFp: fp,
            files: [
                "index.html": badIndex,
                "shaders/orb.wgsl": badWgsl
            ],
            signingKey: privKey
        )

        let stage3 = try await ota.checkAndStage(overrideFeedUrl: cdnDir.absoluteString)
        XCTAssertEqual(stage3.stagedGeneration, 3)

        // Strike 1 -> markInteractive() alone must NOT promote a bundle with .wgsl before shader health!
        _ = ota.selectAndArmBootSlot()
        ota.markInteractive()
        XCTAssertEqual(ota.statusSnapshot().bootSlot, "staged_ota")
        let strike1 = ota.reportShaderCompilationResult(
            ok: false,
            shaderSha256: badWgslSha,
            errorMessage: "GPUCompilationInfo: expected ')' in fragment declaration",
            elapsedMs: 40
        )
        XCTAssertTrue(strike1.rolledBack)
        XCTAssertFalse(strike1.quarantined)
        XCTAssertEqual(strike1.status.bootSlot, "active_ota")

        // Strike 2 -> permanent quarantine of Gen 3 + badWgslSha & rollback to verified Gen 2!
        _ = ota.selectAndArmBootSlot()
        let strike2 = ota.reportShaderCompilationResult(
            ok: false,
            shaderSha256: badWgslSha,
            errorMessage: "GPUCompilationInfo: expected ')' in fragment declaration",
            elapsedMs: 40
        )
        XCTAssertTrue(strike2.rolledBack)
        XCTAssertTrue(strike2.quarantined)
        XCTAssertEqual(strike2.status.quarantinedGenerations, [3])
        XCTAssertEqual(ota.quarantinedAssetDigests(), [badWgslSha])

        let snapAfterRollback = try await reloadAndInspect()
        XCTAssertEqual(snapAfterRollback["chrome"] as? String, "Gen 2 Live WGSL")
        XCTAssertTrue((snapAfterRollback["wgsl"] as? String ?? "").contains("0.95"))
        XCTAssertEqual(ota.restorePsb1Continuation()?.composerDraft, draftText)
    }

    func testAirplaneModeCompactEdgeDecoderLazyMmapPleAnd50BgFgCycles() async throws {
        let storageRoot = FileManager.default.temporaryDirectory
            .appendingPathComponent("M8EdgeDec-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: storageRoot) }

        let host = EdgeDecoderHost(storageRoot: storageRoot)
        XCTAssertTrue(host.isExcludedFromBackup())

        // Prefer real 988 MiB Qwen3.5-0.8B-Q8_0.gguf when accessible on host Simulator, else synthesize PMW1 PQ4A pack
        let realGguf = URL(fileURLWithPath: "/Users/christopherdavid/.openagents/models/Qwen3.5-0.8B-Q8_0.gguf")
        let packURL: URL
        let pleBytes: Int64 = 64 * 1024 * 1024 // 64 MiB CPU-lazy-mmap PLE slice

        if FileManager.default.isReadableFile(atPath: realGguf.path) {
            packURL = realGguf
        } else {
            // Compact 4 MiB PMW1 v1 PQ4A pack + 2 MiB PLE inside non-backed-up CAS
            let fallbackPack = host.casDirectoryURL().appendingPathComponent("compact-pq4a.pmw1")
            var data = Data(count: 6 * 1024 * 1024)
            data.withUnsafeMutableBytes { raw in
                guard let p = raw.bindMemory(to: UInt8.self).baseAddress else { return }
                p[0] = UInt8(ascii: "P"); p[1] = UInt8(ascii: "M"); p[2] = UInt8(ascii: "W"); p[3] = UInt8(ascii: "1")
                p[4] = 1; p[8] = 1; p[12] = 24
                let trunk: UInt64 = 4 * 1024 * 1024
                let ple: UInt64 = 2 * 1024 * 1024
                for i in 0..<8 {
                    p[16 + i] = UInt8((trunk >> UInt64(i * 8)) & 0xFF)
                    p[24 + i] = UInt8((ple >> UInt64(i * 8)) & 0xFF)
                }
                for i in 64..<(6 * 1024 * 1024) {
                    p[i] = UInt8((i * 31 + 7) & 0xFF)
                }
            }
            try data.write(to: fallbackPack)
            packURL = fallbackPack
        }

        let effectivePle: Int64 = packURL == realGguf ? pleBytes : (2 * 1024 * 1024)
        let stats0 = try host.loadPack(
            packURL: packURL,
            explicitPleBytes: effectivePle,
            availableJetsamBytes: 4_294_967_296, // 4 GiB -> 45% - 256 MiB = 1.55 GiB budget
            workingSetBytes: 3_221_225_472,
            kvBytesPerToken: 32_768,
            requestedCtxTokens: 2048,
            thermalState: 0
        )
        XCTAssertTrue(stats0.loaded)
        XCTAssertEqual(stats0.wiredGpuPleBytes, 0)
        XCTAssertEqual(stats0.cpuLazyPleMmapBytes, effectivePle)
        XCTAssertLessThanOrEqual(stats0.dirtyGpuBytes, stats0.safeBudgetBytes)

        // Run 50 bg/fg transitions verifying <= 150 ms drain and 0 GPU kills!
        let afterStress = try host.runBgFgStress(cycles: 50)
        XCTAssertEqual(afterStress.bgFgCycles, 50)
        XCTAssertEqual(afterStress.gpuKillCount, 0)
        XCTAssertLessThanOrEqual(afterStress.maxDrainMs, 150)

        // Execute offline diff summary + optional non-gate AppleFmRecapHost recap (zero network!)
        let sampleDiff = """
        diff --git a/runtime/local/coalesce/ota-pmu1.coax b/runtime/local/coalesce/ota-pmu1.coax
        --- a/runtime/local/coalesce/ota-pmu1.coax
        +++ b/runtime/local/coalesce/ota-pmu1.coax
        @@ -10,2 +10,5 @@
        -coalesce_pmu_select_boot_slot :: () -> int
        +coalesce_pmu_eval_health_window :: (boot_interactive: bool, wgsl_compile_ok: bool) -> OtaHealthEval
        +coalesce_pmu_has_exec_magic :: (raw: [] const u8) -> bool
        """
        let diffRes = try await host.summarizeDiffOfflineAsync(
            diffText: sampleDiff,
            includeOptionalAppleFmRecap: true
        )
        XCTAssertTrue(diffRes.summary.contains("runtime/local/coalesce/ota-pmu1.coax"))
        XCTAssertTrue(diffRes.summary.contains("tok]"))
        XCTAssertGreaterThan(diffRes.pleRowsGathered, 0)
        XCTAssertNotNil(diffRes.appleFmRecap)

        let diffResRepeat = try await host.summarizeDiffOfflineAsync(
            diffText: sampleDiff,
            includeOptionalAppleFmRecap: false
        )
        XCTAssertEqual(diffRes.summary, diffResRepeat.summary)
        let otherDiff = "diff --git a/src/bridge.ts b/src/bridge.ts\n+export const cshm = 42;\n"
        let otherRes = try await host.summarizeDiffOfflineAsync(
            diffText: otherDiff,
            includeOptionalAppleFmRecap: false
        )
        XCTAssertNotEqual(diffRes.summary, otherRes.summary)

        host.unload()
    }

    private static func buildMiniatureGgufIq4NlPack() -> Data {
        var out = Data()
        func putU32(_ v: UInt32) {
            for s in stride(from: 0, to: 32, by: 8) { out.append(UInt8((v >> UInt32(s)) & 0xFF)) }
        }
        func putU64(_ v: UInt64) {
            for s in stride(from: 0, to: 64, by: 8) { out.append(UInt8((v >> UInt64(s)) & 0xFF)) }
        }
        func putStr(_ s: String) {
            let b = Data(s.utf8)
            putU64(UInt64(b.count))
            out.append(b)
        }

        let vocab = ["<pad>", "<eos>", "diff", "rollback", "shader", "verified", "guard", "mmap", "patch", "clean"]
        let tensorSpecs: [(String, [UInt64], UInt32)] = [
            ("token_embd.weight", [64, 10], 20),
            ("blk.0.attn_norm.weight", [64], 0),
            ("blk.0.attn_q.weight", [64, 64], 20),
            ("blk.0.attn_k.weight", [64, 32], 20),
            ("blk.0.attn_v.weight", [64, 32], 20),
            ("blk.0.attn_output.weight", [64, 64], 20),
            ("blk.0.ffn_norm.weight", [64], 0),
            ("blk.0.ffn_gate.weight", [64, 64], 20),
            ("blk.0.ffn_up.weight", [64, 64], 20),
            ("blk.0.ffn_down.weight", [64, 64], 20),
            ("output_norm.weight", [64], 0),
            ("output.weight", [64, 10], 20)
        ]

        out.append(Data("GGUF".utf8))
        putU32(3)
        putU64(UInt64(tensorSpecs.count))
        putU64(7)

        putStr("general.architecture"); putU32(8); putStr("qwen4mini")
        putStr("general.file_type"); putU32(4); putU32(20)
        putStr("qwen4mini.block_count"); putU32(4); putU32(1)
        putStr("qwen4mini.embedding_length"); putU32(4); putU32(64)
        putStr("qwen4mini.feed_forward_length"); putU32(4); putU32(64)
        putStr("qwen4mini.attention.head_count"); putU32(4); putU32(4)
        putStr("tokenizer.ggml.tokens"); putU32(9); putU32(8); putU64(UInt64(vocab.count))
        for tok in vocab { putStr(tok) }

        var relOffsets: [UInt64] = []
        var curOff: UInt64 = 0
        for (name, dims, gtype) in tensorSpecs {
            curOff = (curOff + 31) & ~31
            relOffsets.append(curOff)
            putStr(name)
            putU32(UInt32(dims.count))
            var rows: UInt64 = 1
            for (idx, d) in dims.enumerated() {
                putU64(d)
                if idx > 0 { rows *= d }
            }
            putU32(gtype)
            putU64(curOff)
            let rowBytes: UInt64 = (gtype == 0) ? (dims[0] * 4) : ((dims[0] / 32) * 18)
            curOff += rowBytes * rows
        }

        while (out.count % 32) != 0 { out.append(0) }
        let dataBase = out.count
        var payload = Data(count: Int(curOff))
        payload.withUnsafeMutableBytes { raw in
            guard let base = raw.bindMemory(to: UInt8.self).baseAddress else { return }
            for (ti, spec) in tensorSpecs.enumerated() {
                let (_, dims, gtype) = spec
                let start = Int(relOffsets[ti])
                let rows = dims.count >= 2 ? Int(dims[1]) : 1
                if gtype == 0 {
                    for i in 0..<(Int(dims[0]) * rows) {
                        var one: Float = 1.0
                        memcpy(base + start + i * 4, &one, 4)
                    }
                } else {
                    let blocksPerRow = Int(dims[0]) / 32
                    for r in 0..<rows {
                        for b in 0..<blocksPerRow {
                            let off = start + (r * blocksPerRow + b) * 18
                            // FP16 0.0625 = 0x2C00
                            base[off] = 0x00
                            base[off + 1] = 0x2C
                            let nib = UInt8(((r * 3 + b * 5 + ti) & 0x0F))
                            let packed = nib | (((nib &+ 3) & 0x0F) << 4)
                            for j in 0..<16 { base[off + 2 + j] = packed }
                        }
                    }
                }
            }
        }
        _ = dataBase
        out.append(payload)
        if out.count < 1_048_576 {
            out.append(Data(count: 1_048_576 - out.count))
        }
        return out
    }

    func testBridgePsb1RollbackPreservationDownloadAndVerifyAndMiniatureGgufIq4NlDecode() async throws {
        let baseTmp = FileManager.default.temporaryDirectory
            .appendingPathComponent("M8R2Tests-\(UUID().uuidString)", isDirectory: true)
        let embDir = baseTmp.appendingPathComponent("EmbeddedWebUI", isDirectory: true)
        let otaDir = baseTmp.appendingPathComponent("OtaState", isDirectory: true)
        let cdnDir = baseTmp.appendingPathComponent("CdnFeed", isDirectory: true)
        let edgeDir = baseTmp.appendingPathComponent("EdgeRoot", isDirectory: true)
        try FileManager.default.createDirectory(at: embDir, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: cdnDir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: baseTmp) }

        let privKey = Curve25519.Signing.PrivateKey()
        let pubKeyData = privKey.publicKey.rawRepresentation
        let fp = String(repeating: "c", count: 64)
        let embHtml = Data("<!doctype html><html><body><h1 id=\"c\">Gen 1</h1></body></html>".utf8)
        let embManifest: [String: Any] = [
            "embeddedGeneration": 1,
            "runtimeFingerprint": fp,
            "files": ["index.html": ["bytes": embHtml.count, "sha256": Self.sha256Hex(embHtml)]]
        ]
        try embHtml.write(to: embDir.appendingPathComponent("index.html"))
        try JSONSerialization.data(withJSONObject: embManifest).write(to: embDir.appendingPathComponent("manifest.json"))

        let ota = OtaSupervisor(
            embeddedWebRoot: embDir,
            storageRoot: otaDir,
            watchdogMsOverride: 10_000,
            testPubkey32Override: pubKeyData,
            defaultFeedUrl: cdnDir.absoluteString,
            enforceHttpsOverride: false
        )
        let bridge = MobileBridgeHost()
        bridge.otaSupervisor = ota
        bridge.edgeDecoderHost = EdgeDecoderHost(storageRoot: edgeDir, testPubkey32Override: pubKeyData)

        let config = WKWebViewConfiguration()
        config.setURLSchemeHandler(
            MobileWebSchemeHandler(
                rootURLProvider: { ota.activeWebRootURL() },
                fallbackRootURL: embDir
            ),
            forURLScheme: "psionic"
        )
        config.userContentController.add(bridge, name: MobileBridgeHost.channelName)
        let webView = WKWebView(frame: CGRect(x: 0, y: 0, width: 390, height: 844), configuration: config)
        bridge.webView = webView

        final class BridgeNavWaiter: NSObject, WKNavigationDelegate {
            private var continuation: CheckedContinuation<Void, Error>?
            func load(_ webView: WKWebView, url: URL) async throws {
                webView.navigationDelegate = self
                try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Void, Error>) in
                    self.continuation = cont
                    webView.load(URLRequest(url: url))
                }
            }
            func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
                continuation?.resume()
                continuation = nil
            }
            func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
                continuation?.resume(throwing: error)
                continuation = nil
            }
            func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
                continuation?.resume(throwing: error)
                continuation = nil
            }
        }
        let navWaiter = BridgeNavWaiter()

        // Stage broken WGSL Gen 2, save PSB1 draft, boot staged_ota, call boot.markInteractive({ ts }) via WKWebView bridge ->
        // verify PSB1 draft is NOT deleted before promotion and survives 2-strike WGSL rollback + quarantine!
        let badWgsl = Data("@fragment fn fs_main(BROKEN {{{".utf8)
        let badSha = Self.sha256Hex(badWgsl)
        try Self.publishSignedGen(
            cdnDir: cdnDir,
            generation: 2,
            runtimeFp: fp,
            files: ["index.html": embHtml, "shaders/orb.wgsl": badWgsl],
            signingKey: privKey
        )
        _ = try await ota.checkAndStage(overrideFeedUrl: cdnDir.absoluteString)
        let savedDraft = "Unsent draft survives staged_ota WGSL rollback"
        _ = try ota.savePsb1Continuation(composerDraft: savedDraft, scrollOffsetPx: 512, activeSessionCursor: "s_rb")
        _ = ota.selectAndArmBootSlot()
        XCTAssertEqual(ota.statusSnapshot().bootSlot, "staged_ota")

        try await navWaiter.load(webView, url: URL(string: "psionic://app/index.html?s=1")!)

        let probeScript = """
        window.webkit.messageHandlers.psionicMobile.postMessage({ id: "c1", method: "boot.markInteractive", params: { ts: Date.now() } });
        const m = await (await fetch("psionic://app/manifest.json", { cache: "no-store" })).json();
        const wgsl = await (await fetch("psionic://app/shaders/orb.wgsl", { cache: "no-store" })).text();
        const ok = wgsl.includes("->") && !wgsl.includes("BROKEN");
        window.webkit.messageHandlers.psionicMobile.postMessage({
          id: "c2",
          method: "boot.markInteractive",
          params: { wgslCompileOk: ok, shaderSha256: m.files["shaders/orb.wgsl"].sha256, shaderError: ok ? undefined : "GPUCompilationInfo syntax error" }
        });
        return { hasManifestShader: Boolean(m.files["shaders/orb.wgsl"]), ok };
        """
        let probeRes1 = try await webView.callAsyncJavaScript(probeScript, arguments: [:], in: nil, contentWorld: .page) as? [String: Any]
        try await Task.sleep(nanoseconds: 120_000_000)
        XCTAssertEqual(probeRes1?["hasManifestShader"] as? Bool, true)
        XCTAssertEqual(probeRes1?["ok"] as? Bool, false)
        XCTAssertEqual(ota.statusSnapshot().bootSlot, "embedded")
        XCTAssertEqual(ota.statusSnapshot().stagedStrikes, 1)
        XCTAssertEqual(ota.restorePsb1Continuation()?.composerDraft, savedDraft)

        // Strike 2 -> automatic quarantine + rollback while PSB1 draft remains intact on disk!
        _ = ota.selectAndArmBootSlot()
        XCTAssertEqual(ota.statusSnapshot().bootSlot, "staged_ota")
        try await navWaiter.load(webView, url: URL(string: "psionic://app/index.html?s=2")!)
        _ = try await webView.callAsyncJavaScript(probeScript, arguments: [:], in: nil, contentWorld: .page)
        try await Task.sleep(nanoseconds: 120_000_000)
        let afterStrike2 = ota.statusSnapshot()
        XCTAssertEqual(afterStrike2.bootSlot, "embedded")
        XCTAssertTrue(afterStrike2.quarantinedGenerations.contains(2))
        XCTAssertTrue(afterStrike2.quarantinedDigests.contains(badSha))
        XCTAssertEqual(ota.restorePsb1Continuation()?.composerDraft, savedDraft)

        // Exercise EdgeDecoderHost.downloadAndVerifyPack + miniature GGUF v3 IQ4_NL real vocab decode + unverified load rejection!
        let miniGguf = Self.buildMiniatureGgufIq4NlPack()
        let srcUrl = baseTmp.appendingPathComponent("mini-iq4nl.gguf")
        try miniGguf.write(to: srcUrl)
        let ggufSha = Self.sha256Hex(miniGguf)
        let canonical = "{\"sha256\":\"\(ggufSha)\",\"bytes\":\(miniGguf.count)}"
        let sig64 = try privKey.signature(for: Data(canonical.utf8))

        let dl = try await bridge.edgeDecoderHost.downloadAndVerifyPack(
            url: srcUrl,
            expectedSha256: ggufSha,
            expectedBytes: Int64(miniGguf.count),
            canonicalManifestMsg: Data(canonical.utf8),
            ed25519Sig64: sig64
        )
        XCTAssertTrue(FileManager.default.fileExists(atPath: dl.casFile.path))

        // Unverified load (sha256Verified=false) must be rejected by #authority edp_admit_edge_decoder_load!
        XCTAssertThrowsError(
            try bridge.edgeDecoderHost.loadPack(
                packURL: dl.casFile,
                availableJetsamBytes: 2_147_483_648,
                workingSetBytes: 1_610_612_736,
                sha256Verified: false,
                manifestSigVerified: true
            )
        )

        let miniStats = try bridge.edgeDecoderHost.loadPack(
            packURL: dl.casFile,
            availableJetsamBytes: 2_147_483_648,
            workingSetBytes: 1_610_612_736,
            sha256Verified: true,
            manifestSigVerified: true
        )
        XCTAssertTrue(miniStats.loaded)
        XCTAssertEqual(miniStats.quantFormat, 2) // IQ4_NL
        XCTAssertEqual(miniStats.dirtyGpuBytes, 0)

        let miniDiff = try await bridge.edgeDecoderHost.summarizeDiffOfflineAsync(
            diffText: "+++ b/shaders/orb.wgsl\n+rollback verified shader guard\n",
            includeOptionalAppleFmRecap: false
        )
        XCTAssertTrue(miniDiff.summary.contains("[qwen4mini/IQ4_NL"))
        XCTAssertTrue(miniDiff.summary.contains("shaders/orb.wgsl:"))
        let vocabWords = ["diff", "rollback", "shader", "verified", "guard", "mmap", "patch", "clean"]
        XCTAssertTrue(vocabWords.contains(where: { miniDiff.summary.contains($0) }))
        bridge.edgeDecoderHost.unload()
    }
}
