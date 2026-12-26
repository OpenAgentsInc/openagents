import Foundation

/// In-process Standalone iOS Zeratul Agent Runtime (`ZeratulLocalDaemonHost`).
///
/// Runs 100% natively on iPhone/iPad with zero Mac paired, emitting the exact same
/// daemon log entry stream (`turn_start`, `ReasoningDelta`, `ToolCallStart`, `ToolCallResult`,
/// `Delta`, `Done` with TTFT/tok/s/usage, `turn_complete`) into `PureGpuZeratulViewController`
/// and persisting threads in `ZeratulLocalThreadStore`.
///
/// S2 Execution Priority (zero fake stubs, zero Apple Intelligence impersonation):
///   1. Cloud `openagents/pq4a` via `https://openagents.com/api/v1` with full multi-turn thread
///      history + on-device iOS sandbox tools when logged into OpenAgents Cloud & compute != "local".
///   2. Explicit on-device sandbox workspace commands (`device status`, `list files`, `read`, `grep`,
///      `write`, `edit`, `js:`) executed directly in `Documents/Workspaces/default`.
///   3. Bundled on-device `Qwen3-0.6B-Q8_0` Metal GPU engine (`OnDeviceQwen3Host`, 610 MiB GGUF
///      read-only mmap + zero-copy Metal Q8_0 compute shaders) with full multi-turn history and
///      live token-by-token streaming (works 100% offline / airplane mode!).
@MainActor
final class ZeratulLocalDaemonHost {
    let threadStore: ZeratulLocalThreadStore
    let toolRuntime: ZeratulMobileToolRuntime
    let onDeviceModel: OnDeviceQwen3Host
    private var activeTask: Task<Void, Never>?
    private var warmTask: Task<Void, Never>?

    init(
        threadStore: ZeratulLocalThreadStore = ZeratulLocalThreadStore(),
        toolRuntime: ZeratulMobileToolRuntime = ZeratulMobileToolRuntime(),
        onDeviceModel: OnDeviceQwen3Host = .shared
    ) {
        self.threadStore = threadStore
        self.toolRuntime = toolRuntime
        self.onDeviceModel = onDeviceModel
    }

    static func isExplicitLocalToolPrompt(_ prompt: String) -> Bool {
        let lower = prompt.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return lower.hasPrefix("js:")
            || lower.hasPrefix("eval ")
            || lower.hasPrefix("read ")
            || lower.hasPrefix("cat ")
            || lower.hasPrefix("grep ")
            || lower.hasPrefix("search ")
            || lower.hasPrefix("list files")
            || lower == "list"
            || lower == "ls"
            || lower.contains("device status")
            || lower == "status"
            || lower.hasPrefix("write a scratch")
            || lower.hasPrefix("write scratch")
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
        return "Qwen3-0.6B (Metal)"
    }

    func warmOnDeviceModelIfNeeded(onStatus: @escaping @MainActor (String) -> Void) {
        guard onDeviceModel.isBundledModelPresent, !onDeviceModel.isLoaded, warmTask == nil else {
            return
        }
        warmTask = Task { @MainActor [weak self] in
            guard let self else { return }
            defer { self.warmTask = nil }
            _ = await self.onDeviceModel.ensureLoaded { stage, pct in
                Task { @MainActor in
                    onStatus(pct < 100 ? "\(stage) (\(pct)%)" : "")
                }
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
            defer {
                self.threadStore.updateThread(id: threadId, status: "idle")
                self.activeTask = nil
            }

            if zealotLoaded {
                self.emitTransientStatus("S1 Zealot 96M · Scrubbing prompt...", emit: emit)
            }
            let scrubbed = await scrubPrompt(prompt)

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
                    zealotLoaded: zealotLoaded,
                    startMs: startMs,
                    emit: emit
                )
                if outcome == .completed || Task.isCancelled {
                    return
                }
            }

            // 2. Direct On-Device Sandbox Tool Commands (instant deterministic tool cards & diffs)
            if Self.isExplicitLocalToolPrompt(scrubbed) {
                await self.runDeterministicOnDeviceToolTurn(
                    threadId: threadId,
                    prompt: scrubbed,
                    pairedHostCount: pairedHostCount,
                    zealotLoaded: zealotLoaded,
                    startMs: startMs,
                    emit: emit
                )
                return
            }

            // 3. Bundled On-Device Qwen3-0.6B-Q8_0 Metal GPU Engine (100% offline, full multi-turn streaming!)
            await self.runBundledOnDeviceQwen3Turn(
                threadId: threadId,
                prompt: scrubbed,
                priorHistory: priorHistory,
                pairedHostCount: pairedHostCount,
                zealotLoaded: zealotLoaded,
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

        let systemPrompt = """
        You are Zeratul (Psionic Code), running standalone on iOS powered by \(model) via OpenAgents Cloud with native on-device iOS sandbox tools.
        Available on-device tools operate on `Documents/Workspaces/default`: `list_dir`, `read`, `glob`, `grep`, `write`, `edit`, `js_eval`, `device_status`, `web_fetch`.
        Be direct, accurate, and concise. Use Markdown tables when summarizing structured data.
        """
        var messages: [[String: Any]] = [["role": "system", "content": systemPrompt]]
        for h in priorHistory {
            messages.append(["role": h.role, "content": h.content])
        }
        messages.append(["role": "user", "content": prompt])

        var firstTokenMs: Double?
        var totalIn = 0
        var totalOut = 0

        for round in 0..<6 {
            if Task.isCancelled {
                emit(threadStore.appendEvent(threadId: threadId, entry: ["type": "turn_aborted"]))
                return .completed
            }
            let payload: [String: Any] = [
                "model": model,
                "messages": messages,
                "tools": ZeratulMobileToolRuntime.openAiToolSchemas,
                "tool_choice": "auto",
                "stream": false
            ]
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
                        activeS2Label: model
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

    // MARK: - Backend 2: Bundled On-Device Qwen3-0.6B-Q8_0 Metal GPU Engine (100% Offline)

    private func runBundledOnDeviceQwen3Turn(
        threadId: String,
        prompt: String,
        priorHistory: [(role: String, content: String)],
        pairedHostCount: Int,
        zealotLoaded: Bool,
        startMs: Double,
        emit: @escaping ([String: Any]) -> Void
    ) async {
        let wsFiles = await toolRuntime.execute(
            name: "list_dir",
            arguments: ["path": "."],
            pairedHostCount: pairedHostCount,
            zealotLoaded: zealotLoaded,
            activeS2Label: "Qwen3-0.6B (Metal)"
        ).content
        let systemPrompt = """
        You are Zeratul, Psionic Code's on-device AI coding assistant running locally on iOS Metal GPU (Qwen3-0.6B-Q8_0).
        Local sandbox workspace (`Documents/Workspaces/default`) files: \(wsFiles.replacingOccurrences(of: "\n", with: ", ")).
        Be direct, clear, and concise. Use Markdown formatting when helpful.
        """

        emitTransientStatus(
            onDeviceModel.isLoaded ? "Qwen3-0.6B Metal · Prefilling..." : "Loading Qwen3-0.6B (610 MB)...",
            emit: emit
        )

        let genRes = await onDeviceModel.generateTurn(
            systemPrompt: systemPrompt,
            history: priorHistory,
            userPrompt: prompt,
            enableThinking: false,
            maxTokens: 384,
            temperature: 0.6,
            onLoadProgress: { stage, pct in
                Task { @MainActor in
                    self.emitTransientStatus("\(stage) (\(pct)%)", emit: emit)
                }
            },
            onToken: { piece, isThinking in
                Task { @MainActor in
                    guard !piece.isEmpty else { return }
                    let tag = isThinking ? "ReasoningDelta" : "Delta"
                    emit([
                        "seq": 0,
                        "type": "turn_event",
                        "event": ["_tag": tag, "text": piece]
                    ])
                }
            }
        )

        switch genRes {
        case .success(let res):
            if res.aborted {
                emit(threadStore.appendEvent(threadId: threadId, entry: ["type": "turn_aborted"]))
                return
            }
            let finalText = res.text.isEmpty ? "(No output generated)" : res.text
            emit(threadStore.appendEvent(threadId: threadId, entry: [
                "type": "turn_event",
                "event": [
                    "_tag": "Done",
                    "text": finalText,
                    "model": "Qwen3-0.6B-Q8_0 (Metal)",
                    "ttftMs": res.ttftMs,
                    "tokensPerSecond": res.tokensPerSecond,
                    "inputTokens": res.promptTokens,
                    "outputTokens": res.generatedTokens,
                    "elapsedMs": res.totalMs
                ]
            ]))
            emit(threadStore.appendEvent(threadId: threadId, entry: ["type": "turn_complete"]))
        case .failure(let err):
            emitHonestReply(
                threadId: threadId,
                text: "On-device Qwen3 Metal runtime error: `\(err.localizedDescription)`.",
                model: "Qwen3-0.6B-Q8_0 (Metal)",
                startMs: startMs,
                prompt: prompt,
                emit: emit
            )
        }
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
                ? "Evaluated on-device in `JavaScriptCore`:\n\n`\(res.content)`"
                : "JavaScriptCore evaluation error: `\(res.content)`"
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

            Ask anything directly on-device with **Qwen3-0.6B Metal**, or run local tools (**list files**, **read README.md**, **js: 6 * 7**).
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
            activeS2Label: activeS2BackendLabel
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
        if lastTool == "device_status" || lastTool == "list_dir" {
            return "read README.md"
        } else if lastTool == "read" {
            return "write a scratch note summarizing this"
        } else if lastTool == "write" || lastTool == "edit" {
            return "grep On-Device across workspace"
        } else if lastTool == "js_eval" {
            return "list files in workspace"
        }
        return "Show device status"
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
        if let p = args["path"] as? String, !p.isEmpty { return p }
        if let pat = args["pattern"] as? String, !pat.isEmpty { return pat }
        if let code = args["code"] as? String, !code.isEmpty { return String(code.prefix(40)) }
        if let u = args["url"] as? String, !u.isEmpty { return u }
        return name
    }
}
