// Firm reason: 6 (AppKit Scheduled Tasks store/RPC bridge, persistent JSONL run receipts &
// webhook dedupe store, and unified "Update Everything" sheet backed by openagents-environment
// daemon + #authority Coax scheduled.coax/webhook-auth.coax; GitHub #13885, #14173).
import AppKit
import CryptoKit
import Foundation

struct ScheduledTaskRecord: Codable, Equatable {
    var id: String
    var name: String
    var cron: String
    var folder: String
    var prompt: String
    var model: String
    var enabled: Bool
    var last_run_min: Int
    var run_count: Int
    var misfire_window_min: Int
    var tz_offset_min: Int
    var overlap_policy: String
    var last_run_id: String

    init(
        id: String,
        name: String,
        cron: String,
        folder: String,
        prompt: String,
        model: String = "",
        enabled: Bool = true,
        last_run_min: Int = 0,
        run_count: Int = 0,
        misfire_window_min: Int = 15,
        tz_offset_min: Int = 0,
        overlap_policy: String = "skip_if_running",
        last_run_id: String = ""
    ) {
        self.id = id
        self.name = name
        self.cron = cron
        self.folder = folder
        self.prompt = prompt
        self.model = model
        self.enabled = enabled
        self.last_run_min = last_run_min
        self.run_count = run_count
        self.misfire_window_min = max(0, min(1440, misfire_window_min))
        self.tz_offset_min = max(-720, min(840, tz_offset_min))
        self.overlap_policy = overlap_policy == "allow" ? "allow" : "skip_if_running"
        self.last_run_id = last_run_id
    }

    enum CodingKeys: String, CodingKey {
        case id, name, cron, folder, prompt, model, enabled
        case last_run_min, run_count, misfire_window_min, tz_offset_min, overlap_policy, last_run_id
        case last_run_ms, last_chat_id
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = (try? c.decode(String.self, forKey: .name)) ?? id
        cron = try c.decode(String.self, forKey: .cron)
        folder = (try? c.decode(String.self, forKey: .folder)) ?? ""
        prompt = (try? c.decode(String.self, forKey: .prompt)) ?? ""
        model = (try? c.decode(String.self, forKey: .model)) ?? ""
        enabled = (try? c.decode(Bool.self, forKey: .enabled)) ?? false
        if let min = try? c.decode(Int.self, forKey: .last_run_min) {
            last_run_min = min
        } else if let ms = try? c.decode(Int.self, forKey: .last_run_ms), ms > 0 {
            last_run_min = ms / 60_000
        } else {
            last_run_min = 0
        }
        run_count = (try? c.decode(Int.self, forKey: .run_count)) ?? 0
        let rawWin = (try? c.decode(Int.self, forKey: .misfire_window_min)) ?? 15
        misfire_window_min = max(0, min(1440, rawWin))
        let rawTz = (try? c.decode(Int.self, forKey: .tz_offset_min)) ?? 0
        tz_offset_min = max(-720, min(840, rawTz))
        let rawOverlap = (try? c.decode(String.self, forKey: .overlap_policy)) ?? "skip_if_running"
        overlap_policy = rawOverlap == "allow" ? "allow" : "skip_if_running"
        if let rid = try? c.decode(String.self, forKey: .last_run_id), !rid.isEmpty {
            last_run_id = rid
        } else {
            last_run_id = (try? c.decode(String.self, forKey: .last_chat_id)) ?? ""
        }
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(id, forKey: .id)
        try c.encode(name, forKey: .name)
        try c.encode(cron, forKey: .cron)
        try c.encode(folder, forKey: .folder)
        try c.encode(prompt, forKey: .prompt)
        try c.encode(model, forKey: .model)
        try c.encode(enabled, forKey: .enabled)
        try c.encode(last_run_min, forKey: .last_run_min)
        try c.encode(run_count, forKey: .run_count)
        try c.encode(misfire_window_min, forKey: .misfire_window_min)
        try c.encode(tz_offset_min, forKey: .tz_offset_min)
        try c.encode(overlap_policy, forKey: .overlap_policy)
        try c.encode(last_run_id, forKey: .last_run_id)
    }

    func toBridgeDict() -> [String: Any] {
        [
            "id": id,
            "name": name,
            "cron": cron,
            "folder": folder,
            "prompt": prompt,
            "model": model,
            "enabled": enabled,
            "lastRunMin": last_run_min,
            "runCount": run_count,
            "misfireWindowMin": misfire_window_min,
            "tzOffsetMin": tz_offset_min,
            "overlapPolicy": overlap_policy,
            "lastRunId": last_run_id
        ]
    }
}

struct ScheduledRunReceipt: Codable, Equatable {
    var task_id: String
    var slot_min: Int
    var fired_sec: Int
    var run_id: String
    var status: String
    var trigger: String

    func toBridgeDict() -> [String: Any] {
        [
            "taskId": task_id,
            "slotMin": slot_min,
            "firedSec": fired_sec,
            "runId": run_id,
            "status": status,
            "trigger": trigger
        ]
    }
}

private struct LegacyDesktopTaskFile: Codable {
    var tasks: [ScheduledTaskRecord]
}

private struct WebhookDedupEntry: Codable {
    var delivery_id: String
}

final class ScheduledTaskManager {
    static let shared = ScheduledTaskManager()

    private weak var delegate: CoderDelegate?
    private var uiRefreshTimer: Timer?
    private let lock = NSLock()
    private var dedupIDs: [String] = []
    private let dedupCap = 64

    /// Non-authoritative UI refresh callback invoked when daemon-owned task files may have updated.
    var onStoreChanged: (() -> Void)?

    private static var homeURL: URL {
        if let env = ProcessInfo.processInfo.environment["CODER_HOME"], !env.isEmpty {
            return URL(fileURLWithPath: env, isDirectory: true)
        }
        let home = ProcessInfo.processInfo.environment["HOME"] ?? NSHomeDirectory()
        return URL(fileURLWithPath: home, isDirectory: true)
    }

    static var storeURL: URL {
        homeURL.appendingPathComponent(".openagents/coder/scheduled-tasks.jsonl")
    }

    static var legacyDesktopStoreURL: URL {
        homeURL.appendingPathComponent(".openagents/desktop/scheduled-tasks.json")
    }

    static var receiptsURL: URL {
        homeURL.appendingPathComponent(".openagents/coder/scheduled-runs.jsonl")
    }

    static var webhookDedupURL: URL {
        homeURL.appendingPathComponent(".openagents/coder/webhook-dedup.jsonl")
    }

    static var webhookSecretURL: URL {
        homeURL.appendingPathComponent(".openagents/desktop/webhook.secret")
    }

    /// True whenever the resident openagents-environment daemon owns schedule evaluation & webhooks (#14173).
    var isDaemonOwned: Bool {
        CoderWorker.daemon?.isDaemonAvailable == true || CoderWorker.daemon?.ownsRuns == true
    }

    private init() {
        dedupIDs = loadWebhookDedupIDsFromDisk()
    }

    /// Ensures the resident openagents-environment daemon is active to evaluate schedules headlessly.
    /// Does NOT install an authoritative GUI execution timer so tasks survive OpenAgents.app quit
    /// and never double-fire (#14173).
    func start(delegate: CoderDelegate) {
        self.delegate = delegate
        if TestLaunch.active { return }
        DispatchQueue.global(qos: .utility).async {
            _ = CoderWorker.daemon?.ensureDaemon()
        }
        uiRefreshTimer?.invalidate()
        uiRefreshTimer = Timer.scheduledTimer(withTimeInterval: 30, repeats: true) { [weak self] _ in
            self?.onStoreChanged?()
        }
    }

    func stop() {
        uiRefreshTimer?.invalidate()
        uiRefreshTimer = nil
    }

    // MARK: - Durable Task Store (~/.openagents/coder/scheduled-tasks.jsonl)

    func loadTasks() -> [ScheduledTaskRecord] {
        var result: [ScheduledTaskRecord] = []
        var seen = Set<String>()
        let dec = JSONDecoder()

        if let data = try? Data(contentsOf: Self.storeURL),
           let text = String(data: data, encoding: .utf8) {
            for line in text.split(separator: "\n") {
                guard let d = line.data(using: .utf8),
                      let rec = try? dec.decode(ScheduledTaskRecord.self, from: d),
                      !rec.id.isEmpty,
                      Self.isValidCron(rec.cron),
                      seen.insert(rec.id).inserted else { continue }
                result.append(rec)
            }
        }

        // Surface any tasks still residing in the legacy desktop JSON store without duplicating IDs.
        if let legacyData = try? Data(contentsOf: Self.legacyDesktopStoreURL),
           let legacyDoc = try? dec.decode(LegacyDesktopTaskFile.self, from: legacyData) {
            for rec in legacyDoc.tasks where !rec.id.isEmpty && Self.isValidCron(rec.cron) && seen.insert(rec.id).inserted {
                result.append(rec)
            }
        }

        return result
    }

    func saveTasks(_ tasks: [ScheduledTaskRecord]) {
        let dir = Self.storeURL.deletingLastPathComponent()
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let enc = JSONEncoder()
        let lines = tasks.compactMap { t -> String? in
            guard let d = try? enc.encode(t) else { return nil }
            return String(data: d, encoding: .utf8)
        }
        let body = lines.joined(separator: "\n") + (lines.isEmpty ? "" : "\n")
        try? body.write(to: Self.storeURL, atomically: true, encoding: .utf8)
        onStoreChanged?()
    }

    @discardableResult
    func createTask(
        id: String? = nil,
        name: String,
        cron: String,
        folder: String,
        prompt: String,
        model: String = "",
        enabled: Bool = true,
        misfireWindowMin: Int = 15,
        tzOffsetMin: Int = TimeZone.current.secondsFromGMT() / 60,
        overlapPolicy: String = "skip_if_running"
    ) -> ScheduledTaskRecord? {
        let cleanCron = cron.trimmingCharacters(in: .whitespacesAndNewlines)
        let cleanPrompt = prompt.trimmingCharacters(in: .whitespacesAndNewlines)
        guard Self.isValidCron(cleanCron), !cleanPrompt.isEmpty else { return nil }
        let taskId = (id?.trimmingCharacters(in: .whitespacesAndNewlines)).flatMap { $0.isEmpty ? nil : $0 }
            ?? ("sched-" + UUID().uuidString.prefix(8).lowercased())
        let cleanName = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let record = ScheduledTaskRecord(
            id: taskId,
            name: cleanName.isEmpty ? "Scheduled Task" : cleanName,
            cron: cleanCron,
            folder: folder.trimmingCharacters(in: .whitespacesAndNewlines),
            prompt: cleanPrompt,
            model: model.trimmingCharacters(in: .whitespacesAndNewlines),
            enabled: enabled,
            last_run_min: 0,
            run_count: 0,
            misfire_window_min: misfireWindowMin,
            tz_offset_min: tzOffsetMin,
            overlap_policy: overlapPolicy,
            last_run_id: ""
        )
        var tasks = loadTasks()
        if let idx = tasks.firstIndex(where: { $0.id == taskId }) {
            tasks[idx] = record
        } else {
            tasks.append(record)
        }
        saveTasks(tasks)
        return record
    }

    @discardableResult
    func updateTask(
        id: String,
        name: String? = nil,
        cron: String? = nil,
        folder: String? = nil,
        prompt: String? = nil,
        model: String? = nil,
        enabled: Bool? = nil,
        misfireWindowMin: Int? = nil,
        tzOffsetMin: Int? = nil,
        overlapPolicy: String? = nil
    ) -> ScheduledTaskRecord? {
        var tasks = loadTasks()
        guard let idx = tasks.firstIndex(where: { $0.id == id }) else { return nil }
        if let cron {
            let trimmed = cron.trimmingCharacters(in: .whitespacesAndNewlines)
            guard Self.isValidCron(trimmed) else { return nil }
            tasks[idx].cron = trimmed
        }
        if let name, !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            tasks[idx].name = name.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        if let folder { tasks[idx].folder = folder.trimmingCharacters(in: .whitespacesAndNewlines) }
        if let prompt, !prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            tasks[idx].prompt = prompt.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        if let model { tasks[idx].model = model.trimmingCharacters(in: .whitespacesAndNewlines) }
        if let enabled { tasks[idx].enabled = enabled }
        if let misfireWindowMin { tasks[idx].misfire_window_min = max(0, min(1440, misfireWindowMin)) }
        if let tzOffsetMin { tasks[idx].tz_offset_min = max(-720, min(840, tzOffsetMin)) }
        if let overlapPolicy { tasks[idx].overlap_policy = overlapPolicy == "allow" ? "allow" : "skip_if_running" }
        let updated = tasks[idx]
        saveTasks(tasks)
        return updated
    }

    @discardableResult
    func toggleTask(id: String, enabled: Bool? = nil) -> ScheduledTaskRecord? {
        var tasks = loadTasks()
        guard let idx = tasks.firstIndex(where: { $0.id == id }) else { return nil }
        tasks[idx].enabled = enabled ?? !tasks[idx].enabled
        let updated = tasks[idx]
        saveTasks(tasks)
        return updated
    }

    @discardableResult
    func deleteTask(id: String) -> Bool {
        var tasks = loadTasks()
        let before = tasks.count
        tasks.removeAll { $0.id == id }
        guard tasks.count != before else { return false }
        saveTasks(tasks)
        removeTaskFromLegacyStore(id: id)
        return true
    }

    private func removeTaskFromLegacyStore(id: String) {
        let dec = JSONDecoder()
        guard let data = try? Data(contentsOf: Self.legacyDesktopStoreURL),
              var doc = try? dec.decode(LegacyDesktopTaskFile.self, from: data) else { return }
        let before = doc.tasks.count
        doc.tasks.removeAll { $0.id == id }
        guard doc.tasks.count != before else { return }
        if let out = try? JSONEncoder().encode(doc) {
            try? out.write(to: Self.legacyDesktopStoreURL, options: .atomic)
        }
    }

    // MARK: - Durable Run Receipts Ledger (~/.openagents/coder/scheduled-runs.jsonl)

    func loadReceipts(taskID: String? = nil, limit: Int = 100) -> [ScheduledRunReceipt] {
        guard let data = try? Data(contentsOf: Self.receiptsURL),
              let text = String(data: data, encoding: .utf8) else { return [] }
        let dec = JSONDecoder()
        var receipts: [ScheduledRunReceipt] = []
        for line in text.split(separator: "\n") {
            guard let d = line.data(using: .utf8),
                  let r = try? dec.decode(ScheduledRunReceipt.self, from: d) else { continue }
            if let filter = taskID, !filter.isEmpty, r.task_id != filter { continue }
            receipts.append(r)
        }
        let capped = max(1, min(limit, 500))
        return Array(receipts.suffix(capped).reversed())
    }

    func appendReceipt(_ receipt: ScheduledRunReceipt) {
        let dir = Self.receiptsURL.deletingLastPathComponent()
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        guard let data = try? JSONEncoder().encode(receipt),
              var line = String(data: data, encoding: .utf8) else { return }
        line.append("\n")
        if let lineData = line.data(using: .utf8) {
            if FileManager.default.fileExists(atPath: Self.receiptsURL.path),
               let fh = try? FileHandle(forWritingTo: Self.receiptsURL) {
                defer { try? fh.close() }
                fh.seekToEndOfFile()
                fh.write(lineData)
                try? fh.synchronize()
            } else {
                try? lineData.write(to: Self.receiptsURL, options: .atomic)
            }
        }
    }

    func hasReceipt(taskID: String, slotMin: Int) -> Bool {
        loadReceipts(taskID: taskID, limit: 256).contains {
            $0.task_id == taskID && $0.slot_min == slotMin && $0.status != "skipped_running"
        }
    }

    // MARK: - 5-Field Cron Validation & Timezone-Aware Matching (mirrors #authority scheduled.coax)

    static func isValidCron(_ expr: String) -> Bool {
        let parts = expr.split(whereSeparator: { $0 == " " || $0 == "\t" }).map(String.init)
        guard parts.count == 5 else { return false }
        let bounds = [(0, 59), (0, 23), (1, 31), (1, 12), (0, 6)]
        for i in 0..<5 {
            if !fieldMatches(parts[i], lo: bounds[i].0, hi: bounds[i].1, val: bounds[i].0, checkMatch: false) {
                return false
            }
        }
        return true
    }

    static func cronMatches(_ expr: String, date: Date = Date(), tzOffsetMin: Int = 0) -> Bool {
        let parts = expr.split(whereSeparator: { $0 == " " || $0 == "\t" }).map(String.init)
        guard parts.count == 5 else { return false }
        let clampedTz = max(-720, min(840, tzOffsetMin))
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone(secondsFromGMT: clampedTz * 60) ?? TimeZone(secondsFromGMT: 0)!
        let c = cal.dateComponents([.minute, .hour, .day, .month, .weekday], from: date)
        let vals = [c.minute ?? 0, c.hour ?? 0, c.day ?? 1, c.month ?? 1, ((c.weekday ?? 1) - 1) % 7]
        let bounds = [(0, 59), (0, 23), (1, 31), (1, 12), (0, 6)]
        for i in 0..<5 {
            if !fieldMatches(parts[i], lo: bounds[i].0, hi: bounds[i].1, val: vals[i], checkMatch: true) {
                return false
            }
        }
        return true
    }

    private static func fieldMatches(_ field: String, lo: Int, hi: Int, val: Int, checkMatch: Bool) -> Bool {
        let rawParts = field.split(separator: ",", omittingEmptySubsequences: false)
        guard !rawParts.isEmpty else { return false }
        var matched = false
        for rawPart in rawParts {
            let part = String(rawPart)
            guard !part.isEmpty else { return false }
            let slashParts = part.split(separator: "/", maxSplits: 1, omittingEmptySubsequences: false).map(String.init)
            let base = slashParts[0]
            let step: Int
            if slashParts.count == 2 {
                guard let s = Int(slashParts[1]), s > 0 else { return false }
                step = s
            } else {
                step = 1
            }
            let a: Int, b: Int
            if base == "*" {
                a = lo; b = hi
            } else if base.contains("-") {
                let r = base.split(separator: "-", maxSplits: 1, omittingEmptySubsequences: false).compactMap { Int($0) }
                guard r.count == 2, r[0] >= lo, r[1] <= hi, r[0] <= r[1] else { return false }
                a = r[0]; b = r[1]
            } else if let v = Int(base), v >= lo, v <= hi {
                a = v; b = slashParts.count == 2 ? hi : v
            } else {
                return false
            }
            if checkMatch && val >= a && val <= b && (val - a) % step == 0 { matched = true }
        }
        return checkMatch ? matched : true
    }

    // MARK: - Persistent HMAC-SHA256 Webhook Verification & Deduplication (~/.openagents/coder/webhook-dedup.jsonl)

    private func loadWebhookDedupIDsFromDisk() -> [String] {
        guard let data = try? Data(contentsOf: Self.webhookDedupURL),
              let text = String(data: data, encoding: .utf8) else { return [] }
        let dec = JSONDecoder()
        var out: [String] = []
        var seen = Set<String>()
        for line in text.split(separator: "\n") {
            guard let d = line.data(using: .utf8),
                  let entry = try? dec.decode(WebhookDedupEntry.self, from: d),
                  !entry.delivery_id.isEmpty,
                  entry.delivery_id.utf8.count <= 64,
                  seen.insert(entry.delivery_id).inserted else { continue }
            out.append(entry.delivery_id)
            if out.count > dedupCap { out.removeFirst() }
        }
        return out
    }

    private func saveWebhookDedupIDsToDisk(_ ids: [String]) -> Bool {
        let dir = Self.webhookDedupURL.deletingLastPathComponent()
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let enc = JSONEncoder()
        let lines = ids.compactMap { id -> String? in
            guard let d = try? enc.encode(WebhookDedupEntry(delivery_id: id)) else { return nil }
            return String(data: d, encoding: .utf8)
        }
        let body = lines.joined(separator: "\n") + (lines.isEmpty ? "" : "\n")
        do {
            try body.write(to: Self.webhookDedupURL, atomically: true, encoding: .utf8)
            return true
        } catch {
            return false
        }
    }

    func webhookDedupCount() -> Int {
        lock.lock(); defer { lock.unlock() }
        dedupIDs = loadWebhookDedupIDsFromDisk()
        return dedupIDs.count
    }

    func loadWebhookSecret() -> String {
        guard let data = try? Data(contentsOf: Self.webhookSecretURL),
              let text = String(data: data, encoding: .utf8) else { return "" }
        return text.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    func saveWebhookSecret(_ secret: String) {
        let trimmed = secret.trimmingCharacters(in: .whitespacesAndNewlines)
        let dir = Self.webhookSecretURL.deletingLastPathComponent()
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        if trimmed.isEmpty {
            try? FileManager.default.removeItem(at: Self.webhookSecretURL)
            return
        }
        FileManager.default.createFile(
            atPath: Self.webhookSecretURL.path,
            contents: trimmed.data(using: .utf8),
            attributes: [.posixPermissions: 0o600]
        )
    }

    // Constant-time HMAC-SHA256 webhook signature verification + durable JSONL delivery deduplication (#13885, #14173).
    func verifyAndAdmitWebhook(secret: String, deliveryID: String, body: Data, signatureHeader: String) -> Bool {
        guard !secret.isEmpty, !deliveryID.isEmpty, deliveryID.utf8.count <= 64, signatureHeader.hasPrefix("sha256=") else { return false }
        let key = SymmetricKey(data: Data(secret.utf8))
        let mac = HMAC<SHA256>.authenticationCode(for: body, using: key)
        let expected = "sha256=" + mac.map { String(format: "%02x", $0) }.joined()
        let got = signatureHeader.lowercased()
        guard got.utf8.count == expected.utf8.count else { return false }
        var diff: UInt8 = 0
        for (a, b) in zip(got.utf8, expected.utf8) { diff |= (a ^ b) }
        guard diff == 0 else { return false }

        lock.lock(); defer { lock.unlock() }
        dedupIDs = loadWebhookDedupIDsFromDisk()
        if dedupIDs.contains(deliveryID) { return false }
        var next = dedupIDs
        next.append(deliveryID)
        if next.count > dedupCap { next.removeFirst() }
        guard saveWebhookDedupIDsToDisk(next) else { return false }
        dedupIDs = next
        return true
    }

    /// Evaluates tasks only when openagents-environment daemon is NOT running (never double-fires when daemon owns schedules).
    func tick(now: Date = Date()) {
        if isDaemonOwned {
            onStoreChanged?()
            return
        }
        let nowSec = Int(now.timeIntervalSince1970)
        let nowMin = nowSec / 60
        var tasks = loadTasks()
        var changed = false
        for i in tasks.indices {
            let t = tasks[i]
            guard t.enabled, nowMin > 0 else { continue }
            let win = max(0, min(1440, t.misfire_window_min))
            var dueSlot = 0
            var isCatchup = false
            for delta in 0...win {
                let cand = nowMin - delta
                if cand <= 0 || cand <= t.last_run_min { break }
                let candDate = Date(timeIntervalSince1970: TimeInterval(cand * 60))
                if Self.cronMatches(t.cron, date: candDate, tzOffsetMin: t.tz_offset_min) {
                    if !hasReceipt(taskID: t.id, slotMin: cand) {
                        dueSlot = cand
                        isCatchup = delta > 0
                    }
                    break
                }
            }
            guard dueSlot > 0 else { continue }
            let runId = "gui-\(t.id)-\(dueSlot)"
            appendReceipt(ScheduledRunReceipt(
                task_id: t.id,
                slot_min: dueSlot,
                fired_sec: nowSec,
                run_id: runId,
                status: "dispatched",
                trigger: isCatchup ? "catchup" : "cron"
            ))
            tasks[i].last_run_min = dueSlot
            tasks[i].run_count += 1
            tasks[i].last_run_id = runId
            changed = true
            runTaskInDesktop(tasks[i])
        }
        if changed { saveTasks(tasks) }
    }

    func runTaskInDesktop(_ task: ScheduledTaskRecord) {
        if let daemon = CoderWorker.daemon, daemon.isDaemonAvailable {
            daemon.runAutomation(task.id) { [weak self] _ in
                self?.onStoreChanged?()
            }
            return
        }
        DispatchQueue.main.async { [weak self] in
            guard let main = self?.delegate?.main else { return }
            if !task.folder.isEmpty {
                main.setFolder(URL(fileURLWithPath: task.folder), keep: true)
            }
            main.newChat()
            if !task.model.isEmpty {
                _ = cd_pick_model(main.page, task.model)
            }
            if cd_set_text(main.page, task.prompt) != 0 {
                _ = cd_submit(main.page)
            }
            main.wake()
        }
    }

    // MARK: - Scheduled Tasks Management Dialog

    func showScheduledTasksDialog() {
        let tasks = loadTasks()
        let alert = NSAlert()
        alert.alertStyle = .informational
        alert.messageText = "Scheduled Tasks & Automations"
        if tasks.isEmpty {
            alert.informativeText = "No scheduled tasks configured yet.\nStore: \(Self.storeURL.path)\nOwner: \(isDaemonOwned ? "openagents-environment daemon" : "local store")\nClick \"Add Task…\" to create a 5-field cron schedule."
        } else {
            let summary = tasks.map { t in
                "• [\(t.enabled ? "ON" : "PAUSED")] \(t.name) (\(t.cron), catch-up \(t.misfire_window_min)m) — runs: \(t.run_count)\n  Prompt: \(t.prompt.prefix(72))"
            }.joined(separator: "\n")
            alert.informativeText = summary
        }
        alert.addButton(withTitle: "Add Task…")
        if !tasks.isEmpty {
            alert.addButton(withTitle: "Run First Now")
            alert.addButton(withTitle: "Toggle First Pause")
        }
        alert.addButton(withTitle: "Close")
        let resp = alert.runModal()
        if resp == .alertFirstButtonReturn {
            showAddTaskDialog()
        } else if !tasks.isEmpty && resp == .alertSecondButtonReturn {
            runTaskInDesktop(tasks[0])
        } else if !tasks.isEmpty && resp == .alertThirdButtonReturn {
            _ = toggleTask(id: tasks[0].id)
        }
    }

    private func showAddTaskDialog() {
        let alert = NSAlert()
        alert.messageText = "New Scheduled Task"
        alert.informativeText = "Enter a name, 5-field cron expression (e.g. \"0 9 * * 1-5\"), and prompt."
        let stack = NSStackView(frame: NSRect(x: 0, y: 0, width: 340, height: 96))
        stack.orientation = .vertical
        stack.spacing = 6
        let nameField = NSTextField(string: "Daily Check")
        nameField.placeholderString = "Task name"
        let cronField = NSTextField(string: "0 9 * * 1-5")
        cronField.placeholderString = "5-field cron (min hour dom month dow)"
        let promptField = NSTextField(string: "")
        promptField.placeholderString = "Prompt to run..."
        stack.addArrangedSubview(nameField)
        stack.addArrangedSubview(cronField)
        stack.addArrangedSubview(promptField)
        alert.accessoryView = stack
        alert.addButton(withTitle: "Save")
        alert.addButton(withTitle: "Cancel")
        guard alert.runModal() == .alertFirstButtonReturn else { return }
        let cron = cronField.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
        let prompt = promptField.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
        let folder = delegate?.main?.run.folder.path ?? NSHomeDirectory()
        _ = createTask(
            name: nameField.stringValue.isEmpty ? "Scheduled Task" : nameField.stringValue,
            cron: cron,
            folder: folder,
            prompt: prompt
        )
    }

    // MARK: - Unified "Update Everything" Dialog (#13885)

    func showUpdateEverythingDialog() {
        let running = delegate?.main?.runningCount ?? 0
        let agyVer = probeVersion("agy", arg: "--version")
        let claudeVer = probeVersion("claude", arg: "--version")
        let codexVer = probeVersion("codex", arg: "--version")
        let deskVer = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "1.0.0"

        let alert = NSAlert()
        alert.alertStyle = .informational
        alert.messageText = "Update Everything"
        alert.informativeText = """
        OpenAgents Desktop: v\(deskVer) (\(running > 0 ? "deferred: \(running) active session(s)" : "ready to check"))
        Antigravity CLI (agy): \(agyVer.isEmpty ? "not installed" : agyVer) (managed atomic switch via ~/.openagents/runtimes/agy)
        Claude Code CLI: \(claudeVer.isEmpty ? "not installed" : claudeVer)
        Codex CLI: \(codexVer.isEmpty ? "not installed" : codexVer)
        """
        alert.addButton(withTitle: "Check Desktop Updates")
        alert.addButton(withTitle: "Close")
        if alert.runModal() == .alertFirstButtonReturn {
            delegate?.main?.openSettings(4, row: "set.update")
            delegate?.main?.checkForUpdates()
        }
    }

    private func probeVersion(_ prog: String, arg: String) -> String {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/usr/bin/env")
        p.arguments = [prog, arg]
        let pipe = Pipe()
        p.standardOutput = pipe
        p.standardError = FileHandle.nullDevice
        do {
            try p.run()
            p.waitUntilExit()
            guard p.terminationStatus == 0 else { return "" }
            let data = pipe.fileHandleForReading.readDataToEndOfFile()
            return String(data: data, encoding: .utf8)?.split(separator: "\n").first.map(String.init) ?? ""
        } catch {
            return ""
        }
    }
}
