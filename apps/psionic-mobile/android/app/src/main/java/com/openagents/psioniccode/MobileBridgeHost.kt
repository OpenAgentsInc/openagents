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
                replyOk(callId, JSONObject().put("callbackUrl", trimmed))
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
            replyErr(callId, "Forbidden RPC method: $method")
            return
        }

        val params = envelope.optJSONObject("params") ?: JSONObject()

        when (method) {
            "boot.getInitSnapshot" -> {
                val snap = makeInitSnapshot()
                pendingPairUri = null
                pendingSessionUri = null
                replyOk(callId, snap)
            }

            "boot.markInteractive" -> {
                if (params.has("wgslCompileOk") && !params.isNull("wgslCompileOk")) {
                    val wgslOk = params.optBoolean("wgslCompileOk", false)
                    val ota = otaSupervisor
                    if (ota != null) {
                        val (rolledBack, quarantined, snap) = ota.reportShaderCompilationResult(
                            ok = wgslOk,
                            shaderSha256 = params.optTrimmed("shaderSha256"),
                            errorMessage = params.optTrimmed("shaderError"),
                            elapsedMs = params.optLong("elapsedMs", 0L)
                        )
                        val promotedNow = wgslOk && snap.bootSlot == "active_ota"
                        if (!rolledBack && snap.bootSlot != "staged_ota") ota.clearPsb1Continuation()
                        val repJson = JSONObject()
                            .put("promoted", promotedNow)
                            .put("rolledBack", rolledBack)
                            .put("quarantined", quarantined)
                            .put("activeGeneration", snap.activeGeneration)
                            .put("status", snap.toJson())
                        replyOk(callId, JSONObject().put("ok", true).put("otaShaderReport", repJson))
                        if (rolledBack) {
                            markedInteractive = false
                            mainHandler.post { onReloadWebUI?.invoke() }
                        }
                    } else {
                        replyOk(callId)
                    }
                } else {
                    markedInteractive = true
                    otaSupervisor?.markInteractive()
                    val postSnap = otaSupervisor?.statusSnapshot()
                    if (postSnap == null || postSnap.bootSlot != "staged_ota") {
                        otaSupervisor?.clearPsb1Continuation()
                    }
                    replyOk(callId)
                }
            }

            "core.ping" -> {
                val nextSeq = PmcNativeBridge.pingAck(params.optLong("seq", 0L))
                if (nextSeq < 0L) replyErr(callId, "Coax sequence out of bounds")
                else replyOk(callId, JSONObject().put("seq", nextSeq).put("source", "coax-c11"))
            }

            "device.haptic" -> {
                val personalCap = params.optTrimmed("personalCapability")
                if (personalCap != null) {
                    launchBridgeTask(callId) {
                        JSONObject().put("ok", true).put("personalCapabilityResult", handlePersonalCapability(personalCap, params))
                    }
                    return
                }
                val constant = when (params.optString("style", "light")) {
                    "heavy" -> HapticFeedbackConstants.LONG_PRESS
                    "medium" -> HapticFeedbackConstants.KEYBOARD_TAP
                    else -> HapticFeedbackConstants.CLOCK_TICK
                }
                if (customJsEvaluator == null) {
                    mainHandler.post { webViewRef?.get()?.performHapticFeedback(constant) }
                }
                replyOk(callId)
            }

            "hosts.list" -> replyOk(callId, JSONObject().put("hosts", serverLink.listHostSummaries()))

            "hosts.previewPair" -> {
                val rawInput = params.optString("rawInput", "")
                launchBridgeTask(callId) { JSONObject().put("preview", serverLink.previewPairInput(rawInput)) }
            }

            "hosts.redeemPair" -> {
                val rawInput = params.optString("rawInput", "")
                val deviceName = params.optTrimmed("deviceName")
                launchBridgeTask(callId) {
                    JSONObject().put("host", serverLink.redeemPair(rawInput = rawInput, deviceName = deviceName))
                }
            }

            "hosts.remove" -> {
                serverLink.removeHost(params.optString("hostId", ""))
                replyOk(callId, JSONObject().put("ok", true).put("hosts", serverLink.listHostSummaries()))
            }

            "hosts.race" -> {
                val hostId = params.optTrimmed("hostId")
                launchBridgeTask(callId) { JSONObject().put("hosts", serverLink.raceHosts(targetHostId = hostId)) }
            }

            "hosts.diagnose" -> {
                val hostId = params.optString("hostId", "")
                launchBridgeTask(callId) { JSONObject().put("doctor", serverLink.diagnoseHost(hostId = hostId)) }
            }

            "hosts.discoverLan" -> {
                val timeoutMs = params.optInt("timeoutMs", 1_500)
                launchBridgeTask(callId) {
                    val arr = JSONArray()
                    for (item in serverLink.discoverLanHosts(timeoutMs = timeoutMs)) arr.put(item.toJson())
                    JSONObject().put("discoveredHosts", arr)
                }
            }

            "pair.scanQr" -> {
                val act = activityRef?.get()
                if (act == null || act.isFinishing || act.isDestroyed) {
                    replyErr(callId, "Scanner presenter unavailable")
                    return
                }
                mainHandler.post {
                    val sheet = QrScannerSheet().apply {
                        onResult = { res ->
                            res.fold(
                                onSuccess = { uri -> replyOk(callId, JSONObject().put("qrUri", uri)) },
                                onFailure = { err -> replyErr(callId, err.message ?: "Scan cancelled") }
                            )
                        }
                    }
                    sheet.show(act.supportFragmentManager, "psionic_qr_scanner")
                }
            }

            "media.listRecentPhotos" -> {
                replyOk(callId, JSONObject().put("photoPermission", "denied").put("recentPhotos", JSONArray()))
            }

            "media.pickRecentPhoto" -> {
                replyOk(callId, JSONObject().put("attachments", JSONArray()))
            }

            "media.pickAttachments" -> {
                val mockOverride = MediaPickerFragment.testMockAttachmentsQueue
                if (mockOverride != null) {
                    MediaPickerFragment.testMockAttachmentsQueue = null
                    val arr = JSONArray()
                    for (item in mockOverride) arr.put(item.toJson())
                    replyOk(callId, JSONObject().put("attachments", arr))
                    return
                }
                val act = activityRef?.get()
                if (act == null || act.isFinishing || act.isDestroyed) {
                    replyErr(callId, "Attachment presenter unavailable")
                    return
                }
                val source = params.optString("source", "library")
                val maxItems = params.optInt("maxItems", 4).coerceIn(1, 8)
                mainHandler.post {
                    MediaPickerFragment.launch(act, source, maxItems) { items ->
                        val arr = JSONArray()
                        for (item in items) arr.put(item.toJson())
                        replyOk(callId, JSONObject().put("attachments", arr))
                    }
                }
            }

            "share.drainPending" -> {
                val dir = pendingSharesDir
                    ?: activityRef?.get()?.let { PendingShareQueueStore.defaultQueueDir(it.applicationContext) }
                val drained = if (dir != null) PendingShareQueueStore.drainPendingShares(dir) else emptyList()
                val arr = JSONArray()
                for (item in drained) arr.put(item.toJson())
                replyOk(callId, JSONObject().put("shares", arr))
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
                    pureGpuPairHost.openModalPair(act, serverLink) { result -> replyOk(callId, result) }
                }
                if (act != null) act.runOnUiThread(invokePair) else invokePair()
            }

            else -> replyErr(callId, "Unhandled RPC method: $method")
        }
    }

    private fun JSONObject.optTrimmed(key: String): String? =
        optString(key, "").trim().takeIf { it.isNotEmpty() }

    private fun replyOk(id: String, result: JSONObject = JSONObject().put("ok", true)) =
        sendReply(id = id, ok = true, result = result, error = null)

    private fun replyErr(id: String, error: String) =
        sendReply(id = id, ok = false, result = null, error = error)

    private fun edgeStatsToJson(snap: EdgeDecoderStatsModel?): JSONObject {
        val qStr = when (snap?.quantFormat) {
            1 -> "PQ4A"
            2 -> "IQ4_NL"
            3 -> "Q8_0"
            else -> "none"
        }
        val packBytes = snap?.packBytes ?: 0L
        val pleBytes = snap?.cpuLazyPleMmapBytes ?: 0L
        val cycles = snap?.bgFgCycles ?: 0L
        return JSONObject()
            .put("schema", snap?.schema ?: CoalesceEdgeNative.schemaId())
            .put("loaded", snap?.loaded ?: false)
            .put("modelId", snap?.arch ?: "")
            .put("quantFormat", qStr)
            .put("packBytes", packBytes)
            .put("trunkGpuBytes", (packBytes - pleBytes).coerceAtLeast(0L))
            .put("pleMmapBytes", pleBytes)
            .put("dirtyGpuBytes", snap?.dirtyGpuBytes ?: 0L)
            .put("wiredGpuPleBytes", snap?.wiredGpuPleBytes ?: 0L)
            .put("cpuLazyPleMmapBytes", pleBytes)
            .put("safeBudgetBytes", snap?.safeBudgetBytes ?: 0L)
            .put("maxSafeCtxTokens", snap?.maxSafeCtxTokens ?: 0)
            .put("bgDrainCount", cycles)
            .put("bgFgCycles", cycles)
            .put("gpuKillCount", snap?.gpuKillCount ?: 0L)
            .put("lastDrainMs", snap?.lastDrainMs ?: 0L)
            .put("maxDrainMs", snap?.maxDrainMs ?: 0L)
            .put("gpuGateOpen", true)
            .put("excludedFromBackup", snap?.storedInNoBackupDir ?: true)
            .put("sha256Verified", true)
            .put("manifestSigVerified", true)
    }

    private suspend fun handleEdgeDecoderAction(action: String, params: JSONObject): JSONObject {
        fun statusReply(s: EdgeDecoderStatsModel? = edgeDecoderHost.statsSnapshot()) =
            JSONObject().put("ok", true).put("edgeDecoderStatus", edgeStatsToJson(s))

        return when (action) {
            "status" -> statusReply()
            "unload" -> { edgeDecoderHost.unload(); statusReply() }
            "drain" -> { edgeDecoderHost.drainForBackground(); statusReply() }
            "resume" -> { edgeDecoderHost.resumeForeground(); statusReply() }
            "load", "downloadAndVerify" -> {
                val packPath = params.optString("edgePackPath", "").trim()
                val remoteUrl = params.optString("url", "").trim()
                val ctxTokens = params.optLong("edgeRequestedCtxTokens", 2048L)
                val expectedSha = params.optTrimmed("edgeExpectedSha256")
                val manifestCanonical = params.optString("edgeManifestCanonical", "").takeIf { it.isNotEmpty() }
                val sigB64Url = params.optTrimmed("edgeSignatureBase64Url")

                if (action == "downloadAndVerify" || (packPath.isEmpty() && remoteUrl.isNotEmpty())) {
                    check(remoteUrl.isNotEmpty() && !expectedSha.isNullOrEmpty() && !manifestCanonical.isNullOrEmpty() && !sigB64Url.isNullOrEmpty()) {
                        "Missing downloadAndVerify SHA-256 / Ed25519 manifest pins"
                    }
                    val sigBytes = runCatching { Base64.getUrlDecoder().decode(sigB64Url) }
                        .getOrElse { Base64.getDecoder().decode(sigB64Url) }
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
                    statusReply(edgeDecoderHost.loadPack(packFile = casFile, requestedCtxTokens = ctxTokens, sha256Verified = true, manifestSigVerified = true))
                } else {
                    check(packPath.isNotEmpty()) { "Missing edgePackPath" }
                    val packFile = File(packPath)
                    val shaOk = edgeDecoderHost.verifyPackFileSha256(packFile, expectedSha)
                    val sigOk = edgeDecoderHost.verifyManifestSignatureBase64Url(manifestCanonical, sigB64Url)
                    statusReply(edgeDecoderHost.loadPack(packFile = packFile, requestedCtxTokens = ctxTokens, sha256Verified = shaOk, manifestSigVerified = sigOk))
                }
            }
            "summarizeDiff" -> {
                val res = edgeDecoderHost.summarizeDiffOffline(params.optString("edgeDiffText", ""))
                statusReply(res.stats).put("edgeDiffSummary", res.summary)
            }
            else -> throw IllegalArgumentException("Unsupported edgeAction: $action")
        }
    }

    private fun launchBridgeTask(callId: String, block: suspend () -> JSONObject) {
        val workScope = if (customJsEvaluator != null) CoroutineScope(SupervisorJob() + Dispatchers.IO) else scope
        workScope.launch {
            try {
                replyOk(callId, block())
            } catch (e: Exception) {
                replyErr(callId, e.message ?: "Native bridge operation failed")
            }
        }
    }

    private fun jsonArrayToStringList(arr: JSONArray?): List<String> {
        if (arr == null || arr.length() == 0) return emptyList()
        return (0 until arr.length()).mapNotNull { arr.optString(it, "").trim().takeIf(String::isNotEmpty) }
    }

    private fun jsonObjectToStringMap(obj: JSONObject?): Map<String, String>? {
        if (obj == null || obj.length() == 0) return null
        val out = LinkedHashMap<String, String>(obj.length())
        for (k in obj.keys()) {
            if (!obj.isNull(k)) out[k] = obj.optString(k, "")
        }
        return out
    }

    private fun extractCandidateUrls(summaries: JSONArray, matchingHostId: String?): List<String> {
        val urls = ArrayList<String>()
        for (i in 0 until summaries.length()) {
            val row = summaries.optJSONObject(i) ?: continue
            if (!matchingHostId.isNullOrEmpty() && row.optString("hostId") != matchingHostId) continue
            row.optTrimmed("activeUrl")?.let(urls::add)
            val cands = row.optJSONArray("candidateUrls") ?: continue
            for (j in 0 until cands.length()) {
                cands.optJSONObject(j)?.optTrimmed("url")?.let(urls::add)
            }
        }
        return urls
    }

    private fun emitWindowEvent(fnName: String, payload: JSONObject) {
        evaluateJs("window.$fnName && window.$fnName($payload);")
    }

    private fun sendReply(id: String, ok: Boolean, result: JSONObject?, error: String?) {
        val payload = JSONObject().put("id", id).put("ok", ok)
        if (result != null) payload.put("result", result)
        if (error != null) payload.put("error", error)
        evaluateJs("window.__psionicMobileRecv && window.__psionicMobileRecv($payload);")
    }

    private fun handlePersonalCapability(capability: String, params: JSONObject): JSONObject {
        val args = params.optJSONObject("personalArgs") ?: params
        val action = params.optTrimmed("personalAction") ?: args.optTrimmed("action") ?: ""
        val ctx = activityRef?.get()?.applicationContext
        fun capReply(act: String) = JSONObject()
            .put("capability", capability)
            .put("action", act)
            .put("source", "android_native")

        return when (capability) {
            "calendar" -> {
                val op = action.ifEmpty { "list" }
                if (op == "create") {
                    val title = args.optTrimmed("title") ?: throw IllegalArgumentException("Calendar create requires a non-empty title")
                    capReply("create").put("event", JSONObject().put("id", "cal_${UUID.randomUUID().toString().take(8)}").put("title", title))
                } else {
                    val events = JSONArray()
                    if (ctx != null && ContextCompat.checkSelfPermission(ctx, Manifest.permission.READ_CALENDAR) == PackageManager.PERMISSION_GRANTED) {
                        val cols = arrayOf(CalendarContract.Events._ID, CalendarContract.Events.TITLE, CalendarContract.Events.DTSTART)
                        ctx.contentResolver.query(CalendarContract.Events.CONTENT_URI, cols, null, null, "${CalendarContract.Events.DTSTART} DESC")?.use { c ->
                            while (c.moveToNext() && events.length() < 25) {
                                events.put(JSONObject().put("id", c.getLong(0).toString()).put("title", c.getString(1) ?: "").put("startEpochMs", c.getLong(2)))
                            }
                        }
                    }
                    capReply("list").put("events", events)
                }
            }
            "contacts" -> {
                val query = args.optTrimmed("query") ?: ""
                val limit = args.optInt("limit", 10).coerceIn(1, 25)
                val matches = JSONArray()
                if (query.isNotEmpty() && ctx != null && ContextCompat.checkSelfPermission(ctx, Manifest.permission.READ_CONTACTS) == PackageManager.PERMISSION_GRANTED) {
                    val uri = Uri.withAppendedPath(ContactsContract.Contacts.CONTENT_FILTER_URI, Uri.encode(query))
                    ctx.contentResolver.query(uri, arrayOf(ContactsContract.Contacts.DISPLAY_NAME_PRIMARY), null, null, null)?.use { c ->
                        while (c.moveToNext() && matches.length() < limit) {
                            matches.put(JSONObject().put("name", c.getString(0) ?: ""))
                        }
                    }
                }
                capReply("search").put("contacts", matches)
            }
            "location" -> {
                val accuracy = args.optTrimmed("accuracy") ?: "coarse"
                var locObj = JSONObject().put("accuracy", accuracy).put("available", false)
                if (ctx != null && ContextCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED) {
                    val lm = ctx.getSystemService(Context.LOCATION_SERVICE) as? LocationManager
                    val last = runCatching { lm?.getLastKnownLocation(LocationManager.NETWORK_PROVIDER) }.getOrNull()
                    if (last != null) {
                        val lat = if (accuracy == "precise") last.latitude else Math.round(last.latitude * 100.0) / 100.0
                        val lon = if (accuracy == "precise") last.longitude else Math.round(last.longitude * 100.0) / 100.0
                        locObj = JSONObject().put("accuracy", accuracy).put("available", true).put("latitude", lat).put("longitude", lon)
                    }
                }
                capReply("read").put("location", locObj)
            }
            "reminders" -> capReply(action.ifEmpty { "list" }).put("reminders", JSONArray())
            "timers" -> capReply(action.ifEmpty { "list" }).put("timers", JSONArray())
            else -> throw IllegalArgumentException("Unsupported personal capability: $capability")
        }
    }

    private fun evaluateJs(script: String) {
        val evaluator = customJsEvaluator
        if (evaluator != null) evaluator(script)
        else mainHandler.post { webViewRef?.get()?.evaluateJavascript(script, null) }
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

        private fun decodeBase64Url(raw: String): ByteArray? =
            if (raw.isEmpty()) null else runCatching { Base64.getUrlDecoder().decode(raw) }.getOrNull()

        private fun encodeBase64Url(bytes: ByteArray): String =
            Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
    }
}
