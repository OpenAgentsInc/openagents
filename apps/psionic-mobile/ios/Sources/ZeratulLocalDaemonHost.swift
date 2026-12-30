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
///   - S1  : Opt-in `zealot-gate-96m-q8-v1` + 8 active ZCT1 v3.4c cartridges (`ZealotGymHost`,
///           104 MB read-only mmap) for BIO secret redact, safety dominance, `route`, `select`, `verify`.
///   - S1.5: Opt-in `dragoon-compact-300m-q8-v3` (`OnDeviceDragoonHost`, 291 MB DQ8V0001 ARM64 NEON)
///           for tool-output & context compaction with deterministic verbatim error verification.
///   - S2  : Cloud `openagents/pq4a` via `https://openagents.com/api/v1` (when logged in & compute != "local")
///           OR opt-in on-device `Qwen3-1.7B-Q4_0` Metal GPU (`OnDeviceQwen3Host`, 1.01 GB GGUF)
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
        if lower.hasPrefix("js:") || lower.hasPrefix("sync ") { return true }
        return Self.explicitLocalShortcutCommands.contains(lower)
    }
    private static let explicitLocalShortcutCommands: Set<String> = [
        "ls", "status", "device status", "show device status", "commits", "log", "git log", "repo log",
        "diff", "git diff", "repo diff", "map", "repo map", "reset repo", "repo reset"
    ]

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
        if onDeviceModel.isModelInstalled {
            return "Zeratul 3-Tier (1.7B Metal)"
        }
        return "Standalone iOS"
    }

    func warmOnDeviceModelIfNeeded(onStatus: @escaping @MainActor (String) -> Void) {
        guard warmTask == nil else { return }
        // Only warm models the user has explicitly opted in to download; zero auto-downloads.
        let needS1 = s1Zealot.isModelInstalled && !pmc_zealot_is_loaded()
        let needS15 = s15Dragoon.isModelInstalled && !s15Dragoon.isLoaded
        let needS2 = onDeviceModel.isModelInstalled && !onDeviceModel.isLoaded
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
        maxRounds: Int = 4,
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

            // 3. Full 3-Tier Standalone On-Device Zeratul Closed-Enum Agent Loop
            //    (#authority zeratul-local-loop.coax + S1 Zealot-96M + S1.5 Dragoon-300M + S2 Qwen3-1.7B constrained)
            await self.runBundledZeratul3TierAgentLoop(
                threadId: threadId,
                prompt: scrubbed,
                priorHistory: priorHistory,
                s1Pre: s1Pre,
                pairedHostCount: pairedHostCount,
                zealotLoaded: effectiveZealotLoaded,
                maxRounds: maxRounds,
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
                    "content": "Tool budget complete. Write a concise, grounded Markdown answer using the tool results above."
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

    // MARK: - Backend 2: #authority Coax Closed-Enum 3-Tier Standalone On-Device Zeratul Loop

    private static func cToolName(_ id: Int32) -> String {
        var b = [CChar](repeating: 0, count: 64); _ = zll_bridge_tool_name(id, &b, b.count); return String(cString: b)
    }

    private static func cCompilePrompt(_ st: OpaquePointer, stage: Int32, mask: UInt32 = 0, toolId: Int32 = 0, extra: String = "", maxBytes: Int32) -> String {
        var buf = [CChar](repeating: 0, count: Int(min(max(maxBytes + 1, 256), ZLL_BRIDGE_WM_MAX_PROMPT_BYTES + 1)))
        _ = extra.withCString { zll_bridge_wm_compile_prompt(st, stage, mask, toolId, $0, maxBytes, &buf, buf.count) }
        return String(cString: buf)
    }

    private static func cGroundedSchema(toolId: Int32, candidatePaths: [String]) -> String {
        var buf = [CChar](repeating: 0, count: 6144)
        if candidatePaths.isEmpty {
            _ = zll_bridge_tool_schema_json(toolId, &buf, buf.count)
            return String(cString: buf)
        }
        let cStrs = candidatePaths.map { strdup($0) }
        defer { cStrs.forEach { if let p = $0 { free(p) } } }
        var ptrs: [UnsafePointer<CChar>?] = cStrs.map { UnsafePointer($0) }
        _ = ptrs.withUnsafeMutableBufferPointer { zll_bridge_build_grounded_schema_json(toolId, $0.baseAddress, Int32(candidatePaths.count), &buf, buf.count) }
        return String(cString: buf)
    }

    private func runBundledZeratul3TierAgentLoop(
        threadId: String,
        prompt: String,
        priorHistory: [(role: String, content: String)],
        s1Pre: ZealotGymHost.S1PreTurnResult,
        pairedHostCount: Int,
        zealotLoaded: Bool,
        maxRounds: Int = 4,
        startMs: Double,
        emit: @escaping ([String: Any]) -> Void
    ) async {
        guard onDeviceModel.isModelInstalled else {
            emitHonestReply(
                threadId: threadId,
                text: "On-device model weights are not downloaded yet. Open **Menu → Local Models** to opt in and download S2 Qwen3 1.7B (1.01 GB) for offline inference, or **Log in** to use Cloud PQ4A.",
                model: "Local Models Required",
                startMs: startMs,
                prompt: prompt,
                emit: emit
            )
            return
        }
        guard let zllState = zll_bridge_state_new() else { return }
        defer { zll_bridge_state_free(zllState) }

        let hasRepoPack = toolRuntime.repoWorkspace.hasMountedPack
        let repoContext = toolRuntime.compactWorkspaceContextSummary()
        let routeClass: Int32 = s1Pre.routeVerdict.uppercased() == "DEEP_FRONTIER" ? 2 : (s1Pre.routeVerdict.uppercased() == "MEDIUM_EDIT" ? 1 : 0)
        let effectiveMaxRounds = max(1, maxRounds)

        for (idx, path) in s1Pre.selectedFiles.prefix(4).enumerated() {
            _ = path.withCString { p in zll_bridge_wm_upsert_file_slot(zllState, p, 1, 1, Int32(24_000 - idx * 1_000), "") }
        }

        var totalPromptTok = 0, totalGenTok = 0, dragoonCompactCount = 0, lastPromptBytes: Int32 = 1_500
        var firstTtftMs: Double?
        var lastModelName = "Qwen3-1.7B-Q4_0", finalAssistantText = ""
        var observedPaths: [String] = []

        func failMetal(_ err: Error) {
            emitHonestReply(threadId: threadId, text: "On-device S2 Qwen3-1.7B Metal runtime error: `\(err.localizedDescription)`.", model: "Zeratul 3-Tier (Metal Error)", startMs: startMs, prompt: prompt, emit: emit)
        }
        func ceilingBytes(_ maxCtx: Int32) -> Int32 { min(Int32(max(1_024, (Int(maxCtx) - 384) * 3)), ZLL_BRIDGE_WM_MAX_PROMPT_BYTES) }

        func runStageCForceAnswer(maxTokens: Int32, maxCtx: Int32) async -> Bool {
            emitTransientStatus("S2 Qwen3-1.7B Metal · Synthesizing answer...", emit: emit)
            let historyStr = priorHistory.suffix(2).map { "<|im_start|>\($0.role)\n\(String($0.content.prefix(200)))<|im_end|>\n" }.joined()
            let stageCChatML = Self.cCompilePrompt(zllState, stage: ZLL_BRIDGE_STAGE_FORCE_ANSWER, extra: historyStr, maxBytes: ceilingBytes(maxCtx))
            let res = await onDeviceModel.generateConstrained(
                chatml: stageCChatML, forbidToolOpen: true, maxTokens: maxTokens, temperature: 0.25,
                onLoadProgress: { stage, pct in Task { @MainActor in self.emitTransientStatus("S2 \(stage) (\(pct)%)", emit: emit) } },
                onToken: { piece, isThinking in
                    guard !piece.isEmpty, !isThinking else { return }
                    Task { @MainActor in emit(["seq": 0, "type": "turn_event", "event": ["_tag": "Delta", "text": piece]]) }
                }
            )
            switch res {
            case .failure(let err): failMetal(err); return false
            case .success(let g):
                if g.aborted { emit(threadStore.appendEvent(threadId: threadId, entry: ["type": "turn_aborted"])); return false }
                lastModelName = g.modelName; totalPromptTok += g.promptTokens; totalGenTok += g.generatedTokens
                if firstTtftMs == nil { firstTtftMs = g.ttftMs }
                finalAssistantText = g.text
                return true
            }
        }

        for round in 0..<effectiveMaxRounds {
            if Task.isCancelled { emit(threadStore.appendEvent(threadId: threadId, entry: ["type": "turn_aborted"])); return }

            let maxCtx = onDeviceModel.info?.maxCtx ?? 2048
            let maxBytes = ceilingBytes(maxCtx)
            _ = prompt.withCString { g in repoContext.withCString { r in zll_bridge_wm_set_goal(zllState, g, r, Int32(round), Int32(effectiveMaxRounds)) } }
            let plan = zll_bridge_plan_round(zllState, Int32(round), Int32(effectiveMaxRounds), maxCtx, zll_bridge_wm_estimate_tokens(lastPromptBytes), hasRepoPack, routeClass, ZLL_BRIDGE_TOOL_ANSWER, 0)

            if plan.mode == ZLL_BRIDGE_MODE_FORCE_ANSWER {
                if !(await runStageCForceAnswer(maxTokens: plan.max_gen_tokens, maxCtx: maxCtx)) { return }
                break
            }

            let chosenToolId: Int32
            if plan.mode == ZLL_BRIDGE_MODE_FORCED_TOOL {
                chosenToolId = plan.forced_tool_id
            } else {
                var legalIds: [Int32] = [ZLL_BRIDGE_TOOL_ANSWER]
                for tid in Int32(1)..<zll_bridge_tool_count() where zll_bridge_tool_is_callable(tid, plan.allowed_tool_mask) { legalIds.append(tid) }
                let stageAChatML = Self.cCompilePrompt(zllState, stage: ZLL_BRIDGE_STAGE_SELECT_ACTION, mask: plan.allowed_tool_mask, maxBytes: maxBytes)
                lastPromptBytes = Int32(stageAChatML.utf8.count)
                emitTransientStatus(onDeviceModel.isLoaded ? "S2 Qwen3-1.7B Metal · Selecting action (round \(round + 1))..." : "Loading S2 Qwen3-1.7B (1.01 GB)...", emit: emit)
                switch await onDeviceModel.scoreChoices(chatml: stageAChatML, choices: legalIds.map { Self.cToolName($0) }, onLoadProgress: { stage, pct in Task { @MainActor in self.emitTransientStatus("S2 \(stage) (\(pct)%)", emit: emit) } }) {
                case .failure(let err): failMetal(err); return
                case .success(let winIdx): chosenToolId = legalIds[winIdx]
                }
            }

            if chosenToolId == ZLL_BRIDGE_TOOL_ANSWER {
                if !(await runStageCForceAnswer(maxTokens: plan.max_gen_tokens, maxCtx: maxCtx)) { return }
                break
            }

            let toolName = Self.cToolName(chosenToolId)
            let groundedPaths = zll_bridge_tool_accepts_repo_path(chosenToolId)
                ? toolRuntime.groundedPathsForSchema(prompt: prompt, observedPaths: observedPaths, s1Selected: s1Pre.selectedFiles) : []
            let schemaJson = Self.cGroundedSchema(toolId: chosenToolId, candidatePaths: groundedPaths)
            let forcedPrefix = "<tool_call>\n{\"name\":\"\(toolName)\",\"arguments\":"
            let stopSuffix = "}\n</tool_call>"
            let stageBExtra = groundedPaths.isEmpty ? schemaJson : "\(schemaJson)\nKnown paths: \(groundedPaths.prefix(12).joined(separator: ", "))"
            let stageBChatML = Self.cCompilePrompt(zllState, stage: ZLL_BRIDGE_STAGE_TOOL_ARGS, mask: plan.allowed_tool_mask, toolId: chosenToolId, extra: stageBExtra, maxBytes: maxBytes)
            lastPromptBytes = Int32(stageBChatML.utf8.count)

            let argsJson: String
            switch await onDeviceModel.generateConstrained(chatml: stageBChatML, forcedPrefix: forcedPrefix, jsonSchema: schemaJson, stopSuffix: stopSuffix, forbidToolOpen: false, maxTokens: min(plan.max_gen_tokens, 192), temperature: 0.0, onToken: { _, _ in }) {
            case .failure(let err): failMetal(err); return
            case .success(let g):
                if g.aborted { emit(threadStore.appendEvent(threadId: threadId, entry: ["type": "turn_aborted"])); return }
                lastModelName = g.modelName; totalPromptTok += g.promptTokens; totalGenTok += g.generatedTokens
                if firstTtftMs == nil { firstTtftMs = g.ttftMs }
                argsJson = (g.text.hasPrefix(forcedPrefix) && g.text.hasSuffix(stopSuffix))
                    ? String(g.text.dropFirst(forcedPrefix.count).dropLast(stopSuffix.count)) : "{}"
            }

            if argsJson.withCString({ zll_bridge_admit_tool_call(zllState, chosenToolId, $0, plan.allowed_tool_mask) }) != ZLL_BRIDGE_ADMIT_OK {
                if !(await runStageCForceAnswer(maxTokens: plan.max_gen_tokens, maxCtx: maxCtx)) { return }
                break
            }

            let parsedArgs = (argsJson.data(using: .utf8).flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }) ?? [:]
            let toolRes = await runAndEmitTool(threadId: threadId, name: toolName, args: parsedArgs, pairedHostCount: pairedHostCount, zealotLoaded: zealotLoaded, emit: emit)
            _ = zll_bridge_record_tool_outcome(zllState, chosenToolId, toolRes.ok)

            if hasRepoPack, toolRes.ok {
                for line in toolRes.content.components(separatedBy: "\n").prefix(40) {
                    let tok = line.trimmingCharacters(in: CharacterSet(charactersIn: "- *` ")).split(whereSeparator: { $0 == " " || $0 == "(" || $0 == ":" }).first.map(String.init) ?? ""
                    if !tok.isEmpty, tok.utf8.count <= 64, !observedPaths.contains(tok), toolRuntime.repoWorkspace.readFile(tok) != nil { observedPaths.append(tok) }
                }
            }

            var modelPayload = toolRes.content
            if ["grep", "web_fetch", "js_eval"].contains(toolName),
               (modelPayload.count > 2400 || modelPayload.components(separatedBy: "\n").count > 48),
               s15Dragoon.isModelInstalled
            {
                emitTransientStatus("S1.5 Dragoon 300M · Compacting \(toolName)...", emit: emit)
                if let compacted = await s15Dragoon.compact(goal: prompt, toolOutput: modelPayload, maxTokens: 128, ffnWidth: 1408),
                   !compacted.compactedText.isEmpty, compacted.compactedText.count < modelPayload.count {
                    dragoonCompactCount += 1
                    modelPayload = compacted.compactedText
                    let dgNote = String(format: "S1.5 Dragoon 300M · %.0fms (%.0f tok/s, FFN %d) compacted `%@` %d→%d tok", compacted.totalMs, compacted.tokensPerSec, compacted.ffnWidth, toolName, compacted.rawInputTokens, compacted.outputTokens)
                    emit(threadStore.appendEvent(threadId: threadId, entry: ["type": "turn_event", "event": ["_tag": "ReasoningDelta", "text": dgNote]]))
                }
            }

            if toolRes.ok, let fp = (toolRes.filePath ?? (parsedArgs["path"] as? String)), !fp.isEmpty, toolName == "read" || toolName == "edit" || toolName == "write" {
                let sLine = Int32((parsedArgs["start_line"] as? Int) ?? 1)
                let eLine = Int32((parsedArgs["end_line"] as? Int) ?? max(Int(sLine), modelPayload.components(separatedBy: "\n").count))
                _ = fp.withCString { p in modelPayload.withCString { ex in zll_bridge_wm_upsert_file_slot(zllState, p, sLine, eLine, 30_000, ex) } }
            }
            let argSummary = Self.summarizeToolArgs(name: toolName, args: parsedArgs)
            let label = argSummary.isEmpty ? toolName : "\(toolName)(\(argSummary))"
            _ = label.withCString { lb in modelPayload.withCString { dg in zll_bridge_wm_record_tool_digest(zllState, chosenToolId, Int32(round), toolRes.ok, lb, dg) } }
        }

        var s1VerifyTag = ""
        if zealotLoaded || pmc_zealot_is_loaded() {
            emitTransientStatus("S1 Zealot 96M · Verifying...", emit: emit)
            let verifyDigest = Self.cCompilePrompt(zllState, stage: ZLL_BRIDGE_STAGE_VERIFY_DIGEST, maxBytes: 2_560)
            let vRes = await s1Zealot.runS1Verify(goal: prompt, transcript: verifyDigest, reply: finalAssistantText)
            if vRes.loaded { s1VerifyTag = String(format: " · S1=%@ (%.0fms)", vRes.verdict, vRes.latencyMs) }
        }

        let elapsedMs = max(1, Date().timeIntervalSince1970 * 1000.0 - startMs)
        let tps = Double(max(1, totalGenTok)) / max(0.05, elapsedMs / 1000.0)
        let modelBadge = "Zeratul (\(lastModelName) Metal + S1 96M\(dragoonCompactCount > 0 ? " + S1.5 Dragoon" : ""))\(s1VerifyTag)"

        emit(threadStore.appendEvent(threadId: threadId, entry: [
            "type": "turn_event",
            "event": ["_tag": "Done", "text": finalAssistantText, "model": modelBadge, "ttftMs": firstTtftMs ?? elapsedMs, "tokensPerSecond": tps, "inputTokens": totalPromptTok, "outputTokens": totalGenTok, "elapsedMs": elapsedMs]
        ]))
        emit(threadStore.appendEvent(threadId: threadId, entry: ["type": "turn_complete"]))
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
