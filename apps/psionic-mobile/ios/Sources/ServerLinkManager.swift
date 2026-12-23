import Darwin
import Foundation
import Network
import Security
import UIKit

private final class NoRedirectSessionDelegate: NSObject, URLSessionTaskDelegate {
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

private final class SseStreamDelegate: NSObject, URLSessionDataDelegate {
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

struct RuntimeHostState {
    var activeUrl: String?
    var activeRouteKind: String?
    var rttMs: Int?
    var reachability: String
    var lastError: String?
}

/// Native `ServerLink` multi-address racer (`3.5 s`), `utun*`-aware rotating `URLSession`
/// pool (`finishTasksAndInvalidate`), SSE multiplexer, and 2-stage `ConnectionDoctor`.
@MainActor
final class ServerLinkManager {
    private let monitor = NWPathMonitor()
    private let monitorQueue = DispatchQueue(label: "com.openagents.psioniccode.netmonitor")
    private var urlSession: URLSession
    private let noRedirectDelegate = NoRedirectSessionDelegate()
    private var runtimeStates: [String: RuntimeHostState] = [:]
    private var activeStreams: [String: (session: URLSession, delegate: SseStreamDelegate, task: URLSessionDataTask)] = [:]
    private(set) var networkType: String = "wifi"
    private(set) var vpnActive: Bool = false
    private var lastUtunSignature: String = ""

    var onSseFrame: (([String: Any]) -> Void)?
    var onNetworkChange: (([String: Any]) -> Void)?

    init() {
        self.urlSession = Self.makeRotatingSession(delegate: noRedirectDelegate)
        self.lastUtunSignature = Self.scanUtunInterfacesSignature()
        self.vpnActive = !self.lastUtunSignature.isEmpty
        startPathMonitoring()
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
        let old = urlSession
        urlSession = Self.makeRotatingSession(delegate: noRedirectDelegate)
        // Crucial OPC-20 invariant: drain in-flight tasks gracefully; never invalidateAndCancel!
        old.finishTasksAndInvalidate()
    }

    private func startPathMonitoring() {
        monitor.pathUpdateHandler = { [weak self] path in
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
            Task { @MainActor in
                guard let self else { return }
                let changed = netKind != self.networkType || utunSig != self.lastUtunSignature
                self.networkType = netKind
                self.lastUtunSignature = utunSig
                self.vpnActive = !utunSig.isEmpty
                if changed {
                    self.rotateSocketPool()
                    self.onNetworkChange?([
                        "networkType": self.networkType,
                        "vpnActive": self.vpnActive
                    ])
                    _ = await self.raceHosts(targetHostId: nil)
                }
            }
        }
        monitor.start(queue: monitorQueue)
    }

    /// Scans active POSIX `utun*` / `ipsec*` interfaces so split-tunnel Tailscale/WireGuard
    /// transitions trigger immediate `URLSession` pool rotation (`OPC-20`).
    nonisolated static func scanUtunInterfacesSignature() -> String {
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
        let clean = candidate.withCString { pmc_bridge_label_is_clean($0) }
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

    nonisolated static func decodeBase64Url(_ raw: String) -> Data? {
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

    nonisolated static func extractEd25519Raw32(_ spkiOrRawB64Url: String) -> [UInt8]? {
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

    nonisolated static func mintChallengeNonce() -> String {
        var bytes = [UInt8](repeating: 0, count: 18)
        _ = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        return Data(bytes).base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    nonisolated static func verifyHostProofHeader(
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
            return pmc_bridge_verify_host_proof(false, false, nil, 0, nil, 0, nil, 0, serverMatches, 0)
        }
        let pkBytes = hasPinnedKey ? (extractEd25519Raw32(trimmedPinned) ?? []) : []
        let rawProof = hostProofHeader?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let parts = rawProof.split(separator: ".", omittingEmptySubsequences: false).map(String.init)
        guard parts.count == 3,
              let tsSec = Int64(parts[0]),
              parts[1] == expectedChallenge,
              let sigData = decodeBase64Url(parts[2])
        else {
            return pkBytes.withUnsafeBufferPointer { pkPtr in
                pmc_bridge_verify_host_proof(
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
        let proofAgeSec = nowUnixSec - tsSec
        let msgBytes = [UInt8]("psionic-host-proof-v1:\(actualServerId):\(tsSec):\(expectedChallenge)".utf8)
        let sigBytes = [UInt8](sigData)
        return pkBytes.withUnsafeBufferPointer { pkPtr in
            msgBytes.withUnsafeBufferPointer { msgPtr in
                sigBytes.withUnsafeBufferPointer { sigPtr in
                    pmc_bridge_verify_host_proof(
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
        let stored = KeychainHostVault.shared.loadHosts()
        return stored.map { serializeSummary($0) }
    }

    private func serializeSummary(_ host: StoredPairedHost) -> [String: Any] {
        let rt = runtimeStates[host.hostId]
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
        if scheme == "psioniccode" || scheme == "openagents" {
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
                u.withCString { pmc_bridge_admit_candidate_url($0) }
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
            guard baseOrigin.withCString({ pmc_bridge_admit_candidate_url($0) }) else {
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
                if let (data, resp) = try? await urlSession.data(for: req),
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
                                  u.withCString({ pmc_bridge_admit_candidate_url($0) })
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

        let effectiveDevice = Self.sanitizeHostLabel(deviceName ?? UIDevice.current.name)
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
                let (data, resp) = try await urlSession.data(for: req)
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

        guard let json = redeemedJson,
              let serverId = json["serverId"] as? String,
              let sessionToken = json["sessionToken"] as? String,
              let deviceId = json["deviceId"] as? String
        else {
            throw lastErr ?? NSError(domain: "PsionicPair", code: 502, userInfo: [
                NSLocalizedDescriptionKey: "Could not reach computer to redeem pairing code."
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
                   u.withCString({ pmc_bridge_admit_candidate_url($0) })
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

        let uriPinnedKey = (preview["hostPublicKeySpki"] as? String)?
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let serverHostKey = (json["hostPublicKeySpki"] as? String)?
            .trimmingCharacters(in: .whitespacesAndNewlines)
        if let uriPinnedKey, !uriPinnedKey.isEmpty,
           let serverHostKey, !serverHostKey.isEmpty,
           uriPinnedKey != serverHostKey
        {
            throw NSError(domain: "PsionicPair", code: 403, userInfo: [
                NSLocalizedDescriptionKey: "Host identity key mismatch during pairing."
            ])
        }
        let resolvedPinnedKey: String?
        if let uriPinnedKey, !uriPinnedKey.isEmpty {
            resolvedPinnedKey = uriPinnedKey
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
        KeychainHostVault.shared.upsertHost(record)
        _ = await raceSingleHost(record)
        return serializeSummary(KeychainHostVault.shared.getHost(id: serverId) ?? record)
    }

    func removeHost(hostId: String) {
        KeychainHostVault.shared.removeHost(id: hostId)
        runtimeStates.removeValue(forKey: hostId)
        for (sid, entry) in activeStreams where entry.delegate.hostId == hostId {
            entry.delegate.cancelWatchdog()
            entry.task.cancel()
            entry.session.finishTasksAndInvalidate()
            activeStreams.removeValue(forKey: sid)
        }
    }

    func raceHosts(targetHostId: String?) async -> [[String: Any]] {
        let all = KeychainHostVault.shared.loadHosts()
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
    /// `#authority` Coax `pmc_bridge_should_replace_winner`.
    func raceSingleHost(_ host: StoredPairedHost) async -> RuntimeHostState {
        let session = self.urlSession
        struct ProbeResult: Sendable {
            let url: String
            let kind: String
            let authed: Bool
            let serverMatches: Bool
            let rttMs: Int
            let statusCode: Int
            let errorMessage: String?
        }

        let probes = await withTaskGroup(of: ProbeResult.self, returning: [ProbeResult].self) { group in
            for cand in host.candidateUrls {
                group.addTask {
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
                    let challenge = Self.mintChallengeNonce()
                    var req = URLRequest(url: healthUrl)
                    req.httpMethod = "GET"
                    req.timeoutInterval = 3.5
                    req.setValue("Bearer \(host.sessionToken)", forHTTPHeaderField: "Authorization")
                    req.setValue("application/json", forHTTPHeaderField: "Accept")
                    req.setValue(challenge, forHTTPHeaderField: "X-Psionic-Challenge")
                    let t0 = CFAbsoluteTimeGetCurrent()
                    do {
                        let (data, resp) = try await session.data(for: req)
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
            }
            var collected: [ProbeResult] = []
            for await p in group {
                collected.append(p)
            }
            return collected
        }

        var winner: ProbeResult?
        for p in probes {
            let shouldReplace = pmc_bridge_should_replace_winner(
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

        if let win = winner {
            var updated = host
            updated.lastSeenAt = ISO8601DateFormatter().string(from: Date())
            KeychainHostVault.shared.upsertHost(updated)
            let state = RuntimeHostState(
                activeUrl: win.url,
                activeRouteKind: win.kind,
                rttMs: win.rttMs,
                reachability: "connected",
                lastError: nil
            )
            runtimeStates[host.hostId] = state
            return state
        }

        let sawAuthExpired = probes.contains(where: { $0.statusCode == 401 || $0.statusCode == 403 })
        let state = RuntimeHostState(
            activeUrl: nil,
            activeRouteKind: nil,
            rttMs: nil,
            reachability: sawAuthExpired ? "auth_expired" : "offline",
            lastError: probes.first?.errorMessage
        )
        runtimeStates[host.hostId] = state
        return state
    }

    func performAuthenticatedRequest(
        hostId: String,
        method: String,
        path: String,
        query: [String: String]?,
        body: String?,
        timeoutMs: Int?
    ) async throws -> (status: Int, body: String) {
        if hostId == "__cloud__" {
            let normalizedPath = path.hasPrefix("/") ? path : "/\(path)"
            guard normalizedPath.hasPrefix("/api/") else {
                throw NSError(domain: "PsionicTransport", code: 400, userInfo: [
                    NSLocalizedDescriptionKey: "Cloud transport only permits /api/* paths."
                ])
            }
            let cloudVault = KeychainHostVault.shared.loadCloudVault()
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
            let (data, resp) = try await self.urlSession.data(for: req)
            let status = (resp as? HTTPURLResponse)?.statusCode ?? 0
            return (status, String(data: data, encoding: .utf8) ?? "")
        }

        guard let host = KeychainHostVault.shared.getHost(id: hostId) else {
            throw NSError(domain: "PsionicTransport", code: 404, userInfo: [
                NSLocalizedDescriptionKey: "Unknown paired computer '\(hostId)'."
            ])
        }

        var baseUrl = runtimeStates[hostId]?.activeUrl
        if baseUrl == nil {
            let raced = await raceSingleHost(host)
            baseUrl = raced.activeUrl
        }
        guard let resolvedBase = baseUrl ?? host.candidateUrls.first?.url else {
            throw NSError(domain: "PsionicTransport", code: 503, userInfo: [
                NSLocalizedDescriptionKey: "\(host.displayName) is offline."
            ])
        }

        let executeOnce = { (base: String) async throws -> (Int, String) in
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
            let (data, resp) = try await self.urlSession.data(for: req)
            let status = (resp as? HTTPURLResponse)?.statusCode ?? 0
            return (status, String(data: data, encoding: .utf8) ?? "")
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
        guard let rawRelayOrigin = KeychainHostVault.shared.getPushOptInRelayOrigin()?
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
            "deviceToken": apnsDeviceTokenHex,
            "apnsEnv": apnsEnv
        ]
        sealReq.httpBody = try? JSONSerialization.data(withJSONObject: sealBody)

        guard let (data, resp) = try? await urlSession.data(for: sealReq),
              let http = resp as? HTTPURLResponse,
              http.statusCode == 200,
              let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let notifyPath = json["notifyPath"] as? String,
              notifyPath.hasPrefix("/v2/notify/")
        else {
            return
        }

        let fullNotifyUrl = "\(relayOrigin)\(notifyPath)"
        KeychainHostVault.shared.setSealedPushNotifyUrl(fullNotifyUrl)
        let keyPair = KeychainHostVault.shared.getOrCreatePushKeyPair()
        let regPayload: [String: Any] = [
            "pushNotifyUrl": fullNotifyUrl,
            "pushPublicKey": keyPair.publicKeySpkiBase64Url
        ]
        guard let regData = try? JSONSerialization.data(withJSONObject: regPayload),
              let regBody = String(data: regData, encoding: .utf8)
        else {
            return
        }

        for host in KeychainHostVault.shared.loadHosts() {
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
        guard let host = KeychainHostVault.shared.getHost(id: hostId) else {
            throw NSError(domain: "PsionicSSE", code: 404, userInfo: [
                NSLocalizedDescriptionKey: "Unknown paired computer '\(hostId)'."
            ])
        }
        var baseUrl = runtimeStates[hostId]?.activeUrl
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
            Task { @MainActor in
                self?.onSseFrame?(frame)
            }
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
        activeStreams[streamId] = (streamSession, delegate, task)
        task.resume()
    }

    func closeSseStream(streamId: String) {
        guard let entry = activeStreams.removeValue(forKey: streamId) else { return }
        entry.delegate.cancelWatchdog()
        entry.task.cancel()
        entry.session.finishTasksAndInvalidate()
    }

    /// Two-stage `ConnectionDoctor` (`OPC-20`): zero-packet local checks followed by per-URL probes.
    func diagnoseHost(hostId: String) async throws -> [String: Any] {
        guard let host = KeychainHostVault.shared.getHost(id: hostId) else {
            throw NSError(domain: "PsionicDoctor", code: 404, userInfo: [
                NSLocalizedDescriptionKey: "Unknown paired computer."
            ])
        }
        var stage1: [String] = []
        if networkType == "offline" {
            stage1.append("Phone has no active network connection.")
        }
        #if !targetEnvironment(simulator)
        if host.candidateUrls.allSatisfy({ $0.url.contains("127.0.0.1") || $0.url.contains("localhost") }) {
            stage1.append("Only loopback (127.0.0.1) URL saved; run 'psi pair' on your computer for LAN or tunnel routes.")
        }
        #endif
        if host.candidateUrls.contains(where: { $0.kind == "tailscale" }) && !vpnActive {
            stage1.append("Tailscale route configured, but VPN tunnel is currently inactive on this phone.")
        }

        var probeRows: [[String: Any]] = []
        for cand in host.candidateUrls {
            guard let url = URL(string: "\(cand.url)/api/health") else { continue }
            let challenge = Self.mintChallengeNonce()
            var req = URLRequest(url: url)
            req.httpMethod = "GET"
            req.timeoutInterval = 3.5
            req.setValue("Bearer \(host.sessionToken)", forHTTPHeaderField: "Authorization")
            req.setValue("application/json", forHTTPHeaderField: "Accept")
            req.setValue(challenge, forHTTPHeaderField: "X-Psionic-Challenge")
            let t0 = CFAbsoluteTimeGetCurrent()
            do {
                let (data, resp) = try await urlSession.data(for: req)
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
                } else if cand.kind == "lan" && networkType == "wifi" && nsErr.code == NSURLErrorNotConnectedToInternet {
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
            "vpnActive": vpnActive,
            "networkType": networkType,
            "probes": probeRows
        ]
    }
}
