import Foundation
#if canImport(FoundationModels)
import FoundationModels
#endif

/// In-process Standalone iOS Zeratul Agent Runtime (`ZeratulLocalDaemonHost`).
///
/// Runs 100% natively on iPhone/iPad with zero Mac paired, emitting the exact same
/// daemon log entry stream (`turn_start`, `ReasoningDelta`, `ToolCallStart`, `ToolCallResult`,
/// `Delta`, `Done` with TTFT/tok/s/usage, `turn_complete`) into `PureGpuZeratulViewController`
/// and persisting threads in `ZeratulLocalThreadStore`.
///
/// S2 Execution Priority (zero fake stubs, 100% honest provenance):
///   1. Cloud `openagents/pq4a` via `https://openagents.com/api/v1` when signed in & compute != "local"
///   2. On-device Apple `FoundationModels` (`SystemLanguageModel.default`, iOS 26+) when available
///   3. Direct on-device deterministic sandbox tool execution (`list_dir`, `read`, `grep`, `write`,
///      `edit`, `js_eval`, `device_status`, `web_fetch`) + transparent S2 readiness report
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

    static var isOnDeviceFoundationModelsUsable: Bool {
        #if targetEnvironment(simulator)
        return false
        #else
        return AppleFmRecapHost().isFoundationModelsAvailable()
        #endif
    }

    private static func isExplicitLocalToolPrompt(_ prompt: String) -> Bool {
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

    var activeS2BackendLabel: String {
        if let vault = KeychainHostVault.shared.loadCloudVault(), !vault.accessToken.isEmpty {
            return "openagents/pq4a (Cloud)"
        }
        if Self.isOnDeviceFoundationModelsUsable {
            return "apple-fm (On-Device)"
        }
        return "zeratul-ios (On-Device Tools)"
    }

    func abortCurrentTurn() {
        activeTask?.cancel()
        activeTask = nil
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

            let scrubbed = await scrubPrompt(prompt)

            // 1. Direct Cloud PQ4A multi-round tool loop via https://openagents.com/api/v1 (if signed in & allowed)
            if computeTarget != "local",
               let cloudVault = KeychainHostVault.shared.loadCloudVault(),
               !cloudVault.accessToken.isEmpty
            {
                let cloudModel = (computeTarget == "tee")
                    ? PureGpuZeratulViewController.cloudPq4aModelId
                    : PureGpuZeratulViewController.cloudFastPq4aModelId
                let ok = await self.runCloudPq4aToolLoop(
                    threadId: threadId,
                    prompt: scrubbed,
                    cloudVault: cloudVault,
                    model: cloudModel,
                    pairedHostCount: pairedHostCount,
                    zealotLoaded: zealotLoaded,
                    startMs: startMs,
                    emit: emit
                )
                if ok || Task.isCancelled {
                    return
                }
            }

            // 2. On-device Apple FoundationModels (iOS 26+ real hardware, 100% offline)
            //    for open-ended prompts; explicit local workspace/status commands execute
            //    real sandbox tools directly below so tool & diff cards always stay grounded.
            if !Self.isExplicitLocalToolPrompt(scrubbed), Self.isOnDeviceFoundationModelsUsable {
                let ok = await self.runOnDeviceFoundationModelTurn(
                    threadId: threadId,
                    prompt: scrubbed,
                    pairedHostCount: pairedHostCount,
                    zealotLoaded: zealotLoaded,
                    startMs: startMs,
                    emit: emit
                )
                if ok || Task.isCancelled {
                    return
                }
            }

            // 3. Direct On-Device Deterministic Sandbox Execution (100% offline, works on Simulator & every iPhone)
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

    // MARK: - Backend 1: Cloud PQ4A via https://openagents.com/api/v1 with On-Device iOS Tools

    private func runCloudPq4aToolLoop(
        threadId: String,
        prompt: String,
        cloudVault: StoredCloudVault,
        model: String,
        pairedHostCount: Int,
        zealotLoaded: Bool,
        startMs: Double,
        emit: @escaping ([String: Any]) -> Void
    ) async -> Bool {
        let origin = cloudVault.origin.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            ? "https://openagents.com"
            : cloudVault.origin.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = URL(string: "\(origin.hasSuffix("/") ? String(origin.dropLast()) : origin)/api/v1/chat/completions") else {
            return false
        }

        let systemPrompt = """
        You are Zeratul running standalone inside Psionic Code on iOS.
        You have direct access to sandboxed on-device tools (`list_dir`, `read`, `grep`, `write`, `edit`, `js_eval`, `device_status`, `web_fetch`) operating on the local iOS workspace (`Documents/Workspaces/default`).
        Be concise, crisp, and accurate. Use Markdown tables when summarizing structured data.
        If the user asks to run host shell commands, git push to private SSH repos, or native macOS builds, explain that pairing a Mac (`Menu -> Pair`) upgrades this thread with remote bash & 35B Metal.
        """
        var messages: [[String: Any]] = [
            ["role": "system", "content": systemPrompt],
            ["role": "user", "content": prompt]
        ]

        var firstTokenMs: Double?
        var totalIn = 0
        var totalOut = 0

        for round in 0..<6 {
            if Task.isCancelled {
                emit(threadStore.appendEvent(threadId: threadId, entry: ["type": "turn_aborted"]))
                return true
            }
            let payload: [String: Any] = [
                "model": model,
                "messages": messages,
                "tools": ZeratulMobileToolRuntime.openAiToolSchemas,
                "tool_choice": "auto",
                "stream": false
            ]
            guard let bodyData = try? JSONSerialization.data(withJSONObject: payload) else { return false }
            var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 45)
            req.httpMethod = "POST"
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.setValue("Bearer \(cloudVault.accessToken)", forHTTPHeaderField: "Authorization")
            req.httpBody = bodyData

            do {
                let (data, resp) = try await URLSession.shared.data(for: req)
                let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
                guard code >= 200 && code < 300,
                      let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                      let choices = obj["choices"] as? [[String: Any]],
                      let msg = choices.first?["message"] as? [String: Any]
                else {
                    return false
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
                            "reasoning": reasoning,
                            "model": model,
                            "ttftMs": firstTokenMs ?? elapsedMs,
                            "tokensPerSecond": tps,
                            "inputTokens": totalIn,
                            "outputTokens": estOut,
                            "elapsedMs": elapsedMs
                        ]
                    ]))
                    emit(threadStore.appendEvent(threadId: threadId, entry: ["type": "turn_complete"]))
                    return true
                }

                // Append assistant tool-call turn and execute real on-device tools
                messages.append(msg)
                for (ti, tc) in toolCalls.enumerated() {
                    let tcId = (tc["id"] as? String) ?? "ios_tc_\(round)_\(ti)"
                    let fn = (tc["function"] as? [String: Any]) ?? [:]
                    let name = (fn["name"] as? String) ?? "tool"
                    let rawArgs = (fn["arguments"] as? String) ?? "{}"
                    let parsedArgs = (rawArgs.data(using: .utf8).flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }) ?? [:]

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
            } catch {
                return false
            }
        }
        return false
    }

    // MARK: - Backend 2: On-Device Apple FoundationModels (iOS 26+ 100% Offline)

    private func runOnDeviceFoundationModelTurn(
        threadId: String,
        prompt: String,
        pairedHostCount: Int,
        zealotLoaded: Bool,
        startMs: Double,
        emit: @escaping ([String: Any]) -> Void
    ) async -> Bool {
        #if canImport(FoundationModels)
        if #available(iOS 26.0, *), SystemLanguageModel.default.isAvailable {
            do {
                let workspaceFiles = await toolRuntime.execute(
                    name: "list_dir",
                    arguments: ["path": "."],
                    pairedHostCount: pairedHostCount,
                    zealotLoaded: zealotLoaded,
                    activeS2Label: "apple-fm (On-Device)"
                ).content
                let instructions = """
                You are Zeratul running 100% on-device on iOS.
                Active local sandbox workspace (`Documents/Workspaces/default`) files:
                \(workspaceFiles)
                Be concise, technical, and helpful. Use Markdown tables when summarizing structured items.
                """
                let session = LanguageModelSession(instructions: instructions)
                let stream = session.streamResponse(to: prompt)
                var accumulated = ""
                var ttftMs: Double?
                for try await partial in stream {
                    if Task.isCancelled {
                        emit(threadStore.appendEvent(threadId: threadId, entry: ["type": "turn_aborted"]))
                        return true
                    }
                    let latest = partial.content
                    if latest.count > accumulated.count {
                        let delta = String(latest.dropFirst(accumulated.count))
                        accumulated = latest
                        if ttftMs == nil {
                            ttftMs = max(1, Date().timeIntervalSince1970 * 1000.0 - startMs)
                        }
                        emit(threadStore.appendEvent(threadId: threadId, entry: [
                            "type": "turn_event",
                            "event": ["_tag": "Delta", "text": delta]
                        ]))
                    }
                }
                let elapsedMs = max(1, Date().timeIntervalSince1970 * 1000.0 - startMs)
                let outTok = max(1, accumulated.count / 4)
                let tps = Double(outTok) / max(0.05, elapsedMs / 1000.0)
                emit(threadStore.appendEvent(threadId: threadId, entry: [
                    "type": "turn_event",
                    "event": [
                        "_tag": "Done",
                        "text": accumulated,
                        "model": "apple-fm-ondevice",
                        "ttftMs": ttftMs ?? elapsedMs,
                        "tokensPerSecond": tps,
                        "inputTokens": max(1, (prompt.count + workspaceFiles.count) / 4),
                        "outputTokens": outTok,
                        "elapsedMs": elapsedMs
                    ]
                ]))
                emit(threadStore.appendEvent(threadId: threadId, entry: ["type": "turn_complete"]))
                return true
            } catch {
                return false
            }
        }
        #endif
        return false
    }

    // MARK: - Backend 3: Deterministic On-Device Sandbox Execution (Works Offline Everywhere)

    private func runDeterministicOnDeviceToolTurn(
        threadId: String,
        prompt: String,
        pairedHostCount: Int,
        zealotLoaded: Bool,
        startMs: Double,
        emit: @escaping ([String: Any]) -> Void
    ) async {
        let lower = prompt.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let firstTokenMs = max(1, Date().timeIntervalSince1970 * 1000.0 - startMs)

        // Emit crisp S1 reasoning trace showing real on-device routing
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

            Try **list files**, **read README.md**, **grep Zeratul**, **js: 2 ** 16**, or **write a scratch note**. Pair a Mac anytime from `•••` → **Pair** for 35B Metal & remote bash.
            """
        }

        let elapsedMs = max(1, Date().timeIntervalSince1970 * 1000.0 - startMs)
        let outTok = max(1, finalReply.count / 4)
        let tps = Double(outTok) / max(0.05, elapsedMs / 1000.0)

        emit(threadStore.appendEvent(threadId: threadId, entry: [
            "type": "turn_event",
            "event": [
                "_tag": "Done",
                "text": finalReply,
                "model": "zeratul-ios-local",
                "ttftMs": firstTokenMs,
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
    /// on-device FoundationModels if available, or context-aware next local workspace action).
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

        #if canImport(FoundationModels) && !targetEnvironment(simulator)
        if #available(iOS 26.0, *), Self.isOnDeviceFoundationModelsUsable {
            let session = LanguageModelSession(
                instructions: "Suggest ONE short next user message (5-12 words, plain text, no quotes) to continue this coding conversation."
            )
            if let res = try? await session.respond(
                to: "User: \(lastUserPrompt.prefix(240))\nAssistant: \(lastAssistantResponse.prefix(500))",
                options: GenerationOptions(maximumResponseTokens: 40)
            ), let cleaned = Self.sanitizeSuggestion(res.content, lastUserPrompt: lastUserPrompt) {
                return cleaned
            }
        }
        #endif

        // Context-aware deterministic follow-up based on the last executed local tool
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
        return "Show live device status and workspace files"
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
