// Firm reason: 6 (standalone Swift verification check for ConvexDesktopSync.swift, OfflineSyncOutbox.swift, CloudChatSync.swift, and statically linked convex-swift; #14159).
import Combine
import ConvexMobile
import CryptoKit
import Foundation

func check(_ cond: @autoclosure () -> Bool, _ msg: String) {
    if !cond() {
        fputs("FAIL [convex-desktop-sync-check]: \(msg)\n", stderr)
        exit(1)
    }
}

func posixMode(_ url: URL) -> Int {
    ((try? FileManager.default.attributesOfItem(atPath: url.path))?[.posixPermissions] as? NSNumber)?.intValue ?? -1
}

/// Deterministic in-memory mock of `ConvexSyncTransport` that mirrors Confect's wire contracts.
final class MockConvexTransport: ConvexSyncTransport, @unchecked Sendable {
    private let lock = NSLock()
    let wsSubject = CurrentValueSubject<ConvexConnectionState, Never>(.connecting)
    var authenticated = false
    var loggedOut = false

    // Active subscriptions keyed by query name
    private var subjects: [String: PassthroughSubject<Data, ClientError>] = [:]
    private(set) var subscribedQueries: [(name: String, encodedArgs: [String: String])] = []
    private(set) var mutations: [(name: String, encodedArgs: [String: String])] = []

    // Simulated Confect `syncOperations` idempotency table
    var seenSyncOps: [String: String] = [:]
    var committedSyncOps: [String] = []
    var failSyncTransient = false
    var failSyncConflictOp: String? = nil

    // Simulated Confect `desktopHosts` / `desktopExecs` state
    var hostEpoch: Int = 1
    var registeredHosts: [[String: String]] = []
    var heartbeats: [[String: String]] = []
    var claimedExecs: [String] = []
    var completedExecs: [[String: String]] = []
    var revokedHosts: [[String: String]] = []

    func authenticate() async -> Bool {
        lock.withLock { authenticated = true }
        return true
    }

    func logout() async {
        lock.withLock { loggedOut = true }
    }

    func watchConnectionState() -> AnyPublisher<ConvexConnectionState, Never> {
        wsSubject.eraseToAnyPublisher()
    }

    func subscribe<T: Decodable>(
        to name: String,
        with args: [String: ConvexEncodable?]?,
        yielding output: T.Type
    ) -> AnyPublisher<T, ClientError> {
        let encoded = Self.encodeArgs(args)
        let rawSubject: PassthroughSubject<Data, ClientError> = lock.withLock {
            subscribedQueries.append((name, encoded))
            let subj = PassthroughSubject<Data, ClientError>()
            subjects[name] = subj
            return subj
        }
        return rawSubject
            .tryMap { data in
                try JSONDecoder().decode(T.self, from: data)
            }
            .mapError { err in
                if let ce = err as? ClientError { return ce }
                return ClientError.InternalError(msg: err.localizedDescription)
            }
            .eraseToAnyPublisher()
    }

    func pushJSON(_ name: String, json: String) {
        let subj: PassthroughSubject<Data, ClientError>? = lock.withLock { subjects[name] }
        subj?.send(Data(json.utf8))
    }

    func mutation<T: Decodable>(
        _ name: String,
        with args: [String: ConvexEncodable?]?
    ) async throws -> T {
        let encoded = Self.encodeArgs(args)
        let responseJSON: String = try lock.withLock {
            mutations.append((name, encoded))
            switch name {
            case "sync:applySync":
                if failSyncTransient {
                    throw ClientError.ServerError(msg: "temporary disconnect")
                }
                let op = Self.unquote(encoded["operation"] ?? "")
                let conv = Self.unquote(encoded["conversation"] ?? "")
                let turn = Self.unquote(encoded["turn"] ?? "")
                if let bad = failSyncConflictOp, bad == op {
                    throw ClientError.ConvexError(data: "{\"_tag\":\"SyncConflictError\",\"operation\":\"\(op)\"}")
                }
                let canonical = encoded.keys.sorted().map { "\($0)=\(encoded[$0] ?? "")" }.joined(separator: "&")
                let replayed: Bool
                if let prev = seenSyncOps[op] {
                    if prev != canonical {
                        throw ClientError.ConvexError(data: "{\"_tag\":\"SyncConflictError\",\"operation\":\"\(op)\"}")
                    }
                    replayed = true
                } else {
                    seenSyncOps[op] = canonical
                    committedSyncOps.append(op)
                    replayed = false
                }
                return """
                {"schema":"openagents.chat.sync-reply.v2","conversation":"\(conv)","turn":"\(turn)","revision":1,"lastEventSeq":1,"replayed":\(replayed ? "true" : "false")}
                """

            case "desktop:registerHost":
                registeredHosts.append(encoded)
                let hid = Self.unquote(encoded["hostId"] ?? "")
                let label = Self.unquote(encoded["label"] ?? "Mac")
                return """
                {"accountId":"acct_test","hostId":"\(hid)","label":"\(label)","hostname":"mac.local","platform":"macos","arch":"arm64","generation":1,"epoch":\(hostEpoch),"workspaceRoots":\(encoded["workspaceRoots"] ?? "[]"),"capabilities":\(encoded["capabilities"] ?? "[]"),"lastSeenMs":1700000000000,"updatedMs":1700000000000}
                """

            case "desktop:heartbeatHost":
                heartbeats.append(encoded)
                let hid = Self.unquote(encoded["hostId"] ?? "")
                return """
                {"accountId":"acct_test","hostId":"\(hid)","label":"Mac","hostname":"mac.local","platform":"macos","arch":"arm64","generation":1,"epoch":\(hostEpoch),"workspaceRoots":\(encoded["workspaceRoots"] ?? "[]"),"capabilities":["terminal"],"lastSeenMs":1700000005000,"updatedMs":1700000005000}
                """

            case "desktop:claimExec":
                let eid = Self.unquote(encoded["execId"] ?? "")
                claimedExecs.append(eid)
                return """
                {"accountId":"acct_test","hostId":"mac_host","execId":"\(eid)","grantId":"grt_1","epoch":\(hostEpoch),"status":"claimed","command":"echo hi","cwd":"/tmp","timeoutMs":5000,"claimedBy":"mac_host","claimedMs":1700000005000,"exitCode":null,"signal":null,"stdout":"","stderr":"","truncated":false,"createdMs":1700000000000}
                """

            case "desktop:completeExec":
                completedExecs.append(encoded)
                let eid = Self.unquote(encoded["execId"] ?? "")
                let st = Self.unquote(encoded["status"] ?? "completed")
                return """
                {"accountId":"acct_test","hostId":"mac_host","execId":"\(eid)","grantId":"grt_1","epoch":\(hostEpoch),"status":"\(st)","command":"echo hi","cwd":"/tmp","timeoutMs":5000,"exitCode":0,"signal":null,"stdout":"","stderr":"","truncated":false,"createdMs":1700000000000}
                """

            case "desktop:revokeHost":
                revokedHosts.append(encoded)
                hostEpoch += 1
                let hid = Self.unquote(encoded["hostId"] ?? "")
                return """
                {"hostId":"\(hid)","epoch":\(hostEpoch),"revokedCount":1}
                """

            default:
                throw ClientError.ServerError(msg: "unexpected mutation \(name)")
            }
        }
        return try JSONDecoder().decode(T.self, from: Data(responseJSON.utf8))
    }

    private static func encodeArgs(_ args: [String: ConvexEncodable?]?) -> [String: String] {
        guard let args else { return [:] }
        var out: [String: String] = [:]
        for (k, v) in args {
            out[k] = (try? v?.convexEncode()) ?? "null"
        }
        return out
    }

    private static func unquote(_ jsonStr: String) -> String {
        if let data = jsonStr.data(using: .utf8),
           let s = try? JSONDecoder().decode(String.self, from: data) {
            return s
        }
        return jsonStr
    }
}

@main
struct ConvexDesktopSyncCheck {
    static func main() async {
        let fm = FileManager.default
        let tmp = fm.temporaryDirectory.appendingPathComponent("oa-convex-sync-check-\(UUID().uuidString)", isDirectory: true)
        try! fm.createDirectory(at: tmp, withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: tmp) }

        // 1. Live convex-swift Rust FFI initialization smoke check (verifies libconvexmobile.a linked cleanly).
        let liveClient = ConvexClient(deploymentUrl: "https://convex.example.test")
        check(String(describing: type(of: liveClient)) == "ConvexClient", "real ConvexClient instantiated over libconvexmobile.a")

        // 2. OfflineSyncOutbox durability, 0600 permissions, $0 local Inkling invariant, 128 KiB clamp, & crash recovery.
        let outboxURL = tmp.appendingPathComponent("sync-outbox.jsonl")
        let outbox1 = OfflineSyncOutbox(fileURL: outboxURL)

        let hugeText = String(repeating: "A", count: 150_000)
        let op1 = OfflineSyncOutbox.deterministicOperationID(prefix: "ev", conversation: "550e8400-e29b-41d4-a716-446655440000", turn: "turn_1", discriminator: "1|completed")
        let op1Again = OfflineSyncOutbox.deterministicOperationID(prefix: "ev", conversation: "550e8400-e29b-41d4-a716-446655440000", turn: "turn_1", discriminator: "1|completed")
        check(op1 == op1Again && op1.hasPrefix("ev:") && op1.count == 35, "deterministic SHA-256 operation ID")

        let localPayload = OfflineSyncApplyPayload(
            operation: op1,
            conversation: "550e8400-e29b-41d4-a716-446655440000",
            turn: "turn_1",
            title: "Offline Inkling 2 Mini",
            compute: "local",
            model: "inkling-2-mini",
            costMsat: 9999, // MUST be coerced strictly to 0 for local compute!
            sourceDevice: "mac-desktop",
            workspace: "/Users/dev/project",
            userText: "Fix parser offline",
            output: hugeText,
            stopReason: "end_turn",
            events: [
                OfflineSyncEventInput(
                    kind: "completed",
                    text: hugeText,
                    diff: String(repeating: "B", count: 100_000),
                    usage: OfflineSyncUsage(input: 120, output: 45, cacheRead: 10, cacheWrite: 0, reasoning: 18),
                    stopReason: "end_turn",
                    createdMs: 1_700_000_000_000
                )
            ]
        )
        check(localPayload.costMsat == 0.0, "local Inkling 2 Mini strictly coerced to 0 msat")
        check((localPayload.output?.utf8.count ?? 0) <= OfflineSyncOutbox.inlinePayloadCapBytes, "output clamped <= 128 KiB")
        let evBytes = (localPayload.events?.first?.text?.utf8.count ?? 0) + (localPayload.events?.first?.diff?.utf8.count ?? 0)
        check(evBytes <= OfflineSyncOutbox.inlinePayloadCapBytes, "event text+diff clamped <= 128 KiB")

        // Verify Confect argument encoding uses float64 numbers (ZERO $integer BigInt wrappers) and omits nil optional keys.
        let encodedApplyArgs = ConvexSyncArgs.encodeApplySync(localPayload)
        let encodedCost = try! encodedApplyArgs["costMsat"]??.convexEncode() ?? ""
        check(!encodedCost.contains("$integer") && (encodedCost == "0" || encodedCost == "0.0"), "costMsat encoded as Convex float64 (got \(encodedCost))")
        check(encodedApplyArgs["pinned"] == nil && encodedApplyArgs["archived"] == nil && encodedApplyArgs["error"] == nil, "nil Schema.optional keys omitted")

        check(outbox1.enqueue(localPayload) == true, "first enqueue inserts")
        check(outbox1.enqueue(localPayload) == false, "duplicate operation deduplicated locally")
        check(outbox1.pendingCount == 1, "pending count is 1")
        check(posixMode(outboxURL) == 0o600, "sync-outbox.jsonl has 0600 permissions")

        // Append a simulated crash-truncated partial JSONL line and reload from disk.
        let fh = try! FileHandle(forWritingTo: outboxURL)
        try! fh.seekToEnd()
        try! fh.write(contentsOf: Data("{\"operation\":\"corrupt_half_written".utf8))
        try! fh.close()

        let outboxReloaded = OfflineSyncOutbox(fileURL: outboxURL)
        check(outboxReloaded.pendingCount == 1 && outboxReloaded.snapshot().first?.operation == op1, "crash-corrupted tail line recovered cleanly")

        // 3. Offline CloudChatSync -> OfflineSyncOutbox -> Reconnect idempotent replay via sync:applySync (zero duplicates).
        let cacheURL = tmp.appendingPathComponent("convex-cache.json")
        let hostIDURL = tmp.appendingPathComponent("enrolled-host-id")
        let mock = MockConvexTransport()
        let futureExp = Int64(Date().timeIntervalSince1970 * 1000) + 600_000
        let grant = SyncTokenGrant(
            token: "eyJ.test.sig",
            expiresAtMs: futureExp,
            issuer: "https://openagents.com",
            audience: "openagents-sync",
            accountId: "acct_test",
            sid: "sid_test",
            convexUrl: "https://convex.example.test"
        )

        let sync = ConvexDesktopSync(
            outbox: outboxReloaded,
            cacheURL: cacheURL,
            hostIDURL: hostIDURL,
            fetchSyncToken: { _ in grant },
            transportFactory: { _, _ in mock },
            verifySymlinksOnDisk: true,
            heartbeatIntervalSeconds: 60
        )

        let cloudChat = CloudChatSync(
            stateDir: tmp.appendingPathComponent("cloud-sync", isDirectory: true),
            originProvider: { "http://127.0.0.1:9999" },
            isSignedIn: { true },
            authorizer: { $0 }
        )
        cloudChat.onApplySyncPayload = { payload in sync.enqueueApplySync(payload) }
        cloudChat.preferConvexSync = { true }

        // Produce offline local Inkling 2 Mini worker events BEFORE Convex starts!
        cloudChat.observeWorkerLine(chatID: "offline-inkling-chat", title: "Local Offline Chat", folder: "/work/repo", model: "inkling-2-mini", isLocal: true, line: "{\"kind\":\"turn\",\"ask\":\"Refactor lexer\"}")
        cloudChat.observeWorkerLine(chatID: "offline-inkling-chat", title: "Local Offline Chat", folder: "/work/repo", model: "inkling-2-mini", isLocal: true, line: "{\"kind\":\"delta\",\"text\":\"Done!\"}")
        cloudChat.observeWorkerLine(chatID: "offline-inkling-chat", title: "Local Offline Chat", folder: "/work/repo", model: "inkling-2-mini", isLocal: true, line: "{\"kind\":\"ended\",\"ending\":\"done\",\"cost_msat\":450}")
        cloudChat.syncMeta(chatID: "offline-inkling-chat", title: "Local Offline Chat Renamed", pinned: true)

        check(sync.outbox.pendingCount == 5, "all 5 offline ops (1 pre-existing + 4 Inkling events/meta) queued in sync-outbox.jsonl (got \(sync.outbox.pendingCount))")

        // Enqueue one bad conflicting op to prove permanent errors drop without blocking later ops.
        let badConflictOp = "ev:conflict_test_op"
        mock.failSyncConflictOp = badConflictOp
        sync.enqueueApplySync(OfflineSyncApplyPayload(operation: badConflictOp, conversation: "550e8400-e29b-41d4-a716-446655440000", title: "Conflict"))
        let afterConflictOp = "ev:after_conflict_op"
        sync.enqueueApplySync(OfflineSyncApplyPayload(operation: afterConflictOp, conversation: "550e8400-e29b-41d4-a716-446655440000", title: "After Conflict"))
        check(sync.outbox.pendingCount == 7, "7 total ops queued before start")

        // Start Convex sync and transition WebSocket to connected -> auto-replays outbox!
        let started = await sync.start()
        check(started && mock.authenticated, "ConvexDesktopSync authenticated and started")
        mock.wsSubject.send(.connected)
        try? await Task.sleep(nanoseconds: 150_000_000)

        check(sync.outbox.pendingCount == 0, "outbox drained after WebSocket reconnect (remaining=\(sync.outbox.pendingCount))")
        check(mock.committedSyncOps.count == 6, "6 valid ops committed; permanent conflict dropped without blocking later ops (got \(mock.committedSyncOps.count))")
        check(mock.committedSyncOps.contains(afterConflictOp), "op after conflict succeeded")

        // Re-enqueue the exact same localPayload and flush again -> idempotent replay (replayed: true, zero duplicates!).
        check(sync.outbox.enqueue(localPayload) == true, "re-enqueued identical op for idempotency check")
        let replayedCount = await sync.flushOutbox(ignoreBackoff: true)
        check(replayedCount == 1 && mock.committedSyncOps.count == 6, "idempotent sync:applySync replay produced zero duplicate commits")

        // 4. Reactive subscriptions & zero-spinner cold-start disk cache!
        let subNames = Set(mock.subscribedQueries.map(\.name))
        for required in ["conversations:list", "projects:list", "environments:list", "accounts:getBalance", "accounts:getReferralStats"] {
            check(subNames.contains(required), "subscribed to \(required) on shared WebSocket")
        }

        final class CapturedState: @unchecked Sendable {
            private let lock = NSLock()
            var remoteConv: RemoteCloudConversation?
            var balance: ConvexAccountBalanceDoc?
            var referral: ConvexReferralStatsDoc?
            var projectsCount = 0
            var envsCount = 0
            func setRemote(_ r: RemoteCloudConversation) { lock.withLock { remoteConv = r } }
            func setBalance(_ b: ConvexAccountBalanceDoc) { lock.withLock { balance = b } }
            func setReferral(_ r: ConvexReferralStatsDoc) { lock.withLock { referral = r } }
            func setProjects(_ c: Int) { lock.withLock { projectsCount = c } }
            func setEnvs(_ c: Int) { lock.withLock { envsCount = c } }
            func read() -> (RemoteCloudConversation?, ConvexAccountBalanceDoc?, ConvexReferralStatsDoc?, Int, Int) {
                lock.withLock { (remoteConv, balance, referral, projectsCount, envsCount) }
            }
        }
        let captured = CapturedState()
        sync.onRemoteConversation = { captured.setRemote($0) }
        sync.onBalanceUpdated = { captured.setBalance($0) }
        sync.onReferralStatsUpdated = { captured.setReferral($0) }
        sync.onProjectsUpdated = { captured.setProjects($0.count) }
        sync.onEnvironmentsUpdated = { captured.setEnvs($0.count) }

        let convID = "660e8400-e29b-41d4-a716-446655440099"
        let turnID = "770e8400-e29b-41d4-a716-446655440001"
        sync.setActiveConversation(convID, activeTurnID: turnID)

        let activeSubNames = Set(mock.subscribedQueries.map(\.name))
        check(activeSubNames.contains("events:listEvents") && activeSubNames.contains("events:listStreamDeltas"), "active conversation subscribed to events:listEvents + events:listStreamDeltas")

        mock.pushJSON("conversations:list", json: """
        [{"externalId":"\(convID)","title":"From iPhone","pinned":true,"archived":false,"revision":2,"sourceDevice":"ios-mobile","workspace":"/work/mobile","lastEventSeq":2,"activeTurnId":"\(turnID)","createdMs":1700000000000,"updatedMs":1700000001000}]
        """)
        mock.pushJSON("events:listEvents", json: """
        [
          {"conversationId":"\(convID)","turnId":"\(turnID)","sequence":1,"kind":"user_message","text":"Ship Phase 4","toolId":"","toolName":"","toolArgs":"","diff":"","failed":false,"approvalStatus":"","compute":"cloud","model":"google/gemini-4-neon","costMsat":100,"sourceDevice":"ios-mobile","workspace":"/work/mobile","usage":null,"stopReason":"","createdMs":1700000000100},
          {"conversationId":"\(convID)","turnId":"\(turnID)","sequence":2,"kind":"tool_result","text":"Tests green","toolId":"t1","toolName":"bash","toolArgs":"check.sh","diff":"","failed":false,"approvalStatus":"","compute":"cloud","model":"google/gemini-4-neon","costMsat":0,"sourceDevice":"ios-mobile","workspace":"/work/mobile","usage":null,"stopReason":"","createdMs":1700000000200}
        ]
        """)
        mock.pushJSON("events:listStreamDeltas", json: """
        [{"conversationId":"\(convID)","turnId":"\(turnID)","deltaSeq":1,"kind":"text_delta","text":"Phase 4 is live!","createdMs":1700000000300}]
        """)
        mock.pushJSON("projects:list", json: """
        [{"projectId":"prj_1","name":"OpenAgents","githubRepo":"OpenAgentsInc/openagents","instructions":"Use Coax","createdMs":1700000000000,"updatedMs":1700000000000}]
        """)
        mock.pushJSON("environments:list", json: """
        [{"envId":"env_1","name":"Default Boat","description":"Debian 12","image":"oa-sandbox","repos":[{"slug":"OpenAgentsInc/openagents","ref":"main"}],"setupCommand":"","isDefault":true,"updatedMs":1700000000000}]
        """)
        // Verify NullOr handling (null first, then populated balance)
        mock.pushJSON("accounts:getBalance", json: "null")
        mock.pushJSON("accounts:getBalance", json: """
        {"accountId":"acct_test","paidMsat":25000000000,"promoMicros":5000000,"promoNearestExpiryMs":1803427200000,"updatedMs":1700000000500}
        """)
        mock.pushJSON("accounts:getReferralStats", json: """
        {"accountId":"acct_test","code":"NEON99","pendingCount":2,"activatedCount":5,"earnedMicros":10000000,"kickbackMicros":500000,"updatedMs":1700000000500}
        """)

        let (rConv, rBal, rRef, pCount, eCount) = captured.read()
        check(rConv?.conversationID == convID && rConv?.title == "From iPhone" && rConv?.pinned == true, "remote conversation materialized from Convex")
        check(rConv?.chatJSON.contains("Ship Phase 4") == true && rConv?.chatJSON.contains("Phase 4 is live!") == true, "events + live stream deltas folded into Desktop chat JSON")
        check(rBal?.paidMsat == 25_000_000_000 && rBal?.promoMicros == 5_000_000, "reactive balance received")
        check(rRef?.code == "NEON99" && rRef?.activatedCount == 5, "reactive referral stats received")
        check(pCount == 1 && eCount == 1, "reactive projects & environments received")
        check(posixMode(cacheURL) == 0o600, "convex-cache.json saved with 0600 permissions")

        // Simulate cold restart (BEFORE calling start()): verify zero-spinner instant hydration from disk cache!
        let coldRestart = ConvexDesktopSync(
            outbox: OfflineSyncOutbox(fileURL: outboxURL),
            cacheURL: cacheURL,
            hostIDURL: hostIDURL,
            fetchSyncToken: { _ in nil },
            transportFactory: { _, _ in mock }
        )
        check(coldRestart.cachedConversations.count == 1 && coldRestart.cachedConversations[0].externalId == convID, "cold-start cache immediately has conversations")
        check(coldRestart.cachedEvents(for: convID).count == 2, "cold-start cache immediately has turn events")
        check(coldRestart.cachedProjects.count == 1 && coldRestart.cachedEnvironments.count == 1, "cold-start cache immediately has projects & environments")
        check(coldRestart.cachedBalance?.paidMsat == 25_000_000_000 && coldRestart.cachedReferralStats?.code == "NEON99", "cold-start cache immediately has balance & referrals")
        check(coldRestart.enrolledHostID == sync.enrolledHostID && DesktopWorkspacePolicy.isValidHostID(coldRestart.enrolledHostID), "hostId persisted across restarts")

        // 5. Enrolled Computer presence, admitted workspace roots, symlink escape defense, and revocation epoch enforcement!
        let admittedRoot = tmp.appendingPathComponent("admitted-repo", isDirectory: true)
        let outsideDir = tmp.appendingPathComponent("outside-secret", isDirectory: true)
        try! fm.createDirectory(at: admittedRoot, withIntermediateDirectories: true)
        try! fm.createDirectory(at: outsideDir, withIntermediateDirectories: true)
        let symlinkEscape = admittedRoot.appendingPathComponent("escape-link")
        try! fm.createSymbolicLink(at: symlinkEscape, withDestinationURL: outsideDir)

        await sync.setEnrolled(true, workspaceRoots: [admittedRoot.path, "/"], label: "Test Mac")
        check(mock.registeredHosts.count == 1, "desktop:registerHost invoked on enroll")
        check(mock.registeredHosts[0]["workspaceRoots"]?.contains("\"/\"") == false, "root '/' stripped from workspaceRoots")
        check(Set(mock.subscribedQueries.map(\.name)).contains("desktop:pendingForHost"), "subscribed to desktop:pendingForHost")
        check(sync.currentHostEpoch == 1, "hostEpoch initialized to 1 from registerHost")

        // 5a. Valid scoped command inside admitted workspace root -> claimed, executed, completed!
        mock.pushJSON("desktop:pendingForHost", json: """
        [{"accountId":"acct_test","hostId":"\(sync.enrolledHostID)","execId":"exe_valid_1","grantId":"grt_1","epoch":1,"status":"pending","command":"printf 'hello-enrolled'","cwd":"\(admittedRoot.path)","timeoutMs":5000,"exitCode":null,"signal":null,"stdout":"","stderr":"","truncated":false,"createdMs":1700000001000}]
        """)
        try? await Task.sleep(nanoseconds: 250_000_000)
        check(mock.claimedExecs.contains("exe_valid_1"), "valid exec claimed via desktop:claimExec")
        let validDone = mock.completedExecs.first { $0["execId"] == "\"exe_valid_1\"" }
        check(validDone?["status"] == "\"completed\"" && validDone?["stdout"]?.contains("hello-enrolled") == true, "valid exec completed with real stdout (got \(String(describing: validDone)))")

        // 5b. Duplicate reactive emission of same execId must NOT re-run!
        let claimsBeforeDup = mock.claimedExecs.count
        mock.pushJSON("desktop:pendingForHost", json: """
        [{"accountId":"acct_test","hostId":"\(sync.enrolledHostID)","execId":"exe_valid_1","grantId":"grt_1","epoch":1,"status":"pending","command":"printf 'dup'","cwd":"\(admittedRoot.path)","timeoutMs":5000,"exitCode":null,"signal":null,"stdout":"","stderr":"","truncated":false,"createdMs":1700000001000}]
        """)
        try? await Task.sleep(nanoseconds: 100_000_000)
        check(mock.claimedExecs.count == claimsBeforeDup, "duplicate pendingForHost emission did not re-execute execId")

        // 5c. Outside workspace directory -> NEVER claimed, immediately refused with outside_workspace!
        mock.pushJSON("desktop:pendingForHost", json: """
        [{"accountId":"acct_test","hostId":"\(sync.enrolledHostID)","execId":"exe_outside_1","grantId":"grt_1","epoch":1,"status":"pending","command":"pwd","cwd":"\(outsideDir.path)","timeoutMs":5000,"exitCode":null,"signal":null,"stdout":"","stderr":"","truncated":false,"createdMs":1700000002000}]
        """)
        // 5d. Symlink inside admittedRoot escaping to outsideDir -> caught & refused with outside_workspace!
        mock.pushJSON("desktop:pendingForHost", json: """
        [{"accountId":"acct_test","hostId":"\(sync.enrolledHostID)","execId":"exe_symlink_1","grantId":"grt_1","epoch":1,"status":"pending","command":"pwd","cwd":"\(symlinkEscape.path)","timeoutMs":5000,"exitCode":null,"signal":null,"stdout":"","stderr":"","truncated":false,"createdMs":1700000002500}]
        """)
        try? await Task.sleep(nanoseconds: 150_000_000)
        check(!mock.claimedExecs.contains("exe_outside_1") && !mock.claimedExecs.contains("exe_symlink_1"), "outside/symlink execs never claimed")
        let outsideDone = mock.completedExecs.first { $0["execId"] == "\"exe_outside_1\"" }
        let symlinkDone = mock.completedExecs.first { $0["execId"] == "\"exe_symlink_1\"" }
        check(outsideDone?["status"] == "\"refused\"" && outsideDone?["refusalCode"] == "\"outside_workspace\"", "outside cwd refused with outside_workspace")
        check(symlinkDone?["status"] == "\"refused\"" && symlinkDone?["refusalCode"] == "\"outside_workspace\"", "symlink escape refused with outside_workspace")

        // 5e. Server bumps revocation epoch -> heartbeat syncs new epoch -> stale-epoch exec refused with stale_epoch!
        mock.hostEpoch = 2
        let hbOk = await sync.sendHeartbeat()
        check(hbOk && sync.currentHostEpoch == 2, "heartbeat synced bumped revocation epoch 2")
        mock.pushJSON("desktop:pendingForHost", json: """
        [{"accountId":"acct_test","hostId":"\(sync.enrolledHostID)","execId":"exe_stale_1","grantId":"grt_1","epoch":1,"status":"pending","command":"echo stale","cwd":"\(admittedRoot.path)","timeoutMs":5000,"exitCode":null,"signal":null,"stdout":"","stderr":"","truncated":false,"createdMs":1700000003000}]
        """)
        try? await Task.sleep(nanoseconds: 150_000_000)
        check(!mock.claimedExecs.contains("exe_stale_1"), "stale-epoch exec never claimed")
        let staleDone = mock.completedExecs.first { $0["execId"] == "\"exe_stale_1\"" }
        check(staleDone?["status"] == "\"refused\"" && staleDone?["refusalCode"] == "\"stale_epoch\"", "stale-epoch exec refused with stale_epoch")

        // 5f. Unenroll revokes active host grants via desktop:revokeHost, then stop() logs out cleanly.
        await sync.setEnrolled(false, workspaceRoots: [])
        check(mock.revokedHosts.count == 1 && sync.currentHostEpoch == 3, "unenroll invoked desktop:revokeHost and bumped epoch")

        await sync.stop()
        check(mock.loggedOut && !sync.isStarted, "stop() logged out ConvexClient and cleared state")

        print("ok   convex-desktop-sync-check: all convex-swift, OfflineSyncOutbox, reactive sync, disk cache, and Enrolled Computer relay assertions passed")
    }
}
