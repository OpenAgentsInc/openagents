package com.openagents.app

import android.content.Context
import android.os.Build
import android.provider.Settings
import android.util.Base64
import android.util.Log
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlin.coroutines.resume
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.nio.charset.StandardCharsets
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger

interface AndroidHostActions {
    fun evaluateJavaScript(script: String)
    fun performHaptic(style: String)
    fun openExternalUrl(url: String)
    fun shareText(text: String)
    fun openOAuthUrl(url: String)
    fun ensureMicrophonePermission(onResult: (Boolean) -> Unit)
    fun ensureNotificationPermission(onResult: (Boolean) -> Unit)
    fun notificationPermissionStatus(): String
    fun scanPairQr(onResult: (value: String?, cancelled: Boolean, error: String?) -> Unit)
    fun applyDarklitSystemBars()
}

/**
 * 1:1 Android port of `apps/ios/Sources/MobileBridgeHost.swift`.
 * Implements both the bare chat channel (`window.__oaDesktopPostMessage` / `window.__oaAppEvent`)
 * and the `oa.mobile.bridge.v1` RPC + SSE proxy channel (`window.__oaAndroidBridge` / `window.__oaMobileRecv`).
 */
class MobileBridgeHost(
    private val context: Context,
    val auth: MobileAuthManager,
    val sessionBridge: MobileCloudSessionBridge,
    private val voice: MobileVoiceController,
    private val scope: CoroutineScope,
    private val hostActions: AndroidHostActions,
) {
    private val eventSeq = AtomicInteger(0)
    private val activeSseJobs = ConcurrentHashMap<String, Job>()
    val sparkWallet = SparkBridgeHost(context = context)

    @Volatile private var updateStatePayload: JSONObject? = null
    @Volatile private var updateCheckInFlight: Boolean = false
    @Volatile private var lastUpdateCheckMs: Long = 0L

    init {
        sessionBridge.onAppEvent = { ev -> pushAppEvent(ev) }
        sessionBridge.onIdeEvent = { ev -> pushEvent("ide.event", ev) }
        sessionBridge.onLaunchOAuthUrl = { url -> hostActions.openOAuthUrl(url) }

        voice.onStateChanged = { pushEvent("voice.stateChanged", voice.buildStatePayload()) }
        MobilePushRegistry.onTokenRotated = { token ->
            val androidId = runCatching {
                Settings.Secure.getString(context.contentResolver, Settings.Secure.ANDROID_ID)
            }.getOrNull().orEmpty().ifEmpty { "android-device" }
            pushEvent(
                "mobile.pushTokenRotated",
                JSONObject()
                    .put("deviceId", "android-$androidId")
                    .put("pushToken", token)
                    .put("bundleId", BuildConfig.APPLICATION_ID),
            )
        }
        voice.onAudioLevel = { lvl -> pushEvent("voice.level", JSONObject().put("level", lvl)) }
        voice.onPartialTranscript = { text -> pushEvent("voice.partialTranscript", JSONObject().put("text", text)) }
        voice.onFinalTranscript = { text -> pushEvent("voice.finalTranscript", JSONObject().put("text", text)) }
        voice.onAutoSubmit = { text ->
            pushEvent("voice.autoSubmit", JSONObject().put("text", text))
            pushEvent("voice.stateChanged", voice.buildStatePayload())
        }
    }

    fun scheduleInitialUpdateCheck() {
        scope.launch {
            delay(2000L)
            checkForAndroidUpdate(force = false)
        }
    }

    fun syncAppAuthIfUnverified() {
        if (sessionBridge.authVerified) return
        scope.launch {
            sessionBridge.verifyOrRefreshAuth()
        }
    }

    fun notifyCreditsRefresh() {
        pushAppEvent(JSONObject().put("kind", "creditsRefresh"))
    }

    fun cancelAllStreams() {
        for ((_, job) in activeSseJobs) job.cancel()
        activeSseJobs.clear()
        sessionBridge.cancelOnTeardown()
        voice.stopDuplex()
        voice.stopDictation()
    }

    fun pushAppEvent(event: JSONObject) {
        val json = event.toString()
        hostActions.evaluateJavaScript("window.__oaAppEvent && window.__oaAppEvent($json);")
    }

    private fun sendAppAck(id: String, accepted: Boolean) {
        val idJson = JSONArray().put(id).toString()
        val flag = if (accepted) "true" else "false"
        hostActions.evaluateJavaScript("window.__oaAppAck && window.__oaAppAck($idJson[0], $flag);")
    }

    private fun sendAppRpcReply(id: String, payload: JSONObject) {
        val idJson = JSONArray().put(id).toString()
        val payloadJson = payload.toString()
        hostActions.evaluateJavaScript("window.__oaAppRpc && window.__oaAppRpc($idJson[0], $payloadJson);")
    }

    fun pushEvent(topic: String, payload: JSONObject) {
        val seq = eventSeq.incrementAndGet()
        val ev = JSONObject()
            .put("topic", topic)
            .put("seq", seq)
            .put("payload", payload)
        val envelope = JSONObject()
            .put("v", 1)
            .put("events", JSONArray().put(ev))
        sendToWebView(envelope)
    }

    private fun sendResponse(id: String, ok: Boolean, result: Any?, errorMessage: String?) {
        val envelope = JSONObject()
            .put("v", 1)
            .put("id", id)
            .put("ok", ok)
        if (ok) {
            envelope.put("result", result ?: JSONObject())
        } else {
            envelope.put("error", JSONObject().put("message", errorMessage ?: "Bridge request failed"))
        }
        sendToWebView(envelope)
    }

    private fun sendToWebView(envelope: JSONObject) {
        val json = envelope.toString()
        hostActions.evaluateJavaScript("window.__oaMobileRecv && window.__oaMobileRecv($json);")
    }

    // ---- Incoming Bare (`oaDesktop`) Messages ----

    fun handleIncomingAppJson(rawJson: String) {
        val msg = try {
            JSONObject(rawJson)
        } catch (_: Exception) {
            return
        }
        val method = msg.optString("method", "")
        if (method.isEmpty()) return

        when (method) {
            "getAuth" -> scope.launch { sessionBridge.verifyOrRefreshAuth() }
            "authMagicStart" -> {
                val id = msg.optString("id", "")
                val email = msg.optString("email", "")
                scope.launch {
                    val res = sessionBridge.startMagicAuth(email)
                    sendAppRpcReply(id, res)
                }
            }
            "authMagicVerify" -> {
                val id = msg.optString("id", "")
                val email = msg.optString("email", "")
                val code = msg.optString("code", "")
                scope.launch {
                    val res = sessionBridge.verifyMagicAuth(email, code)
                    sendAppRpcReply(id, res)
                }
            }
            "authOAuth" -> {
                val id = msg.optString("id", "")
                val provider = msg.optString("provider", "GoogleOAuth").ifEmpty { "GoogleOAuth" }
                val emailHint = msg.optString("emailHint", "").ifEmpty { null }
                sessionBridge.startOAuth(provider, emailHint) { res ->
                    sendAppRpcReply(id, res)
                }
            }
            "authSyncToken" -> {
                val id = msg.optString("id", "")
                val forceRefresh = msg.optBoolean("forceRefresh", false)
                scope.launch {
                    val res = sessionBridge.getSyncToken(forceRefresh)
                    sendAppRpcReply(id, res)
                }
            }
            "authLogout" -> {
                val id = msg.optString("id", "")
                scope.launch {
                    val res = sessionBridge.logout()
                    sendAppRpcReply(id, res)
                }
            }
            "creditsStatus" -> {
                val id = msg.optString("id", "")
                scope.launch {
                    val res = sessionBridge.getCreditsStatus()
                    sendAppRpcReply(id, res)
                }
            }
            "connectGitHub" -> {
                val id = msg.optString("id", "")
                scope.launch {
                    val res = sessionBridge.requestGitHubConnectUrl()
                    val url = res.optString("authorizeUrl", "")
                    if (res.optBoolean("ok", false) && url.startsWith("https://")) {
                        hostActions.openExternalUrl(url)
                    }
                    sendAppRpcReply(id, res)
                }
            }
            "cloudApi" -> {
                val id = msg.optString("id", "")
                val httpMethod = msg.optString("httpMethod", "GET")
                val path = msg.optString("path", "")
                val reqBody = if (msg.has("payload") && !msg.isNull("payload")) msg.opt("payload") else null
                scope.launch {
                    val res = sessionBridge.cloudApiRequest(httpMethod, path, reqBody)
                    sendAppRpcReply(id, res)
                }
            }
            "setConversation" -> {
                if (msg.has("conversationId")) {
                    sessionBridge.setConversation(msg.optString("conversationId", ""))
                }
            }
            "setModel" -> {
                if (msg.has("model")) {
                    sessionBridge.setSelectedModel(msg.optString("model", ""))
                }
            }
            "setGated" -> {
                if (msg.has("gated")) {
                    sessionBridge.setInteractiveApprovals(msg.optBoolean("gated", false))
                }
            }
            "setPermissionMode" -> {
                if (msg.has("permissionMode")) {
                    sessionBridge.setPermissionMode(msg.optString("permissionMode", "default"))
                }
                val id = msg.optString("id", "")
                if (id.isNotEmpty()) {
                    sendAppRpcReply(id, JSONObject().put("ok", true).put("permissionMode", sessionBridge.permissionMode))
                }
            }
            "togglePlanMode" -> {
                val nextMode = sessionBridge.togglePlanMode()
                hostActions.performHaptic("selection")
                val id = msg.optString("id", "")
                if (id.isNotEmpty()) {
                    sendAppRpcReply(id, JSONObject().put("ok", true).put("permissionMode", nextMode))
                }
            }
            "replyPermit" -> {
                val id = msg.optString("id", "")
                val ticket = msg.optInt("ticket", 0)
                val approved = msg.optBoolean("approved", true)
                val option = msg.optString("option", "").ifEmpty { null }
                val why = msg.optString("why", "").ifEmpty { null }
                val convId = msg.optString("conversationId", "").ifEmpty { null }
                scope.launch {
                    val ok = sessionBridge.replyPermit(convId, ticket, approved, option, why)
                    if (id.isNotEmpty()) {
                        sendAppRpcReply(id, JSONObject().put("ok", ok))
                    }
                }
            }
            "replyQuestion" -> {
                val id = msg.optString("id", "")
                val ticket = msg.optInt("ticket", 0)
                val selectedOption = msg.optString("selectedOption", "").ifEmpty { null }
                val freeText = msg.optString("freeText", "").ifEmpty { null }
                val convId = msg.optString("conversationId", "").ifEmpty { null }
                scope.launch {
                    val ok = sessionBridge.replyQuestion(convId, ticket, selectedOption, freeText)
                    if (id.isNotEmpty()) {
                        sendAppRpcReply(id, JSONObject().put("ok", ok))
                    }
                }
            }
            "setColorTheme" -> {
                // Old theme names are still accepted. Darklit is the only theme, so every
                // name maps to the same native colours.
                val themeId = msg.optString("colorTheme", "").trim()
                hostActions.applyDarklitSystemBars()
                if (themeId.isNotEmpty()) {
                    hostActions.performHaptic("selection")
                }
                val id = msg.optString("id", "")
                if (id.isNotEmpty()) {
                    sendAppRpcReply(id, JSONObject().put("ok", true).put("colorTheme", themeId))
                }
            }
            "previewColorTheme" -> hostActions.applyDarklitSystemBars()
            "setEnvironment" -> {
                sessionBridge.setEnvironment(
                    rawEnvId = msg.optString("environmentId", ""),
                    rawTarget = msg.optString("executionTarget", "cloud"),
                    rawHostId = msg.optString("desktopHostId", ""),
                    rawCwd = msg.optString("desktopCwd", ""),
                )
                val id = msg.optString("id", "")
                if (id.isNotEmpty()) {
                    sendAppRpcReply(id, JSONObject().put("ok", true))
                }
            }
            "setLocalPairedHost" -> {
                val origin = msg.optString("origin", "")
                val pairingToken = msg.optString("pairingToken", "").ifBlank { null }
                val accepted = sessionBridge.setLocalPairedHost(origin, pairingToken)
                val id = msg.optString("id", "")
                if (id.isNotEmpty()) {
                    val reply = JSONObject()
                        .put("ok", accepted)
                        .put("isLocalDirectPaired", sessionBridge.isLocalDirectPaired)
                        .put("runtimeTrack", sessionBridge.runtimeTrack)
                    val paired = sessionBridge.localPairedOrigin
                    if (paired != null) {
                        reply.put("localPairedOrigin", paired)
                    } else {
                        reply.put("error", "Invalid local paired host origin.")
                    }
                    sendAppRpcReply(id, reply)
                }
            }
            "clearLocalPairedHost" -> {
                sessionBridge.clearLocalPairedHost()
                val id = msg.optString("id", "")
                if (id.isNotEmpty()) {
                    sendAppRpcReply(
                        id,
                        JSONObject()
                            .put("ok", true)
                            .put("isLocalDirectPaired", false)
                            .put("runtimeTrack", sessionBridge.runtimeTrack),
                    )
                }
            }
            "getLocalPairedHost" -> {
                val id = msg.optString("id", "")
                if (id.isNotEmpty()) {
                    val reply = JSONObject()
                        .put("ok", true)
                        .put("isLocalDirectPaired", sessionBridge.isLocalDirectPaired)
                        .put("runtimeTrack", sessionBridge.runtimeTrack)
                    sessionBridge.localPairedOrigin?.let { reply.put("localPairedOrigin", it) }
                    sendAppRpcReply(id, reply)
                }
            }
            "submit" -> {
                val id = msg.optString("id", "")
                val text = msg.optString("text", "")
                val conversationId = msg.optString("conversationId", "").ifEmpty { null }
                val attachments = msg.optJSONArray("attachments")
                val accepted = sessionBridge.submitPrompt(
                    text,
                    attachments = attachments,
                    clientConversationId = conversationId,
                )
                if (accepted) hostActions.performHaptic("light")
                sendAppAck(id, accepted)
            }
            "interrupt" -> {
                if (sessionBridge.authVerified) hostActions.performHaptic("medium")
                val conversationId = msg.optString("conversationId", "").ifEmpty { null }
                sessionBridge.interruptTurn(conversationId = conversationId)
            }
            "getUpdateState" -> {
                val cached = updateStatePayload
                if (cached != null) {
                    pushAppEvent(cached)
                } else {
                    scope.launch { checkForAndroidUpdate(force = false) }
                }
            }
            "checkForUpdate" -> scope.launch { checkForAndroidUpdate(force = true) }
            "applyUpdate" -> hostActions.openExternalUrl("https://openagents.com/download")
            "getCwd", "pickCwd", "setCwd", "drag" -> Unit
        }
    }

    // ---- Incoming Mobile RPC (`oaMobile`) Messages ----

    fun handleIncomingMobileJson(rawJson: String) {
        val msg = try {
            JSONObject(rawJson)
        } catch (_: Exception) {
            return
        }
        val id = msg.optString("id", "")
        val method = msg.optString("method", "")
        if (id.isEmpty() || method.isEmpty()) return
        val params = msg.optJSONObject("params") ?: JSONObject()

        scope.launch {
            try {
                val result = dispatch(method, params)
                sendResponse(id, ok = true, result = result, errorMessage = null)
            } catch (e: Exception) {
                sendResponse(id, ok = false, result = null, errorMessage = e.message ?: "Bridge request failed")
            }
        }
    }

    private suspend fun dispatch(method: String, params: JSONObject): Any {
        if (sparkWallet.canHandle(method)) {
            return sparkWallet.handle(method, params)
        }
        return when (method) {
            "http.request" -> handleHttpRequest(params)
            "http.sseOpen" -> handleSseOpen(params)
            "http.sseClose" -> {
                val streamId = params.optString("streamId", "")
                if (streamId.isNotEmpty()) {
                    activeSseJobs.remove(streamId)?.cancel()
                }
                JSONObject().put("ok", true)
            }
            "account.getStatus" -> JSONObject()
                .put("loggedIn", auth.isLoggedIn || (BuildConfig.DEBUG && sessionBridge.demoPreviewEnabled))
                .put("email", sessionBridge.verifiedEmail.ifEmpty { auth.currentEmail })
                .put("accountId", sessionBridge.verifiedAccountId.ifEmpty { auth.currentAccountId })
                .put("githubConnected", false)
                .put("githubLogin", "")
                .put("apiOrigin", auth.apiOrigin)
            "account.logout" -> {
                cancelAllStreams()
                sessionBridge.logout()
            }
            "account.connectGitHub" -> {
                hostActions.openExternalUrl("${auth.apiOrigin.trimEnd('/')}/settings?tab=github")
                JSONObject().put("ok", true)
            }
            "account.openSheet" -> {
                when (params.optString("sheet", "account")) {
                    "environments" -> pushEvent("mobile.openEnvironments", JSONObject())
                    "usage" -> pushEvent("mobile.openUsage", JSONObject())
                    else -> pushEvent("mobile.openSettings", JSONObject())
                }
                JSONObject().put("ok", true)
            }
            "mobile.haptic" -> {
                hostActions.performHaptic(params.optString("style", "light"))
                JSONObject().put("ok", true)
            }
            "mobile.openExternal" -> {
                val rawUrl = params.optString("url", "")
                if (ApiSecurity.isAllowedExternalUrl(rawUrl)) {
                    hostActions.openExternalUrl(rawUrl)
                }
                JSONObject().put("ok", true)
            }
            "mobile.shareText" -> {
                val text = params.optString("text", "")
                if (text.isEmpty()) {
                    JSONObject().put("ok", false)
                } else {
                    hostActions.shareText(text)
                    JSONObject().put("ok", true)
                }
            }
            "mobile.scanPairQr" -> {
                suspendCancellableCoroutine { cont ->
                    hostActions.scanPairQr { value, cancelled, error ->
                        val res = JSONObject()
                            .put("ok", value != null && value.isNotEmpty())
                            .put("cancelled", cancelled)
                        if (value != null && value.isNotEmpty()) {
                            res.put("value", value)
                        }
                        if (error != null && error.isNotEmpty()) {
                            res.put("error", error)
                        }
                        if (cont.isActive) cont.resume(res)
                    }
                }
            }
            "mobile.push.getTokens", "mobile.push.register" -> {
                MobilePushRegistry.ensureNotificationChannel(context)
                val shouldRequest = method == "mobile.push.register" &&
                    params.optBoolean("requestPermission", true)
                if (shouldRequest) {
                    suspendCancellableCoroutine<Unit> { cont ->
                        hostActions.ensureNotificationPermission { _ ->
                            if (cont.isActive) cont.resume(Unit)
                        }
                    }
                }
                val permStatus = hostActions.notificationPermissionStatus()
                val fcmToken = MobilePushRegistry.fetchCurrentToken(context)
                val androidId = runCatching {
                    Settings.Secure.getString(context.contentResolver, Settings.Secure.ANDROID_ID)
                }.getOrNull().orEmpty().ifEmpty { "android-device" }
                JSONObject()
                    .put("deviceId", "android-$androidId")
                    .put("platform", "android")
                    .put("deviceName", Build.MODEL ?: "Android")
                    .put("appVersion", BuildConfig.VERSION_NAME)
                    .put("bundleId", BuildConfig.APPLICATION_ID)
                    .put("permissionStatus", permStatus)
                    .apply {
                        if (!fcmToken.isNullOrEmpty()) put("pushToken", fcmToken)
                    }
            }
            "app.logError" -> {
                val text = params.optString("message", "Unknown JS error")
                Log.w(TAG, "[MobileWebUI] $text")
                JSONObject().put("ok", true)
            }
            "voice.getState" -> voice.buildStatePayload()
            "voice.startDictation" -> {
                hostActions.ensureMicrophonePermission { granted ->
                    if (granted) voice.startDictation() else voice.reportMicrophoneDenied()
                }
                voice.buildStatePayload()
            }
            "voice.stopDictation" -> {
                voice.stopDictation()
                voice.buildStatePayload()
            }
            "voice.startDuplex" -> {
                val rate = if (params.has("speechRate")) params.optDouble("speechRate") else null
                val vad = if (params.has("vadSilenceCommitMs")) params.optLong("vadSilenceCommitMs") else null
                hostActions.ensureMicrophonePermission { granted ->
                    if (granted) voice.startDuplex(rate, vad) else voice.reportMicrophoneDenied()
                }
                voice.buildStatePayload()
            }
            "voice.stopDuplex" -> {
                voice.stopDuplex()
                voice.buildStatePayload()
            }
            "voice.speakText" -> {
                val text = params.optString("text", "")
                val rate = if (params.has("rate")) params.optDouble("rate") else voice.speechRateMultiplier
                voice.speakText(text, rate)
                JSONObject().put("ok", true)
            }
            "voice.feedAssistantStream" -> {
                voice.feedAssistantStream(
                    itemId = params.optString("itemId", ""),
                    fullText = params.optString("fullText", ""),
                    complete = params.optBoolean("complete", false),
                )
                JSONObject().put("ok", true)
            }
            "voice.stopSpeaking" -> {
                voice.stopSpeakingImmediate()
                pushEvent("voice.stateChanged", voice.buildStatePayload())
                voice.buildStatePayload()
            }
            "voice.saveSettings" -> {
                if (params.has("autoSpeak")) voice.autoSpeakEnabled = params.optBoolean("autoSpeak", false)
                if (params.has("speechRate")) voice.speechRateMultiplier = params.optDouble("speechRate", 1.0).coerceIn(0.65, 1.8)
                if (params.has("vadSilenceCommitMs")) voice.vadSilenceCommitMs = params.optLong("vadSilenceCommitMs", 1200L).coerceIn(400L, 3500L)
                voice.buildStatePayload()
            }
            else -> throw IllegalArgumentException("Unknown MobileBridge method: $method")
        }
    }

    // ---- Authenticated Cloud HTTP & SSE Proxy ----

    private fun debugDemoResponseIfApplicable(method: String, path: String): JSONObject? {
        if (!BuildConfig.DEBUG || !sessionBridge.demoPreviewEnabled || auth.isLoggedIn) return null
        val cleanPath = path.substringBefore('?')
        if (method == "GET" && cleanPath == "/api/auth/me") {
            val body = JSONObject()
                .put("authenticated", true)
                .put("signedIn", true)
                .put("isAdmin", false)
                .put("mode", "required")
                .put("workosEnabled", true)
                .put(
                    "principal",
                    JSONObject()
                        .put("accountId", "acct_demo_preview")
                        .put("kind", "person")
                        .put("authMethod", "bearer")
                        .put("label", "demo@openagents.com")
                        .put("email", "demo@openagents.com")
                        .put("workosUserId", "user_demo_preview")
                )
                .put(
                    "github",
                    JSONObject()
                        .put("connected", false)
                        .put("needsReauth", false)
                        .put("scopes", JSONArray().put("repo"))
                        .put("login", "")
                )
                .toString()
            return JSONObject()
                .put("status", 200)
                .put("headers", JSONObject().put("content-type", "application/json"))
                .put("body", body)
        }
        if (method == "GET" && cleanPath == "/api/v1/conversations") {
            return JSONObject()
                .put("status", 200)
                .put("headers", JSONObject().put("content-type", "application/json"))
                .put("body", "{\"conversations\":[]}")
        }
        if (method == "GET" && (cleanPath == "/api/projects" || cleanPath == "/api/teams" || cleanPath == "/api/environments")) {
            val key = when (cleanPath) {
                "/api/projects" -> "projects"
                "/api/teams" -> "teams"
                else -> "environments"
            }
            val body = "{\"$key\":[],\"pendingInvitations\":[],\"cachedRepos\":[\"OpenAgentsInc/openagents\",\"OpenAgentsInc/openagents.com\"]}"
            return JSONObject()
                .put("status", 200)
                .put("headers", JSONObject().put("content-type", "application/json"))
                .put("body", body)
        }
        if (method == "GET" && cleanPath == "/api/mcp/servers") {
            return JSONObject()
                .put("status", 200)
                .put("headers", JSONObject().put("content-type", "application/json"))
                .put("body", "{\"servers\":[]}")
        }
        if (method == "GET" && cleanPath.endsWith("/git/status")) {
            return JSONObject()
                .put("status", 200)
                .put("headers", JSONObject().put("content-type", "application/json"))
                .put("body", "{\"isGitRepo\":true,\"branch\":\"main\",\"totalAdditions\":0,\"totalDeletions\":0,\"files\":[]}")
        }
        if (method == "GET" && cleanPath.endsWith("/files")) {
            return JSONObject()
                .put("status", 200)
                .put("headers", JSONObject().put("content-type", "application/json"))
                .put("body", "{\"cwd\":\"/workspace\",\"entries\":[{\"name\":\"README.md\",\"path\":\"README.md\",\"isDirectory\":false,\"size\":1024}]}")
        }
        return null
    }

    private suspend fun handleHttpRequest(params: JSONObject): JSONObject = withContext(Dispatchers.IO) {
        val method = params.optString("method", "GET").uppercase()
        val path = params.optString("path", "")
        if (path.isEmpty()) throw IllegalArgumentException("Missing path")

        debugDemoResponseIfApplicable(method, path)?.let { return@withContext it }

        val fullUrl = ApiSecurity.validatedApiUrl(path, auth.apiOrigin)
        val reqHeaders = params.optJSONObject("headers")
        val body = if (params.has("body") && !params.isNull("body")) params.optString("body") else null

        var lastErr: Exception? = null
        var refreshedToken = false
        for (attempt in 0 until 3) {
            val accessToken = if (auth.isLoggedIn) auth.validAccessToken() else null
            val conn = (URL(fullUrl).openConnection() as HttpURLConnection).apply {
                requestMethod = method
                connectTimeout = 20_000
                readTimeout = 60_000
                useCaches = false
                if (reqHeaders != null) {
                    val keys = reqHeaders.keys()
                    while (keys.hasNext()) {
                        val k = keys.next()
                        if (!ApiSecurity.isProtectedHeader(k)) {
                            setRequestProperty(k, reqHeaders.optString(k, ""))
                        }
                    }
                }
                if (!accessToken.isNullOrEmpty()) {
                    setRequestProperty("Authorization", "Bearer $accessToken")
                }
            }

            try {
                if (body != null && method != "GET" && method != "HEAD") {
                    conn.doOutput = true
                    conn.outputStream.use { it.write(body.toByteArray(StandardCharsets.UTF_8)) }
                }
                val status = conn.responseCode
                if (status == 401 && auth.isLoggedIn && !refreshedToken) {
                    refreshedToken = true
                    if (runCatching { auth.refreshed() }.isSuccess) continue
                }
                val respHeaders = JSONObject()
                conn.headerFields?.forEach { (k, vals) ->
                    if (k != null && vals != null) {
                        respHeaders.put(k.lowercase(), vals.joinToString(", "))
                    }
                }
                val stream = if (status in 200..299) conn.inputStream else (conn.errorStream ?: conn.inputStream)
                val bytes = stream?.use { it.readBytes() } ?: ByteArray(0)
                val contentType = respHeaders.optString("content-type", "").lowercase()
                val isBinary = contentType.startsWith("image/") || contentType.contains("octet-stream") || contentType.startsWith("audio/")

                return@withContext JSONObject().apply {
                    put("status", status)
                    put("headers", respHeaders)
                    if (isBinary) {
                        put("bodyBase64", Base64.encodeToString(bytes, Base64.NO_WRAP))
                    } else {
                        put("body", String(bytes, StandardCharsets.UTF_8))
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                lastErr = e
                val canRetry = attempt < 2 && (method == "GET" || ApiSecurity.isRetryablePreConnectException(e))
                if (canRetry) {
                    delay(350L * (attempt + 1))
                    continue
                }
                throw IllegalStateException(ApiSecurity.friendlyCloudError(e), e)
            } finally {
                conn.disconnect()
            }
        }
        throw IllegalStateException(ApiSecurity.friendlyCloudError(lastErr))
    }

    private suspend fun handleSseOpen(params: JSONObject): JSONObject {
        val streamId = params.optString("streamId", "")
        val path = params.optString("path", "")
        if (streamId.isEmpty() || path.isEmpty()) {
            throw IllegalArgumentException("Missing streamId or path")
        }

        if (BuildConfig.DEBUG && sessionBridge.demoPreviewEnabled && !auth.isLoggedIn) {
            val sid = path.removePrefix("/api/sessions/").substringBefore("/")
            val snap = "{\"sessionId\":\"$sid\",\"seq\":1,\"status\":\"ready\",\"activeTurn\":0,\"title\":\"\",\"cwd\":\"/workspace\",\"model\":\"google/gemini-4-neon\",\"messages\":[],\"pendingPermit\":null,\"todos\":[],\"stats\":null,\"lastError\":null,\"workerPid\":null}"
            scope.launch {
                pushEvent("http.sseChunk", JSONObject().put("streamId", streamId).put("chunk", "data: $snap\n\n"))
            }
            return JSONObject().put("status", 200)
        }

        val fullUrl = ApiSecurity.validatedApiUrl(path, auth.apiOrigin)
        val reqHeaders = params.optJSONObject("headers")
        val accessToken = if (auth.isLoggedIn) auth.validAccessToken() else null

        activeSseJobs.remove(streamId)?.cancel()

        val conn = withContext(Dispatchers.IO) {
            (URL(fullUrl).openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = 20_000
                readTimeout = 300_000
                useCaches = false
                setRequestProperty("Accept", "text/event-stream")
                setRequestProperty("Accept-Encoding", "identity")
                setRequestProperty("Cache-Control", "no-cache")
                if (reqHeaders != null) {
                    val keys = reqHeaders.keys()
                    while (keys.hasNext()) {
                        val k = keys.next()
                        if (!ApiSecurity.isProtectedHeader(k)) {
                            setRequestProperty(k, reqHeaders.optString(k, ""))
                        }
                    }
                }
                if (!accessToken.isNullOrEmpty()) {
                    setRequestProperty("Authorization", "Bearer $accessToken")
                }
            }
        }

        val status = withContext(Dispatchers.IO) { conn.responseCode }
        if (status !in 200..299) {
            withContext(Dispatchers.IO) { conn.disconnect() }
            return JSONObject().put("status", status)
        }

        val job = scope.launch(Dispatchers.IO) {
            try {
                val chunkBuf = ByteArrayOutputStream()
                var lastFlushMs = System.currentTimeMillis()
                conn.inputStream.use { input ->
                    while (isActive) {
                        val b = input.read()
                        if (b < 0) break
                        chunkBuf.write(b)
                        val now = System.currentTimeMillis()
                        if ((b == 0x0A && chunkBuf.size() > 0) || chunkBuf.size() >= 4096 || (now - lastFlushMs) >= 50L) {
                            val rawBytes = chunkBuf.toByteArray()
                            val safeLen = ApiSecurity.utf8SafeFlushPrefixLength(rawBytes)
                            if (safeLen > 0) {
                                val text = String(rawBytes, 0, safeLen, StandardCharsets.UTF_8)
                                if (text.isNotEmpty()) {
                                    pushEvent("http.sseChunk", JSONObject().put("streamId", streamId).put("chunk", text))
                                }
                                chunkBuf.reset()
                                if (safeLen < rawBytes.size) {
                                    chunkBuf.write(rawBytes, safeLen, rawBytes.size - safeLen)
                                }
                                lastFlushMs = now
                            }
                        }
                    }
                }
                if (chunkBuf.size() > 0) {
                    val tail = chunkBuf.toString(StandardCharsets.UTF_8.name())
                    if (tail.isNotEmpty()) {
                        pushEvent("http.sseChunk", JSONObject().put("streamId", streamId).put("chunk", tail))
                    }
                }
                if (isActive) {
                    pushEvent("http.sseEnd", JSONObject().put("streamId", streamId))
                }
            } catch (_: CancellationException) {
                // normal close
            } catch (e: Exception) {
                if (isActive) {
                    pushEvent(
                        "http.sseError",
                        JSONObject().put("streamId", streamId).put("message", e.message ?: "SSE stream failed"),
                    )
                }
            } finally {
                activeSseJobs.remove(streamId)
                conn.disconnect()
            }
        }
        activeSseJobs[streamId] = job
        return JSONObject().put("status", status)
    }

    // ---- Unified Auto-Updater ----

    private suspend fun checkForAndroidUpdate(force: Boolean) {
        if (updateCheckInFlight) return
        val now = System.currentTimeMillis()
        if (!force && lastUpdateCheckMs > 0L && now - lastUpdateCheckMs < 60_000L) return
        updateCheckInFlight = true
        lastUpdateCheckMs = now
        try {
            val channel = BuildConfig.OA_CHANNEL
            val curVersion = BuildConfig.VERSION_NAME
            val curBuild = BuildConfig.VERSION_CODE
            val curCommit = BuildConfig.OA_COMMIT.lowercase()
            val resp = withContext(Dispatchers.IO) {
                val url = URL("${auth.apiOrigin.trimEnd('/')}/api/updates/manifest?app=android&channel=$channel&platform=android&arch=arm64")
                val conn = (url.openConnection() as HttpURLConnection).apply {
                    requestMethod = "GET"
                    connectTimeout = 10_000
                    readTimeout = 12_000
                    setRequestProperty("Accept", "application/json")
                }
                try {
                    val code = conn.responseCode
                    if (code !in 200..299) return@withContext null
                    conn.inputStream.use { it.readBytes().toString(StandardCharsets.UTF_8) }
                } finally {
                    conn.disconnect()
                }
            } ?: return
            val json = runCatching { JSONObject(resp) }.getOrNull() ?: return
            val latest = json.optJSONObject("latest") ?: return
            val remVersion = latest.optString("version", curVersion)
            val remBuild = latest.optInt("build", 0)
            val remCommit = latest.optString("commit", "").lowercase()
            val remShort = latest.optString("shortCommit", remCommit.take(10)).lowercase()
            val summary = latest.optString("summary", "")
            val hasUpdate = if (channel == "dev") {
                curCommit.length >= 7 && remCommit.length >= 7 && !remCommit.startsWith(curCommit.take(minOf(curCommit.length, remCommit.length)))
            } else {
                remBuild > curBuild
            }
            val payload = JSONObject()
                .put("kind", "update")
                .put("status", if (hasUpdate) "available" else "up_to_date")
                .put("channel", channel)
                .put("currentVersion", curVersion)
                .put("currentBuild", curBuild)
                .put("currentCommit", curCommit.take(10))
                .put("latestVersion", remVersion)
                .put("latestBuild", remBuild)
                .put("latestCommit", remShort)
                .put("summary", summary)
                .put("canAutoApply", hasUpdate && channel == "production")
                .put("autoApplyMode", if (hasUpdate && channel == "production") "external_store" else "none")
                .put("detail", "")
            updateStatePayload = payload
            pushAppEvent(payload)
        } catch (_: Exception) {
            // Non-fatal update manifest check.
        } finally {
            updateCheckInFlight = false
        }
    }

    companion object {
        private const val TAG = "OpenAgentsBridge"
    }
}
