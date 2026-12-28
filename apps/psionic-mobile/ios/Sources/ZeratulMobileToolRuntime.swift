import Foundation
import JavaScriptCore
import UIKit

/// App-Store-compliant (`§2.5.2`) on-device iOS tool runtime for Standalone Zeratul.
///
/// Backed by `RepoPackWorkspace` (`OARP1` Zstd-compressed read-only `mmap` base layer +
/// Fenix Copy-on-Write overlay in `Documents/Workspaces/<repoKey>/overlay/` +
/// single-request GitHub tarball & compare delta sync), with automatic fallback to
/// `Documents/Workspaces/default` when no pack is mounted.
///
/// Executes full-repo traversal (`repo_map`, `repo_log`, `list_dir`, `glob`, `grep`, `read`),
/// CoW editing (`write`, `edit`, `delete`, `repo_diff`, `repo_reset`), 1-request GitHub sync
/// (`github_sync`), Code-Mode sandboxed `JavaScriptCore` (`js_eval` with read-only `repo.*` bridge),
/// read-only HTTPS `web_fetch`, and live iOS hardware/ML telemetry with zero subprocesses.
final class ZeratulMobileToolRuntime: @unchecked Sendable {
    struct ToolResult {
        let ok: Bool
        let preview: String
        let content: String
        let filePath: String?
    }

    let workspaceRoot: URL
    let repoWorkspace: RepoPackWorkspace

    init(workspaceRoot: URL? = nil, repoWorkspace: RepoPackWorkspace? = nil) {
        let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first
            ?? URL(fileURLWithPath: NSTemporaryDirectory(), isDirectory: true)
        let root = (workspaceRoot ?? docs.appendingPathComponent("Workspaces/default", isDirectory: true))
            .standardizedFileURL
        try? FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        self.workspaceRoot = root
        self.repoWorkspace = repoWorkspace ?? RepoPackWorkspace(autoMountBundledDemo: workspaceRoot == nil)
        if !self.repoWorkspace.hasMountedPack {
            seedStarterWorkspaceIfEmpty()
        }
    }

    private func seedStarterWorkspaceIfEmpty() {
        let fm = FileManager.default
        let existing = (try? fm.contentsOfDirectory(atPath: workspaceRoot.path)) ?? []
        if !existing.isEmpty { return }

        let readme = """
        # Psionic On-Device Workspace (iOS)

        This sandboxed workspace lives locally on your iPhone/iPad (`Documents/Workspaces/default`).
        Standalone Zeratul can `repo_map`, `repo_log`, `list_dir`, `glob`, `read`, `grep`, `write`, `edit`,
        `delete`, `repo_diff`, `repo_reset`, sync any GitHub repo in 1 HTTP request (`github_sync`),
        run Code-Mode sandboxed `js_eval` (`repo.*`), inspect live hardware telemetry (`device_status`),
        and fetch docs (`web_fetch`).

        Pair a Mac anytime from the Menu (`+ Pair Mac`) to upgrade to 35B local Metal and remote bash/compilers.
        """
        let sampleNotes = """
        # Scratch Notes

        - [x] Standalone Pure-GPU Metal UI active at 120 Hz
        - [x] S1 Zealot 96M local reflex ready (`~11 ms` iPhone Metal)
        - [ ] Pair Mac optionally for full bash/build/test upgrade
        """
        try? readme.write(to: workspaceRoot.appendingPathComponent("README.md"), atomically: true, encoding: .utf8)
        try? sampleNotes.write(to: workspaceRoot.appendingPathComponent("notes.md"), atomically: true, encoding: .utf8)
    }

    /// Confinement guard for fallback directory workspace: resolves `relPath` strictly inside `workspaceRoot`.
    func resolveWorkspacePath(_ relPath: String) -> URL? {
        let clean = relPath.trimmingCharacters(in: .whitespacesAndNewlines)
        let candidate: URL
        if clean.isEmpty || clean == "." || clean == "/" {
            candidate = workspaceRoot
        } else {
            let stripped = clean.hasPrefix("/") ? String(clean.dropFirst()) : clean
            candidate = workspaceRoot.appendingPathComponent(stripped).standardizedFileURL
        }
        let rootPath = workspaceRoot.path.hasSuffix("/") ? workspaceRoot.path : (workspaceRoot.path + "/")
        if candidate.path == workspaceRoot.path || candidate.path.hasPrefix(rootPath) {
            return candidate
        }
        return nil
    }

    /// Single-line compact workspace summary for on-device S2 Qwen3-1.7B (keeps prefill fast).
    func compactWorkspaceContextSummary() -> String {
        guard repoWorkspace.hasMountedPack else {
            return "Workspace: `Documents/Workspaces/default`"
        }
        let s = repoWorkspace.currentSummary()
        return "Repo: `\(s.repo)@\(s.shortSha)` (\(s.fileCount) files, CoW \(s.modifiedCount)M \(s.addedCount)A \(s.deletedCount)D)"
    }

    /// Concise multi-line active repo summary injected into Cloud PQ4A system prompts.
    func workspacePromptContextSummary() -> String {
        guard repoWorkspace.hasMountedPack else {
            let files = workspaceFileNames().prefix(12).joined(separator: ", ")
            return "Active Workspace: `Documents/Workspaces/default` (files: \(files.isEmpty ? "empty" : files))."
        }
        let s = repoWorkspace.currentSummary()
        let topDirs = (repoWorkspace.listDirectory(".") ?? [])
            .filter(\.isDir)
            .prefix(8)
            .map { "\($0.name)/(\($0.size))" }
            .joined(separator: ", ")
        let commits = repoWorkspace.recentCommitsRaw(limit: 3).compactMap { c -> String? in
            guard let sha = c["sha"] as? String, let subj = c["subject"] as? String else { return nil }
            return "\(sha) \(String(subj.prefix(64)))"
        }.joined(separator: " | ")
        return """
        Mounted Repository: `\(s.repo)` @ `\(s.shortSha)` (`\(s.branch)`) · \(s.fileCount) files · \(s.totalLines) lines · CoW overlay: \(s.modifiedCount)M \(s.addedCount)A \(s.deletedCount)D
        Top Directories: \(topDirs)
        Recent Commits: \(commits.isEmpty ? "(none)" : commits)
        Edits are persisted in a safe Copy-on-Write overlay (`repo_diff` shows full unified patch; `repo_reset` restores clean HEAD; `github_sync` refreshes or switches GitHub repos in 1 HTTP request).
        """
    }

    static var openAiToolSchemas: [[String: Any]] {
        [
            [
                "type": "function",
                "function": [
                    "name": "repo_map",
                    "description": "Return a compact directory and pre-indexed symbol map of the mounted repository (or subdirectory / symbol query). Call this first to orient quickly.",
                    "parameters": [
                        "type": "object",
                        "properties": [
                            "path": ["type": "string", "description": "Optional relative subdirectory prefix (e.g. 'apps/psionic-mobile')"],
                            "query": ["type": "string", "description": "Optional case-insensitive path or symbol filter"]
                        ]
                    ]
                ]
            ],
            [
                "type": "function",
                "function": [
                    "name": "repo_log",
                    "description": "Inspect recent git commits bundled in the mounted repository pack (SHA, date, author, subject, touched files).",
                    "parameters": [
                        "type": "object",
                        "properties": [
                            "limit": ["type": "integer", "description": "Maximum commits to return (default 15, max 60)"],
                            "path": ["type": "string", "description": "Optional path or subject substring filter"]
                        ]
                    ]
                ]
            ],
            [
                "type": "function",
                "function": [
                    "name": "list_dir",
                    "description": "List files and subdirectories inside the mounted repository (merged base pack + CoW overlay).",
                    "parameters": [
                        "type": "object",
                        "properties": [
                            "path": ["type": "string", "description": "Relative directory path (default '.')"]
                        ]
                    ]
                ]
            ],
            [
                "type": "function",
                "function": [
                    "name": "glob",
                    "description": "Find files across the entire mounted repository by glob pattern (`**/*.swift`) or fuzzy path query.",
                    "parameters": [
                        "type": "object",
                        "properties": [
                            "pattern": ["type": "string", "description": "Glob pattern or fuzzy path substring"]
                        ],
                        "required": ["pattern"]
                    ]
                ]
            ],
            [
                "type": "function",
                "function": [
                    "name": "read",
                    "description": "Read a UTF-8 file from the mounted repository with optional 1-based line range.",
                    "parameters": [
                        "type": "object",
                        "properties": [
                            "path": ["type": "string", "description": "Relative file path"],
                            "start_line": ["type": "integer", "description": "Optional 1-based start line"],
                            "end_line": ["type": "integer", "description": "Optional 1-based end line"]
                        ],
                        "required": ["path"]
                    ]
                ]
            ],
            [
                "type": "function",
                "function": [
                    "name": "grep",
                    "description": "Search literal text or regex across ALL files in the mounted repository (base + CoW overlay).",
                    "parameters": [
                        "type": "object",
                        "properties": [
                            "pattern": ["type": "string", "description": "Case-insensitive literal or regex pattern"],
                            "path": ["type": "string", "description": "Optional relative subdirectory or file filter"]
                        ],
                        "required": ["pattern"]
                    ]
                ]
            ],
            [
                "type": "function",
                "function": [
                    "name": "write",
                    "description": "Create or overwrite a file in the CoW overlay workspace and return a unified diff.",
                    "parameters": [
                        "type": "object",
                        "properties": [
                            "path": ["type": "string", "description": "Relative file path"],
                            "content": ["type": "string", "description": "Full file contents"]
                        ],
                        "required": ["path", "content"]
                    ]
                ]
            ],
            [
                "type": "function",
                "function": [
                    "name": "edit",
                    "description": "Replace exact text inside an existing file (copy-on-write into overlay) and return a unified diff.",
                    "parameters": [
                        "type": "object",
                        "properties": [
                            "path": ["type": "string", "description": "Relative file path"],
                            "old_text": ["type": "string", "description": "Exact target text to replace"],
                            "new_text": ["type": "string", "description": "Replacement text"]
                        ],
                        "required": ["path", "old_text", "new_text"]
                    ]
                ]
            ],
            [
                "type": "function",
                "function": [
                    "name": "delete",
                    "description": "Delete a file in the CoW overlay (records a whiteout without mutating the immutable base pack).",
                    "parameters": [
                        "type": "object",
                        "properties": [
                            "path": ["type": "string", "description": "Relative file path to delete"]
                        ],
                        "required": ["path"]
                    ]
                ]
            ],
            [
                "type": "function",
                "function": [
                    "name": "repo_diff",
                    "description": "Show all local Copy-on-Write edits (modified, added, deleted files) as unified git diffs against base HEAD.",
                    "parameters": [
                        "type": "object",
                        "properties": [
                            "path": ["type": "string", "description": "Optional relative file or directory filter"]
                        ]
                    ]
                ]
            ],
            [
                "type": "function",
                "function": [
                    "name": "repo_reset",
                    "description": "Reset a single file (or the entire CoW overlay if path is omitted) back to clean base HEAD.",
                    "parameters": [
                        "type": "object",
                        "properties": [
                            "path": ["type": "string", "description": "Optional relative file path; omit to reset entire overlay"]
                        ]
                    ]
                ]
            ],
            [
                "type": "function",
                "function": [
                    "name": "github_sync",
                    "description": "Sync any public GitHub repository into an on-device OARP1 pack in 1 HTTP request (or incremental compare delta if already mounted).",
                    "parameters": [
                        "type": "object",
                        "properties": [
                            "repo": ["type": "string", "description": "GitHub repository in 'owner/repo' format (e.g. 'OpenAgentsInc/openagents')"],
                            "ref": ["type": "string", "description": "Optional branch, tag, or commit SHA (default 'HEAD')"]
                        ],
                        "required": ["repo"]
                    ]
                ]
            ],
            [
                "type": "function",
                "function": [
                    "name": "exec_vm",
                    "description": "Execute deterministic Tier-0A /dev/tassadar Ch. 226 exec-vm-v1 assembly or Class-E F64 safetensors verifier (`oa.wasm.ast-delim-balance.v1`, `oa.wasm.secret-entropy-luhn.v1`, `oa.wasm.conservation-check.v1`, `oa.wasm.diff-hunk-offsets.v1`) with typed `/bind` workspace projections and Ch. 234 `fenix_exec_receipt.v1` (`loss_mask: 0`).",
                    "parameters": [
                        "type": "object",
                        "properties": [
                            "program": ["type": "string", "description": "Ch. 226 exec-vm-v1 program or `<exec_call>` XML"],
                            "task": ["type": "string", "description": "Optional natural-language check delegated to S1.5 Dragoon-Tassadar-300M (`DQ8V0001`) when `program` is omitted"],
                            "core_id": ["type": "string", "description": "Optional Class-E core ID"],
                            "bind_path": ["type": "string", "description": "Optional workspace file path to `/bind`"],
                            "bind_kind": ["type": "string", "description": "Optional `/bind` kind (`bytes`, `packed3`, `diff_hunks`, `ints`, `ast_tokens`, `struct_layout`)"],
                            "branch": ["type": "string", "description": "Optional cowfs branch ID (default 'main')"],
                            "dump_on_trap": ["type": "boolean", "description": "Emit secret-scrubbed TrapSnapshot on trap"]
                        ]
                    ]
                ]
            ],
            [
                "type": "function",
                "function": [
                    "name": "js_eval",
                    "description": "Evaluate sandboxed Code-Mode JavaScript in iOS JavaScriptCore. Exposes read-only `repo` API (`repo.info()`, `repo.list(path)`, `repo.glob(pat)`, `repo.read(path)`, `repo.grep(pat, path)`, `repo.commits(n)`, `repo.diff()`) for multi-file analysis in a single tool call.",
                    "parameters": [
                        "type": "object",
                        "properties": [
                            "code": ["type": "string", "description": "JavaScript expression or program"]
                        ],
                        "required": ["code"]
                    ]
                ]
            ],
            [
                "type": "function",
                "function": [
                    "name": "device_status",
                    "description": "Inspect live iPhone/iPad Jetsam memory headroom, thermal state, S1 Zealot, active mounted repo, and paired Mac status.",
                    "parameters": ["type": "object", "properties": [:]]
                ]
            ],
            [
                "type": "function",
                "function": [
                    "name": "web_fetch",
                    "description": "Fetch a read-only public HTTPS URL and return plain text (max 6 KB).",
                    "parameters": [
                        "type": "object",
                        "properties": [
                            "url": ["type": "string", "description": "HTTPS URL to fetch"]
                        ],
                        "required": ["url"]
                    ]
                ]
            ]
        ]
    }

    func execute(
        name: String,
        arguments: [String: Any],
        pairedHostCount: Int,
        zealotLoaded: Bool,
        activeS2Label: String
    ) async -> ToolResult {
        switch name.lowercased() {
        case "repo_map", "map":
            let rel = (arguments["path"] as? String)
            let query = (arguments["query"] as? String)
            return executeRepoMap(pathPrefix: rel, query: query)
        case "repo_log", "git_log", "log", "commits":
            let limit = (arguments["limit"] as? Int) ?? (arguments["count"] as? Int) ?? 15
            let pathFilter = (arguments["path"] as? String) ?? (arguments["filter"] as? String)
            return executeRepoLog(limit: limit, pathFilter: pathFilter)
        case "repo_diff", "git_diff", "diff":
            let rel = (arguments["path"] as? String)
            return executeRepoDiff(filterPath: rel)
        case "repo_reset", "reset":
            let rel = (arguments["path"] as? String)
            return executeRepoReset(path: rel)
        case "delete", "rm", "delete_file":
            let rel = (arguments["path"] as? String) ?? (arguments["file_path"] as? String) ?? ""
            return executeDelete(relPath: rel)
        case "github_sync", "sync_repo", "sync":
            let repo = (arguments["repo"] as? String) ?? (arguments["repository"] as? String) ?? ""
            let ref = (arguments["ref"] as? String) ?? (arguments["branch"] as? String)
            return await executeGitHubSync(repo: repo, ref: ref)
        case "list_dir", "ls", "list":
            let rel = (arguments["path"] as? String) ?? "."
            return executeListDir(relPath: rel)
        case "read", "read_file", "view_file":
            let rel = (arguments["path"] as? String) ?? (arguments["file_path"] as? String) ?? ""
            let sLine = (arguments["start_line"] as? Int) ?? (arguments["startLine"] as? Int)
            let eLine = (arguments["end_line"] as? Int) ?? (arguments["endLine"] as? Int)
            return executeRead(relPath: rel, startLine: sLine, endLine: eLine)
        case "glob", "find_files":
            let pat = (arguments["pattern"] as? String) ?? (arguments["query"] as? String) ?? "*"
            return executeGlob(pattern: pat)
        case "grep", "grep_search", "rg":
            let pat = (arguments["pattern"] as? String) ?? (arguments["query"] as? String) ?? ""
            let rel = (arguments["path"] as? String) ?? "."
            return executeGrep(pattern: pat, relPath: rel)
        case "write", "write_file":
            let rel = (arguments["path"] as? String) ?? (arguments["file_path"] as? String) ?? ""
            let content = (arguments["content"] as? String) ?? ""
            return executeWrite(relPath: rel, content: content)
        case "edit", "edit_file":
            let rel = (arguments["path"] as? String) ?? (arguments["file_path"] as? String) ?? ""
            let oldText = (arguments["old_text"] as? String) ?? (arguments["oldText"] as? String) ?? ""
            let newText = (arguments["new_text"] as? String) ?? (arguments["newText"] as? String) ?? ""
            return executeEdit(relPath: rel, oldText: oldText, newText: newText)
        case "js_eval", "eval":
            let code = (arguments["code"] as? String) ?? (arguments["expression"] as? String) ?? ""
            return executeJsEval(code: code)
        case "exec_vm", "tassadar":
            return await executeTassadarExecVm(arguments: arguments)
        case "wasi_exec", "wasi":
            return await executeWasiCartridge(arguments: arguments)
        case "device_status":
            return executeDeviceStatus(
                pairedHostCount: pairedHostCount,
                zealotLoaded: zealotLoaded,
                activeS2Label: activeS2Label
            )
        case "web_fetch":
            let rawUrl = (arguments["url"] as? String) ?? ""
            return await executeWebFetch(rawUrl: rawUrl)
        default:
            return ToolResult(ok: false, preview: "Unsupported on-device tool '\(name)'", content: "Tool '\(name)' requires a paired Mac.", filePath: nil)
        }
    }

    /// Compact Qwen3 native `<tools>` XML declaration for on-device multi-round `<tool_call>` loops.
    static var qwen3ToolCatalogPrompt: String {
        qwen3ToolCatalogPrompt(hasRepoPack: true)
    }

    var activeQwen3ToolCatalogPrompt: String {
        Self.qwen3ToolCatalogPrompt(hasRepoPack: repoWorkspace.hasMountedPack)
    }

    static func qwen3ToolCatalogPrompt(hasRepoPack: Bool) -> String {
        if !hasRepoPack {
            return """
            # Tools
            You may call one or more functions inside <tools></tools>:
            <tools>
            {"type":"function","function":{"name":"list_dir","description":"List workspace files (path '.')","parameters":{"type":"object","properties":{"path":{"type":"string"}},"required":["path"]}}}
            {"type":"function","function":{"name":"read","description":"Read a workspace file","parameters":{"type":"object","properties":{"path":{"type":"string"}},"required":["path"]}}}
            {"type":"function","function":{"name":"grep","description":"Search text across files","parameters":{"type":"object","properties":{"pattern":{"type":"string"},"path":{"type":"string"}},"required":["pattern"]}}}
            {"type":"function","function":{"name":"write","description":"Write a workspace file","parameters":{"type":"object","properties":{"path":{"type":"string"},"content":{"type":"string"}},"required":["path","content"]}}}
            {"type":"function","function":{"name":"edit","description":"Replace old_text with new_text","parameters":{"type":"object","properties":{"path":{"type":"string"},"old_text":{"type":"string"},"new_text":{"type":"string"}},"required":["path","old_text","new_text"]}}}
            {"type":"function","function":{"name":"js_eval","description":"Run sandboxed JavaScript","parameters":{"type":"object","properties":{"code":{"type":"string"}},"required":["code"]}}}
            {"type":"function","function":{"name":"device_status","description":"Inspect live iOS status","parameters":{"type":"object","properties":{}}}}
            {"type":"function","function":{"name":"web_fetch","description":"Fetch HTTPS URL","parameters":{"type":"object","properties":{"url":{"type":"string"}},"required":["url"]}}}
            </tools>
            For each call, emit:
            <tool_call>
            {"name": "<function-name>", "arguments": {<args>}}
            </tool_call>
            """
        }
        return """
        # Tools
        You may call one or more functions inside <tools></tools>:
        <tools>
        {"type":"function","function":{"name":"repo_map","description":"Repo dirs & symbols (opt path,query)","parameters":{"type":"object","properties":{"path":{"type":"string"},"query":{"type":"string"}}}}}
        {"type":"function","function":{"name":"repo_log","description":"Recent commits in mounted repo (omit path for all, or subfolder like 'apps/psionic-mobile')","parameters":{"type":"object","properties":{"limit":{"type":"integer"},"path":{"type":"string"}}}}}
        {"type":"function","function":{"name":"list_dir","description":"List repo dir (path '.')","parameters":{"type":"object","properties":{"path":{"type":"string"}},"required":["path"]}}}
        {"type":"function","function":{"name":"glob","description":"Find repo files by glob/fuzzy","parameters":{"type":"object","properties":{"pattern":{"type":"string"}},"required":["pattern"]}}}
        {"type":"function","function":{"name":"read","description":"Read file (opt start_line,end_line)","parameters":{"type":"object","properties":{"path":{"type":"string"},"start_line":{"type":"integer"},"end_line":{"type":"integer"}},"required":["path"]}}}
        {"type":"function","function":{"name":"grep","description":"Search across all repo files","parameters":{"type":"object","properties":{"pattern":{"type":"string"},"path":{"type":"string"}},"required":["pattern"]}}}
        {"type":"function","function":{"name":"write","description":"Write file in CoW overlay","parameters":{"type":"object","properties":{"path":{"type":"string"},"content":{"type":"string"}},"required":["path","content"]}}}
        {"type":"function","function":{"name":"edit","description":"Replace old_text with new_text (CoW)","parameters":{"type":"object","properties":{"path":{"type":"string"},"old_text":{"type":"string"},"new_text":{"type":"string"}},"required":["path","old_text","new_text"]}}}
        {"type":"function","function":{"name":"repo_diff","description":"Unified diff of CoW edits","parameters":{"type":"object","properties":{"path":{"type":"string"}}}}}
        {"type":"function","function":{"name":"repo_reset","description":"Reset file/overlay to HEAD","parameters":{"type":"object","properties":{"path":{"type":"string"}}}}}
        {"type":"function","function":{"name":"github_sync","description":"Sync GitHub owner/repo (1 HTTP)","parameters":{"type":"object","properties":{"repo":{"type":"string"},"ref":{"type":"string"}},"required":["repo"]}}}
        {"type":"function","function":{"name":"exec_vm","description":"Tier-0A /dev/tassadar exec-vm-v1 or Class-E verifier (0 JSC)","parameters":{"type":"object","properties":{"program":{"type":"string"},"core_id":{"type":"string"},"bind_path":{"type":"string"},"bind_kind":{"type":"string"}}}}}
        {"type":"function","function":{"name":"js_eval","description":"JS with read-only repo.* API","parameters":{"type":"object","properties":{"code":{"type":"string"}},"required":["code"]}}}
        </tools>
        For each call, emit:
        <tool_call>
        {"name": "<function-name>", "arguments": {<args>}}
        </tool_call>
        """
    }

    /// Returns prioritized candidate file paths for S1 Zealot `select` cartridge routing.
    func workspaceFileNames() -> [String] {
        if repoWorkspace.hasMountedPack {
            let all = repoWorkspace.allActiveFilePaths()
            let allSet = Set(all)
            var out: [String] = []
            var seen = Set<String>()

            func add(_ p: String) {
                if allSet.contains(p), seen.insert(p).inserted, out.count < 160 {
                    out.append(p)
                }
            }

            // 1. Anchor guides & top-level docs
            for anchor in ["AGENTS.md", "README.md", "package.json", "docs/README.md"] {
                add(anchor)
            }
            // 2. Files touched in the latest 15 commits
            for c in repoWorkspace.recentCommitsRaw(limit: 15) {
                if let files = c["files"] as? [String] {
                    for f in files { add(f) }
                }
            }
            // 3. Key Psionic Mobile + Psionic Code + Agent sources
            for prefix in [
                "apps/psionic-mobile/ios/Sources/",
                "apps/psionic-code/src/",
                "packages/agent/src/"
            ] {
                for p in all where p.hasPrefix(prefix) {
                    add(p)
                    if out.count >= 160 { return out }
                }
            }
            for p in all {
                add(p)
                if out.count >= 160 { break }
            }
            return out
        }
        let items = (try? FileManager.default.contentsOfDirectory(atPath: workspaceRoot.path)) ?? []
        return items.filter { !$0.hasPrefix(".") }.sorted()
    }

    // MARK: - Repository Tools (`OARP1` + CoW Overlay)

    private func executeRepoMap(pathPrefix: String?, query: String?) -> ToolResult {
        guard repoWorkspace.hasMountedPack else {
            return executeListDir(relPath: pathPrefix ?? ".")
        }
        let text = repoWorkspace.repoMap(pathPrefix: pathPrefix, query: query, maxEntries: 55)
        return ToolResult(ok: true, preview: String(text.prefix(800)), content: text, filePath: nil)
    }

    private func executeRepoLog(limit: Int, pathFilter: String?) -> ToolResult {
        guard repoWorkspace.hasMountedPack else {
            return ToolResult(ok: false, preview: "No git repo pack mounted", content: "No git repository pack is mounted. Use `github_sync` to mount one.", filePath: nil)
        }
        let text = repoWorkspace.repoLog(limit: limit, pathFilter: pathFilter)
        return ToolResult(ok: true, preview: String(text.prefix(800)), content: text, filePath: nil)
    }

    private func executeRepoDiff(filterPath: String?) -> ToolResult {
        guard repoWorkspace.hasMountedPack else {
            return ToolResult(ok: true, preview: "No mounted repo pack", content: "No mounted repo pack (using plain folder workspace).", filePath: nil)
        }
        let diff = repoWorkspace.computeWorkspaceDiff(filterPath: filterPath)
        if diff.changedFiles == 0 {
            return ToolResult(ok: true, preview: diff.summary, content: diff.summary, filePath: nil)
        }
        let combined = "# Changed files (\(diff.changedFiles))\n\(diff.summary)\n\n\(diff.patch)"
        return ToolResult(ok: true, preview: String(combined.prefix(900)), content: combined, filePath: filterPath)
    }

    private func executeRepoReset(path: String?) -> ToolResult {
        guard repoWorkspace.hasMountedPack else {
            return ToolResult(ok: false, preview: "No mounted repo pack", content: "No mounted repo pack to reset.", filePath: nil)
        }
        let msg = repoWorkspace.reset(rawPath: path)
        return ToolResult(ok: true, preview: msg, content: msg, filePath: path)
    }

    private func executeDelete(relPath: String) -> ToolResult {
        if repoWorkspace.hasMountedPack {
            do {
                let diff = try repoWorkspace.deleteFile(relPath)
                return ToolResult(ok: true, preview: diff, content: diff, filePath: relPath)
            } catch {
                return ToolResult(ok: false, preview: error.localizedDescription, content: error.localizedDescription, filePath: relPath)
            }
        }
        guard !relPath.isEmpty, let fileUrl = resolveWorkspacePath(relPath) else {
            return ToolResult(ok: false, preview: "Invalid workspace path", content: "Invalid path: \(relPath)", filePath: nil)
        }
        do {
            try FileManager.default.removeItem(at: fileUrl)
            return ToolResult(ok: true, preview: "Deleted \(relPath)", content: "Deleted \(relPath)", filePath: relPath)
        } catch {
            return ToolResult(ok: false, preview: error.localizedDescription, content: error.localizedDescription, filePath: relPath)
        }
    }

    private func executeGitHubSync(repo: String, ref: String?) async -> ToolResult {
        let trimmed = repo.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            return ToolResult(ok: false, preview: "Missing 'repo' (owner/repo)", content: "Specify a GitHub repo like 'OpenAgentsInc/openagents'.", filePath: nil)
        }
        do {
            let report = try await repoWorkspace.syncGitHubRepo(ownerRepo: trimmed, ref: ref)
            let msg = "Synced `\(report.repo)@\(report.shortSha)` (`\(report.branch)`) — \(report.fileCount) files, \(report.commitCount) recent commits via \(report.httpRequests) HTTP request(s) (`\(report.mode)`)."
            return ToolResult(ok: true, preview: msg, content: msg, filePath: nil)
        } catch {
            return ToolResult(ok: false, preview: "GitHub sync failed: \(error.localizedDescription)", content: error.localizedDescription, filePath: nil)
        }
    }

    // MARK: - Core File & Search Tools (CoW Repo Pack with Fallback)

    private func executeListDir(relPath: String) -> ToolResult {
        let trimmed = relPath.trimmingCharacters(in: .whitespacesAndNewlines)
        var targetRel = trimmed.isEmpty ? "." : trimmed
        if targetRel.lowercased() == "workspace" || targetRel.lowercased() == "default" || targetRel == "~" {
            targetRel = "."
        }

        if repoWorkspace.hasMountedPack {
            guard let items = repoWorkspace.listDirectory(targetRel) else {
                return ToolResult(ok: false, preview: "Directory not found: '\(relPath)'", content: "Directory not found or invalid path: \(relPath)", filePath: nil)
            }
            var lines: [String] = []
            for item in items.prefix(100) {
                if item.isDir {
                    lines.append("\(item.name)/ (\(item.size) files)")
                } else if let tag = item.statusTag {
                    lines.append("[\(tag)] \(item.name) (\(item.size) B)")
                } else {
                    lines.append("\(item.name) (\(item.size) B)")
                }
            }
            if items.count > 100 {
                lines.append("... (+\(items.count - 100) more entries)")
            }
            let text = lines.isEmpty ? "(empty directory)" : lines.joined(separator: "\n")
            return ToolResult(ok: true, preview: String(text.prefix(800)), content: text, filePath: nil)
        }

        guard let dirUrl = resolveWorkspacePath(targetRel) else {
            return ToolResult(ok: false, preview: "Path escapes iOS workspace sandbox", content: "Path escapes workspace sandbox.", filePath: nil)
        }
        let fm = FileManager.default
        guard let items = try? fm.contentsOfDirectory(at: dirUrl, includingPropertiesForKeys: [.isDirectoryKey, .fileSizeKey], options: [.skipsHiddenFiles]) else {
            return ToolResult(ok: false, preview: "Could not read directory '\(relPath)'", content: "Directory not found: \(relPath)", filePath: nil)
        }
        let sorted = items.sorted { $0.lastPathComponent.lowercased() < $1.lastPathComponent.lowercased() }
        var lines: [String] = []
        for item in sorted.prefix(80) {
            let rv = try? item.resourceValues(forKeys: [.isDirectoryKey, .fileSizeKey])
            if rv?.isDirectory == true {
                lines.append("\(item.lastPathComponent)/")
            } else {
                let sz = rv?.fileSize ?? 0
                lines.append("\(item.lastPathComponent) (\(sz) B)")
            }
        }
        let text = lines.isEmpty ? "(empty directory)" : lines.joined(separator: "\n")
        return ToolResult(ok: true, preview: text, content: text, filePath: nil)
    }

    private func executeRead(relPath: String, startLine: Int?, endLine: Int?) -> ToolResult {
        guard !relPath.isEmpty else {
            return ToolResult(ok: false, preview: "Invalid workspace path", content: "Invalid path: \(relPath)", filePath: nil)
        }
        let rawText: String?
        if repoWorkspace.hasMountedPack {
            guard RepoPackWorkspace.normalizeRelativePath(relPath) != nil else {
                return ToolResult(ok: false, preview: "Path escapes workspace sandbox", content: "Invalid path: \(relPath)", filePath: nil)
            }
            rawText = repoWorkspace.readFile(relPath)
        } else {
            guard let fileUrl = resolveWorkspacePath(relPath) else {
                return ToolResult(ok: false, preview: "Invalid workspace path", content: "Invalid path: \(relPath)", filePath: nil)
            }
            rawText = try? String(contentsOf: fileUrl, encoding: .utf8)
        }
        guard let raw = rawText else {
            return ToolResult(ok: false, preview: "File not found: \(relPath)", content: "File not found: \(relPath)", filePath: relPath)
        }
        let allLines = raw.components(separatedBy: "\n")
        let s = max(1, startLine ?? 1)
        let e = min(allLines.count, endLine ?? min(allLines.count, s + 199))
        guard s <= e else {
            return ToolResult(ok: true, preview: "(empty range)", content: "", filePath: relPath)
        }
        var numbered = (s...e).map { i in "\(i): \(allLines[i - 1])" }.joined(separator: "\n")
        if e < allLines.count {
            numbered += "\n... (\(allLines.count - e) more lines; total \(allLines.count) lines)"
        }
        return ToolResult(ok: true, preview: String(numbered.prefix(900)), content: numbered, filePath: relPath)
    }

    private func executeGlob(pattern: String) -> ToolResult {
        if repoWorkspace.hasMountedPack {
            let hits = repoWorkspace.glob(pattern: pattern, limit: 100)
            let out = hits.isEmpty ? "(no matches)" : hits.joined(separator: "\n")
            return ToolResult(ok: true, preview: String(out.prefix(800)), content: out, filePath: nil)
        }
        let fm = FileManager.default
        guard let en = fm.enumerator(at: workspaceRoot, includingPropertiesForKeys: [.isRegularFileKey], options: [.skipsHiddenFiles]) else {
            return ToolResult(ok: false, preview: "Failed to enumerate workspace", content: "", filePath: nil)
        }
        let needle = pattern.replacingOccurrences(of: "*", with: "").lowercased()
        var matches: [String] = []
        let prefix = workspaceRoot.path.hasSuffix("/") ? workspaceRoot.path : (workspaceRoot.path + "/")
        for case let fileUrl as URL in en {
            if (try? fileUrl.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) != true { continue }
            let rel = fileUrl.path.hasPrefix(prefix) ? String(fileUrl.path.dropFirst(prefix.count)) : fileUrl.lastPathComponent
            if needle.isEmpty || rel.lowercased().contains(needle) {
                matches.append(rel)
                if matches.count >= 60 { break }
            }
        }
        let out = matches.isEmpty ? "(no matches)" : matches.sorted().joined(separator: "\n")
        return ToolResult(ok: true, preview: out, content: out, filePath: nil)
    }

    private func executeGrep(pattern: String, relPath: String) -> ToolResult {
        guard !pattern.isEmpty else {
            return ToolResult(ok: false, preview: "Invalid grep arguments", content: "Invalid grep pattern.", filePath: nil)
        }
        if repoWorkspace.hasMountedPack {
            let pathPrefix = (relPath.isEmpty || relPath == ".") ? nil : relPath
            let res = repoWorkspace.grep(pattern: pattern, pathPrefix: pathPrefix, maxHits: 60)
            if res.hits.isEmpty {
                let msg = "No matches for '\(pattern)' (scanned \(res.scannedFiles) files)"
                return ToolResult(ok: true, preview: msg, content: msg, filePath: nil)
            }
            var out = res.hits.joined(separator: "\n")
            if res.truncated {
                out += "\n... (\(res.totalMatches) total matches across \(res.scannedFiles) files)"
            }
            return ToolResult(ok: true, preview: String(out.prefix(900)), content: out, filePath: nil)
        }

        guard let baseUrl = resolveWorkspacePath(relPath) else {
            return ToolResult(ok: false, preview: "Invalid grep arguments", content: "Invalid grep path.", filePath: nil)
        }
        let fm = FileManager.default
        let prefix = workspaceRoot.path.hasSuffix("/") ? workspaceRoot.path : (workspaceRoot.path + "/")
        var files: [URL] = []
        var isDir: ObjCBool = false
        if fm.fileExists(atPath: baseUrl.path, isDirectory: &isDir) {
            if isDir.boolValue, let en = fm.enumerator(at: baseUrl, includingPropertiesForKeys: [.isRegularFileKey], options: [.skipsHiddenFiles]) {
                for case let f as URL in en {
                    if (try? f.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true {
                        files.append(f)
                        if files.count >= 120 { break }
                    }
                }
            } else {
                files.append(baseUrl)
            }
        }
        let lowerPat = pattern.lowercased()
        var hits: [String] = []
        for f in files {
            guard let text = try? String(contentsOf: f, encoding: .utf8) else { continue }
            let rel = f.path.hasPrefix(prefix) ? String(f.path.dropFirst(prefix.count)) : f.lastPathComponent
            for (idx, line) in text.components(separatedBy: "\n").enumerated() {
                if line.lowercased().contains(lowerPat) {
                    hits.append("\(rel):\(idx + 1): \(line.trimmingCharacters(in: .whitespaces))")
                    if hits.count >= 40 { break }
                }
            }
            if hits.count >= 40 { break }
        }
        let out = hits.isEmpty ? "No matches for '\(pattern)'" : hits.joined(separator: "\n")
        return ToolResult(ok: true, preview: out, content: out, filePath: nil)
    }

    private func executeWrite(relPath: String, content: String) -> ToolResult {
        if repoWorkspace.hasMountedPack {
            do {
                let diff = try repoWorkspace.writeFile(relPath, content: content)
                return ToolResult(ok: true, preview: diff, content: diff, filePath: relPath)
            } catch {
                return ToolResult(ok: false, preview: "Write failed: \(error.localizedDescription)", content: error.localizedDescription, filePath: relPath)
            }
        }
        guard !relPath.isEmpty, let fileUrl = resolveWorkspacePath(relPath) else {
            return ToolResult(ok: false, preview: "Invalid workspace path", content: "Path escapes sandbox: \(relPath)", filePath: nil)
        }
        let previous = (try? String(contentsOf: fileUrl, encoding: .utf8)) ?? ""
        do {
            try FileManager.default.createDirectory(at: fileUrl.deletingLastPathComponent(), withIntermediateDirectories: true)
            try content.write(to: fileUrl, atomically: true, encoding: .utf8)
            let diff = Self.buildUnifiedDiff(before: previous, after: content)
            return ToolResult(ok: true, preview: diff, content: diff, filePath: relPath)
        } catch {
            return ToolResult(ok: false, preview: "Write failed: \(error.localizedDescription)", content: error.localizedDescription, filePath: relPath)
        }
    }

    private func executeEdit(relPath: String, oldText: String, newText: String) -> ToolResult {
        if repoWorkspace.hasMountedPack {
            do {
                let diff = try repoWorkspace.editFile(relPath, oldText: oldText, newText: newText)
                return ToolResult(ok: true, preview: diff, content: diff, filePath: relPath)
            } catch {
                return ToolResult(ok: false, preview: error.localizedDescription, content: error.localizedDescription, filePath: relPath)
            }
        }
        guard !relPath.isEmpty, !oldText.isEmpty, let fileUrl = resolveWorkspacePath(relPath) else {
            return ToolResult(ok: false, preview: "Invalid edit arguments", content: "Invalid path or empty old_text", filePath: nil)
        }
        guard let previous = try? String(contentsOf: fileUrl, encoding: .utf8) else {
            return ToolResult(ok: false, preview: "File not found: \(relPath)", content: "File not found: \(relPath)", filePath: relPath)
        }
        guard let range = previous.range(of: oldText) else {
            return ToolResult(ok: false, preview: "Target text not found in \(relPath)", content: "Target text not found in \(relPath)", filePath: relPath)
        }
        let updated = previous.replacingCharacters(in: range, with: newText)
        do {
            try updated.write(to: fileUrl, atomically: true, encoding: .utf8)
            let diff = Self.buildUnifiedDiff(before: previous, after: updated)
            return ToolResult(ok: true, preview: diff, content: diff, filePath: relPath)
        } catch {
            return ToolResult(ok: false, preview: "Edit failed: \(error.localizedDescription)", content: error.localizedDescription, filePath: relPath)
        }
    }

    // MARK: - Native Tier-0A `/dev/tassadar` (`exec-vm-v1` & Class-E Wasm + `/bind`, 0 WebKit / 0 JSC)

    private static let validExecVmOpcodes: Set<String> = [
        "push", "get", "set", "add", "sub", "mul", "load", "store", "brif", "out", "ret"
    ]

    private static func extractExecCallBody(_ raw: String) -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if let openRange = trimmed.range(of: "<exec_call", options: [.caseInsensitive]),
           let gtRange = trimmed.range(of: ">", range: openRange.upperBound..<trimmed.endIndex),
           let closeRange = trimmed.range(of: "</exec_call>", options: [.caseInsensitive], range: gtRange.upperBound..<trimmed.endIndex)
        {
            return String(trimmed[gtRange.upperBound..<closeRange.lowerBound]).trimmingCharacters(in: .whitespacesAndNewlines)
        }
        return trimmed
    }

    private static func isValidCh226Program(_ asm: String) -> Bool {
        let trimmed = asm.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { return false }
        if trimmed.lowercased().hasPrefix("hex:") { return true }
        let instructions = trimmed.split(whereSeparator: { $0 == ";" || $0 == "\n" || $0 == "," })
        var seenAny = false
        for rawInst in instructions {
            let parts = rawInst.split(whereSeparator: { $0 == " " || $0 == "\t" })
            guard let first = parts.first else { continue }
            let op = first.lowercased()
            if !validExecVmOpcodes.contains(op) { return false }
            seenAny = true
        }
        return seenAny
    }

    private static func parseIntsFromText(_ text: String, digitsPerChar: Bool) -> [Int32] {
        if digitsPerChar {
            let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
            // Support comma/space-separated int lists if non-digit separators exist alongside multi-digit tokens,
            // otherwise extract individual Luhn/entropy digits 0..9.
            if trimmed.contains(",") || trimmed.contains(" ") || trimmed.contains("\n") {
                let tokens = trimmed.split(whereSeparator: { $0 == "," || $0.isWhitespace })
                let parsed = tokens.compactMap { Int32($0) }
                if !parsed.isEmpty && parsed.allSatisfy({ $0 >= 0 && $0 <= 9 }) {
                    return parsed
                }
            }
            return trimmed.compactMap { ch -> Int32? in
                guard let v = ch.wholeNumberValue, v >= 0 && v <= 9 else { return nil }
                return Int32(v)
            }
        }
        var out: [Int32] = []
        var buf = ""
        for ch in text {
            if ch.isNumber || (ch == "-" && buf.isEmpty) {
                buf.append(ch)
            } else if !buf.isEmpty {
                if let v = Int32(buf) { out.append(v) }
                buf.removeAll(keepingCapacity: true)
            }
        }
        if !buf.isEmpty, let v = Int32(buf) { out.append(v) }
        return out
    }

    private static func sliceBoundArray<T>(_ arr: [T], off: Int?, len: Int?, maxCells: Int) -> [T] {
        let safeOff = max(0, min(off ?? 0, arr.count))
        let avail = max(0, arr.count - safeOff)
        let safeLen = max(0, min(len ?? min(avail, maxCells), avail))
        return Array(arr[safeOff..<(safeOff + safeLen)])
    }

    private func synthesizeDragoonTassadarProgram(task: String, bindSummary: String = "") async -> String {
        let loopbackHost = ["127", "0", "0", "1"].joined(separator: ".")
        if let url = URL(string: "http://\(loopbackHost):8095/v1/tassadar") {
            var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 0.4)
            req.httpMethod = "POST"
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            let body: [String: Any] = [
                "prompt": task,
                "task": task,
                "bindSummary": bindSummary,
                "maxTokens": 768,
                "ffnWidth": 1408,
                "magic": FenixTassadarBridge.dragoonTassadarSidecarMagic
            ]
            req.httpBody = try? JSONSerialization.data(withJSONObject: body)
            if let (data, resp) = try? await URLSession.shared.data(for: req),
               (resp as? HTTPURLResponse)?.statusCode == 200,
               let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
            {
                let candidateRaw =
                    (json["asm"] as? String)
                    ?? (json["program"] as? String)
                    ?? (json["execCallXml"] as? String)
                    ?? (json["raw"] as? String)
                    ?? (json["output"] as? String)
                    ?? ""
                let extracted = Self.extractExecCallBody(candidateRaw)
                if Self.isValidCh226Program(extracted) {
                    return extracted
                }
            }
        }
        let lower = task.lowercased()
        if lower.contains("count") || lower.contains("length") {
            // Strictly valid Ch. 226 `exec-vm-v1` opcodes (`push`, `load`, `out`, `ret`): outputs `cells[0]`
            return "push 0; load; out; ret"
        }
        // Strictly valid Ch. 226 `exec-vm-v1` loop summing `cells[1..cells[0]]` (`0` invalid opcodes)
        return "push 0; load; set 0; push 0; set 1; push 1; set 2; get 0; brif 12; get 1; out; ret; get 1; get 2; load; add; set 1; get 2; push 1; add; set 2; get 0; push 1; sub; set 0; get 0; brif 12; get 1; out; ret"
    }

    private func executeTassadarExecVm(arguments: [String: Any]) async -> ToolResult {
        let branchId = (arguments["branch"] as? String) ?? "main"
        let fuelMax = Int32((arguments["fuel_max"] as? Int) ?? (arguments["fuel"] as? Int) ?? 4096)
        let dumpOnTrap = (arguments["dump_on_trap"] as? Bool) ?? false
        let commitArtifactId = (arguments["commit_artifact_id"] as? String) ?? (arguments["commit_call_id"] as? String)
        let resolvedBindPath = ((arguments["bind_path"] as? String) ?? (arguments["path"] as? String))?
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let bindOff = arguments["bind_off"] as? Int
        let bindLen = arguments["bind_len"] as? Int

        // Optional Class-E Wasm core route (`ast-delim-balance.v1`, `secret-entropy-luhn.v1`, `conservation-check.v1`, `diff-hunk-offsets.v1`)
        if let coreId = (arguments["core_id"] as? String) ?? (arguments["wasm_core"] as? String), !coreId.isEmpty {
            do {
                let proj: FenixTassadarBridge.BindProjection
                var params: [Int32] = (arguments["params"] as? [Int])?.map { Int32(truncatingIfNeeded: $0) } ?? []
                let explicitKind = ((arguments["bind_kind"] as? String) ?? "").lowercased()

                if coreId == FenixTassadarBridge.ClassECoreId.diffHunkOffsets {
                    if let quads = arguments["hunk_quads"] as? [Int] {
                        proj = try FenixTassadarBridge.bindDiffHunkQuads(quads.map { Int32(truncatingIfNeeded: $0) }, targetCore: .wasmExecV1)
                    } else if let before = arguments["before_text"] as? String, let after = arguments["after_text"] as? String {
                        proj = try FenixTassadarBridge.bindDiffHunks(before: before, after: after, targetCore: .wasmExecV1)
                    } else if let path = resolvedBindPath, !path.isEmpty {
                        let baseText = repoWorkspace.readFile(path, branchId: nil) ?? ""
                        guard let curText = repoWorkspace.readFile(path, branchId: branchId) else {
                            return ToolResult(ok: false, preview: "File not found: \(path)", content: "File not found in Fenix workspace: \(path)", filePath: path)
                        }
                        proj = try FenixTassadarBridge.bindDiffHunks(before: baseText, after: curText, targetCore: .wasmExecV1)
                    } else {
                        proj = try FenixTassadarBridge.bindDiffHunkQuads([], targetCore: .wasmExecV1)
                    }
                } else if coreId == FenixTassadarBridge.ClassECoreId.secretEntropyLuhn || coreId == FenixTassadarBridge.ClassECoreId.conservationCheck {
                    let isLuhn = (coreId == FenixTassadarBridge.ClassECoreId.secretEntropyLuhn)
                    if let rawInts = (arguments["ints"] as? [Int]) ?? (arguments["bind_ints"] as? [Int]) {
                        let sliced = Self.sliceBoundArray(rawInts.map { Int32(truncatingIfNeeded: $0) }, off: bindOff, len: bindLen, maxCells: 250)
                        proj = try FenixTassadarBridge.bindInts(sliced, targetCore: .wasmExecV1)
                    } else if let path = resolvedBindPath, !path.isEmpty {
                        guard let text = repoWorkspace.readFile(path, branchId: branchId) else {
                            return ToolResult(ok: false, preview: "File not found: \(path)", content: "File not found in Fenix workspace: \(path)", filePath: path)
                        }
                        let parsed = Self.parseIntsFromText(text, digitsPerChar: isLuhn && explicitKind != "ints" && explicitKind != "bind_ints")
                        let sliced = Self.sliceBoundArray(parsed, off: bindOff, len: bindLen, maxCells: 250)
                        proj = try FenixTassadarBridge.bindInts(sliced, targetCore: .wasmExecV1)
                    } else if let src = arguments["source"] as? String {
                        let parsed = Self.parseIntsFromText(src, digitsPerChar: isLuhn && explicitKind != "ints" && explicitKind != "bind_ints")
                        let sliced = Self.sliceBoundArray(parsed, off: bindOff, len: bindLen, maxCells: 250)
                        proj = try FenixTassadarBridge.bindInts(sliced, targetCore: .wasmExecV1)
                    } else {
                        proj = try FenixTassadarBridge.bindInts([], targetCore: .wasmExecV1)
                    }
                    if params.isEmpty, isLuhn, let minTrans = arguments["min_transitions"] as? Int {
                        params = [Int32(truncatingIfNeeded: minTrans)]
                    }
                } else if explicitKind == "bytes" || explicitKind == "bind_bytes" {
                    guard let path = resolvedBindPath, !path.isEmpty,
                          let data = repoWorkspace.readBytes(path, branchId: branchId)
                    else {
                        let missing = resolvedBindPath ?? "<none>"
                        return ToolResult(ok: false, preview: "File not found: \(missing)", content: "File not found in Fenix workspace: \(missing)", filePath: resolvedBindPath)
                    }
                    let off = bindOff ?? 0
                    let reqLen = bindLen ?? min(max(0, data.count - off), 240)
                    proj = try FenixTassadarBridge.bindBytes(data, off: off, len: reqLen, packed3: false, targetCore: .wasmExecV1)
                } else if let rawInts = (arguments["ints"] as? [Int]) ?? (arguments["bind_ints"] as? [Int]) {
                    let sliced = Self.sliceBoundArray(rawInts.map { Int32(truncatingIfNeeded: $0) }, off: bindOff, len: bindLen, maxCells: 250)
                    proj = try FenixTassadarBridge.bindInts(sliced, targetCore: .wasmExecV1)
                } else if let path = resolvedBindPath, !path.isEmpty {
                    guard let text = repoWorkspace.readFile(path, branchId: branchId) else {
                        return ToolResult(ok: false, preview: "File not found: \(path)", content: "File not found in Fenix workspace: \(path)", filePath: path)
                    }
                    proj = try FenixTassadarBridge.bindAstTokens(text, targetCore: .wasmExecV1)
                    if params.isEmpty { params = [Int32((arguments["flags"] as? Int) ?? 0)] }
                } else if let src = arguments["source"] as? String {
                    proj = try FenixTassadarBridge.bindAstTokens(src, targetCore: .wasmExecV1)
                    if params.isEmpty { params = [Int32((arguments["flags"] as? Int) ?? 0)] }
                } else {
                    proj = try FenixTassadarBridge.bindAstTokens("", targetCore: .wasmExecV1)
                    if params.isEmpty { params = [Int32((arguments["flags"] as? Int) ?? 0)] }
                }
                let out = FenixTassadarBridge.evalClassEWasmCore(
                    coreId: coreId,
                    projection: proj,
                    params: params,
                    workspace: repoWorkspace,
                    branchId: branchId,
                    commitArtifactCallId: commitArtifactId
                )
                let shortCommit = String(out.receipt.vm_commit_sha256.prefix(12))
                return ToolResult(
                    ok: out.ok,
                    preview: "Tassadar \(coreId) -> \(out.stdout) (\(String(format: "%.2f", out.receipt.exec_ms)) ms · \(shortCommit))",
                    content: "\(out.resultXml)\nreceipt: vm_commit_sha256=\(out.receipt.vm_commit_sha256) loss_mask=\(out.receipt.loss_mask) fuel=\(out.receipt.fuel_used)",
                    filePath: resolvedBindPath
                )
            } catch {
                return ToolResult(ok: false, preview: "Tassadar bind error", content: error.localizedDescription, filePath: resolvedBindPath)
            }
        }

        // Optional `/bind` projection from active Fenix workspace (all 5 `/bind` kinds), resolved BEFORE S1.5 synthesis so `bindSummary` is populated
        var projection: FenixTassadarBridge.BindProjection? = nil
        let kind = ((arguments["bind_kind"] as? String) ?? "bytes").lowercased()
        do {
            if kind == "struct_layout" || kind == "bind_struct_layout",
               let rawFields = arguments["struct_fields"] as? [[String: Any]]
            {
                let parsed: [(size: Int32, align: Int32)] = rawFields.compactMap { item in
                    guard let sz = item["size"] as? Int, let al = item["align"] as? Int else { return nil }
                    return (Int32(sz), Int32(al))
                }
                projection = try FenixTassadarBridge.bindStructLayout(parsed, targetCore: .execVmV1)
            } else if kind == "diff_hunks" || kind == "bind_diff_hunks" {
                if let quads = arguments["hunk_quads"] as? [Int] {
                    projection = try FenixTassadarBridge.bindDiffHunkQuads(quads.map { Int32(truncatingIfNeeded: $0) }, targetCore: .execVmV1)
                } else {
                    let before = (arguments["before_text"] as? String) ?? ""
                    let after = (arguments["after_text"] as? String) ?? (
                        resolvedBindPath.flatMap { repoWorkspace.readFile($0, branchId: branchId) } ?? ""
                    )
                    projection = try FenixTassadarBridge.bindDiffHunks(before: before, after: after, targetCore: .execVmV1)
                }
            } else if let bindPath = resolvedBindPath, !bindPath.isEmpty {
                if kind == "ast" || kind == "ast_tokens" || kind == "bind_ast_tokens" {
                    guard let text = repoWorkspace.readFile(bindPath, branchId: branchId) else {
                        return ToolResult(ok: false, preview: "File not found: \(bindPath)", content: "File not found: \(bindPath)", filePath: bindPath)
                    }
                    projection = try FenixTassadarBridge.bindAstTokens(text, targetCore: .execVmV1)
                } else if kind == "ints" || kind == "bind_ints" {
                    guard let text = repoWorkspace.readFile(bindPath, branchId: branchId) else {
                        return ToolResult(ok: false, preview: "File not found: \(bindPath)", content: "File not found: \(bindPath)", filePath: bindPath)
                    }
                    let parsed = Self.sliceBoundArray(Self.parseIntsFromText(text, digitsPerChar: false), off: bindOff, len: bindLen, maxCells: 60)
                    projection = try FenixTassadarBridge.bindInts(parsed, targetCore: .execVmV1)
                } else {
                    guard let data = repoWorkspace.readBytes(bindPath, branchId: branchId) else {
                        return ToolResult(ok: false, preview: "File not found: \(bindPath)", content: "File not found: \(bindPath)", filePath: bindPath)
                    }
                    let off = bindOff ?? 0
                    let packed3 = (kind == "packed3" || kind == "bytes_packed3" || kind == "bind_bytes_packed3")
                    let maxLen = packed3 ? 180 : 60
                    let reqLen = bindLen ?? min(max(0, data.count - off), maxLen)
                    projection = try FenixTassadarBridge.bindBytes(data, off: off, len: reqLen, packed3: packed3, targetCore: .execVmV1)
                }
            } else if let ints = (arguments["bind_ints"] as? [Int]) ?? (arguments["ints"] as? [Int]) {
                let sliced = Self.sliceBoundArray(ints.map { Int32(truncatingIfNeeded: $0) }, off: bindOff, len: bindLen, maxCells: 60)
                projection = try FenixTassadarBridge.bindInts(sliced, targetCore: .execVmV1)
            }
        } catch {
            return ToolResult(ok: false, preview: "Tassadar /bind rejected", content: error.localizedDescription, filePath: resolvedBindPath)
        }

        var rawProgram = (arguments["program"] as? String)
            ?? (arguments["code"] as? String)
            ?? (arguments["expression"] as? String)
            ?? ""
        if rawProgram.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
           let task = (arguments["task"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
           !task.isEmpty
        {
            let bindSummary = projection.map { "kind=\(kind) cells=\($0.cells.count) sha=\($0.bindSpecSha256.prefix(12))" } ?? ""
            rawProgram = await synthesizeDragoonTassadarProgram(task: task, bindSummary: bindSummary)
        }
        let trimmed = rawProgram.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            return ToolResult(ok: false, preview: "Missing exec_vm program", content: "Provide `program` (Ch. 226 exec-vm-v1 assembly or `<exec_call>` XML) or `task`.", filePath: nil)
        }
        if trimmed.hasPrefix("<exec_call") {
            if projection == nil {
                let out = FenixTassadarBridge.evalExecCallXml(trimmed, fuelMax: fuelMax, workspace: repoWorkspace, branchId: branchId)
                let shortCommit = String(out.receipt.vm_commit_sha256.prefix(12))
                return ToolResult(
                    ok: out.ok,
                    preview: "Tassadar XML -> \(out.ok ? out.stdout : out.receipt.trap_kind) (\(shortCommit))",
                    content: "\(out.resultXml)\nreceipt: vm_commit_sha256=\(out.receipt.vm_commit_sha256) loss_mask=\(out.receipt.loss_mask) fuel=\(out.receipt.fuel_used)",
                    filePath: resolvedBindPath
                )
            }
            let inner = Self.extractExecCallBody(trimmed)
            let out = FenixTassadarBridge.evalExecVm(
                program: inner,
                projection: projection,
                fuelMax: fuelMax,
                dumpOnTrap: dumpOnTrap,
                workspace: repoWorkspace,
                branchId: branchId,
                commitArtifactCallId: commitArtifactId
            )
            let shortCommit = String(out.receipt.vm_commit_sha256.prefix(12))
            return ToolResult(
                ok: out.ok,
                preview: "Tassadar exec_vm -> \(out.ok ? out.stdout : out.receipt.trap_kind) (\(String(format: "%.2f", out.receipt.exec_ms)) ms · \(shortCommit))",
                content: "\(out.resultXml)\nreceipt: vm_commit_sha256=\(out.receipt.vm_commit_sha256) bind_spec_sha256=\(out.receipt.bind_spec_sha256) loss_mask=\(out.receipt.loss_mask) fuel=\(out.receipt.fuel_used)",
                filePath: resolvedBindPath
            )
        }

        let out = FenixTassadarBridge.evalExecVm(
            program: trimmed,
            projection: projection,
            fuelMax: fuelMax,
            dumpOnTrap: dumpOnTrap,
            workspace: repoWorkspace,
            branchId: branchId,
            commitArtifactCallId: commitArtifactId
        )
        let shortCommit = String(out.receipt.vm_commit_sha256.prefix(12))
        var details = "\(out.resultXml)\nreceipt: vm_commit_sha256=\(out.receipt.vm_commit_sha256) bind_spec_sha256=\(out.receipt.bind_spec_sha256) loss_mask=\(out.receipt.loss_mask) fuel=\(out.receipt.fuel_used)"
        if let snap = out.receipt.trap_snapshot, snap.enabled {
            details += "\ntrap_snapshot: pc=\(snap.pc) last_op=\(snap.last_op) stack_top=\(snap.stack_top)"
        }
        return ToolResult(
            ok: out.ok,
            preview: "Tassadar exec_vm -> \(out.ok ? out.stdout : out.receipt.trap_kind) (\(String(format: "%.2f", out.receipt.exec_ms)) ms · \(shortCommit))",
            content: details,
            filePath: resolvedBindPath
        )
    }

    // MARK: - Tier-1 Ephemeral WASI Cartridge Sandbox (`FTE-3`, `#15099`)

    private func executeWasiCartridge(arguments: [String: Any]) async -> ToolResult {
        #if os(iOS)
        let cartridgeId = ((arguments["cartridge"] as? String) ?? (arguments["id"] as? String) ?? "psionic-rc.wasm")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let wasmBytes: Data
        if cartridgeId == "sqlite3.wasm" || cartridgeId == "sqlite3" {
            let outPath = (arguments["output_path"] as? String) ?? "fenix-sqlite-report.sql"
            wasmBytes = WasmCartridgeStore.buildSqlite3SummaryCartridge(outputPath: outPath)
        } else {
            let inPath = (arguments["input_path"] as? String) ?? "AGENTS.md"
            let outPath = (arguments["output_path"] as? String) ?? "fenix-rc-audit.txt"
            wasmBytes = WasmCartridgeStore.buildPsionicRcCartridge(inputPath: inPath, outputPath: outPath)
        }
        let sha = WasmCartridgeStore.sha256Hex(wasmBytes)
        do {
            let res = try await MobileWasmSandboxHost.shared.runCartridge(
                cartridgeId: cartridgeId,
                rawCartridgeData: wasmBytes,
                expectedSha256: sha,
                workspace: repoWorkspace,
                commitOnSuccess: true
            )
            let diffSummary = res.diffCard.changedFiles > 0 ? "\n\n\(res.diffCard.summary)\n\(res.diffCard.patch)" : ""
            return ToolResult(
                ok: res.ok,
                preview: "WASI \(cartridgeId) -> exit \(res.exitCode) (\(String(format: "%.1f", res.execMs)) ms · \(res.writtenPaths.count) writes)",
                content: "\(res.stdout)\(res.stderr)\(diffSummary)",
                filePath: res.writtenPaths.first
            )
        } catch {
            return ToolResult(ok: false, preview: "WASI \(cartridgeId) failed", content: error.localizedDescription, filePath: nil)
        }
        #else
        return ToolResult(ok: false, preview: "iOS WASI sandbox unavailable on this target", content: "Use Desktop out-of-process WASI runner.", filePath: nil)
        #endif
    }

    // MARK: - Code-Mode JavaScriptCore (`js_eval` + read-only `repo.*` bridge)

    private func executeJsEval(code: String) -> ToolResult {
        let trimmed = code.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            return ToolResult(ok: false, preview: "Empty JavaScript input", content: "", filePath: nil)
        }
        guard let ctx = JSContext() else {
            return ToolResult(ok: false, preview: "JSContext unavailable", content: "", filePath: nil)
        }
        var capturedError: String?
        ctx.exceptionHandler = { _, exc in
            capturedError = exc?.toString() ?? "JavaScript exception"
        }

        // Capture console.log output
        var logs: [String] = []
        let logFn: @convention(block) (String) -> Void = { msg in
            if logs.count < 64 { logs.append(msg) }
        }
        ctx.setObject(logFn, forKeyedSubscript: "__psionicLog" as NSString)
        ctx.evaluateScript("var console = { log: function() { __psionicLog(Array.prototype.slice.call(arguments).map(function(a){ return typeof a === 'object' ? JSON.stringify(a) : String(a); }).join(' ')); } };")

        // Inject read-only `repo` Code-Mode API backed by `RepoPackWorkspace`
        let ws = self.repoWorkspace
        let infoFn: @convention(block) () -> [String: Any] = {
            let s = ws.currentSummary()
            return [
                "repo": s.repo,
                "branch": s.branch,
                "shortSha": s.shortSha,
                "fileCount": s.fileCount,
                "totalLines": s.totalLines,
                "modified": s.modifiedCount,
                "added": s.addedCount,
                "deleted": s.deletedCount,
                "isDemoPack": s.isDemoPack
            ]
        }
        let listFn: @convention(block) (String) -> [String] = { path in
            let p = path.isEmpty ? "." : path
            return (ws.listDirectory(p) ?? []).prefix(120).map { item in
                item.isDir ? "\(item.name)/" : item.name
            }
        }
        let globFn: @convention(block) (String) -> [String] = { pat in
            ws.glob(pattern: pat, limit: 150)
        }
        let readFn: @convention(block) (String) -> String = { path in
            String((ws.readFile(path) ?? "").prefix(128_000))
        }
        let grepFn: @convention(block) (String, String) -> [String] = { pat, path in
            let prefix = (path.isEmpty || path == "." || path == "undefined") ? nil : path
            return ws.grep(pattern: pat, pathPrefix: prefix, maxHits: 80).hits
        }
        let commitsFn: @convention(block) (Int) -> [[String: Any]] = { limit in
            ws.recentCommitsRaw(limit: limit > 0 ? limit : 20)
        }
        let diffFn: @convention(block) () -> String = {
            let d = ws.computeWorkspaceDiff()
            return d.changedFiles == 0 ? d.summary : d.patch
        }

        if let repoObj = JSValue(newObjectIn: ctx) {
            repoObj.setObject(infoFn, forKeyedSubscript: "info" as NSString)
            repoObj.setObject(listFn, forKeyedSubscript: "list" as NSString)
            repoObj.setObject(globFn, forKeyedSubscript: "glob" as NSString)
            repoObj.setObject(readFn, forKeyedSubscript: "read" as NSString)
            repoObj.setObject(grepFn, forKeyedSubscript: "grep" as NSString)
            repoObj.setObject(commitsFn, forKeyedSubscript: "commits" as NSString)
            repoObj.setObject(diffFn, forKeyedSubscript: "diff" as NSString)
            ctx.setObject(repoObj, forKeyedSubscript: "repo" as NSString)
        }

        let val = ctx.evaluateScript(trimmed)
        if let err = capturedError {
            return ToolResult(ok: false, preview: err, content: err, filePath: nil)
        }
        var rendered = val?.toString() ?? "undefined"
        if val?.isObject == true && !(val?.isString == true) {
            if let obj = val?.toObject(),
               JSONSerialization.isValidJSONObject(obj),
               let jsonData = try? JSONSerialization.data(withJSONObject: obj, options: [.prettyPrinted]),
               let jsonStr = String(data: jsonData, encoding: .utf8)
            {
                rendered = jsonStr
            }
        }
        if !logs.isEmpty {
            let logText = logs.joined(separator: "\n")
            rendered = (rendered == "undefined") ? logText : "\(logText)\n\(rendered)"
        }
        let clipped = String(rendered.prefix(6_000))
        return ToolResult(ok: true, preview: String(clipped.prefix(600)), content: clipped, filePath: nil)
    }

    private func executeDeviceStatus(pairedHostCount: Int, zealotLoaded: Bool, activeS2Label: String) -> ToolResult {
        let jetsamBytes = coalesce_edge_sample_available_jetsam_bytes()
        let jetsamMb = Int(jetsamBytes / (1024 * 1024))
        let totalRamMb = Int(ProcessInfo.processInfo.physicalMemory / (1024 * 1024))
        let thermalStr: String
        switch ProcessInfo.processInfo.thermalState {
        case .nominal: thermalStr = "nominal"
        case .fair: thermalStr = "fair"
        case .serious: thermalStr = "serious"
        case .critical: thermalStr = "critical"
        @unknown default: thermalStr = "unknown"
        }
        let hasCloudAuth = !(KeychainHostVault.shared.loadCloudVault()?.accessToken.isEmpty ?? true)
        let q3Info = OnDeviceQwen3Host.shared.info
        let onDeviceS2 = q3Info.map { "\($0.modelName) (\($0.deviceName))" }
            ?? (OnDeviceQwen3Host.shared.isBundledModelPresent ? "Qwen3-1.7B-Q4_0 (1.01 GB bundled)" : "not bundled")
        let s1Loaded = zealotLoaded || pmc_zealot_is_loaded()
        let s1Carts = Int(pmc_zealot_cartridge_count())
        let s1Backend = s1Loaded ? String(cString: pmc_zealot_active_backend_id()) : "bundled"
        let s1Label = s1Loaded
            ? "loaded (\(s1Backend), \(s1Carts) carts)"
            : (ZealotGymHost.bundledModelDirectoryURL() != nil ? "bundled (96M + 8 carts)" : "not downloaded")
        let dgInfo = OnDeviceDragoonHost.shared.info
        let s15Label = dgInfo.loaded
            ? "loaded (\(dgInfo.backend), FFN \(dgInfo.ffnWidth))"
            : (OnDeviceDragoonHost.shared.isBundledModelPresent ? "bundled (300M NEON)" : "not bundled")
        let wsLabel: String
        if repoWorkspace.hasMountedPack {
            let rs = repoWorkspace.currentSummary()
            wsLabel = "\(rs.repo)@\(rs.shortSha) (\(rs.fileCount) files, \(rs.modifiedCount)M \(rs.addedCount)A \(rs.deletedCount)D)"
        } else {
            let files = (try? FileManager.default.contentsOfDirectory(atPath: workspaceRoot.path)) ?? []
            wsLabel = "\(files.count) files (default)"
        }
        let summary = """
        | Metric | Value |
        |---|---|
        | Mode | Standalone iOS (3-Tier Zeratul) |
        | S1 Zealot 96M | \(s1Label) |
        | S1.5 Dragoon 300M | \(s15Label) |
        | S2 On-Device | \(onDeviceS2) |
        | Cloud PQ4A | \(hasCloudAuth ? "logged in" : "log in via •••") |
        | Jetsam / RAM | \(jetsamMb) MB / \(totalRamMb) MB |
        | Thermal State | \(thermalStr) |
        | Repo Sandbox | \(wsLabel) |
        | Paired Macs | \(pairedHostCount) (optional) |
        """
        return ToolResult(ok: true, preview: "Jetsam \(jetsamMb) MB · Thermal \(thermalStr) · \(wsLabel)", content: summary, filePath: nil)
    }

    private func executeWebFetch(rawUrl: String) async -> ToolResult {
        guard let url = URL(string: rawUrl.trimmingCharacters(in: .whitespacesAndNewlines)),
              url.scheme == "https"
        else {
            return ToolResult(ok: false, preview: "Only HTTPS URLs are permitted", content: "Only HTTPS URLs are permitted.", filePath: nil)
        }
        var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 10)
        req.setValue("PsionicCode-iOS/0.7", forHTTPHeaderField: "User-Agent")
        do {
            let (data, resp) = try await URLSession.shared.data(for: req)
            let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
            guard code >= 200 && code < 300 else {
                return ToolResult(ok: false, preview: "HTTP \(code) fetching \(url.host ?? rawUrl)", content: "HTTP \(code)", filePath: nil)
            }
            let rawText = String(data: data.prefix(24_000), encoding: .utf8) ?? ""
            let stripped = rawText
                .replacingOccurrences(of: "<script[\\s\\S]*?</script>", with: " ", options: .regularExpression)
                .replacingOccurrences(of: "<style[\\s\\S]*?</style>", with: " ", options: .regularExpression)
                .replacingOccurrences(of: "<[^>]+>", with: " ", options: .regularExpression)
                .replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
                .trimmingCharacters(in: .whitespacesAndNewlines)
            let clipped = String(stripped.prefix(6_000))
            return ToolResult(ok: true, preview: String(clipped.prefix(400)), content: clipped, filePath: nil)
        } catch {
            return ToolResult(ok: false, preview: error.localizedDescription, content: error.localizedDescription, filePath: nil)
        }
    }

    static func buildUnifiedDiff(before: String, after: String) -> String {
        RepoPackWorkspace.buildUnifiedDiff(path: "workspace", before: before, after: after, maxLines: 60)
    }
}
