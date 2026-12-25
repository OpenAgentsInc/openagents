package com.openagents.psioniccode

import java.nio.ByteBuffer
import java.nio.ByteOrder

/**
 * Single-Source Coax 3D Slab & Vulkan/SPIR-V JNI bridge (`#15079`, `SPEC.md` §2.4 & §3.2).
 *
 * Exposes zero-allocation Direct `ByteBuffer` views over `#authority` Coax C11 structs
 * (`ThemeGpuGlobals == 192 B`, `Ui3dInstance == 96 B`, `GlyphQuadInstance == 64 B`,
 * `InputAirlockRect == 32 B`, `A11yNodeRect == 48 B`, `GpuDrawSlabHeader == 64 B`) and
 * runtime `dlopen("libvulkan.so")` `coax spirv` shader module compilation + `<= 150 ms`
 * background fence drain.
 */
object CoalesceUi3dNative {
    const val SLAB_MAGIC: Int = 0x42414C53
    const val SLAB_VERSION: Int = 1

    const val SIZEOF_THEME_GPU_GLOBALS: Int = 192
    const val SIZEOF_UI3D_INSTANCE: Int = 96
    const val SIZEOF_GLYPH_QUAD_INSTANCE: Int = 64
    const val SIZEOF_INPUT_AIRLOCK_RECT: Int = 32
    const val SIZEOF_A11Y_NODE_RECT: Int = 48
    const val SIZEOF_GPU_DRAW_SLAB_HEADER: Int = 64

    const val AIRLOCK_VISIBLE: Int = 1
    const val AIRLOCK_FOCUSED: Int = 2

    const val A11Y_ROLE_BUTTON: Int = 0
    const val A11Y_ROLE_TEXTFIELD: Int = 1
    const val A11Y_ROLE_HEADING: Int = 2
    const val A11Y_ROLE_STATIC_TEXT: Int = 3

    const val PAIR_MODE_HOME: Int = 0
    const val PAIR_MODE_SCANNER: Int = 1
    const val PAIR_MODE_CONFIRM: Int = 2
    const val PAIR_MODE_LAN_RESULTS: Int = 3

    const val PAIR_ACT_NONE: Int = 0
    const val PAIR_ACT_COPY_CMD: Int = 1
    const val PAIR_ACT_OPEN_SCANNER: Int = 2
    const val PAIR_ACT_FOCUS_INPUT: Int = 3
    const val PAIR_ACT_BLUR_INPUT: Int = 4
    const val PAIR_ACT_SUBMIT_INPUT: Int = 5
    const val PAIR_ACT_DISCOVER_LAN: Int = 6
    const val PAIR_ACT_CANCEL_SUBMODE: Int = 7
    const val PAIR_ACT_CANCEL_MODAL: Int = 8
    const val PAIR_ACT_REDEEM_PAIR: Int = 9
    const val PAIR_ACT_OPEN_LAB: Int = 10
    const val PAIR_ACT_SELECT_LAN_0: Int = 20

    const val SCROLL_EVT_STREAM_DELTA: Int = 0
    const val SCROLL_EVT_KEYBOARD_SPRING: Int = 1
    const val SCROLL_EVT_USER_SCROLL_UP: Int = 2
    const val SCROLL_EVT_USER_SCROLL_TO_BOTTOM: Int = 3
    const val SCROLL_EVT_USER_DRAG_SETTLE: Int = 4

    const val ZTOOL_READ: Int = 0
    const val ZTOOL_GLOB: Int = 1
    const val ZTOOL_GREP: Int = 2
    const val ZTOOL_LIST: Int = 3
    const val ZTOOL_BASH: Int = 4
    const val ZTOOL_EDIT: Int = 5
    const val ZTOOL_WRITE: Int = 6
    const val ZTOOL_OTHER: Int = 7

    const val ZTURN_USER: Int = 0
    const val ZTURN_ASSISTANT: Int = 1
    const val ZTURN_TOOL_BURST: Int = 2
    const val ZTURN_DIFF_CARD: Int = 3
    const val ZTURN_APPROVAL_CARD: Int = 4
    const val ZTURN_ERROR_CARD: Int = 5

    const val ZAPPROVAL_PENDING: Int = 0
    const val ZAPPROVAL_ALLOWED: Int = 1
    const val ZAPPROVAL_DENIED: Int = 2

    const val ZVOICE_IDLE: Int = 0
    const val ZVOICE_LISTENING: Int = 1
    const val ZVOICE_THINKING: Int = 2
    const val ZVOICE_SPEAKING: Int = 3
    const val ZVOICE_MUTED: Int = 4

    init {
        PmcNativeBridge.ensureLoaded()
    }

    data class AbiSizes(
        val themeGpuGlobals: Int,
        val ui3dInstance: Int,
        val glyphQuadInstance: Int,
        val inputAirlockRect: Int,
        val a11yNodeRect: Int,
        val gpuDrawSlabHeader: Int
    )

    data class VulkanDiagnostics(
        val vulkanReady: Boolean,
        val shaderModulesReady: Int,
        val bgDrainCycles: Int,
        val submittedFrames: Int,
        val presentedFrames: Int = 0,
        val ahbFramesImported: Int = 0
    )

    private val emptyHeaderBuf: ByteBuffer =
        ByteBuffer.allocateDirect(SIZEOF_GPU_DRAW_SLAB_HEADER).order(ByteOrder.LITTLE_ENDIAN)
    private val emptyPairInstancesBuf: ByteBuffer =
        ByteBuffer.allocateDirect(24 * SIZEOF_UI3D_INSTANCE).order(ByteOrder.LITTLE_ENDIAN)
    private val emptyPairGlyphsBuf: ByteBuffer =
        ByteBuffer.allocateDirect(256 * SIZEOF_GLYPH_QUAD_INSTANCE).order(ByteOrder.LITTLE_ENDIAN)
    private val emptyPairA11yBuf: ByteBuffer =
        ByteBuffer.allocateDirect(24 * SIZEOF_A11Y_NODE_RECT).order(ByteOrder.LITTLE_ENDIAN)
    private val emptyLabelsBuf: ByteBuffer =
        ByteBuffer.allocateDirect(1024).order(ByteOrder.LITTLE_ENDIAN)
    private val emptyPairStateBuf: ByteBuffer =
        ByteBuffer.allocateDirect(112).order(ByteOrder.LITTLE_ENDIAN)
    private val emptyZeratulInstancesBuf: ByteBuffer =
        ByteBuffer.allocateDirect(128 * SIZEOF_UI3D_INSTANCE).order(ByteOrder.LITTLE_ENDIAN)
    private val emptyZeratulGlyphsBuf: ByteBuffer =
        ByteBuffer.allocateDirect(512 * SIZEOF_GLYPH_QUAD_INSTANCE).order(ByteOrder.LITTLE_ENDIAN)
    private val emptyZeratulA11yBuf: ByteBuffer =
        ByteBuffer.allocateDirect(32 * SIZEOF_A11Y_NODE_RECT).order(ByteOrder.LITTLE_ENDIAN)
    private val emptyZeratulStateBuf: ByteBuffer =
        ByteBuffer.allocateDirect(232).order(ByteOrder.LITTLE_ENDIAN)

    class PairSession(isModal: Boolean, reducedMotion: Boolean) : AutoCloseable {
        val lock = Any()
        var handle: Long = nativePairCreate(if (isModal) 1 else 0, if (reducedMotion) 1 else 0)
            private set

        private var liveHeaderBuf: ByteBuffer = (nativePairGetHeaderBuffer(handle)
            ?: ByteBuffer.allocateDirect(SIZEOF_GPU_DRAW_SLAB_HEADER)).order(ByteOrder.LITTLE_ENDIAN)
        private var liveInstancesBuf: ByteBuffer = (nativePairGetInstancesBuffer(handle)
            ?: ByteBuffer.allocateDirect(24 * SIZEOF_UI3D_INSTANCE)).order(ByteOrder.LITTLE_ENDIAN)
        private var liveGlyphsBuf: ByteBuffer = (nativePairGetGlyphsBuffer(handle)
            ?: ByteBuffer.allocateDirect(256 * SIZEOF_GLYPH_QUAD_INSTANCE)).order(ByteOrder.LITTLE_ENDIAN)
        private var liveA11yBuf: ByteBuffer = (nativePairGetA11yBuffer(handle)
            ?: ByteBuffer.allocateDirect(24 * SIZEOF_A11Y_NODE_RECT)).order(ByteOrder.LITTLE_ENDIAN)
        private var liveLabelsBuf: ByteBuffer = (nativePairGetLabelsBuffer(handle)
            ?: ByteBuffer.allocateDirect(1024)).order(ByteOrder.LITTLE_ENDIAN)
        private var liveStateBuf: ByteBuffer = (nativePairGetStateBuffer(handle)
            ?: ByteBuffer.allocateDirect(112)).order(ByteOrder.LITTLE_ENDIAN)

        val headerBuf: ByteBuffer
            get() = synchronized(lock) { if (handle == 0L) emptyHeaderBuf else liveHeaderBuf }
        val instancesBuf: ByteBuffer
            get() = synchronized(lock) { if (handle == 0L) emptyPairInstancesBuf else liveInstancesBuf }
        val glyphsBuf: ByteBuffer
            get() = synchronized(lock) { if (handle == 0L) emptyPairGlyphsBuf else liveGlyphsBuf }
        val a11yBuf: ByteBuffer
            get() = synchronized(lock) { if (handle == 0L) emptyPairA11yBuf else liveA11yBuf }
        val labelsBuf: ByteBuffer
            get() = synchronized(lock) { if (handle == 0L) emptyLabelsBuf else liveLabelsBuf }
        val stateBuf: ByteBuffer
            get() = synchronized(lock) { if (handle == 0L) emptyPairStateBuf else liveStateBuf }

        val isStatic: Boolean
            get() = synchronized(lock) { handle == 0L || nativePairIsStatic(handle) }

        val mode: Int
            get() = synchronized(lock) { if (handle == 0L) 0 else liveStateBuf.getInt(0) }

        val copyElapsedSec: Float
            get() = synchronized(lock) { if (handle == 0L) -1f else liveStateBuf.getFloat(36) }

        val instanceCount: Int
            get() = synchronized(lock) { if (handle == 0L) 0 else liveHeaderBuf.getInt(8) }

        val glyphCount: Int
            get() = synchronized(lock) { if (handle == 0L) 0 else liveHeaderBuf.getInt(12) }

        val a11yCount: Int
            get() = synchronized(lock) { if (handle == 0L) 0 else liveHeaderBuf.getInt(16) }

        val hasInputAirlock: Boolean
            get() = synchronized(lock) { handle != 0L && liveHeaderBuf.getInt(20) != 0 }

        val frameSeq: Int
            get() = synchronized(lock) { if (handle == 0L) 0 else liveHeaderBuf.getInt(28) }

        fun setModeAndFlags(
            mode: Int,
            inputFocused: Boolean,
            hasCameraFrame: Boolean,
            lanCount: Int,
            reducedMotion: Boolean
        ) = synchronized(lock) {
            if (handle != 0L) {
                nativePairSetModeAndFlags(
                    handle,
                    mode,
                    if (inputFocused) 1 else 0,
                    if (hasCameraFrame) 1 else 0,
                    lanCount,
                    if (reducedMotion) 1 else 0
                )
            }
        }

        fun setGlyphCount(count: Int) = synchronized(lock) {
            if (handle != 0L) {
                nativePairSetGlyphCount(handle, count)
            }
        }

        fun triggerCopyFeedback() = synchronized(lock) {
            if (handle != 0L) {
                nativePairTriggerCopyFeedback(handle)
            }
        }

        fun pointerDown(
            vw: Float,
            vh: Float,
            dpr: Float,
            topIn: Float,
            rightIn: Float,
            botIn: Float,
            leftIn: Float,
            tx: Float,
            ty: Float
        ): Int = synchronized(lock) {
            if (handle == 0L) PAIR_ACT_NONE else nativePairPointerDown(
                handle, vw, vh, dpr, topIn, rightIn, botIn, leftIn, tx, ty
            )
        }

        fun pointerUp(
            vw: Float,
            vh: Float,
            dpr: Float,
            topIn: Float,
            rightIn: Float,
            botIn: Float,
            leftIn: Float,
            tx: Float,
            ty: Float
        ): Int = synchronized(lock) {
            if (handle == 0L) PAIR_ACT_NONE else nativePairPointerUp(
                handle, vw, vh, dpr, topIn, rightIn, botIn, leftIn, tx, ty
            )
        }

        fun step(
            vw: Float,
            vh: Float,
            dpr: Float,
            topIn: Float,
            rightIn: Float,
            botIn: Float,
            leftIn: Float,
            themeCode: Int,
            dtRaw: Float
        ): Boolean = synchronized(lock) {
            handle != 0L && nativePairStep(
                handle, vw, vh, dpr, topIn, rightIn, botIn, leftIn, themeCode, dtRaw
            )
        }

        override fun close() = synchronized(lock) {
            val h = handle
            if (h != 0L) {
                handle = 0L
                liveHeaderBuf = emptyHeaderBuf
                liveInstancesBuf = emptyPairInstancesBuf
                liveGlyphsBuf = emptyPairGlyphsBuf
                liveA11yBuf = emptyPairA11yBuf
                liveLabelsBuf = emptyLabelsBuf
                liveStateBuf = emptyPairStateBuf
                nativePairDestroy(h)
            }
        }
    }

    class VoiceSession(reducedMotion: Boolean) : AutoCloseable {
        val lock = Any()
        var handle: Long = nativeVoiceCreate(if (reducedMotion) 1 else 0)
            private set

        private var liveHeaderBuf: ByteBuffer = (nativeVoiceGetHeaderBuffer(handle)
            ?: ByteBuffer.allocateDirect(SIZEOF_GPU_DRAW_SLAB_HEADER)).order(ByteOrder.LITTLE_ENDIAN)
        private var liveInstancesBuf: ByteBuffer = (nativeVoiceGetInstancesBuffer(handle)
            ?: ByteBuffer.allocateDirect(24 * SIZEOF_UI3D_INSTANCE)).order(ByteOrder.LITTLE_ENDIAN)

        val headerBuf: ByteBuffer
            get() = synchronized(lock) { if (handle == 0L) emptyHeaderBuf else liveHeaderBuf }
        val instancesBuf: ByteBuffer
            get() = synchronized(lock) { if (handle == 0L) emptyPairInstancesBuf else liveInstancesBuf }

        val isStatic: Boolean
            get() = synchronized(lock) { handle == 0L || nativeVoiceIsStatic(handle) }

        val instanceCount: Int
            get() = synchronized(lock) { if (handle == 0L) 0 else liveHeaderBuf.getInt(8) }

        fun setOpen(open: Boolean, stateCode: Int) = synchronized(lock) {
            if (handle != 0L) {
                nativeVoiceSetOpen(handle, if (open) 1 else 0, stateCode)
            }
        }

        fun ingestPcm(rmsQ15: Int, barsQ8: ByteArray) = synchronized(lock) {
            if (handle != 0L) {
                nativeVoiceIngestPcm(handle, rmsQ15, barsQ8)
            }
        }

        fun step(vw: Float, vh: Float, dpr: Float, themeCode: Int, dtRaw: Float): Boolean = synchronized(lock) {
            handle != 0L && nativeVoiceStep(handle, vw, vh, dpr, themeCode, dtRaw)
        }

        override fun close() = synchronized(lock) {
            val h = handle
            if (h != 0L) {
                handle = 0L
                liveHeaderBuf = emptyHeaderBuf
                liveInstancesBuf = emptyPairInstancesBuf
                nativeVoiceDestroy(h)
            }
        }
    }

    class VulkanContext : AutoCloseable {
        private val lock = Any()
        var handle: Long = nativeVulkanCreateContext()
            private set
        private val diagScratch = IntArray(6)
        var swapchainReady: Boolean = false
            private set

        fun attachSurface(surface: Any?, widthPx: Int, heightPx: Int): Boolean = synchronized(lock) {
            if (handle == 0L || surface == null) {
                swapchainReady = false
                return false
            }
            swapchainReady = nativeVulkanAttachSurface(handle, surface, widthPx, heightPx)
            return swapchainReady
        }

        fun detachSurface() = synchronized(lock) {
            swapchainReady = false
            if (handle != 0L) {
                nativeVulkanDetachSurface(handle)
            }
        }

        fun uploadAtlasRegion(x: Int, y: Int, w: Int, h: Int, argbPixels: IntArray): Boolean = synchronized(lock) {
            if (handle == 0L) return false
            return nativeVulkanUploadAtlasRegion(handle, x, y, w, h, argbPixels)
        }

        fun bindCameraHardwareBuffer(hardwareBuffer: Any?): Boolean = synchronized(lock) {
            if (handle == 0L || hardwareBuffer == null) return false
            return nativeVulkanBindCameraHardwareBuffer(handle, hardwareBuffer)
        }

        fun submitSlabFrame(pairSession: PairSession): Double = synchronized(lock) {
            synchronized(pairSession.lock) {
                if (handle == 0L || pairSession.handle == 0L) return 0.0
                return nativeVulkanSubmitSlabFrame(handle, pairSession.handle)
            }
        }

        fun submitZeratulFrame(zeratulSession: ZeratulSession): Double = synchronized(lock) {
            synchronized(zeratulSession.lock) {
                if (handle == 0L || zeratulSession.handle == 0L) return 0.0
                return nativeVulkanSubmitZeratulFrame(handle, zeratulSession.handle)
            }
        }

        fun suspendAndDrain(maxWaitMs: Double = 150.0): Double = synchronized(lock) {
            if (handle == 0L) return 0.0
            return nativeVulkanSuspendAndDrain(handle, maxWaitMs)
        }

        fun resumeSubmissions() = synchronized(lock) {
            if (handle != 0L) {
                nativeVulkanResumeSubmissions(handle)
            }
        }

        fun diagnostics(): VulkanDiagnostics = synchronized(lock) {
            if (handle == 0L) return VulkanDiagnostics(false, 0, 0, 0, 0, 0)
            nativeVulkanGetDiagnostics(handle, diagScratch)
            return VulkanDiagnostics(
                vulkanReady = diagScratch[0] != 0,
                shaderModulesReady = diagScratch[1],
                bgDrainCycles = diagScratch[2],
                submittedFrames = diagScratch[3],
                presentedFrames = diagScratch[4],
                ahbFramesImported = diagScratch[5]
            )
        }

        override fun close() = synchronized(lock) {
            swapchainReady = false
            val h = handle
            if (h != 0L) {
                handle = 0L
                nativeVulkanDestroyContext(h)
            }
        }
    }

    private external fun nativeSchemaId(): ByteArray
    private external fun nativeQuantizeShift(offsetPt: Float, dpr: Float): Float
    private external fun nativeAbiSizes(outSizes6: IntArray)
    private external fun nativeProjectWorldRect(
        cx: Float, cy: Float, cz: Float,
        hx: Float, hy: Float, hz: Float,
        vw: Float, vh: Float,
        outRect4: FloatArray
    )
    private external fun nativeHitTestWorldRect(
        tx: Float, ty: Float,
        cx: Float, cy: Float, cz: Float,
        hx: Float, hy: Float, hz: Float,
        vw: Float, vh: Float,
        padPt: Float
    ): Boolean
    private external fun nativeVerifySlabBytes(
        rawBytes: ByteArray,
        maxInstances: Int,
        maxGlyphs: Int,
        maxA11y: Int
    ): Boolean

    private external fun nativePairCreate(isModal: Int, reducedMotion: Int): Long
    private external fun nativePairDestroy(handle: Long)
    private external fun nativePairGetHeaderBuffer(handle: Long): ByteBuffer?
    private external fun nativePairGetInstancesBuffer(handle: Long): ByteBuffer?
    private external fun nativePairGetGlyphsBuffer(handle: Long): ByteBuffer?
    private external fun nativePairGetA11yBuffer(handle: Long): ByteBuffer?
    private external fun nativePairGetLabelsBuffer(handle: Long): ByteBuffer?
    private external fun nativePairGetStateBuffer(handle: Long): ByteBuffer?
    private external fun nativePairIsStatic(handle: Long): Boolean
    private external fun nativePairSetModeAndFlags(
        handle: Long,
        mode: Int,
        inputFocused: Int,
        hasCameraFrame: Int,
        lanCount: Int,
        reducedMotion: Int
    )
    private external fun nativePairSetGlyphCount(handle: Long, glyphCount: Int)
    private external fun nativePairTriggerCopyFeedback(handle: Long)
    private external fun nativePairPointerDown(
        handle: Long,
        vw: Float, vh: Float, dpr: Float,
        topIn: Float, rightIn: Float, botIn: Float, leftIn: Float,
        tx: Float, ty: Float
    ): Int
    private external fun nativePairPointerUp(
        handle: Long,
        vw: Float, vh: Float, dpr: Float,
        topIn: Float, rightIn: Float, botIn: Float, leftIn: Float,
        tx: Float, ty: Float
    ): Int
    private external fun nativePairStep(
        handle: Long,
        vw: Float, vh: Float, dpr: Float,
        topIn: Float, rightIn: Float, botIn: Float, leftIn: Float,
        themeCode: Int,
        dtRaw: Float
    ): Boolean

    private external fun nativeVoiceCreate(reducedMotion: Int): Long
    private external fun nativeVoiceDestroy(handle: Long)
    private external fun nativeVoiceGetHeaderBuffer(handle: Long): ByteBuffer?
    private external fun nativeVoiceGetInstancesBuffer(handle: Long): ByteBuffer?
    private external fun nativeVoiceSetOpen(handle: Long, openFlag: Int, stateCode: Int)
    private external fun nativeVoiceIngestPcm(handle: Long, rmsQ15: Int, barsQ8: ByteArray)
    private external fun nativeVoiceIsStatic(handle: Long): Boolean
    private external fun nativeVoiceStep(
        handle: Long,
        vw: Float, vh: Float, dpr: Float,
        themeCode: Int,
        dtRaw: Float
    ): Boolean

    private external fun nativeVulkanCreateContext(): Long
    private external fun nativeVulkanAttachSurface(vkHandle: Long, surface: Any, widthPx: Int, heightPx: Int): Boolean
    private external fun nativeVulkanDetachSurface(vkHandle: Long)
    private external fun nativeVulkanUploadAtlasRegion(
        vkHandle: Long,
        x: Int,
        y: Int,
        w: Int,
        h: Int,
        argbPixels: IntArray
    ): Boolean
    private external fun nativeVulkanBindCameraHardwareBuffer(vkHandle: Long, hardwareBuffer: Any): Boolean
    private external fun nativeVulkanSubmitSlabFrame(vkHandle: Long, pairHandle: Long): Double
    private external fun nativeVulkanSuspendAndDrain(vkHandle: Long, maxWaitMs: Double): Double
    private external fun nativeVulkanResumeSubmissions(vkHandle: Long)
    private external fun nativeVulkanGetDiagnostics(vkHandle: Long, outDiag: IntArray)
    private external fun nativeVulkanDestroyContext(vkHandle: Long)

    class ZeratulSession(reducedMotion: Boolean = false) : AutoCloseable {
        val lock = Any()
        var handle: Long = nativeZeratulCreate(if (reducedMotion) 1 else 0)
            private set

        private var liveHeaderBuf: ByteBuffer = (nativeZeratulGetHeaderBuffer(handle)
            ?: ByteBuffer.allocateDirect(SIZEOF_GPU_DRAW_SLAB_HEADER)).order(ByteOrder.LITTLE_ENDIAN)
        private var liveInstancesBuf: ByteBuffer = (nativeZeratulGetInstancesBuffer(handle)
            ?: ByteBuffer.allocateDirect(128 * SIZEOF_UI3D_INSTANCE)).order(ByteOrder.LITTLE_ENDIAN)
        private var liveGlyphsBuf: ByteBuffer = (nativeZeratulGetGlyphsBuffer(handle)
            ?: ByteBuffer.allocateDirect(512 * SIZEOF_GLYPH_QUAD_INSTANCE)).order(ByteOrder.LITTLE_ENDIAN)
        private var liveA11yBuf: ByteBuffer = (nativeZeratulGetA11yBuffer(handle)
            ?: ByteBuffer.allocateDirect(32 * SIZEOF_A11Y_NODE_RECT)).order(ByteOrder.LITTLE_ENDIAN)
        private var liveLabelsBuf: ByteBuffer = (nativeZeratulGetLabelsBuffer(handle)
            ?: ByteBuffer.allocateDirect(1024)).order(ByteOrder.LITTLE_ENDIAN)
        private var liveStateBuf: ByteBuffer = (nativeZeratulGetStateBuffer(handle)
            ?: ByteBuffer.allocateDirect(232)).order(ByteOrder.LITTLE_ENDIAN)

        val headerBuf: ByteBuffer
            get() = synchronized(lock) { if (handle == 0L) emptyHeaderBuf else liveHeaderBuf }
        val instancesBuf: ByteBuffer
            get() = synchronized(lock) { if (handle == 0L) emptyZeratulInstancesBuf else liveInstancesBuf }
        val glyphsBuf: ByteBuffer
            get() = synchronized(lock) { if (handle == 0L) emptyZeratulGlyphsBuf else liveGlyphsBuf }
        val a11yBuf: ByteBuffer
            get() = synchronized(lock) { if (handle == 0L) emptyZeratulA11yBuf else liveA11yBuf }
        val labelsBuf: ByteBuffer
            get() = synchronized(lock) { if (handle == 0L) emptyLabelsBuf else liveLabelsBuf }
        val stateBuf: ByteBuffer
            get() = synchronized(lock) { if (handle == 0L) emptyZeratulStateBuf else liveStateBuf }

        val isStatic: Boolean
            get() = synchronized(lock) { handle == 0L || nativeZeratulIsStatic(handle) }

        val instanceCount: Int
            get() = synchronized(lock) { if (handle == 0L) 0 else liveHeaderBuf.getInt(8) }

        val glyphCount: Int
            get() = synchronized(lock) { if (handle == 0L) 0 else liveHeaderBuf.getInt(12) }

        val a11yCount: Int
            get() = synchronized(lock) { if (handle == 0L) 0 else liveHeaderBuf.getInt(16) }

        val hasInputAirlock: Boolean
            get() = synchronized(lock) { handle != 0L && liveHeaderBuf.getInt(20) != 0 }

        val frameSeq: Int
            get() = synchronized(lock) { if (handle == 0L) 0 else liveHeaderBuf.getInt(28) }

        val voiceRmsLevel: Float
            get() = synchronized(lock) { if (handle == 0L) 0f else liveStateBuf.getFloat(96) }

        fun voiceBar(index: Int): Float = synchronized(lock) {
            if (handle != 0L && index in 0..15) liveStateBuf.getFloat(100 + index * 4) else 0f
        }

        fun setGlyphCount(count: Int) = synchronized(lock) {
            if (handle != 0L) nativeZeratulSetGlyphCount(handle, count)
        }

        fun setGymTelemetry(jetsamPct: Int, thermalState: Int) = synchronized(lock) {
            if (handle != 0L) nativeZeratulSetGymTelemetry(handle, jetsamPct, thermalState)
        }

        fun clearTurns() = synchronized(lock) {
            if (handle != 0L) nativeZeratulClearTurns(handle)
        }

        fun upsertTurn(
            index0Based: Int,
            kind: Int,
            expanded: Boolean,
            burstCount: Int = 1,
            diffAdded: Int = 0,
            diffRemoved: Int = 0,
            approvalState: Int = ZAPPROVAL_PENDING,
            baseHeightPx: Int = 52,
            explicitHeightPx: Long = 0L,
            activeCount: Int
        ) = synchronized(lock) {
            if (handle != 0L) {
                nativeZeratulUpsertTurn(
                    handle, index0Based, kind, if (expanded) 1 else 0,
                    burstCount, diffAdded, diffRemoved, approvalState,
                    baseHeightPx, explicitHeightPx, activeCount
                )
            }
        }

        fun fenwickTotalHeightPx(): Long = synchronized(lock) {
            if (handle == 0L) 0L else nativeZeratulFenwickTotalHeightPx(handle)
        }

        fun fenwickPrefixPx(count: Int): Long = synchronized(lock) {
            if (handle == 0L) 0L else nativeZeratulFenwickPrefixPx(handle, count)
        }

        fun fenwickFirstVisible(scrollTopPx: Long): Int = synchronized(lock) {
            if (handle == 0L) 0 else nativeZeratulFenwickFirstVisible(handle, scrollTopPx)
        }

        fun approvalInit(slot: Int, approvalId: Long, riskBps: Int) = synchronized(lock) {
            if (handle != 0L) nativeZeratulApprovalInit(handle, slot, approvalId, riskBps)
        }

        fun approvalSettle(slot: Int, approvalId: Long, decision: Int, epoch: Long): Boolean = synchronized(lock) {
            handle != 0L && nativeZeratulApprovalSettle(handle, slot, approvalId, decision, epoch)
        }

        fun setDraft(text: String) = synchronized(lock) {
            if (handle != 0L) nativeZeratulSetDraft(handle, text.toByteArray(Charsets.UTF_8))
        }

        fun getDraft(): String = synchronized(lock) {
            if (handle == 0L) "" else nativeZeratulGetDraft(handle).toString(Charsets.UTF_8)
        }

        fun applyDictationRange(startByte: Int, endByte: Int, insertText: String, nowMs: Long): Int = synchronized(lock) {
            if (handle == 0L) -1 else nativeZeratulApplyDictationRange(
                handle, startByte, endByte, insertText.toByteArray(Charsets.UTF_8), nowMs
            )
        }

        fun undoDictation(nowMs: Long): Boolean = synchronized(lock) {
            handle != 0L && nativeZeratulUndoDictation(handle, nowMs)
        }

        fun hasDictationUndo(nowMs: Long): Boolean = synchronized(lock) {
            handle != 0L && nativeZeratulHasDictationUndo(handle, nowMs)
        }

        fun ingestVoicePcm(rmsQ15: Int, barsQ8: ByteArray, orbState: Int, isOpen: Boolean) = synchronized(lock) {
            if (handle != 0L) {
                nativeZeratulIngestVoicePcm(handle, rmsQ15, barsQ8, orbState, if (isOpen) 1 else 0)
            }
        }

        fun syncStateAndStep(
            isStreaming: Boolean,
            isFollowingTail: Boolean,
            menuOpen: Boolean,
            composerFocused: Boolean,
            composerLines: Int,
            scrollTopPx: Long,
            keyboardInsetPt: Float,
            gymOpen: Boolean,
            gymStage: Int,
            gymProgressPct: Int,
            vw: Float,
            vh: Float,
            dpr: Float,
            topIn: Float,
            botIn: Float,
            dtRaw: Float
        ): Boolean = synchronized(lock) {
            handle != 0L && nativeZeratulSyncStateAndStep(
                handle,
                if (isStreaming) 1 else 0,
                if (isFollowingTail) 1 else 0,
                if (menuOpen) 1 else 0,
                if (composerFocused) 1 else 0,
                composerLines,
                scrollTopPx,
                keyboardInsetPt,
                if (gymOpen) 1 else 0,
                gymStage,
                gymProgressPct,
                vw, vh, dpr, topIn, botIn, dtRaw
            )
        }

        override fun close() = synchronized(lock) {
            val h = handle
            if (h != 0L) {
                handle = 0L
                liveHeaderBuf = emptyHeaderBuf
                liveInstancesBuf = emptyZeratulInstancesBuf
                liveGlyphsBuf = emptyZeratulGlyphsBuf
                liveA11yBuf = emptyZeratulA11yBuf
                liveLabelsBuf = emptyLabelsBuf
                liveStateBuf = emptyZeratulStateBuf
                nativeZeratulDestroy(h)
            }
        }
    }

    private external fun nativeZeratulCoerceUiMode(rawMode: Int): Int
    private external fun nativeZeratulIsExploratoryTool(toolKind: Int): Boolean
    private external fun nativeZeratulShouldCoalesceBurst(prevTurnKind: Int, nextToolKind: Int): Boolean
    private external fun nativeZeratulComposerHeightPt(lineCount: Int): Float
    private external fun nativeZeratulScrollFollowNext(
        isFollowingTail: Boolean,
        atBottom: Boolean,
        eventCode: Int
    ): Boolean
    private external fun nativeZeratulScrollTargetTop(
        isFollowingTail: Boolean,
        currentTopPx: Long,
        viewportHPx: Long,
        keyboardInsetPx: Long,
        nextTotalHPx: Long
    ): Long
    private external fun nativeZeratulCreate(reducedMotion: Int): Long
    private external fun nativeZeratulDestroy(handle: Long)
    private external fun nativeZeratulGetHeaderBuffer(handle: Long): ByteBuffer?
    private external fun nativeZeratulGetInstancesBuffer(handle: Long): ByteBuffer?
    private external fun nativeZeratulGetGlyphsBuffer(handle: Long): ByteBuffer?
    private external fun nativeZeratulSetGlyphCount(handle: Long, glyphCount: Int)
    private external fun nativeZeratulSetGymTelemetry(handle: Long, jetsamPct: Int, thermalState: Int)
    private external fun nativeZeratulGetA11yBuffer(handle: Long): ByteBuffer?
    private external fun nativeZeratulGetLabelsBuffer(handle: Long): ByteBuffer?
    private external fun nativeZeratulGetStateBuffer(handle: Long): ByteBuffer?
    private external fun nativeZeratulClearTurns(handle: Long)
    private external fun nativeZeratulUpsertTurn(
        handle: Long,
        index0Based: Int,
        kind: Int,
        expanded: Int,
        burstCount: Int,
        diffAdded: Int,
        diffRemoved: Int,
        approvalState: Int,
        baseHeightPx: Int,
        explicitHeightPx: Long,
        activeCount: Int
    )
    private external fun nativeZeratulFenwickTotalHeightPx(handle: Long): Long
    private external fun nativeZeratulFenwickPrefixPx(handle: Long, count: Int): Long
    private external fun nativeZeratulFenwickFirstVisible(handle: Long, scrollTopPx: Long): Int
    private external fun nativeZeratulApprovalInit(handle: Long, slot: Int, approvalId: Long, riskBps: Int)
    private external fun nativeZeratulApprovalSettle(
        handle: Long,
        slot: Int,
        approvalId: Long,
        decision: Int,
        epoch: Long
    ): Boolean
    private external fun nativeZeratulSetDraft(handle: Long, utf8Bytes: ByteArray)
    private external fun nativeZeratulGetDraft(handle: Long): ByteArray
    private external fun nativeZeratulApplyDictationRange(
        handle: Long,
        startByte: Int,
        endByte: Int,
        insertUtf8: ByteArray,
        nowMs: Long
    ): Int
    private external fun nativeZeratulUndoDictation(handle: Long, nowMs: Long): Boolean
    private external fun nativeZeratulHasDictationUndo(handle: Long, nowMs: Long): Boolean
    private external fun nativeZeratulIngestVoicePcm(
        handle: Long,
        rmsQ15: Int,
        barsQ8: ByteArray,
        orbState: Int,
        isOpen: Int
    )
    private external fun nativeZeratulIsStatic(handle: Long): Boolean
    private external fun nativeZeratulSyncStateAndStep(
        handle: Long,
        isStreaming: Int,
        isFollowingTail: Int,
        menuOpen: Int,
        composerFocused: Int,
        composerLines: Int,
        scrollTopPx: Long,
        keyboardInsetPt: Float,
        gymOpen: Int,
        gymStage: Int,
        gymProgressPct: Int,
        vw: Float,
        vh: Float,
        dpr: Float,
        topIn: Float,
        botIn: Float,
        dtRaw: Float
    ): Boolean
    private external fun nativeVulkanSubmitZeratulFrame(vkHandle: Long, zeratulHandle: Long): Double

    fun zeratulCoerceUiMode(rawMode: Int): Int = nativeZeratulCoerceUiMode(rawMode)
    fun zeratulIsExploratoryTool(toolKind: Int): Boolean = nativeZeratulIsExploratoryTool(toolKind)
    fun zeratulShouldCoalesceBurst(prevTurnKind: Int, nextToolKind: Int): Boolean =
        nativeZeratulShouldCoalesceBurst(prevTurnKind, nextToolKind)
    fun zeratulComposerHeightPt(lineCount: Int): Float = nativeZeratulComposerHeightPt(lineCount)
    fun zeratulScrollFollowNext(isFollowingTail: Boolean, atBottom: Boolean, eventCode: Int): Boolean =
        nativeZeratulScrollFollowNext(isFollowingTail, atBottom, eventCode)
    fun zeratulScrollTargetTop(
        isFollowingTail: Boolean,
        currentTopPx: Long,
        viewportHPx: Long,
        keyboardInsetPx: Long,
        nextTotalHPx: Long
    ): Long = nativeZeratulScrollTargetTop(
        isFollowingTail, currentTopPx, viewportHPx, keyboardInsetPx, nextTotalHPx
    )

    fun schemaId(): String = nativeSchemaId().toString(Charsets.UTF_8)
    fun quantizeShift(offsetPt: Float, dpr: Float): Float = nativeQuantizeShift(offsetPt, dpr)

    fun abiSizes(): AbiSizes {
        val out = IntArray(6)
        nativeAbiSizes(out)
        return AbiSizes(
            themeGpuGlobals = out[0],
            ui3dInstance = out[1],
            glyphQuadInstance = out[2],
            inputAirlockRect = out[3],
            a11yNodeRect = out[4],
            gpuDrawSlabHeader = out[5]
        )
    }

    fun projectWorldRect(
        cx: Float, cy: Float, cz: Float,
        hx: Float, hy: Float, hz: Float,
        vw: Float, vh: Float
    ): FloatArray {
        val out = FloatArray(4)
        nativeProjectWorldRect(cx, cy, cz, hx, hy, hz, vw, vh, out)
        return out
    }

    fun hitTestWorldRect(
        tx: Float, ty: Float,
        cx: Float, cy: Float, cz: Float,
        hx: Float, hy: Float, hz: Float,
        vw: Float, vh: Float,
        padPt: Float
    ): Boolean = nativeHitTestWorldRect(tx, ty, cx, cy, cz, hx, hy, hz, vw, vh, padPt)

    fun verifySlabBytes(
        rawBytes: ByteArray,
        maxInstances: Int = 24,
        maxGlyphs: Int = 64,
        maxA11y: Int = 24
    ): Boolean = nativeVerifySlabBytes(rawBytes, maxInstances, maxGlyphs, maxA11y)
}
