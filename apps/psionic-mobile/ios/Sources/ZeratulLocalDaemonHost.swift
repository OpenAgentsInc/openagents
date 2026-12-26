import Foundation

/// In-process Standalone iOS Zeratul Agent Runtime (`ZeratulLocalDaemonHost`).
///
/// Runs natively on iPhone/iPad with zero Mac paired, emitting the exact same
/// daemon log entry stream (`turn_start`, `ReasoningDelta`, `ToolCallStart`, `ToolCallResult`,
/// `Delta`, `Done` with TTFT/tok/s/usage, `turn_complete`) into `PureGpuZeratulViewController`
/// and persisting threads in `ZeratulLocalThreadStore`.
///
/// S2 Execution Priority (100% honest provenance — NEVER impersonates Apple Intelligence):
///   1. Cloud `openagents/pq4a` via `https://openagents.com/api/v1` with full multi-turn thread
///      history + on-device iOS sandbox tools (`list_dir`, `read`, `glob`, `grep`, `write`, `edit`,
///      `js_eval`, `device_status`, `web_fetch`) when logged into OpenAgents Cloud.
///   2. Direct on-device deterministic sandbox tool execution (works 100% offline with zero
///      Mac and zero login) + transparent Cloud Login / Mac Pair instructions for open-ended chat.
@MainActor
final class ZeratulLocalDaemonHost {
    let threadStore: ZeratulLocalThreadStore
    let toolRuntime: ZeratulMobileToolRuntime
    private var activeTask: Task<Void, Never>?

    init(
        threadStore: ZeratulLocalThreadStore = ZeratulLocalThreadStore(),
        toolRuntime: ZeratulMobileToolRuntime = ZeratulMobileToolRuntime()
    ) {
        self.threadStore = threadStore
        self.toolRuntime = toolRuntime
    }

    static func isExplicitLocalToolPrompt(_ prompt: String) -> Bool {
        let lower = prompt.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return lower.hasPrefix("js:")
            || lower.hasPrefix("eval ")
            || lower.contains("calculate ")
            || lower.contains("read ")
            || lower.hasPrefix("cat ")
            || lower.contains("grep ")
            || lower.contains("search ")
            || lower.contains("create ")
            || lower.contains("write ")
            || lower.contains("edit ")
            || lower.contains("list")
            || lower.contains("files")
            || lower.contains("workspace")
            || lower.contains("device status")
            || lower == "status"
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
        return "Local Tools"
    }

    func abortCurrentTurn() {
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
        activeTask?.cancel()
        let startMs = Date().timeIntervalSince1970 * 1000.0
        threadStore.updateThread(id: threadId, status: "running")

        // Snapshot prior turns BEFORE appending the current turn_start so Cloud PQ4A gets exact multi-turn history.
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
                if case let .authExpired(code) = outcome {
                    self.emitHonestReply(
                        threadId: threadId,
                        text: "Your OpenAgents Cloud session expired (HTTP \(code)). Tap **••• → Log in** to reconnect **Cloud PQ4A**, or run local tools (`list files`, `read README.md`, `device status`).",
                        model: "zeratul-ios-local",
                        startMs: startMs,
                        prompt: scrubbed,
                        emit: emit
                    )
                    return
                }
            }

            // 2. Direct On-Device Deterministic Sandbox Execution (100% offline, never fakes an LLM!)
            await self.runDeterministicOnDeviceToolTurn(
                threadId: threadId,
                prompt: scrubbed,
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

    private static func buildConversationHistory(from events: [[String: Any]]) -> [[String: Any]] {
        var turns: [[String: Any]] = []
        for entry in events {
            let type = (entry["type"] as? String) ?? ""
            if type == "turn_start", let p = (entry["prompt"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !p.isEmpty {
                turns.append(["role": "user", "content": p])
            } else if type == "turn_event", let ev = entry["event"] as? [String: Any] {
                let tag = (ev["_tag"] as? String) ?? ""
                if tag == "Done", let t = (ev["text"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !t.isEmpty {
                    turns.append(["role": "assistant", "content": String(t.prefix(3_000))])
                }
            }
        }
        if turns.count > 16 {
            turns = Array(turns.suffix(16))
        }
        return turns
    }

    // MARK: - Backend 1: Cloud PQ4A via https://openagents.com/api/v1 with Full History + On-Device iOS Tools

    private func runCloudPq4aToolLoop(
        threadId: String,
        prompt: String,
        priorHistory: [[String: Any]],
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
        If the user asks for host bash commands, private SSH git operations, or local macOS builds, let them know they can pair a Mac anytime from `••• → Pair`.
        """
        var messages: [[String: Any]] = [["role": "system", "content": systemPrompt]]
        messages.append(contentsOf: priorHistory)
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

    // MARK: - Backend 2: Deterministic On-Device Sandbox Execution (100% Honest, Zero Fake LLM)

    private func runDeterministicOnDeviceToolTurn(
        threadId: String,
        prompt: String,
        pairedHostCount: Int,
        zealotLoaded: Bool,
        startMs: Double,
        emit: @escaping ([String: Any]) -> Void
    ) async {
        let lower = prompt.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()

        if !Self.isExplicitLocalToolPrompt(prompt) {
            let reply = """
            Standalone iOS local tools are ready, and on-device S2 model weights aren't bundled yet.

            - Tap **••• → Log in** to run **Cloud PQ4A** (`openagents/pq4a`) directly on iOS with zero Mac required.
            - Tap **••• → Pair** to connect a Mac for 35B Metal & remote bash.
            - Or run local sandbox commands right now: **device status**, **list files**, **read README.md**, **grep Zeratul**, **js: 6 * 7**, or **write a scratch note**.
            """
            emitHonestReply(
                threadId: threadId,
                text: reply,
                model: "zeratul-ios-local",
                startMs: startMs,
                prompt: prompt,
                emit: emit
            )
            return
        }

        let routeReason = "On-device S1 route: executing natively inside iOS sandbox (`Documents/Workspaces/default`, 0 Mac required)."
        emit(threadStore.appendEvent(threadId: threadId, entry: [
            "type": "turn_event",
            "event": ["_tag": "ReasoningDelta", "text": routeReason]
        ]))

        var finalReply = ""

        if lower.hasPrefix("js:") || lower.hasPrefix("eval ") || lower.contains("calculate ") {
            let expr = lower.hasPrefix("js:")
                ? String(prompt.dropFirst(3)).trimmingCharacters(in: .whitespaces)
                : (lower.hasPrefix("eval ") ? String(prompt.dropFirst(5)).trimmingCharacters(in: .whitespaces) : prompt)
            let res = await runAndEmitTool(
                threadId: threadId, name: "js_eval", args: ["code": expr],
                pairedHostCount: pairedHostCount, zealotLoaded: zealotLoaded, emit: emit
            )
            finalReply = res.ok
                ? "Evaluated on-device in `JavaScriptCore`:\n\n`\(res.content)`"
                : "JavaScriptCore evaluation error: `\(res.content)`"
        } else if lower.contains("read ") || lower.hasPrefix("cat ") {
            let target = prompt.components(separatedBy: .whitespaces).last ?? "README.md"
            let res = await runAndEmitTool(
                threadId: threadId, name: "read", args: ["path": target],
                pairedHostCount: pairedHostCount, zealotLoaded: zealotLoaded, emit: emit
            )
            finalReply = res.ok
                ? "Read `\(target)` from your on-device iOS workspace:\n\n```\n\(res.content)\n```"
                : res.content
        } else if lower.contains("grep ") || lower.contains("search ") {
            let term = prompt.components(separatedBy: .whitespaces).last ?? "Zeratul"
            let res = await runAndEmitTool(
                threadId: threadId, name: "grep", args: ["pattern": term],
                pairedHostCount: pairedHostCount, zealotLoaded: zealotLoaded, emit: emit
            )
            finalReply = "Search results for `\(term)` in `Documents/Workspaces/default`:\n\n```\n\(res.content)\n```"
        } else if lower.contains("create ") || lower.contains("write ") || lower.contains("edit ") {
            let fileName = "scratch-note.md"
            let body = "# On-Device Note\n\nPrompt: \(prompt)\n\nSaved locally on iOS at `\(ISO8601DateFormatter().string(from: Date()))`.\n"
            let res = await runAndEmitTool(
                threadId: threadId, name: "write", args: ["path": fileName, "content": body],
                pairedHostCount: pairedHostCount, zealotLoaded: zealotLoaded, emit: emit
            )
            finalReply = res.ok
                ? "Updated `\(fileName)` directly inside your local iOS workspace (`Documents/Workspaces/default`)."
                : res.content
        } else if lower.contains("list") || lower.contains("files") || lower.contains("workspace") {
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

            Try **list files**, **read README.md**, **grep Zeratul**, **js: 6 * 7**, or **write a scratch note**. Tap **••• → Log in** for Cloud PQ4A or **••• → Pair** for a Mac.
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
    /// or context-aware next local workspace command — never Apple Intelligence).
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
