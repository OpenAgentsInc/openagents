import Foundation

// MARK: - Native Loopback Client for PsionicDaemonServer + Local Zeratul (`psionic/zeratul`)

struct ZeratulServiceRegistration: Sendable {
    let url: String
    let token: String
    let pid: Int
    let version: String
}

struct ZeratulSessionSummary: Sendable, Equatable {
    let id: String
    let title: String
    let status: String
    let model: String
    let provider: String
    let cwd: String
    let permissionMode: String
    let updatedAt: String
    let turns: Int
    let latestSeq: Int
    let lastError: String?
}

struct ZeratulStackEnsureResult: Sendable, Equatable {
    let ok: Bool
    let s1ZealotReady: Bool
    let s15DragoonReady: Bool
    let s2Mode: String
    let s2Model: String
    let s2BaseUrl: String?
    let contested: Bool
    let holderPid: Int
    let holderCmd: String
    let reason: String?
}

struct ZeratulStackStatus: Sendable, Equatable {
    var daemonConnected: Bool = false
    var daemonUrl: String = ""
    var daemonPid: Int = 0
    var daemonVersion: String = ""
    var qwen4WarmOn8093: Bool = false
    var qwen4Contested: Bool = false
    var qwen4BusyDetail: String = ""
    var zealotGateReadyOn8094: Bool = false
    var zealotCartridgeCount: Int = 0
    var dragoonReadyOn8095: Bool = false
    var dragoonCompactLoaded: Bool = false
    var dragoonApplyLoaded: Bool = false
    var lastSystemOneSummary: String = ""
}

private final class ZeratulSseDelegate: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    private let lock = NSLock()
    private var lineBuffer = Data()
    private var currentEvent = "message"
    private var currentId = ""
    private var currentDataLines: [String] = []
    private let onEventBatch: @Sendable ([String]) -> Void
    private let onDisconnect: @Sendable (Error?) -> Void

    init(
        onEventBatch: @escaping @Sendable ([String]) -> Void,
        onDisconnect: @escaping @Sendable (Error?) -> Void
    ) {
        self.onEventBatch = onEventBatch
        self.onDisconnect = onDisconnect
        super.init()
    }

    func urlSession(
        _ session: URLSession,
        dataTask: URLSessionDataTask,
        didReceive response: URLResponse,
        completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
    ) {
        if let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) {
            completionHandler(.allow)
        } else {
            completionHandler(.cancel)
        }
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        var payloads: [String] = []
        lock.lock()
        lineBuffer.append(data)
        while let nlRange = lineBuffer.firstRange(of: Data([0x0A])) {
            var lineData = lineBuffer.subdata(in: 0..<nlRange.lowerBound)
            lineBuffer.removeSubrange(0..<nlRange.upperBound)
            if lineData.last == 0x0D {
                lineData.removeLast()
            }
            let line = String(data: lineData, encoding: .utf8) ?? ""
            if line.isEmpty {
                if !currentDataLines.isEmpty {
                    payloads.append(currentDataLines.joined(separator: "\n"))
                }
                currentEvent = "message"
                currentDataLines.removeAll(keepingCapacity: true)
            } else if line.hasPrefix(":") {
                continue
            } else if line.hasPrefix("event:") {
                currentEvent = String(line.dropFirst(6)).trimmingCharacters(in: .whitespaces)
            } else if line.hasPrefix("id:") {
                currentId = String(line.dropFirst(3)).trimmingCharacters(in: .whitespaces)
            } else if line.hasPrefix("data:") {
                var val = String(line.dropFirst(5))
                if val.hasPrefix(" ") { val.removeFirst() }
                currentDataLines.append(val)
            }
        }
        lock.unlock()

        if !payloads.isEmpty {
            onEventBatch(payloads)
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        var trailing: [String] = []
        lock.lock()
        if !lineBuffer.isEmpty, let rem = String(data: lineBuffer, encoding: .utf8) {
            let line = rem.trimmingCharacters(in: CharacterSet(charactersIn: "\r\n"))
            if line.hasPrefix("data:") {
                var val = String(line.dropFirst(5))
                if val.hasPrefix(" ") { val.removeFirst() }
                currentDataLines.append(val)
            }
            lineBuffer.removeAll()
        }
        if !currentDataLines.isEmpty {
            trailing.append(currentDataLines.joined(separator: "\n"))
            currentDataLines.removeAll()
        }
        lock.unlock()
        if !trailing.isEmpty {
            onEventBatch(trailing)
        }
        onDisconnect(error)
    }
}

final class ZeratulSseConnection: @unchecked Sendable {
    private let session: URLSession
    private let task: URLSessionDataTask

    init(session: URLSession, task: URLSessionDataTask) {
        self.session = session
        self.task = task
    }

    func cancel() {
        task.cancel()
        session.invalidateAndCancel()
    }
}

actor ZeratulDaemonClient {
    static let zeratulModelId = "psionic/zeratul"

    private let daemonDirOverride: String?
    private let urlSession: URLSession
    private var cachedReg: ZeratulServiceRegistration?

    init(daemonDirOverride: String? = nil) {
        self.daemonDirOverride = daemonDirOverride
        let cfg = URLSessionConfiguration.ephemeral
        cfg.timeoutIntervalForRequest = 60
        cfg.timeoutIntervalForResource = 300
        self.urlSession = URLSession(configuration: cfg)
    }

    private func resolveServiceJsonPath() -> String {
        if let over = daemonDirOverride, !over.isEmpty {
            return (over as NSString).appendingPathComponent("service.json")
        }
        let env = ProcessInfo.processInfo.environment
        if let envDir = env["PSIONIC_DAEMON_DIR"], !envDir.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return (envDir as NSString).expandingTildeInPath + "/service.json"
        }
        let home = FileManager.default.homeDirectoryForCurrentUser.path
        return "\(home)/.openagents/psionic-code/service.json"
    }

    private func readServiceRegistrationFromDisk() -> ZeratulServiceRegistration? {
        let path = resolveServiceJsonPath()
        guard let data = try? Data(contentsOf: URL(fileURLWithPath: path)),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let rawUrl = obj["url"] as? String,
              let token = obj["token"] as? String,
              !rawUrl.isEmpty,
              !token.isEmpty
        else { return nil }
        let cleanUrl = rawUrl.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        let pid = (obj["pid"] as? Int) ?? 0
        let version = (obj["version"] as? String) ?? ""
        return ZeratulServiceRegistration(url: cleanUrl, token: token, pid: pid, version: version)
    }

    func ensureConnected(allowAutostart: Bool = true) async throws -> ZeratulServiceRegistration {
        if let cached = cachedReg, await checkHealth(reg: cached) {
            return cached
        }
        if let disk = readServiceRegistrationFromDisk(), await checkHealth(reg: disk) {
            cachedReg = disk
            return disk
        }
        guard allowAutostart else {
            throw NSError(domain: "ZeratulDaemon", code: 503, userInfo: [
                NSLocalizedDescriptionKey: "Local Psionic Code daemon is offline (~/.openagents/psionic-code/service.json)"
            ])
        }
        try await autostartDaemon()
        for _ in 0..<25 {
            if let disk = readServiceRegistrationFromDisk(), await checkHealth(reg: disk) {
                cachedReg = disk
                return disk
            }
            try? await Task.sleep(nanoseconds: 250_000_000)
        }
        throw NSError(domain: "ZeratulDaemon", code: 504, userInfo: [
            NSLocalizedDescriptionKey: "Timed out starting local Psionic Code daemon"
        ])
    }

    private func checkHealth(reg: ZeratulServiceRegistration) async -> Bool {
        guard let url = URL(string: "\(reg.url)/api/health") else { return false }
        var req = URLRequest(url: url)
        req.httpMethod = "GET"
        req.timeoutInterval = 2.0
        req.setValue("Bearer \(reg.token)", forHTTPHeaderField: "Authorization")
        do {
            let (_, resp) = try await urlSession.data(for: req)
            if let http = resp as? HTTPURLResponse, (200..<300).contains(http.statusCode) {
                return true
            }
        } catch {}
        return false
    }

    private func runDaemonCli(subcommandArgs: [String]) async throws {
        let env = ProcessInfo.processInfo.environment
        let home = FileManager.default.homeDirectoryForCurrentUser.path
        let candidateRepos: [String] = [
            env["PSI_REPO"] ?? "",
            "\(home)/work/oa-psionic-dev",
            "\(home)/work/openagents"
        ].filter { !$0.isEmpty }

        guard let repoDir = candidateRepos.first(where: {
            FileManager.default.fileExists(atPath: "\($0)/apps/psionic-code/src/cli.ts")
        }) else {
            throw NSError(domain: "ZeratulDaemon", code: 404, userInfo: [
                NSLocalizedDescriptionKey: "Could not locate apps/psionic-code/src/cli.ts to manage daemon"
            ])
        }

        let candidateBuns = [
            env["BUN_INSTALL"].map { "\($0)/bin/bun" } ?? "",
            "\(home)/.bun/bin/bun",
            "/opt/homebrew/bin/bun",
            "/usr/local/bin/bun"
        ].filter { !$0.isEmpty }

        guard let bunPath = candidateBuns.first(where: { FileManager.default.isExecutableFile(atPath: $0) }) else {
            throw NSError(domain: "ZeratulDaemon", code: 404, userInfo: [
                NSLocalizedDescriptionKey: "bun executable not found (~/.bun/bin/bun)"
            ])
        }

        let daemonDirArg: [String]
        if let over = daemonDirOverride, !over.isEmpty {
            daemonDirArg = ["--daemon-dir", over]
        } else if let envDir = env["PSIONIC_DAEMON_DIR"], !envDir.isEmpty {
            daemonDirArg = ["--daemon-dir", envDir]
        } else {
            daemonDirArg = []
        }

        try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Void, Error>) in
            let proc = Process()
            proc.executableURL = URL(fileURLWithPath: bunPath)
            proc.currentDirectoryURL = URL(fileURLWithPath: repoDir)
            proc.arguments = [
                "--conditions=psionic-cloud",
                "--conditions=psionic-delegates",
                "--define", "__PSIONIC_BUILD_PROFILE__=\"cloud\"",
                "--define", "__PSIONIC_FEATURE_CLOUD__=true",
                "--define", "__PSIONIC_FEATURE_DELEGATES__=true",
                "--define", "__PSIONIC_FEATURE_TRACE_SELLER__=false",
                "--define", "__PSIONIC_FEATURE_REMOTE__=true",
                "--define", "__PSIONIC_FEATURE_OTEL__=true",
                "--define", "__PSIONIC_FEATURE_UPDATER__=true",
                "--define", "__PSIONIC_FEATURE_WORKSPACE_TRUST__=false",
                "apps/psionic-code/src/cli.ts"
            ] + subcommandArgs + daemonDirArg

            var childEnv = env
            childEnv["SSH_CONNECTION"] = "1"
            let extraPath = "\(home)/.bun/bin:\(home)/.nvm/versions/node/v24.13.1/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
            childEnv["PATH"] = extraPath + ":" + (env["PATH"] ?? "")
            proc.environment = childEnv
            proc.standardOutput = Pipe()
            proc.standardError = Pipe()
            proc.terminationHandler = { _ in
                cont.resume()
            }
            do {
                try proc.run()
            } catch {
                cont.resume(throwing: error)
            }
        }
    }

    private func autostartDaemon() async throws {
        try await runDaemonCli(subcommandArgs: ["daemon", "start", "--json"])
    }

    func restartDaemon() async throws {
        cachedReg = nil
        try? await runDaemonCli(subcommandArgs: ["daemon", "stop"])
        try? await Task.sleep(nanoseconds: 350_000_000)
        try await autostartDaemon()
        for _ in 0..<25 {
            if let disk = readServiceRegistrationFromDisk(), await checkHealth(reg: disk) {
                cachedReg = disk
                return
            }
            try? await Task.sleep(nanoseconds: 250_000_000)
        }
    }

    /// App-owned full stack bootstrapper: ensures Daemon + S1 Zealot (:8094) + S1.5 Dragoon (:8095)
    /// + S2 PQ4A (:8093). In default `action: "check"` mode, NEVER interferes with a running benchmark
    /// or external Metal lock holder — reports `contested: true` + `holderPid` so the app prompts the user.
    func ensureStackReady(
        action: String = "check",
        allowDaemonRestart: Bool = true
    ) async -> ZeratulStackEnsureResult {
        do {
            _ = try await ensureConnected(allowAutostart: true)
            var (status, data) = try await requestJson(
                method: "POST",
                path: "/api/stack/ensure",
                body: ["action": action],
                timeoutSec: 90
            )
            // If a stale older daemon is running without `/api/stack/ensure`, upgrade/restart it automatically.
            if status == 404 && allowDaemonRestart {
                try await restartDaemon()
                (status, data) = try await requestJson(
                    method: "POST",
                    path: "/api/stack/ensure",
                    body: ["action": action],
                    timeoutSec: 90
                )
            }
            if (200..<300).contains(status),
               let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
            {
                return ZeratulStackEnsureResult(
                    ok: (obj["ok"] as? Bool) ?? false,
                    s1ZealotReady: (obj["s1ZealotReady"] as? Bool) ?? false,
                    s15DragoonReady: (obj["s15DragoonReady"] as? Bool) ?? false,
                    s2Mode: (obj["s2Mode"] as? String) ?? "offline",
                    s2Model: (obj["s2Model"] as? String) ?? Self.zeratulModelId,
                    s2BaseUrl: obj["s2BaseUrl"] as? String,
                    contested: (obj["contested"] as? Bool) ?? false,
                    holderPid: (obj["holderPid"] as? Int) ?? 0,
                    holderCmd: (obj["holderCmd"] as? String) ?? "psionic-qwen4-serve",
                    reason: obj["reason"] as? String
                )
            }
        } catch {}
        return ZeratulStackEnsureResult(
            ok: false,
            s1ZealotReady: false,
            s15DragoonReady: false,
            s2Mode: "offline",
            s2Model: Self.zeratulModelId,
            s2BaseUrl: nil,
            contested: false,
            holderPid: 0,
            holderCmd: "",
            reason: nil
        )
    }

    @discardableResult
    func updateSessionModel(
        sessionId: String,
        model: String,
        provider: String,
        baseUrl: String? = nil
    ) async -> (model: String, provider: String)? {
        let safe = sessionId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? sessionId
        var payload: [String: Any] = [
            "model": model,
            "provider": provider,
            "executionStrategy": "zeratul-crafted"
        ]
        if let baseUrl, !baseUrl.isEmpty {
            payload["baseUrl"] = baseUrl
        }
        guard let (status, data) = try? await requestJson(
            method: "POST",
            path: "/api/session/\(safe)/config",
            body: payload,
            timeoutSec: 12
        ), (200..<300).contains(status),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        else { return nil }
        return (
            model: (obj["model"] as? String) ?? model,
            provider: (obj["provider"] as? String) ?? provider
        )
    }

    func fetchNextPromptSuggestion(
        lastUserPrompt: String,
        lastAssistantResponse: String,
        toolNames: [String],
        provider: String,
        model: String
    ) async -> String? {
        guard !lastAssistantResponse.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            return nil
        }
        guard let (status, data) = try? await requestJson(
            method: "POST",
            path: "/api/suggest/next-prompt",
            body: [
                "lastUserPrompt": String(lastUserPrompt.prefix(500)),
                "lastAssistantResponse": String(lastAssistantResponse.prefix(900)),
                "toolNames": Array(toolNames.prefix(6)),
                "provider": provider,
                "model": model
            ],
            timeoutSec: 12
        ),
              (200..<300).contains(status),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let suggestion = obj["suggestion"] as? String
        else { return nil }
        let clean = suggestion.trimmingCharacters(in: .whitespacesAndNewlines)
        return clean.isEmpty ? nil : clean
    }

    func probeStackStatus() async -> ZeratulStackStatus {
        var st = ZeratulStackStatus()
        if let reg = cachedReg ?? readServiceRegistrationFromDisk(), await checkHealth(reg: reg) {
            cachedReg = reg
            st.daemonConnected = true
            st.daemonUrl = reg.url
            st.daemonPid = reg.pid
            st.daemonVersion = reg.version
        }
        if let u8093 = URL(string: "http://127.0.0.1:8093/health") {
            var r = URLRequest(url: u8093)
            r.timeoutInterval = 0.8
            if let (d, resp) = try? await urlSession.data(for: r),
               let http = resp as? HTTPURLResponse,
               http.statusCode == 200,
               let obj = try? JSONSerialization.jsonObject(with: d) as? [String: Any],
               (obj["status"] as? String) == "ok"
            {
                st.qwen4WarmOn8093 = true
                let engineBusy = (obj["engine_busy"] as? Bool) ?? false
                let svMuHeld = (obj["sv_mu_held"] as? Bool) ?? false
                let draining = (obj["draining"] as? Bool) ?? false
                let maxSlots = max(1, (obj["max_slots"] as? Int) ?? 1)
                let activeSlots = (obj["active_slots"] as? Int) ?? 0
                let inFlight = (obj["in_flight_requests"] as? Int) ?? 0
                let queued = (obj["queued_requests"] as? Int) ?? 0
                if draining {
                    st.qwen4Contested = true
                    st.qwen4BusyDetail = "draining"
                } else if engineBusy || svMuHeld {
                    st.qwen4Contested = true
                    st.qwen4BusyDetail = "engine busy"
                } else if queued > 0 {
                    st.qwen4Contested = true
                    st.qwen4BusyDetail = "\(queued) queued"
                } else if activeSlots >= maxSlots || inFlight >= maxSlots {
                    st.qwen4Contested = true
                    st.qwen4BusyDetail = "\(max(activeSlots, inFlight))/\(maxSlots) slots"
                }
            }
        }
        if let u8094 = URL(string: "http://127.0.0.1:8094/health") {
            var r = URLRequest(url: u8094)
            r.timeoutInterval = 0.8
            if let (d, resp) = try? await urlSession.data(for: r),
               let http = resp as? HTTPURLResponse,
               http.statusCode == 200,
               let obj = try? JSONSerialization.jsonObject(with: d) as? [String: Any],
               (obj["status"] as? String) == "ok"
            {
                st.zealotGateReadyOn8094 = true
                st.zealotCartridgeCount = (obj["cartridge_count"] as? Int) ?? 0
            }
        }
        if let u8095 = URL(string: "http://127.0.0.1:8095/health") {
            var r = URLRequest(url: u8095)
            r.timeoutInterval = 0.8
            if let (d, resp) = try? await urlSession.data(for: r),
               let http = resp as? HTTPURLResponse,
               http.statusCode == 200,
               let obj = try? JSONSerialization.jsonObject(with: d) as? [String: Any],
               (obj["service"] as? String) == "psionic-dragoon-serve",
               ((obj["ok"] as? Bool) == true || (obj["status"] as? String) == "ok")
            {
                st.dragoonReadyOn8095 = true
                if let models = obj["models"] as? [String: Any] {
                    if let compact = models["compact"] as? [String: Any] {
                        st.dragoonCompactLoaded = (compact["loaded"] as? Bool) ?? false
                    }
                    if let apply = models["apply"] as? [String: Any] {
                        st.dragoonApplyLoaded = (apply["loaded"] as? Bool) ?? false
                    }
                }
            }
        }
        return st
    }

    private func requestJson(
        method: String,
        path: String,
        query: [URLQueryItem]? = nil,
        body: [String: Any]? = nil,
        timeoutSec: TimeInterval = 45
    ) async throws -> (status: Int, data: Data) {
        let reg = try await ensureConnected(allowAutostart: true)
        guard var comps = URLComponents(string: "\(reg.url)\(path)") else {
            throw URLError(.badURL)
        }
        if let query, !query.isEmpty {
            comps.queryItems = query
        }
        guard let url = comps.url else { throw URLError(.badURL) }
        var req = URLRequest(url: url)
        req.httpMethod = method
        req.timeoutInterval = timeoutSec
        req.setValue("Bearer \(reg.token)", forHTTPHeaderField: "Authorization")
        if let body {
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        let (data, resp) = try await urlSession.data(for: req)
        let status = (resp as? HTTPURLResponse)?.statusCode ?? 0
        return (status, data)
    }

    func listSessions(limit: Int = 10) async throws -> [ZeratulSessionSummary] {
        let (status, data) = try await requestJson(method: "GET", path: "/api/session", timeoutSec: 8)
        guard (200..<300).contains(status),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let arr = obj["sessions"] as? [[String: Any]]
        else { return [] }

        return Array(arr.compactMap { s -> ZeratulSessionSummary? in
            guard let id = (s["id"] as? String) ?? (s["sessionID"] as? String), !id.isEmpty else { return nil }
            let rawTitle = ((s["title"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            return ZeratulSessionSummary(
                id: id,
                title: rawTitle.isEmpty ? "Zeratul Session" : rawTitle,
                status: (s["status"] as? String) ?? "idle",
                model: (s["model"] as? String) ?? Self.zeratulModelId,
                provider: (s["provider"] as? String) ?? "psionic-local",
                cwd: (s["cwd"] as? String) ?? "",
                permissionMode: (s["permissionMode"] as? String) ?? "bypassPermissions",
                updatedAt: (s["updatedAt"] as? String) ?? (s["createdAt"] as? String) ?? "",
                turns: (s["turns"] as? Int) ?? 0,
                latestSeq: (s["latestSeq"] as? Int) ?? 0,
                lastError: (s["lastError"] as? String)
            )
        }
        .sorted { $0.updatedAt > $1.updatedAt }
        .prefix(limit))
    }

    func createZeratulSession(
        cwd: String,
        title: String = "Psionic Desktop · Zeratul",
        permissionMode: String = "bypassPermissions",
        reasoningEffort: String = "auto",
        model: String? = nil,
        provider: String? = nil,
        baseUrl: String? = nil
    ) async throws -> ZeratulSessionSummary {
        var payload: [String: Any] = [
            "title": title,
            "cwd": cwd,
            "model": model ?? Self.zeratulModelId,
            "executionStrategy": "zeratul-crafted",
            "permissionMode": permissionMode,
            "reasoningEffort": reasoningEffort
        ]
        if let provider, !provider.isEmpty {
            payload["provider"] = provider
        }
        if let baseUrl, !baseUrl.isEmpty {
            payload["baseUrl"] = baseUrl
        }
        let (status, data) = try await requestJson(method: "POST", path: "/api/session", body: payload, timeoutSec: 75)
        guard (200..<300).contains(status),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let id = (obj["id"] as? String) ?? (obj["sessionID"] as? String)
        else {
            let errMsg = Self.extractErrorMessage(from: data) ?? "HTTP \(status)"
            throw NSError(domain: "ZeratulDaemon", code: status, userInfo: [
                NSLocalizedDescriptionKey: "Failed to create Zeratul session: \(errMsg)"
            ])
        }
        return ZeratulSessionSummary(
            id: id,
            title: (obj["title"] as? String) ?? title,
            status: (obj["status"] as? String) ?? "idle",
            model: (obj["model"] as? String) ?? Self.zeratulModelId,
            provider: (obj["provider"] as? String) ?? "psionic-local",
            cwd: (obj["cwd"] as? String) ?? cwd,
            permissionMode: (obj["permissionMode"] as? String) ?? permissionMode,
            updatedAt: (obj["updatedAt"] as? String) ?? "",
            turns: (obj["turns"] as? Int) ?? 0,
            latestSeq: (obj["latestSeq"] as? Int) ?? 0,
            lastError: (obj["lastError"] as? String)
        )
    }

    func getSessionDetail(sessionId: String) async throws -> [String: Any] {
        let safe = sessionId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? sessionId
        let (status, data) = try await requestJson(method: "GET", path: "/api/session/\(safe)", timeoutSec: 8)
        guard (200..<300).contains(status),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        else { return [:] }
        return obj
    }

    func fetchLogEntries(sessionId: String, afterSeq: Int = 0) async throws -> [String] {
        let safe = sessionId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? sessionId
        let (_, data) = try await requestJson(
            method: "GET",
            path: "/api/session/\(safe)/log",
            query: [
                URLQueryItem(name: "after", value: "\(afterSeq)"),
                URLQueryItem(name: "follow", value: "false")
            ],
            timeoutSec: 12
        )
        guard let raw = String(data: data, encoding: .utf8) else { return [] }
        return Self.extractSseDataPayloads(from: raw)
    }

    func sendPrompt(
        sessionId: String,
        prompt: String,
        permissionMode: String = "bypassPermissions"
    ) async throws {
        let safe = sessionId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? sessionId
        let msgId = "msg_\(UUID().uuidString.prefix(12))"
        let payload: [String: Any] = [
            "prompt": prompt,
            "clientMessageId": msgId,
            "metadata": [
                "clientMessageId": msgId,
                "source": "psionic-desktop",
                "model": Self.zeratulModelId,
                "permissionMode": permissionMode
            ]
        ]
        let (status, data) = try await requestJson(
            method: "POST",
            path: "/api/session/\(safe)/prompt",
            body: payload,
            timeoutSec: 75
        )
        if !(200..<300).contains(status) {
            let errMsg = Self.extractErrorMessage(from: data) ?? "HTTP \(status)"
            throw NSError(domain: "ZeratulDaemon", code: status, userInfo: [
                NSLocalizedDescriptionKey: "Send prompt failed: \(errMsg)"
            ])
        }
    }

    func abortTurn(sessionId: String) async {
        let safe = sessionId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? sessionId
        _ = try? await requestJson(
            method: "POST",
            path: "/api/session/\(safe)/abort",
            body: ["stopSession": false],
            timeoutSec: 12
        )
    }

    func updatePermissionMode(sessionId: String, permissionMode: String) async {
        let safe = sessionId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? sessionId
        _ = try? await requestJson(
            method: "POST",
            path: "/api/session/\(safe)/config",
            body: [
                "permissionMode": permissionMode,
                "executionStrategy": "zeratul-crafted"
            ],
            timeoutSec: 8
        )
    }

    func settleApproval(sessionId: String, approvalId: String, decision: String) async -> Bool {
        let safeSession = sessionId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? sessionId
        let safeApproval = approvalId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? approvalId
        guard let (status, _) = try? await requestJson(
            method: "POST",
            path: "/api/session/\(safeSession)/approval/\(safeApproval)",
            body: ["decision": decision, "source": "psionic-desktop"],
            timeoutSec: 10
        ) else { return false }
        return (200..<300).contains(status) || status == 409
    }

    func removeSession(sessionId: String) async {
        let safe = sessionId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? sessionId
        _ = try? await requestJson(method: "DELETE", path: "/api/session/\(safe)", timeoutSec: 8)
    }

    func openLiveLogStream(
        sessionId: String,
        afterSeq: Int,
        onEventBatch: @escaping @Sendable ([String]) -> Void,
        onDisconnect: @escaping @Sendable (Error?) -> Void
    ) async throws -> ZeratulSseConnection {
        let reg = try await ensureConnected(allowAutostart: true)
        let safe = sessionId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? sessionId
        guard var comps = URLComponents(string: "\(reg.url)/api/session/\(safe)/log") else {
            throw URLError(.badURL)
        }
        comps.queryItems = [
            URLQueryItem(name: "after", value: "\(afterSeq)"),
            URLQueryItem(name: "follow", value: "true")
        ]
        guard let url = comps.url else { throw URLError(.badURL) }

        var req = URLRequest(url: url)
        req.httpMethod = "GET"
        req.timeoutInterval = 3600
        req.setValue("Bearer \(reg.token)", forHTTPHeaderField: "Authorization")
        req.setValue("text/event-stream", forHTTPHeaderField: "Accept")

        let delegate = ZeratulSseDelegate(onEventBatch: onEventBatch, onDisconnect: onDisconnect)
        let cfg = URLSessionConfiguration.ephemeral
        cfg.timeoutIntervalForRequest = 3600
        cfg.timeoutIntervalForResource = 86400
        let streamSession = URLSession(configuration: cfg, delegate: delegate, delegateQueue: nil)
        let task = streamSession.dataTask(with: req)
        task.resume()
        return ZeratulSseConnection(session: streamSession, task: task)
    }

    static func extractSseDataPayloads(from raw: String) -> [String] {
        var out: [String] = []
        var curLines: [String] = []
        for rawLine in raw.components(separatedBy: "\n") {
            let line = rawLine.hasSuffix("\r") ? String(rawLine.dropLast()) : rawLine
            if line.isEmpty {
                if !curLines.isEmpty {
                    out.append(curLines.joined(separator: "\n"))
                    curLines.removeAll(keepingCapacity: true)
                }
            } else if line.hasPrefix("data:") {
                var val = String(line.dropFirst(5))
                if val.hasPrefix(" ") { val.removeFirst() }
                curLines.append(val)
            }
        }
        if !curLines.isEmpty {
            out.append(curLines.joined(separator: "\n"))
        }
        return out
    }

    // MARK: - Zero-Core Daemon Plugin Sync (`/api/plugins`)

    func fetchEnabledPluginIds() async -> [String]? {
        guard let reg = cachedReg ?? readServiceRegistrationFromDisk(),
              let url = URL(string: "\(reg.url)/api/plugins")
        else { return nil }
        var req = URLRequest(url: url)
        req.httpMethod = "GET"
        req.timeoutInterval = 2.0
        req.setValue("Bearer \(reg.token)", forHTTPHeaderField: "Authorization")
        guard let (data, resp) = try? await urlSession.data(for: req),
              let http = resp as? HTTPURLResponse,
              http.statusCode == 200,
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let ids = obj["enabledPluginIds"] as? [String]
        else { return nil }
        return ids
    }

    func postPluginToggle(pluginId: String, enabled: Bool) async {
        guard let reg = cachedReg ?? readServiceRegistrationFromDisk(),
              let url = URL(string: "\(reg.url)/api/plugins/toggle")
        else { return }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.timeoutInterval = 2.5
        req.setValue("Bearer \(reg.token)", forHTTPHeaderField: "Authorization")
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try? JSONSerialization.data(withJSONObject: ["pluginId": pluginId, "enabled": enabled])
        _ = try? await urlSession.data(for: req)
    }

    func postPluginsDisableAll() async {
        guard let reg = cachedReg ?? readServiceRegistrationFromDisk(),
              let url = URL(string: "\(reg.url)/api/plugins/disable-all")
        else { return }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.timeoutInterval = 2.5
        req.setValue("Bearer \(reg.token)", forHTTPHeaderField: "Authorization")
        _ = try? await urlSession.data(for: req)
    }

    func postPluginsResetDefaults() async {
        guard let reg = cachedReg ?? readServiceRegistrationFromDisk(),
              let url = URL(string: "\(reg.url)/api/plugins/reset-defaults")
        else { return }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.timeoutInterval = 2.5
        req.setValue("Bearer \(reg.token)", forHTTPHeaderField: "Authorization")
        _ = try? await urlSession.data(for: req)
    }

    private static func extractErrorMessage(from data: Data) -> String? {
        guard let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
        for k in ["message", "error", "detail"] {
            if let s = (obj[k] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !s.isEmpty {
                return s
            }
        }
        return nil
    }
}
