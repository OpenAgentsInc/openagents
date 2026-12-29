import Darwin
import Foundation

// MARK: - Thin macOS HTTP / SSE Raw Byte Pipe (Wave TD-2 #15151)
// Reads `~/.openagents/service.json` and forwards raw daemon HTTP/SSE UTF-8 bytes
// straight into single-source Coax `cui3d_app_push_daemon_bytes`. Zero business logic.

struct DaemonServiceReg: Sendable {
    let url: String
    let token: String
    let pid: Int
    let version: String
}

private final class RawSseDelegate: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    private let onDataLine: @Sendable (Data) -> Void
    private let onClose: @Sendable () -> Void
    private var buf = Data()

    init(onDataLine: @escaping @Sendable (Data) -> Void, onClose: @escaping @Sendable () -> Void) {
        self.onDataLine = onDataLine
        self.onClose = onClose
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        buf.append(data)
        while let nl = buf.firstIndex(of: 0x0A) {
            var line = buf.prefix(upTo: nl)
            buf.removeSubrange(buf.startIndex...nl)
            if line.last == 0x0D { line = line.dropLast() }
            if line.starts(with: Data("data:".utf8)) {
                var payload = line.dropFirst(5)
                if payload.first == 0x20 { payload = payload.dropFirst() }
                if !payload.isEmpty { onDataLine(Data(payload)) }
            }
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        onClose()
    }
}

final class HttpBytePipe: @unchecked Sendable {
    private let session: URLSession
    private var cachedReg: DaemonServiceReg?
    private var activeSessionId: String?
    private var sseSession: URLSession?
    private var sseTask: URLSessionDataTask?
    private var eventSseSession: URLSession?
    private var eventSseTask: URLSessionDataTask?
    private var lastSeq: Int = 0
    private let lock = NSLock()
    private var daemonStartTask: Task<DaemonServiceReg?, Never>?

    static let globalEventPath = "/api/event?types=server.connected,setup.updated,daytoday.updated,plugins.updated,auth.attempt,local_models.job,session.created,session.updated,session.stopped,session.removed,analysis.updated"

    init() {
        let cfg = URLSessionConfiguration.ephemeral
        cfg.timeoutIntervalForRequest = 10
        cfg.timeoutIntervalForResource = 30
        self.session = URLSession(configuration: cfg)
    }

    func readRegistrationFromDisk() -> DaemonServiceReg? {
        let env = ProcessInfo.processInfo.environment
        let home = env["HOME"] ?? NSHomeDirectory()
        let explicit = env["PSIONIC_DAEMON_DIR"]
        let candidates = [
            explicit.map { "\($0)/service.json" },
            "\(home)/.openagents/psionic-code/service.json",
            "\(home)/.openagents/service.json",
            "\(home)/.openagents/daemon/service.json"
        ].compactMap { $0 }

        for path in candidates {
            guard let data = try? Data(contentsOf: URL(fileURLWithPath: path)),
                  let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let url = obj["url"] as? String, !url.isEmpty,
                  let token = obj["token"] as? String, !token.isEmpty
            else { continue }
            let pid = (obj["pid"] as? Int) ?? 0
            if pid > 0 && Darwin.kill(pid_t(pid), 0) != 0 && errno == ESRCH { continue }
            let reg = DaemonServiceReg(url: url.hasSuffix("/") ? String(url.dropLast()) : url, token: token, pid: pid, version: (obj["version"] as? String) ?? "")
            cachedReg = reg; return reg
        }
        return nil
    }

    func currentReg() -> DaemonServiceReg? {
        if let reg = cachedReg {
            if reg.pid <= 0 || Darwin.kill(pid_t(reg.pid), 0) == 0 || errno != ESRCH { return reg }
            cachedReg = nil
        }
        return readRegistrationFromDisk()
    }

    func ensureDaemonRunning() async -> DaemonServiceReg? {
        if let reg = currentReg() { return reg }
        let task: Task<DaemonServiceReg?, Never> = lock.withLock {
            if let existing = daemonStartTask { return existing }
            let created = Task.detached(priority: .userInitiated) { [weak self] () -> DaemonServiceReg? in
                Self.spawnPsionicDaemonStart()
                for _ in 0..<25 {
                    if let reg = self?.readRegistrationFromDisk() { return reg }
                    try? await Task.sleep(nanoseconds: 200_000_000)
                }
                return self?.readRegistrationFromDisk()
            }
            daemonStartTask = created
            return created
        }
        let reg = await task.value
        lock.withLock { daemonStartTask = nil }
        return reg
    }

    private static func spawnPsionicDaemonStart() {
        let fm = FileManager.default
        let env = ProcessInfo.processInfo.environment
        let home = env["HOME"] ?? NSHomeDirectory()
        let proc = Process()
        var args: [String] = []
        let repoCli = Bundle.main.bundleURL
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("apps/psionic-code/src/cli.ts").path
        let bunBins = ["\(home)/.bun/bin/bun", "/opt/homebrew/bin/bun", "/usr/local/bin/bun"]
        let cliBins = [env["PSIONIC_CODE_BIN"], "\(home)/.openagents/bin/psionic-code", "/opt/homebrew/bin/psionic-code", "/usr/local/bin/psionic-code"].compactMap { $0 }
        if fm.fileExists(atPath: repoCli), let bun = bunBins.first(where: { fm.isExecutableFile(atPath: $0) }) {
            proc.executableURL = URL(fileURLWithPath: bun)
            args = [repoCli, "daemon", "start"]
        } else if let bin = cliBins.first(where: { fm.isExecutableFile(atPath: $0) }) {
            proc.executableURL = URL(fileURLWithPath: bin)
            args = ["daemon", "start"]
        } else {
            proc.executableURL = URL(fileURLWithPath: "/bin/zsh")
            args = ["-lc", "psionic-code daemon start"]
        }
        proc.arguments = args
        proc.standardOutput = FileHandle.nullDevice
        proc.standardError = FileHandle.nullDevice
        if (try? proc.run()) != nil { proc.waitUntilExit() }
    }

    private static func makeTurnErrorBytes(daemonConnected: Bool, message: String) -> Data {
        let obj: [String: Any] = ["type": "turn_error", "daemonConnected": daemonConnected, "error": message]
        return (try? JSONSerialization.data(withJSONObject: obj)) ?? Data("{\"type\":\"turn_error\",\"daemonConnected\":false,\"error\":\"Daemon request failed\"}".utf8)
    }

    func getRawBytes(path: String, timeoutSec: TimeInterval = 4.0) async -> Data? {
        guard let reg = currentReg(), let url = URL(string: "\(reg.url)\(path)") else { return nil }
        var req = URLRequest(url: url)
        req.httpMethod = "GET"
        req.timeoutInterval = timeoutSec
        req.setValue("Bearer \(reg.token)", forHTTPHeaderField: "Authorization")
        guard let (data, resp) = try? await session.data(for: req),
              let http = resp as? HTTPURLResponse
        else { cachedReg = nil; return nil }
        guard (200..<300).contains(http.statusCode) else { return nil }
        return data
    }

    func postRawBody(path: String, body: Data? = nil, timeoutSec: TimeInterval = 8.0) async -> Data? {
        guard let reg = currentReg(), let url = URL(string: "\(reg.url)\(path)") else { return nil }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.timeoutInterval = timeoutSec
        req.setValue("Bearer \(reg.token)", forHTTPHeaderField: "Authorization")
        if let body, !body.isEmpty {
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = body
        }
        guard let (data, resp) = try? await session.data(for: req),
              let http = resp as? HTTPURLResponse
        else { cachedReg = nil; return nil }
        guard (200..<300).contains(http.statusCode)
                || (data.first == 0x7B && ((http.statusCode < 500 && (path.hasPrefix("/api/auth/") || path.hasPrefix("/api/setup/"))) || path.contains("/analysis")))
        else { return nil }
        return data
    }

    func postRawBytes(path: String, jsonBody: [String: Any]? = nil, timeoutSec: TimeInterval = 8.0) async -> Data? {
        let body = jsonBody.flatMap { try? JSONSerialization.data(withJSONObject: $0) }
        return await postRawBody(path: path, body: body, timeoutSec: timeoutSec)
    }

    func ensureSessionAndStream(
        cwd: String,
        permissionMode: String,
        onSseBytes: @escaping @Sendable (Data) -> Void
    ) async -> String? {
        guard let _ = await ensureDaemonRunning() else { return nil }
        if let sid = activeSessionId { return sid }
        let body: [String: Any] = [
            "cwd": cwd,
            "permissionMode": permissionMode,
            "executionStrategy": "zeratul-crafted"
        ]
        guard let data = await postRawBytes(path: "/api/session", jsonBody: body, timeoutSec: 12.0),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let sid = (obj["sessionID"] as? String) ?? (obj["sessionId"] as? String) ?? (obj["id"] as? String),
              !sid.isEmpty
        else { return nil }
        activeSessionId = sid
        openSseStream(sessionId: sid, onDataLine: onSseBytes)
        return sid
    }

    func resetSession() {
        sseTask?.cancel()
        sseSession?.invalidateAndCancel()
        sseTask = nil
        sseSession = nil
        activeSessionId = nil
        lastSeq = 0
    }

    func attachSession(sessionId: String, onSseBytes: @escaping @Sendable (Data) -> Void) {
        sseTask?.cancel()
        sseSession?.invalidateAndCancel()
        activeSessionId = sessionId
        lastSeq = 0
        openSseStream(sessionId: sessionId, onDataLine: onSseBytes)
    }

    func sendPromptBody(
        _ promptJson: Data,
        cwd: String,
        permissionMode: String,
        onSseBytes: @escaping @Sendable (Data) -> Void
    ) async {
        guard let _ = await ensureDaemonRunning() else {
            onSseBytes(Self.makeTurnErrorBytes(daemonConnected: false, message: "Psionic Code daemon is not running and failed to start. Run `psionic-code daemon start`."))
            return
        }
        guard let sid = await ensureSessionAndStream(cwd: cwd, permissionMode: permissionMode, onSseBytes: onSseBytes) else {
            onSseBytes(Self.makeTurnErrorBytes(daemonConnected: currentReg() != nil, message: "Failed to create Psionic Code session on daemon."))
            return
        }
        let safe = sid.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? sid
        if await postRawBody(path: "/api/session/\(safe)/prompt", body: promptJson, timeoutSec: 15.0) == nil {
            resetSession()
            onSseBytes(Self.makeTurnErrorBytes(daemonConnected: currentReg() != nil, message: "Failed to send prompt to Psionic Code daemon."))
        }
    }

    func abortTurn() async {
        guard let sid = activeSessionId else { return }
        let safe = sid.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? sid
        _ = await postRawBytes(path: "/api/session/\(safe)/abort", jsonBody: ["stopSession": false], timeoutSec: 8.0)
    }

    func updatePermissionBody(_ body: Data) async {
        guard let sid = activeSessionId else { return }
        let safe = sid.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? sid
        _ = await postRawBody(path: "/api/session/\(safe)/config", body: body, timeoutSec: 8.0)
    }

    func getSessionRawBytes(suffix: String, timeoutSec: TimeInterval = 12.0) async -> Data? {
        let sid = activeSessionId ?? "active"
        let safe = sid.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? sid
        return await getRawBytes(path: "/api/sessions/\(safe)\(suffix)", timeoutSec: timeoutSec)
    }

    func postSessionRawBody(suffix: String, body: Data? = nil, timeoutSec: TimeInterval = 60.0) async -> Data? {
        let sid = activeSessionId ?? "active"
        let safe = sid.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? sid
        return await postRawBody(path: "/api/sessions/\(safe)\(suffix)", body: body, timeoutSec: timeoutSec)
    }

    func openGlobalEventStream(onDataLine: @escaping @Sendable (Data) -> Void) {
        if eventSseTask != nil { return }
        if let (ss, task) = startSseTask(path: Self.globalEventPath, onDataLine: onDataLine) {
            eventSseSession = ss; eventSseTask = task
        }
    }

    private func openSseStream(sessionId: String, onDataLine: @escaping @Sendable (Data) -> Void) {
        sseTask?.cancel()
        sseSession?.invalidateAndCancel()
        let safe = sessionId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? sessionId
        if let (ss, task) = startSseTask(path: "/api/session/\(safe)/log?after=\(lastSeq)&follow=true", onDataLine: onDataLine) {
            sseSession = ss; sseTask = task
        }
    }

    private func startSseTask(path: String, onDataLine: @escaping @Sendable (Data) -> Void) -> (URLSession, URLSessionDataTask)? {
        guard let reg = currentReg(), let url = URL(string: "\(reg.url)\(path)") else { return nil }
        var req = URLRequest(url: url)
        req.httpMethod = "GET"
        req.timeoutInterval = 3600
        req.setValue("Bearer \(reg.token)", forHTTPHeaderField: "Authorization")
        req.setValue("text/event-stream", forHTTPHeaderField: "Accept")
        let delegate = RawSseDelegate(onDataLine: onDataLine, onClose: {})
        let cfg = URLSessionConfiguration.ephemeral
        cfg.timeoutIntervalForRequest = 3600
        cfg.timeoutIntervalForResource = 86400
        let ss = URLSession(configuration: cfg, delegate: delegate, delegateQueue: nil)
        let task = ss.dataTask(with: req)
        task.resume()
        return (ss, task)
    }
}
