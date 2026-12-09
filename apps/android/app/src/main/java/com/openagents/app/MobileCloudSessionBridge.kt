package com.openagents.app

import android.content.Context
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URL
import java.nio.charset.StandardCharsets
import java.util.UUID

/**
 * 1:1 Android port of `apps/ios/Sources/MobileCloudSessionBridge.swift`.
 * Drives live `openagents.com` `/api/v1/conversations` + `/api/sessions/:id/{turn,stream,stop,approve,snapshot}`
 * SSE streaming, strict zero-unauthed-inference enforcement, WorkOS auth, and IDE telemetry events.
 */
class MobileCloudSessionBridge(
    context: Context,
    val auth: MobileAuthManager,
    private val scope: CoroutineScope,
    val apiOrigin: String = BuildConfig.OA_API_ORIGIN,
) {
    private data class CachedSyncGrant(
        val token: String,
        val expiresAtMs: Long,
        val accountId: String,
        val convexUrl: String,
    )

    private val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    private val cloudOrigin = apiOrigin.trimEnd('/')
    @Volatile var localPairedOrigin: String? =
        prefs.getString(KEY_LOCAL_PAIRED_ORIGIN, null)?.trim()?.trimEnd('/')?.takeIf { it.isNotEmpty() }
        private set
    @Volatile var localPairingToken: String? = loadLocalPairingToken()
        private set

    val isLocalDirectPaired: Boolean
        get() = !localPairedOrigin.isNullOrBlank()

    val runtimeTrack: String
        get() = if (isLocalDirectPaired) "local" else "pro"

    private val origin: String
        get() = localPairedOrigin ?: cloudOrigin

    var onAppEvent: ((JSONObject) -> Unit)? = null
    var onIdeEvent: ((JSONObject) -> Unit)? = null
    var onLaunchOAuthUrl: ((String) -> Unit)? = null

    @Volatile var authVerified: Boolean = false
        private set
    @Volatile var verifiedAccountId: String = ""
        private set
    @Volatile var verifiedEmail: String = ""
        private set
    @Volatile var verifiedLabel: String = ""
        private set
    @Volatile var activeConversationId: String? = null
        private set
    @Volatile var demoPreviewEnabled: Boolean = false

    @Volatile var selectedModel: String = loadSelectedModel()
        private set
    @Volatile var interactiveApprovals: Boolean = prefs.getBoolean(KEY_INTERACTIVE_APPROVALS, false)
        private set
    @Volatile var permissionMode: String = loadPermissionMode()
        private set
    @Volatile var activeEnvironmentId: String = prefs.getString(KEY_ACTIVE_ENVIRONMENT, "").orEmpty()
        private set
    @Volatile var activeExecutionTarget: String =
        prefs.getString(KEY_ACTIVE_EXECUTION_TARGET, "cloud")?.takeIf { it == "desktop" || it == "cloud" } ?: "cloud"
        private set
    @Volatile var activeDesktopHostId: String? =
        prefs.getString(KEY_ACTIVE_DESKTOP_HOST, null)?.takeIf { it.isNotBlank() }
        private set
    @Volatile var activeDesktopCwd: String? =
        prefs.getString(KEY_ACTIVE_DESKTOP_CWD, null)?.takeIf { it.isNotBlank() }
        private set

    @Volatile private var authCheckInFlight: Boolean = false
    @Volatile private var activeTurnJob: Job? = null
    @Volatile private var activeTurnClientConversationId: String? = null
    @Volatile private var activeTurnServerConversationId: String? = null
    @Volatile private var turnGeneration: Long = 0L
    private val approvedTickets = mutableSetOf<Int>()
    private val emittedPermitTickets = mutableSetOf<Int>()
    private var pendingMagicToken: String = ""
    private var pendingMagicEmail: String = ""
    private var cachedSyncGrant: CachedSyncGrant? = null

    @Volatile private var pendingOAuthPkce: WorkOSPKCE? = null
    @Volatile private var pendingOAuthEmailHint: String = ""
    @Volatile private var pendingOAuthReply: ((JSONObject) -> Unit)? = null

    private fun loadSelectedModel(): String {
        val stored = prefs.getString(KEY_SELECTED_MODEL, DEFAULT_MODEL_ID) ?: DEFAULT_MODEL_ID
        return if (stored in ALLOWED_NEON_MODELS) stored else DEFAULT_MODEL_ID
    }

    fun setSelectedModel(rawModel: String) {
        val trimmed = rawModel.trim()
        if (trimmed !in ALLOWED_NEON_MODELS) return
        selectedModel = trimmed
        prefs.edit().putString(KEY_SELECTED_MODEL, trimmed).apply()
    }

    private fun loadLocalPairingToken(): String? {
        val vaulted = auth.loadVaultSecret(VAULT_KEY_LOCAL_PAIRING_TOKEN)
        if (!vaulted.isNullOrEmpty()) {
            if (prefs.contains(KEY_LOCAL_PAIRING_TOKEN)) {
                prefs.edit().remove(KEY_LOCAL_PAIRING_TOKEN).apply()
            }
            return vaulted
        }
        val legacy = prefs.getString(KEY_LOCAL_PAIRING_TOKEN, null)?.trim()?.takeIf { it.isNotEmpty() }
        if (legacy != null) {
            auth.saveVaultSecret(VAULT_KEY_LOCAL_PAIRING_TOKEN, legacy)
            prefs.edit().remove(KEY_LOCAL_PAIRING_TOKEN).apply()
            return legacy
        }
        if (prefs.contains(KEY_LOCAL_PAIRING_TOKEN)) {
            prefs.edit().remove(KEY_LOCAL_PAIRING_TOKEN).apply()
        }
        return null
    }

    /**
     * Pair directly to the user's Desktop host over LAN / Tailscale / @coax/p2p
     * so mobile enters Local track without requiring Pro Cloud login (#14462 Wave T4).
     */
    fun setLocalPairedHost(rawOrigin: String, pairingToken: String? = null): Boolean {
        val trimmed = normalizeLocalPairedOrigin(rawOrigin) ?: return false
        localPairedOrigin = trimmed
        localPairingToken = pairingToken?.trim()?.takeIf { it.isNotEmpty() }
        activeExecutionTarget = "desktop"
        prefs.edit()
            .putString(KEY_LOCAL_PAIRED_ORIGIN, trimmed)
            .remove(KEY_LOCAL_PAIRING_TOKEN)
            .apply()
        val token = localPairingToken
        if (token != null) {
            auth.saveVaultSecret(VAULT_KEY_LOCAL_PAIRING_TOKEN, token)
        } else {
            auth.clearVaultSecret(VAULT_KEY_LOCAL_PAIRING_TOKEN)
        }
        onAppEvent?.invoke(
            JSONObject()
                .put("kind", "mode_state")
                .put("track", "local")
                .put("appMode", "local_only")
                .put("localPairedOrigin", trimmed)
        )
        return true
    }

    fun clearLocalPairedHost() {
        localPairedOrigin = null
        localPairingToken = null
        auth.clearVaultSecret(VAULT_KEY_LOCAL_PAIRING_TOKEN)
        prefs.edit()
            .remove(KEY_LOCAL_PAIRED_ORIGIN)
            .remove(KEY_LOCAL_PAIRING_TOKEN)
            .apply()
        onAppEvent?.invoke(
            JSONObject()
                .put("kind", "mode_state")
                .put("track", "pro")
                .put("appMode", "cloud_only")
        )
    }

    fun setInteractiveApprovals(enabled: Boolean) {
        interactiveApprovals = enabled
        prefs.edit().putBoolean(KEY_INTERACTIVE_APPROVALS, enabled).apply()
    }

    private fun loadPermissionMode(): String {
        val stored = prefs.getString(KEY_PERMISSION_MODE, "default") ?: "default"
        return if (stored == "plan") "plan" else "default"
    }

    fun setPermissionMode(rawMode: String) {
        val normalized = if (rawMode.trim().lowercase() == "plan") "plan" else "default"
        permissionMode = normalized
        prefs.edit().putString(KEY_PERMISSION_MODE, normalized).apply()
    }

    fun togglePlanMode(): String {
        val next = if (permissionMode == "plan") "default" else "plan"
        setPermissionMode(next)
        return next
    }

    fun setEnvironment(rawEnvId: String, rawTarget: String, rawHostId: String, rawCwd: String = "") {
        val trimmedEnv = rawEnvId.trim()
        val editor = prefs.edit()
        if (trimmedEnv.isNotEmpty()) {
            activeEnvironmentId = trimmedEnv
            editor.putString(KEY_ACTIVE_ENVIRONMENT, trimmedEnv)
        }
        val trimmedTarget = rawTarget.trim().lowercase()
        val trimmedHost = rawHostId.trim()
        val trimmedCwd = rawCwd.trim()
        if (trimmedTarget == "desktop" && trimmedHost.isNotEmpty()) {
            activeExecutionTarget = "desktop"
            activeDesktopHostId = trimmedHost
            activeDesktopCwd = trimmedCwd.takeIf { it.isNotEmpty() }
            editor.putString(KEY_ACTIVE_EXECUTION_TARGET, "desktop")
            editor.putString(KEY_ACTIVE_DESKTOP_HOST, trimmedHost)
            if (activeDesktopCwd != null) {
                editor.putString(KEY_ACTIVE_DESKTOP_CWD, activeDesktopCwd)
            } else {
                editor.remove(KEY_ACTIVE_DESKTOP_CWD)
            }
        } else {
            activeExecutionTarget = "cloud"
            activeDesktopHostId = null
            activeDesktopCwd = null
            editor.putString(KEY_ACTIVE_EXECUTION_TARGET, "cloud")
            editor.remove(KEY_ACTIVE_DESKTOP_HOST)
            editor.remove(KEY_ACTIVE_DESKTOP_CWD)
        }
        editor.apply()
    }

    suspend fun replyPermit(
        rawConvId: String? = null,
        ticket: Int,
        approved: Boolean,
        option: String? = null,
        why: String? = null,
    ): Boolean = withContext(Dispatchers.IO) {
        val resolvedConv = (rawConvId ?: activeTurnServerConversationId ?: activeConversationId ?: "").trim()
        if (resolvedConv.isEmpty() || !ApiSecurity.isSafeSessionId(resolvedConv) || !authVerified || !auth.isLoggedIn) {
            return@withContext false
        }
        approvedTickets.add(ticket)
        val bodyObj = JSONObject()
            .put("answer", approved)
            .put("ticket", ticket)
        val trimmedOpt = option?.trim().orEmpty()
        if (trimmedOpt.isNotEmpty()) {
            bodyObj.put("option", trimmedOpt)
        } else if (approved) {
            bodyObj.put("option", "allow_once")
        }
        val trimmedWhy = why?.trim().orEmpty()
        if (trimmedWhy.isNotEmpty()) {
            bodyObj.put("why", trimmedWhy)
        }
        return@withContext try {
            val token = auth.validAccessToken()
            val resp = authorizedRequest("POST", "/api/sessions/$resolvedConv/approve", bodyObj.toString(), token, 15_000)
            if (resp.status in 200..299) {
                onIdeEvent?.invoke(
                    JSONObject()
                        .put("kind", "permission_replied")
                        .put("id", "ticket-$ticket")
                        .put("reply", if (approved) (if (trimmedOpt == "allow_always") "always" else "once") else "reject")
                )
                true
            } else {
                false
            }
        } catch (_: Exception) {
            false
        }
    }

    suspend fun replyQuestion(
        rawConvId: String? = null,
        ticket: Int,
        selectedOption: String?,
        freeText: String? = null,
    ): Boolean = replyPermit(
        rawConvId = rawConvId,
        ticket = ticket,
        approved = true,
        option = selectedOption,
        why = freeText,
    )

    // ---- Auth Lifecycle & WorkOS RPCs ----

    suspend fun verifyOrRefreshAuth() {
        if (BuildConfig.DEBUG && demoPreviewEnabled && !auth.isLoggedIn) {
            authVerified = false
            verifiedAccountId = "acct_demo_preview"
            verifiedEmail = "demo@openagents.com"
            verifiedLabel = "Demo"
            emitAuthEvent("signed_in", verifiedAccountId, verifiedEmail, verifiedLabel)
            return
        }

        if (authCheckInFlight) return
        authCheckInFlight = true
        try {
            if (!auth.isLoggedIn) {
                markSignedOut(clearVault = false)
                return
            }
            for (attempt in 0 until 2) {
                when (val check = fetchLiveAccountProfile()) {
                    is AccountCheckResult.Verified -> {
                        markSignedIn(check.accountId, check.email, check.label)
                        return
                    }
                    is AccountCheckResult.Unauthorized -> {
                        if (attempt == 0) {
                            try {
                                auth.refreshed()
                                continue
                            } catch (_: Exception) {
                                clearInvalidSessionAndSignOut()
                                return
                            }
                        }
                        clearInvalidSessionAndSignOut()
                        return
                    }
                    is AccountCheckResult.Unreachable -> {
                        authVerified = false
                        emitAuthEvent("signed_out", "", "", "")
                        return
                    }
                }
            }
        } finally {
            authCheckInFlight = false
        }
    }

    suspend fun startMagicAuth(email: String): JSONObject {
        val clean = email.trim().lowercase()
        if (clean.isEmpty()) {
            return JSONObject().put("ok", false).put("message", "Enter a valid email address.")
        }
        return try {
            pendingMagicToken = auth.workosMagicStart(clean)
            pendingMagicEmail = clean
            JSONObject().put("ok", true)
        } catch (e: Exception) {
            JSONObject().put("ok", false).put("message", e.message ?: "Could not send login code.")
        }
    }

    suspend fun verifyMagicAuth(email: String, code: String): JSONObject {
        val cleanEmail = email.trim().lowercase().ifEmpty { pendingMagicEmail }
        val digits = code.filter { it.isDigit() }
        if (cleanEmail.isEmpty() || digits.length < 4) {
            return JSONObject().put("ok", false).put("message", "Enter the 6-digit verification code from your email.")
        }
        if (pendingMagicToken.isEmpty()) {
            return JSONObject().put("ok", false).put("message", "Request a fresh verification code and try again.")
        }
        return try {
            when (val res = auth.workosMagicVerify(digits, pendingMagicToken)) {
                is WorkOSAuthOutcome.LoggedIn -> {
                    pendingMagicToken = ""
                    pendingMagicEmail = ""
                    val profile = resolveSignedInProfile(res.tokens.accountId, cleanEmail)
                    markSignedIn(profile.first, profile.second, profile.third)
                    JSONObject()
                        .put("ok", true)
                        .put("accountId", profile.first)
                        .put("email", profile.second)
                        .put("label", profile.third)
                }
                is WorkOSAuthOutcome.NeedOrg ->
                    JSONObject().put("ok", false).put("message", "This account requires organization selection on openagents.com.")
                is WorkOSAuthOutcome.VerifyEmail ->
                    JSONObject().put("ok", false).put("message", "Check your email to finish verification.")
            }
        } catch (e: Exception) {
            JSONObject().put("ok", false).put("message", e.message ?: "Verification failed.")
        }
    }

    fun startOAuth(provider: String, emailHint: String?, onComplete: (JSONObject) -> Unit) {
        scope.launch {
            val cfg = try {
                auth.workosConfig()
            } catch (e: Exception) {
                onComplete(JSONObject().put("ok", false).put("message", e.message ?: "Could not reach OpenAgents Cloud."))
                return@launch
            }
            if (!cfg.enabled || cfg.clientId.isEmpty()) {
                val label = when (provider) {
                    "AppleOAuth" -> "Apple"
                    "GoogleOAuth" -> "Google"
                    else -> "OAuth"
                }
                onComplete(JSONObject().put("ok", false).put("message", "$label login is temporarily unavailable. Use email to log in."))
                return@launch
            }
            val pkce = try {
                PkceHelper.createPkce(
                    clientId = cfg.clientId,
                    provider = provider,
                    loginHint = emailHint?.trim()?.ifEmpty { null },
                    redirectUri = OAUTH_REDIRECT_URI,
                )
            } catch (e: Exception) {
                onComplete(JSONObject().put("ok", false).put("message", e.message ?: "Could not start login."))
                return@launch
            }
            pendingOAuthPkce = pkce
            pendingOAuthEmailHint = emailHint?.trim().orEmpty()
            pendingOAuthReply = onComplete
            val launcher = onLaunchOAuthUrl
            if (launcher == null) {
                pendingOAuthPkce = null
                pendingOAuthReply = null
                onComplete(JSONObject().put("ok", false).put("message", "Browser login is unavailable."))
                return@launch
            }
            launcher(pkce.authorizeUrl)
        }
    }

    fun handleOAuthCallbackUrl(callbackUrl: String): Boolean {
        val pkce = pendingOAuthPkce ?: return false
        val reply = pendingOAuthReply ?: return false
        val hint = pendingOAuthEmailHint
        pendingOAuthPkce = null
        pendingOAuthReply = null
        pendingOAuthEmailHint = ""

        scope.launch {
            val code = try {
                PkceHelper.extractCallbackCode(callbackUrl, pkce.state)
            } catch (e: Exception) {
                reply(JSONObject().put("ok", false).put("message", e.message ?: "Login was cancelled or denied."))
                return@launch
            }
            try {
                when (val result = auth.workosExchangePkce(code, pkce)) {
                    is WorkOSAuthOutcome.LoggedIn -> {
                        val profile = resolveSignedInProfile(result.tokens.accountId, hint)
                        markSignedIn(profile.first, profile.second, profile.third)
                        reply(
                            JSONObject()
                                .put("ok", true)
                                .put("accountId", profile.first)
                                .put("email", profile.second)
                                .put("label", profile.third)
                        )
                    }
                    is WorkOSAuthOutcome.NeedOrg ->
                        reply(JSONObject().put("ok", false).put("message", "This account requires organization selection on openagents.com."))
                    is WorkOSAuthOutcome.VerifyEmail ->
                        reply(JSONObject().put("ok", false).put("message", "Check your email to finish verification."))
                }
            } catch (e: Exception) {
                reply(JSONObject().put("ok", false).put("message", e.message ?: "Login failed."))
            }
        }
        return true
    }

    fun cancelPendingOAuthIfNeeded() {
        val reply = pendingOAuthReply ?: return
        pendingOAuthPkce = null
        pendingOAuthReply = null
        pendingOAuthEmailHint = ""
        reply(JSONObject().put("ok", false).put("cancelled", true))
    }

    suspend fun getSyncToken(forceRefresh: Boolean): JSONObject {
        val nowMs = System.currentTimeMillis()
        val cached = cachedSyncGrant
        if (!forceRefresh && cached != null && cached.expiresAtMs > nowMs + 60_000L) {
            return JSONObject()
                .put("ok", true)
                .put("token", cached.token)
                .put("expiresAtMs", cached.expiresAtMs)
                .put("accountId", cached.accountId)
                .put("convexUrl", cached.convexUrl)
        }
        if (!authVerified || !auth.isLoggedIn) {
            return JSONObject().put("ok", false).put("message", "Not logged in.")
        }
        return withContext(Dispatchers.IO) {
            for (attempt in 0 until 2) {
                try {
                    val token = auth.validAccessToken()
                    val resp = authorizedRequest("POST", "/api/auth/sync-token", "{}", token, 20_000)
                    if (resp.status in 200..299) {
                        val obj = parseJson(resp.body)
                        val tok = obj?.optString("token", "").orEmpty()
                        val exp = obj?.optLong("expiresAtMs", 0L) ?: 0L
                        val acct = obj?.optString("accountId", "").orEmpty()
                        if (tok.isNotEmpty() && exp > 0L && acct.isNotEmpty()) {
                            val convexUrl = obj?.optString("convexUrl", "").orEmpty().ifEmpty { DEFAULT_CONVEX_URL }
                            val grant = CachedSyncGrant(tok, exp, acct, convexUrl)
                            cachedSyncGrant = grant
                            return@withContext JSONObject()
                                .put("ok", true)
                                .put("token", grant.token)
                                .put("expiresAtMs", grant.expiresAtMs)
                                .put("accountId", grant.accountId)
                                .put("convexUrl", grant.convexUrl)
                        }
                    }
                    if (attempt == 0 && (resp.status == 401 || resp.status == 403)) {
                        runCatching { auth.refreshed() }
                        continue
                    }
                } catch (_: Exception) {
                    if (attempt == 0) continue
                }
                break
            }
            JSONObject().put("ok", false).put("message", "Could not mint Convex sync token.")
        }
    }

    suspend fun logout(): JSONObject {
        cancelOnTeardown()
        activeConversationId = null
        cachedSyncGrant = null
        pendingMagicToken = ""
        pendingMagicEmail = ""
        authVerified = false
        verifiedAccountId = ""
        verifiedEmail = ""
        verifiedLabel = ""
        auth.logout()
        emitAuthEvent("signed_out", "", "", "")
        return JSONObject().put("ok", true)
    }

    suspend fun getCreditsStatus(): JSONObject {
        if (!authVerified || !auth.isLoggedIn) {
            return JSONObject().put("ok", false).put("error", "Not logged in.")
        }
        return withContext(Dispatchers.IO) {
            try {
                val token = auth.validAccessToken()
                val resp = authorizedRequest("GET", "/api/credits/status", null, token, 15_000)
                val obj = parseJson(resp.body)
                if (resp.status in 200..299 && obj != null) {
                    obj.put("ok", true)
                    return@withContext obj
                }
                val err = obj?.optString("error", "").orEmpty().ifEmpty {
                    "Could not load credits status (HTTP ${resp.status})."
                }
                JSONObject().put("ok", false).put("error", err)
            } catch (e: Exception) {
                JSONObject().put("ok", false).put("error", e.message ?: "Could not load credits status.")
            }
        }
    }

    suspend fun requestGitHubConnectUrl(): JSONObject {
        if (!authVerified || !auth.isLoggedIn) {
            return JSONObject().put("ok", false).put("message", "Not logged in.")
        }
        return withContext(Dispatchers.IO) {
            try {
                val token = auth.validAccessToken()
                val payload = JSONObject()
                    .put("returnTo", "/settings/accounts")
                    .put("nativeRedirectUri", "openagents://github/callback")
                val resp = authorizedRequest("POST", "/api/auth/github/connect", payload.toString(), token, 15_000)
                val obj = parseJson(resp.body)
                val authUrl = obj?.optString("authorizeUrl", "").orEmpty()
                    .ifEmpty { obj?.optString("url", "").orEmpty() }
                if (resp.status in 200..299 && authUrl.startsWith("https://")) {
                    return@withContext JSONObject().put("ok", true).put("authorizeUrl", authUrl)
                }
                val err = obj?.optString("error", "").orEmpty().ifEmpty { "Could not start GitHub connection." }
                JSONObject().put("ok", false).put("message", err)
            } catch (e: Exception) {
                JSONObject().put("ok", false).put("message", e.message ?: "Could not start GitHub connection.")
            }
        }
    }

    suspend fun cloudApiRequest(rawMethod: String, rawPath: String, rawBody: Any?): JSONObject {
        if (!authVerified || !auth.isLoggedIn) {
            return JSONObject().put("ok", false).put("status", 401).put("error", "Not logged in.")
        }
        val method = rawMethod.trim().uppercase()
        if (method !in setOf("GET", "POST", "PATCH", "PUT", "DELETE")) {
            return JSONObject().put("ok", false).put("status", 400).put("error", "Unsupported HTTP method.")
        }
        val cleanPath = rawPath.trim()
        if (!isAllowedCloudApiPath(cleanPath)) {
            return JSONObject().put("ok", false).put("status", 400).put("error", "Disallowed API path.")
        }
        val bodyStr = when (rawBody) {
            is JSONObject -> rawBody.toString()
            is String -> rawBody.takeIf { it.isNotBlank() }
            else -> null
        }
        val extraHeaders = if (method != "GET" && method != "HEAD") {
            mapOf("Idempotency-Key" to "android-cloudapi-${UUID.randomUUID().toString().lowercase()}")
        } else {
            emptyMap()
        }
        val timeoutMs = if (cleanPath == "/api/v1/chat/completions") 90_000 else 25_000
        return withContext(Dispatchers.IO) {
            var lastErr: Throwable? = null
            var refreshedToken = false
            for (attempt in 0 until 3) {
                try {
                    val token = auth.validAccessToken()
                    val resp = authorizedRequest(method, cleanPath, bodyStr, token, timeoutMs, extraHeaders)
                    if (resp.status == 401 && !refreshedToken) {
                        refreshedToken = true
                        if (runCatching { auth.refreshed() }.isSuccess) continue
                    }
                    val parsed = parseJson(resp.body)
                    if (resp.status in 200..299) {
                        return@withContext JSONObject()
                            .put("ok", true)
                            .put("status", resp.status)
                            .put("data", parsed ?: JSONObject())
                    }
                    val errMsg = parsed?.optString("error", "").orEmpty()
                        .ifEmpty { parsed?.optString("message", "").orEmpty() }
                        .ifEmpty { "Request failed (HTTP ${resp.status})." }
                    val out = JSONObject()
                        .put("ok", false)
                        .put("status", resp.status)
                        .put("error", errMsg)
                    if (parsed != null) out.put("data", parsed)
                    return@withContext out
                } catch (e: CancellationException) {
                    throw e
                } catch (e: AuthFailure) {
                    if (e.unauthorized && !refreshedToken) {
                        refreshedToken = true
                        if (runCatching { auth.refreshed() }.isSuccess) continue
                    }
                    return@withContext JSONObject()
                        .put("ok", false)
                        .put("status", if (e.unauthorized) 401 else 0)
                        .put("error", e.message ?: "Authentication error.")
                } catch (e: Exception) {
                    lastErr = e
                    val canRetry = attempt < 2 && (method == "GET" || ApiSecurity.isRetryablePreConnectException(e))
                    if (canRetry) {
                        delay(350L * (attempt + 1))
                        continue
                    }
                    break
                }
            }
            JSONObject()
                .put("ok", false)
                .put("status", 0)
                .put("error", ApiSecurity.friendlyCloudError(lastErr))
        }
    }

    // ---- Bare Chat Turn Execution ----

    fun setConversation(rawId: String) {
        val trimmed = rawId.trim()
        if (trimmed.isEmpty()) {
            activeConversationId = null
            onIdeEvent?.invoke(JSONObject().put("kind", "session").put("sessionId", ""))
            return
        }
        if (!ApiSecurity.isSafeSessionId(trimmed)) return
        activeConversationId = trimmed
        onIdeEvent?.invoke(JSONObject().put("kind", "session").put("sessionId", trimmed))
    }

    fun submitPrompt(
        rawPrompt: String,
        attachments: JSONArray? = null,
        clientConversationId: String? = null,
    ): Boolean {
        val trimmedPrompt = rawPrompt.trim()
        val attachCount = attachments?.length() ?: 0
        val prompt = when {
            trimmedPrompt.isNotEmpty() -> trimmedPrompt
            attachCount == 1 -> "Analyze the attached image."
            attachCount > 1 -> "Analyze the attached images."
            else -> return false
        }
        if (!authVerified || !auth.isLoggedIn) {
            authVerified = false
            emitAuthEvent("signed_out", "", "", "")
            return false
        }

        val trimmedClientConv = clientConversationId?.trim().orEmpty()
        val targetConvId = activeConversationId
        activeTurnJob?.cancel()
        turnGeneration += 1L
        val gen = turnGeneration
        val eventConvId = trimmedClientConv.ifEmpty { targetConvId.orEmpty() }
        activeTurnClientConversationId = eventConvId.ifEmpty { null }
        activeTurnServerConversationId = targetConvId
        approvedTickets.clear()
        emittedPermitTickets.clear()

        activeTurnJob = scope.launch {
            try {
                runCloudTurn(prompt, attachments, targetConvId, eventConvId, gen)
            } finally {
                if (turnGeneration == gen) {
                    activeTurnJob = null
                    activeTurnClientConversationId = null
                    activeTurnServerConversationId = null
                }
            }
        }
        return true
    }

    fun interruptTurn(conversationId: String? = null) {
        val requested = conversationId?.trim().orEmpty()
        if (requested.isNotEmpty()) {
            val matchesClient = activeTurnClientConversationId == requested
            val matchesServer = activeTurnServerConversationId == requested
            val matchesActive = activeConversationId == requested
            if (!matchesClient && !matchesServer && !matchesActive) return
        }
        val targetServerConvId = activeTurnServerConversationId ?: activeConversationId
        val eventConvId = requested.ifEmpty { activeTurnClientConversationId ?: targetServerConvId.orEmpty() }
        turnGeneration += 1L
        activeTurnJob?.cancel()
        activeTurnJob = null
        activeTurnClientConversationId = null
        activeTurnServerConversationId = null
        approvedTickets.clear()

        if (!targetServerConvId.isNullOrEmpty() && authVerified && auth.isLoggedIn) {
            scope.launch(Dispatchers.IO) {
                sendStopRequest(targetServerConvId)
            }
        }
        val payload = JSONObject()
            .put("kind", "ended")
            .put("ending", "interrupted")
            .put("text", "")
        if (eventConvId.isNotEmpty()) {
            payload.put("conversationId", eventConvId)
        }
        onAppEvent?.invoke(payload)
    }

    fun cancelOnTeardown() {
        turnGeneration += 1L
        activeTurnJob?.cancel()
        activeTurnJob = null
        activeTurnClientConversationId = null
        activeTurnServerConversationId = null
        approvedTickets.clear()
        emittedPermitTickets.clear()
        pendingOAuthPkce = null
        pendingOAuthReply = null
    }

    private suspend fun runCloudTurn(
        prompt: String,
        attachments: JSONArray?,
        initialServerConversationId: String?,
        clientConversationId: String,
        generation: Long,
    ) {
        if (turnGeneration != generation) return

        var convId: String
        if (initialServerConversationId != null && ApiSecurity.isSafeSessionId(initialServerConversationId)) {
            convId = initialServerConversationId
        } else {
            when (val created = createCloudConversation()) {
                is CreateConversationResult.Success -> {
                    convId = created.id
                    if (turnGeneration == generation) {
                        activeTurnServerConversationId = convId
                        if (activeConversationId == null) {
                            activeConversationId = convId
                            onIdeEvent?.invoke(JSONObject().put("kind", "session").put("sessionId", convId))
                        }
                    }
                }
                is CreateConversationResult.Unauthorized -> {
                    handleAuthExpiredDuringTurn(clientConversationId, generation)
                    return
                }
                is CreateConversationResult.Failure -> {
                    emitTurnErrorIfCurrent(created.message, clientConversationId, generation)
                    return
                }
            }
        }
        if (turnGeneration == generation) {
            activeTurnServerConversationId = convId
        }
        val eventConvId = clientConversationId.ifEmpty { convId }

        if (turnGeneration != generation) return

        val startSnapshot: AppSessionSnapshot = when (val started = startCloudTurn(convId, prompt, attachments)) {
            is StartTurnResult.Success -> started.snapshot
            is StartTurnResult.NotFound -> {
                if (activeConversationId == convId) {
                    activeConversationId = null
                }
                when (val recreated = createCloudConversation()) {
                    is CreateConversationResult.Success -> {
                        convId = recreated.id
                        if (turnGeneration == generation) {
                            activeTurnServerConversationId = convId
                            if (activeConversationId == null) {
                                activeConversationId = convId
                                onIdeEvent?.invoke(JSONObject().put("kind", "session").put("sessionId", convId))
                            }
                        }
                    }
                    is CreateConversationResult.Unauthorized -> {
                        handleAuthExpiredDuringTurn(eventConvId, generation)
                        return
                    }
                    is CreateConversationResult.Failure -> {
                        emitTurnErrorIfCurrent(recreated.message, eventConvId, generation)
                        return
                    }
                }
                when (val retryStart = startCloudTurn(convId, prompt, attachments)) {
                    is StartTurnResult.Success -> retryStart.snapshot
                    is StartTurnResult.Unauthorized -> {
                        handleAuthExpiredDuringTurn(eventConvId, generation)
                        return
                    }
                    is StartTurnResult.NotFound -> {
                        emitTurnErrorIfCurrent("OpenAgents Cloud session could not be created.", eventConvId, generation)
                        return
                    }
                    is StartTurnResult.Failure -> {
                        emitTurnErrorIfCurrent(retryStart.message, eventConvId, generation)
                        return
                    }
                }
            }
            is StartTurnResult.Unauthorized -> {
                handleAuthExpiredDuringTurn(eventConvId, generation)
                return
            }
            is StartTurnResult.Failure -> {
                emitTurnErrorIfCurrent(started.message, eventConvId, generation)
                return
            }
        }

        if (turnGeneration != generation) return

        val differ = AppSessionSnapshotDiffer.fromTurnStartSnapshot(startSnapshot)
        val maxAttempts = 6
        var lastStreamError: String? = null

        for (attempt in 0 until maxAttempts) {
            if (turnGeneration != generation || differ.isFinished) return

            when (val outcome = consumeSnapshotStream(convId, eventConvId, generation, differ)) {
                is StreamOutcome.Finished -> return
                is StreamOutcome.Unauthorized -> {
                    handleAuthExpiredDuringTurn(eventConvId, generation)
                    return
                }
                is StreamOutcome.Dropped -> {
                    lastStreamError = outcome.reason
                }
            }

            if (differ.isFinished || turnGeneration != generation) return

            val snap = fetchSessionSnapshot(convId)
            if (snap != null && turnGeneration == generation) {
                applySnapshotAndEmit(snap, convId, eventConvId, differ)
                if (differ.isFinished) return
            }

            if (attempt + 1 < maxAttempts) {
                delay(minOf(2500L, 500L * (attempt + 1)))
            }
        }

        if (turnGeneration != generation || differ.isFinished) return

        val finalSnap = fetchSessionSnapshot(convId)
        if (finalSnap != null) {
            applySnapshotAndEmit(finalSnap, convId, eventConvId, differ)
            if (differ.isFinished) return
        }

        emitTurnErrorIfCurrent(
            lastStreamError ?: "Connection to OpenAgents Cloud was interrupted.",
            eventConvId,
            generation,
        )
    }

    private sealed class CreateConversationResult {
        data class Success(val id: String) : CreateConversationResult()
        data object Unauthorized : CreateConversationResult()
        data class Failure(val message: String) : CreateConversationResult()
    }

    private suspend fun createCloudConversation(): CreateConversationResult = withContext(Dispatchers.IO) {
        val bodyObj = buildCreateConversationPayload(
            executionTarget = activeExecutionTarget,
            desktopHostId = activeDesktopHostId,
            environmentId = activeEnvironmentId,
        )
        val body = bodyObj.toString()
        for (attempt in 0 until 2) {
            try {
                val token = auth.validAccessToken()
                val resp = authorizedRequest("POST", "/api/v1/conversations", body, token, 25_000)
                if (resp.status in 200..299) {
                    val obj = parseJson(resp.body)
                    val convObj = obj?.optJSONObject("conversation")
                    val id = convObj?.optString("id", "").orEmpty().ifEmpty { obj?.optString("id", "").orEmpty() }
                    return@withContext if (ApiSecurity.isSafeSessionId(id)) {
                        CreateConversationResult.Success(id)
                    } else {
                        CreateConversationResult.Failure("OpenAgents Cloud returned an invalid conversation ID.")
                    }
                }
                if (resp.status == 401) {
                    if (attempt == 0 && runCatching { auth.refreshed() }.isSuccess) continue
                    return@withContext CreateConversationResult.Unauthorized
                }
                return@withContext CreateConversationResult.Failure(extractErrorMessage(resp.body, resp.status))
            } catch (e: AuthFailure) {
                return@withContext if (e.unauthorized) {
                    CreateConversationResult.Unauthorized
                } else {
                    CreateConversationResult.Failure(e.message ?: "Authentication error.")
                }
            } catch (_: Exception) {
                return@withContext CreateConversationResult.Failure("Could not reach OpenAgents Cloud. Check your connection and try again.")
            }
        }
        CreateConversationResult.Unauthorized
    }

    private sealed class StartTurnResult {
        data class Success(val snapshot: AppSessionSnapshot) : StartTurnResult()
        data object NotFound : StartTurnResult()
        data object Unauthorized : StartTurnResult()
        data class Failure(val message: String) : StartTurnResult()
    }

    private suspend fun startCloudTurn(
        conversationId: String,
        prompt: String,
        attachments: JSONArray? = null,
    ): StartTurnResult = withContext(Dispatchers.IO) {
        val payload = JSONObject()
            .put("task", prompt)
            .put("executionTarget", activeExecutionTarget)
            .put("model", selectedModel)
            .put("gated", interactiveApprovals)
        if (permissionMode == "plan") {
            payload.put("mode", "plan")
        }
        val hostId = activeDesktopHostId
        if (activeExecutionTarget == "desktop" && !hostId.isNullOrEmpty()) {
            payload.put("desktopHostId", hostId)
            val cwd = activeDesktopCwd
            if (!cwd.isNullOrEmpty()) {
                payload.put("cwd", cwd)
            }
        } else if (activeEnvironmentId.isNotEmpty()) {
            payload.put("environmentId", activeEnvironmentId)
        }
        if (attachments != null && attachments.length() > 0) {
            payload.put("attachments", attachments)
        }
        val body = payload.toString()
        val idemKey = "android-turn-${UUID.randomUUID().toString().lowercase()}"
        val extraHeaders = mapOf("Idempotency-Key" to idemKey)
        for (attempt in 0 until 2) {
            try {
                val token = auth.validAccessToken()
                val resp = authorizedRequest(
                    "POST",
                    "/api/sessions/$conversationId/turn",
                    body,
                    token,
                    35_000,
                    extraHeaders,
                )
                if (resp.status in 200..299) {
                    val snap = AppSessionSnapshot.parseJson(resp.body)
                    if (snap != null) return@withContext StartTurnResult.Success(snap)
                }
                if (resp.status == 404) return@withContext StartTurnResult.NotFound
                if (resp.status == 401) {
                    if (attempt == 0 && runCatching { auth.refreshed() }.isSuccess) continue
                    return@withContext StartTurnResult.Unauthorized
                }
                return@withContext StartTurnResult.Failure(extractErrorMessage(resp.body, resp.status))
            } catch (e: AuthFailure) {
                return@withContext if (e.unauthorized) {
                    StartTurnResult.Unauthorized
                } else {
                    StartTurnResult.Failure(e.message ?: "Authentication error.")
                }
            } catch (_: Exception) {
                return@withContext StartTurnResult.Failure("Could not reach OpenAgents Cloud. Check your connection and try again.")
            }
        }
        StartTurnResult.Unauthorized
    }

    private sealed class StreamOutcome {
        data object Finished : StreamOutcome()
        data object Unauthorized : StreamOutcome()
        data class Dropped(val reason: String?) : StreamOutcome()
    }

    private suspend fun consumeSnapshotStream(
        conversationId: String,
        clientConversationId: String,
        generation: Long,
        differ: AppSessionSnapshotDiffer,
    ): StreamOutcome = withContext(Dispatchers.IO) {
        for (attempt in 0 until 2) {
            var conn: HttpURLConnection? = null
            try {
                val token = auth.validAccessToken()
                val url = URL("$origin/api/sessions/$conversationId/stream")
                conn = (url.openConnection() as HttpURLConnection).apply {
                    requestMethod = "GET"
                    connectTimeout = 20_000
                    readTimeout = 300_000
                    useCaches = false
                    setRequestProperty("Accept", "text/event-stream")
                    setRequestProperty("Accept-Encoding", "identity")
                    setRequestProperty("Cache-Control", "no-cache")
                    setRequestProperty("Authorization", "Bearer $token")
                }
                val status = conn.responseCode
                if (status == 401) {
                    conn.disconnect()
                    if (attempt == 0 && runCatching { auth.refreshed() }.isSuccess) continue
                    return@withContext StreamOutcome.Unauthorized
                }
                if (status !in 200..299) {
                    conn.disconnect()
                    return@withContext StreamOutcome.Dropped("OpenAgents Cloud stream error (HTTP $status).")
                }

                val parser = AppSSEFrameParser()
                val buf = ByteArray(1024)
                conn.inputStream.use { input ->
                    while (isActive && turnGeneration == generation) {
                        val n = input.read(buf)
                        if (n < 0) break
                        if (n == 0) continue
                        val frames = parser.append(buf, n)
                        for (frame in frames) {
                            handleSseFrame(frame, conversationId, clientConversationId, differ)
                            if (differ.isFinished) return@withContext StreamOutcome.Finished
                        }
                    }
                }
                if (isActive && turnGeneration == generation) {
                    parser.finish()?.let { trailing ->
                        handleSseFrame(trailing, conversationId, clientConversationId, differ)
                        if (differ.isFinished) return@withContext StreamOutcome.Finished
                    }
                }
                return@withContext if (turnGeneration != generation) {
                    StreamOutcome.Finished
                } else {
                    StreamOutcome.Dropped(null)
                }
            } catch (_: CancellationException) {
                return@withContext StreamOutcome.Finished
            } catch (e: AuthFailure) {
                return@withContext if (e.unauthorized) {
                    StreamOutcome.Unauthorized
                } else {
                    StreamOutcome.Dropped(e.message)
                }
            } catch (e: Exception) {
                if (turnGeneration != generation) return@withContext StreamOutcome.Finished
                return@withContext StreamOutcome.Dropped(ApiSecurity.friendlyCloudError(e))
            } finally {
                conn?.disconnect()
            }
        }
        StreamOutcome.Unauthorized
    }

    private fun handleSseFrame(
        frame: AppSSEFrame,
        conversationId: String,
        clientConversationId: String,
        differ: AppSessionSnapshotDiffer,
    ) {
        if (frame.event.isNotEmpty() && frame.event != "snapshot") return
        val snap = AppSessionSnapshot.parseJson(frame.data) ?: return
        applySnapshotAndEmit(snap, conversationId, clientConversationId, differ)
    }

    private fun applySnapshotAndEmit(
        snap: AppSessionSnapshot,
        conversationId: String,
        clientConversationId: String,
        differ: AppSessionSnapshotDiffer,
    ) {
        if (snap.cwd.isNotEmpty()) {
            onIdeEvent?.invoke(JSONObject().put("kind", "cwd").put("cwd", snap.cwd))
        }
        snap.stats?.let { stats ->
            onIdeEvent?.invoke(
                JSONObject()
                    .put("kind", "usage")
                    .put(
                        "usage",
                        JSONObject()
                            .put("sessionId", conversationId)
                            .put("model", snap.model.ifEmpty { selectedModel })
                            .put("inputTokens", stats.inputTokens)
                            .put("outputTokens", stats.outputTokens)
                            .put("reasoningTokens", stats.reasoningTokens)
                            .put("cacheReadTokens", stats.cacheReadTokens)
                            .put("cacheWriteTokens", stats.cacheWriteTokens)
                            .put("costUsd", stats.costUsd)
                    )
            )
        }
        snap.pendingPermit?.let { permit ->
            if (!interactiveApprovals && !permit.question) {
                if (approvedTickets.add(permit.ticket)) {
                    scope.launch(Dispatchers.IO) {
                        sendAutoApprove(conversationId, permit.ticket)
                    }
                }
            } else if (emittedPermitTickets.add(permit.ticket)) {
                val resources = JSONArray()
                if (permit.command.isNotEmpty()) resources.put(permit.command)
                onIdeEvent?.invoke(
                    JSONObject()
                        .put("kind", "permission_asked")
                        .put(
                            "request",
                            JSONObject()
                                .put("id", "ticket-${permit.ticket}")
                                .put("sessionId", conversationId)
                                .put("action", permit.kind)
                                .put("resources", resources)
                                .put("message", permit.title.ifEmpty { permit.command })
                        )
                )
            }
        }
        val events = differ.apply(snap)
        for (ev in events) {
            if (clientConversationId.isNotEmpty()) {
                ev.put("conversationId", clientConversationId)
            }
            onAppEvent?.invoke(ev)
        }
    }

    private suspend fun fetchSessionSnapshot(conversationId: String): AppSessionSnapshot? = withContext(Dispatchers.IO) {
        try {
            val token = auth.validAccessToken()
            val resp = authorizedRequest("GET", "/api/sessions/$conversationId/snapshot", null, token, 20_000)
            if (resp.status in 200..299) AppSessionSnapshot.parseJson(resp.body) else null
        } catch (_: Exception) {
            null
        }
    }

    private suspend fun sendStopRequest(conversationId: String) {
        runCatching {
            val token = auth.validAccessToken()
            authorizedRequest("POST", "/api/sessions/$conversationId/stop", "{\"interrupt\":true}", token, 15_000)
        }
    }

    private suspend fun sendAutoApprove(conversationId: String, ticket: Int) {
        runCatching {
            val token = auth.validAccessToken()
            val body = JSONObject()
                .put("answer", true)
                .put("ticket", ticket)
                .put("option", "allow_once")
                .toString()
            authorizedRequest("POST", "/api/sessions/$conversationId/approve", body, token, 15_000)
        }
    }

    // ---- Account Profile Helpers ----

    private sealed class AccountCheckResult {
        data class Verified(val accountId: String, val email: String, val label: String) : AccountCheckResult()
        data object Unauthorized : AccountCheckResult()
        data object Unreachable : AccountCheckResult()
    }

    private suspend fun fetchLiveAccountProfile(): AccountCheckResult = withContext(Dispatchers.IO) {
        try {
            val token = auth.validAccessToken()
            val resp = authorizedRequest("GET", "/api/auth/account", null, token, 15_000)
            if (resp.status == 401 || resp.status == 403) return@withContext AccountCheckResult.Unauthorized
            if (resp.status !in 200..299) return@withContext AccountCheckResult.Unreachable
            val obj = parseJson(resp.body) ?: return@withContext AccountCheckResult.Unreachable
            val loggedIn = obj.optBoolean("logged_in", false)
            val acct = obj.optString("account", "")
            if (!loggedIn || acct.isEmpty()) return@withContext AccountCheckResult.Unauthorized
            val email = obj.optString("email", "").ifEmpty {
                obj.optJSONArray("emails")?.optString(0, "").orEmpty()
            }
            val label = obj.optString("label", "").ifEmpty { email }
            AccountCheckResult.Verified(acct, email, label)
        } catch (e: AuthFailure) {
            if (e.unauthorized) AccountCheckResult.Unauthorized else AccountCheckResult.Unreachable
        } catch (_: Exception) {
            AccountCheckResult.Unreachable
        }
    }

    private suspend fun resolveSignedInProfile(
        fallbackAccount: String,
        fallbackEmail: String,
    ): Triple<String, String, String> {
        val live = fetchLiveAccountProfile()
        if (live is AccountCheckResult.Verified) {
            return Triple(
                live.accountId,
                live.email.ifEmpty { fallbackEmail },
                live.label.ifEmpty { fallbackEmail },
            )
        }
        val acct = fallbackAccount.ifEmpty { auth.currentAccountId }
        return Triple(acct, fallbackEmail, fallbackEmail)
    }

    private fun markSignedIn(accountId: String, email: String, label: String) {
        authVerified = true
        verifiedAccountId = accountId
        verifiedEmail = email
        verifiedLabel = label.ifEmpty { email }
        cachedSyncGrant = null
        auth.updateProfile(verifiedAccountId, verifiedEmail, verifiedLabel)
        emitAuthEvent("signed_in", verifiedAccountId, verifiedEmail, verifiedLabel)
    }

    private fun markSignedOut(clearVault: Boolean) {
        authVerified = false
        verifiedAccountId = ""
        verifiedEmail = ""
        verifiedLabel = ""
        activeConversationId = null
        cachedSyncGrant = null
        if (clearVault) auth.clearVault()
        emitAuthEvent("signed_out", "", "", "")
    }

    private suspend fun clearInvalidSessionAndSignOut() {
        auth.logout()
        markSignedOut(clearVault = true)
    }

    private suspend fun handleAuthExpiredDuringTurn(clientConversationId: String, generation: Long) {
        if (turnGeneration != generation) return
        val payload = JSONObject()
            .put("kind", "ended")
            .put("ending", "auth_required")
            .put("text", "Your session expired. Please log in again.")
        if (clientConversationId.isNotEmpty()) {
            payload.put("conversationId", clientConversationId)
        }
        onAppEvent?.invoke(payload)
        clearInvalidSessionAndSignOut()
    }

    private fun emitTurnErrorIfCurrent(message: String, clientConversationId: String, generation: Long) {
        if (turnGeneration != generation) return
        val payload = JSONObject()
            .put("kind", "ended")
            .put("ending", "error")
            .put("text", message)
        if (clientConversationId.isNotEmpty()) {
            payload.put("conversationId", clientConversationId)
        }
        onAppEvent?.invoke(payload)
    }

    private fun emitAuthEvent(state: String, accountId: String, email: String, label: String) {
        onAppEvent?.invoke(
            JSONObject()
                .put("kind", "auth")
                .put("state", state)
                .put("accountId", accountId)
                .put("email", email)
                .put("label", label)
        )
    }

    private data class RawResponse(val status: Int, val body: String)

    private fun authorizedRequest(
        method: String,
        path: String,
        body: String?,
        accessToken: String,
        timeoutMs: Int,
        extraHeaders: Map<String, String> = emptyMap(),
    ): RawResponse {
        val url = URL("$origin$path")
        val conn = (url.openConnection() as HttpURLConnection).apply {
            requestMethod = method
            connectTimeout = timeoutMs
            readTimeout = timeoutMs
            useCaches = false
            setRequestProperty("Accept", "application/json")
            setRequestProperty("Authorization", "Bearer $accessToken")
            if (body != null) {
                setRequestProperty("Content-Type", "application/json")
            }
            for ((k, v) in extraHeaders) {
                setRequestProperty(k, v)
            }
        }
        try {
            if (body != null && method != "GET" && method != "HEAD") {
                conn.doOutput = true
                conn.outputStream.use { it.write(body.toByteArray(StandardCharsets.UTF_8)) }
            }
            val status = conn.responseCode
            val stream = if (status in 200..299) conn.inputStream else (conn.errorStream ?: conn.inputStream)
            val text = stream?.use { BufferedReader(InputStreamReader(it, StandardCharsets.UTF_8)).readText() } ?: ""
            return RawResponse(status, text)
        } finally {
            conn.disconnect()
        }
    }

    companion object {
        private const val PREFS_NAME = "oa_mobile_session_prefs"
        private const val KEY_SELECTED_MODEL = "OAMobileSelectedModel"
        private const val KEY_INTERACTIVE_APPROVALS = "OAMobileInteractiveApprovals"
        private const val KEY_PERMISSION_MODE = "OAMobilePermissionMode"
        private const val KEY_ACTIVE_ENVIRONMENT = "OAMobileActiveEnvironment"
        private const val KEY_ACTIVE_EXECUTION_TARGET = "OAMobileActiveExecutionTarget"
        private const val KEY_ACTIVE_DESKTOP_HOST = "OAMobileActiveDesktopHost"
        private const val KEY_ACTIVE_DESKTOP_CWD = "OAMobileActiveDesktopCwd"
        private const val KEY_LOCAL_PAIRED_ORIGIN = "OAMobileLocalPairedOrigin"
        private const val KEY_LOCAL_PAIRING_TOKEN = "OAMobileLocalPairingToken"
        private const val VAULT_KEY_LOCAL_PAIRING_TOKEN = "local_pairing_token_v1"
        private const val DEFAULT_CONVEX_URL = "https://convex.openagents.com"
        private const val OAUTH_REDIRECT_URI = "openagents://auth/callback"
        private const val DEFAULT_MODEL_ID = "agent-q/agent-q"

        val ALLOWED_CLOUD_API_PREFIXES: List<String> = listOf(
            "/api/teams",
            "/api/projects",
            "/api/environments",
            "/api/chat/environments/v1",
            "/api/desktop/hosts",
            "/api/desktop/token",
            "/api/desktop/pair",
            "/api/sessions",
            "/api/v1/conversations",
            "/api/sync/promote",
            "/api/mesh",
            "/api/xp/swarm",
            "/api/credits",
            "/api/v1/credits/ledger",
            "/api/v1/chat/completions",
        )

        fun normalizeLocalPairedOrigin(rawOrigin: String): String? {
            val trimmed = rawOrigin.trim().trimEnd('/')
            val validScheme = trimmed.startsWith("http://") || trimmed.startsWith("https://")
            if (!validScheme) return null
            val hostPart = trimmed.substringAfter("://").substringBefore("/")
            if (hostPart.isBlank() || hostPart.any { it.isWhitespace() }) return null
            return trimmed
        }

        fun buildCreateConversationPayload(
            executionTarget: String,
            desktopHostId: String?,
            environmentId: String,
            sourceDevice: String = "android",
        ): JSONObject {
            val normalizedTarget = if (executionTarget == "desktop" && !desktopHostId.isNullOrBlank()) {
                "desktop"
            } else {
                "cloud"
            }
            val bodyObj = JSONObject()
                .put("sourceDevice", sourceDevice)
                .put("executionTarget", normalizedTarget)
            if (normalizedTarget == "desktop" && !desktopHostId.isNullOrBlank()) {
                bodyObj.put("desktopHostId", desktopHostId.trim())
            } else if (environmentId.isNotBlank()) {
                bodyObj.put("environmentId", environmentId.trim())
            }
            return bodyObj
        }

        fun isAllowedCloudApiPath(rawPath: String): Boolean {
            val clean = rawPath.trim()
            if (clean.isEmpty() || clean.contains("..") || clean.contains("//") || clean.any { it.isWhitespace() }) {
                return false
            }
            return ALLOWED_CLOUD_API_PREFIXES.any { prefix ->
                clean == prefix || clean.startsWith("$prefix/") || clean.startsWith("$prefix?")
            }
        }

        val ALLOWED_NEON_MODELS: Set<String> = setOf(
            "agent-q/agent-q",
        )

        private fun parseJson(raw: String): JSONObject? = try {
            val t = raw.trim()
            if (t.isEmpty()) null else JSONObject(t)
        } catch (_: Exception) {
            null
        }

        private fun extractErrorMessage(body: String, status: Int): String {
            val obj = parseJson(body)
            val err = obj?.optString("error", "").orEmpty()
            if (err.isNotEmpty()) return err
            val msg = obj?.optString("message", "").orEmpty()
            if (msg.isNotEmpty()) return msg
            return if (status == 0) {
                "Could not reach OpenAgents Cloud. Check your connection and try again."
            } else {
                "OpenAgents Cloud error (HTTP $status)."
            }
        }
    }
}
