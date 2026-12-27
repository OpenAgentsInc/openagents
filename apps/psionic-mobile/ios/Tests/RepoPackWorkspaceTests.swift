import Compression
import Foundation
import XCTest
@testable import PsionicMobile

final class RepoPackWorkspaceTests: XCTestCase {
    private var tempRoot: URL!

    override func setUpWithError() throws {
        try super.setUpWithError()
        tempRoot = FileManager.default.temporaryDirectory
            .appendingPathComponent("psionic-repopack-tests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: tempRoot, withIntermediateDirectories: true)
    }

    override func tearDownWithError() throws {
        if let tempRoot {
            try? FileManager.default.removeItem(at: tempRoot)
        }
        try super.tearDownWithError()
    }

    private func makeIsolatedWorkspace(autoMountBundledDemo: Bool) -> RepoPackWorkspace {
        let ws = tempRoot.appendingPathComponent("Workspaces", isDirectory: true)
        let caches = tempRoot.appendingPathComponent("Caches", isDirectory: true)
        return RepoPackWorkspace(workspacesRoot: ws, cachesRoot: caches, autoMountBundledDemo: autoMountBundledDemo)
    }

    func testBundledOpenAgentsDemoPackDecompressesMountsAndTraverses() throws {
        let bundledUrl = RepoPackWorkspace.bundledDemoPackURL()
        XCTAssertNotNil(bundledUrl, "Expected bundled openagents-demo.oarp1.zst in app bundle")

        let ws = makeIsolatedWorkspace(autoMountBundledDemo: true)
        XCTAssertTrue(ws.hasMountedPack)

        let summary = ws.currentSummary()
        XCTAssertEqual(summary.repo, "OpenAgentsInc/openagents")
        XCTAssertTrue(summary.isDemoPack)
        XCTAssertGreaterThanOrEqual(summary.fileCount, 1_500, "Demo pack should contain >= 1,500 curated OpenAgents files")
        XCTAssertGreaterThan(summary.totalLines, 500_000)
        XCTAssertEqual(summary.modifiedCount, 0)
        XCTAssertEqual(summary.addedCount, 0)
        XCTAssertEqual(summary.deletedCount, 0)

        let commits = ws.recentCommitsRaw(limit: 60)
        XCTAssertGreaterThanOrEqual(commits.count, 50, "Demo pack should contain recent commits")

        let agentsMd = ws.readFile("AGENTS.md")
        XCTAssertNotNil(agentsMd)
        XCTAssertTrue(agentsMd?.contains("OpenAgents") == true)

        let rootEntries = ws.listDirectory(".") ?? []
        XCTAssertTrue(rootEntries.contains(where: { $0.isDir && $0.name == "apps" }))
        XCTAssertTrue(rootEntries.contains(where: { $0.isDir && $0.name == "packages" }))

        let swiftHits = ws.glob(pattern: "apps/psionic-mobile/ios/Sources/*.swift", limit: 100)
        XCTAssertTrue(swiftHits.contains("apps/psionic-mobile/ios/Sources/ZeratulLocalDaemonHost.swift"))

        let grepRes = ws.grep(pattern: "ZeratulLocalDaemonHost", pathPrefix: "apps/psionic-mobile", maxHits: 20)
        XCTAssertFalse(grepRes.hits.isEmpty)
        XCTAssertGreaterThan(grepRes.scannedFiles, 10)

        let mapOut = ws.repoMap(pathPrefix: "apps/psionic-mobile/ios/Sources", query: "Zeratul")
        XCTAssertTrue(mapOut.contains("ZeratulLocalDaemonHost"))

        let logOut = ws.repoLog(limit: 10)
        XCTAssertTrue(logOut.contains("Recent commits in OpenAgentsInc/openagents"))
    }

    func testCopyOnWriteLifecycleExact() throws {
        let ws = makeIsolatedWorkspace(autoMountBundledDemo: false)
        let packData = try RepoPackWorkspace.encodeOarp1(
            repo: "OpenAgentsInc/cow-test",
            branch: "main",
            commitSha: "1111222233334444555566667777888899990000",
            commitDate: "2026-12-26T00:00:00Z",
            recentCommits: [
                .init(sha: "1111222233", date: "2026-12-26", author: "Tester", subject: "Seed repo", files: ["README.md", "src/app.swift"])
            ],
            files: [
                ("README.md", Data("# CoW Demo\nAlpha\nBeta\n".utf8)),
                ("src/app.swift", Data("struct App {\n    let version = 1\n}\n".utf8))
            ]
        )
        let packUrl = tempRoot.appendingPathComponent("cow.oarp1")
        try packData.write(to: packUrl)
        try ws.mountUncompressedPack(at: packUrl, isDemoPack: false)

        // Missing target text throws 422 cleanly
        XCTAssertThrowsError(try ws.editFile("src/app.swift", oldText: "does_not_exist", newText: "x"))

        // 1. Edit existing file -> Modified
        let editDiff = try ws.editFile("src/app.swift", oldText: "let version = 1", newText: "let version = 33")
        XCTAssertTrue(editDiff.contains("@@"))
        XCTAssertTrue(editDiff.contains("-    let version = 1"))
        XCTAssertTrue(editDiff.contains("+    let version = 33"))
        XCTAssertTrue(ws.readFile("src/app.swift")?.contains("let version = 33") == true)

        // 2. Write new file -> Added
        let writeDiff = try ws.writeFile("docs/new.md", content: "# Added\nHello CoW\n")
        XCTAssertTrue(writeDiff.contains("+Hello CoW"))
        XCTAssertEqual(ws.readFile("docs/new.md"), "# Added\nHello CoW\n")

        // 3. Delete base file -> Whiteout
        let delDiff = try ws.deleteFile("README.md")
        XCTAssertTrue(delDiff.contains("-# CoW Demo"))
        XCTAssertNil(ws.readFile("README.md"))

        let dirtySum = ws.currentSummary()
        XCTAssertEqual(dirtySum.modifiedCount, 1)
        XCTAssertEqual(dirtySum.addedCount, 1)
        XCTAssertEqual(dirtySum.deletedCount, 1)

        // 4. Whole-repo diff reports all 3 changes
        let wholeDiff = ws.computeWorkspaceDiff()
        XCTAssertEqual(wholeDiff.changedFiles, 3)
        XCTAssertTrue(wholeDiff.summary.contains("M src/app.swift"))
        XCTAssertTrue(wholeDiff.summary.contains("A docs/new.md"))
        XCTAssertTrue(wholeDiff.summary.contains("D README.md"))

        // 5. Single-file reset restores README.md only
        _ = ws.reset(rawPath: "README.md")
        XCTAssertNotNil(ws.readFile("README.md"))
        XCTAssertEqual(ws.currentSummary().deletedCount, 0)
        XCTAssertEqual(ws.currentSummary().modifiedCount, 1)

        // 6. Full reset restores clean HEAD
        _ = ws.reset()
        let cleanSum = ws.currentSummary()
        XCTAssertEqual(cleanSum.modifiedCount, 0)
        XCTAssertEqual(cleanSum.addedCount, 0)
        XCTAssertEqual(cleanSum.deletedCount, 0)
        XCTAssertTrue(ws.readFile("src/app.swift")?.contains("let version = 1") == true)
        XCTAssertNil(ws.readFile("docs/new.md"))
    }

    func testPathTraversalRejection() throws {
        XCTAssertNil(RepoPackWorkspace.normalizeRelativePath("../etc/passwd"))
        XCTAssertNil(RepoPackWorkspace.normalizeRelativePath("apps/../../etc/hosts"))
        XCTAssertNil(RepoPackWorkspace.normalizeRelativePath("bad\0path.swift"))
        XCTAssertEqual(RepoPackWorkspace.normalizeRelativePath("./apps/psionic-mobile/"), "apps/psionic-mobile")
        XCTAssertEqual(RepoPackWorkspace.normalizeRelativePath(".", allowRoot: true), "")
    }

    func testPureSwiftGunzipAndPosixUstarExtractionRoundTrip() throws {
        // Construct a valid POSIX ustar archive with GitHub's `<repo>-<sha>/` top-level wrapper
        let sampleFiles: [(name: String, body: String)] = [
            ("openagents-abc123/README.md", "# OpenAgents Tarball Test\nHello from tar.gz!\n"),
            ("openagents-abc123/apps/mobile/App.swift", "final class App { func boot() {} }\n"),
            ("openagents-abc123/node_modules/ignored/index.js", "module.exports = 1;\n"),
            ("openagents-abc123/assets/image.png", "not-a-text-ext")
        ]
        var tar = Data()
        for f in sampleFiles {
            let bodyData = Data(f.body.utf8)
            var hdr = [UInt8](repeating: 0, count: 512)
            let nameBytes = Array(f.name.utf8)
            for (i, b) in nameBytes.prefix(100).enumerated() { hdr[i] = b }
            // mode
            for (i, b) in Array("0000644\0".utf8).enumerated() { hdr[100 + i] = b }
            // size in octal (11 digits + NUL)
            let sizeOctal = String(format: "%011o", bodyData.count)
            for (i, b) in Array(sizeOctal.utf8).enumerated() { hdr[124 + i] = b }
            hdr[156] = UInt8(ascii: "0") // regular file
            for (i, b) in Array("ustar\0".utf8).enumerated() { hdr[257 + i] = b }
            tar.append(contentsOf: hdr)
            tar.append(bodyData)
            let rem = bodyData.count % 512
            if rem != 0 {
                tar.append(Data(repeating: 0, count: 512 - rem))
            }
        }
        // Two 512-byte zero blocks terminate tar
        tar.append(Data(repeating: 0, count: 1024))

        // Compress raw DEFLATE using Apple Compression (COMPRESSION_ZLIB) and wrap in RFC 1952 gzip header + 8-byte trailer
        let deflateData = try compressRawDeflate(tar)
        var gzipped = Data([0x1F, 0x8B, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xFF])
        gzipped.append(deflateData)
        gzipped.append(Data(repeating: 0, count: 8)) // CRC32 + ISIZE trailer

        let inflated = try RepoPackWorkspace.gunzip(gzipped)
        XCTAssertEqual(inflated, tar)

        let extracted = RepoPackWorkspace.extractSourceFilesFromTar(inflated)
        let byPath = Dictionary(uniqueKeysWithValues: extracted.map { ($0.path, String(data: $0.data, encoding: .utf8) ?? "") })
        XCTAssertEqual(byPath.count, 2, "Should include README.md + App.swift and skip node_modules/ + .png")
        XCTAssertEqual(byPath["README.md"], "# OpenAgents Tarball Test\nHello from tar.gz!\n")
        XCTAssertEqual(byPath["apps/mobile/App.swift"], "final class App { func boot() {} }\n")

        // Streaming gzip -> tar extraction must match identically AND handle >100 MB ignored binaries in O(1) RAM
        let streamed = try RepoPackWorkspace.extractSourceFilesFromGzipTar(gzipped)
        let streamedByPath = Dictionary(uniqueKeysWithValues: streamed.map { ($0.path, String(data: $0.data, encoding: .utf8) ?? "") })
        XCTAssertEqual(streamedByPath, byPath)
    }

    func testStreamingGzipTarHandlesLargeMonorepoExceedingLegacy80MbLimit() throws {
        // Build a tar containing a 100 MB ignored .bin entry (compresses tiny!) sandwiched between real source files.
        var tar = Data()
        func appendEntry(name: String, body: Data) {
            var hdr = [UInt8](repeating: 0, count: 512)
            for (i, b) in Array(name.utf8).prefix(100).enumerated() { hdr[i] = b }
            for (i, b) in Array("0000644\0".utf8).enumerated() { hdr[100 + i] = b }
            let sizeOctal = String(format: "%011o", body.count)
            for (i, b) in Array(sizeOctal.utf8).enumerated() { hdr[124 + i] = b }
            hdr[156] = UInt8(ascii: "0")
            for (i, b) in Array("ustar\0".utf8).enumerated() { hdr[257 + i] = b }
            tar.append(contentsOf: hdr)
            tar.append(body)
            let rem = body.count % 512
            if rem != 0 { tar.append(Data(repeating: 0, count: 512 - rem)) }
        }
        appendEntry(name: "openagents-main/README.md", body: Data("# Big Monorepo\n".utf8))
        appendEntry(name: "openagents-main/assets/huge-model.bin", body: Data(repeating: 0x00, count: 100 * 1024 * 1024))
        appendEntry(name: "openagents-main/src/main.swift", body: Data("print(\"ok\")\n".utf8))
        tar.append(Data(repeating: 0, count: 1024))

        let deflate = try compressRawDeflate(tar)
        var gz = Data([0x1F, 0x8B, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xFF])
        gz.append(deflate)
        gz.append(Data(repeating: 0, count: 8))

        let extracted = try RepoPackWorkspace.extractSourceFilesFromGzipTar(gz)
        let byPath = Dictionary(uniqueKeysWithValues: extracted.map { ($0.path, String(data: $0.data, encoding: .utf8) ?? "") })
        XCTAssertEqual(byPath.count, 2)
        XCTAssertEqual(byPath["README.md"], "# Big Monorepo\n")
        XCTAssertEqual(byPath["src/main.swift"], "print(\"ok\")\n")
    }

    func testToolRuntimeRepoToolsAndCodeModeJsEval() async throws {
        let ws = makeIsolatedWorkspace(autoMountBundledDemo: true)
        let runtime = ZeratulMobileToolRuntime(
            workspaceRoot: tempRoot.appendingPathComponent("fallback", isDirectory: true),
            repoWorkspace: ws
        )

        let mapRes = await runtime.execute(
            name: "repo_map",
            arguments: ["path": "apps/psionic-mobile/ios/Sources"],
            pairedHostCount: 0,
            zealotLoaded: false,
            activeS2Label: "test"
        )
        XCTAssertTrue(mapRes.ok)
        XCTAssertTrue(mapRes.content.contains("OpenAgentsInc/openagents"))

        let logRes = await runtime.execute(
            name: "repo_log",
            arguments: ["limit": 5],
            pairedHostCount: 0,
            zealotLoaded: false,
            activeS2Label: "test"
        )
        XCTAssertTrue(logRes.ok)
        XCTAssertTrue(logRes.content.contains("Recent commits"))

        let jsRes = await runtime.execute(
            name: "js_eval",
            arguments: ["code": "JSON.stringify({ repo: repo.info().repo, swiftCount: repo.glob('apps/psionic-mobile/ios/Sources/*.swift').length, commits: repo.commits(5).length })"],
            pairedHostCount: 0,
            zealotLoaded: false,
            activeS2Label: "test"
        )
        XCTAssertTrue(jsRes.ok, "Code-Mode js_eval failed: \(jsRes.content)")
        XCTAssertTrue(jsRes.content.contains("OpenAgentsInc/openagents"))

        let writeRes = await runtime.execute(
            name: "write",
            arguments: ["path": "docs/mobile/test-note.md", "content": "# Mobile Note\n"],
            pairedHostCount: 0,
            zealotLoaded: false,
            activeS2Label: "test"
        )
        XCTAssertTrue(writeRes.ok)

        let diffRes = await runtime.execute(
            name: "repo_diff",
            arguments: [:],
            pairedHostCount: 0,
            zealotLoaded: false,
            activeS2Label: "test"
        )
        XCTAssertTrue(diffRes.ok)
        XCTAssertTrue(diffRes.content.contains("A docs/mobile/test-note.md"))

        let resetRes = await runtime.execute(
            name: "repo_reset",
            arguments: [:],
            pairedHostCount: 0,
            zealotLoaded: false,
            activeS2Label: "test"
        )
        XCTAssertTrue(resetRes.ok)
        XCTAssertEqual(ws.currentSummary().addedCount, 0)
    }

    @MainActor
    func testDeterministicShortcutsVsAgentLoopPrompts() {
        XCTAssertTrue(ZeratulLocalDaemonHost.isExplicitLocalToolPrompt("commits"))
        XCTAssertTrue(ZeratulLocalDaemonHost.isExplicitLocalToolPrompt("diff"))
        XCTAssertTrue(ZeratulLocalDaemonHost.isExplicitLocalToolPrompt("map"))
        XCTAssertTrue(ZeratulLocalDaemonHost.isExplicitLocalToolPrompt("sync OpenAgentsInc/openagents"))
        XCTAssertTrue(ZeratulLocalDaemonHost.isExplicitLocalToolPrompt("reset repo"))
        XCTAssertFalse(ZeratulLocalDaemonHost.isExplicitLocalToolPrompt("Explain how ZeratulLocalDaemonHost works in apps/psionic-mobile"))
    }

    func testMultiBranchCowfsIsolationAndRenameChains() throws {
        let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("fenix-branch-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: tmp, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tmp) }

        let pack = try RepoPackWorkspace.encodeOarp1(
            repo: "OpenAgentsInc/fenix-test",
            branch: "main",
            commitSha: "abcdef0123456789abcdef0123456789abcdef01",
            commitDate: "2026-12-26T20:00:00Z",
            recentCommits: [],
            files: [
                ("src/a.txt", Data("base-a\n".utf8)),
                ("src/b.txt", Data("base-b\n".utf8))
            ]
        )
        let packUrl = tmp.appendingPathComponent("test.oarp1")
        try pack.write(to: packUrl)

        let ws = RepoPackWorkspace(
            workspacesRoot: tmp.appendingPathComponent("ws", isDirectory: true),
            cachesRoot: tmp.appendingPathComponent("caches", isDirectory: true),
            autoMountBundledDemo: false
        )
        _ = try ws.mountUncompressedPack(at: packUrl, isDemoPack: false)
        let mainShaBefore = ws.overlaySha256()

        // Fork K=8 concurrent in-memory branches (`0` disk I/O)
        for k in 0..<8 {
            try ws.forkBranch("br-\(k)")
            XCTAssertEqual(ws.overlaySha256(branchId: "br-\(k)"), mainShaBefore)
        }

        // Mutate branches 0..6 (writes + renames + deletes) while leaving branch 7 & main clean
        for k in 0..<7 {
            _ = try ws.writeFile("src/a.txt", content: "branch-\(k)\n", branchId: "br-\(k)")
            _ = try ws.renameFile(from: "src/b.txt", to: "src/b-\(k).txt", branchId: "br-\(k)")
            XCTAssertEqual(ws.readFile("src/a.txt", branchId: "br-\(k)"), "branch-\(k)\n")
            XCTAssertEqual(ws.readFile("src/b-\(k).txt", branchId: "br-\(k)"), "base-b\n")
            XCTAssertNil(ws.readFile("src/b.txt", branchId: "br-\(k)"))
        }

        // Main & br-7 MUST exhibit zero cross-branch bleed
        XCTAssertEqual(ws.overlaySha256(), mainShaBefore)
        XCTAssertEqual(ws.overlaySha256(branchId: "br-7"), mainShaBefore)
        XCTAssertEqual(ws.readFile("src/a.txt"), "base-a\n")
        XCTAssertEqual(ws.readFile("src/b.txt"), "base-b\n")

        // Commit br-2 -> main takes br-2's exact writes & deletes; discard rest
        let diff = try ws.commitBranch("br-2")
        XCTAssertGreaterThanOrEqual(diff.changedFiles, 2)
        XCTAssertEqual(ws.readFile("src/a.txt"), "branch-2\n")
        XCTAssertEqual(ws.readFile("src/b-2.txt"), "base-b\n")
        XCTAssertNil(ws.readFile("src/b.txt"))
        XCTAssertFalse(ws.hasBranch("br-2"))

        for k in 0..<8 where k != 2 {
            XCTAssertTrue(ws.discardBranch("br-\(k)"))
        }
        XCTAssertEqual(ws.listBranches(), ["main"])
    }

    func testNativeTassadarExecVmReplacesJsEvalAndPasses60ParityVectors() async throws {
        // 1. Verify ZeratulMobileToolRuntime routes `exec_vm` to native C11 Tassadar (not JS)
        let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("fenix-tassadar-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: tmp, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tmp) }

        let ws = RepoPackWorkspace(
            workspacesRoot: tmp.appendingPathComponent("ws", isDirectory: true),
            cachesRoot: tmp.appendingPathComponent("caches", isDirectory: true),
            autoMountBundledDemo: false
        )
        let runtime = ZeratulMobileToolRuntime(repoWorkspace: ws)
        let res = await runtime.execute(
            name: "exec_vm",
            arguments: ["program": "push 12; push 30; add; out; ret"],
            pairedHostCount: 0,
            zealotLoaded: false,
            activeS2Label: "test"
        )
        XCTAssertTrue(res.ok)
        XCTAssertTrue(res.content.contains("<exec_result status=\"ok\""))
        XCTAssertTrue(res.content.contains(">42</exec_result>"))
        XCTAssertTrue(res.content.contains("loss_mask=0"))

        // 2. Verify all 60 cross-platform `/bind` + `exec-vm-v1` + 3 Class-E Wasm parity vectors
        let fixtureUrl = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent() // Tests
            .deletingLastPathComponent() // ios
            .deletingLastPathComponent() // psionic-mobile
            .deletingLastPathComponent() // apps
            .deletingLastPathComponent() // repo root
            .appendingPathComponent("packages/agent/src/fenix/tassadar-parity-vectors-v1.json")
        let jsonData = try Data(contentsOf: fixtureUrl)
        let parity = try FenixTassadarBridge.verifyParityFixture(jsonData: jsonData)
        XCTAssertEqual(parity.failures, [], "Cross-platform Tassadar parity mismatches: \(parity.failures)")
        XCTAssertGreaterThanOrEqual(parity.total, 60)
        XCTAssertEqual(parity.passed, parity.total)
        XCTAssertLessThan(parity.p95Ms, 2.0)
    }

    func testHttpfsTarPatchEncodingAndMultipartTreeParsing() throws {
        // 1. Encode writes + PAX delete=1 tombstones into POSIX ustar+PAX tar
        let tarData = try FenixHttpfsSyncClient.encodeTarPatch(
            writes: ["docs/hello.md": Data("# Hello Fenix\n".utf8)],
            deletes: ["src/obsolete.ts"]
        )
        XCTAssertGreaterThan(tarData.count, 1024)
        let tarAscii = String(decoding: tarData, as: UTF8.self)
        XCTAssertTrue(tarAscii.contains("docs/hello.md"))
        XCTAssertTrue(tarAscii.contains("delete=1"))
        XCTAssertTrue(tarAscii.contains("FENIX.delete=1"))
        XCTAssertTrue(tarAscii.contains("src/obsolete.ts"))

        // 2. Reject path traversal during tar encoding
        XCTAssertThrowsError(try FenixHttpfsSyncClient.encodeTarPatch(
            writes: ["../escape.txt": Data("bad".utf8)],
            deletes: []
        ))

        // 3. Parse Wanix HTTPFS multipart/mixed tree response
        let b = FenixHttpfsSyncClient.defaultBoundary
        let manifestJson = #"{"fileCount":2,"packSha256":"aaaa","overlaySha256":"bbbb"}"#
        let payload = "--\(b)\r\nContent-Type: application/json\r\nX-Fenix-Manifest: true\r\nContent-Length: \(manifestJson.utf8.count)\r\n\r\n\(manifestJson)\r\n" +
            "--\(b)\r\nContent-Type: application/octet-stream\r\nX-Fenix-Path: README.md\r\nX-Fenix-Sha256: 1234\r\nContent-Length: 5\r\n\r\nhello\r\n" +
            "--\(b)\r\nContent-Type: application/octet-stream\r\nX-Fenix-Path: src/a.ts\r\nX-Fenix-Sha256: 5678\r\nContent-Length: 4\r\n\r\ntest\r\n" +
            "--\(b)--\r\n"
        let parsed = try FenixHttpfsSyncClient.parseMultipartTree(Data(payload.utf8), boundary: b)
        XCTAssertEqual(parsed.manifest.fileCount, 2)
        XCTAssertEqual(parsed.manifest.overlaySha256, "bbbb")
        XCTAssertEqual(parsed.files.count, 2)
        XCTAssertEqual(parsed.files[0].path, "README.md")
        XCTAssertEqual(String(data: parsed.files[0].data, encoding: .utf8), "hello")
        XCTAssertEqual(parsed.files[1].path, "src/a.ts")
        XCTAssertEqual(String(data: parsed.files[1].data, encoding: .utf8), "test")
    }

    private func compressRawDeflate(_ input: Data) throws -> Data {
        var stream = compression_stream(
            dst_ptr: UnsafeMutablePointer<UInt8>(bitPattern: 1)!,
            dst_size: 0,
            src_ptr: UnsafePointer<UInt8>(bitPattern: 1)!,
            src_size: 0,
            state: nil
        )
        guard compression_stream_init(&stream, COMPRESSION_STREAM_ENCODE, COMPRESSION_ZLIB) == COMPRESSION_STATUS_OK else {
            throw NSError(domain: "RepoPackWorkspaceTests", code: 1, userInfo: nil)
        }
        defer { compression_stream_destroy(&stream) }

        var out = Data()
        let chunkSize = 16_384
        let dst = UnsafeMutablePointer<UInt8>.allocate(capacity: chunkSize)
        defer { dst.deallocate() }

        input.withUnsafeBytes { rawSrc in
            guard let base = rawSrc.bindMemory(to: UInt8.self).baseAddress else { return }
            stream.src_ptr = base
            stream.src_size = input.count
            while true {
                stream.dst_ptr = dst
                stream.dst_size = chunkSize
                let st = compression_stream_process(&stream, Int32(COMPRESSION_STREAM_FINALIZE.rawValue))
                let produced = chunkSize - stream.dst_size
                if produced > 0 { out.append(dst, count: produced) }
                if st == COMPRESSION_STATUS_END || st == COMPRESSION_STATUS_ERROR { break }
            }
        }
        return out
    }
}
