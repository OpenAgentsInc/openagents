internal import CryptoKit
internal import Darwin
public import Foundation
#if canImport(PsiPlatformCoax)
internal import PsiPlatformCoax
#endif
public import UserNotifications

public struct PushKeyPairRecord: Codable, Equatable, Sendable {
    public let publicKeySpkiBase64Url: String
    public let privateKeyPkcs8Base64Url: String

    public init(publicKeySpkiBase64Url: String, privateKeyPkcs8Base64Url: String) {
        self.publicKeySpkiBase64Url = publicKeySpkiBase64Url
        self.privateKeyPkcs8Base64Url = privateKeyPkcs8Base64Url
    }
}

public struct PushPayloadV2: Codable, Equatable, Sendable {
    public let v: Int
    public let kind: String
    public let hostId: String
    public let hostName: String
    public let sessionId: String
    public let approvalId: String?
    public let approvalKind: String?
    public let collapseId: String?
    public let title: String?
    public let summary: String?
    public let toolName: String?
    public let commandPreview: String?
    public let diffPreview: String?
    public let truncated: Bool
    public let createdAtMs: Double

    public init(
        v: Int,
        kind: String,
        hostId: String,
        hostName: String,
        sessionId: String,
        approvalId: String?,
        approvalKind: String?,
        collapseId: String?,
        title: String?,
        summary: String?,
        toolName: String?,
        commandPreview: String?,
        diffPreview: String?,
        truncated: Bool,
        createdAtMs: Double
    ) {
        self.v = v
        self.kind = kind
        self.hostId = hostId
        self.hostName = hostName
        self.sessionId = sessionId
        self.approvalId = approvalId
        self.approvalKind = approvalKind
        self.collapseId = collapseId
        self.title = title
        self.summary = summary
        self.toolName = toolName
        self.commandPreview = commandPreview
        self.diffPreview = diffPreview
        self.truncated = truncated
        self.createdAtMs = createdAtMs
    }
}

public enum PushE2eeError: LocalizedError {
    case invalidBase64Url
    case invalidPublicKey
    case invalidPrivateKey
    case invalidEnvelope
    case decryptionFailed

    public var errorDescription: String? {
        switch self {
        case .invalidBase64Url:
            return "Invalid base64url push key or ciphertext"
        case .invalidPublicKey:
            return "Invalid P-256 SPKI public key"
        case .invalidPrivateKey:
            return "Invalid P-256 PKCS#8 private key"
        case .invalidEnvelope:
            return "Malformed encrypted V2 push envelope"
        case .decryptionFailed:
            return "Failed to authenticate or decrypt push envelope"
        }
    }
}

/// Pure `CryptoKit` E2EE push implementation (`ECDH P-256` + `HKDF-SHA256` + `AES-256-GCM`)
/// byte-for-byte compatible with `packages/shared/src/notify-relay.ts`.
public enum PushE2eeCrypto {
    private static let spkiPrefix = Data([
        0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2A, 0x86,
        0x48, 0xCE, 0x3D, 0x02, 0x01, 0x06, 0x08, 0x2A,
        0x86, 0x48, 0xCE, 0x3D, 0x03, 0x01, 0x07, 0x03,
        0x42, 0x00
    ])

    private static let pkcs8WithPubPrefix = Data([
        0x30, 0x81, 0x87, 0x02, 0x01, 0x00, 0x30, 0x13,
        0x06, 0x07, 0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x02,
        0x01, 0x06, 0x08, 0x2A, 0x86, 0x48, 0xCE, 0x3D,
        0x03, 0x01, 0x07, 0x04, 0x6D, 0x30, 0x6B, 0x02,
        0x01, 0x01, 0x04, 0x20
    ])

    private static let pkcs8PubBridge = Data([0xA1, 0x44, 0x03, 0x42, 0x00])

    private static let p256AlgIdDer = Data([
        0x30, 0x13, 0x06, 0x07, 0x2A, 0x86, 0x48, 0xCE,
        0x3D, 0x02, 0x01, 0x06, 0x08, 0x2A, 0x86, 0x48,
        0xCE, 0x3D, 0x03, 0x01, 0x07
    ])

    private static let scalarMarker = Data([0x02, 0x01, 0x01, 0x04, 0x20])
    private static let hkdfInfo = Data("Psionic mobile notifications v2".utf8)

    public static func base64UrlEncode(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    public static func base64UrlDecode(_ raw: String) throws -> Data {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { return Data() }
        let rem = trimmed.count % 4
        if rem == 1 { throw PushE2eeError.invalidBase64Url }
        let padded = rem == 0 ? trimmed : trimmed + String(repeating: "=", count: 4 - rem)
        let b64 = padded
            .replacingOccurrences(of: "-", with: "+")
            .replacingOccurrences(of: "_", with: "/")
        guard let decoded = Data(base64Encoded: b64) else {
            throw PushE2eeError.invalidBase64Url
        }
        return decoded
    }

    public static func generateKeyPair() -> PushKeyPairRecord {
        let priv = P256.KeyAgreement.PrivateKey()
        let sk32 = priv.rawRepresentation
        let pk65 = priv.publicKey.x963Representation
        var spki = Data()
        spki.append(spkiPrefix)
        spki.append(pk65)

        var pkcs8 = Data()
        pkcs8.append(pkcs8WithPubPrefix)
        pkcs8.append(sk32)
        pkcs8.append(pkcs8PubBridge)
        pkcs8.append(pk65)

        return PushKeyPairRecord(
            publicKeySpkiBase64Url: base64UrlEncode(spki),
            privateKeyPkcs8Base64Url: base64UrlEncode(pkcs8)
        )
    }

    public static func extractPrivateKeyScalar(_ pkcs8Der: Data) throws -> Data {
        guard let algRange = pkcs8Der.range(of: p256AlgIdDer), algRange.lowerBound <= 16 else {
            throw PushE2eeError.invalidPrivateKey
        }
        let searchRange = algRange.upperBound..<min(pkcs8Der.count, algRange.upperBound + 24)
        guard let markerRange = pkcs8Der.range(of: scalarMarker, in: searchRange),
              markerRange.upperBound + 32 <= pkcs8Der.count
        else {
            throw PushE2eeError.invalidPrivateKey
        }
        return pkcs8Der.subdata(in: markerRange.upperBound..<(markerRange.upperBound + 32))
    }

    public static func decryptPayloadV2(
        privateKeyPkcs8Base64Url: String,
        epkBase64Url: String,
        ivBase64Url: String,
        boxBase64Url: String
    ) throws -> PushPayloadV2 {
        let privDer = try base64UrlDecode(privateKeyPkcs8Base64Url)
        let sk32 = try extractPrivateKeyScalar(privDer)
        let privateKey = try P256.KeyAgreement.PrivateKey(rawRepresentation: sk32)

        let epkDer = try base64UrlDecode(epkBase64Url)
        guard epkDer.count == spkiPrefix.count + 65, epkDer.starts(with: spkiPrefix) else {
            throw PushE2eeError.invalidPublicKey
        }
        let pk65 = epkDer.subdata(in: spkiPrefix.count..<epkDer.count)
        let senderKey = try P256.KeyAgreement.PublicKey(x963Representation: pk65)

        let iv = try base64UrlDecode(ivBase64Url)
        let box = try base64UrlDecode(boxBase64Url)
        guard iv.count == 12, box.count >= 17 else {
            throw PushE2eeError.invalidEnvelope
        }

        let shared = try privateKey.sharedSecretFromKeyAgreement(with: senderKey)
        let aesKey = shared.hkdfDerivedSymmetricKey(
            using: SHA256.self,
            salt: epkDer,
            sharedInfo: hkdfInfo,
            outputByteCount: 32
        )

        var combined = Data(capacity: iv.count + box.count)
        combined.append(iv)
        combined.append(box)
        guard let sealedBox = try? AES.GCM.SealedBox(combined: combined),
              let plainData = try? AES.GCM.open(sealedBox, using: aesKey, authenticating: epkDer)
        else {
            throw PushE2eeError.decryptionFailed
        }
        let decoded = try JSONDecoder().decode(PushPayloadV2.self, from: plainData)
        guard decoded.v == 2 else {
            throw PushE2eeError.invalidEnvelope
        }
        return decoded
    }

    public static func decryptEnvelope(
        _ userInfo: [AnyHashable: Any],
        keyPair: PushKeyPairRecord
    ) -> PushPayloadV2? {
        guard let fields = extractEnvelopeFields(from: userInfo) else {
            return nil
        }
        return try? decryptPayloadV2(
            privateKeyPkcs8Base64Url: keyPair.privateKeyPkcs8Base64Url,
            epkBase64Url: fields.epk,
            ivBase64Url: fields.iv,
            boxBase64Url: fields.box
        )
    }

    public static func extractEnvelopeFields(from userInfo: [AnyHashable: Any]) -> (epk: String, iv: String, box: String, silent: Bool)? {
        let dict: [AnyHashable: Any]
        if let nested = userInfo["psionic"] as? [AnyHashable: Any] {
            dict = nested
        } else {
            dict = userInfo
        }
        let epk = (dict["epk"] as? String) ?? (dict["ephemeralPublicKey"] as? String)
        let iv = (dict["iv"] as? String) ?? (dict["nonce"] as? String)
        let box = (dict["box"] as? String) ?? (dict["ciphertext"] as? String)
        guard let epk, !epk.isEmpty, let iv, !iv.isEmpty, let box, !box.isEmpty else {
            return nil
        }
        let silentFlag = (dict["silent"] as? Bool) == true
            || (dict["silent"] as? String) == "true"
            || (dict["kind"] as? String) == "clear"
        return (epk, iv, box, silentFlag)
    }
}

public enum PsionicPushCategory {
    public static let approvalInline = "PSIONIC_APPROVAL_INLINE"
    public static let questionInline = "PSIONIC_QUESTION_INLINE"
    public static let openOnly = "PSIONIC_OPEN_ONLY"
}

public enum PsionicPushAction {
    public static let allowOnce = "ALLOW_ONCE"
    public static let deny = "DENY"
    public static let inlineReply = "INLINE_REPLY"
    public static let openInApp = "OPEN_IN_APP"
}

public enum PsionicNotificationMutator {
    public static func sanitizeLabel(_ raw: String) -> String {
        let stripped = raw.unicodeScalars.filter { s in
            let v = s.value
            if v < 32 || (v >= 0x7F && v <= 0x9F) { return false }
            if v == 0x061C || v == 0x200E || v == 0x200F { return false }
            if (v >= 0x202A && v <= 0x202E) || (v >= 0x2066 && v <= 0x2069) { return false }
            return true
        }
        var out = String(String.UnicodeScalarView(stripped))
            .trimmingCharacters(in: .whitespacesAndNewlines)
        if out.count > 64 {
            out = String(out.prefix(64))
        }
        if out.isEmpty {
            return "Psionic Host"
        }
        let clean = out.withCString { psi_pmc_label_is_clean($0) }
        return clean ? out : "Psionic Host"
    }

    public static func decryptAndMutateNotification(
        content: UNMutableNotificationContent,
        vault: KeychainHostVault
    ) -> UNMutableNotificationContent {
        guard let fields = PushE2eeCrypto.extractEnvelopeFields(from: content.userInfo) else {
            content.categoryIdentifier = PsionicPushCategory.openOnly
            return content
        }
        let keyPair = vault.getOrCreatePushKeyPair()
        guard let payload = try? PushE2eeCrypto.decryptPayloadV2(
            privateKeyPkcs8Base64Url: keyPair.privateKeyPkcs8Base64Url,
            epkBase64Url: fields.epk,
            ivBase64Url: fields.iv,
            boxBase64Url: fields.box
        ) else {
            content.title = "Psionic Code"
            content.body = "Open in Psionic Code"
            content.categoryIdentifier = PsionicPushCategory.openOnly
            return content
        }

        let cleanHost = sanitizeLabel(payload.hostName)
        let sessionTitle = (payload.title ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        content.title = sessionTitle.isEmpty ? cleanHost : "\(cleanHost) · \(sessionTitle)"
        content.threadIdentifier = "\(payload.hostId):\(payload.sessionId)"

        let approvalId = (payload.approvalId ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let isApprovalOrQuestion = payload.kind == "approval" || payload.kind == "question"
        let canInlineApprove = isApprovalOrQuestion
            && psi_pmc_can_inline_approve(payload.truncated, !approvalId.isEmpty)

        if payload.kind == "question" || payload.approvalKind == "question" {
            content.subtitle = "Question"
        } else if payload.kind == "approval" {
            if let tool = payload.toolName, !tool.isEmpty {
                content.subtitle = "Approval · \(tool)"
            } else {
                content.subtitle = "Approval required"
            }
        } else if payload.kind == "error" {
            content.subtitle = "Turn failed"
        } else if payload.kind == "ready" {
            content.subtitle = "Turn complete"
        }

        let rawBody = (payload.summary ?? payload.commandPreview ?? "").trimmingCharacters(
            in: .whitespacesAndNewlines
        )
        if payload.truncated && isApprovalOrQuestion {
            let preview = rawBody.isEmpty ? "Command preview truncated." : rawBody
            content.body = "\(preview) — Open in Psionic Code"
        } else {
            content.body = rawBody.isEmpty ? "Open in Psionic Code" : rawBody
        }

        if canInlineApprove {
            content.categoryIdentifier = (payload.kind == "question" || payload.approvalKind == "question")
                ? PsionicPushCategory.questionInline
                : PsionicPushCategory.approvalInline
        } else {
            content.categoryIdentifier = PsionicPushCategory.openOnly
        }

        var updatedInfo = content.userInfo
        updatedInfo["psionicActionContext"] = [
            "hostId": payload.hostId,
            "sessionId": payload.sessionId,
            "approvalId": approvalId,
            "collapseId": payload.collapseId ?? "",
            "kind": payload.kind,
            "truncated": payload.truncated,
            "canInlineApprove": canInlineApprove
        ]
        content.userInfo = updatedInfo
        return content
    }

    public static func currentPhysFootprintBytes() -> UInt64 {
        var info = task_vm_info_data_t()
        var count = mach_msg_type_number_t(
            MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<natural_t>.size
        )
        let kr: kern_return_t = withUnsafeMutablePointer(to: &info) { infoPtr in
            infoPtr.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { intPtr in
                task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), intPtr, &count)
            }
        }
        if kr == KERN_SUCCESS {
            return UInt64(info.phys_footprint)
        }
        return 0
    }
}
