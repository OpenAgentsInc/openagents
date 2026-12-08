import CryptoKit
import Foundation
import Security

/// The device key that ties an app's login to this iPhone or Mac (docs/auth/sessions-and-tokens.md
/// "Native: refresh tokens bound to a device key", #13216). One P-256 key per login, made silently
/// the first time it is asked for and never shown:
///
/// - With a Secure Enclave, the key is made inside it and can't be exported. What we keep is the
///   enclave's own wrapped blob (`dataRepresentation`), which only this device's enclave can use.
///   The key asks for no Face ID, Touch ID or passcode: its access control is "this device only,
///   after first unlock" with private-key use, so a background refresh signs without a prompt.
/// - With no Secure Enclave (the iOS Simulator, an Intel Mac without a T2 chip, a virtual
///   machine), the key is an ordinary P-256 key kept in the same store, and the app says so:
///   the server's devices list shows "key in a file on the device", never "Secure Enclave".
///
/// Where the blob is kept is the caller's `DeviceKeyStore`. On iOS that is a Keychain item beside
/// the tokens. On the Mac it is a file only the user can read (`FileDeviceKeyStore`), never the
/// Keychain: a Mac app that an agent rebuilds has a new code signature each build, and a Keychain
/// item would ask for the login password every time. The enclave's blob is useless off this Mac,
/// so a file loses nothing.
///
/// The server's side is coax/web/api/auth-device.c; the proof's bytes are fixed by
/// coax/web/api/auth-device-crypto.coax, and `DeviceKeyTests` holds the same vector.
public protocol DeviceKeyStore: Sendable {
    func load() -> Data?
    func save(_ blob: Data)
    func clear()
}

public struct DeviceKey: Sendable {
    /// Where the key lives: what the app tells the server in `OA-Device-Store`.
    public enum Store: String, Sendable { case enclave, software }

    public let store: Store
    /// SEC 1 uncompressed, 65 bytes (04 || x || y).
    public let publicKey: Data
    private let signer: @Sendable (Data) throws -> Data

    init(store: Store, publicKey: Data, signer: @escaping @Sendable (Data) throws -> Data) {
        self.store = store; self.publicKey = publicKey; self.signer = signer
    }

    /// ES256 over `message` (SHA-256 inside), as r || s, 64 bytes.
    public func sign(_ message: Data) throws -> Data { try signer(message) }

    public var publicKeyHex: String { DeviceKeys.hex(publicKey) }
}

public final class DeviceKeys: @unchecked Sendable {
    public enum Failure: Error {
        case noKey
        case invalidHybridProof
    }

    private let store: DeviceKeyStore
    private let enclave: Bool
    private let lock = NSLock()
    private var cached: DeviceKey?

    /// `enclave: false` forces a software key (tests, and the checks on machines with no enclave).
    public init(store: DeviceKeyStore, enclave: Bool = SecureEnclave.isAvailable) {
        self.store = store; self.enclave = enclave
    }

    /// This login's key: the stored one, or a new one made now and stored. No prompt either way.
    public func current() throws -> DeviceKey {
        lock.lock(); defer { lock.unlock() }
        if let k = cached { return k }
        if let blob = store.load(), let k = DeviceKeys.open(blob) { cached = k; return k }
        let (key, blob) = try DeviceKeys.make(enclave: enclave)
        store.save(blob)
        cached = key
        return key
    }

    /// The stored key, or nil: never makes one (a refresh must sign with the login's own key).
    public func existing() -> DeviceKey? {
        lock.lock(); defer { lock.unlock() }
        if let k = cached { return k }
        guard let blob = store.load(), let k = DeviceKeys.open(blob) else { return nil }
        cached = k
        return k
    }

    /// Forgets the key (logout, or the server ended the login): the next login makes a new one.
    public func forget() {
        lock.lock(); defer { lock.unlock() }
        cached = nil
        store.clear()
    }

    // MARK: the proof (runtime/cloud/auth-device-crypto.coax)

    /// Hybrid post-quantum `OA-Device-Proof v2` protocol constants matching
    /// `runtime/cloud/auth-device-crypto.coax` (`ADC_TAG_V2`, `ADC_ALG_HYBRID_V2`, `ADC_MLDSA_CTX`).
    public static let hybridV2Tag = "OA-Device-Proof-v2"
    public static let hybridV2Algorithm = "hybrid-p256-mldsa65"
    public static let hybridV2DomainContext = "OA-Device-Proof-v2"
    public static let mldsa65PublicKeyHexLength = 3904
    public static let mldsa65SignatureHexLength = 6618

    /// What a v1 proof signs: the tag, the method, the whole URL, the time in milliseconds and the
    /// refresh token's SHA-256 in hex, one a line.
    public static func message(method: String, url: String, ms: Int64, token: String) -> String {
        "OA-Device-Proof-v1\n\(method)\n\(url)\n\(ms)\n\(hex(Data(SHA256.hash(data: Data(token.utf8)))))"
    }

    /// The v1 `OA-Device-Proof` header's value: "v1 <ms> <signature hex>".
    public static func proof(key: DeviceKey, method: String, url: String, ms: Int64, token: String) throws -> String {
        let signature = try key.sign(Data(message(method: method, url: url, ms: ms, token: token).utf8))
        return "v1 \(ms) \(hex(signature))"
    }

    /// Canonical v2 hybrid proof message binding BOTH version tag (`OA-Device-Proof-v2`) and
    /// algorithm identifier (`hybrid-p256-mldsa65`) against downgrade and replay attacks.
    public static func messageV2(
        alg: String = hybridV2Algorithm,
        method: String,
        url: String,
        ms: Int64,
        token: String
    ) -> String {
        "\(hybridV2Tag)\n\(alg)\n\(method)\n\(url)\n\(ms)\n\(hex(Data(SHA256.hash(data: Data(token.utf8)))))"
    }

    /// Formats and validates an `OA-Device-Proof` v2 header value:
    /// `"v2 <alg> <ms> <es256_sig_hex> <mldsa65_sig_hex>"`.
    public static func formatProofV2(
        alg: String = hybridV2Algorithm,
        ms: Int64,
        p256SignatureHex: String,
        mldsa65SignatureHex: String
    ) throws -> String {
        guard ms > 0, isValidAlgorithmId(alg) else { throw Failure.invalidHybridProof }
        guard
            p256SignatureHex.count >= 16,
            p256SignatureHex.count <= 144,
            p256SignatureHex.count % 2 == 0,
            isLowercaseHex(p256SignatureHex)
        else {
            throw Failure.invalidHybridProof
        }
        guard
            mldsa65SignatureHex.count == mldsa65SignatureHexLength,
            isLowercaseHex(mldsa65SignatureHex)
        else {
            throw Failure.invalidHybridProof
        }
        return "v2 \(alg) \(ms) \(p256SignatureHex) \(mldsa65SignatureHex)"
    }

    /// Produces an `OA-Device-Proof` v2 header by signing the canonical v2 message with the
    /// Secure Enclave / software P-256 `DeviceKey` and combining it with a precomputed ML-DSA-65
    /// signature hex string (6,618 lowercase hex chars, signed over `messageV2` with context
    /// `"OA-Device-Proof-v2"`).
    public static func proofV2(
        key: DeviceKey,
        mldsa65SignatureHex: String,
        method: String,
        url: String,
        ms: Int64,
        token: String,
        alg: String = hybridV2Algorithm
    ) throws -> String {
        let canonical = messageV2(alg: alg, method: method, url: url, ms: ms, token: token)
        let p256Sig = try key.sign(Data(canonical.utf8))
        return try formatProofV2(
            alg: alg,
            ms: ms,
            p256SignatureHex: hex(p256Sig),
            mldsa65SignatureHex: mldsa65SignatureHex
        )
    }

    /// Dual-signs an `OA-Device-Proof` v2 header using both the P-256 `DeviceKey` and an ML-DSA-65
    /// signer callback receiving `(canonicalMessageBytes, domainContextBytes)`.
    public static func proofV2(
        key: DeviceKey,
        mldsa65Signer: (_ message: Data, _ context: Data) throws -> Data,
        method: String,
        url: String,
        ms: Int64,
        token: String,
        alg: String = hybridV2Algorithm
    ) throws -> String {
        let canonicalBytes = Data(messageV2(alg: alg, method: method, url: url, ms: ms, token: token).utf8)
        let p256Sig = try key.sign(canonicalBytes)
        let pqSig = try mldsa65Signer(canonicalBytes, Data(hybridV2DomainContext.utf8))
        return try formatProofV2(
            alg: alg,
            ms: ms,
            p256SignatureHex: hex(p256Sig),
            mldsa65SignatureHex: hex(pqSig)
        )
    }

    private static func isValidAlgorithmId(_ alg: String) -> Bool {
        guard !alg.isEmpty, alg.count <= 64 else { return false }
        for b in alg.utf8 {
            let ok = (b >= 0x61 && b <= 0x7A) || (b >= 0x30 && b <= 0x39) || b == 0x2D
            if !ok { return false }
        }
        return true
    }

    private static func isLowercaseHex(_ value: String) -> Bool {
        guard !value.isEmpty else { return false }
        for b in value.utf8 {
            let ok = (b >= 0x30 && b <= 0x39) || (b >= 0x61 && b <= 0x66)
            if !ok { return false }
        }
        return true
    }

    public static func hex(_ data: Data) -> String {
        let digits = Array("0123456789abcdef".utf8)
        var out = [UInt8](); out.reserveCapacity(data.count * 2)
        for b in data { out.append(digits[Int(b >> 4)]); out.append(digits[Int(b & 15)]) }
        return String(decoding: out, as: UTF8.self)
    }

    // MARK: making and opening

    /// The stored blob: one byte for the kind ("E" enclave, "S" software), then the key's bytes.
    private static func make(enclave: Bool) throws -> (DeviceKey, Data) {
        if enclave, let made = try? makeEnclave() { return made }
        let key = P256.Signing.PrivateKey()
        return (software(key), Data([0x53]) + key.rawRepresentation)
    }

    private static func makeEnclave() throws -> (DeviceKey, Data) {
        var error: Unmanaged<CFError>?
        // No .userPresence or .biometry flag: the key signs silently. This device only.
        guard let access = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly, [.privateKeyUsage], &error) else { throw Failure.noKey }
        let key = try SecureEnclave.P256.Signing.PrivateKey(compactRepresentable: false, accessControl: access)
        return (hardware(key), Data([0x45]) + key.dataRepresentation)
    }

    private static func open(_ blob: Data) -> DeviceKey? {
        guard let kind = blob.first else { return nil }
        let body = blob.dropFirst()
        if kind == 0x45, let key = try? SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: Data(body)) { return hardware(key) }
        if kind == 0x53, let key = try? P256.Signing.PrivateKey(rawRepresentation: Data(body)) { return software(key) }
        return nil
    }

    private static func hardware(_ key: SecureEnclave.P256.Signing.PrivateKey) -> DeviceKey {
        DeviceKey(store: .enclave, publicKey: key.publicKey.x963Representation) { message in
            try key.signature(for: message).rawRepresentation
        }
    }

    private static func software(_ key: P256.Signing.PrivateKey) -> DeviceKey {
        DeviceKey(store: .software, publicKey: key.publicKey.x963Representation) { message in
            try key.signature(for: message).rawRepresentation
        }
    }
}
