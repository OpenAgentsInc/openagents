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
            let reg = DaemonServiceReg(url: url.hasSuffix("/") ? String(url.dropLast()) : url, token: token, pid: (obj["pid"] as? Int) ?? 0, version: (obj["version"] as? String) ?? "")
            cachedReg = reg; return reg
        }
        return nil
    }

    func currentReg() -> DaemonServiceReg? {
        cachedReg ?? readRegistrationFromDisk()
    }

    func getRawBytes(path: String, timeoutSec: TimeInterval = 4.0) async -> Data? {
        guard let reg = currentReg(), let url = URL(string: "\(reg.url)\(path)") else { return nil }
        var req = URLRequest(url: url)
        req.httpMethod = "GET"
        req.timeoutInterval = timeoutSec
        req.setValue("Bearer \(reg.token)", forHTTPHeaderField: "Authorization")
        guard let (data, resp) = try? await session.data(for: req),
              let http = resp as? HTTPURLResponse,
              (200..<300).contains(http.statusCode)
        else { return nil }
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
              let http = resp as? HTTPURLResponse,
              (200..<300).contains(http.statusCode)
                || (http.statusCode < 500 && data.first == 0x7B && (path.hasPrefix("/api/auth/") || path.hasPrefix("/api/setup/")))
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
        if let sid = activeSessionId { return sid }
        let body: [String: Any] = [
            "cwd": cwd,
            "title": "Psionic Code Desktop",
            "permissionMode": permissionMode,
            "executionStrategy": "zeratul-crafted"
        ]
        guard let data = await postRawBytes(path: "/api/session", jsonBody: body, timeoutSec: 12.0),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let sid = (obj["sessionId"] as? String) ?? (obj["id"] as? String),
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
        guard let sid = await ensureSessionAndStream(cwd: cwd, permissionMode: permissionMode, onSseBytes: onSseBytes) else { return }
        let safe = sid.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? sid
        _ = await postRawBody(path: "/api/session/\(safe)/prompt", body: promptJson, timeoutSec: 15.0)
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

    func openGlobalEventStream(onDataLine: @escaping @Sendable (Data) -> Void) {
        if eventSseTask != nil { return }
        if let (ss, task) = startSseTask(path: "/api/event", onDataLine: onDataLine) {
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
