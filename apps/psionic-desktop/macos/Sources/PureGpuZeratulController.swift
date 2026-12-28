import AppKit
import Foundation

// MARK: - Live Local Zeratul Transcript Models, Markdown Tokenizer, & SSE Reducer

enum ZeratulNodeKind: String, Codable {
    case user
    case thinking
    case assistant
    case tool
    case diff
    case error
}

struct ZeratulMessageMetrics: Equatable {
    var model: String = ""
    var provider: String = ""
    var ttftMs: Double = 0
    var tokensPerSec: Double = 0
    var outputTokens: Int = 0
    var inputTokens: Int = 0
    var cachedInputTokens: Int = 0
    var elapsedMs: Double = 0

    var hasAnyData: Bool {
        ttftMs > 0 || tokensPerSec > 0 || outputTokens > 0 || !model.isEmpty
    }

    /// Formats per-message metadata matching web app's `formatTurnInfoText`:
    /// `<model> · <X.Y> tok/s · <Nms|X.Ys> TTFT · <in> in / <out> out · <elapsed>`
    func formattedSummary() -> String {
        var parts: [String] = []
        if !model.isEmpty {
            parts.append(model)
        }
        if tokensPerSec > 0 {
            parts.append(String(format: "%.1f tok/s", tokensPerSec))
        }
        if ttftMs > 0 {
            if ttftMs < 1000 {
                parts.append("\(Int(ttftMs.rounded()))ms TTFT")
            } else {
                parts.append(String(format: "%.1fs TTFT", ttftMs / 1000.0))
            }
        }
        if outputTokens > 0 {
            if inputTokens > 0 {
                parts.append("\(inputTokens) in / \(outputTokens) out")
            } else {
                parts.append("\(outputTokens) out")
            }
        }
        if elapsedMs > 0 {
            if elapsedMs < 1000 {
                parts.append("\(Int(elapsedMs.rounded()))ms")
            } else {
                parts.append(String(format: "%.1fs", elapsedMs / 1000.0))
            }
        }
        return parts.isEmpty ? "No telemetry recorded" : parts.joined(separator: " · ")
    }
}

struct ZeratulLockConflictPrompt: Equatable {
    let holderPid: Int
    let holderCmd: String
    let reason: String
    var inProgress: Bool = false
    var progressLabel: String = ""
}

struct ZeratulLiveApproval {
    let approvalId: String
    let numericId: UInt64
    let toolName: String
    let summary: String
    let command: String
    var broker: cui3d_zeratul_approval_broker_t
}

typealias GpuTableAlign = PureGpuTableAlign

struct GpuMarkdownTable {
    let headers: [[PureGpuDesktopEngine.StyledToken]]
    let alignments: [GpuTableAlign]
    let rows: [[[PureGpuDesktopEngine.StyledToken]]]
    let firstTokenIndex: Int
}

enum GpuMarkdownBlock {
    case tokens([PureGpuDesktopEngine.StyledToken], startTokenIndex: Int)
    case table(GpuMarkdownTable)
}

typealias TableDecorKind = PureGpuTableDecorKind

struct TableDecorRect {
    let rect: SIMD4<Float>
    let kind: TableDecorKind
    let tokenIndex: Int
}

struct LaidOutGpuMarkdownTable {
    let placed: [PureGpuDesktopEngine.PlacedGlyph]
    let pillRects: [(rect: SIMD4<Float>, tokenIndex: Int)]
    let decorRects: [TableDecorRect]
    let height: Float
}

struct ZeratulTranscriptItem {
    let id: String
    let kind: ZeratulNodeKind
    var title: String
    var text: String
    var toolName: String = ""
    var toolSummary: String = ""
    var toolOutput: String = ""
    var toolStatus: String = "ok"
    var burstCount: Int = 1
    var burstIds: Set<String> = []
    var burstSteps: [String] = []
    var diffFilePath: String = ""
    var diffAdded: Int = 0
    var diffRemoved: Int = 0
    var expanded: Bool = false
    var userToggled: Bool = false
    var expandAnim: Float = 0.0
    var expandVel: Float = 0.0
    var isStreaming: Bool = false
    var startedAt: Double = 0
    var copiedAt: Double? = nil
    var metrics = ZeratulMessageMetrics()
    var infoExpanded: Bool = false
    var infoExpandAnim: Float = 0.0
    var infoExpandVel: Float = 0.0
    var firstDeltaTsMs: Double = 0
    var lastDeltaTsMs: Double = 0
    var deltaChunkCount: Int = 0

    // Cached layout for Metal Pass 2 & Pass 3
    var cachedBlocks: [GpuMarkdownBlock] = []
    var cachedTokens: [PureGpuDesktopEngine.StyledToken] = []
    var cachedSourceLen: Int = -1
    var cachedExpanded: Bool = false
    var tokenArrivalTimes: [Double] = []
    var layoutWidth: Float = 0
    var placed: [PureGpuDesktopEngine.PlacedGlyph] = []
    var pillRects: [(rect: SIMD4<Float>, tokenIndex: Int)] = []
    var tableDecorRects: [TableDecorRect] = []
    var expandedContentHeight: Float = 72
    var contentHeight: Float = 72
}

extension PureGpuDesktopEngine {
    // MARK: - Boot & Connect to Real Local Zeratul (`~/.openagents/psionic-code/service.json`)

    func enableLiveZeratul(initialCwd: String? = nil) {
        liveZeratulEnabled = true
        let env = ProcessInfo.processInfo.environment
        let fm = FileManager.default
        let explicitCwd = initialCwd ?? env["PSIONIC_DESKTOP_CWD"]
        let home = fm.homeDirectoryForCurrentUser.path
        let defaultRepoPath = "\(home)/work/openagents"
        let currentDir = fm.currentDirectoryPath
        let currentDirHasGit = currentDir != "/" && !currentDir.isEmpty && fm.fileExists(atPath: "\(currentDir)/.git")
        let defaultRepoHasGit = fm.fileExists(atPath: "\(defaultRepoPath)/.git")

        if let explicitCwd, !explicitCwd.isEmpty, explicitCwd != "/" {
            workspaceCwd = (explicitCwd as NSString).expandingTildeInPath
        } else if currentDirHasGit {
            // Prefer the real local git repository so git commands (`git log`, `git status`, `git diff`)
            // work directly and are never trapped inside a `.git`-less `~/.openagents/` materialized folder.
            workspaceCwd = (currentDir as NSString).expandingTildeInPath
        } else if defaultRepoHasGit {
            workspaceCwd = defaultRepoPath
        } else if !fenixSandbox.summary.isDemoPack && fenixSandbox.summary.fileCount > 0,
                  let matDir = fenixSandbox.ensureMaterializedDirForCurrentRepo()
        {
            workspaceCwd = matDir.path
        } else if currentDir != "/" && !currentDir.isEmpty {
            workspaceCwd = (currentDir as NSString).expandingTildeInPath
        } else {
            workspaceCwd = home
        }

        zeratulActivity = "Connecting to local Zeratul daemon..."
        bootstrapTask?.cancel()
        bootstrapTask = Task { @MainActor [weak self] in
            guard let self else { return }
            await self.connectAndBootstrapZeratul()
        }

        stackPollTask?.cancel()
        stackPollTask = Task { @MainActor [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 5_000_000_000)
                guard let self, !Task.isCancelled else { break }
                let prevS1 = self.stackStatus.lastSystemOneSummary
                var next = await self.daemonClient.probeStackStatus()
                if next.lastSystemOneSummary.isEmpty {
                    next.lastSystemOneSummary = prevS1
                }
                self.stackStatus = next
                if self.waitingForLocalMetal && !next.qwen4Contested {
                    self.waitingForLocalMetal = false
                    self.zeratulActivity = "Local Metal free — securing local PQ4A..."
                    let secured = await self.daemonClient.ensureStackReady(action: "check", allowDaemonRestart: false)
                    self.stackStatus = await self.daemonClient.probeStackStatus()
                    if secured.s2Mode == "local" {
                        let localBase = secured.s2BaseUrl ?? "http://127.0.0.1:8093/v1"
                        self.lockConflictPrompt = nil
                        self.userPinnedLocalMetal = true
                        self.activeSessionProvider = "psionic-local"
                        self.activeSessionModel = ZeratulDaemonClient.zeratulModelId
                        if let sid = self.activeSessionId {
                            if let applied = await self.daemonClient.updateSessionModel(
                                sessionId: sid,
                                model: ZeratulDaemonClient.zeratulModelId,
                                provider: "psionic-local",
                                baseUrl: localBase
                            ) {
                                self.activeSessionModel = applied.model
                                self.activeSessionProvider = applied.provider
                            }
                        }
                        self.zeratulActivity = "Local Metal PQ4A secured"
                    }
                }
                if next.daemonConnected, let sessions = try? await self.daemonClient.listSessions(limit: 6) {
                    self.recentSessions = sessions
                    if let sid = self.activeSessionId,
                       let activeSummary = sessions.first(where: { $0.id == sid })
                    {
                        await self.catchUpActiveSessionIfNeeded(
                            sessionId: sid,
                            latestSeq: activeSummary.latestSeq,
                            daemonStatus: activeSummary.status,
                            lastError: activeSummary.lastError
                        )
                    }
                }
            }
        }
    }

    func shutdownLiveZeratul() {
        cancelDeferredLiveHydration()
        bootstrapTask?.cancel()
        stackPollTask?.cancel()
        suggestionTask?.cancel()
        activeSseConnection?.cancel()
        activeSseConnection = nil
    }

    func connectAndBootstrapZeratul() async {
        do {
            zeratulActivity = "Setting up Zeratul stack (Daemon + PQ4A + Zealot + Dragoon)..."
            _ = try await daemonClient.ensureConnected(allowAutostart: true)
            let ensured = await daemonClient.ensureStackReady(action: "check", allowDaemonRestart: true)
            var st = await daemonClient.probeStackStatus()
            if ensured.contested {
                let reason = ensured.reason ?? "Local Metal PQ4A is busy with another process"
                st.lastSystemOneSummary = "\(reason) — awaiting choice"
                lockConflictPrompt = ZeratulLockConflictPrompt(
                    holderPid: ensured.holderPid,
                    holderCmd: ensured.holderCmd.isEmpty ? "psionic-qwen4-serve" : ensured.holderCmd,
                    reason: reason
                )
            } else {
                lockConflictPrompt = nil
                st.lastSystemOneSummary = stackStatus.lastSystemOneSummary
            }
            stackStatus = st

            let existing = (try? await daemonClient.listSessions(limit: 6)) ?? []
            recentSessions = existing
            onNeedsRedraw?()

            if let resumeId = ProcessInfo.processInfo.environment["PSIONIC_RESUME_SESSION"],
               !resumeId.isEmpty
            {
                await openExistingZeratulSession(sessionId: resumeId)
                return
            }

            await createFreshZeratulSession(andSendPrompt: nil, preserveLocalTranscript: true)
        } catch {
            zeratulTurnStatus = "error"
            zeratulActivity = "Daemon offline"
            appendZeratulError(error.localizedDescription)
        }
    }

    func resolveLockConflictUseCloud() {
        lockConflictPrompt = nil
        waitingForLocalMetal = false
        userPinnedLocalMetal = false
        activeSessionProvider = "openagents"
        activeSessionModel = "openagents/pq4a"
        zeratulActivity = "Using Cloud PQ4A (benchmark untouched)"
        if let sid = activeSessionId {
            Task { @MainActor [weak self] in
                await self?.daemonClient.updateSessionModel(
                    sessionId: sid,
                    model: "openagents/pq4a",
                    provider: "openagents"
                )
            }
        }
    }

    func resolveLockConflictWaitLocal() {
        let holderDesc = lockConflictPrompt.map { $0.holderPid > 0 ? "pid \($0.holderPid)" : "active process" } ?? "active process"
        lockConflictPrompt = nil
        waitingForLocalMetal = true
        zeratulActivity = "Waiting for local Metal (\(holderDesc)) — benchmark untouched"
    }

    func resolveLockConflictTakeOver() {
        guard var prompt = lockConflictPrompt, !prompt.inProgress else { return }
        prompt.inProgress = true
        prompt.progressLabel = "Stopping pid \(prompt.holderPid > 0 ? "\(prompt.holderPid)" : "holder") & securing local Metal lock..."
        lockConflictPrompt = prompt
        waitingForLocalMetal = false
        userPinnedLocalMetal = true
        zeratulActivity = prompt.progressLabel
        Task { @MainActor [weak self] in
            guard let self else { return }
            let res = await self.daemonClient.ensureStackReady(action: "takeover", allowDaemonRestart: false)
            self.stackStatus = await self.daemonClient.probeStackStatus()
            if res.s2Mode == "local" {
                let localBase = res.s2BaseUrl ?? "http://127.0.0.1:8093/v1"
                self.lockConflictPrompt = nil
                self.userPinnedLocalMetal = true
                self.activeSessionProvider = "psionic-local"
                self.activeSessionModel = ZeratulDaemonClient.zeratulModelId
                self.zeratulActivity = "Secured local Metal PQ4A (:8093)"
                if let sid = self.activeSessionId {
                    if let applied = await self.daemonClient.updateSessionModel(
                        sessionId: sid,
                        model: ZeratulDaemonClient.zeratulModelId,
                        provider: "psionic-local",
                        baseUrl: localBase
                    ) {
                        self.activeSessionModel = applied.model
                        self.activeSessionProvider = applied.provider
                    }
                }
                if self.activeScreen == .minimalChat && self.minimalChat.mode == .live && self.zeratulItems.isEmpty {
                    self.minimalChat.messages.removeAll(keepingCapacity: true)
                    self.appendLiveZeratulGreeting(streamed: false)
                }
            } else {
                self.userPinnedLocalMetal = false
                self.lockConflictPrompt = ZeratulLockConflictPrompt(
                    holderPid: res.holderPid,
                    holderCmd: res.holderCmd.isEmpty ? "psionic-qwen4-serve" : res.holderCmd,
                    reason: res.reason ?? "Could not acquire local Metal lock"
                )
                self.zeratulActivity = res.reason ?? "Lock takeover did not succeed"
            }
        }
    }

    func createFreshZeratulSession(andSendPrompt initialPrompt: String?, preserveLocalTranscript: Bool = false) async {
        activeSseConnection?.cancel()
        activeSseConnection = nil
        activeSessionId = nil
        lastDaemonSeq = 0
        if !preserveLocalTranscript {
            clearComposerSuggestion()
            fenixPendingContextForDaemon.removeAll()
        }
        liveApprovals.removeAll()
        if initialPrompt == nil && !preserveLocalTranscript {
            zeratulItems.removeAll()
        }
        zeratulTurnStatus = "idle"
        zeratulActivity = "Starting local Zeratul session..."

        let folderName: String
        if !fenixSandbox.summary.isDemoPack && fenixSandbox.summary.fileCount > 0 {
            folderName = fenixSandbox.summary.repo
        } else {
            folderName = (workspaceCwd as NSString).lastPathComponent
        }
        let title = initialPrompt.map { String($0.prefix(44)) } ?? "Zeratul · \(folderName)"
        do {
            let wantExplicitLocal = userPinnedLocalMetal || (activeSessionProvider == "psionic-local" && stackStatus.qwen4WarmOn8093)
            let wantExplicitCloud = (!userPinnedLocalMetal && activeSessionProvider == "openagents")
            let created = try await daemonClient.createZeratulSession(
                cwd: workspaceCwd,
                title: title,
                permissionMode: permissionMode.rawValue,
                reasoningEffort: "auto",
                model: wantExplicitCloud ? activeSessionModel : ZeratulDaemonClient.zeratulModelId,
                provider: wantExplicitLocal ? "psionic-local" : (wantExplicitCloud ? "openagents" : nil),
                baseUrl: wantExplicitLocal ? "http://127.0.0.1:8093/v1" : nil
            )
            activeSessionId = created.id
            activeSessionTitle = created.title
            activeSessionModel = created.model
            activeSessionProvider = created.provider
            // If user clicked Take Over while createZeratulSession was in flight, immediately promote
            // the newly created session onto local Metal (:8093) so Take Over is never clobbered!
            if userPinnedLocalMetal && created.provider != "psionic-local" {
                if let applied = await daemonClient.updateSessionModel(
                    sessionId: created.id,
                    model: ZeratulDaemonClient.zeratulModelId,
                    provider: "psionic-local",
                    baseUrl: "http://127.0.0.1:8093/v1"
                ) {
                    activeSessionModel = applied.model
                    activeSessionProvider = applied.provider
                } else {
                    activeSessionModel = ZeratulDaemonClient.zeratulModelId
                    activeSessionProvider = "psionic-local"
                }
            }
            zeratulActivity = ""

            if let refreshed = try? await daemonClient.listSessions(limit: 6) {
                recentSessions = refreshed
            }

            await attachLiveSseStream(sessionId: created.id, afterSeq: 0)

            if let p = initialPrompt, !p.isEmpty {
                await sendPromptToZeratul(p)
            }
        } catch {
            zeratulTurnStatus = "error"
            zeratulActivity = ""
            appendZeratulError(error.localizedDescription)
        }
    }

    func openExistingZeratulSession(sessionId: String) async {
        activeSseConnection?.cancel()
        activeSseConnection = nil
        activeSessionId = sessionId
        clearComposerSuggestion()
        zeratulItems.removeAll()
        liveApprovals.removeAll()
        lastDaemonSeq = 0
        currentTurnStartTsMs = 0
        currentTurnFirstTokenTsMs = 0
        scrollY = 0
        isFollowingTail = true
        zeratulActivity = "Hydrating session..."

        do {
            let detail = try await daemonClient.getSessionDetail(sessionId: sessionId)
            if let t = detail["title"] as? String, !t.isEmpty {
                activeSessionTitle = t
            }
            if let m = detail["model"] as? String, !m.isEmpty {
                activeSessionModel = m
            }
            if let p = detail["provider"] as? String, !p.isEmpty {
                activeSessionProvider = p
            }
            if let c = detail["cwd"] as? String, !c.isEmpty {
                workspaceCwd = c
            }
            let st = (detail["status"] as? String) ?? "idle"
            zeratulTurnStatus = st

            let rawEntries = try await daemonClient.fetchLogEntries(sessionId: sessionId, afterSeq: 0)
            for raw in rawEntries {
                ingestDaemonEventJson(raw, isHydration: true)
            }
            if let pending = detail["pendingApprovals"] as? [[String: Any]] {
                for appr in pending {
                    let aid = (appr["approvalID"] as? String) ?? (appr["approvalId"] as? String) ?? ""
                    guard !aid.isEmpty else { continue }
                    let tName = (appr["toolName"] as? String) ?? "tool"
                    let sum = (appr["summary"] as? String) ?? "Permission requested"
                    let rawArgs = (appr["rawArgs"] as? String) ?? ""
                    enqueueLiveApproval(approvalId: aid, toolName: tName, summary: sum, rawArgs: rawArgs)
                }
            }
            if st != "running" {
                settleAllZeratulStreaming()
                if st == "error",
                   let errText = (detail["lastError"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
                   !errText.isEmpty,
                   zeratulItems.last?.kind != .error
                {
                    appendZeratulError(errText)
                }
                if liveApprovals.isEmpty {
                    zeratulTurnStatus = st
                    zeratulActivity = ""
                }
            }
            if isFollowingTail { scrollToBottomActive = true }
            await attachLiveSseStream(sessionId: sessionId, afterSeq: lastDaemonSeq)
        } catch {
            zeratulActivity = ""
            appendZeratulError("Failed to open session \(sessionId): \(error.localizedDescription)")
        }
    }

    func attachLiveSseStream(sessionId: String, afterSeq: Int) async {
        activeSseConnection?.cancel()
        activeSseConnection = nil
        do {
            let conn = try await daemonClient.openLiveLogStream(
                sessionId: sessionId,
                afterSeq: afterSeq,
                onEventBatch: { [weak self] batch in
                    // Strict FIFO serial delivery on main queue — never reorder seq bursts via unstructured Tasks!
                    DispatchQueue.main.async {
                        MainActor.assumeIsolated {
                            guard let self, self.activeSessionId == sessionId else { return }
                            self.ingestDaemonEventBatch(batch, isHydration: false)
                        }
                    }
                },
                onDisconnect: { [weak self] _ in
                    DispatchQueue.main.async {
                        MainActor.assumeIsolated {
                            guard let self, self.liveZeratulEnabled, self.activeSessionId == sessionId else { return }
                            Task { @MainActor [weak self] in
                                guard let self else { return }
                                try? await Task.sleep(nanoseconds: 800_000_000)
                                guard self.liveZeratulEnabled, self.activeSessionId == sessionId else { return }
                                if let detail = try? await self.daemonClient.getSessionDetail(sessionId: sessionId) {
                                    let latestSeq = (detail["latestSeq"] as? Int) ?? 0
                                    let st = (detail["status"] as? String) ?? "idle"
                                    let err = detail["lastError"] as? String
                                    await self.catchUpActiveSessionIfNeeded(
                                        sessionId: sessionId,
                                        latestSeq: latestSeq,
                                        daemonStatus: st,
                                        lastError: err
                                    )
                                }
                                guard self.liveZeratulEnabled, self.activeSessionId == sessionId else { return }
                                await self.attachLiveSseStream(sessionId: sessionId, afterSeq: self.lastDaemonSeq)
                            }
                        }
                    }
                }
            )
            activeSseConnection = conn
        } catch {
            appendZeratulError("SSE stream error: \(error.localizedDescription)")
        }
    }

    func catchUpActiveSessionIfNeeded(
        sessionId: String,
        latestSeq: Int,
        daemonStatus: String,
        lastError: String?
    ) async {
        guard activeSessionId == sessionId else { return }
        if latestSeq > lastDaemonSeq {
            if let missed = try? await daemonClient.fetchLogEntries(sessionId: sessionId, afterSeq: lastDaemonSeq),
               !missed.isEmpty,
               activeSessionId == sessionId
            {
                ingestDaemonEventBatch(missed, isHydration: false)
            }
        }
        guard activeSessionId == sessionId else { return }
        if daemonStatus != "running" && zeratulTurnStatus == "running" {
            settleAllZeratulStreaming()
            if liveApprovals.isEmpty {
                zeratulTurnStatus = daemonStatus
                zeratulActivity = ""
            }
        }
        if daemonStatus == "error",
           let err = lastError?.trimmingCharacters(in: .whitespacesAndNewlines),
           !err.isEmpty,
           zeratulItems.last?.kind != .error
        {
            appendZeratulError(err)
        }
    }

    func ingestDaemonEventBatch(_ batch: [String], isHydration: Bool) {
        for raw in batch {
            ingestDaemonEventJson(raw, isHydration: isHydration)
        }
        onNeedsRedraw?()
    }

    func sendPromptToZeratul(_ rawPrompt: String) async {
        let trimmed = rawPrompt.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }

        if tryHandleFenixSandboxCommand(trimmed) {
            return
        }

        clearComposerSuggestion()

        // Append optimistic user turn card IMMEDIATELY (even if daemon handshake is still in flight
        // during sub-100ms instant-boot prompts) so the user's message renders on the very next frame.
        var optimisticUserId: String? = nil
        let alreadyLastUser = (zeratulItems.last?.kind == .user && zeratulItems.last?.text == trimmed)
        if !alreadyLastUser {
            let optId = "opt_u_\(Int64(Date().timeIntervalSince1970 * 1000))_\(UUID().uuidString.prefix(6))"
            optimisticUserId = optId
            zeratulItems.append(ZeratulTranscriptItem(
                id: optId,
                kind: .user,
                title: "You",
                text: trimmed,
                expanded: true,
                expandAnim: 1.0,
                startedAt: simClock
            ))
        }
        zeratulTurnStatus = "running"
        zeratulActivity = "Routing via S1 Zealot..."
        isFollowingTail = true
        scrollToBottomActive = true
        onNeedsRedraw?()

        if activeSessionId == nil {
            if let boot = bootstrapTask {
                await boot.value
            }
            if activeSessionId == nil {
                await createFreshZeratulSession(andSendPrompt: trimmed, preserveLocalTranscript: true)
                return
            }
        }
        // If a non-demo Fenix repo is mounted, ensure the live session cwd points at its materialized tree
        if !fenixSandbox.summary.isDemoPack && fenixSandbox.summary.fileCount > 0,
           let matDir = fenixSandbox.ensureMaterializedDirForCurrentRepo(),
           workspaceCwd != matDir.path
        {
            workspaceCwd = matDir.path
            await createFreshZeratulSession(andSendPrompt: nil, preserveLocalTranscript: true)
        }
        guard let sid = activeSessionId else { return }

        // If the user just clicked Stop, wait for the daemon abort to settle before sending
        // the next prompt so we never race with HTTP 409 ("already has an active turn in progress").
        var waitedForAbort = false
        if let abortTask = pendingAbortTask {
            waitedForAbort = true
            zeratulActivity = "Finishing stop..."
            await abortTask.value
        }

        // App-owned pre-turn stack guard: if any local stack component dropped offline while idle,
        // automatically bring it back up (or route cleanly to fast Cloud PQ4A) before dispatching.
        let currentStack = await daemonClient.probeStackStatus()
        stackStatus = currentStack
        let needsStackWake =
            !currentStack.daemonConnected ||
            !currentStack.zealotGateReadyOn8094 ||
            !currentStack.dragoonReadyOn8095 ||
            (activeSessionProvider != "openagents" && !currentStack.qwen4WarmOn8093 && !currentStack.qwen4Contested)
        if needsStackWake {
            zeratulActivity = "Setting up Zeratul stack (PQ4A + Zealot + Dragoon)..."
            let ensured = await daemonClient.ensureStackReady(action: "check", allowDaemonRestart: false)
            if ensured.contested && lockConflictPrompt == nil {
                lockConflictPrompt = ZeratulLockConflictPrompt(
                    holderPid: ensured.holderPid,
                    holderCmd: ensured.holderCmd.isEmpty ? "psionic-qwen4-serve" : ensured.holderCmd,
                    reason: ensured.reason ?? "Local PQ4A is busy with another process"
                )
            }
            stackStatus = await daemonClient.probeStackStatus()
            zeratulActivity = "Routing via S1 Zealot..."
        }

        let wirePrompt = buildDaemonWirePrompt(forUserPrompt: trimmed)
        pendingDaemonWirePrompt = wirePrompt
        fenixPendingContextForDaemon.removeAll()

        let recentlyAborted = waitedForAbort || (simClock - lastAbortCompletedAt) < 15.0
        let retryDelaysNs: [UInt64] = recentlyAborted ? [350_000_000, 750_000_000, 1_500_000_000] : []
        var lastError: Error? = nil
        for attempt in 0...retryDelaysNs.count {
            do {
                try await daemonClient.sendPrompt(
                    sessionId: sid,
                    prompt: wirePrompt,
                    permissionMode: permissionMode.rawValue
                )
                lastError = nil
                break
            } catch {
                lastError = error
                let nsErr = error as NSError
                let isBusy409 =
                    nsErr.code == 409 ||
                    error.localizedDescription.localizedCaseInsensitiveContains("already has an active turn in progress")
                if isBusy409 && attempt < retryDelaysNs.count {
                    zeratulActivity = "Waiting for previous turn to finish stopping..."
                    try? await Task.sleep(nanoseconds: retryDelaysNs[attempt])
                    continue
                }
                break
            }
        }

        if let error = lastError {
            pendingDaemonWirePrompt = nil
            // Never leave a rejected optimistic user bubble in the transcript pretending it was sent.
            if let optId = optimisticUserId {
                zeratulItems.removeAll { $0.id == optId }
            }
            // Restore the unsent prompt to the composer so the user never loses what they typed/pasted.
            if composerText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                composerText = trimmed
            }
            zeratulTurnStatus = "error"
            zeratulActivity = ""
            appendZeratulError(error.localizedDescription)
        }
    }

    func abortLiveZeratulTurn() {
        guard let sid = activeSessionId else { return }
        zeratulActivity = "Stopping..."
        let priorAbort = pendingAbortTask
        let task = Task { @MainActor [weak self] in
            if let priorAbort {
                await priorAbort.value
            }
            guard let self else { return }
            await self.daemonClient.abortTurn(sessionId: sid)
            self.lastAbortCompletedAt = self.simClock
            self.settleAllZeratulStreaming()
            if self.zeratulTurnStatus == "running" || self.zeratulTurnStatus == "waiting_approval" {
                self.zeratulTurnStatus = "idle"
            }
            if self.zeratulActivity == "Stopping..." {
                self.zeratulActivity = ""
            }
            self.pendingAbortTask = nil
        }
        pendingAbortTask = task
    }

    func settleLiveZeratulApproval(index: Int, decision: String) {
        guard index >= 0 && index < liveApprovals.count else { return }
        let code: UInt32 = (decision == "allow") ? CUI3D_ZAPPROVAL_ALLOWED : CUI3D_ZAPPROVAL_DENIED
        approvalEpoch &+= 1
        let won = cui3d_bridge_zeratul_approval_settle(
            &liveApprovals[index].broker,
            liveApprovals[index].numericId,
            code,
            approvalEpoch
        )
        guard won else { return }
        let aid = liveApprovals[index].approvalId
        guard let sid = activeSessionId else {
            liveApprovals.removeAll { $0.approvalId == aid }
            return
        }
        Task { @MainActor [weak self] in
            guard let self else { return }
            _ = await self.daemonClient.settleApproval(sessionId: sid, approvalId: aid, decision: decision)
            self.liveApprovals.removeAll { $0.approvalId == aid }
            if self.liveApprovals.isEmpty && self.zeratulTurnStatus == "waiting_approval" {
                self.zeratulTurnStatus = "running"
            }
        }
    }

    // MARK: - Deterministic & Live SSE Log Entry Reducer

    private static let isoFracFormatter: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()

    private static let isoPlainFormatter: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime]
        return f
    }()

    private static func parseDaemonTimestampMs(_ raw: Any?, isHydration: Bool) -> Double {
        if let s = raw as? String, !s.isEmpty {
            if let d = isoFracFormatter.date(from: s) ?? isoPlainFormatter.date(from: s) {
                return d.timeIntervalSince1970 * 1000.0
            }
        }
        return isHydration ? 0 : (Date().timeIntervalSince1970 * 1000.0)
    }

    private func currentAssistantCardTitle() -> String {
        if activeSessionProvider == "openagents" || activeSessionModel.hasPrefix("openagents/") {
            return activeSessionModel.contains("confidential")
                ? "Zeratul · Cloud PQ4A (TEE)"
                : "Zeratul · Cloud PQ4A"
        }
        return "Zeratul · Local Metal"
    }

    private static func readDouble(_ dict: [String: Any], key: String) -> Double {
        if let d = dict[key] as? Double { return d }
        if let i = dict[key] as? Int { return Double(i) }
        if let n = dict[key] as? NSNumber { return n.doubleValue }
        return 0
    }

    private static func readInt(_ dict: [String: Any], key: String) -> Int {
        if let i = dict[key] as? Int { return i }
        if let d = dict[key] as? Double { return Int(d.rounded()) }
        if let n = dict[key] as? NSNumber { return n.intValue }
        return 0
    }

    func ingestDaemonEventJson(_ rawJson: String, isHydration: Bool) {
        guard let data = rawJson.data(using: .utf8),
              let entry = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        else { return }

        let seq = (entry["seq"] as? Int) ?? 0
        if seq > 0 && seq <= lastDaemonSeq { return }
        if seq > lastDaemonSeq { lastDaemonSeq = seq }

        let type = (entry["type"] as? String) ?? ""
        let stamp = isHydration ? max(0, simClock - 5.0) : simClock
        let eventTsMs = Self.parseDaemonTimestampMs(entry["timestamp"], isHydration: isHydration)

        if type == "turn_start" {
            clearComposerSuggestion()
            settleAllZeratulStreaming()
            currentTurnStartTsMs = eventTsMs
            currentTurnFirstTokenTsMs = 0
            zeratulTurnStatus = "running"
            zeratulActivity = "Thinking..."
            if let p = (entry["prompt"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !p.isEmpty {
                let isEnrichedMatch = (pendingDaemonWirePrompt != nil && p == pendingDaemonWirePrompt)
                if isEnrichedMatch {
                    pendingDaemonWirePrompt = nil
                }
                let isDup = isEnrichedMatch || (zeratulItems.last?.kind == .user && zeratulItems.last?.text == p)
                if !isDup {
                    zeratulItems.append(ZeratulTranscriptItem(
                        id: "u_\(seq)",
                        kind: .user,
                        title: "You",
                        text: p,
                        expanded: true,
                        expandAnim: 1.0,
                        startedAt: stamp
                    ))
                }
            }
            if isFollowingTail { scrollToBottomActive = true }
            return
        }

        if type == "turn_end" || type == "turn_complete" || type == "turn_aborted" {
            settleAllZeratulStreaming()
            if liveApprovals.isEmpty {
                zeratulTurnStatus = "idle"
            }
            zeratulActivity = ""
            if !isHydration {
                if type != "turn_aborted" {
                    requestNextPromptSuggestionForActiveSession()
                }
                Task { @MainActor [weak self] in
                    guard let self else { return }
                    if let refreshed = try? await self.daemonClient.listSessions(limit: 6) {
                        self.recentSessions = refreshed
                    }
                }
            }
            return
        }

        if type == "turn_error" {
            settleAllZeratulStreaming()
            zeratulTurnStatus = "error"
            zeratulActivity = ""
            let msg = (entry["error"] as? String) ?? (entry["message"] as? String) ?? "Turn error"
            appendZeratulError(msg)
            return
        }

        if (type == "approval_required" || type == "approval_requested"),
           let appr = entry["approval"] as? [String: Any]
        {
            let aid = (appr["approvalID"] as? String) ?? (appr["approvalId"] as? String) ?? "apr_\(seq)"
            let req = (appr["request"] as? [String: Any]) ?? appr
            let tName = (req["toolName"] as? String) ?? "tool"
            let sum = (req["summary"] as? String) ?? "Permission requested"
            let rawArgs = (req["rawArgs"] as? String) ?? ""
            enqueueLiveApproval(approvalId: aid, toolName: tName, summary: sum, rawArgs: rawArgs)
            return
        }

        if type == "approval_resolved" {
            if let aid = (entry["approvalId"] as? String) ?? (entry["approvalID"] as? String) {
                liveApprovals.removeAll { $0.approvalId == aid }
            }
            return
        }

        guard type == "turn_event", let ev = entry["event"] as? [String: Any] else { return }
        let tag = (ev["_tag"] as? String) ?? ""

        switch tag {
        case "SystemOneNotice":
            let comp = (ev["component"] as? String) ?? ""
            let sum = (ev["summary"] as? String) ?? ""
            if comp == "zeratul:status" && !sum.isEmpty {
                stackStatus.lastSystemOneSummary = sum
                zeratulActivity = sum
                if sum.contains("Cloud PQ4A") || sum.contains("openagents/pq4a") || sum.contains("cloud-tee") {
                    activeSessionProvider = "openagents"
                    activeSessionModel = sum.contains("pq4a-confidential")
                        ? "openagents/pq4a-confidential"
                        : "openagents/pq4a"
                } else if sum.contains("Local PQ4A") || sum.contains("127.0.0.1:8093") {
                    activeSessionProvider = "psionic-local"
                }
            } else if comp == "tbench:telemetry" && !sum.isEmpty {
                if sum.contains("cloud-tee") {
                    activeSessionProvider = "openagents"
                    if !activeSessionModel.hasPrefix("openagents/") {
                        activeSessionModel = "openagents/pq4a"
                    }
                }
                if zeratulActivity.hasPrefix("Preparing") || zeratulActivity.hasPrefix("Routing") {
                    zeratulActivity = ""
                }
                refreshActiveTBenchSessionTelemetryAsync()
            } else if !sum.isEmpty {
                if !sum.hasPrefix("Preparing") || zeratulItems.isEmpty {
                    zeratulActivity = sum
                }
                if comp.hasPrefix("tbench:") {
                    refreshActiveTBenchSessionTelemetryAsync()
                }
            }

        case "ReasoningDelta":
            let delta = (ev["text"] as? String) ?? ""
            settleStreamingAssistantNodes()
            zeratulTurnStatus = "running"
            if zeratulActivity.isEmpty ||
               zeratulActivity.hasPrefix("Routing") ||
               zeratulActivity.hasPrefix("Preparing") ||
               zeratulActivity.hasPrefix("Starting")
            {
                zeratulActivity = (activeSessionProvider == "openagents")
                    ? "Reasoning · Cloud TEE..."
                    : "Reasoning · Local Metal..."
            }
            guard !delta.isEmpty else { return }
            if currentTurnFirstTokenTsMs == 0 && eventTsMs > 0 {
                currentTurnFirstTokenTsMs = eventTsMs
            }
            if let lastIdx = zeratulItems.indices.last,
               zeratulItems[lastIdx].kind == .thinking && zeratulItems[lastIdx].isStreaming
            {
                zeratulItems[lastIdx].text += delta
                zeratulItems[lastIdx].layoutWidth = 0
            } else {
                zeratulItems.append(ZeratulTranscriptItem(
                    id: "th_\(seq)",
                    kind: .thinking,
                    title: "Zeratul · Reasoning",
                    text: delta,
                    expanded: false,
                    expandAnim: 0.0,
                    isStreaming: true,
                    startedAt: stamp
                ))
            }
            isFollowingTail = cui3d_bridge_zeratul_scroll_follow_next(isFollowingTail, true, CUI3D_SCROLL_EVT_STREAM_DELTA)
            if isFollowingTail { scrollToBottomActive = true }

        case "Delta":
            let delta = (ev["text"] as? String) ?? ""
            guard !delta.isEmpty else { return }
            if currentTurnFirstTokenTsMs == 0 && eventTsMs > 0 {
                currentTurnFirstTokenTsMs = eventTsMs
            }
            settleStreamingThinkingNodes()
            zeratulTurnStatus = "running"
            zeratulActivity = (activeSessionProvider == "openagents")
                ? "Streaming · Cloud TEE..."
                : "Streaming · Local Metal..."
            // Strictly append ONLY to an active streaming assistant card at the tail of the transcript
            // so intermediate assistant text before a tool call / reasoning block is NEVER mutated off-screen!
            if let lastIdx = zeratulItems.indices.last,
               zeratulItems[lastIdx].kind == .assistant && zeratulItems[lastIdx].isStreaming
            {
                zeratulItems[lastIdx].text += delta
                zeratulItems[lastIdx].lastDeltaTsMs = eventTsMs
                zeratulItems[lastIdx].deltaChunkCount += 1
                let spanMs = zeratulItems[lastIdx].lastDeltaTsMs - zeratulItems[lastIdx].firstDeltaTsMs
                if spanMs > 50 {
                    zeratulItems[lastIdx].metrics.tokensPerSec = Double(zeratulItems[lastIdx].deltaChunkCount) * 1000.0 / spanMs
                    zeratulItems[lastIdx].metrics.elapsedMs = spanMs
                }
                zeratulItems[lastIdx].layoutWidth = 0
            } else {
                let liveTtft: Double = (currentTurnStartTsMs > 0 && currentTurnFirstTokenTsMs > currentTurnStartTsMs)
                    ? (currentTurnFirstTokenTsMs - currentTurnStartTsMs)
                    : ((currentTurnStartTsMs > 0 && eventTsMs > currentTurnStartTsMs) ? (eventTsMs - currentTurnStartTsMs) : 0)
                var initMetrics = ZeratulMessageMetrics()
                initMetrics.model = activeSessionModel
                initMetrics.provider = activeSessionProvider
                initMetrics.ttftMs = liveTtft
                zeratulItems.append(ZeratulTranscriptItem(
                    id: "a_\(seq)",
                    kind: .assistant,
                    title: currentAssistantCardTitle(),
                    text: delta,
                    expanded: true,
                    expandAnim: 1.0,
                    isStreaming: true,
                    startedAt: stamp,
                    metrics: initMetrics,
                    firstDeltaTsMs: eventTsMs,
                    lastDeltaTsMs: eventTsMs,
                    deltaChunkCount: 1
                ))
            }
            // Wave C11 (ZRN-A2): Dual-channel O(log N) tail Fenwick update (full_relayout_count == 0)
            let deltaBytes = UInt32(delta.utf8.count)
            let deltaLines = UInt32(delta.utf8.filter { $0 == 10 }.count)
            let estDraftH: UInt32 = UInt32(max(28, (zeratulItems.last?.text.count ?? 40) / 3 + 28))
            zeronSuite.appendTailDelta(bytes: deltaBytes, lines: deltaLines, draftHeightPx: estDraftH)
            isFollowingTail = cui3d_bridge_zeratul_scroll_follow_next(isFollowingTail, true, CUI3D_SCROLL_EVT_STREAM_DELTA)
            if isFollowingTail { scrollToBottomActive = true }

        case "Done":
            settleStreamingThinkingNodes()
            let fullText = (ev["text"] as? String) ?? ""
            let rawMetrics = ev["metrics"] as? [String: Any]
            let rawUsage = ev["usage"] as? [String: Any]
            let daemonTps = rawMetrics.map { Self.readDouble($0, key: "tokensPerSecond") } ?? 0
            let daemonTtft = rawMetrics.map { Self.readDouble($0, key: "ttftMs") } ?? 0
            let daemonElapsed = rawMetrics.map { Self.readDouble($0, key: "elapsedMs") } ?? 0
            let daemonOutFromMetrics = rawMetrics.map { Self.readInt($0, key: "outputTokens") } ?? 0
            let daemonInTok = rawUsage.map { Self.readInt($0, key: "inputTokens") } ?? 0
            let daemonOutTok = rawUsage.map { Self.readInt($0, key: "outputTokens") } ?? 0
            let daemonCachedTok = rawUsage.map { Self.readInt($0, key: "cachedInputTokens") } ?? 0
            let resolvedOutTok = daemonOutTok > 0 ? daemonOutTok : daemonOutFromMetrics

            func applyDoneMetrics(to item: inout ZeratulTranscriptItem) {
                if item.metrics.model.isEmpty { item.metrics.model = activeSessionModel }
                if item.metrics.provider.isEmpty { item.metrics.provider = activeSessionProvider }
                if daemonTtft > 0 {
                    item.metrics.ttftMs = daemonTtft
                } else if item.metrics.ttftMs <= 0 && currentTurnStartTsMs > 0 {
                    let firstTok = currentTurnFirstTokenTsMs > currentTurnStartTsMs ? currentTurnFirstTokenTsMs : item.firstDeltaTsMs
                    if firstTok > currentTurnStartTsMs {
                        item.metrics.ttftMs = firstTok - currentTurnStartTsMs
                    }
                }
                if daemonElapsed > 0 {
                    item.metrics.elapsedMs = daemonElapsed
                } else if item.lastDeltaTsMs > item.firstDeltaTsMs {
                    item.metrics.elapsedMs = item.lastDeltaTsMs - item.firstDeltaTsMs
                }
                if resolvedOutTok > 0 {
                    item.metrics.outputTokens = resolvedOutTok
                }
                if daemonInTok > 0 {
                    item.metrics.inputTokens = daemonInTok
                }
                if daemonCachedTok > 0 {
                    item.metrics.cachedInputTokens = daemonCachedTok
                }
                if daemonTps > 0 {
                    item.metrics.tokensPerSec = daemonTps
                } else if item.metrics.outputTokens > 0 && item.metrics.elapsedMs > 50 {
                    item.metrics.tokensPerSec = Double(item.metrics.outputTokens) * 1000.0 / item.metrics.elapsedMs
                }
            }

            if let lastIdx = zeratulItems.indices.last,
               zeratulItems[lastIdx].kind == .assistant
            {
                if zeratulItems[lastIdx].isStreaming {
                    if !fullText.isEmpty && fullText.count >= zeratulItems[lastIdx].text.count {
                        zeratulItems[lastIdx].text = fullText
                    }
                    zeratulItems[lastIdx].isStreaming = false
                    zeratulItems[lastIdx].layoutWidth = 0
                }
                applyDoneMetrics(to: &zeratulItems[lastIdx])
            } else if !fullText.isEmpty {
                settleStreamingAssistantNodes()
                var newItem = ZeratulTranscriptItem(
                    id: "a_done_\(seq)",
                    kind: .assistant,
                    title: currentAssistantCardTitle(),
                    text: fullText,
                    expanded: true,
                    expandAnim: 1.0,
                    isStreaming: false,
                    startedAt: stamp
                )
                applyDoneMetrics(to: &newItem)
                zeratulItems.append(newItem)
                if isFollowingTail { scrollToBottomActive = true }
            }
            // Wave C11 (ZRN-A2): Commit completed streaming turn to Fenwick tree (lazy fold > 32 turns)
            let finalTextLen = max(fullText.count, zeratulItems.last?.text.count ?? 40)
            zeronSuite.commitTailDraft(finalHeightPx: UInt32(max(44, finalTextLen / 3 + 44)), foldedRowHeightPx: 28)
            if liveApprovals.isEmpty {
                zeratulTurnStatus = "idle"
                zeratulActivity = ""
            }
            if tbenchWorkbench.sessionTelemetry != nil {
                refreshActiveTBenchSessionTelemetryAsync()
            }

        case "ToolCallStart":
            settleAllZeratulStreaming()
            let cid = (ev["id"] as? String) ?? "tc_\(seq)"
            let name = (ev["name"] as? String) ?? "tool"
            let rawArgs = ev["rawArgs"] as? String
            let extracted = Self.extractToolArgSummary(rawArgs: rawArgs) ?? (ev["summary"] as? String) ?? ""
            zeratulTurnStatus = "running"
            zeratulActivity = extracted.isEmpty ? "Running \(name)..." : "Running \(name) · \(String(extracted.prefix(28)))"
            ingestZeratulToolStep(
                id: cid,
                name: name,
                summary: extracted,
                output: "",
                status: "running",
                stamp: stamp
            )
            if isFollowingTail { scrollToBottomActive = true }

        case "ToolCallResult":
            let cid = (ev["id"] as? String) ?? "tc_\(seq)"
            let name = (ev["name"] as? String) ?? "tool"
            let ok = (ev["ok"] as? Bool) ?? true
            let preview = ((ev["preview"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            let content = ((ev["content"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            let rawArgs = ev["rawArgs"] as? String
            let extracted = Self.extractToolArgSummary(rawArgs: rawArgs) ?? ""
            let out = !content.isEmpty ? String(content.prefix(900)) : String(preview.prefix(600))
            let toolCode = Self.mapZeratulToolCode(name)
            if (toolCode == CUI3D_ZTOOL_EDIT || toolCode == CUI3D_ZTOOL_WRITE)
                && (preview.contains("\n+") || preview.contains("\n-") || preview.hasPrefix("+") || preview.hasPrefix("-"))
            {
                var added = 0
                var removed = 0
                for ln in preview.split(separator: "\n") {
                    if ln.hasPrefix("+") && !ln.hasPrefix("+++") { added += 1 }
                    else if ln.hasPrefix("-") && !ln.hasPrefix("---") { removed += 1 }
                }
                let prevSummary = zeratulItems.first(where: { $0.id == cid })?.toolSummary ?? ""
                let fp = !extracted.isEmpty ? extracted : (!prevSummary.isEmpty ? prevSummary : name)
                if let idx = zeratulItems.firstIndex(where: { $0.id == cid }) {
                    zeratulItems.remove(at: idx)
                }
                zeratulItems.append(ZeratulTranscriptItem(
                    id: cid,
                    kind: .diff,
                    title: "Edit · \(fp)",
                    text: String(preview.prefix(1200)),
                    diffFilePath: fp,
                    diffAdded: added,
                    diffRemoved: removed,
                    expanded: false,
                    expandAnim: 0.0,
                    startedAt: stamp
                ))
            } else {
                ingestZeratulToolStep(
                    id: cid,
                    name: name,
                    summary: extracted,
                    output: out,
                    status: ok ? "ok" : "error",
                    stamp: stamp
                )
            }

        case "ApprovalRequested":
            let aid = (ev["approvalID"] as? String) ?? (ev["id"] as? String) ?? "apr_\(seq)"
            let tName = (ev["toolName"] as? String) ?? "tool"
            let sum = (ev["summary"] as? String) ?? "Approval required"
            let rawArgs = (ev["rawArgs"] as? String) ?? ""
            enqueueLiveApproval(approvalId: aid, toolName: tName, summary: sum, rawArgs: rawArgs)

        case "TurnError", "Error":
            settleAllZeratulStreaming()
            zeratulTurnStatus = "error"
            zeratulActivity = ""
            let msg = (ev["message"] as? String) ?? (ev["error"] as? String) ?? "Turn error"
            appendZeratulError(msg)

        default:
            break
        }
    }

    private func enqueueLiveApproval(approvalId: String, toolName: String, summary: String, rawArgs: String) {
        guard !liveApprovals.contains(where: { $0.approvalId == approvalId }) else { return }
        var h: UInt64 = 1469598103934665603
        for b in approvalId.utf8 {
            h ^= UInt64(b)
            h &*= 1099511628211
        }
        if h == 0 { h = 1 }
        let cmd = Self.extractToolArgSummary(rawArgs: rawArgs) ?? rawArgs
        let broker = cui3d_bridge_zeratul_approval_init(h, 3500)
        liveApprovals.append(ZeratulLiveApproval(
            approvalId: approvalId,
            numericId: h,
            toolName: toolName,
            summary: summary,
            command: cmd,
            broker: broker
        ))
        zeratulTurnStatus = "waiting_approval"
        zeratulActivity = "Approval required · \(toolName)"
        if isFollowingTail { scrollToBottomActive = true }
    }

    private func ingestZeratulToolStep(
        id: String,
        name: String,
        summary: String,
        output: String,
        status: String,
        stamp: Double
    ) {
        let nextCode = Self.mapZeratulToolCode(name)
        let stepLine = summary.isEmpty ? name : "\(name) · \(summary)"

        if let idx = zeratulItems.firstIndex(where: { $0.id == id || $0.burstIds.contains(id) }) {
            zeratulItems[idx].toolName = name
            if !summary.isEmpty { zeratulItems[idx].toolSummary = summary }
            zeratulItems[idx].toolStatus = status
            zeratulItems[idx].isStreaming = (status == "running")
            if !output.isEmpty { zeratulItems[idx].toolOutput = output }
            zeratulItems[idx].layoutWidth = 0
            return
        }

        // Coalesce consecutive exploratory Read/Glob/Grep/List tool bursts via #authority Coax
        // (never swallow bash/edit/write commands into an exploratory burst!)
        if let lastIdx = zeratulItems.indices.last,
           zeratulItems[lastIdx].kind == .tool,
           cui3d_bridge_zeratul_is_exploratory_tool(Self.mapZeratulToolCode(zeratulItems[lastIdx].toolName)),
           cui3d_bridge_zeratul_is_exploratory_tool(nextCode),
           cui3d_bridge_zeratul_should_coalesce_burst(CUI3D_ZTURN_TOOL_BURST, nextCode)
        {
            zeratulItems[lastIdx].burstIds.insert(id)
            zeratulItems[lastIdx].burstCount += 1
            zeratulItems[lastIdx].burstSteps.append(stepLine)
            zeratulItems[lastIdx].toolName = name
            zeratulItems[lastIdx].toolSummary = summary
            zeratulItems[lastIdx].toolStatus = status
            zeratulItems[lastIdx].isStreaming = (status == "running")
            if !output.isEmpty {
                zeratulItems[lastIdx].toolOutput = output
            }
            zeratulItems[lastIdx].title = "Explored \(zeratulItems[lastIdx].burstCount) workspace files"
            zeratulItems[lastIdx].layoutWidth = 0
            return
        }

        // Zeron ZGX `activity.luau`: tool calls are ALWAYS collapsed by default (`CALLS_OPEN = {}`)
        let title = summary.isEmpty ? name : "\(name) · \(String(summary.prefix(48)))"
        zeratulItems.append(ZeratulTranscriptItem(
            id: id,
            kind: .tool,
            title: title,
            text: summary,
            toolName: name,
            toolSummary: summary,
            toolOutput: output,
            toolStatus: status,
            burstCount: 1,
            burstIds: [id],
            burstSteps: [stepLine],
            expanded: false,
            expandAnim: 0.0,
            isStreaming: (status == "running"),
            startedAt: stamp
        ))
    }

    private func settleStreamingThinkingNodes() {
        for i in zeratulItems.indices where zeratulItems[i].kind == .thinking && zeratulItems[i].isStreaming {
            zeratulItems[i].isStreaming = false
            if !zeratulItems[i].userToggled {
                zeratulItems[i].expanded = false
            }
            zeratulItems[i].layoutWidth = 0
        }
    }

    private func settleStreamingAssistantNodes() {
        for i in zeratulItems.indices where zeratulItems[i].kind == .assistant && zeratulItems[i].isStreaming {
            zeratulItems[i].isStreaming = false
            zeratulItems[i].layoutWidth = 0
        }
    }

    func clearComposerSuggestion() {
        suggestionTask?.cancel()
        suggestionTask = nil
        composerSuggestion = ""
    }

    func requestNextPromptSuggestionForActiveSession(fallback: String? = nil) {
        guard composerText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              let lastAssistant = zeratulItems.last(where: { $0.kind == .assistant && !$0.text.isEmpty })
        else { return }

        if let fb = fallback?.trimmingCharacters(in: .whitespacesAndNewlines), !fb.isEmpty {
            composerSuggestion = fb
        }

        guard liveZeratulEnabled else { return }

        let sidSnapshot = activeSessionId
        let countSnapshot = zeratulItems.count
        let lastUser = zeratulItems.last(where: { $0.kind == .user })?.text ?? ""
        let recentTools = zeratulItems.suffix(6).compactMap { $0.kind == .tool && !$0.toolName.isEmpty ? $0.toolName : nil }
        let provider = activeSessionProvider
        let model = activeSessionModel
        let replyText = lastAssistant.text

        suggestionTask?.cancel()
        suggestionTask = Task { @MainActor [weak self] in
            guard let self else { return }
            let suggested = await self.daemonClient.fetchNextPromptSuggestion(
                lastUserPrompt: lastUser,
                lastAssistantResponse: replyText,
                toolNames: recentTools,
                provider: provider,
                model: model
            )
            guard !Task.isCancelled,
                  self.activeSessionId == sidSnapshot,
                  self.zeratulItems.count == countSnapshot,
                  self.zeratulTurnStatus != "running",
                  self.composerText.isEmpty,
                  let suggested, !suggested.isEmpty
            else { return }
            let low = suggested.lowercased()
            let isWeakFiller = low.hasPrefix("yes go ahead") || low.hasPrefix("yes, go ahead") || low.hasPrefix("sure,") || low == "yes"
            if !isWeakFiller {
                self.composerSuggestion = suggested
            }
        }
    }

    func settleAllZeratulStreaming() {
        settleStreamingThinkingNodes()
        settleStreamingAssistantNodes()
        for i in zeratulItems.indices where zeratulItems[i].isStreaming {
            zeratulItems[i].isStreaming = false
            zeratulItems[i].layoutWidth = 0
        }
    }

    func appendZeratulError(_ message: String) {
        let clean = message.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clean.isEmpty else { return }
        if zeratulItems.last?.kind == .error && zeratulItems.last?.text == clean { return }
        zeratulItems.append(ZeratulTranscriptItem(
            id: "err_\(Int64(Date().timeIntervalSince1970 * 1000))",
            kind: .error,
            title: "Zeratul Error",
            text: clean,
            expanded: true,
            expandAnim: 1.0,
            startedAt: simClock
        ))
    }

    static func mapZeratulToolCode(_ name: String) -> UInt32 {
        switch name.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
        case "read", "read_file", "view_file": return CUI3D_ZTOOL_READ
        case "glob", "find_by_name": return CUI3D_ZTOOL_GLOB
        case "grep", "grep_search", "rg": return CUI3D_ZTOOL_GREP
        case "list", "ls", "list_dir": return CUI3D_ZTOOL_LIST
        case "bash", "run_command", "exec": return CUI3D_ZTOOL_BASH
        case "edit", "edit_file", "patch": return CUI3D_ZTOOL_EDIT
        case "write", "write_file": return CUI3D_ZTOOL_WRITE
        default: return CUI3D_ZTOOL_OTHER
        }
    }

    static func extractToolArgSummary(rawArgs: String?) -> String? {
        guard let rawArgs,
              let d = rawArgs.data(using: .utf8),
              let obj = try? JSONSerialization.jsonObject(with: d) as? [String: Any]
        else { return nil }
        for k in ["command", "CommandLine", "file_path", "filePath", "path", "Path", "pattern", "query"] {
            if let v = (obj[k] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !v.isEmpty {
                return v
            }
        }
        return nil
    }

    // MARK: - Markdown / Code / Table Parser for Live Zeratul Stream Cards

    private static func appendStyledWords(
        _ segment: String,
        style: Cui3dGlyphAtlas.Style,
        color: TokenColorKind,
        pill: Bool = false,
        into out: inout [StyledToken]
    ) {
        let parts = segment.split(separator: " ", omittingEmptySubsequences: false)
        for (idx, p) in parts.enumerated() {
            if !p.isEmpty {
                out.append(StyledToken(text: String(p), style: style, colorKind: color, isPill: pill, isNewline: false))
            }
            if idx + 1 < parts.count {
                out.append(StyledToken(text: " ", style: style, colorKind: color, isPill: pill, isNewline: false))
            }
        }
    }

    static func tokenizeInlineMarkdown(
        _ line: String,
        defaultStyle: Cui3dGlyphAtlas.Style = .sansBody,
        defaultColor: TokenColorKind = .ink
    ) -> [StyledToken] {
        var out: [StyledToken] = []
        let backtickParts = line.components(separatedBy: "`")
        for (bi, bPart) in backtickParts.enumerated() {
            if bi % 2 == 1 {
                if !bPart.isEmpty {
                    out.append(StyledToken(text: bPart, style: .monoCode, colorKind: .accent, isPill: true, isNewline: false))
                }
            } else {
                let boldParts = bPart.components(separatedBy: "**")
                for (boi, boPart) in boldParts.enumerated() {
                    if boPart.isEmpty { continue }
                    if boi % 2 == 1 {
                        appendStyledWords(boPart, style: .sansBold, color: .ice, pill: false, into: &out)
                    } else {
                        appendStyledWords(boPart, style: defaultStyle, color: defaultColor, pill: false, into: &out)
                    }
                }
            }
        }
        return out
    }

    /// Splits a GFM pipe-table row into trimmed cell strings via canonical `PureGpuMarkdownTableCore`.
    static func splitGfmTableRow(_ rawLine: String) -> [String]? {
        PureGpuMarkdownTableCore.splitRow(rawLine)
    }

    /// Returns column alignments via canonical `PureGpuMarkdownTableCore`.
    static func parseGfmTableAlignments(_ rawLine: String) -> [GpuTableAlign]? {
        PureGpuMarkdownTableCore.parseAlignments(rawLine)
    }

    /// Converts a canonical `PureGpuParsedTable` into styled GPU tokens for both Workbench and Minimal Chat.
    static func makeGpuMarkdownTable(
        from parsed: PureGpuParsedTable,
        firstTokenIndex: Int
    ) -> (table: GpuMarkdownTable, tokenCount: Int) {
        var total = 0
        var headerTokens: [[StyledToken]] = []
        headerTokens.reserveCapacity(parsed.headers.count)
        for cellText in parsed.headers {
            let toks = tokenizeInlineMarkdown(cellText, defaultStyle: .sansBold, defaultColor: .ice)
            headerTokens.append(toks)
            total += max(toks.count, 1)
        }
        var rowTokens: [[[StyledToken]]] = []
        rowTokens.reserveCapacity(parsed.rows.count)
        for row in parsed.rows {
            var norm: [[StyledToken]] = []
            norm.reserveCapacity(parsed.headers.count)
            for cellText in row {
                let toks = tokenizeInlineMarkdown(cellText, defaultStyle: .sansBody, defaultColor: .ink)
                norm.append(toks)
                total += max(toks.count, 1)
            }
            rowTokens.append(norm)
        }
        return (
            GpuMarkdownTable(
                headers: headerTokens,
                alignments: parsed.alignments,
                rows: rowTokens,
                firstTokenIndex: firstTokenIndex
            ),
            total
        )
    }

    static func parseMarkdownBlocksForGpu(
        _ raw: String,
        kind: ZeratulNodeKind
    ) -> (blocks: [GpuMarkdownBlock], totalTokenCount: Int) {
        if raw.isEmpty { return ([], 0) }
        var blocks: [GpuMarkdownBlock] = []
        var pendingTokens: [StyledToken] = []
        var pendingStartIdx = 0
        var totalTokens = 0

        func flushPending(trimTrailingNewlines: Bool = false) {
            if trimTrailingNewlines {
                while pendingTokens.last?.isNewline == true {
                    pendingTokens.removeLast()
                }
            }
            if !pendingTokens.isEmpty {
                blocks.append(.tokens(pendingTokens, startTokenIndex: pendingStartIdx))
                totalTokens += pendingTokens.count
                pendingTokens.removeAll(keepingCapacity: true)
            }
            pendingStartIdx = totalTokens
        }

        let lines = raw.components(separatedBy: "\n")
        var inCodeFence = false
        var li = 0
        var justClosedTable = false

        while li < lines.count {
            let rawLine = lines[li]
            let trimmed = rawLine.trimmingCharacters(in: .whitespaces)

            if trimmed.hasPrefix("```") {
                justClosedTable = false
                inCodeFence.toggle()
                if inCodeFence {
                    let lang = String(trimmed.dropFirst(3)).trimmingCharacters(in: .whitespaces)
                    if !lang.isEmpty {
                        pendingTokens.append(StyledToken(text: lang, style: .monoStat, colorKind: .muted, isPill: true, isNewline: false))
                        pendingTokens.append(StyledToken(text: "", style: .monoCode, colorKind: .ice, isPill: false, isNewline: true))
                    }
                }
                li += 1
                continue
            }

            // Detect GFM Markdown table outside code fences via shared PureGpuMarkdownTableCore
            if !inCodeFence && kind != .thinking && kind != .error,
               let parsedTable = PureGpuMarkdownTableCore.parseTable(lines: lines, startIndex: li)
            {
                flushPending(trimTrailingNewlines: true)
                let built = makeGpuMarkdownTable(from: parsedTable, firstTokenIndex: totalTokens)
                totalTokens += built.tokenCount
                blocks.append(.table(built.table))
                pendingStartIdx = totalTokens
                li += parsedTable.consumedLineCount
                justClosedTable = true
                continue
            }

            // Skip leading blank lines right after a table so post-table spacing stays uniform
            if justClosedTable && trimmed.isEmpty {
                li += 1
                continue
            }
            justClosedTable = false

            if inCodeFence {
                appendStyledWords(rawLine, style: .monoCode, color: .ice, pill: false, into: &pendingTokens)
            } else if kind == .thinking {
                appendStyledWords(rawLine, style: .sansSmall, color: .muted, pill: false, into: &pendingTokens)
            } else if kind == .error {
                appendStyledWords(rawLine, style: .sansBody, color: .warn, pill: false, into: &pendingTokens)
            } else {
                var line = rawLine
                var lineStyle: Cui3dGlyphAtlas.Style = .sansBody
                var lineColor: TokenColorKind = .ink

                if line.hasPrefix("### ") {
                    line = String(line.dropFirst(4))
                    lineStyle = .sansBold
                    lineColor = .ice
                } else if line.hasPrefix("## ") {
                    line = String(line.dropFirst(3))
                    lineStyle = .sansBold
                    lineColor = .ice
                } else if line.hasPrefix("# ") {
                    line = String(line.dropFirst(2))
                    lineStyle = .sansTitle
                    lineColor = .ice
                } else if line.hasPrefix("- ") || line.hasPrefix("* ") {
                    pendingTokens.append(StyledToken(text: "• ", style: .sansBold, colorKind: .accent, isPill: false, isNewline: false))
                    line = String(line.dropFirst(2))
                }

                pendingTokens.append(contentsOf: tokenizeInlineMarkdown(line, defaultStyle: lineStyle, defaultColor: lineColor))
            }

            if li + 1 < lines.count {
                pendingTokens.append(StyledToken(text: "", style: .sansBody, colorKind: .ink, isPill: false, isNewline: true))
            }
            li += 1
        }

        flushPending(trimTrailingNewlines: false)
        return (blocks, totalTokens)
    }

    static func tokenizeMarkdownForGpu(_ raw: String, kind: ZeratulNodeKind) -> [StyledToken] {
        let parsed = parseMarkdownBlocksForGpu(raw, kind: kind)
        var out: [StyledToken] = []
        for b in parsed.blocks {
            if case let .tokens(toks, _) = b {
                out.append(contentsOf: toks)
            }
        }
        return out
    }

    // MARK: - Shared Pure-GPU Markdown Table Layout & Metal Slab Emitter (Workbench + Minimal Chat)

    func layoutGpuMarkdownTable(
        _ table: GpuMarkdownTable,
        originX: Float,
        tableTop: Float,
        tableWidth: Float
    ) -> LaidOutGpuMarkdownTable {
        struct WrappedCellLine {
            var glyphs: [PlacedGlyph] = []
            var pills: [(rect: SIMD4<Float>, tokenIndex: Int)] = []
            var width: Float = 0
        }

        func measureSingleLineCellWidth(_ toks: [StyledToken]) -> Float {
            var w: Float = 0
            for tok in toks where !tok.isNewline {
                let isSpace = tok.text.trimmingCharacters(in: .whitespaces).isEmpty
                let padX: Float = (tok.isPill && !isSpace) ? 4.5 : 0.0
                w += atlas.measureWidth(tok.text, style: tok.style) + padX * 2
            }
            return w
        }

        func wrapCellTokens(
            _ toks: [StyledToken],
            maxCellW: Float,
            baseTokenIndex: Int
        ) -> [WrappedCellLine] {
            var lines: [WrappedCellLine] = [WrappedCellLine()]
            var x: Float = 0
            var lineIdx = 0

            for (localTi, tok) in toks.enumerated() {
                let ti = baseTokenIndex + localTi
                if tok.isNewline {
                    lines[lineIdx].width = x
                    lines.append(WrappedCellLine())
                    lineIdx += 1
                    x = 0
                    continue
                }
                let tw = atlas.measureWidth(tok.text, style: tok.style)
                let isSpace = tok.text.trimmingCharacters(in: .whitespaces).isEmpty
                let padX: Float = (tok.isPill && !isSpace) ? 4.5 : 0.0
                if !isSpace && x > 0 && (x + tw + padX * 2) > maxCellW {
                    lines[lineIdx].width = x
                    lines.append(WrappedCellLine())
                    lineIdx += 1
                    x = 0
                }
                if isSpace && x == 0 { continue }
                let isPill = tok.isPill && !isSpace
                if isPill { x += padX }
                var segStartX = x
                var cx = x
                for sc in tok.text.unicodeScalars {
                    let entry = atlas.entry(for: sc, style: tok.style)
                    if cx + entry.advancePt > (maxCellW - (isPill ? padX : 0)) && !isSpace && cx > (isPill ? padX : 0) {
                        if isPill && cx > segStartX {
                            lines[lineIdx].pills.append((
                                rect: SIMD4<Float>(segStartX - padX, -13.0, (cx - segStartX) + padX * 2, 17.5),
                                tokenIndex: ti
                            ))
                        }
                        lines[lineIdx].width = cx + (isPill ? padX : 0)
                        lines.append(WrappedCellLine())
                        lineIdx += 1
                        cx = isPill ? padX : 0
                        segStartX = cx
                    }
                    lines[lineIdx].glyphs.append(PlacedGlyph(
                        scalar: sc,
                        style: tok.style,
                        colorKind: tok.colorKind,
                        x: cx,
                        y: 0,
                        tokenIndex: ti
                    ))
                    cx += entry.advancePt
                }
                if isPill && cx > segStartX {
                    lines[lineIdx].pills.append((
                        rect: SIMD4<Float>(segStartX - padX, -13.0, (cx - segStartX) + padX * 2, 17.5),
                        tokenIndex: ti
                    ))
                }
                x = cx + (isPill ? padX : 0)
            }
            lines[lineIdx].width = x
            return lines
        }

        let colCount = max(table.headers.count, 1)
        let cellPadX: Float = 10.0
        let cellPadY: Float = 6.5
        let cellLineH: Float = 18.5
        let tableX = originX
        let tableW = tableWidth

        var natW = [Float](repeating: 52.0, count: colCount)
        var minWordW = [Float](repeating: 52.0, count: colCount)
        let maxWordFloor = min(Float(164.0), tableW * 0.28)
        func scanCellForWidths(_ toks: [StyledToken], col: Int) {
            let full = measureSingleLineCellWidth(toks) + cellPadX * 2 + 4
            natW[col] = max(natW[col], full)
            for tok in toks where !tok.isNewline {
                let isSp = tok.text.trimmingCharacters(in: .whitespaces).isEmpty
                if isSp { continue }
                let pad: Float = tok.isPill ? 9.0 : 0.0
                let ww = atlas.measureWidth(tok.text, style: tok.style) + pad + cellPadX * 2 + 4
                if ww <= maxWordFloor {
                    minWordW[col] = max(minWordW[col], ww)
                }
            }
        }
        for c in 0..<colCount {
            scanCellForWidths(table.headers[c], col: c)
        }
        for row in table.rows {
            for c in 0..<min(colCount, row.count) {
                scanCellForWidths(row[c], col: c)
            }
        }

        let colW = PureGpuMarkdownTableCore.computeColumnWidths(
            naturalWidths: natW,
            minWordWidths: minWordW,
            tableWidth: tableW
        )

        var colOffsets = [Float](repeating: tableX, count: colCount)
        for c in 1..<colCount {
            colOffsets[c] = colOffsets[c - 1] + colW[c - 1]
        }

        var placed: [PlacedGlyph] = []
        var pillRects: [(rect: SIMD4<Float>, tokenIndex: Int)] = []
        var decorRects: [TableDecorRect] = []
        var curY = tableTop
        var runningTokIdx = table.firstTokenIndex

        // Header row
        var headerWrapped: [[WrappedCellLine]] = []
        headerWrapped.reserveCapacity(colCount)
        var headerMaxLines = 1
        for c in 0..<colCount {
            let toks = table.headers[c]
            let innerW = max(24.0, colW[c] - cellPadX * 2)
            let wrapped = wrapCellTokens(toks, maxCellW: innerW, baseTokenIndex: runningTokIdx)
            headerWrapped.append(wrapped)
            headerMaxLines = max(headerMaxLines, wrapped.count)
            runningTokIdx += max(toks.count, 1)
        }
        let headerH = Float(headerMaxLines) * cellLineH + (cellPadY + 1.5) * 2

        let outerBoxIndex = decorRects.count
        decorRects.append(TableDecorRect(
            rect: SIMD4<Float>(tableX, tableTop, tableW, headerH),
            kind: .outerBox,
            tokenIndex: table.firstTokenIndex
        ))
        decorRects.append(TableDecorRect(
            rect: SIMD4<Float>(tableX + 1, tableTop + 1, tableW - 2, max(1, headerH - 1)),
            kind: .headerBand,
            tokenIndex: table.firstTokenIndex
        ))

        for c in 0..<colCount {
            let innerW = max(24.0, colW[c] - cellPadX * 2)
            let align = c < table.alignments.count ? table.alignments[c] : .left
            for (lineI, line) in headerWrapped[c].enumerated() {
                let alignDx = PureGpuMarkdownTableCore.alignmentOffset(align: align, innerWidth: innerW, lineWidth: line.width)
                let cellOriginX = colOffsets[c] + cellPadX + alignDx
                let baselineY = curY + (cellPadY + 1.5) + 13.0 + Float(lineI) * cellLineH
                for pr in line.pills {
                    pillRects.append((
                        rect: SIMD4<Float>(cellOriginX + pr.rect.x, baselineY + pr.rect.y, pr.rect.z, pr.rect.w),
                        tokenIndex: pr.tokenIndex
                    ))
                }
                for g in line.glyphs {
                    placed.append(PlacedGlyph(
                        scalar: g.scalar,
                        style: g.style,
                        colorKind: g.colorKind,
                        x: cellOriginX + g.x,
                        y: baselineY,
                        tokenIndex: g.tokenIndex
                    ))
                }
            }
        }

        curY += headerH
        if !table.rows.isEmpty {
            decorRects.append(TableDecorRect(
                rect: SIMD4<Float>(tableX + 1, curY, tableW - 2, 1.0),
                kind: .headerDivider,
                tokenIndex: table.firstTokenIndex
            ))
        }

        // Body rows
        for (rIdx, row) in table.rows.enumerated() {
            let rowFirstTok = runningTokIdx
            var rowWrapped: [[WrappedCellLine]] = []
            rowWrapped.reserveCapacity(colCount)
            var rowMaxLines = 1
            for c in 0..<colCount {
                let toks = c < row.count ? row[c] : []
                let innerW = max(24.0, colW[c] - cellPadX * 2)
                let wrapped = wrapCellTokens(toks, maxCellW: innerW, baseTokenIndex: runningTokIdx)
                rowWrapped.append(wrapped)
                rowMaxLines = max(rowMaxLines, wrapped.count)
                runningTokIdx += max(toks.count, 1)
            }
            let rowH = Float(rowMaxLines) * cellLineH + cellPadY * 2

            if rIdx % 2 == 1 {
                decorRects.append(TableDecorRect(
                    rect: SIMD4<Float>(tableX + 1, curY, tableW - 2, rowH),
                    kind: .zebraRow,
                    tokenIndex: rowFirstTok
                ))
            }
            if rIdx > 0 {
                decorRects.append(TableDecorRect(
                    rect: SIMD4<Float>(tableX + 1, curY, tableW - 2, 1.0),
                    kind: .rowDivider,
                    tokenIndex: rowFirstTok
                ))
            }

            for c in 0..<colCount {
                let innerW = max(24.0, colW[c] - cellPadX * 2)
                let align = c < table.alignments.count ? table.alignments[c] : .left
                for (lineI, line) in rowWrapped[c].enumerated() {
                    let alignDx = PureGpuMarkdownTableCore.alignmentOffset(align: align, innerWidth: innerW, lineWidth: line.width)
                    let cellOriginX = colOffsets[c] + cellPadX + alignDx
                    let baselineY = curY + cellPadY + 13.0 + Float(lineI) * cellLineH
                    for pr in line.pills {
                        pillRects.append((
                            rect: SIMD4<Float>(cellOriginX + pr.rect.x, baselineY + pr.rect.y, pr.rect.z, pr.rect.w),
                            tokenIndex: pr.tokenIndex
                        ))
                    }
                    for g in line.glyphs {
                        placed.append(PlacedGlyph(
                            scalar: g.scalar,
                            style: g.style,
                            colorKind: g.colorKind,
                            x: cellOriginX + g.x,
                            y: baselineY,
                            tokenIndex: g.tokenIndex
                        ))
                    }
                }
            }
            curY += rowH
        }

        let totalTableH = max(headerH, curY - tableTop)
        decorRects[outerBoxIndex] = TableDecorRect(
            rect: SIMD4<Float>(tableX, tableTop, tableW, totalTableH),
            kind: .outerBox,
            tokenIndex: table.firstTokenIndex
        )

        for c in 1..<colCount {
            decorRects.append(TableDecorRect(
                rect: SIMD4<Float>(colOffsets[c], tableTop + 1, 1.0, max(1, totalTableH - 2)),
                kind: .colDivider,
                tokenIndex: table.firstTokenIndex
            ))
        }

        return LaidOutGpuMarkdownTable(
            placed: placed,
            pillRects: pillRects,
            decorRects: decorRects,
            height: totalTableH
        )
    }

    func emitGpuMarkdownTableSlabs(
        _ decorRects: [TableDecorRect],
        offsetX: Float,
        offsetY: Float,
        clip: SIMD4<Float>,
        cAccent: SIMD4<Float>,
        psionicHud: Bool = false,
        alphaForToken: (Int) -> Float,
        pushSlab: (Float, Float, Float, Float, SIMD4<Float>, SIMD4<Float>, SIMD4<Float>, Float, Float, Float, Float, Float, Float, Float, Float) -> Void
    ) {
        for td in decorRects {
            let a = alphaForToken(td.tokenIndex)
            guard a > 0.004 else { continue }
            let rx = offsetX + td.rect.x
            let ry = offsetY + td.rect.y
            let rw = td.rect.z
            let rh = td.rect.w
            if psionicHud {
                switch td.kind {
                case .outerBox:
                    pushSlab(rx, ry, rw, rh, clip, ZeronDark.withAlpha(ZeronDark.cardBg, a), ZeronDark.withAlpha(ZeronDark.border, a), 6, 0, 0, 12, 1.0, 0, 0.88 * a, 0)
                case .headerBand:
                    pushSlab(rx + 1, ry + 1, max(0, rw - 2), max(0, rh - 1), clip, ZeronDark.withAlpha(ZeronDark.surfaceBase, 1.35 * a), cAccent, 0, 0, 0, 6, 0, 0, 0, 0)
                case .zebraRow:
                    pushSlab(rx + 1, ry, max(0, rw - 2), rh, clip, ZeronDark.withAlpha(ZeronDark.surfaceBase, 0.52 * a), cAccent, 0, 0, 0, 6, 0, 0, 0, 0)
                case .headerDivider:
                    pushSlab(rx + 1, ry, max(0, rw - 2), rh, clip, ZeronDark.withAlpha(ZeronDark.border, a), cAccent, 0, 0, 0, 6, 0, 0, 0, 0)
                case .rowDivider, .colDivider:
                    pushSlab(rx, ry, rw, rh, clip, ZeronDark.withAlpha(ZeronDark.borderSubtle, a), cAccent, 0, 0, 0, 6, 0, 0, 0, 0)
                }
                continue
            }
            switch td.kind {
            case .outerBox:
                let f = PureGpuTableTheme.outerBoxFill
                let acc = PureGpuTableTheme.outerBoxAccent
                pushSlab(rx, ry, rw, rh, clip, SIMD4<Float>(f.x, f.y, f.z, f.w * a), SIMD4<Float>(acc.x, acc.y, acc.z, a), PureGpuTableTheme.outerBoxRadius, 0, 0, 1, 0, 0, PureGpuTableTheme.outerBoxBorder * a, 0)
            case .headerBand:
                let f = PureGpuTableTheme.headerBandFill
                pushSlab(rx, ry, rw, rh, clip, SIMD4<Float>(f.x, f.y, f.z, f.w * a), cAccent, PureGpuTableTheme.headerBandRadius, 0, 0, 6, 0, 0, 0, 0)
            case .zebraRow:
                let f = PureGpuTableTheme.zebraRowFill
                pushSlab(rx, ry, rw, rh, clip, SIMD4<Float>(f.x, f.y, f.z, f.w * a), cAccent, 0, 0, 0, 6, 0, 0, 0, 0)
            case .headerDivider:
                let f = PureGpuTableTheme.headerDividerFill
                pushSlab(rx, ry, rw, rh, clip, SIMD4<Float>(f.x, f.y, f.z, f.w * a), cAccent, 0, 0, 0, 6, 0, 0, 0, 0)
            case .rowDivider, .colDivider:
                let f = PureGpuTableTheme.rowDividerFill
                pushSlab(rx, ry, rw, rh, clip, SIMD4<Float>(f.x, f.y, f.z, f.w * a), cAccent, 0, 0, 0, 6, 0, 0, 0, 0)
            }
        }
    }

    // MARK: - Word-Wrap & Table Layout Cache for Live Zeratul Transcript Cards

    func ensureZeratulItemLayout(_ item: inout ZeratulTranscriptItem, maxWidth: Float) {
        let isCollapsible = (item.kind == .thinking || item.kind == .tool || item.kind == .diff)
        let originX: Float = (item.kind == .thinking) ? 24 : 14
        let usable = max(maxWidth - originX - 14, 160)
        let collapsedH: Float = 40

        // Diff cards draw structured +/- lines directly in encodeFrame; keep full expanded height
        // so the Coax spring smoothly interpolates between collapsedH and expandedContentHeight.
        if item.kind == .diff {
            let lines = item.text.split(separator: "\n", omittingEmptySubsequences: false).prefix(14)
            item.layoutWidth = usable
            item.expandedContentHeight = 52 + Float(max(lines.count, 1)) * 17.5 + 12
            let t = max(0.0, item.expandAnim)
            item.contentHeight = collapsedH + t * max(0.0, item.expandedContentHeight - collapsedH)
            return
        }

        // Build effective body text for tool cards (burst steps + output preview)
        let bodySource: String
        if item.kind == .tool {
            var parts: [String] = []
            if item.burstCount > 1 && !item.burstSteps.isEmpty {
                parts.append(item.burstSteps.prefix(8).map { "• \($0)" }.joined(separator: "\n"))
            } else if !item.toolSummary.isEmpty {
                parts.append("`\(item.toolSummary)`")
            }
            if !item.toolOutput.isEmpty {
                let previewLines = item.toolOutput.components(separatedBy: "\n").prefix(12).joined(separator: "\n")
                parts.append("```\n\(previewLines)\n```")
            }
            bodySource = parts.isEmpty ? item.text : parts.joined(separator: "\n")
        } else {
            bodySource = item.text
        }

        let sourceLen = bodySource.utf8.count
        if item.cachedSourceLen != sourceLen {
            let parsed = Self.parseMarkdownBlocksForGpu(bodySource, kind: item.kind)
            if parsed.totalTokenCount > item.tokenArrivalTimes.count {
                let stamp = item.isStreaming ? simClock : max(0, item.startedAt)
                item.tokenArrivalTimes.append(
                    contentsOf: repeatElement(stamp, count: parsed.totalTokenCount - item.tokenArrivalTimes.count)
                )
            } else if parsed.totalTokenCount < item.tokenArrivalTimes.count {
                item.tokenArrivalTimes.removeLast(item.tokenArrivalTimes.count - parsed.totalTokenCount)
            }
            item.cachedBlocks = parsed.blocks
            item.cachedSourceLen = sourceLen
            item.layoutWidth = 0
        }

        if abs(item.layoutWidth - usable) >= 0.5 || (item.placed.isEmpty && !item.cachedBlocks.isEmpty) {
            item.layoutWidth = usable
            item.placed.removeAll(keepingCapacity: true)
            item.pillRects.removeAll(keepingCapacity: true)
            item.tableDecorRects.removeAll(keepingCapacity: true)

            var y: Float = (item.kind == .thinking || item.kind == .tool) ? 50 : 44
            let lineH: Float = item.kind == .thinking ? 18.0 : 20.0

            for (blockIdx, block) in item.cachedBlocks.enumerated() {
                switch block {
                case let .tokens(toks, startTokenIndex):
                    if blockIdx > 0 {
                        // Comfortable vertical breathing room after a preceding table
                        y += 8
                    }
                    var x: Float = originX
                    for (localTi, tok) in toks.enumerated() {
                        let ti = startTokenIndex + localTi
                        if tok.isNewline {
                            x = originX
                            y += lineH
                            continue
                        }
                        let tw = atlas.measureWidth(tok.text, style: tok.style)
                        let padX: Float = tok.isPill ? 4.5 : 0.0
                        let isSpace = tok.text.trimmingCharacters(in: .whitespaces).isEmpty
                        if !isSpace && x > originX && (x + tw + padX * 2) > (originX + usable) {
                            x = originX
                            y += lineH
                        }
                        if isSpace && x == originX { continue }
                        if tok.isPill && !isSpace {
                            x += padX
                            item.pillRects.append((
                                rect: SIMD4<Float>(x - padX, y - 13.0, tw + padX * 2, 17.5),
                                tokenIndex: ti
                            ))
                        }
                        var cx = x
                        for sc in tok.text.unicodeScalars {
                            let entry = atlas.entry(for: sc, style: tok.style)
                            if cx + entry.advancePt > originX + usable + 4 && !isSpace && cx > originX {
                                cx = originX
                                y += lineH
                            }
                            item.placed.append(PlacedGlyph(
                                scalar: sc,
                                style: tok.style,
                                colorKind: tok.colorKind,
                                x: cx,
                                y: y,
                                tokenIndex: ti
                            ))
                            cx += entry.advancePt
                        }
                        x = cx + (tok.isPill && !isSpace ? padX : 0)
                    }
                    y += lineH

                case let .table(table):
                    let tableTop: Float = (blockIdx == 0) ? (y - 3) : (y - 2)
                    let laid = layoutGpuMarkdownTable(table, originX: originX, tableTop: tableTop, tableWidth: usable)
                    item.tableDecorRects.append(contentsOf: laid.decorRects)
                    item.pillRects.append(contentsOf: laid.pillRects)
                    item.placed.append(contentsOf: laid.placed)
                    y = tableTop + laid.height + 16
                }
            }
            item.expandedContentHeight = max(66, y)
        }

        if isCollapsible {
            let t = max(0.0, item.expandAnim)
            item.contentHeight = collapsedH + t * max(0.0, item.expandedContentHeight - collapsedH)
        } else if item.kind == .assistant {
            let infoExtra: Float = max(0.0, item.infoExpandAnim) * 36.0
            item.contentHeight = item.expandedContentHeight + infoExtra
        } else {
            item.contentHeight = item.expandedContentHeight
        }
    }
}
