import Foundation
import JavaScriptCore
import UIKit

/// App-Store-compliant (`§2.5.2`) on-device iOS tool runtime for Standalone Zeratul.
/// Operates strictly inside the app's sandboxed workspace (`Documents/Workspaces/default`),
/// executing file read/glob/grep/write/edit with unified diffs, sandboxed JavaScriptCore eval,
/// read-only HTTPS `web_fetch`, and live iOS hardware/ML telemetry with zero subprocesses.
final class ZeratulMobileToolRuntime: @unchecked Sendable {
    struct ToolResult {
        let ok: Bool
        let preview: String
        let content: String
        let filePath: String?
    }

    let workspaceRoot: URL

    init(workspaceRoot: URL? = nil) {
        let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first
            ?? URL(fileURLWithPath: NSTemporaryDirectory(), isDirectory: true)
        let root = (workspaceRoot ?? docs.appendingPathComponent("Workspaces/default", isDirectory: true))
            .standardizedFileURL
        try? FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        self.workspaceRoot = root
        seedStarterWorkspaceIfEmpty()
    }

    private func seedStarterWorkspaceIfEmpty() {
        let fm = FileManager.default
        let existing = (try? fm.contentsOfDirectory(atPath: workspaceRoot.path)) ?? []
        if !existing.isEmpty { return }

        let readme = """
        # Psionic On-Device Workspace (iOS)

        This sandboxed workspace lives locally on your iPhone/iPad (`Documents/Workspaces/default`).
        Standalone Zeratul can `list_dir`, `read`, `grep`, `write`, `edit` (with native Metal diff cards),
        run sandboxed `js_eval`, inspect live hardware telemetry (`device_status`), and fetch docs (`web_fetch`).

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

    /// Confinement guard: resolves `relPath` strictly inside `workspaceRoot` (rejects `..` escapes).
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

    static var openAiToolSchemas: [[String: Any]] {
        [
            [
                "type": "function",
                "function": [
                    "name": "list_dir",
                    "description": "List files and directories inside the on-device iOS sandbox workspace.",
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
                    "name": "read",
                    "description": "Read a UTF-8 file from the on-device iOS workspace.",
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
                    "description": "Search text across files in the on-device iOS workspace.",
                    "parameters": [
                        "type": "object",
                        "properties": [
                            "pattern": ["type": "string", "description": "Case-insensitive substring or regex pattern"],
                            "path": ["type": "string", "description": "Optional relative subdirectory or file"]
                        ],
                        "required": ["pattern"]
                    ]
                ]
            ],
            [
                "type": "function",
                "function": [
                    "name": "write",
                    "description": "Create or overwrite a file in the on-device iOS workspace and return a unified diff.",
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
                    "description": "Replace exact text inside an existing workspace file and return a unified diff.",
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
                    "name": "js_eval",
                    "description": "Evaluate sandboxed JavaScript in iOS JavaScriptCore for exact math, JSON, or logic.",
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
                    "description": "Inspect live iPhone/iPad Jetsam memory headroom, thermal state, S1 Zealot, and paired Mac status.",
                    "parameters": ["type": "object", "properties": [:]]
                ]
            ],
            [
                "type": "function",
                "function": [
                    "name": "web_fetch",
                    "description": "Fetch a read-only public HTTPS URL and return plain text (max 8 KB).",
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
        case "list_dir", "ls", "list":
            let rel = (arguments["path"] as? String) ?? "."
            return executeListDir(relPath: rel)
        case "read", "read_file", "view_file":
            let rel = (arguments["path"] as? String) ?? (arguments["file_path"] as? String) ?? ""
            let sLine = (arguments["start_line"] as? Int) ?? (arguments["startLine"] as? Int)
            let eLine = (arguments["end_line"] as? Int) ?? (arguments["endLine"] as? Int)
            return executeRead(relPath: rel, startLine: sLine, endLine: eLine)
        case "glob":
            let pat = (arguments["pattern"] as? String) ?? "*"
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
        case "js_eval", "eval", "exec_vm":
            let code = (arguments["code"] as? String) ?? (arguments["expression"] as? String) ?? ""
            return executeJsEval(code: code)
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
        """
        # Tools
        You may call one or more functions to assist with the user query.
        You are provided with function signatures within <tools></tools> XML tags:
        <tools>
        {"type":"function","function":{"name":"list_dir","description":"List files in the iOS sandbox workspace (use path '.')","parameters":{"type":"object","properties":{"path":{"type":"string"}},"required":["path"]}}}
        {"type":"function","function":{"name":"read","description":"Read a UTF-8 file from the workspace","parameters":{"type":"object","properties":{"path":{"type":"string"}},"required":["path"]}}}
        {"type":"function","function":{"name":"grep","description":"Search text across workspace files","parameters":{"type":"object","properties":{"pattern":{"type":"string"},"path":{"type":"string"}},"required":["pattern"]}}}
        {"type":"function","function":{"name":"write","description":"Create or overwrite a workspace file","parameters":{"type":"object","properties":{"path":{"type":"string"},"content":{"type":"string"}},"required":["path","content"]}}}
        {"type":"function","function":{"name":"edit","description":"Replace exact old_text with new_text in a workspace file","parameters":{"type":"object","properties":{"path":{"type":"string"},"old_text":{"type":"string"},"new_text":{"type":"string"}},"required":["path","old_text","new_text"]}}}
        {"type":"function","function":{"name":"js_eval","description":"Run sandboxed JavaScript in JavaScriptCore for exact math or logic","parameters":{"type":"object","properties":{"code":{"type":"string"}},"required":["code"]}}}
        {"type":"function","function":{"name":"device_status","description":"Inspect live iOS Jetsam RAM, thermal state, S1 Zealot, S1.5 Dragoon, and S2 Metal status","parameters":{"type":"object","properties":{}}}}
        {"type":"function","function":{"name":"web_fetch","description":"Fetch a read-only HTTPS URL","parameters":{"type":"object","properties":{"url":{"type":"string"}},"required":["url"]}}}
        </tools>
        For each function call, return a json object with function name and arguments within <tool_call></tool_call> XML tags:
        <tool_call>
        {"name": "<function-name>", "arguments": {<args>}}
        </tool_call>
        """
    }

    func workspaceFileNames() -> [String] {
        let items = (try? FileManager.default.contentsOfDirectory(atPath: workspaceRoot.path)) ?? []
        return items.filter { !$0.hasPrefix(".") }.sorted()
    }

    private func executeListDir(relPath: String) -> ToolResult {
        let trimmed = relPath.trimmingCharacters(in: .whitespacesAndNewlines)
        var targetRel = trimmed.isEmpty ? "." : trimmed
        if let candidate = resolveWorkspacePath(targetRel),
           !FileManager.default.fileExists(atPath: candidate.path),
           (targetRel.lowercased() == "workspace" || targetRel.lowercased() == "default" || targetRel == "~")
        {
            targetRel = "."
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
        guard !relPath.isEmpty, let fileUrl = resolveWorkspacePath(relPath) else {
            return ToolResult(ok: false, preview: "Invalid workspace path", content: "Invalid path: \(relPath)", filePath: nil)
        }
        guard let raw = try? String(contentsOf: fileUrl, encoding: .utf8) else {
            return ToolResult(ok: false, preview: "File not found: \(relPath)", content: "File not found: \(relPath)", filePath: relPath)
        }
        let allLines = raw.components(separatedBy: "\n")
        let s = max(1, startLine ?? 1)
        let e = min(allLines.count, endLine ?? min(allLines.count, s + 199))
        guard s <= e else {
            return ToolResult(ok: true, preview: "(empty range)", content: "", filePath: relPath)
        }
        let numbered = (s...e).map { i in "\(i): \(allLines[i - 1])" }.joined(separator: "\n")
        return ToolResult(ok: true, preview: String(numbered.prefix(900)), content: numbered, filePath: relPath)
    }

    private func executeGlob(pattern: String) -> ToolResult {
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
        guard !pattern.isEmpty, let baseUrl = resolveWorkspacePath(relPath) else {
            return ToolResult(ok: false, preview: "Invalid grep arguments", content: "Invalid grep pattern or path.", filePath: nil)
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
        let val = ctx.evaluateScript(trimmed)
        if let err = capturedError {
            return ToolResult(ok: false, preview: err, content: err, filePath: nil)
        }
        let rendered = val?.toString() ?? "undefined"
        return ToolResult(ok: true, preview: rendered, content: rendered, filePath: nil)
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
        let files = (try? FileManager.default.contentsOfDirectory(atPath: workspaceRoot.path)) ?? []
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
        | Workspace | \(files.count) files (default) |
        | Paired Macs | \(pairedHostCount) (optional) |
        """
        return ToolResult(ok: true, preview: "Jetsam \(jetsamMb) MB · Thermal \(thermalStr) · S2 \(activeS2Label)", content: summary, filePath: nil)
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
        let oldLines = before.isEmpty ? [] : before.components(separatedBy: "\n")
        let newLines = after.isEmpty ? [] : after.components(separatedBy: "\n")
        var out: [String] = []
        let maxCount = max(oldLines.count, newLines.count)
        for i in 0..<maxCount {
            let o = i < oldLines.count ? oldLines[i] : nil
            let n = i < newLines.count ? newLines[i] : nil
            if o == n {
                if let o { out.append(" \(o)") }
            } else {
                if let o { out.append("-\(o)") }
                if let n { out.append("+\(n)") }
            }
            if out.count >= 40 { break }
        }
        return out.isEmpty ? "+ (no changes)" : out.joined(separator: "\n")
    }
}
