package com.openagents.app

import android.annotation.SuppressLint
import android.content.Intent
import android.graphics.Bitmap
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
 * Institute Noir (`#09090a`) OLED Chromium WebView served zero-port from
 * `https://appassets.androidplatform.net/` with full parity to `apps/openagents-ios`:
 *   - Bare chat + Gemini 4 Neon Cloud sessions + live Convex sync
 *   - Unified IDE Workbench (Files, Review & Git, Cloud PTY Terminal, Context & Usage,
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

    private var launchingOAuthTab = false

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        WindowCompat.setDecorFitsSystemWindows(window, false)
        window.statusBarColor = Color.TRANSPARENT
        window.navigationBarColor = Color.TRANSPARENT
        WindowInsetsControllerCompat(window, window.decorView).apply {
            isAppearanceLightStatusBars = false
            isAppearanceLightNavigationBars = false
        }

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

        applyDebugIntentExtras(intent)

        rootContainer = FrameLayout(this).apply {
            setBackgroundColor(SURFACE_NOIR_COLOR)
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            )
        }

        webView = WebView(this).apply {
            setBackgroundColor(SURFACE_NOIR_COLOR)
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
            addJavascriptInterface(AndroidBridgeJsInterface(), "__oaAndroidBridge")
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
        bridgeHost.syncBareAuthIfUnverified()
        bridgeHost.notifyCreditsRefresh(autoClaim = false)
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
            bridgeHost.notifyCreditsRefresh(autoClaim = true)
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
        val initJson = initMeta.toString()
        return """
            (function() {
              window.__OA_MOBILE_INIT__ = $initJson;
              window.__oaDesktopPostMessage = function(payload) {
                try {
                  if (window.__oaAndroidBridge && typeof window.__oaAndroidBridge.postBareMessage === "function") {
                    window.__oaAndroidBridge.postBareMessage(JSON.stringify(payload));
                  }
                } catch (_) {}
              };
              function applyAttrs() {
                if (document.documentElement) {
                  document.documentElement.setAttribute("data-desktop-os", "android");
                  document.documentElement.setAttribute("data-mobile-os", "android");
                  document.documentElement.setAttribute("data-theme", "dark");
                }
              }
              applyAttrs();
              document.addEventListener("DOMContentLoaded", applyAttrs, { once: true });
              function reportErr(msg) {
                try {
                  if (window.__oaAndroidBridge && typeof window.__oaAndroidBridge.postMessage === "function") {
                    window.__oaAndroidBridge.postMessage(JSON.stringify({
                      v: 1,
                      id: "jserr_" + Date.now(),
                      method: "app.logError",
                      params: { message: String(msg || "Unknown error") }
                    }));
                  }
                } catch (_) {}
              }
              window.addEventListener("error", function(ev) {
                reportErr(ev && (ev.message || (ev.error && ev.error.stack)) || "Window error");
              });
              window.addEventListener("unhandledrejection", function(ev) {
                var r = ev && ev.reason;
                reportErr((r && (r.stack || r.message)) || String(r || "Unhandled rejection"));
              });
            })();
        """.trimIndent()
    }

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
            if (!ApiSecurity.isSafeAssetRelativePath(rawPath)) {
                return WebResourceResponse(
                    "text/plain",
                    "utf-8",
                    403,
                    "Forbidden",
                    mapOf("Cache-Control" to "no-cache"),
                    ByteArrayInputStream("Forbidden".toByteArray(StandardCharsets.UTF_8)),
                )
            }
            val relPath = rawPath.removePrefix("/").ifEmpty { "index.html" }
            return openBundledAsset(relPath) ?: openBundledAsset("index.html")
        }

        override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
            super.onPageStarted(view, url, favicon)
            view.evaluateJavascript(buildBootstrapScript(), null)
        }

        override fun onPageFinished(view: WebView, url: String?) {
            super.onPageFinished(view, url)
            view.evaluateJavascript(buildBootstrapScript(), null)
        }

        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            val uri = request.url ?: return false
            val scheme = (uri.scheme ?: "").lowercase()
            if (scheme == "https" && uri.host.equals(ASSET_HOST, ignoreCase = true)) {
                return false
            }
            if (scheme == "https" || scheme == "http") {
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
            val data = if (relPath == "index.html") {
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
                    "Access-Control-Allow-Origin" to "*",
                ),
                data,
            )
        } catch (_: Exception) {
            null
        }
    }

    /**
     * Injects `__OA_MOBILE_INIT__` and `__oaDesktopPostMessage` directly into `<head>` before any
     * ES module executes, mirroring WKWebView's `.atDocumentStart` WKUserScript.
     */
    private fun injectBootstrapIntoHtml(html: String): String {
        val scriptTag = "<script>${buildBootstrapScript()}</script>"
        val headIdx = html.indexOf("<head>", ignoreCase = true)
        return if (headIdx >= 0) {
            val insertAt = headIdx + "<head>".length
            html.substring(0, insertAt) + scriptTag + html.substring(insertAt)
        } else {
            scriptTag + html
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

    inner class AndroidBridgeJsInterface {
        @JavascriptInterface
        fun postMessage(jsonEnvelope: String) {
            bridgeHost.handleIncomingMobileJson(jsonEnvelope)
        }

        @JavascriptInterface
        fun postBareMessage(jsonPayload: String) {
            bridgeHost.handleIncomingBareJson(jsonPayload)
        }
    }

    companion object {
        private const val TAG = "OpenAgentsAndroid"
        private const val SURFACE_NOIR_COLOR = 0xFF09090A.toInt()
        private const val ASSET_HOST = "appassets.androidplatform.net"
        private const val ASSET_INDEX_URL = "https://$ASSET_HOST/index.html"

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
                else -> "application/octet-stream"
            }
        }
    }
}
