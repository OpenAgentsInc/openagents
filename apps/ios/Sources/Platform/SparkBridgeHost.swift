// Firm reason: 6 (Dev-only feature-flagged iOS Spark Wallet host wired into MobileBridgeHost oa.mobile.bridge.v1 over compiled Coax #authority C policy #14554).
import CryptoKit
import Foundation

protocol SparkMobileTransport: Sendable {
    var network: String { get }
    func getStatus() async -> (statusCode: Int64, balanceSats: UInt64, sparkAddress: String?)
    func receive(kind: String, amountSats: Int64?, description: String) async -> (paymentRequest: String, feeSats: Int64)
    func quote(destination: String, amountSats: Int64?) async -> (rail: String, amountSats: Int64, feeSats: Int64, expiresAtSec: Int64)
    func send(destination: String, amountSats: Int64, feeSats: Int64, idempotencyUuid: String) async throws -> (paymentId: String, feeSats: Int64)
    func exportExitState() async -> Data
}

actor SimulatedDevSparkTransport: SparkMobileTransport {
    let network: String
    private var balanceSats: UInt64
    private let sparkAddress: String
    private var sentIds: [String: String] = [:]

    init(
        network: String = "regtest",
        initialBalanceSats: UInt64 = 25_000,
        sparkAddress: String = "spark1pgssy689z40w8qrgawmakt5c054rfjvffjwpj9anaa390d9xmtksl36wetzhxk"
    ) {
        self.network = network
        self.balanceSats = initialBalanceSats
        self.sparkAddress = sparkAddress
    }

    func getStatus() async -> (statusCode: Int64, balanceSats: UInt64, sparkAddress: String?) {
        (1, balanceSats, sparkAddress)
    }

    func receive(kind: String, amountSats: Int64?, description: String) async -> (paymentRequest: String, feeSats: Int64) {
        switch kind {
        case "bitcoin":
            return ("bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4", 0)
        case "lightning":
            return ("lnbc\(amountSats ?? 100)n1iosdevinvoice", 0)
        default:
            return (sparkAddress, 0)
        }
    }

    func quote(destination: String, amountSats: Int64?) async -> (rail: String, amountSats: Int64, feeSats: Int64, expiresAtSec: Int64) {
        let lower = destination.lowercased()
        let rail = lower.hasPrefix("spark1") ? "spark" : (lower.hasPrefix("bc1") ? "bitcoin" : "lightning")
        let amt = amountSats ?? 100
        let now = Int64(Date().timeIntervalSince1970)
        return (rail, amt, 0, now + 300)
    }

    func send(destination: String, amountSats: Int64, feeSats: Int64, idempotencyUuid: String) async throws -> (paymentId: String, feeSats: Int64) {
        if let existing = sentIds[idempotencyUuid] {
            return (existing, feeSats)
        }
        let total = UInt64(max(0, amountSats + feeSats))
        guard balanceSats >= total else {
            throw NSError(domain: "SparkBridgeHost", code: 1, userInfo: [NSLocalizedDescriptionKey: "Insufficient funds"])
        }
        balanceSats -= total
        let paymentId = "ios_pay_\(idempotencyUuid.prefix(8))"
        sentIds[idempotencyUuid] = paymentId
        return (paymentId, feeSats)
    }

    func exportExitState() async -> Data {
        Data("OASP-IOS-EXIT-V1".utf8)
    }
}

/// Dev-only iOS Spark Wallet bridge (`#14554`).
/// Hard-disabled in Release builds (`#if !DEBUG`) so v1.0 production App Store / TestFlight
/// binaries expose zero Spark wallet UI or runtime paths.
@MainActor
final class SparkBridgeHost {
    static let devFlagDefaultsKey = "oa.dev.wallet"

    private let transport: SparkMobileTransport
    private let dailyLimitSats: Int64
    private let feeCapSats: Int64
    private var dailySpentSats: Int64 = 0
    private var receipts: [[String: Any]] = []
    private var overrideEnabledForTests: Bool?

    init(
        transport: SparkMobileTransport = SimulatedDevSparkTransport(),
        dailyLimitSats: Int64 = 20_000,
        feeCapSats: Int64 = 500
    ) {
        self.transport = transport
        self.dailyLimitSats = dailyLimitSats
        self.feeCapSats = feeCapSats
    }

    func setEnabledForTests(_ enabled: Bool?) {
        overrideEnabledForTests = enabled
    }

    var isDevWalletEnabled: Bool {
        if let overrideEnabledForTests { return overrideEnabledForTests }
        #if DEBUG
        let env = ProcessInfo.processInfo.environment
        if env["OA_DEV_WALLET"] == "1" { return true }
        return UserDefaults.standard.bool(forKey: Self.devFlagDefaultsKey)
        #else
        return false
        #endif
    }

    /// Deterministic RFC-4122 UUIDv5 TransferId normalizer matching `@openagentsinc/wallet`
    /// (`SHA-256("openagents.spark-idempotency.v1:" + raw)`).
    static func normalizeTransferId(_ raw: String) -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { return UUID().uuidString.lowercased() }
        if UUID(uuidString: trimmed) != nil { return trimmed.lowercased() }
        let digest = SHA256.hash(data: Data("openagents.spark-idempotency.v1:\(trimmed)".utf8))
        var bytes = Array(digest.prefix(16))
        bytes[6] = (bytes[6] & 0x0F) | 0x50
        bytes[8] = (bytes[8] & 0x3F) | 0x80
        let hex = bytes.map { String(format: "%02x", $0) }.joined()
        let i8 = hex.index(hex.startIndex, offsetBy: 8)
        let i12 = hex.index(hex.startIndex, offsetBy: 12)
        let i16 = hex.index(hex.startIndex, offsetBy: 16)
        let i20 = hex.index(hex.startIndex, offsetBy: 20)
        return "\(hex[..<i8])-\(hex[i8..<i12])-\(hex[i12..<i16])-\(hex[i16..<i20])-\(hex[i20...])"
    }

    func canHandle(method: String) -> Bool {
        method.hasPrefix("wallet.")
    }

    func handle(method: String, params: [String: Any]) async -> [String: Any] {
        guard isDevWalletEnabled else {
            return [
                "ok": false,
                "status": "disabled",
                "error": "Dev wallet feature flag is disabled",
            ]
        }

        switch method {
        case "wallet.status":
            let raw = await transport.getStatus()
            let admittedStatus = oa_cc_wallet_wb_status(raw.statusCode, raw.balanceSats)
            let admittedVal = oa_cc_wallet_wb_value(raw.statusCode, raw.balanceSats)
            let remaining = max(0, dailyLimitSats - dailySpentSats)
            var out: [String: Any] = [
                "ok": admittedStatus == 1,
                "status": admittedStatus == 1 ? "ready" : "not_ready",
                "network": transport.network,
                "balanceSats": max(0, admittedVal),
                "dailyLimitSats": dailyLimitSats,
                "dailySpentSats": dailySpentSats,
                "dailyRemainingSats": remaining,
                "transport": "ios-bridge",
            ]
            if let addr = raw.sparkAddress { out["sparkAddress"] = addr }
            return out

        case "wallet.receive":
            let kind = (params["kind"] as? String) ?? "spark"
            let amt = (params["amountSats"] as? NSNumber)?.int64Value
            let desc = (params["description"] as? String) ?? "OpenAgents iOS Dev"
            let res = await transport.receive(kind: kind, amountSats: amt, description: desc)
            return [
                "ok": true,
                "kind": kind,
                "paymentRequest": res.paymentRequest,
                "feeSats": res.feeSats,
            ]

        case "wallet.quote":
            let dest = ((params["destination"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            guard !dest.isEmpty else { return ["ok": false, "error": "destination is required"] }
            let amt = (params["amountSats"] as? NSNumber)?.int64Value
            let q = await transport.quote(destination: dest, amountSats: amt)
            return [
                "ok": true,
                "rail": q.rail,
                "recipient": String(dest.prefix(64)),
                "amountSats": q.amountSats,
                "feeSats": q.feeSats,
                "expiresAtSec": q.expiresAtSec,
                "highFeeWarning": q.amountSats > 0 && q.feeSats * 20 > q.amountSats,
            ]

        case "wallet.pay":
            let dest = ((params["destination"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            guard !dest.isEmpty else { return ["ok": false, "status": "failed", "error": "destination is required"] }
            let amt = (params["amountSats"] as? NSNumber)?.int64Value
            let approved = (params["approved"] as? Bool) ?? false
            let reason = (params["reason"] as? String) ?? "ios-dev-ui"
            let rawIdem = (params["idempotencyKey"] as? String) ?? UUID().uuidString
            let uuid = Self.normalizeTransferId(rawIdem)

            let q = await transport.quote(destination: dest, amountSats: amt)
            let now = Int64(Date().timeIntervalSince1970)
            let remaining = max(0, dailyLimitSats - dailySpentSats)

            // Gate via compiled Coax #authority policies (wallet-rpc.coax + wallet.coax)
            let rpcVerdict = oa_cc_wallet_rpc_spend_admit(true, approved, q.amountSats, q.feeSats, feeCapSats, remaining, now, q.expiresAtSec)
            if rpcVerdict != 0 {
                let status = rpcVerdict == 2 ? "refused_by_user" : "refused_by_policy"
                receipts.append([
                    "timestamp": now,
                    "rail": q.rail,
                    "recipient": String(dest.prefix(64)),
                    "amountSats": q.amountSats,
                    "feeSats": q.feeSats,
                    "outcome": status,
                    "reason": "rpc_\(rpcVerdict)",
                ])
                return ["ok": false, "status": status, "error": "Refused by Coax wallet-rpc.coax (\(rpcVerdict))"]
            }

            let mayVerdict = oa_cc_wallet_may_send(1, q.amountSats, q.feeSats, feeCapSats, remaining, now, q.expiresAtSec)
            if mayVerdict != 0 {
                receipts.append([
                    "timestamp": now,
                    "rail": q.rail,
                    "recipient": String(dest.prefix(64)),
                    "amountSats": q.amountSats,
                    "feeSats": q.feeSats,
                    "outcome": "refused_by_policy",
                    "reason": "may_send_\(mayVerdict)",
                ])
                return ["ok": false, "status": "refused_by_policy", "error": "Refused by Coax wallet.coax (\(mayVerdict))"]
            }

            do {
                let sent = try await transport.send(destination: dest, amountSats: q.amountSats, feeSats: q.feeSats, idempotencyUuid: uuid)
                dailySpentSats += q.amountSats + sent.feeSats
                receipts.append([
                    "timestamp": now,
                    "id": sent.paymentId,
                    "rail": q.rail,
                    "recipient": String(dest.prefix(64)),
                    "amountSats": q.amountSats,
                    "feeSats": sent.feeSats,
                    "outcome": "sent",
                    "reason": reason,
                ])
                return [
                    "ok": true,
                    "status": "sent",
                    "paymentId": sent.paymentId,
                    "idempotencyUuid": uuid,
                    "amountSats": q.amountSats,
                    "feeSats": sent.feeSats,
                ]
            } catch {
                return ["ok": false, "status": "failed", "error": error.localizedDescription]
            }

        case "wallet.history":
            return ["ok": true, "receipts": receipts]

        case "wallet.backupStatus":
            let hasKeychainSeed: Bool
            if case .found = OAWalletKeychain.readSeed() {
                hasKeychainSeed = true
            } else {
                hasKeychainSeed = false
            }
            return [
                "ok": true,
                "hasSeed": hasKeychainSeed,
                "custodyKind": "ios-keychain-this-device-only",
                "hasExitBackup": true,
                "lastExitSyncSec": Int64(Date().timeIntervalSince1970),
            ]

        case "wallet.exportExit":
            let data = await transport.exportExitState()
            let hashHex = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
            return [
                "ok": true,
                "byteLength": data.count,
                "sha256Hex": hashHex,
                "exportedAtSec": Int64(Date().timeIntervalSince1970),
            ]

        case "wallet.verifyP2mrSweep":
            let dest = ((params["destAddress"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            let bal = (params["balanceSat"] as? NSNumber)?.int64Value ?? 0
            let fee = (params["feeSat"] as? NSNumber)?.int64Value ?? 0
            let bps = (params["maxFeeBps"] as? NSNumber)?.int64Value ?? 500
            let code = dest.withCString { cStr in
                oa_cc_wallet_wp_p2mr_sweep(bal, fee, bps, cStr, 1_000, false)
            }
            return [
                "ok": true,
                "admitted": code == 0,
                "verdict": code == 0 ? "wp_ok" : "wp_\(code)",
                "message": code == 0
                    ? "BIP-360 bc1z P2MR emergency sweep admitted by Coax policy."
                    : "Coax wp_p2mr_sweep refused sweep (code \(code)).",
            ]

        default:
            return ["ok": false, "error": "Unknown wallet method: \(method)"]
        }
    }
}
