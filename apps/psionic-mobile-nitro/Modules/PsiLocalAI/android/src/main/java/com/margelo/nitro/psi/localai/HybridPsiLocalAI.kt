package com.margelo.nitro.psi.localai

import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.os.PowerManager
import android.os.SystemClock
import com.margelo.nitro.core.Promise
import com.margelo.nitro.renderer.AndroidHost
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

class HybridPsiLocalAI : HybridPsiLocalAISpec() {
  private fun appContextOrNull(): Context? =
    runCatching { AndroidHost.context.applicationContext }.getOrNull()

  private fun currentThermalCode(): Int {
    val ctx = appContextOrNull()
    if (ctx != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      val pm = ctx.getSystemService(Context.POWER_SERVICE) as? PowerManager
      if (pm != null) {
        return when (pm.currentThermalStatus) {
          PowerManager.THERMAL_STATUS_NONE -> 0
          PowerManager.THERMAL_STATUS_LIGHT,
          PowerManager.THERMAL_STATUS_MODERATE -> 1
          PowerManager.THERMAL_STATUS_SEVERE -> 2
          PowerManager.THERMAL_STATUS_CRITICAL,
          PowerManager.THERMAL_STATUS_EMERGENCY,
          PowerManager.THERMAL_STATUS_SHUTDOWN -> 3
          else -> 1
        }
      }
    }
    return PsiLocalAiBridge.thermalState()
  }

  private fun hasSystemVulkanFeature(): Boolean {
    val pm = appContextOrNull()?.packageManager ?: return false
    return pm.hasSystemFeature(PackageManager.FEATURE_VULKAN_HARDWARE_VERSION) ||
      pm.hasSystemFeature(PackageManager.FEATURE_VULKAN_HARDWARE_LEVEL)
  }

  private fun modelsRootDir(): File {
    val base = appContextOrNull()?.filesDir ?: File("/data/local/tmp")
    return File(base, "models")
  }

  private fun scanFiles(root: File): List<File> {
    if (!root.exists()) return emptyList()
    return root.walkTopDown()
      .filter { it.isFile && !it.name.startsWith(".") }
      .sortedBy { it.absolutePath }
      .toList()
  }

  override fun getHardwareCapabilitiesJson(): String {
    val thermal = currentThermalCode()
    PsiLocalAiBridge.setThermalState(thermal)

    val zealotLoaded = PsiLocalAiBridge.isZealotLoaded()
    val dragoonLoaded = PsiLocalAiBridge.isDragoonLoaded()
    val nativeDevName = PsiLocalAiBridge.deviceName()
    val deviceName = if (zealotLoaded || nativeDevName.isNotBlank()) {
      nativeDevName
    } else {
      "${Build.MANUFACTURER} ${Build.MODEL}".trim()
    }
    val vulkanAvailable = PsiLocalAiBridge.isVulkanAvailable() || hasSystemVulkanFeature()

    return JSONObject().apply {
      put("platform", "android")
      put("deviceName", deviceName)
      put("activeBackendId", PsiLocalAiBridge.activeBackendId())
      put("preferredBackend", PsiLocalAiBridge.preferredBackend())
      put("metalAvailable", false)
      put("vulkanAvailable", vulkanAvailable)
      put("vulkan16BitStorage", PsiLocalAiBridge.isVulkan16BitStorageAvailable())
      put("appleFmAvailable", false)
      put("gpuGateOpen", PsiLocalAiBridge.isGpuGateOpen())
      put("bgDrainCount", PsiLocalAiBridge.bgDrainCount())
      put("dirtyRssBytes", PsiLocalAiBridge.sampleDirtyRssBytes())
      put("availHeadroomBytes", PsiLocalAiBridge.sampleAvailHeadroomBytes())
      put("thermalState", thermal)
      put("zealotLoaded", zealotLoaded)
      put("dragoonLoaded", dragoonLoaded)
      put("mountedCartridgeCount", PsiLocalAiBridge.cartridgeCount())
      put(
        "expectedPins",
        JSONObject().apply {
          put("zealotZq8Sha256", PsiLocalAiBridge.expectedZq8Sha256())
          put("dragoonDq8Sha256", PsiLocalAiBridge.expectedDragoonDq8Sha256())
          put("qwen3GgufSha256", PsiLocalAiBridge.expectedQwen3GgufSha256())
        },
      )
    }.toString()
  }

  override fun admitModelLoadJson(
    workingSetBytes: Double,
    kvBytesPerToken: Double,
    requestedCtxTokens: Double,
    reserveBytes: Double,
  ): String {
    val thermal = currentThermalCode()
    PsiLocalAiBridge.setThermalState(thermal)

    val availHeadroom = PsiLocalAiBridge.sampleAvailHeadroomBytes()
    val baseDirty = PsiLocalAiBridge.sampleDirtyRssBytes()
    val res = PsiLocalAiBridge.admitModelLoad(
      availJetsamBytes = availHeadroom,
      workingSetBytes = workingSetBytes.toLong(),
      baseDirtyBytes = baseDirty,
      kvBytesPerToken = kvBytesPerToken.toLong(),
      requestedCtxTokens = requestedCtxTokens.toLong(),
      reserveBytes = reserveBytes.toLong(),
      thermalState = thermal,
    )

    val verdict = when (res.verdictCode) {
      0 -> "admitted"
      1 -> "refused_headroom"
      2 -> "refused_thermal"
      else -> "bad_input"
    }
    val escalateTier = when (res.escalateTierCode) {
      0 -> "LocalOnDevice"
      1 -> "PairedHost"
      else -> "OpenAgentsCloud"
    }

    return JSONObject().apply {
      put("verdictCode", res.verdictCode)
      put("verdict", verdict)
      put("budgetBytes", res.budgetBytes)
      put("maxSafeCtx", res.maxSafeCtx)
      put("escalateTier", res.escalateTierCode)
      put("escalateTierLabel", escalateTier)
      put("maxBgDrainMs", res.maxBgDrainMs)
    }.toString()
  }

  override fun runBgFgDrainStressJson(cycles: Double, maxWaitMs: Double): Promise<String> {
    val clampedCycles = cycles.toInt().coerceIn(1, 10_000)
    val effectiveWaitMs = if (maxWaitMs > 0.0) maxWaitMs else 150.0
    return Promise.async {
      val res = PsiLocalAiBridge.runBgFgStress(clampedCycles, effectiveWaitMs)
      val ok = res.rc == 0
      val passed = ok && res.maxDrainMs <= effectiveWaitMs
      JSONObject().apply {
        put("ok", ok)
        put("passed", passed)
        put("statusCode", res.rc)
        put("rc", res.rc)
        put("cycles", clampedCycles)
        put("maxWaitMs", effectiveWaitMs)
        put("maxDrainMs", res.maxDrainMs)
        put("maxBgDrainMs", res.maxBgDrainMs)
        put("bgDrainCount", res.bgDrainCount)
        put("gpuGateOpen", PsiLocalAiBridge.isGpuGateOpen())
        put("gpuScratchBytes", res.gpuScratchBytes)
      }.toString()
    }
  }

  override fun setPreferredBackend(backend: Double) {
    PsiLocalAiBridge.setPreferredBackend(backend.toInt())
  }

  override fun notifyBackgroundDrain(maxWaitMs: Double): Double {
    val effectiveWaitMs = if (maxWaitMs > 0.0) maxWaitMs else 150.0
    return PsiLocalAiBridge.notifyBackgroundDrain(effectiveWaitMs).toDouble()
  }

  override fun notifyForegroundResume() {
    PsiLocalAiBridge.notifyForegroundResume()
  }

  override fun getLocalModelsInventoryJson(): String {
    val primaryDir = modelsRootDir()
    val files = LinkedHashMap<String, File>()
    for (f in scanFiles(primaryDir)) {
      files[f.absolutePath] = f
    }
    appContextOrNull()?.filesDir?.let { base ->
      val legacyDocsModels = File(base, "Documents/models")
      for (f in scanFiles(legacyDocsModels)) {
        files.putIfAbsent(f.absolutePath, f)
      }
    }

    val zealotFiles = JSONArray()
    val dragoonFiles = JSONArray()
    val qwen3Files = JSONArray()
    val cartridgeFiles = JSONArray()
    var zq8File: File? = null
    var hasZbpe = false
    var dq8File: File? = null
    var ggufFile: File? = null
    var totalBytes = 0L

    for (file in files.values) {
      val size = file.length()
      totalBytes += size
      val lower = file.name.lowercase()
      val rec = JSONObject().apply {
        put("name", file.name)
        put("path", file.absolutePath)
        put("bytes", size)
      }
      when {
        lower.endsWith(".zq8") -> {
          if (zq8File == null) zq8File = file
          zealotFiles.put(rec)
        }
        lower.endsWith(".zbpe") -> {
          hasZbpe = true
          zealotFiles.put(rec)
        }
        lower == "config.json" && file.absolutePath.lowercase().contains("zealot") -> {
          zealotFiles.put(rec)
        }
        lower.endsWith(".dq8") -> {
          if (dq8File == null) dq8File = file
          dragoonFiles.put(rec)
        }
        lower.contains("dragoon") && lower.endsWith(".json") -> {
          dragoonFiles.put(rec)
        }
        lower.endsWith(".gguf") -> {
          if (ggufFile == null) ggufFile = file
          qwen3Files.put(rec)
        }
        lower.endsWith(".zct1") -> {
          cartridgeFiles.put(rec)
        }
      }
    }

    val zealotPin = PsiLocalAiBridge.expectedZq8Sha256()
    val dragoonPin = PsiLocalAiBridge.expectedDragoonDq8Sha256()
    val qwen3Pin = PsiLocalAiBridge.expectedQwen3GgufSha256()
    val zealotInstalled = zq8File != null && hasZbpe
    val dragoonInstalled = dq8File != null && hasZbpe
    val qwen3Installed = ggufFile != null
    val zealotLoaded = PsiLocalAiBridge.isZealotLoaded()
    val dragoonLoaded = PsiLocalAiBridge.isDragoonLoaded()

    val modelsArray = JSONArray().apply {
      put(
        JSONObject().apply {
          put("id", "zealot-q8")
          put("name", "Zealot-Q8")
          put("format", "ZQ8V0001")
          put("installed", zealotInstalled)
          put("loaded", zealotLoaded)
          put("pinned", zealotPin.isNotEmpty())
          put("expectedSha256", zealotPin)
          zq8File?.let {
            put("sizeBytes", it.length())
            put("path", it.absolutePath)
          }
        },
      )
      put(
        JSONObject().apply {
          put("id", "dragoon-compact-300m")
          put("name", "Dragoon-Compact-300M")
          put("format", "DQ8V0001")
          put("installed", dragoonInstalled)
          put("loaded", dragoonLoaded)
          put("pinned", dragoonPin.isNotEmpty())
          put("expectedSha256", dragoonPin)
          dq8File?.let {
            put("sizeBytes", it.length())
            put("path", it.absolutePath)
          }
        },
      )
      put(
        JSONObject().apply {
          put("id", "qwen3-q8")
          put("name", "Qwen3-Q8")
          put("format", "GGUF")
          put("installed", qwen3Installed)
          put("loaded", false)
          put("pinned", qwen3Pin.isNotEmpty())
          put("expectedSha256", qwen3Pin)
          ggufFile?.let {
            put("sizeBytes", it.length())
            put("path", it.absolutePath)
          }
        },
      )
    }

    return JSONObject().apply {
      put("modelsDir", primaryDir.absolutePath)
      put("models", modelsArray)
      put(
        "zealot",
        JSONObject().apply {
          put("installed", zealotInstalled)
          put("loaded", zealotLoaded)
          put("expectedSha256", zealotPin)
          put("expectedBytes", ZEALOT_EXPECTED_BYTES)
          put("files", zealotFiles)
        },
      )
      put(
        "dragoon",
        JSONObject().apply {
          put("installed", dragoonInstalled)
          put("loaded", dragoonLoaded)
          put("expectedSha256", dragoonPin)
          put("expectedBytes", DRAGOON_EXPECTED_BYTES)
          put("files", dragoonFiles)
        },
      )
      put(
        "qwen3",
        JSONObject().apply {
          put("installed", qwen3Installed)
          put("loaded", false)
          put("expectedSha256", qwen3Pin)
          put("expectedBytes", QWEN3_EXPECTED_BYTES)
          put("files", qwen3Files)
        },
      )
      put(
        "cartridges",
        JSONObject().apply {
          put("mountedCount", PsiLocalAiBridge.cartridgeCount())
          put("files", cartridgeFiles)
        },
      )
      put("totalInstalledBytes", totalBytes)
    }.toString()
  }

  override fun listCartridgesJson(): String =
    PsiLocalAiBridge.listCartridgesJson()

  override fun probeZealotJson(requestJson: String): Promise<String> =
    Promise.async {
      if (!PsiLocalAiBridge.isZealotLoaded()) {
        return@async JSONObject().apply {
          put("ok", false)
          put("reason", "weights_not_loaded")
        }.toString()
      }
      val res = PsiLocalAiBridge.probeZealotJson(requestJson)
      if (res.rc == 0 && res.payloadOrError.isNotEmpty()) {
        res.payloadOrError
      } else {
        JSONObject().apply {
          put("ok", false)
          put("reason", "probe_failed")
          put("rc", res.rc)
          put("error", res.payloadOrError.ifBlank { "pmc_zealot_probe_json failed" })
        }.toString()
      }
    }

  override fun generateAppleFmRecapJson(
    kind: String,
    prompt: String,
    maxTokens: Double,
  ): Promise<String> {
    val normalizedKind = kind.trim().lowercase()
    val trimmedPrompt = prompt.trim()
    val requestedTokens = if (maxTokens > 0.0) maxTokens.toLong() else 96L

    return Promise.async {
      if (normalizedKind !in ADMITTED_RECAP_KINDS || !PsiLocalAiBridge.afmiAdmitKind(normalizedKind)) {
        return@async JSONObject().apply {
          put("schema", RECAP_SCHEMA)
          put("ok", false)
          put("engine", "refused")
          put("reason", "non_gate_law_violation")
          put("kind", normalizedKind)
        }.toString()
      }

      if (!PsiLocalAiBridge.afmiAdmitOp("generate")) {
        return@async JSONObject().apply {
          put("schema", RECAP_SCHEMA)
          put("ok", false)
          put("engine", "refused")
          put("reason", "non_gate_law_violation")
          put("op", "generate")
        }.toString()
      }

      val thermal = currentThermalCode()
      PsiLocalAiBridge.setThermalState(thermal)
      val promptBytes = trimmedPrompt.toByteArray(Charsets.UTF_8).size.toLong()
      if (!PsiLocalAiBridge.afmiAdmitRecapRequest("generate", promptBytes, thermal)) {
        return@async JSONObject().apply {
          put("schema", RECAP_SCHEMA)
          put("ok", false)
          put("engine", "refused")
          put("reason", "invalid_prompt_or_thermal")
          put("thermalState", thermal)
        }.toString()
      }

      val startedNs = SystemClock.elapsedRealtimeNanos()
      val clampedTokens = PsiLocalAiBridge.afmiClampRecapTokens(requestedTokens)
      val effectiveKind = normalizedKind.ifEmpty { "thread_recap" }
      val collapsed = trimmedPrompt.replace(WHITESPACE_REGEX, " ")
      val extractive = if (collapsed.length <= 160) {
        collapsed
      } else {
        collapsed.substring(0, 159) + "\u2026"
      }
      val elapsedMs = (SystemClock.elapsedRealtimeNanos() - startedNs) / 1_000_000.0

      JSONObject().apply {
        put("schema", RECAP_SCHEMA)
        put("ok", true)
        put("engine", "extractive_fallback")
        put("source", "extractive_fallback")
        put("kind", effectiveKind)
        put("text", extractive)
        put("recap", extractive)
        put("elapsedMs", elapsedMs)
        put("clampedTokens", clampedTokens)
        put("maxTokens", clampedTokens)
      }.toString()
    }
  }

  override fun compactWithDragoonJson(
    goal: String,
    toolOutput: String,
    maxTokens: Double,
  ): Promise<String> {
    val requestedTokens = (if (maxTokens > 0.0) maxTokens.toInt() else 96).coerceIn(16, 256)
    return Promise.async {
      if (!PsiLocalAiBridge.isDragoonLoaded()) {
        return@async JSONObject().apply {
          put("ok", false)
          put("reason", "dragoon_not_loaded")
        }.toString()
      }
      val res = PsiLocalAiBridge.compactWithDragoon(goal, toolOutput, requestedTokens)
      if (res.rc == 0) {
        JSONObject().apply {
          put("ok", true)
          put("text", res.textOrError)
          put("inputTokens", res.inputTokens)
          put("rawInputTokens", res.rawInputTokens)
          put("outputTokens", res.outputTokens)
          put("ffnWidth", res.ffnWidth)
          put("verbatimAppended", res.verbatimAppended)
          put("hallucinatedDropped", res.hallucinatedDropped)
          put("prefillMs", res.prefillMs)
          put("decodeMs", res.decodeMs)
          put("totalMs", res.totalMs)
          put("tokensPerSec", res.tokensPerSec)
        }.toString()
      } else {
        JSONObject().apply {
          put("ok", false)
          put("reason", "compact_failed")
          put("rc", res.rc)
          put("error", res.textOrError.ifBlank { "pmc_dragoon_compact failed" })
        }.toString()
      }
    }
  }

  companion object : HybridPsiLocalAISpec.Companion {
    private const val RECAP_SCHEMA = "psi-apple-fm-recap"
    private const val ZEALOT_EXPECTED_BYTES = 95_171_520L
    private const val DRAGOON_EXPECTED_BYTES = 305_292_864L
    private const val QWEN3_EXPECTED_BYTES = 1_056_782_912L
    private val WHITESPACE_REGEX = Regex("\\s+")
    private val ADMITTED_RECAP_KINDS = setOf(
      "",
      "recap",
      "thread_recap",
      "status_recap",
      "diff_recap",
      "notification_digest",
      "handoff_summary",
    )

    override fun constructor() = HybridPsiLocalAI()
  }
}
