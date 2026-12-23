import Foundation
import ImageIO
import UniformTypeIdentifiers

struct PickedAttachmentRecord: Codable, Equatable {
    let id: String
    let fileName: String
    let mediaType: String
    let base64Data: String
    let byteLength: Int
    let width: Int?
    let height: Int?
    let exifStripped: Bool

    func toBridgeDict() -> [String: Any] {
        var dict: [String: Any] = [
            "id": id,
            "fileName": fileName,
            "mediaType": mediaType,
            "base64Data": base64Data,
            "byteLength": byteLength,
            "exifStripped": exifStripped
        ]
        if let width { dict["width"] = width }
        if let height { dict["height"] = height }
        return dict
    }
}

struct PendingShareRecord: Codable, Equatable {
    let shareId: String
    let hostId: String
    let sessionId: String
    let clientMessageId: String
    let isNewSession: Bool
    let sessionTitle: String?
    let prompt: String
    let attachments: [PickedAttachmentRecord]
    let createdAtMs: Int64

    func toBridgeDict() -> [String: Any] {
        var dict: [String: Any] = [
            "shareId": shareId,
            "hostId": hostId,
            "sessionId": sessionId,
            "clientMessageId": clientMessageId,
            "isNewSession": isNewSession,
            "prompt": prompt,
            "attachments": attachments.map { $0.toBridgeDict() },
            "createdAtMs": createdAtMs
        ]
        if let sessionTitle { dict["sessionTitle"] = sessionTitle }
        return dict
    }
}

enum AttachmentMediaNormalizer {
    static let maxDecodedBytes = 25 * 1024 * 1024
    static let maxLongEdgePx = 1568
    static let jpegCompressionQuality: CGFloat = 0.82

    /// Downscales camera/photo images to `<= 1568 px` long edge at JPEG `0.82` quality
    /// and strips 100% of EXIF GPS/location/device metadata via `ImageIO` (`CGImageDestination`).
    static func normalizeImageData(
        _ rawData: Data,
        fileName: String,
        maxLongEdge: Int = maxLongEdgePx,
        jpegQuality: CGFloat = jpegCompressionQuality
    ) -> PickedAttachmentRecord? {
        guard !rawData.isEmpty, rawData.count <= maxDecodedBytes * 2 else { return nil }
        guard let source = CGImageSourceCreateWithData(rawData as CFData, nil) else {
            return nil
        }

        let thumbOpts: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: maxLongEdge
        ]
        guard let cgImage = CGImageSourceCreateThumbnailAtIndex(source, 0, thumbOpts as CFDictionary) else {
            return nil
        }

        let destData = NSMutableData()
        guard let dest = CGImageDestinationCreateWithData(
            destData as CFMutableData,
            UTType.jpeg.identifier as CFString,
            1,
            nil
        ) else {
            return nil
        }

        // Explicitly omit {GPS}, {Exif}, and {TIFF} dictionaries so zero GPS coordinates survive!
        let destProps: [CFString: Any] = [
            kCGImageDestinationLossyCompressionQuality: jpegQuality
        ]
        CGImageDestinationAddImage(dest, cgImage, destProps as CFDictionary)
        guard CGImageDestinationFinalize(dest) else { return nil }

        let outData = destData as Data
        guard !outData.isEmpty, outData.count <= maxDecodedBytes else { return nil }

        let baseStem = URL(fileURLWithPath: fileName).deletingPathExtension().lastPathComponent
        let cleanStem = baseStem.replacingOccurrences(
            of: "[^A-Za-z0-9._ -]",
            with: "_",
            options: .regularExpression
        ).trimmingCharacters(in: .whitespacesAndNewlines)
        let finalName = (cleanStem.isEmpty ? "photo" : String(cleanStem.prefix(96))) + ".jpg"

        return PickedAttachmentRecord(
            id: "att_\(UUID().uuidString.lowercased().prefix(12))",
            fileName: finalName,
            mediaType: "image/jpeg",
            base64Data: outData.base64EncodedString(),
            byteLength: outData.count,
            width: cgImage.width,
            height: cgImage.height,
            exifStripped: true
        )
    }

    static func normalizeFileData(
        _ rawData: Data,
        fileName: String,
        explicitMimeType: String? = nil
    ) -> PickedAttachmentRecord? {
        guard !rawData.isEmpty, rawData.count <= maxDecodedBytes else { return nil }
        let ext = URL(fileURLWithPath: fileName).pathExtension.lowercased()
        let inferredMime = explicitMimeType?.lowercased() ?? mimeForExtension(ext)
        if inferredMime.hasPrefix("image/") {
            return normalizeImageData(rawData, fileName: fileName)
        }
        let allowedNonImageMimes: Set<String> = [
            "application/pdf",
            "text/plain",
            "text/markdown",
            "text/csv",
            "application/json"
        ]
        let cleanMime = allowedNonImageMimes.contains(inferredMime) ? inferredMime : "text/plain"
        let cleanBase = URL(fileURLWithPath: fileName).lastPathComponent.replacingOccurrences(
            of: "[^A-Za-z0-9._ -]",
            with: "_",
            options: .regularExpression
        )
        let finalName = cleanBase.isEmpty ? "attachment.txt" : String(cleanBase.prefix(110))
        return PickedAttachmentRecord(
            id: "att_\(UUID().uuidString.lowercased().prefix(12))",
            fileName: finalName,
            mediaType: cleanMime,
            base64Data: rawData.base64EncodedString(),
            byteLength: rawData.count,
            width: nil,
            height: nil,
            exifStripped: false
        )
    }

    static func hasExifGpsMetadata(_ imageData: Data) -> Bool {
        guard let src = CGImageSourceCreateWithData(imageData as CFData, nil),
              let props = CGImageSourceCopyPropertiesAtIndex(src, 0, nil) as? [CFString: Any]
        else {
            return false
        }
        if let gps = props[kCGImagePropertyGPSDictionary] as? [AnyHashable: Any], !gps.isEmpty {
            return true
        }
        return false
    }

    private static func mimeForExtension(_ ext: String) -> String {
        switch ext {
        case "png": return "image/png"
        case "jpg", "jpeg", "heic", "heif": return "image/jpeg"
        case "webp": return "image/webp"
        case "gif": return "image/gif"
        case "pdf": return "application/pdf"
        case "md", "markdown": return "text/markdown"
        case "csv", "tsv": return "text/csv"
        case "json", "jsonl": return "application/json"
        default: return "text/plain"
        }
    }
}

extension KeychainHostVault {
    @discardableResult
    func appendPendingShare(_ item: PendingShareRecord) -> Bool {
        var didEncode = true
        let saved = mutatePendingSharesRawData { existingData in
            var queue: [PendingShareRecord] = []
            if let existingData,
               let decoded = try? JSONDecoder().decode([PendingShareRecord].self, from: existingData)
            {
                queue = decoded.filter { $0.shareId != item.shareId }
            }
            queue.append(item)
            if queue.count > Self.maxKeychainShareCount {
                queue = Array(queue.suffix(Self.maxKeychainShareCount))
            }
            guard let encoded = try? JSONEncoder().encode(queue),
                  encoded.count <= Self.maxKeychainShareBytes
            else {
                didEncode = false
                return existingData
            }
            return encoded
        }
        return didEncode && saved
    }

    func drainPendingShares() -> [PendingShareRecord] {
        guard let raw = drainPendingSharesRawData(),
              let decoded = try? JSONDecoder().decode([PendingShareRecord].self, from: raw)
        else {
            return []
        }
        return decoded
    }
}

enum PendingShareQueueStore {
    static let appGroupIdentifier = "group.com.openagents.psioniccode"
    private static let lock = NSLock()
    private static var monotonicSeq: UInt32 = 0

    static func mintSortableId(prefix: String, nowMs: Int64 = Int64(Date().timeIntervalSince1970 * 1000.0)) -> String {
        lock.lock()
        monotonicSeq = (monotonicSeq &+ 1) % 1_679_616
        let seqVal = monotonicSeq
        lock.unlock()
        let tsPart = padLeft(String(max(0, nowMs), radix: 36), length: 9)
        let seqPart = padLeft(String(seqVal, radix: 36), length: 4)
        let randVal = UInt32.random(in: 0..<1_679_616)
        let randPart = padLeft(String(randVal, radix: 36), length: 4)
        return "\(prefix)_\(tsPart)_\(seqPart)_\(randPart)"
    }

    private static func padLeft(_ s: String, length: Int) -> String {
        if s.count >= length { return s }
        return String(repeating: "0", count: length - s.count) + s
    }

    static func queueDirectoryURL(overrideRoot: URL? = nil) -> URL {
        if let overrideRoot {
            return overrideRoot.appendingPathComponent("PendingShares", isDirectory: true)
        }
        if let groupURL = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroupIdentifier) {
            return groupURL.appendingPathComponent("PendingShares", isDirectory: true)
        }
        let fallbackBase = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        return fallbackBase
            .appendingPathComponent("PsionicMobileFallback", isDirectory: true)
            .appendingPathComponent("PendingShares", isDirectory: true)
    }

    @discardableResult
    static func stagePendingShare(
        _ item: PendingShareRecord,
        overrideRoot: URL? = nil,
        keychainVault: KeychainHostVault = .shared
    ) throws -> URL {
        lock.lock()
        defer { lock.unlock() }
        let dir = queueDirectoryURL(overrideRoot: overrideRoot)
        let encoded = try JSONEncoder().encode(item)

        if overrideRoot == nil {
            // Mirror/store in shared Keychain access group (`$(AppIdentifierPrefix)com.openagents.psioniccode`)
            // so ShareExtension -> PsionicMobile offline Send Later works 100% even in TestFlight/App Store IPAs
            // when App Group container entitlements are stripped by provisioning!
            _ = keychainVault.appendPendingShare(item)
        }

        try FileManager.default.createDirectory(
            at: dir,
            withIntermediateDirectories: true,
            attributes: [.posixPermissions: 0o700]
        )
        let safeId = item.shareId.replacingOccurrences(
            of: "[^A-Za-z0-9._-]",
            with: "_",
            options: .regularExpression
        )
        let finalURL = dir.appendingPathComponent("\(item.createdAtMs)_\(safeId).json")
        let tmpURL = dir.appendingPathComponent(".\(safeId).\(UUID().uuidString).tmp")
        try encoded.write(to: tmpURL, options: .withoutOverwriting)
        try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: tmpURL.path)
        if FileManager.default.fileExists(atPath: finalURL.path) {
            try? FileManager.default.removeItem(at: finalURL)
        }
        try FileManager.default.moveItem(at: tmpURL, to: finalURL)
        return finalURL
    }

    static func drainPendingShares(
        overrideRoot: URL? = nil,
        keychainVault: KeychainHostVault = .shared
    ) -> [PendingShareRecord] {
        lock.lock()
        defer { lock.unlock() }
        var byShareId: [String: PendingShareRecord] = [:]

        let dir = queueDirectoryURL(overrideRoot: overrideRoot)
        if let urls = try? FileManager.default.contentsOfDirectory(
            at: dir,
            includingPropertiesForKeys: nil,
            options: [.skipsHiddenFiles]
        ) {
            let jsonUrls = urls
                .filter { $0.pathExtension.lowercased() == "json" }
                .sorted { $0.lastPathComponent < $1.lastPathComponent }
            let decoder = JSONDecoder()
            for url in jsonUrls {
                if let data = try? Data(contentsOf: url),
                   let record = try? decoder.decode(PendingShareRecord.self, from: data)
                {
                    byShareId[record.shareId] = record
                }
                try? FileManager.default.removeItem(at: url)
            }
        }

        if overrideRoot == nil {
            for kcRecord in keychainVault.drainPendingShares() {
                if byShareId[kcRecord.shareId] == nil {
                    byShareId[kcRecord.shareId] = kcRecord
                }
            }
        }

        return byShareId.values.sorted { a, b in
            if a.createdAtMs != b.createdAtMs { return a.createdAtMs < b.createdAtMs }
            return a.shareId < b.shareId
        }
    }
}

/// Shared Ed25519 `X-Psionic-Host-Proof` verifier compiled into `PsionicMobile`,
/// `ShareExtension`, and `PsionicMobileTests` so zero-bearer `/api/health` preflight
/// uses identical overflow-safe timestamp & strict ASCII base64url parsing everywhere.
enum HostProofVerifier {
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
            return pmc_bridge_verify_host_proof(false, false, nil, 0, nil, 0, nil, 0, serverMatches, 0)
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
        let (proofAgeSec, overflow) = nowUnixSec.subtractingReportingOverflow(tsSec)
        guard !overflow else {
            return false
        }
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
}
