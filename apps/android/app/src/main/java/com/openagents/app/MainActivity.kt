package com.openagents.app

import android.Manifest
import android.annotation.SuppressLint
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.util.Log
import android.view.HapticFeedbackConstants
import android.view.ViewGroup
import android.webkit.ConsoleMessage
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.browser.customtabs.CustomTabsIntent
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.lifecycle.lifecycleScope
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.nio.charset.StandardCharsets

/**
 * OpenAgents Android Host Activity (`com.openagents.app`).
 *
 * Hosts the shared `@effect/ui` mobile SPA (`assets/WebUI/`) inside a pure-black
 * Darklit (`#000000`) Chromium WebView served zero-port from
 * `https://appassets.androidplatform.net/` with full parity to `apps/ios`:
 *   - Bare chat + Gemini 4 Neon Cloud sessions + live Convex sync
 *   - Unified IDE Workbench (Files, Review & Git, Context & Usage,
 *     Tool Approvals, /btw side question, Settings, Command Palette)
 *   - Android Keystore AES-256-GCM WorkOS AppAuth (Magic Auth + Custom Tabs PKCE OAuth)
 *   - Native Share Sheet, Haptics, SpeechRecognizer + TTS Voice, and Deep Links
 */
class MainActivity : ComponentActivity(), AndroidHostActions {
    private lateinit var rootContainer: FrameLayout
    private lateinit var webView: WebView
    private lateinit var authManager: MobileAuthManager
    private lateinit var sessionBridge: MobileCloudSessionBridge
    private lateinit var voiceController: MobileVoiceController
    private lateinit var bridgeHost: MobileBridgeHost
    private lateinit var gameBuilderBridge: GameBuilderBridge

    private var launchingOAuthTab = false
    private var pendingMicrophoneResult: ((Boolean) -> Unit)? = null
    private val microphonePermissionLauncher =
        registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
            val callback = pendingMicrophoneResult
            pendingMicrophoneResult = null
            callback?.invoke(granted)
        }
    private var pendingNotificationResult: ((Boolean) -> Unit)? = null
    private val notificationPermissionLauncher =
        registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
            val callback = pendingNotificationResult
            pendingNotificationResult = null
            callback?.invoke(granted)
        }
    private var pendingCameraForScan: ((Boolean) -> Unit)? = null
    private val cameraPermissionLauncher =
        registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
            val callback = pendingCameraForScan
            pendingCameraForScan = null
            callback?.invoke(granted)
        }
    private var pendingPairScanResult: ((String?, Boolean, String?) -> Unit)? = null
    private val pairScanActivityLauncher =
        registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
            val callback = pendingPairScanResult
            pendingPairScanResult = null
            if (result.resultCode == RESULT_OK) {
                val value = result.data?.getStringExtra(PairCodeScanActivity.EXTRA_SCANNED_VALUE)?.trim()
                callback?.invoke(value, false, if (value.isNullOrEmpty()) "Empty QR code." else null)
            } else {
                val err = result.data?.getStringExtra(PairCodeScanActivity.EXTRA_SCAN_ERROR)
                callback?.invoke(null, err.isNullOrEmpty(), err)
            }
        }
    private var pendingZipImportResult: ((Pair<String, String>?) -> Unit)? = null
    private val zipImportDocumentLauncher =
        registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
            val callback = pendingZipImportResult
            pendingZipImportResult = null
            if (uri == null) {
                callback?.invoke(null)
                return@registerForActivityResult
            }
            val payload = runCatching {
                val bytes = contentResolver.openInputStream(uri)?.use { it.readBytes() }
                if (bytes == null || bytes.isEmpty()) null
                else {
                    val name = uri.lastPathSegment?.substringAfterLast('/')?.ifBlank { "world.e3dworld.zip" }
                        ?: "world.e3dworld.zip"
                    Pair(name, android.util.Base64.encodeToString(bytes, android.util.Base64.NO_WRAP))
                }
            }.getOrNull()
            callback?.invoke(payload)
        }
    private val bridgeAuthToken: String = ByteArray(32).let { bytes ->
        java.security.SecureRandom().nextBytes(bytes)
        PkceHelper.base64UrlEncode(bytes)
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        WindowCompat.setDecorFitsSystemWindows(window, false)
        applyDarklitSystemBars()

        if (BuildConfig.DEBUG) {
            WebView.setWebContentsDebuggingEnabled(true)
        }

        authManager = MobileAuthManager(this)
        sessionBridge = MobileCloudSessionBridge(this, authManager, lifecycleScope)
        voiceController = MobileVoiceController(this)
        bridgeHost = MobileBridgeHost(
            context = this,
            auth = authManager,
            sessionBridge = sessionBridge,
            voice = voiceController,
            scope = lifecycleScope,
            hostActions = this,
        )
        gameBuilderBridge = GameBuilderBridge(
            context = this,
            bridgeAuthToken = bridgeAuthToken,
            currentUrlProvider = { webView.url },
            isDestroyedProvider = { isDestroyed },
            runOnUi = { task -> runOnUiThread(task) },
            evalJs = { script -> evaluateJavaScript(script) },
            pickZipDocument = { onResult ->
                runOnUiThread {
                    if (pendingZipImportResult != null) {
                        onResult(null)
                        return@runOnUiThread
                    }
                    pendingZipImportResult = onResult
                    runCatching {
                        zipImportDocumentLauncher.launch(arrayOf("application/zip", "application/octet-stream"))
                    }.onFailure {
                        pendingZipImportResult = null
                        onResult(null)
                    }
                }
            },
        )

        applyDebugIntentExtras(intent)

        rootContainer = FrameLayout(this).apply {
            setBackgroundColor(DARKLIT_GROUND_COLOR)
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            )
        }

        webView = WebView(this).apply {
            setBackgroundColor(DARKLIT_GROUND_COLOR)
            overScrollMode = WebView.OVER_SCROLL_NEVER
            isVerticalScrollBarEnabled = false
            isHorizontalScrollBarEnabled = false
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT,
            )
            settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = true
                databaseEnabled = true
                mediaPlaybackRequiresUserGesture = false
                allowFileAccess = false
                allowContentAccess = false
                mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
                cacheMode = WebSettings.LOAD_DEFAULT
                useWideViewPort = true
                loadWithOverviewMode = true
                builtInZoomControls = false
                displayZoomControls = false
                setSupportZoom(false)
            }
            addJavascriptInterface(AndroidBridgeJsInterface(), NATIVE_BRIDGE_GLOBAL)
            addJavascriptInterface(gameBuilderBridge.jsInterface, GameBuilderBridge.NATIVE_BRIDGE_GLOBAL)
            webViewClient = createWebViewClient()
            webChromeClient = object : WebChromeClient() {
                override fun onConsoleMessage(consoleMessage: ConsoleMessage): Boolean {
                    if (BuildConfig.DEBUG) {
                        Log.d(
                            TAG,
                            "[JS ${consoleMessage.messageLevel()}] ${consoleMessage.message()} (${consoleMessage.sourceId()}:${consoleMessage.lineNumber()})",
                        )
                    }
                    return super.onConsoleMessage(consoleMessage)
                }
            }
        }

        rootContainer.addView(webView)
        setContentView(rootContainer)

        ViewCompat.setOnApplyWindowInsetsListener(rootContainer) { view, windowInsets ->
            val bars = windowInsets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime(),
            )
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            WindowInsetsCompat.CONSUMED
        }

        onBackPressedDispatcher.addCallback(
            this,
            object : OnBackPressedCallback(true) {
                override fun handleOnBackPressed() {
                    if (webView.canGoBack()) {
                        webView.goBack()
                    } else {
                        isEnabled = false
                        onBackPressedDispatcher.onBackPressed()
                        isEnabled = true
                    }
                }
            },
        )

        bridgeHost.scheduleInitialUpdateCheck()
        webView.loadUrl(ASSET_INDEX_URL)
        handleIncomingIntent(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        applyDebugIntentExtras(intent)
        handleIncomingIntent(intent)
    }

    override fun onResume() {
        super.onResume()
        if (launchingOAuthTab) {
            launchingOAuthTab = false
            // If the user dismissed Custom Tabs without completing callback, settle the pending RPC.
            window.decorView.postDelayed({ sessionBridge.cancelPendingOAuthIfNeeded() }, 600L)
        }
        bridgeHost.syncAppAuthIfUnverified()
        bridgeHost.notifyCreditsRefresh()
    }

    override fun onDestroy() {
        bridgeHost.cancelAllStreams()
        voiceController.teardown()
        webView.destroy()
        super.onDestroy()
    }

    private fun applyDebugIntentExtras(intent: Intent?) {
        if (!BuildConfig.DEBUG || intent == null) return
        if (intent.getBooleanExtra("demo_preview", false)) {
            sessionBridge.demoPreviewEnabled = true
        }
        val token = intent.getStringExtra("debug_bearer_token")?.trim().orEmpty()
        if (token.isNotEmpty()) {
            authManager.debugSetBearerToken(token)
        }
    }

    private fun handleIncomingIntent(intent: Intent?) {
        val data: Uri = intent?.data ?: return
        if (!data.scheme.equals("openagents", ignoreCase = true)) return
        val rawUrl = data.toString()
        if (data.host.equals("auth", ignoreCase = true)) {
            launchingOAuthTab = false
            if (sessionBridge.handleOAuthCallbackUrl(rawUrl)) return
        }
        if (data.host.equals("github", ignoreCase = true)) {
            launchingOAuthTab = false
            bridgeHost.notifyCreditsRefresh()
            return
        }
        if (data.host.equals("gamebuilder", ignoreCase = true)) {
            webView.loadUrl("${ApiSecurity.TRUSTED_WEBUI_ORIGIN}/gamebuilder/index.html")
            return
        }
        bridgeHost.pushEvent("mobile.openDeepLink", JSONObject().put("url", rawUrl))
    }

    private fun buildBootstrapScript(): String {
        val initMeta = JSONObject()
            .put("os", "android")
            .put("appVersion", BuildConfig.VERSION_NAME)
            .put("buildNumber", BuildConfig.VERSION_CODE.toString())
            .put("apiOrigin", BuildConfig.OA_API_ORIGIN)
        sessionBridge.activeConversationId?.takeIf { it.isNotEmpty() }?.let {
            initMeta.put("initialConversationId", it)
        }
        val localStorageKeyB64 = authManager.getOrCreateLocalWebViewDbKeyBase64()
        return buildBootstrapScriptForMeta(initMeta.toString(), bridgeAuthToken, localStorageKeyB64)
    }

    private fun forbiddenResponse(): WebResourceResponse = WebResourceResponse(
        "text/plain",
        "utf-8",
        403,
        "Forbidden",
        mapOf("Cache-Control" to "no-cache"),
        ByteArrayInputStream("Forbidden".toByteArray(StandardCharsets.UTF_8)),
    )

    private fun createWebViewClient(): WebViewClient = object : WebViewClient() {
        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
            val uri = request.url ?: return null
            if (!uri.scheme.equals("https", ignoreCase = true) || !uri.host.equals(ASSET_HOST, ignoreCase = true)) {
                return null
            }
            val rawPath = uri.path ?: "/index.html"
            if (rawPath.startsWith("/api/")) {
                return null
            }
            val reqHeaders = request.requestHeaders ?: emptyMap()
            val fetchDest = reqHeaders.entries
                .firstOrNull { it.key.equals("Sec-Fetch-Dest", ignoreCase = true) }
                ?.value
                ?.trim()
                ?.lowercase()
            if (!request.isForMainFrame && (fetchDest == "iframe" || fetchDest == "frame")) {
                return forbiddenResponse()
            }
            if (!ApiSecurity.isSafeAssetRelativePath(rawPath)) {
                return forbiddenResponse()
            }
            val relPath = rawPath.removePrefix("/").ifEmpty { "index.html" }
            if (relPath == BOOTSTRAP_SCRIPT_REL_PATH) {
                if (!ApiSecurity.isTrustedBootstrapScriptRequest(reqHeaders)) {
                    return forbiddenResponse()
                }
                val jsBytes = buildBootstrapScript().toByteArray(StandardCharsets.UTF_8)
                return WebResourceResponse(
                    "application/javascript",
                    "utf-8",
                    200,
                    "OK",
                    mapOf("Cache-Control" to "no-store"),
                    ByteArrayInputStream(jsBytes),
                )
            }
            return openBundledAsset(relPath)
                ?: (if (relPath == "gamebuilder" || relPath.startsWith("gamebuilder/")) openBundledAsset("gamebuilder/index.html") else null)
                ?: openBundledAsset("index.html")
        }

        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            val uri = request.url ?: return true
            val scheme = (uri.scheme ?: "").lowercase()
            if (request.isForMainFrame && scheme == "https" && uri.host.equals(ASSET_HOST, ignoreCase = true)) {
                return false
            }
            if (request.isForMainFrame && (scheme == "https" || scheme == "http")) {
                openExternalUrl(uri.toString())
                return true
            }
            return true
        }
    }

    private fun openBundledAsset(relPath: String): WebResourceResponse? {
        val assetPath = "WebUI/$relPath"
        return try {
            val stream = assets.open(assetPath)
            val mime = mimeTypeForPath(relPath)
            val data = if (relPath == "index.html" || relPath == "gamebuilder/index.html") {
                val html = stream.use { it.readBytes().toString(StandardCharsets.UTF_8) }
                val injected = injectBootstrapIntoHtml(html)
                ByteArrayInputStream(injected.toByteArray(StandardCharsets.UTF_8))
            } else {
                stream
            }
            WebResourceResponse(
                mime,
                "utf-8",
                200,
                "OK",
                mapOf(
                    "Cache-Control" to "no-cache",
                ),
                data,
            )
        } catch (_: Exception) {
            null
        }
    }

    // ---- AndroidHostActions ----

    override fun evaluateJavaScript(script: String) {
        runOnUiThread {
            if (!isDestroyed) {
                webView.evaluateJavascript(script, null)
            }
        }
    }

    /**
     * Darklit is the only theme: system bars are always `#000000` with light icons.
     * Called at launch and again on every theme message from the WebUI.
     */
    override fun applyDarklitSystemBars() {
        runOnUiThread {
            window.statusBarColor = DARKLIT_GROUND_COLOR
            window.navigationBarColor = DARKLIT_GROUND_COLOR
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                window.isStatusBarContrastEnforced = false
                window.isNavigationBarContrastEnforced = false
            }
            window.decorView.setBackgroundColor(DARKLIT_GROUND_COLOR)
            WindowInsetsControllerCompat(window, window.decorView).apply {
                isAppearanceLightStatusBars = false
                isAppearanceLightNavigationBars = false
            }
        }
    }

    /** Asks for the microphone at run time (required on Android 6+), then reports the answer. */
    override fun ensureMicrophonePermission(onResult: (Boolean) -> Unit) {
        runOnUiThread {
            val granted = checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
            if (granted) {
                onResult(true)
                return@runOnUiThread
            }
            if (pendingMicrophoneResult != null) {
                onResult(false)
                return@runOnUiThread
            }
            pendingMicrophoneResult = onResult
            try {
                microphonePermissionLauncher.launch(Manifest.permission.RECORD_AUDIO)
            } catch (_: Exception) {
                pendingMicrophoneResult = null
                onResult(false)
            }
        }
    }

    override fun performHaptic(style: String) {
        runOnUiThread {
            val feedback = when (style) {
                "medium" -> HapticFeedbackConstants.LONG_PRESS
                "selection" -> HapticFeedbackConstants.CLOCK_TICK
                else -> HapticFeedbackConstants.KEYBOARD_TAP
            }
            webView.performHapticFeedback(feedback)
            try {
                val ms = when (style) {
                    "medium" -> 22L
                    "selection" -> 8L
                    else -> 12L
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    val vm = getSystemService(VibratorManager::class.java)
                    vm?.defaultVibrator?.vibrate(VibrationEffect.createOneShot(ms, VibrationEffect.DEFAULT_AMPLITUDE))
                } else {
                    @Suppress("DEPRECATION")
                    val v = getSystemService(VIBRATOR_SERVICE) as? Vibrator
                    v?.vibrate(VibrationEffect.createOneShot(ms, VibrationEffect.DEFAULT_AMPLITUDE))
                }
            } catch (_: Exception) {
                // Haptic feedback via View is sufficient when vibrator permission/hw is absent.
            }
        }
    }

    override fun openExternalUrl(url: String) {
        runOnUiThread {
            runCatching {
                val uri = Uri.parse(url)
                CustomTabsIntent.Builder().setShowTitle(true).build().launchUrl(this, uri)
            }.onFailure {
                runCatching {
                    startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
                }
            }
        }
    }

    override fun openOAuthUrl(url: String) {
        runOnUiThread {
            launchingOAuthTab = true
            openExternalUrl(url)
        }
    }

    override fun shareText(text: String) {
        runOnUiThread {
            val send = Intent(Intent.ACTION_SEND).apply {
                type = "text/plain"
                putExtra(Intent.EXTRA_TEXT, text)
            }
            startActivity(Intent.createChooser(send, "Share from OpenAgents"))
        }
    }

    override fun notificationPermissionStatus(): String {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            return "authorized"
        }
        return if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) {
            "authorized"
        } else {
            "denied"
        }
    }

    override fun ensureNotificationPermission(onResult: (Boolean) -> Unit) {
        runOnUiThread {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
                onResult(true)
                return@runOnUiThread
            }
            val granted = checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
            if (granted) {
                onResult(true)
                return@runOnUiThread
            }
            if (pendingNotificationResult != null) {
                onResult(false)
                return@runOnUiThread
            }
            pendingNotificationResult = onResult
            try {
                notificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
            } catch (_: Exception) {
                pendingNotificationResult = null
                onResult(false)
            }
        }
    }

    override fun scanPairQr(onResult: (value: String?, cancelled: Boolean, error: String?) -> Unit) {
        runOnUiThread {
            if (pendingPairScanResult != null) {
                onResult(null, true, null)
                return@runOnUiThread
            }
            val launchScanner = {
                pendingPairScanResult = onResult
                try {
                    pairScanActivityLauncher.launch(Intent(this, PairCodeScanActivity::class.java))
                } catch (e: Exception) {
                    pendingPairScanResult = null
                    onResult(null, false, e.message ?: "Could not open QR scanner.")
                }
            }
            if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                launchScanner()
                return@runOnUiThread
            }
            pendingCameraForScan = { granted ->
                if (granted) {
                    launchScanner()
                } else {
                    onResult(null, false, "Camera permission denied.")
                }
            }
            try {
                cameraPermissionLauncher.launch(Manifest.permission.CAMERA)
            } catch (_: Exception) {
                pendingCameraForScan = null
                onResult(null, false, "Camera permission denied.")
            }
        }
    }

    inner class AndroidBridgeJsInterface {
        @JavascriptInterface
        fun postMessage(authToken: String, jsonEnvelope: String) {
            if (!PkceHelper.constantTimeEquals(authToken, bridgeAuthToken)) return
            runOnUiThread {
                if (!isDestroyed && ApiSecurity.isTrustedWebUiUrl(webView.url)) {
                    bridgeHost.handleIncomingMobileJson(jsonEnvelope)
                }
            }
        }

        @JavascriptInterface
        fun postAppMessage(authToken: String, jsonPayload: String) {
            if (!PkceHelper.constantTimeEquals(authToken, bridgeAuthToken)) return
            runOnUiThread {
                if (!isDestroyed && ApiSecurity.isTrustedWebUiUrl(webView.url)) {
                    bridgeHost.handleIncomingAppJson(jsonPayload)
                }
            }
        }
    }

    companion object {
        private const val TAG = "OpenAgentsAndroid"
        private const val DARKLIT_GROUND_COLOR = DarklitTokens.VOID
        private const val ASSET_HOST = ApiSecurity.TRUSTED_WEBUI_HOST
        private const val ASSET_INDEX_URL = "${ApiSecurity.TRUSTED_WEBUI_ORIGIN}/index.html"
        private const val NATIVE_BRIDGE_GLOBAL = "__oaAndroidNativeBridge"
        private const val BOOTSTRAP_SCRIPT_REL_PATH = "__oa_android_bootstrap.js"
        private const val BOOTSTRAP_SCRIPT_TAG = "<script src=\"/$BOOTSTRAP_SCRIPT_REL_PATH\"></script>"

        /**
         * Injects synchronous `/__oa_android_bootstrap.js` into `<head>` after any `<meta>` CSP tag
         * and before ES module scripts execute, mirroring WKWebView's `.atDocumentStart` WKUserScript
         * while remaining strictly compatible with `script-src 'self'`.
         */
        fun injectBootstrapIntoHtml(html: String): String {
            if (html.contains("/$BOOTSTRAP_SCRIPT_REL_PATH")) return html
            val headCloseIdx = html.indexOf("</head>", ignoreCase = true)
            val firstScriptIdx = html.indexOf("<script", ignoreCase = true)
            val insertAt = when {
                firstScriptIdx >= 0 && (headCloseIdx < 0 || firstScriptIdx < headCloseIdx) -> firstScriptIdx
                headCloseIdx >= 0 -> headCloseIdx
                else -> -1
            }
            return if (insertAt >= 0) {
                html.substring(0, insertAt) + BOOTSTRAP_SCRIPT_TAG + html.substring(insertAt)
            } else {
                val headIdx = html.indexOf("<head>", ignoreCase = true)
                if (headIdx >= 0) {
                    val afterHead = headIdx + "<head>".length
                    html.substring(0, afterHead) + BOOTSTRAP_SCRIPT_TAG + html.substring(afterHead)
                } else {
                    BOOTSTRAP_SCRIPT_TAG + html
                }
            }
        }

        fun buildBootstrapScriptForMeta(
            initJson: String,
            bridgeToken: String,
            localStorageKeyB64: String? = null,
        ): String {
            val cleanLocalKey = localStorageKeyB64?.trim()?.takeIf {
                it.isNotEmpty() && it.matches(Regex("^[A-Za-z0-9+/=_-]+$"))
            }
            val localKeyLine = if (cleanLocalKey != null) {
                "  window.__OA_LOCAL_STORAGE_KEY_B64__ = \"$cleanLocalKey\";\n"
            } else {
                ""
            }
            return """
            (function() {
              if (window.__OA_ANDROID_BOOTSTRAPPED__ === true) return;
              window.__OA_ANDROID_BOOTSTRAPPED__ = true;
            ${localKeyLine}              var nativeBridge = window.$NATIVE_BRIDGE_GLOBAL;
              try { delete window.$NATIVE_BRIDGE_GLOBAL; } catch (_) {}
              var bridgeToken = "$bridgeToken";
              if (nativeBridge) {
                Object.defineProperty(window, "__oaAndroidBridge", {
                  configurable: false,
                  enumerable: false,
                  writable: false,
                  value: Object.freeze({
                    postMessage: function(jsonStr) {
                      if (typeof nativeBridge.postMessage === "function") {
                        nativeBridge.postMessage(bridgeToken, String(jsonStr));
                      }
                    },
                    postAppMessage: function(jsonStr) {
                      if (typeof nativeBridge.postAppMessage === "function") {
                        nativeBridge.postAppMessage(bridgeToken, String(jsonStr));
                      }
                    }
                  })
                });
              }
              window.__OA_MOBILE_INIT__ = $initJson;
              window.__oaDesktopPostMessage = function(payload) {
                try {
                  if (window.__oaAndroidBridge && typeof window.__oaAndroidBridge.postAppMessage === "function") {
                    window.__oaAndroidBridge.postAppMessage(JSON.stringify(payload));
                  }
                } catch (_) {}
              };
            })();
            ${GameBuilderBridge.buildInjectionScript(bridgeToken)}
        """.trimIndent()
        }

        fun mimeTypeForPath(path: String): String {
            val ext = path.substringAfterLast('.', "").lowercase()
            return when (ext) {
                "html", "htm" -> "text/html"
                "js", "mjs" -> "application/javascript"
                "css" -> "text/css"
                "json" -> "application/json"
                "svg" -> "image/svg+xml"
                "png" -> "image/png"
                "jpg", "jpeg" -> "image/jpeg"
                "webp" -> "image/webp"
                "woff2" -> "font/woff2"
                "woff" -> "font/woff"
                "ttf" -> "font/ttf"
                "ico" -> "image/x-icon"
                "glb" -> "model/gltf-binary"
                "gltf" -> "model/gltf+json"
                "zip" -> "application/zip"
                "wav" -> "audio/wav"
                "mp3" -> "audio/mpeg"
                "ogg" -> "audio/ogg"
                else -> "application/octet-stream"
            }
        }
    }
}
