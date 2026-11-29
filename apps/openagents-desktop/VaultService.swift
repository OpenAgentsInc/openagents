import Foundation

/// Operator Vault & Full Auto autofill profile store for OpenAgents Desktop (#14181).
///
/// Persists to `~/.openagents/vault/operator-profile.json` with mode `0600` using atomic writes.
/// UI summaries (`getSummary`) ALWAYS mask secret values (`••••1234`) and never emit raw secrets
/// to the WebView DOM. Authorized local workers launched in Full Auto mode receive
/// `OA_FULL_AUTO=1`, `OA_VAULT_PATH`, and saved uppercase token entries via process environment.
final class VaultService {
    static let shared = VaultService()

    struct Entry: Codable {
        var id: String
        var category: String   // "tokens" | "identity" | "billing"
        var key: String
        var label: String
        var value: String
        var secret: Bool
        var updatedAtMs: Int64
    }

    private struct StoreDoc: Codable {
        var version: Int = 1
        var updatedAtMs: Int64 = 0
        var entries: [Entry] = []
    }

    private let lock = NSLock()
    private init() {}

    var vaultDirectoryURL: URL {
        FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent(".openagents", isDirectory: true)
            .appendingPathComponent("vault", isDirectory: true)
    }

    var vaultFileURL: URL {
        vaultDirectoryURL.appendingPathComponent("operator-profile.json", isDirectory: false)
    }

    static func maskValue(_ raw: String, secret: Bool) -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard secret else { return trimmed }
        if trimmed.isEmpty { return "" }
        if trimmed.count <= 4 { return "••••" }
        return "••••" + String(trimmed.suffix(4))
    }

    private func loadDocLocked() -> StoreDoc {
        guard let data = try? Data(contentsOf: vaultFileURL),
              let doc = try? JSONDecoder().decode(StoreDoc.self, from: data)
        else {
            return StoreDoc()
        }
        return doc
    }

    private func saveDocLocked(_ doc: StoreDoc) throws {
        let fm = FileManager.default
        try fm.createDirectory(at: vaultDirectoryURL, withIntermediateDirectories: true, attributes: [
            .posixPermissions: 0o700
        ])
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        let data = try encoder.encode(doc)
        let tmp = vaultDirectoryURL.appendingPathComponent("operator-profile.tmp.\(UUID().uuidString)")
        try data.write(to: tmp, options: .atomic)
        try? fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: tmp.path)
        _ = try fm.replaceItemAt(vaultFileURL, withItemAt: tmp)
        try? fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: vaultFileURL.path)
    }

    func getSummary(fullAutoEnabled: Bool) -> [String: Any] {
        lock.lock()
        let doc = loadDocLocked()
        lock.unlock()

        let entriesOut: [[String: Any]] = doc.entries.map { entry in
            [
                "id": entry.id,
                "category": entry.category,
                "key": entry.key,
                "label": entry.label,
                "maskedValue": Self.maskValue(entry.value, secret: entry.secret),
                "secret": entry.secret,
                "updatedAtMs": entry.updatedAtMs
            ]
        }
        return [
            "ok": true,
            "fullAutoEnabled": fullAutoEnabled,
            "vaultPath": vaultFileURL.path,
            "updatedAtMs": doc.updatedAtMs,
            "entries": entriesOut
        ]
    }

    func upsertEntry(
        id: String?,
        category: String,
        key: String,
        label: String,
        value: String,
        secret: Bool,
        fullAutoEnabled: Bool
    ) -> [String: Any] {
        let cleanCategory: String
        switch category.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
        case "identity": cleanCategory = "identity"
        case "billing": cleanCategory = "billing"
        default: cleanCategory = "tokens"
        }
        let cleanKey = key.trimmingCharacters(in: .whitespacesAndNewlines)
        let cleanLabel = label.trimmingCharacters(in: .whitespacesAndNewlines)
        let cleanValue = value.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleanKey.isEmpty, !cleanValue.isEmpty else {
            return ["ok": false, "error": "Key and value are required."]
        }

        let nowMs = Int64(Date().timeIntervalSince1970 * 1000.0)
        lock.lock()
        var doc = loadDocLocked()
        let targetId = (id?.trimmingCharacters(in: .whitespacesAndNewlines)).flatMap { $0.isEmpty ? nil : $0 }
            ?? "vlt_\(UUID().uuidString.lowercased().prefix(12))"
        if let idx = doc.entries.firstIndex(where: { $0.id == targetId || ($0.category == cleanCategory && $0.key == cleanKey) }) {
            doc.entries[idx] = Entry(
                id: doc.entries[idx].id,
                category: cleanCategory,
                key: cleanKey,
                label: cleanLabel.isEmpty ? cleanKey : cleanLabel,
                value: cleanValue,
                secret: secret,
                updatedAtMs: nowMs
            )
        } else {
            doc.entries.append(Entry(
                id: targetId,
                category: cleanCategory,
                key: cleanKey,
                label: cleanLabel.isEmpty ? cleanKey : cleanLabel,
                value: cleanValue,
                secret: secret,
                updatedAtMs: nowMs
            ))
        }
        doc.updatedAtMs = nowMs
        do {
            try saveDocLocked(doc)
        } catch {
            lock.unlock()
            return ["ok": false, "error": "Failed to save vault: \(error.localizedDescription)"]
        }
        lock.unlock()
        return getSummary(fullAutoEnabled: fullAutoEnabled)
    }

    func deleteEntry(id: String, fullAutoEnabled: Bool) -> [String: Any] {
        let cleanId = id.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleanId.isEmpty else {
            return ["ok": false, "error": "Entry id is required."]
        }
        let nowMs = Int64(Date().timeIntervalSince1970 * 1000.0)
        lock.lock()
        var doc = loadDocLocked()
        doc.entries.removeAll { $0.id == cleanId }
        doc.updatedAtMs = nowMs
        do {
            try saveDocLocked(doc)
        } catch {
            lock.unlock()
            return ["ok": false, "error": "Failed to save vault: \(error.localizedDescription)"]
        }
        lock.unlock()
        return getSummary(fullAutoEnabled: fullAutoEnabled)
    }

    /// Returns process environment variables for local Desktop workers.
    /// In Full Auto mode, exposes `OA_FULL_AUTO=1`, `OA_VAULT_PATH`, and saved uppercase
    /// token keys (`[A-Z][A-Z0-9_]*`) so agents never pester for stored API keys.
    func workerEnvironment(fullAuto: Bool) -> [String: String] {
        var env: [String: String] = [
            "OA_FULL_AUTO": fullAuto ? "1" : "0",
            "OA_VAULT_PATH": vaultFileURL.path
        ]
        guard fullAuto else { return env }
        lock.lock()
        let doc = loadDocLocked()
        lock.unlock()
        for entry in doc.entries where entry.category == "tokens" {
            let k = entry.key.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !k.isEmpty, k.count <= 64,
                  k.range(of: "^[A-Z][A-Z0-9_]*$", options: .regularExpression) != nil,
                  !entry.value.isEmpty
            else { continue }
            env[k] = entry.value
        }
        return env
    }
}
