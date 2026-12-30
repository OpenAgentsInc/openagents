internal import Foundation
internal import Metal
internal import NitroModules
internal import PsiDragoonCore
internal import PsiZealotCore
#if canImport(FoundationModels)
internal import FoundationModels
#endif

final class HybridPsiLocalAI: HybridPsiLocalAISpec {
  private static let recapSchema = "psi-apple-fm-recap"
  private static let recapInstructions =
    "Summarize the coding thread concisely in one short plain sentence."
  private static let admittedRecapKinds: Set<String> = [
    "", "recap", "thread_recap", "status_recap",
    "diff_recap", "notification_digest", "handoff_summary",
  ]
  private static let zealotExpectedBytes: Int64 = 95_171_520
  private static let dragoonExpectedBytes: Int64 = 305_292_864
  private static let qwen3ExpectedBytes: Int64 = 1_056_782_912

  private let inferenceQueue = DispatchQueue(
    label: "com.openagents.psionic.localai.inference",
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

  private static func isFoundationModelsAvailable() -> Bool {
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
    return appSupport.appendingPathComponent("PsionicModels", isDirectory: true)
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

  // MARK: - 1. Hardware Capabilities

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

    let payload: [String: Any] = [
      "platform": "ios",
      "deviceName": deviceName,
      "activeBackendId": String(cString: pmc_zealot_active_backend_id()),
      "preferredBackend": Int(pmc_zealot_get_preferred_backend()),
      "metalAvailable": metalAvailable,
      "vulkanAvailable": pmc_zealot_vulkan_available(),
      "vulkan16BitStorage": pmc_zealot_vulkan_has_16bit_storage(),
      "appleFmAvailable": Self.isFoundationModelsAvailable(),
      "gpuGateOpen": pmc_zealot_gpu_gate_open(),
      "bgDrainCount": pmc_zealot_bg_drain_count(),
      "dirtyRssBytes": pmc_zealot_sample_dirty_rss_bytes(),
      "availHeadroomBytes": pmc_zealot_sample_avail_headroom_bytes(),
      "thermalState": Int(thermal),
      "zealotLoaded": zealotLoaded,
      "dragoonLoaded": dragoonLoaded,
      "mountedCartridgeCount": Int(pmc_zealot_cartridge_count()),
      "expectedPins": [
        "zealotZq8Sha256": String(cString: pmc_zealot_expected_zq8_sha256()),
        "dragoonDq8Sha256": String(cString: pmc_zealot_expected_dragoon_dq8_sha256()),
        "qwen3GgufSha256": String(cString: pmc_zealot_expected_qwen3_gguf_sha256()),
      ],
    ]
    return Self.encodeJson(payload)
  }

  // MARK: - 2. Jetsam & Thermal Model Load Admission

  func admitModelLoadJson(
    workingSetBytes: Double,
    kvBytesPerToken: Double,
    requestedCtxTokens: Double,
    reserveBytes: Double
  ) throws -> String {
    let thermal = Self.currentThermalCode()
    pmc_zealot_set_thermal_state(thermal)

    let availHeadroom = pmc_zealot_sample_avail_headroom_bytes()
    let baseDirty = pmc_zealot_sample_dirty_rss_bytes()
    var budgetBytes: Int64 = 0
    var maxSafeCtx: Int64 = 0
    var escalateTierCode: UInt8 = 1

    let verdictCode = pmc_mhp_admit_model_load(
      availHeadroom,
      Int64(workingSetBytes),
      baseDirty,
      Int64(kvBytesPerToken),
      Int64(requestedCtxTokens),
      Int64(reserveBytes),
      thermal,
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
      "verdictCode": Int(verdictCode),
      "verdict": verdict,
      "budgetBytes": budgetBytes,
      "maxSafeCtx": maxSafeCtx,
      "escalateTier": Int(escalateTierCode),
      "escalateTierLabel": escalateTier,
      "maxBgDrainMs": pmc_mhp_max_bg_drain_ms(),
    ])
  }

  // MARK: - 3. Background/Foreground GPU Drain Stress

  func runBgFgDrainStressJson(cycles: Double, maxWaitMs: Double) throws -> any Promise<String> {
    let requestedCycles = Int32(max(1, min(10_000, Int(cycles))))
    let effectiveWaitMs = maxWaitMs > 0 ? maxWaitMs : 150.0
    let queue = self.inferenceQueue

    return .async {
      await withCheckedContinuation { continuation in
        queue.async {
          var maxDrainMs: Double = 0.0
          let rc = pmc_zealot_run_bg_fg_stress(requestedCycles, effectiveWaitMs, &maxDrainMs)
          let ok = rc == 0
          let passed = ok && maxDrainMs <= effectiveWaitMs
          let receipt = Self.encodeJson([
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
          continuation.resume(returning: receipt)
        }
      }
    }
  }

  // MARK: - 4-6. Backend Selection & Background Drain Lifecycle

  func setPreferredBackend(backend: Double) throws {
    pmc_zealot_set_preferred_backend(Int32(backend))
  }

  func notifyBackgroundDrain(maxWaitMs: Double) throws -> Double {
    let waitMs = maxWaitMs > 0 ? maxWaitMs : 150.0
    return Double(pmc_zealot_notify_background_drain(waitMs))
  }

  func notifyForegroundResume() throws {
    pmc_zealot_notify_foreground_resume()
  }

  // MARK: - 7. Local Models Inventory

  func getLocalModelsInventoryJson() throws -> String {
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

  // MARK: - 8. ZCT1 v2 Cartridges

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

  // MARK: - 9. Zealot Multi-Head Probe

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

  // MARK: - 10. #authority Apple FoundationModels Recap

  func generateAppleFmRecapJson(
    kind: String,
    prompt: String,
    maxTokens: Double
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
          let session = LanguageModelSession(instructions: Self.recapInstructions)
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

      let collapsed = trimmedPrompt.replacingOccurrences(
        of: "\\s+",
        with: " ",
        options: .regularExpression
      )
      let extractive =
        collapsed.count <= 160 ? collapsed : String(collapsed.prefix(159)) + "\u{2026}"
      let elapsedMs = (ProcessInfo.processInfo.systemUptime - started) * 1000.0
      return Self.encodeJson([
        "schema": Self.recapSchema,
        "ok": true,
        "engine": "extractive_fallback",
        "source": "extractive_fallback",
        "kind": effectiveKind,
        "text": extractive,
        "recap": extractive,
        "elapsedMs": elapsedMs,
        "clampedTokens": clampedTokens,
        "maxTokens": clampedTokens,
      ])
    }
  }

  // MARK: - 11. Dragoon-Compact-300M Tool Output Compaction

  func compactWithDragoonJson(
    goal: String,
    toolOutput: String,
    maxTokens: Double
  ) throws -> any Promise<String> {
    let requestedTokens = Int32(max(16, min(256, maxTokens > 0 ? Int(maxTokens) : 96)))
    let queue = self.inferenceQueue

    return .async {
      await withCheckedContinuation { continuation in
        queue.async {
          guard pmc_dragoon_is_loaded() else {
            continuation.resume(
              returning: Self.encodeJson([
                "ok": false,
                "reason": "dragoon_not_loaded",
              ])
            )
            return
          }

          let outData = Data(toolOutput.utf8)
          var outPtr: UnsafeMutablePointer<CChar>? = nil
          var outLen: Int = 0
          var stats = pmc_dragoon_compact_stats_t()
          var errBuf = [CChar](repeating: 0, count: 512)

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
            let text = String(decoding: textData, as: UTF8.self)
            continuation.resume(
              returning: Self.encodeJson([
                "ok": true,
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
              "reason": "compact_failed",
              "rc": Int(rc),
              "error": errMsg.isEmpty ? "pmc_dragoon_compact failed" : errMsg,
            ])
          )
        }
      }
    }
  }
}
