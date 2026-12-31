package com.margelo.nitro.oalocalai

import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.os.PowerManager
import android.os.SystemClock
import com.margelo.nitro.core.Promise
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileInputStream
import java.security.MessageDigest

class HybridOALocalAI : HybridOALocalAISpec() {
  private fun appContextOrNull(): Context? = try {
    val cls = Class.forName("com.margelo.nitro.renderer.AndroidHost")
    val field = cls.getDeclaredField("context")
    field.isAccessible = true
    (field.get(null) as? Context)?.applicationContext
  } catch (_: Throwable) {
    null
  }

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
    return OALocalAiBridge.thermalState()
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

  private fun constantTimeHexEqual(a: String, b: String): Boolean {
    if (a.length != b.length || a.isEmpty()) return false
    var diff = 0
    for (i in a.indices) {
      diff = diff or (a[i].code xor b[i].code)
    }
    return diff == 0
  }

  private fun deterministicCleanDictation(raw: String): String {
    val collapsed = raw.replace(WHITESPACE_REGEX, " ").trim()
    if (collapsed.isEmpty()) return ""
    val tokens = collapsed.split(" ")
    val kept = ArrayList<String>(tokens.size)
    var prevLower = ""
    for (tok in tokens) {
      val stripped = tok.trim { !it.isLetterOrDigit() }.lowercase()
      if (stripped in FILLER_WORDS) continue
      if (stripped.isNotEmpty() && stripped == prevLower) continue
      kept.add(tok)
      prevLower = stripped
    }
    var joined = kept.joinToString(" ")
    if (joined.isNotEmpty()) {
      joined = joined.replaceFirstChar { it.uppercaseChar() }
      val last = joined.last()
      if (last !in charArrayOf('.', '!', '?', ':', ';')) {
        joined += "."
      }
    }
    return joined
  }

  private fun deterministicTitle(firstPrompt: String): String {
    val collapsed = firstPrompt.replace(WHITESPACE_REGEX, " ").trim()
    if (collapsed.isEmpty()) return "New session"
    val title = collapsed.split(" ").take(6).joinToString(" ")
    return if (title.length <= 48) title else title.substring(0, 47).trimEnd() + "\u2026"
  }

  // MARK: - Phase 1: Apple FoundationModels (iOS 26+ only; deterministic fallback on Android)

  override fun isAppleFoundationModelsAvailable(): Boolean = false

  override fun summarizeThreadLocally(transcriptText: String): Promise<String> =
    generateRecapInternal("thread_recap", transcriptText, 96.0, isTitle = false)

  override fun generateTitleLocally(firstPrompt: String): Promise<String> =
    generateRecapInternal("recap", firstPrompt, 24.0, isTitle = true)

  override fun generateAppleFmRecapJson(
    kind: String,
    prompt: String,
    maxTokens: Double,
  ): Promise<String> =
    generateRecapInternal(kind, prompt, maxTokens, isTitle = false)

  private fun generateRecapInternal(
    kind: String,
    prompt: String,
    maxTokens: Double,
    isTitle: Boolean,
  ): Promise<String> {
    val normalizedKind = kind.trim().lowercase()
    val trimmedPrompt = prompt.trim()
    val requestedTokens = if (maxTokens > 0.0) maxTokens.toLong() else 96L

    return Promise.async {
      if (normalizedKind !in ADMITTED_RECAP_KINDS || !OALocalAiBridge.afmiAdmitKind(normalizedKind)) {
        return@async JSONObject().apply {
          put("schema", RECAP_SCHEMA)
          put("ok", false)
          put("engine", "refused")
          put("reason", "non_gate_law_violation")
          put("kind", normalizedKind)
        }.toString()
      }

      if (!OALocalAiBridge.afmiAdmitOp("generate")) {
        return@async JSONObject().apply {
          put("schema", RECAP_SCHEMA)
          put("ok", false)
          put("engine", "refused")
          put("reason", "non_gate_law_violation")
          put("op", "generate")
        }.toString()
      }

      val thermal = currentThermalCode()
      OALocalAiBridge.setThermalState(thermal)
      val promptBytes = trimmedPrompt.toByteArray(Charsets.UTF_8).size.toLong()
      if (!OALocalAiBridge.afmiAdmitRecapRequest("generate", promptBytes, thermal)) {
        return@async JSONObject().apply {
          put("schema", RECAP_SCHEMA)
          put("ok", false)
          put("engine", "refused")
          put("reason", "invalid_prompt_or_thermal")
          put("thermalState", thermal)
        }.toString()
      }

      val startedNs = SystemClock.elapsedRealtimeNanos()
      val clampedTokens = OALocalAiBridge.afmiClampRecapTokens(requestedTokens)
      val effectiveKind = normalizedKind.ifEmpty { "thread_recap" }
      val fallbackText = if (isTitle) {
        deterministicTitle(trimmedPrompt)
      } else {
        val collapsed = trimmedPrompt.replace(WHITESPACE_REGEX, " ")
        if (collapsed.length <= 160) collapsed else collapsed.substring(0, 159) + "\u2026"
      }
      val elapsedMs = (SystemClock.elapsedRealtimeNanos() - startedNs) / 1_000_000.0

      JSONObject().apply {
        put("schema", RECAP_SCHEMA)
        put("ok", true)
        put("engine", "extractive_fallback")
        put("source", "extractive_fallback")
        put("kind", effectiveKind)
        put("text", fallbackText)
        put("recap", fallbackText)
        put("elapsedMs", elapsedMs)
        put("clampedTokens", clampedTokens)
        put("maxTokens", clampedTokens)
      }.toString()
    }
  }

  // MARK: - Phase 2: Hardware Admission

  override fun checkHardwareAdmission(
    modelBytes: Double,
    thermalState: Double,
    freeRamBytes: Double,
  ): String {
    val effectiveThermal = if (thermalState >= 0.0) thermalState.toInt() else currentThermalCode()
    OALocalAiBridge.setThermalState(effectiveThermal)

    val effectiveAvailRam = if (freeRamBytes > 0.0) {
      freeRamBytes.toLong()
    } else {
      OALocalAiBridge.sampleAvailHeadroomBytes()
    }
    val modelSize = modelBytes.toLong()
    val workingSetCeiling = if (modelSize > 0L) {
      modelSize + MANDATORY_RESERVE_BYTES + (DEFAULT_KV_BYTES_PER_TOKEN * DEFAULT_MIN_CTX_TOKENS * 4L)
    } else {
      0L
    }
    val sampledDirty = if (freeRamBytes > 0.0) 0L else OALocalAiBridge.sampleDirtyRssBytes()
    val plannedBaseDirty = if (modelSize > 0L) sampledDirty + modelSize else -1L

    val res = OALocalAiBridge.admitModelLoad(
      availJetsamBytes = effectiveAvailRam,
      workingSetBytes = workingSetCeiling,
      baseDirtyBytes = plannedBaseDirty,
      kvBytesPerToken = DEFAULT_KV_BYTES_PER_TOKEN,
      requestedCtxTokens = DEFAULT_MIN_CTX_TOKENS,
      reserveBytes = MANDATORY_RESERVE_BYTES,
      thermalState = effectiveThermal,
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
      put("admitted", res.verdictCode == 0)
      put("verdictCode", res.verdictCode)
      put("verdict", verdict)
      put("budgetBytes", res.budgetBytes)
      put("maxSafeCtx", res.maxSafeCtx)
      put("escalateTier", res.escalateTierCode)
      put("escalateTierLabel", escalateTier)
      put("maxBgDrainMs", res.maxBgDrainMs)
      put("thermalState", effectiveThermal)
      put("freeRamBytes", effectiveAvailRam)
    }.toString()
  }

  // MARK: - Local Models Inventory, SHA-256 Verification & Removal

  override fun getInstalledLocalModels(): String {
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

    val zealotPin = OALocalAiBridge.expectedZq8Sha256()
    val dragoonPin = OALocalAiBridge.expectedDragoonDq8Sha256()
    val qwen3Pin = OALocalAiBridge.expectedQwen3GgufSha256()
    val zealotInstalled = zq8File != null && hasZbpe
    val dragoonInstalled = dq8File != null && hasZbpe
    val qwen3Installed = ggufFile != null
    val zealotLoaded = OALocalAiBridge.isZealotLoaded()
    val dragoonLoaded = OALocalAiBridge.isDragoonLoaded()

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
          put("expectedBytes", ZEALOT_EXPECTED_BYTES)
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
          put("expectedBytes", DRAGOON_EXPECTED_BYTES)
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
          put("expectedBytes", QWEN3_EXPECTED_BYTES)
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
          put("mountedCount", OALocalAiBridge.cartridgeCount())
          put("files", cartridgeFiles)
        },
      )
      put("totalInstalledBytes", totalBytes)
    }.toString()
  }

  override fun verifyModelWeightSha256(path: String, expectedSha256: String): Promise<String> {
    val cleanPath = path.trim()
    val normalizedExpected = expectedSha256.trim().lowercase()
    return Promise.async {
      if (normalizedExpected.length != 64) {
        return@async JSONObject().apply {
          put("ok", false)
          put("verified", false)
          put("path", cleanPath)
          put("expectedSha256", normalizedExpected)
          put("actualSha256", "")
          put("sizeBytes", 0L)
          put("reason", "invalid_expected_sha256")
        }.toString()
      }
      val file = File(cleanPath)
      if (!file.exists() || !file.isFile) {
        return@async JSONObject().apply {
          put("ok", false)
          put("verified", false)
          put("path", cleanPath)
          put("expectedSha256", normalizedExpected)
          put("actualSha256", "")
          put("sizeBytes", 0L)
          put("reason", "file_not_found")
        }.toString()
      }
      try {
        val md = MessageDigest.getInstance("SHA-256")
        val buf = ByteArray(65_536)
        var total = 0L
        FileInputStream(file).use { input ->
          while (true) {
            val n = input.read(buf)
            if (n <= 0) break
            md.update(buf, 0, n)
            total += n.toLong()
          }
        }
        val actual = md.digest().joinToString("") { "%02x".format(it) }
        val verified = constantTimeHexEqual(actual, normalizedExpected)
        JSONObject().apply {
          put("ok", verified)
          put("verified", verified)
          put("path", cleanPath)
          put("expectedSha256", normalizedExpected)
          put("actualSha256", actual)
          put("sizeBytes", total)
          put("reason", if (verified) "verified" else "sha256_mismatch")
        }.toString()
      } catch (_: Throwable) {
        JSONObject().apply {
          put("ok", false)
          put("verified", false)
          put("path", cleanPath)
          put("expectedSha256", normalizedExpected)
          put("actualSha256", "")
          put("sizeBytes", 0L)
          put("reason", "read_failed")
        }.toString()
      }
    }
  }

  override fun removeLocalModel(packId: String): Promise<String> {
    val normalized = packId.trim().lowercase()
    return Promise.async {
      if (normalized == "zealot-q8") {
        OALocalAiBridge.unloadZealot()
      } else if (normalized == "dragoon-compact-300m") {
        OALocalAiBridge.unloadDragoon()
      }
      var removed = 0
      var freed = 0L
      for (file in scanFiles(modelsRootDir())) {
        val lower = file.name.lowercase()
        val matches = when (normalized) {
          "zealot-q8" -> lower.endsWith(".zq8") || lower.endsWith(".zct1") ||
            (lower == "config.json" && file.absolutePath.lowercase().contains("zealot"))
          "dragoon-compact-300m" -> lower.endsWith(".dq8") ||
            (lower.contains("dragoon") && lower.endsWith(".json"))
          "qwen3-q8" -> lower.endsWith(".gguf")
          else -> false
        }
        if (matches) {
          val len = file.length()
          if (file.delete()) {
            removed++
            freed += len
          }
        }
      }
      JSONObject().apply {
        put("ok", true)
        put("packId", normalized)
        put("removedFiles", removed)
        put("freedBytes", freed)
      }.toString()
    }
  }

  // MARK: - Zealot Dictation Clean Pass

  override fun cleanDictationLocally(rawText: String): Promise<String> {
    val trimmed = rawText.trim()
    return Promise.async {
      val startedNs = SystemClock.elapsedRealtimeNanos()
      if (trimmed.isEmpty()) {
        return@async JSONObject().apply {
          put("ok", true)
          put("engine", "noop")
          put("text", "")
          put("changed", false)
          put("latencyMs", 0.0)
        }.toString()
      }

      val words = trimmed.split(WHITESPACE_REGEX).filter { it.isNotEmpty() }.toTypedArray()
      if (OALocalAiBridge.isZealotLoaded() && OALocalAiBridge.cartridgeCount() > 0 && words.size in 1..256) {
        val scored = OALocalAiBridge.scoreDictationWords(words)
        if (scored.rc == 0) {
          val kept = ArrayList<String>(words.size)
          for (i in words.indices) {
            if (scored.tags[i] != 0) continue
            var w = words[i]
            when (scored.casing[i]) {
              1 -> w = w.replaceFirstChar { it.uppercaseChar() }
              2 -> w = w.uppercase()
              3 -> w = w.lowercase()
            }
            when (scored.punct[i]) {
              1 -> w += "."
              2 -> w += ","
              3 -> w += "?"
              4 -> w += "!"
            }
            kept.add(w)
          }
          val cleaned = kept.joinToString(" ").trim().ifEmpty { trimmed }
          return@async JSONObject().apply {
            put("ok", true)
            put("engine", "zealot_q8")
            put("text", cleaned)
            put("changed", cleaned != trimmed)
            put("latencyMs", scored.latencyMs)
          }.toString()
        }
      }

      val cleaned = deterministicCleanDictation(trimmed)
      val elapsedMs = (SystemClock.elapsedRealtimeNanos() - startedNs) / 1_000_000.0
      JSONObject().apply {
        put("ok", true)
        put("engine", "deterministic_fallback")
        put("text", cleaned)
        put("changed", cleaned != trimmed)
        put("latencyMs", elapsedMs)
      }.toString()
    }
  }

  // MARK: - Dragoon-Compact-300M Tool Output Compaction

  override fun compactToolOutputLocally(rawOutput: String, maxChars: Double): Promise<String> {
    val charLimit = (if (maxChars > 0.0) maxChars.toInt() else 1024).coerceAtLeast(64)
    val requestedTokens = (charLimit / 4).coerceIn(16, 256)
    return Promise.async {
      if (!OALocalAiBridge.isDragoonLoaded()) {
        return@async JSONObject().apply {
          put("ok", false)
          put("engine", "unloaded")
          put("reason", "dragoon_not_loaded")
        }.toString()
      }
      val goal = "Preserve errors, file paths, exit codes, and key facts."
      val res = OALocalAiBridge.compactWithDragoon(goal, rawOutput, requestedTokens)
      if (res.rc == 0) {
        val text = if (res.textOrError.length <= charLimit) {
          res.textOrError
        } else {
          res.textOrError.substring(0, charLimit - 1) + "\u2026"
        }
        JSONObject().apply {
          put("ok", true)
          put("engine", "dragoon_300m")
          put("text", text)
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
          put("engine", "dragoon_300m")
          put("reason", "compact_failed")
          put("rc", res.rc)
          put("error", res.textOrError.ifBlank { "pmc_dragoon_compact failed" })
        }.toString()
      }
    }
  }

  // MARK: - Background GPU Drain (<= 150 ms)

  override fun notifyBackgroundDrain(timeoutMs: Double): Double {
    val capMs = OALocalAiBridge.maxBgDrainMs().toDouble().coerceIn(1.0, MAX_BG_DRAIN_CAP_MS)
    val effectiveWaitMs = if (timeoutMs > 0.0) minOf(timeoutMs, capMs) else capMs
    return OALocalAiBridge.notifyBackgroundDrain(effectiveWaitMs).toDouble()
  }

  override fun notifyForegroundResume() {
    OALocalAiBridge.notifyForegroundResume()
  }

  // MARK: - Supporting Hardware & Diagnostic APIs

  override fun getHardwareCapabilitiesJson(): String {
    val thermal = currentThermalCode()
    OALocalAiBridge.setThermalState(thermal)

    val zealotLoaded = OALocalAiBridge.isZealotLoaded()
    val dragoonLoaded = OALocalAiBridge.isDragoonLoaded()
    val nativeDevName = OALocalAiBridge.deviceName()
    val deviceName = if (zealotLoaded || nativeDevName.isNotBlank()) {
      nativeDevName
    } else {
      "${Build.MANUFACTURER} ${Build.MODEL}".trim()
    }
    val vulkanAvailable = OALocalAiBridge.isVulkanAvailable() || hasSystemVulkanFeature()

    return JSONObject().apply {
      put("platform", "android")
      put("deviceName", deviceName)
      put("activeBackendId", OALocalAiBridge.activeBackendId())
      put("preferredBackend", OALocalAiBridge.preferredBackend())
      put("metalAvailable", false)
      put("vulkanAvailable", vulkanAvailable)
      put("vulkan16BitStorage", OALocalAiBridge.isVulkan16BitStorageAvailable())
      put("appleFmAvailable", false)
      put("gpuGateOpen", OALocalAiBridge.isGpuGateOpen())
      put("bgDrainCount", OALocalAiBridge.bgDrainCount())
      put("dirtyRssBytes", OALocalAiBridge.sampleDirtyRssBytes())
      put("availHeadroomBytes", OALocalAiBridge.sampleAvailHeadroomBytes())
      put("thermalState", thermal)
      put("zealotLoaded", zealotLoaded)
      put("dragoonLoaded", dragoonLoaded)
      put("mountedCartridgeCount", OALocalAiBridge.cartridgeCount())
      put("maxBgDrainMs", OALocalAiBridge.maxBgDrainMs())
      put(
        "expectedPins",
        JSONObject().apply {
          put("zealotZq8Sha256", OALocalAiBridge.expectedZq8Sha256())
          put("dragoonDq8Sha256", OALocalAiBridge.expectedDragoonDq8Sha256())
          put("qwen3GgufSha256", OALocalAiBridge.expectedQwen3GgufSha256())
        },
      )
    }.toString()
  }

  override fun setPreferredBackend(backend: Double) {
    OALocalAiBridge.setPreferredBackend(backend.toInt())
  }

  override fun runBgFgDrainStressJson(cycles: Double, maxWaitMs: Double): Promise<String> {
    val clampedCycles = cycles.toInt().coerceIn(1, 10_000)
    val capMs = OALocalAiBridge.maxBgDrainMs().toDouble().coerceIn(1.0, MAX_BG_DRAIN_CAP_MS)
    val effectiveWaitMs = if (maxWaitMs > 0.0) minOf(maxWaitMs, capMs) else capMs
    return Promise.async {
      val res = OALocalAiBridge.runBgFgStress(clampedCycles, effectiveWaitMs)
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
        put("gpuGateOpen", OALocalAiBridge.isGpuGateOpen())
        put("gpuScratchBytes", res.gpuScratchBytes)
      }.toString()
    }
  }

  override fun listCartridgesJson(): String =
    OALocalAiBridge.listCartridgesJson()

  override fun probeZealotJson(requestJson: String): Promise<String> =
    Promise.async {
      if (!OALocalAiBridge.isZealotLoaded()) {
        return@async JSONObject().apply {
          put("ok", false)
          put("reason", "weights_not_loaded")
        }.toString()
      }
      val res = OALocalAiBridge.probeZealotJson(requestJson)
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

  companion object : HybridOALocalAISpec.Companion {
    private const val RECAP_SCHEMA = "oa-apple-fm-recap"
    private const val ZEALOT_EXPECTED_BYTES = 95_171_520L
    private const val DRAGOON_EXPECTED_BYTES = 305_292_864L
    private const val QWEN3_EXPECTED_BYTES = 1_056_782_912L
    private const val MANDATORY_RESERVE_BYTES = 268_435_456L
    private const val DEFAULT_KV_BYTES_PER_TOKEN = 16_384L
    private const val DEFAULT_MIN_CTX_TOKENS = 1_024L
    private const val MAX_BG_DRAIN_CAP_MS = 150.0
    private val WHITESPACE_REGEX = Regex("\\s+")
    private val FILLER_WORDS = setOf("um", "uh", "erm", "hmm", "uhh", "umm")
    private val ADMITTED_RECAP_KINDS = setOf(
      "",
      "recap",
      "thread_recap",
      "status_recap",
      "diff_recap",
      "notification_digest",
      "handoff_summary",
    )

    override fun constructor() = HybridOALocalAI()
  }
}
