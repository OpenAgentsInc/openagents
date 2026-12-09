// Firm reason: 6 (iOS WKWebView bare Cloud Session & WorkOS Auth bridge driving live openagents.com /api/v1/conversations + /api/sessions/:id/{turn,stream,stop,approve,snapshot} SSE streaming, strict zero-unauthed-inference enforcement, and Keychain WorkOS authentication).
import AuthenticationServices
import Foundation
import Security
import UIKit

// MARK: - Live openagents.com SessionSnapshot Wire Models

struct AppSnapshotActivityItem: Equatable {
    let id: String
    let kind: String // "thought" | "said" | "command" | "view"
    let text: String
    let command: String
    let path: String
    let found: Bool
    let exit: Int?
    let timedOut: Bool
    let output: String
    let running: Bool
    let interrupted: Bool

    static func parse(_ obj: [String: Any], fallbackIndex: Int) -> AppSnapshotActivityItem? {
        guard let rawKind = obj["kind"] as? String else { return nil }
        let kind = rawKind.trimmingCharacters(in: .whitespacesAndNewlines)
        guard kind == "thought" || kind == "said" || kind == "command" || kind == "view" else {
            return nil
        }
        let id = (obj["id"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? "act-\(fallbackIndex)"
        let text = (obj["text"] as? String) ?? ""
        let command = (obj["command"] as? String) ?? ""
        let path = (obj["path"] as? String) ?? ""
        let found = (obj["found"] as? Bool) ?? true
        let exit = (obj["exit"] as? NSNumber)?.intValue
        let timedOut = (obj["timedOut"] as? Bool) ?? (obj["timed_out"] as? Bool) ?? false
        let output = (obj["output"] as? String) ?? ""
        let running = (obj["running"] as? Bool) ?? false
        let interrupted = (obj["interrupted"] as? Bool) ?? false
        return AppSnapshotActivityItem(
            id: id,
            kind: kind,
            text: text,
            command: command,
            path: path,
            found: found,
            exit: exit,
            timedOut: timedOut,
            output: output,
            running: running,
            interrupted: interrupted
        )
    }
}

struct AppSnapshotMessage: Equatable {
    let id: String
    let role: String
    let turn: Int
    let thinking: String
    let text: String
    let activity: [AppSnapshotActivityItem]
    let ending: String?
    let streaming: Bool

    static func parse(_ obj: [String: Any], fallbackIndex: Int) -> AppSnapshotMessage? {
        guard let role = obj["role"] as? String, role == "user" || role == "assistant" else {
            return nil
        }
        let id = (obj["id"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? "msg-\(fallbackIndex)"
        let turn = (obj["turn"] as? NSNumber)?.intValue ?? 0
        let thinking = (obj["thinking"] as? String) ?? ""
        let text = (obj["text"] as? String) ?? ""
        let ending = (obj["ending"] as? String).flatMap { $0.isEmpty ? nil : $0 }
        let streaming = (obj["streaming"] as? Bool) ?? false

        var activity: [AppSnapshotActivityItem] = []
        if let rawActivity = obj["activity"] as? [[String: Any]], !rawActivity.isEmpty {
            for (idx, row) in rawActivity.enumerated() {
                if let parsed = AppSnapshotActivityItem.parse(row, fallbackIndex: idx + 1) {
                    activity.append(parsed)
                }
            }
        } else if role == "assistant" {
            // Synthesize fallback timeline when a snapshot only carries thinking + tools.
            if !thinking.isEmpty {
                activity.append(AppSnapshotActivityItem(
                    id: "\(id)-thought-1",
                    kind: "thought",
                    text: thinking,
                    command: "",
                    path: "",
                    found: true,
                    exit: nil,
                    timedOut: false,
                    output: "",
                    running: streaming && text.isEmpty,
                    interrupted: false
                ))
            }
            if let rawTools = obj["tools"] as? [[String: Any]] {
                for (idx, row) in rawTools.enumerated() {
                    let tKind = (row["kind"] as? String) ?? "command"
                    let tid = (row["id"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? "\(id)-tool-\(idx + 1)"
                    if tKind == "view" {
                        activity.append(AppSnapshotActivityItem(
                            id: tid,
                            kind: "view",
                            text: "",
                            command: "",
                            path: (row["path"] as? String) ?? "",
                            found: (row["found"] as? Bool) ?? true,
                            exit: nil,
                            timedOut: false,
                            output: "",
                            running: false,
                            interrupted: false
                        ))
                    } else {
                        let exitVal = (row["exit"] as? NSNumber)?.intValue
                        let timedOut = (row["timedOut"] as? Bool) ?? (row["timed_out"] as? Bool) ?? false
                        activity.append(AppSnapshotActivityItem(
                            id: tid,
                            kind: "command",
                            text: "",
                            command: (row["command"] as? String) ?? "command",
                            path: "",
                            found: true,
                            exit: exitVal,
                            timedOut: timedOut,
                            output: (row["output"] as? String) ?? "",
                            running: exitVal == nil && !timedOut && streaming,
                            interrupted: false
                        ))
                    }
                }
            }
        }

        return AppSnapshotMessage(
            id: id,
            role: role,
            turn: turn,
            thinking: thinking,
            text: text,
            activity: activity,
            ending: ending,
            streaming: streaming
        )
    }
}

struct AppSnapshotPendingPermit: Equatable {
    let ticket: Int
    let kind: String
    let question: Bool
    let title: String
    let command: String
    let options: [String]

    static func parse(_ obj: [String: Any]) -> AppSnapshotPendingPermit? {
        guard let ticket = (obj["ticket"] as? NSNumber)?.intValue else { return nil }
        return AppSnapshotPendingPermit(
            ticket: ticket,
            kind: (obj["kind"] as? String) ?? "permit",
            question: (obj["question"] as? Bool) ?? false,
            title: (obj["title"] as? String) ?? "",
            command: (obj["command"] as? String) ?? "",
            options: (obj["options"] as? [String]) ?? []
        )
    }
}

struct AppSessionStats: Equatable {
    let inputTokens: Int
    let outputTokens: Int
    let reasoningTokens: Int
    let cacheReadTokens: Int
    let cacheWriteTokens: Int
    let costUsd: Double

    static func parse(_ obj: [String: Any]) -> AppSessionStats? {
        let inputTokens = (obj["inputTokens"] as? NSNumber)?.intValue
            ?? (obj["input_tokens"] as? NSNumber)?.intValue
            ?? (obj["promptTokens"] as? NSNumber)?.intValue
            ?? 0
        let outputTokens = (obj["outputTokens"] as? NSNumber)?.intValue
            ?? (obj["output_tokens"] as? NSNumber)?.intValue
            ?? (obj["completionTokens"] as? NSNumber)?.intValue
            ?? 0
        let reasoningTokens = (obj["reasoningTokens"] as? NSNumber)?.intValue
            ?? (obj["reasoning_tokens"] as? NSNumber)?.intValue
            ?? 0
        let cacheReadTokens = (obj["cacheReadTokens"] as? NSNumber)?.intValue
            ?? (obj["cache_read_tokens"] as? NSNumber)?.intValue
            ?? 0
        let cacheWriteTokens = (obj["cacheWriteTokens"] as? NSNumber)?.intValue
            ?? (obj["cache_write_tokens"] as? NSNumber)?.intValue
            ?? 0
        let costUsd = (obj["costUsd"] as? NSNumber)?.doubleValue
            ?? (obj["cost_usd"] as? NSNumber)?.doubleValue
            ?? 0.0
        if inputTokens == 0 && outputTokens == 0 && reasoningTokens == 0 && costUsd == 0.0 {
            return nil
        }
        return AppSessionStats(
            inputTokens: inputTokens,
            outputTokens: outputTokens,
            reasoningTokens: reasoningTokens,
            cacheReadTokens: cacheReadTokens,
            cacheWriteTokens: cacheWriteTokens,
            costUsd: costUsd
        )
    }
}

struct AppSessionSnapshot: Equatable {
    let sessionId: String
    let seq: Int
    let status: String
    let activeTurn: Int
    let cwd: String
    let model: String
    let stats: AppSessionStats?
    let messages: [AppSnapshotMessage]
    let pendingPermit: AppSnapshotPendingPermit?
    let lastError: String?

    static func parse(_ obj: [String: Any]) -> AppSessionSnapshot? {
        guard let sessionId = obj["sessionId"] as? String, !sessionId.isEmpty else {
            return nil
        }
        let seq = (obj["seq"] as? NSNumber)?.intValue ?? 0
        let status = (obj["status"] as? String) ?? "ready"
        let activeTurn = (obj["activeTurn"] as? NSNumber)?.intValue ?? 0
        let cwd = (obj["cwd"] as? String) ?? ""
        let model = (obj["model"] as? String) ?? ""
        let stats = (obj["stats"] as? [String: Any]).flatMap { AppSessionStats.parse($0) }
        let rawMessages = (obj["messages"] as? [[String: Any]]) ?? []
        var messages: [AppSnapshotMessage] = []
        messages.reserveCapacity(rawMessages.count)
        for (idx, row) in rawMessages.enumerated() {
            if let parsed = AppSnapshotMessage.parse(row, fallbackIndex: idx + 1) {
                messages.append(parsed)
            }
        }
        let pendingPermit = (obj["pendingPermit"] as? [String: Any]).flatMap { AppSnapshotPendingPermit.parse($0) }
        let lastError = (obj["lastError"] as? String).flatMap { $0.isEmpty ? nil : $0 }
        return AppSessionSnapshot(
            sessionId: sessionId,
            seq: seq,
            status: status,
            activeTurn: activeTurn,
            cwd: cwd,
            model: model,
            stats: stats,
            messages: messages,
            pendingPermit: pendingPermit,
            lastError: lastError
        )
    }

    static func parse(data: Data) -> AppSessionSnapshot? {
        guard let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
            return nil
        }
        return parse(obj)
    }
}

// MARK: - Incremental SessionSnapshot -> OpenAgentsApp Event Differ

/// Translates live `SessionSnapshot` frames from `openagents.com` into idempotent,
/// zero-duplication incremental events consumed by `OpenAgentsApp.ts` (`window.__oaAppEvent`).
struct AppSessionSnapshotDiffer {
    let targetTurn: Int
    let baselineAssistantCount: Int

    private var matchedAssistantID: String?
    private var thoughtEmitted: [Int: String] = [:]
    private var saidCompleted: Set<Int> = []
    private var commandAskEmitted: Set<Int> = []
    private var commandSettled: Set<Int> = []
    private var viewEmitted: Set<Int> = []
    private var emittedReplyText: String = ""
    private(set) var isFinished: Bool = false

    init(targetTurn: Int, baselineAssistantCount: Int) {
        self.targetTurn = max(1, targetTurn)
        self.baselineAssistantCount = max(0, baselineAssistantCount)
    }

    static func fromTurnStartSnapshot(_ snapshot: AppSessionSnapshot) -> AppSessionSnapshotDiffer {
        let priorAssistants = snapshot.messages.filter { $0.role == "assistant" }.count
        return AppSessionSnapshotDiffer(
            targetTurn: max(1, snapshot.activeTurn),
            baselineAssistantCount: priorAssistants
        )
    }

    mutating func apply(_ snapshot: AppSessionSnapshot) -> [[String: Any]] {
        guard !isFinished else { return [] }

        let targetMessage = resolveTargetAssistant(in: snapshot)
        guard let msg = targetMessage else {
            let trimmedErr = (snapshot.lastError ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            if snapshot.status == "error" || snapshot.status == "exited" || (snapshot.status == "ready" && !trimmedErr.isEmpty) {
                isFinished = true
                return [[
                    "kind": "ended",
                    "ending": "error",
                    "text": trimmedErr.isEmpty ? "OpenAgents Cloud turn failed." : trimmedErr,
                ]]
            }
            return []
        }

        matchedAssistantID = msg.id
        var events: [[String: Any]] = []

        let rawEnding = (msg.ending ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let isTerminal = !msg.streaming || !rawEnding.isEmpty || snapshot.status == "error" || snapshot.status == "exited"
        let normalizedEnding = Self.normalizeEnding(rawEnding: rawEnding, snapshotStatus: snapshot.status)
        let isErrorEnding = normalizedEnding == "error" || normalizedEnding == "usage_limit" || normalizedEnding == "auth_required"
        let trimmedLastError = (snapshot.lastError ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let resolvedErrorText: String = {
            if !trimmedLastError.isEmpty { return trimmedLastError }
            if isErrorEnding {
                let fallback = msg.text.trimmingCharacters(in: .whitespacesAndNewlines)
                return fallback.isEmpty ? "OpenAgents Cloud turn failed." : fallback
            }
            return ""
        }()

        // 1. Diff chronological activity items append-only by index.
        for (idx, item) in msg.activity.enumerated() {
            switch item.kind {
            case "thought":
                let current = item.text
                if let prev = thoughtEmitted[idx] {
                    if current.count > prev.count, current.hasPrefix(prev) {
                        let delta = String(current.dropFirst(prev.count))
                        if !delta.isEmpty {
                            events.append(["kind": "thought", "text": delta])
                            thoughtEmitted[idx] = current
                        }
                    }
                } else if !current.isEmpty {
                    events.append(["kind": "thought", "text": current])
                    thoughtEmitted[idx] = current
                    // OpenAgentsApp promotes any open replyRawText into `said` when a new thought starts.
                    emittedReplyText = ""
                }

            case "said":
                if !saidCompleted.contains(idx) {
                    let saidText = item.text.trimmingCharacters(in: .whitespacesAndNewlines)
                    if !saidText.isEmpty {
                        let emittedTrim = emittedReplyText.trimmingCharacters(in: .whitespacesAndNewlines)
                        if saidText == emittedTrim || emittedReplyText.hasPrefix(saidText) {
                            // Already streamed as reply text; OpenAgentsApp promotes it on the next tool/thought event.
                        } else if !emittedReplyText.isEmpty, saidText.hasPrefix(emittedReplyText) {
                            let suffix = String(saidText.dropFirst(emittedReplyText.count))
                            if !suffix.isEmpty {
                                events.append(["kind": "reply", "text": suffix])
                            }
                            emittedReplyText = saidText
                        } else if !emittedTrim.isEmpty, saidText.hasPrefix(emittedTrim) {
                            let suffix = String(saidText.dropFirst(emittedTrim.count))
                            if !suffix.isEmpty {
                                events.append(["kind": "reply", "text": suffix])
                            }
                            emittedReplyText = saidText
                        } else {
                            events.append(["kind": "reply", "text": saidText])
                            emittedReplyText = saidText
                        }
                    }
                    saidCompleted.insert(idx)
                }

            case "command":
                let cmd = item.command.isEmpty ? "command" : item.command
                if item.running && !isTerminal {
                    if !commandAskEmitted.contains(idx) {
                        commandAskEmitted.insert(idx)
                        events.append([
                            "kind": "ask",
                            "command": cmd,
                            "ticket": idx + 1,
                        ])
                        emittedReplyText = ""
                    }
                } else if !commandSettled.contains(idx) {
                    commandAskEmitted.insert(idx)
                    commandSettled.insert(idx)
                    events.append([
                        "kind": "command",
                        "command": cmd,
                        "exit": item.exit ?? 0,
                        "timed_out": item.timedOut,
                        "output": item.output,
                    ])
                    emittedReplyText = ""
                }

            case "view":
                if (!item.running || isTerminal) && !viewEmitted.contains(idx) {
                    viewEmitted.insert(idx)
                    events.append([
                        "kind": "view",
                        "path": item.path,
                        "found": item.found,
                    ])
                    emittedReplyText = ""
                }

            default:
                break
            }
        }

        // 2. Diff current reply text strictly by prefix delta (avoiding duplicate error echo).
        let msgTrimmed = msg.text.trimmingCharacters(in: .whitespacesAndNewlines)
        let isPureErrorEcho = isTerminal && isErrorEnding && emittedReplyText.isEmpty && !resolvedErrorText.isEmpty && msgTrimmed == resolvedErrorText
        if !isPureErrorEcho, !msg.text.isEmpty {
            if emittedReplyText.isEmpty {
                events.append(["kind": "reply", "text": msg.text])
                emittedReplyText = msg.text
            } else if msg.text.count > emittedReplyText.count, msg.text.hasPrefix(emittedReplyText) {
                let delta = String(msg.text.dropFirst(emittedReplyText.count))
                if !delta.isEmpty {
                    events.append(["kind": "reply", "text": delta])
                    emittedReplyText = msg.text
                }
            }
        }

        // 3. Emit terminal `ended` event exactly once.
        if isTerminal {
            isFinished = true
            events.append([
                "kind": "ended",
                "ending": normalizedEnding,
                "text": isErrorEnding ? resolvedErrorText : "",
            ])
        }

        return events
    }

    private func resolveTargetAssistant(in snapshot: AppSessionSnapshot) -> AppSnapshotMessage? {
        if let matchedID = matchedAssistantID,
           let exact = snapshot.messages.first(where: { $0.id == matchedID && $0.role == "assistant" }) {
            return exact
        }
        let assistants = snapshot.messages.filter { $0.role == "assistant" }
        if let byTurn = assistants.last(where: { $0.turn >= targetTurn }) {
            return byTurn
        }
        if assistants.count > baselineAssistantCount {
            return assistants.last
        }
        return nil
    }

    private static func normalizeEnding(rawEnding: String, snapshotStatus: String) -> String {
        let lower = rawEnding.lowercased()
        switch lower {
        case "":
            return (snapshotStatus == "error" || snapshotStatus == "exited") ? "error" : "finished"
        case "finished", "completed", "end_turn", "done":
            return "finished"
        case "interrupted", "stopped", "cancelled", "canceled":
            return "interrupted"
        case "usage_limit":
            return "usage_limit"
        case "auth_required":
            return "auth_required"
        case "failed", "error":
            return "error"
        default:
            return lower
        }
    }
}

// MARK: - Byte-Safe SSE Frame Parser

struct AppSSEFrame: Equatable {
    let event: String
    let data: String
}

/// Parses Server-Sent Events frames across arbitrary UTF-8 byte boundaries while preserving
/// empty-line frame delimiters (which Swift's `AsyncBytes.lines` discards).
struct AppSSEFrameParser {
    private var lineBuffer = Data()
    private var currentEvent: String = ""
    private var currentDataLines: [String] = []

    mutating func append(byte: UInt8) -> AppSSEFrame? {
        if byte == 0x0A { // '\n'
            if lineBuffer.last == 0x0D { // strip '\r'
                lineBuffer.removeLast()
            }
            let line = String(decoding: lineBuffer, as: UTF8.self)
            lineBuffer.removeAll(keepingCapacity: true)
            return processLine(line)
        }
        lineBuffer.append(byte)
        return nil
    }

    mutating func append(data: Data) -> [AppSSEFrame] {
        var frames: [AppSSEFrame] = []
        for b in data {
            if let frame = append(byte: b) {
                frames.append(frame)
            }
        }
        return frames
    }

    mutating func finish() -> AppSSEFrame? {
        if !lineBuffer.isEmpty {
            if lineBuffer.last == 0x0D {
                lineBuffer.removeLast()
            }
            let line = String(decoding: lineBuffer, as: UTF8.self)
            lineBuffer.removeAll(keepingCapacity: true)
            _ = processLine(line)
        }
        return flushFrame()
    }

    private mutating func processLine(_ line: String) -> AppSSEFrame? {
        if line.isEmpty {
            return flushFrame()
        }
        if line.hasPrefix(":") {
            return nil
        }
        if line.hasPrefix("event:") {
            var val = String(line.dropFirst("event:".count))
            if val.hasPrefix(" ") { val.removeFirst() }
            currentEvent = val
            return nil
        }
        if line.hasPrefix("data:") {
            var val = String(line.dropFirst("data:".count))
            if val.hasPrefix(" ") { val.removeFirst() }
            currentDataLines.append(val)
            return nil
        }
        return nil
    }

    private mutating func flushFrame() -> AppSSEFrame? {
        guard !currentDataLines.isEmpty else {
            currentEvent = ""
            return nil
        }
        let frame = AppSSEFrame(
            event: currentEvent,
            data: currentDataLines.joined(separator: "\n")
        )
        currentEvent = ""
        currentDataLines.removeAll(keepingCapacity: true)
        return frame
    }
}

// MARK: - ASWebAuthenticationSession Presentation Anchor

@MainActor
private final class AppIOSWebAuthAnchor: NSObject, ASWebAuthenticationPresentationContextProviding {
    private weak var window: UIWindow?

    init(window: UIWindow?) {
        self.window = window
    }

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        if let window { return window }
        let sceneWindow = UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
            .flatMap { $0.windows }
            .first { $0.isKeyWindow }
        return sceneWindow ?? ASPresentationAnchor()
    }
}

// MARK: - Local Pairing Token Keychain Store

private enum LocalPairingTokenKeychainStore {
    private static let baseQuery: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: "com.openagents.app.auth",
        kSecAttrAccount as String: "local-pairing-token-v1",
        kSecAttrSynchronizable as String: false,
    ]

    static func load() -> String? {
        var q = baseQuery
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess,
              let data = out as? Data,
              let token = String(data: data, encoding: .utf8)?
                .trimmingCharacters(in: .whitespacesAndNewlines),
              !token.isEmpty else {
            return nil
        }
        return token
    }

    static func save(_ token: String) {
        guard let data = token.data(using: .utf8) else { return }
        let update: [String: Any] = [kSecValueData as String: data]
        if SecItemUpdate(baseQuery as CFDictionary, update as CFDictionary) == errSecItemNotFound {
            var item = baseQuery
            item[kSecValueData as String] = data
            item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            SecItemAdd(item as CFDictionary, nil)
        }
    }

    static func clear() {
        SecItemDelete(baseQuery as CFDictionary)
    }

    static func loadWithMigration(legacyDefaultsKey: String) -> String? {
        if let stored = load() {
            if UserDefaults.standard.object(forKey: legacyDefaultsKey) != nil {
                UserDefaults.standard.removeObject(forKey: legacyDefaultsKey)
            }
            return stored
        }
        let legacy = (UserDefaults.standard.string(forKey: legacyDefaultsKey) ?? "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        guard !legacy.isEmpty else {
            if UserDefaults.standard.object(forKey: legacyDefaultsKey) != nil {
                UserDefaults.standard.removeObject(forKey: legacyDefaultsKey)
            }
            return nil
        }
        save(legacy)
        UserDefaults.standard.removeObject(forKey: legacyDefaultsKey)
        return legacy
    }
}

// MARK: - Layer 1 Local WebView IndexedDB Keychain Store

enum LocalWebViewDbKeyKeychainStore {
    private static let baseQuery: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: "com.openagents.app.auth",
        kSecAttrAccount as String: "local-webview-db-key-v1",
        kSecAttrSynchronizable as String: false,
    ]

    static func load() -> Data? {
        var q = baseQuery
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess,
              let data = out as? Data,
              data.count == 32 else {
            return nil
        }
        return data
    }

    @discardableResult
    static func save(_ keyData: Data) -> Bool {
        guard keyData.count == 32 else { return false }
        let update: [String: Any] = [kSecValueData as String: keyData]
        let status = SecItemUpdate(baseQuery as CFDictionary, update as CFDictionary)
        if status == errSecSuccess {
            return true
        }
        if status == errSecItemNotFound {
            var item = baseQuery
            item[kSecValueData as String] = keyData
            item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            return SecItemAdd(item as CFDictionary, nil) == errSecSuccess
        }
        return false
    }

    static func getOrCreateKeyBase64() -> String? {
        if let existing = load() {
            return existing.base64EncodedString()
        }
        var bytes = Data(count: 32)
        let rc = bytes.withUnsafeMutableBytes { rawBuf -> OSStatus in
            guard let ptr = rawBuf.baseAddress else { return errSecParam }
            return SecRandomCopyBytes(kSecRandomDefault, 32, ptr)
        }
        guard rc == errSecSuccess, save(bytes) else {
            return nil
        }
        return bytes.base64EncodedString()
    }
}

// MARK: - MobileCloudSessionBridge

@MainActor
final class MobileCloudSessionBridge {
    private struct CachedSyncGrant {
        let token: String
        let expiresAtMs: Int64
        let accountId: String
        let convexUrl: String
    }

    let account: MobileAccountController
    private let urlSession: URLSession
    private let cloudApiOrigin: String
    private(set) var localPairedOrigin: String?
    private(set) var localPairingToken: String?

    var isLocalDirectPaired: Bool {
        guard let host = localPairedOrigin else { return false }
        return !host.isEmpty
    }

    var runtimeTrack: String {
        isLocalDirectPaired ? "local" : "pro"
    }

    private var apiOrigin: String {
        if let local = localPairedOrigin, !local.isEmpty {
            return local
        }
        return cloudApiOrigin
    }

    var onAppEvent: (([String: Any]) -> Void)?
    var onIdeEvent: (([String: Any]) -> Void)?

    private(set) var authVerified: Bool = false
    private(set) var verifiedAccountId: String = ""
    private(set) var verifiedEmail: String = ""
    private(set) var verifiedLabel: String = ""
    private(set) var activeConversationID: String?
    private(set) var selectedModel: String
    private(set) var interactiveApprovals: Bool
    private(set) var permissionMode: String
    private(set) var activeEnvironmentId: String
    private(set) var activeExecutionTarget: String
    private(set) var activeDesktopHostId: String?
    private(set) var activeDesktopCwd: String?

    private var authCheckInFlight: Bool = false
    #if DEBUG
    private var debugDemoSignedOut: Bool = false
    #endif
    private var activeTurnTask: Task<Void, Never>?
    private var activeTurnClientConversationID: String?
    private var activeTurnServerConversationID: String?
    private var turnGeneration: UInt64 = 0
    private var approvedTickets: Set<Int> = []
    private var emittedPermitTickets: Set<Int> = []
    private var pendingMagicToken: String = ""
    private var pendingMagicEmail: String = ""
    private var cachedSyncGrant: CachedSyncGrant?
    private var activeOAuthSession: ASWebAuthenticationSession?
    private var activeOAuthAnchor: AppIOSWebAuthAnchor?

    private static let defaultConvexUrl = "https://convex.openagents.com"
    private static let oauthRedirectURI = "openagents://auth/callback"
    private static let defaultModelId = "agent-q/agent-q"
    private static let selectedModelDefaultsKey = "OAMobileSelectedModel"
    private static let interactiveApprovalsDefaultsKey = "OAMobileInteractiveApprovals"
    private static let permissionModeDefaultsKey = "OAMobilePermissionMode"
    private static let activeEnvironmentDefaultsKey = "OAMobileActiveEnvironmentId"
    private static let activeExecutionTargetDefaultsKey = "OAMobileActiveExecutionTarget"
    private static let activeDesktopHostDefaultsKey = "OAMobileActiveDesktopHostId"
    private static let activeDesktopCwdDefaultsKey = "OAMobileActiveDesktopCwd"
    private static let localPairedOriginDefaultsKey = "OAMobileLocalPairedOrigin"
    private static let localPairingTokenDefaultsKey = "OAMobileLocalPairingToken"
    static let allowedPermissionModes: Set<String> = ["default", "accept-edits", "auto", "plan"]
    static let allowedNeonModels: Set<String> = [
        "agent-q/agent-q",
    ]

    init(
        account: MobileAccountController,
        urlSession: URLSession = .shared,
        apiOrigin: String = CloudAPIBase.origin
    ) {
        self.account = account
        self.urlSession = urlSession
        self.cloudApiOrigin = apiOrigin.hasSuffix("/") ? String(apiOrigin.dropLast()) : apiOrigin
        let storedLocalOrigin = (UserDefaults.standard.string(forKey: Self.localPairedOriginDefaultsKey) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        self.localPairedOrigin = storedLocalOrigin.isEmpty ? nil : (storedLocalOrigin.hasSuffix("/") ? String(storedLocalOrigin.dropLast()) : storedLocalOrigin)
        self.localPairingToken = LocalPairingTokenKeychainStore.loadWithMigration(legacyDefaultsKey: Self.localPairingTokenDefaultsKey)
        let storedModel = UserDefaults.standard.string(forKey: Self.selectedModelDefaultsKey) ?? Self.defaultModelId
        self.selectedModel = Self.allowedNeonModels.contains(storedModel) ? storedModel : Self.defaultModelId
        self.interactiveApprovals = UserDefaults.standard.bool(forKey: Self.interactiveApprovalsDefaultsKey)
        if ProcessInfo.processInfo.arguments.contains("-OAResetStateForTests") {
            UserDefaults.standard.removeObject(forKey: Self.permissionModeDefaultsKey)
            UserDefaults.standard.removeObject(forKey: Self.activeEnvironmentDefaultsKey)
            UserDefaults.standard.removeObject(forKey: Self.activeExecutionTargetDefaultsKey)
            UserDefaults.standard.removeObject(forKey: Self.activeDesktopHostDefaultsKey)
            UserDefaults.standard.removeObject(forKey: Self.activeDesktopCwdDefaultsKey)
            self.permissionMode = "default"
            self.activeEnvironmentId = "env_empty"
            self.activeExecutionTarget = "cloud"
            self.activeDesktopHostId = nil
            self.activeDesktopCwd = nil
        } else {
            let storedPermMode = (UserDefaults.standard.string(forKey: Self.permissionModeDefaultsKey) ?? "default").trimmingCharacters(in: .whitespacesAndNewlines)
            self.permissionMode = Self.allowedPermissionModes.contains(storedPermMode) ? storedPermMode : "default"
            let storedEnv = (UserDefaults.standard.string(forKey: Self.activeEnvironmentDefaultsKey) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            self.activeEnvironmentId = storedEnv.isEmpty ? "env_empty" : storedEnv
            let storedTarget = (UserDefaults.standard.string(forKey: Self.activeExecutionTargetDefaultsKey) ?? "cloud").trimmingCharacters(in: .whitespacesAndNewlines)
            let storedHost = (UserDefaults.standard.string(forKey: Self.activeDesktopHostDefaultsKey) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            let storedCwd = (UserDefaults.standard.string(forKey: Self.activeDesktopCwdDefaultsKey) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            if storedTarget == "desktop" && !storedHost.isEmpty {
                self.activeExecutionTarget = "desktop"
                self.activeDesktopHostId = storedHost
                self.activeDesktopCwd = storedCwd.isEmpty ? nil : storedCwd
            } else {
                self.activeExecutionTarget = "cloud"
                self.activeDesktopHostId = nil
                self.activeDesktopCwd = nil
            }
        }
    }

    func setSelectedModel(_ rawModel: String) {
        let trimmed = rawModel.trimmingCharacters(in: .whitespacesAndNewlines)
        guard Self.allowedNeonModels.contains(trimmed) else { return }
        selectedModel = trimmed
        UserDefaults.standard.set(trimmed, forKey: Self.selectedModelDefaultsKey)
    }

    /// Pair directly to the user's Desktop host over LAN / Tailscale / @coax/p2p
    /// so mobile enters Local track without requiring Pro Cloud login (#14462 Wave T4).
    func setLocalPairedHost(origin rawOrigin: String, pairingToken: String? = nil) {
        let trimmed = rawOrigin.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = URL(string: trimmed),
              let scheme = url.scheme?.lowercased(),
              (scheme == "http" || scheme == "https"),
              let host = url.host, !host.isEmpty else {
            return
        }
        let cleanOrigin = trimmed.hasSuffix("/") ? String(trimmed.dropLast()) : trimmed
        localPairedOrigin = cleanOrigin
        let cleanToken = pairingToken?.trimmingCharacters(in: .whitespacesAndNewlines)
        localPairingToken = (cleanToken?.isEmpty == false) ? cleanToken : nil
        activeExecutionTarget = "desktop"
        UserDefaults.standard.set(cleanOrigin, forKey: Self.localPairedOriginDefaultsKey)
        UserDefaults.standard.removeObject(forKey: Self.localPairingTokenDefaultsKey)
        if let tok = localPairingToken {
            LocalPairingTokenKeychainStore.save(tok)
        } else {
            LocalPairingTokenKeychainStore.clear()
        }
        onAppEvent?([
            "kind": "mode_state",
            "track": "local",
            "appMode": "local_only",
            "localPairedOrigin": cleanOrigin,
        ])
    }

    func clearLocalPairedHost() {
        localPairedOrigin = nil
        localPairingToken = nil
        LocalPairingTokenKeychainStore.clear()
        UserDefaults.standard.removeObject(forKey: Self.localPairedOriginDefaultsKey)
        UserDefaults.standard.removeObject(forKey: Self.localPairingTokenDefaultsKey)
        onAppEvent?([
            "kind": "mode_state",
            "track": "pro",
            "appMode": "cloud_only",
        ])
    }

    func setInteractiveApprovals(_ enabled: Bool) {
        interactiveApprovals = enabled
        UserDefaults.standard.set(enabled, forKey: Self.interactiveApprovalsDefaultsKey)
    }

    func setPermissionMode(_ rawMode: String) {
        let trimmed = rawMode.trimmingCharacters(in: .whitespacesAndNewlines)
        guard Self.allowedPermissionModes.contains(trimmed) else { return }
        permissionMode = trimmed
        UserDefaults.standard.set(trimmed, forKey: Self.permissionModeDefaultsKey)
        onIdeEvent?(["kind": "permission_mode", "permissionMode": trimmed])
        if let convId = activeTurnServerConversationID ?? activeConversationID, !convId.isEmpty, authVerified, account.auth.loggedIn {
            Task { [weak self] in
                await self?.sendRemoteModeUpdate(conversationId: convId, mode: trimmed)
            }
        }
    }

    @discardableResult
    func togglePlanMode() -> String {
        let next = permissionMode == "plan" ? "auto" : "plan"
        setPermissionMode(next)
        return next
    }

    static func buildPermitReplyPayload(
        ticket: Int,
        approved: Bool,
        option: String? = nil,
        why: String? = nil
    ) -> [String: Any] {
        var body: [String: Any] = [
            "answer": approved,
            "ticket": ticket,
        ]
        if let opt = option?.trimmingCharacters(in: .whitespacesAndNewlines), !opt.isEmpty {
            body["option"] = opt
        } else if approved {
            body["option"] = "allow_once"
        }
        if let reason = why?.trimmingCharacters(in: .whitespacesAndNewlines), !reason.isEmpty {
            body["why"] = reason
        }
        return body
    }

    func replyPermit(
        conversationId rawConvId: String? = nil,
        ticket: Int,
        approved: Bool,
        option: String? = nil,
        why: String? = nil
    ) async -> Bool {
        let resolvedConv = (rawConvId ?? activeTurnServerConversationID ?? activeConversationID ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !resolvedConv.isEmpty, Self.isSafeSessionId(resolvedConv),
              let url = URL(string: apiOrigin + "/api/sessions/\(resolvedConv)/approve") else {
            return false
        }
        approvedTickets.insert(ticket)
        let body = Self.buildPermitReplyPayload(ticket: ticket, approved: approved, option: option, why: why)
        guard let bodyData = try? JSONSerialization.data(withJSONObject: body) else { return false }
        var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalAndRemoteCacheData, timeoutInterval: 15)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = bodyData
        guard let authed = try? await account.auth.authorize(req),
              let (_, resp) = try? await urlSession.data(for: authed),
              let status = (resp as? HTTPURLResponse)?.statusCode,
              (200..<300).contains(status) else {
            return false
        }
        onIdeEvent?([
            "kind": "permission_replied",
            "id": "ticket-\(ticket)",
            "reply": approved ? (option == "allow_always" ? "always" : "once") : "reject",
        ])
        return true
    }

    func replyQuestion(
        conversationId rawConvId: String? = nil,
        ticket: Int,
        selectedOption: String?,
        freeText: String? = nil
    ) async -> Bool {
        return await replyPermit(
            conversationId: rawConvId,
            ticket: ticket,
            approved: true,
            option: selectedOption,
            why: freeText
        )
    }

    func setEnvironment(
        environmentId rawEnvId: String,
        executionTarget rawTarget: String,
        desktopHostId rawHostId: String,
        desktopCwd rawCwd: String = ""
    ) {
        let trimmedEnv = rawEnvId.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmedEnv.isEmpty {
            activeEnvironmentId = trimmedEnv
            UserDefaults.standard.set(trimmedEnv, forKey: Self.activeEnvironmentDefaultsKey)
        }
        let trimmedTarget = rawTarget.trimmingCharacters(in: .whitespacesAndNewlines)
        let trimmedHost = rawHostId.trimmingCharacters(in: .whitespacesAndNewlines)
        let trimmedCwd = rawCwd.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmedTarget == "desktop" && !trimmedHost.isEmpty {
            activeExecutionTarget = "desktop"
            activeDesktopHostId = trimmedHost
            activeDesktopCwd = trimmedCwd.isEmpty ? nil : trimmedCwd
            UserDefaults.standard.set("desktop", forKey: Self.activeExecutionTargetDefaultsKey)
            UserDefaults.standard.set(trimmedHost, forKey: Self.activeDesktopHostDefaultsKey)
            if let cwd = activeDesktopCwd {
                UserDefaults.standard.set(cwd, forKey: Self.activeDesktopCwdDefaultsKey)
            } else {
                UserDefaults.standard.removeObject(forKey: Self.activeDesktopCwdDefaultsKey)
            }
        } else {
            activeExecutionTarget = "cloud"
            activeDesktopHostId = nil
            activeDesktopCwd = nil
            UserDefaults.standard.set("cloud", forKey: Self.activeExecutionTargetDefaultsKey)
            UserDefaults.standard.removeObject(forKey: Self.activeDesktopHostDefaultsKey)
            UserDefaults.standard.removeObject(forKey: Self.activeDesktopCwdDefaultsKey)
        }
    }

    // MARK: - Auth Lifecycle & WorkOS RPCs

    func verifyOrRefreshAuth() async {
        #if DEBUG
        if UserDefaults.standard.bool(forKey: "OADemoPreview"), !debugDemoSignedOut, !account.auth.loggedIn {
            authVerified = false
            verifiedAccountId = "acct_demo_preview"
            verifiedEmail = "demo@openagents.com"
            verifiedLabel = "Demo"
            emitAuthEvent(state: "signed_in", accountId: verifiedAccountId, email: verifiedEmail, label: verifiedLabel)
            return
        }
        #endif

        if authCheckInFlight { return }
        authCheckInFlight = true
        defer { authCheckInFlight = false }

        guard account.auth.loggedIn else {
            markSignedOut(clearKeychain: false)
            return
        }

        // Verify stored Keychain tokens live against /api/auth/account (refreshing once on expiry/401).
        for attempt in 0..<2 {
            let check = await fetchLiveAccountProfile()
            switch check {
            case .verified(let acctId, let email, let label):
                markSignedIn(accountId: acctId, email: email, label: label)
                return
            case .unauthorized:
                if attempt == 0 {
                    do {
                        _ = try await account.auth.refreshed()
                        continue
                    } catch {
                        // Refresh failed or server revoked session -> wipe stale Keychain tokens.
                        await clearInvalidSessionAndSignOut()
                        return
                    }
                }
                await clearInvalidSessionAndSignOut()
                return
            case .unreachable:
                // Network error: stay strictly locked (zero unauthed inference), preserve Keychain tokens.
                authVerified = false
                emitAuthEvent(state: "signed_out", accountId: "", email: "", label: "")
                return
            }
        }
    }

    func startMagicAuth(email: String) async -> [String: Any] {
        let clean = email.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !clean.isEmpty else {
            return ["ok": false, "message": "Enter a valid email address."]
        }
        do {
            let pending = try await account.auth.workosMagicStart(clean)
            pendingMagicToken = pending
            pendingMagicEmail = clean
            return ["ok": true]
        } catch {
            return ["ok": false, "message": AppAccount.words(error)]
        }
    }

    func verifyMagicAuth(email: String, code: String) async -> [String: Any] {
        let cleanEmail = email.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let resolvedEmail = cleanEmail.isEmpty ? pendingMagicEmail : cleanEmail
        let digits = code.filter(\.isNumber)
        guard !resolvedEmail.isEmpty, digits.count >= 4 else {
            return ["ok": false, "message": "Enter the 6-digit verification code from your email."]
        }
        guard !pendingMagicToken.isEmpty else {
            return ["ok": false, "message": "Request a fresh verification code and try again."]
        }
        do {
            let result = try await account.auth.workosMagicVerify(code: digits, pending: pendingMagicToken)
            switch result {
            case .loggedIn(let tokens):
                pendingMagicToken = ""
                pendingMagicEmail = ""
                let profile = await resolveSignedInProfile(fallbackAccount: tokens.account, fallbackEmail: resolvedEmail)
                markSignedIn(accountId: profile.accountId, email: profile.email, label: profile.label)
                return [
                    "ok": true,
                    "accountId": profile.accountId,
                    "email": profile.email,
                    "label": profile.label,
                ]
            case .needOrg:
                return ["ok": false, "message": "This account requires organization selection on openagents.com."]
            case .verifyEmail:
                return ["ok": false, "message": "Check your email to finish verification."]
            }
        } catch {
            return ["ok": false, "message": AppAccount.words(error)]
        }
    }

    func startOAuth(provider: String, emailHint: String?, anchorWindow: UIWindow?) async -> [String: Any] {
        let cfg: AppAuth.WorkOSConfig
        do {
            cfg = try await account.auth.workosConfig()
        } catch {
            return ["ok": false, "message": AppAccount.words(error)]
        }
        guard cfg.enabled, !cfg.clientID.isEmpty else {
            let label = provider == "AppleOAuth" ? "Apple" : provider == "GoogleOAuth" ? "Google" : "OAuth"
            return ["ok": false, "message": "\(label) login is temporarily unavailable. Use email to log in."]
        }

        let pkce: AppAuth.WorkOSPKCE
        do {
            let trimmedHint = emailHint?.trimmingCharacters(in: .whitespacesAndNewlines)
            pkce = try AppAuth.workosPKCEStart(
                clientID: cfg.clientID,
                provider: provider,
                loginHint: (trimmedHint?.isEmpty == false) ? trimmedHint : nil,
                redirectURI: Self.oauthRedirectURI
            )
        } catch {
            return ["ok": false, "message": AppAccount.words(error)]
        }

        let callbackResult: Result<URL, Error> = await withCheckedContinuation { cont in
            let anchor = AppIOSWebAuthAnchor(window: anchorWindow)
            self.activeOAuthAnchor = anchor
            let session = ASWebAuthenticationSession(
                url: pkce.authorizeURL,
                callbackURLScheme: "openagents"
            ) { [weak self] callbackURL, error in
                Task { @MainActor [weak self] in
                    self?.activeOAuthSession = nil
                    self?.activeOAuthAnchor = nil
                }
                if let callbackURL {
                    cont.resume(returning: .success(callbackURL))
                } else {
                    cont.resume(returning: .failure(error ?? NSError(domain: "OpenAgents", code: -1)))
                }
            }
            session.presentationContextProvider = anchor
            session.prefersEphemeralWebBrowserSession = false
            self.activeOAuthSession = session
            if !session.start() {
                self.activeOAuthSession = nil
                self.activeOAuthAnchor = nil
                cont.resume(returning: .failure(NSError(domain: "OpenAgents", code: -2)))
            }
        }

        let callbackURL: URL
        switch callbackResult {
        case .success(let u):
            callbackURL = u
        case .failure(let err):
            let nsErr = err as NSError
            if nsErr.domain == ASWebAuthenticationSessionErrorDomain &&
                nsErr.code == ASWebAuthenticationSessionError.canceledLogin.rawValue {
                return ["ok": false, "cancelled": true]
            }
            return ["ok": false, "message": "Login was cancelled or did not finish."]
        }

        let code: String
        do {
            code = try AppAuth.workosCallbackCode(callbackURL: callbackURL, expectedState: pkce.state)
        } catch {
            return ["ok": false, "message": AppAccount.words(error)]
        }

        do {
            let result = try await account.auth.workosExchangePKCE(code: code, pkce: pkce)
            switch result {
            case .loggedIn(let tokens):
                let profile = await resolveSignedInProfile(
                    fallbackAccount: tokens.account,
                    fallbackEmail: emailHint ?? ""
                )
                markSignedIn(accountId: profile.accountId, email: profile.email, label: profile.label)
                return [
                    "ok": true,
                    "accountId": profile.accountId,
                    "email": profile.email,
                    "label": profile.label,
                ]
            case .needOrg:
                return ["ok": false, "message": "This account requires organization selection on openagents.com."]
            case .verifyEmail:
                return ["ok": false, "message": "Check your email to finish verification."]
            }
        } catch {
            return ["ok": false, "message": AppAccount.words(error)]
        }
    }

    func getSyncToken(forceRefresh: Bool) async -> [String: Any] {
        let nowMs = Int64(Date().timeIntervalSince1970 * 1000)
        if !forceRefresh, let cached = cachedSyncGrant, cached.expiresAtMs > nowMs + 60_000 {
            return [
                "ok": true,
                "token": cached.token,
                "expiresAtMs": cached.expiresAtMs,
                "accountId": cached.accountId,
                "convexUrl": cached.convexUrl,
            ]
        }

        guard authVerified, account.auth.loggedIn else {
            return ["ok": false, "message": "Not logged in."]
        }

        guard let url = URL(string: apiOrigin + "/api/auth/sync-token") else {
            return ["ok": false, "message": "Invalid sync token URL."]
        }

        for attempt in 0..<2 {
            var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalAndRemoteCacheData, timeoutInterval: 20)
            req.httpMethod = "POST"
            req.setValue("application/json", forHTTPHeaderField: "Accept")
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = Data("{}".utf8)
            do {
                let authed = try await account.auth.authorize(req)
                let (data, resp) = try await urlSession.data(for: authed)
                let status = (resp as? HTTPURLResponse)?.statusCode ?? 0
                if (200..<300).contains(status),
                   let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
                   let tok = obj["token"] as? String, !tok.isEmpty,
                   let exp = (obj["expiresAtMs"] as? NSNumber)?.int64Value,
                   let acct = obj["accountId"] as? String, !acct.isEmpty {
                    let convexUrl = (obj["convexUrl"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? Self.defaultConvexUrl
                    let grant = CachedSyncGrant(token: tok, expiresAtMs: exp, accountId: acct, convexUrl: convexUrl)
                    cachedSyncGrant = grant
                    return [
                        "ok": true,
                        "token": grant.token,
                        "expiresAtMs": grant.expiresAtMs,
                        "accountId": grant.accountId,
                        "convexUrl": grant.convexUrl,
                    ]
                }
                if attempt == 0 && (status == 401 || status == 403) {
                    _ = try? await account.auth.refreshed()
                    continue
                }
            } catch {
                if attempt == 0 {
                    continue
                }
            }
            break
        }

        return ["ok": false, "message": "Could not mint Convex sync token."]
    }

    func getCreditsStatus() async -> [String: Any] {
        guard authVerified, account.auth.loggedIn else {
            return ["ok": false, "error": "Not logged in."]
        }
        guard let url = URL(string: apiOrigin + "/api/credits/status") else {
            return ["ok": false, "error": "Invalid credits status URL."]
        }
        var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalAndRemoteCacheData, timeoutInterval: 15)
        req.httpMethod = "GET"
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        do {
            let authed = try await account.auth.authorize(req)
            let (data, resp) = try await urlSession.data(for: authed)
            let status = (resp as? HTTPURLResponse)?.statusCode ?? 0
            if (200..<300).contains(status),
               var obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
                obj["ok"] = true
                return obj
            }
            if let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
               let err = obj["error"] as? String {
                return ["ok": false, "error": err]
            }
            return ["ok": false, "error": "Could not load credits status (HTTP \(status))."]
        } catch {
            return ["ok": false, "error": error.localizedDescription]
        }
    }

    func connectGitHub() async -> [String: Any] {
        guard authVerified, account.auth.loggedIn else {
            return ["ok": false, "message": "Not logged in."]
        }
        guard let url = URL(string: apiOrigin + "/api/auth/github/connect") else {
            return ["ok": false, "message": "Invalid GitHub connect URL."]
        }
        var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalAndRemoteCacheData, timeoutInterval: 15)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        let payload: [String: Any] = [
            "returnTo": "/settings/accounts",
            "nativeRedirectUri": "openagents://github/callback",
        ]
        req.httpBody = try? JSONSerialization.data(withJSONObject: payload)
        do {
            let authed = try await account.auth.authorize(req)
            let (data, resp) = try await urlSession.data(for: authed)
            let status = (resp as? HTTPURLResponse)?.statusCode ?? 0
            if (200..<300).contains(status),
               let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
               let authURLStr = (obj["authorizeUrl"] as? String) ?? (obj["url"] as? String),
               let authURL = URL(string: authURLStr) {
                await UIApplication.shared.open(authURL)
                return ["ok": true, "authorizeUrl": authURLStr]
            }
            if let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
               let err = obj["error"] as? String {
                return ["ok": false, "message": err]
            }
            return ["ok": false, "message": "Could not start GitHub connection."]
        } catch {
            return ["ok": false, "message": error.localizedDescription]
        }
    }

    static let allowedCloudApiPrefixes: [String] = [
        "/api/teams",
        "/api/projects",
        "/api/environments",
        "/api/chat/environments/v1",
        "/api/desktop/hosts",
        "/api/desktop/token",
        "/api/desktop/pair",
        "/api/sessions",
        "/api/v1/conversations",
        "/api/sync/promote",
        "/api/mesh",
        "/api/xp/swarm",
        "/api/credits",
        "/api/v1/credits/ledger",
        "/api/v1/chat/completions",
    ]

    static func isAllowedCloudApiPath(_ rawPath: String) -> Bool {
        let cleanPath = rawPath.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleanPath.isEmpty,
              !cleanPath.contains(".."),
              !cleanPath.contains("//"),
              cleanPath.rangeOfCharacter(from: .whitespacesAndNewlines) == nil else {
            return false
        }
        return allowedCloudApiPrefixes.contains { prefix in
            cleanPath == prefix || cleanPath.hasPrefix(prefix + "/") || cleanPath.hasPrefix(prefix + "?")
        }
    }

    func cloudApiRequest(method rawMethod: String, path rawPath: String, body: Any?) async -> [String: Any] {
        guard authVerified, account.auth.loggedIn else {
            return ["ok": false, "status": 401, "error": "Not logged in."]
        }
        let method = rawMethod.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
        guard ["GET", "POST", "PATCH", "PUT", "DELETE"].contains(method) else {
            return ["ok": false, "status": 400, "error": "Unsupported HTTP method."]
        }
        let cleanPath = rawPath.trimmingCharacters(in: .whitespacesAndNewlines)
        if !Self.isAllowedCloudApiPath(cleanPath) {
            return ["ok": false, "status": 400, "error": "Disallowed API path."]
        }
        guard let url = URL(string: apiOrigin + cleanPath) else {
            return ["ok": false, "status": 400, "error": "Invalid API URL."]
        }
        let timeoutSeconds: TimeInterval = cleanPath == "/api/v1/chat/completions" ? 90 : 25
        var baseReq = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalAndRemoteCacheData, timeoutInterval: timeoutSeconds)
        baseReq.httpMethod = method
        baseReq.setValue("application/json", forHTTPHeaderField: "Accept")
        if method != "GET", method != "HEAD" {
            baseReq.setValue("ios-cloudapi-\(UUID().uuidString.lowercased())", forHTTPHeaderField: "Idempotency-Key")
        }
        if let body, method != "GET", method != "HEAD", JSONSerialization.isValidJSONObject(body) {
            baseReq.setValue("application/json", forHTTPHeaderField: "Content-Type")
            baseReq.httpBody = try? JSONSerialization.data(withJSONObject: body)
        }
        var lastError: Error?
        var refreshedOnce = false
        for attempt in 0..<3 {
            do {
                let authed = try await account.auth.authorize(baseReq)
                let (data, resp) = try await urlSession.data(for: authed)
                let status = (resp as? HTTPURLResponse)?.statusCode ?? 0
                if status == 401, !refreshedOnce {
                    refreshedOnce = true
                    if (try? await account.auth.refreshed()) != nil {
                        continue
                    }
                }
                let parsed = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
                if (200..<300).contains(status) {
                    return ["ok": true, "status": status, "data": parsed ?? [:]]
                }
                let errMsg = (parsed?["error"] as? String)
                    ?? (parsed?["message"] as? String)
                    ?? "Request failed (HTTP \(status))."
                var out: [String: Any] = ["ok": false, "status": status, "error": errMsg]
                if let parsed { out["data"] = parsed }
                return out
            } catch {
                lastError = error
                let nsErr = error as NSError
                let isPreConnectDnsOrSocket =
                    nsErr.domain == NSURLErrorDomain && (
                        nsErr.code == NSURLErrorCannotFindHost
                        || nsErr.code == NSURLErrorDNSLookupFailed
                        || nsErr.code == NSURLErrorCannotConnectToHost
                        || nsErr.code == NSURLErrorNetworkConnectionLost
                    )
                if attempt < 2 && (method == "GET" || isPreConnectDnsOrSocket) {
                    try? await Task.sleep(nanoseconds: UInt64(350 * (attempt + 1)) * 1_000_000)
                    continue
                }
                break
            }
        }
        let message = lastError.map { AppAccount.words($0) } ?? "Could not reach OpenAgents Cloud. Check your connection and try again."
        return ["ok": false, "status": 0, "error": message]
    }

    func logout() async -> [String: Any] {
        #if DEBUG
        debugDemoSignedOut = true
        #endif
        cancelOnTeardown()
        activeConversationID = nil
        cachedSyncGrant = nil
        pendingMagicToken = ""
        pendingMagicEmail = ""
        authVerified = false
        verifiedAccountId = ""
        verifiedEmail = ""
        verifiedLabel = ""
        await account.signOut()
        emitAuthEvent(state: "signed_out", accountId: "", email: "", label: "")
        return ["ok": true]
    }

    // MARK: - Bare Chat Turn Execution (Live openagents.com Cloud Session API)

    func setConversation(_ rawId: String) {
        let trimmed = rawId.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty {
            activeConversationID = nil
            onIdeEvent?(["kind": "session", "sessionId": ""])
            return
        }
        guard Self.isSafeSessionId(trimmed) else { return }
        activeConversationID = trimmed
        onIdeEvent?(["kind": "session", "sessionId": trimmed])
    }

    /// Strict zero-unauthed-inference gate: refuses prompts unless the account is live-verified.
    func submitPrompt(
        _ rawPrompt: String,
        attachments: [[String: Any]] = [],
        clientConversationId: String? = nil
    ) -> Bool {
        let trimmedPrompt = rawPrompt.trimmingCharacters(in: .whitespacesAndNewlines)
        let prompt: String
        if trimmedPrompt.isEmpty {
            guard !attachments.isEmpty else { return false }
            prompt = attachments.count == 1 ? "Analyze the attached image." : "Analyze the attached images."
        } else {
            prompt = trimmedPrompt
        }

        guard authVerified, account.auth.loggedIn else {
            authVerified = false
            emitAuthEvent(state: "signed_out", accountId: "", email: "", label: "")
            return false
        }

        let trimmedClientConv = (clientConversationId ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let targetConvId = activeConversationID
        activeTurnTask?.cancel()
        turnGeneration &+= 1
        let gen = turnGeneration
        activeTurnClientConversationID = trimmedClientConv.isEmpty ? targetConvId : trimmedClientConv
        activeTurnServerConversationID = targetConvId
        approvedTickets.removeAll()
        emittedPermitTickets.removeAll()

        let eventConvId = activeTurnClientConversationID ?? ""
        activeTurnTask = Task { @MainActor [weak self] in
            guard let self else { return }
            await self.runCloudTurn(
                prompt: prompt,
                attachments: attachments,
                initialServerConversationId: targetConvId,
                clientConversationId: eventConvId,
                generation: gen
            )
            if self.turnGeneration == gen {
                self.activeTurnTask = nil
                self.activeTurnClientConversationID = nil
                self.activeTurnServerConversationID = nil
            }
        }
        return true
    }

    func interruptTurn(conversationId: String? = nil) {
        let requested = (conversationId ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if !requested.isEmpty {
            let matchesClient = activeTurnClientConversationID == requested
            let matchesServer = activeTurnServerConversationID == requested
            let matchesActive = activeConversationID == requested
            if !matchesClient && !matchesServer && !matchesActive {
                return
            }
        }
        let targetServerConvId = activeTurnServerConversationID ?? activeConversationID
        let eventConvId = requested.isEmpty
            ? (activeTurnClientConversationID ?? targetServerConvId ?? "")
            : requested
        turnGeneration &+= 1
        activeTurnTask?.cancel()
        activeTurnTask = nil
        activeTurnClientConversationID = nil
        activeTurnServerConversationID = nil
        approvedTickets.removeAll()

        if let convId = targetServerConvId, !convId.isEmpty, authVerified, account.auth.loggedIn {
            Task { [weak self] in
                await self?.sendStopRequest(conversationId: convId)
            }
        }
        var payload: [String: Any] = [
            "kind": "ended",
            "ending": "interrupted",
            "text": "",
        ]
        if !eventConvId.isEmpty {
            payload["conversationId"] = eventConvId
        }
        onAppEvent?(payload)
    }

    func cancelOnTeardown() {
        turnGeneration &+= 1
        activeTurnTask?.cancel()
        activeTurnTask = nil
        activeTurnClientConversationID = nil
        activeTurnServerConversationID = nil
        approvedTickets.removeAll()
        activeOAuthSession?.cancel()
        activeOAuthSession = nil
        activeOAuthAnchor = nil
    }

    // MARK: - Cloud Turn Pipeline

    private func runCloudTurn(
        prompt: String,
        attachments: [[String: Any]] = [],
        initialServerConversationId: String?,
        clientConversationId: String,
        generation: UInt64
    ) async {
        guard !Task.isCancelled, turnGeneration == generation else { return }

        // 1. Ensure a cloud conversation ID exists.
        var convId: String
        if let existing = initialServerConversationId, Self.isSafeSessionId(existing) {
            convId = existing
        } else {
            switch await createCloudConversation() {
            case .success(let newId):
                convId = newId
                if turnGeneration == generation {
                    activeTurnServerConversationID = newId
                    if activeConversationID == nil {
                        activeConversationID = newId
                        onIdeEvent?(["kind": "session", "sessionId": newId])
                    }
                }
            case .unauthorized:
                await handleAuthExpiredDuringTurn(clientConversationId: clientConversationId, generation: generation)
                return
            case .failure(let message):
                emitTurnErrorIfCurrent(message, clientConversationId: clientConversationId, generation: generation)
                return
            }
        }
        if turnGeneration == generation {
            activeTurnServerConversationID = convId
        }
        let eventConvId = clientConversationId.isEmpty ? convId : clientConversationId

        guard !Task.isCancelled, turnGeneration == generation else { return }

        // 2. Start turn via POST /api/sessions/:id/turn (recreating conversation once on stale 404).
        let startResult = await startCloudTurn(conversationId: convId, prompt: prompt, attachments: attachments)
        let startSnapshot: AppSessionSnapshot
        switch startResult {
        case .success(let snap):
            startSnapshot = snap
        case .notFound:
            // Hydrated conversation ID no longer exists on server: mint a fresh conversation and retry once.
            if activeConversationID == convId {
                activeConversationID = nil
            }
            switch await createCloudConversation() {
            case .success(let freshId):
                convId = freshId
                if turnGeneration == generation {
                    activeTurnServerConversationID = freshId
                    if activeConversationID == nil {
                        activeConversationID = freshId
                        onIdeEvent?(["kind": "session", "sessionId": freshId])
                    }
                }
            case .unauthorized:
                await handleAuthExpiredDuringTurn(clientConversationId: eventConvId, generation: generation)
                return
            case .failure(let message):
                emitTurnErrorIfCurrent(message, clientConversationId: eventConvId, generation: generation)
                return
            }
            switch await startCloudTurn(conversationId: convId, prompt: prompt, attachments: attachments) {
            case .success(let snap):
                startSnapshot = snap
            case .unauthorized:
                await handleAuthExpiredDuringTurn(clientConversationId: eventConvId, generation: generation)
                return
            case .notFound:
                emitTurnErrorIfCurrent("OpenAgents Cloud session could not be created.", clientConversationId: eventConvId, generation: generation)
                return
            case .failure(let message):
                emitTurnErrorIfCurrent(message, clientConversationId: eventConvId, generation: generation)
                return
            }
        case .unauthorized:
            await handleAuthExpiredDuringTurn(clientConversationId: eventConvId, generation: generation)
            return
        case .failure(let message):
            emitTurnErrorIfCurrent(message, clientConversationId: eventConvId, generation: generation)
            return
        }

        guard !Task.isCancelled, turnGeneration == generation else { return }

        var differ = AppSessionSnapshotDiffer.fromTurnStartSnapshot(startSnapshot)

        // 3. Stream live snapshots from GET /api/sessions/:id/stream with seamless reconnects.
        let maxAttempts = 6
        var lastStreamError: String?

        for attempt in 0..<maxAttempts {
            guard !Task.isCancelled, turnGeneration == generation, !differ.isFinished else { return }

            let outcome = await consumeSnapshotStream(
                conversationId: convId,
                clientConversationId: eventConvId,
                generation: generation,
                differ: &differ
            )
            if differ.isFinished || Task.isCancelled || turnGeneration != generation {
                return
            }
            switch outcome {
            case .finished:
                return
            case .unauthorized:
                await handleAuthExpiredDuringTurn(clientConversationId: eventConvId, generation: generation)
                return
            case .dropped(let reason):
                lastStreamError = reason
            }

            // Immediately probe /snapshot on stream drop in case the turn already finished.
            if let snap = await fetchSessionSnapshot(conversationId: convId),
               !Task.isCancelled, turnGeneration == generation {
                applySnapshotAndEmit(snap, conversationId: convId, clientConversationId: eventConvId, differ: &differ)
                if differ.isFinished { return }
            }

            if attempt + 1 < maxAttempts {
                let backoffNs: UInt64 = attempt == 0
                    ? 50_000_000
                    : UInt64(min(2_000_000_000, 350_000_000 * attempt))
                try? await Task.sleep(nanoseconds: backoffNs)
            }
        }

        guard !Task.isCancelled, turnGeneration == generation, !differ.isFinished else { return }

        // Final snapshot check before reporting connection drop.
        if let finalSnap = await fetchSessionSnapshot(conversationId: convId) {
            applySnapshotAndEmit(finalSnap, conversationId: convId, clientConversationId: eventConvId, differ: &differ)
            if differ.isFinished { return }
        }

        emitTurnErrorIfCurrent(
            lastStreamError ?? "Connection to OpenAgents Cloud was interrupted.",
            clientConversationId: eventConvId,
            generation: generation
        )
    }

    private enum CreateConversationResult {
        case success(String)
        case unauthorized
        case failure(String)
    }

    func buildCreateConversationBody() -> [String: Any] {
        var bodyDict: [String: Any] = [
            "sourceDevice": "ios",
            "executionTarget": activeExecutionTarget,
        ]
        if activeExecutionTarget == "desktop", let hostId = activeDesktopHostId, !hostId.isEmpty {
            bodyDict["desktopHostId"] = hostId
        } else if !activeEnvironmentId.isEmpty {
            bodyDict["environmentId"] = activeEnvironmentId
        }
        return bodyDict
    }

    private func createCloudConversation() async -> CreateConversationResult {
        guard let url = URL(string: apiOrigin + "/api/v1/conversations") else {
            return .failure("Invalid OpenAgents Cloud URL.")
        }
        let bodyDict = buildCreateConversationBody()
        let bodyData = (try? JSONSerialization.data(withJSONObject: bodyDict)) ?? Data("{}".utf8)

        for attempt in 0..<2 {
            var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalAndRemoteCacheData, timeoutInterval: 25)
            req.httpMethod = "POST"
            req.setValue("application/json", forHTTPHeaderField: "Accept")
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = bodyData
            do {
                let authed = try await account.auth.authorize(req)
                let (data, resp) = try await urlSession.data(for: authed)
                let status = (resp as? HTTPURLResponse)?.statusCode ?? 0
                if (200..<300).contains(status),
                   let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
                    let convObj = obj["conversation"] as? [String: Any]
                    let id = (convObj?["id"] as? String) ?? (obj["id"] as? String) ?? ""
                    if Self.isSafeSessionId(id) {
                        return .success(id)
                    }
                    return .failure("OpenAgents Cloud returned an invalid conversation ID.")
                }
                if status == 401 {
                    if attempt == 0, (try? await account.auth.refreshed()) != nil {
                        continue
                    }
                    return .unauthorized
                }
                return .failure(Self.extractErrorMessage(data, status: status))
            } catch let fail as AppAuth.Failure {
                if case .said(let words) = fail, words.lowercased().contains("log in") {
                    return .unauthorized
                }
                return .failure(AppAccount.words(fail))
            } catch {
                return .failure("Could not reach OpenAgents Cloud. Check your connection and try again.")
            }
        }
        return .unauthorized
    }

    private enum StartTurnResult {
        case success(AppSessionSnapshot)
        case notFound
        case unauthorized
        case failure(String)
    }

    private func startCloudTurn(
        conversationId: String,
        prompt: String,
        attachments: [[String: Any]] = []
    ) async -> StartTurnResult {
        guard let url = URL(string: apiOrigin + "/api/sessions/\(conversationId)/turn") else {
            return .failure("Invalid OpenAgents Cloud turn URL.")
        }
        var payload: [String: Any] = [
            "task": prompt,
            "executionTarget": activeExecutionTarget,
            "model": selectedModel,
            "gated": interactiveApprovals,
            "permissionMode": permissionMode,
        ]
        if activeExecutionTarget == "desktop", let hostId = activeDesktopHostId, !hostId.isEmpty {
            payload["desktopHostId"] = hostId
            if let cwd = activeDesktopCwd, !cwd.isEmpty {
                payload["cwd"] = cwd
            }
        } else if !activeEnvironmentId.isEmpty {
            payload["environmentId"] = activeEnvironmentId
        }
        if !attachments.isEmpty {
            payload["attachments"] = attachments
        }
        guard let bodyData = try? JSONSerialization.data(withJSONObject: payload) else {
            return .failure("Could not encode prompt.")
        }
        let idemKey = "ios-turn-\(UUID().uuidString.lowercased())"

        for attempt in 0..<2 {
            var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalAndRemoteCacheData, timeoutInterval: 35)
            req.httpMethod = "POST"
            req.setValue("application/json", forHTTPHeaderField: "Accept")
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.setValue(idemKey, forHTTPHeaderField: "Idempotency-Key")
            req.httpBody = bodyData
            do {
                let authed = try await account.auth.authorize(req)
                let (data, resp) = try await urlSession.data(for: authed)
                let status = (resp as? HTTPURLResponse)?.statusCode ?? 0
                if (200..<300).contains(status), let snap = AppSessionSnapshot.parse(data: data) {
                    return .success(snap)
                }
                if status == 404 {
                    return .notFound
                }
                if status == 401 {
                    if attempt == 0, (try? await account.auth.refreshed()) != nil {
                        continue
                    }
                    return .unauthorized
                }
                return .failure(Self.extractErrorMessage(data, status: status))
            } catch let fail as AppAuth.Failure {
                if case .said(let words) = fail, words.lowercased().contains("log in") {
                    return .unauthorized
                }
                return .failure(AppAccount.words(fail))
            } catch {
                return .failure("Could not reach OpenAgents Cloud. Check your connection and try again.")
            }
        }
        return .unauthorized
    }

    private enum StreamOutcome {
        case finished
        case unauthorized
        case dropped(String?)
    }

    private func consumeSnapshotStream(
        conversationId: String,
        clientConversationId: String,
        generation: UInt64,
        differ: inout AppSessionSnapshotDiffer
    ) async -> StreamOutcome {
        // Deliberately omit Last-Event-ID / afterSeq so reconnects across serverless instances
        // always deliver the current full SessionSnapshot immediately (differ is idempotent).
        guard let url = URL(string: apiOrigin + "/api/sessions/\(conversationId)/stream") else {
            return .dropped("Invalid OpenAgents Cloud stream URL.")
        }

        for authAttempt in 0..<2 {
            var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalAndRemoteCacheData, timeoutInterval: 300)
            req.httpMethod = "GET"
            req.setValue("text/event-stream", forHTTPHeaderField: "Accept")
            req.setValue("no-cache", forHTTPHeaderField: "Cache-Control")
            do {
                let authed = try await account.auth.authorize(req)
                let (bytes, resp) = try await urlSession.bytes(for: authed)
                let status = (resp as? HTTPURLResponse)?.statusCode ?? 0
                if status == 401 {
                    if authAttempt == 0, (try? await account.auth.refreshed()) != nil {
                        continue
                    }
                    return .unauthorized
                }
                guard (200..<300).contains(status) else {
                    return .dropped("OpenAgents Cloud stream error (HTTP \(status)).")
                }

                var parser = AppSSEFrameParser()
                for try await byte in bytes {
                    if Task.isCancelled || turnGeneration != generation {
                        return .finished
                    }
                    if let frame = parser.append(byte: byte) {
                        await handleSSEFrameAsync(
                            frame,
                            conversationId: conversationId,
                            clientConversationId: clientConversationId,
                            differ: &differ
                        )
                        if differ.isFinished {
                            return .finished
                        }
                    }
                }
                if !Task.isCancelled, turnGeneration == generation, let trailing = parser.finish() {
                    await handleSSEFrameAsync(
                        trailing,
                        conversationId: conversationId,
                        clientConversationId: clientConversationId,
                        differ: &differ
                    )
                    if differ.isFinished {
                        return .finished
                    }
                }
                return .dropped(nil)
            } catch is CancellationError {
                return .finished
            } catch let fail as AppAuth.Failure {
                if case .said(let words) = fail, words.lowercased().contains("log in") {
                    return .unauthorized
                }
                return .dropped(AppAccount.words(fail))
            } catch {
                if Task.isCancelled || turnGeneration != generation {
                    return .finished
                }
                return .dropped(error.localizedDescription)
            }
        }
        return .unauthorized
    }

    private func handleSSEFrameAsync(
        _ frame: AppSSEFrame,
        conversationId: String,
        clientConversationId: String,
        differ: inout AppSessionSnapshotDiffer
    ) async {
        guard frame.event.isEmpty || frame.event == "snapshot" else { return }
        guard !frame.data.isEmpty else { return }
        let rawUtf8 = Data(frame.data.utf8)
        let snap: AppSessionSnapshot?
        if rawUtf8.count > 65_536 {
            snap = await Task.detached(priority: .userInitiated) {
                AppSessionSnapshot.parse(data: rawUtf8)
            }.value
        } else {
            snap = AppSessionSnapshot.parse(data: rawUtf8)
        }
        guard let snap else { return }
        applySnapshotAndEmit(
            snap,
            conversationId: conversationId,
            clientConversationId: clientConversationId,
            differ: &differ
        )
    }

    func applySnapshotForTesting(
        _ snap: AppSessionSnapshot,
        conversationId: String,
        clientConversationId: String
    ) {
        var differ = AppSessionSnapshotDiffer(
            targetTurn: max(1, snap.activeTurn),
            baselineAssistantCount: 0
        )
        applySnapshotAndEmit(
            snap,
            conversationId: conversationId,
            clientConversationId: clientConversationId,
            differ: &differ
        )
    }

    private func applySnapshotAndEmit(
        _ snap: AppSessionSnapshot,
        conversationId: String,
        clientConversationId: String,
        differ: inout AppSessionSnapshotDiffer
    ) {
        if !snap.cwd.isEmpty {
            onIdeEvent?(["kind": "cwd", "cwd": snap.cwd])
        }
        if let stats = snap.stats {
            onIdeEvent?([
                "kind": "usage",
                "usage": [
                    "sessionId": conversationId,
                    "model": snap.model.isEmpty ? selectedModel : snap.model,
                    "inputTokens": stats.inputTokens,
                    "outputTokens": stats.outputTokens,
                    "reasoningTokens": stats.reasoningTokens,
                    "cacheReadTokens": stats.cacheReadTokens,
                    "cacheWriteTokens": stats.cacheWriteTokens,
                    "costUsd": stats.costUsd,
                ],
            ])
        }
        if let permit = snap.pendingPermit {
            if !interactiveApprovals && !permit.question {
                if !approvedTickets.contains(permit.ticket) {
                    approvedTickets.insert(permit.ticket)
                    Task { [weak self] in
                        await self?.sendAutoApprove(conversationId: conversationId, ticket: permit.ticket)
                    }
                }
            } else if !emittedPermitTickets.contains(permit.ticket) {
                emittedPermitTickets.insert(permit.ticket)
                if permit.question {
                    onIdeEvent?([
                        "kind": "question_asked",
                        "request": [
                            "id": "ticket-\(permit.ticket)",
                            "ticket": permit.ticket,
                            "sessionId": conversationId,
                            "title": permit.title.isEmpty ? permit.command : permit.title,
                            "options": permit.options,
                        ],
                    ])
                } else {
                    onIdeEvent?([
                        "kind": "permission_asked",
                        "request": [
                            "id": "ticket-\(permit.ticket)",
                            "ticket": permit.ticket,
                            "sessionId": conversationId,
                            "action": permit.kind,
                            "resources": permit.command.isEmpty ? [] : [permit.command],
                            "message": permit.title.isEmpty ? permit.command : permit.title,
                            "options": permit.options,
                        ],
                    ])
                }
            }
        }
        let events = differ.apply(snap)
        for ev in events {
            var tagged = ev
            if !clientConversationId.isEmpty {
                tagged["conversationId"] = clientConversationId
            }
            onAppEvent?(tagged)
        }
    }

    private func fetchSessionSnapshot(conversationId: String) async -> AppSessionSnapshot? {
        guard let url = URL(string: apiOrigin + "/api/sessions/\(conversationId)/snapshot") else {
            return nil
        }
        var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalAndRemoteCacheData, timeoutInterval: 20)
        req.httpMethod = "GET"
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        guard let authed = try? await account.auth.authorize(req),
              let (data, resp) = try? await urlSession.data(for: authed),
              let status = (resp as? HTTPURLResponse)?.statusCode,
              (200..<300).contains(status) else {
            return nil
        }
        return AppSessionSnapshot.parse(data: data)
    }

    private func sendStopRequest(conversationId: String) async {
        guard let url = URL(string: apiOrigin + "/api/sessions/\(conversationId)/stop") else { return }
        var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalAndRemoteCacheData, timeoutInterval: 15)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = Data("{\"interrupt\":true}".utf8)
        guard let authed = try? await account.auth.authorize(req) else { return }
        _ = try? await urlSession.data(for: authed)
    }

    private func sendAutoApprove(conversationId: String, ticket: Int) async {
        guard let url = URL(string: apiOrigin + "/api/sessions/\(conversationId)/approve") else { return }
        let body: [String: Any] = [
            "answer": true,
            "ticket": ticket,
            "option": "allow_once",
        ]
        guard let bodyData = try? JSONSerialization.data(withJSONObject: body) else { return }
        var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalAndRemoteCacheData, timeoutInterval: 15)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = bodyData
        guard let authed = try? await account.auth.authorize(req) else { return }
        _ = try? await urlSession.data(for: authed)
    }

    private func sendRemoteModeUpdate(conversationId: String, mode: String) async {
        guard let url = URL(string: apiOrigin + "/api/sessions/\(conversationId)/steer") else { return }
        let body: [String: Any] = [
            "permissionMode": mode,
            "modeUpdateOnly": true,
        ]
        guard let bodyData = try? JSONSerialization.data(withJSONObject: body) else { return }
        var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalAndRemoteCacheData, timeoutInterval: 10)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = bodyData
        guard let authed = try? await account.auth.authorize(req) else { return }
        _ = try? await urlSession.data(for: authed)
    }

    // MARK: - Helpers

    private enum AccountCheckResult {
        case verified(accountId: String, email: String, label: String)
        case unauthorized
        case unreachable
    }

    private func fetchLiveAccountProfile() async -> AccountCheckResult {
        guard let url = URL(string: apiOrigin + "/api/auth/account") else {
            return .unreachable
        }
        var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalAndRemoteCacheData, timeoutInterval: 15)
        req.httpMethod = "GET"
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        do {
            let authed = try await account.auth.authorize(req)
            let (data, resp) = try await urlSession.data(for: authed)
            let status = (resp as? HTTPURLResponse)?.statusCode ?? 0
            if status == 401 || status == 403 {
                return .unauthorized
            }
            guard (200..<300).contains(status),
                  let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
                return .unreachable
            }
            guard (obj["logged_in"] as? Bool) == true,
                  let acct = obj["account"] as? String, !acct.isEmpty else {
                return .unauthorized
            }
            let email = (obj["email"] as? String)
                ?? (obj["emails"] as? [String])?.first
                ?? ""
            let rawLabel = (obj["label"] as? String) ?? ""
            let label = rawLabel.isEmpty ? email : rawLabel
            return .verified(accountId: acct, email: email, label: label)
        } catch let fail as AppAuth.Failure {
            switch fail {
            case .unreachable:
                return .unreachable
            case .said:
                return .unauthorized
            }
        } catch {
            return .unreachable
        }
    }

    private func resolveSignedInProfile(
        fallbackAccount: String,
        fallbackEmail: String
    ) async -> (accountId: String, email: String, label: String) {
        if case .verified(let acctId, let email, let label) = await fetchLiveAccountProfile() {
            return (acctId, email.isEmpty ? fallbackEmail : email, label.isEmpty ? fallbackEmail : label)
        }
        let acctId = fallbackAccount.isEmpty ? (account.auth.tokens?.account ?? "") : fallbackAccount
        return (acctId, fallbackEmail, fallbackEmail)
    }

    private func markSignedIn(accountId: String, email: String, label: String) {
        authVerified = true
        verifiedAccountId = accountId
        verifiedEmail = email
        verifiedLabel = label.isEmpty ? email : label
        cachedSyncGrant = nil
        account.isLoggedIn = true
        if !accountId.isEmpty { account.accountID = accountId }
        if !email.isEmpty { account.email = email }
        emitAuthEvent(state: "signed_in", accountId: verifiedAccountId, email: verifiedEmail, label: verifiedLabel)
    }

    private func markSignedOut(clearKeychain: Bool) {
        authVerified = false
        verifiedAccountId = ""
        verifiedEmail = ""
        verifiedLabel = ""
        activeConversationID = nil
        cachedSyncGrant = nil
        if clearKeychain {
            account.isLoggedIn = false
            account.accountID = ""
            account.email = ""
        }
        emitAuthEvent(state: "signed_out", accountId: "", email: "", label: "")
    }

    private func clearInvalidSessionAndSignOut() async {
        await account.auth.logout()
        markSignedOut(clearKeychain: true)
    }

    private func handleAuthExpiredDuringTurn(clientConversationId: String, generation: UInt64) async {
        guard turnGeneration == generation else { return }
        var payload: [String: Any] = [
            "kind": "ended",
            "ending": "auth_required",
            "text": "Your session expired. Please log in again.",
        ]
        if !clientConversationId.isEmpty {
            payload["conversationId"] = clientConversationId
        }
        onAppEvent?(payload)
        await clearInvalidSessionAndSignOut()
    }

    private func emitTurnErrorIfCurrent(_ message: String, clientConversationId: String, generation: UInt64) {
        guard !Task.isCancelled, turnGeneration == generation else { return }
        var payload: [String: Any] = [
            "kind": "ended",
            "ending": "error",
            "text": message,
        ]
        if !clientConversationId.isEmpty {
            payload["conversationId"] = clientConversationId
        }
        onAppEvent?(payload)
    }

    private func emitAuthEvent(state: String, accountId: String, email: String, label: String) {
        onAppEvent?([
            "kind": "auth",
            "state": state,
            "accountId": accountId,
            "email": email,
            "label": label,
        ])
    }

    static func isSafeSessionId(_ id: String) -> Bool {
        guard !id.isEmpty, id.count <= 64 else { return false }
        return id.unicodeScalars.allSatisfy { scalar in
            (scalar >= "a" && scalar <= "z")
                || (scalar >= "A" && scalar <= "Z")
                || (scalar >= "0" && scalar <= "9")
                || scalar == "." || scalar == "_" || scalar == "-"
        }
    }

    private static func extractErrorMessage(_ data: Data, status: Int) -> String {
        if let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
            if let err = obj["error"] as? String, !err.isEmpty { return err }
            if let msg = obj["message"] as? String, !msg.isEmpty { return msg }
        }
        if status == 0 {
            return "Could not reach OpenAgents Cloud. Check your connection and try again."
        }
        return "OpenAgents Cloud error (HTTP \(status))."
    }
}
