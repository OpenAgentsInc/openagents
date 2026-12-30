import AuthenticationServices
import CryptoKit
import Foundation
import UIKit

// MARK: - Daemon Sync, Cloud/TEE Failover, Zealot Gate & SSE Log Reducer (`PureGpuZeratulViewController`)

extension PureGpuZeratulViewController {
    var preferredCloudModelForTarget: String {
        (computeTarget == "tee") ? Self.cloudPq4aModelId : Self.cloudFastPq4aModelId
    }

    func bootstrapHostAndSessions() {
        reloadHostsFromVault()
        // Boot straight into Standalone iOS on frame 1 (0ms wait — never block startup probing an offline Mac).
        enterStandaloneIosMode(preserveCurrent: false)
        if !hosts.isEmpty {
            Task { @MainActor in
                await self.probePairedMacsInBackground()
            }
        }
    }

    func probePairedMacsInBackground() async {
        let hostName = hosts.first?.name ?? "Mac"
        let probeLabel = "Checking \(hostName)..."
        if sessionStatus != "running" && activeActivity.isEmpty {
            activeActivity = probeLabel
            wakeRenderLoop()
        }
        _ = await serverLink.raceHosts(targetHostId: nil)
        reloadHostsFromVault()
        if activeActivity == probeLabel {
            activeActivity = ""
        }
        let anyReachable = hosts.contains(where: { $0.reachability == "connected" })
        guard anyReachable else {
            // Paired Mac is asleep/offline — stay cleanly in Standalone iOS with zero error cards.
            wakeRenderLoop()
            return
        }
        if sessionStatus != "running" && nodes.isEmpty {
            isStandaloneMode = false
            await refreshHostsAndSessions(preserveCurrent: false)
        } else {
            wakeRenderLoop()
        }
    }

    func reloadHostsFromVault() {
        let raw = serverLink.listHostSummaries()
        hosts = raw.compactMap { dict in
            guard let id = dict["hostId"] as? String, !id.isEmpty else { return nil }
            let name = (dict["displayName"] as? String) ?? (dict["hostName"] as? String) ?? "Mac"
            let reach = (dict["reachability"] as? String) ?? "connected"
            let rtt = dict["rttMs"] as? Int
            return HostRow(hostId: id, name: name, reachability: reach, rttMs: rtt)
        }
        if activeHostId == nil || !hosts.contains(where: { $0.hostId == activeHostId }) {
            activeHostId = hosts.first(where: { $0.reachability == "connected" })?.hostId ?? hosts.first?.hostId
        }
    }

    static func isHostUnreachableMessage(_ msg: String) -> Bool {
        let lower = msg.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !lower.isEmpty else { return false }
        let markers = [
            "is offline",
            "could not connect",
            "cannot connect",
            "unable to connect",
            "cannot find",
            "timed out",
            "timeout",
            "connection was lost",
            "not connected to the internet",
            "unknown paired computer",
            "no mac paired",
            "could not reach computer",
            "connection refused",
            "econnrefused",
            "could not start thread",
            "host is down",
            "no route to host"
        ]
        return markers.contains(where: { lower.contains($0) })
    }

    static func isHostUnreachableError(_ error: Error) -> Bool {
        let ns = error as NSError
        if ns.domain == "PsionicTransport" || ns.domain == "PsionicPreview" {
            if ns.code == 503 || ns.code == 404 {
                return true
            }
        }
        if ns.domain == NSURLErrorDomain {
            let networkCodes: Set<Int> = [
                NSURLErrorCannotConnectToHost,
                NSURLErrorTimedOut,
                NSURLErrorCannotFindHost,
                NSURLErrorNetworkConnectionLost,
                NSURLErrorNotConnectedToInternet,
                NSURLErrorDNSLookupFailed,
                NSURLErrorSecureConnectionFailed,
                NSURLErrorCannotLoadFromNetwork,
                NSURLErrorInternationalRoamingOff,
                NSURLErrorDataNotAllowed
            ]
            if networkCodes.contains(ns.code) {
                return true
            }
        }
        return isHostUnreachableMessage(ns.localizedDescription)
    }

    func enterStandaloneIosMode(preserveCurrent: Bool = false) {
        idleSessionPrewarmTask?.cancel()
        idleSessionPrewarmTask = nil
        if let old = activeStreamId {
            serverLink.closeSseStream(streamId: old)
            activeStreamId = nil
        }
        isStandaloneMode = true
        activeActivity = ""
        isBusyBoot = false
        nodes.removeAll { $0.kind == .error && Self.isHostUnreachableMessage($0.text) }
        let localThreads = localDaemonHost.threadStore.listThreads(limit: 12)
        recentSessions = localThreads.map { t in
            SessionSummary(sessionId: t.id, title: t.title, status: t.status, updatedMs: t.updatedAtMs)
        }
        if !preserveCurrent {
            if let latest = localThreads.first {
                openLocalStandaloneThread(threadId: latest.id)
            } else {
                activeSessionId = nil
                activeSessionTitle = "On-Device"
                nodes = []
                approvals = []
                resetFenwickIndex()
                lastSeq = 0
                sessionStatus = "idle"
            }
        }
        #if DEBUG
        if let autoPrompt = ProcessInfo.processInfo.environment["PSIONIC_SIM_AUTOSEND_PROMPT"]?
            .trimmingCharacters(in: .whitespacesAndNewlines),
           !autoPrompt.isEmpty,
           nodes.isEmpty
        {
            Task { @MainActor [weak self] in
                await self?.sendPromptToActiveSession(autoPrompt)
            }
        }
        #endif
        localDaemonHost.warmOnDeviceModelIfNeeded { [weak self] status in
            guard let self, self.isStandaloneMode, self.sessionStatus != "running" else { return }
            self.activeActivity = status
            self.wakeRenderLoop()
        }
        wakeRenderLoop()
    }

    func openLocalStandaloneThread(threadId: String) {
        if let old = activeStreamId {
            serverLink.closeSseStream(streamId: old)
            activeStreamId = nil
        }
        isStandaloneMode = true
        activeSessionId = threadId
        clearComposerSuggestion()
        lastSuggestedNodeId = ""
        let rec = localDaemonHost.threadStore.thread(id: threadId)
        activeSessionTitle = rec?.title ?? "On-Device"
        nodes = []
        approvals = []
        resetFenwickIndex()
        lastSeq = 0
        sessionStatus = "idle"
        activeActivity = ""
        let events = localDaemonHost.threadStore.loadEvents(threadId: threadId, afterSeq: 0)
        if !events.isEmpty {
            applyLogEntries(events, isInitialHydration: true)
        }
        isFollowingTail = true
        scrollToBottomActive = true
        wakeRenderLoop()
    }

    func raceAndSync() async {
        reloadHostsFromVault()
        if hosts.isEmpty {
            enterStandaloneIosMode(preserveCurrent: false)
            return
        }
        let hostName = hosts.first?.name ?? "Mac"
        activeActivity = "Probing \(hostName)..."
        _ = await serverLink.raceHosts(targetHostId: nil)
        reloadHostsFromVault()
        if hosts.isEmpty {
            enterStandaloneIosMode(preserveCurrent: !nodes.isEmpty)
            return
        }
        let anyReachable = hosts.contains(where: { $0.reachability == "connected" })
        if !anyReachable {
            // Paired Mac is asleep/offline — stay usable immediately on-device!
            enterStandaloneIosMode(preserveCurrent: !nodes.isEmpty)
            return
        }
        if isStandaloneMode && !nodes.isEmpty {
            // User already started an on-device turn while raceHosts was running; don't interrupt it.
            activeActivity = ""
            return
        }
        isStandaloneMode = false
        await refreshHostsAndSessions(preserveCurrent: false)
    }

    func refreshHostsAndSessions(preserveCurrent: Bool) async {
        reloadHostsFromVault()
        guard let hostId = activeHostId else {
            activeActivity = ""
            return
        }
        do {
            let resp = try await serverLink.performAuthenticatedRequest(
                hostId: hostId,
                method: "GET",
                path: "/api/session",
                query: nil,
                body: nil,
                timeoutMs: 6000
            )
            if resp.status == 200,
               let data = resp.body.data(using: .utf8),
               let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
               let arr = obj["sessions"] as? [[String: Any]]
            {
                recentSessions = arr.prefix(12).compactMap { s in
                    guard let id = s["id"] as? String ?? s["sessionID"] as? String else { return nil }
                    let title = (s["title"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
                    let status = (s["status"] as? String) ?? "idle"
                    let updated = (s["updatedAtMs"] as? Double) ?? (s["createdAtMs"] as? Double) ?? 0
                    return SessionSummary(
                        sessionId: id,
                        title: (title?.isEmpty == false ? title! : "Thread"),
                        status: status,
                        updatedMs: updated
                    )
                }.sorted { $0.updatedMs > $1.updatedMs }
            }
            if !preserveCurrent {
                if let latest = recentSessions.first {
                    await openSession(hostId: hostId, sessionId: latest.sessionId)
                } else {
                    activeActivity = ""
                    ensureIdleSessionPrewarmed()
                }
            }
        } catch {
            if activeActivity == "Connecting..." {
                activeActivity = ""
            }
        }
    }

    func connectFreshSessionStream(
        hostId: String,
        sessionId: String,
        title: String,
        usingCloud: Bool,
        preserveOptimisticNodes: Bool = false
    ) async {
        if let old = activeStreamId {
            serverLink.closeSseStream(streamId: old)
            activeStreamId = nil
        }
        activeHostId = hostId
        activeSessionId = sessionId
        activeSessionTitle = title
        activeSessionUsingCloud = usingCloud
        if !preserveOptimisticNodes {
            nodes = []
            resetFenwickIndex()
        }
        approvals = []
        lastSeq = 0
        sessionStatus = "idle"
        turnStartedAt = nil

        let sid = "zg_\(UUID().uuidString.prefix(12))"
        activeStreamId = sid
        do {
            try await serverLink.openSseStream(
                streamId: sid,
                hostId: hostId,
                path: "/api/session/\(sessionId)/log",
                query: ["after": "0", "follow": "true"]
            )
            activeActivity = ""
            isFollowingTail = true
            scrollToBottomActive = true
            wakeRenderLoop()
        } catch {
            activeActivity = ""
            if isStandaloneMode || Self.isHostUnreachableError(error) {
                enterStandaloneIosMode(preserveCurrent: !nodes.isEmpty)
            } else {
                appendErrorNode(error.localizedDescription)
            }
        }
    }

    func ensureIdleSessionPrewarmed() {
        guard !isStandaloneMode,
              activeSessionId == nil,
              idleSessionPrewarmTask == nil,
              hosts.contains(where: { $0.reachability == "connected" })
        else { return }
        let env = ProcessInfo.processInfo.environment
        if env["PSIONIC_PREVIEW_LOCAL_ERROR"] == "1"
            || env["PSIONIC_PREVIEW_MD_BASH"] == "1"
            || env["PSIONIC_PREVIEW_THINKING_TRACE"] == "1"
            || env["PSIONIC_ZERATUL_DEMO_WORKBENCH"] == "1"
        {
            return
        }
        let task = Task { @MainActor [weak self] in
            guard let self else { return }
            defer { self.idleSessionPrewarmTask = nil }
            await self.startNewSessionAndOptionallySend(nil)
        }
        idleSessionPrewarmTask = task
    }

    static func makeApprovalNumericId(_ raw: String, fallbackSeq: inout UInt64) -> UInt64 {
        var h: UInt64 = 1469598103934665603
        for b in raw.utf8 {
            h ^= UInt64(b)
            h &*= 1099511628211
        }
        if h == 0 {
            h = fallbackSeq
            fallbackSeq &+= 1
        }
        return h
    }

    static func fallbackSecretScrub(_ raw: String) -> String {
        var out = raw
        let patterns = [
            "AKIA[0-9A-Z]{16}",
            "sk-[A-Za-z0-9_-]{20,}",
            "gh[pousr]_[A-Za-z0-9]{24,}",
            "nsec1[0-9a-z]{20,}",
            "Bearer\\s+eyJ[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+"
        ]
        for pat in patterns {
            if let rx = try? NSRegularExpression(pattern: pat) {
                let range = NSRange(out.startIndex..<out.endIndex, in: out)
                out = rx.stringByReplacingMatches(in: out, range: range, withTemplate: "[REDACTED]")
            }
        }
        return out
    }

    func scrubPromptViaZealot(_ raw: String) async -> String {
        if pmc_zealot_is_loaded(),
           let res = try? await zealotGymHost.probe(params: [
               "text": raw,
               "preset": "redact_secrets"
           ]),
           let redact = res["redact"] as? [String: Any],
           let scrubbed = redact["scrubbedText"] as? String,
           !scrubbed.isEmpty
        {
            return scrubbed
        }
        return Self.fallbackSecretScrub(raw)
    }

    static func heuristicApprovalRiskBps(toolName: String, summary: String, command: String) -> UInt32 {
        let lower = "\(toolName) \(summary) \(command)".lowercased()
        if lower.contains("rm -rf") || lower.contains("reset --hard") || lower.contains("clean -fd")
            || lower.contains("drop table") || lower.contains("sudo ") || lower.contains("| sh")
        {
            return 8800
        }
        if lower.contains("bash") || lower.contains("shell") || lower.contains("exec") || lower.contains("delete") {
            return 3200
        }
        if lower.contains("write") || lower.contains("edit") || lower.contains("patch") {
            return 1800
        }
        return 700
    }

    static func extractGateRiskBps(from probe: [String: Any], fallback: UInt32) -> UInt32 {
        var bps = fallback
        if let gate = probe["gate"] as? [String: Any],
           let pDest = gate["pDestructive"] as? Double,
           pDest.isFinite
        {
            let neural = UInt32(max(0, min(10_000, Int((pDest * 10_000.0).rounded()))))
            bps = max(bps, neural)
        }
        if let dom = probe["dominance"] as? [String: Any],
           let verdict = dom["effectiveVerdict"] as? String
        {
            if verdict == "block" {
                bps = max(bps, 8500)
            } else if verdict == "prompt" {
                bps = max(bps, 4500)
            }
        }
        return min(bps, 10_000)
    }

    func scoreApprovalViaZealotAsync(
        approvalId: String,
        toolName: String,
        summary: String,
        command: String,
        fallbackBps: UInt32
    ) {
        guard pmc_zealot_is_loaded() else { return }
        let probeInput = "\(toolName): \(summary)\(command.isEmpty ? "" : "\n\(command)")"
        Task { @MainActor [weak self] in
            guard let self else { return }
            guard let res = try? await self.zealotGymHost.probe(params: [
                "text": probeInput,
                "preset": "gate"
            ]) else { return }
            let scored = Self.extractGateRiskBps(from: res, fallback: fallbackBps)
            if let idx = self.approvals.firstIndex(where: { $0.approvalId == approvalId }) {
                self.approvals[idx].broker.risk_bps = scored
                self.wakeRenderLoop()
            }
        }
    }

    func makePendingApproval(
        approvalId: String,
        toolName: String,
        summary: String,
        command: String = "",
        riskBps: UInt32? = nil
    ) -> PendingApproval {
        let initialRisk = riskBps ?? Self.heuristicApprovalRiskBps(toolName: toolName, summary: summary, command: command)
        let numId = Self.makeApprovalNumericId(approvalId, fallbackSeq: &nextApprovalSeq)
        let broker = cui3d_bridge_zeratul_approval_init(numId, initialRisk)
        if riskBps == nil {
            scoreApprovalViaZealotAsync(
                approvalId: approvalId,
                toolName: toolName,
                summary: summary,
                command: command,
                fallbackBps: initialRisk
            )
        }
        return PendingApproval(
            approvalId: approvalId,
            numericId: numId,
            toolName: toolName,
            summary: summary,
            command: command,
            broker: broker
        )
    }

    func resetFenwickIndex() {
        cui3d_bridge_zeratul_fenwick_clear(
            &fenwickTree,
            fenwickTree.count,
            &fenwickHeights,
            fenwickHeights.count
        )
        fenwickSyncedCount = 0
    }

    static func mapToolKindCode(_ name: String) -> UInt32 {
        let lower = name.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        switch lower {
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

    func ingestExploratoryToolStep(
        id: String,
        name: String,
        summary: String,
        output: String = "",
        status: String = "ok",
        rawCommand: String? = nil,
        firstSeenAt: CFTimeInterval? = nil
    ) {
        let seen = firstSeenAt ?? CACurrentMediaTime()
        let nextToolCode = Self.mapToolKindCode(name)
        let formattedSum = Self.formatToolSummary(name: name, summary: rawCommand ?? summary)
        let stepLine = formattedSum.isEmpty ? name : "\(name) · \(formattedSum)"
        if let existingIdx = nodes.firstIndex(where: { $0.id == id }) {
            nodes[existingIdx].toolName = name
            if !formattedSum.isEmpty {
                nodes[existingIdx].toolSummary = formattedSum
            }
            if let fullCmd = rawCommand, !fullCmd.isEmpty {
                nodes[existingIdx].text = fullCmd
            }
            nodes[existingIdx].toolStatus = status
            if !output.isEmpty {
                nodes[existingIdx].toolOutput = String(output.prefix(1200))
            }
            nodes[existingIdx].layoutWidth = 0
            nodes[existingIdx].layoutTextLen = -1
            wakeRenderLoop()
            return
        }
        if let lastIdx = nodes.indices.last,
           nodes[lastIdx].kind == .tool,
           cui3d_bridge_zeratul_is_exploratory_tool(Self.mapToolKindCode(nodes[lastIdx].toolName)),
           cui3d_bridge_zeratul_should_coalesce_burst(CUI3D_ZTURN_TOOL_BURST, nextToolCode)
        {
            nodes[lastIdx].burstCount += 1
            nodes[lastIdx].burstSteps.append(stepLine)
            nodes[lastIdx].toolName = name
            nodes[lastIdx].toolSummary = formattedSum
            nodes[lastIdx].toolStatus = status
            if !output.isEmpty {
                let merged = nodes[lastIdx].toolOutput.isEmpty
                    ? output
                    : (nodes[lastIdx].toolOutput + "\n" + output)
                nodes[lastIdx].toolOutput = String(merged.suffix(1200))
            }
            nodes[lastIdx].text = "Explored \(nodes[lastIdx].burstCount) steps"
            nodes[lastIdx].layoutWidth = 0
            nodes[lastIdx].layoutTextLen = -1
            wakeRenderLoop()
            return
        }
        nodes.append(TranscriptNode(
            id: id,
            kind: .tool,
            text: rawCommand ?? (formattedSum.isEmpty ? name : formattedSum),
            toolName: name,
            toolSummary: formattedSum,
            toolOutput: String(output.prefix(1200)),
            toolStatus: status,
            burstCount: 1,
            burstSteps: [stepLine],
            firstSeenAt: seen
        ))
        wakeRenderLoop()
    }

    func ingestDiffCard(
        id: String,
        filePath: String,
        added: Int,
        removed: Int,
        patch: String,
        firstSeenAt: CFTimeInterval? = nil
    ) {
        let seen = firstSeenAt ?? CACurrentMediaTime()
        let cleanPath = filePath.isEmpty ? "patch.diff" : filePath
        if let idx = nodes.firstIndex(where: { $0.id == id }) {
            nodes[idx].kind = .diff
            nodes[idx].toolStatus = "ok"
            nodes[idx].diffFilePath = cleanPath
            nodes[idx].diffAdded = max(0, added)
            nodes[idx].diffRemoved = max(0, removed)
            nodes[idx].text = String(patch.prefix(1600))
            nodes[idx].layoutTextLen = -1
        } else {
            nodes.append(TranscriptNode(
                id: id,
                kind: .diff,
                text: String(patch.prefix(1600)),
                diffFilePath: cleanPath,
                diffAdded: max(0, added),
                diffRemoved: max(0, removed),
                expanded: false,
                firstSeenAt: seen
            ))
        }
        wakeRenderLoop()
    }

    func openSession(hostId: String, sessionId: String) async {
        idleSessionPrewarmTask?.cancel()
        idleSessionPrewarmTask = nil
        if let old = activeStreamId {
            serverLink.closeSseStream(streamId: old)
            activeStreamId = nil
        }
        activeHostId = hostId
        activeSessionId = sessionId
        clearComposerSuggestion()
        lastSuggestedNodeId = ""
        activeActivity = "Loading..."
        nodes = []
        approvals = []
        resetFenwickIndex()
        lastSeq = 0
        wakeRenderLoop()

        do {
            var serverMetaStatus: String?
            async let metaReq = serverLink.performAuthenticatedRequest(
                hostId: hostId, method: "GET", path: "/api/session/\(sessionId)", query: nil, body: nil, timeoutMs: 6000
            )
            async let logReq = serverLink.performAuthenticatedRequest(
                hostId: hostId,
                method: "GET",
                path: "/api/session/\(sessionId)/log",
                query: ["after": "0", "follow": "false"],
                body: nil,
                timeoutMs: 8000
            )
            let (metaResp, logResp) = try await (metaReq, logReq)
            if metaResp.status >= 200 && metaResp.status < 300,
               let data = metaResp.body.data(using: .utf8),
               let meta = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
            {
                activeSessionTitle = (meta["title"] as? String) ?? "Zeratul"
                let st = (meta["status"] as? String) ?? "idle"
                serverMetaStatus = st
                sessionStatus = st
                let metaIsCloud = Self.isCloudModelMetadata(meta)
                let wantCloud = metaIsCloud || computeTarget == "cloud" || computeTarget == "tee"
                activeSessionUsingCloud = wantCloud
                let metaModel = ((meta["model"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                if computeTarget == "tee" {
                    activeCloudModelId = Self.cloudPq4aModelId
                } else if computeTarget == "cloud" {
                    activeCloudModelId = Self.cloudFastPq4aModelId
                } else if metaModel == Self.cloudPq4aModelId || metaModel == Self.cloudFastPq4aModelId {
                    activeCloudModelId = Self.cloudFastPq4aModelId
                }
                turnStartedAt = (sessionStatus == "running") ? CACurrentMediaTime() : nil
                if sessionStatus != "running" {
                    let metaStrategy = ((meta["executionStrategy"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                    let metaEffort = ((meta["reasoningEffort"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                    let targetModel = wantCloud ? activeCloudModelId : Self.zeratulModelId
                    let needsRepair = (metaModel != targetModel)
                        || (metaStrategy != "zeratul-crafted")
                        || (metaEffort == "xhigh" || metaEffort == "high" || metaEffort.isEmpty)
                    if needsRepair {
                        var repairCfg: [String: Any] = [
                            "model": targetModel,
                            "provider": wantCloud ? "openagents" : "psionic-local",
                            "executionStrategy": "zeratul-crafted"
                        ]
                        if metaEffort == "xhigh" || metaEffort.isEmpty {
                            repairCfg["reasoningEffort"] = "auto"
                        }
                        if let rd = try? JSONSerialization.data(withJSONObject: repairCfg),
                           let rs = String(data: rd, encoding: .utf8)
                        {
                            let link = serverLink
                            Task {
                                _ = try? await link.performAuthenticatedRequest(
                                    hostId: hostId,
                                    method: "POST",
                                    path: "/api/session/\(sessionId)/config",
                                    query: nil,
                                    body: rs,
                                    timeoutMs: 6000
                                )
                            }
                        }
                    }
                }
                if let rawApprs = meta["pendingApprovals"] as? [[String: Any]] {
                    approvals = rawApprs.compactMap { a in
                        guard let aid = a["approvalID"] as? String, !aid.isEmpty else { return nil }
                        return self.makePendingApproval(
                            approvalId: aid,
                            toolName: (a["toolName"] as? String) ?? "tool",
                            summary: (a["summary"] as? String) ?? "Permission requested",
                            command: (a["rawArgs"] as? String) ?? ""
                        )
                    }
                }
            }

            if logResp.status >= 200 && logResp.status < 300 {
                let entries = Self.parseSseJsonEntries(from: logResp.body)
                applyLogEntries(entries, isInitialHydration: true)
            }
            if let st = serverMetaStatus, st == "idle" || st == "error" || st == "stopped" {
                settleStreaming()
                sessionStatus = st
                turnStartedAt = nil
            }

            let sid = "zg_\(UUID().uuidString.prefix(12))"
            activeStreamId = sid
            try await serverLink.openSseStream(
                streamId: sid,
                hostId: hostId,
                path: "/api/session/\(sessionId)/log",
                query: ["after": "\(lastSeq)", "follow": "true"]
            )
            activeActivity = ""
            isFollowingTail = true
            scrollToBottomActive = true
        } catch {
            activeActivity = ""
            if isStandaloneMode || Self.isHostUnreachableError(error) {
                enterStandaloneIosMode(preserveCurrent: !nodes.isEmpty)
            } else {
                appendErrorNode(error.localizedDescription)
            }
        }
    }

    static func extractServerErrorMessage(from body: String) -> String? {
        guard let data = body.data(using: .utf8),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        else { return nil }
        for key in ["message", "error", "detail"] {
            if let s = (obj[key] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !s.isEmpty {
                return s.count > 260 ? String(s.prefix(257)) + "..." : s
            }
        }
        return nil
    }

    func truncatedText(_ text: String, style: Cui3dGlyphAtlas.Style, maxWidth: Float) -> String {
        guard maxWidth > 12, let atlas else { return maxWidth > 12 ? text : "" }
        if atlas.measureWidth(text, style: style) <= maxWidth { return text }
        let ellipsis = "..."
        let ellW = atlas.measureWidth(ellipsis, style: style)
        var out = ""
        var width: Float = 0
        for ch in text {
            let s = String(ch)
            let cw = atlas.measureWidth(s, style: style)
            if width + cw + ellW > maxWidth { break }
            out.append(ch)
            width += cw
        }
        return out.isEmpty ? ellipsis : out + ellipsis
    }

    static func shouldFallbackLocalToCloudPq4a(status: Int, detail: String?) -> Bool {
        if status == 401 || status == 403 || status == 409 { return false }
        let lower = (detail ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if lower.contains("unauthorized")
            || lower.contains("invalid bearer")
            || lower.contains("not paired")
            || lower.contains("already exists")
            || lower.contains("servershuttingdown")
        {
            return false
        }
        if status == 400 || status == 408 || status == 429 || status >= 500 || status == 0 {
            if lower.isEmpty {
                return status >= 500 || status == 408 || status == 0
            }
            let markers = [
                "local metal gpu busy",
                "heavy metal lock",
                "psionic-metal-heavy.lock",
                "no local psionic model",
                "gpu queue wedged",
                "failed to launch",
                "insufficient gpu vram",
                "cuda_error_out_of_memory",
                "out of memory",
                "econnrefused",
                "connection refused",
                "127.0.0.1:8093",
                "localhost:8093",
                "fetch failed",
                "timed out",
                "timeout",
                "local psionic server",
                "psionic-qwen4-serve"
            ]
            if markers.contains(where: { lower.contains($0) }) {
                return true
            }
            if status == 502 || status == 503 || status == 504 {
                return true
            }
        }
        return false
    }

    static func buildSessionCreatePayload(
        sessionId: String,
        title: String,
        useCloud: Bool,
        cloudModel: String = PureGpuZeratulViewController.cloudFastPq4aModelId
    ) -> [String: Any] {
        if useCloud {
            return [
                "sessionID": sessionId,
                "title": title,
                "permissionMode": "bypassPermissions",
                "reasoningEffort": "auto",
                "model": cloudModel,
                "provider": "openagents",
                "executionStrategy": "zeratul-crafted"
            ]
        }
        return [
            "sessionID": sessionId,
            "title": title,
            "permissionMode": "bypassPermissions",
            "reasoningEffort": "auto",
            "model": Self.zeratulModelId,
            "executionStrategy": "zeratul-crafted"
        ]
    }

    static func isCloudModelMetadata(_ meta: [String: Any]) -> Bool {
        let model = ((meta["model"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let provider = ((meta["provider"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if model.hasPrefix("openagents/") || model.hasPrefix("confidential/") || model == "pq4a-confidential" {
            return true
        }
        return provider == "openagents"
    }

    func setComputeTarget(_ next: String) {
        guard ["auto", "local", "cloud", "tee"].contains(next) else { return }
        computeTarget = next
        UserDefaults.standard.set(next, forKey: Self.computeTargetDefaultsKey)
        if next == "cloud" {
            activeSessionUsingCloud = true
            activeCloudModelId = Self.cloudFastPq4aModelId
        } else if next == "tee" {
            activeSessionUsingCloud = true
            activeCloudModelId = Self.cloudPq4aModelId
        } else if next == "local" {
            activeSessionUsingCloud = false
            if isStandaloneMode && !OnDeviceQwen3Host.shared.isModelInstalled {
                menuOpen = false
                setLocalModelsSheetOpen(true)
            }
        }
        if !isStandaloneMode, let hid = activeHostId, let sid = activeSessionId {
            let wantCloud = (next == "cloud" || next == "tee")
            let targetCloudModel = (next == "tee") ? Self.cloudPq4aModelId : Self.cloudFastPq4aModelId
            Task { @MainActor in
                if wantCloud {
                    _ = await self.switchActiveSessionToCloudPq4a(
                        hostId: hid,
                        sessionId: sid,
                        preferredModel: targetCloudModel,
                        allowSecondaryTierFallback: next != "tee"
                    )
                } else if next == "local" {
                    let cfg: [String: Any] = [
                        "model": Self.zeratulModelId,
                        "provider": "psionic-local",
                        "executionStrategy": "zeratul-crafted",
                        "reasoningEffort": "auto"
                    ]
                    if let d = try? JSONSerialization.data(withJSONObject: cfg),
                       let s = String(data: d, encoding: .utf8)
                    {
                        _ = try? await self.serverLink.performAuthenticatedRequest(
                            hostId: hid,
                            method: "POST",
                            path: "/api/session/\(sid)/config",
                            query: nil,
                            body: s,
                            timeoutMs: 12000
                        )
                    }
                    self.activeSessionUsingCloud = false
                }
            }
        }
    }

    func switchActiveSessionToCloudPq4a(
        hostId: String,
        sessionId: String,
        preferredModel: String? = nil,
        allowSecondaryTierFallback: Bool = true
    ) async -> Bool {
        let primaryModel = preferredModel ?? preferredCloudModelForTarget
        let candidates: [String] = (allowSecondaryTierFallback && primaryModel != Self.cloudPq4aModelId)
            ? [primaryModel, Self.cloudPq4aModelId]
            : [primaryModel]

        for candidate in candidates {
            let cfg: [String: Any] = [
                "model": candidate,
                "provider": "openagents",
                "executionStrategy": "zeratul-crafted",
                "reasoningEffort": "auto"
            ]
            if let d = try? JSONSerialization.data(withJSONObject: cfg),
               let s = String(data: d, encoding: .utf8),
               let res = try? await serverLink.performAuthenticatedRequest(
                   hostId: hostId,
                   method: "POST",
                   path: "/api/session/\(sessionId)/config",
                   query: nil,
                   body: s,
                   timeoutMs: 12000
               ),
               res.status >= 200 && res.status < 300
            {
                activeSessionUsingCloud = true
                activeCloudModelId = candidate
                return true
            }
        }

        for candidate in candidates {
            let clientId = "ses_\(Int64(Date().timeIntervalSince1970 * 1000))_\(Int.random(in: 1000...9999))"
            let createObj = Self.buildSessionCreatePayload(
                sessionId: clientId,
                title: activeSessionTitle.isEmpty ? "Zeratul thread" : activeSessionTitle,
                useCloud: true,
                cloudModel: candidate
            )
            if let cd = try? JSONSerialization.data(withJSONObject: createObj),
               let cs = String(data: cd, encoding: .utf8),
               let cres = try? await serverLink.performAuthenticatedRequest(
                   hostId: hostId,
                   method: "POST",
                   path: "/api/session",
                   query: nil,
                   body: cs,
                   timeoutMs: 18000
               ),
               cres.status >= 200 && cres.status < 300
            {
                var newId = clientId
                if let d = cres.body.data(using: .utf8),
                   let obj = try? JSONSerialization.jsonObject(with: d) as? [String: Any],
                   let serverId = obj["id"] as? String ?? obj["sessionID"] as? String
                {
                    newId = serverId
                }
                activeCloudModelId = candidate
                await connectFreshSessionStream(
                    hostId: hostId,
                    sessionId: newId,
                    title: activeSessionTitle.isEmpty ? "Zeratul thread" : activeSessionTitle,
                    usingCloud: true,
                    preserveOptimisticNodes: true
                )
                return true
            }
        }
        return false
    }

    func startNewSessionAndOptionallySend(_ prompt: String?) async {
        if isStandaloneMode {
            if let p = prompt, !p.isEmpty {
                await dispatchSinglePromptSerial(p)
            }
            return
        }
        reloadHostsFromVault()
        guard let hostId = activeHostId ?? hosts.first?.hostId else {
            enterStandaloneIosMode(preserveCurrent: prompt != nil && !nodes.isEmpty)
            if let p = prompt, !p.isEmpty {
                await dispatchSinglePromptSerial(p)
            }
            return
        }
        if hosts.first(where: { $0.hostId == hostId })?.reachability != "connected" {
            activeActivity = "Connecting..."
            _ = await serverLink.raceHosts(targetHostId: hostId)
            reloadHostsFromVault()
            if hosts.first(where: { $0.hostId == hostId })?.reachability != "connected" {
                enterStandaloneIosMode(preserveCurrent: prompt != nil && !nodes.isEmpty)
                if let p = prompt, !p.isEmpty {
                    await dispatchSinglePromptSerial(p)
                }
                return
            }
        }
        if prompt == nil {
            if let old = activeStreamId {
                serverLink.closeSseStream(streamId: old)
                activeStreamId = nil
            }
            activeSessionId = nil
            activeSessionTitle = "Zeratul"
            activeSessionUsingCloud = (computeTarget == "cloud" || computeTarget == "tee")
            activeCloudModelId = preferredCloudModelForTarget
            nodes = []
            approvals = []
            resetFenwickIndex()
            lastSeq = 0
            scrollY = 0
            scrollVel = 0
            sessionStatus = "idle"
            turnStartedAt = nil
            wakeRenderLoop()
        }
        let clientId = "ses_\(Int64(Date().timeIntervalSince1970 * 1000))_\(Int.random(in: 1000...9999))"
        let titleStr = prompt.map { String($0.prefix(40)) } ?? "Zeratul thread"
        let preferCloudInitially = (computeTarget == "cloud" || computeTarget == "tee")
        let initialCloudModel = preferredCloudModelForTarget
        let initialBodyObj = Self.buildSessionCreatePayload(
            sessionId: clientId,
            title: titleStr,
            useCloud: preferCloudInitially,
            cloudModel: initialCloudModel
        )
        guard let bodyData = try? JSONSerialization.data(withJSONObject: initialBodyObj),
              let bodyStr = String(data: bodyData, encoding: .utf8)
        else { return }

        activeActivity = preferCloudInitially ? "Connecting Cloud PQ4A..." : "Starting..."
        var usedCloudFallback = preferCloudInitially
        var finalRes: (status: Int, body: String)?
        do {
            let res = try await serverLink.performAuthenticatedRequest(
                hostId: hostId, method: "POST", path: "/api/session", query: nil, body: bodyStr, timeoutMs: 25000
            )
            if res.status >= 200 && res.status < 300 {
                if preferCloudInitially { activeCloudModelId = initialCloudModel }
                finalRes = (res.status, res.body)
            } else {
                let detail = Self.extractServerErrorMessage(from: res.body)
                if !preferCloudInitially && computeTarget == "auto" && Self.shouldFallbackLocalToCloudPq4a(status: res.status, detail: detail) {
                    activeActivity = "Local busy · Switching to Cloud PQ4A..."
                    for candidate in [Self.cloudFastPq4aModelId, Self.cloudPq4aModelId] {
                        let cloudId = "ses_\(Int64(Date().timeIntervalSince1970 * 1000))_\(Int.random(in: 1000...9999))"
                        let fbObj = Self.buildSessionCreatePayload(sessionId: cloudId, title: titleStr, useCloud: true, cloudModel: candidate)
                        if let fbData = try? JSONSerialization.data(withJSONObject: fbObj),
                           let fbStr = String(data: fbData, encoding: .utf8),
                           let fbRes = try? await serverLink.performAuthenticatedRequest(
                               hostId: hostId, method: "POST", path: "/api/session", query: nil, body: fbStr, timeoutMs: 20000
                           ),
                           fbRes.status >= 200 && fbRes.status < 300
                        {
                            usedCloudFallback = true
                            activeCloudModelId = candidate
                            finalRes = (fbRes.status, fbRes.body)
                            break
                        }
                    }
                    if finalRes == nil { finalRes = (res.status, res.body) }
                } else if preferCloudInitially && computeTarget == "cloud" {
                    let teeId = "ses_\(Int64(Date().timeIntervalSince1970 * 1000))_\(Int.random(in: 1000...9999))"
                    let teeObj = Self.buildSessionCreatePayload(sessionId: teeId, title: titleStr, useCloud: true, cloudModel: Self.cloudPq4aModelId)
                    if let td = try? JSONSerialization.data(withJSONObject: teeObj),
                       let ts = String(data: td, encoding: .utf8),
                       let tRes = try? await serverLink.performAuthenticatedRequest(
                           hostId: hostId, method: "POST", path: "/api/session", query: nil, body: ts, timeoutMs: 20000
                       ),
                       tRes.status >= 200 && tRes.status < 300
                    {
                        activeCloudModelId = Self.cloudPq4aModelId
                        finalRes = (tRes.status, tRes.body)
                    } else {
                        finalRes = (res.status, res.body)
                    }
                } else {
                    finalRes = (res.status, res.body)
                }
            }
        } catch {
            if !preferCloudInitially && computeTarget == "auto" && Self.shouldFallbackLocalToCloudPq4a(status: 0, detail: error.localizedDescription) {
                activeActivity = "Local unreachable · Switching to Cloud PQ4A..."
                for candidate in [Self.cloudFastPq4aModelId, Self.cloudPq4aModelId] {
                    let cloudId = "ses_\(Int64(Date().timeIntervalSince1970 * 1000))_\(Int.random(in: 1000...9999))"
                    let fbObj = Self.buildSessionCreatePayload(sessionId: cloudId, title: titleStr, useCloud: true, cloudModel: candidate)
                    if let fbData = try? JSONSerialization.data(withJSONObject: fbObj),
                       let fbStr = String(data: fbData, encoding: .utf8),
                       let fbRes = try? await serverLink.performAuthenticatedRequest(
                           hostId: hostId, method: "POST", path: "/api/session", query: nil, body: fbStr, timeoutMs: 20000
                       ),
                       fbRes.status >= 200 && fbRes.status < 300
                    {
                        usedCloudFallback = true
                        activeCloudModelId = candidate
                        finalRes = (fbRes.status, fbRes.body)
                        break
                    }
                }
            }
            if finalRes == nil {
                if isStandaloneMode || Self.isHostUnreachableError(error) {
                    enterStandaloneIosMode(preserveCurrent: prompt != nil && !nodes.isEmpty)
                    if let p = prompt, !p.isEmpty {
                        await dispatchSinglePromptSerial(p)
                    }
                    return
                }
                sessionStatus = "idle"
                turnStartedAt = nil
                activeActivity = ""
                appendErrorNode(error.localizedDescription)
                return
            }
        }

        guard let settled = finalRes else { return }
        guard settled.status >= 200 && settled.status < 300 else {
            sessionStatus = "idle"
            turnStartedAt = nil
            activeActivity = ""
            if let detail = Self.extractServerErrorMessage(from: settled.body) {
                appendErrorNode("Could not start thread (HTTP \(settled.status)): \(detail)")
            } else {
                appendErrorNode("Could not start thread (HTTP \(settled.status))")
            }
            return
        }
        var newId = clientId
        var serverReportedCloud = usedCloudFallback
        var resolvedTitle = titleStr
        if let d = settled.body.data(using: .utf8),
           let obj = try? JSONSerialization.jsonObject(with: d) as? [String: Any]
        {
            if let serverId = obj["id"] as? String ?? obj["sessionID"] as? String {
                newId = serverId
            }
            if let serverTitle = (obj["title"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
               !serverTitle.isEmpty
            {
                resolvedTitle = serverTitle
            }
            if Self.isCloudModelMetadata(obj) {
                serverReportedCloud = true
            }
        }
        await connectFreshSessionStream(
            hostId: hostId,
            sessionId: newId,
            title: resolvedTitle,
            usingCloud: serverReportedCloud
        )
        if let p = prompt, !p.isEmpty {
            await dispatchSinglePromptSerial(p)
        }
        Task { @MainActor in
            await self.refreshHostsAndSessions(preserveCurrent: true)
        }
    }

    func sendPromptToActiveSession(_ text: String) async {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        pendingPromptQueue.append(trimmed)
        guard !isDrainingPrompts else { return }
        isDrainingPrompts = true
        defer { isDrainingPrompts = false }

        while !pendingPromptQueue.isEmpty {
            let nextPrompt = pendingPromptQueue.removeFirst()
            if await handleJarvisUtteranceIfApplicable(nextPrompt) {
                continue
            }
            await dispatchSinglePromptSerial(nextPrompt)
        }
    }

    func dispatchSinglePromptSerial(_ trimmed: String) async {
        clearComposerSuggestion()
        lastUserPrompt = trimmed
        didAutoFallbackCurrentTurn = false

        // Standalone iOS Zeratul execution (zero Macs paired, paired Mac offline, or user in On-Device mode)
        let activeMacConnected = activeHostId.flatMap { hid in
            hosts.first(where: { $0.hostId == hid })?.reachability == "connected"
        } ?? false
        if isStandaloneMode || activeHostId == nil || !activeMacConnected {
            isStandaloneMode = true
            nodes.removeAll { $0.kind == .error && Self.isHostUnreachableMessage($0.text) }
            let sid: String
            if let existing = activeSessionId, existing.hasPrefix("ios_") {
                sid = existing
            } else {
                let title = String(trimmed.prefix(36))
                let created = localDaemonHost.threadStore.createThread(
                    title: title,
                    targetMode: computeTarget == "cloud" ? "cloud" : "on-device",
                    model: localDaemonHost.activeS2BackendLabel,
                    workspacePath: localDaemonHost.toolRuntime.workspaceRoot.path
                )
                sid = created.id
                activeSessionId = sid
                activeSessionTitle = created.title
            }
            sessionStatus = "running"
            turnStartedAt = CACurrentMediaTime()
            activeActivity = "\(localDaemonHost.activeS2BackendLabel) · Starting..."
            isFollowingTail = true
            scrollToBottomActive = true
            wakeRenderLoop()

            localDaemonHost.runTurn(
                threadId: sid,
                prompt: trimmed,
                computeTarget: computeTarget,
                pairedHostCount: hosts.count,
                zealotLoaded: pmc_zealot_is_loaded(),
                scrubPrompt: { [weak self] raw in
                    guard let self else { return raw }
                    return await self.scrubPromptViaZealot(raw)
                },
                emit: { [weak self] entry in
                    guard let self, self.activeSessionId == sid else { return }
                    self.applyLogEntries([entry], isInitialHydration: false)
                }
            )
            let localThreads = localDaemonHost.threadStore.listThreads(limit: 12)
            recentSessions = localThreads.map { t in
                SessionSummary(sessionId: t.id, title: t.title, status: t.status, updatedMs: t.updatedAtMs)
            }
            return
        }

        if activeSessionId == nil, let inFlight = idleSessionPrewarmTask {
            await inFlight.value
        }
        if activeSessionId == nil {
            await startNewSessionAndOptionallySend(trimmed)
            return
        }
        guard let hostId = activeHostId, let sessionId = activeSessionId else { return }

        nodes.append(TranscriptNode(
            id: "opt_user_\(Int64(Date().timeIntervalSince1970 * 1000))",
            kind: .user,
            text: trimmed
        ))
        sessionStatus = "running"
        turnStartedAt = CACurrentMediaTime()
        activeActivity = activeSessionUsingCloud ? "Thinking · Cloud PQ4A..." : "Thinking..."
        isFollowingTail = true
        scrollToBottomActive = true
        wakeRenderLoop()

        let safePrompt = await scrubPromptViaZealot(trimmed)
        let wireModel = activeSessionUsingCloud ? activeCloudModelId : Self.zeratulModelId
        let makeBody = { (targetModel: String) -> String? in
            let msgId = "msg_\(UUID().uuidString.prefix(12))"
            let payload: [String: Any] = [
                "prompt": safePrompt,
                "model": targetModel,
                "permissionMode": "bypassPermissions",
                "clientMessageId": msgId,
                "metadata": [
                    "clientMessageId": msgId,
                    "source": "psionic-mobile",
                    "model": targetModel
                ]
            ]
            guard let d = try? JSONSerialization.data(withJSONObject: payload) else { return nil }
            return String(data: d, encoding: .utf8)
        }
        guard let bodyStr = makeBody(wireModel) else { return }

        do {
            let res = try await serverLink.performAuthenticatedRequest(
                hostId: hostId,
                method: "POST",
                path: "/api/session/\(sessionId)/prompt",
                query: nil,
                body: bodyStr,
                timeoutMs: 20000
            )
            if res.status < 200 || res.status >= 300 {
                let detail = Self.extractServerErrorMessage(from: res.body)
                if !activeSessionUsingCloud && computeTarget == "auto" && Self.shouldFallbackLocalToCloudPq4a(status: res.status, detail: detail) {
                    didAutoFallbackCurrentTurn = true
                    activeActivity = "Switching to Cloud PQ4A..."
                    if await switchActiveSessionToCloudPq4a(hostId: hostId, sessionId: sessionId),
                       let activeSid = activeSessionId,
                       let retryBody = makeBody(activeCloudModelId),
                       let retryRes = try? await serverLink.performAuthenticatedRequest(
                           hostId: hostId,
                           method: "POST",
                           path: "/api/session/\(activeSid)/prompt",
                           query: nil,
                           body: retryBody,
                           timeoutMs: 20000
                       ),
                       retryRes.status >= 200 && retryRes.status < 300
                    {
                        activeActivity = "Thinking · Cloud PQ4A..."
                        return
                    }
                }
                sessionStatus = "error"
                turnStartedAt = nil
                activeActivity = ""
                if let detail {
                    appendErrorNode("Send failed (HTTP \(res.status)): \(detail)")
                } else {
                    appendErrorNode("Send failed (HTTP \(res.status))")
                }
            }
        } catch {
            if !activeSessionUsingCloud && computeTarget == "auto" && Self.shouldFallbackLocalToCloudPq4a(status: 0, detail: error.localizedDescription) {
                didAutoFallbackCurrentTurn = true
                activeActivity = "Switching to Cloud PQ4A..."
                if await switchActiveSessionToCloudPq4a(hostId: hostId, sessionId: sessionId),
                   let activeSid = activeSessionId,
                   let retryBody = makeBody(activeCloudModelId),
                   let retryRes = try? await serverLink.performAuthenticatedRequest(
                       hostId: hostId,
                       method: "POST",
                       path: "/api/session/\(activeSid)/prompt",
                       query: nil,
                       body: retryBody,
                       timeoutMs: 20000
                   ),
                   retryRes.status >= 200 && retryRes.status < 300
                {
                    activeActivity = "Thinking · Cloud PQ4A..."
                    return
                }
            }
            if isStandaloneMode || Self.isHostUnreachableError(error) {
                if nodes.last?.kind == .user && nodes.last?.text == trimmed {
                    nodes.removeLast()
                }
                enterStandaloneIosMode(preserveCurrent: !nodes.isEmpty)
                await dispatchSinglePromptSerial(trimmed)
                return
            }
            sessionStatus = "error"
            turnStartedAt = nil
            activeActivity = ""
            appendErrorNode(error.localizedDescription)
        }
    }

    func requestNextPromptSuggestionForActiveSession() {
        guard composerText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              let sid = activeSessionId,
              let lastAssistant = nodes.last(where: { $0.kind == .assistant && !$0.text.isEmpty }),
              lastAssistant.id != lastSuggestedNodeId
        else { return }

        lastSuggestedNodeId = lastAssistant.id
        let lastUser = nodes.last(where: { $0.kind == .user })?.text ?? lastUserPrompt
        let recentTools = nodes.suffix(6).compactMap { $0.kind == .tool && !$0.toolName.isEmpty ? $0.toolName : nil }
        let replyText = lastAssistant.text

        if isStandaloneMode || activeHostId == nil {
            suggestionTask?.cancel()
            suggestionTask = Task { @MainActor [weak self] in
                guard let self else { return }
                guard let suggestion = await self.localDaemonHost.suggestNextPrompt(
                    lastUserPrompt: lastUser,
                    lastAssistantResponse: replyText,
                    toolNames: recentTools
                ) else { return }
                guard !Task.isCancelled,
                      self.activeSessionId == sid,
                      self.sessionStatus != "running",
                      self.composerText.isEmpty,
                      !suggestion.isEmpty
                else { return }
                self.composerSuggestion = suggestion
                self.updateComposerFrame()
                self.wakeRenderLoop()
            }
            return
        }

        guard let hostId = activeHostId else { return }
        let provider = activeSessionUsingCloud ? "openagents" : "psionic-local"
        let model = activeSessionUsingCloud ? activeCloudModelId : Self.zeratulModelId

        let payload: [String: Any] = [
            "lastUserPrompt": lastUser,
            "lastAssistantResponse": replyText,
            "toolNames": recentTools,
            "provider": provider,
            "model": model
        ]
        guard let bodyData = try? JSONSerialization.data(withJSONObject: payload),
              let bodyStr = String(data: bodyData, encoding: .utf8)
        else { return }

        suggestionTask?.cancel()
        suggestionTask = Task { @MainActor [weak self] in
            guard let self else { return }
            do {
                let res = try await self.serverLink.performAuthenticatedRequest(
                    hostId: hostId,
                    method: "POST",
                    path: "/api/suggest/next-prompt",
                    query: nil,
                    body: bodyStr,
                    timeoutMs: 12000
                )
                guard !Task.isCancelled,
                      self.activeSessionId == sid,
                      self.sessionStatus != "running",
                      self.composerText.isEmpty,
                      res.status >= 200 && res.status < 300,
                      let data = res.body.data(using: .utf8),
                      let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                      let suggestion = (obj["suggestion"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
                      !suggestion.isEmpty
                else { return }
                self.composerSuggestion = suggestion
                self.updateComposerFrame()
                self.wakeRenderLoop()
            } catch {
                // Non-fatal: ghost suggestions are best-effort
            }
        }
    }

    func abortActiveTurn() async {
        if isStandaloneMode || activeHostId == nil {
            localDaemonHost.abortCurrentTurn()
            sessionStatus = "idle"
            turnStartedAt = nil
            activeActivity = ""
            wakeRenderLoop()
            return
        }
        guard let hostId = activeHostId, let sessionId = activeSessionId else { return }
        activeActivity = "Stopping..."
        _ = try? await serverLink.performAuthenticatedRequest(
            hostId: hostId, method: "POST", path: "/api/session/\(sessionId)/abort", query: nil, body: "{}", timeoutMs: 8000
        )
        sessionStatus = "idle"
        turnStartedAt = nil
        activeActivity = ""
    }

    @discardableResult
    func trySettleApprovalSync(approvalId: String, decision: String, epoch: UInt64? = nil) -> Bool {
        guard let idx = approvals.firstIndex(where: { $0.approvalId == approvalId }) else {
            return false
        }
        return trySettleApprovalAtIndex(idx, decision: decision, epoch: epoch)
    }

    func trySettleApprovalAtIndex(_ index: Int, decision: String, epoch: UInt64? = nil) -> Bool {
        guard index >= 0 && index < approvals.count else { return false }
        let decCode: UInt32 = (decision == "allow") ? CUI3D_ZAPPROVAL_ALLOWED : CUI3D_ZAPPROVAL_DENIED
        let ep: UInt64
        if let explicitEpoch = epoch {
            ep = explicitEpoch
        } else {
            ep = nextApprovalEpoch
            nextApprovalEpoch &+= 1
        }
        let won = cui3d_bridge_zeratul_approval_settle(
            &approvals[index].broker,
            approvals[index].numericId,
            decCode,
            ep
        )
        if won {
            wakeRenderLoop()
        }
        return won
    }

    func settleApproval(index: Int, decision: String) async {
        guard index < approvals.count else { return }
        guard trySettleApprovalAtIndex(index, decision: decision) else { return }
        let aid = approvals[index].approvalId
        if let hostId = activeHostId, let sessionId = activeSessionId {
            _ = try? await serverLink.settlePushApproval(
                hostId: hostId,
                sessionId: sessionId,
                approvalId: aid,
                decision: decision,
                inlineReplyText: nil
            )
        }
        approvals.removeAll { $0.approvalId == aid }
        if approvals.isEmpty && sessionStatus == "waiting_approval" {
            sessionStatus = "idle"
            activeActivity = ""
        }
        wakeRenderLoop()
    }

    func unpairActiveHost() {
        guard let hostId = activeHostId else {
            menuOpen = false
            enterStandaloneIosMode(preserveCurrent: true)
            return
        }
        if let sid = activeStreamId {
            serverLink.closeSseStream(streamId: sid)
            activeStreamId = nil
        }
        serverLink.removeHost(hostId: hostId)
        reloadHostsFromVault()
        menuOpen = false
        if hosts.isEmpty {
            enterStandaloneIosMode(preserveCurrent: false)
        } else {
            Task { @MainActor in
                await self.refreshHostsAndSessions(preserveCurrent: false)
            }
        }
    }

    func openPairNewMac() {
        menuOpen = false
        let pairVC = PureGpuPairViewController(isModal: true, serverLink: serverLink)
        pairVC.onPairCompleted = { [weak self, weak pairVC] hostDict in
            pairVC?.dismiss(animated: true) {
                guard let self else { return }
                self.reloadHostsFromVault()
                if let newId = hostDict?["hostId"] as? String {
                    self.activeHostId = newId
                }
                self.isStandaloneMode = false
                Task { @MainActor in
                    await self.raceAndSync()
                }
            }
        }
        pairVC.onCancelModal = { [weak pairVC] in
            pairVC?.dismiss(animated: true)
        }
        present(pairVC, animated: true)
    }

    nonisolated func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        MainActor.assumeIsolated {
            self.view.window ?? UIWindow()
        }
    }

    private static func pkceRandomBase64Url(byteCount: Int) -> String {
        var bytes = [UInt8](repeating: 0, count: byteCount)
        _ = SecRandomCopyBytes(kSecRandomDefault, byteCount, &bytes)
        return Data(bytes)
            .base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    func startOrToggleCloudLogin() {
        if let existing = KeychainHostVault.shared.loadCloudVault(), !existing.accessToken.isEmpty {
            KeychainHostVault.shared.clearCloudVault()
            wakeRenderLoop()
            return
        }
        menuOpen = false
        updateComposerFrame()
        activeActivity = "Logging in to OpenAgents..."
        wakeRenderLoop()

        Task { @MainActor [weak self] in
            guard let self else { return }
            defer {
                if self.activeActivity == "Logging in to OpenAgents..." {
                    self.activeActivity = ""
                }
                self.wakeRenderLoop()
            }
            let origin = "https://openagents.com"
            let callbackScheme = "psioniccode"
            guard let cfgUrl = URL(string: "\(origin)/api/auth/workos/config") else { return }
            do {
                let (cfgData, cfgResp) = try await URLSession.shared.data(from: cfgUrl)
                guard (cfgResp as? HTTPURLResponse)?.statusCode == 200,
                      let cfgObj = try? JSONSerialization.jsonObject(with: cfgData) as? [String: Any],
                      (cfgObj["enabled"] as? Bool) == true,
                      let clientId = cfgObj["client_id"] as? String,
                      !clientId.isEmpty
                else {
                    return
                }

                let codeVerifier = Self.pkceRandomBase64Url(byteCount: 32)
                let challengeDigest = SHA256.hash(data: Data(codeVerifier.utf8))
                let codeChallenge = Data(challengeDigest)
                    .base64EncodedString()
                    .replacingOccurrences(of: "+", with: "-")
                    .replacingOccurrences(of: "/", with: "_")
                    .replacingOccurrences(of: "=", with: "")
                let expectedState = "oa_mobile:\(callbackScheme):\(Self.pkceRandomBase64Url(byteCount: 24))"

                var comps = URLComponents(string: "https://api.workos.com/user_management/authorize")!
                comps.queryItems = [
                    URLQueryItem(name: "client_id", value: clientId),
                    URLQueryItem(name: "redirect_uri", value: "\(origin)/api/auth/workos/callback"),
                    URLQueryItem(name: "response_type", value: "code"),
                    URLQueryItem(name: "provider", value: "authkit"),
                    URLQueryItem(name: "state", value: expectedState),
                    URLQueryItem(name: "code_challenge", value: codeChallenge),
                    URLQueryItem(name: "code_challenge_method", value: "S256")
                ]
                guard let authUrl = comps.url else { return }

                let callbackUrl: URL = try await withCheckedThrowingContinuation { cont in
                    let session = ASWebAuthenticationSession(
                        url: authUrl,
                        callbackURLScheme: callbackScheme
                    ) { [weak self] url, err in
                        Task { @MainActor in
                            self?.activeCloudAuthSession = nil
                            if let url {
                                cont.resume(returning: url)
                            } else {
                                cont.resume(throwing: err ?? NSError(domain: "PsionicAuth", code: 1, userInfo: [NSLocalizedDescriptionKey: "Login canceled"]))
                            }
                        }
                    }
                    session.presentationContextProvider = self
                    session.prefersEphemeralWebBrowserSession = false
                    self.activeCloudAuthSession = session
                    session.start()
                }

                guard let cbComps = URLComponents(url: callbackUrl, resolvingAgainstBaseURL: false) else { return }
                let returnedState = cbComps.queryItems?.first(where: { $0.name == "state" })?.value ?? ""
                let code = cbComps.queryItems?.first(where: { $0.name == "code" })?.value?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                guard returnedState == expectedState, !code.isEmpty else { return }

                var exReq = URLRequest(url: URL(string: "\(origin)/api/auth/workos/exchange")!, timeoutInterval: 15)
                exReq.httpMethod = "POST"
                exReq.setValue("application/json", forHTTPHeaderField: "Content-Type")
                exReq.setValue("application/json", forHTTPHeaderField: "Accept")
                exReq.httpBody = try JSONSerialization.data(withJSONObject: [
                    "code": code,
                    "code_verifier": codeVerifier
                ])
                let (exData, exResp) = try await URLSession.shared.data(for: exReq)
                guard (exResp as? HTTPURLResponse)?.statusCode == 200,
                      let exObj = try? JSONSerialization.jsonObject(with: exData) as? [String: Any],
                      let accessToken = exObj["access_token"] as? String,
                      !accessToken.isEmpty
                else {
                    return
                }
                let refreshToken = exObj["refresh_token"] as? String
                let expiresAtMs: Double? = (exObj["expires_in"] as? NSNumber).map {
                    Date().timeIntervalSince1970 * 1000.0 + $0.doubleValue * 1000.0
                }

                var meReq = URLRequest(url: URL(string: "\(origin)/api/auth/me")!, timeoutInterval: 12)
                meReq.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
                meReq.setValue("application/json", forHTTPHeaderField: "Accept")
                let (meData, _) = try await URLSession.shared.data(for: meReq)
                let meObj = (try? JSONSerialization.jsonObject(with: meData) as? [String: Any]) ?? [:]
                let principal = (meObj["principal"] as? [String: Any]) ?? [:]
                let accountId = (meObj["accountId"] as? String)
                    ?? (meObj["account_id"] as? String)
                    ?? (principal["accountId"] as? String)
                    ?? (principal["id"] as? String)
                    ?? "openagents-user"
                let email = (meObj["email"] as? String) ?? (principal["email"] as? String) ?? ""
                let label = (meObj["label"] as? String) ?? (principal["label"] as? String) ?? (email.isEmpty ? accountId : email)
                let credits = (meObj["credits"] as? [String: Any]) ?? [:]
                let balance = (credits["balanceUsdMicros"] as? NSNumber)?.doubleValue
                    ?? (meObj["usd_credits_micros"] as? NSNumber)?.doubleValue

                let vault = StoredCloudVault(
                    accountId: accountId,
                    email: email,
                    label: label,
                    origin: origin,
                    accessToken: accessToken,
                    refreshToken: refreshToken,
                    expiresAtMs: expiresAtMs,
                    mirrorKeyBase64Url: nil,
                    clientSyncSecretBase64Url: nil,
                    keyEpoch: nil,
                    balanceUsdMicros: balance
                )
                KeychainHostVault.shared.saveCloudVault(vault)
                self.wakeRenderLoop()
            } catch {
                // User canceled or transient auth error — remain cleanly in Standalone Local Tools
            }
        }
    }

    func openComponentLab() {
        menuOpen = false
        let lab = PureGpuComponentLibraryViewController()
        lab.modalPresentationStyle = .fullScreen
        lab.modalTransitionStyle = .crossDissolve
        lab.onDismiss = { [weak self, weak lab] in
            lab?.dismiss(animated: true) {
                self?.metalView?.isPaused = false
            }
        }
        present(lab, animated: true)
    }
}
