package com.openagents.psioniccode

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.SystemClock
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import kotlin.math.min

/**
 * Daemon SSE reducer, on-device `pmc_voice` dictation lifecycle, and Zealot Gym
 * action dispatch for [PureGpuZeratulHost.SessionController] (`#15080`).
 */
internal fun PureGpuZeratulHost.SessionController.handleVoiceEvent(ev: JSONObject) {
    val kind = ev.optString("kind", "")
    when (kind) {
        "dictation_state" -> {
            val state = ev.optString("state", "")
            val rms = ev.optInt("micRmsQ15", ev.optInt("rmsQ15", 0)).coerceIn(0, 32767)
            val barsArr = ev.optJSONArray("barsQ8")
            val bars = ByteArray(16)
            if (barsArr != null) {
                for (i in 0 until min(16, barsArr.length())) {
                    bars[i] = barsArr.optInt(i, 0).coerceIn(0, 255).toByte()
                }
            }
            when (state) {
                "opening", "listening" -> {
                    workbenchView.isVoiceListening = true
                    workbenchView.activeActivity = "Listening…"
                    workbenchView.feedVoicePcmDirect(rms, bars, CoalesceUi3dNative.ZVOICE_LISTENING, workbenchView.voiceModeOpen)
                }
                "transcribing" -> {
                    workbenchView.isVoiceListening = false
                    workbenchView.activeActivity = "Transcribing…"
                    workbenchView.feedVoicePcmDirect(rms, bars, CoalesceUi3dNative.ZVOICE_LISTENING, workbenchView.voiceModeOpen)
                }
                "error" -> {
                    workbenchView.isVoiceListening = false
                    workbenchView.activeActivity = ev.optString("error", "Voice unavailable").take(24)
                    workbenchView.feedVoicePcmDirect(0, ByteArray(16), CoalesceUi3dNative.ZVOICE_IDLE, workbenchView.voiceModeOpen)
                }
                else -> {
                    workbenchView.isVoiceListening = false
                    if (workbenchView.activeActivity == "Listening…" || workbenchView.activeActivity == "Transcribing…") {
                        workbenchView.activeActivity = ""
                    }
                    workbenchView.feedVoicePcmDirect(0, ByteArray(16), CoalesceUi3dNative.ZVOICE_IDLE, workbenchView.voiceModeOpen)
                }
            }
            workbenchView.syncComposerLayout()
            workbenchView.wakeRenderLoop()
        }
        "dictation_partial" -> {
            val st = ev.optString("stable", "").trim()
            val tent = ev.optString("tentative", "").trim()
            val joined = listOf(st, tent).filter { it.isNotEmpty() }.joinToString(" ")
            workbenchView.voicePartialPreview = joined
            if (joined.isNotEmpty() && workbenchView.isVoiceListening) {
                workbenchView.activeActivity = joined.take(28)
            }
            val barsArr = ev.optJSONArray("barsQ8")
            if (barsArr != null) {
                val bars = ByteArray(16)
                for (i in 0 until min(16, barsArr.length())) {
                    bars[i] = barsArr.optInt(i, 0).coerceIn(0, 255).toByte()
                }
                workbenchView.feedVoicePcmDirect(
                    ev.optInt("micRmsQ15", 1200).coerceIn(0, 32767),
                    bars,
                    CoalesceUi3dNative.ZVOICE_LISTENING,
                    workbenchView.voiceModeOpen
                )
            }
            workbenchView.wakeRenderLoop()
        }
        "dictation_result", "final", "transcript" -> {
            workbenchView.voicePartialPreview = ""
            val epoch = ev.optLong("epoch", -1L)
            val rawText = ev.optString("text", ev.optString("rawText", ev.optString("transcript", ""))).trim()
            val split = PmcNativeBridge.voiceSplitRewriteThis(rawText)
            val text = if (split.matched && split.text.isNotEmpty() && split.instruction.isNotEmpty()) {
                "Rewrite the following text (${split.instruction}):\n\n${split.text}"
            } else {
                rawText
            }
            if (epoch <= 0L || epoch != lastInsertedDictationEpoch) {
                if (epoch > 0L) lastInsertedDictationEpoch = epoch
                if (text.isNotEmpty()) {
                    workbenchView.applyDictationAtSelection(text)
                }
            }
            workbenchView.isVoiceListening = false
            if (workbenchView.activeActivity == "Listening…" || workbenchView.activeActivity == "Transcribing…") {
                workbenchView.activeActivity = ""
            }
            workbenchView.syncComposerLayout()
            workbenchView.wakeRenderLoop()
        }
        "vad", "telemetry" -> {
            val rms = ev.optInt("micRmsQ15", ev.optInt("rmsQ15", ev.optInt("rms", 0))).coerceIn(0, 32767)
            val barsArr = ev.optJSONArray("barsQ8") ?: ev.optJSONArray("bars")
            val bars = ByteArray(16)
            if (barsArr != null) {
                for (i in 0 until min(16, barsArr.length())) {
                    bars[i] = barsArr.optInt(i, 0).coerceIn(0, 255).toByte()
                }
            }
            val listening = workbenchView.isVoiceListening || workbenchView.voiceModeOpen
            workbenchView.feedVoicePcmDirect(
                rmsQ15 = rms,
                barsQ8 = bars,
                orbState = if (listening) CoalesceUi3dNative.ZVOICE_LISTENING else CoalesceUi3dNative.ZVOICE_IDLE,
                isOpen = workbenchView.voiceModeOpen
            )
        }
        "error" -> {
            workbenchView.isVoiceListening = false
            workbenchView.activeActivity = ev.optString("error", ev.optString("message", "Voice unavailable")).take(24)
            workbenchView.syncComposerLayout()
            workbenchView.wakeRenderLoop()
        }
    }
}

fun PureGpuZeratulHost.SessionController.triggerVoiceAutostart(callMode: Boolean = false) {
    if (closed) return
    if (callMode) {
        handleUserAction("start_voice_call")
        return
    }
    if (!workbenchView.isVoiceListening && !workbenchView.voiceCallOpen) {
        handleUserAction("dictate")
    }
}

fun PureGpuZeratulHost.SessionController.openExternalOAuthOrPreview(url: String) {
    val uri = runCatching { Uri.parse(url) }.getOrNull() ?: return
    val scheme = uri.scheme?.lowercase() ?: return
    if (scheme == "https" || scheme == "http") {
        activity.startActivity(Intent(Intent.ACTION_VIEW, uri))
    }
}

internal fun PureGpuZeratulHost.SessionController.bootstrapFromVault() {
    val summaries = serverLink.listHostSummaries()
    if (summaries.length() > 0) {
        val first = summaries.optJSONObject(0)
        activeHostId = first?.optString("hostId")?.takeIf { it.isNotEmpty() }
        workbenchView.hostDisplayName = first?.optString("displayName")?.takeIf { it.isNotEmpty() }
            ?: first?.optString("hostName")?.takeIf { it.isNotEmpty() } ?: "Studio Mac"
    }
    val hid = activeHostId
    if (hid == null) {
        activity.window.decorView.post {
            if (!closed) onRequirePairRoot()
        }
        return
    }
    syncJob?.cancel()
    syncJob = activity.lifecycleScope.launch {
        runCatching {
            serverLink.raceHosts(hid)
            val (st, body) = serverLink.performAuthenticatedRequest(hid, "GET", "/api/session", null, null, 6000)
            if (st in 200..299) {
                workbenchView.hostReachability = "connected"
                val sessions = runCatching { JSONObject(body).optJSONArray("sessions") }.getOrNull()
                val sid = sessions?.optJSONObject(0)?.let { it.optString("id").ifEmpty { it.optString("sessionID") } }.orEmpty()
                if (sid.isNotEmpty()) openSession(hid, sid)
            } else {
                workbenchView.hostReachability = "unreachable"
            }
        }.onFailure {
            workbenchView.hostReachability = "offline"
        }
        workbenchView.wakeRenderLoop()
    }
}

internal suspend fun PureGpuZeratulHost.SessionController.openSession(hostId: String, sessionId: String) {
    activeStreamId?.let { serverLink.closeSseStream(it) }
    activeHostId = hostId
    activeSessionId = sessionId
    lastSeq = 0
    val (logSt, logBody) = serverLink.performAuthenticatedRequest(
        hostId, "GET", "/api/session/$sessionId/log", mapOf("after" to "0", "follow" to "false"), null, 8000
    )
    if (logSt in 200..299) {
        activity.runOnUiThread { applyRawSseLog(logBody) }
    }
    val sid = "za_${SystemClock.uptimeMillis()}"
    activeStreamId = sid
    runCatching {
        serverLink.openSseStream(sid, hostId, "/api/session/$sessionId/log", mapOf("after" to "$lastSeq", "follow" to "true"))
    }
}

internal fun PureGpuZeratulHost.SessionController.handleSseFrame(frame: JSONObject) {
    if (frame.optString("streamId") != activeStreamId || frame.optString("kind") != "event") return
    val dataStr = frame.optString("data")
    val entry = runCatching { JSONObject(dataStr) }.getOrNull() ?: return
    applyEntry(entry)
}

internal fun PureGpuZeratulHost.SessionController.applyRawSseLog(raw: String) {
    for (line in raw.lineSequence()) {
        val trimmed = line.trim()
        if (!trimmed.startsWith("data:")) continue
        val json = trimmed.removePrefix("data:").trim()
        runCatching { JSONObject(json) }.getOrNull()?.let { applyEntry(it) }
    }
}

internal fun PureGpuZeratulHost.SessionController.applyEntry(entry: JSONObject) {
    val seq = entry.optInt("seq", 0)
    if (seq in 1..lastSeq) return
    if (seq > lastSeq) lastSeq = seq
    when (entry.optString("type")) {
        "turn_start" -> {
            workbenchView.sessionStatus = "running"
            val p = entry.optString("prompt")
            if (p.isNotEmpty() && !(workbenchView.nodes.lastOrNull()?.kind == CoalesceUi3dNative.ZTURN_USER && workbenchView.nodes.lastOrNull()?.text == p)) {
                workbenchView.nodes.add(PureGpuZeratulHost.TranscriptNode("u_$seq", CoalesceUi3dNative.ZTURN_USER, p))
            }
        }
        "turn_end" -> {
            workbenchView.nodes.forEach { it.streaming = false }
            voiceCallAwaitingReply = false
            if (workbenchView.approvals.isEmpty()) {
                workbenchView.sessionStatus = "idle"
                workbenchView.activeActivity = ""
            }
        }
        "turn_event" -> {
            val ev = entry.optJSONObject("event") ?: return
            when (ev.optString("_tag")) {
                "Delta" -> {
                    val d = ev.optString("text")
                    if (d.isNotEmpty()) {
                        workbenchView.sessionStatus = "running"
                        val lastA = workbenchView.nodes.lastOrNull { it.kind == CoalesceUi3dNative.ZTURN_ASSISTANT && it.streaming }
                        if (lastA != null) lastA.text += d
                        else workbenchView.nodes.add(PureGpuZeratulHost.TranscriptNode("a_$seq", CoalesceUi3dNative.ZTURN_ASSISTANT, d, streaming = true))
                        if (shouldApplyVoiceCallReply(workbenchView.voiceCallOpen, voiceCallAwaitingReply)) {
                            workbenchView.voiceCallPhase = "speaking"
                            workbenchView.voiceCallCaption = (workbenchView.nodes.lastOrNull { it.kind == CoalesceUi3dNative.ZTURN_ASSISTANT }?.text ?: d)
                            duplexHost.recordSpeakerPlaybackRmsQ15(2400)
                        }
                    }
                }
                "Done" -> {
                    val full = ev.optString("text")
                    val lastA = workbenchView.nodes.lastOrNull { it.kind == CoalesceUi3dNative.ZTURN_ASSISTANT && it.streaming }
                    if (lastA != null) {
                        if (full.isNotEmpty()) lastA.text = full
                        lastA.streaming = false
                    } else if (full.isNotEmpty()) {
                        workbenchView.nodes.add(PureGpuZeratulHost.TranscriptNode("a_$seq", CoalesceUi3dNative.ZTURN_ASSISTANT, full))
                    }
                    if (shouldApplyVoiceCallReply(workbenchView.voiceCallOpen, voiceCallAwaitingReply) && full.isNotEmpty()) {
                        workbenchView.voiceCallPhase = "speaking"
                        workbenchView.voiceCallCaption = full
                        duplexHost.recordSpeakerPlaybackRmsQ15(2400)
                    }
                    voiceCallAwaitingReply = false
                    if (workbenchView.approvals.isEmpty()) {
                        workbenchView.sessionStatus = "idle"
                        workbenchView.activeActivity = ""
                    }
                }
                "ToolCallStart", "ToolCallResult" -> {
                    val cid = ev.optString("id").ifEmpty { "tc_$seq" }
                    val name = ev.optString("name").ifEmpty { "tool" }
                    val preview = ev.optString("preview")
                    val code = workbenchView.mapToolKind(name)
                    if ((code == CoalesceUi3dNative.ZTOOL_EDIT || code == CoalesceUi3dNative.ZTOOL_WRITE) &&
                        (preview.contains("\n+") || preview.startsWith("+"))
                    ) {
                        val added = preview.lines().count { it.startsWith("+") && !it.startsWith("+++") }
                        val removed = preview.lines().count { it.startsWith("-") && !it.startsWith("---") }
                        workbenchView.ingestDiffCard(cid, ev.optString("filePath").ifEmpty { name }, added, removed, preview)
                    } else {
                        workbenchView.ingestExploratoryToolStep(cid, name, ev.optString("summary"), preview)
                    }
                }
                "ApprovalRequested" -> {
                    val aid = ev.optString("approvalID").ifEmpty { ev.optString("id").ifEmpty { "apr_$seq" } }
                    workbenchView.enqueueApproval(aid, ev.optString("toolName").ifEmpty { "Bash" }, ev.optString("summary").ifEmpty { "Permission requested" })
                }
            }
        }
    }
    workbenchView.isFollowingTail = CoalesceUi3dNative.zeratulScrollFollowNext(
        workbenchView.isFollowingTail, true, CoalesceUi3dNative.SCROLL_EVT_STREAM_DELTA
    )
    workbenchView.wakeRenderLoop()
}

internal fun PureGpuZeratulHost.SessionController.handleUserAction(action: String) {
    when {
        action == "classic_web" -> onOpenClassicWeb()
        action == "new_chat" -> {
            workbenchView.nodes.clear()
            workbenchView.clearAllApprovals()
            workbenchView.zeratulSession.clearTurns()
            workbenchView.sessionStatus = "idle"
            workbenchView.activeActivity = ""
            workbenchView.wakeRenderLoop()
        }
        action == "pair_modal" -> {
            PureGpuPairHost().openModalPair(activity, serverLink) { res ->
                if (res.optBoolean("ok", false)) {
                    bootstrapFromVault()
                    workbenchView.wakeRenderLoop()
                }
            }
        }
        action == "unpair" -> {
            activeStreamId?.let { serverLink.closeSseStream(it) }
            activeStreamId = null
            activeHostId?.let { hid ->
                runCatching { serverLink.removeHost(hid) }
            }
            activeHostId = null
            activeSessionId = null
            onRequirePairRoot()
        }
        action == "abort" -> {
            workbenchView.nodes.forEach { it.streaming = false }
            workbenchView.sessionStatus = if (workbenchView.approvals.isEmpty()) "idle" else "waiting_approval"
            workbenchView.activeActivity = "Stopped"
            workbenchView.wakeRenderLoop()
            val hid = activeHostId ?: return
            val sid = activeSessionId ?: return
            activity.lifecycleScope.launch {
                runCatching {
                    serverLink.performAuthenticatedRequest(hid, "POST", "/api/session/$sid/abort", null, "{}", 6000)
                }
            }
        }
        action == "cycle_voice_model" -> {
            val cycle = listOf(
                PsionicVoiceHost.RECOMMENDED_PARAKEET_MODEL_ID,
                PsionicVoiceHost.PRO_PARAKEET_MODEL_ID,
                "psionic-whisper-small-q5_1",
                PsionicVoiceHost.NEMOTRON_STREAMING_MODEL_ID,
                PsionicVoiceHost.DEFAULT_MODEL_ID,
                "android-speech-ondevice"
            )
            val idx = cycle.indexOf(workbenchView.voiceActiveModelId)
            val targetId = if (idx >= 0) cycle[(idx + 1) % cycle.size] else cycle[0]
            prepareAndroidVoiceModel(targetId = targetId, allowCellular = false)
        }
        action == "voice_secondary_chip" -> {
            val blocked = workbenchView.voiceWaitingCellularModelId
            if (blocked != null) {
                prepareAndroidVoiceModel(targetId = blocked, allowCellular = true)
            } else if (workbenchView.voiceDowngradeRecommended) {
                prepareAndroidVoiceModel(
                    targetId = PsionicVoiceHost.RECOMMENDED_PARAKEET_MODEL_ID,
                    allowCellular = false
                )
            }
        }
        action == "toggle_quick_tile" -> {
            val next = !workbenchView.voiceQuickTileEnabled
            runCatching { VoiceQuickTileService.setTileEnabled(activity.applicationContext, next) }
            workbenchView.voiceQuickTileEnabled = next
            workbenchView.wakeRenderLoop()
        }
        action == "start_voice_call" -> {
            if (!PmcNativeBridge.voiceAdmitLongPressCallMs(650L)) return
            workbenchView.menuOpen = false
            workbenchView.zealotGymOpen = false
            workbenchView.voiceCallOpen = true
            workbenchView.voiceCallPhase = "listening"
            voiceCallAwaitingReply = false
            workbenchView.voiceCallMuted = false
            workbenchView.voiceCallVisualConsentKind = null
            voiceCallEpoch += 1L
            voiceCallTurnEpoch += 1L
            voiceCallSpecWords = 0
            voiceCallSpecJob?.cancel()
            voiceCallSpecJob = null
            voiceCallApprovedConsumed = false
            mcpConsentCoordinator.resetForCall()
            workbenchView.zeratulSession.ingestVoicePcm(1600, ByteArray(16) { 72 }, CoalesceUi3dNative.ZVOICE_LISTENING, true)
            workbenchView.syncComposerLayout()
            workbenchView.wakeRenderLoop()
            val nowMs = android.os.SystemClock.elapsedRealtime()
            if (PmcNativeBridge.voiceLiveActivityShouldEmit(lastLiveActivityMs, nowMs, lastLiveActivityPhase != "running")) {
                lastLiveActivityMs = nowMs
                lastLiveActivityPhase = "running"
                turnProgressNotifier.update(
                    sessionID = activeSessionId ?: "zeratul-voice-call",
                    hostId = activeHostId,
                    title = "Zeratul Voice Call",
                    phase = "running",
                    stepLabel = "Voice call · Listening",
                    stepNumber = 1,
                    totalSteps = 1,
                    deepLinkUrl = "psionic://voice?mode=call",
                    nowUptimeMs = nowMs
                )
            }
            val storedHosts = runCatching { serverLink.vault.loadHosts() }.getOrDefault(emptyList())
            val pairedUrls = storedHosts.flatMap { h -> h.candidateUrls.map { it.url } }
            val cloudAuth = runCatching {
                serverLink.vault.loadCloudVaultJson()?.let { JSONObject(it).optString("accessToken", "") }
            }.getOrNull()?.takeIf { it.isNotEmpty() }
            val pairedAuth = (storedHosts.firstOrNull { it.hostId == activeHostId } ?: storedHosts.firstOrNull())
                ?.sessionToken?.takeIf { it.isNotEmpty() }
            val resolvedAuth = cloudAuth ?: pairedAuth
            activity.lifecycleScope.launch(Dispatchers.IO) {
                runCatching {
                    duplexHost.startDuplex(
                        gatewayUrl = null,
                        pairedCandidateUrls = pairedUrls,
                        authToken = resolvedAuth
                    )
                }
            }
        }
        action == "end_voice_call" -> {
            workbenchView.voiceCallOpen = false
            voiceCallAwaitingReply = false
            workbenchView.voiceCallMuted = false
            workbenchView.voiceCallVisualConsentKind = null
            voiceCallTurnEpoch += 1L
            voiceCallSpecWords = 0
            voiceCallSpecJob?.cancel()
            voiceCallSpecJob = null
            mcpConsentCoordinator.decline()
            workbenchView.zeratulSession.ingestVoicePcm(0, ByteArray(16), CoalesceUi3dNative.ZVOICE_IDLE, false)
            duplexHost.stopDuplex()
            val nowMs = android.os.SystemClock.elapsedRealtime()
            lastLiveActivityMs = nowMs
            lastLiveActivityPhase = "dismiss"
            turnProgressNotifier.update(
                sessionID = activeSessionId ?: "zeratul-voice-call",
                hostId = activeHostId,
                title = "Zeratul Voice Call",
                phase = "dismiss",
                stepLabel = null,
                stepNumber = 1,
                totalSteps = 1,
                deepLinkUrl = null,
                nowUptimeMs = nowMs
            )
            workbenchView.syncComposerLayout()
            workbenchView.wakeRenderLoop()
        }
        action == "toggle_call_mute" -> {
            if (!workbenchView.voiceCallOpen) return
            workbenchView.voiceCallMuted = !workbenchView.voiceCallMuted
            workbenchView.wakeRenderLoop()
        }
        action == "request_call_visual" -> {
            if (!workbenchView.voiceCallOpen) return
            workbenchView.voiceCallVisualConsentKind = "screen"
            voiceCallApprovedConsumed = false
            workbenchView.wakeRenderLoop()
        }
        action == "call_share_once" -> {
            val pending = workbenchView.voiceCallVisualConsentKind
            workbenchView.voiceCallVisualConsentKind = null
            if (pending != null && workbenchView.voiceCallOpen) {
                val pngBytes = workbenchView.captureScreenSnapshotPng()
                if (pngBytes.isNotEmpty() &&
                    mcpConsentCoordinator.approveShareOnce(voiceCallEpoch, pngBytes) &&
                    duplexHost.sendVisualFrameOnce(pending, pngBytes, voiceCallEpoch)
                ) {
                    voiceCallApprovedConsumed = true
                    workbenchView.voiceCallCaption =
                        if (pending == "camera") "Shared camera frame once" else "Shared screen once"
                } else {
                    voiceCallApprovedConsumed = false
                    mcpConsentCoordinator.decline()
                    workbenchView.voiceCallCaption = "Capture unavailable"
                }
            } else {
                voiceCallApprovedConsumed = false
                mcpConsentCoordinator.decline()
            }
            workbenchView.wakeRenderLoop()
        }
        action == "call_decline" -> {
            workbenchView.voiceCallVisualConsentKind = null
            voiceCallApprovedConsumed = false
            mcpConsentCoordinator.decline()
            workbenchView.wakeRenderLoop()
        }
        action == "dictate" || action == "toggle_voice" -> {
            val toggleSheet = (action == "toggle_voice")
            if (workbenchView.isVoiceListening || (toggleSheet && workbenchView.voiceModeOpen)) {
                voiceJob?.cancel()
                voiceJob = activity.lifecycleScope.launch {
                    val res = withContext(Dispatchers.IO) {
                        runCatching { voiceHost.finishDictation() }.getOrNull()
                    }
                    if (closed) return@launch
                    val dictObj = res?.optJSONObject("dictation")
                    val mode = res?.optString("dictationMode", "").orEmpty()
                    if (dictObj == null && mode == "tap" && !toggleSheet) {
                        workbenchView.isVoiceListening = true
                        workbenchView.activeActivity = "Listening…"
                        workbenchView.syncComposerLayout()
                        workbenchView.wakeRenderLoop()
                        return@launch
                    }
                    workbenchView.isVoiceListening = false
                    workbenchView.voicePartialPreview = ""
                    if (toggleSheet) workbenchView.voiceModeOpen = false
                    workbenchView.zeratulSession.ingestVoicePcm(0, ByteArray(16), CoalesceUi3dNative.ZVOICE_IDLE, workbenchView.voiceModeOpen)
                    val epoch = dictObj?.optLong("epoch", res.optLong("epoch", -1L)) ?: (res?.optLong("epoch", -1L) ?: -1L)
                    val rawTxt = (dictObj?.optString("text", dictObj.optString("rawText", ""))
                        ?: res?.optString("text", res.optString("transcript", ""))).orEmpty().trim()
                    val split = PmcNativeBridge.voiceSplitRewriteThis(rawTxt)
                    val txt = if (split.matched && split.text.isNotEmpty() && split.instruction.isNotEmpty()) {
                        "Rewrite the following text (${split.instruction}):\n\n${split.text}"
                    } else {
                        rawTxt
                    }
                    if (txt.isNotEmpty() && (epoch <= 0L || epoch != lastInsertedDictationEpoch)) {
                        if (epoch > 0L) lastInsertedDictationEpoch = epoch
                        workbenchView.applyDictationAtSelection(txt)
                    }
                    workbenchView.syncComposerLayout()
                    workbenchView.wakeRenderLoop()
                }
                return
            }
            val hasMicPerm = ContextCompat.checkSelfPermission(
                activity,
                Manifest.permission.RECORD_AUDIO
            ) == PackageManager.PERMISSION_GRANTED
            if (!hasMicPerm && voiceHost.audioFixturePathOverride == null) {
                voiceHost.noteMicPermissionDenied()
                workbenchView.activeActivity = "Allow mic permission"
                workbenchView.wakeRenderLoop()
                ActivityCompat.requestPermissions(
                    activity,
                    arrayOf(Manifest.permission.RECORD_AUDIO),
                    4402
                )
                return
            }
            if (toggleSheet) workbenchView.voiceModeOpen = true
            workbenchView.isVoiceListening = true
            workbenchView.activeActivity = "Listening…"
            workbenchView.zeratulSession.ingestVoicePcm(1800, ByteArray(16) { 64 }, CoalesceUi3dNative.ZVOICE_LISTENING, workbenchView.voiceModeOpen)
            workbenchView.syncComposerLayout()
            workbenchView.wakeRenderLoop()
            val (repoTerms, wsPaths) = collectActiveAndroidWorkspaceVocab()
            voiceJob?.cancel()
            voiceJob = activity.lifecycleScope.launch {
                runCatching {
                    voiceHost.startDictation(
                        gesture = "tap",
                        language = "auto",
                        voiceStyle = "code",
                        repoTerms = repoTerms,
                        workspacePaths = wsPaths
                    )
                }.onFailure { err ->
                    if (!closed) {
                        workbenchView.isVoiceListening = false
                        workbenchView.activeActivity = (err.message ?: "Voice model needed").take(24)
                        workbenchView.syncComposerLayout()
                        workbenchView.wakeRenderLoop()
                    }
                }
            }
        }
        action == "run_gym_bench" -> {
            workbenchView.sampleDeviceTelemetry(force = true)
            workbenchView.gymStage = 1
            workbenchView.gymProgressPct = 25
            workbenchView.gymStatusLine = "Stage 1/4 · Probing…"
            workbenchView.wakeRenderLoop()
            gymJob?.cancel()
            gymJob = activity.lifecycleScope.launch {
                runCatching {
                    zealotGymHost.runBench(runLeakDrill = false, leakDrillOnly = false)
                }.onSuccess { (benchJson, _) ->
                    if (!closed) {
                        val ok = benchJson.optBoolean("ok", false)
                        val p50 = benchJson.optDouble("p50Ms", Double.NaN)
                        workbenchView.sampleDeviceTelemetry(force = true)
                        if (ok && !p50.isNaN()) {
                            workbenchView.gymStage = 4
                            workbenchView.gymProgressPct = 100
                            workbenchView.gymStatusLine = "Stage 4/4 · ${String.format("%.1f", p50)}ms p50"
                        } else {
                            val reason = benchJson.optString("status", benchJson.optString("reason", "weights pending")).take(16)
                            workbenchView.gymStage = 2
                            workbenchView.gymProgressPct = 50
                            workbenchView.gymStatusLine = "Stage 2/4 · $reason"
                        }
                        workbenchView.wakeRenderLoop()
                    }
                }.onFailure { err ->
                    if (!closed) {
                        workbenchView.gymStage = 0
                        workbenchView.gymProgressPct = 0
                        workbenchView.gymStatusLine = "Stage 0/4 · ${(err.message ?: "ready").take(16)}"
                        workbenchView.wakeRenderLoop()
                    }
                }
            }
        }
        action == "send" -> {
            val rawPrompt = workbenchView.composerAirlock.text?.toString()?.trim().orEmpty()
            if (rawPrompt.isEmpty()) return
            workbenchView.setComposerDraftAndSelection("", 0, 0)
            val optId = "opt_${SystemClock.uptimeMillis()}"
            val optNode = PureGpuZeratulHost.TranscriptNode(optId, CoalesceUi3dNative.ZTURN_USER, rawPrompt)
            workbenchView.nodes.add(optNode)
            workbenchView.sessionStatus = "running"
            workbenchView.activeActivity = "Streaming…"
            workbenchView.isFollowingTail = true
            workbenchView.wakeRenderLoop()
            val hid = activeHostId ?: return
            val sid = activeSessionId ?: "ses_z_1"
            activity.lifecycleScope.launch {
                val safePrompt = withContext(Dispatchers.Default) {
                    workbenchView.scrubPromptSecrets(rawPrompt)
                }
                if (safePrompt != rawPrompt && !closed) {
                    optNode.text = safePrompt
                    workbenchView.wakeRenderLoop()
                }
                val payload = JSONObject()
                    .put("prompt", safePrompt)
                    .put("model", "psionic/zeratul")
                    .put("permissionMode", "bypassPermissions")
                    .toString()
                runCatching {
                    serverLink.performAuthenticatedRequest(hid, "POST", "/api/session/$sid/prompt", null, payload, 15000)
                }
            }
        }
        action.startsWith("allow:") || action.startsWith("deny:") -> {
            val decision = if (action.startsWith("allow:")) "allow" else "deny"
            val aid = action.substringAfter(':')
            val targetApr = workbenchView.approvals.firstOrNull { it.approvalId == aid } ?: return
            if (!workbenchView.trySettleApprovalSync(aid, decision)) return
            workbenchView.releaseBrokerSlot(targetApr.slot)
            workbenchView.approvals.removeAll { it.approvalId == aid }
            if (workbenchView.approvals.isEmpty() && workbenchView.sessionStatus == "waiting_approval") {
                workbenchView.sessionStatus = "idle"
                workbenchView.activeActivity = ""
            }
            workbenchView.wakeRenderLoop()
            val hid = activeHostId ?: return
            val sid = activeSessionId ?: return
            activity.lifecycleScope.launch {
                runCatching { serverLink.settlePushApproval(hid, sid, aid, decision, null) }
            }
        }
    }
}

internal fun shouldApplyVoiceCallReply(voiceCallOpen: Boolean, awaitingReply: Boolean): Boolean =
    voiceCallOpen && awaitingReply

internal fun PureGpuZeratulHost.SessionController.collectActiveAndroidWorkspaceVocab(): Pair<List<String>, List<String>> {
    val terms = ArrayList<String>(64)
    val paths = ArrayList<String>(64)
    val seenTerms = HashSet<String>()
    val seenPaths = HashSet<String>()
    fun addTerm(raw: String) {
        val t = raw.trim()
        if (t.isEmpty() || terms.size >= 64) return
        val key = t.substringBefore('\t').trim().lowercase()
        if (key.isEmpty() || !seenTerms.add(key)) return
        terms.add(t)
    }
    for (node in workbenchView.nodes.takeLast(32).asReversed()) {
        if (node.diffFilePath.isNotEmpty() && seenPaths.add(node.diffFilePath) && paths.size < 128) {
            paths.add(node.diffFilePath)
            addTerm(node.diffFilePath.substringAfterLast('/'))
        }
        for (tok in node.text.split(Regex("[^A-Za-z0-9_.]+"))) {
            if (tok.length in 4..48) {
                val hasCamel = tok.any { it.isUpperCase() } && tok.any { it.isLowerCase() }
                if (hasCamel || tok.contains('_') || tok.endsWith(".coax") || tok.endsWith(".ts") || tok.endsWith(".swift") || tok.endsWith(".kt")) {
                    addTerm(tok)
                }
            }
        }
    }
    listOf(
        "Coax\tcokes|cox|coaks|coke",
        "Psionic\tsionic|cyonic|sigh onic|sonic",
        "Fenwick\tfen wick|fenwick|fen wick tree",
        "Coalesce\tco less|coal s|coalesce",
        "CoalesceGpuCompositor\tcoalesce gpu compositor|co less gpu compositor",
        "zeratul_scene.coax\tzeratul scene coax|zeratul scene cokes",
        "Zeratul\tzera tool|zeratul"
    ).forEach(::addTerm)
    return Pair(terms, paths)
}

internal fun PureGpuZeratulHost.SessionController.applyAndroidVoiceStatus(status: JSONObject) {
    val mid = status.optString("activeModelId", "")
    if (mid.isNotEmpty()) {
        workbenchView.voiceActiveModelId = mid
        workbenchView.voiceActiveModelShort = when (mid) {
            PsionicVoiceHost.RECOMMENDED_PARAKEET_MODEL_ID -> "Parakeet 110M"
            PsionicVoiceHost.PRO_PARAKEET_MODEL_ID -> "Parakeet 0.6B"
            PsionicVoiceHost.NEMOTRON_STREAMING_MODEL_ID -> "Nemotron Q8"
            "psionic-whisper-small-q5_1" -> "Small Q5"
            "psionic-whisper-base-q5_1" -> "Base Q5"
            PsionicVoiceHost.DEFAULT_MODEL_ID -> "Tiny Q5"
            "android-speech-ondevice" -> "Android Speech"
            else -> mid.take(14)
        }
    }
    workbenchView.voiceDowngradeRecommended = status.optBoolean("modelChoiceDowngradeRecommended", false)
    workbenchView.wakeRenderLoop()
}

internal fun PureGpuZeratulHost.SessionController.prepareAndroidVoiceModel(
    targetId: String,
    allowCellular: Boolean
) {
    activity.lifecycleScope.launch {
        val result = withContext(Dispatchers.IO) {
            runCatching {
                voiceHost.prepareModel(
                    modelId = targetId,
                    allowCellular = allowCellular
                )
            }
        }
        if (closed) return@launch
        result.onSuccess { status ->
            workbenchView.voiceWaitingCellularModelId = null
            applyAndroidVoiceStatus(status)
        }.onFailure {
            val st = withContext(Dispatchers.IO) { runCatching { voiceHost.getStatus() }.getOrNull() }
            if (st != null) {
                if (st.optBoolean("meteredNetwork", false) && !allowCellular) {
                    workbenchView.voiceWaitingCellularModelId = targetId
                }
                applyAndroidVoiceStatus(st)
            }
        }
    }
}

internal fun PureGpuZeratulHost.SessionController.handleDuplexVoiceCallEvent(ev: JSONObject) {
    if (!workbenchView.voiceCallOpen) return
    val type = ev.optString("type", ev.optString("kind", ""))
    when (type) {
        "vad" -> {
            if (!workbenchView.voiceCallMuted) {
                val rms = ev.optInt("micRms", ev.optInt("micRmsQ15", 0)).coerceIn(0, 32767)
                workbenchView.zeratulSession.ingestVoicePcm(rms, ByteArray(16) { 64 }, CoalesceUi3dNative.ZVOICE_LISTENING, true)
                workbenchView.wakeRenderLoop()
            }
        }
        "barge_in" -> {
            if (PmcNativeBridge.voiceBargeCutoffAdmit(120L, 2, true)) {
                voiceCallTurnEpoch += 1L
                voiceCallAwaitingReply = false
                voiceCallSpecWords = 0
                voiceCallSpecJob?.cancel()
                voiceCallSpecJob = null
                workbenchView.voiceCallPhase = "listening"
                workbenchView.voiceCallCaption = ""
                val hid = activeHostId
                val sid = activeSessionId
                if (hid != null && sid != null) {
                    activity.lifecycleScope.launch(Dispatchers.IO) {
                        runCatching { serverLink.performAuthenticatedRequest(hid, "POST", "/api/session/$sid/abort", null, "{}", 6000) }
                        runCatching { serverLink.performAuthenticatedRequest(hid, "POST", "/api/session/$sid/prefill/cancel", null, "{}", 2500) }
                    }
                }
                workbenchView.wakeRenderLoop()
            }
        }
        "partial_transcript" -> {
            val txt = ev.optString("text", "").trim()
            workbenchView.voiceCallCaption = txt
            val words = txt.split(Regex("\\s+")).count { it.isNotEmpty() }
            val act = PmcNativeBridge.voiceSpeculativePrefillDecide(360L, words, true, false, voiceCallSpecWords, false)
            if (act == 1) {
                voiceCallSpecWords = words
                val turnEp = voiceCallTurnEpoch
                val hid = activeHostId
                val sid = activeSessionId
                voiceCallSpecJob?.cancel()
                if (hid != null && sid != null && txt.isNotEmpty()) {
                    voiceCallSpecJob = activity.lifecycleScope.launch(Dispatchers.IO) {
                        val safe = workbenchView.scrubPromptSecrets(txt)
                        if (closed || !workbenchView.voiceCallOpen || voiceCallTurnEpoch != turnEp) return@launch
                        val body = JSONObject()
                            .put("prompt", safe)
                            .put("speculative", true)
                            .put("allowSideEffectTools", false)
                            .put("turnEpoch", turnEp)
                            .toString()
                        runCatching { serverLink.performAuthenticatedRequest(hid, "POST", "/api/session/$sid/prefill", null, body, 4000) }
                    }
                }
            } else if (act == 3) {
                voiceCallSpecWords = 0
                voiceCallTurnEpoch += 1L
                voiceCallSpecJob?.cancel()
                voiceCallSpecJob = null
                val hid = activeHostId
                val sid = activeSessionId
                if (hid != null && sid != null) {
                    activity.lifecycleScope.launch(Dispatchers.IO) {
                        runCatching { serverLink.performAuthenticatedRequest(hid, "POST", "/api/session/$sid/prefill/cancel", null, "{}", 2500) }
                    }
                }
            }
            workbenchView.wakeRenderLoop()
        }
        "final_transcript" -> {
            val txt = ev.optString("text", "").trim()
            if (txt.isEmpty()) return
            workbenchView.voiceCallCaption = txt
            val words = txt.split(Regex("\\s+")).count { it.isNotEmpty() }
            val act = PmcNativeBridge.voiceSpeculativePrefillDecide(480L, words, true, true, voiceCallSpecWords, true)
            voiceCallSpecJob?.cancel()
            voiceCallSpecJob = null
            voiceCallSpecWords = 0
            if (act == 4 || act == 5) {
                workbenchView.voiceCallPhase = "thinking"
                voiceCallAwaitingReply = true
                workbenchView.setComposerDraftAndSelection(txt, txt.length, txt.length)
                handleUserAction("send")
            }
            workbenchView.wakeRenderLoop()
        }
    }
}
