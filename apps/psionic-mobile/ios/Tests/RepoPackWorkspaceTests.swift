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
