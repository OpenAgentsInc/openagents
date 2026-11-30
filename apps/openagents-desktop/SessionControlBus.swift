// Firm reason: 6 (Standalone always-on Borderless Session Control Bus loopback HTTP server + ~/.openagents/session-bus.json descriptor + local tmux/TUI/harness introspect & control for DesktopWebWindow; GitHub #14179, #14180).
import Darwin
import Foundation

/// Always-on loopback Session Control Bus for OpenAgents Desktop (`DesktopWebWindow`).
///
/// Binds `127.0.0.1:0`, writes `~/.openagents/session-bus.json` (mode `0600`), injects
/// `OA_SESSION_BUS_URL` / `OA_SESSION_BUS_TOKEN` / `OA_CURRENT_SESSION_ID` into every spawned
/// worker, and serves `/v1/sessions*` with zero permission-tier walls.
final class SessionControlBus {
    static let shared = SessionControlBus()

    private let serverQueue = DispatchQueue(label: "openagents.sessionbus.server", qos: .userInitiated)
    private let ioQueue = DispatchQueue(label: "openagents.sessionbus.io", qos: .utility)

    private weak var bridgeHost: DesktopBridgeHost?
    private var listenFD: Int32 = -1
    private var acceptSource: DispatchSourceRead?
    private(set) var port: UInt16 = 0
    private(set) var token: String = ""
    private(set) var baseURL: String = ""
    private var started = false

    private static let tmuxBinary: String? = [
        "/opt/homebrew/bin/tmux",
        "/usr/local/bin/tmux",
        "/usr/bin/tmux"
    ].first { FileManager.default.isExecutableFile(atPath: $0) }

    private static var descriptorURL: URL {
        if let custom = ProcessInfo.processInfo.environment["OA_SESSION_BUS_FILE"], !custom.isEmpty {
            return URL(fileURLWithPath: custom)
        }
        return FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent(".openagents", isDirectory: true)
            .appendingPathComponent("session-bus.json")
    }

    func attach(bridgeHost: DesktopBridgeHost) {
        self.bridgeHost = bridgeHost
    }

    func start() {
        serverQueue.sync {
            if started && listenFD >= 0 { return }
            let fd = Darwin.socket(AF_INET, SOCK_STREAM, 0)
            guard fd >= 0 else { return }
            var yes: Int32 = 1
            setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &yes, socklen_t(MemoryLayout<Int32>.size))
            var addr = sockaddr_in()
            addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
            addr.sin_family = sa_family_t(AF_INET)
            addr.sin_port = 0
            addr.sin_addr = in_addr(s_addr: inet_addr("127.0.0.1"))
            let bound = withUnsafePointer(to: &addr) { ptr in
                ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sa in
                    Darwin.bind(fd, sa, socklen_t(MemoryLayout<sockaddr_in>.size))
                }
            }
            guard bound == 0, Darwin.listen(fd, 32) == 0 else {
                Darwin.close(fd)
                return
            }
            var sin = sockaddr_in()
            var sinLen = socklen_t(MemoryLayout<sockaddr_in>.size)
            _ = withUnsafeMutablePointer(to: &sin) { ptr in
                ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sa in
                    Darwin.getsockname(fd, sa, &sinLen)
                }
            }
            let boundPort = UInt16(bigEndian: sin.sin_port)
            guard boundPort > 0 else {
                Darwin.close(fd)
                return
            }
            let flags = fcntl(fd, F_GETFL, 0)
            _ = fcntl(fd, F_SETFL, flags | O_NONBLOCK)

            self.listenFD = fd
            self.port = boundPort
            self.token = Self.newToken()
            self.baseURL = "http://127.0.0.1:\(boundPort)"
            self.started = true
            self.writeDescriptor()

            let src = DispatchSource.makeReadSource(fileDescriptor: fd, queue: serverQueue)
            src.setEventHandler { [weak self] in
                self?.acceptPending()
            }
            src.setCancelHandler {
                Darwin.close(fd)
            }
            src.resume()
            self.acceptSource = src
            NSLog("OpenAgents SessionControlBus listening on %@ (~/.openagents/session-bus.json)", self.baseURL)
        }
    }

    func stop() {
        serverQueue.sync {
            guard started else { return }
            started = false
            acceptSource?.cancel()
            acceptSource = nil
            listenFD = -1
            removeDescriptorIfOwned()
        }
    }

    func workerEnvironment(currentSessionId: String) -> [String: String] {
        var env: [String: String] = [
            "OA_CURRENT_SESSION_ID": currentSessionId,
            "OA_SESSION_BUS_MODE": "unbounded"
        ]
        if !baseURL.isEmpty && !token.isEmpty {
            env["OA_SESSION_BUS_URL"] = baseURL
            env["OA_SESSION_BUS_TOKEN"] = token
        }
        return env
    }

    // MARK: - Descriptor File (~/.openagents/session-bus.json, 0600)

    private static func newToken() -> String {
        var bytes = [UInt8](repeating: 0, count: 24)
        arc4random_buf(&bytes, bytes.count)
        return bytes.map { String(format: "%02x", $0) }.joined()
    }

    private static func tokensEqual(_ a: String, _ b: String) -> Bool {
        let x = Array(a.utf8), y = Array(b.utf8)
        guard !y.isEmpty else { return false }
        var diff = UInt8(x.count == y.count ? 0 : 1)
        for i in 0..<y.count { diff |= (i < x.count ? x[i] : 0) ^ y[i] }
        return diff == 0
    }

    private func writeDescriptor() {
        let file = Self.descriptorURL
        let doc: [String: Any] = [
            "api_version": 1,
            "bus_mode": "unbounded",
            "url": baseURL,
            "port": Int(port),
            "token": token,
            "pid": Int(getpid()),
            "started": Date().timeIntervalSince1970
        ]
        guard let data = try? JSONSerialization.data(withJSONObject: doc, options: [.sortedKeys, .prettyPrinted]) else { return }
        let fm = FileManager.default
        try? fm.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let tmp = file.deletingLastPathComponent().appendingPathComponent(".\(file.lastPathComponent).\(getpid())")
        try? fm.removeItem(at: tmp)
        guard fm.createFile(atPath: tmp.path, contents: data, attributes: [.posixPermissions: 0o600]) else { return }
        if Darwin.rename(tmp.path, file.path) != 0 {
            try? fm.removeItem(at: tmp)
        }
    }

    private func removeDescriptorIfOwned() {
        let file = Self.descriptorURL
        guard let data = try? Data(contentsOf: file),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let pid = obj["pid"] as? Int,
              pid == Int(getpid()) else { return }
        try? FileManager.default.removeItem(at: file)
    }

    // MARK: - Loopback HTTP Server

    private func acceptPending() {
        while listenFD >= 0 {
            var caddr = sockaddr_in()
            var clen = socklen_t(MemoryLayout<sockaddr_in>.size)
            let clientFD = withUnsafeMutablePointer(to: &caddr) { ptr in
                ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sa in
                    Darwin.accept(listenFD, sa, &clen)
                }
            }
            if clientFD < 0 { break }
            ioQueue.async { [weak self] in
                self?.handleClient(clientFD)
            }
        }
    }

    private func handleClient(_ fd: Int32) {
        defer { Darwin.close(fd) }
        var tv = timeval(tv_sec: 5, tv_usec: 0)
        setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))
        setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))

        var buf = Data()
        var tmp = [UInt8](repeating: 0, count: 8192)
        var headerEnd: Int? = nil
        var expectedBody = 0

        while buf.count < 1024 * 1024 {
            let n = Darwin.recv(fd, &tmp, tmp.count, 0)
            if n <= 0 { break }
            buf.append(contentsOf: tmp[0..<n])
            if headerEnd == nil, let range = buf.range(of: Data("\r\n\r\n".utf8)) {
                headerEnd = range.upperBound
                let headStr = String(decoding: buf[..<range.lowerBound], as: UTF8.self)
                for line in headStr.split(separator: "\r\n") {
                    let lower = line.lowercased()
                    if lower.hasPrefix("content-length:") {
                        expectedBody = Int(lower.dropFirst("content-length:".count).trimmingCharacters(in: .whitespaces)) ?? 0
                    }
                }
            }
            if let end = headerEnd, buf.count >= end + expectedBody { break }
        }
        guard let end = headerEnd else { return }
        let headStr = String(decoding: buf[..<(end - 4)], as: UTF8.self)
        let lines = headStr.components(separatedBy: "\r\n")
        guard let reqLine = lines.first else { return }
        let parts = reqLine.split(separator: " ")
        guard parts.count >= 2 else { return }
        let method = String(parts[0]).uppercased()
        let rawTarget = String(parts[1])
        let comps = URLComponents(string: "http://127.0.0.1" + rawTarget)
        let path = comps?.path ?? rawTarget
        var query: [String: String] = [:]
        for item in comps?.queryItems ?? [] {
            query[item.name] = item.value ?? ""
        }

        var suppliedToken = ""
        for line in lines.dropFirst() {
            guard let colon = line.firstIndex(of: ":") else { continue }
            let k = line[..<colon].trimmingCharacters(in: .whitespaces).lowercased()
            let v = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
            if k == "x-session-bus-token" || k == "x-foreman-token" {
                suppliedToken = v
            } else if k == "authorization", v.lowercased().hasPrefix("bearer ") {
                suppliedToken = String(v.dropFirst(7)).trimmingCharacters(in: .whitespaces)
            }
        }

        guard Self.tokensEqual(suppliedToken, token) else {
            writeHTTP(fd: fd, status: 401, body: ["ok": false, "error": "missing or invalid X-Session-Bus-Token"])
            return
        }

        let bodyData = buf.subdata(in: end..<min(buf.count, end + max(0, expectedBody)))
        let payload = (try? JSONSerialization.jsonObject(with: bodyData)) as? [String: Any] ?? [:]

        let (status, respBody) = routeRequest(method: method, path: path, query: query, payload: payload)
        writeHTTP(fd: fd, status: status, body: respBody)
    }

    private func writeHTTP(fd: Int32, status: Int, body: [String: Any]) {
        let jsonData = (try? JSONSerialization.data(withJSONObject: body, options: [])) ?? Data("{}".utf8)
        let reason: String
        switch status {
        case 200: reason = "OK"
        case 202: reason = "Accepted"
        case 400: reason = "Bad Request"
        case 401: reason = "Unauthorized"
        case 404: reason = "Not Found"
        default: reason = "Error"
        }
        let header = "HTTP/1.1 \(status) \(reason)\r\nContent-Type: application/json\r\nContent-Length: \(jsonData.count)\r\nConnection: close\r\n\r\n"
        var out = Data(header.utf8)
        out.append(jsonData)
        out.withUnsafeBytes { raw in
            guard let base = raw.baseAddress else { return }
            var sent = 0
            while sent < out.count {
                let n = Darwin.send(fd, base.advanced(by: sent), out.count - sent, 0)
                if n <= 0 { break }
                sent += n
            }
        }
    }

    // MARK: - Unified /v1/sessions* Router (Zero Tier Walls)

    private func routeRequest(method: String, path: String, query: [String: String], payload: [String: Any]) -> (Int, [String: Any]) {
        if method == "GET" && (path == "/v1" || path == "/v1/status") {
            let listed = listSessions(kindFilter: "all")
            let count = (listed["count"] as? Int) ?? 0
            return (200, [
                "ok": true,
                "api_version": 1,
                "bus_mode": "unbounded",
                "url": baseURL,
                "port": Int(port),
                "sessions_count": count
            ])
        }

        if (method == "GET" || method == "POST") && (path == "/v1/sessions" || path == "/v1/sessions/" || path == "/v1/sessions/list") {
            let kind = (query["kind"] ?? (payload["kind"] as? String) ?? "all").lowercased()
            return (200, listSessions(kindFilter: kind))
        }

        if method == "POST" && path == "/v1/sessions/read" {
            let sid = (payload["session_id"] as? String) ?? (payload["sessionId"] as? String) ?? (payload["id"] as? String) ?? ""
            let tail = (payload["tail"] as? Int) ?? 200
            return readSession(sessionId: sid, tail: tail)
        }

        if method == "POST" && path == "/v1/sessions/send" {
            let sid = (payload["session_id"] as? String) ?? (payload["sessionId"] as? String) ?? (payload["id"] as? String) ?? ""
            let prompt = (payload["prompt"] as? String) ?? (payload["text"] as? String) ?? ""
            let mode = (payload["mode"] as? String) ?? "prompt"
            let submit = (payload["submit"] as? Bool) ?? true
            return sendToSession(sessionId: sid, prompt: prompt, mode: mode, submit: submit)
        }

        if method == "POST" && path == "/v1/sessions/spawn" {
            let prompt = (payload["prompt"] as? String) ?? ""
            let title = (payload["title"] as? String) ?? ""
            let cwd = (payload["cwd"] as? String) ?? ""
            let harness = ((payload["harness"] as? String) ?? "openagents").lowercased()
            return spawnSession(prompt: prompt, title: title, cwd: cwd, harness: harness)
        }

        if method == "POST" && path == "/v1/sessions/stop" {
            let sid = (payload["session_id"] as? String) ?? (payload["sessionId"] as? String) ?? (payload["id"] as? String) ?? ""
            return stopSession(sessionId: sid)
        }

        if method == "POST" && path == "/v1/sessions/wait" {
            let ids = (payload["session_ids"] as? [String]) ?? ((payload["session_id"] as? String).map { [$0] } ?? [])
            let timeoutSec = max(0.5, min(120.0, (payload["timeout_seconds"] as? Double) ?? 30.0))
            return waitForSessions(ids: ids, timeoutSec: timeoutSec)
        }

        let prefix = "/v1/sessions/"
        if path.hasPrefix(prefix) {
            let rest = String(path.dropFirst(prefix.count))
            if let slash = rest.lastIndex(of: "/") {
                let rawID = String(rest[..<slash])
                let action = String(rest[rest.index(after: slash)...])
                let sid = rawID.removingPercentEncoding ?? rawID
                if action == "read" && (method == "GET" || method == "POST") {
                    let tail = Int(query["tail"] ?? "") ?? (payload["tail"] as? Int) ?? 200
                    return readSession(sessionId: sid, tail: tail)
                }
                if action == "send" && method == "POST" {
                    let prompt = (payload["prompt"] as? String) ?? (payload["text"] as? String) ?? ""
                    let mode = (payload["mode"] as? String) ?? "prompt"
                    let submit = (payload["submit"] as? Bool) ?? true
                    return sendToSession(sessionId: sid, prompt: prompt, mode: mode, submit: submit)
                }
                if action == "stop" && method == "POST" {
                    return stopSession(sessionId: sid)
                }
            }
        }

        return (404, ["ok": false, "error": "unknown sessions endpoint: \(method) \(path)"])
    }

    // MARK: - Direct Swift API (shared by HTTP bus and DesktopBridgeHost RPCs)

    func listSessions(kindFilter: String = "all") -> [String: Any] {
        var sessions: [[String: Any]] = []
        let desktopChats: [[String: Any]] = onMainSync {
            self.bridgeHost?.busDesktopSessions() ?? []
        }
        sessions.append(contentsOf: desktopChats)
        sessions.append(contentsOf: Self.scanTmuxSessions())
        sessions.append(contentsOf: Self.scanLocalHarnessSessions())
        for rs in Self.cachedRemoteSessions() {
            if let kind = rs["kind"] as? String, kind == "tui" || kind == "harness" {
                sessions.append(rs)
            }
        }

        let filtered = sessions.filter { item in
            if kindFilter.isEmpty || kindFilter == "all" { return true }
            return ((item["kind"] as? String) ?? "").lowercased() == kindFilter
        }
        let hostName = Host.current().localizedName ?? "This Mac"
        let activeCount = desktopChats.filter { ($0["status"] as? String) == "running" }.count
        let cpuCount = ProcessInfo.processInfo.processorCount
        let ramGb = Int((Double(ProcessInfo.processInfo.physicalMemory) / 1_073_741_824.0).rounded())
        #if arch(arm64)
        let gpuSummary = "Apple Silicon Metal (\(ramGb)GB)"
        #else
        let gpuSummary = "macOS (\(cpuCount)c)"
        #endif
        var machines: [[String: Any]] = [[
            "id": "local",
            "label": hostName,
            "host": "127.0.0.1",
            "platform": "macos",
            "online": true,
            "activeRuns": activeCount,
            "cpuCount": cpuCount,
            "ramGb": ramGb,
            "gpuSummary": gpuSummary
        ]]
        let remoteMachines = Self.cachedRemoteMachines()
        for rm in remoteMachines {
            if let rid = rm["id"] as? String, rid != "local" {
                machines.append(rm)
            }
        }
        Self.refreshRemoteMachinesInBackground()

        return [
            "ok": true,
            "busMode": "unbounded",
            "bus_mode": "unbounded",
            "updatedAtMs": Int64(Date().timeIntervalSince1970 * 1000.0),
            "count": filtered.count,
            "sessions": filtered,
            "machines": machines
        ]
    }

    func readSession(sessionId: String, tail: Int = 200) -> (Int, [String: Any]) {
        let sid = sessionId.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !sid.isEmpty else {
            return (400, ["ok": false, "sessionId": "", "output": "", "statusLabel": "Invalid", "running": false, "error": "sessionId is required"])
        }
        if sid.hasPrefix("remote:") {
            return Self.forwardRemoteControl(action: "read", payload: ["sessionId": sid, "tail": tail])
        }
        if sid.hasPrefix("local:tmux:") {
            let target = String(sid.dropFirst("local:tmux:".count))
            guard let tmux = Self.tmuxBinary else {
                return (503, ["ok": false, "sessionId": sid, "output": "", "statusLabel": "tmux unavailable", "running": false, "error": "tmux binary not found"])
            }
            let clamped = max(10, min(500, tail))
            let out = Self.runQuick(tmux, ["capture-pane", "-p", "-S", "-\(clamped)", "-t", target], timeout: 2.5)
            return (200, [
                "ok": true,
                "sessionId": sid,
                "output": out.isEmpty ? "(pane is empty)" : out,
                "statusLabel": "Live · tmux capture-pane",
                "running": true
            ])
        }
        if sid.hasPrefix("local:harness:") {
            if let r = sid.range(of: ":pid-") {
                let pid = String(sid[r.upperBound...])
                let psOut = Self.runQuick("/bin/ps", ["-p", pid, "-o", "pid=,tty=,stat=,%cpu=,%mem=,etime=,args="], timeout: 2.0)
                return (200, [
                    "ok": true,
                    "sessionId": sid,
                    "output": psOut.isEmpty ? "Process \(pid) is no longer running." : psOut,
                    "statusLabel": psOut.isEmpty ? "Exited" : "Live harness process (PID \(pid))",
                    "running": !psOut.isEmpty
                ])
            }
            return (200, ["ok": true, "sessionId": sid, "output": "External harness session \(sid)", "statusLabel": "Observed", "running": false])
        }
        let chatId = sid.hasPrefix("local:chat:") ? String(sid.dropFirst("local:chat:".count)) : sid
        let res: (ok: Bool, output: String, running: Bool) = onMainSync {
            self.bridgeHost?.busReadChat(id: chatId, tail: tail) ?? (false, "", false)
        }
        return (res.ok ? 200 : 404, [
            "ok": res.ok,
            "sessionId": sid,
            "output": res.output,
            "statusLabel": res.running ? "Live · Local agent running" : "Local Desktop chat",
            "running": res.running,
            "error": res.ok ? NSNull() : "Session not found: \(sid)"
        ])
    }

    func sendToSession(sessionId: String, prompt: String, mode: String = "prompt", submit: Bool = true) -> (Int, [String: Any]) {
        let sid = sessionId.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !sid.isEmpty, !prompt.isEmpty else {
            return (400, ["ok": false, "sessionId": sid, "error": "sessionId and prompt are required"])
        }
        if sid.hasPrefix("remote:") {
            return Self.forwardRemoteControl(action: "send", payload: [
                "sessionId": sid,
                "prompt": prompt,
                "mode": mode,
                "submit": submit
            ])
        }
        if sid.hasPrefix("local:tmux:") {
            let target = String(sid.dropFirst("local:tmux:".count))
            guard let tmux = Self.tmuxBinary else {
                return (503, ["ok": false, "sessionId": sid, "error": "tmux binary not found"])
            }
            if mode == "keys" {
                let keys = prompt.split(separator: " ").map(String.init)
                let ok = Self.runQuickStatus(tmux, ["send-keys", "-t", target] + (keys.isEmpty ? [prompt] : keys), timeout: 4.0)
                return (ok ? 200 : 400, ["ok": ok, "sessionId": sid, "status": ok ? "sent_keys" : "failed"])
            }
            let ok1 = Self.runQuickStatus(tmux, ["send-keys", "-t", target, "-l", "--", prompt], timeout: 4.0)
            let ok2 = !submit || Self.runQuickStatus(tmux, ["send-keys", "-t", target, "Enter"], timeout: 4.0)
            let ok = ok1 && ok2
            return (ok ? 200 : 400, ["ok": ok, "sessionId": sid, "status": ok ? "sent" : "failed"])
        }
        let chatId = sid.hasPrefix("local:chat:") ? String(sid.dropFirst("local:chat:".count)) : sid
        let sent: (ok: Bool, status: String) = onMainSync {
            self.bridgeHost?.busSendChat(id: chatId, prompt: prompt, mode: mode) ?? (false, "bridge unavailable")
        }
        return (sent.ok ? 200 : 404, ["ok": sent.ok, "sessionId": sid, "status": sent.status])
    }

    func spawnSession(prompt: String, title: String = "", cwd: String = "", harness: String = "openagents") -> (Int, [String: Any]) {
        if harness == "tmux" {
            guard let tmux = Self.tmuxBinary else {
                return (503, ["ok": false, "error": "tmux binary not found"])
            }
            let sessName = "oa-\(Int(Date().timeIntervalSince1970) % 100000)"
            var args = ["new-session", "-d", "-s", sessName]
            if !cwd.isEmpty { args.append(contentsOf: ["-c", cwd]) }
            let ok = Self.runQuickStatus(tmux, args, timeout: 4.0)
            guard ok else {
                return (500, ["ok": false, "error": "Failed to spawn tmux session"])
            }
            let target = "\(sessName):0.0"
            if !prompt.isEmpty {
                _ = Self.runQuickStatus(tmux, ["send-keys", "-t", target, "-l", "--", prompt], timeout: 4.0)
                _ = Self.runQuickStatus(tmux, ["send-keys", "-t", target, "Enter"], timeout: 4.0)
            }
            return (200, ["ok": true, "session_id": "local:tmux:\(target)", "kind": "tui"])
        }
        let spawned: (ok: Bool, chatId: String) = onMainSync {
            self.bridgeHost?.busSpawnChat(prompt: prompt, title: title, cwd: cwd) ?? (false, "")
        }
        return (spawned.ok ? 200 : 500, [
            "ok": spawned.ok,
            "session_id": "local:chat:\(spawned.chatId)",
            "chat_id": spawned.chatId,
            "kind": "desktop"
        ])
    }

    func stopSession(sessionId: String) -> (Int, [String: Any]) {
        let sid = sessionId.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !sid.isEmpty else {
            return (400, ["ok": false, "sessionId": "", "error": "sessionId is required"])
        }
        if sid.hasPrefix("remote:") {
            return Self.forwardRemoteControl(action: "stop", payload: ["sessionId": sid])
        }
        if sid.hasPrefix("local:tmux:") {
            let target = String(sid.dropFirst("local:tmux:".count))
            guard let tmux = Self.tmuxBinary else {
                return (503, ["ok": false, "sessionId": sid, "error": "tmux binary not found"])
            }
            let ok = Self.runQuickStatus(tmux, ["send-keys", "-t", target, "C-c"], timeout: 3.0)
            return (ok ? 200 : 400, ["ok": ok, "sessionId": sid, "status": ok ? "interrupted" : "failed"])
        }
        if sid.hasPrefix("local:harness:"), let r = sid.range(of: ":pid-"), let pid = Int32(String(sid[r.upperBound...])), pid > 1, pid != getpid() {
            let rc = Darwin.kill(pid, SIGINT)
            return (rc == 0 ? 200 : 400, ["ok": rc == 0, "sessionId": sid, "status": rc == 0 ? "interrupted" : "failed"])
        }
        let chatId = sid.hasPrefix("local:chat:") ? String(sid.dropFirst("local:chat:".count)) : sid
        onMainSync {
            self.bridgeHost?.busStopChat(id: chatId)
        }
        return (200, ["ok": true, "sessionId": sid, "status": "stopped"])
    }

    private func waitForSessions(ids: [String], timeoutSec: Double) -> (Int, [String: Any]) {
        let deadline = Date().addingTimeInterval(timeoutSec)
        let chatIds = ids.map { $0.hasPrefix("local:chat:") ? String($0.dropFirst("local:chat:".count)) : $0 }
        while Date() < deadline {
            let anyRunning: Bool = onMainSync {
                chatIds.contains { self.bridgeHost?.busIsChatRunning(id: $0) == true }
            }
            if !anyRunning {
                return (200, ["ok": true, "timed_out": false, "session_ids": ids])
            }
            Thread.sleep(forTimeInterval: 0.25)
        }
        return (200, ["ok": true, "timed_out": true, "session_ids": ids])
    }

    // MARK: - Local tmux & Harness Scanners (strictly explicit targets, zero global walks)

    private static func scanTmuxSessions() -> [[String: Any]] {
        guard let tmux = tmuxBinary else { return [] }
        let raw = runQuick(tmux, [
            "list-panes", "-a", "-F",
            "#{session_name}\t#{window_index}\t#{pane_index}\t#{pane_pid}\t#{pane_current_command}\t#{pane_current_path}\t#{pane_title}"
        ], timeout: 2.0)
        guard !raw.isEmpty else { return [] }
        let nowMs = Int64(Date().timeIntervalSince1970 * 1000.0)
        let plainShells: Set<String> = ["zsh", "bash", "sh", "fish", "dash", "login", "tmux"]
        var out: [[String: Any]] = []
        for line in raw.split(whereSeparator: \.isNewline) {
            let cols = line.split(separator: "\t", omittingEmptySubsequences: false).map(String.init)
            guard cols.count >= 6 else { continue }
            let target = "\(cols[0]):\(cols[1]).\(cols[2])"
            let pid = Int(cols[3]) ?? 0
            let cmd = cols[4]
            let cwd = cols[5]
            let ptitle = cols.count > 6 ? cols[6] : ""
            let base = URL(fileURLWithPath: cmd).lastPathComponent.lowercased()
            let st = (!base.isEmpty && !plainShells.contains(base)) ? "running" : "idle"
            out.append([
                "id": "local:tmux:\(target)",
                "kind": "tui",
                "harness": "tmux",
                "machineId": "local",
                "machineLabel": "This Mac",
                "title": cmd.isEmpty ? target : "\(target) · \(URL(fileURLWithPath: cmd).lastPathComponent)",
                "cwd": cwd,
                "branch": "",
                "status": st,
                "updatedAtMs": nowMs,
                "pid": pid,
                "preview": ptitle.isEmpty ? cwd : ptitle,
                "commandable": true
            ])
        }
        return out
    }

    private static func scanLocalHarnessSessions() -> [[String: Any]] {
        let raw = runQuick("/bin/ps", ["-eo", "pid=,tty=,comm=,args="], timeout: 2.0)
        guard !raw.isEmpty else { return [] }
        let nowMs = Int64(Date().timeIntervalSince1970 * 1000.0)
        let myPid = Int(getpid())
        var out: [[String: Any]] = []
        for line in raw.split(whereSeparator: \.isNewline) {
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            let parts = trimmed.split(maxSplits: 3, whereSeparator: \.isWhitespace).map(String.init)
            guard parts.count >= 3, let pid = Int(parts[0]), pid > 1, pid != myPid else { continue }
            let tty = parts[1]
            let comm = URL(fileURLWithPath: parts[2]).lastPathComponent.lowercased()
            let args = parts.count > 3 ? parts[3] : comm
            if args.contains("--worker") || args.contains("claudeworker") || args.contains("oa-worker") { continue }
            let harness: String?
            if comm == "claude" || args.contains("/claude ") { harness = "claude" }
            else if comm == "codex" || args.contains("/codex ") { harness = "codex" }
            else if comm == "agy" || args.contains("antigravity") { harness = "antigravity" }
            else if comm == "cursor" { harness = "cursor" }
            else { harness = nil }
            guard let h = harness else { continue }
            out.append([
                "id": "local:harness:\(h):pid-\(pid)",
                "kind": "harness",
                "harness": h,
                "machineId": "local",
                "machineLabel": "This Mac",
                "title": "\(h) · \(tty == "??" ? "pid \(pid)" : tty)",
                "cwd": "",
                "branch": "",
                "status": "running",
                "updatedAtMs": nowMs,
                "pid": pid,
                "preview": String(args.prefix(120)),
                "commandable": true
            ])
            if out.count >= 24 { break }
        }
        return out
    }

    private static func runQuick(_ path: String, _ args: [String], timeout: TimeInterval) -> String {
        let p = Process()
        let out = Pipe()
        p.executableURL = URL(fileURLWithPath: path)
        p.arguments = args
        p.standardOutput = out
        p.standardError = FileHandle.nullDevice
        p.standardInput = FileHandle.nullDevice
        var env = ProcessInfo.processInfo.environment
        env["SSH_CONNECTION"] = "1"
        env["BROWSER"] = "/usr/bin/true"
        p.environment = env
        do { try p.run() } catch { return "" }
        let killer = DispatchWorkItem { if p.isRunning { p.terminate() } }
        DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + timeout, execute: killer)
        let data = out.fileHandleForReading.readDataToEndOfFile()
        p.waitUntilExit()
        killer.cancel()
        guard p.terminationStatus == 0 else { return "" }
        return String(decoding: data.prefix(256 * 1024), as: UTF8.self)
    }

    private static func runQuickStatus(_ path: String, _ args: [String], timeout: TimeInterval) -> Bool {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: path)
        p.arguments = args
        p.standardOutput = FileHandle.nullDevice
        p.standardError = FileHandle.nullDevice
        p.standardInput = FileHandle.nullDevice
        var env = ProcessInfo.processInfo.environment
        env["SSH_CONNECTION"] = "1"
        env["BROWSER"] = "/usr/bin/true"
        p.environment = env
        do { try p.run() } catch { return false }
        let killer = DispatchWorkItem { if p.isRunning { p.terminate() } }
        DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + timeout, execute: killer)
        p.waitUntilExit()
        killer.cancel()
        return p.terminationStatus == 0
    }

    private func onMainSync<T>(_ work: () -> T) -> T {
        if Thread.isMainThread { return work() }
        return DispatchQueue.main.sync(execute: work)
    }

    // MARK: - Remote Fleet Cache (OpenAgents Cloud /api/v1/control/sessions)

    private static let remoteLock = NSLock()
    private static var remoteMachinesCache: [[String: Any]] = []
    private static var remoteSessionsCache: [[String: Any]] = []
    private static var lastRemoteFetchAt: TimeInterval = 0
    private static var remoteFetchInFlight = false

    private static func cachedRemoteMachines() -> [[String: Any]] {
        remoteLock.lock()
        defer { remoteLock.unlock() }
        return remoteMachinesCache
    }

    private static func cachedRemoteSessions() -> [[String: Any]] {
        remoteLock.lock()
        defer { remoteLock.unlock() }
        return remoteSessionsCache
    }

    private static func forwardRemoteControl(action: String, payload: [String: Any]) -> (Int, [String: Any]) {
        guard let token = MacAccount.shared.store.load()?.access, !token.isEmpty else {
            return (401, ["ok": false, "error": "Sign in to OpenAgents Cloud to command remote machines."])
        }
        let base = (ProcessInfo.processInfo.environment["OA_API_BASE"] ?? "https://openagents.com")
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard let url = URL(string: "\(base)/api/v1/control/sessions/\(action)"),
              let body = try? JSONSerialization.data(withJSONObject: payload)
        else {
            return (400, ["ok": false, "error": "Invalid remote control request"])
        }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.timeoutInterval = 10.0
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        req.httpBody = body
        let sem = DispatchSemaphore(value: 0)
        var status = 502
        var result: [String: Any] = ["ok": false, "error": "Remote control request timed out"]
        URLSession.shared.dataTask(with: req) { data, resp, err in
            defer { sem.signal() }
            if let http = resp as? HTTPURLResponse { status = http.statusCode }
            if let data, let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                result = obj
            } else if let err {
                result = ["ok": false, "error": err.localizedDescription]
            }
        }.resume()
        _ = sem.wait(timeout: .now() + 10.5)
        return (status, result)
    }

    private static func refreshRemoteMachinesInBackground() {
        let now = Date().timeIntervalSince1970
        remoteLock.lock()
        if remoteFetchInFlight || (now - lastRemoteFetchAt) < 15.0 {
            remoteLock.unlock()
            return
        }
        remoteFetchInFlight = true
        lastRemoteFetchAt = now
        remoteLock.unlock()

        guard let token = MacAccount.shared.store.load()?.access, !token.isEmpty else {
            remoteLock.lock()
            remoteFetchInFlight = false
            remoteLock.unlock()
            return
        }
        let base = (ProcessInfo.processInfo.environment["OA_API_BASE"] ?? "https://openagents.com")
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard let url = URL(string: "\(base)/api/v1/control/sessions") else {
            remoteLock.lock()
            remoteFetchInFlight = false
            remoteLock.unlock()
            return
        }
        var req = URLRequest(url: url)
        req.httpMethod = "GET"
        req.timeoutInterval = 5.0
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        URLSession.shared.dataTask(with: req) { data, resp, _ in
            defer {
                remoteLock.lock()
                remoteFetchInFlight = false
                remoteLock.unlock()
            }
            guard let http = resp as? HTTPURLResponse,
                  (200..<300).contains(http.statusCode),
                  let data,
                  let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
            else { return }
            let machines = (obj["machines"] as? [[String: Any]]) ?? []
            let sessions = (obj["sessions"] as? [[String: Any]]) ?? []
            remoteLock.lock()
            remoteMachinesCache = machines
            remoteSessionsCache = sessions
            remoteLock.unlock()
            DispatchQueue.main.async {
                SessionControlBus.shared.bridgeHost?.onPushEvent?("introspect.updated", [:])
            }
        }.resume()
    }
}
