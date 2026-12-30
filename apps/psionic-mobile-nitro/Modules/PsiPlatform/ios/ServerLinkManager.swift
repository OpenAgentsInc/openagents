internal import CoreFoundation
internal import Darwin
internal import Foundation
internal import Network
internal import PsiPlatformCoax
internal import Security
internal import UIKit

private final class NoRedirectSessionDelegate: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }
}

/// Thread-safe rotating `URLSession` pool (`OPC-20`) that creates every `URLSessionDataTask`
/// while holding the same lock that guards `finishTasksAndInvalidate()`.
///
/// This makes it structurally impossible for a detached probe or concurrent request to invoke
/// `dataTask(with:)` on an already-invalidated `URLSession` (which throws an uncaught ObjC
/// `NSGenericException` inside `-[__NSURLSessionLocal taskForClassInfo:]` -> `SIGABRT`).
final class RotatingUrlSessionPool: @unchecked Sendable {
    private final class TaskCancellationBox: @unchecked Sendable {
        private let lock = NSLock()
        private var task: URLSessionDataTask?
        private var cancelled = false

        func attach(_ task: URLSessionDataTask) {
            lock.lock()
            self.task = task
            let shouldCancel = cancelled
            lock.unlock()
            if shouldCancel {
                task.cancel()
            }
        }

        func cancel() {
            lock.lock()
            cancelled = true
            let currentTask = task
            lock.unlock()
            currentTask?.cancel()
        }
    }

    private let lock = NSLock()
    private let factory: @Sendable () -> URLSession
    private let rotatable: Bool
    private var current: URLSession

    init(
        fixedSession: URLSession? = nil,
        factory: @escaping @Sendable () -> URLSession
    ) {
        self.factory = factory
        if let fixedSession {
            self.rotatable = false
            self.current = fixedSession
        } else {
            self.rotatable = true
            self.current = factory()
        }
    }

    func rotate() {
        guard rotatable else { return }
        lock.lock()
        let old = current
        current = factory()
        lock.unlock()
        // Crucial OPC-20 invariant: drain already-created in-flight tasks gracefully;
        // because every `dataTask(with:)` is created under `lock` before swap, no caller
        // can ever create a new task on `old` after `finishTasksAndInvalidate()`.
        old.finishTasksAndInvalidate()
    }

    func data(for request: URLRequest) async throws -> (Data, URLResponse) {
        if Task.isCancelled {
            throw CancellationError()
        }
        let box = TaskCancellationBox()
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                self.lock.lock()
                let session = self.current
                let task = session.dataTask(with: request) { data, response, error in
                    if let error {
                        continuation.resume(throwing: error)
                    } else if let response {
                        continuation.resume(returning: (data ?? Data(), response))
                    } else {
                        continuation.resume(throwing: URLError(.unknown))
                    }
                }
                self.lock.unlock()
                box.attach(task)
                task.resume()
            }
        } onCancel: {
            box.cancel()
        }
    }
}

private final class SseStreamDelegate: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    let streamId: String
    let hostId: String
    let onFrame: @Sendable ([String: Any]) -> Void
    private var lineBuffer = Data()
    private var currentEvent = "message"
    private var currentId = ""
    private var currentDataLines: [String] = []
    private var opened = false
    private var watchdogTask: Task<Void, Never>?
    weak var task: URLSessionDataTask?

    init(
        streamId: String,
        hostId: String,
        onFrame: @escaping @Sendable ([String: Any]) -> Void
    ) {
        self.streamId = streamId
        self.hostId = hostId
        self.onFrame = onFrame
        super.init()
        armWatchdog(seconds: 6.0)
    }

    func cancelWatchdog() {
        watchdogTask?.cancel()
        watchdogTask = nil
    }

    private func armWatchdog(seconds: Double) {
        watchdogTask?.cancel()
        let sid = streamId
        let hid = hostId
        let emit = onFrame
        watchdogTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
            guard !Task.isCancelled else { return }
            self?.task?.cancel()
            emit([
                "streamId": sid,
                "hostId": hid,
                "kind": "error",
                "error": "SSE stream watchdog timeout"
            ])
        }
    }

    func urlSession(
        _ session: URLSession,
        dataTask: URLSessionDataTask,
        didReceive response: URLResponse,
        completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
    ) {
        if let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) {
            opened = true
            armWatchdog(seconds: 45.0)
            onFrame([
                "streamId": streamId,
                "hostId": hostId,
                "kind": "open"
            ])
            completionHandler(.allow)
        } else {
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            cancelWatchdog()
            onFrame([
                "streamId": streamId,
                "hostId": hostId,
                "kind": "error",
                "error": "SSE HTTP \(status)"
            ])
            completionHandler(.cancel)
        }
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        armWatchdog(seconds: 45.0)
        lineBuffer.append(data)
        while let nlRange = lineBuffer.firstRange(of: Data([0x0A])) {
            var lineData = lineBuffer.subdata(in: 0..<nlRange.lowerBound)
            lineBuffer.removeSubrange(0..<nlRange.upperBound)
            if lineData.last == 0x0D {
                lineData.removeLast()
            }
            let line = String(data: lineData, encoding: .utf8) ?? ""
            processLine(line)
        }
    }

    private func processLine(_ line: String) {
        if line.isEmpty {
            if !currentDataLines.isEmpty {
                let payload = currentDataLines.joined(separator: "\n")
                var frame: [String: Any] = [
                    "streamId": streamId,
                    "hostId": hostId,
                    "kind": "event",
                    "eventType": currentEvent,
                    "data": payload
                ]
                if !currentId.isEmpty {
                    frame["lastEventId"] = currentId
                }
                onFrame(frame)
            }
            currentEvent = "message"
            currentDataLines.removeAll(keepingCapacity: true)
            return
        }
        if line.hasPrefix(":") {
            // Heartbeat comment; watchdog already refreshed
            return
        }
        if line.hasPrefix("event:") {
            currentEvent = String(line.dropFirst(6)).trimmingCharacters(in: .whitespaces)
        } else if line.hasPrefix("id:") {
            currentId = String(line.dropFirst(3)).trimmingCharacters(in: .whitespaces)
        } else if line.hasPrefix("data:") {
            var val = String(line.dropFirst(5))
            if val.hasPrefix(" ") {
                val.removeFirst()
            }
            currentDataLines.append(val)
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        cancelWatchdog()
        if let error, (error as NSError).code != NSURLErrorCancelled {
            onFrame([
                "streamId": streamId,
                "hostId": hostId,
                "kind": "error",
                "error": error.localizedDescription
            ])
        } else if opened {
            onFrame([
                "streamId": streamId,
                "hostId": hostId,
                "kind": "closed"
            ])
        }
    }
}

struct RuntimeHostState: Sendable {
    var activeUrl: String?
    var activeRouteKind: String?
    var rttMs: Int?
    var reachability: String
    var lastError: String?
}

struct DiscoveredLanHostRecord: Equatable, Sendable {
    let serverId: String
    let hostName: String
    let version: String
    let host: String
    let port: Int
    let url: String

    func toDictionary() -> [String: Any] {
        [
            "serverId": serverId,
            "hostName": hostName,
            "version": version,
            "host": host,
            "port": port,
            "url": url
        ]
    }
}

/// Native `ServerLink` multi-address racer (`3.5 s`), `utun*`-aware rotating `URLSession`
/// pool (`finishTasksAndInvalidate`), SSE multiplexer, and 2-stage `ConnectionDoctor`.
final class ServerLinkManager: @unchecked Sendable {
    static let shared = ServerLinkManager()

    private let vault: KeychainHostVault
    private let monitor = NWPathMonitor()
    private let monitorQueue = DispatchQueue(label: "com.openagents.psioniccode.netmonitor")
    private let sessionPool: RotatingUrlSessionPool
    private let noRedirectDelegate = NoRedirectSessionDelegate()
    private let stateLock = NSLock()
    private var runtimeStates: [String: RuntimeHostState] = [:]
    private var activeStreams: [String: (session: URLSession, delegate: SseStreamDelegate, task: URLSessionDataTask)] = [:]
    private var _networkType: String = "wifi"
    private var _vpnActive: Bool = false
    private var lastUtunSignature: String = ""
    private var _onSseFrame: (@Sendable ([String: Any]) -> Void)?
    private var _onNetworkChange: (@Sendable ([String: Any]) -> Void)?

    var lanDiscoveryOverride: (@Sendable (Int) async -> [DiscoveredLanHostRecord])?

    var networkType: String {
        stateLock.withLock { _networkType }
    }

    var vpnActive: Bool {
        stateLock.withLock { _vpnActive }
    }

    var onSseFrame: (@Sendable ([String: Any]) -> Void)? {
        get { stateLock.withLock { _onSseFrame } }
        set { stateLock.withLock { _onSseFrame = newValue } }
    }

    var onNetworkChange: (@Sendable ([String: Any]) -> Void)? {
        get { stateLock.withLock { _onNetworkChange } }
        set { stateLock.withLock { _onNetworkChange = newValue } }
    }

    init(
        vault: KeychainHostVault = .shared,
        customUrlSession: URLSession? = nil,
        startMonitoring: Bool = true
    ) {
        self.vault = vault
        let delegate = noRedirectDelegate
        self.sessionPool = RotatingUrlSessionPool(fixedSession: customUrlSession) {
            Self.makeRotatingSession(delegate: delegate)
        }
        let initialUtun = Self.scanUtunInterfacesSignature()
        self.lastUtunSignature = initialUtun
        self._vpnActive = !initialUtun.isEmpty
        if startMonitoring {
            startPathMonitoring()
        }
    }

    private static func makeRotatingSession(delegate: URLSessionTaskDelegate) -> URLSession {
        let cfg = URLSessionConfiguration.ephemeral
        cfg.timeoutIntervalForRequest = 12.0
        cfg.timeoutIntervalForResource = 300.0
        cfg.waitsForConnectivity = false
        cfg.requestCachePolicy = .reloadIgnoringLocalCacheData
        return URLSession(configuration: cfg, delegate: delegate, delegateQueue: nil)
    }

    private func rotateSocketPool() {
        sessionPool.rotate()
    }

    private func startPathMonitoring() {
        monitor.pathUpdateHandler = { [weak self] path in
            guard let self else { return }
            let netKind: String
            if path.status != .satisfied {
                netKind = "offline"
            } else if path.usesInterfaceType(.wifi) {
                netKind = "wifi"
            } else if path.usesInterfaceType(.cellular) {
                netKind = "cellular"
            } else if path.usesInterfaceType(.wiredEthernet) {
                netKind = "wired"
            } else {
                netKind = "other"
            }
            let utunSig = Self.scanUtunInterfacesSignature()
            let (changed, vpnNow, netCallback): (Bool, Bool, (@Sendable ([String: Any]) -> Void)?) =
                self.stateLock.withLock {
                    let didChange = netKind != self._networkType || utunSig != self.lastUtunSignature
                    self._networkType = netKind
                    self.lastUtunSignature = utunSig
                    self._vpnActive = !utunSig.isEmpty
                    return (didChange, self._vpnActive, self._onNetworkChange)
                }
            if changed {
                self.rotateSocketPool()
                netCallback?([
                    "networkType": netKind,
                    "vpnActive": vpnNow
                ])
                Task {
                    _ = await self.raceHosts(targetHostId: nil)
                }
            }
        }
        monitor.start(queue: monitorQueue)
    }

    private static func resolveDeviceName(_ explicit: String?) async -> String {
        if let explicit, !explicit.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return sanitizeHostLabel(explicit)
        }
        let name = await MainActor.run { UIDevice.current.name }
        return sanitizeHostLabel(name)
    }

    /// Scans active POSIX `utun*` / `ipsec*` interfaces so split-tunnel Tailscale/WireGuard
    /// transitions trigger immediate `URLSession` pool rotation (`OPC-20`).
    static func scanUtunInterfacesSignature() -> String {
        var ifaddr: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&ifaddr) == 0, let first = ifaddr else { return "" }
        defer { freeifaddrs(first) }

        var names = Set<String>()
        var ptr: UnsafeMutablePointer<ifaddrs>? = first
        while let cur = ptr {
            let flags = Int32(cur.pointee.ifa_flags)
            let isUp = (flags & IFF_UP) != 0 && (flags & IFF_RUNNING) != 0
            if isUp, let cName = cur.pointee.ifa_name {
                let name = String(cString: cName)
                if name.hasPrefix("utun") || name.hasPrefix("ipsec") || name.hasPrefix("ppp") {
                    if let addr = cur.pointee.ifa_addr,
                       addr.pointee.sa_family == UInt8(AF_INET) || addr.pointee.sa_family == UInt8(AF_INET6)
                    {
                        names.insert(name)
                    }
                }
            }
            ptr = cur.pointee.ifa_next
        }
        return names.sorted().joined(separator: ",")
    }

    static func sanitizeHostLabel(_ raw: String) -> String {
        let strippedScalars = raw.unicodeScalars.filter { s in
            let v = s.value
            if v < 32 || (v >= 0x7F && v <= 0x9F) { return false }
            if v == 0x061C || v == 0x200E || v == 0x200F { return false }
            if (v >= 0x202A && v <= 0x202E) || (v >= 0x2066 && v <= 0x2069) { return false }
            return true
        }
        var candidate = String(String.UnicodeScalarView(strippedScalars))
            .trimmingCharacters(in: .whitespacesAndNewlines)
        if candidate.count > 64 {
            candidate = String(candidate.prefix(64))
        }
        if candidate.isEmpty {
            candidate = "Psionic Host"
        }
        let clean = candidate.withCString { psi_pmc_label_is_clean($0) }
        return clean ? candidate : "Psionic Host"
    }

    static func classifyRouteKind(_ rawUrl: String) -> String {
        guard let url = URL(string: rawUrl), let host = url.host?.lowercased() else {
            return "custom"
        }
        if host.hasSuffix(".ts.net") || host.hasPrefix("100.") {
            return "tailscale"
        }
        if host.contains(".tunnel.") || host.hasSuffix(".opentunnel.xyz") {
            return "blind_tunnel"
        }
        if host == "127.0.0.1" || host == "localhost" || host.hasSuffix(".local")
            || host.hasPrefix("192.168.") || host.hasPrefix("10.") || host.hasPrefix("172.")
        {
            return "lan"
        }
        return "custom"
    }

    private static let ed25519SpkiPrefix: [UInt8] = [
        0x30, 0x2A, 0x30, 0x05, 0x06, 0x03, 0x2B, 0x65, 0x70, 0x03, 0x21, 0x00
    ]

    static func decodeBase64Url(_ raw: String) -> Data? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty,
              trimmed.unicodeScalars.allSatisfy({
                  ($0.value >= 0x30 && $0.value <= 0x39)
                      || ($0.value >= 0x41 && $0.value <= 0x5A)
                      || ($0.value >= 0x61 && $0.value <= 0x7A)
                      || $0.value == 0x2D || $0.value == 0x5F || $0.value == 0x3D
              })
        else { return nil }
        var b64 = trimmed
            .replacingOccurrences(of: "-", with: "+")
            .replacingOccurrences(of: "_", with: "/")
            .replacingOccurrences(of: "=", with: "")
        let rem = b64.count % 4
        if rem == 1 { return nil }
        if rem > 0 {
            b64 += String(repeating: "=", count: 4 - rem)
        }
        return Data(base64Encoded: b64)
    }

    static func extractEd25519Raw32(_ spkiOrRawB64Url: String) -> [UInt8]? {
        guard let data = decodeBase64Url(spkiOrRawB64Url) else { return nil }
        let bytes = [UInt8](data)
        if bytes.count == 44 && Array(bytes.prefix(12)) == ed25519SpkiPrefix {
            return Array(bytes[12..<44])
        }
        if bytes.count == 32 {
            return bytes
        }
        return nil
    }

    static func mintChallengeNonce() -> String {
        var bytes = [UInt8](repeating: 0, count: 18)
        _ = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        return Data(bytes).base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    static func verifyHostProofHeader(
        routeKind: String,
        pinnedHostKey: String?,
        expectedServerId: String,
        actualServerId: String,
        expectedChallenge: String,
        hostProofHeader: String?,
        nowUnixSec: Int64 = Int64(Date().timeIntervalSince1970)
    ) -> Bool {
        let routeIsRemote = (routeKind == "blind_tunnel" || routeKind == "custom")
        let serverMatches = !expectedServerId.isEmpty && actualServerId == expectedServerId
        let trimmedPinned = pinnedHostKey?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let hasPinnedKey = !trimmedPinned.isEmpty
        if !routeIsRemote && !hasPinnedKey {
            return psi_pmc_verify_host_proof(false, false, nil, 0, nil, 0, nil, 0, serverMatches, 0)
        }
        let pkBytes = hasPinnedKey ? (extractEd25519Raw32(trimmedPinned) ?? []) : []
        let rawProof = hostProofHeader?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let parts = rawProof.split(separator: ".", omittingEmptySubsequences: false).map(String.init)
        guard parts.count == 3,
              let tsSec = Int64(parts[0]),
              tsSec > 0,
              parts[1] == expectedChallenge,
              let sigData = decodeBase64Url(parts[2])
        else {
            return pkBytes.withUnsafeBufferPointer { pkPtr in
                psi_pmc_verify_host_proof(
                    routeIsRemote,
                    hasPinnedKey,
                    pkPtr.baseAddress,
                    Int64(pkBytes.count),
                    nil,
                    0,
                    nil,
                    0,
                    serverMatches,
                    0
                )
            }
        }
        let (proofAgeSec, overflow) = nowUnixSec.subtractingReportingOverflow(tsSec)
        guard !overflow else {
            return false
        }
        let msgBytes = [UInt8]("psionic-host-proof-v1:\(actualServerId):\(tsSec):\(expectedChallenge)".utf8)
        let sigBytes = [UInt8](sigData)
        return pkBytes.withUnsafeBufferPointer { pkPtr in
            msgBytes.withUnsafeBufferPointer { msgPtr in
                sigBytes.withUnsafeBufferPointer { sigPtr in
                    psi_pmc_verify_host_proof(
                        routeIsRemote,
                        hasPinnedKey,
                        pkPtr.baseAddress,
                        Int64(pkBytes.count),
                        msgPtr.baseAddress,
                        Int64(msgBytes.count),
                        sigPtr.baseAddress,
                        Int64(sigBytes.count),
                        serverMatches,
                        proofAgeSec
                    )
                }
            }
        }
    }

    func listHostSummaries() -> [[String: Any]] {
        let stored = vault.loadHosts()
        let statesSnapshot = stateLock.withLock { runtimeStates }
        return stored.map { serializeSummary($0, runtimeState: statesSnapshot[$0.hostId]) }
    }

    private func serializeSummary(_ host: StoredPairedHost, runtimeState rt: RuntimeHostState?) -> [String: Any] {
        var dict: [String: Any] = [
            "hostId": host.hostId,
            "displayName": host.displayName,
            "authority": host.authority,
            "platform": host.platform,
            "version": host.version,
            "deviceId": host.deviceId,
            "expiresAt": host.expiresAt,
            "reachability": rt?.reachability ?? "offline",
            "candidateUrls": host.candidateUrls.map { ["kind": $0.kind, "url": $0.url] }
        ]
        if let activeUrl = rt?.activeUrl {
            dict["activeUrl"] = activeUrl
        }
        if let activeKind = rt?.activeRouteKind {
            dict["activeRouteKind"] = activeKind
        }
        if let rtt = rt?.rttMs {
            dict["rttMs"] = rtt
        }
        if let seen = host.lastSeenAt {
            dict["lastSeenAt"] = seen
        }
        if let err = rt?.lastError {
            dict["lastError"] = err
        }
        return dict
    }

    func previewPairInput(rawInput: String) async throws -> [String: Any] {
        let trimmed = rawInput.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, let parsed = URLComponents(string: trimmed) else {
            throw NSError(domain: "PsionicPair", code: 400, userInfo: [
                NSLocalizedDescriptionKey: "Enter a valid psioniccode://pair link or connect URL."
            ])
        }

        let scheme = (parsed.scheme ?? "").lowercased()
        if scheme == "psioniccode" || scheme == "psionic" || scheme == "openagents" {
            let items = parsed.queryItems ?? []
            let code = items.first(where: { $0.name == "c" || $0.name == "code" })?.value ?? ""
            let confirm = items.first(where: { $0.name == "cc" || $0.name == "confirm" })?.value
            let rawHostKey = items.first(where: { $0.name == "hk" || $0.name == "hostKey" })?.value?
                .trimmingCharacters(in: .whitespacesAndNewlines)
            if let rawHostKey, !rawHostKey.isEmpty, Self.extractEd25519Raw32(rawHostKey) == nil {
                throw NSError(domain: "PsionicPair", code: 400, userInfo: [
                    NSLocalizedDescriptionKey: "Invalid host identity public key in pairing link."
                ])
            }
            let rawName = (items.first(where: { $0.name == "n" || $0.name == "name" })?.value ?? "Psionic Host")
                .replacingOccurrences(of: "+", with: " ")
            var rawUrls = items.filter {
                $0.name == "u" || $0.name == "url" || $0.name == "relay"
            }.compactMap(\.value)
            if let csv = items.first(where: { $0.name == "urls" })?.value {
                rawUrls.append(contentsOf: csv.split(separator: ",").map(String.init))
            }
            let admittedUrls = rawUrls.filter { u in
                u.withCString { psi_pmc_admit_candidate_url($0) }
            }
            guard !code.isEmpty, let primaryUrl = admittedUrls.first,
                  let primaryParsed = URL(string: primaryUrl)
            else {
                throw NSError(domain: "PsionicPair", code: 400, userInfo: [
                    NSLocalizedDescriptionKey: "Pairing link is missing a valid host URL or code."
                ])
            }
            let authority = primaryParsed.port.map { "\(primaryParsed.host ?? ""):\($0)" }
                ?? (primaryParsed.host ?? primaryUrl)
            let sanitizedName = Self.sanitizeHostLabel(rawName)
            var out: [String: Any] = [
                "rawInput": trimmed,
                "authority": authority,
                "sanitizedName": sanitizedName,
                "code": code,
                "redeemUrl": primaryUrl,
                "candidateUrls": admittedUrls.map { ["kind": Self.classifyRouteKind($0), "url": $0] }
            ]
            if let confirm, !confirm.isEmpty {
                out["confirmationCode"] = confirm
            }
            if let rawHostKey, !rawHostKey.isEmpty {
                out["hostPublicKeySpki"] = rawHostKey
            }
            return out
        }

        if scheme == "http" || scheme == "https" {
            guard let host = parsed.host, !host.isEmpty else {
                throw NSError(domain: "PsionicPair", code: 400, userInfo: [
                    NSLocalizedDescriptionKey: "URL is missing a hostname."
                ])
            }
            let baseOrigin = parsed.port.map { "\(scheme)://\(host):\($0)" } ?? "\(scheme)://\(host)"
            guard baseOrigin.withCString({ psi_pmc_admit_candidate_url($0) }) else {
                throw NSError(domain: "PsionicPair", code: 400, userInfo: [
                    NSLocalizedDescriptionKey: "Candidate host URL rejected by security policy."
                ])
            }
            var code = ""
            if parsed.path.hasPrefix("/auth/connect/") {
                code = String(parsed.path.dropFirst("/auth/connect/".count))
            } else if let frag = parsed.fragment, frag.hasPrefix("pair=") {
                code = String(frag.dropFirst("pair=".count))
            } else if let qCode = parsed.queryItems?.first(where: { $0.name == "code" || $0.name == "c" })?.value {
                code = qCode
            }
            code = code.removingPercentEncoding ?? code
            guard !code.isEmpty else {
                throw NSError(domain: "PsionicPair", code: 400, userInfo: [
                    NSLocalizedDescriptionKey: "Connect URL does not contain a pairing code."
                ])
            }

            let authority = parsed.port.map { "\(host):\($0)" } ?? host
            var sanitizedName = Self.sanitizeHostLabel(host)
            var candidateUrls: [[String: String]] = [
                ["kind": Self.classifyRouteKind(baseOrigin), "url": baseOrigin]
            ]
            var confirmationCode: String?
            var hostPublicKeySpki: String?

            // Non-consuming JSON preview probe (`X-Psionic-Redeem: 1`)
            if let probeUrl = URL(string: "\(baseOrigin)/auth/connect/\(code.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? code)") {
                var req = URLRequest(url: probeUrl)
                req.httpMethod = "GET"
                req.timeoutInterval = 3.5
                req.setValue("application/json", forHTTPHeaderField: "Accept")
                req.setValue("1", forHTTPHeaderField: "X-Psionic-Redeem")
                if let (data, resp) = try? await sessionPool.data(for: req),
                   let http = resp as? HTTPURLResponse,
                   http.statusCode == 200,
                   let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
                {
                    if let hn = json["hostName"] as? String {
                        sanitizedName = Self.sanitizeHostLabel(hn)
                    }
                    if let cc = json["confirmationCode"] as? String {
                        confirmationCode = cc
                    }
                    if let hk = (json["hostPublicKeySpki"] as? String)?
                        .trimmingCharacters(in: .whitespacesAndNewlines),
                       !hk.isEmpty,
                       Self.extractEd25519Raw32(hk) != nil
                    {
                        hostPublicKeySpki = hk
                    }
                    if let cands = json["candidateUrls"] as? [[String: Any]] {
                        let parsedCands: [[String: String]] = cands.compactMap { c in
                            guard let u = c["url"] as? String,
                                  u.withCString({ psi_pmc_admit_candidate_url($0) })
                            else { return nil }
                            let k = (c["kind"] as? String) ?? Self.classifyRouteKind(u)
                            return ["kind": k, "url": u]
                        }
                        if !parsedCands.isEmpty {
                            candidateUrls = parsedCands
                        }
                    }
                }
            }

            var out: [String: Any] = [
                "rawInput": trimmed,
                "authority": authority,
                "sanitizedName": sanitizedName,
                "code": code,
                "redeemUrl": baseOrigin,
                "candidateUrls": candidateUrls
            ]
            if let confirmationCode {
                out["confirmationCode"] = confirmationCode
            }
            if let hostPublicKeySpki {
                out["hostPublicKeySpki"] = hostPublicKeySpki
            }
            return out
        }

        throw NSError(domain: "PsionicPair", code: 400, userInfo: [
            NSLocalizedDescriptionKey: "Unsupported pairing link scheme '\(scheme)'."
        ])
    }

    func redeemPair(rawInput: String, deviceName: String?) async throws -> [String: Any] {
        let preview = try await previewPairInput(rawInput: rawInput)
        guard let code = preview["code"] as? String,
              let cands = preview["candidateUrls"] as? [[String: String]],
              !cands.isEmpty
        else {
            throw NSError(domain: "PsionicPair", code: 400, userInfo: [
                NSLocalizedDescriptionKey: "Invalid pairing preview parameters."
            ])
        }

        let effectiveDevice = await Self.resolveDeviceName(deviceName)
        var lastErr: Error?
        var redeemedJson: [String: Any]?
        var winningRedeemBase = cands[0]["url"] ?? ""

        for cand in cands {
            guard let base = cand["url"],
                  let redeemUrl = URL(string: "\(base)/api/pair/redeem")
            else { continue }
            var req = URLRequest(url: redeemUrl)
            req.httpMethod = "POST"
            req.timeoutInterval = 5.0
            req.setValue("application/json", forHTTPHeaderField: "Accept")
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            let bodyObj: [String: Any] = [
                "code": code,
                "deviceName": effectiveDevice
            ]
            req.httpBody = try? JSONSerialization.data(withJSONObject: bodyObj)
            do {
                let (data, resp) = try await sessionPool.data(for: req)
                guard let http = resp as? HTTPURLResponse else { continue }
                let parsed = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
                if http.statusCode == 200, let parsed {
                    redeemedJson = parsed
                    winningRedeemBase = base
                    break
                } else {
                    let msg = (parsed?["message"] as? String) ?? "Pairing failed (HTTP \(http.statusCode))"
                    lastErr = NSError(domain: "PsionicPair", code: http.statusCode, userInfo: [
                        NSLocalizedDescriptionKey: msg
                    ])
                    if http.statusCode == 409 || http.statusCode == 410 {
                        break
                    }
                }
            } catch {
                lastErr = error
            }
        }

        guard let json = redeemedJson else {
            throw lastErr ?? NSError(domain: "PsionicPair", code: 502, userInfo: [
                NSLocalizedDescriptionKey: "Could not reach computer to redeem pairing code."
            ])
        }

        return try await persistRedeemedHostRecord(
            json: json,
            winningRedeemBase: winningRedeemBase,
            uriPinnedKey: preview["hostPublicKeySpki"] as? String
        )
    }

    // MARK: - Zero-Code Same-Owner Tailnet Auto-Discovery & Auto-Pair

    private static let rememberedEndpointsDefaultsKey = "psionic.rememberedHostEndpoints"

    func recordRememberedEndpoints(from candidates: [CandidateUrlRecord]) {
        let defaults = UserDefaults.standard
        var existing = defaults.stringArray(forKey: Self.rememberedEndpointsDefaultsKey) ?? []
        var changed = false
        for cand in candidates {
            let clean = cand.url.trimmingCharacters(in: .whitespacesAndNewlines)
                .replacingOccurrences(of: "/+$", with: "", options: .regularExpression)
            guard !clean.isEmpty, (cand.kind == "tailscale" || cand.kind == "lan") else { continue }
            guard clean.withCString({ psi_pmc_admit_candidate_url($0) }) else { continue }
            if let idx = existing.firstIndex(of: clean) {
                existing.remove(at: idx)
            }
            if cand.kind == "tailscale" {
                existing.insert(clean, at: 0)
            } else {
                existing.append(clean)
            }
            changed = true
        }
        if changed {
            defaults.set(Array(existing.prefix(16)), forKey: Self.rememberedEndpointsDefaultsKey)
        }
    }

    func loadRememberedTailnetEndpoints() -> [String] {
        let all = UserDefaults.standard.stringArray(forKey: Self.rememberedEndpointsDefaultsKey) ?? []
        return all.filter { Self.classifyRouteKind($0) == "tailscale" }
    }

    func probeTailnetStatus(
        baseUrl: String,
        timeoutMs: Int = 1800
    ) async -> (hostId: String, hostName: String, version: String, tailnetUrls: [String], tailnetAdmitted: Bool, refused: String?)? {
        let clean = baseUrl.trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: "/+$", with: "", options: .regularExpression)
        guard let url = URL(string: "\(clean)/auth/tailnet-status") else { return nil }
        var req = URLRequest(url: url)
        req.httpMethod = "GET"
        req.timeoutInterval = Double(max(600, timeoutMs)) / 1000.0
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        guard let (data, resp) = try? await sessionPool.data(for: req),
              let http = resp as? HTTPURLResponse,
              http.statusCode == 200,
              let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let hostId = json["hostId"] as? String, !hostId.isEmpty
        else { return nil }
        let hostName = Self.sanitizeHostLabel((json["hostName"] as? String) ?? "Mac")
        let version = (json["version"] as? String) ?? "0.7.0"
        let tailnetUrls = (json["tailnetUrls"] as? [String]) ?? []
        let admitted = (json["tailnetAdmitted"] as? Bool) ?? false
        let refused = json["refused"] as? String
        let cands = tailnetUrls.map { CandidateUrlRecord(kind: "tailscale", url: $0) }
        if !cands.isEmpty {
            recordRememberedEndpoints(from: cands)
        }
        return (hostId, hostName, version, tailnetUrls, admitted, refused)
    }

    func tryTailnetPair(baseUrl: String, deviceName: String?) async -> (host: [String: Any]?, refused: String?) {
        let clean = baseUrl.trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: "/+$", with: "", options: .regularExpression)
        guard clean.withCString({ psi_pmc_admit_candidate_url($0) }),
              let url = URL(string: "\(clean)/auth/tailnet-pair")
        else {
            return (nil, "invalid_url")
        }
        let effectiveDevice = await Self.resolveDeviceName(deviceName)
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.timeoutInterval = 4.5
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try? JSONSerialization.data(withJSONObject: ["deviceName": effectiveDevice])
        do {
            let (data, resp) = try await sessionPool.data(for: req)
            guard let http = resp as? HTTPURLResponse else { return (nil, "unreachable") }
            let parsed = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
            if http.statusCode == 200, let json = parsed {
                let saved = try await persistRedeemedHostRecord(
                    json: json,
                    winningRedeemBase: clean,
                    uriPinnedKey: nil
                )
                return (saved, nil)
            }
            return (nil, (parsed?["refused"] as? String) ?? "http_\(http.statusCode)")
        } catch {
            return (nil, "unreachable")
        }
    }

    func autoDiscoverTailnetAndLanHosts(
        timeoutMs: Int = 1800
    ) async -> [(record: DiscoveredLanHostRecord, tailnetUrls: [String], tailnetAdmitted: Bool)] {
        let remembered = loadRememberedTailnetEndpoints()
        let lanHosts = await discoverLanHosts(timeoutMs: timeoutMs)

        var byId: [String: (record: DiscoveredLanHostRecord, tailnetUrls: [String], tailnetAdmitted: Bool)] = [:]
        await withTaskGroup(of: (DiscoveredLanHostRecord, [String], Bool)?.self) { group in
            for url in remembered {
                group.addTask {
                    guard let st = await self.probeTailnetStatus(baseUrl: url, timeoutMs: 1500) else { return nil }
                    let parsed = URL(string: url)
                    let hostStr = parsed?.host ?? url
                    let portInt = parsed?.port ?? 49375
                    let rec = DiscoveredLanHostRecord(
                        serverId: st.hostId,
                        hostName: st.hostName,
                        version: st.version,
                        host: hostStr,
                        port: portInt,
                        url: url
                    )
                    return (rec, st.tailnetUrls.isEmpty ? [url] : st.tailnetUrls, st.tailnetAdmitted)
                }
            }
            for lh in lanHosts {
                group.addTask {
                    if let st = await self.probeTailnetStatus(baseUrl: lh.url, timeoutMs: 1200) {
                        return (lh, st.tailnetUrls, st.tailnetAdmitted)
                    }
                    return (lh, [], false)
                }
            }
            for await item in group {
                guard let (rec, tsUrls, admitted) = item else { continue }
                if let existing = byId[rec.serverId] {
                    let mergedTs = Array(Set(existing.tailnetUrls + tsUrls)).sorted()
                    let bestAdmitted = existing.tailnetAdmitted || admitted
                    let bestRec = (admitted && !existing.tailnetAdmitted) ? rec : existing.record
                    byId[rec.serverId] = (bestRec, mergedTs, bestAdmitted)
                } else {
                    byId[rec.serverId] = (rec, tsUrls, admitted)
                }
            }
        }

        // If any LAN host revealed new tailnet URLs, verify admission over the tailnet URL directly!
        for (sid, entry) in Array(byId) where !entry.tailnetAdmitted && !entry.tailnetUrls.isEmpty {
            for tsUrl in entry.tailnetUrls {
                if let st = await probeTailnetStatus(baseUrl: tsUrl, timeoutMs: 1400), st.tailnetAdmitted {
                    byId[sid] = (entry.record, entry.tailnetUrls, true)
                    break
                }
            }
        }

        return Array(byId.values).sorted { lhs, rhs in
            if lhs.tailnetAdmitted != rhs.tailnetAdmitted { return lhs.tailnetAdmitted }
            return lhs.record.hostName.localizedCaseInsensitiveCompare(rhs.record.hostName) == .orderedAscending
        }
    }

    private func persistRedeemedHostRecord(
        json: [String: Any],
        winningRedeemBase: String,
        uriPinnedKey: String?
    ) async throws -> [String: Any] {
        guard let serverId = json["serverId"] as? String,
              let sessionToken = json["sessionToken"] as? String,
              let deviceId = json["deviceId"] as? String
        else {
            throw NSError(domain: "PsionicPair", code: 502, userInfo: [
                NSLocalizedDescriptionKey: "Host returned an incomplete pairing response."
            ])
        }

        let hostName = Self.sanitizeHostLabel((json["hostName"] as? String) ?? "Psionic Host")
        let platform = (json["platform"] as? String) ?? "darwin"
        let version = (json["version"] as? String) ?? "0.6.0"
        let expiresAt = (json["expiresAt"] as? String) ?? ""
        var savedCands: [CandidateUrlRecord] = []
        if let rawServerCands = json["candidateUrls"] as? [[String: Any]] {
            for item in rawServerCands {
                if let u = item["url"] as? String,
                   u.withCString({ psi_pmc_admit_candidate_url($0) })
                {
                    let k = (item["kind"] as? String) ?? Self.classifyRouteKind(u)
                    if !savedCands.contains(where: { $0.url == u }) {
                        savedCands.append(CandidateUrlRecord(kind: k, url: u))
                    }
                }
            }
        }
        if !savedCands.contains(where: { $0.url == winningRedeemBase }) {
            savedCands.insert(
                CandidateUrlRecord(kind: Self.classifyRouteKind(winningRedeemBase), url: winningRedeemBase),
                at: 0
            )
        }

        let trimmedUriKey = uriPinnedKey?.trimmingCharacters(in: .whitespacesAndNewlines)
        let serverHostKey = (json["hostPublicKeySpki"] as? String)?
            .trimmingCharacters(in: .whitespacesAndNewlines)
        if let trimmedUriKey, !trimmedUriKey.isEmpty,
           let serverHostKey, !serverHostKey.isEmpty,
           trimmedUriKey != serverHostKey
        {
            throw NSError(domain: "PsionicPair", code: 403, userInfo: [
                NSLocalizedDescriptionKey: "Host identity key mismatch during pairing."
            ])
        }
        let resolvedPinnedKey: String?
        if let trimmedUriKey, !trimmedUriKey.isEmpty {
            resolvedPinnedKey = trimmedUriKey
        } else if let serverHostKey, !serverHostKey.isEmpty {
            guard Self.extractEd25519Raw32(serverHostKey) != nil else {
                throw NSError(domain: "PsionicPair", code: 400, userInfo: [
                    NSLocalizedDescriptionKey: "Host returned an invalid identity public key."
                ])
            }
            resolvedPinnedKey = serverHostKey
        } else {
            resolvedPinnedKey = nil
        }

        let authorityUrl = URL(string: winningRedeemBase)
        let authority = authorityUrl?.port.map { "\(authorityUrl?.host ?? ""):\($0)" }
            ?? (authorityUrl?.host ?? winningRedeemBase)

        let record = StoredPairedHost(
            hostId: serverId,
            displayName: hostName,
            authority: authority,
            platform: platform,
            version: version,
            deviceId: deviceId,
            sessionToken: sessionToken,
            expiresAt: expiresAt,
            candidateUrls: savedCands,
            lastSeenAt: ISO8601DateFormatter().string(from: Date()),
            pinnedHostKey: resolvedPinnedKey
        )
        vault.upsertHost(record)
        recordRememberedEndpoints(from: savedCands)
        let racedState = await raceSingleHost(record)
        if let optInOrigin = vault.getPushOptInRelayOrigin()?.trimmingCharacters(in: .whitespacesAndNewlines),
           !optInOrigin.isEmpty,
           let cached = vault.getCachedPushDeviceToken()
        {
            await rotatePushDeviceTokenIfOptedIn(
                apnsDeviceTokenHex: cached.tokenHex,
                apnsEnv: cached.env
            )
        }
        return serializeSummary(vault.getHost(id: serverId) ?? record, runtimeState: racedState)
    }

    func removeHost(hostId: String) {
        vault.removeHost(id: hostId)
        let streamsToCancel: [(session: URLSession, delegate: SseStreamDelegate, task: URLSessionDataTask)] =
            stateLock.withLock {
                runtimeStates.removeValue(forKey: hostId)
                var removed: [(URLSession, SseStreamDelegate, URLSessionDataTask)] = []
                for (sid, entry) in activeStreams where entry.delegate.hostId == hostId {
                    activeStreams.removeValue(forKey: sid)
                    removed.append(entry)
                }
                return removed
            }
        for entry in streamsToCancel {
            entry.delegate.cancelWatchdog()
            entry.task.cancel()
            entry.session.finishTasksAndInvalidate()
        }
    }

    func raceHosts(targetHostId: String?) async -> [[String: Any]] {
        let all = vault.loadHosts()
        let targets = targetHostId.map { id in all.filter { $0.hostId == id } } ?? all
        await withTaskGroup(of: Void.self) { group in
            for host in targets {
                group.addTask {
                    _ = await self.raceSingleHost(host)
                }
            }
        }
        return listHostSummaries()
    }

    /// Concurrent `3.5 s` multi-address race (`ServerLink.race`), arbitrated by
    /// `#authority` Coax `psi_pmc_should_replace_winner`.
    func raceSingleHost(_ host: StoredPairedHost) async -> RuntimeHostState {
        let pool = self.sessionPool
        struct ProbeResult: Sendable {
            let url: String
            let kind: String
            let authed: Bool
            let serverMatches: Bool
            let rttMs: Int
            let statusCode: Int
            let errorMessage: String?
        }

        @Sendable func probeCandidate(_ cand: CandidateUrlRecord) async -> ProbeResult {
            guard let healthUrl = URL(string: "\(cand.url)/api/health") else {
                return ProbeResult(
                    url: cand.url,
                    kind: cand.kind,
                    authed: false,
                    serverMatches: false,
                    rttMs: 9999,
                    statusCode: 0,
                    errorMessage: "Malformed URL"
                )
            }
            let routeIsRemote = (cand.kind == "blind_tunnel" || cand.kind == "custom")
            let hasPinnedKey = !(host.pinnedHostKey?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true)
            if routeIsRemote && !hasPinnedKey {
                return ProbeResult(
                    url: cand.url,
                    kind: cand.kind,
                    authed: false,
                    serverMatches: false,
                    rttMs: 0,
                    statusCode: 0,
                    errorMessage: "Missing pinned host key for remote route"
                )
            }
            let t0 = CFAbsoluteTimeGetCurrent()
            if routeIsRemote || hasPinnedKey {
                // Zero-bearer cryptographic preflight: verify Ed25519 X-Psionic-Host-Proof BEFORE
                // ever transmitting `Authorization: Bearer pss1.*` over the wire.
                let preflightChallenge = Self.mintChallengeNonce()
                var preflightReq = URLRequest(url: healthUrl)
                preflightReq.httpMethod = "GET"
                preflightReq.timeoutInterval = 3.5
                preflightReq.setValue("application/json", forHTTPHeaderField: "Accept")
                preflightReq.setValue(preflightChallenge, forHTTPHeaderField: "X-Psionic-Challenge")
                do {
                    let (preData, preResp) = try await pool.data(for: preflightReq)
                    let preRtt = max(0, Int(((CFAbsoluteTimeGetCurrent() - t0) * 1000.0).rounded()))
                    guard let preHttp = preResp as? HTTPURLResponse else {
                        return ProbeResult(
                            url: cand.url,
                            kind: cand.kind,
                            authed: false,
                            serverMatches: false,
                            rttMs: preRtt,
                            statusCode: 0,
                            errorMessage: "Non-HTTP response"
                        )
                    }
                    let headerServerId = preHttp.value(forHTTPHeaderField: "X-Psionic-Server-Id")?
                        .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                    let bodyServerId: String = {
                        guard preHttp.statusCode == 200,
                              let json = (try? JSONSerialization.jsonObject(with: preData)) as? [String: Any],
                              let sid = json["id"] as? String
                        else { return "" }
                        return sid
                    }()
                    let preflightServerId = !headerServerId.isEmpty ? headerServerId : bodyServerId
                    let preflightOk = Self.verifyHostProofHeader(
                        routeKind: cand.kind,
                        pinnedHostKey: host.pinnedHostKey,
                        expectedServerId: host.hostId,
                        actualServerId: preflightServerId,
                        expectedChallenge: preflightChallenge,
                        hostProofHeader: preHttp.value(forHTTPHeaderField: "X-Psionic-Host-Proof")
                    )
                    if !preflightOk {
                        return ProbeResult(
                            url: cand.url,
                            kind: cand.kind,
                            authed: false,
                            serverMatches: false,
                            rttMs: preRtt,
                            statusCode: 0,
                            errorMessage: "Host identity proof failed"
                        )
                    }
                } catch {
                    let preRtt = max(0, Int(((CFAbsoluteTimeGetCurrent() - t0) * 1000.0).rounded()))
                    return ProbeResult(
                        url: cand.url,
                        kind: cand.kind,
                        authed: false,
                        serverMatches: false,
                        rttMs: preRtt,
                        statusCode: 0,
                        errorMessage: error.localizedDescription
                    )
                }
            }
            let challenge = Self.mintChallengeNonce()
            var req = URLRequest(url: healthUrl)
            req.httpMethod = "GET"
            req.timeoutInterval = 3.5
            req.setValue("Bearer \(host.sessionToken)", forHTTPHeaderField: "Authorization")
            req.setValue("application/json", forHTTPHeaderField: "Accept")
            req.setValue(challenge, forHTTPHeaderField: "X-Psionic-Challenge")
            do {
                let (data, resp) = try await pool.data(for: req)
                let rtt = max(0, Int(((CFAbsoluteTimeGetCurrent() - t0) * 1000.0).rounded()))
                guard let http = resp as? HTTPURLResponse else {
                    return ProbeResult(
                        url: cand.url,
                        kind: cand.kind,
                        authed: false,
                        serverMatches: false,
                        rttMs: rtt,
                        statusCode: 0,
                        errorMessage: "Non-HTTP response"
                    )
                }
                if http.statusCode == 200,
                   let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
                   let remoteId = json["id"] as? String
                {
                    let proofHeader = http.value(forHTTPHeaderField: "X-Psionic-Host-Proof")
                    let proofOk = Self.verifyHostProofHeader(
                        routeKind: cand.kind,
                        pinnedHostKey: host.pinnedHostKey,
                        expectedServerId: host.hostId,
                        actualServerId: remoteId,
                        expectedChallenge: challenge,
                        hostProofHeader: proofHeader
                    )
                    return ProbeResult(
                        url: cand.url,
                        kind: cand.kind,
                        authed: !remoteId.isEmpty && proofOk,
                        serverMatches: remoteId == host.hostId,
                        rttMs: rtt,
                        statusCode: 200,
                        errorMessage: proofOk ? nil : "Host identity proof failed"
                    )
                }
                return ProbeResult(
                    url: cand.url,
                    kind: cand.kind,
                    authed: false,
                    serverMatches: false,
                    rttMs: rtt,
                    statusCode: http.statusCode,
                    errorMessage: "HTTP \(http.statusCode)"
                )
            } catch {
                let rtt = max(0, Int(((CFAbsoluteTimeGetCurrent() - t0) * 1000.0).rounded()))
                return ProbeResult(
                    url: cand.url,
                    kind: cand.kind,
                    authed: false,
                    serverMatches: false,
                    rttMs: rtt,
                    statusCode: 0,
                    errorMessage: error.localizedDescription
                )
            }
        }

        let onCellularOnly = (self.networkType == "cellular")
        let raceCandidates: [CandidateUrlRecord] = host.candidateUrls.filter { cand in
            // mDNS `.local` hostnames never resolve on cellular 5G/LTE and can stall URLSession DNS >15s.
            if onCellularOnly,
               let parsedHost = URL(string: cand.url)?.host?.lowercased(),
               parsedHost.hasSuffix(".local")
            {
                return false
            }
            return true
        }
        let effectiveCandidates = raceCandidates.isEmpty ? host.candidateUrls : raceCandidates

        // Hard 3.5s wall-clock ceiling with immediate return on first authenticated winner so a
        // stalled LAN/mDNS probe on cellular can NEVER block `hosts.race` into a 15s bridge timeout.
        final class RaceCollector: @unchecked Sendable {
            private let lock = NSLock()
            private var results: [ProbeResult] = []
            private var resumed = false
            private let total: Int
            private let finish: ([ProbeResult]) -> Void

            init(total: Int, finish: @escaping ([ProbeResult]) -> Void) {
                self.total = total
                self.finish = finish
            }

            func record(_ probe: ProbeResult) {
                var toDeliver: [ProbeResult]?
                lock.lock()
                if !resumed {
                    results.append(probe)
                    let isAuthedWinner = probe.authed && probe.serverMatches
                    if isAuthedWinner || results.count >= total {
                        resumed = true
                        toDeliver = results
                    }
                }
                lock.unlock()
                if let delivered = toDeliver {
                    finish(delivered)
                }
            }

            func expire() {
                var toDeliver: [ProbeResult]?
                lock.lock()
                if !resumed {
                    resumed = true
                    toDeliver = results
                }
                lock.unlock()
                if let delivered = toDeliver {
                    finish(delivered)
                }
            }
        }

        var probes: [ProbeResult] = await withCheckedContinuation { continuation in
            if effectiveCandidates.isEmpty {
                continuation.resume(returning: [])
                return
            }
            let collector = RaceCollector(total: effectiveCandidates.count) { collected in
                continuation.resume(returning: collected)
            }
            for cand in effectiveCandidates {
                Task.detached(priority: .userInitiated) {
                    let result = await probeCandidate(cand)
                    collector.record(result)
                }
            }
            DispatchQueue.global(qos: .userInitiated).asyncAfter(deadline: .now() + 3.5) {
                collector.expire()
            }
        }

        var winner: ProbeResult?
        for p in probes {
            let shouldReplace = psi_pmc_should_replace_winner(
                winner != nil,
                Int64(winner?.rttMs ?? 0),
                p.authed,
                p.serverMatches,
                Int64(p.rttMs)
            )
            if shouldReplace {
                winner = p
            }
        }

        var recoveredMdnsUrl: String?
        let initialAuthExpired = probes.contains(where: { $0.statusCode == 401 || $0.statusCode == 403 })
        if winner == nil && !initialAuthExpired && !onCellularOnly {
            // DHCP IP/port-change recovery (#15048): query `_psionic._tcp` for TXT `sid == host.hostId`,
            // admit via `psi_pmc_admit_candidate_url`, and enforce authenticated `/api/health`
            // + `psi_pmc_should_replace_winner` (`cand_authed && cand_server_match`).
            let discovered = await discoverLanHosts(timeoutMs: 900)
            let matching = discovered.filter { item in
                item.serverId == host.hostId
                    && item.url.withCString { psi_pmc_admit_candidate_url($0) }
                    && !host.candidateUrls.contains(where: { $0.url == item.url })
            }
            for item in matching {
                let mdnsProbe = await probeCandidate(CandidateUrlRecord(kind: "lan", url: item.url))
                probes.append(mdnsProbe)
                let shouldReplace = psi_pmc_should_replace_winner(
                    winner != nil,
                    Int64(winner?.rttMs ?? 0),
                    mdnsProbe.authed,
                    mdnsProbe.serverMatches,
                    Int64(mdnsProbe.rttMs)
                )
                if shouldReplace {
                    winner = mdnsProbe
                    recoveredMdnsUrl = item.url
                }
            }
        }

        if let win = winner {
            var updated = host
            if let freshLan = recoveredMdnsUrl {
                var nextCands = [CandidateUrlRecord(kind: "lan", url: freshLan)]
                for existing in updated.candidateUrls where existing.url != freshLan {
                    if nextCands.count < 8 {
                        nextCands.append(existing)
                    }
                }
                updated.candidateUrls = nextCands
                if let u = URL(string: freshLan) {
                    updated.authority = u.port.map { "\(u.host ?? ""):\($0)" } ?? (u.host ?? freshLan)
                }
            }
            updated.lastSeenAt = ISO8601DateFormatter().string(from: Date())
            vault.upsertHost(updated)
            let state = RuntimeHostState(
                activeUrl: win.url,
                activeRouteKind: win.kind,
                rttMs: win.rttMs,
                reachability: "connected",
                lastError: nil
            )
            stateLock.withLock { runtimeStates[host.hostId] = state }
            return state
        }

        let state = RuntimeHostState(
            activeUrl: nil,
            activeRouteKind: nil,
            rttMs: nil,
            reachability: initialAuthExpired ? "auth_expired" : "offline",
            lastError: probes.first?.errorMessage
        )
        stateLock.withLock { runtimeStates[host.hostId] = state }
        return state
    }

    func resolvePreviewTicketUrl(hostId: String, rawTicketUrl: String) async throws -> URL {
        let trimmed = rawTicketUrl.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            throw NSError(domain: "PsionicPreview", code: 400, userInfo: [
                NSLocalizedDescriptionKey: "Preview ticket URL is empty."
            ])
        }
        if trimmed.hasPrefix("http://") || trimmed.hasPrefix("https://") {
            guard trimmed.withCString({ psi_pmc_admit_candidate_url($0) }),
                  let url = URL(string: trimmed)
            else {
                throw NSError(domain: "PsionicPreview", code: 400, userInfo: [
                    NSLocalizedDescriptionKey: "Invalid preview URL."
                ])
            }
            return url
        }
        guard trimmed.hasPrefix("/"), !trimmed.hasPrefix("//") else {
            throw NSError(domain: "PsionicPreview", code: 400, userInfo: [
                NSLocalizedDescriptionKey: "Preview ticket path must start with '/'."
            ])
        }
        guard let host = vault.getHost(id: hostId) else {
            throw NSError(domain: "PsionicPreview", code: 404, userInfo: [
                NSLocalizedDescriptionKey: "Unknown paired computer '\(hostId)'."
            ])
        }
        var baseUrl = stateLock.withLock { runtimeStates[hostId]?.activeUrl }
        if baseUrl == nil {
            baseUrl = await raceSingleHost(host).activeUrl
        }
        guard let resolvedBase = baseUrl,
              let finalUrl = URL(string: "\(resolvedBase)\(trimmed)")
        else {
            throw NSError(domain: "PsionicPreview", code: 503, userInfo: [
                NSLocalizedDescriptionKey: "\(host.displayName) is offline."
            ])
        }
        return finalUrl
    }

    private static func extractResponseHeaders(_ response: URLResponse) -> [String: String] {
        guard let http = response as? HTTPURLResponse else { return [:] }
        var headers: [String: String] = [:]
        for (key, value) in http.allHeaderFields {
            headers[String(describing: key).lowercased()] = String(describing: value)
        }
        return headers
    }

    func performAuthenticatedRequestDetailed(
        hostId: String,
        method: String,
        path: String,
        query: [String: String]?,
        body: String?,
        timeoutMs: Int?
    ) async throws -> (status: Int, headers: [String: String], body: String, routeUrl: String) {
        if hostId == "__cloud__" {
            let normalizedPath = path.hasPrefix("/") ? path : "/\(path)"
            guard normalizedPath.hasPrefix("/api/") else {
                throw NSError(domain: "PsionicTransport", code: 400, userInfo: [
                    NSLocalizedDescriptionKey: "Cloud transport only permits /api/* paths."
                ])
            }
            let cloudVault = vault.loadCloudVault()
            let rawOrigin = cloudVault?.origin.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            let baseOrigin = (rawOrigin.isEmpty ? "https://openagents.com" : rawOrigin)
                .trimmingCharacters(in: CharacterSet(charactersIn: "/"))
            guard var comps = URLComponents(string: "\(baseOrigin)\(normalizedPath)") else {
                throw NSError(domain: "PsionicTransport", code: 400, userInfo: [
                    NSLocalizedDescriptionKey: "Invalid Cloud request path."
                ])
            }
            var bearerOverride: String?
            if let query, !query.isEmpty {
                var items: [URLQueryItem] = []
                for (k, v) in query {
                    if k == "__bearerOverride" {
                        bearerOverride = v
                    } else {
                        items.append(URLQueryItem(name: k, value: v))
                    }
                }
                if !items.isEmpty {
                    comps.queryItems = items
                }
            }
            guard let finalUrl = comps.url else {
                throw NSError(domain: "PsionicTransport", code: 400, userInfo: [
                    NSLocalizedDescriptionKey: "Malformed Cloud request URL."
                ])
            }
            var req = URLRequest(url: finalUrl)
            req.httpMethod = method
            req.timeoutInterval = Double(max(2_000, timeoutMs ?? 30_000)) / 1000.0
            req.setValue("application/json", forHTTPHeaderField: "Accept")
            let effectiveToken = (bearerOverride ?? cloudVault?.accessToken ?? "")
                .trimmingCharacters(in: .whitespacesAndNewlines)
            if !effectiveToken.isEmpty {
                req.setValue("Bearer \(effectiveToken)", forHTTPHeaderField: "Authorization")
            }
            if let body {
                req.setValue("application/json", forHTTPHeaderField: "Content-Type")
                req.httpBody = Data(body.utf8)
            }
            let (data, resp) = try await self.sessionPool.data(for: req)
            let status = (resp as? HTTPURLResponse)?.statusCode ?? 0
            return (
                status,
                Self.extractResponseHeaders(resp),
                String(data: data, encoding: .utf8) ?? "",
                baseOrigin
            )
        }

        guard let host = vault.getHost(id: hostId) else {
            throw NSError(domain: "PsionicTransport", code: 404, userInfo: [
                NSLocalizedDescriptionKey: "Unknown paired computer '\(hostId)'."
            ])
        }

        var baseUrl = stateLock.withLock { runtimeStates[hostId]?.activeUrl }
        if baseUrl == nil {
            let raced = await raceSingleHost(host)
            baseUrl = raced.activeUrl
        }
        guard let resolvedBase = baseUrl else {
            throw NSError(domain: "PsionicTransport", code: 503, userInfo: [
                NSLocalizedDescriptionKey: "\(host.displayName) is offline."
            ])
        }

        let executeOnce = { (base: String) async throws -> (Int, [String: String], String, String) in
            let normalizedPath = path.hasPrefix("/") ? path : "/\(path)"
            guard var comps = URLComponents(string: "\(base)\(normalizedPath)") else {
                throw NSError(domain: "PsionicTransport", code: 400, userInfo: [
                    NSLocalizedDescriptionKey: "Invalid request path."
                ])
            }
            if let query, !query.isEmpty {
                comps.queryItems = query.map { URLQueryItem(name: $0.key, value: $0.value) }
            }
            guard let finalUrl = comps.url else {
                throw NSError(domain: "PsionicTransport", code: 400, userInfo: [
                    NSLocalizedDescriptionKey: "Malformed request URL."
                ])
            }
            var req = URLRequest(url: finalUrl)
            req.httpMethod = method
            req.timeoutInterval = Double(max(2_000, timeoutMs ?? 15_000)) / 1000.0
            req.setValue("Bearer \(host.sessionToken)", forHTTPHeaderField: "Authorization")
            req.setValue("application/json", forHTTPHeaderField: "Accept")
            if let body {
                req.setValue("application/json", forHTTPHeaderField: "Content-Type")
                req.httpBody = Data(body.utf8)
            }
            let (data, resp) = try await self.sessionPool.data(for: req)
            let status = (resp as? HTTPURLResponse)?.statusCode ?? 0
            return (
                status,
                Self.extractResponseHeaders(resp),
                String(data: data, encoding: .utf8) ?? "",
                base
            )
        }

        do {
            return try await executeOnce(resolvedBase)
        } catch {
            // Re-race candidate URLs once on radio drop and retry idempotent GETs
            let reraced = await raceSingleHost(host)
            if method.uppercased() == "GET", let newBase = reraced.activeUrl, newBase != resolvedBase {
                return try await executeOnce(newBase)
            }
            throw error
        }
    }

    func performAuthenticatedRequest(
        hostId: String,
        method: String,
        path: String,
        query: [String: String]?,
        body: String?,
        timeoutMs: Int?
    ) async throws -> (status: Int, body: String) {
        let detailed = try await performAuthenticatedRequestDetailed(
            hostId: hostId,
            method: method,
            path: path,
            query: query,
            body: body,
            timeoutMs: timeoutMs
        )
        return (detailed.status, detailed.body)
    }

    /// Settles a background lock-screen push approval (`ALLOW_ONCE`, `DENY`, or `INLINE_REPLY`),
    /// treating `409 ApprovalAlreadySettledError` as an idempotent success (`#15036`).
    func settlePushApproval(
        hostId: String,
        sessionId: String,
        approvalId: String,
        decision: String,
        inlineReplyText: String? = nil
    ) async throws -> (settled: Bool, alreadySettled: Bool, status: Int) {
        let safeSession = sessionId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? sessionId
        let safeApproval = approvalId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? approvalId
        var payload: [String: Any] = [
            "decision": decision,
            "source": "mobile-push"
        ]
        if let inlineReplyText, !inlineReplyText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            let trimmed = inlineReplyText.trimmingCharacters(in: .whitespacesAndNewlines)
            payload["feedback"] = trimmed
            payload["answers"] = ["reply": trimmed]
        }
        let bodyData = try JSONSerialization.data(withJSONObject: payload)
        let bodyStr = String(data: bodyData, encoding: .utf8) ?? "{}"
        let resp = try await performAuthenticatedRequest(
            hostId: hostId,
            method: "POST",
            path: "/api/session/\(safeSession)/approval/\(safeApproval)",
            query: nil,
            body: bodyStr,
            timeoutMs: 10_000
        )
        if (200..<300).contains(resp.status) {
            return (settled: true, alreadySettled: false, status: resp.status)
        }
        if resp.status == 409 {
            // Single-winner TUI/Desktop race loser: treat 409 as idempotent success!
            return (settled: true, alreadySettled: true, status: 409)
        }
        throw NSError(domain: "PsionicPush", code: resp.status, userInfo: [
            NSLocalizedDescriptionKey: "Approval settlement failed (HTTP \(resp.status))."
        ])
    }

    /// Mode-1 Zero-Cloud Guard (`#15036` / `#15046`): ONLY contacts `notifyOrigin/v2/seal` and
    /// rotates `POST /api/pair/push` when the user has explicitly opted into push notifications.
    func rotatePushDeviceTokenIfOptedIn(apnsDeviceTokenHex: String, apnsEnv: String) async {
        let trimmedToken = apnsDeviceTokenHex.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedToken.isEmpty else { return }
        vault.setCachedPushDeviceToken(tokenHex: trimmedToken, env: apnsEnv)

        guard let rawRelayOrigin = vault.getPushOptInRelayOrigin()?
            .trimmingCharacters(in: .whitespacesAndNewlines),
              !rawRelayOrigin.isEmpty
        else {
            return
        }
        let relayOrigin = rawRelayOrigin.replacingOccurrences(of: "/+$", with: "", options: .regularExpression)
        guard let sealUrl = URL(string: "\(relayOrigin)/v2/seal") else { return }

        var sealReq = URLRequest(url: sealUrl)
        sealReq.httpMethod = "POST"
        sealReq.timeoutInterval = 8.0
        sealReq.setValue("application/json", forHTTPHeaderField: "Content-Type")
        sealReq.setValue("application/json", forHTTPHeaderField: "Accept")
        let sealBody: [String: Any] = [
            "platform": "apns",
            "deviceToken": trimmedToken,
            "apnsEnv": apnsEnv
        ]
        sealReq.httpBody = try? JSONSerialization.data(withJSONObject: sealBody)

        guard let (data, resp) = try? await sessionPool.data(for: sealReq),
              let http = resp as? HTTPURLResponse,
              http.statusCode == 200,
              let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let notifyPath = json["notifyPath"] as? String,
              notifyPath.hasPrefix("/v2/notify/")
        else {
            return
        }

        let fullNotifyUrl = "\(relayOrigin)\(notifyPath)"
        vault.setSealedPushNotifyUrl(fullNotifyUrl)
        let keyPair = vault.getOrCreatePushKeyPair()
        let regPayload: [String: Any] = [
            "pushNotifyUrl": fullNotifyUrl,
            "pushPublicKey": keyPair.publicKeySpkiBase64Url
        ]
        guard let regData = try? JSONSerialization.data(withJSONObject: regPayload),
              let regBody = String(data: regData, encoding: .utf8)
        else {
            return
        }

        for host in vault.loadHosts() {
            _ = try? await performAuthenticatedRequest(
                hostId: host.hostId,
                method: "POST",
                path: "/api/pair/push",
                query: nil,
                body: regBody,
                timeoutMs: 6_000
            )
        }
    }

    func openSseStream(streamId: String, hostId: String, path: String, query: [String: String]?) async throws {
        closeSseStream(streamId: streamId)
        guard let host = vault.getHost(id: hostId) else {
            throw NSError(domain: "PsionicSSE", code: 404, userInfo: [
                NSLocalizedDescriptionKey: "Unknown paired computer '\(hostId)'."
            ])
        }
        var baseUrl = stateLock.withLock { runtimeStates[hostId]?.activeUrl }
        if baseUrl == nil {
            baseUrl = (await raceSingleHost(host)).activeUrl
        }
        guard let resolvedBase = baseUrl else {
            throw NSError(domain: "PsionicSSE", code: 503, userInfo: [
                NSLocalizedDescriptionKey: "\(host.displayName) is offline."
            ])
        }
        let normalizedPath = path.hasPrefix("/") ? path : "/\(path)"
        guard var comps = URLComponents(string: "\(resolvedBase)\(normalizedPath)") else {
            throw NSError(domain: "PsionicSSE", code: 400, userInfo: [
                NSLocalizedDescriptionKey: "Invalid SSE path."
            ])
        }
        if let query, !query.isEmpty {
            comps.queryItems = query.map { URLQueryItem(name: $0.key, value: $0.value) }
        }
        guard let url = comps.url else {
            throw NSError(domain: "PsionicSSE", code: 400, userInfo: [
                NSLocalizedDescriptionKey: "Malformed SSE URL."
            ])
        }

        let delegate = SseStreamDelegate(streamId: streamId, hostId: hostId) { [weak self] frame in
            self?.onSseFrame?(frame)
        }
        let cfg = URLSessionConfiguration.ephemeral
        cfg.timeoutIntervalForRequest = 60.0
        cfg.timeoutIntervalForResource = 86_400.0
        cfg.requestCachePolicy = .reloadIgnoringLocalCacheData
        let streamSession = URLSession(configuration: cfg, delegate: delegate, delegateQueue: nil)

        var req = URLRequest(url: url)
        req.httpMethod = "GET"
        req.setValue("Bearer \(host.sessionToken)", forHTTPHeaderField: "Authorization")
        req.setValue("text/event-stream", forHTTPHeaderField: "Accept")
        req.setValue("no-cache", forHTTPHeaderField: "Cache-Control")
        let task = streamSession.dataTask(with: req)
        delegate.task = task
        stateLock.withLock {
            activeStreams[streamId] = (streamSession, delegate, task)
        }
        task.resume()
    }

    func closeSseStream(streamId: String) {
        guard let entry = stateLock.withLock({ activeStreams.removeValue(forKey: streamId) }) else {
            return
        }
        entry.delegate.cancelWatchdog()
        entry.task.cancel()
        entry.session.finishTasksAndInvalidate()
    }

    /// Two-stage `ConnectionDoctor` (`OPC-20`): zero-packet local checks followed by per-URL probes.
    func diagnoseHost(hostId: String) async throws -> [String: Any] {
        guard let host = vault.getHost(id: hostId) else {
            throw NSError(domain: "PsionicDoctor", code: 404, userInfo: [
                NSLocalizedDescriptionKey: "Unknown paired computer."
            ])
        }
        let currentNetworkType = self.networkType
        let currentVpnActive = self.vpnActive
        var stage1: [String] = []
        if currentNetworkType == "offline" {
            stage1.append("Phone has no active network connection.")
        }
        #if !targetEnvironment(simulator)
        if host.candidateUrls.allSatisfy({ $0.url.contains("127.0.0.1") || $0.url.contains("localhost") }) {
            stage1.append("Only loopback (127.0.0.1) URL saved; run 'psi pair' on your computer for LAN or tunnel routes.")
        }
        #endif
        if host.candidateUrls.contains(where: { $0.kind == "tailscale" }) && !currentVpnActive {
            stage1.append("Tailscale route configured, but VPN tunnel is currently inactive on this phone.")
        }

        let hasPinnedKey = !(host.pinnedHostKey?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true)
        var probeRows: [[String: Any]] = []
        for cand in host.candidateUrls {
            guard let url = URL(string: "\(cand.url)/api/health") else { continue }
            let routeIsRemote = (cand.kind == "blind_tunnel" || cand.kind == "custom")
            if routeIsRemote && !hasPinnedKey {
                probeRows.append([
                    "url": cand.url,
                    "kind": cand.kind,
                    "status": "auth_failed",
                    "detail": "Host identity proof rejected"
                ])
                continue
            }
            let t0 = CFAbsoluteTimeGetCurrent()
            if routeIsRemote || hasPinnedKey {
                let preChallenge = Self.mintChallengeNonce()
                var preReq = URLRequest(url: url)
                preReq.httpMethod = "GET"
                preReq.timeoutInterval = 3.5
                preReq.setValue("application/json", forHTTPHeaderField: "Accept")
                preReq.setValue(preChallenge, forHTTPHeaderField: "X-Psionic-Challenge")
                do {
                    let (preData, preResp) = try await sessionPool.data(for: preReq)
                    let preRtt = max(0, Int(((CFAbsoluteTimeGetCurrent() - t0) * 1000.0).rounded()))
                    let preHttp = preResp as? HTTPURLResponse
                    let headerSid = preHttp?.value(forHTTPHeaderField: "X-Psionic-Server-Id")?
                        .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                    let bodySid: String = {
                        guard preHttp?.statusCode == 200,
                              let json = (try? JSONSerialization.jsonObject(with: preData)) as? [String: Any],
                              let sid = json["id"] as? String
                        else { return "" }
                        return sid
                    }()
                    let preOk = Self.verifyHostProofHeader(
                        routeKind: cand.kind,
                        pinnedHostKey: host.pinnedHostKey,
                        expectedServerId: host.hostId,
                        actualServerId: !headerSid.isEmpty ? headerSid : bodySid,
                        expectedChallenge: preChallenge,
                        hostProofHeader: preHttp?.value(forHTTPHeaderField: "X-Psionic-Host-Proof")
                    )
                    if !preOk {
                        probeRows.append([
                            "url": cand.url,
                            "kind": cand.kind,
                            "status": "auth_failed",
                            "rttMs": preRtt,
                            "detail": "Host identity proof rejected"
                        ])
                        continue
                    }
                } catch {
                    let nsErr = error as NSError
                    probeRows.append([
                        "url": cand.url,
                        "kind": cand.kind,
                        "status": nsErr.code == NSURLErrorTimedOut ? "timeout" : "unreachable",
                        "detail": nsErr.code == NSURLErrorTimedOut ? "Timed out after 3.5 s" : nsErr.localizedDescription
                    ])
                    continue
                }
            }
            let challenge = Self.mintChallengeNonce()
            var req = URLRequest(url: url)
            req.httpMethod = "GET"
            req.timeoutInterval = 3.5
            req.setValue("Bearer \(host.sessionToken)", forHTTPHeaderField: "Authorization")
            req.setValue("application/json", forHTTPHeaderField: "Accept")
            req.setValue(challenge, forHTTPHeaderField: "X-Psionic-Challenge")
            do {
                let (data, resp) = try await sessionPool.data(for: req)
                let rtt = max(0, Int(((CFAbsoluteTimeGetCurrent() - t0) * 1000.0).rounded()))
                let http = resp as? HTTPURLResponse
                let code = http?.statusCode ?? 0
                if code == 200 {
                    let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
                    let remoteId = (json?["id"] as? String) ?? ""
                    let proofOk = Self.verifyHostProofHeader(
                        routeKind: cand.kind,
                        pinnedHostKey: host.pinnedHostKey,
                        expectedServerId: host.hostId,
                        actualServerId: remoteId,
                        expectedChallenge: challenge,
                        hostProofHeader: http?.value(forHTTPHeaderField: "X-Psionic-Host-Proof")
                    )
                    if proofOk {
                        probeRows.append([
                            "url": cand.url,
                            "kind": cand.kind,
                            "status": "ok",
                            "rttMs": rtt,
                            "detail": "Healthy (\(rtt) ms)"
                        ])
                    } else {
                        probeRows.append([
                            "url": cand.url,
                            "kind": cand.kind,
                            "status": "auth_failed",
                            "rttMs": rtt,
                            "detail": "Host identity proof rejected"
                        ])
                    }
                } else if code == 401 || code == 403 {
                    probeRows.append([
                        "url": cand.url,
                        "kind": cand.kind,
                        "status": "auth_failed",
                        "rttMs": rtt,
                        "detail": "Token rejected or revoked (HTTP \(code))"
                    ])
                } else {
                    probeRows.append([
                        "url": cand.url,
                        "kind": cand.kind,
                        "status": "unreachable",
                        "rttMs": rtt,
                        "detail": "Unexpected HTTP \(code)"
                    ])
                }
            } catch {
                let nsErr = error as NSError
                let status: String
                let detail: String
                if nsErr.code == NSURLErrorTimedOut {
                    status = "timeout"
                    detail = "Timed out after 3.5 s"
                } else if cand.kind == "lan" && currentNetworkType == "wifi" && nsErr.code == NSURLErrorNotConnectedToInternet {
                    status = "local_network_denied"
                    detail = "iOS Local Network permission disabled in Settings"
                } else {
                    status = "unreachable"
                    detail = nsErr.localizedDescription
                }
                probeRows.append([
                    "url": cand.url,
                    "kind": cand.kind,
                    "status": status,
                    "detail": detail
                ])
            }
        }

        return [
            "hostId": hostId,
            "stage1Issues": stage1,
            "vpnActive": currentVpnActive,
            "networkType": currentNetworkType,
            "probes": probeRows
        ]
    }

    // MARK: - `_psionic._tcp` mDNS/Bonjour Discovery & DHCP Recovery (#15048)

    func discoverLanHosts(timeoutMs: Int = 1500) async -> [DiscoveredLanHostRecord] {
        let clampedMs = max(120, min(8_000, timeoutMs))
        if let overrideFn = lanDiscoveryOverride {
            let raw = await overrideFn(clampedMs)
            return Self.normalizeDiscoveredLanHosts(raw)
        }

        #if targetEnvironment(simulator)
        if let simPortsRaw = ProcessInfo.processInfo.environment["PSIONIC_SIM_MDNS_PORTS"],
           !simPortsRaw.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        {
            let raw = await Task.detached(priority: .utility) {
                Self.queryMdnsUdpServices(timeoutMs: clampedMs)
            }.value
            return Self.normalizeDiscoveredLanHosts(raw)
        }
        #endif

        let combined = await withTaskGroup(
            of: [DiscoveredLanHostRecord].self,
            returning: [DiscoveredLanHostRecord].self
        ) { group in
            group.addTask {
                await Self.browseBonjourServices(timeoutMs: clampedMs)
            }
            group.addTask {
                await Task.detached(priority: .utility) {
                    Self.queryMdnsUdpServices(timeoutMs: clampedMs)
                }.value
            }
            var merged: [DiscoveredLanHostRecord] = []
            for await batch in group {
                merged.append(contentsOf: batch)
            }
            return merged
        }
        return Self.normalizeDiscoveredLanHosts(combined)
    }

    static func normalizeDiscoveredLanHosts(
        _ items: [DiscoveredLanHostRecord]
    ) -> [DiscoveredLanHostRecord] {
        var seen = Set<String>()
        var out: [DiscoveredLanHostRecord] = []
        for item in items {
            let sid = item.serverId.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !sid.isEmpty, item.port > 0, item.port <= 65_535, !seen.contains(sid) else {
                continue
            }
            let cleanUrl = item.url.trimmingCharacters(in: .whitespacesAndNewlines)
                .replacingOccurrences(of: "/+$", with: "", options: .regularExpression)
            guard cleanUrl.withCString({ psi_pmc_admit_candidate_url($0) }) else {
                continue
            }
            let cleanName = sanitizeHostLabel(item.hostName)
            let cleanVer = item.version.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                ? "0.6.0"
                : String(item.version.prefix(32))
            seen.insert(sid)
            out.append(
                DiscoveredLanHostRecord(
                    serverId: sid,
                    hostName: cleanName,
                    version: cleanVer,
                    host: item.host,
                    port: item.port,
                    url: cleanUrl
                )
            )
        }
        return out
    }

    private static func browseBonjourServices(
        timeoutMs: Int
    ) async -> [DiscoveredLanHostRecord] {
        final class BrowseState: @unchecked Sendable {
            let lock = NSLock()
            var endpoints: [(name: String, type: String, domain: String, txt: [String: String])] = []
            var resumed = false
        }

        let state = BrowseState()
        let queue = DispatchQueue(label: "com.openagents.psioniccode.nwbrowser")
        let browser = NWBrowser(
            for: .bonjourWithTXTRecord(type: "_psionic._tcp", domain: nil),
            using: .tcp
        )

        let discoveredEndpoints: [(name: String, type: String, domain: String, txt: [String: String])] =
            await withCheckedContinuation { cont in
                browser.browseResultsChangedHandler = { results, _ in
                    state.lock.lock()
                    defer { state.lock.unlock() }
                    var list: [(String, String, String, [String: String])] = []
                    for r in results {
                        guard case let .service(name, type, domain, _) = r.endpoint else { continue }
                        var txtDict: [String: String] = [:]
                        if case let .bonjour(txtRecord) = r.metadata {
                            txtDict = txtRecord.dictionary
                        }
                        list.append((name, type, domain, txtDict))
                    }
                    state.endpoints = list
                }
                browser.stateUpdateHandler = { newState in
                    if case .failed = newState {
                        state.lock.lock()
                        let shouldResume = !state.resumed
                        state.resumed = true
                        let snapshot = state.endpoints
                        state.lock.unlock()
                        if shouldResume {
                            browser.cancel()
                            cont.resume(returning: snapshot)
                        }
                    }
                }
                browser.start(queue: queue)
                queue.asyncAfter(deadline: .now() + .milliseconds(max(100, timeoutMs - 250))) {
                    state.lock.lock()
                    let shouldResume = !state.resumed
                    state.resumed = true
                    let snapshot = state.endpoints
                    state.lock.unlock()
                    if shouldResume {
                        browser.cancel()
                        cont.resume(returning: snapshot)
                    }
                }
            }

        var resolvedRecords: [DiscoveredLanHostRecord] = []
        for ep in discoveredEndpoints {
            let sid = (ep.txt["sid"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            guard !sid.isEmpty else { continue }
            if let hostPort = await resolveBonjourEndpoint(
                name: ep.name,
                type: ep.type,
                domain: ep.domain,
                timeoutMs: 350
            ) {
                let url = "http://\(hostPort.host):\(hostPort.port)"
                resolvedRecords.append(
                    DiscoveredLanHostRecord(
                        serverId: sid,
                        hostName: ep.txt["name"] ?? ep.name,
                        version: ep.txt["v"] ?? "0.6.0",
                        host: hostPort.host,
                        port: hostPort.port,
                        url: url
                    )
                )
            }
        }
        return resolvedRecords
    }

    private static func resolveBonjourEndpoint(
        name: String,
        type: String,
        domain: String,
        timeoutMs: Int
    ) async -> (host: String, port: Int)? {
        final class ResolveState: @unchecked Sendable {
            let lock = NSLock()
            var finished = false
        }
        let state = ResolveState()
        let queue = DispatchQueue(label: "com.openagents.psioniccode.nwresolve")
        let conn = NWConnection(
            to: .service(name: name, type: type, domain: domain, interface: nil),
            using: .tcp
        )
        return await withCheckedContinuation { cont in
            conn.stateUpdateHandler = { newState in
                switch newState {
                case .ready:
                    var resolved: (String, Int)?
                    if let inner = conn.currentPath?.remoteEndpoint,
                       case let .hostPort(host, port) = inner
                    {
                        var hostStr = "\(host)"
                        if let pctIdx = hostStr.firstIndex(of: "%") {
                            hostStr = String(hostStr[..<pctIdx])
                        }
                        if hostStr.contains(":") && !hostStr.hasPrefix("[") {
                            hostStr = "[\(hostStr)]"
                        }
                        resolved = (hostStr, Int(port.rawValue))
                    }
                    state.lock.lock()
                    let first = !state.finished
                    state.finished = true
                    state.lock.unlock()
                    if first {
                        conn.cancel()
                        cont.resume(returning: resolved)
                    }
                case .failed, .cancelled:
                    state.lock.lock()
                    let first = !state.finished
                    state.finished = true
                    state.lock.unlock()
                    if first {
                        conn.cancel()
                        cont.resume(returning: nil)
                    }
                default:
                    break
                }
            }
            conn.start(queue: queue)
            queue.asyncAfter(deadline: .now() + .milliseconds(max(100, timeoutMs))) {
                state.lock.lock()
                let first = !state.finished
                state.finished = true
                state.lock.unlock()
                if first {
                    conn.cancel()
                    cont.resume(returning: nil)
                }
            }
        }
    }

    /// Sends an RFC 6762 PTR query for `_psionic._tcp.local.` with `QU` set and parses
    /// bounds-checked DNS wire replies (`PTR` + `SRV` + `TXT` + `A`).
    static func queryMdnsUdpServices(
        timeoutMs: Int,
        explicitTargetPort: UInt16 = 5353
    ) -> [DiscoveredLanHostRecord] {
        let fd = socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP)
        guard fd >= 0 else { return [] }
        defer { close(fd) }

        var reuse: Int32 = 1
        _ = setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &reuse, socklen_t(MemoryLayout<Int32>.size))

        var bindAddr = sockaddr_in()
        bindAddr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        bindAddr.sin_family = sa_family_t(AF_INET)
        bindAddr.sin_port = 0
        bindAddr.sin_addr.s_addr = INADDR_ANY
        let bindRes = withUnsafePointer(to: &bindAddr) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
            }
        }
        guard bindRes == 0 else { return [] }

        let queryBytes: [UInt8] = [
            0x00, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
            0x08, 0x5F, 0x70, 0x73, 0x69, 0x6F, 0x6E, 0x69, 0x63, // _psionic
            0x04, 0x5F, 0x74, 0x63, 0x70,                         // _tcp
            0x05, 0x6C, 0x6F, 0x63, 0x61, 0x6C,                   // local
            0x00,
            0x00, 0x0C, // QTYPE = PTR (12)
            0x80, 0x01  // QCLASS = IN | QU
        ]

        var destPairs: [(String, UInt16)] = [("224.0.0.251", explicitTargetPort)]
        #if targetEnvironment(simulator)
        if let simPortsRaw = ProcessInfo.processInfo.environment["PSIONIC_SIM_MDNS_PORTS"],
           !simPortsRaw.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        {
            let parsedPorts = simPortsRaw
                .split(separator: ",")
                .compactMap { UInt16($0.trimmingCharacters(in: .whitespacesAndNewlines)) }
                .filter { $0 > 0 }
            if !parsedPorts.isEmpty {
                destPairs = parsedPorts.map { ("127.0.0.1", $0) }
            }
        } else {
            destPairs.append(("127.0.0.1", explicitTargetPort))
        }
        #endif

        for (ipStr, dstPort) in destPairs {
            var dest = sockaddr_in()
            dest.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
            dest.sin_family = sa_family_t(AF_INET)
            dest.sin_port = dstPort.bigEndian
            guard inet_pton(AF_INET, ipStr, &dest.sin_addr) == 1 else { continue }
            queryBytes.withUnsafeBytes { rawBuf in
                guard let base = rawBuf.baseAddress else { return }
                _ = withUnsafePointer(to: &dest) {
                    $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                        sendto(fd, base, queryBytes.count, 0, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
                    }
                }
            }
        }

        let deadline = CFAbsoluteTimeGetCurrent() + Double(max(80, timeoutMs)) / 1000.0
        var byServerId: [String: DiscoveredLanHostRecord] = [:]
        var recvBuf = [UInt8](repeating: 0, count: 2048)

        while true {
            let remainingSec = deadline - CFAbsoluteTimeGetCurrent()
            if remainingSec <= 0 { break }
            var tv = timeval(
                tv_sec: Int(remainingSec),
                tv_usec: __darwin_suseconds_t((remainingSec - floor(remainingSec)) * 1_000_000)
            )
            _ = setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))

            var srcAddr = sockaddr_in()
            var srcLen = socklen_t(MemoryLayout<sockaddr_in>.size)
            let n = recvBuf.withUnsafeMutableBytes { rawBuf -> Int in
                guard let base = rawBuf.baseAddress else { return -1 }
                return withUnsafeMutablePointer(to: &srcAddr) {
                    $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                        recvfrom(fd, base, rawBuf.count, 0, $0, &srcLen)
                    }
                }
            }
            if n <= 0 { break }

            var ipCString = [CChar](repeating: 0, count: Int(INET_ADDRSTRLEN))
            var addrCopy = srcAddr.sin_addr
            let senderIp: String? = inet_ntop(AF_INET, &addrCopy, &ipCString, socklen_t(INET_ADDRSTRLEN)) != nil
                ? String(cString: ipCString)
                : nil

            if let parsed = parsePsionicMdnsPacket(Data(recvBuf.prefix(n)), senderAddress: senderIp) {
                if parsed.goodbye {
                    byServerId.removeValue(forKey: parsed.record.serverId)
                } else {
                    byServerId[parsed.record.serverId] = parsed.record
                }
            }
        }
        return Array(byServerId.values)
    }

    static func parsePsionicMdnsPacket(
        _ data: Data,
        senderAddress: String?
    ) -> (goodbye: Bool, record: DiscoveredLanHostRecord)? {
        let bytes = [UInt8](data)
        guard bytes.count >= 12 else { return nil }
        let flags = (UInt16(bytes[2]) << 8) | UInt16(bytes[3])
        guard (flags & 0x8000) != 0 else { return nil }
        let qdCount = Int((UInt16(bytes[4]) << 8) | UInt16(bytes[5]))
        let anCount = Int((UInt16(bytes[6]) << 8) | UInt16(bytes[7]))
        let nsCount = Int((UInt16(bytes[8]) << 8) | UInt16(bytes[9]))
        let arCount = Int((UInt16(bytes[10]) << 8) | UInt16(bytes[11]))
        guard qdCount <= 64, anCount <= 128, nsCount <= 64, arCount <= 128 else { return nil }

        func readName(at start: Int) -> (String, Int)? {
            guard start >= 0, start < bytes.count else { return nil }
            var labels: [String] = []
            var idx = start
            var nextAfterPtr = -1
            var hops = 0
            var totalLen = 0
            while idx < bytes.count {
                let b = bytes[idx]
                if b == 0 {
                    return (labels.joined(separator: "."), nextAfterPtr >= 0 ? nextAfterPtr : idx + 1)
                }
                if (b & 0xC0) == 0xC0 {
                    guard idx + 1 < bytes.count, hops < 16 else { return nil }
                    hops += 1
                    let ptr = (Int(b & 0x3F) << 8) | Int(bytes[idx + 1])
                    guard ptr < bytes.count, ptr != idx else { return nil }
                    if nextAfterPtr < 0 { nextAfterPtr = idx + 2 }
                    idx = ptr
                    continue
                }
                guard (b & 0xC0) == 0 else { return nil }
                let len = Int(b)
                guard idx + 1 + len <= bytes.count else { return nil }
                guard let label = String(bytes: bytes[(idx + 1)..<(idx + 1 + len)], encoding: .utf8) else {
                    return nil
                }
                totalLen += label.count + 1
                guard totalLen <= 255 else { return nil }
                labels.append(label)
                idx += 1 + len
            }
            return nil
        }

        var offset = 12
        for _ in 0..<qdCount {
            guard let (_, next) = readName(at: offset), next + 4 <= bytes.count else { return nil }
            offset = next + 4
        }

        struct RawRR {
            let name: String
            let rtype: UInt16
            let ttl: UInt32
            let rdataOffset: Int
            let rdataLen: Int
        }
        var records: [RawRR] = []
        let totalRR = anCount + nsCount + arCount
        for _ in 0..<totalRR {
            guard let (name, next) = readName(at: offset), next + 10 <= bytes.count else { return nil }
            let rtype = (UInt16(bytes[next]) << 8) | UInt16(bytes[next + 1])
            let ttl = (UInt32(bytes[next + 4]) << 24)
                | (UInt32(bytes[next + 5]) << 16)
                | (UInt32(bytes[next + 6]) << 8)
                | UInt32(bytes[next + 7])
            let rdlen = Int((UInt16(bytes[next + 8]) << 8) | UInt16(bytes[next + 9]))
            let rdataStart = next + 10
            guard rdataStart + rdlen <= bytes.count else { return nil }
            records.append(
                RawRR(
                    name: name.lowercased(),
                    rtype: rtype,
                    ttl: ttl,
                    rdataOffset: rdataStart,
                    rdataLen: rdlen
                )
            )
            offset = rdataStart + rdlen
        }

        guard let ptr = records.first(where: { $0.rtype == 12 && $0.name == "_psionic._tcp.local" }),
              let (ptrTargetRaw, _) = readName(at: ptr.rdataOffset)
        else {
            return nil
        }
        let ptrTarget = ptrTargetRaw.lowercased()
        guard let srv = records.first(where: { $0.rtype == 33 && $0.name == ptrTarget }),
              srv.rdataLen >= 7,
              let txt = records.first(where: { $0.rtype == 16 && $0.name == ptrTarget })
        else {
            return nil
        }

        let port = Int((UInt16(bytes[srv.rdataOffset + 4]) << 8) | UInt16(bytes[srv.rdataOffset + 5]))
        let srvTarget = readName(at: srv.rdataOffset + 6)?.0.lowercased() ?? ""

        var txtMap: [String: String] = [:]
        var tIdx = txt.rdataOffset
        let tEnd = txt.rdataOffset + txt.rdataLen
        while tIdx < tEnd {
            let slen = Int(bytes[tIdx])
            tIdx += 1
            if slen == 0 { continue }
            if tIdx + slen > tEnd { break }
            if let kv = String(bytes: bytes[tIdx..<(tIdx + slen)], encoding: .utf8),
               let eq = kv.firstIndex(of: "=")
            {
                let k = String(kv[..<eq])
                let v = String(kv[kv.index(after: eq)...])
                if !k.isEmpty { txtMap[k] = v }
            }
            tIdx += slen
        }

        let sid = (txtMap["sid"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !sid.isEmpty, port > 0, port <= 65_535 else { return nil }

        var resolvedIpv4: String?
        if let aRec = records.first(where: { $0.rtype == 1 && $0.name == srvTarget && $0.rdataLen == 4 }) {
            let o = aRec.rdataOffset
            resolvedIpv4 = "\(bytes[o]).\(bytes[o + 1]).\(bytes[o + 2]).\(bytes[o + 3])"
        }

        let effectiveHost: String
        #if targetEnvironment(simulator)
        if senderAddress == "127.0.0.1" {
            effectiveHost = "127.0.0.1"
        } else {
            effectiveHost = resolvedIpv4 ?? senderAddress ?? srvTarget
        }
        #else
        effectiveHost = resolvedIpv4 ?? senderAddress ?? srvTarget
        #endif
        guard !effectiveHost.isEmpty else { return nil }

        let goodbye = ptr.ttl == 0 || srv.ttl == 0 || txt.ttl == 0
        let url = "http://\(effectiveHost):\(port)"
        return (
            goodbye: goodbye,
            record: DiscoveredLanHostRecord(
                serverId: sid,
                hostName: sanitizeHostLabel(txtMap["name"] ?? sid),
                version: txtMap["v"] ?? "0.6.0",
                host: effectiveHost,
                port: port,
                url: url
            )
        )
    }
}
