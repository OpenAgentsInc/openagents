internal import CommonCrypto
internal import Foundation
internal import Metal
internal import NitroModules
internal import OADragoonCore
internal import OAZealotCore
#if canImport(FoundationModels)
internal import FoundationModels
#endif

final class HybridOALocalAI: HybridOALocalAISpec {
  private static let recapSchema = "oa-apple-fm-recap"
  private static let recapInstructions =
    "Summarize the coding thread concisely in one short plain sentence."
  private static let titleInstructions =
    "Write a concise 3 to 6 word plain title for this coding prompt. No quotes or trailing punctuation."
  private static let admittedRecapKinds: Set<String> = [
    "", "recap", "thread_recap", "status_recap",
    "diff_recap", "notification_digest", "handoff_summary",
  ]
  private static let zealotExpectedBytes: Int64 = 95_171_520
  private static let dragoonExpectedBytes: Int64 = 305_292_864
  private static let qwen3ExpectedBytes: Int64 = 1_056_782_912
  private static let mandatoryReserveBytes: Int64 = 268_435_456  // 256 MiB (Coalesce §3.4)
  private static let defaultKvBytesPerToken: Int64 = 16_384      // 16 KiB/tok
  private static let defaultMinCtxTokens: Int64 = 1_024
  private static let maxBgDrainCapMs: Double = 150.0

  private let inferenceQueue = DispatchQueue(
    label: "com.openagents.app.localai.inference",
    qos: .userInitiated
  )

  private static func currentThermalCode() -> Int32 {
    switch ProcessInfo.processInfo.thermalState {
    case .nominal: return 0
    case .fair: return 1
    case .serious: return 2
    case .critical: return 3
    @unknown default: return 1
    }
  }

  private static func isFoundationModelsAvailableInternal() -> Bool {
    let opAllowed = "availability".withCString { pmc_afmi_admit_op($0) }
    guard opAllowed else { return false }
    #if canImport(FoundationModels)
    if #available(iOS 26.0, macOS 26.0, *) {
      return SystemLanguageModel.default.isAvailable
    }
    #endif
    return false
  }

  private static func encodeJson(_ object: [String: Any]) -> String {
    guard
      JSONSerialization.isValidJSONObject(object),
      let data = try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]),
      let text = String(data: data, encoding: .utf8)
    else {
      return "{\"ok\":false,\"reason\":\"json_encode_failed\"}"
    }
    return text
  }

  private static func modelsDirectoryURL() -> URL {
    let fm = FileManager.default
    let docs =
      fm.urls(for: .documentDirectory, in: .userDomainMask).first
      ?? URL(fileURLWithPath: NSTemporaryDirectory(), isDirectory: true)
    return docs.appendingPathComponent("models", isDirectory: true)
  }

  private static func appSupportModelsDirectoryURL() -> URL? {
    guard
      let appSupport = FileManager.default.urls(
        for: .applicationSupportDirectory, in: .userDomainMask
      ).first
    else {
      return nil
    }
    return appSupport.appendingPathComponent("OpenAgentsModels", isDirectory: true)
  }

  private static func scanFiles(in root: URL) -> [(name: String, path: String, bytes: Int64)] {
    let fm = FileManager.default
    guard fm.fileExists(atPath: root.path) else { return [] }
    guard
      let enumerator = fm.enumerator(
        at: root,
        includingPropertiesForKeys: [.isRegularFileKey, .fileSizeKey],
        options: [.skipsHiddenFiles]
      )
    else {
      return []
    }
    var results: [(name: String, path: String, bytes: Int64)] = []
    for case let url as URL in enumerator {
      guard
        let values = try? url.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey]),
        values.isRegularFile == true
      else {
        continue
      }
      let size = Int64(values.fileSize ?? 0)
      results.append((name: url.lastPathComponent, path: url.path, bytes: size))
    }
    results.sort { $0.path < $1.path }
    return results
  }

  private static func constantTimeHexEqual(_ a: String, _ b: String) -> Bool {
    let aBytes = Array(a.utf8)
    let bBytes = Array(b.utf8)
    guard aBytes.count == bBytes.count, !aBytes.isEmpty else { return false }
    var diff: UInt8 = 0
    for i in 0..<aBytes.count {
      diff |= aBytes[i] ^ bBytes[i]
    }
    return diff == 0
  }

  private static func computeFileSha256(path: String) -> (sha256: String, sizeBytes: Int64)? {
    guard let handle = FileHandle(forReadingAtPath: path) else { return nil }
    defer { try? handle.close() }
    var ctx = CC_SHA256_CTX()
    CC_SHA256_Init(&ctx)
    var totalBytes: Int64 = 0
    let chunkSize = 65_536
    while true {
      let chunk = autoreleasepool { () -> Data in
        (try? handle.read(upToCount: chunkSize)) ?? Data()
      }
      if chunk.isEmpty { break }
      totalBytes += Int64(chunk.count)
      chunk.withUnsafeBytes { rawBuf in
        if let base = rawBuf.baseAddress {
          CC_SHA256_Update(&ctx, base, CC_LONG(chunk.count))
        }
      }
    }
    var digest = [UInt8](repeating: 0, count: Int(CC_SHA256_DIGEST_LENGTH))
    CC_SHA256_Final(&digest, &ctx)
    let hex = digest.map { String(format: "%02x", $0) }.joined()
    return (hex, totalBytes)
  }

  private static func deterministicCleanDictation(_ raw: String) -> String {
    let collapsed = raw.replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
      .trimmingCharacters(in: .whitespacesAndNewlines)
    guard !collapsed.isEmpty else { return "" }
    let fillers: Set<String> = ["um", "uh", "erm", "hmm", "uhh", "umm"]
    let tokens = collapsed.split(separator: " ").map(String.init)
    var cleaned: [String] = []
    var prevLower = ""
    for token in tokens {
      let stripped = token.trimmingCharacters(in: .punctuationCharacters).lowercased()
      if fillers.contains(stripped) { continue }
      if !stripped.isEmpty && stripped == prevLower { continue }
      cleaned.append(token)
      prevLower = stripped
    }
    var joined = cleaned.joined(separator: " ")
    if let first = joined.first {
      joined = first.uppercased() + joined.dropFirst()
    }
    if let last = joined.last, ![".", "!", "?", ":", ";"].contains(last) {
      joined.append(".")
    }
    return joined
  }

  private static func deterministicTitle(_ firstPrompt: String) -> String {
    let collapsed = firstPrompt.replacingOccurrences(
      of: "\\s+",
      with: " ",
      options: .regularExpression
    ).trimmingCharacters(in: .whitespacesAndNewlines)
    guard !collapsed.isEmpty else { return "New session" }
    let words = collapsed.split(separator: " ").prefix(6).map(String.init)
    var title = words.joined(separator: " ")
    if title.count > 48 {
      title = String(title.prefix(47)).trimmingCharacters(in: .whitespaces) + "\u{2026}"
    }
    return title
  }

  // MARK: - Phase 1: Zero-download Apple FoundationModels

  func isAppleFoundationModelsAvailable() throws -> Bool {
    return Self.isFoundationModelsAvailableInternal()
  }

  func summarizeThreadLocally(transcriptText: String) throws -> any Promise<String> {
    return try generateAppleFmRecapInternal(
      kind: "thread_recap",
      prompt: transcriptText,
      maxTokens: 96,
      instructions: Self.recapInstructions,
      isTitle: false
    )
  }

  func generateTitleLocally(firstPrompt: String) throws -> any Promise<String> {
    return try generateAppleFmRecapInternal(
      kind: "recap",
      prompt: firstPrompt,
      maxTokens: 24,
      instructions: Self.titleInstructions,
      isTitle: true
    )
  }

  func generateAppleFmRecapJson(
    kind: String,
    prompt: String,
    maxTokens: Double
  ) throws -> any Promise<String> {
    return try generateAppleFmRecapInternal(
      kind: kind,
      prompt: prompt,
      maxTokens: maxTokens,
      instructions: Self.recapInstructions,
      isTitle: false
    )
  }

  private func generateAppleFmRecapInternal(
    kind: String,
    prompt: String,
    maxTokens: Double,
    instructions: String,
    isTitle: Bool
  ) throws -> any Promise<String> {
    let normalizedKind = kind.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    let trimmedPrompt = prompt.trimmingCharacters(in: .whitespacesAndNewlines)
    let requestedTokens = Int64(maxTokens > 0 ? maxTokens : 96)

    return .async {
      let kindAllowed =
        Self.admittedRecapKinds.contains(normalizedKind)
        && normalizedKind.withCString { pmc_afmi_admit_kind($0) }
      guard kindAllowed else {
        return Self.encodeJson([
          "schema": Self.recapSchema,
          "ok": false,
          "engine": "refused",
          "reason": "non_gate_law_violation",
          "kind": normalizedKind,
        ])
      }

      let opAllowed = "generate".withCString { pmc_afmi_admit_op($0) }
      guard opAllowed else {
        return Self.encodeJson([
          "schema": Self.recapSchema,
          "ok": false,
          "engine": "refused",
          "reason": "non_gate_law_violation",
          "op": "generate",
        ])
      }

      let thermal = Self.currentThermalCode()
      pmc_zealot_set_thermal_state(thermal)
      let reqAllowed = "generate".withCString {
        pmc_afmi_admit_recap_request($0, Int64(trimmedPrompt.utf8.count), thermal)
      }
      guard reqAllowed else {
        return Self.encodeJson([
          "schema": Self.recapSchema,
          "ok": false,
          "engine": "refused",
          "reason": "invalid_prompt_or_thermal",
          "thermalState": Int(thermal),
        ])
      }

      let clampedTokens = pmc_afmi_clamp_recap_tokens(requestedTokens)
      let effectiveKind = normalizedKind.isEmpty ? "thread_recap" : normalizedKind
      let started = ProcessInfo.processInfo.systemUptime

      #if canImport(FoundationModels)
      if #available(iOS 26.0, macOS 26.0, *), SystemLanguageModel.default.isAvailable {
        do {
          let session = LanguageModelSession(instructions: instructions)
          let options = GenerationOptions(maximumResponseTokens: Int(clampedTokens))
          let response = try await session.respond(to: trimmedPrompt, options: options)
          let text = response.content.trimmingCharacters(in: .whitespacesAndNewlines)
          if !text.isEmpty {
            let elapsedMs = (ProcessInfo.processInfo.systemUptime - started) * 1000.0
            return Self.encodeJson([
              "schema": Self.recapSchema,
              "ok": true,
              "engine": "apple_foundation_models",
              "source": "foundation_models",
              "kind": effectiveKind,
              "text": text,
              "recap": text,
              "elapsedMs": elapsedMs,
              "clampedTokens": clampedTokens,
              "maxTokens": clampedTokens,
            ])
          }
        } catch {
          // Fall through cleanly to deterministic extractive fallback if assets are unavailable.
        }
      }
      #endif

      let fallbackText: String
      if isTitle {
        fallbackText = Self.deterministicTitle(trimmedPrompt)
      } else {
        let collapsed = trimmedPrompt.replacingOccurrences(
          of: "\\s+",
          with: " ",
          options: .regularExpression
        )
        fallbackText =
          collapsed.count <= 160 ? collapsed : String(collapsed.prefix(159)) + "\u{2026}"
      }
      let elapsedMs = (ProcessInfo.processInfo.systemUptime - started) * 1000.0
      return Self.encodeJson([
        "schema": Self.recapSchema,
        "ok": true,
        "engine": "extractive_fallback",
        "source": "extractive_fallback",
        "kind": effectiveKind,
        "text": fallbackText,
        "recap": fallbackText,
        "elapsedMs": elapsedMs,
        "clampedTokens": clampedTokens,
        "maxTokens": clampedTokens,
      ])
    }
  }

  // MARK: - Phase 2: Hardware Admission (#authority mobile-hw-policy.coax)

  func checkHardwareAdmission(
    modelBytes: Double,
    thermalState: Double,
    freeRamBytes: Double
  ) throws -> String {
    let effectiveThermal: Int32 =
      thermalState >= 0 ? Int32(thermalState) : Self.currentThermalCode()
    pmc_zealot_set_thermal_state(effectiveThermal)

    let effectiveAvailRam: Int64 =
      freeRamBytes > 0 ? Int64(freeRamBytes) : pmc_zealot_sample_avail_headroom_bytes()
    let modelSize = Int64(modelBytes)
    let workingSetCeiling: Int64 =
      modelSize > 0
      ? modelSize + Self.mandatoryReserveBytes + (Self.defaultKvBytesPerToken * Self.defaultMinCtxTokens * 4)
      : 0
    let sampledDirty = freeRamBytes > 0 ? Int64(0) : pmc_zealot_sample_dirty_rss_bytes()
    let plannedBaseDirty = modelSize > 0 ? sampledDirty + modelSize : -1

    var budgetBytes: Int64 = 0
    var maxSafeCtx: Int64 = 0
    var escalateTierCode: UInt8 = 1

    let verdictCode = pmc_mhp_admit_model_load(
      effectiveAvailRam,
      workingSetCeiling,
      plannedBaseDirty,
      Self.defaultKvBytesPerToken,
      Self.defaultMinCtxTokens,
      Self.mandatoryReserveBytes,
      effectiveThermal,
      &budgetBytes,
      &maxSafeCtx,
      &escalateTierCode
    )

    let verdict: String
    switch verdictCode {
    case 0: verdict = "admitted"
    case 1: verdict = "refused_headroom"
    case 2: verdict = "refused_thermal"
    default: verdict = "bad_input"
    }

    let escalateTier: String
    switch escalateTierCode {
    case 0: escalateTier = "LocalOnDevice"
    case 1: escalateTier = "PairedHost"
    default: escalateTier = "OpenAgentsCloud"
    }

    return Self.encodeJson([
      "admitted": verdictCode == 0,
      "verdictCode": Int(verdictCode),
      "verdict": verdict,
      "budgetBytes": budgetBytes,
      "maxSafeCtx": maxSafeCtx,
      "escalateTier": Int(escalateTierCode),
      "escalateTierLabel": escalateTier,
      "maxBgDrainMs": pmc_mhp_max_bg_drain_ms(),
      "thermalState": Int(effectiveThermal),
      "freeRamBytes": effectiveAvailRam,
    ])
  }

  // MARK: - Local Models Inventory & SHA-256 Verification

  func getInstalledLocalModels() throws -> String {
    let primaryDir = Self.modelsDirectoryURL()
    var files = Self.scanFiles(in: primaryDir)
    if let secondaryDir = Self.appSupportModelsDirectoryURL() {
      let existingPaths = Set(files.map(\.path))
      for entry in Self.scanFiles(in: secondaryDir) where !existingPaths.contains(entry.path) {
        files.append(entry)
      }
    }

    var zealotFiles: [[String: Any]] = []
    var dragoonFiles: [[String: Any]] = []
    var qwen3Files: [[String: Any]] = []
    var cartridgeFiles: [[String: Any]] = []
    var zq8Entry: (path: String, bytes: Int64)? = nil
    var hasZbpe = false
    var dq8Entry: (path: String, bytes: Int64)? = nil
    var ggufEntry: (path: String, bytes: Int64)? = nil
    var totalBytes: Int64 = 0

    for item in files {
      totalBytes += item.bytes
      let lower = item.name.lowercased()
      let record: [String: Any] = [
        "name": item.name,
        "path": item.path,
        "bytes": item.bytes,
      ]
      if lower.hasSuffix(".zq8") {
        if zq8Entry == nil { zq8Entry = (item.path, item.bytes) }
        zealotFiles.append(record)
      } else if lower.hasSuffix(".zbpe") {
        hasZbpe = true
        zealotFiles.append(record)
      } else if lower == "config.json" && item.path.lowercased().contains("zealot") {
        zealotFiles.append(record)
      } else if lower.hasSuffix(".dq8") {
        if dq8Entry == nil { dq8Entry = (item.path, item.bytes) }
        dragoonFiles.append(record)
      } else if lower.contains("dragoon") && lower.hasSuffix(".json") {
        dragoonFiles.append(record)
      } else if lower.hasSuffix(".gguf") {
        if ggufEntry == nil { ggufEntry = (item.path, item.bytes) }
        qwen3Files.append(record)
      } else if lower.hasSuffix(".zct1") {
        cartridgeFiles.append(record)
      }
    }

    let zealotPin = String(cString: pmc_zealot_expected_zq8_sha256())
    let dragoonPin = String(cString: pmc_zealot_expected_dragoon_dq8_sha256())
    let qwen3Pin = String(cString: pmc_zealot_expected_qwen3_gguf_sha256())
    let zealotInstalled = zq8Entry != nil && hasZbpe
    let dragoonInstalled = dq8Entry != nil && hasZbpe
    let qwen3Installed = ggufEntry != nil
    let zealotLoaded = pmc_zealot_is_loaded()
    let dragoonLoaded = pmc_dragoon_is_loaded()

    var zealotModelEntry: [String: Any] = [
      "id": "zealot-q8",
      "name": "Zealot-Q8",
      "format": "ZQ8V0001",
      "installed": zealotInstalled,
      "loaded": zealotLoaded,
      "pinned": !zealotPin.isEmpty,
      "expectedSha256": zealotPin,
      "expectedBytes": Self.zealotExpectedBytes,
    ]
    if let zq8 = zq8Entry {
      zealotModelEntry["sizeBytes"] = zq8.bytes
      zealotModelEntry["path"] = zq8.path
    }

    var dragoonModelEntry: [String: Any] = [
      "id": "dragoon-compact-300m",
      "name": "Dragoon-Compact-300M",
      "format": "DQ8V0001",
      "installed": dragoonInstalled,
      "loaded": dragoonLoaded,
      "pinned": !dragoonPin.isEmpty,
      "expectedSha256": dragoonPin,
      "expectedBytes": Self.dragoonExpectedBytes,
    ]
    if let dq8 = dq8Entry {
      dragoonModelEntry["sizeBytes"] = dq8.bytes
      dragoonModelEntry["path"] = dq8.path
    }

    var qwen3ModelEntry: [String: Any] = [
      "id": "qwen3-q8",
      "name": "Qwen3-Q8",
      "format": "GGUF",
      "installed": qwen3Installed,
      "loaded": false,
      "pinned": !qwen3Pin.isEmpty,
      "expectedSha256": qwen3Pin,
      "expectedBytes": Self.qwen3ExpectedBytes,
    ]
    if let gguf = ggufEntry {
      qwen3ModelEntry["sizeBytes"] = gguf.bytes
      qwen3ModelEntry["path"] = gguf.path
    }

    return Self.encodeJson([
      "modelsDir": primaryDir.path,
      "models": [zealotModelEntry, dragoonModelEntry, qwen3ModelEntry],
      "zealot": [
        "installed": zealotInstalled,
        "loaded": zealotLoaded,
        "expectedSha256": zealotPin,
        "expectedBytes": Self.zealotExpectedBytes,
        "files": zealotFiles,
      ],
      "dragoon": [
        "installed": dragoonInstalled,
        "loaded": dragoonLoaded,
        "expectedSha256": dragoonPin,
        "expectedBytes": Self.dragoonExpectedBytes,
        "files": dragoonFiles,
      ],
      "qwen3": [
        "installed": qwen3Installed,
        "loaded": false,
        "expectedSha256": qwen3Pin,
        "expectedBytes": Self.qwen3ExpectedBytes,
        "files": qwen3Files,
      ],
      "cartridges": [
        "mountedCount": Int(pmc_zealot_cartridge_count()),
        "files": cartridgeFiles,
      ],
      "totalInstalledBytes": totalBytes,
    ])
  }

  func verifyModelWeightSha256(path: String, expectedSha256: String) throws -> any Promise<String> {
    let cleanPath = path.trimmingCharacters(in: .whitespacesAndNewlines)
    let normalizedExpected = expectedSha256.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    let queue = self.inferenceQueue

    return .async {
      await withCheckedContinuation { continuation in
        queue.async {
          guard normalizedExpected.count == 64 else {
            continuation.resume(
              returning: Self.encodeJson([
                "ok": false,
                "verified": false,
                "path": cleanPath,
                "expectedSha256": normalizedExpected,
                "actualSha256": "",
                "sizeBytes": 0,
                "reason": "invalid_expected_sha256",
              ])
            )
            return
          }

          guard FileManager.default.fileExists(atPath: cleanPath) else {
            continuation.resume(
              returning: Self.encodeJson([
                "ok": false,
                "verified": false,
                "path": cleanPath,
                "expectedSha256": normalizedExpected,
                "actualSha256": "",
                "sizeBytes": 0,
                "reason": "file_not_found",
              ])
            )
            return
          }

          guard let digest = Self.computeFileSha256(path: cleanPath) else {
            continuation.resume(
              returning: Self.encodeJson([
                "ok": false,
                "verified": false,
                "path": cleanPath,
                "expectedSha256": normalizedExpected,
                "actualSha256": "",
                "sizeBytes": 0,
                "reason": "read_failed",
              ])
            )
            return
          }

          let verified = Self.constantTimeHexEqual(digest.sha256, normalizedExpected)
          continuation.resume(
            returning: Self.encodeJson([
              "ok": verified,
              "verified": verified,
              "path": cleanPath,
              "expectedSha256": normalizedExpected,
              "actualSha256": digest.sha256,
              "sizeBytes": digest.sizeBytes,
              "reason": verified ? "verified" : "sha256_mismatch",
            ])
          )
        }
      }
    }
  }

  func removeLocalModel(packId: String) throws -> any Promise<String> {
    let normalized = packId.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    let queue = self.inferenceQueue

    return .async {
      await withCheckedContinuation { continuation in
        queue.async {
          let root = Self.modelsDirectoryURL()
          let files = Self.scanFiles(in: root)
          var removed = 0
          var freed: Int64 = 0

          if normalized == "zealot-q8" {
            pmc_zealot_unload()
          } else if normalized == "dragoon-compact-300m" {
            pmc_dragoon_unload()
          }

          for item in files {
            let lower = item.name.lowercased()
            let matches: Bool
            switch normalized {
            case "zealot-q8":
              matches = lower.hasSuffix(".zq8") || lower.hasSuffix(".zct1") ||
                (lower == "config.json" && item.path.lowercased().contains("zealot"))
            case "dragoon-compact-300m":
              matches = lower.hasSuffix(".dq8") ||
                (lower.contains("dragoon") && lower.hasSuffix(".json"))
            case "qwen3-q8":
              matches = lower.hasSuffix(".gguf")
            default:
              matches = false
            }
            if matches {
              if (try? FileManager.default.removeItem(atPath: item.path)) != nil {
                removed += 1
                freed += item.bytes
              }
            }
          }

          continuation.resume(
            returning: Self.encodeJson([
              "ok": true,
              "packId": normalized,
              "removedFiles": removed,
              "freedBytes": freed,
            ])
          )
        }
      }
    }
  }

  // MARK: - Zealot Dictation Clean Pass

  func cleanDictationLocally(rawText: String) throws -> any Promise<String> {
    let trimmed = rawText.trimmingCharacters(in: .whitespacesAndNewlines)
    let queue = self.inferenceQueue

    return .async {
      await withCheckedContinuation { continuation in
        queue.async {
          let started = ProcessInfo.processInfo.systemUptime
          guard !trimmed.isEmpty else {
            continuation.resume(
              returning: Self.encodeJson([
                "ok": true,
                "engine": "noop",
                "text": "",
                "changed": false,
                "latencyMs": 0.0,
              ])
            )
            return
          }

          let words = trimmed.split(whereSeparator: \.isWhitespace).map(String.init)
          if pmc_zealot_is_loaded(), pmc_zealot_cartridge_count() > 0, !words.isEmpty, words.count <= 256 {
            let utf8Arrays = words.map { Array($0.utf8) }
            let wordLens = utf8Arrays.map { $0.count }
            var outTags = [UInt8](repeating: 0, count: words.count)
            var outProbs = [Int32](repeating: 0, count: words.count)
            var outPunct = [Int32](repeating: 0, count: words.count)
            var outCase = [Int32](repeating: 0, count: words.count)
            var latencyMs: Double = 0.0

            let cStrings = words.map { strdup($0) }
            defer { for p in cStrings { free(p) } }
            let constPtrs: [UnsafePointer<CChar>?] = cStrings.map { UnsafePointer($0) }

            let rc = constPtrs.withUnsafeBufferPointer { ptrBuf in
              wordLens.withUnsafeBufferPointer { lenBuf in
                pmc_zealot_score_dictation_words(
                  ptrBuf.baseAddress,
                  lenBuf.baseAddress,
                  Int32(words.count),
                  &outTags,
                  &outProbs,
                  &outPunct,
                  &outCase,
                  &latencyMs
                )
              }
            }

            if rc == 0 {
              var kept: [String] = []
              for i in 0..<words.count {
                // Tag 0 = KEEP; non-zero CRF delete/filler tags drop word.
                if outTags[i] != 0 { continue }
                var w = words[i]
                switch outCase[i] {
                case 1:
                  if let first = w.first { w = first.uppercased() + w.dropFirst() }
                case 2:
                  w = w.uppercased()
                case 3:
                  w = w.lowercased()
                default:
                  break
                }
                switch outPunct[i] {
                case 1: w.append(".")
                case 2: w.append(",")
                case 3: w.append("?")
                case 4: w.append("!")
                default: break
                }
                kept.append(w)
              }
              let cleaned = kept.joined(separator: " ").trimmingCharacters(in: .whitespacesAndNewlines)
              let finalText = cleaned.isEmpty ? trimmed : cleaned
              continuation.resume(
                returning: Self.encodeJson([
                  "ok": true,
                  "engine": "zealot_q8",
                  "text": finalText,
                  "changed": finalText != trimmed,
                  "latencyMs": latencyMs,
                ])
              )
              return
            }
          }

          let cleaned = Self.deterministicCleanDictation(trimmed)
          let elapsedMs = (ProcessInfo.processInfo.systemUptime - started) * 1000.0
          continuation.resume(
            returning: Self.encodeJson([
              "ok": true,
              "engine": "deterministic_fallback",
              "text": cleaned,
              "changed": cleaned != trimmed,
              "latencyMs": elapsedMs,
            ])
          )
        }
      }
    }
  }

  // MARK: - Dragoon-Compact-300M Tool Output Compaction

  func compactToolOutputLocally(rawOutput: String, maxChars: Double) throws -> any Promise<String> {
    let charLimit = max(64, Int(maxChars > 0 ? maxChars : 1024))
    let requestedTokens = Int32(max(16, min(256, charLimit / 4)))
    let queue = self.inferenceQueue

    return .async {
      await withCheckedContinuation { continuation in
        queue.async {
          guard pmc_dragoon_is_loaded() else {
            continuation.resume(
              returning: Self.encodeJson([
                "ok": false,
                "engine": "unloaded",
                "reason": "dragoon_not_loaded",
              ])
            )
            return
          }

          let outData = Data(rawOutput.utf8)
          var outPtr: UnsafeMutablePointer<CChar>? = nil
          var outLen: Int = 0
          var stats = pmc_dragoon_compact_stats_t()
          var errBuf = [CChar](repeating: 0, count: 512)
          let goal = "Preserve errors, file paths, exit codes, and key facts."

          let rc: Int32 = goal.withCString { goalCStr in
            outData.withUnsafeBytes { rawBuf in
              var emptyByte: CChar = 0
              let base = rawBuf.bindMemory(to: CChar.self).baseAddress
              return withUnsafePointer(to: &emptyByte) { emptyPtr in
                pmc_dragoon_compact(
                  goalCStr,
                  base ?? emptyPtr,
                  outData.count,
                  requestedTokens,
                  0,
                  &outPtr,
                  &outLen,
                  &stats,
                  &errBuf,
                  errBuf.count
                )
              }
            }
          }

          if rc == 0, let ptr = outPtr {
            defer { pmc_dragoon_free_str(ptr) }
            let textData = Data(bytes: ptr, count: outLen)
            var text = String(decoding: textData, as: UTF8.self)
            if text.count > charLimit {
              text = String(text.prefix(charLimit - 1)) + "\u{2026}"
            }
            continuation.resume(
              returning: Self.encodeJson([
                "ok": true,
                "engine": "dragoon_300m",
                "text": text,
                "inputTokens": Int(stats.input_tokens),
                "rawInputTokens": Int(stats.raw_input_tokens),
                "outputTokens": Int(stats.output_tokens),
                "ffnWidth": Int(stats.ffn_width),
                "verbatimAppended": Int(stats.verbatim_appended),
                "hallucinatedDropped": Int(stats.hallucinated_dropped),
                "prefillMs": stats.prefill_ms,
                "decodeMs": stats.decode_ms,
                "totalMs": stats.total_ms,
                "tokensPerSec": stats.tokens_per_sec,
              ])
            )
            return
          }

          if let ptr = outPtr {
            pmc_dragoon_free_str(ptr)
          }
          let errMsg = String(cString: errBuf)
          continuation.resume(
            returning: Self.encodeJson([
              "ok": false,
              "engine": "dragoon_300m",
              "reason": "compact_failed",
              "rc": Int(rc),
              "error": errMsg.isEmpty ? "pmc_dragoon_compact failed" : errMsg,
            ])
          )
        }
      }
    }
  }

  // MARK: - Background GPU Drain (<= 150 ms, 0xdead10cc safe)

  func notifyBackgroundDrain(timeoutMs: Double) throws -> Double {
    let capMs = Double(pmc_mhp_max_bg_drain_ms())
    let hardCap = capMs > 0 ? min(capMs, Self.maxBgDrainCapMs) : Self.maxBgDrainCapMs
    let effectiveWaitMs = timeoutMs > 0 ? min(timeoutMs, hardCap) : hardCap
    return Double(pmc_zealot_notify_background_drain(effectiveWaitMs))
  }

  func notifyForegroundResume() throws {
    pmc_zealot_notify_foreground_resume()
  }

  // MARK: - Supporting Hardware & Diagnostic APIs

  func getHardwareCapabilitiesJson() throws -> String {
    let thermal = Self.currentThermalCode()
    pmc_zealot_set_thermal_state(thermal)

    let zealotLoaded = pmc_zealot_is_loaded()
    let dragoonLoaded = pmc_dragoon_is_loaded()
    let mtlDevice = MTLCreateSystemDefaultDevice()
    let metalAvailable = pmc_zealot_metal_available() || (mtlDevice != nil)
    let deviceName: String
    if zealotLoaded {
      deviceName = String(cString: pmc_zealot_device_name())
    } else if let mtlName = mtlDevice?.name, !mtlName.isEmpty {
      deviceName = mtlName
    } else {
      deviceName = String(cString: pmc_zealot_device_name())
    }

    return Self.encodeJson([
      "platform": "ios",
      "deviceName": deviceName,
      "activeBackendId": String(cString: pmc_zealot_active_backend_id()),
      "preferredBackend": Int(pmc_zealot_get_preferred_backend()),
      "metalAvailable": metalAvailable,
      "vulkanAvailable": pmc_zealot_vulkan_available(),
      "vulkan16BitStorage": pmc_zealot_vulkan_has_16bit_storage(),
      "appleFmAvailable": Self.isFoundationModelsAvailableInternal(),
      "gpuGateOpen": pmc_zealot_gpu_gate_open(),
      "bgDrainCount": pmc_zealot_bg_drain_count(),
      "dirtyRssBytes": pmc_zealot_sample_dirty_rss_bytes(),
      "availHeadroomBytes": pmc_zealot_sample_avail_headroom_bytes(),
      "thermalState": Int(thermal),
      "zealotLoaded": zealotLoaded,
      "dragoonLoaded": dragoonLoaded,
      "mountedCartridgeCount": Int(pmc_zealot_cartridge_count()),
      "maxBgDrainMs": pmc_mhp_max_bg_drain_ms(),
      "expectedPins": [
        "zealotZq8Sha256": String(cString: pmc_zealot_expected_zq8_sha256()),
        "dragoonDq8Sha256": String(cString: pmc_zealot_expected_dragoon_dq8_sha256()),
        "qwen3GgufSha256": String(cString: pmc_zealot_expected_qwen3_gguf_sha256()),
      ],
    ])
  }

  func setPreferredBackend(backend: Double) throws {
    pmc_zealot_set_preferred_backend(Int32(backend))
  }

  func runBgFgDrainStressJson(cycles: Double, maxWaitMs: Double) throws -> any Promise<String> {
    let requestedCycles = Int32(max(1, min(10_000, Int(cycles))))
    let capMs = Double(pmc_mhp_max_bg_drain_ms())
    let hardCap = capMs > 0 ? min(capMs, Self.maxBgDrainCapMs) : Self.maxBgDrainCapMs
    let effectiveWaitMs = maxWaitMs > 0 ? min(maxWaitMs, hardCap) : hardCap
    let queue = self.inferenceQueue

    return .async {
      await withCheckedContinuation { continuation in
        queue.async {
          var maxDrainMs: Double = 0.0
          let rc = pmc_zealot_run_bg_fg_stress(requestedCycles, effectiveWaitMs, &maxDrainMs)
          let ok = rc == 0
          let passed = ok && maxDrainMs <= effectiveWaitMs
          continuation.resume(
            returning: Self.encodeJson([
              "ok": ok,
              "passed": passed,
              "statusCode": Int(rc),
              "rc": Int(rc),
              "cycles": Int(requestedCycles),
              "maxWaitMs": effectiveWaitMs,
              "maxDrainMs": maxDrainMs,
              "maxBgDrainMs": pmc_mhp_max_bg_drain_ms(),
              "bgDrainCount": pmc_zealot_bg_drain_count(),
              "gpuGateOpen": pmc_zealot_gpu_gate_open(),
              "gpuScratchBytes": pmc_zealot_gpu_scratch_bytes(),
            ])
          )
        }
      }
    }
  }

  func listCartridgesJson() throws -> String {
    var outPtr: UnsafeMutablePointer<CChar>? = nil
    var outLen: Int = 0
    guard pmc_zealot_list_cartridges_json(&outPtr, &outLen) == 0, let ptr = outPtr else {
      return "{\"ok\":true,\"baseTrunkLoaded\":false,\"cartridgeCount\":0,\"cartridges\":[]}"
    }
    defer { pmc_zealot_free_str(ptr) }
    let data = Data(bytes: ptr, count: outLen)
    return String(decoding: data, as: UTF8.self)
  }

  func probeZealotJson(requestJson: String) throws -> any Promise<String> {
    let queue = self.inferenceQueue
    return .async {
      await withCheckedContinuation { continuation in
        queue.async {
          guard pmc_zealot_is_loaded() else {
            continuation.resume(
              returning: Self.encodeJson([
                "ok": false,
                "reason": "weights_not_loaded",
              ])
            )
            return
          }

          let reqData = Data(requestJson.utf8)
          var outPtr: UnsafeMutablePointer<CChar>? = nil
          var outLen: Int = 0
          var errBuf = [CChar](repeating: 0, count: 512)

          let rc: Int32 = reqData.withUnsafeBytes { rawBuf in
            let base = rawBuf.bindMemory(to: CChar.self).baseAddress
            return pmc_zealot_probe_json(
              base,
              reqData.count,
              &outPtr,
              &outLen,
              &errBuf,
              errBuf.count
            )
          }

          if rc == 0, let ptr = outPtr {
            defer { pmc_zealot_free_str(ptr) }
            let data = Data(bytes: ptr, count: outLen)
            continuation.resume(returning: String(decoding: data, as: UTF8.self))
            return
          }

          if let ptr = outPtr {
            pmc_zealot_free_str(ptr)
          }
          let errMsg = String(cString: errBuf)
          continuation.resume(
            returning: Self.encodeJson([
              "ok": false,
              "reason": "probe_failed",
              "rc": Int(rc),
              "error": errMsg.isEmpty ? "pmc_zealot_probe_json failed" : errMsg,
            ])
          )
        }
      }
    }
  }
}
