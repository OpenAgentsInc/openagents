// Firm reason: 6 (macOS host reactive multi-device sync, offline Inkling outbox replay, and Enrolled Computer relay over convex-swift; #14159).
import Combine
import ConvexMobile
import CryptoKit
import Foundation

// MARK: - Confect Public Document Models (1:1 parity with confect/tables/*.ts & confect/*.spec.ts)

struct ConvexUsageDoc: Codable, Equatable, Sendable {
    let input: Double
    let output: Double
    let cacheRead: Double
    let cacheWrite: Double
    let reasoning: Double
    let ttftMs: Double?
    let decodeMs: Double?
}

struct ConvexConversationDoc: Codable, Equatable, Sendable {
    let externalId: String
    let projectId: String?
    let title: String
    let pinned: Bool
    let archived: Bool
    let revision: Double
    let sourceDevice: String
    let workspace: String
    let lastEventSeq: Double
    let activeTurnId: String?
    let deleting: Bool?
    let createdMs: Double
    let updatedMs: Double
}

struct ConvexTurnEventDoc: Codable, Equatable, Sendable {
    let conversationId: String
    let turnId: String
    let sequence: Double
    let kind: String
    let text: String
    let blobStorageId: String?
    let blobByteLength: Double?
    let toolId: String
    let toolName: String
    let toolArgs: String
    let diff: String
    let failed: Bool
    let approvalStatus: String
    let ticket: Double?
    let question: Bool?
    let options: [String]?
    let compute: String
    let model: String
    let costMsat: Double
    let sourceDevice: String
    let workspace: String
    let usage: ConvexUsageDoc?
    let stopReason: String
    let createdMs: Double
}

struct ConvexStreamDeltaDoc: Codable, Equatable, Sendable {
    let conversationId: String
    let turnId: String
    let deltaSeq: Double
    let kind: String
    let text: String
    let createdMs: Double
}

struct ConvexProjectDoc: Codable, Equatable, Sendable {
    let projectId: String
    let name: String
    let githubRepo: String
    let instructions: String
    let defaultEnvironmentId: String?
    let createdMs: Double
    let updatedMs: Double
}

struct ConvexEnvironmentRepoDoc: Codable, Equatable, Sendable {
    let slug: String
    let ref: String?
    let dir: String?
}

struct ConvexEnvironmentDoc: Codable, Equatable, Sendable {
    let envId: String
    let name: String
    let description: String
    let image: String
    let repos: [ConvexEnvironmentRepoDoc]
    let setupCommand: String
    let isDefault: Bool
    let updatedMs: Double
}

struct ConvexAccountBalanceDoc: Codable, Equatable, Sendable {
    let accountId: String
    let paidMsat: Double
    let promoMicros: Double
    let promoNearestExpiryMs: Double?
    let updatedMs: Double
}

struct ConvexReferralStatsDoc: Codable, Equatable, Sendable {
    let accountId: String
    let code: String
    let vanityHandle: String?
    let pendingCount: Double
    let activatedCount: Double
    let earnedMicros: Double
    let kickbackMicros: Double
    let updatedMs: Double
}

struct ConvexSyncReplyDoc: Codable, Equatable, Sendable {
    let schema: String
    let conversation: String
    let turn: String
    let revision: Double
    let lastEventSeq: Double
    let replayed: Bool
}

struct ConvexDesktopHostDoc: Codable, Equatable, Sendable {
    let accountId: String
    let hostId: String
    let label: String
    let hostname: String
    let platform: String
    let arch: String
    let generation: Double
    let epoch: Double
    let workspaceRoots: [String]
    let capabilities: [String]
    let lastSeenMs: Double
    let updatedMs: Double
}

struct ConvexDesktopExecDoc: Codable, Equatable, Sendable {
    let accountId: String
    let hostId: String
    let execId: String
    let grantId: String
    let epoch: Double
    let status: String
    let command: String
    let cwd: String
    let timeoutMs: Double
    let claimedBy: String?
    let claimedMs: Double?
    let exitCode: Double?
    let signal: String?
    let stdout: String
    let stdoutStorageId: String?
    let stderr: String
    let truncated: Bool
    let durationMs: Double?
    let refusalCode: String?
    let error: String?
    let createdMs: Double
    let completedMs: Double?
}

struct ConvexRevokeHostResultDoc: Codable, Equatable, Sendable {
    let hostId: String
    let epoch: Double
    let revokedCount: Double
}

// MARK: - Cold-Start Disk Cache (Zero-Spinner Instant UI)

struct ConvexDesktopDiskCache: Codable, Equatable, Sendable {
    var conversations: [ConvexConversationDoc] = []
    var projects: [ConvexProjectDoc] = []
    var environments: [ConvexEnvironmentDoc] = []
    var balance: ConvexAccountBalanceDoc? = nil
    var referralStats: ConvexReferralStatsDoc? = nil
    var eventsByConversation: [String: [ConvexTurnEventDoc]] = [:]
    var updatedAtMs: Int64 = 0
}

// MARK: - Enrolled Computer POSIX Workspace Policy (1:1 parity with confect/shared/schemas.ts)

enum DesktopWorkspacePolicy {
    /// Matches `DESKTOP_STDOUT_INLINE_CAP_BYTES` in `confect/shared/schemas.ts` (256 KiB).
    static let stdoutInlineCapBytes = 256 * 1024
    static let defaultTimeoutMs = 60_000
    static let maxTimeoutMs = 180_000
    static let minTimeoutMs = 1_000
    static let presenceHeartbeatIntervalSeconds: TimeInterval = 30

    static func isValidHostID(_ raw: String) -> Bool {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.count >= 6 && trimmed.count <= 128 else { return false }
        for b in trimmed.utf8 {
            let ok = (b >= 48 && b <= 57) || (b >= 65 && b <= 90) || (b >= 97 && b <= 122)
                || b == 46 || b == 95 || b == 45
            if !ok { return false }
        }
        return true
    }

    static func normalizePosixPath(_ raw: String) -> String? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, !trimmed.contains("\0"), trimmed.hasPrefix("/") else { return nil }
        var parts: [String] = []
        for seg in trimmed.split(separator: "/", omittingEmptySubsequences: false) {
            if seg.isEmpty || seg == "." { continue }
            if seg == ".." {
                if parts.isEmpty { return nil }
                parts.removeLast()
                continue
            }
            parts.append(String(seg))
        }
        return "/" + parts.joined(separator: "/")
    }

    static func normalizeWorkspaceRoots(_ roots: [String]) -> [String] {
        var seen: Set<String> = []
        var out: [String] = []
        for raw in roots {
            guard let norm = normalizePosixPath(raw), norm != "/", seen.insert(norm).inserted else { continue }
            out.append(norm)
            if out.count >= 16 { break }
        }
        return out
    }

    static func isPathWithinWorkspaceRoots(_ targetPath: String, workspaceRoots: [String]) -> Bool {
        guard let normTarget = normalizePosixPath(targetPath), normTarget != "/" else { return false }
        for rawRoot in workspaceRoots {
            guard let normRoot = normalizePosixPath(rawRoot), normRoot != "/" else { continue }
            if normTarget == normRoot || normTarget.hasPrefix(normRoot + "/") {
                return true
            }
        }
        return false
    }

    /// Defense-in-depth check: verifies BOTH lexical normalized `rawCwd` AND symlink-resolved realpath
    /// stay strictly inside admitted workspace roots (never `/`). Returns the verified path or `nil`.
    static func resolveAndVerifyCwd(_ rawCwd: String, admittedRoots: [String], verifySymlinksOnDisk: Bool = true) -> String? {
        let normRoots = normalizeWorkspaceRoots(admittedRoots)
        guard !normRoots.isEmpty,
              let normCwd = normalizePosixPath(rawCwd),
              isPathWithinWorkspaceRoots(normCwd, workspaceRoots: normRoots) else {
            return nil
        }
        guard verifySymlinksOnDisk else { return normCwd }
        let resolvedCwd = URL(fileURLWithPath: normCwd).resolvingSymlinksInPath().path
        let resolvedRoots = normalizeWorkspaceRoots(normRoots.map { URL(fileURLWithPath: $0).resolvingSymlinksInPath().path })
        guard let finalCwd = normalizePosixPath(resolvedCwd),
              isPathWithinWorkspaceRoots(finalCwd, workspaceRoots: resolvedRoots) else {
            return nil
        }
        return finalCwd
    }
}

// MARK: - Confect Wire Argument Encoding Helpers

enum ConvexSyncArgs {
    /// Converts `OfflineSyncApplyPayload` into Confect `sync:applySync` arguments.
    /// Strictly omits `nil` optional keys (never sends `null` for `Schema.optional`) and encodes
    /// all numeric fields as `Double` (`Schema.Number` / Convex float64).
    static func encodeApplySync(_ payload: OfflineSyncApplyPayload) -> [String: ConvexEncodable?] {
        var args: [String: ConvexEncodable?] = [
            "operation": payload.operation,
            "conversation": payload.conversation,
        ]
        if let turn = payload.turn, !turn.isEmpty { args["turn"] = turn }
        if let title = payload.title { args["title"] = title }
        if let pinned = payload.pinned { args["pinned"] = pinned }
        if let archived = payload.archived { args["archived"] = archived }
        if let compute = payload.compute { args["compute"] = compute }
        if let model = payload.model { args["model"] = model }
        if let costMsat = payload.costMsat {
            let safeCost: Double = (payload.compute == "local") ? 0.0 : max(0.0, costMsat.rounded(.towardZero))
            args["costMsat"] = safeCost
        } else if payload.compute == "local" {
            args["costMsat"] = 0.0
        }
        if let sourceDevice = payload.sourceDevice { args["sourceDevice"] = sourceDevice }
        if let workspace = payload.workspace { args["workspace"] = workspace }
        if let userText = payload.userText { args["userText"] = userText }
        if let output = payload.output { args["output"] = output }
        if let stopReason = payload.stopReason { args["stopReason"] = stopReason }
        if let error = payload.error { args["error"] = error }
        if let events = payload.events, !events.isEmpty {
            let encodedEvents: [ConvexEncodable?] = events.map { ev in
                var obj: [String: ConvexEncodable?] = ["kind": ev.kind]
                if let text = ev.text { obj["text"] = text }
                if let toolId = ev.toolId { obj["toolId"] = toolId }
                if let toolName = ev.toolName { obj["toolName"] = toolName }
                if let toolArgs = ev.toolArgs { obj["toolArgs"] = toolArgs }
                if let diff = ev.diff { obj["diff"] = diff }
                if let failed = ev.failed { obj["failed"] = failed }
                if let approvalStatus = ev.approvalStatus { obj["approvalStatus"] = approvalStatus }
                if let ticket = ev.ticket { obj["ticket"] = ticket }
                if let question = ev.question { obj["question"] = question }
                if let options = ev.options {
                    let encOpts: [ConvexEncodable?] = options.map { $0 }
                    obj["options"] = encOpts
                }
                if let usage = ev.usage {
                    var uObj: [String: ConvexEncodable?] = [
                        "input": usage.input,
                        "output": usage.output,
                        "cacheRead": usage.cacheRead,
                        "cacheWrite": usage.cacheWrite,
                        "reasoning": usage.reasoning,
                    ]
                    if let ttft = usage.ttftMs { uObj["ttftMs"] = ttft }
                    if let dec = usage.decodeMs { uObj["decodeMs"] = dec }
                    obj["usage"] = uObj
                }
                if let stopReason = ev.stopReason { obj["stopReason"] = stopReason }
                if let createdMs = ev.createdMs { obj["createdMs"] = createdMs }
                return obj
            }
            args["events"] = encodedEvents
        }
        return args
    }
}

// MARK: - Option A1 Sync JWT AuthProvider for ConvexClientWithAuth

enum OpenAgentsSyncAuthError: Error, LocalizedError {
    case missingSyncToken
    case unconfiguredConvexURL

    var errorDescription: String? {
        switch self {
        case .missingSyncToken: return "Could not obtain a sync token for this OpenAgents session."
        case .unconfiguredConvexURL: return "Convex sync URL is not configured."
        }
    }
}

/// Bridges `MacAccount.fetchSyncToken(forceRefresh:)` to `convex-swift`'s `AuthProvider`
/// and schedules proactive RS256 JWT rotation ~90s before expiry so the WebSocket stays live.
final class OpenAgentsSyncAuthProvider: AuthProvider, @unchecked Sendable {
    typealias T = SyncTokenGrant

    private let fetchToken: @Sendable (Bool) async -> SyncTokenGrant?
    private let onClearCache: @Sendable () -> Void
    private let lock = NSLock()
    private var hasDeliveredInitial = false
    private var refreshTask: Task<Void, Never>?

    init(
        fetchToken: @escaping @Sendable (Bool) async -> SyncTokenGrant?,
        onClearCache: @escaping @Sendable () -> Void = {}
    ) {
        self.fetchToken = fetchToken
        self.onClearCache = onClearCache
    }

    deinit {
        cancelRefreshTimer()
    }

    func login(onIdToken: @Sendable @escaping (String?) -> Void) async throws -> SyncTokenGrant {
        try await acquireToken(forceRefresh: true, onIdToken: onIdToken)
    }

    func loginFromCache(onIdToken: @Sendable @escaping (String?) -> Void) async throws -> SyncTokenGrant {
        let shouldForce: Bool = lock.withLock {
            let already = hasDeliveredInitial
            hasDeliveredInitial = true
            return already
        }
        return try await acquireToken(forceRefresh: shouldForce, onIdToken: onIdToken)
    }

    func logout() async throws {
        cancelRefreshTimer()
        lock.withLock { hasDeliveredInitial = false }
        onClearCache()
    }

    func extractIdToken(from authResult: SyncTokenGrant) -> String {
        authResult.token
    }

    private func acquireToken(
        forceRefresh: Bool,
        onIdToken: @Sendable @escaping (String?) -> Void
    ) async throws -> SyncTokenGrant {
        guard let grant = await fetchToken(forceRefresh), !grant.token.isEmpty else {
            throw OpenAgentsSyncAuthError.missingSyncToken
        }
        scheduleProactiveRefresh(for: grant, onIdToken: onIdToken)
        return grant
    }

    private func scheduleProactiveRefresh(
        for grant: SyncTokenGrant,
        onIdToken: @Sendable @escaping (String?) -> Void
    ) {
        cancelRefreshTimer()
        let nowMs = Int64(Date().timeIntervalSince1970 * 1000)
        // Refresh 90s prior to expiry (minimum 15s delay so tight test expiries never spin).
        let remainingMs = max(15_000, grant.expiresAtMs - nowMs - 90_000)
        let delayNs = UInt64(remainingMs) * 1_000_000
        let task = Task.detached { [weak self] in
            try? await Task.sleep(nanoseconds: delayNs)
            guard !Task.isCancelled, let self else { return }
            if let fresh = await self.fetchToken(true), !fresh.token.isEmpty {
                onIdToken(fresh.token)
                self.scheduleProactiveRefresh(for: fresh, onIdToken: onIdToken)
            }
        }
        lock.withLock { refreshTask = task }
    }

    private func cancelRefreshTimer() {
        let task: Task<Void, Never>? = lock.withLock {
            let t = refreshTask
            refreshTask = nil
            return t
        }
        task?.cancel()
    }
}

// MARK: - Transport Abstraction (Live ConvexClientWithAuth vs Deterministic Unit Tests)

enum ConvexConnectionState: Equatable, Sendable {
    case connecting
    case connected
}

protocol ConvexSyncTransport: AnyObject, Sendable {
    func authenticate() async -> Bool
    func logout() async
    func watchConnectionState() -> AnyPublisher<ConvexConnectionState, Never>
    func subscribe<T: Decodable>(
        to name: String,
        with args: [String: ConvexEncodable?]?,
        yielding output: T.Type
    ) -> AnyPublisher<T, ClientError>
    func mutation<T: Decodable>(
        _ name: String,
        with args: [String: ConvexEncodable?]?
    ) async throws -> T
}

/// Live macOS transport backed by statically linked `convex-swift` (`ConvexClientWithAuth` + `libconvexmobile.a`).
final class LiveConvexSyncTransport: ConvexSyncTransport, @unchecked Sendable {
    private let client: ConvexClientWithAuth<SyncTokenGrant>

    init(deploymentUrl: String, authProvider: OpenAgentsSyncAuthProvider) {
        self.client = ConvexClientWithAuth(deploymentUrl: deploymentUrl, authProvider: authProvider)
    }

    func authenticate() async -> Bool {
        switch await client.loginFromCache() {
        case .success: return true
        case .failure: return false
        }
    }

    func logout() async {
        await client.logout()
    }

    func watchConnectionState() -> AnyPublisher<ConvexConnectionState, Never> {
        client.watchWebSocketState()
            .map { state -> ConvexConnectionState in
                switch state {
                case .connected: return .connected
                case .connecting: return .connecting
                }
            }
            .eraseToAnyPublisher()
    }

    func subscribe<T: Decodable>(
        to name: String,
        with args: [String: ConvexEncodable?]?,
        yielding output: T.Type
    ) -> AnyPublisher<T, ClientError> {
        client.subscribe(to: name, with: args, yielding: output)
    }

    func mutation<T: Decodable>(
        _ name: String,
        with args: [String: ConvexEncodable?]?
    ) async throws -> T {
        try await client.mutation(name, with: args)
    }
}

// MARK: - Scoped Terminal Exec Result & Runner

struct DesktopExecOutcome: Equatable, Sendable {
    let status: String          // "completed" | "failed" | "refused" | "timeout"
    let exitCode: Int?
    let signal: String?
    let stdout: String
    let stderr: String
    let truncated: Bool
    let durationMs: Int64
    let refusalCode: String?
    let error: String?
}

/// Executes one scoped Enrolled Computer command inside a pre-verified admitted workspace directory.
/// Enforces timeout clamping (`1s..180s`) and `256 KiB` inline stdout/stderr bounds.
enum DesktopScopedExecRunner {
    static func run(command: String, cwd: String, timeoutMs: Int) async -> DesktopExecOutcome {
        let clampedTimeout = max(DesktopWorkspacePolicy.minTimeoutMs, min(timeoutMs, DesktopWorkspacePolicy.maxTimeoutMs))
        let startMs = Int64(Date().timeIntervalSince1970 * 1000)

        return await withCheckedContinuation { continuation in
            DispatchQueue.global(qos: .userInitiated).async {
                let proc = Process()
                proc.executableURL = URL(fileURLWithPath: "/bin/zsh")
                proc.arguments = ["-lc", command]
                proc.currentDirectoryURL = URL(fileURLWithPath: cwd, isDirectory: true)

                var env = ProcessInfo.processInfo.environment
                env["SSH_CONNECTION"] = "1"
                env["BROWSER"] = "/usr/bin/true"
                env["NO_OPEN_BROWSER"] = "1"
                proc.environment = env

                let outPipe = Pipe()
                let errPipe = Pipe()
                proc.standardOutput = outPipe
                proc.standardError = errPipe
                proc.standardInput = FileHandle.nullDevice

                let maxCapture = DesktopWorkspacePolicy.stdoutInlineCapBytes - 1024
                let outBox = BoundedPipeBuffer(limit: maxCapture)
                let errBox = BoundedPipeBuffer(limit: maxCapture)

                outPipe.fileHandleForReading.readabilityHandler = { fh in
                    let chunk = fh.availableData
                    if chunk.isEmpty {
                        fh.readabilityHandler = nil
                    } else {
                        outBox.append(chunk)
                    }
                }
                errPipe.fileHandleForReading.readabilityHandler = { fh in
                    let chunk = fh.availableData
                    if chunk.isEmpty {
                        fh.readabilityHandler = nil
                    } else {
                        errBox.append(chunk)
                    }
                }

                do {
                    try proc.run()
                } catch {
                    outPipe.fileHandleForReading.readabilityHandler = nil
                    errPipe.fileHandleForReading.readabilityHandler = nil
                    let elapsed = max(0, Int64(Date().timeIntervalSince1970 * 1000) - startMs)
                    continuation.resume(returning: DesktopExecOutcome(
                        status: "failed",
                        exitCode: nil,
                        signal: nil,
                        stdout: "",
                        stderr: "",
                        truncated: false,
                        durationMs: elapsed,
                        refusalCode: nil,
                        error: "Failed to launch command: \(error.localizedDescription)"
                    ))
                    return
                }

                let deadline = DispatchTime.now() + .milliseconds(clampedTimeout)
                let finishedSem = DispatchSemaphore(value: 0)
                proc.terminationHandler = { _ in finishedSem.signal() }

                let timedOut = finishedSem.wait(timeout: deadline) == .timedOut
                if timedOut {
                    proc.terminate()
                    _ = finishedSem.wait(timeout: .now() + .milliseconds(500))
                    if proc.isRunning {
                        kill(proc.processIdentifier, SIGKILL)
                        _ = finishedSem.wait(timeout: .now() + .milliseconds(500))
                    }
                }

                outPipe.fileHandleForReading.readabilityHandler = nil
                errPipe.fileHandleForReading.readabilityHandler = nil
                let remOut = outPipe.fileHandleForReading.readDataToEndOfFile()
                if !remOut.isEmpty { outBox.append(remOut) }
                let remErr = errPipe.fileHandleForReading.readDataToEndOfFile()
                if !remErr.isEmpty { errBox.append(remErr) }

                let elapsed = max(0, Int64(Date().timeIntervalSince1970 * 1000) - startMs)
                let (stdoutStr, outTrunc) = outBox.finishUTF8()
                let (stderrStr, errTrunc) = errBox.finishUTF8()
                let truncated = outTrunc || errTrunc

                if timedOut {
                    continuation.resume(returning: DesktopExecOutcome(
                        status: "timeout",
                        exitCode: nil,
                        signal: "SIGTERM",
                        stdout: stdoutStr,
                        stderr: stderrStr,
                        truncated: truncated,
                        durationMs: elapsed,
                        refusalCode: "timeout",
                        error: "Command timed out after \(clampedTimeout) ms."
                    ))
                    return
                }

                let exitStatus = Int(proc.terminationStatus)
                let termSignal: String? = (proc.terminationReason == .uncaughtSignal) ? "SIG\(exitStatus)" : nil
                let status = (proc.terminationReason == .exit && exitStatus == 0) ? "completed" : "failed"
                continuation.resume(returning: DesktopExecOutcome(
                    status: status,
                    exitCode: proc.terminationReason == .exit ? exitStatus : nil,
                    signal: termSignal,
                    stdout: stdoutStr,
                    stderr: stderrStr,
                    truncated: truncated,
                    durationMs: elapsed,
                    refusalCode: nil,
                    error: status == "failed" ? "Command exited with status \(exitStatus)." : nil
                ))
            }
        }
    }

    private final class BoundedPipeBuffer: @unchecked Sendable {
        private let limit: Int
        private let lock = NSLock()
        private var data = Data()
        private var truncated = false

        init(limit: Int) { self.limit = max(1024, limit) }

        func append(_ chunk: Data) {
            lock.lock(); defer { lock.unlock() }
            if data.count >= limit {
                truncated = true
                return
            }
            let room = limit - data.count
            if chunk.count <= room {
                data.append(chunk)
            } else {
                data.append(chunk.prefix(room))
                truncated = true
            }
        }

        func finishUTF8() -> (String, Bool) {
            lock.lock(); defer { lock.unlock() }
            let raw = String(decoding: data, as: UTF8.self)
            let safe = OfflineSyncOutbox.sanitizeUTF8(raw, maxBytes: limit)
            return (safe, truncated)
        }
    }
}

// MARK: - ConvexDesktopSync (Shared Single-WebSocket Reactive Sync + Offline Outbox + Enrolled Relay)

/// First-pass macOS Desktop multi-device sync engine backed by statically linked `convex-swift`
/// (`libconvexmobile.a`, #14159) over a single authenticated Convex WebSocket:
/// - Reactive subscriptions: `conversations:list`, active `events:listEvents` + `events:listStreamDeltas`,
///   `projects:list`, `environments:list`, `accounts:getBalance`, `accounts:getReferralStats`.
/// - Zero-spinner instant disk cache (`~/.openagents/desktop/convex-cache.json`, 0600).
/// - Durable offline Inkling 2 Mini (`$0`) JSONL outbox (`~/.openagents/desktop/sync-outbox.jsonl`, 0600)
///   replayed idempotently through `sync:applySync` upon reconnect (zero duplicates).
/// - Native Enrolled Computer presence & scoped terminal exec relay (`desktop:registerHost`,
///   `desktop:heartbeatHost`, `desktop:pendingForHost`, `desktop:claimExec`, `desktop:completeExec`)
///   honoring admitted workspace roots and revocation epochs over outbound WSS only (zero inbound ports, zero LAN discovery).
final class ConvexDesktopSync: @unchecked Sendable {
    typealias TransportFactory = @Sendable (String, OpenAgentsSyncAuthProvider) -> ConvexSyncTransport
    typealias ExecRunner = @Sendable (_ command: String, _ cwd: String, _ timeoutMs: Int) async -> DesktopExecOutcome

    static let defaultCacheURL: URL = {
        let h = ProcessInfo.processInfo.environment["HOME"] ?? ""
        let home = h.hasPrefix("/") ? URL(fileURLWithPath: h, isDirectory: true) : FileManager.default.homeDirectoryForCurrentUser
        return home.appendingPathComponent(".openagents/desktop/convex-cache.json", isDirectory: false)
    }()

    static let defaultHostIDURL: URL = {
        let h = ProcessInfo.processInfo.environment["HOME"] ?? ""
        let home = h.hasPrefix("/") ? URL(fileURLWithPath: h, isDirectory: true) : FileManager.default.homeDirectoryForCurrentUser
        return home.appendingPathComponent(".openagents/desktop/enrolled-host-id", isDirectory: false)
    }()

    let outbox: OfflineSyncOutbox
    let cacheURL: URL
    let hostIDURL: URL
    let sourceDevice: String

    private let fetchSyncToken: @Sendable (Bool) async -> SyncTokenGrant?
    private let onClearTokenCache: @Sendable () -> Void
    private let transportFactory: TransportFactory
    private let execRunner: ExecRunner
    private let verifySymlinksOnDisk: Bool
    private let heartbeatIntervalSeconds: TimeInterval

    private let lock = NSLock()
    private var transport: ConvexSyncTransport?
    private var activeDeploymentURL: String?
    private var connected = false
    private var started = false
    private var startTask: Task<Void, Never>?
    private var flushTask: Task<Void, Never>?

    // Subscription cancellables (all on the ONE shared ConvexClient WebSocket)
    private var wsCancellable: AnyCancellable?
    private var conversationsCancellable: AnyCancellable?
    private var projectsCancellable: AnyCancellable?
    private var environmentsCancellable: AnyCancellable?
    private var balanceCancellable: AnyCancellable?
    private var referralCancellable: AnyCancellable?
    private var activeEventsCancellable: AnyCancellable?
    private var activeDeltasCancellable: AnyCancellable?
    private var pendingExecsCancellable: AnyCancellable?

    // Active conversation / streaming turn tracking
    private var activeConversationID: String?
    private var activeTurnID: String?
    private var activeStreamDeltas: [ConvexStreamDeltaDoc] = []

    // Zero-spinner cached state (loaded synchronously from disk in init)
    private var cache: ConvexDesktopDiskCache = ConvexDesktopDiskCache()
    private var knownRemoteRevisions: [String: Double] = [:]

    // Enrolled Computer host state
    private var enrolled = false
    private var hostID: String = ""
    private var hostLabel: String = ""
    private var hostEpoch: Int = 0
    private var hostGeneration: Int = 1
    private var admittedWorkspaceRoots: [String] = []
    private var heartbeatTask: Task<Void, Never>?
    private var handledExecIDs: Set<String> = []

    // UI / Store callbacks
    var onConversationsUpdated: (@Sendable ([ConvexConversationDoc]) -> Void)?
    var onActiveEventsUpdated: (@Sendable (_ conversationID: String, _ events: [ConvexTurnEventDoc], _ deltas: [ConvexStreamDeltaDoc]) -> Void)?
    var onRemoteConversation: (@Sendable (RemoteCloudConversation) -> Void)?
    var onProjectsUpdated: (@Sendable ([ConvexProjectDoc]) -> Void)?
    var onEnvironmentsUpdated: (@Sendable ([ConvexEnvironmentDoc]) -> Void)?
    var onBalanceUpdated: (@Sendable (ConvexAccountBalanceDoc) -> Void)?
    var onReferralStatsUpdated: (@Sendable (ConvexReferralStatsDoc) -> Void)?
    var onConnectionChanged: (@Sendable (Bool) -> Void)?
    var onHostEpochChanged: (@Sendable (Int) -> Void)?

    init(
        outbox: OfflineSyncOutbox = OfflineSyncOutbox(),
        cacheURL: URL = ConvexDesktopSync.defaultCacheURL,
        hostIDURL: URL = ConvexDesktopSync.defaultHostIDURL,
        sourceDevice: String = "mac-desktop",
        fetchSyncToken: @escaping @Sendable (Bool) async -> SyncTokenGrant?,
        onClearTokenCache: @escaping @Sendable () -> Void = {},
        transportFactory: @escaping TransportFactory = { url, provider in
            LiveConvexSyncTransport(deploymentUrl: url, authProvider: provider)
        },
        execRunner: @escaping ExecRunner = { cmd, cwd, timeoutMs in
            await DesktopScopedExecRunner.run(command: cmd, cwd: cwd, timeoutMs: timeoutMs)
        },
        verifySymlinksOnDisk: Bool = true,
        heartbeatIntervalSeconds: TimeInterval = DesktopWorkspacePolicy.presenceHeartbeatIntervalSeconds
    ) {
        self.outbox = outbox
        self.cacheURL = cacheURL
        self.hostIDURL = hostIDURL
        self.sourceDevice = sourceDevice
        self.fetchSyncToken = fetchSyncToken
        self.onClearTokenCache = onClearTokenCache
        self.transportFactory = transportFactory
        self.execRunner = execRunner
        self.verifySymlinksOnDisk = verifySymlinksOnDisk
        self.heartbeatIntervalSeconds = max(0.05, heartbeatIntervalSeconds)
        self.hostID = Self.loadOrCreateHostID(at: hostIDURL)
        self.hostLabel = Host.current().localizedName ?? ProcessInfo.processInfo.hostName
        loadCacheFromDisk()
    }

    // MARK: - Instant Cold-Start Cache Accessors (Zero Spinner)

    var isConnected: Bool { lock.withLock { connected } }
    var isStarted: Bool { lock.withLock { started } }
    var deploymentURL: String? { lock.withLock { activeDeploymentURL } }
    var enrolledHostID: String { lock.withLock { hostID } }
    var currentHostEpoch: Int { lock.withLock { hostEpoch } }
    var isEnrolled: Bool { lock.withLock { enrolled } }

    var cachedConversations: [ConvexConversationDoc] { lock.withLock { cache.conversations } }
    var cachedProjects: [ConvexProjectDoc] { lock.withLock { cache.projects } }
    var cachedEnvironments: [ConvexEnvironmentDoc] { lock.withLock { cache.environments } }
    var cachedBalance: ConvexAccountBalanceDoc? { lock.withLock { cache.balance } }
    var cachedReferralStats: ConvexReferralStatsDoc? { lock.withLock { cache.referralStats } }

    func cachedEvents(for conversationID: String) -> [ConvexTurnEventDoc] {
        lock.withLock { cache.eventsByConversation[conversationID] ?? [] }
    }

    // MARK: - Start / Stop Lifecycle (Single Shared WebSocket)

    /// Resolves Convex deployment URL from the server's Option A1 sync token or explicit `OPENAGENTS_CONVEX_URL` override.
    static func resolveDeploymentURL(from grant: SyncTokenGrant) -> String? {
        if let envOverride = ProcessInfo.processInfo.environment["OPENAGENTS_CONVEX_URL"]?.trimmingCharacters(in: .whitespacesAndNewlines),
           !envOverride.isEmpty,
           isAllowedConvexURL(envOverride) {
            return envOverride
        }
        if let fromGrant = grant.convexUrl?.trimmingCharacters(in: .whitespacesAndNewlines),
           !fromGrant.isEmpty,
           isAllowedConvexURL(fromGrant) {
            return fromGrant
        }
        return nil
    }

    static func isAllowedConvexURL(_ raw: String) -> Bool {
        guard let url = URL(string: raw), let scheme = url.scheme?.lowercased(), let host = url.host?.lowercased() else {
            return false
        }
        if scheme == "https" { return !host.isEmpty }
        if scheme == "http" && (host == "127.0.0.1" || host == "localhost") { return true }
        return false
    }

    /// Starts reactive Convex multi-device sync using Option A1 Sync JWT auth.
    /// Returns `true` if a Convex deployment URL was resolved and authenticated; `false` if unavailable/offline.
    @discardableResult
    func start() async -> Bool {
        let alreadyRunning: Bool = lock.withLock { started && transport != nil }
        if alreadyRunning { return true }

        guard let initialGrant = await fetchSyncToken(false),
              let url = Self.resolveDeploymentURL(from: initialGrant) else {
            return false
        }

        let authProvider = OpenAgentsSyncAuthProvider(
            fetchToken: fetchSyncToken,
            onClearCache: onClearTokenCache
        )
        let newTransport = transportFactory(url, authProvider)
        let authed = await newTransport.authenticate()
        guard authed else { return false }

        let (activeConv, activeTurn, shouldEnroll) = lock.withLock { () -> (String?, String?, Bool) in
            cancelAllSubscriptionsLocked()
            self.transport = newTransport
            self.activeDeploymentURL = url
            self.started = true
            self.connected = false
            return (self.activeConversationID, self.activeTurnID, self.enrolled)
        }

        installCoreSubscriptions(on: newTransport)
        if let activeConv {
            installActiveConversationSubscriptions(on: newTransport, conversationID: activeConv, turnID: activeTurn)
        }
        if shouldEnroll {
            await activateEnrolledHostRelay(on: newTransport)
        }
        Task.detached { [weak self] in
            _ = await self?.flushOutbox(ignoreBackoff: false)
        }
        return true
    }

    /// Non-blocking start trigger safe to invoke from UI/AppDelegate lifecycle hooks.
    func startInBackground(onReady: (@Sendable (Bool) -> Void)? = nil) {
        lock.lock()
        startTask?.cancel()
        startTask = Task.detached { [weak self] in
            guard let self else { onReady?(false); return }
            let ok = await self.start()
            onReady?(ok)
        }
        lock.unlock()
    }

    /// Stops all Convex subscriptions, heartbeats, and clears auth state (e.g. on sign-out or app quit).
    func stop() async {
        let (prevTransport, prevHeartbeat, prevStart, prevFlush): (ConvexSyncTransport?, Task<Void, Never>?, Task<Void, Never>?, Task<Void, Never>?) = lock.withLock {
            let t = transport
            let hb = heartbeatTask
            let st = startTask
            let fl = flushTask
            cancelAllSubscriptionsLocked()
            transport = nil
            activeDeploymentURL = nil
            started = false
            connected = false
            heartbeatTask = nil
            startTask = nil
            flushTask = nil
            return (t, hb, st, fl)
        }
        prevStart?.cancel()
        prevHeartbeat?.cancel()
        prevFlush?.cancel()
        if let prevTransport {
            await prevTransport.logout()
        }
        onConnectionChanged?(false)
    }

    // MARK: - Core Reactive Subscriptions

    private func installCoreSubscriptions(on client: ConvexSyncTransport) {
        let wsSub = client.watchConnectionState().sink { [weak self] state in
            guard let self else { return }
            let isNowConnected = (state == .connected)
            let changed: Bool = self.lock.withLock {
                let c = self.connected != isNowConnected
                self.connected = isNowConnected
                return c
            }
            if changed {
                self.onConnectionChanged?(isNowConnected)
            }
            if isNowConnected {
                Task.detached { [weak self] in
                    guard let self else { return }
                    _ = await self.flushOutbox(ignoreBackoff: true)
                    if self.isEnrolled {
                        await self.sendHeartbeat()
                    }
                }
            }
        }

        let convArgs: [String: ConvexEncodable?] = ["archived": false, "limit": 200.0]
        let convSub = client.subscribe(
            to: "conversations:list",
            with: convArgs,
            yielding: [ConvexConversationDoc].self
        ).sink(
            receiveCompletion: { _ in },
            receiveValue: { [weak self] docs in
                self?.handleConversationsUpdate(docs)
            }
        )

        let projSub = client.subscribe(
            to: "projects:list",
            with: nil,
            yielding: [ConvexProjectDoc].self
        ).sink(
            receiveCompletion: { _ in },
            receiveValue: { [weak self] docs in
                guard let self else { return }
                self.lock.withLock {
                    self.cache.projects = docs
                    self.cache.updatedAtMs = Int64(Date().timeIntervalSince1970 * 1000)
                }
                self.saveCacheToDisk()
                self.onProjectsUpdated?(docs)
            }
        )

        let envSub = client.subscribe(
            to: "environments:list",
            with: nil,
            yielding: [ConvexEnvironmentDoc].self
        ).sink(
            receiveCompletion: { _ in },
            receiveValue: { [weak self] docs in
                guard let self else { return }
                self.lock.withLock {
                    self.cache.environments = docs
                    self.cache.updatedAtMs = Int64(Date().timeIntervalSince1970 * 1000)
                }
                self.saveCacheToDisk()
                self.onEnvironmentsUpdated?(docs)
            }
        )

        let balSub = client.subscribe(
            to: "accounts:getBalance",
            with: nil,
            yielding: ConvexAccountBalanceDoc?.self
        ).sink(
            receiveCompletion: { _ in },
            receiveValue: { [weak self] doc in
                guard let self, let doc else { return }
                self.lock.withLock {
                    self.cache.balance = doc
                    self.cache.updatedAtMs = Int64(Date().timeIntervalSince1970 * 1000)
                }
                self.saveCacheToDisk()
                self.onBalanceUpdated?(doc)
            }
        )

        let refSub = client.subscribe(
            to: "accounts:getReferralStats",
            with: nil,
            yielding: ConvexReferralStatsDoc?.self
        ).sink(
            receiveCompletion: { _ in },
            receiveValue: { [weak self] doc in
                guard let self, let doc else { return }
                self.lock.withLock {
                    self.cache.referralStats = doc
                    self.cache.updatedAtMs = Int64(Date().timeIntervalSince1970 * 1000)
                }
                self.saveCacheToDisk()
                self.onReferralStatsUpdated?(doc)
            }
        )

        lock.withLock {
            wsCancellable = wsSub
            conversationsCancellable = convSub
            projectsCancellable = projSub
            environmentsCancellable = envSub
            balanceCancellable = balSub
            referralCancellable = refSub
        }
    }

    /// Switches reactive `events:listEvents` + `events:listStreamDeltas` subscriptions to the open conversation.
    func setActiveConversation(_ conversationID: String?, activeTurnID explicitTurnID: String? = nil) {
        let client: ConvexSyncTransport? = lock.withLock {
            let resolvedTurn = explicitTurnID ?? cache.conversations.first(where: { $0.externalId == conversationID })?.activeTurnId
            if self.activeConversationID == conversationID && self.activeTurnID == resolvedTurn {
                return nil
            }
            self.activeConversationID = conversationID
            self.activeTurnID = resolvedTurn
            self.activeStreamDeltas = []
            self.activeEventsCancellable?.cancel()
            self.activeEventsCancellable = nil
            self.activeDeltasCancellable?.cancel()
            self.activeDeltasCancellable = nil
            return self.transport
        }
        guard let client, let conversationID, !conversationID.isEmpty else { return }
        let turnID = lock.withLock { self.activeTurnID }
        installActiveConversationSubscriptions(on: client, conversationID: conversationID, turnID: turnID)
    }

    private func installActiveConversationSubscriptions(
        on client: ConvexSyncTransport,
        conversationID: String,
        turnID: String?
    ) {
        let evArgs: [String: ConvexEncodable?] = [
            "conversationId": conversationID,
            "limit": 500.0,
        ]
        let evSub = client.subscribe(
            to: "events:listEvents",
            with: evArgs,
            yielding: [ConvexTurnEventDoc].self
        ).sink(
            receiveCompletion: { _ in },
            receiveValue: { [weak self] events in
                self?.handleActiveEventsUpdate(conversationID: conversationID, events: events)
            }
        )

        var deltaSub: AnyCancellable? = nil
        if let turnID, !turnID.isEmpty {
            let deltaArgs: [String: ConvexEncodable?] = ["turnId": turnID]
            deltaSub = client.subscribe(
                to: "events:listStreamDeltas",
                with: deltaArgs,
                yielding: [ConvexStreamDeltaDoc].self
            ).sink(
                receiveCompletion: { _ in },
                receiveValue: { [weak self] deltas in
                    self?.handleActiveStreamDeltasUpdate(conversationID: conversationID, deltas: deltas)
                }
            )
        }

        lock.withLock {
            activeEventsCancellable?.cancel()
            activeEventsCancellable = evSub
            activeDeltasCancellable?.cancel()
            activeDeltasCancellable = deltaSub
        }
    }

    private func handleConversationsUpdate(_ docs: [ConvexConversationDoc]) {
        let (activeConvID, prevActiveTurn, client, nextActiveTurn) = lock.withLock {
            () -> (String?, String?, ConvexSyncTransport?, String?) in
            cache.conversations = docs
            cache.updatedAtMs = Int64(Date().timeIntervalSince1970 * 1000)
            let nextTurn = activeConversationID.flatMap { cid in
                docs.first(where: { $0.externalId == cid })?.activeTurnId
            }
            return (activeConversationID, activeTurnID, transport, nextTurn)
        }
        saveCacheToDisk()
        onConversationsUpdated?(docs)

        // If the open conversation started or ended a remote turn, attach/detach `events:listStreamDeltas` live.
        if let activeConvID, let client, nextActiveTurn != prevActiveTurn {
            lock.withLock {
                activeTurnID = nextActiveTurn
                if nextActiveTurn == nil { activeStreamDeltas = [] }
            }
            installActiveConversationSubscriptions(on: client, conversationID: activeConvID, turnID: nextActiveTurn)
        }

        // Materialize remote conversations from Web/iOS/other Desktops when we have events cached or metadata changed.
        for doc in docs where doc.deleting != true {
            let prevRev: Double? = lock.withLock { knownRemoteRevisions[doc.externalId] }
            if prevRev == doc.revision { continue }
            lock.withLock { knownRemoteRevisions[doc.externalId] = doc.revision }
            if doc.sourceDevice == sourceDevice && prevRev == nil { continue }
            let cachedEvs = cachedEvents(for: doc.externalId)
            if !cachedEvs.isEmpty || doc.lastEventSeq == 0 {
                emitMaterializedConversation(doc, events: cachedEvs, deltas: [])
            }
        }
    }

    private func handleActiveEventsUpdate(conversationID: String, events: [ConvexTurnEventDoc]) {
        let (convDoc, deltas): (ConvexConversationDoc?, [ConvexStreamDeltaDoc]) = lock.withLock {
            let bounded = Array(events.suffix(200))
            cache.eventsByConversation[conversationID] = bounded
            // Bound total cached conversations on disk to 20 most recently active.
            if cache.eventsByConversation.count > 20 {
                let keepKeys = Set(cache.conversations.prefix(19).map(\.externalId) + [conversationID])
                cache.eventsByConversation = cache.eventsByConversation.filter { keepKeys.contains($0.key) }
            }
            cache.updatedAtMs = Int64(Date().timeIntervalSince1970 * 1000)
            return (cache.conversations.first(where: { $0.externalId == conversationID }), activeStreamDeltas)
        }
        saveCacheToDisk()
        onActiveEventsUpdated?(conversationID, events, deltas)
        if let convDoc {
            emitMaterializedConversation(convDoc, events: events, deltas: deltas)
        }
    }

    private func handleActiveStreamDeltasUpdate(conversationID: String, deltas: [ConvexStreamDeltaDoc]) {
        let (convDoc, events): (ConvexConversationDoc?, [ConvexTurnEventDoc]) = lock.withLock {
            activeStreamDeltas = deltas
            return (
                cache.conversations.first(where: { $0.externalId == conversationID }),
                cache.eventsByConversation[conversationID] ?? []
            )
        }
        onActiveEventsUpdated?(conversationID, events, deltas)
        if let convDoc {
            emitMaterializedConversation(convDoc, events: events, deltas: deltas)
        }
    }

    private func emitMaterializedConversation(
        _ doc: ConvexConversationDoc,
        events: [ConvexTurnEventDoc],
        deltas: [ConvexStreamDeltaDoc]
    ) {
        guard let chatJSON = Self.materializeChatJSON(conversation: doc, events: events, streamDeltas: deltas) else { return }
        let remote = RemoteCloudConversation(
            conversationID: doc.externalId,
            localChatID: doc.externalId,
            title: doc.title.isEmpty ? "New chat" : doc.title,
            pinned: doc.pinned,
            archived: doc.archived,
            workspace: doc.workspace,
            chatJSON: chatJSON
        )
        onRemoteConversation?(remote)
    }

    /// Folds Confect `turnEvents` + live `streamDeltas` into Desktop's local `CoderStore` chat JSON.
    static func materializeChatJSON(
        conversation: ConvexConversationDoc,
        events: [ConvexTurnEventDoc],
        streamDeltas: [ConvexStreamDeltaDoc]
    ) -> String? {
        let sortedEvents = events.sorted { $0.sequence < $1.sequence }
        let sortedDeltas = streamDeltas.sorted { $0.deltaSeq < $1.deltaSeq }

        var turnOrder: [String] = []
        var turnAsk: [String: String] = [:]
        var turnReply: [String: String] = [:]
        var turnCmds: [String: [[String: Any]]] = [:]
        var latestModel = "google/gemini-4-neon"

        for ev in sortedEvents {
            let tid = ev.turnId.isEmpty ? "_default" : ev.turnId
            if !turnOrder.contains(tid) { turnOrder.append(tid) }
            if !ev.model.isEmpty { latestModel = ev.model }
            switch ev.kind {
            case "user_message":
                turnAsk[tid] = ev.text
            case "text_delta":
                turnReply[tid, default: ""] += ev.text
            case "completed":
                if !ev.text.isEmpty {
                    let existing = turnReply[tid] ?? ""
                    if existing.isEmpty || ev.text.count >= existing.count {
                        turnReply[tid] = ev.text
                    }
                }
            case "failed":
                if !ev.text.isEmpty && (turnReply[tid] ?? "").isEmpty {
                    turnReply[tid] = ev.text
                }
            case "tool_call", "tool_result":
                var cmdObj: [String: Any] = [
                    "id": ev.toolId,
                    "tool": ev.toolName,
                    "text": ev.text,
                    "failed": ev.failed,
                ]
                if !ev.diff.isEmpty { cmdObj["diff"] = ev.diff }
                turnCmds[tid, default: []].append(cmdObj)
            default:
                break
            }
        }

        for d in sortedDeltas {
            guard d.kind == "text_delta", !d.text.isEmpty else { continue }
            let tid = d.turnId.isEmpty ? "_default" : d.turnId
            if !turnOrder.contains(tid) { turnOrder.append(tid) }
            turnReply[tid, default: ""] += d.text
        }

        var turnsJSON: [[String: Any]] = []
        for tid in turnOrder {
            turnsJSON.append([
                "ask": turnAsk[tid] ?? "",
                "reply": turnReply[tid] ?? "",
                "cmds": turnCmds[tid] ?? [],
            ])
        }
        let chatObj: [String: Any] = ["model": latestModel, "turns": turnsJSON]
        guard let bytes = try? JSONSerialization.data(withJSONObject: chatObj),
              let json = String(data: bytes, encoding: .utf8) else { return nil }
        return json
    }

    // MARK: - Durable Offline Outbox Enqueue & Idempotent `sync:applySync` Replay

    /// Writes `payload` durably to `~/.openagents/desktop/sync-outbox.jsonl` immediately (offline-safe, `$0` local Inkling safe)
    /// and attempts immediate background replay through `sync:applySync` if connected.
    @discardableResult
    func enqueueApplySync(_ payload: OfflineSyncApplyPayload) -> Bool {
        let inserted = outbox.enqueue(payload)
        if inserted {
            lock.withLock {
                guard started, flushTask == nil else { return }
                flushTask = Task.detached { [weak self] in
                    guard let self else { return }
                    _ = await self.flushOutbox(ignoreBackoff: false)
                    self.lock.withLock { self.flushTask = nil }
                }
            }
        }
        return inserted
    }

    /// Replays queued `OfflineSyncOutbox` operations FIFO through Confect `sync:applySync`.
    /// Replays are strictly idempotent by `operation` + canonical payload SHA-256 (zero duplicates!).
    @discardableResult
    func flushOutbox(ignoreBackoff: Bool = true) async -> Int {
        guard let client: ConvexSyncTransport = lock.withLock({ transport }) else { return 0 }
        return await outbox.flush(ignoreBackoff: ignoreBackoff) { payload in
            let args = ConvexSyncArgs.encodeApplySync(payload)
            do {
                let reply: ConvexSyncReplyDoc = try await client.mutation("sync:applySync", with: args)
                return .applied(replayed: reply.replayed)
            } catch let err as ClientError {
                return Self.classifySyncError(err)
            } catch {
                return .transientFailure(reason: error.localizedDescription)
            }
        }
    }

    static func classifySyncError(_ error: ClientError) -> OutboxReplayOutcome {
        switch error {
        case .ConvexError(let data):
            if data.contains("SyncConflictError") || data.contains("InvalidSyncRequestError") {
                return .permanentFailure(reason: data)
            }
            return .transientFailure(reason: data)
        case .ServerError(let msg), .InternalError(let msg):
            return .transientFailure(reason: msg)
        }
    }

    // MARK: - Enrolled Computer Presence & Scoped Terminal Exec Relay (Outbound WSS Only)

    /// Enables or disables Enrolled Computer relay over the shared Convex WebSocket.
    /// When enabled, registers this Mac (`desktop:registerHost`), starts 30s heartbeats (`desktop:heartbeatHost`),
    /// and subscribes to `desktop:pendingForHost`. When disabled, revokes active grants (`desktop:revokeHost`).
    func setEnrolled(_ enable: Bool, workspaceRoots: [String], label: String? = nil) async {
        let normalizedRoots = DesktopWorkspacePolicy.normalizeWorkspaceRoots(workspaceRoots)
        let (client, currentID, wasEnrolled): (ConvexSyncTransport?, String, Bool) = lock.withLock {
            let prev = enrolled
            enrolled = enable
            admittedWorkspaceRoots = normalizedRoots
            if let label, !label.isEmpty { hostLabel = label }
            return (transport, hostID, prev)
        }

        if enable {
            guard let client else { return }
            await activateEnrolledHostRelay(on: client)
        } else {
            let hb: Task<Void, Never>? = lock.withLock {
                pendingExecsCancellable?.cancel()
                pendingExecsCancellable = nil
                let t = heartbeatTask
                heartbeatTask = nil
                return t
            }
            hb?.cancel()
            if wasEnrolled, let client {
                let revokeArgs: [String: ConvexEncodable?] = [
                    "hostId": currentID,
                    "reason": "unenrolled_on_desktop",
                ]
                if let res: ConvexRevokeHostResultDoc = try? await client.mutation("desktop:revokeHost", with: revokeArgs) {
                    let nextEpoch = Int(res.epoch)
                    lock.withLock { hostEpoch = nextEpoch }
                    onHostEpochChanged?(nextEpoch)
                }
            }
        }
    }

    /// Updates admitted workspace roots for an already-enrolled Mac and pushes them via `desktop:heartbeatHost`.
    func updateAdmittedWorkspaceRoots(_ roots: [String]) async {
        let normalized = DesktopWorkspacePolicy.normalizeWorkspaceRoots(roots)
        let shouldPush: Bool = lock.withLock {
            admittedWorkspaceRoots = normalized
            return enrolled && transport != nil
        }
        if shouldPush {
            await sendHeartbeat()
        }
    }

    private func activateEnrolledHostRelay(on client: ConvexSyncTransport) async {
        let registered = await registerHost(on: client)
        guard registered else { return }

        let currentHostID = lock.withLock { hostID }
        let subArgs: [String: ConvexEncodable?] = [
            "hostId": currentHostID,
            "limit": 20.0,
        ]
        let pendingSub = client.subscribe(
            to: "desktop:pendingForHost",
            with: subArgs,
            yielding: [ConvexDesktopExecDoc].self
        ).sink(
            receiveCompletion: { _ in },
            receiveValue: { [weak self] pending in
                self?.handlePendingExecs(pending)
            }
        )

        let intervalNs = UInt64(heartbeatIntervalSeconds * 1_000_000_000)
        let hbTask = Task.detached { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: intervalNs)
                guard !Task.isCancelled, let self, self.isEnrolled else { break }
                await self.sendHeartbeat()
            }
        }

        lock.withLock {
            pendingExecsCancellable?.cancel()
            pendingExecsCancellable = pendingSub
            heartbeatTask?.cancel()
            heartbeatTask = hbTask
        }
    }

    @discardableResult
    private func registerHost(on client: ConvexSyncTransport) async -> Bool {
        let (hid, label, gen, roots): (String, String, Int, [String]) = lock.withLock {
            let g = hostGeneration
            hostGeneration += 1
            return (hostID, hostLabel, g, admittedWorkspaceRoots)
        }
        guard DesktopWorkspacePolicy.isValidHostID(hid) else { return false }
        let encRoots: [ConvexEncodable?] = roots.map { $0 }
        let encCaps: [ConvexEncodable?] = ["observe", "operate", "terminal", "inkling-local", "oa-worker"]
        let args: [String: ConvexEncodable?] = [
            "hostId": hid,
            "label": label,
            "hostname": ProcessInfo.processInfo.hostName,
            "platform": "macos",
            "arch": "arm64",
            "generation": Double(gen),
            "workspaceRoots": encRoots,
            "capabilities": encCaps,
        ]
        do {
            let doc: ConvexDesktopHostDoc = try await client.mutation("desktop:registerHost", with: args)
            let epoch = Int(doc.epoch)
            lock.withLock { hostEpoch = epoch }
            onHostEpochChanged?(epoch)
            return true
        } catch {
            return false
        }
    }

    @discardableResult
    func sendHeartbeat() async -> Bool {
        let (client, hid, roots, isOn): (ConvexSyncTransport?, String, [String], Bool) = lock.withLock {
            (transport, hostID, admittedWorkspaceRoots, enrolled)
        }
        guard isOn, let client else { return false }
        let encRoots: [ConvexEncodable?] = roots.map { $0 }
        let args: [String: ConvexEncodable?] = [
            "hostId": hid,
            "workspaceRoots": encRoots,
        ]
        do {
            let doc: ConvexDesktopHostDoc = try await client.mutation("desktop:heartbeatHost", with: args)
            let epoch = Int(doc.epoch)
            let changed: Bool = lock.withLock {
                let c = hostEpoch != epoch
                hostEpoch = epoch
                return c
            }
            if changed { onHostEpochChanged?(epoch) }
            return true
        } catch let err as ClientError {
            if case .ConvexError(let data) = err, data.contains("not_found") {
                return await registerHost(on: client)
            }
            return false
        } catch {
            return false
        }
    }

    private func handlePendingExecs(_ execs: [ConvexDesktopExecDoc]) {
        for exec in execs where exec.status == "pending" {
            let shouldProcess: Bool = lock.withLock {
                guard enrolled, !handledExecIDs.contains(exec.execId) else { return false }
                handledExecIDs.insert(exec.execId)
                if handledExecIDs.count > 512 {
                    handledExecIDs.removeAll()
                    handledExecIDs.insert(exec.execId)
                }
                return true
            }
            guard shouldProcess else { continue }
            Task.detached { [weak self] in
                await self?.processPendingExec(exec)
            }
        }
    }

    /// Processes a single pending Enrolled Computer exec, enforcing local epoch & workspace-root admission
    /// BEFORE claiming/spawning any process.
    func processPendingExec(_ exec: ConvexDesktopExecDoc) async {
        let (client, hid, localEpoch, roots, isOn): (ConvexSyncTransport?, String, Int, [String], Bool) = lock.withLock {
            (transport, hostID, hostEpoch, admittedWorkspaceRoots, enrolled)
        }
        guard isOn, let client else { return }

        // 1. Local defense-in-depth revocation epoch check.
        if localEpoch > 0 && Int(exec.epoch) != localEpoch {
            await reportCompleteExec(
                on: client,
                execId: exec.execId,
                outcome: DesktopExecOutcome(
                    status: "refused",
                    exitCode: nil,
                    signal: nil,
                    stdout: "",
                    stderr: "",
                    truncated: false,
                    durationMs: 0,
                    refusalCode: "stale_epoch",
                    error: "Exec epoch \(Int(exec.epoch)) does not match current host epoch \(localEpoch)."
                )
            )
            return
        }

        // 2. Local defense-in-depth workspace-root + symlink confinement check.
        guard let verifiedCwd = DesktopWorkspacePolicy.resolveAndVerifyCwd(
            exec.cwd,
            admittedRoots: roots,
            verifySymlinksOnDisk: verifySymlinksOnDisk
        ) else {
            await reportCompleteExec(
                on: client,
                execId: exec.execId,
                outcome: DesktopExecOutcome(
                    status: "refused",
                    exitCode: nil,
                    signal: nil,
                    stdout: "",
                    stderr: "",
                    truncated: false,
                    durationMs: 0,
                    refusalCode: "outside_workspace",
                    error: "Working directory \"\(exec.cwd)\" is outside admitted workspace roots."
                )
            )
            return
        }

        let trimmedCmd = exec.command.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedCmd.isEmpty else {
            await reportCompleteExec(
                on: client,
                execId: exec.execId,
                outcome: DesktopExecOutcome(
                    status: "refused",
                    exitCode: nil,
                    signal: nil,
                    stdout: "",
                    stderr: "",
                    truncated: false,
                    durationMs: 0,
                    refusalCode: "malformed",
                    error: "Command must be non-empty."
                )
            )
            return
        }

        // 3. Atomically claim on Convex (`desktop:claimExec`); skip if already claimed or epoch revoked server-side.
        let claimArgs: [String: ConvexEncodable?] = [
            "execId": exec.execId,
            "claimedBy": hid,
        ]
        do {
            let claimed: ConvexDesktopExecDoc = try await client.mutation("desktop:claimExec", with: claimArgs)
            guard claimed.status == "claimed" else { return }
        } catch let err as ClientError {
            if case .ConvexError(let data) = err, data.contains("stale_epoch") {
                _ = await sendHeartbeat()
            }
            return
        } catch {
            return
        }

        // 4. Execute scoped command and report completion (`desktop:completeExec`).
        let outcome = await execRunner(trimmedCmd, verifiedCwd, Int(exec.timeoutMs))
        await reportCompleteExec(on: client, execId: exec.execId, outcome: outcome)
    }

    private func reportCompleteExec(
        on client: ConvexSyncTransport,
        execId: String,
        outcome: DesktopExecOutcome
    ) async {
        var args: [String: ConvexEncodable?] = [
            "execId": execId,
            "status": outcome.status,
            "exitCode": outcome.exitCode.map { Double($0) },
            "signal": outcome.signal,
            "stdout": OfflineSyncOutbox.sanitizeUTF8(outcome.stdout, maxBytes: DesktopWorkspacePolicy.stdoutInlineCapBytes),
            "stderr": OfflineSyncOutbox.sanitizeUTF8(outcome.stderr, maxBytes: DesktopWorkspacePolicy.stdoutInlineCapBytes),
            "truncated": outcome.truncated,
            "durationMs": Double(max(0, outcome.durationMs)),
        ]
        if let code = outcome.refusalCode, !code.isEmpty { args["refusalCode"] = code }
        if let err = outcome.error, !err.isEmpty { args["error"] = OfflineSyncOutbox.sanitizeUTF8(err, maxBytes: 2048) }
        let _: ConvexDesktopExecDoc? = try? await client.mutation("desktop:completeExec", with: args)
    }

    // MARK: - Private Helpers (Cache & Host ID Persistence)

    private func cancelAllSubscriptionsLocked() {
        wsCancellable?.cancel(); wsCancellable = nil
        conversationsCancellable?.cancel(); conversationsCancellable = nil
        projectsCancellable?.cancel(); projectsCancellable = nil
        environmentsCancellable?.cancel(); environmentsCancellable = nil
        balanceCancellable?.cancel(); balanceCancellable = nil
        referralCancellable?.cancel(); referralCancellable = nil
        activeEventsCancellable?.cancel(); activeEventsCancellable = nil
        activeDeltasCancellable?.cancel(); activeDeltasCancellable = nil
        pendingExecsCancellable?.cancel(); pendingExecsCancellable = nil
    }

    private func loadCacheFromDisk() {
        guard let data = try? Data(contentsOf: cacheURL),
              let decoded = try? JSONDecoder().decode(ConvexDesktopDiskCache.self, from: data) else {
            return
        }
        lock.withLock { cache = decoded }
    }

    private func saveCacheToDisk() {
        let snapshot: ConvexDesktopDiskCache = lock.withLock { cache }
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        guard let data = try? encoder.encode(snapshot) else { return }
        let dir = cacheURL.deletingLastPathComponent()
        let fm = FileManager.default
        try? fm.createDirectory(at: dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let tmp = dir.appendingPathComponent(".\(cacheURL.lastPathComponent).tmp.\(UUID().uuidString)")
        do {
            try data.write(to: tmp, options: [])
            try fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: tmp.path)
            if fm.fileExists(atPath: cacheURL.path) {
                _ = try fm.replaceItemAt(cacheURL, withItemAt: tmp)
            } else {
                try fm.moveItem(at: tmp, to: cacheURL)
            }
            try fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: cacheURL.path)
        } catch {
            try? fm.removeItem(at: tmp)
        }
    }

    private static func loadOrCreateHostID(at url: URL) -> String {
        if let raw = try? String(contentsOf: url, encoding: .utf8) {
            let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            if DesktopWorkspacePolicy.isValidHostID(trimmed) {
                return trimmed
            }
        }
        let fresh = "mac_" + UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased().prefix(16)
        let dir = url.deletingLastPathComponent()
        let fm = FileManager.default
        try? fm.createDirectory(at: dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        fm.createFile(atPath: url.path, contents: Data((fresh + "\n").utf8), attributes: [.posixPermissions: 0o600])
        return fresh
    }
}
