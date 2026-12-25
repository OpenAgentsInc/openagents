import Foundation
#if canImport(FoundationModels)
import FoundationModels
#endif

/// Optional In-Process Apple `FoundationModels` Recap Coordinator (`#15055`, `SPEC.md` §2.3.B).
///
/// Strictly gated by `#authority` `apple-fm-inproc.coax` (`pmc_afmi_admit_op` &
/// `pmc_afmi_admit_recap_request`):
///   - Admits ONLY `op == "generate"` (and `op == "availability"`).
///   - Hard-rejects (`non_gate_law_violation`) any safety gate, approval gate, routing,
///     classification, or calibration request.
///   - Zero private `AppleNeuralEngine.framework` symbols; uses public `FoundationModels`
///     when available on iOS/macOS 26+ and clean extractive fallback otherwise.
final class AppleFmRecapHost: @unchecked Sendable {
    static let contractId = "oa.psionic.apple-fm-inproc.v1"

    enum RecapError: Error, LocalizedError {
        case nonGateLawViolation(String)
        case invalidPromptOrThermal
        case unavailable

        var errorDescription: String? {
            switch self {
            case .nonGateLawViolation(let op):
                return "AppleFmRecapHost strictly forbids non-generate op '\(op)'."
            case .invalidPromptOrThermal:
                return "AppleFmRecapHost refused empty/oversized prompt or elevated thermal state."
            case .unavailable:
                return "Apple FoundationModels is unavailable on this device."
            }
        }
    }

    static let admittedKinds: Set<String> = [
        "", "recap", "thread_recap", "status_recap",
        "diff_recap", "notification_digest", "handoff_summary"
    ]

    static func admitKind(_ kind: String?) -> Bool {
        guard let kind else { return true }
        let normalized = kind.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard admittedKinds.contains(normalized) else { return false }
        return normalized.withCString { pmc_afmi_admit_kind($0) }
    }

    static func currentThermalCode() -> Int32 {
        switch ProcessInfo.processInfo.thermalState {
        case .nominal: return 0
        case .fair: return 1
        case .serious: return 2
        case .critical: return 3
        @unknown default: return 1
        }
    }

    static func admitRequest(
        op: String,
        kind: String? = nil,
        prompt: String = "",
        thermalOverride: Int32? = nil
    ) -> Bool {
        if !admitKind(kind) {
            return false
        }
        let opAdmitted = op.withCString { pmc_afmi_admit_op($0) }
        if !opAdmitted {
            return false
        }
        let thermal = thermalOverride ?? currentThermalCode()
        let utf8Count = Int64(prompt.trimmingCharacters(in: .whitespacesAndNewlines).utf8.count)
        return op.withCString { pmc_afmi_admit_recap_request($0, utf8Count, thermal) }
    }

    func isFoundationModelsAvailable() -> Bool {
        guard Self.admitRequest(op: "availability") else { return false }
        #if canImport(FoundationModels)
        if #available(iOS 26.0, *) {
            return SystemLanguageModel.default.isAvailable
        }
        #endif
        return false
    }

    func generateRecap(
        op: String = "generate",
        kind: String? = nil,
        instructions: String = "Summarize the coding thread concisely in one short plain sentence.",
        prompt: String,
        maxTokens: Int64 = 96,
        thermalOverride: Int32? = nil
    ) async throws -> [String: Any] {
        if !Self.admitKind(kind) {
            throw RecapError.nonGateLawViolation(kind ?? "invalid_kind")
        }
        let opOk = op.withCString { pmc_afmi_admit_op($0) }
        if !opOk || op != "generate" {
            throw RecapError.nonGateLawViolation(op)
        }

        let trimmed = prompt.trimmingCharacters(in: .whitespacesAndNewlines)
        let thermal = thermalOverride ?? Self.currentThermalCode()
        let reqOk = op.withCString {
            pmc_afmi_admit_recap_request($0, Int64(trimmed.utf8.count), thermal)
        }
        if !reqOk {
            throw RecapError.invalidPromptOrThermal
        }

        let clampedTokens = pmc_afmi_clamp_recap_tokens(maxTokens)

        #if canImport(FoundationModels)
        if #available(iOS 26.0, *), SystemLanguageModel.default.isAvailable {
            do {
                let session = LanguageModelSession(instructions: instructions)
                let genOptions = GenerationOptions(maximumResponseTokens: Int(clampedTokens))
                let response = try await session.respond(to: trimmed, options: genOptions)
                let text = response.content.trimmingCharacters(in: .whitespacesAndNewlines)
                if !text.isEmpty {
                    return [
                        "schema": Self.contractId,
                        "ok": true,
                        "source": "foundation_models",
                        "kind": kind ?? "thread_recap",
                        "text": text,
                        "recap": text,
                        "elapsedMs": 1.0,
                        "maxTokens": clampedTokens
                    ]
                }
            } catch {
                // Fall through cleanly to deterministic extractive recap when model assets aren't staged on Simulator
            }
        }
        #endif

        let collapsed = trimmed.replacingOccurrences(
            of: "\\s+",
            with: " ",
            options: .regularExpression
        )
        let extractive = collapsed.count <= 160 ? collapsed : String(collapsed.prefix(159)) + "…"
        return [
            "schema": Self.contractId,
            "ok": true,
            "source": "extractive_fallback",
            "kind": kind ?? "thread_recap",
            "text": extractive,
            "recap": extractive,
            "elapsedMs": 0.5,
            "maxTokens": clampedTokens
        ]
    }
}
