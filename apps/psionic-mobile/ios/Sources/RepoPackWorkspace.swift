import Compression
import CryptoKit
import Foundation

/// Compressed Repository Pack (`OARP1`) + Fenix Copy-on-Write Overlay Workspace
/// + Single-Request GitHub Tarball & Compare Delta Sync for Psionic Code Mobile (#15096).
///
/// Architecture:
///   - Immutable Base Layer: single-frame Zstd-compressed `OARP1` binary pack decompressed via
///     native C11 `pmc_zstd_decompress` into non-backed-up `Caches/PsionicRepoPacks/` and mapped
///     read-only (`mmap` -> ~0 MiB dirty Jetsam RSS).
///   - Mutable CoW Overlay: `Documents/Workspaces/<repoKey>/overlay/` + `whiteouts.json`
///     (Fenix CoW overlay semantics: writes/edits/deletes touch only the tiny overlay, enabling
///     instant whole-repo unified diffs and `< 1 ms` reset back to clean Base HEAD).
///   - Minimal-HTTP GitHub Sync: 1 GET to `codeload.github.com/<owner>/<repo>/tar.gz/<ref>`
///     (in-process RFC 1952 gunzip + POSIX ustar/PAX parser) OR 1 GET to
///     `/repos/<owner>/<repo>/compare/<baseSha>...<ref>` for incremental delta refresh.
final class RepoPackWorkspace: @unchecked Sendable {
    struct CommitRecord: Codable, Equatable {
        let sha: String
        let date: String
        let author: String
        let subject: String
        let files: [String]
    }

    struct FileEntry: Codable, Equatable {
        let p: String
        let o: Int
        let n: Int
        let l: Int
        let s: [String]
    }

    struct PackHeader: Codable {
        let v: Int
        let repo: String
        let branch: String
        let commitSha: String
        let shortSha: String
        let commitDate: String
        let recentCommits: [CommitRecord]
        let files: [FileEntry]
    }

    struct RepoSummary: Equatable {
        let repo: String
        let branch: String
        let commitSha: String
        let shortSha: String
        let commitDate: String
        let fileCount: Int
        let totalLines: Int
        let modifiedCount: Int
        let addedCount: Int
        let deletedCount: Int
        let isDemoPack: Bool
    }

    struct DirListingItem: Equatable {
        let name: String
        let isDir: Bool
        let size: Int
        let statusTag: String?
    }

    struct GrepResult {
        let hits: [String]
        let scannedFiles: Int
        let totalMatches: Int
        let truncated: Bool
    }

    struct SyncReport: Sendable {
        let repo: String
        let branch: String
        let shortSha: String
        let fileCount: Int
        let commitCount: Int
        let httpRequests: Int
        let mode: String
        let changedPaths: [String]
        let removedPaths: [String]

        init(
            repo: String,
            branch: String,
            shortSha: String,
            fileCount: Int,
            commitCount: Int,
            httpRequests: Int,
            mode: String,
            changedPaths: [String] = [],
            removedPaths: [String] = []
        ) {
            self.repo = repo
            self.branch = branch
            self.shortSha = shortSha
            self.fileCount = fileCount
            self.commitCount = commitCount
            self.httpRequests = httpRequests
            self.mode = mode
            self.changedPaths = changedPaths
            self.removedPaths = removedPaths
        }
    }

    private struct ActiveRepoPointer: Codable {
        let packFileName: String
        let repoKey: String
        let isDemoPack: Bool
    }

    static let magicBytes: [UInt8] = [0x4F, 0x41, 0x52, 0x50, 0x31, 0x00, 0x00, 0x00] // "OARP1\0\0\0"
    #if os(macOS)
    static let maxUnpackedPackBytes: Int = 128 * 1024 * 1024
    static let maxTarFileBytes: Int = 512 * 1024
    static let maxTarTotalBytes: Int = 96 * 1024 * 1024
    #else
    static let maxUnpackedPackBytes: Int = 64 * 1024 * 1024
    static let maxTarFileBytes: Int = 256 * 1024
    static let maxTarTotalBytes: Int = 40 * 1024 * 1024
    #endif
    static let maxGzipStreamBytes: Int = 2 * 1024 * 1024 * 1024 // 2 GiB streaming ceiling (O(1) memory for ignored files)

    private let lock = NSLock()
    let workspacesRoot: URL
    let cachesRoot: URL

    private var mappedPackData: Data?
    private var payloadStartOffset: Int = 0
    private var header: PackHeader?
    private var baseIndexByPath: [String: FileEntry] = [:]
    private var currentRepoKey: String = "default"
    private var isDemoPackMounted: Bool = false
    private var whiteouts: Set<String> = []
    private var mainWrites: [String: Data] = [:]
    private var mainRenames: [String: String] = [:]
    private var mainRenameDepths: [String: Int32] = [:]
    private var inMemoryBranches: [String: BranchOverlayState] = [:]
    private(set) var diskWritesCount: Int = 0
    /// When `true`, `main` overlay mutations and `commitBranch` stay 100% in memory (`0` disk writes)
    /// until `flushMainOverlayToDisk()` or `materializeActiveWorkspace()` is explicitly invoked.
    var lazyInMemoryOverlayOnly: Bool = false

    struct BranchOverlayState {
        var writes: [String: Data] = [:]
        var deletes: Set<String> = []
        /// Maps destination relative path -> source relative path prior to rename.
        var renames: [String: String] = [:]
        /// Cumulative rename hop depth per destination path (`maxHops = 1000`).
        var renameDepths: [String: Int32] = [:]
    }

    struct BranchDiffEntry: Equatable {
        let path: String
        let tag: String // "A", "M", "D", "R"
        let renamedFrom: String?
    }

    struct BranchDiffReport {
        let branchId: String
        let changedFiles: Int
        let entries: [BranchDiffEntry]
        let summary: String
        let patch: String
    }

    init(
        workspacesRoot: URL? = nil,
        cachesRoot: URL? = nil,
        autoMountBundledDemo: Bool = true
    ) {
        let fm = FileManager.default
        let docs = fm.urls(for: .documentDirectory, in: .userDomainMask).first
            ?? URL(fileURLWithPath: NSTemporaryDirectory(), isDirectory: true)
        let caches = fm.urls(for: .cachesDirectory, in: .userDomainMask).first
            ?? URL(fileURLWithPath: NSTemporaryDirectory(), isDirectory: true)

        let wsRoot = (workspacesRoot ?? docs.appendingPathComponent("Workspaces", isDirectory: true)).standardizedFileURL
        var pkRoot = (cachesRoot ?? caches.appendingPathComponent("PsionicRepoPacks", isDirectory: true)).standardizedFileURL
        try? fm.createDirectory(at: wsRoot, withIntermediateDirectories: true)
        try? fm.createDirectory(at: pkRoot, withIntermediateDirectories: true)
        var resVals = URLResourceValues()
        resVals.isExcludedFromBackup = true
        try? pkRoot.setResourceValues(resVals)

        self.workspacesRoot = wsRoot
        self.cachesRoot = pkRoot

        if autoMountBundledDemo {
            if !restoreLastActivePackIfPresent() {
                _ = mountBundledDemoPack()
            }
        }
    }

    var activeOverlayRoot: URL {
        workspacesRoot
            .appendingPathComponent(currentRepoKey, isDirectory: true)
            .appendingPathComponent("overlay", isDirectory: true)
    }

    private var whiteoutsFileURL: URL {
        workspacesRoot
            .appendingPathComponent(currentRepoKey, isDirectory: true)
            .appendingPathComponent("whiteouts.json")
    }

    private var whDirectoryURL: URL {
        workspacesRoot
            .appendingPathComponent(currentRepoKey, isDirectory: true)
            .appendingPathComponent(".wh", isDirectory: true)
    }

    private var activePointerURL: URL {
        workspacesRoot.appendingPathComponent("active-repo.json")
    }

    // MARK: - Pack Mounting & Zstd Decompression (`pmc_zstd_decompress`)

    static func bundledDemoPackURL() -> URL? {
        if let u = Bundle.main.url(forResource: "openagents-demo", withExtension: "oarp1.zst", subdirectory: "DemoRepo") {
            return u
        }
        if let u = Bundle.main.url(forResource: "openagents-demo.oarp1", withExtension: "zst", subdirectory: "DemoRepo") {
            return u
        }
        if let u = Bundle.main.url(forResource: "openagents-demo.oarp1", withExtension: "zst") {
            return u
        }
        if let res = Bundle.main.resourceURL {
            for candidate in [
                res.appendingPathComponent("DemoRepo/openagents-demo.oarp1.zst"),
                res.appendingPathComponent("openagents-demo.oarp1.zst")
            ] {
                if FileManager.default.fileExists(atPath: candidate.path) {
                    return candidate
                }
            }
        }
        return nil
    }

    @discardableResult
    func restoreOrMountBundledDemoPack() -> Bool {
        if restoreLastActivePackIfPresent() {
            return true
        }
        return mountBundledDemoPack()
    }

    @discardableResult
    func mountBundledDemoPack(from explicitUrl: URL? = nil) -> Bool {
        guard let zstUrl = explicitUrl ?? Self.bundledDemoPackURL() else { return false }
        return (try? mountCompressedPack(at: zstUrl, isDemoPack: true)) != nil
    }

    @discardableResult
    func mountCompressedPack(at zstUrl: URL, isDemoPack: Bool) throws -> RepoSummary {
        let compressed = try Data(contentsOf: zstUrl, options: [.mappedIfSafe])
        let digest = SHA256.hash(data: compressed).prefix(8).map { String(format: "%02x", $0) }.joined()
        let cachedRawName = "pack-\(digest).oarp1"
        let cachedRawUrl = cachesRoot.appendingPathComponent(cachedRawName)

        if !FileManager.default.fileExists(atPath: cachedRawUrl.path) {
            let unpacked = try Self.decompressZstdSingleFrame(compressed, maxOutputBytes: Self.maxUnpackedPackBytes)
            try unpacked.write(to: cachedRawUrl, options: .atomic)
            var excluded = cachedRawUrl
            var rv = URLResourceValues()
            rv.isExcludedFromBackup = true
            try? excluded.setResourceValues(rv)
        }
        return try mountUncompressedPack(at: cachedRawUrl, isDemoPack: isDemoPack)
    }

    @discardableResult
    func mountUncompressedPack(at packUrl: URL, isDemoPack: Bool) throws -> RepoSummary {
        let mapped = try Data(contentsOf: packUrl, options: [.mappedIfSafe])
        let (parsedHeader, payloadOffset) = try Self.parseOarp1Header(from: mapped)

        var idx: [String: FileEntry] = [:]
        idx.reserveCapacity(parsedHeader.files.count)
        for f in parsedHeader.files {
            idx[f.p] = f
        }

        let repoKey = Self.sanitizeRepoKey(parsedHeader.repo)

        lock.lock()
        self.mappedPackData = mapped
        self.payloadStartOffset = payloadOffset
        self.header = parsedHeader
        self.baseIndexByPath = idx
        self.currentRepoKey = repoKey
        self.isDemoPackMounted = isDemoPack
        lock.unlock()

        if !lazyInMemoryOverlayOnly {
            try? FileManager.default.createDirectory(at: activeOverlayRoot, withIntermediateDirectories: true)
        }
        loadWhiteoutsLockedSafe()
        if !lazyInMemoryOverlayOnly {
            persistActivePointer(packFileName: packUrl.lastPathComponent, repoKey: repoKey, isDemoPack: isDemoPack)
        }

        return currentSummary()
    }

    private func restoreLastActivePackIfPresent() -> Bool {
        guard let data = try? Data(contentsOf: activePointerURL),
              let ptr = try? JSONDecoder().decode(ActiveRepoPointer.self, from: data)
        else { return false }
        let packUrl = cachesRoot.appendingPathComponent(ptr.packFileName)
        guard FileManager.default.fileExists(atPath: packUrl.path) else { return false }
        // If this was the demo pack, verify bundled demo pack hasn't been updated to a newer commit
        if ptr.isDemoPack, let bundled = Self.bundledDemoPackURL(),
           let comp = try? Data(contentsOf: bundled, options: [.mappedIfSafe])
        {
            let digest = SHA256.hash(data: comp).prefix(8).map { String(format: "%02x", $0) }.joined()
            if ptr.packFileName != "pack-\(digest).oarp1" {
                return false
            }
        }
        return (try? mountUncompressedPack(at: packUrl, isDemoPack: ptr.isDemoPack)) != nil
    }

    private func persistActivePointer(packFileName: String, repoKey: String, isDemoPack: Bool) {
        let ptr = ActiveRepoPointer(packFileName: packFileName, repoKey: repoKey, isDemoPack: isDemoPack)
        if let data = try? JSONEncoder().encode(ptr) {
            try? data.write(to: activePointerURL, options: .atomic)
        }
    }

    static func decompressZstdSingleFrame(_ compressed: Data, maxOutputBytes: Int) throws -> Data {
        var outPtr: UnsafeMutablePointer<UInt8>?
        var outLen: Int = 0
        let status: pmc_zstd_status = compressed.withUnsafeBytes { rawBuf in
            guard let base = rawBuf.bindMemory(to: UInt8.self).baseAddress else {
                return PMC_ZSTD_ERR_ARGS
            }
            return pmc_zstd_decompress(base, compressed.count, maxOutputBytes, &outPtr, &outLen)
        }
        guard status == PMC_ZSTD_OK, let ptr = outPtr else {
            throw NSError(
                domain: "RepoPackWorkspace",
                code: Int(status.rawValue),
                userInfo: [NSLocalizedDescriptionKey: "Zstd decompression failed (status \(status.rawValue))"]
            )
        }
        defer { pmc_zstd_free(ptr) }
        return Data(bytes: ptr, count: outLen)
    }

    static func parseOarp1Header(from data: Data) throws -> (PackHeader, Int) {
        guard data.count >= 12 else {
            throw NSError(domain: "RepoPackWorkspace", code: 1, userInfo: [NSLocalizedDescriptionKey: "OARP1 pack truncated"])
        }
        let magic = [UInt8](data.subdata(in: 0..<8))
        guard magic == magicBytes else {
            throw NSError(domain: "RepoPackWorkspace", code: 2, userInfo: [NSLocalizedDescriptionKey: "Invalid OARP1 magic"])
        }
        let headerLen = Int(data[8])
            | (Int(data[9]) << 8)
            | (Int(data[10]) << 16)
            | (Int(data[11]) << 24)
        guard headerLen > 0, 12 + headerLen <= data.count else {
            throw NSError(domain: "RepoPackWorkspace", code: 3, userInfo: [NSLocalizedDescriptionKey: "Invalid OARP1 header length"])
        }
        let headerData = data.subdata(in: 12..<(12 + headerLen))
        let parsed = try JSONDecoder().decode(PackHeader.self, from: headerData)
        return (parsed, 12 + headerLen)
    }

    static func encodeOarp1(
        repo: String,
        branch: String,
        commitSha: String,
        commitDate: String,
        recentCommits: [CommitRecord],
        files: [(path: String, data: Data)]
    ) throws -> Data {
        let sorted = files.sorted { a, b in
            let ea = (a.path as NSString).pathExtension.lowercased()
            let eb = (b.path as NSString).pathExtension.lowercased()
            if ea != eb { return ea < eb }
            return a.path < b.path
        }

        var entries: [FileEntry] = []
        entries.reserveCapacity(sorted.count)
        var payload = Data()
        var offset = 0

        for item in sorted {
            let text = String(data: item.data, encoding: .utf8) ?? ""
            let lineCount = text.isEmpty ? 0 : text.components(separatedBy: "\n").count
            let syms = extractSymbols(path: item.path, text: text)
            entries.append(FileEntry(p: item.path, o: offset, n: item.data.count, l: lineCount, s: syms))
            payload.append(item.data)
            offset += item.data.count
        }

        let shortSha = String(commitSha.prefix(10))
        let hdr = PackHeader(
            v: 1,
            repo: repo,
            branch: branch,
            commitSha: commitSha,
            shortSha: shortSha,
            commitDate: commitDate,
            recentCommits: recentCommits,
            files: entries
        )
        let hdrData = try JSONEncoder().encode(hdr)
        var out = Data(capacity: 12 + hdrData.count + payload.count)
        out.append(contentsOf: magicBytes)
        var leLen = UInt32(hdrData.count).littleEndian
        withUnsafeBytes(of: &leLen) { out.append(contentsOf: $0) }
        out.append(hdrData)
        out.append(payload)
        return out
    }

    // MARK: - Path Normalization & Confinement

    static func sanitizeRepoKey(_ repo: String) -> String {
        let cleaned = repo.lowercased().map { ch -> Character in
            (ch.isASCII && (ch.isLetter || ch.isNumber || ch == "-" || ch == "_")) ? ch : "_"
        }
        let str = String(cleaned).trimmingCharacters(in: CharacterSet(charactersIn: "_"))
        return str.isEmpty ? "default" : str
    }

    static func normalizeRelativePath(_ raw: String, allowRoot: Bool = false) -> String? {
        if raw.utf8.contains(where: { $0 < 0x20 || $0 == 0x7F || $0 == 0x5C }) {
            return nil
        }
        var s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if s.utf8.count > 512 { return nil }
        while s.hasPrefix("/") { s.removeFirst() }
        while s.hasPrefix("./") { s = String(s.dropFirst(2)) }
        while s.hasSuffix("/") { s.removeLast() }
        if s.isEmpty || s == "." {
            return allowRoot ? "" : nil
        }
        let parts = s.split(separator: "/", omittingEmptySubsequences: true)
        var out: [String] = []
        for part in parts {
            if part == "." { continue }
            if part == ".." { return nil }
            out.append(String(part))
        }
        if out.isEmpty { return allowRoot ? "" : nil }
        return out.joined(separator: "/")
    }

    private func resolveOverlayURL(forNormalizedPath rel: String) -> URL? {
        let base = activeOverlayRoot.standardizedFileURL
        let candidate = base.appendingPathComponent(rel).standardizedFileURL
        let prefix = base.path.hasSuffix("/") ? base.path : (base.path + "/")
        if candidate.path.hasPrefix(prefix) {
            return candidate
        }
        return nil
    }

    // MARK: - Whiteouts & In-Memory Overlay Hydration

    private static func encodeCanonicalWhiteoutsJson(deletes: Set<String>, renames: [String: String]) -> (deletes: String, renames: String) {
        let enc = JSONEncoder()
        enc.outputFormatting = [.withoutEscapingSlashes]
        let sortedDeletes = deletes.sorted()
        let delData = (try? enc.encode(sortedDeletes)) ?? Data("[]".utf8)
        let delJson = String(data: delData, encoding: .utf8) ?? "[]"

        var pairs: [String] = []
        for dst in renames.keys.sorted() {
            guard let src = renames[dst],
                  let kData = try? enc.encode(dst),
                  let vData = try? enc.encode(src),
                  let kStr = String(data: kData, encoding: .utf8),
                  let vStr = String(data: vData, encoding: .utf8)
            else { continue }
            pairs.append("\(kStr):\(vStr)")
        }
        let renJson = "{\(pairs.joined(separator: ","))}"
        return (delJson, renJson)
    }

    private static func parseWhiteoutsDeletesPayload(_ raw: String) throws -> Set<String> {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { return [] }
        var out: Set<String> = []
        if trimmed.hasPrefix("[") {
            guard let data = trimmed.data(using: .utf8),
                  let arr = try? JSONDecoder().decode([String].self, from: data)
            else {
                throw NSError(domain: "RepoPackWorkspace", code: 400, userInfo: [NSLocalizedDescriptionKey: "Invalid .wh/deletes JSON payload"])
            }
            for item in arr {
                guard let safe = Self.normalizeRelativePath(item), safe == item else {
                    throw NSError(domain: "RepoPackWorkspace", code: 403, userInfo: [NSLocalizedDescriptionKey: "Unsafe path in .wh/deletes: \(item)"])
                }
                out.insert(safe)
            }
            return out
        }
        for line in raw.split(separator: "\n") {
            let entry = line.trimmingCharacters(in: .whitespacesAndNewlines)
            if entry.isEmpty { continue }
            guard let safe = Self.normalizeRelativePath(entry) else {
                throw NSError(domain: "RepoPackWorkspace", code: 403, userInfo: [NSLocalizedDescriptionKey: "Unsafe path in .wh/deletes: \(entry)"])
            }
            out.insert(safe)
        }
        return out
    }

    private static func parseWhiteoutsRenamesPayload(_ raw: String) throws -> [String: String] {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { return [:] }
        var out: [String: String] = [:]
        if trimmed.hasPrefix("{") {
            guard let data = trimmed.data(using: .utf8),
                  let dict = try? JSONDecoder().decode([String: String].self, from: data)
            else {
                throw NSError(domain: "RepoPackWorkspace", code: 400, userInfo: [NSLocalizedDescriptionKey: "Invalid .wh/renames JSON payload"])
            }
            for (dst, src) in dict {
                guard let safeDst = Self.normalizeRelativePath(dst), safeDst == dst,
                      let safeSrc = Self.normalizeRelativePath(src), safeSrc == src,
                      safeDst != safeSrc
                else {
                    throw NSError(domain: "RepoPackWorkspace", code: 403, userInfo: [NSLocalizedDescriptionKey: "Unsafe rename pair in .wh/renames: \(dst) -> \(src)"])
                }
                out[safeDst] = safeSrc
            }
            return out
        }
        for line in raw.split(separator: "\n") {
            let entry = line.trimmingCharacters(in: .whitespacesAndNewlines)
            if entry.isEmpty { continue }
            let cols = entry.split(separator: "\t", maxSplits: 1, omittingEmptySubsequences: false)
            guard cols.count == 2,
                  let dst = Self.normalizeRelativePath(String(cols[0])),
                  let src = Self.normalizeRelativePath(String(cols[1])),
                  dst != src
            else {
                throw NSError(domain: "RepoPackWorkspace", code: 400, userInfo: [NSLocalizedDescriptionKey: "Malformed .wh/renames entry: \(entry)"])
            }
            out[dst] = src
        }
        return out
    }

    private func loadWhiteoutsLockedSafe() {
        let url = whiteoutsFileURL
        var loadedDeletes: Set<String> = []
        if let data = try? Data(contentsOf: url),
           let arr = try? JSONDecoder().decode([String].self, from: data)
        {
            for item in arr {
                if let clean = Self.normalizeRelativePath(item) {
                    loadedDeletes.insert(clean)
                }
            }
        }
        let whDeletesUrl = whDirectoryURL.appendingPathComponent("deletes")
        if let text = try? String(contentsOf: whDeletesUrl, encoding: .utf8),
           let parsed = try? Self.parseWhiteoutsDeletesPayload(text)
        {
            loadedDeletes.formUnion(parsed)
        }
        var loadedRenames: [String: String] = [:]
        var loadedDepths: [String: Int32] = [:]
        let whRenamesUrl = whDirectoryURL.appendingPathComponent("renames")
        if let text = try? String(contentsOf: whRenamesUrl, encoding: .utf8),
           let parsed = try? Self.parseWhiteoutsRenamesPayload(text)
        {
            loadedRenames = parsed
            for dst in parsed.keys { loadedDepths[dst] = 1 }
        }
        let diskMap = overlayFilesMap()
        var loadedWrites: [String: Data] = [:]
        loadedWrites.reserveCapacity(diskMap.count)
        for (p, fileUrl) in diskMap {
            if let d = try? Data(contentsOf: fileUrl) {
                loadedWrites[p] = d
            }
        }

        lock.lock()
        whiteouts = loadedDeletes
        mainWrites = loadedWrites
        mainRenames = loadedRenames
        mainRenameDepths = loadedDepths
        inMemoryBranches.removeAll()
        lock.unlock()
    }

    private func saveWhiteoutsLocked() {
        guard !lazyInMemoryOverlayOnly else { return }
        let sortedDeletes = whiteouts.sorted()
        let encoded = Self.encodeCanonicalWhiteoutsJson(deletes: whiteouts, renames: mainRenames)
        let url = whiteoutsFileURL
        let whDir = whDirectoryURL
        try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? FileManager.default.createDirectory(at: whDir, withIntermediateDirectories: true)
        if let data = try? JSONEncoder().encode(sortedDeletes) {
            try? data.write(to: url, options: .atomic)
            diskWritesCount += 1
        }
        try? encoded.deletes.write(to: whDir.appendingPathComponent("deletes"), atomically: true, encoding: .utf8)
        try? encoded.renames.write(to: whDir.appendingPathComponent("renames"), atomically: true, encoding: .utf8)
    }

    /// Flushes any lazy in-memory `main` overlay state to `activeOverlayRoot` + `.wh/{deletes,renames}`.
    func flushMainOverlayToDisk() throws {
        lock.lock()
        let writesSnap = mainWrites
        let wasLazy = lazyInMemoryOverlayOnly
        lazyInMemoryOverlayOnly = false
        saveWhiteoutsLocked()
        lazyInMemoryOverlayOnly = wasLazy
        lock.unlock()

        let fm = FileManager.default
        try? fm.removeItem(at: activeOverlayRoot)
        try fm.createDirectory(at: activeOverlayRoot, withIntermediateDirectories: true)
        for (rel, data) in writesSnap {
            if let ovUrl = resolveOverlayURL(forNormalizedPath: rel) {
                try fm.createDirectory(at: ovUrl.deletingLastPathComponent(), withIntermediateDirectories: true)
                try data.write(to: ovUrl, options: .atomic)
                lock.lock()
                diskWritesCount += 1
                lock.unlock()
            }
        }
    }

    private func overlayFilesMap() -> [String: URL] {
        let root = activeOverlayRoot.standardizedFileURL
        let fm = FileManager.default
        guard let en = fm.enumerator(
            at: root,
            includingPropertiesForKeys: [.isRegularFileKey],
            options: [.skipsHiddenFiles]
        ) else { return [:] }
        let prefix = root.path.hasSuffix("/") ? root.path : (root.path + "/")
        var map: [String: URL] = [:]
        for case let url as URL in en {
            if (try? url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true {
                let p = url.standardizedFileURL.path
                if p.hasPrefix(prefix) {
                    map[String(p.dropFirst(prefix.count))] = url
                }
            }
        }
        return map
    }

    // MARK: - Summary & Inspection

    var hasMountedPack: Bool {
        lock.lock()
        defer { lock.unlock() }
        return header != nil
    }

    func currentSummary() -> RepoSummary {
        lock.lock()
        let hdr = header
        let baseIdx = baseIndexByPath
        let wh = whiteouts
        let ovKeys = Array(mainWrites.keys)
        let demo = isDemoPackMounted
        lock.unlock()

        var mod = 0
        var add = 0
        for p in ovKeys {
            if baseIdx[p] != nil { mod += 1 } else { add += 1 }
        }
        let ovSet = Set(ovKeys)
        var del = 0
        for p in wh where baseIdx[p] != nil && !ovSet.contains(p) {
            del += 1
        }
        let totalBaseLines = hdr?.files.reduce(0) { $0 + $1.l } ?? 0
        let activeCount = max(0, baseIdx.count - del + add)
        return RepoSummary(
            repo: hdr?.repo ?? "local/default",
            branch: hdr?.branch ?? "main",
            commitSha: hdr?.commitSha ?? "",
            shortSha: hdr?.shortSha ?? "local",
            commitDate: hdr?.commitDate ?? "",
            fileCount: activeCount,
            totalLines: totalBaseLines,
            modifiedCount: mod,
            addedCount: add,
            deletedCount: del,
            isDemoPack: demo
        )
    }

    func allActiveFilePaths() -> [String] {
        lock.lock()
        let baseKeys = Array(baseIndexByPath.keys)
        let wh = whiteouts
        let ovKeys = Array(mainWrites.keys)
        lock.unlock()

        var all = Set<String>()
        all.reserveCapacity(baseKeys.count + ovKeys.count)
        for p in baseKeys where !wh.contains(p) {
            all.insert(p)
        }
        for p in ovKeys {
            all.insert(p)
        }
        return all.sorted()
    }

    // MARK: - CoW File Operations

    private func readBaseData(forNormalizedPath rel: String) -> Data? {
        lock.lock()
        guard let mapped = mappedPackData,
              let entry = baseIndexByPath[rel]
        else {
            lock.unlock()
            return nil
        }
        let start = payloadStartOffset + entry.o
        let end = start + entry.n
        lock.unlock()
        guard start >= 0, end <= mapped.count, start <= end else { return nil }
        return mapped.subdata(in: start..<end)
    }

    func readFile(_ rawPath: String) -> String? {
        guard let data = readBytes(rawPath, branchId: nil) else { return nil }
        return String(data: data, encoding: .utf8)
    }

    func listDirectory(_ rawPath: String) -> [DirListingItem]? {
        guard let rel = Self.normalizeRelativePath(rawPath, allowRoot: true) else { return nil }

        lock.lock()
        let baseIdx = baseIndexByPath
        let wh = whiteouts
        let ov = mainWrites
        lock.unlock()

        let prefix = rel.isEmpty ? "" : (rel + "/")

        var dirs: [String: Int] = [:]
        var files: [String: (size: Int, tag: String?)] = [:]

        func consider(path p: String, size: Int, tag: String?) {
            if !prefix.isEmpty {
                guard p.hasPrefix(prefix) else { return }
            }
            let tail = prefix.isEmpty ? p : String(p.dropFirst(prefix.count))
            if tail.isEmpty { return }
            if let slash = tail.firstIndex(of: "/") {
                let dName = String(tail[..<slash])
                dirs[dName, default: 0] += 1
            } else {
                files[tail] = (size: size, tag: tag)
            }
        }

        for (p, entry) in baseIdx where !wh.contains(p) && ov[p] == nil {
            consider(path: p, size: entry.n, tag: nil)
        }
        for (p, data) in ov {
            let tag = baseIdx[p] != nil ? "M" : "A"
            consider(path: p, size: data.count, tag: tag)
        }

        if !rel.isEmpty && dirs.isEmpty && files.isEmpty {
            return nil
        }

        var items: [DirListingItem] = []
        for (d, count) in dirs.sorted(by: { $0.key.lowercased() < $1.key.lowercased() }) {
            items.append(DirListingItem(name: d, isDir: true, size: count, statusTag: nil))
        }
        for (f, info) in files.sorted(by: { $0.key.lowercased() < $1.key.lowercased() }) {
            items.append(DirListingItem(name: f, isDir: false, size: info.size, statusTag: info.tag))
        }
        return items
    }

    func writeFile(_ rawPath: String, content: String) throws -> String {
        guard let rel = Self.normalizeRelativePath(rawPath),
              let ovUrl = resolveOverlayURL(forNormalizedPath: rel)
        else {
            throw NSError(domain: "RepoPackWorkspace", code: 403, userInfo: [NSLocalizedDescriptionKey: "Path escapes workspace sandbox: \(rawPath)"])
        }
        let previous = readFile(rel) ?? ""
        let contentData = Data(content.utf8)

        lock.lock()
        let lazyOnly = lazyInMemoryOverlayOnly
        lock.unlock()

        if !lazyOnly {
            try FileManager.default.createDirectory(at: ovUrl.deletingLastPathComponent(), withIntermediateDirectories: true)
            try contentData.write(to: ovUrl, options: .atomic)
        }

        lock.lock()
        if !lazyOnly { diskWritesCount += 1 }
        mainWrites[rel] = contentData
        if whiteouts.remove(rel) != nil {
            saveWhiteoutsLocked()
        }
        lock.unlock()

        return Self.buildUnifiedDiff(path: rel, before: previous, after: content)
    }

    func editFile(_ rawPath: String, oldText: String, newText: String) throws -> String {
        guard !oldText.isEmpty else {
            throw NSError(domain: "RepoPackWorkspace", code: 400, userInfo: [NSLocalizedDescriptionKey: "old_text must not be empty"])
        }
        guard let rel = Self.normalizeRelativePath(rawPath),
              let previous = readFile(rel)
        else {
            throw NSError(domain: "RepoPackWorkspace", code: 404, userInfo: [NSLocalizedDescriptionKey: "File not found: \(rawPath)"])
        }
        guard let range = previous.range(of: oldText) else {
            throw NSError(domain: "RepoPackWorkspace", code: 422, userInfo: [NSLocalizedDescriptionKey: "Exact old_text not found in \(rel)"])
        }
        let updated = previous.replacingCharacters(in: range, with: newText)
        return try writeFile(rel, content: updated)
    }

    func deleteFile(_ rawPath: String) throws -> String {
        guard let rel = Self.normalizeRelativePath(rawPath) else {
            throw NSError(domain: "RepoPackWorkspace", code: 403, userInfo: [NSLocalizedDescriptionKey: "Path escapes workspace sandbox: \(rawPath)"])
        }
        guard let previous = readFile(rel) else {
            throw NSError(domain: "RepoPackWorkspace", code: 404, userInfo: [NSLocalizedDescriptionKey: "File not found: \(rel)"])
        }
        lock.lock()
        let lazyOnly = lazyInMemoryOverlayOnly
        lock.unlock()

        if !lazyOnly,
           let ovUrl = resolveOverlayURL(forNormalizedPath: rel),
           FileManager.default.fileExists(atPath: ovUrl.path)
        {
            try? FileManager.default.removeItem(at: ovUrl)
        }
        lock.lock()
        mainWrites.removeValue(forKey: rel)
        let hadRename = mainRenames.removeValue(forKey: rel) != nil
        mainRenameDepths.removeValue(forKey: rel)
        if baseIndexByPath[rel] != nil {
            whiteouts.insert(rel)
            saveWhiteoutsLocked()
        } else if hadRename {
            saveWhiteoutsLocked()
        }
        lock.unlock()
        return Self.buildUnifiedDiff(path: rel, before: previous, after: "")
    }

    func reset(rawPath: String? = nil) -> String {
        let fm = FileManager.default
        lock.lock()
        let lazyOnly = lazyInMemoryOverlayOnly
        lock.unlock()
        if let raw = rawPath?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty {
            guard let rel = Self.normalizeRelativePath(raw) else {
                return "Invalid path: \(raw)"
            }
            if !lazyOnly, let ovUrl = resolveOverlayURL(forNormalizedPath: rel), fm.fileExists(atPath: ovUrl.path) {
                try? fm.removeItem(at: ovUrl)
            }
            lock.lock()
            mainWrites.removeValue(forKey: rel)
            mainRenames.removeValue(forKey: rel)
            mainRenameDepths.removeValue(forKey: rel)
            whiteouts.remove(rel)
            saveWhiteoutsLocked()
            lock.unlock()
            return "Reset `\(rel)` to clean base HEAD."
        }
        if !lazyOnly {
            try? fm.removeItem(at: activeOverlayRoot)
            try? fm.createDirectory(at: activeOverlayRoot, withIntermediateDirectories: true)
        }
        lock.lock()
        mainWrites.removeAll()
        mainRenames.removeAll()
        mainRenameDepths.removeAll()
        whiteouts.removeAll()
        inMemoryBranches.removeAll()
        saveWhiteoutsLocked()
        lock.unlock()
        let s = currentSummary()
        return "Reset entire CoW overlay for `\(s.repo)@\(s.shortSha)` to clean base HEAD."
    }

    func computeWorkspaceDiff(filterPath: String? = nil) -> (summary: String, patch: String, changedFiles: Int) {
        lock.lock()
        let baseIdx = baseIndexByPath
        let wh = whiteouts
        let ov = mainWrites
        lock.unlock()

        let filterRel = filterPath.flatMap { Self.normalizeRelativePath($0, allowRoot: true) } ?? ""

        var touched = Set<String>()
        for p in ov.keys { touched.insert(p) }
        for p in wh where baseIdx[p] != nil { touched.insert(p) }

        let sortedPaths = touched.filter { p in
            filterRel.isEmpty || p == filterRel || p.hasPrefix(filterRel + "/")
        }.sorted()

        if sortedPaths.isEmpty {
            let s = currentSummary()
            return ("Clean working tree on `\(s.repo)@\(s.shortSha)` (0 modified files).", "", 0)
        }

        var summaryLines: [String] = []
        var patchBlocks: [String] = []

        for p in sortedPaths {
            let baseText = readBaseData(forNormalizedPath: p).flatMap { String(data: $0, encoding: .utf8) }
            if let afterData = ov[p], let afterText = String(data: afterData, encoding: .utf8) {
                let tag = baseText == nil ? "A" : "M"
                summaryLines.append("\(tag) \(p)")
                patchBlocks.append(Self.buildUnifiedDiff(path: p, before: baseText ?? "", after: afterText, maxLines: 120))
            } else if let baseText {
                summaryLines.append("D \(p)")
                patchBlocks.append(Self.buildUnifiedDiff(path: p, before: baseText, after: "", maxLines: 60))
            }
        }
        return (summaryLines.joined(separator: "\n"), patchBlocks.joined(separator: "\n\n"), sortedPaths.count)
    }

    // MARK: - Search, Map & Recent Commits

    func glob(pattern: String, limit: Int = 80) -> [String] {
        let trimmed = pattern.trimmingCharacters(in: .whitespacesAndNewlines)
        let all = allActiveFilePaths()
        if trimmed.isEmpty || trimmed == "*" || trimmed == "**/*" {
            return Array(all.prefix(limit))
        }
        let hasWildcard = trimmed.contains("*") || trimmed.contains("?")
        if hasWildcard {
            let regexStr = "^" + NSRegularExpression.escapedPattern(for: trimmed)
                .replacingOccurrences(of: "\\*\\*/", with: "(?:.*/)?")
                .replacingOccurrences(of: "\\*\\*", with: ".*")
                .replacingOccurrences(of: "\\*", with: "[^/]*")
                .replacingOccurrences(of: "\\?", with: "[^/]") + "$"
            if let re = try? NSRegularExpression(pattern: regexStr, options: [.caseInsensitive]) {
                var hits: [String] = []
                for p in all {
                    let r = NSRange(location: 0, length: p.utf16.count)
                    if re.firstMatch(in: p, options: [], range: r) != nil {
                        hits.append(p)
                        if hits.count >= limit { break }
                    }
                }
                if !hits.isEmpty { return hits }
            }
        }

        // Fallback & substring/fuzzy match ranked via #authority Coax pmc_bridge_fuzzy_score
        let needle = trimmed.replacingOccurrences(of: "*", with: "")
        var scored: [(path: String, score: Int64)] = []
        needle.withCString { qPtr in
            for p in all {
                let s = p.withCString { cPtr in pmc_bridge_fuzzy_score(cPtr, qPtr) }
                if s >= 0 {
                    scored.append((p, s))
                }
            }
        }
        scored.sort { a, b in
            if a.score != b.score { return a.score > b.score }
            return a.path < b.path
        }
        return scored.prefix(limit).map(\.path)
    }

    func grep(pattern: String, pathPrefix: String? = nil, maxHits: Int = 60) -> GrepResult {
        let trimmed = pattern.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            return GrepResult(hits: [], scannedFiles: 0, totalMatches: 0, truncated: false)
        }
        let cleanPrefix = pathPrefix.flatMap { Self.normalizeRelativePath($0, allowRoot: true) } ?? ""
        let regex = try? NSRegularExpression(pattern: trimmed, options: [.caseInsensitive])
        let lowerNeedle = trimmed.lowercased()
        let isSimpleLiteral = !trimmed.contains(where: { "\\^$.|?*+()[]{}".contains($0) })

        let allPaths = allActiveFilePaths().filter { p in
            cleanPrefix.isEmpty || p == cleanPrefix || p.hasPrefix(cleanPrefix + "/")
        }

        var hits: [String] = []
        var totalMatches = 0
        var scanned = 0

        for p in allPaths {
            guard let text = readFile(p) else { continue }
            scanned += 1
            if isSimpleLiteral && !text.localizedCaseInsensitiveContains(lowerNeedle) {
                continue
            }
            let lines = text.components(separatedBy: "\n")
            for (idx, line) in lines.enumerated() {
                let matched: Bool
                if isSimpleLiteral {
                    matched = line.lowercased().contains(lowerNeedle)
                } else if let regex {
                    let r = NSRange(location: 0, length: line.utf16.count)
                    matched = regex.firstMatch(in: line, options: [], range: r) != nil
                } else {
                    matched = line.lowercased().contains(lowerNeedle)
                }
                if matched {
                    totalMatches += 1
                    if hits.count < maxHits {
                        let snippet = String(line.trimmingCharacters(in: .whitespaces).prefix(180))
                        hits.append("\(p):\(idx + 1): \(snippet)")
                    }
                }
            }
        }
        return GrepResult(hits: hits, scannedFiles: scanned, totalMatches: totalMatches, truncated: totalMatches > hits.count)
    }

    func repoMap(pathPrefix: String? = nil, query: String? = nil, maxEntries: Int = 55) -> String {
        lock.lock()
        let hdr = header
        let baseIdx = baseIndexByPath
        lock.unlock()

        let sum = currentSummary()
        let cleanPrefix = pathPrefix.flatMap { Self.normalizeRelativePath($0, allowRoot: true) } ?? ""
        let cleanQuery = query?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? ""

        var out: [String] = [
            "# \(sum.repo) @ \(sum.shortSha) (\(sum.branch))",
            "Files: \(sum.fileCount) · Lines: \(sum.totalLines) · Overlay: \(sum.modifiedCount)M \(sum.addedCount)A \(sum.deletedCount)D"
        ]

        // Directory counts
        var dirCounts: [String: Int] = [:]
        let activePaths = allActiveFilePaths()
        for p in activePaths {
            if !cleanPrefix.isEmpty && p != cleanPrefix && !p.hasPrefix(cleanPrefix + "/") { continue }
            let tail = cleanPrefix.isEmpty ? p : String(p.dropFirst(cleanPrefix.count)).trimmingCharacters(in: CharacterSet(charactersIn: "/"))
            let seg = tail.split(separator: "/").prefix(2).joined(separator: "/")
            let bucket = seg.isEmpty ? "." : seg
            dirCounts[bucket, default: 0] += 1
        }
        if cleanQuery.isEmpty {
            let topDirs = dirCounts.sorted { a, b in
                if a.value != b.value { return a.value > b.value }
                return a.key < b.key
            }.prefix(16)
            if !topDirs.isEmpty {
                out.append("")
                out.append("## Directories")
                for (d, c) in topDirs {
                    out.append("- \(d) (\(c) files)")
                }
            }
        }

        // Symbol-annotated file entries
        var matchedFiles: [(path: String, lines: Int, symbols: [String])] = []
        lock.lock()
        let ovKeys = Set(mainWrites.keys)
        lock.unlock()
        for p in activePaths {
            if !cleanPrefix.isEmpty && p != cleanPrefix && !p.hasPrefix(cleanPrefix + "/") { continue }
            let baseE = baseIdx[p]
            var syms = baseE?.s ?? []
            var lineCount = baseE?.l ?? 0
            if ovKeys.contains(p), let txt = readFile(p) {
                lineCount = txt.components(separatedBy: "\n").count
                syms = Self.extractSymbols(path: p, text: txt)
            }
            if !cleanQuery.isEmpty {
                let pathHit = p.lowercased().contains(cleanQuery)
                let symHit = syms.contains(where: { $0.lowercased().contains(cleanQuery) })
                if !pathHit && !symHit { continue }
            }
            matchedFiles.append((p, lineCount, syms))
            if matchedFiles.count >= maxEntries { break }
        }

        out.append("")
        out.append("## Files & Symbols\(cleanQuery.isEmpty ? "" : " (query: \(cleanQuery))")")
        if matchedFiles.isEmpty {
            out.append("(no matching files)")
        } else {
            for item in matchedFiles {
                if item.symbols.isEmpty {
                    out.append("- \(item.path) (\(item.lines)L)")
                } else {
                    out.append("- \(item.path) (\(item.lines)L): \(item.symbols.prefix(8).joined(separator: ", "))")
                }
            }
        }

        if let recent = hdr?.recentCommits.prefix(3), !recent.isEmpty, cleanQuery.isEmpty {
            out.append("")
            out.append("## Latest Commits")
            for c in recent {
                out.append("- \(c.sha) \(c.date) \(c.subject)")
            }
        }
        return out.joined(separator: "\n")
    }

    func repoLog(limit: Int = 20, pathFilter: String? = nil) -> String {
        lock.lock()
        let commits = header?.recentCommits ?? []
        let repo = header?.repo ?? "local/default"
        lock.unlock()

        var filter = pathFilter?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? ""
        let repoLower = repo.lowercased()
        let repoOwner = repoLower.split(separator: "/").first.map(String.init) ?? ""
        let repoName = repoLower.split(separator: "/").last.map(String.init) ?? ""
        // Strip root/repo-slug noise when small models pass "OpenAgentsInc/..." or "." instead of a subfolder.
        if filter == "." || filter == "/" || filter == "*"
            || filter == repoLower || filter == repoName || filter == repoOwner
            || (!repoOwner.isEmpty && filter.hasPrefix(repoOwner + "/"))
        {
            filter = ""
        }
        let filtered = commits.filter { c in
            if filter.isEmpty { return true }
            return c.subject.lowercased().contains(filter)
                || c.files.contains(where: { $0.lowercased().contains(filter) })
        }
        if commits.isEmpty {
            return "No recent commits recorded for `\(repo)`."
        }
        let effective = filtered.isEmpty ? commits : filtered
        let clipped = effective.prefix(max(1, min(60, limit)))
        let headerLine: String
        if filtered.isEmpty && !filter.isEmpty {
            headerLine = "# Recent commits in \(repo) (no exact match for '\(filter)'; showing latest \(clipped.count) of \(commits.count))"
        } else {
            headerLine = "# Recent commits in \(repo) (showing \(clipped.count) of \(effective.count))"
        }
        var lines = [headerLine]
        for c in clipped {
            let shortFiles = c.files.prefix(2).map { p -> String in
                let parts = p.split(separator: "/")
                return parts.count >= 2 ? parts.prefix(2).joined(separator: "/") : p
            }
            let uniqueDirs = Array(NSOrderedSet(array: shortFiles)) as? [String] ?? shortFiles
            let fileNote = uniqueDirs.isEmpty ? "" : " [\(uniqueDirs.joined(separator: ", "))]"
            lines.append("- `\(c.sha)` \(c.date) · \(c.subject)\(fileNote)")
        }
        return lines.joined(separator: "\n")
    }

    func recentCommitsRaw(limit: Int = 30) -> [[String: Any]] {
        lock.lock()
        let commits = header?.recentCommits ?? []
        lock.unlock()
        return commits.prefix(max(1, min(60, limit))).map { c in
            [
                "sha": c.sha,
                "date": c.date,
                "author": c.author,
                "subject": c.subject,
                "files": c.files
            ]
        }
    }

    private func snapshotBaseForDelta() -> ([String: FileEntry], [CommitRecord]) {
        lock.lock()
        defer { lock.unlock() }
        return (baseIndexByPath, header?.recentCommits ?? [])
    }

    // MARK: - Single-Request GitHub Repo Sync & Delta Refresh

    func syncGitHubRepo(
        ownerRepo rawRepo: String,
        ref: String? = nil,
        token: String? = nil,
        onProgress: (@Sendable (String) -> Void)? = nil
    ) async throws -> SyncReport {
        let trimmed = rawRepo
            .replacingOccurrences(of: "https://github.com/", with: "")
            .replacingOccurrences(of: "http://github.com/", with: "")
            .replacingOccurrences(of: ".git", with: "")
            .trimmingCharacters(in: CharacterSet(charactersIn: "/ \n\t"))
        let parts = trimmed.split(separator: "/").map(String.init)
        guard parts.count == 2, !parts[0].isEmpty, !parts[1].isEmpty else {
            throw NSError(domain: "RepoPackWorkspace", code: 400, userInfo: [NSLocalizedDescriptionKey: "Expected GitHub repo in 'owner/repo' format"])
        }
        let normalizedRepo = "\(parts[0])/\(parts[1])"
        let targetRef = (ref?.trimmingCharacters(in: .whitespacesAndNewlines)).flatMap { $0.isEmpty ? nil : $0 } ?? "HEAD"

        var reqCount = 0

        @Sendable func makeReq(_ url: URL, accept: String? = nil, timeout: TimeInterval = 45) -> URLRequest {
            var r = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: timeout)
            r.setValue("PsionicCode-iOS/0.7", forHTTPHeaderField: "User-Agent")
            if let accept { r.setValue(accept, forHTTPHeaderField: "Accept") }
            if let token, !token.isEmpty {
                r.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
            }
            return r
        }

        // Fast path: incremental compare delta when refreshing the already-mounted repo
        let current = currentSummary()
        if current.repo.lowercased() == normalizedRepo.lowercased(),
           current.commitSha.count == 40
        {
            let compareRef = targetRef == "HEAD" ? current.branch : targetRef
            if let cmpUrl = URL(string: "https://api.github.com/repos/\(normalizedRepo)/compare/\(current.commitSha)...\(compareRef)") {
                onProgress?("Checking GitHub compare API (\(current.shortSha)…\(compareRef))…")
                reqCount += 1
                if let (data, resp) = try? await URLSession.shared.data(for: makeReq(cmpUrl, accept: "application/vnd.github+json")),
                   (resp as? HTTPURLResponse)?.statusCode == 200,
                   let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                   let status = obj["status"] as? String
                {
                    if status == "identical" {
                        onProgress?("Already up to date at \(current.shortSha) (0 files changed)")
                        return SyncReport(
                            repo: current.repo,
                            branch: compareRef,
                            shortSha: current.shortSha,
                            fileCount: current.fileCount,
                            commitCount: recentCommitsRaw(limit: 60).count,
                            httpRequests: reqCount,
                            mode: "delta-up-to-date"
                        )
                    }
                    let changedFiles = (obj["files"] as? [[String: Any]]) ?? []
                    let aheadCommits = (obj["commits"] as? [[String: Any]]) ?? []
                    if !changedFiles.isEmpty && changedFiles.count <= 40 {
                        onProgress?("Delta: \(changedFiles.count) changed file\(changedFiles.count == 1 ? "" : "s") across \(aheadCommits.count) commit\(aheadCommits.count == 1 ? "" : "s")")
                        var fileMap: [String: Data] = [:]
                        let (oldBase, oldCommits) = snapshotBaseForDelta()
                        for p in oldBase.keys {
                            if let d = readBaseData(forNormalizedPath: p) {
                                fileMap[p] = d
                            }
                        }

                        var removedPaths: [String] = []
                        var fetchTargets: [(name: String, url: URL)] = []
                        for cf in changedFiles {
                            guard let fname = cf["filename"] as? String,
                                  let fstatus = cf["status"] as? String
                            else { continue }
                            if fstatus == "removed" {
                                fileMap.removeValue(forKey: fname)
                                removedPaths.append(fname)
                            } else if Self.isCuratedSourcePath(fname),
                                      let rawUrlStr = cf["raw_url"] as? String,
                                      let rawUrl = URL(string: rawUrlStr)
                            {
                                fetchTargets.append((name: fname, url: rawUrl))
                            }
                        }

                        var deltaOk = true
                        var updatedPaths: [String] = []
                        if !fetchTargets.isEmpty {
                            let totalFetch = fetchTargets.count
                            reqCount += totalFetch
                            onProgress?("Fetching \(totalFetch) changed file\(totalFetch == 1 ? "" : "s") in parallel…")
                            let maxConcurrent = min(8, totalFetch)
                            var completed = 0
                            var nextIdx = 0
                            let maxFileBytes = Self.maxTarFileBytes

                            await withTaskGroup(of: (String, Data?, Bool).self) { group in
                                func enqueue(_ item: (name: String, url: URL)) {
                                    group.addTask {
                                        if let (fData, fResp) = try? await URLSession.shared.data(for: makeReq(item.url)),
                                           (fResp as? HTTPURLResponse)?.statusCode == 200
                                        {
                                            if fData.count <= maxFileBytes, !fData.prefix(4096).contains(0) {
                                                return (item.name, fData, true)
                                            }
                                            return (item.name, nil, true)
                                        }
                                        return (item.name, nil, false)
                                    }
                                }

                                while nextIdx < maxConcurrent {
                                    enqueue(fetchTargets[nextIdx])
                                    nextIdx += 1
                                }

                                for await (fname, fData, ok) in group {
                                    completed += 1
                                    if !ok {
                                        deltaOk = false
                                    } else if let fData {
                                        fileMap[fname] = fData
                                        updatedPaths.append(fname)
                                    }
                                    onProgress?("Fetched [\(completed)/\(totalFetch)] \(fname)")
                                    if deltaOk && nextIdx < totalFetch {
                                        enqueue(fetchTargets[nextIdx])
                                        nextIdx += 1
                                    }
                                }
                            }
                        }

                        if deltaOk {
                            let newHeadSha = ((aheadCommits.last?["sha"] as? String) ?? current.commitSha)
                            var mergedCommits: [CommitRecord] = aheadCommits.reversed().compactMap { c in
                                let sha = String(((c["sha"] as? String) ?? "").prefix(10))
                                let commitObj = c["commit"] as? [String: Any]
                                let msg = ((commitObj?["message"] as? String) ?? "").components(separatedBy: "\n").first ?? ""
                                let authorObj = commitObj?["author"] as? [String: Any]
                                let date = String(((authorObj?["date"] as? String) ?? "").prefix(10))
                                let author = (authorObj?["name"] as? String) ?? ""
                                guard !sha.isEmpty else { return nil }
                                return CommitRecord(sha: sha, date: date, author: author, subject: String(msg.prefix(140)), files: [])
                            }
                            mergedCommits.append(contentsOf: oldCommits)
                            mergedCommits = Array(mergedCommits.prefix(60))

                            onProgress?("Encoding OARP1 mmap pack (\(fileMap.count) files)…")
                            let packData = try Self.encodeOarp1(
                                repo: normalizedRepo,
                                branch: compareRef,
                                commitSha: newHeadSha,
                                commitDate: ISO8601DateFormatter().string(from: Date()),
                                recentCommits: mergedCommits,
                                files: fileMap.map { ($0.key, $0.value) }
                            )
                            let packUrl = cachesRoot.appendingPathComponent("gh-\(Self.sanitizeRepoKey(normalizedRepo))-\(newHeadSha.prefix(10)).oarp1")
                            try packData.write(to: packUrl, options: .atomic)
                            let sum = try mountUncompressedPack(at: packUrl, isDemoPack: false)
                            onProgress?("Mounted \(sum.repo) @ \(sum.shortSha) (\(sum.fileCount) files)")
                            return SyncReport(
                                repo: sum.repo,
                                branch: sum.branch,
                                shortSha: sum.shortSha,
                                fileCount: sum.fileCount,
                                commitCount: mergedCommits.count,
                                httpRequests: reqCount,
                                mode: "delta-compare",
                                changedPaths: updatedPaths,
                                removedPaths: removedPaths
                            )
                        }
                    } else if changedFiles.count > 40 {
                        onProgress?("Delta has \(changedFiles.count) files (>40) — switching to single-tarball fast path…")
                    }
                }
            }
        }

        // Cold path: 1 single HTTP GET to codeload.github.com tarball with live streaming byte progress!
        let encodedRef = targetRef.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? targetRef
        guard let tarUrl = URL(string: "https://codeload.github.com/\(normalizedRepo)/tar.gz/\(encodedRef)") else {
            throw NSError(domain: "RepoPackWorkspace", code: 400, userInfo: [NSLocalizedDescriptionKey: "Invalid GitHub tarball URL"])
        }
        onProgress?("Downloading tarball \(normalizedRepo)@\(targetRef)…")
        reqCount += 1
        let (asyncBytes, resp) = try await URLSession.shared.bytes(for: makeReq(tarUrl, timeout: 120))
        let statusCode = (resp as? HTTPURLResponse)?.statusCode ?? 0
        guard statusCode >= 200 && statusCode < 300 else {
            throw NSError(domain: "RepoPackWorkspace", code: statusCode, userInfo: [NSLocalizedDescriptionKey: "GitHub tarball HTTP \(statusCode) for \(normalizedRepo)@\(targetRef)"])
        }
        let expectedLen = resp.expectedContentLength
        var gzData = Data()
        if expectedLen > 0 {
            gzData.reserveCapacity(Int(min(expectedLen, 64 * 1024 * 1024)))
        }
        var chunkBuf: [UInt8] = []
        chunkBuf.reserveCapacity(65_536)
        var lastReportedBytes = 0
        for try await byte in asyncBytes {
            chunkBuf.append(byte)
            if chunkBuf.count >= 65_536 {
                gzData.append(contentsOf: chunkBuf)
                chunkBuf.removeAll(keepingCapacity: true)
                if gzData.count - lastReportedBytes >= 524_288 {
                    lastReportedBytes = gzData.count
                    let mb = Double(gzData.count) / (1024.0 * 1024.0)
                    if expectedLen > 0 {
                        let totalMb = Double(expectedLen) / (1024.0 * 1024.0)
                        onProgress?(String(format: "Downloading tarball… %.1f / %.1f MB", mb, totalMb))
                    } else {
                        onProgress?(String(format: "Downloading tarball… %.1f MB", mb))
                    }
                }
            }
        }
        if !chunkBuf.isEmpty {
            gzData.append(contentsOf: chunkBuf)
        }
        onProgress?(String(format: "Downloaded %.1f MB — decompressing & indexing source files…", Double(gzData.count) / (1024.0 * 1024.0)))

        // Single-pass streaming gunzip -> POSIX ustar/PAX tar extraction (O(1) RAM for ignored binaries/assets)
        let extracted = try Self.extractSourceFilesFromGzipTar(gzData)
        onProgress?("Indexed \(extracted.count) source files — fetching recent commits…")

        // Optional 2nd request: fetch 30 recent commits metadata
        var recentCommits: [CommitRecord] = []
        var resolvedSha = targetRef
        if let commitsUrl = URL(string: "https://api.github.com/repos/\(normalizedRepo)/commits?sha=\(encodedRef)&per_page=30") {
            reqCount += 1
            if let (cData, cResp) = try? await URLSession.shared.data(for: makeReq(commitsUrl, accept: "application/vnd.github+json")),
               (cResp as? HTTPURLResponse)?.statusCode == 200,
               let arr = try? JSONSerialization.jsonObject(with: cData) as? [[String: Any]]
            {
                if let firstSha = arr.first?["sha"] as? String, !firstSha.isEmpty {
                    resolvedSha = firstSha
                }
                recentCommits = arr.compactMap { c in
                    let sha = String(((c["sha"] as? String) ?? "").prefix(10))
                    let commitObj = c["commit"] as? [String: Any]
                    let msg = ((commitObj?["message"] as? String) ?? "").components(separatedBy: "\n").first ?? ""
                    let authorObj = commitObj?["author"] as? [String: Any]
                    let date = String(((authorObj?["date"] as? String) ?? "").prefix(10))
                    let author = (authorObj?["name"] as? String) ?? ""
                    guard !sha.isEmpty else { return nil }
                    return CommitRecord(sha: sha, date: date, author: author, subject: String(msg.prefix(140)), files: [])
                }
            }
        }

        onProgress?("Encoding OARP1 mmap pack (\(extracted.count) files)…")
        let packData = try Self.encodeOarp1(
            repo: normalizedRepo,
            branch: targetRef == "HEAD" ? "main" : targetRef,
            commitSha: resolvedSha,
            commitDate: ISO8601DateFormatter().string(from: Date()),
            recentCommits: recentCommits,
            files: extracted
        )
        let packFileName = "gh-\(Self.sanitizeRepoKey(normalizedRepo))-\(String(resolvedSha.prefix(10))).oarp1"
        let packUrl = cachesRoot.appendingPathComponent(packFileName)
        try packData.write(to: packUrl, options: .atomic)
        var excluded = packUrl
        var rv = URLResourceValues()
        rv.isExcludedFromBackup = true
        try? excluded.setResourceValues(rv)

        let sum = try mountUncompressedPack(at: packUrl, isDemoPack: false)
        onProgress?("Mounted \(sum.repo) @ \(sum.shortSha) (\(sum.fileCount) files)")
        return SyncReport(
            repo: sum.repo,
            branch: sum.branch,
            shortSha: sum.shortSha,
            fileCount: sum.fileCount,
            commitCount: recentCommits.count,
            httpRequests: reqCount,
            mode: "single-tarball"
        )
    }

    // MARK: - Pure-Swift RFC 1952 Gunzip + POSIX Ustar/PAX Tar Extractor

    private static let allowedSourceExts: Set<String> = [
        "ts", "tsx", "js", "mjs", "cjs", "swift", "c", "h", "m", "mm", "metal",
        "coax", "md", "json", "yaml", "yml", "toml", "sh", "py", "sql", "css",
        "html", "txt", "kt", "gradle", "kts", "rs", "go", "java", "rb", "php"
    ]
    private static let skippedSourceNames: Set<String> = [
        "pnpm-lock.yaml", "package-lock.json", "yarn.lock", "Cargo.lock"
    ]

    static func isCuratedSourcePath(_ rawRelativePath: String) -> Bool {
        guard let clean = normalizeRelativePath(rawRelativePath),
              !clean.hasPrefix(".git/"),
              !clean.contains("/node_modules/"),
              !clean.hasPrefix("node_modules/"),
              !clean.contains("/dist/"),
              !clean.contains("/build/")
        else { return false }
        let baseName = (clean as NSString).lastPathComponent
        if skippedSourceNames.contains(baseName) { return false }
        let ext = (clean as NSString).pathExtension.lowercased()
        return allowedSourceExts.contains(ext) ||
            baseName == "Makefile" ||
            baseName == "Dockerfile" ||
            baseName == "README" ||
            baseName == "LICENSE"
    }

    private static func parseGzipPayloadRange(_ data: Data) throws -> Range<Int> {
        guard data.count >= 18, data[0] == 0x1F, data[1] == 0x8B, data[2] == 0x08 else {
            throw NSError(domain: "RepoPackWorkspace", code: 10, userInfo: [NSLocalizedDescriptionKey: "Invalid gzip header"])
        }
        let flg = data[3]
        var pos = 10
        if (flg & 0x04) != 0 { // FEXTRA
            guard pos + 2 <= data.count else { throw NSError(domain: "RepoPackWorkspace", code: 11, userInfo: nil) }
            let xlen = Int(data[pos]) | (Int(data[pos + 1]) << 8)
            pos += 2 + xlen
        }
        if (flg & 0x08) != 0 { // FNAME
            while pos < data.count && data[pos] != 0 { pos += 1 }
            pos += 1
        }
        if (flg & 0x10) != 0 { // FCOMMENT
            while pos < data.count && data[pos] != 0 { pos += 1 }
            pos += 1
        }
        if (flg & 0x02) != 0 { // FHCRC
            pos += 2
        }
        guard pos < data.count - 8 else {
            throw NSError(domain: "RepoPackWorkspace", code: 12, userInfo: [NSLocalizedDescriptionKey: "Truncated gzip stream"])
        }
        return pos..<(data.count - 8)
    }

    /// Streams RFC 1952 gzip decompression directly into a POSIX ustar/PAX/GNU-LongName tar extractor.
    /// Ignored binaries, media, lockfiles, and build artifacts are discarded on the fly (`O(1)` RAM),
    /// allowing large monorepo tarballs (`> 500 MB` uncompressed) to sync cleanly without hitting memory caps.
    static func extractSourceFilesFromGzipTar(
        _ gzData: Data,
        maxStreamBytes: Int = maxGzipStreamBytes,
        maxExtractedBytes: Int = maxTarTotalBytes
    ) throws -> [(path: String, data: Data)] {
        let payloadRange = try parseGzipPayloadRange(gzData)

        var stream = compression_stream(
            dst_ptr: UnsafeMutablePointer<UInt8>(bitPattern: 1)!,
            dst_size: 0,
            src_ptr: UnsafePointer<UInt8>(bitPattern: 1)!,
            src_size: 0,
            state: nil
        )
        guard compression_stream_init(&stream, COMPRESSION_STREAM_DECODE, COMPRESSION_ZLIB) == COMPRESSION_STATUS_OK else {
            throw NSError(domain: "RepoPackWorkspace", code: 13, userInfo: [NSLocalizedDescriptionKey: "Failed to init zlib decoder"])
        }
        defer { compression_stream_destroy(&stream) }

        enum TarState {
            case header
            case filePayload(path: String, remaining: Int, pad: Int, capture: Bool)
            case paxPayload(remaining: Int, pad: Int)
            case longNamePayload(remaining: Int, pad: Int)
            case skipPadding(remaining: Int)
            case done
        }

        var state: TarState = .header
        var headerBuf = [UInt8]()
        headerBuf.reserveCapacity(512)
        var entryBuf = Data()
        var nextPaxPath: String?
        var nextLongPath: String?
        var results: [(path: String, data: Data)] = []
        var totalExtractedBytes = 0
        var totalStreamBytes = 0

        func finishHeader(_ hdrBytes: [UInt8]) {
            if hdrBytes.allSatisfy({ $0 == 0 }) {
                state = .done
                return
            }
            let header = Data(hdrBytes)
            let nameStr = tarCString(header, start: 0, maxLen: 100)
            let prefixStr = tarCString(header, start: 345, maxLen: 155)
            let sizeStr = tarCString(header, start: 124, maxLen: 12).trimmingCharacters(in: .whitespaces)
            let size = Int(sizeStr, radix: 8) ?? 0
            let typeFlag = header[156]
            let pad = (512 - (size % 512)) % 512

            if typeFlag == UInt8(ascii: "x") {
                entryBuf.removeAll(keepingCapacity: true)
                if size == 0 {
                    state = pad > 0 ? .skipPadding(remaining: pad) : .header
                } else {
                    state = .paxPayload(remaining: size, pad: pad)
                }
                return
            }
            if typeFlag == UInt8(ascii: "L") {
                entryBuf.removeAll(keepingCapacity: true)
                if size == 0 {
                    state = pad > 0 ? .skipPadding(remaining: pad) : .header
                } else {
                    state = .longNamePayload(remaining: size, pad: pad)
                }
                return
            }

            let rawFullPath: String
            if let pax = nextPaxPath {
                rawFullPath = pax
                nextPaxPath = nil
            } else if let lng = nextLongPath {
                rawFullPath = lng
                nextLongPath = nil
            } else if !prefixStr.isEmpty {
                rawFullPath = "\(prefixStr)/\(nameStr)"
            } else {
                rawFullPath = nameStr
            }

            var capture = false
            var cleanPath = ""
            if (typeFlag == 0 || typeFlag == UInt8(ascii: "0")) && size > 0 && size <= maxTarFileBytes {
                let stripped: String
                if let slash = rawFullPath.firstIndex(of: "/") {
                    stripped = String(rawFullPath[rawFullPath.index(after: slash)...])
                } else {
                    stripped = rawFullPath
                }
                if let clean = normalizeRelativePath(stripped),
                   isCuratedSourcePath(clean),
                   totalExtractedBytes + size <= maxExtractedBytes
                {
                    capture = true
                    cleanPath = clean
                }
            }

            entryBuf.removeAll(keepingCapacity: true)
            if capture {
                entryBuf.reserveCapacity(size)
            }
            if size == 0 {
                state = pad > 0 ? .skipPadding(remaining: pad) : .header
            } else {
                state = .filePayload(path: cleanPath, remaining: size, pad: pad, capture: capture)
            }
        }

        func feed(_ ptr: UnsafePointer<UInt8>, count: Int) {
            var pos = 0
            while pos < count {
                switch state {
                case .done:
                    return
                case .header:
                    let need = 512 - headerBuf.count
                    let take = min(need, count - pos)
                    headerBuf.append(contentsOf: UnsafeBufferPointer(start: ptr.advanced(by: pos), count: take))
                    pos += take
                    if headerBuf.count == 512 {
                        let completed = headerBuf
                        headerBuf.removeAll(keepingCapacity: true)
                        finishHeader(completed)
                    }
                case .paxPayload(let remaining, let pad):
                    let take = min(remaining, count - pos)
                    if entryBuf.count < 65_536 {
                        entryBuf.append(ptr.advanced(by: pos), count: min(take, 65_536 - entryBuf.count))
                    }
                    pos += take
                    let left = remaining - take
                    if left == 0 {
                        if let paxText = String(data: entryBuf, encoding: .utf8) {
                            for line in paxText.components(separatedBy: "\n") {
                                if let eq = line.range(of: " path=") {
                                    nextPaxPath = String(line[eq.upperBound...])
                                }
                            }
                        }
                        entryBuf.removeAll(keepingCapacity: true)
                        state = pad > 0 ? .skipPadding(remaining: pad) : .header
                    } else {
                        state = .paxPayload(remaining: left, pad: pad)
                    }
                case .longNamePayload(let remaining, let pad):
                    let take = min(remaining, count - pos)
                    if entryBuf.count < 65_536 {
                        entryBuf.append(ptr.advanced(by: pos), count: min(take, 65_536 - entryBuf.count))
                    }
                    pos += take
                    let left = remaining - take
                    if left == 0 {
                        nextLongPath = String(data: entryBuf, encoding: .utf8)?
                            .trimmingCharacters(in: CharacterSet(charactersIn: "\0\n"))
                        entryBuf.removeAll(keepingCapacity: true)
                        state = pad > 0 ? .skipPadding(remaining: pad) : .header
                    } else {
                        state = .longNamePayload(remaining: left, pad: pad)
                    }
                case .filePayload(let path, let remaining, let pad, let capture):
                    let take = min(remaining, count - pos)
                    if capture {
                        entryBuf.append(ptr.advanced(by: pos), count: take)
                    }
                    pos += take
                    let left = remaining - take
                    if left == 0 {
                        if capture && !entryBuf.prefix(4096).contains(0) && totalExtractedBytes + entryBuf.count <= maxExtractedBytes {
                            results.append((path, entryBuf))
                            totalExtractedBytes += entryBuf.count
                        }
                        entryBuf = Data()
                        state = pad > 0 ? .skipPadding(remaining: pad) : .header
                    } else {
                        state = .filePayload(path: path, remaining: left, pad: pad, capture: capture)
                    }
                case .skipPadding(let remaining):
                    let take = min(remaining, count - pos)
                    pos += take
                    let left = remaining - take
                    state = left == 0 ? .header : .skipPadding(remaining: left)
                }
            }
        }

        let chunkSize = 65_536
        let dstBuf = UnsafeMutablePointer<UInt8>.allocate(capacity: chunkSize)
        defer { dstBuf.deallocate() }

        try gzData.withUnsafeBytes { rawSrc in
            guard let rawBase = rawSrc.bindMemory(to: UInt8.self).baseAddress else { return }
            stream.src_ptr = rawBase.advanced(by: payloadRange.lowerBound)
            stream.src_size = payloadRange.count
            while true {
                stream.dst_ptr = dstBuf
                stream.dst_size = chunkSize
                let st = compression_stream_process(&stream, Int32(COMPRESSION_STREAM_FINALIZE.rawValue))
                let produced = chunkSize - stream.dst_size
                if produced > 0 {
                    totalStreamBytes += produced
                    if totalStreamBytes > maxStreamBytes {
                        throw NSError(domain: "RepoPackWorkspace", code: 14, userInfo: [NSLocalizedDescriptionKey: "Gzip stream exceeds \(maxStreamBytes / (1024 * 1024)) MB limit"])
                    }
                    feed(dstBuf, count: produced)
                    if case .done = state { break }
                }
                if st == COMPRESSION_STATUS_END { break }
                if st == COMPRESSION_STATUS_ERROR {
                    throw NSError(domain: "RepoPackWorkspace", code: 15, userInfo: [NSLocalizedDescriptionKey: "Gzip inflate error"])
                }
            }
        }

        return results
    }

    static func gunzip(_ data: Data, maxOutputBytes: Int = 80 * 1024 * 1024) throws -> Data {
        let payloadRange = try parseGzipPayloadRange(data)
        let deflatePayload = data.subdata(in: payloadRange)
        var stream = compression_stream(
            dst_ptr: UnsafeMutablePointer<UInt8>(bitPattern: 1)!,
            dst_size: 0,
            src_ptr: UnsafePointer<UInt8>(bitPattern: 1)!,
            src_size: 0,
            state: nil
        )
        guard compression_stream_init(&stream, COMPRESSION_STREAM_DECODE, COMPRESSION_ZLIB) == COMPRESSION_STATUS_OK else {
            throw NSError(domain: "RepoPackWorkspace", code: 13, userInfo: [NSLocalizedDescriptionKey: "Failed to init zlib decoder"])
        }
        defer { compression_stream_destroy(&stream) }

        var output = Data()
        let chunkSize = 65_536
        let dstBuf = UnsafeMutablePointer<UInt8>.allocate(capacity: chunkSize)
        defer { dstBuf.deallocate() }

        try deflatePayload.withUnsafeBytes { rawSrc in
            guard let srcBase = rawSrc.bindMemory(to: UInt8.self).baseAddress else { return }
            stream.src_ptr = srcBase
            stream.src_size = deflatePayload.count
            while true {
                stream.dst_ptr = dstBuf
                stream.dst_size = chunkSize
                let st = compression_stream_process(&stream, Int32(COMPRESSION_STREAM_FINALIZE.rawValue))
                let produced = chunkSize - stream.dst_size
                if produced > 0 {
                    if output.count + produced > maxOutputBytes {
                        throw NSError(domain: "RepoPackWorkspace", code: 14, userInfo: [NSLocalizedDescriptionKey: "Gzip output exceeds limit"])
                    }
                    output.append(dstBuf, count: produced)
                }
                if st == COMPRESSION_STATUS_END { break }
                if st == COMPRESSION_STATUS_ERROR {
                    throw NSError(domain: "RepoPackWorkspace", code: 15, userInfo: [NSLocalizedDescriptionKey: "Gzip inflate error"])
                }
            }
        }
        return output
    }

    static func extractSourceFilesFromTar(_ tarData: Data) -> [(path: String, data: Data)] {
        let allowedExts: Set<String> = [
            "ts", "tsx", "js", "mjs", "cjs", "swift", "c", "h", "m", "mm", "metal",
            "coax", "md", "json", "yaml", "yml", "toml", "sh", "py", "sql", "css",
            "html", "txt", "kt", "gradle", "kts", "rs", "go", "java", "rb", "php"
        ]
        let skipNames: Set<String> = ["pnpm-lock.yaml", "package-lock.json", "yarn.lock", "Cargo.lock"]

        var results: [(path: String, data: Data)] = []
        var totalBytes = 0
        var offset = 0
        var nextPaxPath: String?
        var nextLongPath: String?

        while offset + 512 <= tarData.count {
            let header = tarData.subdata(in: offset..<(offset + 512))
            if header.allSatisfy({ $0 == 0 }) { break }

            let nameStr = tarCString(header, start: 0, maxLen: 100)
            let prefixStr = tarCString(header, start: 345, maxLen: 155)
            let sizeStr = tarCString(header, start: 124, maxLen: 12).trimmingCharacters(in: .whitespaces)
            let size = Int(sizeStr, radix: 8) ?? 0
            let typeFlag = header[156]

            let dataStart = offset + 512
            let paddedSize = ((size + 511) / 512) * 512
            let nextOffset = dataStart + paddedSize
            guard dataStart + size <= tarData.count else { break }

            if typeFlag == UInt8(ascii: "x") { // PAX extended header
                let paxData = tarData.subdata(in: dataStart..<(dataStart + size))
                if let paxText = String(data: paxData, encoding: .utf8) {
                    for line in paxText.components(separatedBy: "\n") {
                        if let eq = line.range(of: " path=") {
                            nextPaxPath = String(line[eq.upperBound...])
                        }
                    }
                }
                offset = nextOffset
                continue
            }
            if typeFlag == UInt8(ascii: "L") { // GNU LongName
                let longData = tarData.subdata(in: dataStart..<(dataStart + size))
                nextLongPath = String(data: longData, encoding: .utf8)?.trimmingCharacters(in: CharacterSet(charactersIn: "\0\n"))
                offset = nextOffset
                continue
            }

            let rawFullPath: String
            if let pax = nextPaxPath {
                rawFullPath = pax
                nextPaxPath = nil
            } else if let lng = nextLongPath {
                rawFullPath = lng
                nextLongPath = nil
            } else if !prefixStr.isEmpty {
                rawFullPath = "\(prefixStr)/\(nameStr)"
            } else {
                rawFullPath = nameStr
            }

            // Regular file ('0' or '\0')
            if (typeFlag == 0 || typeFlag == UInt8(ascii: "0")) && size > 0 && size <= maxTarFileBytes {
                // Strip GitHub's single top-level `<repo>-<sha>/` directory wrapper
                let stripped: String
                if let slash = rawFullPath.firstIndex(of: "/") {
                    stripped = String(rawFullPath[rawFullPath.index(after: slash)...])
                } else {
                    stripped = rawFullPath
                }
                if let clean = normalizeRelativePath(stripped),
                   !clean.hasPrefix(".git/"),
                   !clean.contains("/node_modules/"),
                   !clean.hasPrefix("node_modules/"),
                   !clean.contains("/dist/"),
                   !clean.contains("/build/")
                {
                    let baseName = (clean as NSString).lastPathComponent
                    let ext = (clean as NSString).pathExtension.lowercased()
                    if !skipNames.contains(baseName),
                       (allowedExts.contains(ext) || baseName == "Makefile" || baseName == "Dockerfile" || baseName == "README" || baseName == "LICENSE")
                    {
                        let fileData = tarData.subdata(in: dataStart..<(dataStart + size))
                        if !fileData.prefix(4096).contains(0), totalBytes + fileData.count <= maxTarTotalBytes {
                            results.append((clean, fileData))
                            totalBytes += fileData.count
                        }
                    }
                }
            }
            offset = nextOffset
        }
        return results
    }

    private static func tarCString(_ data: Data, start: Int, maxLen: Int) -> String {
        let end = min(data.count, start + maxLen)
        var bytes: [UInt8] = []
        for i in start..<end {
            let b = data[i]
            if b == 0 { break }
            bytes.append(b)
        }
        return String(bytes: bytes, encoding: .utf8) ?? ""
    }

    // MARK: - Lightweight Symbol Extractor & Unified Diff

    static func extractSymbols(path: String, text: String) -> [String] {
        let ext = (path as NSString).pathExtension.lowercased()
        let patterns: [String]
        switch ext {
        case "swift":
            patterns = [
                #"(?m)^\s*(?:public|internal|private|fileprivate|open|final|indirect|nonisolated)?\s*(?:class|struct|enum|protocol|actor|extension)\s+([A-Za-z_][A-Za-z0-9_]*)"#,
                #"(?m)^\s*(?:public|internal|open|static|class|nonisolated)?\s*func\s+([A-Za-z_][A-Za-z0-9_]*)"#
            ]
        case "ts", "tsx", "js", "mjs":
            patterns = [
                #"(?m)^\s*export\s+(?:default\s+)?(?:async\s+)?(?:function|class|interface|type|enum|const)\s+([A-Za-z_$][A-Za-z0-9_$]*)"#
            ]
        case "coax":
            patterns = [
                #"(?m)^\s*(?:export\s+)?(?:fn|proc|struct|type|authority|effect|const)\s+([A-Za-z_][A-Za-z0-9_]*)"#
            ]
        case "md":
            patterns = [#"(?m)^#{1,2}\s+([^\n#]{3,60})"#]
        default:
            patterns = [
                #"(?m)^\s*(?:pub\s+)?(?:fn|def|func|class|struct|type)\s+([A-Za-z_][A-Za-z0-9_]*)"#
            ]
        }
        var out: [String] = []
        var seen = Set<String>()
        let ns = text as NSString
        let fullRange = NSRange(location: 0, length: ns.length)
        for pat in patterns {
            guard let re = try? NSRegularExpression(pattern: pat, options: []) else { continue }
            for m in re.matches(in: text, options: [], range: fullRange) {
                guard m.numberOfRanges >= 2 else { continue }
                let sym = ns.substring(with: m.range(at: 1)).trimmingCharacters(in: .whitespaces)
                if !sym.isEmpty && sym.count <= 64 && seen.insert(sym).inserted {
                    out.append(sym)
                    if out.count >= 16 { return out }
                }
            }
        }
        return out
    }

    static func buildUnifiedDiff(path: String, before: String, after: String, maxLines: Int = 80) -> String {
        if before == after { return "--- a/\(path)\n+++ b/\(path)\n(no changes)" }
        let oldLines = before.isEmpty ? [] : before.components(separatedBy: "\n")
        let newLines = after.isEmpty ? [] : after.components(separatedBy: "\n")

        var out: [String] = ["--- a/\(path)", "+++ b/\(path)"]
        if oldLines.isEmpty {
            let count = min(newLines.count, maxLines)
            out.append("@@ -0,0 +1,\(newLines.count) @@")
            for i in 0..<count { out.append("+\(newLines[i])") }
            if newLines.count > count { out.append("... (+\(newLines.count - count) more lines)") }
            return out.joined(separator: "\n")
        }
        if newLines.isEmpty {
            let count = min(oldLines.count, maxLines)
            out.append("@@ -1,\(oldLines.count) +0,0 @@")
            for i in 0..<count { out.append("-\(oldLines[i])") }
            if oldLines.count > count { out.append("... (-\(oldLines.count - count) more lines)") }
            return out.joined(separator: "\n")
        }

        // Fast common-prefix / common-suffix trimming + CollectionDifference (Swift stdlib Myers diff!)
        var prefix = 0
        while prefix < oldLines.count && prefix < newLines.count && oldLines[prefix] == newLines[prefix] {
            prefix += 1
        }
        var oldEnd = oldLines.count
        var newEnd = newLines.count
        while oldEnd > prefix && newEnd > prefix && oldLines[oldEnd - 1] == newLines[newEnd - 1] {
            oldEnd -= 1
            newEnd -= 1
        }

        let ctxStartOld = max(0, prefix - 3)
        let ctxStartNew = max(0, prefix - 3)
        let ctxEndOld = min(oldLines.count, oldEnd + 3)
        let ctxEndNew = min(newLines.count, newEnd + 3)

        out.append("@@ -\(ctxStartOld + 1),\(ctxEndOld - ctxStartOld) +\(ctxStartNew + 1),\(ctxEndNew - ctxStartNew) @@")
        for i in ctxStartOld..<prefix {
            out.append(" \(oldLines[i])")
        }

        let midOld = Array(oldLines[prefix..<oldEnd])
        let midNew = Array(newLines[prefix..<newEnd])
        if midOld.count + midNew.count <= 600 {
            let diff = midNew.difference(from: midOld)
            var removedIdx = Set<Int>()
            var insertedMap: [Int: [String]] = [:]
            for change in diff {
                switch change {
                case .remove(let o, _, _): removedIdx.insert(o)
                case .insert(let n, let el, _): insertedMap[n, default: []].append(el)
                }
            }
            var oi = 0
            var ni = 0
            while (oi < midOld.count || ni < midNew.count) && out.count < maxLines {
                if oi < midOld.count && removedIdx.contains(oi) {
                    out.append("-\(midOld[oi])")
                    oi += 1
                } else if let ins = insertedMap[ni], !ins.isEmpty {
                    for line in ins where out.count < maxLines { out.append("+\(line)") }
                    ni += ins.count
                } else if oi < midOld.count && ni < midNew.count {
                    out.append(" \(midOld[oi])")
                    oi += 1
                    ni += 1
                } else if oi < midOld.count {
                    out.append("-\(midOld[oi])")
                    oi += 1
                } else {
                    out.append("+\(midNew[ni])")
                    ni += 1
                }
            }
        } else {
            for line in midOld.prefix(maxLines / 2) { out.append("-\(line)") }
            for line in midNew.prefix(maxLines / 2) { out.append("+\(line)") }
        }

        for i in oldEnd..<ctxEndOld where out.count < maxLines + 8 {
            out.append(" \(oldLines[i])")
        }
        return out.joined(separator: "\n")
    }

    // MARK: - Multi-Branch In-Memory Fenix `cowfs` (`FTE-v1.1`, #15097)

    func packSha256() -> String {
        lock.lock()
        let mapped = mappedPackData
        lock.unlock()
        guard let mapped else {
            return SHA256.hash(data: Data()).map { String(format: "%02x", $0) }.joined()
        }
        return SHA256.hash(data: mapped).map { String(format: "%02x", $0) }.joined()
    }

    private func snapshotMainOverlayState() -> BranchOverlayState {
        lock.lock()
        let state = BranchOverlayState(
            writes: mainWrites,
            deletes: whiteouts,
            renames: mainRenames,
            renameDepths: mainRenameDepths
        )
        lock.unlock()
        return state
    }

    func snapshotMainOverlayForSync() -> BranchOverlayState {
        snapshotMainOverlayState()
    }

    static func computeOverlaySha256(for state: BranchOverlayState) -> String {
        var hasher = SHA256()
        hasher.update(data: Data("FENIX_COWFS_OVERLAY_V1\n".utf8))
        for k in state.writes.keys.sorted() {
            let bytes = state.writes[k] ?? Data()
            hasher.update(data: Data("W\t\(k)\t\(bytes.count)\n".utf8))
            hasher.update(data: bytes)
            hasher.update(data: Data("\n".utf8))
        }
        for k in state.deletes.sorted() {
            hasher.update(data: Data("D\t\(k)\n".utf8))
        }
        for dst in state.renames.keys.sorted() {
            let src = state.renames[dst] ?? ""
            hasher.update(data: Data("R\t\(dst)\t\(src)\n".utf8))
        }
        return hasher.finalize().map { String(format: "%02x", $0) }.joined()
    }

    func overlaySha256(branchId: String? = nil) -> String {
        if let bid = branchId, bid != "main" {
            lock.lock()
            let br = inMemoryBranches[bid]
            lock.unlock()
            return Self.computeOverlaySha256(for: br ?? BranchOverlayState())
        }
        return Self.computeOverlaySha256(for: snapshotMainOverlayState())
    }

    func hasBranch(_ branchId: String) -> Bool {
        if branchId == "main" { return true }
        lock.lock()
        defer { lock.unlock() }
        return inMemoryBranches[branchId] != nil
    }

    func listBranches() -> [String] {
        lock.lock()
        let keys = inMemoryBranches.keys.sorted()
        lock.unlock()
        return ["main"] + keys
    }

    /// Fork an isolated purely in-memory `cowfs` branch in `< 0.2 ms` (`0` disk I/O).
    func forkBranch(_ branchId: String, from parentBranchId: String = "main") throws {
        guard let safeId = Self.normalizeRelativePath(branchId), safeId != "main" else {
            throw NSError(domain: "RepoPackWorkspace", code: 400, userInfo: [NSLocalizedDescriptionKey: "Invalid Fenix branch id: \(branchId)"])
        }
        let parentState: BranchOverlayState
        if parentBranchId == "main" {
            parentState = snapshotMainOverlayState()
        } else {
            lock.lock()
            let found = inMemoryBranches[parentBranchId]
            lock.unlock()
            guard let found else {
                throw NSError(domain: "RepoPackWorkspace", code: 404, userInfo: [NSLocalizedDescriptionKey: "Parent branch not found: \(parentBranchId)"])
            }
            parentState = found
        }
        lock.lock()
        defer { lock.unlock() }
        guard inMemoryBranches[safeId] == nil else {
            throw NSError(domain: "RepoPackWorkspace", code: 409, userInfo: [NSLocalizedDescriptionKey: "Fenix branch already exists: \(safeId)"])
        }
        inMemoryBranches[safeId] = parentState
    }

    @discardableResult
    func discardBranch(_ branchId: String) -> Bool {
        guard branchId != "main" else { return false }
        lock.lock()
        defer { lock.unlock() }
        return inMemoryBranches.removeValue(forKey: branchId) != nil
    }

    private func resolveRenameOriginLocked(_ path: String, state: BranchOverlayState) throws -> String {
        var cur = path
        var hops: Int32 = 0
        var seen: Set<String> = [cur]
        while let next = state.renames[cur] {
            hops += 1
            if fenix_tassadar_check_rename_hops(hops) != 0 {
                throw NSError(domain: "RepoPackWorkspace", code: 400, userInfo: [NSLocalizedDescriptionKey: "Fenix cowfs rename hop limit exceeded (1000)"])
            }
            if seen.contains(next) {
                throw NSError(domain: "RepoPackWorkspace", code: 400, userInfo: [NSLocalizedDescriptionKey: "Fenix cowfs rename cycle detected at \(next)"])
            }
            seen.insert(next)
            cur = next
        }
        return cur
    }

    func readBytes(_ rawPath: String, branchId: String? = nil) -> Data? {
        guard let rel = Self.normalizeRelativePath(rawPath) else { return nil }
        if let bid = branchId, bid != "main" {
            lock.lock()
            guard let br = inMemoryBranches[bid] else {
                lock.unlock()
                return nil
            }
            if let direct = br.writes[rel] {
                lock.unlock()
                return direct
            }
            if br.deletes.contains(rel) {
                lock.unlock()
                return nil
            }
            let origin = (try? resolveRenameOriginLocked(rel, state: br)) ?? rel
            if origin != rel, let originWrite = br.writes[origin] {
                lock.unlock()
                return originWrite
            }
            lock.unlock()
            return readBaseData(forNormalizedPath: origin)
        }
        lock.lock()
        if let direct = mainWrites[rel] {
            lock.unlock()
            return direct
        }
        if whiteouts.contains(rel) {
            lock.unlock()
            return nil
        }
        let mainState = BranchOverlayState(
            writes: mainWrites,
            deletes: whiteouts,
            renames: mainRenames,
            renameDepths: mainRenameDepths
        )
        let origin = (try? resolveRenameOriginLocked(rel, state: mainState)) ?? rel
        if origin != rel, let originWrite = mainWrites[origin] {
            lock.unlock()
            return originWrite
        }
        lock.unlock()
        return readBaseData(forNormalizedPath: origin)
    }

    func readFile(_ rawPath: String, branchId: String?) -> String? {
        guard let bid = branchId, bid != "main" else { return readFile(rawPath) }
        guard let data = readBytes(rawPath, branchId: bid) else { return nil }
        return String(data: data, encoding: .utf8)
    }

    @discardableResult
    func writeFile(_ rawPath: String, content: String, branchId: String?) throws -> String {
        guard let bid = branchId, bid != "main" else {
            return try writeFile(rawPath, content: content)
        }
        guard let rel = Self.normalizeRelativePath(rawPath) else {
            throw NSError(domain: "RepoPackWorkspace", code: 403, userInfo: [NSLocalizedDescriptionKey: "Path escapes workspace sandbox: \(rawPath)"])
        }
        let previous = readFile(rel, branchId: bid) ?? ""
        lock.lock()
        guard var br = inMemoryBranches[bid] else {
            lock.unlock()
            throw NSError(domain: "RepoPackWorkspace", code: 404, userInfo: [NSLocalizedDescriptionKey: "Unknown Fenix branch: \(bid)"])
        }
        br.writes[rel] = Data(content.utf8)
        br.deletes.remove(rel)
        inMemoryBranches[bid] = br
        lock.unlock()
        return Self.buildUnifiedDiff(path: rel, before: previous, after: content)
    }

    @discardableResult
    func deleteFile(_ rawPath: String, branchId: String?) throws -> String {
        guard let bid = branchId, bid != "main" else {
            return try deleteFile(rawPath)
        }
        guard let rel = Self.normalizeRelativePath(rawPath) else {
            throw NSError(domain: "RepoPackWorkspace", code: 403, userInfo: [NSLocalizedDescriptionKey: "Path escapes workspace sandbox: \(rawPath)"])
        }
        guard let previous = readFile(rel, branchId: bid) else {
            throw NSError(domain: "RepoPackWorkspace", code: 404, userInfo: [NSLocalizedDescriptionKey: "File not found: \(rel)"])
        }
        lock.lock()
        guard var br = inMemoryBranches[bid] else {
            lock.unlock()
            throw NSError(domain: "RepoPackWorkspace", code: 404, userInfo: [NSLocalizedDescriptionKey: "Unknown Fenix branch: \(bid)"])
        }
        br.writes.removeValue(forKey: rel)
        br.renames.removeValue(forKey: rel)
        if baseIndexByPath[rel] != nil {
            br.deletes.insert(rel)
        } else {
            br.deletes.remove(rel)
        }
        inMemoryBranches[bid] = br
        lock.unlock()
        return Self.buildUnifiedDiff(path: rel, before: previous, after: "")
    }

    @discardableResult
    func renameFile(from rawFrom: String, to rawTo: String, branchId: String? = nil) throws -> String {
        guard let fromRel = Self.normalizeRelativePath(rawFrom),
              let toRel = Self.normalizeRelativePath(rawTo)
        else {
            throw NSError(domain: "RepoPackWorkspace", code: 403, userInfo: [NSLocalizedDescriptionKey: "Path escapes workspace sandbox"])
        }
        if fromRel == toRel { return "" }
        guard let existing = readBytes(fromRel, branchId: branchId) else {
            throw NSError(domain: "RepoPackWorkspace", code: 404, userInfo: [NSLocalizedDescriptionKey: "Source file not found: \(fromRel)"])
        }
        if let bid = branchId, bid != "main" {
            lock.lock()
            guard var br = inMemoryBranches[bid] else {
                lock.unlock()
                throw NSError(domain: "RepoPackWorkspace", code: 404, userInfo: [NSLocalizedDescriptionKey: "Unknown Fenix branch: \(bid)"])
            }
            let priorHops = br.renameDepths[fromRel] ?? 0
            let nextHops = priorHops + 1
            if fenix_tassadar_check_rename_hops(nextHops) != 0 {
                lock.unlock()
                throw NSError(domain: "RepoPackWorkspace", code: 400, userInfo: [NSLocalizedDescriptionKey: "Fenix cowfs rename hop limit exceeded (1000)"])
            }
            let rootOrigin: String
            do {
                rootOrigin = try resolveRenameOriginLocked(fromRel, state: br)
            } catch {
                lock.unlock()
                throw error
            }
            let existingWrite = br.writes[fromRel]
            br.writes.removeValue(forKey: fromRel)
            br.renames.removeValue(forKey: fromRel)
            br.renameDepths.removeValue(forKey: fromRel)
            if baseIndexByPath[fromRel] != nil {
                br.deletes.insert(fromRel)
            }
            br.deletes.remove(toRel)
            br.writes[toRel] = existingWrite ?? existing
            br.renameDepths[toRel] = nextHops
            if rootOrigin != toRel && baseIndexByPath[rootOrigin] != nil {
                br.renames[toRel] = rootOrigin
            } else {
                br.renames.removeValue(forKey: toRel)
            }
            inMemoryBranches[bid] = br
            lock.unlock()
            return "R \(fromRel) -> \(toRel)"
        }
        lock.lock()
        let priorMainHops = mainRenameDepths[fromRel] ?? 0
        let nextMainHops = priorMainHops + 1
        if fenix_tassadar_check_rename_hops(nextMainHops) != 0 {
            lock.unlock()
            throw NSError(domain: "RepoPackWorkspace", code: 400, userInfo: [NSLocalizedDescriptionKey: "Fenix cowfs rename hop limit exceeded (1000)"])
        }
        let mainState = BranchOverlayState(
            writes: mainWrites,
            deletes: whiteouts,
            renames: mainRenames,
            renameDepths: mainRenameDepths
        )
        let rootOrigin: String
        do {
            rootOrigin = try resolveRenameOriginLocked(fromRel, state: mainState)
        } catch {
            lock.unlock()
            throw error
        }
        lock.unlock()

        let text = String(data: existing, encoding: .utf8) ?? ""
        _ = try writeFile(toRel, content: text)
        _ = try deleteFile(fromRel)

        lock.lock()
        mainRenameDepths.removeValue(forKey: fromRel)
        mainRenameDepths[toRel] = nextMainHops
        if rootOrigin != toRel && baseIndexByPath[rootOrigin] != nil {
            mainRenames[toRel] = rootOrigin
        } else {
            mainRenames.removeValue(forKey: toRel)
        }
        saveWhiteoutsLocked()
        lock.unlock()
        return "R \(fromRel) -> \(toRel)"
    }

    func diffBranch(_ branchId: String) throws -> BranchDiffReport {
        if branchId == "main" {
            let d = computeWorkspaceDiff()
            return BranchDiffReport(branchId: "main", changedFiles: d.changedFiles, entries: [], summary: d.summary, patch: d.patch)
        }
        lock.lock()
        guard let br = inMemoryBranches[branchId] else {
            lock.unlock()
            throw NSError(domain: "RepoPackWorkspace", code: 404, userInfo: [NSLocalizedDescriptionKey: "Unknown Fenix branch: \(branchId)"])
        }
        let baseIdx = baseIndexByPath
        lock.unlock()

        var touched = Set<String>()
        for k in br.writes.keys { touched.insert(k) }
        for k in br.deletes where baseIdx[k] != nil { touched.insert(k) }
        for k in br.renames.keys { touched.insert(k) }

        var entries: [BranchDiffEntry] = []
        var summaryLines: [String] = []
        var patchBlocks: [String] = []

        for p in touched.sorted() {
            let baseText = readBaseData(forNormalizedPath: p).flatMap { String(data: $0, encoding: .utf8) }
            let afterText = readBytes(p, branchId: branchId).flatMap { String(data: $0, encoding: .utf8) }
            if let renFrom = br.renames[p], let afterText {
                entries.append(BranchDiffEntry(path: p, tag: "R", renamedFrom: renFrom))
                summaryLines.append("R \(renFrom) -> \(p)")
                let srcBase = readBaseData(forNormalizedPath: renFrom).flatMap { String(data: $0, encoding: .utf8) } ?? ""
                let udiff = Self.buildUnifiedDiff(path: p, before: srcBase, after: afterText, maxLines: 120)
                if !udiff.isEmpty { patchBlocks.append(udiff) }
            } else if let afterText {
                let tag = baseText == nil ? "A" : "M"
                entries.append(BranchDiffEntry(path: p, tag: tag, renamedFrom: nil))
                summaryLines.append("\(tag) \(p)")
                let udiff = Self.buildUnifiedDiff(path: p, before: baseText ?? "", after: afterText, maxLines: 120)
                if !udiff.isEmpty { patchBlocks.append(udiff) }
            } else if let baseText {
                entries.append(BranchDiffEntry(path: p, tag: "D", renamedFrom: nil))
                summaryLines.append("D \(p)")
                let udiff = Self.buildUnifiedDiff(path: p, before: baseText, after: "", maxLines: 60)
                if !udiff.isEmpty { patchBlocks.append(udiff) }
            }
        }
        return BranchDiffReport(
            branchId: branchId,
            changedFiles: entries.count,
            entries: entries,
            summary: summaryLines.joined(separator: "\n"),
            patch: patchBlocks.joined(separator: "\n\n")
        )
    }

    /// Commit an in-memory branch atomically into the main overlay and drop the branch.
    @discardableResult
    func commitBranch(_ branchId: String, persistToDisk: Bool? = nil) throws -> BranchDiffReport {
        guard branchId != "main" else {
            throw NSError(domain: "RepoPackWorkspace", code: 400, userInfo: [NSLocalizedDescriptionKey: "Cannot commit main onto itself"])
        }
        let report = try diffBranch(branchId)
        lock.lock()
        guard let br = inMemoryBranches[branchId] else {
            lock.unlock()
            throw NSError(domain: "RepoPackWorkspace", code: 404, userInfo: [NSLocalizedDescriptionKey: "Unknown Fenix branch: \(branchId)"])
        }
        let shouldPersist = persistToDisk ?? !lazyInMemoryOverlayOnly
        lock.unlock()

        if shouldPersist {
            let fm = FileManager.default
            try? fm.removeItem(at: activeOverlayRoot)
            try? fm.createDirectory(at: activeOverlayRoot, withIntermediateDirectories: true)
            for (rel, data) in br.writes {
                if let ovUrl = resolveOverlayURL(forNormalizedPath: rel) {
                    try fm.createDirectory(at: ovUrl.deletingLastPathComponent(), withIntermediateDirectories: true)
                    try data.write(to: ovUrl, options: .atomic)
                    lock.lock()
                    diskWritesCount += 1
                    lock.unlock()
                }
            }
        }
        lock.lock()
        mainWrites = br.writes
        whiteouts = br.deletes
        mainRenames = br.renames
        mainRenameDepths = br.renameDepths
        if shouldPersist {
            let wasLazy = lazyInMemoryOverlayOnly
            lazyInMemoryOverlayOnly = false
            saveWhiteoutsLocked()
            lazyInMemoryOverlayOnly = wasLazy
        }
        inMemoryBranches.removeValue(forKey: branchId)
        lock.unlock()
        return report
    }

    /// Exports `.wh/{deletes,renames}` whiteouts in canonical JSON format matching `fenixCowfs.ts` 1:1.
    func exportWhiteouts(branchId: String? = nil) throws -> (deletes: String, renames: String) {
        let state: BranchOverlayState
        if let bid = branchId, bid != "main" {
            lock.lock()
            let found = inMemoryBranches[bid]
            lock.unlock()
            guard let found else {
                throw NSError(domain: "RepoPackWorkspace", code: 404, userInfo: [NSLocalizedDescriptionKey: "Unknown Fenix branch: \(bid)"])
            }
            state = found
        } else {
            state = snapshotMainOverlayState()
        }
        return Self.encodeCanonicalWhiteoutsJson(deletes: state.deletes, renames: state.renames)
    }

    /// Imports `.wh/{deletes,renames}` whiteouts (canonical JSON or newline/TSV) with strict path confinement and cycle/hop validation.
    func importWhiteouts(deletes rawDeletes: String, renames rawRenames: String, branchId: String? = nil) throws {
        let parsedDeletes = try Self.parseWhiteoutsDeletesPayload(rawDeletes)
        let parsedRenames = try Self.parseWhiteoutsRenamesPayload(rawRenames)
        var parsedDepths: [String: Int32] = [:]
        for dst in parsedRenames.keys {
            parsedDepths[dst] = 1
        }
        let probe = BranchOverlayState(writes: [:], deletes: parsedDeletes, renames: parsedRenames, renameDepths: parsedDepths)
        for dst in parsedRenames.keys {
            var cur = dst
            var hops: Int32 = 0
            var seen: Set<String> = [cur]
            while let next = probe.renames[cur] {
                hops += 1
                if fenix_tassadar_check_rename_hops(hops) != 0 {
                    throw NSError(domain: "RepoPackWorkspace", code: 400, userInfo: [NSLocalizedDescriptionKey: "Fenix cowfs rename hop limit exceeded (1000)"])
                }
                if seen.contains(next) {
                    throw NSError(domain: "RepoPackWorkspace", code: 400, userInfo: [NSLocalizedDescriptionKey: "Fenix cowfs rename cycle detected at \(next)"])
                }
                seen.insert(next)
                cur = next
            }
            parsedDepths[dst] = max(1, hops)
        }

        if let bid = branchId, bid != "main" {
            lock.lock()
            guard var br = inMemoryBranches[bid] else {
                lock.unlock()
                throw NSError(domain: "RepoPackWorkspace", code: 404, userInfo: [NSLocalizedDescriptionKey: "Unknown Fenix branch: \(bid)"])
            }
            br.deletes = parsedDeletes
            br.renames = parsedRenames
            br.renameDepths = parsedDepths
            inMemoryBranches[bid] = br
            lock.unlock()
        } else {
            lock.lock()
            whiteouts = parsedDeletes
            mainRenames = parsedRenames
            mainRenameDepths = parsedDepths
            saveWhiteoutsLocked()
            lock.unlock()
        }
    }
}
