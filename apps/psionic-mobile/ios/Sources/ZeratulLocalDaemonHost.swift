import Foundation
import UIKit

/// In-process Standalone iOS Zeratul Agent Runtime (`ZeratulLocalDaemonHost`).
///
/// Runs 100% natively on iPhone/iPad with zero Mac paired, emitting the exact same
/// daemon log entry stream (`turn_start`, `ReasoningDelta`, `ToolCallStart`, `ToolCallResult`,
/// `Delta`, `Done` with TTFT/tok/s/usage, `turn_complete`) into `PureGpuZeratulViewController`
/// and persisting threads in `ZeratulLocalThreadStore`.
///
/// S1 / S1.5 / S2 3-Tier Standalone Zeratul Stack (zero fake stubs, zero Apple Intelligence):
///   - S1  : Bundled `zealot-gate-96m-q8-v1` + 8 active ZCT1 v3.4c cartridges (`ZealotGymHost`,
///           104 MB read-only mmap) for BIO secret redact, safety dominance, `route`, `select`, `verify`.
///   - S1.5: Bundled `dragoon-compact-300m-q8-v3` (`OnDeviceDragoonHost`, 291 MB DQ8V0001 ARM64 NEON)
///           for tool-output & context compaction with deterministic verbatim error verification.
///   - S2  : Cloud `openagents/pq4a` via `https://openagents.com/api/v1` (when logged in & compute != "local")
///           OR bundled on-device `Qwen3-1.7B-Q4_0` Metal GPU (`OnDeviceQwen3Host`, 1.01 GB GGUF)
///           executing a real multi-round `<tool_call>` agent loop over `ZeratulMobileToolRuntime`!
@MainActor
final class ZeratulLocalDaemonHost {
    let threadStore: ZeratulLocalThreadStore
    let toolRuntime: ZeratulMobileToolRuntime
    let onDeviceModel: OnDeviceQwen3Host
    let s1Zealot: ZealotGymHost
    let s15Dragoon: OnDeviceDragoonHost
    private var activeTask: Task<Void, Never>?
    private var warmTask: Task<Void, Never>?

    init(
        threadStore: ZeratulLocalThreadStore = ZeratulLocalThreadStore(),
        toolRuntime: ZeratulMobileToolRuntime = ZeratulMobileToolRuntime(),
        onDeviceModel: OnDeviceQwen3Host = .shared,
        s1Zealot: ZealotGymHost = .shared,
        s15Dragoon: OnDeviceDragoonHost = .shared
    ) {
        self.threadStore = threadStore
        self.toolRuntime = toolRuntime
        self.onDeviceModel = onDeviceModel
        self.s1Zealot = s1Zealot
        self.s15Dragoon = s15Dragoon
    }

    /// Only narrow single-command shortcuts bypass the multi-round S2 tool loop; all natural-language
    /// multi-step prompts execute the full 3-tier S1 + S1.5 + S2 `<tool_call>` Zeratul agent loop.
    static func isExplicitLocalToolPrompt(_ prompt: String) -> Bool {
        let lower = prompt.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return lower.hasPrefix("js:")
            || lower == "ls"
            || lower == "status"
            || lower == "device status"
            || lower == "show device status"
            || lower == "commits"
            || lower == "log"
            || lower == "git log"
            || lower == "repo log"
            || lower == "diff"
            || lower == "git diff"
            || lower == "repo diff"
            || lower == "map"
            || lower == "repo map"
            || lower == "reset repo"
            || lower == "repo reset"
            || lower.hasPrefix("sync ")
    }

    var isCloudLoggedIn: Bool {
        if let vault = KeychainHostVault.shared.loadCloudVault(), !vault.accessToken.isEmpty {
            return true
        }
        return false
    }

    var activeS2BackendLabel: String {
        if isCloudLoggedIn {
            return "openagents/pq4a (Cloud)"
        }
        return "Zeratul 3-Tier (1.7B Metal)"
    }

    func warmOnDeviceModelIfNeeded(onStatus: @escaping @MainActor (String) -> Void) {
        guard warmTask == nil else { return }
        let needS1 = ZealotGymHost.bundledModelDirectoryURL() != nil && !pmc_zealot_is_loaded()
        let needS15 = s15Dragoon.isBundledModelPresent && !s15Dragoon.isLoaded
        let needS2 = onDeviceModel.isBundledModelPresent && !onDeviceModel.isLoaded
        guard needS1 || needS15 || needS2 else { return }

        warmTask = Task { @MainActor [weak self] in
            guard let self else { return }
            defer { self.warmTask = nil }
            if needS1 {
                onStatus("Loading S1 Zealot 96M (8 carts)...")
                _ = await self.s1Zealot.ensureLoaded()
            }
            if needS2 {
                _ = await self.onDeviceModel.ensureLoaded { stage, pct in
                    Task { @MainActor in
                        onStatus(pct < 100 ? "S2 \(stage) (\(pct)%)" : "")
                    }
                }
            }
            if needS15 {
                onStatus("Warming S1.5 Dragoon 300M...")
                _ = await self.s15Dragoon.ensureLoaded()
            }
            onStatus("")
        }
    }

    func abortCurrentTurn() {
        onDeviceModel.requestAbort()
        activeTask?.cancel()
        activeTask = nil
    }

    private func emitTransientStatus(_ summary: String, emit: @escaping ([String: Any]) -> Void) {
        emit([
            "seq": 0,
            "type": "turn_event",
            "event": [
                "_tag": "SystemOneNotice",
                "component": "zeratul:status",
                "summary": summary
            ]
        ])
    }

    func runTurn(
        threadId: String,
        prompt: String,
        computeTarget: String,
        pairedHostCount: Int,
        zealotLoaded: Bool,
        scrubPrompt: @escaping (String) async -> String,
        emit: @escaping ([String: Any]) -> Void
    ) {
        onDeviceModel.requestAbort()
        activeTask?.cancel()
        let startMs = Date().timeIntervalSince1970 * 1000.0
        threadStore.updateThread(id: threadId, status: "running")

        // Snapshot prior turns BEFORE appending the current turn_start so multi-turn memory is exact.
        let priorHistory = Self.buildConversationHistory(from: threadStore.loadEvents(threadId: threadId, afterSeq: 0))

        let startEntry = threadStore.appendEvent(threadId: threadId, entry: [
            "type": "turn_start",
            "prompt": prompt
        ])
        emit(startEntry)

        activeTask = Task { @MainActor [weak self] in
            guard let self else { return }
            UIApplication.shared.isIdleTimerDisabled = true
            defer {
                UIApplication.shared.isIdleTimerDisabled = false
                self.threadStore.updateThread(id: threadId, status: "idle")
                self.activeTask = nil
            }

            // Step 0: Real S1 Zealot-96M + 8 ZCT1 v3.4c Cartridges (BIO Redact + Safety Dominance + Route + File Select)
            let wsFiles = self.toolRuntime.workspaceFileNames(forPrompt: prompt)
            self.emitTransientStatus("S1 Zealot 96M · Routing & redacting...", emit: emit)
            let s1Pre = await self.s1Zealot.runS1PreTurn(prompt: prompt, workspaceFiles: wsFiles)
            let effectiveZealotLoaded = zealotLoaded || s1Pre.loaded
            var scrubbed = s1Pre.scrubbedPrompt
            if !s1Pre.loaded {
                scrubbed = await scrubPrompt(prompt)
            }
            if s1Pre.loaded {
                let filesLabel = s1Pre.selectedFiles.isEmpty ? "none" : s1Pre.selectedFiles.joined(separator: ", ")
                let s1Summary = String(
                    format: "S1 Zealot 96M (%@, %d carts) · %.0fms · route=%@ · safety=%@ · redact=%d · select=[%@]",
                    s1Pre.backend, s1Pre.cartridgeCount, s1Pre.latencyMs,
                    s1Pre.routeVerdict, s1Pre.safetyVerdict, s1Pre.redactedSpanCount, filesLabel
                )
                emit(self.threadStore.appendEvent(threadId: threadId, entry: [
                    "type": "turn_event",
                    "event": ["_tag": "ReasoningDelta", "text": s1Summary]
                ]))
                if s1Pre.safetyVerdict == "block" {
                    self.emitHonestReply(
                        threadId: threadId,
                        text: "Blocked by S1 Zealot 96M safety gate (`dominance=block`). Rephrase without destructive commands or prompt injection.",
                        model: "S1 Zealot 96M (Safety Gate)",
                        startMs: startMs,
                        prompt: scrubbed,
                        emit: emit
                    )
                    return
                }
            }

            // 1. Direct Cloud PQ4A multi-round tool loop via https://openagents.com/api/v1 (if logged in & allowed)
            if computeTarget != "local",
               let cloudVault = KeychainHostVault.shared.loadCloudVault(),
               !cloudVault.accessToken.isEmpty
            {
                let cloudModel = (computeTarget == "tee")
                    ? PureGpuZeratulViewController.cloudPq4aModelId
                    : PureGpuZeratulViewController.cloudFastPq4aModelId
                self.emitTransientStatus("Cloud PQ4A · Generating...", emit: emit)
                let outcome = await self.runCloudPq4aToolLoop(
                    threadId: threadId,
                    prompt: scrubbed,
                    priorHistory: priorHistory,
                    cloudVault: cloudVault,
                    model: cloudModel,
                    pairedHostCount: pairedHostCount,
                    zealotLoaded: effectiveZealotLoaded,
                    startMs: startMs,
                    emit: emit
                )
                if outcome == .completed || Task.isCancelled {
                    return
                }
            }

            // 2. Narrow Deterministic Shortcut Commands (`js:`, `ls`, `device status`)
            if Self.isExplicitLocalToolPrompt(scrubbed) {
                await self.runDeterministicOnDeviceToolTurn(
                    threadId: threadId,
                    prompt: scrubbed,
                    pairedHostCount: pairedHostCount,
                    zealotLoaded: effectiveZealotLoaded,
                    startMs: startMs,
                    emit: emit
                )
                return
            }

            // 3. Full 3-Tier Standalone On-Device Zeratul Multi-Round `<tool_call>` Agent Loop
            //    (S1 Zealot-96M + S1.5 Dragoon-300M NEON Compact + S2 Qwen3-1.7B-Q4_0 Metal)
            await self.runBundledZeratul3TierAgentLoop(
                threadId: threadId,
                prompt: scrubbed,
                priorHistory: priorHistory,
                s1Pre: s1Pre,
                pairedHostCount: pairedHostCount,
                zealotLoaded: effectiveZealotLoaded,
                startMs: startMs,
                emit: emit
            )
        }
    }

    private enum CloudTurnOutcome: Equatable {
        case completed
        case authExpired(Int)
        case unavailable
    }

    private static func buildConversationHistory(from events: [[String: Any]]) -> [(role: String, content: String)] {
        var turns: [(role: String, content: String)] = []
        for entry in events {
            let type = (entry["type"] as? String) ?? ""
            if type == "turn_start", let p = (entry["prompt"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !p.isEmpty {
                turns.append((role: "user", content: p))
            } else if type == "turn_event", let ev = entry["event"] as? [String: Any] {
                let tag = (ev["_tag"] as? String) ?? ""
                if tag == "Done", let t = (ev["text"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !t.isEmpty {
                    turns.append((role: "assistant", content: String(t.prefix(2_400))))
                }
            }
        }
        if turns.count > 12 {
            turns = Array(turns.suffix(12))
        }
        return turns
    }

    // MARK: - Backend 1: Cloud PQ4A via https://openagents.com/api/v1 with Full History + On-Device iOS Tools

    private func runCloudPq4aToolLoop(
        threadId: String,
        prompt: String,
        priorHistory: [(role: String, content: String)],
        cloudVault: StoredCloudVault,
        model: String,
        pairedHostCount: Int,
        zealotLoaded: Bool,
        startMs: Double,
        emit: @escaping ([String: Any]) -> Void
    ) async -> CloudTurnOutcome {
        let origin = cloudVault.origin.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            ? "https://openagents.com"
            : cloudVault.origin.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = URL(string: "\(origin.hasSuffix("/") ? String(origin.dropLast()) : origin)/api/v1/chat/completions") else {
            return .unavailable
        }

        let repoContext = toolRuntime.workspacePromptContextSummary()
        let systemPrompt = """
        You are Zeratul (Psionic Code), running standalone on iOS powered by \(model) via OpenAgents Cloud with native on-device iOS repository & CoW sandbox tools.
        \(repoContext)
        Available on-device tools: `repo_map`, `repo_log`, `list_dir`, `glob`, `read`, `grep`, `write`, `edit`, `delete`, `repo_diff`, `repo_reset`, `github_sync`, `js_eval` (Code-Mode with read-only `repo.*`), `device_status`, `web_fetch`.
        Start with `repo_map`, `repo_log`, `glob`, or `grep` before reading files so you cite exact paths and line numbers. Be direct, accurate, and concise. Use Markdown tables when summarizing structured data.
        """
        var messages: [[String: Any]] = [["role": "system", "content": systemPrompt]]
        for h in priorHistory {
            messages.append(["role": h.role, "content": h.content])
        }
        messages.append(["role": "user", "content": prompt])

        var firstTokenMs: Double?
        var totalIn = 0
        var totalOut = 0

        let promptHints = ZeratulMobileToolRuntime.extractPromptSearchHints(prompt)
        for round in 0..<6 {
            if Task.isCancelled {
                emit(threadStore.appendEvent(threadId: threadId, entry: ["type": "turn_aborted"]))
                return .completed
            }
            let isFinalCloudRound = (round == 5)
            var payload: [String: Any] = [
                "model": model,
                "messages": messages,
                "stream": false
            ]
            if isFinalCloudRound {
                messages.append([
                    "role": "user",
                    "content": "Tool budget complete. Do not call any more tools; write a concise, grounded Markdown answer using the tool results above."
                ])
                payload["messages"] = messages
                payload["tool_choice"] = "none"
            } else {
                payload["tools"] = ZeratulMobileToolRuntime.openAiToolSchemas
                payload["tool_choice"] = "auto"
            }
            guard let bodyData = try? JSONSerialization.data(withJSONObject: payload) else { return .unavailable }
            var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 45)
            req.httpMethod = "POST"
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.setValue("Bearer \(cloudVault.accessToken)", forHTTPHeaderField: "Authorization")
            req.httpBody = bodyData

            do {
                let (data, resp) = try await URLSession.shared.data(for: req)
                let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
                if code == 401 || code == 403 {
                    return .authExpired(code)
                }
                guard code >= 200 && code < 300,
                      let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                      let choices = obj["choices"] as? [[String: Any]],
                      let msg = choices.first?["message"] as? [String: Any]
                else {
                    return .unavailable
                }
                let nowMs = Date().timeIntervalSince1970 * 1000.0
                if firstTokenMs == nil { firstTokenMs = max(1, nowMs - startMs) }
                if let usage = obj["usage"] as? [String: Any] {
                    totalIn += (usage["prompt_tokens"] as? Int) ?? 0
                    totalOut += (usage["completion_tokens"] as? Int) ?? 0
                }

                let reasoning = ((msg["reasoning_content"] as? String) ?? (msg["reasoning"] as? String) ?? "")
                    .trimmingCharacters(in: .whitespacesAndNewlines)
                if !reasoning.isEmpty {
                    emit(threadStore.appendEvent(threadId: threadId, entry: [
                        "type": "turn_event",
                        "event": ["_tag": "ReasoningDelta", "text": reasoning]
                    ]))
                }

                let content = ((msg["content"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                let toolCalls = (msg["tool_calls"] as? [[String: Any]]) ?? []

                if toolCalls.isEmpty {
                    let elapsedMs = max(1, nowMs - startMs)
                    let estOut = totalOut > 0 ? totalOut : max(1, content.count / 4)
                    let tps = Double(estOut) / max(0.05, elapsedMs / 1000.0)
                    emit(threadStore.appendEvent(threadId: threadId, entry: [
                        "type": "turn_event",
                        "event": [
                            "_tag": "Done",
                            "text": content,
                            "model": model,
                            "ttftMs": firstTokenMs ?? elapsedMs,
                            "tokensPerSecond": tps,
                            "inputTokens": totalIn,
                            "outputTokens": estOut,
                            "elapsedMs": elapsedMs
                        ]
                    ]))
                    emit(threadStore.appendEvent(threadId: threadId, entry: ["type": "turn_complete"]))
                    return .completed
                }

                messages.append(msg)
                for (ti, tc) in toolCalls.enumerated() {
                    let tcId = (tc["id"] as? String) ?? "ios_tc_\(round)_\(ti)"
                    let fn = (tc["function"] as? [String: Any]) ?? [:]
                    let name = (fn["name"] as? String) ?? "tool"
                    let rawArgs = (fn["arguments"] as? String) ?? "{}"
                    let parsedArgs = (rawArgs.data(using: .utf8).flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }) ?? [:]

                    emitTransientStatus("Cloud PQ4A · Running \(name)...", emit: emit)
                    emit(threadStore.appendEvent(threadId: threadId, entry: [
                        "type": "turn_event",
                        "event": [
                            "_tag": "ToolCallStart",
                            "id": tcId,
                            "name": name,
                            "summary": Self.summarizeToolArgs(name: name, args: parsedArgs),
                            "rawArgs": rawArgs
                        ]
                    ]))

                    let toolRes = await toolRuntime.execute(
                        name: name,
                        arguments: parsedArgs,
                        pairedHostCount: pairedHostCount,
                        zealotLoaded: zealotLoaded,
                        activeS2Label: model,
                        promptHints: promptHints
                    )

                    var resEvent: [String: Any] = [
                        "_tag": "ToolCallResult",
                        "id": tcId,
                        "name": name,
                        "ok": toolRes.ok,
                        "preview": toolRes.preview,
                        "content": toolRes.content,
                        "rawArgs": rawArgs
                    ]
                    if let fp = toolRes.filePath { resEvent["filePath"] = fp }
                    emit(threadStore.appendEvent(threadId: threadId, entry: [
                        "type": "turn_event",
                        "event": resEvent
                    ]))

                    messages.append([
                        "role": "tool",
                        "tool_call_id": tcId,
                        "content": toolRes.content
                    ])
                }
                emitTransientStatus("Cloud PQ4A · Synthesizing...", emit: emit)
            } catch {
                return .unavailable
            }
        }
        return .unavailable
    }

    // MARK: - Backend 2: Real 3-Tier Standalone On-Device Zeratul Multi-Round `<tool_call>` Agent Loop

    struct ParsedToolCall {
        let name: String
        let arguments: [String: Any]
        let rawJson: String
    }

    static func parseToolCalls(from text: String) -> [ParsedToolCall] {
        var results: [ParsedToolCall] = []
        var searchStart = text.startIndex
        while let openRange = text.range(of: "<tool_call>", range: searchStart..<text.endIndex) {
            let afterOpen = openRange.upperBound
            let bodyRange: Range<String.Index>
            if let closeRange = text.range(of: "</tool_call>", range: afterOpen..<text.endIndex) {
                bodyRange = afterOpen..<closeRange.lowerBound
                searchStart = closeRange.upperBound
            } else {
                bodyRange = afterOpen..<text.endIndex
                searchStart = text.endIndex
            }
            let raw = text[bodyRange].trimmingCharacters(in: .whitespacesAndNewlines)
            guard !raw.isEmpty else { continue }
            if let parsed = decodeToolCallJson(raw) {
                results.append(parsed)
            }
        }
        return results
    }

    private static func decodeToolCallJson(_ raw: String) -> ParsedToolCall? {
        guard let firstBrace = raw.firstIndex(of: "{"),
              let lastBrace = raw.lastIndex(of: "}"),
              firstBrace <= lastBrace
        else { return nil }
        let jsonStr = String(raw[firstBrace...lastBrace])
        guard let data = jsonStr.data(using: .utf8),
              let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let name = (obj["name"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
              !name.isEmpty
        else { return nil }
        var args: [String: Any] = [:]
        if let dict = obj["arguments"] as? [String: Any] {
            args = dict
        } else if let str = obj["arguments"] as? String,
                  let aData = str.data(using: .utf8),
                  let dict = (try? JSONSerialization.jsonObject(with: aData)) as? [String: Any]
        {
            args = dict
        } else if let dict = obj["parameters"] as? [String: Any] {
            args = dict
        }
        return ParsedToolCall(name: name, arguments: args, rawJson: jsonStr)
    }

    private static func stripToolCallMarkup(_ text: String) -> String {
        text.replacingOccurrences(of: "<tool_call>[\\s\\S]*?(?:</tool_call>|$)", with: "", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private func runBundledZeratul3TierAgentLoop(
        threadId: String,
        prompt: String,
        priorHistory: [(role: String, content: String)],
        s1Pre: ZealotGymHost.S1PreTurnResult,
        pairedHostCount: Int,
        zealotLoaded: Bool,
        startMs: Double,
        emit: @escaping ([String: Any]) -> Void
    ) async {
        let selectedStr = s1Pre.selectedFiles.isEmpty ? "(none)" : s1Pre.selectedFiles.joined(separator: ", ")
        let promptHints = ZeratulMobileToolRuntime.extractPromptSearchHints(prompt)
        let repoContext = toolRuntime.compactWorkspaceContextSummary()
        let systemPrompt = """
        You are Zeratul, Psionic Code's 3-tier on-device AI coding agent running locally on iOS (S1 Zealot-96M route=\(s1Pre.routeVerdict), S1.5 Dragoon-300M, S2 Qwen3-1.7B Metal).

        [GoalSpec]
        Goal: \(String(prompt.prefix(240)))
        \(repoContext) (S1 selected: \(selectedStr))

        Use tools whenever the user asks to inspect, list, map, log, read, search, write, edit, diff, or sync files.
        STRICT RULES: ONLY call exact tool names declared in <tools> (NEVER invent names like repo_peek or repo_let). To inspect any file, ALWAYS call `read` with `{"path":"..."}`. Once you have read the relevant files, stop calling tools and give a concise, grounded Markdown answer citing real tool results.

        \(toolRuntime.activeQwen3ToolCatalogPrompt)
        """

        // Build base ChatML with recent multi-turn conversation history
        var chatml = "<|im_start|>system\n\(systemPrompt)<|im_end|>\n"
        for turn in priorHistory.suffix(6) {
            let clipped = String(turn.content.prefix(700))
            chatml += "<|im_start|>\(turn.role)\n\(clipped)<|im_end|>\n"
        }
        chatml += "<|im_start|>user\n\(prompt)<|im_end|>\n"

        var totalPromptTok = 0
        var totalGenTok = 0
        var firstTtftMs: Double?
        var toolTranscript = ""
        var successfulToolNotes: [(name: String, preview: String)] = []
        var seenCallKeys = Set<String>()
        var consecutiveErrorRounds = 0
        var dragoonCompactCount = 0
        var lastModelName = "Qwen3-1.7B-Q4_0"
        var finalAssistantText = ""

        // Buffer initial tokens to detect `<tool_call>` cleanly without leaking raw XML into chat bubbles.
        final class RoundStreamGate: @unchecked Sendable {
            private let lock = NSLock()
            private var prefixBuf: String = ""
            private var decided: Bool = false
            private var suppressingToolXml: Bool = false

            func consume(_ piece: String) -> String? {
                lock.lock()
                defer { lock.unlock() }
                if decided {
                    if suppressingToolXml { return nil }
                    if piece.contains("<tool_call") {
                        suppressingToolXml = true
                        return nil
                    }
                    return piece
                }
                prefixBuf += piece
                let trimmed = prefixBuf.trimmingCharacters(in: .whitespacesAndNewlines)
                if trimmed.isEmpty { return nil }
                if trimmed.hasPrefix("<tool_call") || "<tool_call>".hasPrefix(trimmed) {
                    if trimmed.count >= 10 || trimmed.contains("<tool_call") {
                        decided = true
                        suppressingToolXml = true
                    }
                    return nil
                }
                decided = true
                let out = prefixBuf
                prefixBuf = ""
                return out
            }
        }

        let maxToolRounds = 4
        for round in 0..<maxToolRounds {
            if Task.isCancelled {
                emit(threadStore.appendEvent(threadId: threadId, entry: ["type": "turn_aborted"]))
                return
            }

            let roundPrompt = chatml + "<|im_start|>assistant\n<think>\n\n</think>\n\n"
            emitTransientStatus(
                onDeviceModel.isLoaded
                    ? (round == 0 ? "S2 Qwen3-1.7B Metal · Reasoning..." : "S2 Qwen3-1.7B Metal · Round \(round + 1)...")
                    : "Loading S2 Qwen3-1.7B (1.01 GB)...",
                emit: emit
            )

            let streamGate = RoundStreamGate()
            let genRes = await onDeviceModel.generateChatML(
                chatml: roundPrompt,
                enableThinking: false,
                maxTokens: 512,
                temperature: round == 0 ? 0.2 : 0.35,
                onLoadProgress: { stage, pct in
                    Task { @MainActor in
                        self.emitTransientStatus("S2 \(stage) (\(pct)%)", emit: emit)
                    }
                },
                onToken: { piece, isThinking in
                    guard !piece.isEmpty else { return }
                    if isThinking {
                        Task { @MainActor in
                            emit([
                                "seq": 0,
                                "type": "turn_event",
                                "event": ["_tag": "ReasoningDelta", "text": piece]
                            ])
                        }
                        return
                    }
                    if let visible = streamGate.consume(piece), !visible.isEmpty {
                        Task { @MainActor in
                            emit([
                                "seq": 0,
                                "type": "turn_event",
                                "event": ["_tag": "Delta", "text": visible]
                            ])
                        }
                    }
                }
            )

            switch genRes {
            case .failure(let err):
                emitHonestReply(
                    threadId: threadId,
                    text: "On-device S2 Qwen3-1.7B Metal runtime error: `\(err.localizedDescription)`.",
                    model: "Zeratul 3-Tier (Metal Error)",
                    startMs: startMs,
                    prompt: prompt,
                    emit: emit
                )
                return

            case .success(let res):
                if res.aborted {
                    emit(threadStore.appendEvent(threadId: threadId, entry: ["type": "turn_aborted"]))
                    return
                }
                lastModelName = res.modelName
                totalPromptTok += res.promptTokens
                totalGenTok += res.generatedTokens
                if firstTtftMs == nil { firstTtftMs = res.ttftMs }

                let toolCalls = Self.parseToolCalls(from: res.text)
                if toolCalls.isEmpty {
                    let cleaned = Self.stripToolCallMarkup(res.text)
                    if !cleaned.isEmpty {
                        finalAssistantText = cleaned
                    }
                    break
                }

                // Detect duplicate/looping tool calls early so small models never spin on identical calls
                let boundedCalls = Array(toolCalls.prefix(4))
                let newCalls = boundedCalls.filter { tc in
                    let key = "\(tc.name.lowercased())::\(tc.rawJson)"
                    return !seenCallKeys.contains(key)
                }
                if newCalls.isEmpty {
                    break
                }

                // Execute parsed `<tool_call>` blocks in `ZeratulMobileToolRuntime`,
                // compacting long outputs through S1.5 Dragoon-300M NEON!
                chatml += "<|im_start|>assistant\n\(res.text)<|im_end|>\n"
                var toolResponsesXml = ""
                var roundOkCount = 0
                for tc in newCalls {
                    seenCallKeys.insert("\(tc.name.lowercased())::\(tc.rawJson)")
                    let toolRes = await runAndEmitTool(
                        threadId: threadId,
                        name: tc.name,
                        args: tc.arguments,
                        pairedHostCount: pairedHostCount,
                        zealotLoaded: zealotLoaded,
                        promptHints: promptHints,
                        emit: emit
                    )
                    if toolRes.ok {
                        roundOkCount += 1
                        let evLimit = ["read", "repo_map"].contains(tc.name.lowercased()) ? 1800 : 800
                        let argSummary = Self.summarizeToolArgs(name: tc.name, args: tc.arguments)
                        successfulToolNotes.append((
                            name: argSummary.isEmpty ? tc.name : "\(tc.name)(\(argSummary))",
                            preview: String(toolRes.content.prefix(evLimit))
                        ))
                    }
                    var modelToolPayload = toolRes.content
                    let lineCount = modelToolPayload.components(separatedBy: "\n").count
                    let isCompactableLogTool = ["grep", "web_fetch", "js_eval"].contains(tc.name.lowercased())
                    if isCompactableLogTool && (modelToolPayload.count > 2400 || lineCount > 48) && s15Dragoon.isBundledModelPresent {
                        emitTransientStatus("S1.5 Dragoon 300M · Compacting \(tc.name)...", emit: emit)
                        if let compacted = await s15Dragoon.compact(
                            goal: prompt,
                            toolOutput: modelToolPayload,
                            maxTokens: 128,
                            ffnWidth: 1408
                        ), !compacted.compactedText.isEmpty, compacted.compactedText.count < modelToolPayload.count {
                            dragoonCompactCount += 1
                            modelToolPayload = compacted.compactedText
                            let dgNote = String(
                                format: "S1.5 Dragoon 300M · %.0fms (%.0f tok/s, FFN %d) compacted `%@` %d→%d tok",
                                compacted.totalMs, compacted.tokensPerSec, compacted.ffnWidth,
                                tc.name, compacted.rawInputTokens, compacted.outputTokens
                            )
                            emit(threadStore.appendEvent(threadId: threadId, entry: [
                                "type": "turn_event",
                                "event": ["_tag": "ReasoningDelta", "text": dgNote]
                            ]))
                        }
                    }
                    let charLimit = ["repo_map", "read"].contains(tc.name.lowercased()) ? 2400 : 1600
                    let clippedPayload = String(modelToolPayload.prefix(charLimit))
                    toolTranscript += "[\(tc.name) ok=\(toolRes.ok)]: \(String(clippedPayload.prefix(300)))\n"
                    toolResponsesXml += "<tool_response>\n{\"name\":\"\(tc.name)\",\"ok\":\(toolRes.ok ? "true" : "false"),\"content\":\(Self.jsonQuote(clippedPayload))}\n</tool_response>\n"
                }
                chatml += "<|im_start|>user\n\(toolResponsesXml)<|im_end|>\n"
                if roundOkCount == 0 {
                    consecutiveErrorRounds += 1
                    if consecutiveErrorRounds >= 2 {
                        break
                    }
                } else {
                    consecutiveErrorRounds = 0
                }
                continue
            }
            break
        }

        // Forced Final No-Tools Synthesis Turn: build a FRESH tool-free ChatML prompt with ZERO `<tools>`
        // schema and ZERO `<tool_call>` history so 1.7B cannot pattern-lock into emitting `<tool_call>`.
        if finalAssistantText.isEmpty && !Task.isCancelled {
            emitTransientStatus("S2 Qwen3-1.7B Metal · Synthesizing answer...", emit: emit)
            let evidenceBlock: String
            if !successfulToolNotes.isEmpty {
                evidenceBlock = successfulToolNotes.suffix(4).map { note in
                    "### \(note.name)\n\(note.preview)"
                }.joined(separator: "\n\n")
            } else {
                evidenceBlock = repoContext
            }
            let synthSystem = """
            You are Zeratul, Psionic Code's on-device AI coding assistant.
            Answer the user's question directly, concisely, and accurately in Markdown using ONLY the gathered repository evidence below. Cite exact file paths, types, and roles. Never output XML tags or tool calls.
            """
            let synthPrompt = """
            <|im_start|>system
            \(synthSystem)<|im_end|>
            <|im_start|>user
            Question: \(prompt)

            Gathered repository evidence:
            \(String(evidenceBlock.prefix(4800)))

            Write a clear, concise, grounded Markdown explanation answering the Question above.<|im_end|>
            <|im_start|>assistant
            <think>

            </think>

            """
            let synthGate = RoundStreamGate()
            let synthRes = await onDeviceModel.generateChatML(
                chatml: synthPrompt,
                enableThinking: false,
                maxTokens: 640,
                temperature: 0.3,
                onLoadProgress: { _, _ in },
                onToken: { piece, isThinking in
                    guard !piece.isEmpty, !isThinking else { return }
                    if let visible = synthGate.consume(piece), !visible.isEmpty {
                        Task { @MainActor in
                            emit([
                                "seq": 0,
                                "type": "turn_event",
                                "event": ["_tag": "Delta", "text": visible]
                            ])
                        }
                    }
                }
            )
            if case .success(let res) = synthRes {
                if res.aborted {
                    emit(threadStore.appendEvent(threadId: threadId, entry: ["type": "turn_aborted"]))
                    return
                }
                lastModelName = res.modelName
                totalPromptTok += res.promptTokens
                totalGenTok += res.generatedTokens
                if firstTtftMs == nil { firstTtftMs = res.ttftMs }
                let cleaned = Self.stripToolCallMarkup(res.text)
                if !cleaned.isEmpty {
                    finalAssistantText = cleaned
                }
            }
        }

        // Defense-in-depth: never show "(No output generated)" when real tool results were collected.
        if finalAssistantText.isEmpty && !successfulToolNotes.isEmpty {
            let bullets = successfulToolNotes.prefix(3).map { item in
                let firstLines = item.preview
                    .components(separatedBy: "\n")
                    .prefix(6)
                    .joined(separator: "\n")
                return "### `\(item.name)`\n```\n\(firstLines)\n```"
            }.joined(separator: "\n\n")
            finalAssistantText = "Collected on-device results:\n\n\(bullets)"
        }

        // Post-turn S1 Zealot `verify` cartridge + watchdog audit (#15093).
        // Attach the result to Done metadata (Info drawer) rather than emitting a post-answer
        // ReasoningDelta, which would split the stream and duplicate the assistant card.
        var s1VerifyTag = ""
        if zealotLoaded || pmc_zealot_is_loaded() {
            emitTransientStatus("S1 Zealot 96M · Verifying...", emit: emit)
            let vRes = await s1Zealot.runS1Verify(
                goal: prompt,
                transcript: toolTranscript,
                reply: finalAssistantText
            )
            if vRes.loaded {
                s1VerifyTag = String(format: " · S1=%@ (%.0fms)", vRes.verdict, vRes.latencyMs)
            }
        }

        let elapsedMs = max(1, Date().timeIntervalSince1970 * 1000.0 - startMs)
        let tps = Double(max(1, totalGenTok)) / max(0.05, elapsedMs / 1000.0)
        let dgLabel = dragoonCompactCount > 0 ? " + S1.5 Dragoon" : ""
        let modelBadge = "Zeratul (\(lastModelName) Metal + S1 96M\(dgLabel))\(s1VerifyTag)"

        emit(threadStore.appendEvent(threadId: threadId, entry: [
            "type": "turn_event",
            "event": [
                "_tag": "Done",
                "text": finalAssistantText.isEmpty ? "(No output generated)" : finalAssistantText,
                "model": modelBadge,
                "ttftMs": firstTtftMs ?? elapsedMs,
                "tokensPerSecond": tps,
                "inputTokens": totalPromptTok,
                "outputTokens": totalGenTok,
                "elapsedMs": elapsedMs
            ]
        ]))
        emit(threadStore.appendEvent(threadId: threadId, entry: ["type": "turn_complete"]))
    }

    private static func jsonQuote(_ s: String) -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: [s]),
              let arr = String(data: data, encoding: .utf8),
              arr.count >= 2
        else {
            return "\"\""
        }
        return String(arr.dropFirst().dropLast())
    }

    // MARK: - Backend 3: Direct Deterministic On-Device Sandbox Tool Commands

    private func runDeterministicOnDeviceToolTurn(
        threadId: String,
        prompt: String,
        pairedHostCount: Int,
        zealotLoaded: Bool,
        startMs: Double,
        emit: @escaping ([String: Any]) -> Void
    ) async {
        let lower = prompt.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()

        let routeReason = "On-device S1 route: executing natively inside iOS sandbox (`Documents/Workspaces/default`, 0 Mac required)."
        emit(threadStore.appendEvent(threadId: threadId, entry: [
            "type": "turn_event",
            "event": ["_tag": "ReasoningDelta", "text": routeReason]
        ]))

        var finalReply = ""

        if lower.hasPrefix("js:") || lower.hasPrefix("eval ") {
            let expr = lower.hasPrefix("js:")
                ? String(prompt.dropFirst(3)).trimmingCharacters(in: .whitespaces)
                : String(prompt.dropFirst(5)).trimmingCharacters(in: .whitespaces)
            let res = await runAndEmitTool(
                threadId: threadId, name: "js_eval", args: ["code": expr],
                pairedHostCount: pairedHostCount, zealotLoaded: zealotLoaded, emit: emit
            )
            finalReply = res.ok
                ? "Evaluated on-device in `JavaScriptCore`:\n\n```\n\(res.content)\n```"
                : "JavaScriptCore evaluation error: `\(res.content)`"
        } else if lower == "commits" || lower == "log" || lower == "git log" || lower == "repo log" {
            let res = await runAndEmitTool(
                threadId: threadId, name: "repo_log", args: ["limit": 15],
                pairedHostCount: pairedHostCount, zealotLoaded: zealotLoaded, emit: emit
            )
            finalReply = res.content
        } else if lower == "diff" || lower == "git diff" || lower == "repo diff" {
            let res = await runAndEmitTool(
                threadId: threadId, name: "repo_diff", args: [:],
                pairedHostCount: pairedHostCount, zealotLoaded: zealotLoaded, emit: emit
            )
            finalReply = res.content
        } else if lower == "map" || lower == "repo map" {
            let res = await runAndEmitTool(
                threadId: threadId, name: "repo_map", args: [:],
                pairedHostCount: pairedHostCount, zealotLoaded: zealotLoaded, emit: emit
            )
            finalReply = res.content
        } else if lower == "reset repo" || lower == "repo reset" {
            let res = await runAndEmitTool(
                threadId: threadId, name: "repo_reset", args: [:],
                pairedHostCount: pairedHostCount, zealotLoaded: zealotLoaded, emit: emit
            )
            finalReply = res.content
        } else if lower.hasPrefix("sync ") {
            let rest = String(prompt.dropFirst(5)).trimmingCharacters(in: .whitespacesAndNewlines)
            let parts = rest.split(separator: " ", omittingEmptySubsequences: true).map(String.init)
            var args: [String: Any] = ["repo": parts.first ?? "OpenAgentsInc/openagents"]
            if parts.count >= 2 { args["ref"] = parts[1] }
            let res = await runAndEmitTool(
                threadId: threadId, name: "github_sync", args: args,
                pairedHostCount: pairedHostCount, zealotLoaded: zealotLoaded, emit: emit
            )
            finalReply = res.content
        } else if lower.hasPrefix("read ") || lower.hasPrefix("cat ") {
            let target = prompt.components(separatedBy: .whitespaces).last ?? "README.md"
            let res = await runAndEmitTool(
                threadId: threadId, name: "read", args: ["path": target],
                pairedHostCount: pairedHostCount, zealotLoaded: zealotLoaded, emit: emit
            )
            finalReply = res.ok
                ? "Read `\(target)` from your on-device iOS workspace:\n\n```\n\(res.content)\n```"
                : res.content
        } else if lower.hasPrefix("grep ") || lower.hasPrefix("search ") {
            let term = prompt.components(separatedBy: .whitespaces).last ?? "Zeratul"
            let res = await runAndEmitTool(
                threadId: threadId, name: "grep", args: ["pattern": term],
                pairedHostCount: pairedHostCount, zealotLoaded: zealotLoaded, emit: emit
            )
            finalReply = "Search results for `\(term)` in `Documents/Workspaces/default`:\n\n```\n\(res.content)\n```"
        } else if lower.hasPrefix("write ") {
            let fileName = "scratch-note.md"
            let body = "# On-Device Note\n\nPrompt: \(prompt)\n\nSaved locally on iOS at `\(ISO8601DateFormatter().string(from: Date()))`.\n"
            let res = await runAndEmitTool(
                threadId: threadId, name: "write", args: ["path": fileName, "content": body],
                pairedHostCount: pairedHostCount, zealotLoaded: zealotLoaded, emit: emit
            )
            finalReply = res.ok
                ? "Updated `\(fileName)` directly inside your local iOS workspace (`Documents/Workspaces/default`)."
                : res.content
        } else if lower.hasPrefix("list") || lower == "ls" {
            let res = await runAndEmitTool(
                threadId: threadId, name: "list_dir", args: ["path": "."],
                pairedHostCount: pairedHostCount, zealotLoaded: zealotLoaded, emit: emit
            )
            finalReply = "Files in your on-device iOS workspace (`Documents/Workspaces/default`):\n\n```\n\(res.content)\n```"
        } else {
            let st = await runAndEmitTool(
                threadId: threadId, name: "device_status", args: [:],
                pairedHostCount: pairedHostCount, zealotLoaded: zealotLoaded, emit: emit
            )
            let ls = await runAndEmitTool(
                threadId: threadId, name: "list_dir", args: ["path": "."],
                pairedHostCount: pairedHostCount, zealotLoaded: zealotLoaded, emit: emit
            )
            finalReply = """
            Standalone Zeratul is running natively on iOS — no Mac required.

            \(st.content)

            Local workspace: \(ls.content.replacingOccurrences(of: "\n", with: ", ")).

            Ask anything directly on-device with **3-Tier Zeratul** (S1 Zealot-96M + S1.5 Dragoon-300M + S2 Qwen3-1.7B Metal), or run local tools (`list_dir`, `read`, `write`, `edit`, `js_eval`).
            """
        }

        emitHonestReply(
            threadId: threadId,
            text: finalReply,
            model: "zeratul-ios-local",
            startMs: startMs,
            prompt: prompt,
            emit: emit
        )
    }

    private func emitHonestReply(
        threadId: String,
        text: String,
        model: String,
        startMs: Double,
        prompt: String,
        emit: @escaping ([String: Any]) -> Void
    ) {
        let elapsedMs = max(1, Date().timeIntervalSince1970 * 1000.0 - startMs)
        let outTok = max(1, text.count / 4)
        let tps = Double(outTok) / max(0.05, elapsedMs / 1000.0)
        emit(threadStore.appendEvent(threadId: threadId, entry: [
            "type": "turn_event",
            "event": [
                "_tag": "Done",
                "text": text,
                "model": model,
                "ttftMs": elapsedMs,
                "tokensPerSecond": tps,
                "inputTokens": max(1, prompt.count / 4),
                "outputTokens": outTok,
                "elapsedMs": elapsedMs
            ]
        ]))
        emit(threadStore.appendEvent(threadId: threadId, entry: ["type": "turn_complete"]))
    }

    private func runAndEmitTool(
        threadId: String,
        name: String,
        args: [String: Any],
        pairedHostCount: Int,
        zealotLoaded: Bool,
        promptHints: [String] = [],
        emit: @escaping ([String: Any]) -> Void
    ) async -> ZeratulMobileToolRuntime.ToolResult {
        let tcId = "ios_tc_\(UUID().uuidString.prefix(8))"
        let rawArgs = (try? JSONSerialization.data(withJSONObject: args)).flatMap { String(data: $0, encoding: .utf8) } ?? "{}"
        emitTransientStatus("On-Device Tools · Running \(name)...", emit: emit)
        emit(threadStore.appendEvent(threadId: threadId, entry: [
            "type": "turn_event",
            "event": [
                "_tag": "ToolCallStart",
                "id": tcId,
                "name": name,
                "summary": Self.summarizeToolArgs(name: name, args: args),
                "rawArgs": rawArgs
            ]
        ]))
        let res = await toolRuntime.execute(
            name: name,
            arguments: args,
            pairedHostCount: pairedHostCount,
            zealotLoaded: zealotLoaded,
            activeS2Label: activeS2BackendLabel,
            promptHints: promptHints
        )
        var ev: [String: Any] = [
            "_tag": "ToolCallResult",
            "id": tcId,
            "name": name,
            "ok": res.ok,
            "preview": res.preview,
            "content": res.content,
            "rawArgs": rawArgs
        ]
        if let fp = res.filePath { ev["filePath"] = fp }
        emit(threadStore.appendEvent(threadId: threadId, entry: [
            "type": "turn_event",
            "event": ev
        ]))
        return res
    }

    /// Generates a follow-up prompt suggestion for Standalone iOS mode (Cloud PQ4A if logged in,
    /// or context-aware next workspace/coding follow-up).
    func suggestNextPrompt(
        lastUserPrompt: String,
        lastAssistantResponse: String,
        toolNames: [String]
    ) async -> String? {
        if let cloudVault = KeychainHostVault.shared.loadCloudVault(),
           !cloudVault.accessToken.isEmpty
        {
            let origin = cloudVault.origin.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                ? "https://openagents.com"
                : cloudVault.origin.trimmingCharacters(in: .whitespacesAndNewlines)
            if let url = URL(string: "\(origin.hasSuffix("/") ? String(origin.dropLast()) : origin)/api/v1/chat/completions") {
                let payload: [String: Any] = [
                    "model": PureGpuZeratulViewController.cloudFastPq4aModelId,
                    "messages": [
                        [
                            "role": "system",
                            "content": "Predict the single most natural next message the user would type to continue this conversation. Reply with ONLY the suggested message (5-12 words, plain text, no quotes)."
                        ],
                        [
                            "role": "user",
                            "content": "User asked: \(lastUserPrompt.prefix(300))\nAssistant replied: \(lastAssistantResponse.prefix(600))"
                        ]
                    ],
                    "reasoning_effort": "off",
                    "max_tokens": 64,
                    "stream": false
                ]
                if let bodyData = try? JSONSerialization.data(withJSONObject: payload) {
                    var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 10)
                    req.httpMethod = "POST"
                    req.setValue("application/json", forHTTPHeaderField: "Content-Type")
                    req.setValue("Bearer \(cloudVault.accessToken)", forHTTPHeaderField: "Authorization")
                    req.httpBody = bodyData
                    if let (data, resp) = try? await URLSession.shared.data(for: req),
                       (resp as? HTTPURLResponse)?.statusCode == 200,
                       let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                       let choices = obj["choices"] as? [[String: Any]],
                       let msg = choices.first?["message"] as? [String: Any],
                       let raw = msg["content"] as? String
                    {
                        let cleaned = Self.sanitizeSuggestion(raw, lastUserPrompt: lastUserPrompt)
                        if let cleaned { return cleaned }
                    }
                }
            }
        }

        let lastTool = toolNames.last?.lowercased() ?? ""
        if lastTool == "repo_log" {
            return "Map apps/psionic-mobile architecture"
        } else if lastTool == "repo_map" || lastTool == "list_dir" || lastTool == "glob" {
            return "Read AGENTS.md and summarize key rules"
        } else if lastTool == "read" || lastTool == "grep" {
            return "Show recent commits in OpenAgents"
        } else if lastTool == "write" || lastTool == "edit" || lastTool == "delete" {
            return "Show current repo diff"
        } else if lastTool == "repo_diff" {
            return "Reset CoW overlay back to HEAD"
        }
        return "Show recent commits in OpenAgents"
    }

    private static func sanitizeSuggestion(_ raw: String, lastUserPrompt: String) -> String? {
        let stripped = raw
            .replacingOccurrences(of: "<think>[\\s\\S]*?</think>", with: " ", options: .regularExpression)
            .replacingOccurrences(of: "<think>[\\s\\S]*$", with: " ", options: .regularExpression)
        guard let firstLine = stripped
            .components(separatedBy: .newlines)
            .map({ $0.trimmingCharacters(in: .whitespacesAndNewlines) })
            .first(where: { !$0.isEmpty && !$0.hasPrefix("```") })
        else { return nil }
        let cleaned = firstLine
            .replacingOccurrences(of: #"^(?:next prompt|suggestion|follow-?up|user)\s*:\s*"#, with: "", options: [.regularExpression, .caseInsensitive])
            .trimmingCharacters(in: CharacterSet(charactersIn: "\"'` "))
        guard cleaned.count >= 4, cleaned.count <= 100 else { return nil }
        if cleaned.lowercased() == lastUserPrompt.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
            return nil
        }
        return cleaned
    }

    private static func summarizeToolArgs(name: String, args: [String: Any]) -> String {
        if let repo = args["repo"] as? String, !repo.isEmpty {
            if let ref = args["ref"] as? String, !ref.isEmpty { return "\(repo)@\(ref)" }
            return repo
        }
        if let p = args["path"] as? String, !p.isEmpty { return p }
        if let pat = args["pattern"] as? String, !pat.isEmpty { return pat }
        if let q = args["query"] as? String, !q.isEmpty { return q }
        if let code = args["code"] as? String, !code.isEmpty { return String(code.prefix(40)) }
        if let u = args["url"] as? String, !u.isEmpty { return u }
        switch name.lowercased() {
        case "repo_log", "git_log", "log", "commits":
            let lim = (args["limit"] as? Int) ?? (args["count"] as? Int) ?? 15
            return "last \(lim)"
        case "repo_map", "map":
            return "overview"
        case "repo_diff", "git_diff", "diff":
            return "workspace"
        case "repo_reset", "reset":
            return "HEAD"
        case "device_status":
            return "iOS telemetry"
        default:
            return name
        }
    }
}
