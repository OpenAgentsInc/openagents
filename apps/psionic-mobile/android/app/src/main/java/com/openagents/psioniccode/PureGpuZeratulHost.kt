package com.openagents.psioniccode

import android.Manifest
import android.app.ActivityManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.RectF
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.os.SystemClock
import android.provider.Settings
import android.text.Editable
import android.text.InputType
import android.text.TextWatcher
import android.util.TypedValue
import android.view.Choreographer
import android.view.Gravity
import android.view.MotionEvent
import android.view.SurfaceHolder
import android.view.SurfaceView
import android.view.View
import android.view.ViewGroup
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityNodeProvider
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.widget.EditText
import android.widget.FrameLayout
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.lifecycleScope
import java.nio.ByteBuffer
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin

/**
 * Pure-GPU Tier-3 Zeratul 3D Workbench Host for Android (`#15080`, `SPEC.md` §2.4.B.4 & §3.2).
 *
 * Steady-state paired mobile runtime with `0` `WebView` / `0` `sandboxed_process` processes,
 * driven by `#authority` Coax `fenwick.coax` (`16,384` turns in O(log N)) + `zeratul_scene.coax`,
 * runtime `dlopen("libvulkan.so")` `coax spirv` modules, `CoalesceStaticLayoutGlyphAtlas`,
 * 1:1 multi-line `EditText` `InputAirlock`, TalkBack `A11yAirlock`, and zero-JSON `pmc_voice`.
 */
class PureGpuZeratulHost {
    data class TranscriptNode(
        val id: String,
        val kind: Int, // ZTURN_USER, ZTURN_ASSISTANT, ZTURN_TOOL_BURST, ZTURN_DIFF_CARD, ZTURN_ERROR_CARD
        var text: String,
        var toolName: String = "",
        var toolSummary: String = "",
        var toolOutput: String = "",
        var toolStatus: String = "ok",
        var burstCount: Int = 1,
        val burstSteps: MutableList<String> = mutableListOf(),
        var diffFilePath: String = "",
        var diffAdded: Int = 0,
        var diffRemoved: Int = 0,
        var expanded: Boolean = false,
        var streaming: Boolean = false,
        var heightPt: Float = 52f
    )

    data class PendingApproval(
        val approvalId: String,
        val numericId: Long,
        val slot: Int,
        val toolName: String,
        val summary: String,
        val riskBps: Int
    )

    data class A11yEntry(
        val virtualId: Int,
        val label: String,
        val isHeading: Boolean,
        val boundsPx: Rect,
        val onClick: (() -> Unit)?
    )

    class WorkbenchView(context: FragmentActivity) : FrameLayout(context), Choreographer.FrameCallback {
        val density: Float = resources.displayMetrics.density.coerceAtLeast(1f)
        val glyphAtlas = CoalesceStaticLayoutGlyphAtlas(density, context)
        val vulkanContext = CoalesceUi3dNative.VulkanContext()
        val zeratulSession: CoalesceUi3dNative.ZeratulSession
        val surfaceView = SurfaceView(context)
        val canvasView = ZeratulCanvasView(context)
        val composerAirlock = EditText(context)

        var onUserAction: ((String) -> Unit)? = null
        var isRenderLoopPaused: Boolean = true
            private set
        var lastVulkanSubmitMs: Double = 0.0
            private set
        var lastDrainDurationMs: Double = 0.0
            private set
        var renderedFrameCount: Int = 0
            private set

        val nodes = ArrayList<TranscriptNode>(64)
        val approvals = ArrayList<PendingApproval>(8)
        private val brokerSlotUsed = BooleanArray(32)
        var hostDisplayName: String = "Studio Mac"
        var hostReachability: String = "connected"
        var sessionStatus: String = "idle"
        var activeActivity: String = ""
        var isFollowingTail: Boolean = true
        var scrollYPt: Float = 0f
        var maxScrollYPt: Float = 0f
        var keyboardInsetPt: Float = 0f
        var menuOpen: Boolean = false
        var zealotGymOpen: Boolean = false
        var voiceCallOpen: Boolean = false
        var voiceCallPhase: String = "listening"
        var voiceCallMuted: Boolean = false
        var voiceCallCaption: String = ""
        var voiceCallVisualConsentKind: String? = null
        var voiceModeOpen: Boolean = false
        var isVoiceListening: Boolean = false
        var voicePartialPreview: String = ""
        var voiceActiveModelId: String = PsionicVoiceHost.RECOMMENDED_PARAKEET_MODEL_ID
        var voiceActiveModelShort: String = "Parakeet 110M"
        var voiceDowngradeRecommended: Boolean = false
        var voiceWaitingCellularModelId: String? = null
        var voiceQuickTileEnabled: Boolean = false
        var gymStage: Int = 0
        var gymProgressPct: Int = 0
        var gymStatusLine: String = "Stage 0/4 · Ready"
        var gymHeadroomLine: String = "Sampling headroom…"
        var computeTarget: String = "auto"

        private var hostStarted: Boolean = true
        private var lastFrameNanos: Long = 0L
        private var lastTelemetrySampleMs: Long = 0L
        private var startElapsedMs: Long = SystemClock.uptimeMillis()
        private var staticAllowance: Int = 3
        private var touchDownX: Float = 0f
        private var touchDownY: Float = 0f
        private var touchStartScrollY: Float = 0f
        private var isDraggingScroll: Boolean = false
        private var suppressWatcher: Boolean = false
        private var nextApprovalSeq: Long = 100L
        private var nextApprovalEpoch: Long = 1L
        private val a11yEntries = ArrayList<A11yEntry>(24)
        private val screenLoc = IntArray(2)

        init {
            val rm = runCatching {
                Settings.Global.getFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f
            }.getOrDefault(false)
            zeratulSession = CoalesceUi3dNative.ZeratulSession(reducedMotion = rm)
            sampleDeviceTelemetry(force = true)

            setBackgroundColor(Color.BLACK)
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_YES

            surfaceView.layoutParams = LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
            surfaceView.holder.addCallback(object : SurfaceHolder.Callback {
                override fun surfaceCreated(holder: SurfaceHolder) {
                    if (hostStarted) {
                        vulkanContext.resumeSubmissions()
                    }
                }
                override fun surfaceChanged(holder: SurfaceHolder, format: Int, width: Int, height: Int) {
                    if (width > 0 && height > 0) {
                        val ok = vulkanContext.attachSurface(holder.surface, width, height)
                        val hwShaders = vulkanContext.diagnostics().shaderModulesReady == 4
                        canvasView.visibility = if (ok && hwShaders) View.GONE else View.VISIBLE
                    }
                    if (hostStarted) {
                        vulkanContext.resumeSubmissions()
                        stepAndSyncImmediate(1f / 120f)
                        wakeRenderLoop()
                    }
                }
                override fun surfaceDestroyed(holder: SurfaceHolder) {
                    lastDrainDurationMs = vulkanContext.suspendAndDrain(150.0)
                    vulkanContext.detachSurface()
                    canvasView.visibility = View.VISIBLE
                }
            })
            addView(surfaceView)

            canvasView.layoutParams = LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
            canvasView.visibility = if (vulkanContext.diagnostics().shaderModulesReady == 4) View.GONE else View.VISIBLE
            addView(canvasView)

            composerAirlock.apply {
                background = null
                setBackgroundColor(Color.TRANSPARENT)
                setTextColor(Color.rgb(241, 245, 249))
                setHintTextColor(Color.argb(140, 118, 138, 168))
                hint = ""
                contentDescription = "Message composer"
                isSingleLine = false
                maxLines = 5
                inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES
                imeOptions = EditorInfo.IME_FLAG_NO_EXTRACT_UI
                gravity = Gravity.TOP or Gravity.START
                setTextSize(TypedValue.COMPLEX_UNIT_DIP, 14.5f)
                val padH = (14f * density).roundToInt()
                val padV = (11f * density).roundToInt()
                setPadding(padH, padV, padH, padV)
                addTextChangedListener(object : TextWatcher {
                    override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
                    override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {}
                    override fun afterTextChanged(s: Editable?) {
                        if (!suppressWatcher) {
                            zeratulSession.setDraft(s?.toString().orEmpty())
                            syncComposerLayout()
                            wakeRenderLoop()
                        }
                    }
                })
                setOnFocusChangeListener { _, _ -> wakeRenderLoop() }
            }
            addView(composerAirlock)
        }

        fun mapToolKind(name: String): Int = when (name.trim().lowercase()) {
            "read", "read_file", "view_file" -> CoalesceUi3dNative.ZTOOL_READ
            "glob", "find_by_name" -> CoalesceUi3dNative.ZTOOL_GLOB
            "grep", "grep_search", "rg" -> CoalesceUi3dNative.ZTOOL_GREP
            "list", "ls", "list_dir" -> CoalesceUi3dNative.ZTOOL_LIST
            "bash", "run_command", "exec" -> CoalesceUi3dNative.ZTOOL_BASH
            "edit", "edit_file", "patch" -> CoalesceUi3dNative.ZTOOL_EDIT
            "write", "write_file" -> CoalesceUi3dNative.ZTOOL_WRITE
            else -> CoalesceUi3dNative.ZTOOL_OTHER
        }

        fun ingestExploratoryToolStep(id: String, name: String, summary: String, output: String = "", status: String = "ok") {
            val code = mapToolKind(name)
            val stepLine = if (summary.isBlank()) name else "$name · $summary"
            val existing = nodes.firstOrNull { it.id == id }
            if (existing != null) {
                existing.toolName = name
                if (summary.isNotBlank()) existing.toolSummary = summary
                if (output.isNotBlank()) existing.toolOutput = output.take(600)
                existing.toolStatus = status
                wakeRenderLoop()
                return
            }
            val last = nodes.lastOrNull()
            if (last != null &&
                last.kind == CoalesceUi3dNative.ZTURN_TOOL_BURST &&
                CoalesceUi3dNative.zeratulIsExploratoryTool(mapToolKind(last.toolName)) &&
                CoalesceUi3dNative.zeratulShouldCoalesceBurst(CoalesceUi3dNative.ZTURN_TOOL_BURST, code)
            ) {
                last.burstCount += 1
                last.burstSteps.add(stepLine)
                last.toolName = name
                last.toolStatus = status
                if (output.isNotBlank()) {
                    last.toolOutput = if (last.toolOutput.isEmpty()) output.take(600) else "${last.toolOutput}\n$output".takeLast(600)
                }
                last.text = "Explored ${last.burstCount} steps"
                wakeRenderLoop()
                return
            }
            nodes.add(
                TranscriptNode(
                    id = id,
                    kind = CoalesceUi3dNative.ZTURN_TOOL_BURST,
                    text = if (summary.isBlank()) name else summary,
                    toolName = name,
                    toolSummary = summary,
                    toolOutput = output.take(600),
                    toolStatus = status,
                    burstCount = 1,
                    burstSteps = mutableListOf(stepLine)
                )
            )
            wakeRenderLoop()
        }

        fun ingestDiffCard(id: String, filePath: String, added: Int, removed: Int, patch: String) {
            val clean = filePath.ifBlank { "patch.diff" }
            val existing = nodes.firstOrNull { it.id == id }
            if (existing != null) {
                existing.diffFilePath = clean
                existing.diffAdded = max(0, added)
                existing.diffRemoved = max(0, removed)
                existing.text = patch.take(1200)
            } else {
                nodes.add(
                    TranscriptNode(
                        id = id,
                        kind = CoalesceUi3dNative.ZTURN_DIFF_CARD,
                        text = patch.take(1200),
                        diffFilePath = clean,
                        diffAdded = max(0, added),
                        diffRemoved = max(0, removed)
                    )
                )
            }
            wakeRenderLoop()
        }

        private fun allocateBrokerSlot(): Int {
            for (s in brokerSlotUsed.indices) {
                if (!brokerSlotUsed[s]) {
                    brokerSlotUsed[s] = true
                    return s
                }
            }
            return -1
        }

        fun releaseBrokerSlot(slot: Int) {
            if (slot in brokerSlotUsed.indices) {
                brokerSlotUsed[slot] = false
            }
        }

        fun clearAllApprovals() {
            approvals.clear()
            brokerSlotUsed.fill(false)
        }

        fun sampleDeviceTelemetry(force: Boolean = false) {
            val nowMs = SystemClock.uptimeMillis()
            if (!force && nowMs - lastTelemetrySampleMs < 1_500L) return
            lastTelemetrySampleMs = nowMs
            val am = context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
            val memInfo = ActivityManager.MemoryInfo()
            am?.getMemoryInfo(memInfo)
            val freeMb = (memInfo.availMem / (1024L * 1024L)).coerceAtLeast(1L)
            val memUsedPct = if (memInfo.totalMem > 0L) {
                (((memInfo.totalMem - memInfo.availMem) * 100L) / memInfo.totalMem).toInt().coerceIn(1, 99)
            } else {
                25
            }
            val pm = context.getSystemService(Context.POWER_SERVICE) as? PowerManager
            val rawThermal = if (Build.VERSION.SDK_INT >= 29 && pm != null) {
                runCatching { pm.currentThermalStatus }.getOrDefault(PowerManager.THERMAL_STATUS_NONE)
            } else {
                0
            }
            val (thermalCode, thermalWord) = when {
                rawThermal >= 4 -> 3 to "Critical"
                rawThermal == 3 -> 2 to "Serious"
                rawThermal in 1..2 -> 1 to "Fair"
                else -> 0 to "Nominal"
            }
            gymHeadroomLine = "Free ${freeMb} MB · $thermalWord"
            PmcNativeBridge.zealotSetThermalState(thermalCode)
            zeratulSession.setGymTelemetry(memUsedPct, thermalCode)
        }

        fun scoreApprovalRiskBps(toolName: String, summary: String): Int {
            val lower = "$toolName $summary".lowercase()
            var heuristic = when {
                lower.contains("rm -rf") || lower.contains("reset --hard") || lower.contains("clean -fd") ||
                    lower.contains("drop table") || lower.contains("sudo ") || lower.contains("| sh") -> 8800
                lower.contains("bash") || lower.contains("shell") || lower.contains("exec") || lower.contains("delete") -> 2800
                lower.contains("write") || lower.contains("edit") || lower.contains("patch") -> 1600
                else -> 700
            }
            val probeStr = runCatching {
                PmcNativeBridge.zealotProbeJson(
                    JSONObject()
                        .put("text", "$toolName: $summary")
                        .put("preset", "gate")
                        .toString()
                )
            }.getOrNull()
            if (!probeStr.isNullOrBlank()) {
                val parsed = runCatching { JSONObject(probeStr) }.getOrNull()
                val gate = parsed?.optJSONObject("gate")
                val pDest = gate?.optDouble("pDestructive", Double.NaN) ?: Double.NaN
                if (pDest.isFinite()) {
                    heuristic = max(heuristic, (pDest * 10_000.0).roundToInt().coerceIn(0, 10_000))
                }
                val verdict = parsed?.optJSONObject("dominance")?.optString("effectiveVerdict", "").orEmpty()
                if (verdict == "block") heuristic = max(heuristic, 8500)
                else if (verdict == "prompt") heuristic = max(heuristic, 4500)
            }
            return heuristic.coerceIn(0, 10_000)
        }

        fun scrubPromptSecrets(raw: String): String {
            val probeStr = runCatching {
                PmcNativeBridge.zealotProbeJson(
                    JSONObject()
                        .put("text", raw)
                        .put("preset", "redact_secrets")
                        .toString()
                )
            }.getOrNull()
            val fromProbe = probeStr?.let { s ->
                runCatching { JSONObject(s).optJSONObject("redact")?.optString("scrubbedText", "") }.getOrNull()
            }?.takeIf { it.isNotEmpty() }
            val candidate = fromProbe ?: raw
            return candidate
                .replace(Regex("AKIA[0-9A-Z]{16}"), "[REDACTED]")
                .replace(Regex("sk-[A-Za-z0-9_-]{20,}"), "[REDACTED]")
                .replace(Regex("gh[pousr]_[A-Za-z0-9]{24,}"), "[REDACTED]")
                .replace(Regex("nsec1[0-9a-z]{20,}"), "[REDACTED]")
                .replace(Regex("Bearer\\s+eyJ[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+"), "[REDACTED]")
        }

        fun enqueueApproval(approvalId: String, toolName: String, summary: String, riskBps: Int? = null) {
            if (approvals.any { it.approvalId == approvalId }) return
            val slot = allocateBrokerSlot()
            if (slot < 0) return
            val resolvedRisk = (riskBps ?: scoreApprovalRiskBps(toolName, summary)).coerceIn(0, 10_000)
            val numId = nextApprovalSeq++
            zeratulSession.approvalInit(slot, numId, resolvedRisk)
            approvals.add(PendingApproval(approvalId, numId, slot, toolName, summary, resolvedRisk))
            sessionStatus = "waiting_approval"
            activeActivity = "Needs approval"
            wakeRenderLoop()
        }

        fun trySettleApprovalSync(approvalId: String, decision: String, epochOverride: Long? = null): Boolean {
            val apr = approvals.firstOrNull { it.approvalId == approvalId } ?: return false
            val code = if (decision == "allow") CoalesceUi3dNative.ZAPPROVAL_ALLOWED else CoalesceUi3dNative.ZAPPROVAL_DENIED
            val ep = epochOverride ?: nextApprovalEpoch++
            val won = zeratulSession.approvalSettle(apr.slot, apr.numericId, code, ep)
            if (won) wakeRenderLoop()
            return won
        }

        fun setComposerDraftAndSelection(text: String, selStart: Int, selEnd: Int = selStart) {
            suppressWatcher = true
            composerAirlock.setText(text)
            val s = selStart.coerceIn(0, text.length)
            val e = selEnd.coerceIn(s, text.length)
            composerAirlock.setSelection(s, e)
            zeratulSession.setDraft(text)
            suppressWatcher = false
            syncComposerLayout()
            wakeRenderLoop()
        }

        fun applyDictationAtSelection(rawText: String, nowMs: Long = SystemClock.uptimeMillis()) {
            val clean = rawText.trim()
            if (clean.isEmpty()) return
            val prev = composerAirlock.text?.toString().orEmpty()
            val s = composerAirlock.selectionStart.coerceIn(0, prev.length)
            val e = composerAirlock.selectionEnd.coerceIn(s, prev.length)
            val startByte = prev.substring(0, s).toByteArray(Charsets.UTF_8).size
            val endByte = prev.substring(0, e).toByteArray(Charsets.UTF_8).size
            zeratulSession.setDraft(prev)
            val cursorByte = zeratulSession.applyDictationRange(startByte, endByte, clean, nowMs)
            if (cursorByte < 0) return
            val updated = zeratulSession.getDraft()
            val updatedBytes = updated.toByteArray(Charsets.UTF_8)
            val safeCursorByte = cursorByte.coerceIn(0, updatedBytes.size)
            val cursorChars = String(updatedBytes, 0, safeCursorByte, Charsets.UTF_8).length
            suppressWatcher = true
            composerAirlock.setText(updated)
            composerAirlock.setSelection(cursorChars.coerceIn(0, updated.length))
            suppressWatcher = false
            syncComposerLayout()
            wakeRenderLoop()
        }

        fun undoLastDictation(nowMs: Long = SystemClock.uptimeMillis()): Boolean {
            val ok = zeratulSession.undoDictation(nowMs)
            if (ok) {
                val restored = zeratulSession.getDraft()
                suppressWatcher = true
                composerAirlock.setText(restored)
                composerAirlock.setSelection(restored.length)
                suppressWatcher = false
                syncComposerLayout()
                wakeRenderLoop()
            }
            return ok
        }

        fun hasActiveDictationUndo(nowMs: Long = SystemClock.uptimeMillis()): Boolean =
            zeratulSession.hasDictationUndo(nowMs)

        fun captureScreenSnapshotPng(): ByteArray {
            val w = width.coerceAtLeast(360).coerceAtMost(1440)
            val h = height.coerceAtLeast(640).coerceAtMost(2880)
            return runCatching {
                val bmp = android.graphics.Bitmap.createBitmap(w, h, android.graphics.Bitmap.Config.ARGB_8888)
                val canvas = Canvas(bmp)
                canvas.drawColor(Color.BLACK)
                if (width > 0 && height > 0) {
                    draw(canvas)
                }
                val bos = java.io.ByteArrayOutputStream()
                val ok = bmp.compress(android.graphics.Bitmap.CompressFormat.PNG, 90, bos)
                bmp.recycle()
                if (ok) bos.toByteArray() else ByteArray(0)
            }.getOrDefault(ByteArray(0))
        }

        fun feedVoicePcmDirect(rmsQ15: Int, barsQ8: ByteArray, orbState: Int, isOpen: Boolean) {
            zeratulSession.ingestVoicePcm(rmsQ15, barsQ8, orbState, isOpen)
            voiceModeOpen = isOpen
            isVoiceListening = (orbState == CoalesceUi3dNative.ZVOICE_LISTENING)
            wakeRenderLoop()
        }

        fun populateSyntheticTurnsForBenchmark(count: Int) {
            nodes.clear()
            zeratulSession.clearTurns()
            val safe = count.coerceIn(0, 16_000)
            for (i in 0 until safe) {
                val isUser = (i % 2 == 0)
                nodes.add(
                    TranscriptNode(
                        id = "bench_$i",
                        kind = if (isUser) CoalesceUi3dNative.ZTURN_USER else CoalesceUi3dNative.ZTURN_ASSISTANT,
                        text = if (isUser) "Inspect Fenwick turn #$i" else "Verified O(log N) prefix sum at turn #$i."
                    )
                )
            }
            isFollowingTail = true
            wakeRenderLoop()
        }

        fun simulateKeyboardHeightPt(nextKbPt: Float) {
            keyboardInsetPt = max(0f, nextKbPt)
            val atBottom = (maxScrollYPt - scrollYPt) <= 48f
            isFollowingTail = CoalesceUi3dNative.zeratulScrollFollowNext(
                isFollowingTail,
                atBottom,
                CoalesceUi3dNative.SCROLL_EVT_KEYBOARD_SPRING
            )
            syncFenwickAndScroll()
            if (isFollowingTail) scrollYPt = maxScrollYPt
            syncComposerLayout()
            wakeRenderLoop()
        }

        fun simulateUserScrollUp(targetScrollYPt: Float) {
            syncFenwickAndScroll()
            scrollYPt = targetScrollYPt.coerceIn(0f, maxScrollYPt)
            val atBottom = (maxScrollYPt - scrollYPt) <= 48f
            isFollowingTail = CoalesceUi3dNative.zeratulScrollFollowNext(
                isFollowingTail,
                atBottom,
                CoalesceUi3dNative.SCROLL_EVT_USER_SCROLL_UP
            )
            wakeRenderLoop()
        }

        fun tapScrollToLatest() {
            isFollowingTail = CoalesceUi3dNative.zeratulScrollFollowNext(
                isFollowingTail,
                false,
                CoalesceUi3dNative.SCROLL_EVT_USER_SCROLL_TO_BOTTOM
            )
            scrollYPt = maxScrollYPt
            wakeRenderLoop()
        }

        private fun currentComposerLines(): Int {
            val txt = composerAirlock.text?.toString().orEmpty()
            if (txt.isEmpty()) return 1
            val newlines = txt.count { it == '\n' } + 1
            val wrapped = ceil(txt.length / 34.0).toInt().coerceAtLeast(1)
            return max(newlines, wrapped).coerceIn(1, 5)
        }

        private fun estimateTextWidthPt(text: String, isMono: Boolean, sizePt: Float): Float {
            val avgFactor = if (isMono) 0.60f else 0.54f
            return text.length * sizePt * avgFactor
        }

        private fun measureAssistantCardHeightPt(text: String, cardWPt: Float): Float {
            val usableW = max(160f, cardWPt - 28f)
            val blocks = PureGpuMarkdownTable.parseBlocks(text)
            if (blocks.isEmpty()) return 48f
            var y = 14f
            for (b in blocks) {
                when (b) {
                    is PureGpuMarkdownTable.MarkdownBlock.ProseLine -> {
                        val plain = PureGpuMarkdownTable.parseInlineSpans(b.text).joinToString("") { it.text }
                        val lines = PureGpuMarkdownTable.wrapText(plain, usableW) { estimateTextWidthPt(it, false, 14f) }
                        y += max(1, lines.size) * 20f
                    }
                    is PureGpuMarkdownTable.MarkdownBlock.CodeLine -> {
                        val lines = PureGpuMarkdownTable.wrapText(b.text, usableW - 12f) { estimateTextWidthPt(it, true, 12f) }
                        y += max(1, lines.size) * 16.5f
                    }
                    is PureGpuMarkdownTable.MarkdownBlock.Table -> {
                        val tbl = b.table
                        val colCount = max(1, tbl.headers.size)
                        val padX = 8f
                        val natW = FloatArray(colCount) { 48f }
                        val minW = FloatArray(colCount) { 48f }
                        for (c in 0 until colCount) {
                            val hp = PureGpuMarkdownTable.parseInlineSpans(tbl.headers[c]).joinToString("") { it.text }
                            natW[c] = max(natW[c], estimateTextWidthPt(hp, false, 12.5f) + padX * 2f + 4f)
                        }
                        for (row in tbl.rows) {
                            for (c in 0 until min(colCount, row.size)) {
                                val rp = PureGpuMarkdownTable.parseInlineSpans(row[c]).joinToString("") { it.text }
                                natW[c] = max(natW[c], estimateTextWidthPt(rp, false, 12.5f) + padX * 2f + 4f)
                            }
                        }
                        val colW = PureGpuMarkdownTable.computeColumnWidths(natW, minW, usableW)
                        var tblH = 0f
                        var hdrLines = 1
                        for (c in 0 until colCount) {
                            val hp = PureGpuMarkdownTable.parseInlineSpans(tbl.headers[c]).joinToString("") { it.text }
                            val wrapped = PureGpuMarkdownTable.wrapText(hp, max(24f, colW[c] - padX * 2f)) { estimateTextWidthPt(it, false, 12.5f) }
                            hdrLines = max(hdrLines, wrapped.size)
                        }
                        tblH += hdrLines * 17.5f + 15f
                        for (row in tbl.rows) {
                            var rowLines = 1
                            for (c in 0 until colCount) {
                                val cell = if (c < row.size) row[c] else ""
                                val rp = PureGpuMarkdownTable.parseInlineSpans(cell).joinToString("") { it.text }
                                val wrapped = PureGpuMarkdownTable.wrapText(rp, max(24f, colW[c] - padX * 2f)) { estimateTextWidthPt(it, false, 12.5f) }
                                rowLines = max(rowLines, wrapped.size)
                            }
                            tblH += rowLines * 17.5f + 13f
                        }
                        y += tblH + 14f
                    }
                }
            }
            return (y + 14f).coerceAtLeast(48f)
        }

        fun syncFenwickAndScroll(): Float {
            val vwPt = (width.takeIf { it > 0 } ?: 1080) / density
            val vhPt = (height.takeIf { it > 0 } ?: 2200) / density
            val fullW = max(220f, vwPt - 28f)
            val gapPt = 10f
            val nodeCap = min(nodes.size, 16_300)
            val totalItems = nodeCap + approvals.size
            for (i in 0 until nodeCap) {
                val n = nodes[i]
                val hPt = when (n.kind) {
                    CoalesceUi3dNative.ZTURN_TOOL_BURST -> if (n.expanded) (56f + max(1, n.burstSteps.size) * 16f + 16f) else 44f
                    CoalesceUi3dNative.ZTURN_DIFF_CARD -> {
                        val lineCnt = n.text.split('\n').size.coerceIn(1, if (n.expanded) 12 else 5)
                        52f + lineCnt * 16f
                    }
                    CoalesceUi3dNative.ZTURN_USER -> {
                        val lineCnt = max(n.text.count { it == '\n' } + 1, ceil(n.text.length / 32.0).toInt().coerceAtLeast(1))
                        (30f + lineCnt * 20f).coerceAtLeast(48f)
                    }
                    else -> measureAssistantCardHeightPt(n.text, fullW)
                }
                n.heightPt = hPt
                zeratulSession.upsertTurn(
                    index0Based = i,
                    kind = n.kind,
                    expanded = n.expanded,
                    burstCount = n.burstCount,
                    diffAdded = n.diffAdded,
                    diffRemoved = n.diffRemoved,
                    baseHeightPx = hPt.roundToInt(),
                    explicitHeightPx = ceil(hPt + gapPt).toLong(),
                    activeCount = totalItems
                )
            }
            for ((ai, apr) in approvals.withIndex()) {
                zeratulSession.upsertTurn(
                    index0Based = nodeCap + ai,
                    kind = CoalesceUi3dNative.ZTURN_APPROVAL_CARD,
                    expanded = false,
                    baseHeightPx = 108,
                    explicitHeightPx = 118L,
                    activeCount = totalItems
                )
            }
            if (totalItems == 0) zeratulSession.clearTurns()
            val totalPt = zeratulSession.fenwickTotalHeightPx().toFloat()
            val compH = CoalesceUi3dNative.zeratulComposerHeightPt(currentComposerLines())
            val voiceOffset = if (voiceModeOpen || isVoiceListening) 98f else 0f
            val visH = max(120f, vhPt - 64f - compH - voiceOffset - 24f)
            val targetScrollTop = CoalesceUi3dNative.zeratulScrollTargetTop(
                isFollowingTail = isFollowingTail && !isDraggingScroll,
                currentTopPx = scrollYPt.roundToInt().toLong().coerceAtLeast(0L),
                viewportHPx = visH.roundToInt().toLong().coerceAtLeast(1L),
                keyboardInsetPx = keyboardInsetPt.roundToInt().toLong().coerceAtLeast(0L),
                nextTotalHPx = (totalPt + 20f).roundToInt().toLong().coerceAtLeast(0L)
            ).toFloat()
            val effVisH = max(60f, visH - keyboardInsetPt)
            maxScrollYPt = max(0f, totalPt + 20f - effVisH)
            scrollYPt = if (isFollowingTail && !isDraggingScroll) {
                targetScrollTop.coerceAtLeast(maxScrollYPt)
            } else {
                scrollYPt.coerceIn(0f, maxScrollYPt)
            }
            return totalPt
        }

        fun syncComposerLayout() {
            val vwPt = (width.takeIf { it > 0 } ?: 1080) / density
            val vhPt = (height.takeIf { it > 0 } ?: 2200) / density
            val lines = currentComposerLines()
            val compHPt = CoalesceUi3dNative.zeratulComposerHeightPt(lines)
            val hasDraft = !composerAirlock.text.isNullOrBlank()
            val reserveRight = if (hasDraft && sessionStatus != "running") 126f else 82f
            val inpWPt = max(120f, vwPt - reserveRight)
            val compTopPt = vhPt - keyboardInsetPt - 14f - compHPt
            val hidden = menuOpen || zealotGymOpen || voiceCallOpen || isVoiceListening
            composerAirlock.visibility = if (hidden) View.GONE else View.VISIBLE
            if (!hidden) {
                val lp = (composerAirlock.layoutParams as? LayoutParams)
                    ?: LayoutParams((inpWPt * density).roundToInt(), (compHPt * density).roundToInt())
                val tw = (inpWPt * density).roundToInt().coerceAtLeast(80)
                val th = (compHPt * density).roundToInt().coerceAtLeast(40)
                val tx = (16f * density).roundToInt()
                val ty = (compTopPt * density).roundToInt().coerceAtLeast(0)
                if (lp.width != tw || lp.height != th || lp.leftMargin != tx || lp.topMargin != ty) {
                    lp.width = tw
                    lp.height = th
                    lp.leftMargin = tx
                    lp.topMargin = ty
                    composerAirlock.layoutParams = lp
                }
            }
        }

        fun stepAndSyncImmediate(dtSec: Float = 1f / 120f) {
            val sf = surfaceView.holder.surfaceFrame
            if (!vulkanContext.swapchainReady && surfaceView.holder.surface?.isValid == true && sf.width() > 0 && sf.height() > 0) {
                val ok = vulkanContext.attachSurface(surfaceView.holder.surface, sf.width(), sf.height())
                val hwShaders = vulkanContext.diagnostics().shaderModulesReady == 4
                canvasView.visibility = if (ok && hwShaders) View.GONE else View.VISIBLE
            }
            val wPx = surfaceView.width.takeIf { it > 0 } ?: sf.width().takeIf { it > 0 } ?: width.takeIf { it > 0 } ?: 1080
            val hPx = surfaceView.height.takeIf { it > 0 } ?: sf.height().takeIf { it > 0 } ?: height.takeIf { it > 0 } ?: 2200
            val vwPt = wPx / density
            val vhPt = hPx / density
            if (zealotGymOpen) {
                sampleDeviceTelemetry(force = false)
            }
            syncFenwickAndScroll()
            syncComposerLayout()
            zeratulSession.syncStateAndStep(
                isStreaming = sessionStatus == "running",
                isFollowingTail = isFollowingTail,
                menuOpen = menuOpen,
                composerFocused = composerAirlock.hasFocus(),
                composerLines = currentComposerLines(),
                scrollTopPx = scrollYPt.toLong().coerceAtLeast(0L),
                keyboardInsetPt = keyboardInsetPt,
                gymOpen = zealotGymOpen,
                gymStage = gymStage,
                gymProgressPct = gymProgressPct,
                vw = vwPt,
                vh = vhPt,
                dpr = density,
                topIn = 0f,
                botIn = 14f,
                dtRaw = dtSec
            )
            canvasView.rebuildGlyphsAndA11y(vwPt, vhPt)
            glyphAtlas.flushToVulkan(vulkanContext)
            lastVulkanSubmitMs = vulkanContext.submitZeratulFrame(zeratulSession)
            renderedFrameCount += 1
            if (canvasView.visibility == View.VISIBLE) {
                canvasView.invalidate()
            }
        }

        fun wakeRenderLoop() {
            staticAllowance = 3
            if (!hostStarted || !isRenderLoopPaused) return
            isRenderLoopPaused = false
            lastFrameNanos = 0L
            Choreographer.getInstance().postFrameCallback(this)
        }

        override fun doFrame(frameTimeNanos: Long) {
            if (!hostStarted || isRenderLoopPaused) return
            val dt = if (lastFrameNanos == 0L) (1f / 120f)
            else ((frameTimeNanos - lastFrameNanos) / 1_000_000_000.0).toFloat().coerceIn(0.001f, 0.05f)
            lastFrameNanos = frameTimeNanos
            stepAndSyncImmediate(dt)
            val isIdle = zeratulSession.isStatic &&
                sessionStatus != "running" &&
                !isVoiceListening &&
                !voiceModeOpen &&
                !voiceCallOpen &&
                !isDraggingScroll
            if (isIdle) {
                if (staticAllowance > 0) {
                    staticAllowance -= 1
                    Choreographer.getInstance().postFrameCallback(this)
                } else {
                    isRenderLoopPaused = true
                }
            } else {
                Choreographer.getInstance().postFrameCallback(this)
            }
        }

        fun onStartHost() {
            hostStarted = true
            vulkanContext.resumeSubmissions()
            wakeRenderLoop()
        }

        fun onStopHost(): Double {
            hostStarted = false
            isRenderLoopPaused = true
            Choreographer.getInstance().removeFrameCallback(this)
            lastDrainDurationMs = vulkanContext.suspendAndDrain(150.0)
            return lastDrainDurationMs
        }

        fun shutdown() {
            onStopHost()
            zeratulSession.close()
            vulkanContext.close()
            glyphAtlas.shutdown()
        }

        override fun onTouchEvent(event: MotionEvent): Boolean {
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    touchDownX = event.x
                    touchDownY = event.y
                    touchStartScrollY = scrollYPt
                    isDraggingScroll = false
                    wakeRenderLoop()
                    return true
                }
                MotionEvent.ACTION_MOVE -> {
                    if (!menuOpen && !zealotGymOpen && !voiceCallOpen && abs(event.y - touchDownY) > 12f * density) {
                        isDraggingScroll = true
                        val dyPt = (touchDownY - event.y) / density
                        scrollYPt = (touchStartScrollY + dyPt).coerceIn(0f, maxScrollYPt)
                        val atBottom = (maxScrollYPt - scrollYPt) <= 48f
                        if (dyPt < -8f) {
                            isFollowingTail = CoalesceUi3dNative.zeratulScrollFollowNext(
                                isFollowingTail, atBottom, CoalesceUi3dNative.SCROLL_EVT_USER_SCROLL_UP
                            )
                        }
                        wakeRenderLoop()
                    }
                    return true
                }
                MotionEvent.ACTION_UP -> {
                    if (isDraggingScroll) {
                        isDraggingScroll = false
                        val atBottom = (maxScrollYPt - scrollYPt) <= 48f
                        isFollowingTail = CoalesceUi3dNative.zeratulScrollFollowNext(
                            isFollowingTail, atBottom, CoalesceUi3dNative.SCROLL_EVT_USER_DRAG_SETTLE
                        )
                        wakeRenderLoop()
                        return true
                    }
                    val ix = event.x.roundToInt()
                    val iy = event.y.roundToInt()
                    val hit = a11yEntries.lastOrNull { it.onClick != null && it.boundsPx.contains(ix, iy) }
                    if (hit != null) {
                        hit.onClick?.invoke()
                        wakeRenderLoop()
                        return true
                    }
                    if (composerAirlock.hasFocus()) {
                        composerAirlock.clearFocus()
                        val imm = context.getSystemService(InputMethodManager::class.java)
                        imm?.hideSoftInputFromWindow(composerAirlock.windowToken, 0)
                    }
                    return true
                }
            }
            return super.onTouchEvent(event)
        }

        fun currentA11yEntries(): List<A11yEntry> = a11yEntries.toList()

        override fun getAccessibilityNodeProvider(): AccessibilityNodeProvider = a11yProvider

        private val a11yProvider = object : AccessibilityNodeProvider() {
            override fun createAccessibilityNodeInfo(virtualViewId: Int): AccessibilityNodeInfo? {
                if (virtualViewId == HOST_VIEW_ID) {
                    val root = AccessibilityNodeInfo.obtain(this@WorkbenchView)
                    onInitializeAccessibilityNodeInfo(root)
                    root.className = FrameLayout::class.java.name
                    for (entry in a11yEntries) {
                        root.addChild(this@WorkbenchView, entry.virtualId)
                    }
                    if (composerAirlock.visibility == View.VISIBLE) {
                        root.addChild(composerAirlock)
                    }
                    return root
                }
                val entry = a11yEntries.firstOrNull { it.virtualId == virtualViewId } ?: return null
                val info = AccessibilityNodeInfo.obtain(this@WorkbenchView, virtualViewId)
                info.packageName = context.packageName
                info.setParent(this@WorkbenchView)
                info.text = entry.label
                info.contentDescription = entry.label
                info.isVisibleToUser = true
                info.isEnabled = true
                if (entry.onClick != null) {
                    info.className = "android.widget.Button"
                    info.isClickable = true
                    info.addAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_CLICK)
                } else {
                    info.className = "android.widget.TextView"
                    if (entry.isHeading) info.isHeading = true
                }
                getLocationOnScreen(screenLoc)
                val screenRect = Rect(entry.boundsPx)
                screenRect.offset(screenLoc[0], screenLoc[1])
                info.setBoundsInParent(entry.boundsPx)
                info.setBoundsInScreen(screenRect)
                return info
            }

            override fun performAction(virtualViewId: Int, action: Int, arguments: Bundle?): Boolean {
                if (virtualViewId == HOST_VIEW_ID) {
                    return this@WorkbenchView.performAccessibilityAction(action, arguments)
                }
                if (action == AccessibilityNodeInfo.ACTION_CLICK) {
                    val entry = a11yEntries.firstOrNull { it.virtualId == virtualViewId } ?: return false
                    entry.onClick?.invoke() ?: return false
                    sendAccessibilityEvent(AccessibilityEvent.TYPE_VIEW_CLICKED)
                    wakeRenderLoop()
                    return true
                }
                return false
            }
        }

        inner class ZeratulCanvasView(ctx: android.content.Context) : View(ctx) {
            private val fillPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
            private val strokePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }
            private val bmpPaint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
            private val tmpRect = RectF()

            private val cCard = Color.argb(232, 8, 16, 30)
            private val cCardUser = Color.argb(238, 13, 25, 46)
            private val cWell = Color.argb(235, 5, 10, 20)
            private val cBtn = Color.argb(240, 12, 24, 44)
            private val cBtnPrim = Color.argb(245, 14, 42, 70)
            private val cBtnDanger = Color.argb(240, 45, 11, 14)
            private val cInk = Color.rgb(241, 245, 249)
            private val cMuted = Color.rgb(112, 142, 178)
            private val cAccent = Color.rgb(107, 195, 216) // #6bc3d8 Darklit v2 active accent
            private val cIce = Color.rgb(186, 230, 253)
            private val cOk = Color.rgb(52, 211, 153)
            private val cWarn = Color.rgb(245, 158, 11)
            private val cAlert = Color.rgb(239, 68, 68)

            private var activeInstBuf: ByteBuffer? = null
            private var activeInstCount: Int = 0
            private var activeGlyphBuf: ByteBuffer? = null
            private var activeGlyphCount: Int = 0
            private var clipMinY: Float = 0f
            private var clipMaxY: Float = 16384f

            private fun drawSlab(c: Canvas?, xPt: Float, yPt: Float, wPt: Float, hPt: Float, rPt: Float, fill: Int, border: Int, kind: Float = 3f) {
                if (c != null) {
                    tmpRect.set(xPt * density, yPt * density, (xPt + wPt) * density, (yPt + hPt) * density)
                    fillPaint.color = fill
                    c.drawRoundRect(tmpRect, rPt * density, rPt * density, fillPaint)
                    if (border != 0) {
                        strokePaint.color = border
                        strokePaint.strokeWidth = 1.1f * density
                        c.drawRoundRect(tmpRect, rPt * density, rPt * density, strokePaint)
                    }
                }
                val ibuf = activeInstBuf
                if (ibuf != null && activeInstCount < 128 && Color.alpha(fill) > 0 && wPt >= 2f && hPt >= 2f) {
                    val base = activeInstCount * CoalesceUi3dNative.SIZEOF_UI3D_INSTANCE
                    ibuf.putFloat(base + 0, xPt)
                    ibuf.putFloat(base + 4, yPt)
                    ibuf.putFloat(base + 8, wPt)
                    ibuf.putFloat(base + 12, hPt)
                    ibuf.putFloat(base + 16, 0f)
                    ibuf.putFloat(base + 20, clipMinY)
                    ibuf.putFloat(base + 24, 16384f)
                    ibuf.putFloat(base + 28, clipMaxY)
                    ibuf.putFloat(base + 32, Color.red(fill) / 255f)
                    ibuf.putFloat(base + 36, Color.green(fill) / 255f)
                    ibuf.putFloat(base + 40, Color.blue(fill) / 255f)
                    ibuf.putFloat(base + 44, Color.alpha(fill) / 255f)
                    if (border != 0) {
                        ibuf.putFloat(base + 48, Color.red(border) / 255f)
                        ibuf.putFloat(base + 52, Color.green(border) / 255f)
                        ibuf.putFloat(base + 56, Color.blue(border) / 255f)
                        ibuf.putFloat(base + 60, 1f)
                    } else {
                        ibuf.putFloat(base + 48, 0f)
                        ibuf.putFloat(base + 52, 0f)
                        ibuf.putFloat(base + 56, 0f)
                        ibuf.putFloat(base + 60, 0f)
                    }
                    ibuf.putFloat(base + 64, rPt)
                    ibuf.putFloat(base + 68, 3f)
                    ibuf.putFloat(base + 72, 0f)
                    ibuf.putFloat(base + 76, kind)
                    ibuf.putFloat(base + 80, 0f)
                    ibuf.putFloat(base + 84, 0f)
                    ibuf.putFloat(base + 88, if (border != 0) (Color.alpha(border) / 255f).coerceIn(0.42f, 1f) else 0f)
                    ibuf.putFloat(base + 92, 0f)
                    activeInstCount += 1
                }
            }

            private fun drawRing(c: Canvas?, cxPt: Float, cyPt: Float, rPt: Float, color: Int) {
                if (c != null) {
                    strokePaint.color = color
                    strokePaint.strokeWidth = 1.8f * density
                    c.drawCircle(cxPt * density, cyPt * density, rPt * density, strokePaint)
                }
                if (activeInstBuf != null) {
                    val ringFill = Color.argb(38, Color.red(color), Color.green(color), Color.blue(color))
                    drawSlab(null, cxPt - rPt, cyPt - rPt, rPt * 2f, rPt * 2f, rPt, ringFill, color, 3f)
                }
            }

            private fun drawText(c: Canvas?, text: String, xPt: Float, yPt: Float, isMono: Boolean, sizePt: Float, weight: Int, col: Int, center: Boolean = false) {
                if (c != null) {
                    glyphAtlas.drawShiftedRun(c, bmpPaint, text, isMono, sizePt, weight, xPt, yPt, 0f, 0f, col, center)
                }
                val gbuf = activeGlyphBuf
                if (gbuf != null) {
                    activeGlyphCount = glyphAtlas.packShiftedRun(
                        glyphsBuf = gbuf,
                        quadIndex = activeGlyphCount,
                        maxQuads = 512,
                        text = text,
                        isMono = isMono,
                        fontSizePt = sizePt,
                        weight = weight,
                        xPt = xPt,
                        yPt = yPt,
                        shiftXPt = 0f,
                        shiftYPt = 0f,
                        colorArgb = col,
                        alignCenter = center,
                        clipMinXPt = 0f,
                        clipMinYPt = clipMinY,
                        clipMaxXPt = 16384f,
                        clipMaxYPt = clipMaxY
                    )
                }
            }

            private fun addA11y(id: Int, label: String, xPt: Float, yPt: Float, wPt: Float, hPt: Float, heading: Boolean = false, onClick: (() -> Unit)? = null) {
                a11yEntries.add(
                    A11yEntry(
                        virtualId = id,
                        label = label,
                        isHeading = heading,
                        boundsPx = Rect(
                            (xPt * density).roundToInt(),
                            (yPt * density).roundToInt(),
                            ((xPt + wPt) * density).roundToInt(),
                            ((yPt + hPt) * density).roundToInt()
                        ),
                        onClick = onClick
                    )
                )
            }

            fun rebuildGlyphsAndA11y(vwPt: Float, vhPt: Float) {
                activeInstBuf = zeratulSession.instancesBuf
                activeInstCount = 0
                activeGlyphBuf = zeratulSession.glyphsBuf
                activeGlyphCount = 0
                renderOrPackScene(null, vwPt, vhPt)
                zeratulSession.headerBuf.putInt(8, activeInstCount)
                zeratulSession.setGlyphCount(activeGlyphCount)
                activeInstBuf = null
                activeGlyphBuf = null
            }

            override fun onDraw(canvas: Canvas) {
                if (!vulkanContext.swapchainReady) {
                    canvas.drawColor(Color.BLACK)
                }
                val vwPt = width / density
                val vhPt = height / density
                activeInstBuf = null
                activeGlyphBuf = null
                renderOrPackScene(canvas, vwPt, vhPt)
            }

            private fun renderOrPackScene(canvas: Canvas?, vwPt: Float, vhPt: Float) {
                if (vwPt <= 10f || vhPt <= 10f) return
                a11yEntries.clear()
                clipMinY = 0f
                clipMaxY = 16384f

                val headerHPt = 54f
                val compHPt = CoalesceUi3dNative.zeratulComposerHeightPt(currentComposerLines())
                val compTopPt = vhPt - keyboardInsetPt - 14f - compHPt
                val showVoice = voiceModeOpen || isVoiceListening
                val voiceDockPt = if (showVoice) 96f else 0f
                val scrollBottomPt = compTopPt - 8f - voiceDockPt
                val cardX = 14f
                val fullW = max(220f, vwPt - 28f)

                // 1. Transcript via O(log N) Fenwick BIT
                canvas?.save()
                canvas?.clipRect(0f, headerHPt * density, (vwPt * density), scrollBottomPt * density)
                clipMinY = headerHPt
                clipMaxY = max(headerHPt + 1f, scrollBottomPt)
                val nodeCap = min(nodes.size, 16_300)
                if (nodeCap == 0 && approvals.isEmpty()) {
                    val cy = headerHPt + (scrollBottomPt - headerHPt) * 0.44f
                    drawRing(canvas, vwPt * 0.5f, cy - 22f, 12f, cAccent)
                    drawText(canvas, "Speak, and Zeratul shall act.", vwPt * 0.5f, cy + 4f, false, 14f, 500, cMuted, true)
                } else {
                    val startIdx = if (nodeCap > 0) zeratulSession.fenwickFirstVisible(max(0L, (scrollYPt - 24f).toLong())).coerceIn(0, max(0, nodeCap - 1)) else 0
                    val prefixBefore = if (startIdx > 0) zeratulSession.fenwickPrefixPx(startIdx).toFloat() else 0f
                    var curY = headerHPt + 10f - scrollYPt + prefixBefore
                    for (i in startIdx until nodeCap) {
                        val n = nodes[i]
                        val h = n.heightPt
                        val top = curY
                        curY += ceil(h + 10f).toFloat()
                        if (top + h < headerHPt - 20f) continue
                        if (top > scrollBottomPt + 20f) break
                        when (n.kind) {
                            CoalesceUi3dNative.ZTURN_USER -> {
                                val uw = fullW * 0.78f
                                val ux = vwPt - 14f - uw
                                drawSlab(canvas, ux, top, uw, h, 14f, cCardUser, Color.argb(110, 107, 195, 216))
                                var ly = top + 13f
                                for (ln in n.text.split('\n').take(4)) {
                                    drawText(canvas, ln.take(42), ux + 14f, ly, false, 14f, 500, cInk)
                                    ly += 20f
                                }
                            }
                            CoalesceUi3dNative.ZTURN_TOOL_BURST -> {
                                drawSlab(canvas, cardX, top, fullW, h, 11f, cWell, Color.argb(96, 52, 211, 153))
                                drawRing(canvas, cardX + 18f, top + 21f, 5.5f, cOk)
                                val title = if (n.burstCount > 1) "Explored ${n.burstCount} steps · ${n.toolName}" else "${n.toolName} · ${n.toolSummary.take(24)}"
                                drawText(canvas, title, cardX + 32f, top + 13f, true, 11.5f, 500, cInk)
                                val tog = if (n.expanded) "Hide" else "Show"
                                drawText(canvas, tog, cardX + fullW - 42f, top + 13f, true, 11.5f, 500, cAccent)
                                if (n.expanded) {
                                    var sy = top + 40f
                                    for (st in n.burstSteps.take(6)) {
                                        drawText(canvas, st.take(46), cardX + 20f, sy, true, 11f, 450, cMuted)
                                        sy += 16f
                                    }
                                }
                                if (!menuOpen && !zealotGymOpen) {
                                    val idx = i
                                    val a11yLbl = if (n.burstCount > 1) "Explored ${n.burstCount} steps" else "Tool ${n.toolName}"
                                    addA11y(2000 + idx, a11yLbl, cardX, top, fullW, 42f) {
                                        nodes[idx].expanded = !nodes[idx].expanded
                                    }
                                }
                            }
                            CoalesceUi3dNative.ZTURN_DIFF_CARD -> {
                                drawSlab(canvas, cardX, top, fullW, h, 12f, cCard, Color.argb(110, 107, 195, 216))
                                drawRing(canvas, cardX + 18f, top + 20f, 5.5f, cOk)
                                drawText(canvas, n.diffFilePath.take(32), cardX + 32f, top + 12f, true, 11.5f, 500, cIce)
                                drawText(canvas, "+${n.diffAdded} -${n.diffRemoved}", cardX + fullW - 64f, top + 12f, true, 11.5f, 600, cOk)
                                var dy = top + 38f
                                for (ln in n.text.split('\n').take(if (n.expanded) 10 else 4)) {
                                    val col = when {
                                        ln.startsWith("+") -> cOk
                                        ln.startsWith("-") -> cAlert
                                        else -> cMuted
                                    }
                                    drawText(canvas, ln.take(48), cardX + 18f, dy, true, 11f, 450, col)
                                    dy += 16f
                                }
                            }
                            else -> {
                                drawSlab(canvas, cardX, top, fullW, h, 14f, cCard, Color.argb(90, 107, 195, 216))
                                val usableW = max(160f, fullW - 28f)
                                val blocks = PureGpuMarkdownTable.parseBlocks(n.text)
                                var ly = top + 14f
                                for (blk in blocks) {
                                    when (blk) {
                                        is PureGpuMarkdownTable.MarkdownBlock.ProseLine -> {
                                            val spans = PureGpuMarkdownTable.parseInlineSpans(blk.text)
                                            val plain = spans.joinToString("") { it.text }
                                            val hasBold = blk.isHeading || spans.any { it.isBold }
                                            val hasOnlyCode = spans.size == 1 && spans[0].isCode
                                            val wrapped = PureGpuMarkdownTable.wrapText(plain, usableW) { estimateTextWidthPt(it, hasOnlyCode, 14f) }
                                            for (wl in wrapped) {
                                                if (ly > top + h - 8f) break
                                                drawText(canvas, wl, cardX + 14f, ly, hasOnlyCode, 14f, if (hasBold) 600 else 450, if (blk.isHeading) cIce else cInk)
                                                ly += 20f
                                            }
                                        }
                                        is PureGpuMarkdownTable.MarkdownBlock.CodeLine -> {
                                            val wrapped = PureGpuMarkdownTable.wrapText(blk.text, usableW - 12f) { estimateTextWidthPt(it, true, 12f) }
                                            for (wl in wrapped) {
                                                if (ly > top + h - 8f) break
                                                drawText(canvas, wl, cardX + 18f, ly, true, 12f, 450, cIce)
                                                ly += 16.5f
                                            }
                                        }
                                        is PureGpuMarkdownTable.MarkdownBlock.Table -> {
                                            val tbl = blk.table
                                            val colCount = max(1, tbl.headers.size)
                                            val padX = 8f
                                            val tblX = cardX + 14f
                                            val tblTop = ly + 2f
                                            val natW = FloatArray(colCount) { 48f }
                                            val minW = FloatArray(colCount) { 48f }
                                            for (c in 0 until colCount) {
                                                val hp = PureGpuMarkdownTable.parseInlineSpans(tbl.headers[c]).joinToString("") { it.text }
                                                natW[c] = max(natW[c], estimateTextWidthPt(hp, false, 12.5f) + padX * 2f + 4f)
                                            }
                                            for (row in tbl.rows) {
                                                for (c in 0 until min(colCount, row.size)) {
                                                    val rp = PureGpuMarkdownTable.parseInlineSpans(row[c]).joinToString("") { it.text }
                                                    natW[c] = max(natW[c], estimateTextWidthPt(rp, false, 12.5f) + padX * 2f + 4f)
                                                }
                                            }
                                            val colW = PureGpuMarkdownTable.computeColumnWidths(natW, minW, usableW)
                                            val colX = FloatArray(colCount)
                                            var accX = tblX
                                            for (c in 0 until colCount) {
                                                colX[c] = accX
                                                accX += colW[c]
                                            }

                                            // Pre-wrap header & body rows so outerBox renders behind bands & dividers
                                            val hdrWrapped = List(colCount) { c ->
                                                val hp = PureGpuMarkdownTable.parseInlineSpans(tbl.headers[c]).joinToString("") { it.text }
                                                PureGpuMarkdownTable.wrapText(hp, max(24f, colW[c] - padX * 2f)) { estimateTextWidthPt(it, false, 12.5f) }
                                            }
                                            val hdrH = max(1, hdrWrapped.maxOf { it.size }) * 17.5f + 15f
                                            val bodyWrapped = tbl.rows.map { row ->
                                                List(colCount) { c ->
                                                    val cell = if (c < row.size) row[c] else ""
                                                    val rp = PureGpuMarkdownTable.parseInlineSpans(cell).joinToString("") { it.text }
                                                    PureGpuMarkdownTable.wrapText(rp, max(24f, colW[c] - padX * 2f)) { estimateTextWidthPt(it, false, 12.5f) }
                                                }
                                            }
                                            val rowHeights = bodyWrapped.map { rw -> max(1, rw.maxOf { it.size }) * 17.5f + 13f }
                                            val totalTblH = hdrH + rowHeights.sum()

                                            // Canonical Darklit v2 Table slabs (matching macOS & iOS PureGpuTableTheme)
                                            drawSlab(canvas, tblX, tblTop, usableW, totalTblH, PureGpuMarkdownTable.Theme.outerRadiusPt, PureGpuMarkdownTable.Theme.outerBoxFill, PureGpuMarkdownTable.Theme.outerBoxBorder)
                                            drawSlab(canvas, tblX + 1f, tblTop + 1f, usableW - 2f, max(1f, hdrH - 1f), PureGpuMarkdownTable.Theme.headerRadiusPt, PureGpuMarkdownTable.Theme.headerBandFill, 0)
                                            if (tbl.rows.isNotEmpty()) {
                                                drawSlab(canvas, tblX + 1f, tblTop + hdrH, usableW - 2f, 1f, 0f, PureGpuMarkdownTable.Theme.headerDividerFill, 0)
                                            }

                                            // Header cells
                                            for (c in 0 until colCount) {
                                                val innerW = max(24f, colW[c] - padX * 2f)
                                                val align = if (c < tbl.alignments.size) tbl.alignments[c] else PureGpuMarkdownTable.Align.LEFT
                                                hdrWrapped[c].forEachIndexed { lineI, lineTxt ->
                                                    val lw = estimateTextWidthPt(lineTxt, false, 12.5f)
                                                    val dx = PureGpuMarkdownTable.alignmentOffset(align, innerW, lw)
                                                    drawText(canvas, lineTxt, colX[c] + padX + dx, tblTop + 7.5f + lineI * 17.5f, false, 12.5f, 600, cIce)
                                                }
                                            }

                                            // Body rows
                                            var curRowY = tblTop + hdrH
                                            bodyWrapped.forEachIndexed { ri, rowCells ->
                                                val rH = rowHeights[ri]
                                                if (ri % 2 == 1) {
                                                    drawSlab(canvas, tblX + 1f, curRowY, usableW - 2f, rH, 0f, PureGpuMarkdownTable.Theme.zebraRowFill, 0)
                                                }
                                                if (ri > 0) {
                                                    drawSlab(canvas, tblX + 1f, curRowY, usableW - 2f, 1f, 0f, PureGpuMarkdownTable.Theme.rowDividerFill, 0)
                                                }
                                                for (c in 0 until colCount) {
                                                    val innerW = max(24f, colW[c] - padX * 2f)
                                                    val align = if (c < tbl.alignments.size) tbl.alignments[c] else PureGpuMarkdownTable.Align.LEFT
                                                    val rawCell = if (c < tbl.rows[ri].size) tbl.rows[ri][c] else ""
                                                    val spans = PureGpuMarkdownTable.parseInlineSpans(rawCell)
                                                    val isPureCode = spans.size == 1 && spans[0].isCode
                                                    rowCells[c].forEachIndexed { lineI, lineTxt ->
                                                        val lw = estimateTextWidthPt(lineTxt, isPureCode, 12.5f)
                                                        val dx = PureGpuMarkdownTable.alignmentOffset(align, innerW, lw)
                                                        val tx = colX[c] + padX + dx
                                                        val ty = curRowY + 6.5f + lineI * 17.5f
                                                        if (isPureCode && lineTxt.isNotEmpty()) {
                                                            drawSlab(canvas, tx - 3f, ty - 2f, min(innerW, lw + 6f), 16.5f, PureGpuMarkdownTable.Theme.codePillRadiusPt, PureGpuMarkdownTable.Theme.codePillFill, PureGpuMarkdownTable.Theme.codePillBorder)
                                                        }
                                                        drawText(canvas, lineTxt, tx, ty, isPureCode, 12.5f, 450, if (isPureCode) cAccent else cInk)
                                                    }
                                                }
                                                curRowY += rH
                                            }

                                            // Vertical column dividers
                                            for (c in 1 until colCount) {
                                                drawSlab(canvas, colX[c], tblTop + 1f, 1f, max(1f, totalTblH - 2f), 0f, PureGpuMarkdownTable.Theme.colDividerFill, 0)
                                            }
                                            ly = tblTop + totalTblH + 12f
                                        }
                                    }
                                }
                                if (!menuOpen && !zealotGymOpen && i == nodeCap - 1) {
                                    addA11y(1999, n.text, cardX, top, fullW, h)
                                }
                            }
                        }
                    }
                    var aprTop = headerHPt + 10f - scrollYPt + (if (nodeCap > 0) zeratulSession.fenwickPrefixPx(nodeCap).toFloat() else 0f)
                    for ((ai, apr) in approvals.withIndex()) {
                        drawSlab(canvas, cardX, aprTop, fullW, 108f, 14f, cCard, Color.argb(150, 245, 158, 11))
                        drawRing(canvas, cardX + 18f, aprTop + 19f, 5.5f, cWarn)
                        drawText(canvas, "Approval · ${apr.toolName}", cardX + 32f, aprTop + 11f, false, 14f, 600, cInk)
                        drawSlab(canvas, cardX + 12f, aprTop + 34f, fullW - 24f, 26f, 8f, cWell, Color.argb(70, 107, 195, 216))
                        drawText(canvas, apr.summary.take(40), cardX + 20f, aprTop + 40f, true, 11.5f, 450, cIce)
                        val bw = (fullW - 32f) * 0.5f
                        val by = aprTop + 68f
                        drawSlab(canvas, cardX + 12f, by, bw, 30f, 8f, cBtnPrim, cOk)
                        drawText(canvas, "Allow", cardX + 12f + bw * 0.5f, by + 7f, false, 13.5f, 600, cOk, true)
                        val dx = cardX + 20f + bw
                        drawSlab(canvas, dx, by, bw, 30f, 8f, cBtnDanger, cAlert)
                        drawText(canvas, "Deny", dx + bw * 0.5f, by + 7f, false, 13.5f, 600, cAlert, true)
                        if (!menuOpen && !zealotGymOpen) {
                            val aid = apr.approvalId
                            addA11y(3000 + ai * 2, "Allow", cardX + 12f, by, bw, 30f) { onUserAction?.invoke("allow:$aid") }
                            addA11y(3001 + ai * 2, "Deny", dx, by, bw, 30f) { onUserAction?.invoke("deny:$aid") }
                        }
                        aprTop += 118f
                    }
                }
                canvas?.restore()
                clipMinY = 0f
                clipMaxY = 16384f

                // 2. Sticky Header
                drawSlab(canvas, 0f, 0f, vwPt, headerHPt, 0f, Color.argb(230, 0, 0, 0), 0)
                drawRing(canvas, 22f, 28f, 6f, if (sessionStatus == "running") cAccent else cOk)
                drawText(canvas, "Zeratul", 36f, 16f, false, 19f, 600, cInk)
                if (activeActivity.isNotBlank()) {
                    drawText(canvas, activeActivity.take(22), 114f, 20f, false, 11.5f, 500, cMuted)
                }
                val vBtnX = vwPt - 134f
                val nBtnX = vwPt - 92f
                val mBtnX = vwPt - 50f
                drawSlab(canvas, vBtnX, 11f, 34f, 34f, 10f, if (showVoice) cBtnPrim else cBtn, cAccent)
                drawText(canvas, "|||", vBtnX + 17f, 19f, true, 12f, 600, cIce, true)
                drawSlab(canvas, nBtnX, 11f, 34f, 34f, 10f, cBtn, cAccent)
                drawText(canvas, "+", nBtnX + 17f, 17f, false, 18f, 600, cInk, true)
                drawSlab(canvas, mBtnX, 11f, 34f, 34f, 10f, cBtn, cAccent)
                drawText(canvas, "•••", mBtnX + 17f, 19f, false, 13f, 600, cInk, true)

                if (!menuOpen && !zealotGymOpen) {
                    addA11y(1001, "Zeratul", 16f, 10f, 110f, 36f, heading = true)
                    addA11y(1002, "Voice mode", vBtnX, 11f, 34f, 34f) {
                        onUserAction?.invoke("toggle_voice")
                    }
                    addA11y(1003, "New chat", nBtnX, 11f, 34f, 34f) { onUserAction?.invoke("new_chat") }
                    addA11y(1004, "Menu", mBtnX, 11f, 34f, 34f) { menuOpen = true; syncComposerLayout() }
                }

                // 3. Voice Ribbon (120 Hz 16-bar Dot-Scope) + Undo + Latest pills
                if (showVoice) {
                    val vcTop = compTopPt - voiceDockPt + 4f
                    drawSlab(canvas, cardX, vcTop, fullW, 86f, 15f, cCard, cAccent)
                    if (canvas != null) {
                        drawRing(canvas, cardX + 20f, vcTop + 20f, 6f, cAccent)
                    }
                    val voiceLbl = if (isVoiceListening) "Voice Mode · Listening" else "Voice Mode · Ready"
                    drawText(canvas, voiceLbl, cardX + 42f, vcTop + 12f, false, 13.5f, 600, cInk)
                    if (canvas != null) {
                        val barAreaW = fullW - 28f
                        val barStep = barAreaW / 16f
                        val elapsedSec = (SystemClock.uptimeMillis() - startElapsedMs) / 1000f
                        for (b in 0 until 16) {
                            val live = zeratulSession.voiceBar(b)
                            val amp = if (live > 0.02f) live else (0.22f + 0.2f * sin(elapsedSec * 6f + b * 0.5f)).coerceIn(0.08f, 0.95f)
                            val bh = 6f + amp * 30f
                            drawSlab(canvas, cardX + 14f + b * barStep, vcTop + 56f - bh * 0.5f, max(4f, barStep - 4f), bh, 3f, cAccent, 0)
                        }
                    }
                }

                if (!isFollowingTail && maxScrollYPt > 40f && !menuOpen && !zealotGymOpen) {
                    val lx = (vwPt - 88f) * 0.5f
                    val ly = compTopPt - voiceDockPt - 36f
                    drawSlab(canvas, lx, ly, 88f, 28f, 14f, cBtnPrim, cAccent)
                    drawText(canvas, "↓ Latest", lx + 44f, ly + 6f, false, 12.5f, 500, cIce, true)
                    addA11y(1010, "Latest", lx, ly, 88f, 28f) { tapScrollToLatest() }
                }

                if (hasActiveDictationUndo() && !menuOpen && !zealotGymOpen) {
                    val ux = vwPt - 86f
                    val uy = compTopPt - voiceDockPt - 36f
                    drawSlab(canvas, ux, uy, 70f, 28f, 14f, cBtn, cAccent)
                    drawText(canvas, "Undo", ux + 35f, uy + 6f, false, 12.5f, 500, cIce, true)
                    addA11y(1011, "Undo", ux, uy, 70f, 28f) { undoLastDictation() }
                }

                // 4. Multi-line Composer Frame + Morphing Mic <-> Send <-> Stop
                val hasDraft = !composerAirlock.text.isNullOrBlank()
                val showGhostMic = hasDraft && sessionStatus != "running"
                val inpWPt = max(120f, vwPt - (if (showGhostMic) 126f else 82f))
                drawSlab(canvas, 16f, compTopPt, inpWPt, compHPt, 22f, cWell, if (composerAirlock.hasFocus()) cAccent else Color.argb(90, 107, 195, 216))
                if (canvas == null && !hasDraft && composerAirlock.visibility == View.VISIBLE) {
                    drawText(null, "Ask or hold mic…", 30f, compTopPt + 13f, false, 14f, 450, Color.argb(130, 118, 138, 168))
                }
                val btnTop = compTopPt + compHPt - 44f
                if (!hasDraft && sessionStatus == "running") {
                    val stopX = vwPt - 58f
                    drawSlab(canvas, stopX, btnTop, 44f, 44f, 22f, cBtnDanger, cAlert)
                    drawText(canvas, "Stop", stopX + 22f, btnTop + 14f, false, 11.5f, 600, cAlert, true)
                    if (!menuOpen && !zealotGymOpen) {
                        addA11y(1022, "Stop", stopX, btnTop, 44f, 44f) { onUserAction?.invoke("abort") }
                    }
                } else if (!hasDraft && sessionStatus != "running") {
                    val micX = vwPt - 58f
                    drawSlab(canvas, micX, btnTop, 44f, 44f, 22f, cBtnPrim, cAccent)
                    drawText(canvas, "Mic", micX + 22f, btnTop + 14f, false, 12f, 600, cIce, true)
                    if (!menuOpen && !zealotGymOpen) {
                        addA11y(1020, "Dictate", micX, btnTop, 44f, 44f) { onUserAction?.invoke("dictate") }
                    }
                } else {
                    if (showGhostMic) {
                        val gx = vwPt - 104f
                        drawSlab(canvas, gx, btnTop, 40f, 44f, 20f, cBtn, cAccent)
                        drawText(canvas, "Mic", gx + 20f, btnTop + 14f, false, 11.5f, 500, cAccent, true)
                        if (!menuOpen && !zealotGymOpen) {
                            addA11y(1020, "Dictate", gx, btnTop, 40f, 44f) { onUserAction?.invoke("dictate") }
                        }
                    }
                    val sx = vwPt - 58f
                    drawSlab(canvas, sx, btnTop, 44f, 44f, 22f, cBtnPrim, cAccent)
                    drawText(canvas, "↑", sx + 22f, btnTop + 11f, false, 18f, 600, cIce, true)
                    if (!menuOpen && !zealotGymOpen) {
                        addA11y(1021, "Send message", sx, btnTop, 44f, 44f) { onUserAction?.invoke("send") }
                    }
                }

                // 5. Slide-over Menu Drawer (zero retired Full toggle; clean modal isolation)
                if (menuOpen) {
                    a11yEntries.clear()
                    activeInstCount = 0
                    activeGlyphCount = 0
                    drawSlab(canvas, 0f, 0f, vwPt, headerHPt, 0f, Color.argb(245, 0, 0, 0), 0)
                    drawRing(canvas, 22f, 28f, 6f, if (sessionStatus == "running") cAccent else cOk)
                    drawText(canvas, "Zeratul", 36f, 16f, false, 19f, 600, cInk)
                    val pw = min(vwPt * 0.82f, 320f)
                    val px = vwPt - pw
                    drawSlab(canvas, px, 0f, pw, vhPt, 0f, Color.rgb(4, 7, 12), cAccent)
                    val mx = px + 18f
                    val mw = pw - 36f
                    drawText(canvas, "Menu", mx, 22f, false, 20f, 600, cInk)
                    addA11y(4001, "Menu", mx, 18f, 90f, 28f, heading = true)
                    drawSlab(canvas, px + pw - 58f, 18f, 42f, 28f, 8f, cBtn, cMuted)
                    drawText(canvas, "Done", px + pw - 37f, 24f, true, 11.5f, 500, cInk, true)
                    addA11y(4002, "Close sheet", px + pw - 58f, 18f, 42f, 28f) { menuOpen = false; syncComposerLayout() }

                    drawSlab(canvas, mx, 64f, mw, 76f, 12f, cWell, Color.argb(90, 107, 195, 216))
                    drawText(canvas, hostDisplayName, mx + 12f, 76f, false, 14.5f, 600, cInk)
                    drawText(canvas, hostReachability, mx + 12f, 98f, true, 11.5f, 500, cAccent)

                    val pairY = 156f
                    drawSlab(canvas, mx, pairY, mw, 36f, 10f, cBtn, cAccent)
                    drawText(canvas, "Pair new Mac", mx + mw * 0.5f, pairY + 9f, false, 13f, 550, cIce, true)
                    addA11y(4012, "Pair new Mac", mx, pairY, mw, 36f) {
                        menuOpen = false
                        syncComposerLayout()
                        onUserAction?.invoke("pair_modal")
                    }

                    val unpairY = 202f
                    drawSlab(canvas, mx, unpairY, mw, 36f, 10f, cBtnDanger, cAlert)
                    drawText(canvas, "Unpair", mx + mw * 0.5f, unpairY + 9f, false, 13f, 550, cAlert, true)
                    addA11y(4013, "Unpair", mx, unpairY, mw, 36f) {
                        menuOpen = false
                        syncComposerLayout()
                        onUserAction?.invoke("unpair")
                    }

                    val voiceCardY = 250f
                    val secChipLbl = when {
                        voiceWaitingCellularModelId != null -> "Use mobile data"
                        voiceDowngradeRecommended -> "Use 110M"
                        else -> null
                    }
                    val vCardH = if (secChipLbl != null) 104f else 72f
                    drawSlab(canvas, mx, voiceCardY, mw, vCardH, 12f, cWell, cAccent)
                    drawText(canvas, "Voice", mx + 12f, voiceCardY + 10f, false, 14f, 600, cInk)
                    val modelW = mw * 0.54f
                    drawSlab(canvas, mx + mw - modelW - 8f, voiceCardY + 6f, modelW, 24f, 6f, cBtn, cAccent)
                    drawText(canvas, voiceActiveModelShort, mx + mw - modelW * 0.5f - 8f, voiceCardY + 11f, true, 10.5f, 500, cAccent, true)
                    addA11y(4014, "Voice model $voiceActiveModelShort", mx + mw - modelW - 8f, voiceCardY + 6f, modelW, 24f) {
                        onUserAction?.invoke("cycle_voice_model")
                    }
                    val tileLbl = if (voiceQuickTileEnabled) "Quick tile · On" else "Quick tile"
                    drawSlab(canvas, mx + 8f, voiceCardY + 36f, mw - 16f, 28f, 8f, if (voiceQuickTileEnabled) cBtnPrim else cBtn, if (voiceQuickTileEnabled) cOk else cMuted)
                    drawText(canvas, tileLbl, mx + mw * 0.5f, voiceCardY + 43f, true, 11f, 500, if (voiceQuickTileEnabled) cOk else cInk, true)
                    addA11y(4015, tileLbl, mx + 8f, voiceCardY + 36f, mw - 16f, 28f) {
                        onUserAction?.invoke("toggle_quick_tile")
                    }
                    if (secChipLbl != null) {
                        drawSlab(canvas, mx + 8f, voiceCardY + 70f, mw - 16f, 28f, 8f, cBtnPrim, cAccent)
                        drawText(canvas, secChipLbl, mx + mw * 0.5f, voiceCardY + 77f, true, 11f, 550, cIce, true)
                        addA11y(4016, secChipLbl, mx + 8f, voiceCardY + 70f, mw - 16f, 28f) {
                            onUserAction?.invoke("voice_secondary_chip")
                        }
                    }

                    val vcallY = vhPt - 196f
                    drawSlab(canvas, mx, vcallY, mw, 38f, 10f, cBtnPrim, cAccent)
                    drawText(canvas, "Voice call", mx + mw * 0.5f, vcallY + 10f, false, 13.5f, 600, cIce, true)
                    addA11y(4009, "Voice call", mx, vcallY, mw, 38f) {
                        menuOpen = false
                        syncComposerLayout()
                        onUserAction?.invoke("start_voice_call")
                    }

                    val gymY = vhPt - 150f
                    drawSlab(canvas, mx, gymY, mw, 38f, 10f, cBtnPrim, cOk)
                    drawText(canvas, "Zealot Gym", mx + mw * 0.5f, gymY + 10f, false, 13.5f, 600, cOk, true)
                    addA11y(4010, "Zealot Gym", mx, gymY, mw, 38f) {
                        menuOpen = false
                        zealotGymOpen = true
                        sampleDeviceTelemetry(force = true)
                        syncComposerLayout()
                    }

                    val classicY = vhPt - 98f
                    drawSlab(canvas, mx, classicY, mw, 36f, 10f, cBtn, cMuted)
                    drawText(canvas, "Open classic web", mx + mw * 0.5f, classicY + 9f, false, 12.5f, 500, cMuted, true)
                    addA11y(4011, "Open classic web", mx, classicY, mw, 36f) {
                        menuOpen = false
                        syncComposerLayout()
                        onUserAction?.invoke("classic_web")
                    }
                }

                // 6. On-device Zealot Gym 3D Telemetry Sheet (<= 35 words, 0 ALL-CAPS, USD $ credits only; clean modal isolation)
                if (zealotGymOpen) {
                    a11yEntries.clear()
                    activeInstCount = 0
                    activeGlyphCount = 0
                    drawSlab(canvas, 0f, 0f, vwPt, headerHPt, 0f, Color.argb(245, 0, 0, 0), 0)
                    drawRing(canvas, 22f, 28f, 6f, if (sessionStatus == "running") cAccent else cOk)
                    drawText(canvas, "Zeratul", 36f, 16f, false, 19f, 600, cInk)
                    val gw = min(vwPt - 32f, 340f)
                    val gh = 228f
                    val gx = (vwPt - gw) * 0.5f
                    val gy = (vhPt - gh) * 0.5f
                    drawSlab(canvas, gx, gy, gw, gh, 18f, cCard, cAccent)
                    drawRing(canvas, gx + 22f, gy + 26f, 6f, cOk)
                    drawText(canvas, "Zealot Gym", gx + 36f, gy + 16f, false, 18f, 600, cInk)
                    addA11y(5001, "Zealot Gym", gx + 16f, gy + 12f, 150f, 28f, heading = true)
                    drawSlab(canvas, gx + gw - 56f, gy + 14f, 42f, 28f, 8f, cBtn, cMuted)
                    drawText(canvas, "Done", gx + gw - 35f, gy + 20f, true, 11.5f, 500, cInk, true)
                    addA11y(5002, "Done", gx + gw - 56f, gy + 14f, 42f, 28f) { zealotGymOpen = false; syncComposerLayout() }

                    val rows = listOf(
                        "FeZealotQ8 · Gate 96M" to cIce,
                        gymStatusLine to cOk,
                        gymHeadroomLine to cAccent,
                        "Budget $0.00 · Local" to cMuted
                    )
                    var ry = gy + 56f
                    rows.forEachIndexed { idx, (lbl, col) ->
                        drawSlab(canvas, gx + 14f, ry, gw - 28f, 26f, 7f, cWell, Color.argb(70, 107, 195, 216))
                        drawText(canvas, lbl, gx + 24f, ry + 6f, true, 11.5f, 500, col)
                        addA11y(5010 + idx, lbl, gx + 14f, ry, gw - 28f, 26f)
                        ry += 30f
                    }
                    drawSlab(canvas, gx + 14f, gy + gh - 44f, gw - 28f, 32f, 9f, cBtnPrim, cAccent)
                    drawText(canvas, "Run bench", gx + gw * 0.5f, gy + gh - 36f, false, 13.5f, 600, cIce, true)
                    addA11y(5020, "Run bench", gx + 14f, gy + gh - 44f, gw - 28f, 32f) {
                        onUserAction?.invoke("run_gym_bench")
                    }
                }

                // 7. Wave V4 (#15076) Full-Screen 120 Hz Pure-OLED `#000000` `voice_orb` Zeratul Voice Call (<= 35 words, 0 ALL-CAPS)
                if (voiceCallOpen) {
                    a11yEntries.clear()
                    activeInstCount = 0
                    activeGlyphCount = 0
                    drawSlab(canvas, 0f, 0f, vwPt, vhPt, 0f, Color.BLACK, 0)
                    val phaseLbl = when {
                        voiceCallMuted -> "Muted"
                        voiceCallPhase == "speaking" -> "Speaking"
                        voiceCallPhase == "thinking" -> "Thinking"
                        else -> "Listening"
                    }
                    val orbCol = when {
                        voiceCallMuted -> cMuted
                        voiceCallPhase == "speaking" -> cOk
                        voiceCallPhase == "thinking" -> cWarn
                        else -> cAccent
                    }
                    drawRing(canvas, 24f, 28f, 6f, orbCol)
                    drawText(canvas, "Zeratul", 40f, 16f, false, 19f, 600, cInk)
                    addA11y(6001, "Zeratul", 16f, 12f, 120f, 30f, heading = true)
                    drawText(canvas, phaseLbl, vwPt - 52f, 19f, false, 13f, 550, orbCol, true)
                    addA11y(6002, phaseLbl, vwPt - 104f, 12f, 88f, 28f)

                    val orbDiam = min(vwPt * 0.60f, 240f)
                    val orbX = (vwPt - orbDiam) * 0.5f
                    val orbY = max(72f, (vhPt - orbDiam) * 0.38f)
                    drawSlab(canvas, orbX, orbY, orbDiam, orbDiam, orbDiam * 0.5f, cBtnPrim, orbCol)
                    if (voiceCallCaption.isNotEmpty()) {
                        drawText(canvas, voiceCallCaption.takeLast(48), vwPt * 0.5f, orbY + orbDiam + 18f, false, 14f, 500, cIce, true)
                        addA11y(6003, voiceCallCaption, 16f, orbY + orbDiam + 8f, vwPt - 32f, 30f)
                    }

                    val vKind = voiceCallVisualConsentKind
                    if (vKind != null) {
                        val cw = min(vwPt - 36f, 320f)
                        val ch = 96f
                        val cx = (vwPt - cw) * 0.5f
                        val cy = vhPt - 236f
                        drawSlab(canvas, cx, cy, cw, ch, 16f, cCard, cAccent)
                        val cTitle = if (vKind == "camera") "Share camera once?" else "Share screen once?"
                        drawText(canvas, cTitle, cx + 18f, cy + 14f, false, 14.5f, 600, cInk)
                        val bw = (cw - 44f) * 0.5f
                        val by = cy + 46f
                        drawSlab(canvas, cx + 16f, by, bw, 36f, 10f, cBtnPrim, cOk)
                        drawText(canvas, "Share once", cx + 16f + bw * 0.5f, by + 10f, false, 13f, 600, cOk, true)
                        addA11y(6010, "Share once", cx + 16f, by, bw, 36f) { onUserAction?.invoke("call_share_once") }
                        val dx = cx + 28f + bw
                        drawSlab(canvas, dx, by, bw, 36f, 10f, cBtn, cMuted)
                        drawText(canvas, "Decline", dx + bw * 0.5f, by + 10f, false, 13f, 550, cInk, true)
                        addA11y(6011, "Decline", dx, by, bw, 36f) { onUserAction?.invoke("call_decline") }
                    }

                    val barY = vhPt - 74f
                    val gapX = 10f
                    val muteW = 88f
                    val endW = 84f
                    val visW = max(118f, min(168f, vwPt - 36f - muteW - endW - gapX * 2f))
                    val startX = (vwPt - (muteW + visW + endW + gapX * 2f)) * 0.5f
                    val muteLbl = if (voiceCallMuted) "Unmute" else "Mute"
                    drawSlab(canvas, startX, barY, muteW, 46f, 23f, if (voiceCallMuted) cBtnPrim else cBtn, if (voiceCallMuted) cWarn else cAccent)
                    drawText(canvas, muteLbl, startX + muteW * 0.5f, barY + 14f, false, 13.5f, 600, if (voiceCallMuted) cWarn else cInk, true)
                    addA11y(6020, muteLbl, startX, barY, muteW, 46f) { onUserAction?.invoke("toggle_call_mute") }

                    val visX = startX + muteW + gapX
                    drawSlab(canvas, visX, barY, visW, 46f, 23f, cBtn, cAccent)
                    drawText(canvas, "Camera · Screen", visX + visW * 0.5f, barY + 14f, false, 12.5f, 550, cIce, true)
                    addA11y(6021, "Camera · Screen", visX, barY, visW, 46f) { onUserAction?.invoke("request_call_visual") }

                    val endX = visX + visW + gapX
                    drawSlab(canvas, endX, barY, endW, 46f, 23f, cBtnDanger, cAlert)
                    drawText(canvas, "End", endX + endW * 0.5f, barY + 14f, false, 13.5f, 600, cAlert, true)
                    addA11y(6022, "End", endX, barY, endW, 46f) { onUserAction?.invoke("end_voice_call") }
                }
            }
        }
    }

    class SessionController(
        internal val activity: FragmentActivity,
        internal val serverLink: ServerLinkManager,
        private val demoWorkbench: Boolean = false,
        internal val onRequirePairRoot: () -> Unit,
        internal val onOpenClassicWeb: () -> Unit
    ) {
        val workbenchView = WorkbenchView(activity)
        val zealotGymHost = ZealotGymHost(
            appContext = activity.applicationContext,
            isDebugBuild = BuildConfig.DEBUG
        )
        val voiceHost = PsionicVoiceHost(
            appContext = activity.applicationContext,
            isDebugBuild = BuildConfig.DEBUG
        )
        class NativeMcpVisualConsentCoordinator {
            var approvedEpoch: Long = 0L
                private set
            var consumed: Boolean = false
                private set
            var lastCapturedPngBytes: Int = 0
                private set
            var lastCapturedBase64: String? = null
                private set

            fun resetForCall() {
                approvedEpoch = 0L
                consumed = false
                lastCapturedPngBytes = 0
                lastCapturedBase64 = null
            }

            fun approveShareOnce(callEpoch: Long, pngBytes: ByteArray): Boolean {
                if (pngBytes.isEmpty()) return false
                if (!PmcNativeBridge.voiceAdmitVisualShareOnce(true, consumed, callEpoch, callEpoch)) {
                    return false
                }
                approvedEpoch = callEpoch
                consumed = true
                lastCapturedPngBytes = pngBytes.size
                lastCapturedBase64 = java.util.Base64.getEncoder().encodeToString(pngBytes)
                return true
            }

            fun decline() {
                approvedEpoch = 0L
                consumed = false
            }
        }

        val duplexHost = AudioDuplexHost(context = activity.applicationContext)
        val turnProgressNotifier = TurnProgressNotifier(context = activity.applicationContext)
        val mcpConsentCoordinator = NativeMcpVisualConsentCoordinator()
        internal var voiceCallEpoch: Long = 0L
        internal var voiceCallTurnEpoch: Long = 0L
        internal var voiceCallAwaitingReply: Boolean = false
        internal var voiceCallSpecWords: Int = 0
        internal var voiceCallSpecJob: Job? = null
        internal var voiceCallApprovedConsumed: Boolean = false
        internal var lastLiveActivityMs: Long = -1L
        internal var lastLiveActivityPhase: String = ""
        internal var activeHostId: String? = null
        internal var activeSessionId: String? = null
        internal var activeStreamId: String? = null
        internal var lastSeq: Int = 0
        internal var closed: Boolean = false
        internal var syncJob: Job? = null
        internal var gymJob: Job? = null
        internal var voiceJob: Job? = null
        internal var lastInsertedDictationEpoch: Long = -1L

        init {
            workbenchView.voiceQuickTileEnabled = runCatching {
                VoiceQuickTileService.isTileEnabled(activity.applicationContext)
            }.getOrDefault(false)
            workbenchView.onUserAction = { act -> handleUserAction(act) }
            voiceHost.onVoiceEvent = { ev ->
                activity.runOnUiThread {
                    if (closed) return@runOnUiThread
                    handleVoiceEvent(ev)
                }
            }
            duplexHost.onVoiceEvent = { ev ->
                activity.runOnUiThread {
                    if (closed) return@runOnUiThread
                    handleDuplexVoiceCallEvent(ev)
                }
            }
            activity.lifecycleScope.launch(Dispatchers.IO) {
                val st = runCatching { voiceHost.getStatus() }.getOrNull()
                if (st != null) {
                    activity.runOnUiThread {
                        if (!closed) applyAndroidVoiceStatus(st)
                    }
                }
            }
            serverLink.onSseFrame = { frame ->
                activity.runOnUiThread { handleSseFrame(frame) }
            }
            if (demoWorkbench) {
                workbenchView.populateSyntheticTurnsForBenchmark(1000)
                workbenchView.ingestExploratoryToolStep("tb_1", "Read", "fenwick.coax", "1..120 lines")
                workbenchView.ingestExploratoryToolStep("tb_2", "Grep", "scroll_follow_next", "4 matches")
                workbenchView.ingestExploratoryToolStep("tb_3", "Bash", "coax test", "22 passed")
                workbenchView.ingestDiffCard("df_1", "ui3d/zeratul_scene.coax", 14, 2, "+ scroll_follow_next()\n+ zeratul_approval_settle()\n- legacy_full_mode()")
                workbenchView.enqueueApproval("apr_demo_1", "Bash", "git status --short")
            } else {
                bootstrapFromVault()
            }
            workbenchView.stepAndSyncImmediate(1f / 120f)
        }

        fun onStart() = workbenchView.onStartHost()
        fun onStop(): Double {
            voiceHost.handleAppBackgrounded()
            duplexHost.stopDuplex()
            return workbenchView.onStopHost()
        }

        fun close() {
            if (closed) return
            closed = true
            syncJob?.cancel()
            gymJob?.cancel()
            voiceJob?.cancel()
            voiceCallSpecJob?.cancel()
            voiceHost.onVoiceEvent = null
            duplexHost.onVoiceEvent = null
            voiceHost.shutdown()
            duplexHost.stopDuplex()
            activeStreamId?.let { serverLink.closeSseStream(it) }
            workbenchView.shutdown()
        }
    }

    fun mountRootZeratul(
        activity: FragmentActivity,
        rootContainer: FrameLayout,
        serverLink: ServerLinkManager,
        demoWorkbench: Boolean = false,
        onRequirePairRoot: () -> Unit,
        onOpenClassicWeb: () -> Unit
    ): SessionController {
        val controller = SessionController(
            activity = activity,
            serverLink = serverLink,
            demoWorkbench = demoWorkbench,
            onRequirePairRoot = onRequirePairRoot,
            onOpenClassicWeb = onOpenClassicWeb
        )
        rootContainer.addView(
            controller.workbenchView,
            FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        )
        activity.lifecycle.addObserver(object : DefaultLifecycleObserver {
            override fun onStart(owner: LifecycleOwner) { controller.onStart() }
            override fun onStop(owner: LifecycleOwner) { controller.onStop() }
            override fun onDestroy(owner: LifecycleOwner) { controller.close() }
        })
        return controller
    }
}
