package com.openagents.psioniccode

import android.app.Activity
import android.app.Application
import android.content.Context
import android.content.ContextWrapper
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.Choreographer
import android.view.Surface
import android.view.SurfaceHolder
import android.view.SurfaceView
import android.view.View
import android.view.ViewGroup
import android.view.inspector.WindowInspector
import android.webkit.WebView
import org.json.JSONObject
import java.lang.ref.WeakReference
import kotlin.math.abs

/**
 * Coalesce Tier-2 zero-copy Android Vulkan 1.1+ underlay compositor (`#15056`, `SPEC.md` §2.5.2).
 *
 * Mounts a punch-through `SurfaceView` over theme-matched root ground (`#000000` Darklit/Psionic,
 * `#030303` Arcade) beneath a `Color.TRANSPARENT` `WebView`, forwarding generalized `syncRect`
 * scissor clipping, zero-copy `AHardwareBuffer` imports (`0` CPU pixel copies), and immediate
 * `Activity` pause/stop `gpuSubmissionGate` suspension into C11 `coalesce-underlay-jni.c`.
 */
class CoalesceGpuCompositor {
    init {
        PmcNativeBridge.ensureLoaded()
    }

    data class SurfaceConfig(
        val surfaceId: String,
        val scene: String,
        val visible: Boolean,
        val intensity: Float?,
        val reducedMotion: Boolean?,
        val accentRgb: FloatArray?,
        val x: Double?,
        val y: Double?,
        val width: Double?,
        val height: Double?,
        val clipX: Double?,
        val clipY: Double?,
        val clipW: Double?,
        val clipH: Double?,
        val dpr: Double?
    )

    data class ScissorRect(
        val x: Int,
        val y: Int,
        val width: Int,
        val height: Int
    )

    data class Telemetry(
        val submittedFrames: Long,
        val zeroCopyImports: Long,
        val cpuCopyCount: Long,
        val spirvModuleReady: Boolean
    )

    private external fun nativeIsUnderlaySupported(): Boolean
    private external fun nativeGetSpirvWordCount(): Int
    private external fun nativeValidateSpirvHeader(): Boolean
    private external fun nativeSetSubmissionGate(allowed: Boolean)
    private external fun nativeGetSubmissionGate(): Boolean
    private external fun nativeConfigureUnderlay(
        visible: Boolean,
        sceneCode: Int,
        intensity: Float,
        reducedMotion: Boolean,
        accentR: Float,
        accentG: Float,
        accentB: Float,
        groundLuma: Float,
        x: Double,
        y: Double,
        width: Double,
        height: Double,
        clipX: Double,
        clipY: Double,
        clipW: Double,
        clipH: Double,
        dpr: Double,
        surfaceW: Int,
        surfaceH: Int,
        hasExplicitClip: Boolean
    ): IntArray
    private external fun nativeAttachSurface(surface: Surface?): Boolean
    private external fun nativeDetachSurface()
    private external fun nativeRenderFrame(timeSec: Float): Boolean
    private external fun nativeBindHardwareBuffer(hardwareBuffer: Any?): Boolean
    private external fun nativeClearHardwareBuffer()
    private external fun nativeGetTelemetry(): LongArray

    @Volatile
    var lastConfig: SurfaceConfig? = null
        private set

    @Volatile
    var lastScissorRect: ScissorRect = ScissorRect(0, 0, 0, 0)
        private set

    @Volatile
    var isSurfaceVisible: Boolean = false
        private set

    @Volatile
    var themeGroundColor: Int = Color.rgb(0, 0, 0)
        private set

    private var hostContainerRef: WeakReference<ViewGroup>? = null
    private var hostActivityRef: WeakReference<Activity>? = null
    private var webViewRef: WeakReference<View>? = null
    private var surfaceViewRef: WeakReference<SurfaceView>? = null
    private var registeredAppRef: WeakReference<Application>? = null
    private var lifecycleCallbacks: Application.ActivityLifecycleCallbacks? = null
    internal var hostActivityForTesting: Any? = null

    internal fun shouldHandleActivityEvent(candidate: Any?): Boolean {
        val tracked = hostActivityForTesting ?: hostActivityRef?.get()
        return tracked == null || candidate === tracked
    }

    internal fun onActivityResumedForHost(activity: Any?) {
        if (shouldHandleActivityEvent(activity)) {
            setSubmissionGate(true)
        }
    }

    internal fun onActivityPausedForHost(activity: Any?) {
        if (shouldHandleActivityEvent(activity)) {
            setSubmissionGate(false)
        }
    }

    private fun unwrapHostActivity(ctx: Context?): Activity? {
        var cur = ctx
        var depth = 0
        while (cur != null && depth < 16) {
            if (cur is Activity) return cur
            cur = if (cur is ContextWrapper) cur.baseContext else null
            depth += 1
        }
        return null
    }
    private var choreographerActive: Boolean = false
    private var surfacePhysicalWidth: Int = 0
    private var surfacePhysicalHeight: Int = 0
    private val bootRealtimeMs: Long = runCatching { SystemClock.elapsedRealtime() }.getOrDefault(0L)

    val surfaceView: SurfaceView?
        get() = surfaceViewRef?.get()

    val gpuSubmissionGate: Boolean
        get() = runCatching { nativeGetSubmissionGate() }.getOrDefault(false)

    val spirvWordCount: Int
        get() = runCatching { nativeGetSpirvWordCount() }.getOrDefault(0)

    fun isSpirvModuleValid(): Boolean =
        runCatching { nativeValidateSpirvHeader() }.getOrDefault(false)

    fun setSubmissionGate(allowed: Boolean) {
        runCatching { nativeSetSubmissionGate(allowed) }
        if (!allowed) {
            stopFrameLoopOnUiThread()
        } else if (isSurfaceVisible) {
            startFrameLoopOnUiThread()
        }
    }

    fun bindZeroCopyHardwareBuffer(hardwareBuffer: Any): Boolean =
        runCatching { nativeBindHardwareBuffer(hardwareBuffer) }.getOrDefault(false)

    fun clearZeroCopyHardwareBuffer() {
        runCatching { nativeClearHardwareBuffer() }
    }

    fun renderFrameNow(timeSec: Float): Boolean =
        runCatching { nativeRenderFrame(timeSec) }.getOrDefault(false)

    fun getTelemetry(): Telemetry {
        val raw = runCatching { nativeGetTelemetry() }.getOrNull()
        if (raw == null || raw.size < 4) {
            return Telemetry(0L, 0L, 0L, false)
        }
        return Telemetry(
            submittedFrames = raw[0],
            zeroCopyImports = raw[1],
            cpuCopyCount = raw[2],
            spirvModuleReady = raw[3] != 0L
        )
    }

    /**
     * Attaches the Tier-2 Vulkan `SurfaceView` behind `webView` inside `hostContainer` over
     * theme-matched root ground (`#000000` Darklit/Psionic, `#030303` Arcade).
     */
    fun attach(
        hostContainer: ViewGroup,
        webView: View?,
        initialGroundColor: Int = Color.rgb(0, 0, 0)
    ) {
        this.hostContainerRef = WeakReference(hostContainer)
        val ownerAct = unwrapHostActivity(hostContainer.context)
        this.hostActivityRef = if (ownerAct != null) WeakReference(ownerAct) else null
        this.webViewRef = if (webView != null) WeakReference(webView) else null
        this.themeGroundColor = initialGroundColor
        hostContainer.setBackgroundColor(initialGroundColor)

        val existingSv = surfaceViewRef?.get()
        val sv = if (existingSv != null && existingSv.context === hostContainer.context) {
            existingSv
        } else {
            SurfaceView(hostContainer.context).apply {
                layoutParams = ViewGroup.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT
                )
                isClickable = false
                isFocusable = false
                importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
                visibility = if (isSurfaceVisible) View.VISIBLE else View.INVISIBLE
                holder.addCallback(object : SurfaceHolder.Callback {
                    override fun surfaceCreated(holder: SurfaceHolder) {
                        val frame = holder.surfaceFrame
                        surfacePhysicalWidth = frame?.width()?.coerceAtLeast(1) ?: width.coerceAtLeast(1)
                        surfacePhysicalHeight = frame?.height()?.coerceAtLeast(1) ?: height.coerceAtLeast(1)
                        runCatching { nativeAttachSurface(holder.surface) }
                        if (isSurfaceVisible && gpuSubmissionGate) {
                            renderOneOrStartLoop()
                        }
                    }

                    override fun surfaceChanged(
                        holder: SurfaceHolder,
                        format: Int,
                        width: Int,
                        height: Int
                    ) {
                        surfacePhysicalWidth = width.coerceAtLeast(1)
                        surfacePhysicalHeight = height.coerceAtLeast(1)
                        runCatching { nativeAttachSurface(holder.surface) }
                        lastConfig?.let { reapplyScissorOnly(it) }
                        if (isSurfaceVisible && gpuSubmissionGate) {
                            renderOneOrStartLoop()
                        }
                    }

                    override fun surfaceDestroyed(holder: SurfaceHolder) {
                        stopFrameLoopOnUiThread()
                        runCatching { nativeDetachSurface() }
                    }
                })
            }.also { surfaceViewRef = WeakReference(it) }
        }

        if (sv.parent !== hostContainer) {
            (sv.parent as? ViewGroup)?.removeView(sv)
            hostContainer.addView(sv, 0)
        }
        if (isSurfaceVisible) {
            webView?.setBackgroundColor(Color.TRANSPARENT)
            sv.visibility = View.VISIBLE
        }

        registerActivityLifecycleIfNeeded(hostContainer.context.applicationContext as? Application)
    }

    fun detach() {
        stopFrameLoopOnUiThread()
        runCatching { nativeDetachSurface() }
        val app = registeredAppRef?.get()
        val cb = lifecycleCallbacks
        if (app != null && cb != null) {
            runCatching { app.unregisterActivityLifecycleCallbacks(cb) }
        }
        lifecycleCallbacks = null
        registeredAppRef = null
        hostActivityRef = null
        val sv = surfaceViewRef?.get()
        (sv?.parent as? ViewGroup)?.removeView(sv)
        surfaceViewRef = null
    }

    @Volatile
    var activeSurfaceId: String = ""
        private set

    internal var simulateVulkanForHostTest: Boolean = false

    fun configure(config: SurfaceConfig, explicitSurfaceW: Int = 0, explicitSurfaceH: Int = 0): JSONObject {
        val supported = simulateVulkanForHostTest || runCatching { nativeIsUnderlaySupported() }.getOrDefault(false)
        val backend = if (supported) "vulkan" else "none"
        if (!config.visible &&
            isSurfaceVisible &&
            activeSurfaceId.isNotEmpty() &&
            config.surfaceId != activeSurfaceId &&
            config.surfaceId != "*"
        ) {
            return JSONObject()
                .put("ok", true)
                .put("gpuBackend", backend)
                .put("surfaceId", config.surfaceId)
                .put("scene", "none")
                .put("visible", false)
        }
        lastConfig = config
        if (config.visible) {
            activeSurfaceId = config.surfaceId
        } else if (config.surfaceId == activeSurfaceId || config.surfaceId == "*") {
            activeSurfaceId = ""
        }
        val sceneCode = when (config.scene) {
            "none", "" -> 0
            "psionic-pair" -> 1
            "psionic.visionPreview" -> 2
            "worlds.viewport" -> 3
            "backdrop" -> 4
            else -> 1
        }

        val accent = config.accentRgb
        val ar = accent?.getOrNull(0) ?: 0.420f
        val ag = accent?.getOrNull(1) ?: 0.765f
        val ab = accent?.getOrNull(2) ?: 0.847f
        val isArcade = abs(ar - 0.357f) < 0.03f && abs(ab - 0.878f) < 0.03f
        val groundLuma = if (isArcade) (3.0f / 255.0f) else 0.0f
        themeGroundColor = if (isArcade) Color.rgb(3, 3, 3) else Color.rgb(0, 0, 0)

        val hasExplicitClip =
            config.clipX != null && config.clipY != null && config.clipW != null && config.clipH != null
        val sw = when {
            explicitSurfaceW > 0 -> explicitSurfaceW
            surfacePhysicalWidth > 0 -> surfacePhysicalWidth
            else -> 1080
        }
        val sh = when {
            explicitSurfaceH > 0 -> explicitSurfaceH
            surfacePhysicalHeight > 0 -> surfacePhysicalHeight
            else -> 2400
        }

        val scissorAndGate = runCatching {
            nativeConfigureUnderlay(
                visible = supported && config.visible,
                sceneCode = sceneCode,
                intensity = (config.intensity ?: 1.0f).coerceIn(0.0f, 1.0f),
                reducedMotion = config.reducedMotion ?: false,
                accentR = ar.coerceIn(0.0f, 1.0f),
                accentG = ag.coerceIn(0.0f, 1.0f),
                accentB = ab.coerceIn(0.0f, 1.0f),
                groundLuma = groundLuma,
                x = config.x ?: 0.0,
                y = config.y ?: 0.0,
                width = config.width ?: 0.0,
                height = config.height ?: 0.0,
                clipX = config.clipX ?: 0.0,
                clipY = config.clipY ?: 0.0,
                clipW = config.clipW ?: 0.0,
                clipH = config.clipH ?: 0.0,
                dpr = config.dpr ?: 1.0,
                surfaceW = sw,
                surfaceH = sh,
                hasExplicitClip = hasExplicitClip
            )
        }.getOrNull()

        if (scissorAndGate != null && scissorAndGate.size >= 5) {
            lastScissorRect = ScissorRect(
                x = scissorAndGate[0],
                y = scissorAndGate[1],
                width = scissorAndGate[2],
                height = scissorAndGate[3]
            )
        }

        val activeVisible = supported && config.visible && sceneCode > 0 &&
            (!hasExplicitClip || ((config.clipW ?: 0.0) > 0.0 && (config.clipH ?: 0.0) > 0.0))
        isSurfaceVisible = activeVisible

        dispatchUiVisibilitySync(activeVisible, config.reducedMotion ?: false)

        return JSONObject()
            .put("ok", true)
            .put("gpuBackend", backend)
            .put("surfaceId", config.surfaceId)
            .put("scene", if (activeVisible) config.scene else "none")
            .put("visible", activeVisible)
    }

    private fun reapplyScissorOnly(config: SurfaceConfig) {
        configure(config)
    }

    private fun dispatchUiVisibilitySync(activeVisible: Boolean, reducedMotion: Boolean) {
        val mainLooper = runCatching { Looper.getMainLooper() }.getOrNull() ?: return
        val applyBlock = Runnable {
            if (activeVisible && hostContainerRef?.get() == null) {
                tryAutoAttachFromWindowInspector()
            }
            val host = hostContainerRef?.get()
            val wv = webViewRef?.get()
            val sv = surfaceViewRef?.get()
            host?.setBackgroundColor(themeGroundColor)
            if (activeVisible) {
                wv?.setBackgroundColor(Color.TRANSPARENT)
                sv?.visibility = View.VISIBLE
                if (reducedMotion) {
                    stopFrameLoopOnUiThread()
                    val tSec = ((SystemClock.elapsedRealtime() - bootRealtimeMs).coerceAtLeast(0L)) * 0.001f
                    renderFrameNow(tSec)
                } else {
                    startFrameLoopOnUiThread()
                }
            } else {
                stopFrameLoopOnUiThread()
                sv?.visibility = View.INVISIBLE
                wv?.setBackgroundColor(themeGroundColor)
            }
        }
        if (Looper.myLooper() === mainLooper) {
            applyBlock.run()
        } else {
            Handler(mainLooper).post(applyBlock)
        }
    }

    private fun renderOneOrStartLoop() {
        val rm = lastConfig?.reducedMotion ?: false
        if (rm) {
            val tSec = ((SystemClock.elapsedRealtime() - bootRealtimeMs).coerceAtLeast(0L)) * 0.001f
            renderFrameNow(tSec)
        } else {
            startFrameLoopOnUiThread()
        }
    }

    private val frameCallback = object : Choreographer.FrameCallback {
        override fun doFrame(frameTimeNanos: Long) {
            if (!choreographerActive || !isSurfaceVisible || !gpuSubmissionGate) {
                choreographerActive = false
                return
            }
            val tSec = ((SystemClock.elapsedRealtime() - bootRealtimeMs).coerceAtLeast(0L)) * 0.001f
            renderFrameNow(tSec)
            if (choreographerActive && isSurfaceVisible && gpuSubmissionGate) {
                runCatching { Choreographer.getInstance().postFrameCallback(this) }
            }
        }
    }

    private fun startFrameLoopOnUiThread() {
        val mainLooper = runCatching { Looper.getMainLooper() }.getOrNull() ?: return
        val go = Runnable {
            if (!choreographerActive && isSurfaceVisible && gpuSubmissionGate) {
                choreographerActive = true
                runCatching { Choreographer.getInstance().postFrameCallback(frameCallback) }
            }
        }
        if (Looper.myLooper() === mainLooper) go.run() else Handler(mainLooper).post(go)
    }

    private fun stopFrameLoopOnUiThread() {
        choreographerActive = false
        val mainLooper = runCatching { Looper.getMainLooper() }.getOrNull() ?: return
        val stop = Runnable {
            runCatching { Choreographer.getInstance().removeFrameCallback(frameCallback) }
        }
        if (Looper.myLooper() === mainLooper) stop.run() else Handler(mainLooper).post(stop)
    }

    private fun tryAutoAttachFromWindowInspector() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return
        val roots = runCatching { WindowInspector.getGlobalWindowViews() }.getOrNull() ?: return
        for (decor in roots) {
            val content = decor.findViewById<ViewGroup>(android.R.id.content) ?: continue
            val rootContainer = content.getChildAt(0) as? ViewGroup ?: continue
            var foundWebView: WebView? = null
            for (i in 0 until rootContainer.childCount) {
                val child = rootContainer.getChildAt(i)
                if (child is WebView) {
                    foundWebView = child
                    break
                }
            }
            if (foundWebView != null) {
                attach(rootContainer, foundWebView, themeGroundColor)
                return
            }
        }
    }

    private fun registerActivityLifecycleIfNeeded(app: Application?) {
        if (app == null || lifecycleCallbacks != null) return
        val cb = object : Application.ActivityLifecycleCallbacks {
            override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) {}
            override fun onActivityStarted(activity: Activity) {}
            override fun onActivityResumed(activity: Activity) {
                onActivityResumedForHost(activity)
            }
            override fun onActivityPaused(activity: Activity) {
                onActivityPausedForHost(activity)
            }
            override fun onActivityStopped(activity: Activity) {
                onActivityPausedForHost(activity)
            }
            override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) {}
            override fun onActivityDestroyed(activity: Activity) {}
        }
        lifecycleCallbacks = cb
        registeredAppRef = WeakReference(app)
        runCatching { app.registerActivityLifecycleCallbacks(cb) }
    }
}
