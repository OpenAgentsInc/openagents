package com.margelo.nitro.oalocalai

/**
 * JNI bindings to native C11/NEON/Vulkan FeZealotQ8 (`pmc_zealot.c`), `#authority`
 * `mobile-hw-policy` / `apple-fm-inproc` (`zealot_gym_bundle.c`), and Dragoon-Compact-300M
 * (`pmc_dragoon.c` + `dragoon_dq8.c`) compiled into `libNitroUIRuntime.so` / `OALocalAI`.
 */
object OALocalAiBridge {
  val nativeLoaded: Boolean = try {
    System.loadLibrary("NitroUIRuntime")
    true
  } catch (_: UnsatisfiedLinkError) {
    try {
      System.loadLibrary("OALocalAI")
      true
    } catch (_: UnsatisfiedLinkError) {
      false
    }
  }

  data class AdmissionResult(
    val verdictCode: Int,
    val budgetBytes: Long,
    val maxSafeCtx: Long,
    val escalateTierCode: Int,
    val maxBgDrainMs: Long,
  )

  data class BgFgStressResult(
    val rc: Int,
    val maxDrainMs: Double,
    val maxBgDrainMs: Long,
    val bgDrainCount: Long,
    val gpuScratchBytes: Long,
  )

  data class ProbeResult(
    val rc: Int,
    val payloadOrError: String,
  )

  data class DictationScoreResult(
    val rc: Int,
    val tags: IntArray,
    val punct: IntArray,
    val casing: IntArray,
    val latencyMs: Double,
  )

  data class DragoonCompactResult(
    val rc: Int,
    val textOrError: String,
    val inputTokens: Int,
    val rawInputTokens: Int,
    val outputTokens: Int,
    val ffnWidth: Int,
    val verbatimAppended: Int,
    val hallucinatedDropped: Int,
    val prefillMs: Double,
    val decodeMs: Double,
    val totalMs: Double,
    val tokensPerSec: Double,
  )

  @JvmStatic private external fun nativeGetExpectedZq8Sha256(): String
  @JvmStatic private external fun nativeGetExpectedDragoonDq8Sha256(): String
  @JvmStatic private external fun nativeGetExpectedQwen3GgufSha256(): String
  @JvmStatic private external fun nativeGetActiveBackendId(): String
  @JvmStatic private external fun nativeGetDeviceName(): String
  @JvmStatic private external fun nativeGetPreferredBackend(): Int
  @JvmStatic private external fun nativeSetPreferredBackend(backend: Int)
  @JvmStatic private external fun nativeGetThermalState(): Int
  @JvmStatic private external fun nativeSetThermalState(thermalState: Int)
  @JvmStatic private external fun nativeIsMetalAvailable(): Boolean
  @JvmStatic private external fun nativeIsVulkanAvailable(): Boolean
  @JvmStatic private external fun nativeIsVulkan16BitStorageAvailable(): Boolean
  @JvmStatic private external fun nativeIsGpuGateOpen(): Boolean
  @JvmStatic private external fun nativeGetBgDrainCount(): Long
  @JvmStatic private external fun nativeGetGpuScratchBytes(): Long
  @JvmStatic private external fun nativeSampleDirtyRssBytes(): Long
  @JvmStatic private external fun nativeSampleAvailHeadroomBytes(): Long
  @JvmStatic private external fun nativeIsZealotLoaded(): Boolean
  @JvmStatic private external fun nativeIsDragoonLoaded(): Boolean
  @JvmStatic private external fun nativeUnloadZealot()
  @JvmStatic private external fun nativeUnloadDragoon()
  @JvmStatic private external fun nativeGetCartridgeCount(): Int
  @JvmStatic private external fun nativeMaxBgDrainMs(): Long

  @JvmStatic
  private external fun nativeAdmitModelLoad(
    availJetsamBytes: Long,
    workingSetBytes: Long,
    baseDirtyBytes: Long,
    kvBytesPerToken: Long,
    requestedCtxTokens: Long,
    reserveBytes: Long,
    thermalState: Int,
  ): LongArray

  @JvmStatic
  private external fun nativeRunBgFgStress(cycles: Int, maxWaitMs: Double): DoubleArray

  @JvmStatic private external fun nativeNotifyBackgroundDrain(maxWaitMs: Double): Long
  @JvmStatic private external fun nativeNotifyForegroundResume()
  @JvmStatic private external fun nativeListCartridgesJson(): ByteArray

  @JvmStatic
  private external fun nativeProbeZealotJson(reqUtf8: ByteArray, outRc: IntArray): ByteArray

  @JvmStatic
  private external fun nativeScoreDictationWords(
    words: Array<String>,
    outTags: IntArray,
    outPunct: IntArray,
    outCase: IntArray,
    outLatencyMs: DoubleArray,
  ): Int

  @JvmStatic private external fun nativeAfmiAdmitOp(opUtf8: ByteArray): Boolean
  @JvmStatic private external fun nativeAfmiAdmitKind(kindUtf8: ByteArray): Boolean

  @JvmStatic
  private external fun nativeAfmiAdmitRecapRequest(
    opUtf8: ByteArray,
    promptBytes: Long,
    thermalState: Int,
  ): Boolean

  @JvmStatic private external fun nativeAfmiClampRecapTokens(requestedTokens: Long): Long

  @JvmStatic
  private external fun nativeCompactWithDragoon(
    goalUtf8: ByteArray,
    toolOutputUtf8: ByteArray,
    maxTokens: Int,
    outStats: DoubleArray,
  ): ByteArray

  fun expectedZq8Sha256(): String =
    if (nativeLoaded) nativeGetExpectedZq8Sha256()
    else "a7674c0e1f7d33844ad6161131f23ac942355454107e077626edfc9f8b1e7a88"

  fun expectedDragoonDq8Sha256(): String =
    if (nativeLoaded) nativeGetExpectedDragoonDq8Sha256()
    else "b26ae8ceb4103893818bb5c287adf9dd0f89f0046c737e3b416a42ad07843981"

  fun expectedQwen3GgufSha256(): String =
    if (nativeLoaded) nativeGetExpectedQwen3GgufSha256()
    else "c876f159707a4e4f70e045106c69db15bfc935a4981706fd4f65c6e7ea1e81c5"

  fun activeBackendId(): String =
    if (nativeLoaded) nativeGetActiveBackendId() else "unloaded"

  fun deviceName(): String =
    if (nativeLoaded) nativeGetDeviceName() else "Android CPU (unloaded)"

  fun preferredBackend(): Int =
    if (nativeLoaded) nativeGetPreferredBackend() else 0

  fun setPreferredBackend(backend: Int) {
    if (nativeLoaded) nativeSetPreferredBackend(backend)
  }

  fun thermalState(): Int =
    if (nativeLoaded) nativeGetThermalState() else 0

  fun setThermalState(thermalState: Int) {
    if (nativeLoaded) nativeSetThermalState(thermalState)
  }

  fun isMetalAvailable(): Boolean =
    if (nativeLoaded) nativeIsMetalAvailable() else false

  fun isVulkanAvailable(): Boolean =
    if (nativeLoaded) nativeIsVulkanAvailable() else false

  fun isVulkan16BitStorageAvailable(): Boolean =
    if (nativeLoaded) nativeIsVulkan16BitStorageAvailable() else false

  fun isGpuGateOpen(): Boolean =
    if (nativeLoaded) nativeIsGpuGateOpen() else true

  fun bgDrainCount(): Long =
    if (nativeLoaded) nativeGetBgDrainCount() else 0L

  fun gpuScratchBytes(): Long =
    if (nativeLoaded) nativeGetGpuScratchBytes() else 0L

  fun sampleDirtyRssBytes(): Long =
    if (nativeLoaded) nativeSampleDirtyRssBytes() else 0L

  fun sampleAvailHeadroomBytes(): Long =
    if (nativeLoaded) nativeSampleAvailHeadroomBytes() else 0L

  fun isZealotLoaded(): Boolean =
    if (nativeLoaded) nativeIsZealotLoaded() else false

  fun isDragoonLoaded(): Boolean =
    if (nativeLoaded) nativeIsDragoonLoaded() else false

  fun unloadZealot() {
    if (nativeLoaded) nativeUnloadZealot()
  }

  fun unloadDragoon() {
    if (nativeLoaded) nativeUnloadDragoon()
  }

  fun cartridgeCount(): Int =
    if (nativeLoaded) nativeGetCartridgeCount() else 0

  fun maxBgDrainMs(): Long =
    if (nativeLoaded) nativeMaxBgDrainMs() else 150L

  fun admitModelLoad(
    availJetsamBytes: Long,
    workingSetBytes: Long,
    baseDirtyBytes: Long,
    kvBytesPerToken: Long,
    requestedCtxTokens: Long,
    reserveBytes: Long,
    thermalState: Int,
  ): AdmissionResult {
    if (!nativeLoaded) {
      return AdmissionResult(
        verdictCode = 1,
        budgetBytes = 0L,
        maxSafeCtx = 0L,
        escalateTierCode = 1,
        maxBgDrainMs = 150L,
      )
    }
    val raw = nativeAdmitModelLoad(
      availJetsamBytes = availJetsamBytes,
      workingSetBytes = workingSetBytes,
      baseDirtyBytes = baseDirtyBytes,
      kvBytesPerToken = kvBytesPerToken,
      requestedCtxTokens = requestedCtxTokens,
      reserveBytes = reserveBytes,
      thermalState = thermalState,
    )
    return AdmissionResult(
      verdictCode = raw.getOrElse(0) { 3L }.toInt(),
      budgetBytes = raw.getOrElse(1) { 0L },
      maxSafeCtx = raw.getOrElse(2) { 0L },
      escalateTierCode = raw.getOrElse(3) { 1L }.toInt(),
      maxBgDrainMs = raw.getOrElse(4) { 150L },
    )
  }

  fun runBgFgStress(cycles: Int, maxWaitMs: Double): BgFgStressResult {
    if (!nativeLoaded) {
      return BgFgStressResult(
        rc = -1,
        maxDrainMs = 0.0,
        maxBgDrainMs = 150L,
        bgDrainCount = 0L,
        gpuScratchBytes = 0L,
      )
    }
    val raw = nativeRunBgFgStress(cycles, maxWaitMs)
    return BgFgStressResult(
      rc = raw.getOrElse(0) { -1.0 }.toInt(),
      maxDrainMs = raw.getOrElse(1) { 0.0 },
      maxBgDrainMs = raw.getOrElse(2) { 150.0 }.toLong(),
      bgDrainCount = raw.getOrElse(3) { 0.0 }.toLong(),
      gpuScratchBytes = raw.getOrElse(4) { 0.0 }.toLong(),
    )
  }

  fun notifyBackgroundDrain(maxWaitMs: Double): Long =
    if (nativeLoaded) nativeNotifyBackgroundDrain(maxWaitMs) else 0L

  fun notifyForegroundResume() {
    if (nativeLoaded) nativeNotifyForegroundResume()
  }

  fun listCartridgesJson(): String {
    if (!nativeLoaded) {
      return """{"ok":true,"baseTrunkLoaded":false,"cartridgeCount":0,"cartridges":[]}"""
    }
    return String(nativeListCartridgesJson(), Charsets.UTF_8)
  }

  fun probeZealotJson(requestJson: String): ProbeResult {
    if (!nativeLoaded) {
      return ProbeResult(rc = -1, payloadOrError = "native_library_unloaded")
    }
    val rcOut = IntArray(1) { -1 }
    val bytes = nativeProbeZealotJson(requestJson.toByteArray(Charsets.UTF_8), rcOut)
    return ProbeResult(rc = rcOut[0], payloadOrError = String(bytes, Charsets.UTF_8))
  }

  fun scoreDictationWords(words: Array<String>): DictationScoreResult {
    val n = words.size
    if (!nativeLoaded || n <= 0 || n > 256) {
      return DictationScoreResult(-1, IntArray(0), IntArray(0), IntArray(0), 0.0)
    }
    val tags = IntArray(n)
    val punct = IntArray(n)
    val casing = IntArray(n)
    val latency = DoubleArray(1)
    val rc = nativeScoreDictationWords(words, tags, punct, casing, latency)
    return DictationScoreResult(rc, tags, punct, casing, latency[0])
  }

  fun afmiAdmitOp(op: String): Boolean =
    if (nativeLoaded) nativeAfmiAdmitOp(op.toByteArray(Charsets.UTF_8))
    else op == "generate" || op == "availability"

  fun afmiAdmitKind(kind: String): Boolean =
    if (nativeLoaded) nativeAfmiAdmitKind(kind.toByteArray(Charsets.UTF_8))
    else kind in setOf(
      "",
      "recap",
      "thread_recap",
      "status_recap",
      "diff_recap",
      "notification_digest",
      "handoff_summary",
    )

  fun afmiAdmitRecapRequest(op: String, promptBytes: Long, thermalState: Int): Boolean =
    if (nativeLoaded) {
      nativeAfmiAdmitRecapRequest(op.toByteArray(Charsets.UTF_8), promptBytes, thermalState)
    } else {
      op == "generate" && promptBytes in 1L..16384L && thermalState < 2
    }

  fun afmiClampRecapTokens(requestedTokens: Long): Long =
    if (nativeLoaded) nativeAfmiClampRecapTokens(requestedTokens)
    else requestedTokens.coerceIn(16L, 256L)

  fun compactWithDragoon(
    goal: String,
    toolOutput: String,
    maxTokens: Int,
  ): DragoonCompactResult {
    if (!nativeLoaded) {
      return DragoonCompactResult(
        rc = -1,
        textOrError = "native_library_unloaded",
        inputTokens = 0,
        rawInputTokens = 0,
        outputTokens = 0,
        ffnWidth = 0,
        verbatimAppended = 0,
        hallucinatedDropped = 0,
        prefillMs = 0.0,
        decodeMs = 0.0,
        totalMs = 0.0,
        tokensPerSec = 0.0,
      )
    }
    val stats = DoubleArray(11)
    val bytes = nativeCompactWithDragoon(
      goalUtf8 = goal.toByteArray(Charsets.UTF_8),
      toolOutputUtf8 = toolOutput.toByteArray(Charsets.UTF_8),
      maxTokens = maxTokens,
      outStats = stats,
    )
    return DragoonCompactResult(
      rc = stats[0].toInt(),
      textOrError = String(bytes, Charsets.UTF_8),
      inputTokens = stats[1].toInt(),
      rawInputTokens = stats[2].toInt(),
      outputTokens = stats[3].toInt(),
      ffnWidth = stats[4].toInt(),
      verbatimAppended = stats[5].toInt(),
      hallucinatedDropped = stats[6].toInt(),
      prefillMs = stats[7],
      decodeMs = stats[8],
      totalMs = stats[9],
      tokensPerSec = stats[10],
    )
  }
}
