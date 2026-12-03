// Firm reason: 6 (iOS OpenAgents Cloud API origin resolver, USD formatting helpers, and Swift wrappers over #authority Coax C ABI in cloud-chat-bridge.h).
import Foundation

enum CloudAPIBase {
    static let defaultProductionOrigin = "https://openagents.com"
    static let defaultConvexOrigin = "https://convex.openagents.com"

    /// Resolves API origin cleanly: OA_API_BASE env -> UserDefaults OA_API_BASE / OAAPIOrigin -> production.
    static var origin: String {
        if let env = ProcessInfo.processInfo.environment["OA_API_BASE"]?.trimmingCharacters(in: .whitespacesAndNewlines),
           !env.isEmpty,
           URL(string: env) != nil {
            return stripTrailingSlash(env)
        }
        if let ud = UserDefaults.standard.string(forKey: "OA_API_BASE")?.trimmingCharacters(in: .whitespacesAndNewlines),
           !ud.isEmpty,
           URL(string: ud) != nil {
            return stripTrailingSlash(ud)
        }
        #if DEBUG
        if let o = UserDefaults.standard.string(forKey: "OAAPIOrigin")?.trimmingCharacters(in: .whitespacesAndNewlines),
           !o.isEmpty,
           URL(string: o) != nil {
            return stripTrailingSlash(o)
        }
        #endif
        return defaultProductionOrigin
    }

    static func stripTrailingSlash(_ s: String) -> String {
        var out = s
        while out.hasSuffix("/") { out.removeLast() }
        return out
    }
}

struct CloudUsageSnapshot: Codable, Equatable, Sendable {
    static func formatUsd(micros: Int64) -> String {
        let dollars = Double(max(0, micros)) / 1_000_000.0
        if dollars < 0.01 && micros > 0 {
            return String(format: "$%.4f", dollars)
        }
        return String(format: "$%.2f", dollars)
    }

    static func formatTokens(_ count: Int64) -> String {
        if count >= 1_000_000 {
            return String(format: "%.1fM", Double(count) / 1_000_000.0)
        }
        if count >= 1_000 {
            return String(format: "%.1fk", Double(count) / 1_000.0)
        }
        return "\(max(0, count))"
    }
}

/// Pure Swift wrappers over the compiled `#authority` Coax C ABI (`cloud-chat-bridge.h`).
enum CloudCore {
    static let workReadOnly: Int64 = 0
    static let workCodeExec: Int64 = 1

    static func isValidCompute(_ compute: String, costMsat: Int64) -> Bool {
        oa_cc_compute_valid(compute, costMsat)
    }

    static func isCloudToolAllowed(_ tool: String) -> Bool {
        oa_cc_tool_kind_valid(tool)
    }

    static func webToolsJSON() -> String {
        var buf = [UInt8](repeating: 0, count: 8192)
        let n = oa_cc_web_tools_json(&buf, Int64(buf.count))
        guard n > 0 else { return "[]" }
        return String(decoding: buf[0..<Int(n)], as: UTF8.self)
    }

    static func webToolsObjects() -> [[String: Any]] {
        guard let data = webToolsJSON().data(using: .utf8),
              let arr = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]] else {
            return []
        }
        return arr
    }

    static func classifyPrompt(_ prompt: String) -> Int64 {
        oa_cc_classify_prompt(prompt)
    }

    static func encodeSubmit(
        operation: String,
        conversation: String,
        revision: Int64,
        project: String = "",
        projectRevision: Int64 = -1,
        prompt: String
    ) -> Data? {
        var buf = [UInt8](repeating: 0, count: 32768)
        let n = oa_cc_submit_write(operation, conversation, revision, project, projectRevision, prompt, &buf, Int64(buf.count))
        guard n > 0 else { return nil }
        return Data(buf[0..<Int(n)])
    }

    static func encodeStop(operation: String, turn: String) -> Data? {
        var buf = [UInt8](repeating: 0, count: 512)
        let n = oa_cc_stop_write(operation, turn, &buf, Int64(buf.count))
        guard n > 0 else { return nil }
        return Data(buf[0..<Int(n)])
    }

    static func encodeMeta(
        operation: String,
        title: String? = nil,
        pinned: Bool? = nil,
        archived: Bool? = nil
    ) -> Data? {
        var buf = [UInt8](repeating: 0, count: 1024)
        let n = oa_cc_meta_write(
            operation,
            title != nil, title ?? "",
            pinned != nil, pinned ?? false,
            archived != nil, archived ?? false,
            &buf, Int64(buf.count)
        )
        guard n > 0 else { return nil }
        return Data(buf[0..<Int(n)])
    }

    static func fullAutoShouldGate(fullAuto: Bool, approvalMode: Bool) -> Bool {
        oa_cc_fa_should_gate(fullAuto, approvalMode)
    }

    static func fullAutoDecidePrompt(fullAuto: Bool, autoAnswerQuestions: Bool, kind: Int64) -> Int64 {
        oa_cc_fa_decide_prompt(fullAuto, autoAnswerQuestions, kind)
    }

    static func voiceDuplexVadStep(state: inout [Int64], rmsBp: Int64, dtMs: Int64) -> Int64 {
        guard state.count >= 7 else { return 0 }
        return state.withUnsafeMutableBufferPointer { buf in
            oa_cc_vd_vad_step(buf.baseAddress, rmsBp, dtMs)
        }
    }

    static func voiceDuplexSanitizeSpeech(_ src: String) -> String {
        var buf = [UInt8](repeating: 0, count: max(256, src.utf8.count + 64))
        let n = oa_cc_vd_sanitize_speech(src, &buf, Int64(buf.count))
        guard n > 0 else { return "" }
        return String(decoding: buf[0..<Int(n)], as: UTF8.self)
    }

    static func voiceDuplexSentenceEnd(_ src: String) -> Int {
        Int(oa_cc_vd_sentence_end(src))
    }
}
