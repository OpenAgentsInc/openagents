// Firm reason: 6 (Standalone macOS UsageSummary service powering @effect/ui usage.* RPCs without legacy Coax window dependencies; strictly USD credits & spend only; GitHub #14178).
import Foundation

enum DesktopUsageService {
    private static let staleMs: Int64 = 900_000

    private static var homeURL: URL { FileManager.default.homeDirectoryForCurrentUser }

    /// Builds a `UsageSummary` dictionary matching `openagents.com/src/shared/usage.ts` (USD only — never emits sats/Bitcoin).
    static func buildSummary(activeRuns: Int, includeCloudFetch: Bool) -> [String: Any] {
        let nowMs = Int64(Date().timeIntervalSince1970 * 1000.0)
        let providers = probeLocalProviders(nowMs: nowMs)
        let daily = readLocalDailyUsage()
        let cloud = includeCloudFetch ? fetchCloudUsdUsage() : CloudUsdSummary()

        let todayTokens = max(daily.todayTokens, cloud.todayTokens)
        let todayInput = max(daily.todayInputTokens, cloud.todayInputTokens)
        let todayOutput = max(daily.todayOutputTokens, cloud.todayOutputTokens)
        let todayCached = max(daily.todayCachedTokens, cloud.todayCachedTokens)
        let todayUsdMicros = max(daily.todayUsdMicros, cloud.todayUsdMicros)
        let monthUsdMicros = max(daily.monthUsdMicros, cloud.monthUsdMicros)

        return [
            "updatedAtMs": nowMs,
            "source": "desktop",
            "todayTokens": todayTokens,
            "todayInputTokens": todayInput,
            "todayOutputTokens": todayOutput,
            "todayCachedTokens": todayCached,
            "todayUsdMicros": todayUsdMicros,
            "monthUsdMicros": monthUsdMicros,
            "usdCreditsMicros": cloud.usdCreditsMicros,
            "activeRuns": activeRuns,
            "activeSessionContextPct": 0,
            "providers": providers
        ]
    }

    private struct LocalDailyTotals {
        var todayTokens: Int64 = 0
        var todayInputTokens: Int64 = 0
        var todayOutputTokens: Int64 = 0
        var todayCachedTokens: Int64 = 0
        var todayUsdMicros: Int64 = 0
        var monthUsdMicros: Int64 = 0
    }

    private struct CloudUsdSummary {
        var todayTokens: Int64 = 0
        var todayInputTokens: Int64 = 0
        var todayOutputTokens: Int64 = 0
        var todayCachedTokens: Int64 = 0
        var todayUsdMicros: Int64 = 0
        var monthUsdMicros: Int64 = 0
        var usdCreditsMicros: Int64 = 0
    }

    /// Reads `~/.openagents/coder/usage-daily.json` if written by local workers/daemon.
    private static func readLocalDailyUsage() -> LocalDailyTotals {
        var totals = LocalDailyTotals()
        let url = homeURL.appendingPathComponent(".openagents/coder/usage-daily.json")
        guard let data = try? Data(contentsOf: url),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            return totals
        }
        let inTok = (obj["today_input_tokens"] as? NSNumber)?.int64Value ?? (obj["input_tokens"] as? NSNumber)?.int64Value ?? 0
        let outTok = (obj["today_output_tokens"] as? NSNumber)?.int64Value ?? (obj["output_tokens"] as? NSNumber)?.int64Value ?? 0
        let cachedTok = (obj["today_cached_tokens"] as? NSNumber)?.int64Value ?? (obj["cached_tokens"] as? NSNumber)?.int64Value ?? 0
        totals.todayInputTokens = inTok
        totals.todayOutputTokens = outTok
        totals.todayCachedTokens = cachedTok
        totals.todayTokens = (obj["today_tokens"] as? NSNumber)?.int64Value ?? (inTok + outTok)
        totals.todayUsdMicros = (obj["today_usd_micros"] as? NSNumber)?.int64Value ?? 0
        totals.monthUsdMicros = (obj["month_usd_micros"] as? NSNumber)?.int64Value ?? totals.todayUsdMicros
        return totals
    }

    /// Reads cached usage files written by `coder/tui/usage.coax` (`~/.openagents/coder/usage-*.txt`)
    /// without ever reading, logging, or exposing OAuth/API token bytes.
    private static func probeLocalProviders(nowMs: Int64) -> [[String: Any]] {
        let coderDir = homeURL.appendingPathComponent(".openagents/coder", isDirectory: true)
        var results: [[String: Any]] = []

        results.append(readProviderCache(id: "claude-default", providerName: "Claude", kind: "claude", profile: "Default", cacheURL: coderDir.appendingPathComponent("usage-claude.txt"), nowMs: nowMs))
        results.append(readProviderCache(id: "codex-default", providerName: "Codex", kind: "codex", profile: "Default", cacheURL: coderDir.appendingPathComponent("usage-codex.txt"), nowMs: nowMs))
        results.append(readProviderCache(id: "antigravity-default", providerName: "Antigravity", kind: "antigravity", profile: "Default", cacheURL: coderDir.appendingPathComponent("usage-antigravity.txt"), nowMs: nowMs))

        if let files = try? FileManager.default.contentsOfDirectory(atPath: coderDir.path) {
            for name in files.sorted() where name.hasPrefix("usage-") && name.hasSuffix(".txt") {
                if name == "usage-claude.txt" || name == "usage-codex.txt" || name == "usage-antigravity.txt" { continue }
                let stem = String(name.dropFirst("usage-".count).dropLast(".txt".count))
                guard let dash = stem.firstIndex(of: "-") else { continue }
                let provKey = String(stem[..<dash])
                let prof = String(stem[stem.index(after: dash)...])
                guard !prof.isEmpty else { continue }
                let provName: String
                switch provKey {
                case "claude": provName = "Claude"
                case "codex": provName = "Codex"
                case "antigravity", "agy": provName = "Antigravity"
                default: continue
                }
                results.append(readProviderCache(id: "\(provKey)-\(prof)", providerName: provName, kind: provKey, profile: prof, cacheURL: coderDir.appendingPathComponent(name), nowMs: nowMs))
            }
        }
        return results
    }

    private static func readProviderCache(id: String, providerName: String, kind: String, profile: String, cacheURL: URL, nowMs: Int64) -> [String: Any] {
        if let text = try? String(contentsOf: cacheURL, encoding: .utf8), !text.isEmpty {
            let lines = text.components(separatedBy: .newlines)
            let gotMs = Int64(lines.first?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "") ?? 0
            let plan = lines.count > 1 ? lines[1].trimmingCharacters(in: .whitespacesAndNewlines) : ""
            var windows: [[String: Any]] = []
            var limited = false
            var limitReset: Int64 = 0
            if lines.count > 2 {
                for raw in lines[2...] {
                    let parts = raw.split(separator: " ")
                    guard parts.count >= 3, let bp = Int32(parts[1]), let rs = Int64(parts[2]) else { continue }
                    let clampedBp = max(0, min(10000, bp))
                    let usedPct = Double(clampedBp) / 100.0
                    windows.append([
                        "label": String(parts[0]),
                        "usedPct": usedPct,
                        "resetAtSec": rs
                    ])
                    if clampedBp >= 10000 {
                        limited = true
                        if rs > 0 && (limitReset == 0 || rs < limitReset) { limitReset = rs }
                    }
                }
            }
            if !windows.isEmpty {
                let isStale = gotMs > 0 && nowMs > gotMs && (nowMs - gotMs) > staleMs
                return [
                    "id": id,
                    "provider": providerName,
                    "profile": profile,
                    "plan": plan,
                    "status": isStale ? "stale" : "observed",
                    "limited": limited,
                    "limitResetSec": limitReset,
                    "windows": windows,
                    "note": ""
                ]
            }
        }

        let fm = FileManager.default
        let signedIn: Bool
        let note: String
        switch kind {
        case "claude":
            signedIn = fm.fileExists(atPath: homeURL.appendingPathComponent(".claude/.credentials.json").path) || CoderWorker.hasClaude
            note = signedIn ? "No cached Claude quota window yet" : "Claude Code is not signed in on this computer"
        case "codex":
            signedIn = fm.fileExists(atPath: homeURL.appendingPathComponent(".codex/auth.json").path)
            note = signedIn ? "No cached Codex quota window yet" : "Codex is not signed in on this computer"
        default:
            let a1 = homeURL.appendingPathComponent(".gemini/antigravity-acp/antigravity-oauth-token").path
            let a2 = homeURL.appendingPathComponent(".gemini/antigravity/antigravity-oauth-token").path
            signedIn = fm.fileExists(atPath: a1) || fm.fileExists(atPath: a2)
            note = signedIn ? "No cached Antigravity quota window yet" : "Antigravity is not signed in on this computer"
        }
        return [
            "id": id,
            "provider": providerName,
            "profile": profile,
            "plan": "",
            "status": signedIn ? "unavailable" : "signed_out",
            "limited": false,
            "limitResetSec": 0,
            "windows": [],
            "note": note
        ]
    }

    private static func fetchCloudUsdUsage() -> CloudUsdSummary {
        var out = CloudUsdSummary()
        let origin = MacAccount.origin
        guard let tok = MacAccount.shared.store.load()?.access, !tok.isEmpty,
              let url = URL(string: origin + "/api/v1/inference/usage") else { return out }
        var req = URLRequest(url: url, timeoutInterval: 4.0)
        req.httpMethod = "GET"
        req.setValue("Bearer \(tok)", forHTTPHeaderField: "Authorization")
        let sem = DispatchSemaphore(value: 0)
        URLSession.shared.dataTask(with: req) { data, resp, _ in
            defer { sem.signal() }
            guard let http = resp as? HTTPURLResponse, http.statusCode == 200,
                  let data,
                  let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return }
            let today = obj["today"] as? [String: Any] ?? [:]
            let total = obj["total"] as? [String: Any] ?? [:]
            out.todayUsdMicros = (today["usd_micros"] as? NSNumber)?.int64Value ?? 0
            out.monthUsdMicros = (total["usd_micros"] as? NSNumber)?.int64Value ?? out.todayUsdMicros
            out.usdCreditsMicros = (obj["promo_usd_micros"] as? NSNumber)?.int64Value ?? (obj["usd_credits_micros"] as? NSNumber)?.int64Value ?? 0
            out.todayInputTokens = (today["in_tokens"] as? NSNumber)?.int64Value ?? 0
            out.todayCachedTokens = (today["cached_in_tokens"] as? NSNumber)?.int64Value ?? 0
            out.todayOutputTokens = (today["out_tokens"] as? NSNumber)?.int64Value ?? 0
            out.todayTokens = out.todayInputTokens + out.todayOutputTokens
        }.resume()
        _ = sem.wait(timeout: .now() + 4.5)
        return out
    }
}
