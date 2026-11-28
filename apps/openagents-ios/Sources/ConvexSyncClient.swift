// Firm reason: 6 (iOS ConvexMobile reactive WebSocket sync client, Option A1 Custom JWT /api/auth/sync-token auth bridge, and Confect wire decoders/projections).
import Combine
import ConvexMobile
import Foundation

extension AppAuth {
    /// Builds authorized HTTP headers (`Authorization: Bearer oa_at_...` plus device-binding headers),
    /// refreshing the access token via `OA-Device-Proof` automatically when stale.
    func authorizedHeaders(for path: String) async throws -> [String: String] {
        guard let url = URL(string: origin + path) else {
            throw Failure.unreachable
        }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalAndRemoteCacheData, timeoutInterval: 15)
        request.httpMethod = "POST"
        let authed = try await authorize(request)
        var headers = deviceHeaders(for: path)
        if let bearer = authed.value(forHTTPHeaderField: "Authorization") {
            headers["Authorization"] = bearer
        }
        headers["Accept"] = "application/json"
        return headers
    }
}

/// Decodes Convex JS numbers (`v.number()` -> JSON int or float64 such as `1795875000000.0` or `{"$float": ...}`)
/// as well as Convex 64-bit integers (`{"$integer": ...}`) cleanly into `Int64`.
struct ConvexInt64: Codable, Equatable, Hashable, Sendable {
    let value: Int64

    init(_ value: Int64) {
        self.value = value
    }

    init(from decoder: Decoder) throws {
        if let container = try? decoder.container(keyedBy: SpecialKey.self) {
            if let b64 = try? container.decode(String.self, forKey: .integer),
               let data = Data(base64Encoded: b64),
               data.count >= MemoryLayout<Int64>.size {
                let raw = data.withUnsafeBytes { $0.load(as: Int64.self) }
                self.value = Int64(littleEndian: raw)
                return
            }
            if let b64 = try? container.decode(String.self, forKey: .float),
               let data = Data(base64Encoded: b64),
               data.count >= MemoryLayout<UInt64>.size {
                let bits = data.withUnsafeBytes { $0.load(as: UInt64.self) }
                let d = Double(bitPattern: UInt64(littleEndian: bits))
                self.value = d.isFinite ? Int64(d.rounded()) : 0
                return
            }
        }
        let single = try decoder.singleValueContainer()
        if let i = try? single.decode(Int64.self) {
            self.value = i
        } else if let d = try? single.decode(Double.self) {
            self.value = d.isFinite ? Int64(d.rounded()) : 0
        } else {
            throw DecodingError.typeMismatch(
                Int64.self,
                DecodingError.Context(
                    codingPath: decoder.codingPath,
                    debugDescription: "Expected Convex numeric value or $integer/$float object"
                )
            )
        }
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(value)
    }

    private enum SpecialKey: String, CodingKey {
        case integer = "$integer"
        case float = "$float"
    }
}

/// Response returned by `POST /api/auth/sync-token` minting an Option A1 RS256 Convex sync JWT.
struct SyncTokenResponse: Codable, Equatable, Sendable {
    let token: String
    let expiresAtMs: Int64
    let issuer: String
    let audience: String
    let accountId: String
    let sid: String
    let convexUrl: String?
    let kid: String?
    let trust: String?

    init(
        token: String,
        expiresAtMs: Int64,
        issuer: String = "https://openagents.com",
        audience: String = "openagents-sync",
        accountId: String,
        sid: String,
        convexUrl: String? = nil,
        kid: String? = nil,
        trust: String? = nil
    ) {
        self.token = token
        self.expiresAtMs = expiresAtMs
        self.issuer = issuer
        self.audience = audience
        self.accountId = accountId
        self.sid = sid
        self.convexUrl = convexUrl
        self.kid = kid
        self.trust = trust
    }

    enum CodingKeys: String, CodingKey {
        case token
        case expiresAtMs
        case expiresAtMsSnake = "expires_at_ms"
        case issuer
        case audience
        case accountId
        case accountIdSnake = "account_id"
        case sid
        case convexUrl
        case convexUrlSnake = "convex_url"
        case kid
        case trust
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let rawToken = try c.decode(String.self, forKey: .token).trimmingCharacters(in: .whitespacesAndNewlines)
        guard !rawToken.isEmpty else {
            throw DecodingError.dataCorruptedError(forKey: .token, in: c, debugDescription: "Empty sync token")
        }
        self.token = rawToken
        if let exp = try c.decodeIfPresent(ConvexInt64.self, forKey: .expiresAtMs) {
            self.expiresAtMs = exp.value
        } else if let expSnake = try c.decodeIfPresent(ConvexInt64.self, forKey: .expiresAtMsSnake) {
            self.expiresAtMs = expSnake.value
        } else {
            throw DecodingError.keyNotFound(
                CodingKeys.expiresAtMs,
                DecodingError.Context(codingPath: decoder.codingPath, debugDescription: "Missing expiresAtMs")
            )
        }
        self.issuer = (try c.decodeIfPresent(String.self, forKey: .issuer)) ?? "https://openagents.com"
        self.audience = (try c.decodeIfPresent(String.self, forKey: .audience)) ?? "openagents-sync"
        let camelAccountId = try c.decodeIfPresent(String.self, forKey: .accountId)
        let snakeAccountId = try c.decodeIfPresent(String.self, forKey: .accountIdSnake)
        self.accountId = camelAccountId ?? snakeAccountId ?? ""
        self.sid = (try c.decodeIfPresent(String.self, forKey: .sid)) ?? ""
        let camelConvexUrl = try c.decodeIfPresent(String.self, forKey: .convexUrl)
        let snakeConvexUrl = try c.decodeIfPresent(String.self, forKey: .convexUrlSnake)
        let rawUrl = camelConvexUrl ?? snakeConvexUrl
        if let rawUrl {
            let trimmed = CloudAPIBase.stripTrailingSlash(rawUrl.trimmingCharacters(in: .whitespacesAndNewlines))
            self.convexUrl = trimmed.isEmpty ? nil : trimmed
        } else {
            self.convexUrl = nil
        }
        self.kid = try c.decodeIfPresent(String.self, forKey: .kid)
        self.trust = try c.decodeIfPresent(String.self, forKey: .trust)
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(token, forKey: .token)
        try c.encode(expiresAtMs, forKey: .expiresAtMs)
        try c.encode(issuer, forKey: .issuer)
        try c.encode(audience, forKey: .audience)
        try c.encode(accountId, forKey: .accountId)
        try c.encode(sid, forKey: .sid)
        try c.encodeIfPresent(convexUrl, forKey: .convexUrl)
        try c.encodeIfPresent(kid, forKey: .kid)
        try c.encodeIfPresent(trust, forKey: .trust)
    }

    var resolvedConvexUrl: String {
        if let convexUrl, !convexUrl.isEmpty, URL(string: convexUrl) != nil {
            return CloudAPIBase.stripTrailingSlash(convexUrl)
        }
        if let override = CloudAPIBase.convexOriginOverride {
            return override
        }
        return CloudAPIBase.defaultConvexOrigin
    }

    func isFresh(nowMs: Int64 = Int64(Date().timeIntervalSince1970 * 1000), leewayMs: Int64 = 60_000) -> Bool {
        !token.isEmpty && (expiresAtMs - leewayMs) > nowMs
    }

    /// Delay until proactive token renewal fires before `expiresAtMs`.
    func proactiveRefreshDelaySeconds(nowMs: Int64 = Int64(Date().timeIntervalSince1970 * 1000)) -> TimeInterval {
        let remainingMs = max(0, expiresAtMs - nowMs)
        if remainingMs <= 15_000 {
            return 5.0
        }
        let marginMs = min(60_000, remainingMs / 4)
        let waitMs = max(5_000, remainingMs - marginMs)
        return TimeInterval(waitMs) / 1000.0
    }
}

enum SyncTokenError: Error, Equatable, LocalizedError {
    case loggedOut
    case unavailable(statusCode: Int)
    case unauthorized
    case invalidResponse(String)
    case network(String)

    var isEndpointUnavailable: Bool {
        if case .unavailable = self { return true }
        return false
    }

    var errorDescription: String? {
        switch self {
        case .loggedOut:
            return "Log in to OpenAgents to connect live sync."
        case .unavailable(let code):
            return "Convex sync token endpoint unavailable (HTTP \(code))."
        case .unauthorized:
            return "Session expired. Log in again to reconnect sync."
        case .invalidResponse(let detail):
            return "Invalid sync token response: \(detail)"
        case .network(let detail):
            return detail
        }
    }
}

/// Option A1 Custom JWT `ConvexMobile.AuthProvider` backed by `POST /api/auth/sync-token`.
/// Caches the minted RS256 JWT, renews proactively before `expiresAtMs`, pushes refreshed tokens
/// into `ConvexClientWithAuth`, and clears memory cleanly on sign-out without touching Spark Wallet Keychain.
final class OpenAgentsConvexAuthProvider: ConvexMobile.AuthProvider, @unchecked Sendable {
    typealias T = SyncTokenResponse
    typealias FetchSyncToken = @Sendable () async throws -> SyncTokenResponse

    private actor State {
        var cached: SyncTokenResponse?
        var onIdToken: (@Sendable (String?) -> Void)?
        var refreshTask: Task<Void, Never>?

        func getCached() -> SyncTokenResponse? { cached }
        func setCached(_ response: SyncTokenResponse?) { cached = response }
        func setOnIdToken(_ handler: (@Sendable (String?) -> Void)?) { onIdToken = handler }
        func getOnIdToken() -> (@Sendable (String?) -> Void)? { onIdToken }

        func replaceRefreshTask(_ next: Task<Void, Never>?) {
            refreshTask?.cancel()
            refreshTask = next
        }

        func clearAll() {
            refreshTask?.cancel()
            refreshTask = nil
            cached = nil
            onIdToken = nil
        }
    }

    static let syncTokenPath = "/api/auth/sync-token"

    private let state = State()
    private let fetcher: FetchSyncToken
    private let nowMsProvider: @Sendable () -> Int64
    private let freshnessLeewayMs: Int64

    init(
        auth: AppAuth,
        session: URLSession = .shared,
        freshnessLeewayMs: Int64 = 60_000,
        nowMsProvider: @escaping @Sendable () -> Int64 = { Int64(Date().timeIntervalSince1970 * 1000) }
    ) {
        self.freshnessLeewayMs = freshnessLeewayMs
        self.nowMsProvider = nowMsProvider
        self.fetcher = {
            try await Self.requestSyncToken(auth: auth, session: session)
        }
    }

    init(
        fetcher: @escaping FetchSyncToken,
        freshnessLeewayMs: Int64 = 60_000,
        nowMsProvider: @escaping @Sendable () -> Int64 = { Int64(Date().timeIntervalSince1970 * 1000) }
    ) {
        self.fetcher = fetcher
        self.freshnessLeewayMs = freshnessLeewayMs
        self.nowMsProvider = nowMsProvider
    }

    deinit {
        let s = state
        Task { await s.clearAll() }
    }

    static func requestSyncToken(auth: AppAuth, session: URLSession = .shared) async throws -> SyncTokenResponse {
        guard auth.loggedIn else {
            throw SyncTokenError.loggedOut
        }
        guard let url = URL(string: auth.origin + syncTokenPath) else {
            throw SyncTokenError.network("Invalid OpenAgents API origin.")
        }
        let headers: [String: String]
        do {
            headers = try await auth.authorizedHeaders(for: syncTokenPath)
        } catch let failure as AppAuth.Failure {
            if case .said(let msg) = failure, msg.lowercased().contains("log in") {
                throw SyncTokenError.unauthorized
            }
            throw SyncTokenError.network(failure.localizedDescription)
        } catch {
            throw SyncTokenError.network(error.localizedDescription)
        }

        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalAndRemoteCacheData, timeoutInterval: 15)
        request.httpMethod = "POST"
        for (k, v) in headers {
            request.setValue(v, forHTTPHeaderField: k)
        }

        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: request)
        } catch {
            throw SyncTokenError.network(error.localizedDescription)
        }

        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        if status == 404 || status == 405 || status == 501 || status == 503 {
            throw SyncTokenError.unavailable(statusCode: status)
        }
        if status == 401 || status == 403 {
            throw SyncTokenError.unauthorized
        }
        guard (200..<300).contains(status) else {
            throw SyncTokenError.network("Sync token endpoint returned HTTP \(status).")
        }
        do {
            return try JSONDecoder().decode(SyncTokenResponse.self, from: data)
        } catch {
            throw SyncTokenError.invalidResponse(error.localizedDescription)
        }
    }

    /// Fetches and caches a fresh RS256 sync token up-front so `ConvexSyncClient` can resolve `convexUrl`
    /// before instantiating `ConvexClientWithAuth` without double-POSTing `/api/auth/sync-token`.
    func fetchInitialToken() async throws -> SyncTokenResponse {
        let now = nowMsProvider()
        if let existing = await state.getCached(), existing.isFresh(nowMs: now, leewayMs: freshnessLeewayMs) {
            return existing
        }
        let fresh = try await fetcher()
        await state.setCached(fresh)
        return fresh
    }

    func cachedToken() async -> SyncTokenResponse? {
        await state.getCached()
    }

    func login(onIdToken: @Sendable @escaping (String?) -> Void) async throws -> SyncTokenResponse {
        await state.setOnIdToken(onIdToken)
        let now = nowMsProvider()
        if let existing = await state.getCached(), existing.isFresh(nowMs: now, leewayMs: freshnessLeewayMs) {
            await scheduleProactiveRefresh(for: existing)
            return existing
        }
        let fresh = try await fetcher()
        await state.setCached(fresh)
        await scheduleProactiveRefresh(for: fresh)
        return fresh
    }

    func loginFromCache(onIdToken: @Sendable @escaping (String?) -> Void) async throws -> SyncTokenResponse {
        await state.setOnIdToken(onIdToken)
        let now = nowMsProvider()
        if let existing = await state.getCached(), existing.isFresh(nowMs: now, leewayMs: freshnessLeewayMs) {
            await scheduleProactiveRefresh(for: existing)
            return existing
        }
        let fresh = try await fetcher()
        await state.setCached(fresh)
        await scheduleProactiveRefresh(for: fresh)
        return fresh
    }

    func logout() async throws {
        await state.clearAll()
    }

    func extractIdToken(from authResult: SyncTokenResponse) -> String {
        authResult.token
    }

    private func scheduleProactiveRefresh(for token: SyncTokenResponse) async {
        let delaySec = token.proactiveRefreshDelaySeconds(nowMs: nowMsProvider())
        let task = Task { [weak self] in
            var nextDelay = delaySec
            while !Task.isCancelled {
                let ns = UInt64(max(1.0, nextDelay) * 1_000_000_000.0)
                try? await Task.sleep(nanoseconds: ns)
                guard !Task.isCancelled, let self else { return }
                do {
                    let refreshed = try await self.fetcher()
                    guard !Task.isCancelled else { return }
                    await self.state.setCached(refreshed)
                    let callback = await self.state.getOnIdToken()
                    callback?(refreshed.token)
                    nextDelay = refreshed.proactiveRefreshDelaySeconds(nowMs: self.nowMsProvider())
                } catch let err as SyncTokenError where err == .unauthorized || err == .loggedOut {
                    await self.state.setCached(nil)
                    let callback = await self.state.getOnIdToken()
                    callback?(nil)
                    return
                } catch {
                    // Transient network failure: retry in 15s while keeping the current session alive.
                    nextDelay = 15.0
                }
            }
        }
        await state.replaceRefreshTask(task)
    }
}

// MARK: - Confect Public Function Decodable Wire Models

struct ConvexAccountPreferencesDoc: Decodable, Equatable, Sendable {
    let defaultModel: String?
    let defaultEnvironmentId: String?
    let theme: String?
}

struct ConvexAccountProfileDoc: Decodable, Equatable, Sendable {
    let accountId: String
    let email: String?
    let displayName: String?
    let avatarUrl: String?
    let workosOrgId: String?
    let preferences: ConvexAccountPreferencesDoc?
    let updatedMs: ConvexInt64?
}

struct ConvexAccountMeDoc: Decodable, Equatable, Sendable {
    let accountId: String
    let sid: String
    let trust: String
    let email: String?
    let orgId: String?
    let profile: ConvexAccountProfileDoc?
}

struct ConvexAccountBalanceDoc: Decodable, Equatable, Sendable {
    let accountId: String
    let paidMsat: ConvexInt64
    let promoMicros: ConvexInt64
    let promoNearestExpiryMs: ConvexInt64?
    let updatedMs: ConvexInt64

    func toBalanceFields() -> (creditMsat: Int64, promoMicros: Int64, promoExpiresAt: String) {
        let expiryISO: String
        if let expMs = promoNearestExpiryMs?.value, expMs > 0 {
            let date = Date(timeIntervalSince1970: Double(expMs) / 1000.0)
            expiryISO = ISO8601DateFormatter().string(from: date)
        } else {
            expiryISO = ""
        }
        return (
            creditMsat: max(0, paidMsat.value),
            promoMicros: max(0, promoMicros.value),
            promoExpiresAt: expiryISO
        )
    }
}

struct ConvexReferralStatsDoc: Decodable, Equatable, Sendable {
    let accountId: String
    let code: String
    let vanityHandle: String?
    let pendingCount: ConvexInt64
    let activatedCount: ConvexInt64
    let earnedMicros: ConvexInt64
    let kickbackMicros: ConvexInt64
    let updatedMs: ConvexInt64

    func toCloudReferralStats() -> CloudReferralStats {
        CloudReferralStats(
            code: code,
            vanityHandle: vanityHandle,
            pendingCount: max(0, pendingCount.value),
            activatedCount: max(0, activatedCount.value),
            earnedMicros: max(0, earnedMicros.value),
            kickbackMicros: max(0, kickbackMicros.value),
            updatedAtMs: updatedMs.value
        )
    }
}

struct ConvexConversationDoc: Decodable, Equatable, Sendable {
    let accountId: String?
    let externalId: String
    let projectId: String?
    let title: String
    let pinned: Bool
    let archived: Bool
    let revision: ConvexInt64
    let sourceDevice: String
    let workspace: String
    let lastEventSeq: ConvexInt64
    let activeTurnId: String?
    let deleting: Bool?
    let createdMs: ConvexInt64?
    let updatedMs: ConvexInt64

    func toMobileConversation(
        preserving existing: MobileCloudConversation?,
        defaultModel: String
    ) -> MobileCloudConversation {
        let resolvedTitle = title.isEmpty ? (existing?.title ?? "Cloud chat") : title
        return MobileCloudConversation(
            id: externalId,
            title: resolvedTitle,
            model: existing?.model ?? defaultModel,
            workspace: workspace.isEmpty ? (existing?.workspace ?? "") : workspace,
            revision: revision.value,
            updatedAtMs: updatedMs.value,
            pinned: pinned,
            archived: archived,
            activeTurnID: activeTurnId ?? "",
            compute: existing?.compute ?? "cloud",
            sourceDevice: sourceDevice.isEmpty ? (existing?.sourceDevice ?? "cloud") : sourceDevice,
            turns: existing?.turns ?? [],
            items: existing?.items ?? []
        )
    }
}

struct ConvexUsageDoc: Decodable, Equatable, Sendable {
    let input: ConvexInt64
    let output: ConvexInt64
    let cacheRead: ConvexInt64
    let cacheWrite: ConvexInt64
    let reasoning: ConvexInt64
    let ttftMs: ConvexInt64?
    let decodeMs: ConvexInt64?
}

struct ConvexTurnEventDoc: Decodable, Equatable, Sendable {
    let accountId: String?
    let conversationId: String
    let turnId: String
    let sequence: ConvexInt64
    let kind: String
    let text: String?
    let blobStorageId: String?
    let blobByteLength: ConvexInt64?
    let toolId: String?
    let toolName: String?
    let toolArgs: String?
    let diff: String?
    let failed: Bool?
    let approvalStatus: String?
    let ticket: ConvexInt64?
    let question: Bool?
    let options: [String]?
    let compute: String?
    let model: String?
    let costMsat: ConvexInt64?
    let sourceDevice: String?
    let workspace: String?
    let usage: ConvexUsageDoc?
    let stopReason: String?
    let createdMs: ConvexInt64?
}

struct ConvexStreamDeltaDoc: Decodable, Equatable, Sendable {
    let accountId: String?
    let conversationId: String
    let turnId: String
    let deltaSeq: ConvexInt64
    let kind: String
    let text: String
    let createdMs: ConvexInt64?
}

struct ConvexProjectDoc: Decodable, Equatable, Sendable {
    let accountId: String?
    let projectId: String
    let name: String
    let githubRepo: String
    let instructions: String
    let defaultEnvironmentId: String?
    let createdMs: ConvexInt64?
    let updatedMs: ConvexInt64

    func toCloudProject(preserving existing: CloudProject?) -> CloudProject {
        CloudProject(
            id: projectId,
            revision: existing?.revision ?? 1,
            name: name,
            description: instructions,
            repoCanonical: githubRepo,
            updatedAtMs: updatedMs.value
        )
    }
}

struct ConvexEnvironmentRepoDoc: Decodable, Equatable, Sendable {
    let slug: String
    let ref: String?
    let dir: String?

    func toCloudSandboxRepo() -> CloudSandboxRepo {
        CloudSandboxRepo(
            slug: slug,
            ref: ref ?? "main",
            dir: dir ?? ""
        )
    }
}

struct ConvexEnvironmentDoc: Decodable, Equatable, Sendable {
    let accountId: String?
    let envId: String
    let name: String
    let description: String
    let image: String
    let repos: [ConvexEnvironmentRepoDoc]
    let setupCommand: String
    let isDefault: Bool
    let updatedMs: ConvexInt64

    func toCloudSandboxEnvironment() -> CloudSandboxEnvironment {
        CloudSandboxEnvironment(
            id: envId,
            name: name,
            description: description,
            image: image,
            repos: repos.map { $0.toCloudSandboxRepo() },
            setupCommand: setupCommand,
            isDefault: isDefault,
            updatedAtMs: updatedMs.value
        )
    }
}

struct ConvexDesktopHostDoc: Decodable, Equatable, Sendable {
    let accountId: String?
    let hostId: String
    let label: String
    let hostname: String
    let platform: String
    let arch: String
    let generation: ConvexInt64
    let epoch: ConvexInt64
    let workspaceRoots: [String]
    let capabilities: [String]
    let lastSeenMs: ConvexInt64
    let updatedMs: ConvexInt64
}

struct ConvexDesktopGrantDoc: Decodable, Equatable, Sendable {
    let grantId: String
    let hostId: String
    let epoch: ConvexInt64
    let rights: [String]
    let workspaceRoots: [String]
    let issuedMs: ConvexInt64
    let expiresMs: ConvexInt64
    let revokedMs: ConvexInt64?
}

struct ConvexDesktopHostSummaryDoc: Decodable, Equatable, Sendable {
    let host: ConvexDesktopHostDoc
    let online: Bool
    let activeGrants: [ConvexDesktopGrantDoc]

    func toCloudEnvironment() -> CloudEnvironment {
        let displayName = host.label.isEmpty
            ? (host.hostname.isEmpty ? String(host.hostId.prefix(8)) : host.hostname)
            : host.label
        let workspaces: [CloudWorkspace] = host.workspaceRoots.enumerated().map { idx, path in
            let lastComp = URL(fileURLWithPath: path).lastPathComponent
            let name = lastComp.isEmpty || lastComp == "/" ? path : lastComp
            return CloudWorkspace(
                workspaceID: "root-\(idx)",
                name: name,
                localPath: path,
                repoRemote: "",
                repoCanonical: "",
                branch: ""
            )
        }
        return CloudEnvironment(
            hostPubkey: host.hostId,
            displayName: displayName,
            os: host.platform,
            online: online,
            lastSeenMs: host.lastSeenMs.value,
            workspaces: workspaces
        )
    }
}

struct ConvexSyncEventInput: Equatable, Sendable {
    let kind: String
    let text: String?
    let toolId: String?
    let toolName: String?
    let toolArgs: String?
    let diff: String?
    let failed: Bool?
    let stopReason: String?
    let createdMs: Int64?

    func toConvexArgs() -> [String: ConvexEncodable?] {
        var out: [String: ConvexEncodable?] = ["kind": kind]
        if let text, !text.isEmpty { out["text"] = text }
        if let toolId, !toolId.isEmpty { out["toolId"] = toolId }
        if let toolName, !toolName.isEmpty { out["toolName"] = toolName }
        if let toolArgs, !toolArgs.isEmpty { out["toolArgs"] = toolArgs }
        if let diff, !diff.isEmpty { out["diff"] = diff }
        if let failed { out["failed"] = failed }
        if let stopReason, !stopReason.isEmpty { out["stopReason"] = stopReason }
        if let createdMs, createdMs > 0 { out["createdMs"] = Double(createdMs) }
        return out
    }
}

struct ConvexSyncReplyDoc: Decodable, Equatable, Sendable {
    let schema: String
    let conversation: String
    let turn: String
    let revision: ConvexInt64
    let lastEventSeq: ConvexInt64
    let replayed: Bool
}

// MARK: - Deterministic Projection of Convex Turn Events & Ephemeral Stream Deltas

struct ConvexTranscriptProjection: Equatable, Sendable {
    let items: [CloudTranscriptItem]
    let turns: [MobileCloudTurn]
    let pendingApproval: CloudPendingApproval?
    let activeTurnID: String?
    let lastTerminalKind: String?
}

enum ConvexTranscriptBuilder {
    /// Folds durable `events:listEvents` + live ephemeral `events:listStreamDeltas` into
    /// `[CloudTranscriptItem]`, turn summaries, and active `MWW_PERMIT` approval state.
    static func build(
        events: [ConvexTurnEventDoc],
        streamDeltas: [ConvexStreamDeltaDoc]
    ) -> ConvexTranscriptProjection {
        let sortedEvents = events.sorted { lhs, rhs in
            if lhs.sequence.value != rhs.sequence.value {
                return lhs.sequence.value < rhs.sequence.value
            }
            return (lhs.createdMs?.value ?? 0) < (rhs.createdMs?.value ?? 0)
        }

        var items: [CloudTranscriptItem] = []
        var openThoughtIdxByTurn: [String: Int] = [:]
        var openAssistantIdxByTurn: [String: Int] = [:]
        var assistantSegmentByTurn: [String: Int] = [:]
        var thoughtSegmentByTurn: [String: Int] = [:]
        var toolIdxByKey: [String: Int] = [:]
        var approvalIdxByKey: [String: Int] = [:]
        var terminalTurns: Set<String> = []
        var seenTurnOrder: [String] = []
        var seenTurnSet: Set<String> = []
        var userTextByTurn: [String: String] = [:]
        var assistantTextByTurn: [String: String] = [:]
        var pendingApprovalsByKey: [String: CloudPendingApproval] = [:]
        var pendingApprovalOrder: [String] = []
        var lastTerminalKind: String?

        func recordTurn(_ turnId: String) {
            guard !turnId.isEmpty, !seenTurnSet.contains(turnId) else { return }
            seenTurnSet.insert(turnId)
            seenTurnOrder.append(turnId)
        }

        func closeOpenStreams(for turnId: String) {
            if let thIdx = openThoughtIdxByTurn.removeValue(forKey: turnId) {
                items[thIdx].complete = true
            }
            if let aIdx = openAssistantIdxByTurn.removeValue(forKey: turnId) {
                items[aIdx].complete = true
            }
        }

        func appendThought(turnId: String, text: String, startedAtMs: Int64) {
            guard !text.isEmpty else { return }
            if let idx = openThoughtIdxByTurn[turnId] {
                items[idx].text.append(text)
            } else {
                let seg = thoughtSegmentByTurn[turnId, default: 0]
                thoughtSegmentByTurn[turnId] = seg + 1
                let itemID = seg == 0 ? "\(turnId)-th" : "\(turnId)-th-\(seg)"
                items.append(CloudTranscriptItem(
                    id: itemID,
                    role: .thought,
                    text: text,
                    complete: false,
                    startedAtMs: startedAtMs
                ))
                openThoughtIdxByTurn[turnId] = items.count - 1
            }
        }

        func appendAssistant(turnId: String, text: String, startedAtMs: Int64) {
            guard !text.isEmpty else { return }
            if let thIdx = openThoughtIdxByTurn.removeValue(forKey: turnId) {
                items[thIdx].complete = true
            }
            if let idx = openAssistantIdxByTurn[turnId] {
                items[idx].text.append(text)
            } else {
                let seg = assistantSegmentByTurn[turnId, default: 0]
                assistantSegmentByTurn[turnId] = seg + 1
                let itemID = seg == 0 ? "\(turnId)-a" : "\(turnId)-a-\(seg)"
                items.append(CloudTranscriptItem(
                    id: itemID,
                    role: .assistant,
                    text: text,
                    complete: false,
                    startedAtMs: startedAtMs
                ))
                openAssistantIdxByTurn[turnId] = items.count - 1
            }
            assistantTextByTurn[turnId, default: ""].append(text)
        }

        for ev in sortedEvents {
            let turnId = ev.turnId.isEmpty ? "ev-\(ev.sequence.value)" : ev.turnId
            let createdMs = ev.createdMs?.value ?? 0
            let text = ev.text ?? ""
            recordTurn(turnId)

            switch ev.kind {
            case "user_message":
                closeOpenStreams(for: turnId)
                let itemID = userTextByTurn[turnId] == nil ? "\(turnId)-u" : "\(turnId)-u-\(ev.sequence.value)"
                items.append(CloudTranscriptItem(
                    id: itemID,
                    role: .user,
                    text: text,
                    complete: true,
                    startedAtMs: createdMs
                ))
                if userTextByTurn[turnId] == nil {
                    userTextByTurn[turnId] = text
                }

            case "thinking_delta":
                appendThought(turnId: turnId, text: text, startedAtMs: createdMs)

            case "text_delta":
                appendAssistant(turnId: turnId, text: text, startedAtMs: createdMs)

            case "tool_call":
                closeOpenStreams(for: turnId)
                let rawToolID = (ev.toolId ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                let toolKey = rawToolID.isEmpty ? "\(turnId)-tool-\(ev.sequence.value)" : "\(turnId)-\(rawToolID)"
                let toolName = (ev.toolName ?? "").isEmpty ? "Tool" : (ev.toolName ?? "Tool")
                let toolArgs = ev.toolArgs ?? text
                items.append(CloudTranscriptItem(
                    id: toolKey,
                    role: .tool,
                    text: toolArgs,
                    toolName: toolName,
                    complete: false,
                    failed: false,
                    startedAtMs: createdMs
                ))
                toolIdxByKey[toolKey] = items.count - 1

            case "tool_progress":
                let rawToolID = (ev.toolId ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                let toolKey = rawToolID.isEmpty ? "\(turnId)-tool-\(ev.sequence.value)" : "\(turnId)-\(rawToolID)"
                if let idx = toolIdxByKey[toolKey] {
                    if !text.isEmpty {
                        items[idx].text = items[idx].text.isEmpty ? text : (items[idx].text + "\n" + text)
                    }
                } else if !text.isEmpty {
                    let toolName = (ev.toolName ?? "").isEmpty ? "Tool" : (ev.toolName ?? "Tool")
                    items.append(CloudTranscriptItem(
                        id: toolKey,
                        role: .tool,
                        text: text,
                        toolName: toolName,
                        complete: false,
                        failed: false,
                        startedAtMs: createdMs
                    ))
                    toolIdxByKey[toolKey] = items.count - 1
                }

            case "tool_result":
                closeOpenStreams(for: turnId)
                let rawToolID = (ev.toolId ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                let toolKey = rawToolID.isEmpty ? "\(turnId)-tool-\(ev.sequence.value)" : "\(turnId)-\(rawToolID)"
                let failed = ev.failed ?? false
                let diff = ev.diff ?? ""
                if let idx = toolIdxByKey[toolKey] {
                    if !text.isEmpty { items[idx].text = text }
                    items[idx].complete = true
                    items[idx].failed = failed
                    if !diff.isEmpty { items[idx].diff = diff }
                } else {
                    let toolName = (ev.toolName ?? "").isEmpty ? "Tool" : (ev.toolName ?? "Tool")
                    items.append(CloudTranscriptItem(
                        id: toolKey,
                        role: .tool,
                        text: text,
                        toolName: toolName,
                        complete: true,
                        failed: failed,
                        startedAtMs: createdMs,
                        diff: diff
                    ))
                    toolIdxByKey[toolKey] = items.count - 1
                }

            case "approval":
                closeOpenStreams(for: turnId)
                let status = (ev.approvalStatus ?? "").lowercased()
                let ticket = ev.ticket?.value
                let approvalKey = ticket.map { "\(turnId)-approval-\($0)" } ?? "\(turnId)-approval"
                let toolName = ev.toolName ?? ""
                let options = ev.options ?? []
                let isQuestion = ev.question ?? false

                if status == "requested" || status.isEmpty {
                    let approval = CloudPendingApproval(
                        id: approvalKey,
                        conversationID: ev.conversationId,
                        turnID: turnId,
                        ticket: ticket,
                        toolName: toolName,
                        text: text,
                        isQuestion: isQuestion,
                        options: options,
                        createdAtMs: createdMs
                    )
                    pendingApprovalsByKey[approvalKey] = approval
                    if !pendingApprovalOrder.contains(approvalKey) {
                        pendingApprovalOrder.append(approvalKey)
                    }
                    let summary = formatApprovalNotice(
                        status: "requested",
                        toolName: toolName,
                        text: text,
                        options: options
                    )
                    if let idx = approvalIdxByKey[approvalKey] {
                        items[idx].text = summary
                        items[idx].complete = false
                        items[idx].failed = false
                    } else {
                        items.append(CloudTranscriptItem(
                            id: approvalKey,
                            role: .notice,
                            text: summary,
                            toolName: toolName,
                            complete: false,
                            failed: false,
                            startedAtMs: createdMs
                        ))
                        approvalIdxByKey[approvalKey] = items.count - 1
                    }
                } else {
                    pendingApprovalsByKey.removeValue(forKey: approvalKey)
                    let summary = formatApprovalNotice(
                        status: status,
                        toolName: toolName,
                        text: text,
                        options: []
                    )
                    let denied = (status == "denied")
                    if let idx = approvalIdxByKey[approvalKey] {
                        items[idx].text = summary
                        items[idx].complete = true
                        items[idx].failed = denied
                    } else {
                        items.append(CloudTranscriptItem(
                            id: "\(approvalKey)-\(ev.sequence.value)",
                            role: .notice,
                            text: summary,
                            toolName: toolName,
                            complete: true,
                            failed: denied,
                            startedAtMs: createdMs
                        ))
                        approvalIdxByKey[approvalKey] = items.count - 1
                    }
                }

            case "completed":
                terminalTurns.insert(turnId)
                lastTerminalKind = "completed"
                closeOpenStreams(for: turnId)
                clearApprovals(for: turnId, map: &pendingApprovalsByKey)
                if !text.isEmpty && (assistantTextByTurn[turnId] ?? "").isEmpty {
                    let seg = assistantSegmentByTurn[turnId, default: 0]
                    assistantSegmentByTurn[turnId] = seg + 1
                    let itemID = seg == 0 ? "\(turnId)-a" : "\(turnId)-a-\(seg)"
                    items.append(CloudTranscriptItem(
                        id: itemID,
                        role: .assistant,
                        text: text,
                        complete: true,
                        failed: false,
                        startedAtMs: createdMs
                    ))
                    assistantTextByTurn[turnId] = text
                }
                markTurnItemsComplete(turnId: turnId, failed: false, items: &items)

            case "failed":
                terminalTurns.insert(turnId)
                lastTerminalKind = "failed"
                closeOpenStreams(for: turnId)
                clearApprovals(for: turnId, map: &pendingApprovalsByKey)
                if !text.isEmpty && (assistantTextByTurn[turnId] ?? "").isEmpty {
                    items.append(CloudTranscriptItem(
                        id: "\(turnId)-a",
                        role: .assistant,
                        text: text,
                        complete: true,
                        failed: true,
                        startedAtMs: createdMs
                    ))
                    assistantTextByTurn[turnId] = text
                }
                markTurnItemsComplete(turnId: turnId, failed: true, items: &items)

            case "cancelled":
                terminalTurns.insert(turnId)
                lastTerminalKind = "cancelled"
                closeOpenStreams(for: turnId)
                clearApprovals(for: turnId, map: &pendingApprovalsByKey)
                markTurnItemsComplete(turnId: turnId, failed: false, items: &items)

            case "started", "usage", "unknown":
                break

            default:
                // Forward-compatibly ignore unknown event kinds.
                break
            }
        }

        // Append uncompacted ephemeral stream deltas for still-active (non-terminal) turns.
        let sortedDeltas = streamDeltas.sorted { $0.deltaSeq.value < $1.deltaSeq.value }
        for delta in sortedDeltas {
            guard !delta.turnId.isEmpty, !terminalTurns.contains(delta.turnId) else { continue }
            recordTurn(delta.turnId)
            let createdMs = delta.createdMs?.value ?? 0
            switch delta.kind {
            case "thinking_delta":
                appendThought(turnId: delta.turnId, text: delta.text, startedAtMs: createdMs)
            case "text_delta":
                appendAssistant(turnId: delta.turnId, text: delta.text, startedAtMs: createdMs)
            default:
                break
            }
        }

        let turns: [MobileCloudTurn] = seenTurnOrder.map { tid in
            MobileCloudTurn(
                id: tid,
                userText: userTextByTurn[tid] ?? "",
                output: assistantTextByTurn[tid] ?? "",
                complete: terminalTurns.contains(tid)
            )
        }

        let activeTurnID = seenTurnOrder.last(where: { !terminalTurns.contains($0) })
        let activeApproval = pendingApprovalOrder.reversed().compactMap { pendingApprovalsByKey[$0] }.first

        return ConvexTranscriptProjection(
            items: items,
            turns: turns,
            pendingApproval: activeApproval,
            activeTurnID: activeTurnID,
            lastTerminalKind: lastTerminalKind
        )
    }

    private static func clearApprovals(for turnId: String, map: inout [String: CloudPendingApproval]) {
        for (key, value) in map where value.turnID == turnId {
            map.removeValue(forKey: key)
        }
    }

    private static func markTurnItemsComplete(turnId: String, failed: Bool, items: inout [CloudTranscriptItem]) {
        let prefix = "\(turnId)-"
        for idx in items.indices where items[idx].id.hasPrefix(prefix) {
            if !items[idx].complete {
                items[idx].complete = true
                if failed && items[idx].role == .assistant {
                    items[idx].failed = true
                }
            }
        }
    }

    private static func formatApprovalNotice(
        status: String,
        toolName: String,
        text: String,
        options: [String]
    ) -> String {
        let head: String
        switch status {
        case "approved": head = "Approved"
        case "denied": head = "Denied"
        case "steered": head = "Steered"
        default: head = "Approval required"
        }
        var body = toolName.isEmpty ? head : "\(head) · \(toolName)"
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty {
            body += ": \(trimmed)"
        }
        if !options.isEmpty {
            body += " [\(options.joined(separator: " / "))]"
        }
        return body
    }
}

// MARK: - Single-WebSocket Convex Reactive Sync Client

@MainActor
final class ConvexSyncClient: ObservableObject {
    enum ConnectionState: Equatable {
        case disconnected
        case connecting
        case connected
        case legacyFallback
    }

    enum ConnectOutcome: Equatable {
        case connected(convexUrl: String)
        case fallbackToLegacySSE
        case failed(String)
    }

    @Published private(set) var connectionState: ConnectionState = .disconnected
    @Published private(set) var isConnected: Bool = false
    @Published private(set) var activeConvexUrl: String?
    @Published private(set) var lastSyncError: String?

    var onAccountMe: ((ConvexAccountMeDoc) -> Void)?
    var onBalance: ((ConvexAccountBalanceDoc?) -> Void)?
    var onReferralStats: ((ConvexReferralStatsDoc?) -> Void)?
    var onConversations: (([ConvexConversationDoc]) -> Void)?
    var onProjects: (([ConvexProjectDoc]) -> Void)?
    var onEnvironments: (([ConvexEnvironmentDoc]) -> Void)?
    var onDesktopHosts: (([ConvexDesktopHostSummaryDoc]) -> Void)?
    var onConversationEvents: ((String, [ConvexTurnEventDoc]) -> Void)?
    var onStreamDeltas: ((String, [ConvexStreamDeltaDoc]) -> Void)?
    var onWebSocketConnectedChanged: ((Bool) -> Void)?

    private let auth: AppAuth
    private let session: URLSession
    private var authProvider: OpenAgentsConvexAuthProvider?
    private var client: ConvexClientWithAuth<SyncTokenResponse>?

    private var lifecycleCancellables: Set<AnyCancellable> = []
    private var accountCancellables: Set<AnyCancellable> = []
    private var convEventsCancellable: AnyCancellable?
    private var streamDeltasCancellable: AnyCancellable?

    private var subscribedConversationID: String?
    private var subscribedStreamTurnID: String?
    private var isConnecting = false

    init(auth: AppAuth, session: URLSession = .shared) {
        self.auth = auth
        self.session = session
    }

    var isActive: Bool {
        client != nil && (connectionState == .connected || connectionState == .connecting)
    }

    func connect() async -> ConnectOutcome {
        guard auth.loggedIn else {
            await disconnect(clearAuth: true)
            return .failed("Not logged in.")
        }
        if isConnecting {
            return activeConvexUrl.map { .connected(convexUrl: $0) } ?? .failed("Connection in progress.")
        }
        if client != nil, connectionState == .connected, let url = activeConvexUrl {
            return .connected(convexUrl: url)
        }

        isConnecting = true
        connectionState = .connecting
        lastSyncError = nil
        defer { isConnecting = false }

        let provider = authProvider ?? OpenAgentsConvexAuthProvider(auth: auth, session: session)
        authProvider = provider

        let tokenResponse: SyncTokenResponse
        do {
            tokenResponse = try await provider.fetchInitialToken()
        } catch let err as SyncTokenError {
            if err.isEndpointUnavailable {
                connectionState = .legacyFallback
                isConnected = false
                lastSyncError = nil
                return .fallbackToLegacySSE
            }
            connectionState = .disconnected
            isConnected = false
            lastSyncError = err.localizedDescription
            return .failed(err.localizedDescription)
        } catch {
            connectionState = .disconnected
            isConnected = false
            lastSyncError = error.localizedDescription
            return .failed(error.localizedDescription)
        }

        let targetUrl = tokenResponse.resolvedConvexUrl
        if activeConvexUrl != targetUrl || client == nil {
            cancelSubscriptionsOnly()
            lifecycleCancellables.removeAll()
            let nextClient = ConvexClientWithAuth<SyncTokenResponse>(
                deploymentUrl: targetUrl,
                authProvider: provider
            )
            self.client = nextClient
            self.activeConvexUrl = targetUrl
            observeClientLifecycle(nextClient)
        }

        guard let activeClient = client else {
            connectionState = .disconnected
            return .failed("Could not initialize Convex client.")
        }

        let loginResult = await activeClient.loginFromCache()
        switch loginResult {
        case .success:
            attachAccountSubscriptions(on: activeClient)
            if let cid = subscribedConversationID {
                attachConversationSubscription(on: activeClient, conversationId: cid)
            }
            if let tid = subscribedStreamTurnID {
                attachStreamDeltaSubscription(on: activeClient, turnId: tid)
            }
            connectionState = .connected
            isConnected = true
            onWebSocketConnectedChanged?(true)
            return .connected(convexUrl: targetUrl)
        case .failure(let error):
            if let syncErr = error as? SyncTokenError, syncErr.isEndpointUnavailable {
                connectionState = .legacyFallback
                isConnected = false
                return .fallbackToLegacySSE
            }
            connectionState = .disconnected
            isConnected = false
            lastSyncError = error.localizedDescription
            return .failed(error.localizedDescription)
        }
    }

    func disconnect(clearAuth: Bool) async {
        cancelSubscriptionsOnly()
        lifecycleCancellables.removeAll()
        subscribedConversationID = nil
        subscribedStreamTurnID = nil

        if clearAuth {
            if let activeClient = client {
                await activeClient.logout()
            } else if let provider = authProvider {
                try? await provider.logout()
            }
            client = nil
            authProvider = nil
            activeConvexUrl = nil
        }

        connectionState = .disconnected
        if isConnected {
            isConnected = false
            onWebSocketConnectedChanged?(false)
        }
    }

    func subscribeToConversation(_ conversationId: String?) {
        let normalized = conversationId?.trimmingCharacters(in: .whitespacesAndNewlines)
        let target = (normalized?.isEmpty == false) ? normalized : nil
        if subscribedConversationID == target && convEventsCancellable != nil {
            return
        }
        subscribedConversationID = target
        convEventsCancellable?.cancel()
        convEventsCancellable = nil

        guard let target, let activeClient = client, connectionState == .connected else { return }
        attachConversationSubscription(on: activeClient, conversationId: target)
    }

    func subscribeToStreamDeltas(turnId: String?) {
        let normalized = turnId?.trimmingCharacters(in: .whitespacesAndNewlines)
        let target = (normalized?.isEmpty == false) ? normalized : nil
        if subscribedStreamTurnID == target && streamDeltasCancellable != nil {
            return
        }
        subscribedStreamTurnID = target
        streamDeltasCancellable?.cancel()
        streamDeltasCancellable = nil

        guard let target, let activeClient = client, connectionState == .connected else { return }
        attachStreamDeltaSubscription(on: activeClient, turnId: target)
    }

    // MARK: - Confect Mutations over Active WebSocket

    func applySync(
        operation: String,
        conversation: String,
        turn: String? = nil,
        title: String? = nil,
        pinned: Bool? = nil,
        archived: Bool? = nil,
        compute: String = "cloud",
        model: String? = nil,
        costMsat: Int64 = 0,
        sourceDevice: String = "ios-mobile",
        workspace: String? = nil,
        userText: String? = nil,
        output: String? = nil,
        stopReason: String? = nil,
        error: String? = nil,
        events: [ConvexSyncEventInput]? = nil
    ) async throws -> ConvexSyncReplyDoc {
        guard let activeClient = client, connectionState == .connected else {
            throw SyncTokenError.network("Convex sync client is not connected.")
        }
        var args: [String: ConvexEncodable?] = [
            "operation": operation,
            "conversation": conversation,
            "compute": compute,
            "costMsat": Double(max(0, costMsat)),
            "sourceDevice": sourceDevice,
        ]
        if let turn, !turn.isEmpty { args["turn"] = turn }
        if let title, !title.isEmpty { args["title"] = title }
        if let pinned { args["pinned"] = pinned }
        if let archived { args["archived"] = archived }
        if let model, !model.isEmpty { args["model"] = model }
        if let workspace, !workspace.isEmpty { args["workspace"] = workspace }
        if let userText, !userText.isEmpty { args["userText"] = userText }
        if let output { args["output"] = output }
        if let stopReason, !stopReason.isEmpty { args["stopReason"] = stopReason }
        if let error, !error.isEmpty { args["error"] = error }
        if let events, !events.isEmpty {
            let encoded: [ConvexEncodable?] = events.map { $0.toConvexArgs() }
            args["events"] = encoded
        }
        return try await activeClient.mutation("sync:applySync", with: args)
    }

    func updateConversationMeta(
        externalId: String,
        title: String?,
        pinned: Bool?,
        archived: Bool?
    ) async throws {
        guard let activeClient = client, connectionState == .connected else {
            throw SyncTokenError.network("Convex sync client is not connected.")
        }
        var args: [String: ConvexEncodable?] = ["externalId": externalId]
        if let title { args["title"] = title }
        if let pinned { args["pinned"] = pinned }
        if let archived { args["archived"] = archived }
        let _: ConvexConversationDoc = try await activeClient.mutation("conversations:updateMeta", with: args)
    }

    // MARK: - Private Subscriptions & Lifecycle

    private func cancelSubscriptionsOnly() {
        accountCancellables.removeAll()
        convEventsCancellable?.cancel()
        convEventsCancellable = nil
        streamDeltasCancellable?.cancel()
        streamDeltasCancellable = nil
    }

    private func observeClientLifecycle(_ activeClient: ConvexClientWithAuth<SyncTokenResponse>) {
        activeClient.watchWebSocketState()
            .receive(on: DispatchQueue.main)
            .sink { [weak self] wsState in
                guard let self else { return }
                let connected = (wsState == .connected)
                self.isConnected = connected
                if connected {
                    self.connectionState = .connected
                } else if self.connectionState == .connected {
                    self.connectionState = .connecting
                }
                self.onWebSocketConnectedChanged?(connected)
            }
            .store(in: &lifecycleCancellables)

        activeClient.authState
            .receive(on: DispatchQueue.main)
            .sink { [weak self] state in
                guard let self else { return }
                switch state {
                case .authenticated:
                    self.lastSyncError = nil
                case .loading:
                    break
                case .unauthenticated:
                    if self.connectionState == .connected {
                        self.isConnected = false
                        self.connectionState = .disconnected
                        self.onWebSocketConnectedChanged?(false)
                    }
                }
            }
            .store(in: &lifecycleCancellables)
    }

    private func attachAccountSubscriptions(on activeClient: ConvexClientWithAuth<SyncTokenResponse>) {
        accountCancellables.removeAll()

        activeClient.subscribe(to: "accounts:me", yielding: ConvexAccountMeDoc.self)
            .receive(on: DispatchQueue.main)
            .sink(
                receiveCompletion: { [weak self] completion in
                    self?.recordSubscriptionError("accounts:me", completion)
                },
                receiveValue: { [weak self] doc in
                    self?.onAccountMe?(doc)
                }
            )
            .store(in: &accountCancellables)

        activeClient.subscribe(to: "accounts:getBalance", yielding: ConvexAccountBalanceDoc?.self)
            .receive(on: DispatchQueue.main)
            .sink(
                receiveCompletion: { [weak self] completion in
                    self?.recordSubscriptionError("accounts:getBalance", completion)
                },
                receiveValue: { [weak self] doc in
                    self?.onBalance?(doc)
                }
            )
            .store(in: &accountCancellables)

        activeClient.subscribe(to: "accounts:getReferralStats", yielding: ConvexReferralStatsDoc?.self)
            .receive(on: DispatchQueue.main)
            .sink(
                receiveCompletion: { [weak self] completion in
                    self?.recordSubscriptionError("accounts:getReferralStats", completion)
                },
                receiveValue: { [weak self] doc in
                    self?.onReferralStats?(doc)
                }
            )
            .store(in: &accountCancellables)

        activeClient.subscribe(
            to: "conversations:list",
            with: ["archived": false, "limit": 200.0],
            yielding: [ConvexConversationDoc].self
        )
        .receive(on: DispatchQueue.main)
        .sink(
            receiveCompletion: { [weak self] completion in
                self?.recordSubscriptionError("conversations:list", completion)
            },
            receiveValue: { [weak self] docs in
                self?.onConversations?(docs)
            }
        )
        .store(in: &accountCancellables)

        activeClient.subscribe(to: "projects:list", yielding: [ConvexProjectDoc].self)
            .receive(on: DispatchQueue.main)
            .sink(
                receiveCompletion: { [weak self] completion in
                    self?.recordSubscriptionError("projects:list", completion)
                },
                receiveValue: { [weak self] docs in
                    self?.onProjects?(docs)
                }
            )
            .store(in: &accountCancellables)

        activeClient.subscribe(to: "environments:list", yielding: [ConvexEnvironmentDoc].self)
            .receive(on: DispatchQueue.main)
            .sink(
                receiveCompletion: { [weak self] completion in
                    self?.recordSubscriptionError("environments:list", completion)
                },
                receiveValue: { [weak self] docs in
                    self?.onEnvironments?(docs)
                }
            )
            .store(in: &accountCancellables)

        activeClient.subscribe(to: "desktop:listHosts", yielding: [ConvexDesktopHostSummaryDoc].self)
            .receive(on: DispatchQueue.main)
            .sink(
                receiveCompletion: { [weak self] completion in
                    self?.recordSubscriptionError("desktop:listHosts", completion)
                },
                receiveValue: { [weak self] docs in
                    self?.onDesktopHosts?(docs)
                }
            )
            .store(in: &accountCancellables)
    }

    private func attachConversationSubscription(
        on activeClient: ConvexClientWithAuth<SyncTokenResponse>,
        conversationId: String
    ) {
        convEventsCancellable?.cancel()
        convEventsCancellable = activeClient.subscribe(
            to: "events:listEvents",
            with: ["conversationId": conversationId, "limit": 500.0],
            yielding: [ConvexTurnEventDoc].self
        )
        .receive(on: DispatchQueue.main)
        .sink(
            receiveCompletion: { [weak self] completion in
                self?.recordSubscriptionError("events:listEvents", completion)
            },
            receiveValue: { [weak self] docs in
                self?.onConversationEvents?(conversationId, docs)
            }
        )
    }

    private func attachStreamDeltaSubscription(
        on activeClient: ConvexClientWithAuth<SyncTokenResponse>,
        turnId: String
    ) {
        streamDeltasCancellable?.cancel()
        streamDeltasCancellable = activeClient.subscribe(
            to: "events:listStreamDeltas",
            with: ["turnId": turnId],
            yielding: [ConvexStreamDeltaDoc].self
        )
        .receive(on: DispatchQueue.main)
        .sink(
            receiveCompletion: { [weak self] completion in
                self?.recordSubscriptionError("events:listStreamDeltas", completion)
            },
            receiveValue: { [weak self] docs in
                self?.onStreamDeltas?(turnId, docs)
            }
        )
    }

    private func recordSubscriptionError(_ name: String, _ completion: Subscribers.Completion<ClientError>) {
        if case .failure(let err) = completion {
            lastSyncError = "\(name): \(err)"
        }
    }
}
