import Foundation

/// On-device thread & append-only sequence log persistence for Standalone iOS Zeratul.
/// Stores threads and replayable daemon-compatible event entries (`turn_start`, `turn_event`,
/// `turn_complete`) in `Application Support/PsionicThreads/` so standalone sessions survive
/// app relaunches and mirror the exact wire contract of a paired Mac daemon.
final class ZeratulLocalThreadStore: @unchecked Sendable {
    struct ThreadRecord: Codable, Equatable {
        let id: String
        var title: String
        var targetMode: String // "on-device" | "cloud"
        var model: String
        var workspacePath: String
        var status: String
        var createdAtMs: Double
        var updatedAtMs: Double
        var nextSeq: Int
    }

    private let lock = NSLock()
    private let rootDir: URL
    private let indexFile: URL

    init(rootDirectory: URL? = nil) {
        let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? URL(fileURLWithPath: NSTemporaryDirectory(), isDirectory: true)
        let dir = (rootDirectory ?? appSupport.appendingPathComponent("PsionicThreads", isDirectory: true))
            .standardizedFileURL
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        self.rootDir = dir
        self.indexFile = dir.appendingPathComponent("threads-index.json")
    }

    func listThreads(limit: Int = 20) -> [ThreadRecord] {
        lock.lock()
        defer { lock.unlock() }
        return Array(loadIndexLocked().sorted { $0.updatedAtMs > $1.updatedAtMs }.prefix(limit))
    }

    func thread(id: String) -> ThreadRecord? {
        lock.lock()
        defer { lock.unlock() }
        return loadIndexLocked().first(where: { $0.id == id })
    }

    @discardableResult
    func createThread(
        id: String = "ios_\(UUID().uuidString.prefix(12).lowercased())",
        title: String = "On-Device Zeratul",
        targetMode: String = "on-device",
        model: String = "zeratul-ios",
        workspacePath: String
    ) -> ThreadRecord {
        lock.lock()
        defer { lock.unlock() }
        let nowMs = Date().timeIntervalSince1970 * 1000.0
        let rec = ThreadRecord(
            id: id,
            title: title,
            targetMode: targetMode,
            model: model,
            workspacePath: workspacePath,
            status: "idle",
            createdAtMs: nowMs,
            updatedAtMs: nowMs,
            nextSeq: 1
        )
        var all = loadIndexLocked().filter { $0.id != id }
        all.insert(rec, at: 0)
        saveIndexLocked(all)
        return rec
    }

    func updateThread(
        id: String,
        title: String? = nil,
        status: String? = nil,
        model: String? = nil,
        targetMode: String? = nil
    ) {
        lock.lock()
        defer { lock.unlock() }
        var all = loadIndexLocked()
        guard let idx = all.firstIndex(where: { $0.id == id }) else { return }
        if let title, !title.isEmpty { all[idx].title = title }
        if let status { all[idx].status = status }
        if let model, !model.isEmpty { all[idx].model = model }
        if let targetMode, !targetMode.isEmpty { all[idx].targetMode = targetMode }
        all[idx].updatedAtMs = Date().timeIntervalSince1970 * 1000.0
        saveIndexLocked(all)
    }

    /// Appends one daemon-compatible log entry with a monotonic `seq` number and returns the stamped entry.
    @discardableResult
    func appendEvent(threadId: String, entry rawEntry: [String: Any]) -> [String: Any] {
        lock.lock()
        defer { lock.unlock() }
        var all = loadIndexLocked()
        let seq: Int
        if let idx = all.firstIndex(where: { $0.id == threadId }) {
            seq = max(1, all[idx].nextSeq)
            all[idx].nextSeq = seq + 1
            all[idx].updatedAtMs = Date().timeIntervalSince1970 * 1000.0
            saveIndexLocked(all)
        } else {
            seq = 1
        }

        var stamped = rawEntry
        stamped["seq"] = seq
        if stamped["timestamp"] == nil {
            stamped["timestamp"] = Int64(Date().timeIntervalSince1970 * 1000.0)
        }

        let logUrl = eventsFileURL(for: threadId)
        if let data = try? JSONSerialization.data(withJSONObject: stamped),
           var line = String(data: data, encoding: .utf8)
        {
            line.append("\n")
            if let lineData = line.data(using: .utf8) {
                if FileManager.default.fileExists(atPath: logUrl.path),
                   let fh = try? FileHandle(forWritingTo: logUrl)
                {
                    defer { try? fh.close() }
                    _ = try? fh.seekToEnd()
                    try? fh.write(contentsOf: lineData)
                } else {
                    try? lineData.write(to: logUrl, options: .atomic)
                }
            }
        }
        return stamped
    }

    func loadEvents(threadId: String, afterSeq: Int = 0) -> [[String: Any]] {
        lock.lock()
        defer { lock.unlock() }
        let logUrl = eventsFileURL(for: threadId)
        guard let text = try? String(contentsOf: logUrl, encoding: .utf8) else { return [] }
        var out: [[String: Any]] = []
        for rawLine in text.split(whereSeparator: \.isNewline) {
            guard let data = rawLine.data(using: .utf8),
                  let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
            else { continue }
            let seq = (obj["seq"] as? Int) ?? 0
            if seq > afterSeq {
                out.append(obj)
            }
        }
        return out
    }

    func deleteThread(id: String) {
        lock.lock()
        defer { lock.unlock() }
        let remaining = loadIndexLocked().filter { $0.id != id }
        saveIndexLocked(remaining)
        try? FileManager.default.removeItem(at: eventsFileURL(for: id))
    }

    private func eventsFileURL(for threadId: String) -> URL {
        let safe = threadId.replacingOccurrences(of: "[^A-Za-z0-9._-]", with: "_", options: .regularExpression)
        return rootDir.appendingPathComponent("\(safe).jsonl")
    }

    private func loadIndexLocked() -> [ThreadRecord] {
        guard let data = try? Data(contentsOf: indexFile),
              let decoded = try? JSONDecoder().decode([ThreadRecord].self, from: data)
        else { return [] }
        return decoded
    }

    private func saveIndexLocked(_ records: [ThreadRecord]) {
        guard let data = try? JSONEncoder().encode(records) else { return }
        try? data.write(to: indexFile, options: .atomic)
    }
}
