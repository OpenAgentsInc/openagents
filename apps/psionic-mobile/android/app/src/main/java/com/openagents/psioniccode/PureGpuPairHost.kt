package com.openagents.psioniccode

import android.Manifest
import android.app.Dialog
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.net.Uri
import android.os.Build
import android.os.SystemClock
import android.provider.Settings
import android.view.HapticFeedbackConstants
import android.view.ViewGroup
import android.view.Window
import android.widget.FrameLayout
import androidx.appcompat.app.AppCompatActivity
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.lifecycleScope
import com.google.zxing.BarcodeFormat
import com.google.zxing.BinaryBitmap
import com.google.zxing.DecodeHintType
import com.google.zxing.InvertedLuminanceSource
import com.google.zxing.MultiFormatReader
import com.google.zxing.PlanarYUVLuminanceSource
import com.google.zxing.common.HybridBinarizer
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.Executors
import kotlin.math.max

/**
 * Pure-GPU 3D Slab Pair Host for Android (`#15079`, `SPEC.md` §2.4 & §3.2).
 *
 * Powers both:
 * 1. Zero-WebView cold-boot unpaired root pairing (`mountRootPair` in `MainActivity`,
 *    `0` `WebView` / `sandboxed_process` processes until pairing completes).
 * 2. Modal `"Pair new Mac"` (`openModalPair` wired to `"pair.openNative"` in `MobileBridgeHost`).
 */
class PureGpuPairHost {
    companion object {
        const val PAIR_COMMAND_TEXT = "psi pair"
        const val CAMERA_PERM_REQUEST_CODE = 4401

        @Volatile
        private var activeModalController: SessionController? = null

        fun dispatchCameraPermissionResult(granted: Boolean) {
            activeModalController?.onCameraPermissionResult(granted)
        }
    }

    class SessionController(
        private val activity: FragmentActivity,
        val isModal: Boolean,
        private val serverLink: ServerLinkManager,
        private val mockLanJson: String? = null,
        private val onPairCompleted: (JSONObject) -> Unit,
        private val onCancelModal: (() -> Unit)? = null
    ) {
        private val reducedMotion: Boolean = runCatching {
            Settings.Global.getFloat(
                activity.contentResolver,
                Settings.Global.ANIMATOR_DURATION_SCALE,
                1f
            ) == 0f
        }.getOrDefault(false)

        val pairSession = CoalesceUi3dNative.PairSession(isModal = isModal, reducedMotion = reducedMotion)
        val sceneHost = CoalesceSceneHost(activity)

        private var pendingRawInput: String = ""
        private var lanBaseOrigin: String? = null
        private var discoveredHosts: List<DiscoveredLanHostRecord> = emptyList()
        private var activeJob: Job? = null
        private var cameraProvider: ProcessCameraProvider? = null
        private val cameraExecutor = Executors.newSingleThreadExecutor()
        private var yuvScratch = ByteArray(0)
        private var rgbaRowScratch = ByteArray(0)
        @Volatile
        private var lastQrDecodeMs: Long = 0L
        @Volatile
        private var didScanQr: Boolean = false
        @Volatile
        private var closed: Boolean = false

        init {
            sceneHost.reducedMotion = reducedMotion
            sceneHost.pairSession = pairSession
            sceneHost.onSceneAction = { action -> handleSceneAction(action) }
            sceneHost.onSubmitInputText = { text -> submitPairInput(text) }
            sceneHost.stepAndSyncImmediate(1f / 120f)
        }

        private fun syncOverlayAndStep(
            mode: Int = pairSession.mode,
            statusError: String? = sceneHost.overlayModel.statusError,
            statusBusy: String? = sceneHost.overlayModel.statusBusy,
            confirmHostName: String = sceneHost.overlayModel.confirmHostName,
            confirmAuthority: String = sceneHost.overlayModel.confirmAuthority,
            confirmCode: String? = sceneHost.overlayModel.confirmCode,
            hasCameraFeed: Boolean = sceneHost.overlayModel.hasCameraFeed
        ) {
            if (closed) return
            sceneHost.overlayModel = sceneHost.overlayModel.copy(
                statusError = statusError,
                statusBusy = statusBusy,
                confirmHostName = confirmHostName,
                confirmAuthority = confirmAuthority,
                confirmCode = confirmCode,
                lanHosts = discoveredHosts,
                hasCameraFeed = hasCameraFeed
            )
            pairSession.setModeAndFlags(
                mode = mode,
                inputFocused = sceneHost.inputAirlock.hasFocus(),
                hasCameraFrame = hasCameraFeed,
                lanCount = discoveredHosts.size,
                reducedMotion = reducedMotion
            )
            sceneHost.stepAndSyncImmediate(1f / 120f)
            sceneHost.wakeRenderLoop()
        }

        fun handleSceneAction(action: Int) {
            if (closed) return
            when (action) {
                CoalesceUi3dNative.PAIR_ACT_COPY_CMD -> {
                    copyPairCommand()
                }
                CoalesceUi3dNative.PAIR_ACT_OPEN_SCANNER -> {
                    sceneHost.hideKeyboard()
                    openQrScanner()
                }
                CoalesceUi3dNative.PAIR_ACT_SUBMIT_INPUT -> {
                    sceneHost.hideKeyboard()
                    submitPairInput(sceneHost.inputAirlock.text?.toString().orEmpty())
                }
                CoalesceUi3dNative.PAIR_ACT_DISCOVER_LAN -> {
                    sceneHost.hideKeyboard()
                    discoverLanHosts()
                }
                CoalesceUi3dNative.PAIR_ACT_CANCEL_SUBMODE -> {
                    stopCameraScanner()
                    pendingRawInput = ""
                    lanBaseOrigin = null
                    sceneHost.inputAirlock.hint = "Paste pair link"
                    syncOverlayAndStep(
                        mode = CoalesceUi3dNative.PAIR_MODE_HOME,
                        statusError = null,
                        statusBusy = null
                    )
                }
                CoalesceUi3dNative.PAIR_ACT_CANCEL_MODAL -> {
                    stopCameraScanner()
                    sceneHost.hideKeyboard()
                    onCancelModal?.invoke()
                }
                CoalesceUi3dNative.PAIR_ACT_REDEEM_PAIR -> {
                    redeemPendingPair()
                }
                else -> {
                    if (action in CoalesceUi3dNative.PAIR_ACT_SELECT_LAN_0 until (CoalesceUi3dNative.PAIR_ACT_SELECT_LAN_0 + 8)) {
                        val idx = action - CoalesceUi3dNative.PAIR_ACT_SELECT_LAN_0
                        val host = discoveredHosts.getOrNull(idx)
                        if (host != null) {
                            val candidate = host.url.trim()
                            if (candidate.contains("/auth/connect/") ||
                                candidate.contains("code=") ||
                                candidate.contains("c=") ||
                                candidate.contains("#pair=")
                            ) {
                                lanBaseOrigin = null
                                submitPairInput(candidate)
                            } else {
                                lanBaseOrigin = candidate.trimEnd('/')
                                sceneHost.inputAirlock.hint = "Pairing code"
                                sceneHost.inputAirlock.contentDescription = "Pairing code"
                                sceneHost.inputAirlock.setText("")
                                syncOverlayAndStep(
                                    mode = CoalesceUi3dNative.PAIR_MODE_HOME,
                                    statusError = null,
                                    statusBusy = "Enter code for ${host.hostName}"
                                )
                                sceneHost.focusInputAirlock()
                            }
                        }
                    }
                }
            }
        }

        fun copyPairCommand() {
            val cm = activity.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
            cm?.setPrimaryClip(ClipData.newPlainText("Psionic Pair Command", PAIR_COMMAND_TEXT))
            sceneHost.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK)
            pairSession.triggerCopyFeedback()
            sceneHost.stepAndSyncImmediate(1f / 120f)
            sceneHost.wakeRenderLoop()
        }

        fun submitPairInput(raw: String) {
            val rawTrimmed = raw.trim()
            if (rawTrimmed.isEmpty()) {
                syncOverlayAndStep(
                    mode = CoalesceUi3dNative.PAIR_MODE_HOME,
                    statusError = if (lanBaseOrigin != null) "Enter pairing code first" else "Paste a pair link first",
                    statusBusy = null
                )
                return
            }
            val baseOrigin = lanBaseOrigin
            val trimmed = if (baseOrigin != null && !rawTrimmed.contains("://") && !rawTrimmed.startsWith("/")) {
                "$baseOrigin/auth/connect/${rawTrimmed.trimStart('/')}"
            } else {
                rawTrimmed
            }
            activeJob?.cancel()
            syncOverlayAndStep(
                mode = CoalesceUi3dNative.PAIR_MODE_HOME,
                statusError = null,
                statusBusy = "Checking..."
            )
            activeJob = activity.lifecycleScope.launch {
                runCatching {
                    serverLink.previewPairInput(trimmed)
                }.onSuccess { preview ->
                    pendingRawInput = trimmed
                    syncOverlayAndStep(
                        mode = CoalesceUi3dNative.PAIR_MODE_CONFIRM,
                        statusError = null,
                        statusBusy = null,
                        confirmHostName = preview.optString("sanitizedName", "Studio Mac"),
                        confirmAuthority = preview.optString("authority", ""),
                        confirmCode = preview.optString("confirmationCode", "").takeIf { it.isNotEmpty() }
                    )
                }.onFailure { err ->
                    syncOverlayAndStep(
                        mode = CoalesceUi3dNative.PAIR_MODE_HOME,
                        statusError = err.message ?: "Invalid pairing link",
                        statusBusy = null
                    )
                }
            }
        }

        fun redeemPendingPair() {
            val raw = pendingRawInput.trim()
            if (raw.isEmpty()) return
            activeJob?.cancel()
            syncOverlayAndStep(
                mode = CoalesceUi3dNative.PAIR_MODE_CONFIRM,
                statusError = null,
                statusBusy = "Pairing..."
            )
            activeJob = activity.lifecycleScope.launch {
                runCatching {
                    serverLink.redeemPair(rawInput = raw, deviceName = null)
                }.onSuccess { hostJson ->
                    sceneHost.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
                    onPairCompleted(hostJson)
                }.onFailure { err ->
                    syncOverlayAndStep(
                        mode = CoalesceUi3dNative.PAIR_MODE_CONFIRM,
                        statusError = err.message ?: "Pairing failed",
                        statusBusy = null
                    )
                }
            }
        }

        fun discoverLanHosts() {
            activeJob?.cancel()
            syncOverlayAndStep(
                mode = CoalesceUi3dNative.PAIR_MODE_LAN_RESULTS,
                statusError = null,
                statusBusy = "Scanning..."
            )
            activeJob = activity.lifecycleScope.launch {
                val hosts = if (BuildConfig.DEBUG && !mockLanJson.isNullOrBlank()) {
                    parseMockLanHosts(mockLanJson)
                } else {
                    runCatching { serverLink.discoverLanHosts(timeoutMs = 1_200) }.getOrDefault(emptyList())
                }
                discoveredHosts = hosts
                syncOverlayAndStep(
                    mode = CoalesceUi3dNative.PAIR_MODE_LAN_RESULTS,
                    statusError = null,
                    statusBusy = null
                )
            }
        }

        private fun parseMockLanHosts(rawJson: String): List<DiscoveredLanHostRecord> =
            runCatching {
                val arr = JSONArray(rawJson)
                val list = ArrayList<DiscoveredLanHostRecord>(arr.length())
                for (i in 0 until arr.length()) {
                    val o = arr.optJSONObject(i) ?: continue
                    list.add(
                        DiscoveredLanHostRecord(
                            serverId = o.optString("serverId", "srv-$i"),
                            hostName = o.optString("hostName", "Studio Mac"),
                            version = o.optString("version", "0.7.0"),
                            host = o.optString("host", "127.0.0.1"),
                            port = o.optInt("port", 4096),
                            url = o.optString("url", "http://127.0.0.1:4096")
                        )
                    )
                }
                list
            }.getOrDefault(emptyList())

        private fun isAdmittedQrPayload(raw: String): Boolean {
            val trimmed = raw.trim()
            if (trimmed.length !in 10..2048) return false
            val uri = runCatching { Uri.parse(trimmed) }.getOrNull() ?: return false
            val scheme = uri.scheme?.lowercase() ?: return false
            return when (scheme) {
                "http", "https" -> {
                    val host = uri.host?.takeIf { it.isNotBlank() } ?: return false
                    val origin = buildString {
                        append(scheme).append("://").append(host)
                        if (uri.port > 0) append(':').append(uri.port)
                    }
                    PmcNativeBridge.admitCandidateUrl(origin)
                }
                "psioniccode", "openagents" -> {
                    val innerUrl = uri.getQueryParameter("url") ?: uri.getQueryParameter("u")
                    innerUrl.isNullOrBlank() || PmcNativeBridge.admitCandidateUrl(innerUrl.trim())
                }
                else -> false
            }
        }

        private fun openQrScanner() {
            didScanQr = false
            val hasCameraPerm = ContextCompat.checkSelfPermission(
                activity,
                Manifest.permission.CAMERA
            ) == PackageManager.PERMISSION_GRANTED
            if (!hasCameraPerm) {
                syncOverlayAndStep(
                    mode = CoalesceUi3dNative.PAIR_MODE_SCANNER,
                    statusError = "Allow camera permission or paste pair link",
                    statusBusy = null
                )
                ActivityCompat.requestPermissions(
                    activity,
                    arrayOf(Manifest.permission.CAMERA),
                    CAMERA_PERM_REQUEST_CODE
                )
                return
            }
            syncOverlayAndStep(
                mode = CoalesceUi3dNative.PAIR_MODE_SCANNER,
                statusError = null,
                statusBusy = null
            )
            val providerFuture = ProcessCameraProvider.getInstance(activity)
            providerFuture.addListener({
                if (closed || pairSession.mode != CoalesceUi3dNative.PAIR_MODE_SCANNER) return@addListener
                runCatching {
                    val provider = providerFuture.get()
                    cameraProvider = provider
                    provider.unbindAll()
                    val reader = MultiFormatReader().apply {
                        setHints(mapOf(DecodeHintType.POSSIBLE_FORMATS to listOf(BarcodeFormat.QR_CODE)))
                    }
                    val analysis = ImageAnalysis.Builder()
                        .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                        .setOutputImageFormat(ImageAnalysis.OUTPUT_IMAGE_FORMAT_RGBA_8888)
                        .build()
                        .also { ia ->
                            ia.setAnalyzer(cameraExecutor) { proxy ->
                                decodeQrFrame(proxy, reader)
                            }
                        }
                    val selector = when {
                        provider.hasCamera(CameraSelector.DEFAULT_BACK_CAMERA) -> CameraSelector.DEFAULT_BACK_CAMERA
                        provider.hasCamera(CameraSelector.DEFAULT_FRONT_CAMERA) -> CameraSelector.DEFAULT_FRONT_CAMERA
                        else -> null
                    }
                    if (selector != null) {
                        provider.bindToLifecycle(activity, selector, analysis)
                    }
                }
            }, ContextCompat.getMainExecutor(activity))
        }

        @androidx.camera.core.ExperimentalGetImage
        private fun decodeQrFrame(proxy: ImageProxy, reader: MultiFormatReader) {
            try {
                if (didScanQr || closed) return
                var importedZeroCopy = false
                if (Build.VERSION.SDK_INT >= 28) {
                    runCatching {
                        proxy.image?.hardwareBuffer?.use { hb ->
                            importedZeroCopy = sceneHost.vulkanContext.bindCameraHardwareBuffer(hb)
                        }
                    }
                }
                if (importedZeroCopy) {
                    activity.runOnUiThread {
                        if (!closed && pairSession.mode == CoalesceUi3dNative.PAIR_MODE_SCANNER) {
                            if (!sceneHost.overlayModel.hasCameraFeed) {
                                sceneHost.overlayModel = sceneHost.overlayModel.copy(hasCameraFeed = true)
                                pairSession.setModeAndFlags(
                                    mode = pairSession.mode,
                                    inputFocused = false,
                                    hasCameraFrame = true,
                                    lanCount = discoveredHosts.size,
                                    reducedMotion = reducedMotion
                                )
                            }
                            sceneHost.stepAndSyncImmediate(1f / 120f)
                            sceneHost.wakeRenderLoop()
                        }
                    }
                }

                val nowMs = SystemClock.uptimeMillis()
                if (nowMs - lastQrDecodeMs < 100L) return
                lastQrDecodeMs = nowMs

                val plane = proxy.planes.firstOrNull() ?: return
                val width = proxy.width
                val height = proxy.height
                if (width <= 0 || height <= 0) return
                val rowStride = plane.rowStride
                val pixStride = plane.pixelStride.coerceAtLeast(1)
                val buf = plane.buffer
                val lumLen = width * height
                if (yuvScratch.size < lumLen) {
                    yuvScratch = ByteArray(lumLen)
                }
                if (pixStride >= 4) {
                    if (rgbaRowScratch.size < rowStride) {
                        rgbaRowScratch = ByteArray(rowStride)
                    }
                    for (y in 0 until height) {
                        val rowPos = y * rowStride
                        if (rowPos >= buf.limit()) break
                        buf.position(rowPos)
                        val toRead = minOf(rowStride, buf.remaining())
                        buf.get(rgbaRowScratch, 0, toRead)
                        val dstBase = y * width
                        var srcOff = 0
                        for (x in 0 until width) {
                            if (srcOff + 2 >= toRead) break
                            val r = rgbaRowScratch[srcOff].toInt() and 0xFF
                            val g = rgbaRowScratch[srcOff + 1].toInt() and 0xFF
                            val b = rgbaRowScratch[srcOff + 2].toInt() and 0xFF
                            yuvScratch[dstBase + x] = ((r + (g shl 1) + b) ushr 2).toByte()
                            srcOff += pixStride
                        }
                    }
                } else {
                    val dataWidth = max(rowStride, width)
                    val minRequired = dataWidth * (height - 1) + width
                    val rem = buf.remaining()
                    if (rem < minRequired) return
                    if (yuvScratch.size < rem) {
                        yuvScratch = ByteArray(rem)
                    }
                    buf.get(yuvScratch, 0, rem)
                }

                val lumStride = if (pixStride >= 4) width else max(rowStride, width)
                val source = PlanarYUVLuminanceSource(
                    yuvScratch,
                    lumStride,
                    height,
                    0,
                    0,
                    width,
                    height,
                    false
                )
                val result = runCatching {
                    reader.decodeWithState(BinaryBitmap(HybridBinarizer(source)))
                }.getOrNull() ?: runCatching {
                    reader.reset()
                    reader.decodeWithState(BinaryBitmap(HybridBinarizer(InvertedLuminanceSource(source))))
                }.getOrNull()
                val text = result?.text?.trim()
                if (!text.isNullOrEmpty() && isAdmittedQrPayload(text)) {
                    didScanQr = true
                    activity.runOnUiThread {
                        if (!closed) {
                            stopCameraScanner()
                            submitPairInput(text)
                        }
                    }
                }
            } finally {
                reader.reset()
                proxy.close()
            }
        }

        private fun stopCameraScanner() {
            runCatching { cameraProvider?.unbindAll() }
            cameraProvider = null
            if (!closed) {
                sceneHost.overlayModel = sceneHost.overlayModel.copy(hasCameraFeed = false, cameraPreviewBitmap = null)
            }
        }

        fun onCameraPermissionResult(granted: Boolean) {
            if (closed || pairSession.mode != CoalesceUi3dNative.PAIR_MODE_SCANNER) return
            if (granted) {
                openQrScanner()
            } else {
                syncOverlayAndStep(
                    mode = CoalesceUi3dNative.PAIR_MODE_SCANNER,
                    statusError = "Camera permission denied — paste pair link",
                    statusBusy = null,
                    hasCameraFeed = false
                )
            }
        }

        fun onResume() {
            if (!closed && pairSession.mode == CoalesceUi3dNative.PAIR_MODE_SCANNER && cameraProvider == null) {
                val hasCameraPerm = ContextCompat.checkSelfPermission(
                    activity,
                    Manifest.permission.CAMERA
                ) == PackageManager.PERMISSION_GRANTED
                if (hasCameraPerm) {
                    openQrScanner()
                }
            }
        }

        fun onStart() {
            if (!closed) {
                sceneHost.onHostStart()
                onResume()
            }
        }

        fun onStop(): Double =
            if (!closed) sceneHost.onHostStop() else 0.0

        fun shutdown() {
            if (closed) return
            closed = true
            activeJob?.cancel()
            stopCameraScanner()
            runCatching { cameraExecutor.shutdownNow() }
            sceneHost.shutdown()
            pairSession.close()
        }
    }

    fun mountRootPair(
        activity: AppCompatActivity,
        rootContainer: FrameLayout,
        serverLink: ServerLinkManager,
        mockLanJson: String? = null,
        onPairCompleted: (JSONObject) -> Unit
    ): SessionController {
        val controller = SessionController(
            activity = activity,
            isModal = false,
            serverLink = serverLink,
            mockLanJson = mockLanJson,
            onPairCompleted = onPairCompleted
        )
        rootContainer.addView(
            controller.sceneHost,
            FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        )
        return controller
    }

    fun openModalPair(
        activity: FragmentActivity?,
        serverLink: ServerLinkManager,
        onComplete: (JSONObject) -> Unit
    ) {
        if (activity == null || activity.isFinishing || activity.isDestroyed) {
            onComplete(JSONObject().put("ok", false))
            return
        }
        var settled = false
        lateinit var dialog: Dialog
        lateinit var controller: SessionController
        lateinit var lifecycleObserver: DefaultLifecycleObserver

        val finishWith: (JSONObject) -> Unit = { payload ->
            if (!settled) {
                settled = true
                if (activeModalController === controller) {
                    activeModalController = null
                }
                runCatching { activity.lifecycle.removeObserver(lifecycleObserver) }
                controller.sceneHost.hideKeyboard()
                runCatching { if (dialog.isShowing) dialog.dismiss() }
                controller.shutdown()
                onComplete(payload)
            }
        }

        controller = SessionController(
            activity = activity,
            isModal = true,
            serverLink = serverLink,
            onPairCompleted = { hostJson ->
                finishWith(JSONObject().put("ok", true).put("host", hostJson))
            },
            onCancelModal = {
                finishWith(JSONObject().put("ok", false))
            }
        )
        activeModalController = controller

        lifecycleObserver = object : DefaultLifecycleObserver {
            override fun onStart(owner: LifecycleOwner) {
                if (!settled) controller.onStart()
            }

            override fun onResume(owner: LifecycleOwner) {
                if (!settled) controller.onResume()
            }

            override fun onStop(owner: LifecycleOwner) {
                if (!settled) controller.onStop()
            }

            override fun onDestroy(owner: LifecycleOwner) {
                finishWith(JSONObject().put("ok", false))
            }
        }
        activity.lifecycle.addObserver(lifecycleObserver)

        dialog = Dialog(activity, android.R.style.Theme_Black_NoTitleBar_Fullscreen).apply {
            requestWindowFeature(Window.FEATURE_NO_TITLE)
            window?.setBackgroundDrawable(ColorDrawable(Color.BLACK))
            setContentView(
                controller.sceneHost,
                ViewGroup.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT
                )
            )
            setOnCancelListener {
                finishWith(JSONObject().put("ok", false))
            }
        }
        dialog.show()
    }
}
