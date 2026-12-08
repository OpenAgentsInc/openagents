import Foundation

/// Zero-plaintext APNs opaque wake payload (`RFC-001` §2.3, `confect/shared/notifications.ts`).
///
/// For `e2ee_pq` conversations, APNs delivers ONLY:
/// ```json
/// {
///   "aps": { "content-available": 1, "mutable-content": 1, "thread-id": "<conversationId>" },
///   "openagents": {
///     "mode": "opaque_wake",
///     "conversationId": "<conversationId>",
///     "eventSeq": 42,
///     "triggerKind": "approval_pending"
///   }
/// }
/// ```
/// Never includes `title`, `body`, `threadTitle`, `text`, or `toolName`.
/// Ready for `UNNotificationServiceExtension` to wake, fetch the encrypted event using the
/// Keychain-backed key, and render a local preview on-device.
public struct OpaqueWakeNotification: Equatable, Sendable {
    public static let expectedMode = "opaque_wake"

    public enum TriggerKind: Equatable, Sendable {
        case turnStarted
        case turnCompleted
        case turnFailed
        case turnCancelled
        case approvalPending
        case waitingOnUser
        case readyForReview
        case resolved
        case other(String)

        public init(rawValue: String) {
            switch rawValue {
            case "turn_started": self = .turnStarted
            case "turn_completed": self = .turnCompleted
            case "turn_failed": self = .turnFailed
            case "turn_cancelled": self = .turnCancelled
            case "approval_pending": self = .approvalPending
            case "waiting_on_user": self = .waitingOnUser
            case "ready_for_review": self = .readyForReview
            case "resolved": self = .resolved
            default: self = .other(rawValue)
            }
        }

        public var rawValue: String {
            switch self {
            case .turnStarted: return "turn_started"
            case .turnCompleted: return "turn_completed"
            case .turnFailed: return "turn_failed"
            case .turnCancelled: return "turn_cancelled"
            case .approvalPending: return "approval_pending"
            case .waitingOnUser: return "waiting_on_user"
            case .readyForReview: return "ready_for_review"
            case .resolved: return "resolved"
            case .other(let value): return value
            }
        }
    }

    public let mode: String
    public let conversationId: String
    public let eventSeq: Int64
    public let triggerKind: TriggerKind

    public init(conversationId: String, eventSeq: Int64, triggerKind: TriggerKind) {
        self.mode = Self.expectedMode
        self.conversationId = conversationId
        self.eventSeq = eventSeq
        self.triggerKind = triggerKind
    }

    /// Parses an APNs `userInfo` dictionary (either nested under `"openagents"` or top-level).
    /// Strictly extracts only `{ mode, conversationId, eventSeq, triggerKind }` and ignores any
    /// unexpected plaintext fields (`title`, `body`, `alert`, `threadTitle`, `text`, `toolName`).
    public static func parse(userInfo: [AnyHashable: Any]) -> OpaqueWakeNotification? {
        let source: [AnyHashable: Any]
        if let nested = userInfo["openagents"] as? [AnyHashable: Any] {
            source = nested
        } else {
            source = userInfo
        }

        guard let rawMode = source["mode"] as? String, rawMode == expectedMode else {
            return nil
        }
        guard let rawConversationId = source["conversationId"] as? String else {
            return nil
        }
        let conversationId = rawConversationId.trimmingCharacters(in: .whitespacesAndNewlines)
        guard isSafeConversationId(conversationId) else {
            return nil
        }
        guard let eventSeq = parseNonNegativeInt64(source["eventSeq"]) else {
            return nil
        }
        guard let rawTrigger = source["triggerKind"] as? String else {
            return nil
        }
        let trigger = rawTrigger.trimmingCharacters(in: .whitespacesAndNewlines)
        guard isSafeTriggerKind(trigger) else {
            return nil
        }

        return OpaqueWakeNotification(
            conversationId: conversationId,
            eventSeq: eventSeq,
            triggerKind: TriggerKind(rawValue: trigger)
        )
    }

    /// Returns true if `userInfo` carries an opaque wake payload.
    public static func isOpaqueWake(userInfo: [AnyHashable: Any]) -> Bool {
        parse(userInfo: userInfo) != nil
    }

    /// Generic zero-plaintext local notification preview used when offline or before local
    /// decryption completes in `UNNotificationServiceExtension`.
    public func defaultSafePreview() -> OpaqueWakeLocalPreview {
        let body: String
        switch triggerKind {
        case .approvalPending:
            body = "Encrypted approval request. Open OpenAgents to review."
        case .waitingOnUser:
            body = "Encrypted agent update waiting for your input."
        case .readyForReview:
            body = "Encrypted work is ready for review."
        case .turnCompleted:
            body = "Encrypted reply ready."
        case .turnFailed:
            body = "Encrypted run needs attention."
        case .turnCancelled:
            body = "Encrypted run stopped."
        case .turnStarted:
            body = "Encrypted run started."
        case .resolved:
            body = "Encrypted thread resolved."
        case .other:
            body = "New encrypted update."
        }
        return OpaqueWakeLocalPreview(
            title: "OpenAgents",
            body: body,
            conversationId: conversationId,
            eventSeq: eventSeq,
            threadIdentifier: conversationId
        )
    }

    /// Safe deep link targeting the conversation without embedding any plaintext.
    public var deepLinkURL: URL? {
        URL(string: "openagents://chat/\(conversationId)")
    }

    public static func isSafeConversationId(_ id: String) -> Bool {
        guard !id.isEmpty, id.count <= 128, !id.contains("..") else { return false }
        for scalar in id.unicodeScalars {
            let v = scalar.value
            let ok =
                (v >= 0x30 && v <= 0x39) || // 0-9
                (v >= 0x41 && v <= 0x5A) || // A-Z
                (v >= 0x61 && v <= 0x7A) || // a-z
                v == 0x2D || v == 0x5F || v == 0x2E || v == 0x3A // - _ . :
            if !ok { return false }
        }
        return true
    }

    private static func isSafeTriggerKind(_ value: String) -> Bool {
        guard !value.isEmpty, value.count <= 48 else { return false }
        for scalar in value.unicodeScalars {
            let v = scalar.value
            let ok =
                (v >= 0x30 && v <= 0x39) || // 0-9
                (v >= 0x61 && v <= 0x7A) || // a-z
                v == 0x5F // _
            if !ok { return false }
        }
        return true
    }

    private static func parseNonNegativeInt64(_ raw: Any?) -> Int64? {
        if let n = raw as? Int64 { return n >= 0 ? n : nil }
        if let n = raw as? Int { return n >= 0 ? Int64(n) : nil }
        if let n = raw as? NSNumber {
            // Reject booleans bridged as NSNumber.
            if CFGetTypeID(n) == CFBooleanGetTypeID() { return nil }
            let val = n.int64Value
            return val >= 0 ? val : nil
        }
        if let s = raw as? String, let parsed = Int64(s.trimmingCharacters(in: .whitespacesAndNewlines)) {
            return parsed >= 0 ? parsed : nil
        }
        return nil
    }
}

/// Locally rendered notification preview produced on-device after decrypting an opaque wake event.
public struct OpaqueWakeLocalPreview: Equatable, Sendable {
    public let title: String
    public let body: String
    public let conversationId: String
    public let eventSeq: Int64
    public let threadIdentifier: String

    public init(
        title: String,
        body: String,
        conversationId: String,
        eventSeq: Int64,
        threadIdentifier: String
    ) {
        self.title = title
        self.body = body
        self.conversationId = conversationId
        self.eventSeq = eventSeq
        self.threadIdentifier = threadIdentifier
    }
}

/// Hook implemented by the app / `UNNotificationServiceExtension` to fetch the encrypted event
/// `(conversationId, eventSeq)` and decrypt it on-device using the Keychain-backed key.
public protocol OpaqueWakeEventDecryptor: Sendable {
    func decryptPreview(for notification: OpaqueWakeNotification) async throws -> OpaqueWakeLocalPreview?
}

/// Coordinates `UNNotificationServiceExtension` opaque wake handling with fail-closed fallback to
/// generic zero-plaintext copy if decryption is unavailable or times out.
public struct OpaqueWakeServiceExtensionCoordinator: Sendable {
    private let decryptor: (any OpaqueWakeEventDecryptor)?

    public init(decryptor: (any OpaqueWakeEventDecryptor)? = nil) {
        self.decryptor = decryptor
    }

    public func resolvePreview(for userInfo: [AnyHashable: Any]) async -> OpaqueWakeLocalPreview? {
        guard let wake = OpaqueWakeNotification.parse(userInfo: userInfo) else {
            return nil
        }
        if let decryptor, let decrypted = try? await decryptor.decryptPreview(for: wake) {
            return decrypted
        }
        return wake.defaultSafePreview()
    }
}
