// Firm reason: 6 (macOS host durable JSONL outbox under ~/.openagents/desktop/sync-outbox.jsonl for $0 offline Inkling 2 Mini & oa-worker turns; #14159).
import CryptoKit
import Foundation

/// Token/timing usage summary matching Confect `CloudUsageSchema` (`confect/shared/schemas.ts`).
/// All numeric fields are `Double` to match Convex float64 (`Schema.Number`).
struct OfflineSyncUsage: Codable, Equatable, Sendable {
    let input: Double
    let output: Double
    let cacheRead: Double
    let cacheWrite: Double
    let reasoning: Double
    let ttftMs: Double?
    let decodeMs: Double?

    init(
        input: Double,
        output: Double,
        cacheRead: Double,
        cacheWrite: Double,
        reasoning: Double,
        ttftMs: Double? = nil,
        decodeMs: Double? = nil
    ) {
        self.input = max(0, input)
        self.output = max(0, output)
        self.cacheRead = max(0, cacheRead)
        self.cacheWrite = max(0, cacheWrite)
        self.reasoning = max(0, reasoning)
        self.ttftMs = ttftMs.map { max(0, $0) }
        self.decodeMs = decodeMs.map { max(0, $0) }
    }
}

/// One structured turn event matching Confect `SyncEventInputSchema` (`confect/sync.spec.ts`).
struct OfflineSyncEventInput: Codable, Equatable, Sendable {
    let kind: String
    let text: String?
    let toolId: String?
    let toolName: String?
    let toolArgs: String?
    let diff: String?
    let failed: Bool?
    let approvalStatus: String?
    let ticket: Double?
    let question: Bool?
    let options: [String]?
    let usage: OfflineSyncUsage?
    let stopReason: String?
    let createdMs: Double?

    init(
        kind: String,
        text: String? = nil,
        toolId: String? = nil,
        toolName: String? = nil,
        toolArgs: String? = nil,
        diff: String? = nil,
        failed: Bool? = nil,
        approvalStatus: String? = nil,
        ticket: Double? = nil,
        question: Bool? = nil,
        options: [String]? = nil,
        usage: OfflineSyncUsage? = nil,
        stopReason: String? = nil,
        createdMs: Double? = nil
    ) {
        self.kind = kind
        self.text = text
        self.toolId = toolId
        self.toolName = toolName
        self.toolArgs = toolArgs
        self.diff = diff
        self.failed = failed
        self.approvalStatus = approvalStatus
        self.ticket = ticket
        self.question = question
        self.options = options
        self.usage = usage
        self.stopReason = stopReason
        self.createdMs = createdMs
    }
}

/// Exact payload for Confect `sync:applySync` (`confect/sync.spec.ts`).
/// Enforces `$0` (`costMsat == 0`) for `compute == "local"` (Inkling 2 Mini) and Convex 128 KiB inline payload caps.
struct OfflineSyncApplyPayload: Codable, Equatable, Sendable {
    let operation: String
    let conversation: String
    let turn: String?
    let title: String?
    let pinned: Bool?
    let archived: Bool?
    let compute: String?
    let model: String?
    let costMsat: Double?
    let sourceDevice: String?
    let workspace: String?
    let userText: String?
    let output: String?
    let stopReason: String?
    let error: String?
    let events: [OfflineSyncEventInput]?

    init(
        operation: String,
        conversation: String,
        turn: String? = nil,
        title: String? = nil,
        pinned: Bool? = nil,
        archived: Bool? = nil,
        compute: String? = nil,
        model: String? = nil,
        costMsat: Double? = nil,
        sourceDevice: String? = nil,
        workspace: String? = nil,
        userText: String? = nil,
        output: String? = nil,
        stopReason: String? = nil,
        error: String? = nil,
        events: [OfflineSyncEventInput]? = nil
    ) {
        self.operation = operation.trimmingCharacters(in: .whitespacesAndNewlines)
        self.conversation = conversation.trimmingCharacters(in: .whitespacesAndNewlines)
        self.turn = turn?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
        self.title = title.map { OfflineSyncOutbox.sanitizeUTF8($0, maxBytes: 512) }
        self.pinned = pinned
        self.archived = archived

        let normalizedCompute: String?
        if let rawCompute = compute?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
           rawCompute == "local" || rawCompute == "cloud" || rawCompute == "sandbox" {
            normalizedCompute = rawCompute
        } else {
            normalizedCompute = nil
        }
        self.compute = normalizedCompute
        self.model = model.map { OfflineSyncOutbox.sanitizeUTF8($0, maxBytes: 160) }

        if normalizedCompute == "local" {
            // Invariant: local Inkling 2 Mini compute MUST strictly carry costMsat === 0.
            self.costMsat = 0
        } else if let c = costMsat, c.isFinite, c >= 0 {
            self.costMsat = c.rounded(.towardZero)
        } else {
            self.costMsat = normalizedCompute == nil ? nil : 0
        }

        self.sourceDevice = sourceDevice.map { OfflineSyncOutbox.sanitizeUTF8($0, maxBytes: 80) }
        self.workspace = workspace.map { OfflineSyncOutbox.sanitizeUTF8($0, maxBytes: 1024) }
        self.userText = userText.map { OfflineSyncOutbox.sanitizeUTF8($0, maxBytes: OfflineSyncOutbox.inlinePayloadCapBytes) }
        self.output = output.map { OfflineSyncOutbox.sanitizeUTF8($0, maxBytes: OfflineSyncOutbox.inlinePayloadCapBytes) }
        self.stopReason = stopReason.map { OfflineSyncOutbox.sanitizeUTF8($0, maxBytes: 128) }
        self.error = error.map { OfflineSyncOutbox.sanitizeUTF8($0, maxBytes: 2048) }
        self.events = events?.map { OfflineSyncOutbox.sanitizeEvent($0) }
    }
}

/// One durable JSONL line stored in `~/.openagents/desktop/sync-outbox.jsonl`.
struct OfflineSyncOutboxEntry: Codable, Equatable, Sendable {
    let operation: String
    let payloadSHA256: String
    let payload: OfflineSyncApplyPayload
    let enqueuedAtMs: Int64
    var attempts: Int
    var nextRetryMs: Int64
}

/// Result of attempting to replay one entry via `sync:applySync`.
enum OutboxReplayOutcome: Equatable, Sendable {
    case applied(replayed: Bool)
    case permanentFailure(reason: String)
    case transientFailure(reason: String)
}

/// Durable append-only JSONL outbox (`~/.openagents/desktop/sync-outbox.jsonl`, 0600) for offline-first
/// local Inkling 2 Mini (`$0`) and `oa-worker` turns, replayed idempotently through Confect `sync:applySync`.
final class OfflineSyncOutbox: @unchecked Sendable {
    /// Matches `INLINE_PAYLOAD_CAP_BYTES` in `confect/shared/schemas.ts` (128 KiB).
    static let inlinePayloadCapBytes = 128 * 1024

    static var defaultURL: URL {
        let h = ProcessInfo.processInfo.environment["HOME"] ?? ""
        let home = h.hasPrefix("/") ? URL(fileURLWithPath: h, isDirectory: true) : FileManager.default.homeDirectoryForCurrentUser
        return home.appendingPathComponent(".openagents/desktop/sync-outbox.jsonl", isDirectory: false)
    }

    let fileURL: URL
    private let lock = NSLock()
    private var entries: [OfflineSyncOutboxEntry] = []
    private var flushing = false

    init(fileURL: URL = OfflineSyncOutbox.defaultURL) {
        self.fileURL = fileURL
        ensureParentDirectory()
        loadFromDisk()
    }

    // MARK: - Deterministic SHA-256 Digests & Operation IDs

    static func sha256Hex(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    static func sha256Hex(_ string: String) -> String {
        sha256Hex(Data(string.utf8))
    }

    /// Deterministic SHA-256 over the sorted-keys JSON representation of `payload`.
    static func payloadSHA256(for payload: OfflineSyncApplyPayload) -> String {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        guard let data = try? encoder.encode(payload) else {
            return sha256Hex("\(payload.operation)|\(payload.conversation)|\(payload.turn ?? "")")
        }
        return sha256Hex(data)
    }

    /// Derives a deterministic, bounded operation ID (`prefix:<32 hex chars>`) suitable for `sync:applySync`.
    static func deterministicOperationID(
        prefix: String,
        conversation: String,
        turn: String? = nil,
        discriminator: String
    ) -> String {
        let cleanPrefix = prefix.trimmingCharacters(in: .whitespacesAndNewlines)
        let input = "openagents.sync.op.v1|\(cleanPrefix)|\(conversation)|\(turn ?? "")|\(discriminator)"
        let digest = sha256Hex(input)
        return "\(cleanPrefix):\(digest.prefix(32))"
    }

    static func sanitizeUTF8(_ raw: String, maxBytes: Int) -> String {
        let stripped = raw.replacingOccurrences(of: "\0", with: "")
        let bytes = Array(stripped.utf8)
        guard bytes.count > maxBytes else { return stripped }
        var end = max(0, maxBytes)
        while end > 0 && (bytes[end] & 0xC0) == 0x80 {
            end -= 1
        }
        return String(decoding: bytes[0..<end], as: UTF8.self)
    }

    static func sanitizeEvent(_ ev: OfflineSyncEventInput) -> OfflineSyncEventInput {
        let validKinds: Set<String> = [
            "started", "user_message", "text_delta", "thinking_delta",
            "tool_call", "tool_progress", "tool_result", "approval",
            "usage", "completed", "failed", "cancelled", "unknown",
        ]
        let kind = validKinds.contains(ev.kind) ? ev.kind : "unknown"
        let validApproval: Set<String> = ["", "requested", "approved", "denied", "steered"]
        let approvalStatus = ev.approvalStatus.map { validApproval.contains($0) ? $0 : "" }

        // Enforce `utf8ByteLength(text) + utf8ByteLength(diff) <= INLINE_PAYLOAD_CAP_BYTES`.
        var text = ev.text.map { sanitizeUTF8($0, maxBytes: inlinePayloadCapBytes) }
        var diff = ev.diff.map { sanitizeUTF8($0, maxBytes: inlinePayloadCapBytes) }
        let textBytes = text?.utf8.count ?? 0
        let diffBytes = diff?.utf8.count ?? 0
        if textBytes + diffBytes > inlinePayloadCapBytes {
            let maxDiff = max(0, min(diffBytes, inlinePayloadCapBytes / 2))
            let maxText = max(0, inlinePayloadCapBytes - maxDiff)
            if let t = text { text = sanitizeUTF8(t, maxBytes: maxText) }
            if let d = diff { diff = sanitizeUTF8(d, maxBytes: maxDiff) }
        }

        return OfflineSyncEventInput(
            kind: kind,
            text: text,
            toolId: ev.toolId.map { sanitizeUTF8($0, maxBytes: 128) },
            toolName: ev.toolName.map { sanitizeUTF8($0, maxBytes: 128) },
            toolArgs: ev.toolArgs.map { sanitizeUTF8($0, maxBytes: 32 * 1024) },
            diff: diff,
            failed: ev.failed,
            approvalStatus: approvalStatus,
            ticket: ev.ticket,
            question: ev.question,
            options: ev.options?.prefix(16).map { sanitizeUTF8($0, maxBytes: 256) },
            usage: ev.usage,
            stopReason: ev.stopReason.map { sanitizeUTF8($0, maxBytes: 128) },
            createdMs: ev.createdMs
        )
    }

    // MARK: - Queue Introspection

    var pendingCount: Int {
        lock.lock(); defer { lock.unlock() }
        return entries.count
    }

    func snapshot() -> [OfflineSyncOutboxEntry] {
        lock.lock(); defer { lock.unlock() }
        return entries
    }

    // MARK: - Enqueue & Durable JSONL Persistence

    /// Enqueues `payload` durably to `~/.openagents/desktop/sync-outbox.jsonl`.
    /// Returns `true` if newly enqueued, or `false` if deduplicated by `operation` or invalid.
    @discardableResult
    func enqueue(
        _ payload: OfflineSyncApplyPayload,
        nowMs: Int64 = Int64(Date().timeIntervalSince1970 * 1000)
    ) -> Bool {
        guard !payload.operation.isEmpty, !payload.conversation.isEmpty else { return false }
        let sha = Self.payloadSHA256(for: payload)
        let entry = OfflineSyncOutboxEntry(
            operation: payload.operation,
            payloadSHA256: sha,
            payload: payload,
            enqueuedAtMs: nowMs,
            attempts: 0,
            nextRetryMs: 0
        )

        lock.lock()
        if entries.contains(where: { $0.operation == entry.operation }) {
            lock.unlock()
            return false
        }
        entries.append(entry)
        appendEntryLocked(entry)
        lock.unlock()
        return true
    }

    /// Replays queued operations FIFO via `sender` (typically Confect `sync:applySync`).
    /// Returns the number of operations delivered (applied or idempotently replayed).
    @discardableResult
    func flush(
        ignoreBackoff: Bool = false,
        nowMsProvider: () -> Int64 = { Int64(Date().timeIntervalSince1970 * 1000) },
        sender: @Sendable (OfflineSyncApplyPayload) async -> OutboxReplayOutcome
    ) async -> Int {
        let acquired: Bool = lock.withLock {
            if flushing { return false }
            flushing = true
            return true
        }
        guard acquired else { return 0 }
        defer { lock.withLock { flushing = false } }

        var delivered = 0
        while !Task.isCancelled {
            let nowMs = nowMsProvider()
            let nextEntry: OfflineSyncOutboxEntry? = lock.withLock { entries.first }
            guard let item = nextEntry else { break }
            if !ignoreBackoff && item.nextRetryMs > nowMs { break }

            let outcome = await sender(item.payload)
            switch outcome {
            case .applied:
                dequeue(operation: item.operation)
                delivered += 1
            case .permanentFailure:
                // Drop permanent schema/conflict rejections so subsequent local turns are never head-of-line blocked.
                dequeue(operation: item.operation)
            case .transientFailure:
                bumpRetry(operation: item.operation, nowMs: nowMs)
                return delivered
            }
        }
        return delivered
    }

    func removeAll() {
        lock.lock()
        entries.removeAll()
        rewriteFileLocked()
        lock.unlock()
    }

    // MARK: - Private Disk Helpers

    private func dequeue(operation: String) {
        lock.lock()
        entries.removeAll { $0.operation == operation }
        rewriteFileLocked()
        lock.unlock()
    }

    private func bumpRetry(operation: String, nowMs: Int64) {
        lock.lock()
        if let idx = entries.firstIndex(where: { $0.operation == operation }) {
            entries[idx].attempts += 1
            let shift = min(entries[idx].attempts, 6)
            let delayMs = min(Int64(30_000), Int64(500) << shift)
            entries[idx].nextRetryMs = nowMs + delayMs
            rewriteFileLocked()
        }
        lock.unlock()
    }

    private func ensureParentDirectory() {
        let dir = fileURL.deletingLastPathComponent()
        try? FileManager.default.createDirectory(
            at: dir,
            withIntermediateDirectories: true,
            attributes: [.posixPermissions: 0o700]
        )
    }

    private func loadFromDisk() {
        guard let raw = try? Data(contentsOf: fileURL), !raw.isEmpty else { return }
        let decoder = JSONDecoder()
        var loaded: [OfflineSyncOutboxEntry] = []
        var seenOps: Set<String> = []
        var sawCorruption = false

        for slice in raw.split(separator: 0x0A, omittingEmptySubsequences: true) {
            let lineData = Data(slice)
            if let entry = try? decoder.decode(OfflineSyncOutboxEntry.self, from: lineData),
               !entry.operation.isEmpty,
               !entry.payload.conversation.isEmpty {
                if seenOps.insert(entry.operation).inserted {
                    loaded.append(entry)
                }
            } else {
                sawCorruption = true
            }
        }

        lock.lock()
        entries = loaded
        if sawCorruption {
            rewriteFileLocked()
        }
        lock.unlock()
    }

    private func encodeLine(_ entry: OfflineSyncOutboxEntry) -> Data? {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        guard var data = try? encoder.encode(entry) else { return nil }
        data.append(0x0A)
        return data
    }

    private func appendEntryLocked(_ entry: OfflineSyncOutboxEntry) {
        ensureParentDirectory()
        guard let line = encodeLine(entry) else { return }
        let fm = FileManager.default
        if !fm.fileExists(atPath: fileURL.path) {
            fm.createFile(atPath: fileURL.path, contents: line, attributes: [.posixPermissions: 0o600])
            return
        }
        if let fh = try? FileHandle(forWritingTo: fileURL) {
            defer { try? fh.close() }
            _ = try? fh.seekToEnd()
            try? fh.write(contentsOf: line)
            try? fh.synchronize()
            try? fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: fileURL.path)
        } else {
            rewriteFileLocked()
        }
    }

    private func rewriteFileLocked() {
        ensureParentDirectory()
        let fm = FileManager.default
        var buf = Data()
        for entry in entries {
            if let line = encodeLine(entry) {
                buf.append(line)
            }
        }
        let tmpURL = fileURL.deletingLastPathComponent()
            .appendingPathComponent(".\(fileURL.lastPathComponent).tmp.\(UUID().uuidString)")
        do {
            try buf.write(to: tmpURL, options: [])
            try fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: tmpURL.path)
            if fm.fileExists(atPath: fileURL.path) {
                _ = try fm.replaceItemAt(fileURL, withItemAt: tmpURL)
            } else {
                try fm.moveItem(at: tmpURL, to: fileURL)
            }
            try fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: fileURL.path)
        } catch {
            try? fm.removeItem(at: tmpURL)
        }
    }
}

private extension String {
    var nilIfEmpty: String? { isEmpty ? nil : self }
}
