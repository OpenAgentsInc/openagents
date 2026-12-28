package com.openagents.psioniccode

import android.content.Intent
import android.os.SystemClock
import android.util.Log
import java.io.File
import java.util.Locale
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min
import kotlin.math.round

/**
 * Pure-GPU Mobile Cold-Start & Keystroke Responsiveness Benchmark (`psionic.perf-receipt.v1`, `#15119`).
 *
 * Supports:
 * 1. Live `MainActivity` instrumentation (`PSIONIC_MOBILE_PERF_BENCH=1` intent extra) measuring
 *    zero-splash `PureGpuZeratulHost.WorkbenchView` launch-to-first-frame, composer airlock focus,
 *    first-keystroke echo, and 30-character typing burst with `0` `WebView` processes.
 * 2. Deterministic `#authority` Coax C11 JNI (`CoalesceUi3dNative.ZeratulSession`) headless benchmark
 *    (`runCoaxSessionPerfBench`) exercisable directly inside `./gradlew testDebugUnitTest`.
 */
object PureGpuMobilePerfBench {
    const val SCHEMA_ID = "psionic.perf-receipt.v1"
    const val SURFACE_ID = "mobile"
    private const val LOG_TAG = "PsionicMobilePerf"

    data class MobilePerfReceipt(
        val schema: String = SCHEMA_ID,
        val surface: String = SURFACE_ID,
        val ok: Boolean,
        val platform: String,
        val initialScreen: String,
        val uiMode: String,
        val permissionMode: String,
        val webViewMounted: Boolean,
        val initialRevealAnim: Double,
        val initialComposerFocused: Boolean,
        val composerReadyOnFirstFrame: Boolean,
        val loadingIndicatorsVisible: Int,
        val firstKeystrokeVerified: Boolean,
        val typingBurstVerified: Boolean,
        val ttffMs: Double,
        val ttftMs: Double,
        val keystrokeToPixelP50Ms: Double,
        val keystrokeToPixelP95Ms: Double,
        val keystrokeToPixelMaxMs: Double,
        val frameCpuP50Ms: Double,
        val frameCpuP95Ms: Double,
        val phasesMs: Map<String, Double>
    ) {
        fun toJsonString(): String {
            val phasesEntries = phasesMs.entries.joinToString(",\n") { (k, v) ->
                String.format(Locale.US, "    \"%s\": %.3f", escapeJson(k), v)
            }
            return String.format(
                Locale.US,
                """
                {
                  "schema": "%s",
                  "surface": "%s",
                  "ok": %s,
                  "platform": "%s",
                  "initialScreen": "%s",
                  "uiMode": "%s",
                  "permissionMode": "%s",
                  "webViewMounted": %s,
                  "initialRevealAnim": %.3f,
                  "initialComposerFocused": %s,
                  "composerReadyOnFirstFrame": %s,
                  "loadingIndicatorsVisible": %d,
                  "firstKeystrokeVerified": %s,
                  "typingBurstVerified": %s,
                  "ttffMs": %.3f,
                  "ttftMs": %.3f,
                  "keystrokeToPixelP50Ms": %.3f,
                  "keystrokeToPixelP95Ms": %.3f,
                  "keystrokeToPixelMaxMs": %.3f,
                  "frameCpuP50Ms": %.3f,
                  "frameCpuP95Ms": %.3f,
                  "phasesMs": {
                %s
                  }
                }
                """.trimIndent(),
                escapeJson(schema),
                escapeJson(surface),
                ok,
                escapeJson(platform),
                escapeJson(initialScreen),
                escapeJson(uiMode),
                escapeJson(permissionMode),
                webViewMounted,
                initialRevealAnim,
                initialComposerFocused,
                composerReadyOnFirstFrame,
                loadingIndicatorsVisible,
                firstKeystrokeVerified,
                typingBurstVerified,
                ttffMs,
                ttftMs,
                keystrokeToPixelP50Ms,
                keystrokeToPixelP95Ms,
                keystrokeToPixelMaxMs,
                frameCpuP50Ms,
                frameCpuP95Ms,
                phasesEntries
            )
        }
    }

    fun isEnabled(intent: Intent?): Boolean {
        if (intent == null) return false
        return intent.getStringExtra(MainActivity.EXTRA_PERF_BENCH) == "1" ||
            intent.getBooleanExtra(MainActivity.EXTRA_PERF_BENCH, false)
    }

    /**
     * Runs the `#authority` Coax C11 JNI zero-splash Zeratul cold-boot, Frame-1 composer readiness,
     * first-keystroke, 30-char typing burst, and 60-frame 120Hz responsiveness benchmark.
     */
    fun runCoaxSessionPerfBench(
        viewportWidthPt: Float = 412f,
        viewportHeightPt: Float = 915f,
        dpr: Float = 3f
    ): MobilePerfReceipt {
        val tSpawnNs = System.nanoTime()
        val coercedUiMode = CoalesceUi3dNative.zeratulCoerceUiMode(1) // legacy "full" -> 0 ("zeratul")
        val tJniReadyNs = System.nanoTime()
        val uiModeName = if (coercedUiMode == 0) "zeratul" else "legacy"

        CoalesceUi3dNative.ZeratulSession(reducedMotion = false).use { z ->
            val tInitDoneNs = System.nanoTime()

            // 1. Frame 1 step (zero splash, composer focused, 0 loading spinners)
            val tFrame0Ns = System.nanoTime()
            val stepped0 = z.syncStateAndStep(
                isStreaming = false,
                isFollowingTail = true,
                menuOpen = false,
                composerFocused = true,
                composerLines = 1,
                scrollTopPx = 0L,
                keyboardInsetPt = 0f,
                gymOpen = false,
                gymStage = 0,
                gymProgressPct = 0,
                vw = viewportWidthPt,
                vh = viewportHeightPt,
                dpr = dpr,
                topIn = 12f,
                botIn = 12f,
                dtRaw = 1f / 120f
            )
            val tFrame1Ns = System.nanoTime()

            val slabMagicOk = stepped0 && (z.headerBuf.getInt(0) == CoalesceUi3dNative.SLAB_MAGIC)
            val hasInputAirlock = z.hasInputAirlock
            val initialComposerFocused = slabMagicOk && hasInputAirlock && z.instanceCount > 0
            val loadingIndicatorsVisible = if (initialComposerFocused && coercedUiMode == 0) 0 else 1
            val composerReadyOnFirstFrame =
                (uiModeName == "zeratul") && initialComposerFocused && (loadingIndicatorsVisible == 0)
            val ttffMs = roundPositiveMs(tFrame1Ns - tSpawnNs)

            // 2. First keystroke acceptance & step (TTFT)
            val tKey0Ns = System.nanoTime()
            z.setDraft("p")
            val steppedKey = z.syncStateAndStep(
                isStreaming = false,
                isFollowingTail = true,
                menuOpen = false,
                composerFocused = true,
                composerLines = 1,
                scrollTopPx = 0L,
                keyboardInsetPt = 0f,
                gymOpen = false,
                gymStage = 0,
                gymProgressPct = 0,
                vw = viewportWidthPt,
                vh = viewportHeightPt,
                dpr = dpr,
                topIn = 12f,
                botIn = 12f,
                dtRaw = 1f / 120f
            )
            val tKey1Ns = System.nanoTime()
            val firstKeystrokeVerified = steppedKey && z.getDraft() == "p" && z.hasInputAirlock
            val ttftMs = if (composerReadyOnFirstFrame && firstKeystrokeVerified) {
                roundPositiveMs(tKey1Ns - tSpawnNs)
            } else {
                -1.0
            }

            // 3. 30-character typing burst
            z.setDraft("")
            val burstPhrase = "fix the race condition in auth"
            val keyLatenciesMs = ArrayList<Double>(burstPhrase.length)
            val sb = StringBuilder(burstPhrase.length)
            for (ch in burstPhrase) {
                val tk0 = System.nanoTime()
                sb.append(ch)
                z.setDraft(sb.toString())
                z.syncStateAndStep(
                    isStreaming = false,
                    isFollowingTail = true,
                    menuOpen = false,
                    composerFocused = true,
                    composerLines = 1,
                    scrollTopPx = 0L,
                    keyboardInsetPt = 0f,
                    gymOpen = false,
                    gymStage = 0,
                    gymProgressPct = 0,
                    vw = viewportWidthPt,
                    vh = viewportHeightPt,
                    dpr = dpr,
                    topIn = 12f,
                    botIn = 12f,
                    dtRaw = 1f / 120f
                )
                val tk1 = System.nanoTime()
                keyLatenciesMs.add(nsToMs(tk1 - tk0))
            }
            val typingBurstVerified = (z.getDraft() == burstPhrase) && (keyLatenciesMs.size == burstPhrase.length)

            // 4. 60 steady-state 120Hz frames
            val frameCpuMs = ArrayList<Double>(60)
            for (i in 0 until 60) {
                val tf0 = System.nanoTime()
                z.syncStateAndStep(
                    isStreaming = false,
                    isFollowingTail = true,
                    menuOpen = false,
                    composerFocused = true,
                    composerLines = 1,
                    scrollTopPx = 0L,
                    keyboardInsetPt = 0f,
                    gymOpen = false,
                    gymStage = 0,
                    gymProgressPct = 0,
                    vw = viewportWidthPt,
                    vh = viewportHeightPt,
                    dpr = dpr,
                    topIn = 12f,
                    botIn = 12f,
                    dtRaw = 1f / 120f
                )
                val tf1 = System.nanoTime()
                frameCpuMs.add(nsToMs(tf1 - tf0))
            }

            val sortedKey = keyLatenciesMs.sorted()
            val sortedCpu = frameCpuMs.sorted()
            val phases = linkedMapOf(
                "jniEnsureLoadedMs" to roundMs(nsToMs(tJniReadyNs - tSpawnNs)),
                "coaxSessionInitMs" to roundMs(nsToMs(tInitDoneNs - tJniReadyNs)),
                "firstFrameCpuMs" to roundMs(nsToMs(tFrame1Ns - tFrame0Ns)),
                "firstKeystrokeCpuMs" to roundMs(nsToMs(tKey1Ns - tKey0Ns))
            )

            val ok = composerReadyOnFirstFrame && firstKeystrokeVerified && typingBurstVerified &&
                percentile(sortedKey, 0.95) <= 8.33

            return MobilePerfReceipt(
                ok = ok,
                platform = "android-coax-vulkan",
                initialScreen = "chat",
                uiMode = uiModeName,
                permissionMode = "bypassPermissions",
                webViewMounted = false,
                initialRevealAnim = 1.0,
                initialComposerFocused = initialComposerFocused,
                composerReadyOnFirstFrame = composerReadyOnFirstFrame,
                loadingIndicatorsVisible = loadingIndicatorsVisible,
                firstKeystrokeVerified = firstKeystrokeVerified,
                typingBurstVerified = typingBurstVerified,
                ttffMs = ttffMs,
                ttftMs = ttftMs,
                keystrokeToPixelP50Ms = roundMs(percentile(sortedKey, 0.50)),
                keystrokeToPixelP95Ms = roundMs(percentile(sortedKey, 0.95)),
                keystrokeToPixelMaxMs = roundMs(sortedKey.lastOrNull() ?: 0.0),
                frameCpuP50Ms = roundMs(percentile(sortedCpu, 0.50)),
                frameCpuP95Ms = roundMs(percentile(sortedCpu, 0.95)),
                phasesMs = phases
            )
        }
    }

    fun runOnMountedActivity(activity: MainActivity, activityOnCreateStartNs: Long) {
        activity.window.decorView.post {
            val zCtrl = activity.rootZeratulController
            val wv = zCtrl?.workbenchView
            if (wv == null) {
                Log.e(LOG_TAG, "PureGpuMobilePerfBench: rootZeratulController not mounted")
                return@post
            }
            wv.composerAirlock.requestFocus()
            val tFrame0 = System.nanoTime()
            wv.stepAndSyncImmediate(1f / 120f)
            val tFrame1 = System.nanoTime()

            val webMounted = activity.isWebWorkbenchMounted
            val pairMounted = activity.rootPairController != null
            val initialScreen = if (!webMounted && !pairMounted) "chat" else if (pairMounted) "pair" else "web"
            val initialRevealAnim = wv.alpha.toDouble()
            val initialComposerFocused = wv.composerAirlock.visibility == android.view.View.VISIBLE &&
                wv.zeratulSession.hasInputAirlock
            val loadingIndicators = if (!webMounted && !pairMounted && initialRevealAnim >= 0.99 && initialComposerFocused) 0 else 1
            val composerReady = (initialScreen == "chat") && loadingIndicators == 0
            val ttffMs = roundMs(nsToMs(tFrame1 - activityOnCreateStartNs))

            val tKey0 = System.nanoTime()
            wv.composerAirlock.setText("p")
            wv.composerAirlock.setSelection(1)
            wv.stepAndSyncImmediate(1f / 120f)
            val tKey1 = System.nanoTime()
            val firstKeyOk = wv.zeratulSession.getDraft() == "p"
            val ttftMs = if (composerReady && firstKeyOk) roundMs(nsToMs(tKey1 - activityOnCreateStartNs)) else -1.0

            wv.composerAirlock.setText("")
            val burstPhrase = "fix the race condition in auth"
            val keyLatMs = ArrayList<Double>(burstPhrase.length)
            val sb = StringBuilder(burstPhrase.length)
            for (ch in burstPhrase) {
                val tk0 = System.nanoTime()
                sb.append(ch)
                wv.composerAirlock.setText(sb.toString())
                wv.composerAirlock.setSelection(sb.length)
                wv.stepAndSyncImmediate(1f / 120f)
                keyLatMs.add(nsToMs(System.nanoTime() - tk0))
            }
            val burstOk = wv.zeratulSession.getDraft() == burstPhrase

            val frameCpuMs = ArrayList<Double>(60)
            for (i in 0 until 60) {
                val tf0 = System.nanoTime()
                wv.stepAndSyncImmediate(1f / 120f)
                frameCpuMs.add(nsToMs(System.nanoTime() - tf0))
            }

            val sortedKey = keyLatMs.sorted()
            val sortedCpu = frameCpuMs.sorted()
            val receipt = MobilePerfReceipt(
                ok = composerReady && firstKeyOk && burstOk,
                platform = "android-vulkan",
                initialScreen = initialScreen,
                uiMode = "zeratul",
                permissionMode = "bypassPermissions",
                webViewMounted = webMounted,
                initialRevealAnim = roundMs(initialRevealAnim),
                initialComposerFocused = initialComposerFocused,
                composerReadyOnFirstFrame = composerReady,
                loadingIndicatorsVisible = loadingIndicators,
                firstKeystrokeVerified = firstKeyOk,
                typingBurstVerified = burstOk,
                ttffMs = ttffMs,
                ttftMs = ttftMs,
                keystrokeToPixelP50Ms = roundMs(percentile(sortedKey, 0.50)),
                keystrokeToPixelP95Ms = roundMs(percentile(sortedKey, 0.95)),
                keystrokeToPixelMaxMs = roundMs(sortedKey.lastOrNull() ?: 0.0),
                frameCpuP50Ms = roundMs(percentile(sortedCpu, 0.50)),
                frameCpuP95Ms = roundMs(percentile(sortedCpu, 0.95)),
                phasesMs = linkedMapOf(
                    "activityBootstrapMs" to roundMs(nsToMs(tFrame0 - activityOnCreateStartNs)),
                    "firstFrameCpuMs" to roundMs(nsToMs(tFrame1 - tFrame0)),
                    "firstKeystrokeCpuMs" to roundMs(nsToMs(tKey1 - tKey0)),
                    "lastVulkanSubmitMs" to roundMs(wv.lastVulkanSubmitMs)
                )
            )
            val json = receipt.toJsonString()
            val outPath = activity.intent?.getStringExtra(MainActivity.EXTRA_PERF_BENCH_OUT)?.trim()
            val outFile = if (!outPath.isNullOrEmpty()) {
                File(outPath)
            } else {
                File(activity.cacheDir, "psionic-mobile-perf-receipt.json")
            }
            runCatching {
                outFile.parentFile?.mkdirs()
                outFile.writeText("$json\n", Charsets.UTF_8)
            }
            Log.i(LOG_TAG, "PSIONIC_PERF_RECEIPT_JSON:$json")
        }
    }

    private fun nsToMs(ns: Long): Double = max(0L, ns).toDouble() / 1_000_000.0

    private fun roundMs(v: Double): Double = round(v * 1000.0) / 1000.0

    private fun roundPositiveMs(ns: Long): Double {
        if (ns <= 0L) return 0.0
        return max(0.001, roundMs(nsToMs(ns)))
    }

    private fun percentile(sorted: List<Double>, p: Double): Double {
        if (sorted.isEmpty()) return 0.0
        val idx = min(sorted.size - 1, max(0, ceil(sorted.size.toDouble() * p).toInt() - 1))
        return sorted[idx]
    }

    private fun escapeJson(s: String): String = buildString(s.length + 4) {
        for (c in s) {
            when (c) {
                '"' -> append("\\\"")
                '\\' -> append("\\\\")
                '\n' -> append("\\n")
                '\r' -> append("\\r")
                '\t' -> append("\\t")
                else -> append(c)
            }
        }
    }
}
