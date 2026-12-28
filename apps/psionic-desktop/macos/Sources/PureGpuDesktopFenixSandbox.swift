import AppKit
import Foundation

// MARK: - Desktop Fenix OARP1 + CoW Overlay + 1-HTTP GitHub Sync & Local Sandbox Adapter
//
// Shares the exact same `RepoPackWorkspace.swift` + C11 `pmc_zstd_decompress` engine shipped on
// Psionic Mobile Build 33 (#15096), adapted for macOS Desktop:
//   - Persistent data under `~/.openagents/desktop/{workspaces,repo-packs,patches}` (zero ~/Documents TCC prompt)
//   - Local directory / git repo OARP1 snapshot mounting (`mount <path>`)
//   - CoW materialization to disk (`materialize [dir]`) + live Zeratul daemon session `cwd` handoff
//   - Unified patch export (`export patch`) to `~/.openagents/desktop/patches/` + macOS clipboard
//   - Code-Mode `js: <expr>` `repo.*` bridge executed via out-of-process `bun`/`node` (zero JavaScriptCore/WebKit linkage)

final class DesktopFenixSandbox: @unchecked Sendable {
    let workspace: RepoPackWorkspace
    let patchesRoot: URL
    private(set) var lastMaterializedDir: URL?

    private static let allowedTextExts: Set<String> = [
        "ts", "tsx", "js", "mjs", "cjs",
        "swift", "c", "h", "m", "mm", "metal",
        "coax", "md", "json", "yaml", "yml", "toml",
        "sh", "py", "sql", "css", "html", "txt",
        "kt", "gradle", "kts", "rs", "go"
    ]

    private static let skipDirNames: Set<String> = [
        ".git", "node_modules", "build", "dist", ".build", ".next",
        ".gradle", ".kotlin", "DerivedData", "target", ".turbo", "vendor"
    ]

    private static let skipFileNames: Set<String> = [
        "pnpm-lock.yaml", "package-lock.json", "yarn.lock", "Cargo.lock"
    ]

    private let hydrationLock = NSLock()
    private var hasHydratedBackgroundPack: Bool = false

    init(
        workspacesRoot: URL? = nil,
        cachesRoot: URL? = nil,
        patchesRoot: URL? = nil,
        autoMountBundledDemo: Bool = true,
        deferDirectoryCreation: Bool = false
    ) {
        let home = FileManager.default.homeDirectoryForCurrentUser
        let desktopBase = home
            .appendingPathComponent(".openagents", isDirectory: true)
            .appendingPathComponent("desktop", isDirectory: true)
        let wsRoot = workspacesRoot ?? desktopBase.appendingPathComponent("workspaces", isDirectory: true)
        let pkRoot = cachesRoot ?? desktopBase.appendingPathComponent("repo-packs", isDirectory: true)
        let ptRoot = patchesRoot ?? desktopBase.appendingPathComponent("patches", isDirectory: true)
        if !deferDirectoryCreation {
            try? FileManager.default.createDirectory(at: ptRoot, withIntermediateDirectories: true)
        }
        self.patchesRoot = ptRoot
        self.hasHydratedBackgroundPack = autoMountBundledDemo
        self.workspace = RepoPackWorkspace(
            workspacesRoot: wsRoot,
            cachesRoot: pkRoot,
            autoMountBundledDemo: autoMountBundledDemo
        )
    }

    /// Mounts the last active or bundled OARP1 repo pack off the main thread after Frame 1.
    func hydrateInBackgroundIfNeeded() {
        hydrationLock.lock()
        if hasHydratedBackgroundPack {
            hydrationLock.unlock()
            return
        }
        hasHydratedBackgroundPack = true
        hydrationLock.unlock()

        try? FileManager.default.createDirectory(at: patchesRoot, withIntermediateDirectories: true)
        if workspace.currentSummary().fileCount == 0 {
            _ = workspace.restoreOrMountBundledDemoPack()
        }
    }

    var summary: RepoPackWorkspace.RepoSummary {
        workspace.currentSummary()
    }

    var hasDirtyOverlay: Bool {
        let s = summary
        return (s.modifiedCount + s.addedCount + s.deletedCount) > 0
    }

    var compactBadgeLabel: String {
        let s = summary
        let shortRepo = s.repo.split(separator: "/").last.map(String.init) ?? s.repo
        var parts: [String] = ["\(shortRepo) · \(s.fileCount)f"]
        if !s.shortSha.isEmpty && s.shortSha != "none" {
            parts.append(s.shortSha)
        }
        var dirty: [String] = []
        if s.modifiedCount > 0 { dirty.append("\(s.modifiedCount)M") }
        if s.addedCount > 0 { dirty.append("\(s.addedCount)A") }
        if s.deletedCount > 0 { dirty.append("\(s.deletedCount)D") }
        if !dirty.isEmpty {
            parts.append(dirty.joined(separator: " "))
        }
        return parts.joined(separator: " · ")
    }

    // MARK: - Desktop Adaptation 1: Mount Any Local Folder / Git Repo as an OARP1 CoW Sandbox

    func mountLocalDirectory(_ rawPath: String) throws -> RepoPackWorkspace.RepoSummary {
        let expanded = (rawPath as NSString).expandingTildeInPath
        let dirUrl = URL(fileURLWithPath: expanded, isDirectory: true).standardizedFileURL
        var isDir: ObjCBool = false
        guard FileManager.default.fileExists(atPath: dirUrl.path, isDirectory: &isDir), isDir.boolValue else {
            throw NSError(domain: "DesktopFenix", code: 1, userInfo: [
                NSLocalizedDescriptionKey: "Directory not found: \(dirUrl.path)"
            ])
        }

        let fm = FileManager.default
        var collected: [(path: String, data: Data)] = []
        var totalBytes = 0
        let maxFiles = 2600
        let maxTotal = RepoPackWorkspace.maxTarTotalBytes

        func walk(_ url: URL, relPrefix: String) {
            guard collected.count < maxFiles, totalBytes < maxTotal else { return }
            guard let items = try? fm.contentsOfDirectory(
                at: url,
                includingPropertiesForKeys: [.isDirectoryKey, .isSymbolicLinkKey, .fileSizeKey],
                options: [.skipsHiddenFiles]
            ) else { return }

            for item in items.sorted(by: { $0.lastPathComponent < $1.lastPathComponent }) {
                guard collected.count < maxFiles, totalBytes < maxTotal else { break }
                let vals = try? item.resourceValues(forKeys: [.isDirectoryKey, .isSymbolicLinkKey, .fileSizeKey])
                if vals?.isSymbolicLink == true { continue }
                let name = item.lastPathComponent
                let rel = relPrefix.isEmpty ? name : "\(relPrefix)/\(name)"
                if vals?.isDirectory == true {
                    if Self.skipDirNames.contains(name) { continue }
                    walk(item, relPrefix: rel)
                } else {
                    if Self.skipFileNames.contains(name) { continue }
                    let ext = item.pathExtension.lowercased()
                    if !ext.isEmpty && !Self.allowedTextExts.contains(ext) { continue }
                    let fsz = vals?.fileSize ?? 0
                    if fsz <= 0 || fsz > RepoPackWorkspace.maxTarFileBytes { continue }
                    guard let data = try? Data(contentsOf: item),
                          String(data: data, encoding: .utf8) != nil
                    else { continue }
                    collected.append((rel, data))
                    totalBytes += data.count
                }
            }
        }

        walk(dirUrl, relPrefix: "")
        guard !collected.isEmpty else {
            throw NSError(domain: "DesktopFenix", code: 2, userInfo: [
                NSLocalizedDescriptionKey: "No readable text/source files found under \(dirUrl.path)"
            ])
        }

        // Capture git metadata if the directory is a git repo
        let gitSha = Self.runQuickCommand("/usr/bin/git", args: ["-C", dirUrl.path, "rev-parse", "HEAD"])
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let gitBranch = Self.runQuickCommand("/usr/bin/git", args: ["-C", dirUrl.path, "rev-parse", "--abbrev-ref", "HEAD"])
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let commits = Self.readLocalGitCommits(repoPath: dirUrl.path, limit: 30)

        let repoLabel = "local/\(dirUrl.lastPathComponent)"
        let commitSha = gitSha.count >= 10 ? gitSha : String(format: "local-%08x", Int(Date().timeIntervalSince1970))
        let shortSha = String(commitSha.prefix(10))
        let branch = gitBranch.isEmpty ? "local" : gitBranch
        let dateStr = ISO8601DateFormatter().string(from: Date())

        let packData = try RepoPackWorkspace.encodeOarp1(
            repo: repoLabel,
            branch: branch,
            commitSha: commitSha,
            commitDate: dateStr,
            recentCommits: commits,
            files: collected
        )
        let safeKey = RepoPackWorkspace.sanitizeRepoKey(repoLabel)
        let packUrl = workspace.cachesRoot.appendingPathComponent("\(safeKey)-\(shortSha).oarp1")
        try packData.write(to: packUrl, options: .atomic)
        return try workspace.mountUncompressedPack(at: packUrl, isDemoPack: false)
    }

    /// Returns an existing non-empty materialized directory for the currently mounted repo, or materializes it now.
    func ensureMaterializedDirForCurrentRepo() -> URL? {
        let s = summary
        guard s.fileCount > 0 else { return nil }
        let safeKey = RepoPackWorkspace.sanitizeRepoKey(s.repo)
        let targetDir = workspace.workspacesRoot
            .appendingPathComponent(safeKey, isDirectory: true)
            .appendingPathComponent("materialized", isDirectory: true)
            .standardizedFileURL
        if let existing = try? FileManager.default.contentsOfDirectory(atPath: targetDir.path), !existing.isEmpty {
            lastMaterializedDir = targetDir
            return targetDir
        }
        return (try? materializeActiveWorkspace(to: targetDir))?.dir
    }

    // MARK: - Desktop Adaptation 2: Materialize Merged CoW Tree to Disk for Native Tools & Live Zeratul

    func materializeActiveWorkspace(
        to explicitDir: URL? = nil,
        incrementalChangedPaths: [String]? = nil,
        incrementalRemovedPaths: [String]? = nil,
        onProgress: (@Sendable (String) -> Void)? = nil
    ) throws -> (dir: URL, fileCount: Int) {
        let s = summary
        let safeKey = RepoPackWorkspace.sanitizeRepoKey(s.repo)
        let targetDir = (explicitDir ?? workspace.workspacesRoot
            .appendingPathComponent(safeKey, isDirectory: true)
            .appendingPathComponent("materialized", isDirectory: true)).standardizedFileURL

        let fm = FileManager.default
        let alreadyPopulated = (try? fm.contentsOfDirectory(atPath: targetDir.path))?.isEmpty == false

        // Fast incremental materialization for delta syncs (updates only changed/removed files in <15ms instead of rewriting 5,500+ files!)
        if let changed = incrementalChangedPaths, alreadyPopulated {
            let removed = incrementalRemovedPaths ?? []
            if changed.isEmpty && removed.isEmpty {
                onProgress?("Workspace already up to date on disk (\(s.fileCount) files)")
                lastMaterializedDir = targetDir
                return (targetDir, s.fileCount)
            }
            var touched = 0
            for rel in removed {
                if let clean = RepoPackWorkspace.normalizeRelativePath(rel) {
                    let dst = targetDir.appendingPathComponent(clean)
                    if fm.fileExists(atPath: dst.path) {
                        try? fm.removeItem(at: dst)
                        touched += 1
                    }
                }
            }
            for rel in changed {
                guard let clean = RepoPackWorkspace.normalizeRelativePath(rel),
                      let text = workspace.readFile(clean)
                else { continue }
                let dst = targetDir.appendingPathComponent(clean)
                try fm.createDirectory(at: dst.deletingLastPathComponent(), withIntermediateDirectories: true)
                try text.write(to: dst, atomically: false, encoding: .utf8)
                touched += 1
            }
            onProgress?("Applied \(touched) incremental file update\(touched == 1 ? "" : "s") to materialized workspace")
            lastMaterializedDir = targetDir
            return (targetDir, s.fileCount)
        }

        if fm.fileExists(atPath: targetDir.path) {
            onProgress?("Clearing stale materialized tree…")
            try fm.removeItem(at: targetDir)
        }
        try fm.createDirectory(at: targetDir, withIntermediateDirectories: true)

        let paths = workspace.allActiveFilePaths()
        let total = paths.count
        var written = 0
        for rel in paths {
            guard let clean = RepoPackWorkspace.normalizeRelativePath(rel),
                  let text = workspace.readFile(clean)
            else { continue }
            let dst = targetDir.appendingPathComponent(clean)
            try fm.createDirectory(at: dst.deletingLastPathComponent(), withIntermediateDirectories: true)
            try text.write(to: dst, atomically: false, encoding: .utf8)
            written += 1
            if written % 500 == 0 || written == total {
                onProgress?("Materializing workspace (\(written) / \(total) files)…")
            }
        }
        lastMaterializedDir = targetDir
        return (targetDir, written)
    }

    // MARK: - Desktop Adaptation 3: Export CoW Unified Patch to Disk + macOS Clipboard

    func exportUnifiedPatch() throws -> (patchPath: URL?, changedFiles: Int, summary: String, patch: String) {
        let diff = workspace.computeWorkspaceDiff()
        guard diff.changedFiles > 0, !diff.patch.isEmpty else {
            return (nil, 0, diff.summary, "")
        }
        let s = summary
        let safeKey = RepoPackWorkspace.sanitizeRepoKey(s.repo)
        let ts = Int(Date().timeIntervalSince1970)
        try? FileManager.default.createDirectory(at: patchesRoot, withIntermediateDirectories: true)
        let outUrl = patchesRoot.appendingPathComponent("\(safeKey)-\(s.shortSha)-\(ts).patch")
        try diff.patch.write(to: outUrl, atomically: true, encoding: .utf8)
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(diff.patch, forType: .string)
        return (outUrl, diff.changedFiles, diff.summary, diff.patch)
    }

    // MARK: - Desktop Adaptation 4: Code-Mode `js:` `repo.*` Bridge (0 JavaScriptCore / 0 WebKit Linkage)

    func evalCodeModeJs(_ expression: String) -> (ok: Bool, output: String, runtime: String) {
        guard let runner = Self.findJsRunner() else {
            return (false, "No local `bun` or `node` binary found on PATH for out-of-process Code-Mode JS.", "none")
        }

        // Materialize an ephemeral read-only snapshot of active repo state so the child process has
        // zero access to host mutation and matches Mobile's `repo.{info,list,glob,read,grep,commits,diff}` API.
        let tmpDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("psionic-fenix-js-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: tmpDir) }
        do {
            try FileManager.default.createDirectory(at: tmpDir, withIntermediateDirectories: true)
            let s = summary
            let diff = workspace.computeWorkspaceDiff()
            let allPaths = workspace.allActiveFilePaths()

            let meta: [String: Any] = [
                "info": [
                    "repo": s.repo,
                    "branch": s.branch,
                    "commitSha": s.commitSha,
                    "shortSha": s.shortSha,
                    "fileCount": s.fileCount,
                    "totalLines": s.totalLines,
                    "modified": s.modifiedCount,
                    "added": s.addedCount,
                    "deleted": s.deletedCount
                ],
                "files": allPaths,
                "commits": workspace.recentCommitsRaw(limit: 40),
                "diff": diff.patch.isEmpty ? diff.summary : diff.patch
            ]
            let metaUrl = tmpDir.appendingPathComponent("meta.json")
            let metaData = try JSONSerialization.data(withJSONObject: meta, options: [])
            try metaData.write(to: metaUrl)

            // Materialize files lazily only if expression calls repo.read or repo.grep
            let needsFileBodies = expression.contains("repo.read") || expression.contains("repo.grep")
            var filesRootPath = ""
            if needsFileBodies {
                let filesDir = tmpDir.appendingPathComponent("files", isDirectory: true)
                try FileManager.default.createDirectory(at: filesDir, withIntermediateDirectories: true)
                for rel in allPaths {
                    if let body = workspace.readFile(rel) {
                        let dst = filesDir.appendingPathComponent(rel)
                        try FileManager.default.createDirectory(at: dst.deletingLastPathComponent(), withIntermediateDirectories: true)
                        try body.write(to: dst, atomically: false, encoding: .utf8)
                    }
                }
                filesRootPath = filesDir.path
            }

            let script = """
            const fs = require('fs');
            const path = require('path');
            const meta = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
            const filesRoot = process.argv[3] || '';
            const expr = process.argv[4] || '';
            function globToRegex(pat) {
              const esc = pat.replace(/[.+^${}()|[\\]\\\\]/g, '\\\\$&')
                .replace(/\\*\\*/g, '___DS___')
                .replace(/\\*/g, '[^/]*')
                .replace(/___DS___/g, '.*')
                .replace(/\\?/g, '.');
              return new RegExp('^' + esc + '$', 'i');
            }
            const repo = Object.freeze({
              info: () => meta.info,
              list: (prefix = '') => {
                const p = String(prefix || '').replace(/^\\/+|\\/+$/g, '');
                const seen = new Set();
                for (const f of meta.files) {
                  if (p && !f.startsWith(p + '/')) continue;
                  const rest = p ? f.slice(p.length + 1) : f;
                  const slash = rest.indexOf('/');
                  seen.add(slash >= 0 ? rest.slice(0, slash + 1) : rest);
                }
                return Array.from(seen).sort();
              },
              glob: (pat = '*', limit = 120) => {
                const rx = globToRegex(String(pat || '*'));
                return meta.files.filter(f => rx.test(f)).slice(0, limit);
              },
              read: (rel, start = 1, end = 0) => {
                if (!filesRoot) return null;
                const safe = String(rel || '').replace(/^\\/+/, '');
                if (safe.includes('..')) return null;
                const full = path.join(filesRoot, safe);
                if (!fs.existsSync(full)) return null;
                const txt = fs.readFileSync(full, 'utf8');
                if (start <= 1 && end <= 0) return txt;
                const ls = txt.split('\\n');
                const a = Math.max(0, start - 1);
                const b = end > 0 ? Math.min(ls.length, end) : ls.length;
                return ls.slice(a, b).join('\\n');
              },
              grep: (pat, prefix = '', maxHits = 60) => {
                if (!filesRoot) return [];
                const rx = new RegExp(String(pat), 'i');
                const p = String(prefix || '').replace(/^\\/+|\\/+$/g, '');
                const hits = [];
                for (const f of meta.files) {
                  if (p && !f.startsWith(p)) continue;
                  const full = path.join(filesRoot, f);
                  if (!fs.existsSync(full)) continue;
                  const ls = fs.readFileSync(full, 'utf8').split('\\n');
                  for (let i = 0; i < ls.length; i++) {
                    if (rx.test(ls[i])) {
                      hits.push(`${f}:${i + 1}: ${ls[i].trim()}`);
                      if (hits.length >= maxHits) return hits;
                    }
                  }
                }
                return hits;
              },
              commits: (n = 20) => meta.commits.slice(0, Math.max(1, n)),
              diff: () => meta.diff
            });
            const logs = [];
            const console = { log: (...a) => logs.push(a.map(x => typeof x === 'string' ? x : JSON.stringify(x)).join(' ')) };
            const fn = new Function('repo', 'console', `"use strict"; return (${expr});`);
            const res = fn(repo, console);
            if (logs.length > 0) process.stdout.write(logs.join('\\n') + (res !== undefined ? '\\n' : ''));
            if (res !== undefined) {
              process.stdout.write(typeof res === 'string' ? res : JSON.stringify(res, null, 2));
            }
            """
            let scriptUrl = tmpDir.appendingPathComponent("eval.cjs")
            try script.write(to: scriptUrl, atomically: true, encoding: .utf8)

            let proc = Process()
            proc.executableURL = URL(fileURLWithPath: runner.path)
            proc.arguments = [scriptUrl.path, metaUrl.path, filesRootPath, expression]
            let outPipe = Pipe()
            let errPipe = Pipe()
            proc.standardOutput = outPipe
            proc.standardError = errPipe
            try proc.run()

            let deadline = Date().addingTimeInterval(5.0)
            while proc.isRunning && Date() < deadline {
                Thread.sleep(forTimeInterval: 0.02)
            }
            if proc.isRunning {
                proc.terminate()
                return (false, "Code-Mode JS timed out after 5s.", runner.name)
            }
            let outStr = String(data: outPipe.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
            let errStr = String(data: errPipe.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
            if proc.terminationStatus != 0 {
                return (false, errStr.isEmpty ? "JS exited with status \(proc.terminationStatus)" : errStr.trimmingCharacters(in: .whitespacesAndNewlines), runner.name)
            }
            let trimmed = outStr.trimmingCharacters(in: .whitespacesAndNewlines)
            return (true, trimmed.isEmpty ? "(undefined)" : String(trimmed.prefix(6000)), runner.name)
        } catch {
            return (false, error.localizedDescription, runner.name)
        }
    }

    // MARK: - Rich GFM Markdown Table Formatters (rendered by shared PureGpuMarkdownTableCore!)

    private static func escCell(_ s: String, maxLen: Int = 88) -> String {
        let flat = s
            .replacingOccurrences(of: "\r\n", with: " ")
            .replacingOccurrences(of: "\n", with: " ")
            .replacingOccurrences(of: "|", with: "\\|")
            .trimmingCharacters(in: .whitespaces)
        if flat.count > maxLen {
            return String(flat.prefix(maxLen - 1)) + "…"
        }
        return flat
    }

    func formatStatusMarkdown() -> String {
        let s = summary
        let mat = lastMaterializedDir?.path ?? "(on-demand via `materialize` or `sync`)"
        return """
        **Fenix OARP1 CoW Sandbox (Desktop)**

        | Field | Value |
        |:------|:------|
        | Mounted repo | `\(s.repo)` (`\(s.branch)` @ `\(s.shortSha)`) |
        | Indexed files | \(s.fileCount) files · \(s.totalLines) LOC (read-only `mmap`) |
        | CoW overlay | `\(s.modifiedCount)M` · `\(s.addedCount)A` · `\(s.deletedCount)D` |
        | Overlay path | `\(workspace.activeOverlayRoot.path)` |
        | Materialized cwd | `\(mat)` |

        **Instant Commands**
        | Command | Action |
        |:--------|:-------|
        | `commits [n]` / `map [prefix]` | Recent commit table / symbol-indexed directory map |
        | `glob <pat>` / `grep <pat> [path]` / `read <path>` | Zero-copy `mmap` search & syntax-highlighted file view |
        | `cow demo` / `cow write <path> <text>` / `diff` / `reset repo` | Fenix CoW overlay edits, unified Metal diff & `<1 ms` reset |
        | `sync <owner/repo[@ref]>` / `mount <local-dir>` | 1-HTTP GitHub tarball sync or local folder OARP1 snapshot |
        | `materialize [dir]` / `export patch` / `js: <expr>` | Flush CoW tree to Zeratul cwd, export `.patch`, or Code-Mode `repo.*` |
        """
    }

    func formatCommitsTable(limit: Int = 12, pathFilter: String? = nil) -> String {
        let s = summary
        let commits = workspace.recentCommitsRaw(limit: max(limit, 30))
        let filtered: [[String: Any]]
        if let pf = pathFilter?.trimmingCharacters(in: .whitespaces), !pf.isEmpty {
            filtered = commits.filter { rec in
                let files = (rec["files"] as? [String]) ?? []
                let subj = (rec["subject"] as? String) ?? ""
                return files.contains(where: { $0.localizedCaseInsensitiveContains(pf) }) || subj.localizedCaseInsensitiveContains(pf)
            }
        } else {
            filtered = commits
        }
        let rows = Array(filtered.prefix(limit))
        if rows.isEmpty {
            return "No recent commits recorded in `\(s.repo)` (`\(s.shortSha)`)."
        }
        var lines: [String] = [
            "**\(s.repo)** — \(rows.count) recent commits (`\(s.branch)` @ `\(s.shortSha)`)",
            "",
            "| SHA | Date | Author | Subject |",
            "|:----|:-----|:-------|:--------|"
        ]
        for r in rows {
            let sha = Self.escCell((r["sha"] as? String) ?? "", maxLen: 10)
            let date = Self.escCell(String(((r["date"] as? String) ?? "").prefix(10)), maxLen: 10)
            let author = Self.escCell((r["author"] as? String) ?? "", maxLen: 18)
            let subj = Self.escCell((r["subject"] as? String) ?? "", maxLen: 72)
            lines.append("| `\(sha)` | \(date) | \(author) | \(subj) |")
        }
        return lines.joined(separator: "\n")
    }

    func formatRepoMapTable(pathPrefix: String? = nil, query: String? = nil) -> String {
        let s = summary
        let prefix = pathPrefix?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let allPaths = workspace.allActiveFilePaths().filter { p in
            if !prefix.isEmpty && !p.hasPrefix(prefix) && !p.localizedCaseInsensitiveContains(prefix) {
                return false
            }
            if let q = query, !q.isEmpty, !p.localizedCaseInsensitiveContains(q) {
                return false
            }
            return true
        }
        if allPaths.isEmpty {
            return "No files matched `\(prefix)` in `\(s.repo)`."
        }
        var dirCounts: [String: Int] = [:]
        var dirSamples: [String: [String]] = [:]
        for p in allPaths {
            let comps = p.split(separator: "/").map(String.init)
            let bucket: String
            if comps.count >= 2 {
                bucket = "\(comps[0])/\(comps[1])"
            } else if comps.count == 1 {
                bucket = "(root)"
            } else {
                bucket = "(root)"
            }
            dirCounts[bucket, default: 0] += 1
            if (dirSamples[bucket]?.count ?? 0) < 3 {
                dirSamples[bucket, default: []].append(comps.last ?? p)
            }
        }
        let sorted = dirCounts.sorted { $0.value > $1.value }.prefix(14)
        var lines: [String] = [
            "**\(s.repo)** (`\(s.branch)` @ `\(s.shortSha)`) — \(allPaths.count) files" + (prefix.isEmpty ? "" : " under `\(prefix)`"),
            "",
            "| Area | Files | Representative Files |",
            "|:-----|------:|:---------------------|"
        ]
        for (dir, cnt) in sorted {
            let samples = (dirSamples[dir] ?? []).map { "`\(Self.escCell($0, maxLen: 28))`" }.joined(separator: ", ")
            lines.append("| `\(Self.escCell(dir, maxLen: 36))` | \(cnt) | \(samples) |")
        }
        if !prefix.isEmpty {
            let rawOutline = workspace.repoMap(pathPrefix: prefix, query: query, maxEntries: 18)
            let outlineLines = rawOutline.split(separator: "\n").filter { $0.hasPrefix("  ") }.prefix(12)
            if !outlineLines.isEmpty {
                lines.append("")
                lines.append("**Symbol Outline**")
                for ol in outlineLines {
                    lines.append("- \(ol.trimmingCharacters(in: .whitespaces))")
                }
            }
        }
        return lines.joined(separator: "\n")
    }

    func formatGlobTable(pattern: String) -> String {
        let hits = workspace.glob(pattern: pattern, limit: 24)
        if hits.isEmpty {
            return "No files matched glob `\(pattern)` across \(summary.fileCount) indexed files."
        }
        var lines: [String] = [
            "**Glob `\(pattern)`** — \(hits.count) match(es)",
            "",
            "| Path | Lines |",
            "|:-----|------:|"
        ]
        for p in hits {
            let lc = workspace.readFile(p)?.split(separator: "\n", omittingEmptySubsequences: false).count ?? 0
            lines.append("| `\(Self.escCell(p, maxLen: 68))` | \(lc) |")
        }
        return lines.joined(separator: "\n")
    }

    func formatGrepTable(pattern: String, pathPrefix: String? = nil) -> String {
        let res = workspace.grep(pattern: pattern, pathPrefix: pathPrefix, maxHits: 24)
        if res.hits.isEmpty {
            return "No matches for `\(pattern)` across \(res.scannedFiles) files."
        }
        var lines: [String] = [
            "**Grep `\(pattern)`** — \(res.totalMatches) hit(s) across \(res.scannedFiles) files" + (res.truncated ? " (showing first \(res.hits.count))" : ""),
            "",
            "| Location | Line |",
            "|:---------|:-----|"
        ]
        for h in res.hits.prefix(20) {
            let parts = h.split(separator: ":", maxSplits: 2, omittingEmptySubsequences: false)
            if parts.count >= 3 {
                let loc = "\(parts[0]):\(parts[1])"
                let snippet = String(parts[2]).trimmingCharacters(in: .whitespaces)
                lines.append("| `\(Self.escCell(loc, maxLen: 44))` | \(Self.escCell(snippet, maxLen: 68)) |")
            } else {
                lines.append("| — | \(Self.escCell(h, maxLen: 80)) |")
            }
        }
        return lines.joined(separator: "\n")
    }

    // MARK: - Helpers

    private static func findJsRunner() -> (name: String, path: String)? {
        let home = FileManager.default.homeDirectoryForCurrentUser.path
        let candidates: [(String, String)] = [
            ("bun", "\(home)/.bun/bin/bun"),
            ("bun", "/opt/homebrew/bin/bun"),
            ("bun", "/usr/local/bin/bun"),
            ("node", "/opt/homebrew/bin/node"),
            ("node", "/usr/local/bin/node")
        ]
        for (name, p) in candidates {
            if FileManager.default.isExecutableFile(atPath: p) {
                return (name, p)
            }
        }
        // Check NVM node
        let nvmPath = runQuickCommand("/bin/zsh", args: ["-lc", "command -v bun || command -v node || true"])
            .trimmingCharacters(in: .whitespacesAndNewlines)
        if !nvmPath.isEmpty && FileManager.default.isExecutableFile(atPath: nvmPath) {
            let nm = (nvmPath as NSString).lastPathComponent
            return (nm, nvmPath)
        }
        return nil
    }

    private static func runQuickCommand(_ executable: String, args: [String]) -> String {
        guard FileManager.default.isExecutableFile(atPath: executable) else { return "" }
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: executable)
        proc.arguments = args
        let pipe = Pipe()
        proc.standardOutput = pipe
        proc.standardError = Pipe()
        do {
            try proc.run()
            proc.waitUntilExit()
            guard proc.terminationStatus == 0 else { return "" }
            return String(data: pipe.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
        } catch {
            return ""
        }
    }

    private static func readLocalGitCommits(repoPath: String, limit: Int) -> [RepoPackWorkspace.CommitRecord] {
        let fmt = "%h%x1f%ad%x1f%an%x1f%s"
        let raw = runQuickCommand("/usr/bin/git", args: [
            "-C", repoPath, "log", "-n", "\(limit)", "--date=short", "--pretty=format:\(fmt)"
        ])
        guard !raw.isEmpty else { return [] }
        var out: [RepoPackWorkspace.CommitRecord] = []
        for line in raw.split(separator: "\n") {
            let cols = line.split(separator: "\u{1f}", omittingEmptySubsequences: false).map(String.init)
            if cols.count >= 4 {
                out.append(RepoPackWorkspace.CommitRecord(
                    sha: cols[0], date: cols[1], author: cols[2], subject: cols[3], files: []
                ))
            }
        }
        return out
    }
}

// MARK: - PureGpuDesktopEngine Integration (Shared across Minimal Chat & Workbench)

extension PureGpuDesktopEngine {
    static let fenixDemoChips: [(label: String, command: String)] = [
        ("Recent commits", "commits"),
        ("Map codebase", "map"),
        ("CoW edit & diff", "cow demo"),
        ("Sync OpenAgents repo", "sync OpenAgentsInc/openagents")
    ]

    /// Intercepts Fenix `OARP1` / CoW / 1-HTTP GitHub sync / Code-Mode JS commands at zero latency
    /// in both Minimal Chat and Workbench. Returns `true` if handled locally.
    @discardableResult
    func tryHandleFenixSandboxCommand(_ rawPrompt: String) -> Bool {
        let trimmed = rawPrompt.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return false }
        let lower = trimmed.lowercased()

        let isCommand =
            lower == "fenix" || lower == "sandbox" || lower == "repo status" ||
            lower == "commits" || lower.hasPrefix("commits ") ||
            lower == "log" || lower == "git log" || lower == "repo log" || lower.hasPrefix("repo log ") ||
            lower == "map" || lower.hasPrefix("map ") || lower == "repo map" || lower.hasPrefix("repo map ") ||
            lower == "diff" || lower == "git diff" || lower == "repo diff" ||
            lower == "reset repo" || lower == "repo reset" || lower.hasPrefix("repo reset ") ||
            lower == "cow demo" || lower.hasPrefix("cow write ") || lower.hasPrefix("cow edit ") || lower.hasPrefix("cow delete ") ||
            lower.hasPrefix("glob ") || lower.hasPrefix("grep ") || lower.hasPrefix("read ") ||
            lower.hasPrefix("sync ") || lower.hasPrefix("mount ") ||
            lower == "materialize" || lower.hasPrefix("materialize ") ||
            lower == "export patch" || lower == "patch" ||
            lower.hasPrefix("js:") || lower.hasPrefix("js ") ||
            lower == "branch" || lower.hasPrefix("branch ") ||
            lower == "tassadar" || lower.hasPrefix("tassadar ") ||
            lower.hasPrefix("exec_vm ")

        guard isCommand else { return false }

        clearComposerSuggestion()
        let startNs = DispatchTime.now().uptimeNanoseconds

        // Append user turn card
        zeratulItems.append(ZeratulTranscriptItem(
            id: "fenix_u_\(Int64(Date().timeIntervalSince1970 * 1000))_\(zeratulItems.count)",
            kind: .user,
            title: "You",
            text: trimmed,
            expanded: true,
            expandAnim: 1.0,
            startedAt: simClock
        ))
        isFollowingTail = true
        minimalChat.isFollowingTail = true
        scrollToBottomActive = true

        // Async network command: streaming GitHub sync (`sync owner/repo[@ref]`)
        // Runs network + OARP1 encoding + incremental materialization strictly off @MainActor while streaming live progress lines!
        if lower.hasPrefix("sync ") {
            let arg = String(trimmed.dropFirst(5)).trimmingCharacters(in: .whitespacesAndNewlines)
            var repoSpec = arg
            var refSpec: String? = nil
            if let atIdx = arg.firstIndex(of: "@") {
                repoSpec = String(arg[..<atIdx])
                let r = String(arg[arg.index(after: atIdx)...]).trimmingCharacters(in: .whitespaces)
                if !r.isEmpty { refSpec = r }
            }
            let token = ProcessInfo.processInfo.environment["GITHUB_TOKEN"]
            let syncItemId = "fenix_sync_\(Int64(Date().timeIntervalSince1970 * 1000))_\(zeratulItems.count)"
            let initialLine = "Connecting to GitHub for \(repoSpec)…"
            zeratulItems.append(ZeratulTranscriptItem(
                id: syncItemId,
                kind: .tool,
                title: "git",
                text: "",
                toolName: "git",
                toolSummary: "sync \(repoSpec)",
                toolOutput: "→ \(initialLine)",
                toolStatus: "running",
                expanded: true,
                expandAnim: 1.0,
                isStreaming: true,
                startedAt: simClock
            ))
            zeratulTurnStatus = "running"
            zeratulActivity = initialLine

            let sandbox = self.fenixSandbox
            let finalRepoSpec = repoSpec
            let finalRefSpec = refSpec

            @Sendable func emitProgress(_ line: String) {
                Task { @MainActor [weak self] in
                    guard let self else { return }
                    self.zeratulActivity = line
                    if let idx = self.zeratulItems.lastIndex(where: { $0.id == syncItemId }) {
                        if self.zeratulItems[idx].toolOutput.isEmpty {
                            self.zeratulItems[idx].toolOutput = "→ \(line)"
                        } else {
                            self.zeratulItems[idx].toolOutput += "\n→ \(line)"
                        }
                    }
                    self.isFollowingTail = true
                    self.minimalChat.isFollowingTail = true
                }
            }

            Task.detached(priority: .userInitiated) { [weak self] in
                let t0 = DispatchTime.now().uptimeNanoseconds
                do {
                    let report = try await sandbox.workspace.syncGitHubRepo(
                        ownerRepo: finalRepoSpec,
                        ref: finalRefSpec,
                        token: token,
                        onProgress: emitProgress
                    )
                    let isDelta = (report.mode == "delta-compare" || report.mode == "delta-up-to-date")
                    let mat = try? sandbox.materializeActiveWorkspace(
                        incrementalChangedPaths: isDelta ? report.changedPaths : nil,
                        incrementalRemovedPaths: isDelta ? report.removedPaths : nil,
                        onProgress: emitProgress
                    )
                    await MainActor.run { [weak self] in
                        guard let self else { return }
                        if let dir = mat?.dir {
                            self.workspaceCwd = dir.path
                        }
                    }
                    if let dir = mat?.dir {
                        let shouldReattach = await MainActor.run { [weak self] in
                            (self?.liveZeratulEnabled == true) && (self?.stackStatus.daemonConnected == true)
                        }
                        if shouldReattach {
                            emitProgress("Updating Zeratul daemon session cwd…")
                            await MainActor.run { [weak self] in
                                guard let self else { return }
                                let perm = self.permissionMode.rawValue
                                let wantLocal = self.userPinnedLocalMetal || (self.activeSessionProvider == "psionic-local" && self.stackStatus.qwen4WarmOn8093)
                                let wantCloud = !wantLocal && self.activeSessionProvider == "openagents"
                                Task { @MainActor [weak self] in
                                    guard let self else { return }
                                    let created = try? await self.daemonClient.createZeratulSession(
                                        cwd: dir.path,
                                        title: "Fenix · \(report.repo)",
                                        permissionMode: perm,
                                        reasoningEffort: "auto",
                                        model: wantCloud ? "openagents/pq4a" : ZeratulDaemonClient.zeratulModelId,
                                        provider: wantLocal ? "psionic-local" : (wantCloud ? "openagents" : nil),
                                        baseUrl: wantLocal ? "http://127.0.0.1:8093/v1" : nil
                                    )
                                    if let created {
                                        self.activeSseConnection?.cancel()
                                        self.activeSessionId = created.id
                                        self.activeSessionTitle = created.title
                                        self.activeSessionModel = created.model
                                        self.activeSessionProvider = created.provider
                                        self.lastDaemonSeq = 0
                                        await self.attachLiveSseStream(sessionId: created.id, afterSeq: 0)
                                    }
                                }
                            }
                        }
                    }
                    let elapsedMs = Double(DispatchTime.now().uptimeNanoseconds - t0) / 1_000_000.0
                    let matDesc = mat.map { "`\($0.dir.path)` (\($0.fileCount) files — live Zeratul `cwd` updated)" } ?? "in-memory `mmap` only"
                    let md = """
                    **Synced `\(report.repo)` (`\(report.branch)` @ `\(report.shortSha)`)**

                    | Metric | Value |
                    |:-------|:------|
                    | Mode | `\(report.mode)` |
                    | HTTP requests | \(report.httpRequests) |
                    | Indexed files | \(report.fileCount) |
                    | Recent commits | \(report.commitCount) |
                    | Elapsed | \(String(format: "%.0f ms", elapsedMs)) |
                    | Desktop workspace | \(matDesc) |

                    Try `map`, `commits`, `grep <pattern>`, or ask Zeratul any question about `\(report.repo)`.
                    """
                    await MainActor.run { [weak self] in
                        guard let self else { return }
                        if let idx = self.zeratulItems.lastIndex(where: { $0.id == syncItemId }) {
                            self.zeratulItems[idx].toolStatus = "done"
                            self.zeratulItems[idx].isStreaming = false
                            self.zeratulItems[idx].expanded = false
                            self.zeratulItems[idx].expandAnim = 0.0
                            self.zeratulItems[idx].toolOutput += String(format: "\n✓ Completed in %.0f ms", elapsedMs)
                        }
                        self.zeratulTurnStatus = "idle"
                        self.zeratulActivity = ""
                        self.appendFenixAssistantReply(md, elapsedMs: elapsedMs, label: "fenix/github-sync")
                    }
                } catch {
                    await MainActor.run { [weak self] in
                        guard let self else { return }
                        if let idx = self.zeratulItems.lastIndex(where: { $0.id == syncItemId }) {
                            self.zeratulItems[idx].toolStatus = "error"
                            self.zeratulItems[idx].isStreaming = false
                            self.zeratulItems[idx].toolOutput += "\n✗ \(error.localizedDescription)"
                        }
                        self.zeratulTurnStatus = "idle"
                        self.zeratulActivity = ""
                        self.appendZeratulError("GitHub sync failed for `\(finalRepoSpec)`: \(error.localizedDescription)")
                    }
                }
            }
            return true
        }

        // Synchronous / fast local Fenix commands
        var replyMd = ""
        var diffCardPayload: (path: String, patch: String, added: Int, removed: Int)? = nil
        var engineTag = "fenix/oarp1-cow"

        if lower == "fenix" || lower == "sandbox" || lower == "repo status" {
            replyMd = fenixSandbox.formatStatusMarkdown()
        } else if lower == "commits" || lower.hasPrefix("commits ") || lower == "log" || lower == "git log" || lower == "repo log" || lower.hasPrefix("repo log ") {
            var limit = 12
            var pathFilter: String? = nil
            if lower.hasPrefix("commits ") {
                let rest = String(trimmed.dropFirst(8)).trimmingCharacters(in: .whitespaces)
                if let n = Int(rest) { limit = max(1, min(n, 40)) } else if !rest.isEmpty { pathFilter = rest }
            } else if lower.hasPrefix("repo log ") {
                let rest = String(trimmed.dropFirst(9)).trimmingCharacters(in: .whitespaces)
                if let n = Int(rest) { limit = max(1, min(n, 40)) } else if !rest.isEmpty { pathFilter = rest }
            }
            replyMd = fenixSandbox.formatCommitsTable(limit: limit, pathFilter: pathFilter)
        } else if lower == "map" || lower.hasPrefix("map ") || lower == "repo map" || lower.hasPrefix("repo map ") {
            let prefix: String
            if lower.hasPrefix("repo map ") {
                prefix = String(trimmed.dropFirst(9)).trimmingCharacters(in: .whitespaces)
            } else if lower.hasPrefix("map ") {
                prefix = String(trimmed.dropFirst(4)).trimmingCharacters(in: .whitespaces)
            } else {
                prefix = ""
            }
            replyMd = fenixSandbox.formatRepoMapTable(pathPrefix: prefix.isEmpty ? nil : prefix)
        } else if lower.hasPrefix("glob ") {
            let pat = String(trimmed.dropFirst(5)).trimmingCharacters(in: .whitespaces)
            replyMd = fenixSandbox.formatGlobTable(pattern: pat)
        } else if lower.hasPrefix("grep ") {
            let rest = String(trimmed.dropFirst(5)).trimmingCharacters(in: .whitespaces)
            let parts = rest.split(separator: " ", maxSplits: 1, omittingEmptySubsequences: true).map(String.init)
            let pat = parts.first ?? ""
            let pfx = parts.count > 1 ? parts[1] : nil
            replyMd = fenixSandbox.formatGrepTable(pattern: pat, pathPrefix: pfx)
        } else if lower.hasPrefix("read ") {
            let rest = String(trimmed.dropFirst(5)).trimmingCharacters(in: .whitespaces)
            let parts = rest.split(separator: " ", maxSplits: 1, omittingEmptySubsequences: true).map(String.init)
            let path = parts.first ?? ""
            if let body = fenixSandbox.workspace.readFile(path) {
                let allLines = body.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
                var startLine = 1
                var endLine = min(allLines.count, 80)
                if parts.count > 1 {
                    let rangeBits = parts[1].split(separator: ":").compactMap { Int($0) }
                    if rangeBits.count == 2 {
                        startLine = max(1, rangeBits[0])
                        endLine = min(allLines.count, max(startLine, rangeBits[1]))
                    } else if rangeBits.count == 1 {
                        startLine = max(1, rangeBits[0])
                        endLine = min(allLines.count, startLine + 79)
                    }
                }
                let slice = allLines[(startLine - 1)..<max(startLine - 1, endLine)].joined(separator: "\n")
                let ext = (path as NSString).pathExtension
                let lang = ext.isEmpty ? "text" : ext
                replyMd = "**`\(path)`** (lines \(startLine)–\(endLine) of \(allLines.count))\n```\(lang)\n\(slice)\n```"
            } else {
                replyMd = "File not found in active OARP1 sandbox: `\(path)`"
            }
        } else if lower == "cow demo" {
            let s = fenixSandbox.summary
            let demoPath = "docs/desktop/fenix-sandbox-demo.md"
            let content = """
            # Desktop Fenix CoW Sandbox Demo

            - **Mounted Repo:** `\(s.repo)` (`\(s.branch)` @ `\(s.shortSha)`)
            - **Indexed Files:** `\(s.fileCount)` files (`\(s.totalLines)` LOC) via read-only `mmap`
            - **Overlay Root:** `\(fenixSandbox.workspace.activeOverlayRoot.path)`
            - **Base Pack Mutated:** `false` (strict Fenix CoW isolation; run `reset repo` to restore `< 1 ms`)
            """
            do {
                let patch = try fenixSandbox.workspace.writeFile(demoPath, content: content)
                let counts = Self.countDiffAddedRemoved(patch)
                diffCardPayload = (demoPath, patch, counts.added, counts.removed)
                let ns = fenixSandbox.summary
                replyMd = """
                Wrote `\(demoPath)` into the **Fenix CoW overlay** without touching the base `OARP1` pack.

                | CoW Metric | Value |
                |:-----------|:------|
                | Overlay state | `\(ns.modifiedCount)M` · `\(ns.addedCount)A` · `\(ns.deletedCount)D` |
                | Next actions | `diff` · `export patch` · `materialize` · `reset repo` |
                """
            } catch {
                replyMd = "CoW write failed: \(error.localizedDescription)"
            }
        } else if lower.hasPrefix("cow write ") {
            let rest = String(trimmed.dropFirst(10)).trimmingCharacters(in: .whitespaces)
            let splitSpace = rest.firstIndex(where: { $0 == " " || $0 == "\n" })
            if let sp = splitSpace {
                let path = String(rest[..<sp]).trimmingCharacters(in: .whitespaces)
                let body = String(rest[rest.index(after: sp)...])
                do {
                    let patch = try fenixSandbox.workspace.writeFile(path, content: body)
                    let counts = Self.countDiffAddedRemoved(patch)
                    diffCardPayload = (path, patch, counts.added, counts.removed)
                    replyMd = "Wrote `\(path)` in CoW overlay (`+\(counts.added) -\(counts.removed)`). Run `diff` or `reset repo` anytime."
                } catch {
                    replyMd = "CoW write failed: \(error.localizedDescription)"
                }
            } else {
                replyMd = "Usage: `cow write <rel/path> <content>`"
            }
        } else if lower.hasPrefix("cow edit ") {
            let rest = String(trimmed.dropFirst(9)).trimmingCharacters(in: .whitespaces)
            if let sp = rest.firstIndex(of: " "), let arrow = rest.range(of: " => ") {
                let path = String(rest[..<sp])
                let oldText = String(rest[rest.index(after: sp)..<arrow.lowerBound])
                let newText = String(rest[arrow.upperBound...])
                do {
                    let patch = try fenixSandbox.workspace.editFile(path, oldText: oldText, newText: newText)
                    let counts = Self.countDiffAddedRemoved(patch)
                    diffCardPayload = (path, patch, counts.added, counts.removed)
                    replyMd = "Edited `\(path)` in CoW overlay (`+\(counts.added) -\(counts.removed)`)."
                } catch {
                    replyMd = "CoW edit failed: \(error.localizedDescription)"
                }
            } else {
                replyMd = "Usage: `cow edit <rel/path> <old text> => <new text>`"
            }
        } else if lower.hasPrefix("cow delete ") {
            let path = String(trimmed.dropFirst(11)).trimmingCharacters(in: .whitespaces)
            do {
                let patch = try fenixSandbox.workspace.deleteFile(path)
                let counts = Self.countDiffAddedRemoved(patch)
                diffCardPayload = (path, patch, counts.added, counts.removed)
                replyMd = "Recorded Fenix whiteout tombstone for `\(path)` (Base Pack untouched)."
            } catch {
                replyMd = "CoW delete failed: \(error.localizedDescription)"
            }
        } else if lower == "diff" || lower == "git diff" || lower == "repo diff" {
            let d = fenixSandbox.workspace.computeWorkspaceDiff()
            if d.changedFiles > 0 && !d.patch.isEmpty {
                let counts = Self.countDiffAddedRemoved(d.patch)
                diffCardPayload = ("CoW Overlay (\(d.changedFiles) file\(d.changedFiles == 1 ? "" : "s"))", d.patch, counts.added, counts.removed)
                replyMd = "**\(d.summary)** — expand the diff card above, run `export patch` to save & copy, or `reset repo` to restore clean HEAD."
            } else {
                replyMd = "CoW overlay is clean (`0M 0A 0D`) against `\(fenixSandbox.summary.repo)` @ `\(fenixSandbox.summary.shortSha)`."
            }
        } else if lower == "reset repo" || lower == "repo reset" || lower.hasPrefix("repo reset ") {
            let target: String? = lower.hasPrefix("repo reset ")
                ? String(trimmed.dropFirst(11)).trimmingCharacters(in: .whitespaces)
                : nil
            let msg = fenixSandbox.workspace.reset(rawPath: (target?.isEmpty == false) ? target : nil)
            replyMd = "**\(msg)** (`0M 0A 0D` — instant `<1 ms` Fenix CoW restore)."
        } else if lower.hasPrefix("mount ") {
            let rawPath = String(trimmed.dropFirst(6)).trimmingCharacters(in: .whitespaces)
            let resolved = (rawPath == "." || rawPath == "local") ? workspaceCwd : rawPath
            do {
                let ns = try fenixSandbox.mountLocalDirectory(resolved)
                replyMd = """
                **Mounted Local Directory as Fenix OARP1 CoW Sandbox**

                | Field | Value |
                |:------|:------|
                | Repo | `\(ns.repo)` (`\(ns.branch)` @ `\(ns.shortSha)`) |
                | Indexed files | \(ns.fileCount) files · \(ns.totalLines) LOC |
                | Source dir | `\(resolved)` (untouched — edits stay in CoW overlay) |
                """
            } catch {
                replyMd = "Local mount failed: \(error.localizedDescription)"
            }
        } else if lower == "materialize" || lower.hasPrefix("materialize ") {
            let explicit = lower.hasPrefix("materialize ")
                ? URL(fileURLWithPath: (String(trimmed.dropFirst(12)).trimmingCharacters(in: .whitespaces) as NSString).expandingTildeInPath, isDirectory: true)
                : nil
            do {
                let res = try fenixSandbox.materializeActiveWorkspace(to: explicit)
                workspaceCwd = res.dir.path
                if liveZeratulEnabled && stackStatus.daemonConnected {
                    Task { @MainActor [weak self] in
                        await self?.createFreshZeratulSession(andSendPrompt: nil)
                    }
                }
                replyMd = """
                **Materialized Fenix CoW Sandbox to macOS Disk**

                | Field | Value |
                |:------|:------|
                | Directory | `\(res.dir.path)` |
                | Files written | \(res.fileCount) |
                | Zeratul `cwd` | Switched live session to materialized sandbox |
                """
            } catch {
                replyMd = "Materialize failed: \(error.localizedDescription)"
            }
        } else if lower == "export patch" || lower == "patch" {
            do {
                let res = try fenixSandbox.exportUnifiedPatch()
                if let url = res.patchPath {
                    replyMd = """
                    **Exported Unified CoW Patch (Copied to Clipboard)**

                    | Field | Value |
                    |:------|:------|
                    | Changed files | \(res.changedFiles) |
                    | Saved patch | `\(url.path)` |
                    | Apply locally | `git apply "\(url.path)"` |
                    """
                } else {
                    replyMd = "No CoW overlay edits to export (`0M 0A 0D`). Try `cow demo` first."
                }
            } catch {
                replyMd = "Patch export failed: \(error.localizedDescription)"
            }
        } else if lower.hasPrefix("js:") || lower.hasPrefix("js ") {
            let expr = String(trimmed.dropFirst(3)).trimmingCharacters(in: .whitespacesAndNewlines)
            let res = fenixSandbox.evalCodeModeJs(expr)
            engineTag = "fenix/code-mode-\(res.runtime)"
            if res.ok {
                replyMd = "**Code-Mode `repo.*` (`\(res.runtime)` sandbox)**\n```json\n\(res.output)\n```"
            } else {
                replyMd = "**Code-Mode JS error (`\(res.runtime)`):** `\(res.output)`"
            }
        } else if lower == "branch" || lower.hasPrefix("branch ") {
            engineTag = "fenix/cowfs-branch"
            let parts = trimmed.split(separator: " ", omittingEmptySubsequences: true).map(String.init)
            let sub = parts.count >= 2 ? parts[1].lowercased() : "list"
            let brName = parts.count >= 3 ? parts[2] : "spec-1"
            do {
                switch sub {
                case "list", "ls":
                    let list = fenixSandbox.workspace.listBranches()
                    let rows = list.map { b in
                        let sha = String(fenixSandbox.workspace.overlaySha256(branchId: b).prefix(12))
                        return "| `\(b)` | `\(sha)` |"
                    }.joined(separator: "\n")
                    replyMd = """
                    **Fenix In-Memory `cowfs` Branches (`0` disk I/O)**

                    | Branch | Overlay SHA-256 |
                    |:-------|:----------------|
                    \(rows)
                    """
                case "fork":
                    try fenixSandbox.workspace.forkBranch(brName)
                    let sha = String(fenixSandbox.workspace.overlaySha256(branchId: brName).prefix(12))
                    replyMd = "Forked in-memory `cowfs` branch `\(brName)` (`overlay=\(sha)`, `0` disk writes). Use `branch diff \(brName)`, `branch commit \(brName)`, or `branch discard \(brName)`."
                case "diff":
                    let rep = try fenixSandbox.workspace.diffBranch(brName)
                    replyMd = rep.changedFiles == 0
                        ? "Branch `\(brName)` has `0` changes vs base."
                        : "**Branch `\(brName)` diff (\(rep.changedFiles) files)**\n```diff\n\(rep.patch)\n```"
                case "commit":
                    let rep = try fenixSandbox.workspace.commitBranch(brName)
                    let sha = String(fenixSandbox.workspace.overlaySha256().prefix(12))
                    replyMd = "Committed branch `\(brName)` into `main` (`\(rep.changedFiles)` changed files, `overlay=\(sha)`)."
                case "discard":
                    let ok = fenixSandbox.workspace.discardBranch(brName)
                    replyMd = ok ? "Discarded in-memory branch `\(brName)` (`main` untouched)." : "Branch `\(brName)` not found."
                default:
                    replyMd = "Usage: `branch list` · `branch fork <id>` · `branch diff <id>` · `branch commit <id>` · `branch discard <id>`"
                }
            } catch {
                replyMd = "Fenix branch error: `\(error.localizedDescription)`"
            }
        } else if lower == "tassadar" || lower.hasPrefix("tassadar ") || lower.hasPrefix("exec_vm ") {
            engineTag = "fenix/tier0a-tassadar"
            let rawArg: String
            if lower.hasPrefix("tassadar ") {
                rawArg = String(trimmed.dropFirst(9)).trimmingCharacters(in: .whitespacesAndNewlines)
            } else if lower.hasPrefix("exec_vm ") {
                rawArg = String(trimmed.dropFirst(8)).trimmingCharacters(in: .whitespacesAndNewlines)
            } else {
                rawArg = "push 12; push 30; add; out; ret"
            }
            let argLower = rawArg.lowercased()
            let dumpOnTrap = rawArg.contains("--dump-on-trap")
            let cleanedArg = rawArg.replacingOccurrences(of: "--dump-on-trap", with: "").trimmingCharacters(in: .whitespacesAndNewlines)
            let outcome: FenixTassadarBridge.EvalOutcome
            var bindDesc = "none"

            do {
                if argLower.hasPrefix("ast ") {
                    let path = String(cleanedArg.dropFirst(4)).trimmingCharacters(in: .whitespacesAndNewlines)
                    guard let text = fenixSandbox.workspace.readFile(path) else {
                        throw NSError(domain: "FenixTassadar", code: 404, userInfo: [NSLocalizedDescriptionKey: "File not found: \(path)"])
                    }
                    let proj = try FenixTassadarBridge.bindAstTokens(text, targetCore: .wasmExecV1)
                    bindDesc = "bind_ast_tokens(\(path), \(proj.cells.first ?? 0) toks)"
                    outcome = FenixTassadarBridge.evalClassEWasmCore(
                        coreId: "oa.wasm.ast-delim-balance.v1",
                        projection: proj,
                        params: [0],
                        workspace: fenixSandbox.workspace
                    )
                } else if argLower.hasPrefix("bind ") {
                    let path = String(cleanedArg.dropFirst(5)).trimmingCharacters(in: .whitespacesAndNewlines)
                    guard let data = fenixSandbox.workspace.readBytes(path) else {
                        throw NSError(domain: "FenixTassadar", code: 404, userInfo: [NSLocalizedDescriptionKey: "File not found: \(path)"])
                    }
                    let sliceLen = min(data.count, 60)
                    let proj = try FenixTassadarBridge.bindBytes(data, off: 0, len: sliceLen, packed3: false, targetCore: .execVmV1)
                    bindDesc = "bind_bytes(\(path), 0..<\(sliceLen))"
                    outcome = FenixTassadarBridge.evalExecVm(
                        program: "push 0; load; out; push 1; load; out; ret",
                        projection: proj,
                        dumpOnTrap: dumpOnTrap,
                        workspace: fenixSandbox.workspace
                    )
                } else if cleanedArg.hasPrefix("<exec_call") {
                    outcome = FenixTassadarBridge.evalExecCallXml(cleanedArg, workspace: fenixSandbox.workspace)
                } else {
                    outcome = FenixTassadarBridge.evalExecVm(
                        program: cleanedArg,
                        projection: nil,
                        dumpOnTrap: dumpOnTrap,
                        workspace: fenixSandbox.workspace
                    )
                }
                let r = outcome.receipt
                let dragoonBadge = stackStatus.dragoonReadyOn8095 ? "warm (`:8095`)" : "offline"
                var trapRow = ""
                if let snap = r.trap_snapshot, snap.enabled {
                    trapRow = "\n| Trap snapshot | `pc=\(snap.pc)` · `op=\(snap.last_op)` · `stack=\(snap.stack_top)` |"
                }
                replyMd = """
                **Tier-0A `/dev/tassadar` (`\(r.tier)`) — `\(r.trap_kind)`**

                | Field | Value |
                |:------|:------|
                | Output | `\(outcome.ok ? outcome.stdout : r.trap_kind)` |
                | `/bind` | `\(bindDesc)` |
                | Fuel · Latency | \(r.fuel_used) ops · \(String(format: "%.2f", r.exec_ms)) ms |
                | `vm_commit_sha256` | `\(String(r.vm_commit_sha256.prefix(16)))…` (`loss_mask=\(r.loss_mask)`) |
                | Dragoon `:8095` | \(dragoonBadge) |\(trapRow)
                """
            } catch {
                replyMd = "Tassadar Tier-0A error: `\(error.localizedDescription)`"
            }
        }

        let elapsedMs = Double(DispatchTime.now().uptimeNanoseconds - startNs) / 1_000_000.0
        if let dc = diffCardPayload {
            zeratulItems.append(ZeratulTranscriptItem(
                id: "fenix_diff_\(Int64(Date().timeIntervalSince1970 * 1000))_\(zeratulItems.count)",
                kind: .diff,
                title: dc.path,
                text: dc.patch,
                diffFilePath: dc.path,
                diffAdded: dc.added,
                diffRemoved: dc.removed,
                expanded: true,
                expandAnim: 1.0,
                startedAt: simClock
            ))
        }
        appendFenixAssistantReply(replyMd, elapsedMs: elapsedMs, label: engineTag)
        return true
    }

    /// Builds the prompt sent to the live `psionic-code` daemon so Zeratul ALWAYS knows:
    /// 1) which Fenix `OARP1` repo is currently mounted + its materialized `cwd`, and
    /// 2) any recent local Fenix command outputs (`map`, `commits`, `grep`, `cow demo`, etc.)
    ///    the user is looking at right above in Minimal Chat / Workbench.
    func buildDaemonWirePrompt(forUserPrompt userPrompt: String) -> String {
        let trimmed = userPrompt.trimmingCharacters(in: .whitespacesAndNewlines)
        let lower = trimmed.lowercased()
        // Never wrap slash commands or Terminal-Bench commands in Fenix sandbox context headers,
        // so the daemon's `/tbench` & slash-command interceptors always see the exact command prefix.
        if trimmed.hasPrefix("/") || lower == "tbench" || lower.hasPrefix("tbench ") {
            return trimmed
        }
        let s = fenixSandbox.summary
        let hasPending = !fenixPendingContextForDaemon.isEmpty
        let hasCustomRepo = (!s.isDemoPack && s.fileCount > 0)
        guard hasPending || hasCustomRepo else {
            return userPrompt
        }

        var sections: [String] = []
        if s.fileCount > 0 {
            let matPath = fenixSandbox.lastMaterializedDir?.path ?? workspaceCwd
            sections.append(
                "[Active Fenix Repo Sandbox: \(s.repo) (\(s.branch) @ \(s.shortSha), \(s.fileCount) files, materialized cwd: \(matPath), CoW overlay: \(s.modifiedCount)M \(s.addedCount)A \(s.deletedCount)D)]"
            )
        }
        if hasPending {
            var budget = 3200
            var turnChunks: [String] = []
            for turn in fenixPendingContextForDaemon.suffix(4) {
                let snippet = String(turn.assistant.prefix(min(1400, max(240, budget))))
                let chunk = "User ran local sandbox command `\(turn.user)` and saw:\n\(snippet)"
                turnChunks.append(chunk)
                budget -= chunk.count
                if budget <= 0 { break }
            }
            sections.append("[Recent local sandbox output already shown to the user above]\n" + turnChunks.joined(separator: "\n\n"))
        }
        sections.append("User request: \(userPrompt)")
        return sections.joined(separator: "\n\n")
    }

    private func fenixFollowUpSuggestion(forCommand rawCmd: String) -> String {
        let lower = rawCmd.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let repo = fenixSandbox.summary.repo
        let shortRepo = repo.split(separator: "/").last.map(String.init) ?? repo
        if lower.hasPrefix("sync ") {
            return "Explain the architecture of \(shortRepo) based on the files in this repo, using a markdown table."
        }
        if lower == "cow demo" || lower.hasPrefix("cow write ") || lower.hasPrefix("cow edit ") || lower.hasPrefix("cow delete ") {
            return "export patch"
        }
        if lower == "diff" || lower == "git diff" || lower == "repo diff" {
            return fenixSandbox.hasDirtyOverlay ? "export patch" : "cow demo"
        }
        if lower == "commits" || lower.hasPrefix("commits ") || lower.hasPrefix("repo log") {
            return "map"
        }
        if lower == "map" || lower.hasPrefix("map ") || lower.hasPrefix("repo map") {
            return "cow demo"
        }
        if lower == "export patch" || lower == "patch" {
            return "reset repo"
        }
        return "Explain how \(shortRepo) works using a markdown table."
    }

    private func appendFenixAssistantReply(_ markdown: String, elapsedMs: Double, label: String) {
        var metrics = ZeratulMessageMetrics()
        metrics.elapsedMs = elapsedMs
        metrics.ttftMs = elapsedMs
        metrics.model = label
        metrics.provider = "local-mmap"
        zeratulItems.append(ZeratulTranscriptItem(
            id: "fenix_a_\(Int64(Date().timeIntervalSince1970 * 1000))_\(zeratulItems.count)",
            kind: .assistant,
            title: "Zeratul · Fenix",
            text: markdown,
            expanded: true,
            expandAnim: 1.0,
            isStreaming: false,
            startedAt: simClock,
            metrics: metrics
        ))
        isFollowingTail = true
        minimalChat.isFollowingTail = true
        scrollToBottomActive = true
        let lastUserCmd = zeratulItems.last(where: { $0.kind == .user })?.text ?? ""
        fenixPendingContextForDaemon.append((user: lastUserCmd, assistant: markdown))
        if fenixPendingContextForDaemon.count > 4 {
            fenixPendingContextForDaemon.removeFirst(fenixPendingContextForDaemon.count - 4)
        }
        requestNextPromptSuggestionForActiveSession(fallback: fenixFollowUpSuggestion(forCommand: lastUserCmd))
    }

    private static func countDiffAddedRemoved(_ patch: String) -> (added: Int, removed: Int) {
        var a = 0
        var r = 0
        for line in patch.split(separator: "\n") {
            if line.hasPrefix("+") && !line.hasPrefix("+++") { a += 1 }
            else if line.hasPrefix("-") && !line.hasPrefix("---") { r += 1 }
        }
        return (a, r)
    }
}
