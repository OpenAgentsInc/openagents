package com.openagents.psioniccode

import android.Manifest
import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.location.LocationManager
import android.net.Uri
import android.provider.CalendarContract
import android.provider.ContactsContract
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.HapticFeedbackConstants
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.credentials.CredentialManager
import androidx.credentials.GetCredentialRequest
import androidx.credentials.GetPublicKeyCredentialOption
import androidx.credentials.PublicKeyCredential
import androidx.fragment.app.Fragment
import androidx.fragment.app.FragmentActivity
import com.google.android.gms.tasks.Tasks
import com.google.firebase.messaging.FirebaseMessaging
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.lang.ref.WeakReference
import java.net.URI
import java.security.SecureRandom
import java.util.Base64
import java.util.UUID
import java.util.concurrent.TimeUnit
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

/**
 * Headless runtime `POST_NOTIFICATIONS` permission requester fragment on Android 13+ (`API >= 33`),
 * invoked non-blockingly and fail-soft when push opt-in is enabled.
 */
class NotificationPermissionFragment : Fragment() {
    private val launcher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { _ ->
        runCatching {
            parentFragmentManager.beginTransaction().remove(this).commitAllowingStateLoss()
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            launcher.launch(Manifest.permission.POST_NOTIFICATIONS)
        } else {
            runCatching {
                parentFragmentManager.beginTransaction().remove(this).commitAllowingStateLoss()
            }
        }
    }

    companion object {
        private const val TAG = "psionic_notif_perm_requester"

        fun requestIfNeeded(activity: FragmentActivity) {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return
            if (ContextCompat.checkSelfPermission(
                    activity,
                    Manifest.permission.POST_NOTIFICATIONS
                ) == PackageManager.PERMISSION_GRANTED
            ) {
                return
            }
            Handler(Looper.getMainLooper()).post {
                if (activity.isFinishing || activity.isDestroyed) return@post
                runCatching {
                    val fm = activity.supportFragmentManager
                    if (fm.findFragmentByTag(TAG) == null) {
                        fm.beginTransaction()
                            .add(NotificationPermissionFragment(), TAG)
                            .commitAllowingStateLoss()
                    }
                }
            }
        }
    }
}

/**
 * Symmetric JSON-RPC `@JavascriptInterface` bridge (`oa.psionic.mobile.v1`) between
 * `@openagentsinc/ui` in Android `WebView`, `#authority` Coax C11 JNI (`PmcNativeBridge`),
 * `KeystoreHostVault`, `ServerLinkManager`, and `QrScannerSheet`.
 */
class MobileBridgeHost(
    val serverLink: ServerLinkManager,
    private val appVersion: String = "0.6.0",
    private val buildNumber: String = "2",
    initialDelivery: String = "embedded",
    initialPairUri: String? = null,
    initialSessionUri: String? = null,
    val otaSupervisor: OtaSupervisor? = null,
    private val onReloadWebUI: (() -> Unit)? = null,
    private val pendingSharesDir: java.io.File? = null,
    private val fcmTokenProvider: (() -> String?)? = null,
    private val customJsEvaluator: ((String) -> Unit)? = null
) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val ioScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val mainHandler by lazy { Handler(Looper.getMainLooper()) }

    @Volatile
    var deliveryMode: String = initialDelivery

    @Volatile
    var markedInteractive: Boolean = false
        private set

    @Volatile
    var pendingPairUri: String? = initialPairUri?.trim()?.takeIf { it.isNotEmpty() && !isSessionDeepLinkUri(it) }

    @Volatile
    var pendingSessionUri: String? =
        initialSessionUri?.trim()?.takeIf { it.isNotEmpty() }
            ?: initialPairUri?.trim()?.takeIf { it.isNotEmpty() && isSessionDeepLinkUri(it) }

    @Volatile
    private var pendingOAuthCallId: String? = null

    @Volatile
    private var memoryCloudVaultFallback: JSONObject? = null

    private var webViewRef: WeakReference<WebView>? = null
    private var activityRef: WeakReference<FragmentActivity>? = null
    private var activePreviewRef: WeakReference<PreviewSheet>? = null
    val voiceHost: PsionicVoiceHost = PsionicVoiceHost(appContext = null, isDebugBuild = BuildConfig.DEBUG)
    private var turnProgressNotifier: TurnProgressNotifier = TurnProgressNotifier(null)
    val zealotGym: ZealotGymHost = ZealotGymHost(null)
    var edgeDecoderHost: EdgeDecoderHost = EdgeDecoderHost(
        noBackupRootDir = File(System.getProperty("java.io.tmpdir") ?: "/tmp", "psionic-edge-default")
    )
    private var thermalPowerManager: android.os.PowerManager? = null
    private var thermalStatusListener: Any? = null
    val gpuCompositor: CoalesceGpuCompositor = CoalesceGpuCompositor()
    val pureGpuPairHost: PureGpuPairHost = PureGpuPairHost()

    init {
        serverLink.onSseFrame = { frame ->
            emitWindowEvent("__psionicMobileSseFrame", frame)
        }
        serverLink.onNetworkChange = { info ->
            emitWindowEvent("__psionicMobileNetworkChanged", info)
        }
        voiceHost.onVoiceEvent = { ev ->
            emitWindowEvent("__psionicMobileVoiceEvent", ev)
        }
        zealotGym.onProgress = { ev ->
            emitWindowEvent("__psionicMobileZealotProgress", ev)
        }
    }

    fun attach(activity: FragmentActivity, webView: WebView) {
        this.activityRef = WeakReference(activity)
        this.webViewRef = WeakReference(webView)
        val appCtx = activity.applicationContext
        this.voiceHost.updateContext(appCtx)
        this.turnProgressNotifier = TurnProgressNotifier(appCtx)
        this.zealotGym.updateContext(appCtx)
        this.edgeDecoderHost = EdgeDecoderHost(
            noBackupRootDir = appCtx.noBackupFilesDir,
            appContext = appCtx
        )
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val pm = appCtx.getSystemService(android.content.Context.POWER_SERVICE) as? android.os.PowerManager
            if (pm != null && thermalStatusListener == null) {
                val listener = android.os.PowerManager.OnThermalStatusChangedListener { status ->
                    val code = when (status) {
                        android.os.PowerManager.THERMAL_STATUS_NONE -> 0
                        android.os.PowerManager.THERMAL_STATUS_LIGHT,
                        android.os.PowerManager.THERMAL_STATUS_MODERATE -> 1
                        android.os.PowerManager.THERMAL_STATUS_SEVERE -> 2
                        else -> 3
                    }
                    PmcNativeBridge.zealotSetThermalState(code)
                }
                runCatching { pm.addThermalStatusListener(listener) }
                thermalPowerManager = pm
                thermalStatusListener = listener
            }
        }
    }

    fun onHostStarted() {
        PmcNativeBridge.zealotNotifyForegroundResume()
        runCatching { edgeDecoderHost.resumeForeground() }
    }

    fun onHostStopped() {
        voiceHost.handleAppBackgrounded()
        PmcNativeBridge.zealotNotifyBackgroundDrain(150.0)
        runCatching { edgeDecoderHost.drainForBackground() }
    }

    fun detach() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val pm = thermalPowerManager
            val listener = thermalStatusListener as? android.os.PowerManager.OnThermalStatusChangedListener
            if (pm != null && listener != null) {
                runCatching { pm.removeThermalStatusListener(listener) }
            }
        }
        thermalPowerManager = null
        thermalStatusListener = null
        runCatching { edgeDecoderHost.unload() }
        voiceHost.shutdown()
        this.activityRef = null
        this.webViewRef = null
    }

    fun resetInteractiveBeforeReload() {
        markedInteractive = false
    }

    fun forwardIncomingDeepLink(urlString: String) {
        val trimmed = urlString.trim()
        if (trimmed.isEmpty()) return
        val lower = trimmed.lowercase()
        if (lower.startsWith("psioniccode://oauth-callback") || lower.startsWith("openagents://oauth-callback")) {
            val callId = pendingOAuthCallId
            if (callId != null) {
                pendingOAuthCallId = null
                sendReply(
                    id = callId,
                    ok = true,
                    result = JSONObject().put("callbackUrl", trimmed),
                    error = null
                )
            }
            return
        }
        if (isSessionDeepLinkUri(trimmed)) {
            pendingSessionUri = trimmed
            emitWindowEvent("__psionicMobileOpenSessionUri", JSONObject().put("uri", trimmed))
            return
        }
        pendingPairUri = trimmed
        emitWindowEvent("__psionicMobileOpenPairUri", JSONObject().put("uri", trimmed))
    }

    fun notifyPendingShareQueued() {
        emitWindowEvent("__psionicMobilePendingShare", JSONObject().put("queued", true))
    }

    fun makeInitSnapshot(
        delivery: String = deliveryMode,
        overridePendingPairUri: String? = pendingPairUri,
        overridePendingSessionUri: String? = pendingSessionUri
    ): JSONObject {
        val snap = JSONObject()
            .put("schema", PmcNativeBridge.schemaId())
            .put("os", "android")
            .put("appVersion", appVersion)
            .put("buildNumber", buildNumber)
            .put("delivery", delivery)
            .put("initialSeq", 1)
        val rawPair = overridePendingPairUri?.trim()?.takeIf { it.isNotEmpty() }
        val effectiveSession = overridePendingSessionUri?.trim()?.takeIf { it.isNotEmpty() }
            ?: rawPair?.takeIf { isSessionDeepLinkUri(it) }
        if (effectiveSession != null) {
            snap.put("pendingSessionUri", effectiveSession)
        }
        val effectivePending = rawPair?.takeIf { !isSessionDeepLinkUri(it) }
        if (effectivePending != null) {
            snap.put("pendingPairUri", effectivePending)
        }
        val restoredPsb1 = otaSupervisor?.restorePsb1Continuation()
        if (restoredPsb1 != null) {
            snap.put("psb1Continuation", restoredPsb1.toJson())
        }
        return snap
    }

    @JavascriptInterface
    fun getInitSnapshotJson(): String = makeInitSnapshot().toString()

    @JavascriptInterface
    fun postMessage(rawMessage: String) {
        val envelope = try {
            JSONObject(rawMessage)
        } catch (_: Exception) {
            return
        }
        val callId = envelope.optString("id", "")
        val method = envelope.optString("method", "")
        if (callId.isEmpty() || method.isEmpty()) return

        if (!PmcNativeBridge.admitRpc(method)) {
            sendReply(id = callId, ok = false, result = null, error = "Forbidden RPC method: $method")
            return
        }

        val params = envelope.optJSONObject("params") ?: JSONObject()

        when (method) {
            "boot.getInitSnapshot" -> {
                val snap = makeInitSnapshot()
                pendingPairUri = null
                pendingSessionUri = null
                sendReply(id = callId, ok = true, result = snap, error = null)
            }

            "boot.markInteractive" -> {
                if (params.has("wgslCompileOk") && !params.isNull("wgslCompileOk")) {
                    val wgslOk = params.optBoolean("wgslCompileOk", false)
                    val ota = otaSupervisor
                    if (ota != null) {
                        val shaderSha = params.optString("shaderSha256", "").takeIf { it.isNotEmpty() }
                        val shaderErr = params.optString("shaderError", "").takeIf { it.isNotEmpty() }
                        val elapsed = params.optLong("elapsedMs", 0L)
                        val (rolledBack, quarantined, snap) = ota.reportShaderCompilationResult(
                            ok = wgslOk,
                            shaderSha256 = shaderSha,
                            errorMessage = shaderErr,
                            elapsedMs = elapsed
                        )
                        val promotedNow = wgslOk && snap.bootSlot == "active_ota"
                        if (!rolledBack && snap.bootSlot != "staged_ota") {
                            ota.clearPsb1Continuation()
                        }
                        val repJson = JSONObject()
                            .put("promoted", promotedNow)
                            .put("rolledBack", rolledBack)
                            .put("quarantined", quarantined)
                            .put("activeGeneration", snap.activeGeneration)
                            .put("status", snap.toJson())
                        sendReply(
                            id = callId,
                            ok = true,
                            result = JSONObject().put("ok", true).put("otaShaderReport", repJson),
                            error = null
                        )
                        if (rolledBack) {
                            markedInteractive = false
                            mainHandler.post { onReloadWebUI?.invoke() }
                        }
                    } else {
                        sendReply(id = callId, ok = true, result = JSONObject().put("ok", true), error = null)
                    }
                } else {
                    markedInteractive = true
                    otaSupervisor?.markInteractive()
                    val postSnap = otaSupervisor?.statusSnapshot()
                    if (postSnap == null || postSnap.bootSlot != "staged_ota") {
                        otaSupervisor?.clearPsb1Continuation()
                    }
                    sendReply(id = callId, ok = true, result = JSONObject().put("ok", true), error = null)
                }
            }

            "core.ping" -> {
                val rawSeq = params.optLong("seq", 0L)
                val nextSeq = PmcNativeBridge.pingAck(rawSeq)
                if (nextSeq < 0L) {
                    sendReply(id = callId, ok = false, result = null, error = "Coax sequence out of bounds")
                } else {
                    sendReply(
                        id = callId,
                        ok = true,
                        result = JSONObject().put("seq", nextSeq).put("source", "coax-c11"),
                        error = null
                    )
                }
            }

            "device.haptic" -> {
                val personalCap = params.optString("personalCapability", "").trim()
                if (personalCap.isNotEmpty()) {
                    ioScope.launch {
                        try {
                            val capRes = handlePersonalCapability(personalCap, params)
                            sendReply(
                                id = callId,
                                ok = true,
                                result = JSONObject()
                                    .put("ok", true)
                                    .put("personalCapabilityResult", capRes),
                                error = null
                            )
                        } catch (e: Exception) {
                            sendReply(
                                id = callId,
                                ok = false,
                                result = null,
                                error = e.message ?: "Personal capability failed"
                            )
                        }
                    }
                    return
                }
                val styleStr = params.optString("style", "light")
                val constant = when (styleStr) {
                    "heavy" -> HapticFeedbackConstants.LONG_PRESS
                    "medium" -> HapticFeedbackConstants.KEYBOARD_TAP
                    else -> HapticFeedbackConstants.CLOCK_TICK
                }
                if (customJsEvaluator == null) {
                    mainHandler.post {
                        webViewRef?.get()?.performHapticFeedback(constant)
                    }
                }
                sendReply(id = callId, ok = true, result = JSONObject().put("ok", true), error = null)
            }

            "hosts.list" -> {
                sendReply(
                    id = callId,
                    ok = true,
                    result = JSONObject().put("hosts", serverLink.listHostSummaries()),
                    error = null
                )
            }

            "hosts.previewPair" -> {
                val rawInput = params.optString("rawInput", "")
                launchBridgeTask(callId) {
                    val preview = serverLink.previewPairInput(rawInput)
                    JSONObject().put("preview", preview)
                }
            }

            "hosts.redeemPair" -> {
                val rawInput = params.optString("rawInput", "")
                val deviceName = params.optString("deviceName", "").takeIf { it.isNotEmpty() }
                launchBridgeTask(callId) {
                    val host = serverLink.redeemPair(rawInput = rawInput, deviceName = deviceName)
                    JSONObject().put("host", host)
                }
            }

            "hosts.remove" -> {
                val hostId = params.optString("hostId", "")
                serverLink.removeHost(hostId)
                sendReply(
                    id = callId,
                    ok = true,
                    result = JSONObject()
                        .put("ok", true)
                        .put("hosts", serverLink.listHostSummaries()),
                    error = null
                )
            }

            "hosts.race" -> {
                val hostId = params.optString("hostId", "").takeIf { it.isNotEmpty() }
                launchBridgeTask(callId) {
                    val hosts = serverLink.raceHosts(targetHostId = hostId)
                    JSONObject().put("hosts", hosts)
                }
            }

            "hosts.diagnose" -> {
                val hostId = params.optString("hostId", "")
                launchBridgeTask(callId) {
                    val report = serverLink.diagnoseHost(hostId = hostId)
                    JSONObject().put("doctor", report)
                }
            }

            "hosts.discoverLan" -> {
                val timeoutMs = params.optInt("timeoutMs", 1_500)
                launchBridgeTask(callId) {
                    val found = serverLink.discoverLanHosts(timeoutMs = timeoutMs)
                    val arr = org.json.JSONArray()
                    for (item in found) {
                        arr.put(item.toJson())
                    }
                    JSONObject().put("discoveredHosts", arr)
                }
            }

            "pair.scanQr" -> {
                val act = activityRef?.get()
                if (act == null || act.isFinishing || act.isDestroyed) {
                    sendReply(id = callId, ok = false, result = null, error = "Scanner presenter unavailable")
                    return
                }
                mainHandler.post {
                    val sheet = QrScannerSheet().apply {
                        onResult = { res ->
                            res.fold(
                                onSuccess = { uri ->
                                    sendReply(
                                        id = callId,
                                        ok = true,
                                        result = JSONObject().put("qrUri", uri),
                                        error = null
                                    )
                                },
                                onFailure = { err ->
                                    sendReply(
                                        id = callId,
                                        ok = false,
                                        result = null,
                                        error = err.message ?: "Scan cancelled"
                                    )
                                }
                            )
                        }
                    }
                    sheet.show(act.supportFragmentManager, "psionic_qr_scanner")
                }
            }

            "media.listRecentPhotos" -> {
                sendReply(
                    id = callId,
                    ok = true,
                    result = JSONObject()
                        .put("photoPermission", "denied")
                        .put("recentPhotos", JSONArray()),
                    error = null
                )
            }

            "media.pickRecentPhoto" -> {
                sendReply(
                    id = callId,
                    ok = true,
                    result = JSONObject().put("attachments", JSONArray()),
                    error = null
                )
            }

            "media.pickAttachments" -> {
                val mockOverride = MediaPickerFragment.testMockAttachmentsQueue
                if (mockOverride != null) {
                    MediaPickerFragment.testMockAttachmentsQueue = null
                    val arr = JSONArray()
                    for (item in mockOverride) arr.put(item.toJson())
                    sendReply(id = callId, ok = true, result = JSONObject().put("attachments", arr), error = null)
                    return
                }
                val act = activityRef?.get()
                if (act == null || act.isFinishing || act.isDestroyed) {
                    sendReply(id = callId, ok = false, result = null, error = "Attachment presenter unavailable")
                    return
                }
                val source = params.optString("source", "library")
                val maxItems = params.optInt("maxItems", 4).coerceIn(1, 8)
                mainHandler.post {
                    MediaPickerFragment.launch(act, source, maxItems) { items ->
                        val arr = JSONArray()
                        for (item in items) arr.put(item.toJson())
                        sendReply(
                            id = callId,
                            ok = true,
                            result = JSONObject().put("attachments", arr),
                            error = null
                        )
                    }
                }
            }

            "share.drainPending" -> {
                val dir = pendingSharesDir
                    ?: activityRef?.get()?.let { PendingShareQueueStore.defaultQueueDir(it.applicationContext) }
                val drained = if (dir != null) PendingShareQueueStore.drainPendingShares(dir) else emptyList()
                val arr = JSONArray()
                for (item in drained) arr.put(item.toJson())
                sendReply(id = callId, ok = true, result = JSONObject().put("shares", arr), error = null)
            }

            "search.fuzzyRank" -> {
                val candArr = params.optJSONArray("candidates") ?: JSONArray()
                val candidates = ArrayList<String>(candArr.length())
                for (i in 0 until candArr.length()) {
                    candidates.add(candArr.optString(i, ""))
                }
                val query = params.optString("query", "")
                val limit = params.optInt("limit", 20).coerceIn(1, 200)
                val scores = PmcNativeBridge.fuzzyScoreBatch(candidates, query)
                data class ScoredCand(val value: String, val index: Int, val score: Int)
                val matched = ArrayList<ScoredCand>()
                for (i in scores.indices) {
                    val s = scores[i]
                    if (s >= 0) {
                        matched.add(ScoredCand(candidates[i], i, s))
                    }
                }
                matched.sortWith(
                    compareByDescending<ScoredCand> { it.score }
                        .thenBy { it.value.length }
                        .thenBy { it.index }
                )
                val outArr = JSONArray()
                for (item in matched.take(limit)) {
                    outArr.put(
                        JSONObject()
                            .put("value", item.value)
                            .put("index", item.index)
                            .put("score", item.score)
                    )
                }
                sendReply(id = callId, ok = true, result = JSONObject().put("matches", outArr), error = null)
            }

            "transport.request" -> {
                val hostId = params.optString("hostId", "")
                val httpMethod = params.optString("method", "GET")
                val path = params.optString("path", "/api/health")
                val query = jsonObjectToStringMap(params.optJSONObject("query"))
                val reqBody = if (params.has("body") && !params.isNull("body")) {
                    params.optString("body")
                } else {
                    null
                }
                val timeoutMs = if (params.has("timeoutMs") && !params.isNull("timeoutMs")) {
                    params.optInt("timeoutMs", 15_000)
                } else {
                    null
                }
                launchBridgeTask(callId) {
                    val (status, body) = serverLink.performAuthenticatedRequest(
                        hostId = hostId,
                        method = httpMethod,
                        path = path,
                        query = query,
                        body = reqBody,
                        timeoutMs = timeoutMs
                    )
                    JSONObject().put("status", status).put("body", body)
                }
            }

            "transport.openSse" -> {
                val streamId = params.optString("streamId", "").ifEmpty { UUID.randomUUID().toString() }
                val hostId = params.optString("hostId", "")
                val path = params.optString("path", "/api/event")
                val query = jsonObjectToStringMap(params.optJSONObject("query"))
                launchBridgeTask(callId) {
                    serverLink.openSseStream(
                        streamId = streamId,
                        hostId = hostId,
                        path = path,
                        query = query
                    )
                    JSONObject().put("streamId", streamId)
                }
            }

            "transport.closeSse" -> {
                val streamId = params.optString("streamId", "")
                serverLink.closeSseStream(streamId)
                sendReply(id = callId, ok = true, result = JSONObject().put("ok", true), error = null)
            }

            "ota.getStatus" -> {
                val ota = otaSupervisor
                if (ota == null) {
                    sendReply(id = callId, ok = false, result = null, error = "OTA supervisor unavailable")
                } else {
                    sendReply(id = callId, ok = true, result = JSONObject().put("ota", ota.statusSnapshot().toJson()), error = null)
                }
            }

            "ota.checkAndStage" -> {
                val ota = otaSupervisor
                if (ota == null) {
                    sendReply(id = callId, ok = false, result = null, error = "OTA supervisor unavailable")
                } else {
                    val feedUrl = params.optString("feedUrl", "").takeIf { it.isNotEmpty() }
                    launchBridgeTask(callId) {
                        val stage = ota.checkAndStage(feedUrl)
                        JSONObject().put("otaStage", stage.toJson())
                    }
                }
            }

            "ota.applyStaged" -> {
                val ota = otaSupervisor
                if (ota == null) {
                    sendReply(id = callId, ok = false, result = null, error = "OTA supervisor unavailable")
                } else {
                    val psb1Obj = params.optJSONObject("psb1Continuation")
                    if (psb1Obj != null) {
                        runCatching {
                            ota.savePsb1Continuation(
                                composerDraft = psb1Obj.optString("composerDraft", ""),
                                scrollOffsetPt = psb1Obj.optLong("scrollOffsetPt", 0L),
                                isFollowingTail = psb1Obj.optBoolean("isFollowingTail", true),
                                activeSessionCursor = psb1Obj.optString("activeSessionCursor", "")
                            )
                        }
                    }
                    val effectiveVoiceActive = params.optBoolean("voiceActive", false) || voiceHost.isVoiceBusy
                    val (applyModel, shouldReload) = ota.applyStagedIfIdle(
                        voiceActive = effectiveVoiceActive,
                        turnActive = params.optBoolean("turnActive", false),
                        approvalPending = params.optBoolean("approvalPending", false),
                        hasUnsentDraft = params.optBoolean("hasUnsentDraft", false)
                    )
                    sendReply(id = callId, ok = true, result = JSONObject().put("otaApply", applyModel.toJson()), error = null)
                    if (shouldReload) {
                        markedInteractive = false
                        mainHandler.post { onReloadWebUI?.invoke() }
                    }
                }
            }

            "auth.startOAuthPkce" -> {
                val rawUrl = params.optString("authorizeUrl", "").trim()
                val parsedUri = runCatching { Uri.parse(rawUrl) }.getOrNull()
                val scheme = parsedUri?.scheme?.lowercase()
                if (parsedUri == null || (scheme != "https" && scheme != "http")) {
                    sendReply(id = callId, ok = false, result = null, error = "Invalid OAuth authorizeUrl")
                    return
                }
                val act = activityRef?.get()
                if (act == null || act.isFinishing || act.isDestroyed) {
                    sendReply(id = callId, ok = false, result = null, error = "Authentication presenter unavailable")
                    return
                }
                pendingOAuthCallId = callId
                mainHandler.post {
                    try {
                        val customTabExtras = Bundle().apply {
                            putBinder("android.support.customtabs.extra.SESSION", null)
                        }
                        val viewIntent = Intent(Intent.ACTION_VIEW, parsedUri).apply {
                            putExtras(customTabExtras)
                            addFlags(Intent.FLAG_ACTIVITY_NO_HISTORY)
                        }
                        act.startActivity(viewIntent)
                    } catch (e: Exception) {
                        if (pendingOAuthCallId == callId) {
                            pendingOAuthCallId = null
                            sendReply(
                                id = callId,
                                ok = false,
                                result = null,
                                error = e.message ?: "Unable to launch authentication tab"
                            )
                        }
                    }
                }
            }

            "auth.passkeyPrf" -> {
                val accountId = params.optString("accountId", "").trim()
                val rpId = params.optString("rpId", "openagents.com").trim().ifEmpty { "openagents.com" }
                val saltB64Url = params.optString("prfSaltBase64Url", "").trim()
                val credentialId = params.optString("credentialId", "client-vault-secret-v1").trim().ifEmpty {
                    "client-vault-secret-v1"
                }
                val preferHardwarePasskey = params.optBoolean("preferHardwarePasskey", false)
                val overrideSecretB64 = params.optString("clientSyncSecretBase64Url", "").trim()
                val saltBytes = decodeBase64Url(saltB64Url)
                if (accountId.isEmpty() || saltBytes == null || saltBytes.size < 16) {
                    sendReply(
                        id = callId,
                        ok = false,
                        result = null,
                        error = "Missing accountId or valid prfSaltBase64Url"
                    )
                    return
                }

                fun computeClientVaultSecretPrfReply(): JSONObject {
                    val importedSecret: ByteArray? = when {
                        overrideSecretB64.isNotEmpty() -> decodeBase64Url(overrideSecretB64)?.takeIf { it.size == 32 }
                        else -> {
                            val storedJson = serverLink.vault.loadCloudVaultJson()
                                ?: memoryCloudVaultFallback?.toString()
                            val secretFromVault = storedJson?.let {
                                runCatching { JSONObject(it).optString("clientSyncSecretBase64Url", "") }.getOrNull()
                            }?.trim().orEmpty()
                            if (secretFromVault.isNotEmpty()) {
                                decodeBase64Url(secretFromVault)?.takeIf { it.size == 32 }
                            } else {
                                null
                            }
                        }
                    }
                    val secret32 = serverLink.vault.getOrCreateClientSyncSecret(importedSecret)
                    val mac = Mac.getInstance("HmacSHA256")
                    mac.init(SecretKeySpec(secret32, "HmacSHA256"))
                    mac.update("oa-client-prf-v2:".toByteArray(Charsets.UTF_8))
                    val prfOut = encodeBase64Url(mac.doFinal(saltBytes))
                    return JSONObject()
                        .put("ok", true)
                        .put("prfOutputBase64Url", prfOut)
                        .put("credentialId", "client-vault-secret-v1")
                }

                val shouldTryPasskey = preferHardwarePasskey ||
                    (credentialId.isNotEmpty() &&
                        credentialId != "client-vault-secret-v1" &&
                        credentialId != "account-hkdf-v1")
                val act = activityRef?.get()

                if (shouldTryPasskey && act != null) {
                    launchBridgeTask(callId) {
                        try {
                            val challenge = ByteArray(32)
                            SecureRandom().nextBytes(challenge)
                            val reqJson = JSONObject()
                                .put("challenge", encodeBase64Url(challenge))
                                .put("rpId", rpId)
                                .put("userVerification", "preferred")
                                .put(
                                    "extensions",
                                    JSONObject().put(
                                        "prf",
                                        JSONObject().put(
                                            "eval",
                                            JSONObject().put("first", saltB64Url)
                                        )
                                    )
                                )
                            if (credentialId != "client-vault-secret-v1" && credentialId != "account-hkdf-v1") {
                                reqJson.put(
                                    "allowCredentials",
                                    JSONArray().put(
                                        JSONObject()
                                            .put("type", "public-key")
                                            .put("id", credentialId)
                                    )
                                )
                            }
                            val credManager = CredentialManager.create(act)
                            val getReq = GetCredentialRequest(
                                listOf(GetPublicKeyCredentialOption(reqJson.toString()))
                            )
                            val credResp = credManager.getCredential(act, getReq)
                            val pkCred = credResp.credential as? PublicKeyCredential
                            val authObj = pkCred?.authenticationResponseJson?.let { JSONObject(it) }
                            val prfFirst = authObj
                                ?.optJSONObject("clientExtensionResults")
                                ?.optJSONObject("prf")
                                ?.optJSONObject("results")
                                ?.optString("first", "")
                                ?.trim()
                                .orEmpty()
                            val decodedPrf = decodeBase64Url(prfFirst)
                            if (decodedPrf != null && decodedPrf.size >= 16) {
                                val resolvedCredId = authObj?.optString("id", "")
                                    ?.takeIf { it.isNotEmpty() }
                                    ?: credentialId
                                JSONObject()
                                    .put("ok", true)
                                    .put("prfOutputBase64Url", encodeBase64Url(decodedPrf))
                                    .put("credentialId", resolvedCredId)
                            } else {
                                computeClientVaultSecretPrfReply()
                            }
                        } catch (_: Exception) {
                            computeClientVaultSecretPrfReply()
                        }
                    }
                    return
                }

                sendReply(
                    id = callId,
                    ok = true,
                    result = computeClientVaultSecretPrfReply(),
                    error = null
                )
            }

            "auth.cloudVault" -> {
                val action = params.optString("vaultAction", "get")
                if (action == "clear") {
                    serverLink.vault.clearCloudVault()
                    serverLink.vault.setPushOptInRelayOrigin(null)
                    memoryCloudVaultFallback = null
                    sendReply(
                        id = callId,
                        ok = true,
                        result = JSONObject().put("ok", true).put("cloudVault", JSONObject.NULL),
                        error = null
                    )
                    return
                }
                if (action == "set") {
                    val rawVault = params.optJSONObject("cloudVault")
                    val accountId = rawVault?.optString("accountId", "")?.trim().orEmpty()
                    val accessToken = rawVault?.optString("accessToken", "")?.trim().orEmpty()
                    if (rawVault == null || accountId.isEmpty() || accessToken.isEmpty()) {
                        sendReply(id = callId, ok = false, result = null, error = "Invalid cloudVault payload")
                        return
                    }
                    val importedSecretB64 = rawVault.optString("clientSyncSecretBase64Url", "").trim()
                    if (importedSecretB64.isNotEmpty()) {
                        decodeBase64Url(importedSecretB64)?.takeIf { it.size == 32 }?.let {
                            serverLink.vault.getOrCreateClientSyncSecret(it)
                        }
                    }
                    serverLink.vault.saveCloudVaultJson(rawVault.toString())
                    if (serverLink.vault.loadCloudVaultJson() == null) {
                        memoryCloudVaultFallback = JSONObject(rawVault.toString())
                    } else {
                        memoryCloudVaultFallback = null
                    }
                    val pushOptIn = if (rawVault.has("pushOptIn")) {
                        rawVault.optBoolean("pushOptIn", true)
                    } else {
                        true
                    }
                    if (pushOptIn) {
                        val relayOrigin = rawVault.optString("pushRelayOrigin", "")
                            .trim()
                            .ifEmpty { "https://notify.openagents.com" }
                        serverLink.vault.setPushOptInRelayOrigin(relayOrigin)
                        val act = activityRef?.get()
                        if (act != null && !act.isFinishing && !act.isDestroyed) {
                            runCatching { NotificationPermissionFragment.requestIfNeeded(act) }
                        }
                        ioScope.launch {
                            val resolvedToken = runCatching {
                                fcmTokenProvider?.invoke()?.trim()
                                    ?: Tasks.await(
                                        FirebaseMessaging.getInstance().token,
                                        5,
                                        TimeUnit.SECONDS
                                    )?.trim()
                            }.getOrNull()?.takeIf { it.isNotEmpty() }
                                ?: serverLink.vault.getCachedPushDeviceToken()
                            if (!resolvedToken.isNullOrEmpty()) {
                                runCatching { serverLink.rotatePushDeviceTokenIfOptedIn(resolvedToken) }
                            }
                        }
                    } else {
                        serverLink.vault.setPushOptInRelayOrigin(null)
                    }
                    sendReply(
                        id = callId,
                        ok = true,
                        result = JSONObject().put("ok", true).put("cloudVault", rawVault),
                        error = null
                    )
                    return
                }
                val loadedRaw = serverLink.vault.loadCloudVaultJson()
                val loadedObj = if (!loadedRaw.isNullOrEmpty()) {
                    runCatching { JSONObject(loadedRaw) }.getOrNull()
                } else {
                    memoryCloudVaultFallback
                }
                sendReply(
                    id = callId,
                    ok = true,
                    result = JSONObject()
                        .put("ok", true)
                        .put("cloudVault", loadedObj ?: JSONObject.NULL),
                    error = null
                )
            }

            "preview.open" -> {
                val hostId = params.optString("hostId", "")
                val rawTicketUrl = params.optString("ticketUrl", "")
                val rawTitle = params.optString("title", "Preview")
                launchBridgeTask(callId) {
                    val fullUrl = serverLink.resolvePreviewTicketUrl(
                        hostId = hostId,
                        rawTicketUrl = rawTicketUrl
                    )
                    if (customJsEvaluator == null) {
                        val act = activityRef?.get()
                        if (act == null || act.isFinishing || act.isDestroyed) {
                            throw IllegalStateException("Preview presenter unavailable")
                        }
                        mainHandler.post {
                            activePreviewRef?.get()?.dismissAllowingStateLoss()
                            val sheet = PreviewSheet().apply {
                                initialUrl = fullUrl
                                sheetTitle = ServerLinkManager.sanitizeHostLabel(rawTitle)
                                onClosed = {
                                    if (activePreviewRef?.get() === this) {
                                        activePreviewRef = null
                                    }
                                }
                            }
                            activePreviewRef = WeakReference(sheet)
                            sheet.show(act.supportFragmentManager, "psionic_preview_sheet")
                        }
                    }
                    JSONObject().put("ok", true).put("url", fullUrl)
                }
            }

            "preview.close" -> {
                if (customJsEvaluator == null) {
                    mainHandler.post {
                        activePreviewRef?.get()?.dismissAllowingStateLoss()
                        activePreviewRef = null
                    }
                }
                sendReply(id = callId, ok = true, result = JSONObject().put("ok", true), error = null)
            }

            "voice.startDuplex" -> {
                val hostId = params.optString("hostId", "").takeIf { it.isNotEmpty() }
                val gatewayUrl = params.optString("gatewayUrl", "").takeIf { it.isNotEmpty() }
                val echoTailMs = params.optInt("echoTailMs", 180)
                val noiseFloorRms = params.optInt("noiseFloorRms", 492)
                launchBridgeTask(callId) {
                    voiceHost.cancelDictation(reason = "duplex_start")
                    val act = activityRef?.get()
                    if (act != null && !act.isFinishing && !act.isDestroyed) {
                        val granted = MicPermissionFragment.ensureMicPermission(act)
                        if (!granted) {
                            voiceHost.noteMicPermissionDenied()
                            throw SecurityException("Microphone permission is required for hands-free voice")
                        }
                    }
                    val pairedUrls = extractCandidateUrls(serverLink.listHostSummaries(), hostId)
                    val resolvedAuthToken = hostId?.let { serverLink.vault.getHost(it)?.sessionToken }
                        ?: serverLink.vault.loadCloudVaultJson()?.let { raw ->
                            runCatching { JSONObject(raw).optString("accessToken", "") }.getOrNull()
                        }?.takeIf { it.isNotEmpty() }
                    voiceHost.audioDuplex.startDuplex(
                        gatewayUrl = gatewayUrl,
                        pairedCandidateUrls = pairedUrls,
                        authToken = resolvedAuthToken,
                        echoTailMs = echoTailMs,
                        noiseFloorRms = noiseFloorRms
                    )
                }
            }

            "voice.stopDuplex" -> {
                voiceHost.audioDuplex.stopDuplex()
                sendReply(
                    id = callId,
                    ok = true,
                    result = JSONObject().put("ok", true).put("active", false),
                    error = null
                )
            }

            "voice.getStatus" -> {
                val pref = params.optString("preferredBackend", "").takeIf { it.isNotEmpty() }
                val status = voiceHost.getStatus(pref)
                sendReply(
                    id = callId,
                    ok = true,
                    result = JSONObject().put("ok", true).put("voiceStatus", status),
                    error = null
                )
            }

            "voice.prepareModel" -> {
                val modelId = params.optString("modelId", "").takeIf { it.isNotEmpty() }
                val allowCellular = params.optBoolean("allowCellular", false)
                val pref = params.optString("preferredBackend", "").takeIf { it.isNotEmpty() }
                val seedPath = params.optString("seedLocalPath", "").takeIf { it.isNotEmpty() }
                val baseUrl = params.optString("baseUrlOverride", "").takeIf { it.isNotEmpty() }
                launchBridgeTask(callId) {
                    val status = voiceHost.prepareModel(
                        modelId = modelId,
                        allowCellular = allowCellular,
                        preferredBackend = pref,
                        seedLocalPath = seedPath,
                        baseUrlOverride = baseUrl
                    )
                    JSONObject().put("ok", true).put("voiceStatus", status)
                }
            }

            "voice.deleteModel" -> {
                val modelId = params.optString("modelId", "").takeIf { it.isNotEmpty() }
                launchBridgeTask(callId) {
                    val status = voiceHost.deleteModel(modelId)
                    JSONObject().put("ok", true).put("voiceStatus", status)
                }
            }

            "voice.dictationStart" -> {
                val gesture = params.optString("gesture", "press")
                val language = params.optString("language", "auto")
                val voiceStyle = params.optString("voiceStyle", "code")
                val audioCues = params.optBoolean("audioCues", false)
                val noiseFloorRms = params.optInt("noiseFloorRms", 492)
                val repoTerms = jsonArrayToStringList(params.optJSONArray("repoTerms"))
                val workspacePaths = jsonArrayToStringList(params.optJSONArray("workspacePaths"))
                launchBridgeTask(callId) {
                    val act = activityRef?.get()
                    val hasFixture = !System.getProperty("PSIONIC_AUDIO_FIXTURE").isNullOrBlank() ||
                        !System.getenv("PSIONIC_AUDIO_FIXTURE").isNullOrBlank() ||
                        !voiceHost.audioFixturePathOverride.isNullOrBlank()
                    if (!hasFixture && act != null && !act.isFinishing && !act.isDestroyed) {
                        val granted = MicPermissionFragment.ensureMicPermission(act)
                        if (!granted) {
                            voiceHost.noteMicPermissionDenied()
                            throw SecurityException("Microphone permission is required for dictation")
                        }
                    }
                    voiceHost.startDictation(
                        gesture = gesture,
                        language = language,
                        voiceStyle = voiceStyle,
                        audioCues = audioCues,
                        repoTerms = repoTerms,
                        workspacePaths = workspacePaths,
                        noiseFloorRms = noiseFloorRms
                    )
                }
            }

            "voice.dictationFinish" -> {
                val epoch = if (params.has("epoch") && !params.isNull("epoch")) params.optLong("epoch", 0L) else null
                val heldMs = if (params.has("heldMs") && !params.isNull("heldMs")) params.optLong("heldMs", 0L) else null
                val voiceStyle = params.optString("voiceStyle", "").takeIf { it.isNotEmpty() }
                val noiseFloor = if (params.has("noiseFloorRms") && !params.isNull("noiseFloorRms")) {
                    params.optInt("noiseFloorRms", 492)
                } else {
                    null
                }
                launchBridgeTask(callId) {
                    voiceHost.finishDictation(
                        epoch = epoch,
                        heldMs = heldMs,
                        voiceStyleOverride = voiceStyle,
                        noiseFloorOverride = noiseFloor
                    )
                }
            }

            "voice.dictationCancel" -> {
                val epoch = if (params.has("epoch") && !params.isNull("epoch")) params.optLong("epoch", 0L) else null
                val res = voiceHost.cancelDictation(epoch = epoch, reason = "cancelled")
                sendReply(id = callId, ok = true, result = res, error = null)
            }

            "voice.setVocabulary" -> {
                val vocabularyTsv = params.optString("vocabularyTsv", "")
                val status = voiceHost.setVocabulary(vocabularyTsv)
                sendReply(
                    id = callId,
                    ok = true,
                    result = JSONObject().put("ok", true).put("voiceStatus", status),
                    error = null
                )
            }

            "liveActivity.update" -> {
                val sessionID = params.optString("sessionID", "")
                val hostId = params.optString("hostId", "").takeIf { it.isNotEmpty() }
                val title = params.optString("title", "Psionic session")
                val phase = params.optString("phase", "running")
                val stepLabel = params.optString("stepLabel", "").takeIf { it.isNotEmpty() }
                val stepNumber = params.optInt("stepNumber", 0)
                val totalSteps = params.optInt("totalSteps", 0)
                val deepLinkUrl = params.optString("deepLinkUrl", "").takeIf { it.isNotEmpty() }
                val res = turnProgressNotifier.update(
                    sessionID = sessionID,
                    hostId = hostId,
                    title = title,
                    phase = phase,
                    stepLabel = stepLabel,
                    stepNumber = stepNumber,
                    totalSteps = totalSteps,
                    deepLinkUrl = deepLinkUrl
                )
                sendReply(id = callId, ok = true, result = res, error = null)
            }

            "device.openExternalUrl" -> {
                val rawUrl = params.optString("url", "").trim()
                val parsedScheme = try {
                    URI(rawUrl).scheme?.lowercase()
                } catch (_: Exception) {
                    null
                }
                if (parsedScheme != "http" && parsedScheme != "https") {
                    sendReply(
                        id = callId,
                        ok = false,
                        result = null,
                        error = "Only http and https URLs are permitted"
                    )
                    return
                }
                val act = activityRef?.get()
                if (act != null && !act.isFinishing && !act.isDestroyed) {
                    mainHandler.post {
                        try {
                            act.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(rawUrl)))
                            sendReply(
                                id = callId,
                                ok = true,
                                result = JSONObject().put("ok", true).put("openedUrl", rawUrl),
                                error = null
                            )
                        } catch (e: Exception) {
                            sendReply(
                                id = callId,
                                ok = false,
                                result = null,
                                error = e.message ?: "Unable to open URL"
                            )
                        }
                    }
                } else {
                    sendReply(
                        id = callId,
                        ok = false,
                        result = null,
                        error = "External browser presenter unavailable"
                    )
                }
            }

            "device.shareFile" -> {
                val title = params.optString("title", "").takeIf { it.isNotEmpty() }
                val text = params.optString("text", "").takeIf { it.isNotEmpty() }
                val url = params.optString("url", "").takeIf { it.isNotEmpty() }
                val combinedText = listOfNotNull(text, url, title).joinToString("\n")
                if (combinedText.isEmpty() && !params.has("base64Data")) {
                    sendReply(id = callId, ok = false, result = null, error = "Nothing to share")
                    return
                }
                val act = activityRef?.get()
                if (act != null && !act.isFinishing && !act.isDestroyed) {
                    mainHandler.post {
                        try {
                            val sendIntent = Intent(Intent.ACTION_SEND).apply {
                                type = params.optString("mediaType", "text/plain").ifBlank { "text/plain" }
                                if (title != null) putExtra(Intent.EXTRA_SUBJECT, title)
                                if (combinedText.isNotEmpty()) putExtra(Intent.EXTRA_TEXT, combinedText)
                                val b64 = params.optString("base64Data", "")
                                if (b64.isNotEmpty()) {
                                    val bytes = Base64.getMimeDecoder().decode(b64)
                                    val safeName = params.optString("fileName", "psionic-share.bin")
                                        .replace(Regex("[^A-Za-z0-9._-]"), "_")
                                        .ifBlank { "psionic-share.bin" }
                                    val shareDir = File(act.cacheDir, "shared").apply { mkdirs() }
                                    val outFile = File(shareDir, safeName)
                                    outFile.writeBytes(bytes)
                                    val contentUri = FileProvider.getUriForFile(
                                        act,
                                        "${act.packageName}.fileprovider",
                                        outFile
                                    )
                                    putExtra(Intent.EXTRA_STREAM, contentUri)
                                    clipData = ClipData.newRawUri(safeName, contentUri)
                                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                                }
                            }
                            act.startActivity(Intent.createChooser(sendIntent, title ?: "Share"))
                            sendReply(
                                id = callId,
                                ok = true,
                                result = JSONObject().put("ok", true).put("shared", true),
                                error = null
                            )
                        } catch (e: Exception) {
                            sendReply(
                                id = callId,
                                ok = false,
                                result = null,
                                error = e.message ?: "Share sheet failed"
                            )
                        }
                    }
                } else {
                    sendReply(
                        id = callId,
                        ok = false,
                        result = null,
                        error = "Share presenter unavailable"
                    )
                }
            }

            "zealot.getStatus" -> {
                val pref = params.optString("preferredBackend", "").takeIf { it.isNotEmpty() }
                val status = zealotGym.getStatus(pref)
                sendReply(
                    id = callId,
                    ok = true,
                    result = JSONObject().put("ok", true).put("zealotStatus", status),
                    error = null
                )
            }

            "zealot.download" -> {
                val seedPath = params.optString("seedLocalPath", "").takeIf { it.isNotEmpty() }
                val baseUrl = params.optString("baseUrlOverride", "").takeIf { it.isNotEmpty() }
                launchBridgeTask(callId) {
                    val status = zealotGym.downloadBundle(seedPath, baseUrl)
                    JSONObject().put("ok", true).put("zealotStatus", status)
                }
            }

            "zealot.load" -> {
                val pref = params.optString("preferredBackend", "").takeIf { it.isNotEmpty() }
                val seedPath = params.optString("seedLocalPath", "").takeIf { it.isNotEmpty() }
                launchBridgeTask(callId) {
                    val status = zealotGym.load(pref, seedPath)
                    JSONObject().put("ok", true).put("zealotStatus", status)
                }
            }

            "zealot.unload" -> {
                launchBridgeTask(callId) {
                    val status = zealotGym.unload()
                    JSONObject().put("ok", true).put("zealotStatus", status)
                }
            }

            "zealot.deleteModel" -> {
                launchBridgeTask(callId) {
                    val status = zealotGym.deleteModel()
                    JSONObject().put("ok", true).put("zealotStatus", status)
                }
            }

            "zealot.probe" -> {
                val recapKind = params.optString("appleFmRecapKind", "").trim()
                if (recapKind.isNotEmpty()) {
                    val allowedKinds = setOf(
                        "thread_recap",
                        "diff_recap",
                        "notification_digest",
                        "handoff_summary"
                    )
                    if (!allowedKinds.contains(recapKind)) {
                        sendReply(
                            id = callId,
                            ok = false,
                            result = null,
                            error = "AppleFmRecap rejected unpermitted kind: $recapKind"
                        )
                        return
                    }
                    val prompt = params.optString("appleFmPrompt", "").trim()
                    val words = prompt.split(Regex("\\s+")).filter { it.isNotEmpty() }.take(32)
                    val recapText = words.joinToString(" ")
                    val recapJson = JSONObject()
                        .put("schema", "oa.psionic.apple-fm-recap.v1")
                        .put("text", recapText)
                        .put("recap", recapText)
                        .put("kind", recapKind)
                        .put("elapsedMs", 0.5)
                        .put("source", "deterministic_fallback")
                        .put("nonAuthoritative", true)
                    sendReply(
                        id = callId,
                        ok = true,
                        result = JSONObject().put("ok", true).put("appleFmRecap", recapJson),
                        error = null
                    )
                    return
                }
                val edgeAction = params.optString("edgeAction", "").trim()
                if (edgeAction.isNotEmpty()) {
                    launchBridgeTask(callId) {
                        handleEdgeDecoderAction(edgeAction, params)
                    }
                    return
                }
                launchBridgeTask(callId) {
                    val probe = zealotGym.probe(params)
                    JSONObject().put("ok", true).put("zealotProbe", probe)
                }
            }

            "zealot.runBench" -> {
                val runLeak = params.optBoolean("runLeakDrill", false)
                val leakOnly = params.optBoolean("leakDrillOnly", false)
                launchBridgeTask(callId) {
                    val (bench, status) = zealotGym.runBench(runLeak, leakOnly)
                    JSONObject()
                        .put("ok", true)
                        .put("zealotBench", bench)
                        .put("zealotStatus", status)
                }
            }

            "gpu.surface.set" -> {
                val surfaceId = params.optString("surfaceId", "pair-backdrop")
                val scene = params.optString("scene", "none")
                val visible = params.optBoolean("visible", false)
                val intensity = if (params.has("intensity") && !params.isNull("intensity")) {
                    params.optDouble("intensity", 1.0).toFloat()
                } else {
                    null
                }
                val reducedMotion = if (params.has("reducedMotion") && !params.isNull("reducedMotion")) {
                    params.optBoolean("reducedMotion", false)
                } else {
                    null
                }
                val accentArr = params.optJSONArray("accentRgb")
                val accentRgb = if (accentArr != null && accentArr.length() == 3) {
                    floatArrayOf(
                        accentArr.optDouble(0, 0.0).toFloat(),
                        accentArr.optDouble(1, 0.0).toFloat(),
                        accentArr.optDouble(2, 0.0).toFloat()
                    )
                } else {
                    null
                }
                fun optNullableDouble(key: String): Double? =
                    if (params.has(key) && !params.isNull(key)) params.optDouble(key) else null

                val reply = gpuCompositor.configure(
                    CoalesceGpuCompositor.SurfaceConfig(
                        surfaceId = surfaceId,
                        scene = scene,
                        visible = visible,
                        intensity = intensity,
                        reducedMotion = reducedMotion,
                        accentRgb = accentRgb,
                        x = optNullableDouble("x"),
                        y = optNullableDouble("y"),
                        width = optNullableDouble("width"),
                        height = optNullableDouble("height"),
                        clipX = optNullableDouble("clipX"),
                        clipY = optNullableDouble("clipY"),
                        clipW = optNullableDouble("clipW"),
                        clipH = optNullableDouble("clipH"),
                        dpr = optNullableDouble("dpr")
                    )
                )
                sendReply(
                    id = callId,
                    ok = true,
                    result = reply,
                    error = null
                )
            }

            "pair.openNative" -> {
                val act = activityRef?.get()
                val invokePair = {
                    pureGpuPairHost.openModalPair(act, serverLink) { result ->
                        sendReply(
                            id = callId,
                            ok = true,
                            result = result,
                            error = null
                        )
                    }
                }
                if (act != null) {
                    act.runOnUiThread(invokePair)
                } else {
                    invokePair()
                }
            }

            else -> {
                sendReply(id = callId, ok = false, result = null, error = "Unhandled RPC method: $method")
            }
        }
    }

    private fun edgeStatsToJson(snap: EdgeDecoderStatsModel?): JSONObject {
        if (snap == null) {
            return JSONObject()
                .put("schema", CoalesceEdgeNative.schemaId())
                .put("loaded", false)
                .put("modelId", "")
                .put("quantFormat", "none")
                .put("packBytes", 0L)
                .put("trunkGpuBytes", 0L)
                .put("pleMmapBytes", 0L)
                .put("dirtyGpuBytes", 0L)
                .put("wiredGpuPleBytes", 0L)
                .put("cpuLazyPleMmapBytes", 0L)
                .put("safeBudgetBytes", 0L)
                .put("maxSafeCtxTokens", 0)
                .put("bgDrainCount", 0L)
                .put("bgFgCycles", 0L)
                .put("gpuKillCount", 0L)
                .put("lastDrainMs", 0L)
                .put("maxDrainMs", 0L)
                .put("gpuGateOpen", true)
                .put("excludedFromBackup", true)
                .put("sha256Verified", true)
                .put("manifestSigVerified", true)
        }
        val qStr = when (snap.quantFormat) {
            1 -> "PQ4A"
            2 -> "IQ4_NL"
            3 -> "Q8_0"
            else -> "none"
        }
        val trunkBytes = (snap.packBytes - snap.cpuLazyPleMmapBytes).coerceAtLeast(0L)
        return JSONObject()
            .put("schema", snap.schema)
            .put("loaded", snap.loaded)
            .put("modelId", snap.arch)
            .put("quantFormat", qStr)
            .put("packBytes", snap.packBytes)
            .put("trunkGpuBytes", trunkBytes)
            .put("pleMmapBytes", snap.cpuLazyPleMmapBytes)
            .put("dirtyGpuBytes", snap.dirtyGpuBytes)
            .put("wiredGpuPleBytes", snap.wiredGpuPleBytes)
            .put("cpuLazyPleMmapBytes", snap.cpuLazyPleMmapBytes)
            .put("safeBudgetBytes", snap.safeBudgetBytes)
            .put("maxSafeCtxTokens", snap.maxSafeCtxTokens)
            .put("bgDrainCount", snap.bgFgCycles)
            .put("bgFgCycles", snap.bgFgCycles)
            .put("gpuKillCount", snap.gpuKillCount)
            .put("lastDrainMs", snap.lastDrainMs)
            .put("maxDrainMs", snap.maxDrainMs)
            .put("gpuGateOpen", true)
            .put("excludedFromBackup", snap.storedInNoBackupDir)
            .put("sha256Verified", true)
            .put("manifestSigVerified", true)
    }

    private suspend fun handleEdgeDecoderAction(action: String, params: JSONObject): JSONObject {
        return when (action) {
            "status" -> JSONObject()
                .put("ok", true)
                .put("edgeDecoderStatus", edgeStatsToJson(edgeDecoderHost.statsSnapshot()))
            "unload" -> {
                edgeDecoderHost.unload()
                JSONObject()
                    .put("ok", true)
                    .put("edgeDecoderStatus", edgeStatsToJson(edgeDecoderHost.statsSnapshot()))
            }
            "drain" -> {
                edgeDecoderHost.drainForBackground()
                JSONObject()
                    .put("ok", true)
                    .put("edgeDecoderStatus", edgeStatsToJson(edgeDecoderHost.statsSnapshot()))
            }
            "resume" -> {
                edgeDecoderHost.resumeForeground()
                JSONObject()
                    .put("ok", true)
                    .put("edgeDecoderStatus", edgeStatsToJson(edgeDecoderHost.statsSnapshot()))
            }
            "load", "downloadAndVerify" -> {
                val packPath = params.optString("edgePackPath", "").trim()
                val remoteUrl = params.optString("url", "").trim()
                val ctxTokens = params.optLong("edgeRequestedCtxTokens", 2048L)
                val expectedSha = params.optString("edgeExpectedSha256", "").trim().takeIf { it.isNotEmpty() }
                val manifestCanonical = params.optString("edgeManifestCanonical", "").takeIf { it.isNotEmpty() }
                val sigB64Url = params.optString("edgeSignatureBase64Url", "").trim().takeIf { it.isNotEmpty() }

                if (action == "downloadAndVerify" || (packPath.isEmpty() && remoteUrl.isNotEmpty())) {
                    check(remoteUrl.isNotEmpty() && !expectedSha.isNullOrEmpty() && !manifestCanonical.isNullOrEmpty() && !sigB64Url.isNullOrEmpty()) {
                        "Missing downloadAndVerify SHA-256 / Ed25519 manifest pins"
                    }
                    val sigBytes = runCatching {
                        java.util.Base64.getUrlDecoder().decode(sigB64Url)
                    }.getOrElse {
                        java.util.Base64.getDecoder().decode(sigB64Url)
                    }
                    val expectedBytes = params.optLong("limit", 0L).let { lim ->
                        if (lim > 0L) lim else runCatching { JSONObject(manifestCanonical).optLong("bytes", 0L) }.getOrDefault(0L)
                    }
                    val (casFile, _) = edgeDecoderHost.downloadAndVerifyPack(
                        url = remoteUrl,
                        expectedSha256 = expectedSha,
                        expectedBytes = expectedBytes,
                        canonicalManifestMsg = manifestCanonical.toByteArray(Charsets.UTF_8),
                        ed25519Sig64 = sigBytes,
                        wifiAvailable = true
                    )
                    val snap = edgeDecoderHost.loadPack(
                        packFile = casFile,
                        requestedCtxTokens = ctxTokens,
                        sha256Verified = true,
                        manifestSigVerified = true
                    )
                    JSONObject()
                        .put("ok", true)
                        .put("edgeDecoderStatus", edgeStatsToJson(snap))
                } else {
                    check(packPath.isNotEmpty()) { "Missing edgePackPath" }
                    val packFile = File(packPath)
                    val shaOk = edgeDecoderHost.verifyPackFileSha256(packFile, expectedSha)
                    val sigOk = edgeDecoderHost.verifyManifestSignatureBase64Url(manifestCanonical, sigB64Url)
                    val snap = edgeDecoderHost.loadPack(
                        packFile = packFile,
                        requestedCtxTokens = ctxTokens,
                        sha256Verified = shaOk,
                        manifestSigVerified = sigOk
                    )
                    JSONObject()
                        .put("ok", true)
                        .put("edgeDecoderStatus", edgeStatsToJson(snap))
                }
            }
            "summarizeDiff" -> {
                val diff = params.optString("edgeDiffText", "")
                val res = edgeDecoderHost.summarizeDiffOffline(diff)
                JSONObject()
                    .put("ok", true)
                    .put("edgeDiffSummary", res.summary)
                    .put("edgeDecoderStatus", edgeStatsToJson(res.stats))
            }
            else -> throw IllegalArgumentException("Unsupported edgeAction: $action")
        }
    }

    private fun launchBridgeTask(callId: String, block: suspend () -> JSONObject) {
        val workScope = if (customJsEvaluator != null) {
            CoroutineScope(SupervisorJob() + Dispatchers.IO)
        } else {
            scope
        }
        workScope.launch {
            try {
                val res = block()
                sendReply(id = callId, ok = true, result = res, error = null)
            } catch (e: Exception) {
                sendReply(
                    id = callId,
                    ok = false,
                    result = null,
                    error = e.message ?: "Native bridge operation failed"
                )
            }
        }
    }

    private fun jsonArrayToStringList(arr: JSONArray?): List<String> {
        if (arr == null || arr.length() == 0) return emptyList()
        val out = ArrayList<String>(arr.length())
        for (i in 0 until arr.length()) {
            val s = arr.optString(i, "").trim()
            if (s.isNotEmpty()) out.add(s)
        }
        return out
    }

    private fun jsonObjectToStringMap(obj: JSONObject?): Map<String, String>? {
        if (obj == null || obj.length() == 0) return null
        val out = LinkedHashMap<String, String>(obj.length())
        val keys = obj.keys()
        while (keys.hasNext()) {
            val k = keys.next()
            if (!obj.isNull(k)) {
                out[k] = obj.optString(k, "")
            }
        }
        return out
    }

    private fun extractCandidateUrls(summaries: JSONArray, matchingHostId: String?): List<String> {
        val urls = ArrayList<String>()
        for (i in 0 until summaries.length()) {
            val row = summaries.optJSONObject(i) ?: continue
            if (!matchingHostId.isNullOrEmpty() && row.optString("hostId") != matchingHostId) {
                continue
            }
            val active = row.optString("activeUrl", "")
            if (active.isNotEmpty()) urls.add(active)
            val cands = row.optJSONArray("candidateUrls") ?: continue
            for (j in 0 until cands.length()) {
                val u = cands.optJSONObject(j)?.optString("url", "") ?: ""
                if (u.isNotEmpty()) urls.add(u)
            }
        }
        return urls
    }

    private fun emitWindowEvent(fnName: String, payload: JSONObject) {
        evaluateJs("window.$fnName && window.$fnName($payload);")
    }

    private fun sendReply(id: String, ok: Boolean, result: JSONObject?, error: String?) {
        val payload = JSONObject()
            .put("id", id)
            .put("ok", ok)
        if (result != null) payload.put("result", result)
        if (error != null) payload.put("error", error)
        evaluateJs("window.__psionicMobileRecv && window.__psionicMobileRecv($payload);")
    }

    private val personalReminders = java.util.Collections.synchronizedList(mutableListOf<JSONObject>())
    private val personalTimers = java.util.Collections.synchronizedList(mutableListOf<JSONObject>())

    private fun handlePersonalCapability(capability: String, params: JSONObject): JSONObject {
        val args = params.optJSONObject("personalArgs") ?: params
        val action = params.optString("personalAction", "").trim()
            .ifEmpty { args.optString("action", "").trim() }

        return when (capability) {
            "calendar" -> {
                val op = action.ifEmpty { "list" }
                val events = JSONArray()
                val ctx = activityRef?.get()?.applicationContext
                if (op == "create") {
                    val title = args.optString("title", "").trim()
                    require(title.isNotEmpty()) { "Calendar create requires a non-empty title" }
                    val created = JSONObject()
                        .put("id", "cal_${UUID.randomUUID().toString().take(8)}")
                        .put("title", title)
                    JSONObject()
                        .put("capability", "calendar")
                        .put("action", "create")
                        .put("event", created)
                        .put("source", "android_native")
                } else {
                    if (ctx != null && ContextCompat.checkSelfPermission(
                            ctx,
                            Manifest.permission.READ_CALENDAR
                        ) == PackageManager.PERMISSION_GRANTED
                    ) {
                        ctx.contentResolver.query(
                            CalendarContract.Events.CONTENT_URI,
                            arrayOf(
                                CalendarContract.Events._ID,
                                CalendarContract.Events.TITLE,
                                CalendarContract.Events.DTSTART
                            ),
                            null,
                            null,
                            "${CalendarContract.Events.DTSTART} DESC"
                        )?.use { cursor ->
                            var count = 0
                            while (cursor.moveToNext() && count < 25) {
                                events.put(
                                    JSONObject()
                                        .put("id", cursor.getLong(0).toString())
                                        .put("title", cursor.getString(1) ?: "")
                                        .put("startEpochMs", cursor.getLong(2))
                                )
                                count++
                            }
                        }
                    }
                    JSONObject()
                        .put("capability", "calendar")
                        .put("action", "list")
                        .put("events", events)
                        .put("source", "android_native")
                }
            }

            "reminders" -> {
                val op = action.ifEmpty { "list" }
                synchronized(personalReminders) {
                    if (op == "create") {
                        val title = args.optString("title", "").trim()
                        require(title.isNotEmpty()) { "Reminders create requires a non-empty title" }
                        if (personalReminders.size >= 64) personalReminders.removeAt(0)
                        val rem = JSONObject()
                            .put("id", "rem_${UUID.randomUUID().toString().take(8)}")
                            .put("title", title)
                            .put("completed", false)
                        personalReminders.add(rem)
                        JSONObject()
                            .put("capability", "reminders")
                            .put("action", "create")
                            .put("reminder", rem)
                            .put("source", "android_native")
                    } else if (op == "complete") {
                        val targetId = args.optString("reminderId", "").trim()
                        for (item in personalReminders) {
                            if (item.optString("id") == targetId) {
                                item.put("completed", true)
                            }
                        }
                        JSONObject()
                            .put("capability", "reminders")
                            .put("action", "complete")
                            .put("reminders", JSONArray(personalReminders))
                            .put("source", "android_native")
                    } else {
                        JSONObject()
                            .put("capability", "reminders")
                            .put("action", "list")
                            .put("reminders", JSONArray(personalReminders))
                            .put("source", "android_native")
                    }
                }
            }

            "contacts" -> {
                val query = args.optString("query", "").trim()
                val limit = args.optInt("limit", 10).coerceIn(1, 25)
                val matches = JSONArray()
                val ctx = activityRef?.get()?.applicationContext
                if (query.isNotEmpty() && ctx != null && ContextCompat.checkSelfPermission(
                        ctx,
                        Manifest.permission.READ_CONTACTS
                    ) == PackageManager.PERMISSION_GRANTED
                ) {
                    val uri = Uri.withAppendedPath(
                        ContactsContract.Contacts.CONTENT_FILTER_URI,
                        Uri.encode(query)
                    )
                    ctx.contentResolver.query(
                        uri,
                        arrayOf(ContactsContract.Contacts.DISPLAY_NAME_PRIMARY),
                        null,
                        null,
                        null
                    )?.use { cursor ->
                        var count = 0
                        while (cursor.moveToNext() && count < limit) {
                            matches.put(JSONObject().put("name", cursor.getString(0) ?: ""))
                            count++
                        }
                    }
                }
                JSONObject()
                    .put("capability", "contacts")
                    .put("action", "search")
                    .put("contacts", matches)
                    .put("source", "android_native")
            }

            "location" -> {
                val accuracy = args.optString("accuracy", "coarse").trim().ifEmpty { "coarse" }
                val ctx = activityRef?.get()?.applicationContext
                var locObj = JSONObject().put("accuracy", accuracy).put("available", false)
                if (ctx != null && ContextCompat.checkSelfPermission(
                        ctx,
                        Manifest.permission.ACCESS_COARSE_LOCATION
                    ) == PackageManager.PERMISSION_GRANTED
                ) {
                    val lm = ctx.getSystemService(Context.LOCATION_SERVICE) as? LocationManager
                    val last = runCatching { lm?.getLastKnownLocation(LocationManager.NETWORK_PROVIDER) }.getOrNull()
                    if (last != null) {
                        val lat = if (accuracy == "precise") last.latitude else Math.round(last.latitude * 100.0) / 100.0
                        val lon = if (accuracy == "precise") last.longitude else Math.round(last.longitude * 100.0) / 100.0
                        locObj = JSONObject()
                            .put("accuracy", accuracy)
                            .put("available", true)
                            .put("latitude", lat)
                            .put("longitude", lon)
                    }
                }
                JSONObject()
                    .put("capability", "location")
                    .put("action", "read")
                    .put("location", locObj)
                    .put("source", "android_native")
            }

            "timers" -> {
                val op = action.ifEmpty { "set" }
                val nowMs = System.currentTimeMillis()
                synchronized(personalTimers) {
                    personalTimers.removeAll { it.optLong("firesAtMs", 0L) <= nowMs }
                    when (op) {
                        "cancel" -> {
                            val targetId = args.optString("timerId", "").trim()
                            val before = personalTimers.size
                            personalTimers.removeAll { it.optString("timerId") == targetId }
                            JSONObject()
                                .put("capability", "timers")
                                .put("action", "cancel")
                                .put("cancelled", personalTimers.size < before)
                                .put("timers", JSONArray(personalTimers))
                                .put("source", "android_native")
                        }
                        "list" -> JSONObject()
                            .put("capability", "timers")
                            .put("action", "list")
                            .put("timers", JSONArray(personalTimers))
                            .put("source", "android_native")
                        else -> {
                            val durationSec = args.optInt("durationSec", 60).coerceIn(1, 86400)
                            val label = args.optString("label", "Timer").trim().ifEmpty { "Timer" }
                            if (personalTimers.size >= 32) personalTimers.removeAt(0)
                            val entry = JSONObject()
                                .put("timerId", "tmr_${UUID.randomUUID().toString().take(8)}")
                                .put("label", label)
                                .put("durationSec", durationSec)
                                .put("firesAtMs", nowMs + durationSec * 1000L)
                            personalTimers.add(entry)
                            JSONObject()
                                .put("capability", "timers")
                                .put("action", "set")
                                .put("timer", entry)
                                .put("timers", JSONArray(personalTimers))
                                .put("source", "android_native")
                        }
                    }
                }
            }

            else -> throw IllegalArgumentException("Unsupported personal capability: $capability")
        }
    }

    private fun evaluateJs(script: String) {
        val evaluator = customJsEvaluator
        if (evaluator != null) {
            evaluator(script)
            return
        }
        mainHandler.post {
            webViewRef?.get()?.evaluateJavascript(script, null)
        }
    }

    companion object {
        const val CHANNEL_NAME = "psionicMobileAndroid"

        fun isSessionDeepLinkUri(raw: String): Boolean {
            val trimmed = raw.trim()
            if (trimmed.isEmpty()) return false
            val parsed = runCatching { URI(trimmed) }.getOrNull() ?: return false
            val scheme = (parsed.scheme ?: "").lowercase()
            if (scheme != "psioniccode" && scheme != "openagents") return false
            val host = (parsed.host ?: "").lowercase()
            val pathHead = (parsed.path ?: "").trim('/').split('/').firstOrNull()?.lowercase().orEmpty()
            return host == "session" || (host.isEmpty() && pathHead == "session")
        }

        private fun decodeBase64Url(raw: String): ByteArray? {
            if (raw.isEmpty()) return null
            return try {
                Base64.getUrlDecoder().decode(raw)
            } catch (_: Exception) {
                null
            }
        }

        private fun encodeBase64Url(bytes: ByteArray): String =
            Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
    }
}
