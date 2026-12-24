package com.openagents.psioniccode

import android.annotation.SuppressLint
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.FrameLayout
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.OnBackPressedCallback
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.webkit.ScriptHandler
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.ByteArrayInputStream
import java.io.File
import java.io.FileInputStream
import java.net.URI

/**
 * Fullscreen Arcade/Darklit `#030303` Android host serving `assets/WebUI/` over HTTPS
 * `https://appassets.psionic.openagents.com/` via `WebViewAssetLoader` (zero `file://` origins),
 * gated on every asset load by `#authority` Coax `PmcNativeBridge.admitSchemePath`.
 */
class MainActivity : AppCompatActivity() {
    private lateinit var webView: WebView
    lateinit var bridgeHost: MobileBridgeHost
        private set
    lateinit var serverLink: ServerLinkManager
        private set
    lateinit var otaSupervisor: OtaSupervisor
        private set
    private var docStartScriptHandler: ScriptHandler? = null
    private var activeDeliveryMode: String = "embedded"
    private var hasCompletedInitialResume: Boolean = false
    @Volatile
    private var lastBackgroundOtaPollElapsedMs: Long = 0L

    @SuppressLint("SetJavaScriptEnabled", "RequiresFeature")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val voidColor = Color.rgb(3, 3, 3)
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.dark(voidColor),
            navigationBarStyle = SystemBarStyle.dark(voidColor)
        )
        WindowCompat.setDecorFitsSystemWindows(window, false)
        WindowInsetsControllerCompat(window, window.decorView).apply {
            isAppearanceLightStatusBars = false
            isAppearanceLightNavigationBars = false
        }

        val vault = KeystoreHostVault.getInstance(applicationContext)
        if (shouldClearVaultOnBoot(intent)) {
            vault.clearAll()
        }

        val (entryUrl, deliveryMode) = resolveEntryUrl(intent)
        activeDeliveryMode = deliveryMode
        val initialDeepLink = extractDeepLinkUri(intent)
        val initialSessionUri = initialDeepLink?.takeIf { MobileBridgeHost.isSessionDeepLinkUri(it) }
        val initialPairUri = initialDeepLink?.takeUnless { MobileBridgeHost.isSessionDeepLinkUri(it) }

        val clearOta = BuildConfig.DEBUG && (
            intent?.getStringExtra(EXTRA_CLEAR_OTA_ON_BOOT) == "1" ||
                intent?.getBooleanExtra(EXTRA_CLEAR_OTA_ON_BOOT, false) == true
            )
        val debugWatchdogMs = if (BuildConfig.DEBUG) {
            val raw = intent?.getLongExtra(EXTRA_OTA_WATCHDOG_MS, -1L)?.takeIf { it >= 50L }
                ?: intent?.getStringExtra(EXTRA_OTA_WATCHDOG_MS)?.toLongOrNull()?.takeIf { it >= 50L }
            raw ?: OtaSupervisor.DEFAULT_WATCHDOG_MS
        } else {
            OtaSupervisor.DEFAULT_WATCHDOG_MS
        }
        val debugTestPubkey = if (BuildConfig.DEBUG) {
            intent?.getStringExtra(EXTRA_OTA_TEST_PUBKEY_HEX)
                ?.let { OtaSupervisor.decodeHex(it) }
                ?.takeIf { it.size == 32 }
        } else {
            null
        }
        val initialFeedUrl = if (BuildConfig.DEBUG) {
            intent?.getStringExtra(EXTRA_OTA_FEED_URL)?.trim()?.takeIf { it.isNotEmpty() }
        } else {
            OtaSupervisor.DEFAULT_PRODUCTION_FEED_URL
        }
        val otaChannel = if (BuildConfig.DEBUG) {
            intent?.getStringExtra(EXTRA_OTA_CHANNEL)?.trim()?.takeIf { it.isNotEmpty() }
                ?: OtaSupervisor.DEFAULT_CHANNEL
        } else {
            OtaSupervisor.DEFAULT_CHANNEL
        }

        otaSupervisor = OtaSupervisor(
            embeddedSource = AssetManagerEmbeddedWebBundleSource(assets),
            storageRoot = File(filesDir, "PsionicOTA"),
            watchdogMs = debugWatchdogMs,
            overrideTestPubkey32 = debugTestPubkey,
            clearOnBoot = clearOta,
            initialFeedUrl = initialFeedUrl,
            channel = otaChannel,
            defaultFeedUrl = if (BuildConfig.DEBUG) null else OtaSupervisor.DEFAULT_PRODUCTION_FEED_URL
        )
        if (deliveryMode == "embedded") {
            otaSupervisor.selectAndArmBootSlot()
        }

        serverLink = ServerLinkManager(vault = vault, context = applicationContext)
        bridgeHost = MobileBridgeHost(
            serverLink = serverLink,
            appVersion = BuildConfig.VERSION_NAME,
            buildNumber = BuildConfig.VERSION_CODE.toString(),
            initialDelivery = deliveryMode,
            initialPairUri = initialPairUri,
            initialSessionUri = initialSessionUri,
            otaSupervisor = otaSupervisor,
            onReloadWebUI = { reloadEmbeddedSlot() },
            pendingSharesDir = PendingShareQueueStore.defaultQueueDir(applicationContext)
        )
        otaSupervisor.onReloadFallbackRequired = {
            runOnUiThread {
                if (!isFinishing && !isDestroyed) {
                    reloadEmbeddedSlot()
                }
            }
        }
        if (deliveryMode == "embedded") {
            otaSupervisor.onBootInteractiveConfirmed = {
                triggerBackgroundOtaCheckIfEligible(respectCooldown = false)
            }
        }

        val assetLoader = WebViewAssetLoader.Builder()
            .setDomain(APP_ASSETS_DOMAIN)
            .setHttpAllowed(false)
            .addPathHandler("/") { rawPath -> serveGuardedWebAsset(rawPath) }
            .build()

        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
        val wv = WebView(this).apply {
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
            setBackgroundColor(voidColor)
            overScrollMode = View.OVER_SCROLL_NEVER
            isVerticalScrollBarEnabled = false
            isHorizontalScrollBarEnabled = false

            settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = true
                allowFileAccess = false
                allowContentAccess = false
                mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
                mediaPlaybackRequiresUserGesture = false
                cacheMode = WebSettings.LOAD_NO_CACHE
                setSupportZoom(false)
                builtInZoomControls = false
                displayZoomControls = false
            }

            webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(
                    view: WebView,
                    request: WebResourceRequest
                ): WebResourceResponse? = assetLoader.shouldInterceptRequest(request.url)

                override fun shouldOverrideUrlLoading(
                    view: WebView,
                    request: WebResourceRequest
                ): Boolean {
                    val url = request.url ?: return false
                    val scheme = (url.scheme ?: "").lowercase()
                    if (scheme == "psioniccode" || scheme == "openagents") {
                        bridgeHost.forwardIncomingDeepLink(url.toString())
                        return true
                    }
                    val host = (url.host ?: "").lowercase()
                    if (scheme == "https" && host == APP_ASSETS_DOMAIN) {
                        return false
                    }
                    if (BuildConfig.DEBUG) {
                        val origin = if (url.port > 0) "$scheme://$host:${url.port}" else "$scheme://$host"
                        if (PmcNativeBridge.admitDevOrigin(true, origin)) {
                            return false
                        }
                    }
                    return true
                }
            }

            addJavascriptInterface(bridgeHost, MobileBridgeHost.CHANNEL_NAME)
        }

        installInitSnapshotScript(wv)
        bridgeHost.voiceHost.onKeepScreenOnChanged = { keepOn ->
            runOnUiThread {
                if (!isFinishing && !isDestroyed) {
                    if (keepOn) {
                        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                    } else {
                        window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                    }
                }
            }
        }
        bridgeHost.attach(this, wv)
        webView = wv

        val rootContainer = FrameLayout(this).apply {
            setBackgroundColor(voidColor)
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
            addView(wv)
        }
        setContentView(rootContainer)

        ViewCompat.setOnApplyWindowInsetsListener(rootContainer) { view, insets ->
            val sysBars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
            )
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
            val bottomInset = maxOf(sysBars.bottom, ime.bottom)
            if (view.paddingLeft != sysBars.left ||
                view.paddingTop != sysBars.top ||
                view.paddingRight != sysBars.right ||
                view.paddingBottom != bottomInset
            ) {
                view.setPadding(sysBars.left, sysBars.top, sysBars.right, bottomInset)
            }
            WindowInsetsCompat.CONSUMED
        }

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (webView.canGoBack()) {
                    webView.goBack()
                } else {
                    isEnabled = false
                    onBackPressedDispatcher.onBackPressed()
                }
            }
        })

        wv.loadUrl(entryUrl)
        handleIncomingShareIntentIfPresent(intent)
    }

    override fun onResume() {
        super.onResume()
        if (hasCompletedInitialResume) {
            triggerBackgroundOtaCheckIfEligible(respectCooldown = true)
        } else {
            hasCompletedInitialResume = true
        }
    }

    override fun onStop() {
        window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        if (::bridgeHost.isInitialized) {
            bridgeHost.onHostStopped()
        }
        super.onStop()
    }

    private fun triggerBackgroundOtaCheckIfEligible(respectCooldown: Boolean) {
        if (activeDeliveryMode != "embedded" || !::otaSupervisor.isInitialized) return
        if (otaSupervisor.statusSnapshot().feedUrl == null) return
        val nowMs = android.os.SystemClock.elapsedRealtime()
        if (respectCooldown &&
            lastBackgroundOtaPollElapsedMs > 0L &&
            (nowMs - lastBackgroundOtaPollElapsedMs) < OTA_FOREGROUND_POLL_COOLDOWN_MS
        ) {
            return
        }
        lastBackgroundOtaPollElapsedMs = nowMs
        CoroutineScope(Dispatchers.IO).launch {
            runCatching { otaSupervisor.checkAndStage() }
        }
    }

    private fun reloadEmbeddedSlot() {
        if (!::webView.isInitialized) return
        bridgeHost.resetInteractiveBeforeReload()
        webView.clearCache(false)
        installInitSnapshotScript(webView)
        webView.loadUrl("https://$APP_ASSETS_DOMAIN/index.html")
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        extractDeepLinkUri(intent)?.let { uri ->
            bridgeHost.forwardIncomingDeepLink(uri)
            installInitSnapshotScript(webView)
        }
        handleIncomingShareIntentIfPresent(intent)
    }

    private fun handleIncomingShareIntentIfPresent(intent: Intent?) {
        if (intent == null) return
        val action = intent.action ?: return
        if (action != Intent.ACTION_SEND && action != Intent.ACTION_SEND_MULTIPLE) return

        val sharedText = intent.getStringExtra(Intent.EXTRA_TEXT)?.trim().orEmpty()
        val uris = ArrayList<Uri>()
        if (action == Intent.ACTION_SEND) {
            @Suppress("DEPRECATION")
            val single = intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM)
            if (single != null) uris.add(single)
        } else {
            @Suppress("DEPRECATION")
            val multi = intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM)
            if (multi != null) uris.addAll(multi)
        }
        val clip = intent.clipData
        if (clip != null) {
            for (i in 0 until clip.itemCount) {
                val u = clip.getItemAt(i)?.uri
                if (u != null && !uris.contains(u)) uris.add(u)
            }
        }

        val rawBytesExtra = intent.getByteArrayExtra(EXTRA_TEST_SHARE_IMAGE_BYTES)
        val rawFileNameExtra = intent.getStringExtra(EXTRA_TEST_SHARE_FILE_NAME) ?: "shared.jpg"

        intent.action = Intent.ACTION_MAIN

        lifecycleScope.launch {
            val normalized = withContext(Dispatchers.IO) {
                val items = ArrayList<PickedAttachmentRecord>()
                if (rawBytesExtra != null && rawBytesExtra.isNotEmpty()) {
                    AttachmentMediaNormalizer.normalizeFileBytes(rawBytesExtra, rawFileNameExtra)?.let {
                        items.add(it)
                    }
                }
                for (uri in uris.take(8)) {
                    MediaPickerFragment.readAndNormalizeUri(applicationContext, uri)?.let {
                        items.add(it)
                    }
                }
                items
            }
            if (sharedText.isEmpty() && normalized.isEmpty()) return@launch
            val dialog = ShareIntentSheetDialog().apply {
                this.serverLink = this@MainActivity.serverLink
                this.sharedText = sharedText
                this.sharedAttachments = normalized
                this.onFinished = { deliveredOnline ->
                    if (!deliveredOnline) {
                        this@MainActivity.bridgeHost.notifyPendingShareQueued()
                    }
                }
            }
            dialog.show(supportFragmentManager, "psionic_share_sheet")
        }
    }

    override fun onDestroy() {
        docStartScriptHandler?.remove()
        docStartScriptHandler = null
        if (::bridgeHost.isInitialized) {
            bridgeHost.detach()
        }
        if (::otaSupervisor.isInitialized) {
            otaSupervisor.shutdown()
        }
        if (::serverLink.isInitialized) {
            serverLink.shutdown()
        }
        if (::webView.isInitialized) {
            webView.removeJavascriptInterface(MobileBridgeHost.CHANNEL_NAME)
            webView.destroy()
        }
        super.onDestroy()
    }

    @SuppressLint("RequiresFeature")
    private fun installInitSnapshotScript(wv: WebView) {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) return
        docStartScriptHandler?.remove()
        val snapJson = bridgeHost.makeInitSnapshot().toString()
        val allowedOrigins = mutableSetOf("https://$APP_ASSETS_DOMAIN")
        if (BuildConfig.DEBUG) {
            allowedOrigins.add("http://127.0.0.1:5184")
            allowedOrigins.add("http://localhost:5184")
            allowedOrigins.add("http://10.0.2.2:5184")
        }
        docStartScriptHandler = WebViewCompat.addDocumentStartJavaScript(
            wv,
            "window.__PSIONIC_MOBILE_INIT__ = $snapJson;",
            allowedOrigins
        )
    }

    private fun serveGuardedWebAsset(rawPath: String): WebResourceResponse {
        var relPath = rawPath.trimStart('/')
        if (relPath.isEmpty()) {
            relPath = "index.html"
        }
        if (!PmcNativeBridge.admitSchemePath(APP_ASSETS_DOMAIN, relPath)) {
            return errorResponse(403, "Forbidden", "Forbidden")
        }

        val slotDir = if (::otaSupervisor.isInitialized) otaSupervisor.currentSlotDirectory() else null
        if (slotDir != null) {
            val slotPrefix = slotDir.canonicalPath + File.separator
            val candidate = File(slotDir, relPath)
            if (!candidate.canonicalPath.startsWith(slotPrefix)) {
                return errorResponse(403, "Forbidden", "Forbidden")
            }
            val resolvedFile = when {
                candidate.isFile -> candidate
                !relPath.substringAfterLast('/').contains('.') -> File(slotDir, "index.html")
                else -> return errorResponse(404, "Not Found", "Not Found")
            }
            if (resolvedFile.isFile) {
                return try {
                    val ext = resolvedFile.extension.lowercase()
                    val mime = mimeTypeForExt(ext)
                    val charset = if (isTextMime(mime)) "UTF-8" else null
                    WebResourceResponse(
                        mime,
                        charset,
                        200,
                        "OK",
                        mapOf(
                            "Cache-Control" to "no-store, no-cache, must-revalidate",
                            "Access-Control-Allow-Origin" to "https://$APP_ASSETS_DOMAIN"
                        ),
                        FileInputStream(resolvedFile)
                    )
                } catch (_: Exception) {
                    errorResponse(404, "Not Found", "Not Found")
                }
            }
        }

        val resolvedAssetPath = if (assetExists("WebUI/$relPath")) {
            "WebUI/$relPath"
        } else if (!relPath.substringAfterLast('/').contains('.')) {
            "WebUI/index.html"
        } else {
            return errorResponse(404, "Not Found", "Not Found")
        }

        return try {
            val stream = assets.open(resolvedAssetPath)
            val ext = resolvedAssetPath.substringAfterLast('.', "").lowercase()
            val mime = mimeTypeForExt(ext)
            val charset = if (isTextMime(mime)) "UTF-8" else null
            WebResourceResponse(
                mime,
                charset,
                200,
                "OK",
                mapOf(
                    "Cache-Control" to "no-cache",
                    "Access-Control-Allow-Origin" to "https://$APP_ASSETS_DOMAIN"
                ),
                stream
            )
        } catch (_: Exception) {
            errorResponse(404, "Not Found", "Not Found")
        }
    }

    private fun assetExists(assetPath: String): Boolean =
        try {
            assets.open(assetPath).use { true }
        } catch (_: Exception) {
            false
        }

    private fun errorResponse(status: Int, reason: String, body: String): WebResourceResponse =
        WebResourceResponse(
            "text/plain",
            "UTF-8",
            status,
            reason,
            mapOf("Cache-Control" to "no-cache"),
            ByteArrayInputStream(body.toByteArray(Charsets.UTF_8))
        )

    private fun resolveEntryUrl(intent: Intent?): Pair<String, String> {
        if (BuildConfig.DEBUG) {
            val rawDev = intent?.getStringExtra(EXTRA_DEV_HMR_URL)
                ?: System.getenv(EXTRA_DEV_HMR_URL)
            if (!rawDev.isNullOrBlank()) {
                val parsed = runCatching { URI(rawDev.trim()) }.getOrNull()
                val scheme = parsed?.scheme
                val host = parsed?.host
                if (!scheme.isNullOrEmpty() && !host.isNullOrEmpty()) {
                    val origin = if (parsed.port > 0) "$scheme://$host:${parsed.port}" else "$scheme://$host"
                    if (PmcNativeBridge.admitDevOrigin(true, origin)) {
                        return rawDev.trim() to "hmr"
                    }
                }
            }
        }
        return "https://$APP_ASSETS_DOMAIN/index.html" to "embedded"
    }

    private fun extractDeepLinkUri(intent: Intent?): String? {
        if (intent == null) return null
        val sessionExtra = intent.getStringExtra(EXTRA_INITIAL_SESSION_URI)?.trim()
        if (!sessionExtra.isNullOrEmpty()) return sessionExtra
        val extra = intent.getStringExtra(EXTRA_INITIAL_PAIR_URI)?.trim()
        if (!extra.isNullOrEmpty()) return extra
        if (Intent.ACTION_VIEW == intent.action) {
            val data: Uri? = intent.data
            val str = data?.toString()?.trim()
            if (!str.isNullOrEmpty()) return str
        }
        return null
    }

    private fun shouldClearVaultOnBoot(intent: Intent?): Boolean {
        if (intent == null) return false
        return intent.getStringExtra(EXTRA_CLEAR_KEYCHAIN_ON_BOOT) == "1" ||
            intent.getBooleanExtra(EXTRA_CLEAR_KEYCHAIN_ON_BOOT, false)
    }

    companion object {
        const val APP_ASSETS_DOMAIN = "appassets.psionic.openagents.com"
        const val EXTRA_INITIAL_PAIR_URI = "PSIONIC_INITIAL_PAIR_URI"
        const val EXTRA_INITIAL_SESSION_URI = "PSIONIC_INITIAL_SESSION_URI"
        const val EXTRA_CLEAR_KEYCHAIN_ON_BOOT = "PSIONIC_CLEAR_KEYCHAIN_ON_BOOT"
        const val EXTRA_CLEAR_OTA_ON_BOOT = "PSIONIC_CLEAR_OTA_ON_BOOT"
        const val EXTRA_DEV_HMR_URL = "PSIONIC_DEV_HMR_URL"
        const val EXTRA_OTA_FEED_URL = "PSIONIC_OTA_FEED_URL"
        const val EXTRA_OTA_CHANNEL = "PSIONIC_OTA_CHANNEL"
        const val EXTRA_OTA_WATCHDOG_MS = "PSIONIC_OTA_WATCHDOG_MS"
        const val EXTRA_OTA_TEST_PUBKEY_HEX = "PSIONIC_OTA_TEST_PUBKEY_HEX"
        private const val OTA_FOREGROUND_POLL_COOLDOWN_MS = 60_000L
        const val EXTRA_TEST_SHARE_IMAGE_BYTES = "PSIONIC_TEST_SHARE_IMAGE_BYTES"
        const val EXTRA_TEST_SHARE_FILE_NAME = "PSIONIC_TEST_SHARE_FILE_NAME"

        private fun isTextMime(mime: String): Boolean =
            mime.startsWith("text/") ||
                mime == "application/javascript" ||
                mime == "application/json" ||
                mime == "image/svg+xml"

        private fun mimeTypeForExt(ext: String): String = when (ext) {
            "html", "htm" -> "text/html"
            "js", "mjs" -> "application/javascript"
            "css" -> "text/css"
            "json" -> "application/json"
            "woff2" -> "font/woff2"
            "otf" -> "font/otf"
            "svg" -> "image/svg+xml"
            "png" -> "image/png"
            "webp" -> "image/webp"
            else -> "application/octet-stream"
        }
    }
}
