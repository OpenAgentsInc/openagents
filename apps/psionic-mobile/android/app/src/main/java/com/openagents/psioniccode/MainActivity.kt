package com.openagents.psioniccode

import android.annotation.SuppressLint
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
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
import java.io.InputStream
import java.net.URI
import java.nio.ByteBuffer

/**
 * Fullscreen Arcade/Darklit `#030303` Android host serving `assets/WebUI/` over HTTPS
 * `https://appassets.psionic.openagents.com/` via `WebViewAssetLoader` (zero `file://` origins),
 * gated on every asset load by `#authority` Coax `PmcNativeBridge.admitSchemePath`.
 */
class MainActivity : AppCompatActivity() {
    private var webView: WebView? = null
    private lateinit var rootContainer: FrameLayout
    private var resolvedEntryUrl: String = "https://$APP_ASSETS_DOMAIN/index.html"
    var rootPairController: PureGpuPairHost.SessionController? = null
        private set
    var rootZeratulController: PureGpuZeratulHost.SessionController? = null
        private set
    val isWebWorkbenchMounted: Boolean
        get() = webView != null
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
    private var ranDebugShmSelfTest: Boolean = false
    private var thermalPowerManager: PowerManager? = null
    private var thermalStatusListener: PowerManager.OnThermalStatusChangedListener? = null

    @SuppressLint("SetJavaScriptEnabled", "RequiresFeature")
    override fun onCreate(savedInstanceState: Bundle?) {
        val onCreateStartNs = System.nanoTime()
        super.onCreate(savedInstanceState)

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val pm = getSystemService(PowerManager::class.java)
            if (pm != null) {
                val mapThermal: (Int) -> Int = { st ->
                    when (st) {
                        PowerManager.THERMAL_STATUS_NONE -> 0
                        PowerManager.THERMAL_STATUS_LIGHT,
                        PowerManager.THERMAL_STATUS_MODERATE -> 1
                        PowerManager.THERMAL_STATUS_SEVERE -> 2
                        else -> 3
                    }
                }
                PmcNativeBridge.zealotSetThermalState(mapThermal(pm.currentThermalStatus))
                val listener = PowerManager.OnThermalStatusChangedListener { status ->
                    PmcNativeBridge.zealotSetThermalState(mapThermal(status))
                }
                runCatching { pm.addThermalStatusListener(listener) }
                thermalPowerManager = pm
                thermalStatusListener = listener
            }
        }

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
        resolvedEntryUrl = entryUrl

        rootContainer = FrameLayout(this).apply {
            setBackgroundColor(voidColor)
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        }
        setContentView(rootContainer)

        ViewCompat.setOnApplyWindowInsetsListener(rootContainer) { view, insets ->
            val sysBars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
            )
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
            val zCtrl = rootZeratulController
            if (zCtrl != null && webView == null) {
                val dpr = resources.displayMetrics.density.coerceAtLeast(1f)
                val imePt = maxOf(0, ime.bottom - sysBars.bottom) / dpr
                zCtrl.workbenchView.simulateKeyboardHeightPt(imePt)
                if (view.paddingLeft != sysBars.left ||
                    view.paddingTop != sysBars.top ||
                    view.paddingRight != sysBars.right ||
                    view.paddingBottom != sysBars.bottom
                ) {
                    view.setPadding(sysBars.left, sysBars.top, sysBars.right, sysBars.bottom)
                }
            } else {
                val bottomInset = maxOf(sysBars.bottom, ime.bottom)
                if (view.paddingLeft != sysBars.left ||
                    view.paddingTop != sysBars.top ||
                    view.paddingRight != sysBars.right ||
                    view.paddingBottom != bottomInset
                ) {
                    view.setPadding(sysBars.left, sysBars.top, sysBars.right, bottomInset)
                }
            }
            WindowInsetsCompat.CONSUMED
        }

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                val wv = webView
                if (wv != null && wv.canGoBack()) {
                    wv.goBack()
                } else {
                    isEnabled = false
                    onBackPressedDispatcher.onBackPressed()
                }
            }
        })

        val forcePureGpuPair = intent?.getStringExtra(EXTRA_PURE_GPU_PAIR) == "1" ||
            intent?.getBooleanExtra(EXTRA_PURE_GPU_PAIR, false) == true
        val forcePureGpuZeratul = intent?.getStringExtra(EXTRA_FORCE_PURE_GPU_ZERATUL) == "1" ||
            intent?.getBooleanExtra(EXTRA_FORCE_PURE_GPU_ZERATUL, false) == true
        val pureGpuPairUri = if (BuildConfig.DEBUG) {
            intent?.getStringExtra(EXTRA_PURE_GPU_ZERATUL_PAIR_URI)?.trim()?.takeIf { it.isNotEmpty() }
        } else null
        val demoWorkbench = BuildConfig.DEBUG && (
            intent?.getStringExtra(EXTRA_ZERATUL_DEMO_WORKBENCH) == "1" ||
                intent?.getBooleanExtra(EXTRA_ZERATUL_DEMO_WORKBENCH, false) == true
            )
        val hasOtaOrDebugExtras = intent?.hasExtra(EXTRA_OTA_WATCHDOG_MS) == true ||
            intent?.hasExtra(EXTRA_OTA_TEST_PUBKEY_HEX) == true ||
            intent?.hasExtra(EXTRA_OTA_FEED_URL) == true ||
            intent?.getBooleanExtra(EXTRA_DEBUG_SHM_SELFTEST, false) == true
        val isShareAction = intent?.action == Intent.ACTION_SEND ||
            intent?.action == Intent.ACTION_SEND_MULTIPLE
        val forceWebView = intent?.getStringExtra(EXTRA_FORCE_WEBVIEW) == "1" ||
            intent?.getBooleanExtra(EXTRA_FORCE_WEBVIEW, false) == true ||
            hasOtaOrDebugExtras ||
            isShareAction ||
            deliveryMode == "hmr"
        val hasExistingHost = vault.loadHosts().isNotEmpty()
        val hasCloudVault = !vault.loadCloudVaultJson().isNullOrBlank()
        val parsedVoiceLaunch = VoiceQuickTileService.parseVoiceUri(initialDeepLink)
        val hasDeepLink = !parsedVoiceLaunch.isVoice && !initialDeepLink.isNullOrEmpty()

        val perfBenchRequested = PureGpuMobilePerfBench.isEnabled(intent)
        if (perfBenchRequested) {
            mountPureGpuRootZeratul(demoWorkbench = false)
            PureGpuMobilePerfBench.runOnMountedActivity(this, onCreateStartNs)
        } else if (parsedVoiceLaunch.isVoice) {
            mountPureGpuRootZeratul(demoWorkbench = demoWorkbench)
            if (parsedVoiceLaunch.autostart) {
                rootZeratulController?.triggerVoiceAutostart(callMode = parsedVoiceLaunch.callMode)
            }
        } else if (pureGpuPairUri != null) {
            lifecycleScope.launch {
                runCatching { serverLink.redeemPair(pureGpuPairUri, "Psionic Android") }
                if (!isFinishing && !isDestroyed) {
                    mountPureGpuRootZeratul(demoWorkbench = demoWorkbench)
                }
            }
        } else if (forcePureGpuZeratul || (!forceWebView && hasExistingHost && !hasDeepLink && !forcePureGpuPair)) {
            mountPureGpuRootZeratul(demoWorkbench = demoWorkbench)
        } else if (forcePureGpuPair || (!forceWebView && !hasExistingHost && !hasCloudVault && !hasDeepLink)) {
            mountPureGpuRootPair()
        } else {
            ensureWebWorkbench(entryUrl)
            handleIncomingShareIntentIfPresent(intent)
        }
    }

    private fun mountPureGpuRootPair(replacingCurrent: Boolean = false) {
        if (replacingCurrent) {
            rootZeratulController?.let { z ->
                rootContainer.removeView(z.workbenchView)
                z.close()
                rootZeratulController = null
            }
        }
        if (rootPairController != null || webView != null) return
        val mockLanJson = if (BuildConfig.DEBUG) intent?.getStringExtra(EXTRA_MOCK_LAN_JSON) else null
        rootPairController = PureGpuPairHost().mountRootPair(
            activity = this,
            rootContainer = rootContainer,
            serverLink = serverLink,
            mockLanJson = mockLanJson,
            onPairCompleted = { _ ->
                runOnUiThread {
                    if (!isFinishing && !isDestroyed) {
                        mountPureGpuRootZeratul(demoWorkbench = false)
                    }
                }
            }
        )
    }

    private fun mountPureGpuRootZeratul(demoWorkbench: Boolean = false) {
        if (rootZeratulController != null || webView != null) return
        rootPairController?.let { p ->
            rootContainer.removeView(p.sceneHost)
            p.shutdown()
            rootPairController = null
        }
        rootZeratulController = PureGpuZeratulHost().mountRootZeratul(
            activity = this,
            rootContainer = rootContainer,
            serverLink = serverLink,
            demoWorkbench = demoWorkbench,
            onRequirePairRoot = {
                runOnUiThread {
                    if (!isFinishing && !isDestroyed) {
                        mountPureGpuRootPair(replacingCurrent = true)
                    }
                }
            },
            onOpenClassicWeb = {
                runOnUiThread {
                    if (!isFinishing && !isDestroyed) {
                        ensureWebWorkbench(resolvedEntryUrl)
                    }
                }
            }
        )
    }

    @SuppressLint("SetJavaScriptEnabled", "RequiresFeature")
    fun ensureWebWorkbench(urlToLoad: String = resolvedEntryUrl): WebView {
        webView?.let { return it }
        rootPairController?.let { p ->
            rootContainer.removeView(p.sceneHost)
            p.shutdown()
            rootPairController = null
        }
        rootZeratulController?.let { z ->
            rootContainer.removeView(z.workbenchView)
            z.close()
            rootZeratulController = null
        }

        val voidColor = Color.rgb(3, 3, 3)
        val assetLoader = WebViewAssetLoader.Builder()
            .setDomain(APP_ASSETS_DOMAIN)
            .setHttpAllowed(false)
            .addPathHandler("/__shm/") { rawSlotPath ->
                serveShmBinarySlot(rawSlotPath, activeInterceptUri.get())
            }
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
                ): WebResourceResponse? {
                    activeInterceptUri.set(request.url)
                    return try {
                        assetLoader.shouldInterceptRequest(request.url)
                    } finally {
                        activeInterceptUri.remove()
                    }
                }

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

                override fun onPageFinished(view: WebView?, url: String?) {
                    super.onPageFinished(view, url)
                    if (BuildConfig.DEBUG &&
                        !ranDebugShmSelfTest &&
                        view != null &&
                        intent?.getBooleanExtra(EXTRA_DEBUG_SHM_SELFTEST, false) == true
                    ) {
                        ranDebugShmSelfTest = true
                        runDebugShmWebViewSelfTest(view)
                    }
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

        val oldPair = rootPairController
        rootPairController = null
        if (oldPair != null) {
            rootContainer.removeView(oldPair.sceneHost)
            oldPair.shutdown()
        }

        rootContainer.addView(wv, 0)
        wv.loadUrl(urlToLoad)
        return wv
    }

    override fun onStart() {
        super.onStart()
        rootPairController?.onStart()
        rootZeratulController?.onStart()
        if (::bridgeHost.isInitialized) {
            bridgeHost.onHostStarted()
        }
    }

    override fun onResume() {
        super.onResume()
        rootPairController?.onResume()
        if (hasCompletedInitialResume) {
            triggerBackgroundOtaCheckIfEligible(respectCooldown = true)
        } else {
            hasCompletedInitialResume = true
        }
    }

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<out String>,
        grantResults: IntArray
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == PureGpuPairHost.CAMERA_PERM_REQUEST_CODE) {
            val granted = grantResults.isNotEmpty() && grantResults[0] == PackageManager.PERMISSION_GRANTED
            rootPairController?.onCameraPermissionResult(granted)
            PureGpuPairHost.dispatchCameraPermissionResult(granted)
        }
    }

    override fun onStop() {
        rootPairController?.onStop()
        rootZeratulController?.onStop()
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
        val wv = webView ?: return
        bridgeHost.resetInteractiveBeforeReload()
        wv.clearCache(false)
        installInitSnapshotScript(wv)
        wv.loadUrl("https://$APP_ASSETS_DOMAIN/index.html")
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        extractDeepLinkUri(intent)?.let { uri ->
            val voiceRoute = VoiceQuickTileService.parseVoiceUri(uri)
            if (voiceRoute.isVoice) {
                if (rootZeratulController == null) {
                    mountPureGpuRootZeratul(demoWorkbench = false)
                }
                if (voiceRoute.autostart) {
                    rootZeratulController?.triggerVoiceAutostart(callMode = voiceRoute.callMode)
                }
                return@let
            }
            val wv = ensureWebWorkbench(resolvedEntryUrl)
            bridgeHost.forwardIncomingDeepLink(uri)
            installInitSnapshotScript(wv)
        }
        if (intent.action == Intent.ACTION_SEND || intent.action == Intent.ACTION_SEND_MULTIPLE) {
            ensureWebWorkbench(resolvedEntryUrl)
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
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val pm = thermalPowerManager
            val listener = thermalStatusListener
            if (pm != null && listener != null) {
                runCatching { pm.removeThermalStatusListener(listener) }
            }
            thermalPowerManager = null
            thermalStatusListener = null
        }
        docStartScriptHandler?.remove()
        docStartScriptHandler = null
        rootZeratulController?.close()
        rootZeratulController = null
        rootPairController?.shutdown()
        rootPairController = null
        if (::bridgeHost.isInitialized) {
            bridgeHost.detach()
        }
        if (::otaSupervisor.isInitialized) {
            otaSupervisor.shutdown()
        }
        if (::serverLink.isInitialized) {
            serverLink.shutdown()
        }
        webView?.let { wv ->
            wv.removeJavascriptInterface(MobileBridgeHost.CHANNEL_NAME)
            wv.destroy()
        }
        webView = null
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

    private fun errorResponse(
        status: Int,
        reason: String,
        body: String,
        extraHeaders: Map<String, String> = emptyMap()
    ): WebResourceResponse =
        WebResourceResponse(
            "text/plain",
            "UTF-8",
            status,
            reason,
            mapOf(
                "Cache-Control" to "no-cache",
                "Access-Control-Allow-Origin" to "https://$APP_ASSETS_DOMAIN",
                "Access-Control-Expose-Headers" to "X-Coalesce-Shm-Gen, X-Coalesce-Shm-Dtype, X-Coalesce-Shm-Flags, X-Coalesce-Shm-Dim0, X-Coalesce-Shm-Dim1"
            ) + extraHeaders,
            ByteArrayInputStream(body.toByteArray(Charsets.UTF_8))
        )

    private fun serveShmBinarySlot(rawSlotPath: String, requestUri: Uri?): WebResourceResponse {
        val rawEncodedPath = requestUri?.encodedPath?.lowercase() ?: ""
        val rawEncodedQuery = requestUri?.encodedQuery?.lowercase() ?: ""
        if (rawEncodedPath.contains("%00") ||
            rawEncodedQuery.contains("%00") ||
            rawEncodedPath.startsWith("/__shm//") ||
            rawSlotPath.indexOf('\u0000') >= 0
        ) {
            return errorResponse(400, "Bad Request", "Bad Slot ID")
        }
        val slotId = if (rawSlotPath.startsWith("/")) rawSlotPath.substring(1) else rawSlotPath
        if (slotId.isEmpty() || slotId.length > 64 || slotId.startsWith("/")) {
            return errorResponse(400, "Bad Request", "Bad Slot ID")
        }

        val genParams = requestUri?.getQueryParameters("gen") ?: emptyList()
        if (genParams.size > 1) {
            return errorResponse(400, "Bad Request", "Duplicate Generation")
        }
        val expectedGen = if (genParams.isEmpty()) {
            0L
        } else {
            val rawGen = genParams[0]
            if (rawGen.isEmpty() || !rawGen.all { it in '0'..'9' }) {
                return errorResponse(400, "Bad Request", "Bad Generation")
            }
            val parsed = rawGen.toULongOrNull()
                ?: return errorResponse(400, "Bad Request", "Bad Generation")
            parsed.toLong()
        }
        val framedParam = requestUri?.getQueryParameter("framed")?.trim()?.lowercase()
        val includeHeader = framedParam == "1" || framedParam == "true"

        val result = PmcNativeBridge.readShmSlot(
            slotId = slotId,
            expectedGen = expectedGen,
            includeHeader = includeHeader
        )
        if (result.status == 409) {
            return errorResponse(
                409,
                "Conflict",
                "Conflict",
                mapOf("X-Coalesce-Shm-Gen" to java.lang.Long.toUnsignedString(result.activeGen))
            )
        }
        if (result.status == 404) {
            return errorResponse(404, "Not Found", "Not Found")
        }
        if (result.status != 200 || result.directBuffer == null) {
            return errorResponse(
                if (result.status in 400..599) result.status else 400,
                "Bad Request",
                "Bad Request"
            )
        }

        val buf = result.directBuffer.duplicate()
        buf.rewind()
        val stream = DirectByteBufferInputStream(buf)
        return WebResourceResponse(
            "application/octet-stream",
            null,
            200,
            "OK",
            mapOf(
                "Cache-Control" to "no-store, no-cache, must-revalidate",
                "Access-Control-Allow-Origin" to "https://$APP_ASSETS_DOMAIN",
                "Access-Control-Expose-Headers" to "X-Coalesce-Shm-Gen, X-Coalesce-Shm-Dtype, X-Coalesce-Shm-Flags, X-Coalesce-Shm-Dim0, X-Coalesce-Shm-Dim1",
                "X-Coalesce-Shm-Gen" to java.lang.Long.toUnsignedString(result.activeGen),
                "X-Coalesce-Shm-Dtype" to result.dtype.toString(),
                "X-Coalesce-Shm-Flags" to result.flags.toString(),
                "X-Coalesce-Shm-Dim0" to result.dim0.toString(),
                "X-Coalesce-Shm-Dim1" to result.dim1.toString()
            ),
            stream
        )
    }

    private class DirectByteBufferInputStream(private val buffer: ByteBuffer) : InputStream() {
        override fun read(): Int = if (buffer.hasRemaining()) buffer.get().toInt() and 0xFF else -1

        override fun read(b: ByteArray, off: Int, len: Int): Int {
            if (!buffer.hasRemaining()) return -1
            val count = minOf(len, buffer.remaining())
            buffer.get(b, off, count)
            return count
        }

        override fun available(): Int = buffer.remaining()
    }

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

    private fun runDebugShmWebViewSelfTest(wv: WebView) {
        PmcNativeBridge.clearShmSlots()
        val g1 = PmcNativeBridge.putShmFloat32Slot("e2e.shm.probe", floatArrayOf(1.25f, -2.5f, 4.75f, 8.0f))
        val jsGen1 = """
            (async () => {
              const r = await fetch("https://$APP_ASSETS_DOMAIN/__shm/e2e.shm.probe?gen=$g1");
              const buf = await r.arrayBuffer();
              const vals = Array.from(new Float32Array(buf));
              return r.status + "|" + (r.headers.get("X-Coalesce-Shm-Gen") || "") + "|" + buf.byteLength + "|" + vals.join(",");
            })()
        """.trimIndent()
        wv.evaluateJavascript(
            """
            window.__oaShmProbeResult = "pending";
            $jsGen1.then((v) => { window.__oaShmProbeResult = v; }).catch((e) => { window.__oaShmProbeResult = "err:" + String(e); });
            """.trimIndent(),
            null
        )
        wv.postDelayed(object : Runnable {
            var polls = 0
            override fun run() {
                wv.evaluateJavascript("window.__oaShmProbeResult") { raw1 ->
                    val clean1 = raw1?.trim('"') ?: "null"
                    if (clean1 == "pending" && polls++ < 25) {
                        wv.postDelayed(this, 100L)
                        return@evaluateJavascript
                    }
                    val g2 = PmcNativeBridge.putShmFloat32Slot("e2e.shm.probe", floatArrayOf(9f, 8f, 7f, 6f))
                    wv.evaluateJavascript(
                        """
                        window.__oaShmStaleResult = "pending";
                        fetch("https://$APP_ASSETS_DOMAIN/__shm/e2e.shm.probe?gen=$g1")
                          .then((r) => { window.__oaShmStaleResult = r.status + "|" + (r.headers.get("X-Coalesce-Shm-Gen") || ""); })
                          .catch((e) => { window.__oaShmStaleResult = "err:" + String(e); });
                        """.trimIndent(),
                        null
                    )
                    wv.postDelayed(object : Runnable {
                        var polls2 = 0
                        override fun run() {
                            wv.evaluateJavascript("window.__oaShmStaleResult") { raw2 ->
                                val clean2 = raw2?.trim('"') ?: "null"
                                if (clean2 == "pending" && polls2++ < 25) {
                                    wv.postDelayed(this, 100L)
                                    return@evaluateJavascript
                                }
                                android.util.Log.i(
                                    "CoalesceShmE2E",
                                    "GEN1=$clean1 GEN2=$g2 STALE=$clean2"
                                )
                            }
                        }
                    }, 100L)
                }
            }
        }, 100L)
    }

    companion object {
        const val APP_ASSETS_DOMAIN = "appassets.psionic.openagents.com"
        const val CSHM_MAGIC = "CSHM"
        const val CSHM_MAX_SLOT_BYTES = 67_108_864
        private val activeInterceptUri = ThreadLocal<Uri?>()
        const val EXTRA_INITIAL_PAIR_URI = "PSIONIC_INITIAL_PAIR_URI"
        const val EXTRA_INITIAL_SESSION_URI = "PSIONIC_INITIAL_SESSION_URI"
        const val EXTRA_CLEAR_KEYCHAIN_ON_BOOT = "PSIONIC_CLEAR_KEYCHAIN_ON_BOOT"
        const val EXTRA_CLEAR_OTA_ON_BOOT = "PSIONIC_CLEAR_OTA_ON_BOOT"
        const val EXTRA_PURE_GPU_PAIR = "PSIONIC_PURE_GPU_PAIR"
        const val EXTRA_FORCE_PURE_GPU_ZERATUL = "PSIONIC_FORCE_PURE_GPU_ZERATUL"
        const val EXTRA_PURE_GPU_ZERATUL_PAIR_URI = "PSIONIC_PURE_GPU_ZERATUL_PAIR_URI"
        const val EXTRA_ZERATUL_DEMO_WORKBENCH = "PSIONIC_ZERATUL_DEMO_WORKBENCH"
        const val EXTRA_FORCE_WEBVIEW = "PSIONIC_FORCE_WEBVIEW"
        const val EXTRA_MOCK_LAN_JSON = "PSIONIC_MOCK_LAN_JSON"
        const val EXTRA_DEV_HMR_URL = "PSIONIC_DEV_HMR_URL"
        const val EXTRA_OTA_FEED_URL = "PSIONIC_OTA_FEED_URL"
        const val EXTRA_OTA_CHANNEL = "PSIONIC_OTA_CHANNEL"
        const val EXTRA_OTA_WATCHDOG_MS = "PSIONIC_OTA_WATCHDOG_MS"
        const val EXTRA_OTA_TEST_PUBKEY_HEX = "PSIONIC_OTA_TEST_PUBKEY_HEX"
        private const val OTA_FOREGROUND_POLL_COOLDOWN_MS = 60_000L
        const val EXTRA_TEST_SHARE_IMAGE_BYTES = "PSIONIC_TEST_SHARE_IMAGE_BYTES"
        const val EXTRA_TEST_SHARE_FILE_NAME = "PSIONIC_TEST_SHARE_FILE_NAME"
        const val EXTRA_DEBUG_SHM_SELFTEST = "oa_debug_shm_selftest"
        const val EXTRA_PERF_BENCH = "PSIONIC_MOBILE_PERF_BENCH"
        const val EXTRA_PERF_BENCH_OUT = "PSIONIC_MOBILE_PERF_OUT"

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
            "wgsl" -> "text/wgsl"
            "woff2" -> "font/woff2"
            "otf" -> "font/otf"
            "svg" -> "image/svg+xml"
            "png" -> "image/png"
            "webp" -> "image/webp"
            else -> "application/octet-stream"
        }
    }
}
