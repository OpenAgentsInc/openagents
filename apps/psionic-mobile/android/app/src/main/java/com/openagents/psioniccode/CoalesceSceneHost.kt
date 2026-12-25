package com.openagents.psioniccode

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.Shader
import android.graphics.Typeface
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.graphics.PorterDuff
import android.graphics.PorterDuffColorFilter
import java.nio.ByteBuffer
import android.text.InputType
import android.text.Layout
import android.text.StaticLayout
import android.text.TextPaint
import android.util.TypedValue
import android.view.Choreographer
import android.view.Gravity
import android.view.MotionEvent
import android.view.SurfaceHolder
import android.view.SurfaceView
import android.view.View
import android.view.ViewGroup
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityNodeProvider
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.widget.EditText
import android.widget.FrameLayout
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Reusable Android Vulkan (`coax spirv` via `dlopen("libvulkan.so")`) + `StaticLayout` Tiled
 * Glyph Atlas + Surgical 1:1 `EditText` `InputAirlock` + `AccessibilityNodeProvider` `A11yAirlock`
 * scene host (`#15079`, `SPEC.md` §2.4 & §3.2).
 */
class CoalesceStaticLayoutGlyphAtlas(
    private val density: Float,
    context: Context? = null
) {
    data class AtlasTile(
        val srcRect: Rect,
        val widthPt: Float,
        val heightPt: Float
    )

    private data class TileKey(
        val text: String,
        val isMono: Boolean,
        val sizeTenthsPt: Int,
        val weight: Int
    )

    private data class DirtyRegion(val x: Int, val y: Int, val w: Int, val h: Int)

    companion object {
        const val CAM_TILE_X = 768
        const val CAM_TILE_Y = 0
        const val CAM_TILE_SIZE = 256
    }

    val atlasWidthPx: Int = 1024
    val atlasHeightPx: Int = 1024
    val atlasBitmap: Bitmap = Bitmap.createBitmap(atlasWidthPx, atlasHeightPx, Bitmap.Config.ARGB_8888)
    private val atlasCanvas = Canvas(atlasBitmap)
    private val textPaint = TextPaint(Paint.ANTI_ALIAS_FLAG or Paint.SUBPIXEL_TEXT_FLAG).apply {
        color = Color.WHITE
    }
    private val drawDstRect = RectF()
    private val camSrcRect = Rect()
    private val camDstRect = Rect(CAM_TILE_X, CAM_TILE_Y, CAM_TILE_X + CAM_TILE_SIZE, CAM_TILE_Y + CAM_TILE_SIZE)
    private val camPaint = Paint(Paint.FILTER_BITMAP_FLAG)
    private val colorFilterCache = HashMap<Int, PorterDuffColorFilter>(16)
    private val dirtyRegions = ArrayList<DirtyRegion>(16)
    private var uploadScratch = IntArray(16384)
    private var fullUploadNeeded = true

    private val assetManager = context?.assets
    private val sansAssetPath: String? = listOf(
        "fonts/PsionicSans-Variable.ttf",
        "PsionicSans-Variable.ttf",
        "WebUI/fonts/PsionicSans-Variable.ttf"
    ).firstOrNull { path ->
        val am = assetManager
        am != null && runCatching { am.open(path).close(); true }.getOrDefault(false)
    }
    private val monoAssetPath: String? = listOf(
        "fonts/PsionicMono-Variable.ttf",
        "PsionicMono-Variable.ttf",
        "WebUI/fonts/PsionicMono-Variable.ttf"
    ).firstOrNull { path ->
        val am = assetManager
        am != null && runCatching { am.open(path).close(); true }.getOrDefault(false)
    }

    private val baseSans: Typeface = Typeface.create("sans-serif", Typeface.NORMAL)
    private val baseMono: Typeface = Typeface.create(Typeface.MONOSPACE, Typeface.NORMAL)
    private val typefaceCache = HashMap<Int, Typeface>(8)

    private val tiles = HashMap<TileKey, AtlasTile>(128)
    private var cursorX: Int = 2
    private var cursorY: Int = 2
    private var shelfHeight: Int = 0

    var rasterizedTileCount: Int = 0
        private set

    private fun resolveTypeface(isMono: Boolean, weight: Int): Typeface {
        val clampedWeight = weight.coerceIn(300, 800)
        val cacheKey = (if (isMono) 10_000 else 0) + clampedWeight
        typefaceCache[cacheKey]?.let { return it }
        val am = assetManager
        val assetPath = if (isMono) monoAssetPath else sansAssetPath
        val tf = if (am != null && assetPath != null && Build.VERSION.SDK_INT >= 26) {
            runCatching {
                Typeface.Builder(am, assetPath)
                    .setFontVariationSettings("'wght' $clampedWeight")
                    .build()
            }.getOrNull()
        } else {
            null
        } ?: if (Build.VERSION.SDK_INT >= 28) {
            Typeface.create(if (isMono) baseMono else baseSans, clampedWeight, false)
        } else {
            Typeface.create(
                if (isMono) baseMono else baseSans,
                if (clampedWeight >= 600) Typeface.BOLD else Typeface.NORMAL
            )
        }
        typefaceCache[cacheKey] = tf
        return tf
    }

    fun resolveTile(text: String, isMono: Boolean, fontSizePt: Float, weight: Int = if (isMono) 450 else 550): AtlasTile? {
        if (text.isEmpty() || atlasBitmap.isRecycled) return null
        val key = TileKey(
            text = text,
            isMono = isMono,
            sizeTenthsPt = (fontSizePt * 10f).roundToInt(),
            weight = weight
        )
        tiles[key]?.let { return it }

        val scale = max(1f, density)
        textPaint.typeface = resolveTypeface(isMono, weight)
        if (Build.VERSION.SDK_INT >= 26) {
            runCatching { textPaint.fontVariationSettings = "'wght' ${weight.coerceIn(300, 800)}" }
        }
        textPaint.textSize = fontSizePt * scale
        textPaint.color = Color.WHITE

        val desiredWidthPx = ceil(Layout.getDesiredWidth(text, textPaint)).toInt().coerceAtLeast(1)
        val staticLayout = StaticLayout.Builder
            .obtain(text, 0, text.length, textPaint, desiredWidthPx + 4)
            .setAlignment(Layout.Alignment.ALIGN_NORMAL)
            .setIncludePad(false)
            .build()

        val padPx = 2
        val maxRowWidth = if (cursorY < CAM_TILE_SIZE + 4) (CAM_TILE_X - 4) else (atlasWidthPx - 4)
        val tileW = (desiredWidthPx + padPx * 2).coerceAtMost(maxRowWidth)
        val tileH = (staticLayout.height + padPx * 2).coerceAtLeast(4).coerceAtMost(atlasHeightPx - 4)

        val rowLimit = if (cursorY < CAM_TILE_SIZE + 4) (CAM_TILE_X - 2) else atlasWidthPx
        if (cursorX + tileW + 2 > rowLimit) {
            cursorX = 2
            cursorY += shelfHeight + 2
            shelfHeight = 0
        }
        if (cursorY + tileH + 2 > atlasHeightPx) {
            atlasBitmap.eraseColor(Color.TRANSPARENT)
            tiles.clear()
            dirtyRegions.clear()
            fullUploadNeeded = true
            cursorX = 2
            cursorY = 2
            shelfHeight = 0
        }

        atlasCanvas.save()
        atlasCanvas.clipRect(cursorX, cursorY, cursorX + tileW, cursorY + tileH)
        atlasCanvas.drawColor(Color.TRANSPARENT, PorterDuff.Mode.CLEAR)
        atlasCanvas.translate((cursorX + padPx).toFloat(), (cursorY + padPx).toFloat())
        staticLayout.draw(atlasCanvas)
        atlasCanvas.restore()

        dirtyRegions.add(DirtyRegion(cursorX, cursorY, tileW, tileH))
        val src = Rect(
            cursorX + padPx,
            cursorY + padPx,
            cursorX + padPx + min(desiredWidthPx, tileW - padPx * 2),
            cursorY + padPx + staticLayout.height
        )
        cursorX += tileW + 2
        shelfHeight = max(shelfHeight, tileH)
        rasterizedTileCount += 1

        val tile = AtlasTile(
            srcRect = src,
            widthPt = src.width() / scale,
            heightPt = src.height() / scale
        )
        tiles[key] = tile
        return tile
    }

    fun updateCameraPreviewTile(preview: Bitmap?) {
        if (preview == null || preview.isRecycled || atlasBitmap.isRecycled) return
        camSrcRect.set(0, 0, preview.width, preview.height)
        atlasCanvas.save()
        atlasCanvas.clipRect(camDstRect)
        atlasCanvas.drawBitmap(preview, camSrcRect, camDstRect, camPaint)
        atlasCanvas.restore()
        dirtyRegions.add(DirtyRegion(CAM_TILE_X, CAM_TILE_Y, CAM_TILE_SIZE, CAM_TILE_SIZE))
    }

    fun flushToVulkan(vk: CoalesceUi3dNative.VulkanContext) {
        if (atlasBitmap.isRecycled) return
        if (fullUploadNeeded) {
            val total = atlasWidthPx * atlasHeightPx
            if (uploadScratch.size < total) uploadScratch = IntArray(total)
            atlasBitmap.getPixels(uploadScratch, 0, atlasWidthPx, 0, 0, atlasWidthPx, atlasHeightPx)
            if (vk.uploadAtlasRegion(0, 0, atlasWidthPx, atlasHeightPx, uploadScratch)) {
                fullUploadNeeded = false
                dirtyRegions.clear()
            }
            return
        }
        if (dirtyRegions.isEmpty()) return
        var allUploaded = true
        for (i in 0 until dirtyRegions.size) {
            val r = dirtyRegions[i]
            val needed = r.w * r.h
            if (needed <= 0) continue
            if (uploadScratch.size < needed) uploadScratch = IntArray(needed)
            atlasBitmap.getPixels(uploadScratch, 0, r.w, r.x, r.y, r.w, r.h)
            if (!vk.uploadAtlasRegion(r.x, r.y, r.w, r.h, uploadScratch)) {
                allUploaded = false
                break
            }
        }
        if (allUploaded) {
            dirtyRegions.clear()
        }
    }

    fun packShiftedRun(
        glyphsBuf: ByteBuffer,
        quadIndex: Int,
        maxQuads: Int,
        text: String,
        isMono: Boolean,
        fontSizePt: Float,
        weight: Int,
        xPt: Float,
        yPt: Float,
        shiftXPt: Float,
        shiftYPt: Float,
        colorArgb: Int,
        alignCenter: Boolean = false,
        clipMinXPt: Float = 0f,
        clipMinYPt: Float = 0f,
        clipMaxXPt: Float = 16384f,
        clipMaxYPt: Float = 16384f
    ): Int {
        if (quadIndex >= maxQuads) return quadIndex
        val tile = resolveTile(text, isMono, fontSizePt, weight) ?: return quadIndex
        val qx = CoalesceUi3dNative.quantizeShift(xPt + shiftXPt, density)
        val qy = CoalesceUi3dNative.quantizeShift(yPt + shiftYPt, density)
        val drawXPt = if (alignCenter) qx - tile.widthPt * 0.5f else qx

        val base = quadIndex * CoalesceUi3dNative.SIZEOF_GLYPH_QUAD_INSTANCE
        if (base + CoalesceUi3dNative.SIZEOF_GLYPH_QUAD_INSTANCE > glyphsBuf.capacity()) return quadIndex

        val invW = 1f / atlasWidthPx.toFloat()
        val invH = 1f / atlasHeightPx.toFloat()
        glyphsBuf.putFloat(base + 0, drawXPt)
        glyphsBuf.putFloat(base + 4, qy)
        glyphsBuf.putFloat(base + 8, tile.widthPt)
        glyphsBuf.putFloat(base + 12, tile.heightPt)

        glyphsBuf.putFloat(base + 16, tile.srcRect.left * invW)
        glyphsBuf.putFloat(base + 20, tile.srcRect.top * invH)
        glyphsBuf.putFloat(base + 24, tile.srcRect.right * invW)
        glyphsBuf.putFloat(base + 28, tile.srcRect.bottom * invH)

        glyphsBuf.putFloat(base + 32, Color.red(colorArgb) / 255f)
        glyphsBuf.putFloat(base + 36, Color.green(colorArgb) / 255f)
        glyphsBuf.putFloat(base + 40, Color.blue(colorArgb) / 255f)
        glyphsBuf.putFloat(base + 44, Color.alpha(colorArgb) / 255f)

        glyphsBuf.putFloat(base + 48, clipMinXPt)
        glyphsBuf.putFloat(base + 52, clipMinYPt)
        glyphsBuf.putFloat(base + 56, clipMaxXPt)
        glyphsBuf.putFloat(base + 60, clipMaxYPt)
        return quadIndex + 1
    }

    fun packCameraPreviewQuad(
        glyphsBuf: ByteBuffer,
        quadIndex: Int,
        maxQuads: Int,
        xPt: Float,
        yPt: Float,
        wPt: Float,
        hPt: Float
    ): Int {
        if (quadIndex >= maxQuads) return quadIndex
        val base = quadIndex * CoalesceUi3dNative.SIZEOF_GLYPH_QUAD_INSTANCE
        if (base + CoalesceUi3dNative.SIZEOF_GLYPH_QUAD_INSTANCE > glyphsBuf.capacity()) return quadIndex
        val invW = 1f / atlasWidthPx.toFloat()
        val invH = 1f / atlasHeightPx.toFloat()
        val inset = 4f
        glyphsBuf.putFloat(base + 0, xPt + inset)
        glyphsBuf.putFloat(base + 4, yPt + inset)
        glyphsBuf.putFloat(base + 8, max(8f, wPt - inset * 2f))
        glyphsBuf.putFloat(base + 12, max(8f, hPt - inset * 2f))
        glyphsBuf.putFloat(base + 16, (CAM_TILE_X + 1) * invW)
        glyphsBuf.putFloat(base + 20, (CAM_TILE_Y + 1) * invH)
        glyphsBuf.putFloat(base + 24, (CAM_TILE_X + CAM_TILE_SIZE - 1) * invW)
        glyphsBuf.putFloat(base + 28, (CAM_TILE_Y + CAM_TILE_SIZE - 1) * invH)
        glyphsBuf.putFloat(base + 32, 1f)
        glyphsBuf.putFloat(base + 36, 1f)
        glyphsBuf.putFloat(base + 40, 1f)
        glyphsBuf.putFloat(base + 44, 1f)
        glyphsBuf.putFloat(base + 48, xPt + inset)
        glyphsBuf.putFloat(base + 52, yPt + inset)
        glyphsBuf.putFloat(base + 56, xPt + wPt - inset)
        glyphsBuf.putFloat(base + 60, yPt + hPt - inset)
        return quadIndex + 1
    }

    fun drawShiftedRun(
        canvas: Canvas,
        paint: Paint,
        text: String,
        isMono: Boolean,
        fontSizePt: Float,
        weight: Int,
        xPt: Float,
        yPt: Float,
        shiftXPt: Float,
        shiftYPt: Float,
        colorArgb: Int,
        alignCenter: Boolean = false
    ) {
        if (atlasBitmap.isRecycled) return
        val tile = resolveTile(text, isMono, fontSizePt, weight) ?: return
        val qx = CoalesceUi3dNative.quantizeShift(xPt + shiftXPt, density)
        val qy = CoalesceUi3dNative.quantizeShift(yPt + shiftYPt, density)
        val drawXPt = if (alignCenter) qx - tile.widthPt * 0.5f else qx
        val dstLeft = drawXPt * density
        val dstTop = qy * density
        drawDstRect.set(
            dstLeft,
            dstTop,
            dstLeft + tile.widthPt * density,
            dstTop + tile.heightPt * density
        )
        val filter = colorFilterCache.getOrPut(colorArgb) {
            PorterDuffColorFilter(colorArgb, PorterDuff.Mode.SRC_IN)
        }
        paint.colorFilter = filter
        paint.alpha = Color.alpha(colorArgb)
        canvas.drawBitmap(atlasBitmap, tile.srcRect, drawDstRect, paint)
        paint.colorFilter = null
        paint.alpha = 255
    }

    fun shutdown() {
        dirtyRegions.clear()
        if (!atlasBitmap.isRecycled) {
            atlasBitmap.recycle()
        }
    }
}

class CoalesceSceneHost(context: Context) : FrameLayout(context), Choreographer.FrameCallback {
    data class A11ySnapshotNode(
        val virtualId: Int,
        val nodeId: Long,
        val role: Int,
        val label: String,
        val boundsPx: Rect
    )

    data class OverlayTextModel(
        val statusError: String? = null,
        val statusBusy: String? = null,
        val confirmHostName: String = "Studio Mac",
        val confirmAuthority: String = "127.0.0.1:4096",
        val confirmCode: String? = null,
        val lanHosts: List<DiscoveredLanHostRecord> = emptyList(),
        val hasCameraFeed: Boolean = false,
        val cameraPreviewBitmap: Bitmap? = null
    )

    val density: Float = resources.displayMetrics.density.coerceAtLeast(1f)
    val glyphAtlas = CoalesceStaticLayoutGlyphAtlas(density, context)
    val vulkanContext = CoalesceUi3dNative.VulkanContext()

    val surfaceView: SurfaceView = SurfaceView(context)
    val slabCanvasView: SlabCanvasView = SlabCanvasView(context)
    val inputAirlock: EditText = EditText(context)

    var pairSession: CoalesceUi3dNative.PairSession? = null
    var reducedMotion: Boolean = false
    var overlayModel: OverlayTextModel = OverlayTextModel()
    var onSceneAction: ((Int) -> Unit)? = null
    var onSubmitInputText: ((String) -> Unit)? = null

    var isRenderLoopPaused: Boolean = true
        private set
    var lastFrameDurationMs: Double = 0.0
        private set
    var lastVulkanSubmitMs: Double = 0.0
        private set
    var lastDrainDurationMs: Double = 0.0
        private set
    var renderedFrameCount: Int = 0
        private set

    private var lastFrameNanos: Long = 0L
    private var hostStarted: Boolean = true
    private val a11yNodes = ArrayList<A11ySnapshotNode>(16)
    private val labelScratch = ByteArray(256)
    private val screenLoc = IntArray(2)

    init {
        setBackgroundColor(Color.BLACK)
        clipChildren = false
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_YES

        // Fullscreen Vulkan Swapchain SurfaceView (`onStop` / `surfaceDestroyed` <= 150 ms drain)
        surfaceView.layoutParams = LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        )
        surfaceView.holder.addCallback(object : SurfaceHolder.Callback {
            override fun surfaceCreated(holder: SurfaceHolder) {
                if (hostStarted) {
                    vulkanContext.resumeSubmissions()
                }
            }

            override fun surfaceChanged(holder: SurfaceHolder, format: Int, width: Int, height: Int) {
                if (width > 0 && height > 0) {
                    val ok = vulkanContext.attachSurface(holder.surface, width, height)
                    val hwShaders = vulkanContext.diagnostics().shaderModulesReady == 4
                    slabCanvasView.visibility = if (ok && hwShaders) View.GONE else View.VISIBLE
                }
                if (hostStarted) {
                    vulkanContext.resumeSubmissions()
                    stepAndSyncImmediate(1f / 120f)
                    wakeRenderLoop()
                }
            }

            override fun surfaceDestroyed(holder: SurfaceHolder) {
                lastDrainDurationMs = vulkanContext.suspendAndDrain(150.0)
                vulkanContext.detachSurface()
                slabCanvasView.visibility = View.VISIBLE
            }
        })
        addView(surfaceView)

        slabCanvasView.layoutParams = LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        )
        slabCanvasView.visibility = if (vulkanContext.diagnostics().shaderModulesReady == 4) View.GONE else View.VISIBLE
        addView(slabCanvasView)

        inputAirlock.apply {
            background = null
            setBackgroundColor(Color.TRANSPARENT)
            setTextColor(Color.rgb(245, 246, 248))
            setHintTextColor(Color.argb(120, 152, 158, 172))
            hint = "Paste pair link"
            contentDescription = "Paste pair link"
            setSingleLine(true)
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
            imeOptions = EditorInfo.IME_ACTION_GO or EditorInfo.IME_FLAG_NO_EXTRACT_UI
            gravity = Gravity.CENTER_VERTICAL or Gravity.START
            setTextSize(TypedValue.COMPLEX_UNIT_DIP, 14f)
            setPadding((12f * density).roundToInt(), 0, (12f * density).roundToInt(), 0)
            visibility = View.GONE
            setOnFocusChangeListener { _, hasFocus ->
                val sess = pairSession
                if (sess != null) {
                    sess.setModeAndFlags(
                        mode = sess.mode,
                        inputFocused = hasFocus,
                        hasCameraFrame = overlayModel.hasCameraFeed || overlayModel.cameraPreviewBitmap != null,
                        lanCount = overlayModel.lanHosts.size,
                        reducedMotion = reducedMotion
                    )
                    wakeRenderLoop()
                }
            }
            setOnEditorActionListener { v, actionId, _ ->
                if (actionId == EditorInfo.IME_ACTION_GO || actionId == EditorInfo.IME_ACTION_DONE) {
                    onSubmitInputText?.invoke(v.text?.toString().orEmpty())
                    true
                } else {
                    false
                }
            }
        }
        addView(inputAirlock, LayoutParams(0, 0))
    }

    fun wakeRenderLoop() {
        if (!hostStarted) return
        if (isRenderLoopPaused) {
            isRenderLoopPaused = false
            lastFrameNanos = 0L
            Choreographer.getInstance().postFrameCallback(this)
        }
    }

    fun onHostStop(): Double {
        hostStarted = false
        isRenderLoopPaused = true
        Choreographer.getInstance().removeFrameCallback(this)
        lastDrainDurationMs = vulkanContext.suspendAndDrain(150.0)
        return lastDrainDurationMs
    }

    fun onHostStart() {
        hostStarted = true
        vulkanContext.resumeSubmissions()
        wakeRenderLoop()
    }

    fun shutdown() {
        onHostStop()
        inputAirlock.onFocusChangeListener = null
        pairSession = null
        vulkanContext.close()
        glyphAtlas.shutdown()
    }

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        super.onSizeChanged(w, h, oldw, oldh)
        if (w > 0 && h > 0) {
            stepAndSyncImmediate(0.016f)
            wakeRenderLoop()
        }
    }

    override fun doFrame(frameTimeNanos: Long) {
        if (!hostStarted) {
            isRenderLoopPaused = true
            return
        }
        val dtSec = if (lastFrameNanos == 0L) {
            1f / 120f
        } else {
            ((frameTimeNanos - lastFrameNanos) / 1_000_000_000.0).toFloat().coerceIn(0.001f, 0.05f)
        }
        lastFrameNanos = frameTimeNanos

        stepAndSyncImmediate(dtSec)
        if (slabCanvasView.visibility == View.VISIBLE) {
            slabCanvasView.invalidate()
        }

        val sess = pairSession
        if (sess == null || sess.isStatic) {
            isRenderLoopPaused = true
        } else {
            Choreographer.getInstance().postFrameCallback(this)
        }
    }

    fun stepAndSyncImmediate(dtRaw: Float) {
        val sess = pairSession ?: return
        val wPx = width.takeIf { it > 0 } ?: resources.displayMetrics.widthPixels
        val hPx = height.takeIf { it > 0 } ?: resources.displayMetrics.heightPixels
        val sf = surfaceView.holder.surfaceFrame
        if (!vulkanContext.swapchainReady && surfaceView.holder.surface?.isValid == true && sf.width() > 0 && sf.height() > 0) {
            val ok = vulkanContext.attachSurface(surfaceView.holder.surface, sf.width(), sf.height())
            val hwShaders = vulkanContext.diagnostics().shaderModulesReady == 4
            slabCanvasView.visibility = if (ok && hwShaders) View.GONE else View.VISIBLE
        }
        val vwPt = wPx / density
        val vhPt = hPx / density
        val topInPt = paddingTop / density
        val rightInPt = paddingRight / density
        val botInPt = paddingBottom / density
        val leftInPt = paddingLeft / density

        val t0 = SystemClock.elapsedRealtimeNanos()
        sess.step(
            vw = vwPt,
            vh = vhPt,
            dpr = density,
            topIn = topInPt,
            rightIn = rightInPt,
            botIn = botInPt,
            leftIn = leftInPt,
            themeCode = 2,
            dtRaw = dtRaw
        )
        packPairGlyphs(sess, vwPt)
        glyphAtlas.flushToVulkan(vulkanContext)
        lastVulkanSubmitMs = vulkanContext.submitSlabFrame(sess)
        if (slabCanvasView.visibility == View.VISIBLE) {
            slabCanvasView.invalidate()
        }
        syncInputAirlock(sess)
        syncA11ySnapshot(sess)
        val t1 = SystemClock.elapsedRealtimeNanos()
        lastFrameDurationMs = (t1 - t0) / 1_000_000.0
        renderedFrameCount += 1
    }

    private fun syncInputAirlock(sess: CoalesceUi3dNative.PairSession) {
        val hdr = sess.headerBuf
        val hasAirlock = hdr.getInt(20) != 0
        val flags = hdr.getInt(32 + 24)
        val visible = hasAirlock && (flags and CoalesceUi3dNative.AIRLOCK_VISIBLE) != 0

        if (!visible) {
            if (inputAirlock.visibility != View.GONE) {
                if (inputAirlock.hasFocus()) {
                    inputAirlock.clearFocus()
                    hideKeyboard()
                }
                inputAirlock.visibility = View.GONE
            }
            return
        }

        val xPx = (hdr.getFloat(32 + 0) * density).roundToInt()
        val yPx = (hdr.getFloat(32 + 4) * density).roundToInt()
        val wPx = (hdr.getFloat(32 + 8) * density).roundToInt().coerceAtLeast(48)
        val hPx = (hdr.getFloat(32 + 12) * density).roundToInt().coerceAtLeast(36)

        val lp = inputAirlock.layoutParams as LayoutParams
        if (lp.width != wPx || lp.height != hPx || lp.leftMargin != xPx || lp.topMargin != yPx) {
            lp.width = wPx
            lp.height = hPx
            lp.leftMargin = xPx
            lp.topMargin = yPx
            inputAirlock.layoutParams = lp
        }
        if (inputAirlock.visibility != View.VISIBLE) {
            inputAirlock.visibility = View.VISIBLE
        }
    }

    fun focusInputAirlock() {
        val sess = pairSession
        if (sess != null && inputAirlock.visibility == View.VISIBLE) {
            inputAirlock.requestFocus()
            val imm = context.getSystemService(Context.INPUT_METHOD_SERVICE) as? InputMethodManager
            imm?.showSoftInput(inputAirlock, InputMethodManager.SHOW_IMPLICIT)
        }
    }

    fun hideKeyboard() {
        if (inputAirlock.hasFocus()) {
            inputAirlock.clearFocus()
        }
        val imm = context.getSystemService(Context.INPUT_METHOD_SERVICE) as? InputMethodManager
        val token = inputAirlock.windowToken ?: windowToken
        if (token != null) {
            imm?.hideSoftInputFromWindow(token, 0)
        }
    }

    private fun packPairGlyphs(sess: CoalesceUi3dNative.PairSession, vwPt: Float) {
        val ibuf = sess.instancesBuf
        val gbuf = sess.glyphsBuf
        val count = sess.instanceCount.coerceIn(0, 24)
        if (count == 0) {
            sess.setGlyphCount(0)
            return
        }
        val maxQuads = 256
        var q = 0
        val centerXPt = vwPt * 0.5f
        val inkPrimary = Color.rgb(245, 246, 248)
        val inkMuted = Color.rgb(154, 160, 174)
        val inkAccent = Color.rgb(107, 195, 216)
        val inkAlert = Color.rgb(244, 108, 108)

        val isModalHome = sess.mode == CoalesceUi3dNative.PAIR_MODE_HOME && sess.stateBuf.getInt(4) != 0
        val homeOff = if (isModalHome) 1 else 0
        val firstY = ibuf.getFloat(homeOff * CoalesceUi3dNative.SIZEOF_UI3D_INSTANCE + 4)

        when (sess.mode) {
            CoalesceUi3dNative.PAIR_MODE_HOME -> {
                val cmdBase = homeOff * CoalesceUi3dNative.SIZEOF_UI3D_INSTANCE
                val cmdX = ibuf.getFloat(cmdBase + 0)
                val cmdY = ibuf.getFloat(cmdBase + 4)
                val cmdH = ibuf.getFloat(cmdBase + 12)
                q = glyphAtlas.packShiftedRun(
                    gbuf, q, maxQuads, "Psionic Code", false, 13f, 550,
                    cmdX + 2f, (cmdY - 82f).coerceAtLeast(14f), 0f, 0f, inkMuted
                )
                q = glyphAtlas.packShiftedRun(
                    gbuf, q, maxQuads, "Pair", false, 24f, 650,
                    cmdX + 2f, (cmdY - 58f).coerceAtLeast(34f), 0f, 0f, inkPrimary
                )
                if (isModalHome) {
                    val mx = ibuf.getFloat(0)
                    val my = ibuf.getFloat(4)
                    val mw = ibuf.getFloat(8)
                    val mh = ibuf.getFloat(12)
                    q = glyphAtlas.packShiftedRun(
                        gbuf, q, maxQuads, "Cancel", false, 13f, 550,
                        mx + mw * 0.5f, my + (mh - 16f) * 0.5f, 0f, 0f, inkMuted, alignCenter = true
                    )
                }
                val copied = sess.copyElapsedSec in 0f..1.45f
                q = glyphAtlas.packShiftedRun(
                    gbuf, q, maxQuads, if (copied) "Copied" else "Run on your Mac", false, 11.5f, 550,
                    cmdX + 2f, (cmdY - 21f).coerceAtLeast(62f), 0f, 0f, if (copied) inkAccent else inkMuted
                )
                q = glyphAtlas.packShiftedRun(
                    gbuf, q, maxQuads, "$ psi pair", true, 15f, 450,
                    cmdX + 14f, cmdY + (cmdH - 20f) * 0.5f, 0f, 0f, inkPrimary
                )
                if (count >= homeOff + 2) {
                    val b1 = (homeOff + 1) * CoalesceUi3dNative.SIZEOF_UI3D_INSTANCE
                    q = glyphAtlas.packShiftedRun(
                        gbuf, q, maxQuads, "Scan QR", false, 15.5f, 600,
                        ibuf.getFloat(b1) + ibuf.getFloat(b1 + 8) * 0.5f,
                        ibuf.getFloat(b1) * 0f + ibuf.getFloat(b1 + 4) + (ibuf.getFloat(b1 + 12) - 20f) * 0.5f,
                        0f, 0f, inkPrimary, alignCenter = true
                    )
                }
                if (count >= homeOff + 3 && inputAirlock.text.isNullOrEmpty()) {
                    val b2 = (homeOff + 2) * CoalesceUi3dNative.SIZEOF_UI3D_INSTANCE
                    q = glyphAtlas.packShiftedRun(
                        gbuf, q, maxQuads, "Manual code", false, 12.5f, 450,
                        ibuf.getFloat(b2) + 12f,
                        ibuf.getFloat(b2 + 4) + (ibuf.getFloat(b2 + 12) - 17f) * 0.5f,
                        0f, 0f, Color.argb(145, 134, 150, 174)
                    )
                }
                if (count >= homeOff + 4) {
                    val b3 = (homeOff + 3) * CoalesceUi3dNative.SIZEOF_UI3D_INSTANCE
                    q = glyphAtlas.packShiftedRun(
                        gbuf, q, maxQuads, "Connect", false, 12.5f, 600,
                        ibuf.getFloat(b3) + ibuf.getFloat(b3 + 8) * 0.5f,
                        ibuf.getFloat(b3 + 4) + (ibuf.getFloat(b3 + 12) - 16f) * 0.5f,
                        0f, 0f, inkPrimary, alignCenter = true
                    )
                }
                if (count >= homeOff + 5) {
                    val b4 = (homeOff + 4) * CoalesceUi3dNative.SIZEOF_UI3D_INSTANCE
                    q = glyphAtlas.packShiftedRun(
                        gbuf, q, maxQuads, overlayModel.statusBusy ?: "Scan network", false, 13.5f, 550,
                        ibuf.getFloat(b4) + ibuf.getFloat(b4 + 8) * 0.5f,
                        ibuf.getFloat(b4 + 4) + (ibuf.getFloat(b4 + 12) - 18f) * 0.5f,
                        0f, 0f, inkPrimary, alignCenter = true
                    )
                }
                overlayModel.statusError?.takeIf { it.isNotEmpty() }?.let { err ->
                    val b4 = (homeOff + 4).coerceAtMost(count - 1) * CoalesceUi3dNative.SIZEOF_UI3D_INSTANCE
                    val botY = ibuf.getFloat(b4 + 4) + ibuf.getFloat(b4 + 12) + 12f
                    q = glyphAtlas.packShiftedRun(
                        gbuf, q, maxQuads, err, false, 12.5f, 550,
                        centerXPt, botY, 0f, 0f, inkAlert, alignCenter = true
                    )
                }
            }

            CoalesceUi3dNative.PAIR_MODE_SCANNER -> {
                q = glyphAtlas.packShiftedRun(
                    gbuf, q, maxQuads, "Scan QR", false, 22f, 650,
                    centerXPt, (firstY - 38f).coerceAtLeast(38f), 0f, 0f, inkPrimary, alignCenter = true
                )
                val vx = ibuf.getFloat(0)
                val vy = ibuf.getFloat(4)
                val vw = ibuf.getFloat(8)
                val vh = ibuf.getFloat(12)
                if (overlayModel.hasCameraFeed) {
                    // Zero-copy Vulkan AHardwareBuffer VkImageView (`ds_camera`) renders directly inside qr_frame!
                } else if (overlayModel.cameraPreviewBitmap != null) {
                    q = glyphAtlas.packCameraPreviewQuad(gbuf, q, maxQuads, vx, vy, vw, vh)
                } else {
                    q = glyphAtlas.packShiftedRun(
                        gbuf, q, maxQuads, overlayModel.statusError ?: "Point camera at psi pair QR", false, 12.5f, 550,
                        centerXPt, vy + vh + 14f, 0f, 0f, if (overlayModel.statusError != null) inkAlert else inkMuted, alignCenter = true
                    )
                }
                if (count >= 2) {
                    val b1 = 1 * CoalesceUi3dNative.SIZEOF_UI3D_INSTANCE
                    q = glyphAtlas.packShiftedRun(
                        gbuf, q, maxQuads, "Cancel", false, 14.5f, 600,
                        ibuf.getFloat(b1) + ibuf.getFloat(b1 + 8) * 0.5f,
                        ibuf.getFloat(b1 + 4) + (ibuf.getFloat(b1 + 12) - 19f) * 0.5f,
                        0f, 0f, inkPrimary, alignCenter = true
                    )
                }
            }

            CoalesceUi3dNative.PAIR_MODE_CONFIRM -> {
                val cx = ibuf.getFloat(0)
                val cy = ibuf.getFloat(4)
                val cw = ibuf.getFloat(8)
                val ch = ibuf.getFloat(12)
                q = glyphAtlas.packShiftedRun(
                    gbuf, q, maxQuads, "Confirm Mac", false, 13f, 550,
                    cx + cw * 0.5f, cy + 12f, 0f, 0f, inkMuted, alignCenter = true
                )
                q = glyphAtlas.packShiftedRun(
                    gbuf, q, maxQuads, overlayModel.confirmHostName, false, 19.5f, 650,
                    cx + cw * 0.5f, cy + 32f, 0f, 0f, inkPrimary, alignCenter = true
                )
                q = glyphAtlas.packShiftedRun(
                    gbuf, q, maxQuads, overlayModel.confirmAuthority, true, 11.5f, 450,
                    cx + cw * 0.5f, cy + 59f, 0f, 0f, inkMuted, alignCenter = true
                )
                overlayModel.confirmCode?.takeIf { it.isNotEmpty() }?.let { cc ->
                    q = glyphAtlas.packShiftedRun(
                        gbuf, q, maxQuads, cc, true, 16.5f, 600,
                        cx + cw * 0.5f, cy + 79f, 0f, 0f, inkAccent, alignCenter = true
                    )
                }
                overlayModel.statusError?.takeIf { it.isNotEmpty() }?.let { err ->
                    q = glyphAtlas.packShiftedRun(
                        gbuf, q, maxQuads, err, false, 12f, 550,
                        cx + cw * 0.5f, cy + ch + 112f, 0f, 0f, inkAlert, alignCenter = true
                    )
                }
                if (count >= 2) {
                    val b1 = 1 * CoalesceUi3dNative.SIZEOF_UI3D_INSTANCE
                    q = glyphAtlas.packShiftedRun(
                        gbuf, q, maxQuads, overlayModel.statusBusy ?: "Pair", false, 15.5f, 600,
                        ibuf.getFloat(b1) + ibuf.getFloat(b1 + 8) * 0.5f,
                        ibuf.getFloat(b1 + 4) + (ibuf.getFloat(b1 + 12) - 20f) * 0.5f,
                        0f, 0f, inkPrimary, alignCenter = true
                    )
                }
                if (count >= 3) {
                    val b2 = 2 * CoalesceUi3dNative.SIZEOF_UI3D_INSTANCE
                    q = glyphAtlas.packShiftedRun(
                        gbuf, q, maxQuads, "Cancel", false, 14f, 550,
                        ibuf.getFloat(b2) + ibuf.getFloat(b2 + 8) * 0.5f,
                        ibuf.getFloat(b2 + 4) + (ibuf.getFloat(b2 + 12) - 18f) * 0.5f,
                        0f, 0f, inkMuted, alignCenter = true
                    )
                }
            }

            CoalesceUi3dNative.PAIR_MODE_LAN_RESULTS -> {
                val cardX = ibuf.getFloat(0)
                val cardY = ibuf.getFloat(4)
                val cardW = ibuf.getFloat(8)
                val cardH = ibuf.getFloat(12)
                q = glyphAtlas.packShiftedRun(
                    gbuf, q, maxQuads, "Local Macs", false, 17f, 600,
                    cardX + 18f, cardY + 16f, 0f, 0f, inkPrimary
                )
                val rowCount = (count - 3).coerceAtLeast(0)
                if (rowCount == 0) {
                    q = glyphAtlas.packShiftedRun(
                        gbuf, q, maxQuads, overlayModel.statusBusy ?: "No Macs found", false, 13.5f, 500,
                        cardX + cardW * 0.5f, cardY + cardH * 0.5f - 10f, 0f, 0f, inkMuted, alignCenter = true
                    )
                } else {
                    for (r in 0 until rowCount) {
                        val b = (1 + r) * CoalesceUi3dNative.SIZEOF_UI3D_INSTANCE
                        val rx = ibuf.getFloat(b)
                        val ry = ibuf.getFloat(b + 4)
                        val rw = ibuf.getFloat(b + 8)
                        val rh = ibuf.getFloat(b + 12)
                        val host = overlayModel.lanHosts.getOrNull(r) ?: continue
                        val addrStr = "${host.host}:${host.port}"
                        q = glyphAtlas.packShiftedRun(
                            gbuf, q, maxQuads, host.hostName, false, 12.5f, 600,
                            rx + 12f, ry + 4f, 0f, 0f, inkPrimary
                        )
                        q = glyphAtlas.packShiftedRun(
                            gbuf, q, maxQuads, addrStr, true, 10.5f, 450,
                            rx + 12f, ry + rh - 17f, 0f, 0f, inkAccent
                        )
                    }
                }
                if (count >= 2 + rowCount) {
                    val bAgain = (1 + rowCount) * CoalesceUi3dNative.SIZEOF_UI3D_INSTANCE
                    val ax = ibuf.getFloat(bAgain)
                    val ar = min(ax + ibuf.getFloat(bAgain + 8), centerXPt - 5f)
                    q = glyphAtlas.packShiftedRun(
                        gbuf, q, maxQuads, "Scan again", false, 13.5f, 550,
                        (ax + ar) * 0.5f,
                        ibuf.getFloat(bAgain + 4) + (ibuf.getFloat(bAgain + 12) - 18f) * 0.5f,
                        0f, 0f, inkPrimary, alignCenter = true
                    )
                }
                if (count >= 3 + rowCount) {
                    val bBack = (2 + rowCount) * CoalesceUi3dNative.SIZEOF_UI3D_INSTANCE
                    val bx = max(ibuf.getFloat(bBack), centerXPt + 5f)
                    val br = ibuf.getFloat(bBack) + ibuf.getFloat(bBack + 8)
                    q = glyphAtlas.packShiftedRun(
                        gbuf, q, maxQuads, "Back", false, 13.5f, 550,
                        (bx + br) * 0.5f,
                        ibuf.getFloat(bBack + 4) + (ibuf.getFloat(bBack + 12) - 18f) * 0.5f,
                        0f, 0f, inkMuted, alignCenter = true
                    )
                }
            }
        }
        sess.setGlyphCount(q)
    }

    private fun syncA11ySnapshot(sess: CoalesceUi3dNative.PairSession) {
        a11yNodes.clear()
        val count = sess.a11yCount.coerceIn(0, 24)
        val abuf = sess.a11yBuf
        val lbuf = sess.labelsBuf
        var nextVirtualId = 1
        for (i in 0 until count) {
            val base = i * CoalesceUi3dNative.SIZEOF_A11Y_NODE_RECT
            val xPt = abuf.getFloat(base + 0)
            val yPt = abuf.getFloat(base + 4)
            val wPt = abuf.getFloat(base + 8)
            val hPt = abuf.getFloat(base + 12)
            val role = abuf.getInt(base + 16)
            val labelOff = abuf.getInt(base + 24)
            val labelLen = abuf.getInt(base + 28).coerceIn(0, labelScratch.size)
            val nodeId = abuf.getLong(base + 32)
            if (nodeId == 107L) continue

            var label = ""
            if (labelLen > 0 && labelOff >= 0 && labelOff + labelLen <= lbuf.capacity()) {
                for (b in 0 until labelLen) {
                    labelScratch[b] = lbuf.get(labelOff + b)
                }
                label = String(labelScratch, 0, labelLen, Charsets.UTF_8)
            }
            if (sess.mode == CoalesceUi3dNative.PAIR_MODE_LAN_RESULTS && nodeId in 401L..404L) {
                val idx = (nodeId - 401L).toInt()
                overlayModel.lanHosts.getOrNull(idx)?.let { host ->
                    label = "${host.hostName}, ${host.host}:${host.port}"
                }
            } else if (sess.mode == CoalesceUi3dNative.PAIR_MODE_CONFIRM && nodeId == 301L) {
                val codeSuffix = overlayModel.confirmCode?.takeIf { it.isNotEmpty() }?.let { ", code $it" }.orEmpty()
                label = "Confirm Mac ${overlayModel.confirmHostName}, ${overlayModel.confirmAuthority}$codeSuffix"
            }

            val rectPx = Rect(
                (xPt * density).roundToInt(),
                (yPt * density).roundToInt(),
                ((xPt + wPt) * density).roundToInt(),
                ((yPt + hPt) * density).roundToInt()
            )
            a11yNodes.add(
                A11ySnapshotNode(
                    virtualId = nextVirtualId++,
                    nodeId = nodeId,
                    role = role,
                    label = label,
                    boundsPx = rectPx
                )
            )
        }
        overlayModel.statusError?.takeIf { it.isNotEmpty() }?.let { err ->
            a11yNodes.add(
                A11ySnapshotNode(
                    virtualId = nextVirtualId++,
                    nodeId = 901L,
                    role = 0,
                    label = err,
                    boundsPx = Rect(
                        (24f * density).roundToInt(),
                        (height - 96f * density).roundToInt().coerceAtLeast(0),
                        (width - 24f * density).roundToInt().coerceAtLeast(100),
                        height.coerceAtLeast(48)
                    )
                )
            )
        }
    }

    fun currentA11yNodes(): List<A11ySnapshotNode> = a11yNodes.toList()

    fun performVirtualA11yClick(nodeId: Long): Boolean {
        val sess = pairSession ?: return false
        val action = when (nodeId) {
            100L -> CoalesceUi3dNative.PAIR_ACT_CANCEL_MODAL
            102L -> {
                sess.triggerCopyFeedback()
                CoalesceUi3dNative.PAIR_ACT_COPY_CMD
            }
            103L -> {
                sess.setModeAndFlags(CoalesceUi3dNative.PAIR_MODE_SCANNER, false, overlayModel.hasCameraFeed || overlayModel.cameraPreviewBitmap != null, overlayModel.lanHosts.size, reducedMotion)
                CoalesceUi3dNative.PAIR_ACT_OPEN_SCANNER
            }
            104L -> {
                focusInputAirlock()
                CoalesceUi3dNative.PAIR_ACT_FOCUS_INPUT
            }
            105L -> CoalesceUi3dNative.PAIR_ACT_SUBMIT_INPUT
            106L, 410L -> {
                sess.setModeAndFlags(CoalesceUi3dNative.PAIR_MODE_LAN_RESULTS, false, overlayModel.hasCameraFeed || overlayModel.cameraPreviewBitmap != null, overlayModel.lanHosts.size, reducedMotion)
                CoalesceUi3dNative.PAIR_ACT_DISCOVER_LAN
            }
            202L, 303L, 411L -> {
                sess.setModeAndFlags(CoalesceUi3dNative.PAIR_MODE_HOME, false, overlayModel.hasCameraFeed || overlayModel.cameraPreviewBitmap != null, overlayModel.lanHosts.size, reducedMotion)
                CoalesceUi3dNative.PAIR_ACT_CANCEL_SUBMODE
            }
            302L -> CoalesceUi3dNative.PAIR_ACT_REDEEM_PAIR
            in 401L..404L -> {
                sess.setModeAndFlags(CoalesceUi3dNative.PAIR_MODE_HOME, false, overlayModel.hasCameraFeed || overlayModel.cameraPreviewBitmap != null, overlayModel.lanHosts.size, reducedMotion)
                CoalesceUi3dNative.PAIR_ACT_SELECT_LAN_0 + (nodeId - 401L).toInt()
            }
            else -> CoalesceUi3dNative.PAIR_ACT_NONE
        }
        if (action == CoalesceUi3dNative.PAIR_ACT_NONE) return false
        stepAndSyncImmediate(1f / 120f)
        if (!vulkanContext.swapchainReady) {
            slabCanvasView.invalidate()
        }
        wakeRenderLoop()
        onSceneAction?.invoke(action)
        sendAccessibilityEvent(AccessibilityEvent.TYPE_VIEW_CLICKED)
        return true
    }

    override fun getAccessibilityNodeProvider(): AccessibilityNodeProvider = a11yProvider

    private val a11yProvider = object : AccessibilityNodeProvider() {
        override fun createAccessibilityNodeInfo(virtualViewId: Int): AccessibilityNodeInfo? {
            if (virtualViewId == HOST_VIEW_ID) {
                val root = AccessibilityNodeInfo.obtain(this@CoalesceSceneHost)
                onInitializeAccessibilityNodeInfo(root)
                for (node in a11yNodes) {
                    if (node.role == CoalesceUi3dNative.A11Y_ROLE_TEXTFIELD && inputAirlock.visibility == View.VISIBLE) {
                        root.addChild(inputAirlock)
                    } else {
                        root.addChild(this@CoalesceSceneHost, node.virtualId)
                    }
                }
                return root
            }
            val node = a11yNodes.firstOrNull { it.virtualId == virtualViewId } ?: return null
            val info = AccessibilityNodeInfo.obtain(this@CoalesceSceneHost, virtualViewId)
            info.packageName = context.packageName
            info.className = when (node.role) {
                CoalesceUi3dNative.A11Y_ROLE_BUTTON -> "android.widget.Button"
                CoalesceUi3dNative.A11Y_ROLE_TEXTFIELD -> "android.widget.EditText"
                else -> "android.widget.TextView"
            }
            info.text = node.label
            info.contentDescription = node.label
            info.isEnabled = true
            info.isVisibleToUser = true
            if (node.role == CoalesceUi3dNative.A11Y_ROLE_HEADING) {
                info.isHeading = true
            }
            val clickable = node.role == CoalesceUi3dNative.A11Y_ROLE_BUTTON ||
                node.role == CoalesceUi3dNative.A11Y_ROLE_TEXTFIELD ||
                node.nodeId == 102L
            info.isClickable = clickable
            info.isFocusable = true
            if (clickable) {
                info.addAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_CLICK)
            }
            @Suppress("DEPRECATION")
            info.setBoundsInParent(node.boundsPx)
            getLocationOnScreen(screenLoc)
            val screenRect = Rect(node.boundsPx)
            screenRect.offset(screenLoc[0], screenLoc[1])
            info.setBoundsInScreen(screenRect)
            info.setParent(this@CoalesceSceneHost)
            return info
        }

        override fun performAction(virtualViewId: Int, action: Int, arguments: Bundle?): Boolean {
            if (virtualViewId == HOST_VIEW_ID) {
                return performAccessibilityAction(action, arguments)
            }
            val node = a11yNodes.firstOrNull { it.virtualId == virtualViewId } ?: return false
            if (action == AccessibilityNodeInfo.ACTION_CLICK) {
                return performVirtualA11yClick(node.nodeId)
            }
            return false
        }
    }

    override fun onTouchEvent(event: MotionEvent): Boolean {
        val sess = pairSession ?: return super.onTouchEvent(event)
        val vwPt = (width.takeIf { it > 0 } ?: 1) / density
        val vhPt = (height.takeIf { it > 0 } ?: 1) / density
        val topInPt = paddingTop / density
        val rightInPt = paddingRight / density
        val botInPt = paddingBottom / density
        val leftInPt = paddingLeft / density
        val txPt = event.x / density
        val tyPt = event.y / density

        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                sess.pointerDown(vwPt, vhPt, density, topInPt, rightInPt, botInPt, leftInPt, txPt, tyPt)
                wakeRenderLoop()
                return true
            }
            MotionEvent.ACTION_UP -> {
                val act = sess.pointerUp(vwPt, vhPt, density, topInPt, rightInPt, botInPt, leftInPt, txPt, tyPt)
                wakeRenderLoop()
                if (act == CoalesceUi3dNative.PAIR_ACT_FOCUS_INPUT) {
                    focusInputAirlock()
                } else if (act == CoalesceUi3dNative.PAIR_ACT_BLUR_INPUT) {
                    inputAirlock.clearFocus()
                    hideKeyboard()
                }
                if (act != CoalesceUi3dNative.PAIR_ACT_NONE) {
                    onSceneAction?.invoke(act)
                }
                performClick()
                return true
            }
            MotionEvent.ACTION_CANCEL -> {
                sess.pointerUp(vwPt, vhPt, density, topInPt, rightInPt, botInPt, leftInPt, -9999f, -9999f)
                wakeRenderLoop()
                return true
            }
        }
        return super.onTouchEvent(event)
    }

    override fun performClick(): Boolean {
        super.performClick()
        return true
    }

    inner class SlabCanvasView(context: Context) : View(context) {
        private val fillPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
        private val strokePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }
        private val atlasPaint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
        private val cardRect = RectF()
        private val bevelRect = RectF()
        private val iconPath = Path()

        override fun onDraw(canvas: Canvas) {
            super.onDraw(canvas)
            if (!vulkanContext.swapchainReady) {
                canvas.drawColor(Color.BLACK)
            }

            val sess = pairSession ?: return
            val count = sess.instanceCount.coerceIn(0, 24)
            val ibuf = sess.instancesBuf

            val isModalHome = sess.mode == CoalesceUi3dNative.PAIR_MODE_HOME && sess.stateBuf.getInt(4) != 0
            val cmdInstIdx = if (isModalHome) 1 else 0

            // 1. Render sculpted 3D slabs from Coax GpuDrawSlab instances (96 B each)
            for (i in 0 until count) {
                if (sess.mode == CoalesceUi3dNative.PAIR_MODE_HOME && i == cmdInstIdx + 5) continue
                val base = i * CoalesceUi3dNative.SIZEOF_UI3D_INSTANCE
                val xPt = ibuf.getFloat(base + 0)
                val yPt = ibuf.getFloat(base + 4)
                val wPt = ibuf.getFloat(base + 8)
                val hPt = ibuf.getFloat(base + 12)

                val fr = ibuf.getFloat(base + 32)
                val fg = ibuf.getFloat(base + 36)
                val fb = ibuf.getFloat(base + 40)
                val fa = ibuf.getFloat(base + 44)

                val ar = ibuf.getFloat(base + 48)
                val ag = ibuf.getFloat(base + 52)
                val ab = ibuf.getFloat(base + 56)
                val aa = ibuf.getFloat(base + 60)

                val radiusPt = ibuf.getFloat(base + 64)
                val bevelPt = ibuf.getFloat(base + 68)
                val pressVal = ibuf.getFloat(base + 72)
                val kind = ibuf.getFloat(base + 76).roundToInt()
                val ex = ibuf.getFloat(base + 80)
                val ey = ibuf.getFloat(base + 84)
                val borderAlpha = ibuf.getFloat(base + 88)

                val pressSinkPx = (pressVal.coerceIn(0f, 1f) * 3.5f * density)
                var leftPx = xPt * density
                var rightPx = (xPt + wPt) * density
                if (sess.mode == CoalesceUi3dNative.PAIR_MODE_LAN_RESULTS) {
                    val rowCnt = (count - 3).coerceAtLeast(0)
                    val centerPx = width * 0.5f
                    if (i == 1 + rowCnt && rightPx > centerPx - 5f * density) {
                        rightPx = centerPx - 5f * density
                    } else if (i == 2 + rowCnt && leftPx < centerPx + 5f * density) {
                        leftPx = centerPx + 5f * density
                    }
                }
                cardRect.set(
                    leftPx,
                    yPt * density + pressSinkPx,
                    rightPx,
                    (yPt + hPt) * density + pressSinkPx
                )
                val rx = radiusPt * density

                // Subtle 3D drop shadow under elevated slabs
                if (bevelPt > 1.5f) {
                    fillPaint.shader = null
                    fillPaint.color = Color.argb(125, 0, 0, 0)
                    bevelRect.set(cardRect)
                    bevelRect.offset(0f, 3.5f * density)
                    canvas.drawRoundRect(bevelRect, rx, rx, fillPaint)
                }

                // Sculpted obsidian slab fill
                val topFill = Color.argb(
                    (fa.coerceIn(0f, 1f) * 255f).roundToInt(),
                    ((fr + 0.032f).coerceIn(0f, 1f) * 255f).roundToInt(),
                    ((fg + 0.038f).coerceIn(0f, 1f) * 255f).roundToInt(),
                    ((fb + 0.048f).coerceIn(0f, 1f) * 255f).roundToInt()
                )
                val botFill = Color.argb(
                    (fa.coerceIn(0f, 1f) * 255f).roundToInt(),
                    (fr.coerceIn(0f, 1f) * 255f).roundToInt(),
                    (fg.coerceIn(0f, 1f) * 255f).roundToInt(),
                    (fb.coerceIn(0f, 1f) * 255f).roundToInt()
                )
                fillPaint.shader = LinearGradient(
                    cardRect.left, cardRect.top, cardRect.left, cardRect.bottom,
                    topFill, botFill, Shader.TileMode.CLAMP
                )
                canvas.drawRoundRect(cardRect, rx, rx, fillPaint)
                fillPaint.shader = null

                // Shimmer sweep across `$ psi pair` slab
                if (sess.mode == CoalesceUi3dNative.PAIR_MODE_HOME && i == cmdInstIdx && ey > 0.01f && ey < 0.99f) {
                    val sweepCenter = cardRect.left + cardRect.width() * ey
                    val bandW = cardRect.width() * 0.28f
                    fillPaint.shader = LinearGradient(
                        sweepCenter - bandW, cardRect.top,
                        sweepCenter + bandW, cardRect.bottom,
                        intArrayOf(
                            Color.TRANSPARENT,
                            Color.argb(46, 107, 195, 216),
                            Color.TRANSPARENT
                        ),
                        floatArrayOf(0f, 0.5f, 1f),
                        Shader.TileMode.CLAMP
                    )
                    canvas.drawRoundRect(cardRect, rx, rx, fillPaint)
                    fillPaint.shader = null
                }

                // QR Scanner viewport (`GPU_KIND_QR_FRAME == 4`)
                if (kind == 4) {
                    val camBmp = overlayModel.cameraPreviewBitmap
                    if (camBmp != null && !camBmp.isRecycled) {
                        canvas.save()
                        iconPath.reset()
                        iconPath.addRoundRect(cardRect, rx, rx, Path.Direction.CW)
                        canvas.clipPath(iconPath)
                        canvas.drawBitmap(camBmp, null, cardRect, atlasPaint)
                        canvas.restore()
                    }
                    drawScannerReticle(canvas, cardRect, ex)
                }

                // Hairline border + top specular rim
                strokePaint.strokeWidth = max(1f, 1.05f * density)
                strokePaint.color = Color.argb(
                    ((aa * borderAlpha.coerceIn(0.25f, 1.0f)).coerceIn(0.18f, 0.95f) * 255f).roundToInt(),
                    (ar.coerceIn(0f, 1f) * 255f).roundToInt(),
                    (ag.coerceIn(0f, 1f) * 255f).roundToInt(),
                    (ab.coerceIn(0f, 1f) * 255f).roundToInt()
                )
                canvas.drawRoundRect(cardRect, rx, rx, strokePaint)

                // SDF copy -> checkmark morph glyph on `$ psi pair` slab
                if (sess.mode == CoalesceUi3dNative.PAIR_MODE_HOME && i == cmdInstIdx) {
                    drawCopyCheckMorphIcon(
                        canvas = canvas,
                        rightPx = cardRect.right - 18f * density,
                        centerYPx = cardRect.centerY(),
                        morph = ex.coerceIn(0f, 1f)
                    )
                }
            }

            // 2. Render StaticLayout Tiled Glyph Atlas text runs (pixel-snapped via quantizeShift)
            drawOverlayTypography(canvas, sess)
        }

        private fun drawScannerReticle(canvas: Canvas, rect: RectF, phase: Float) {
            val inset = 22f * density
            val r = RectF(rect.left + inset, rect.top + inset, rect.right - inset, rect.bottom - inset)
            val arm = min(r.width(), r.height()) * 0.16f
            strokePaint.strokeWidth = 2.2f * density
            strokePaint.color = Color.argb(220, 107, 195, 216)

            // 4 corner brackets
            canvas.drawLine(r.left, r.top, r.left + arm, r.top, strokePaint)
            canvas.drawLine(r.left, r.top, r.left, r.top + arm, strokePaint)
            canvas.drawLine(r.right - arm, r.top, r.right, r.top, strokePaint)
            canvas.drawLine(r.right, r.top, r.right, r.top + arm, strokePaint)
            canvas.drawLine(r.left, r.bottom - arm, r.left, r.bottom, strokePaint)
            canvas.drawLine(r.left, r.bottom, r.left + arm, r.bottom, strokePaint)
            canvas.drawLine(r.right - arm, r.bottom, r.right, r.bottom, strokePaint)
            canvas.drawLine(r.right, r.bottom - arm, r.right, r.bottom, strokePaint)

            // Subtle scan line
            val t = ((kotlin.math.sin(phase.toDouble() * 2.2) + 1.0) * 0.5).toFloat()
            val scanY = r.top + 8f * density + (r.height() - 16f * density) * t
            strokePaint.strokeWidth = 1.4f * density
            strokePaint.color = Color.argb(145, 107, 195, 216)
            canvas.drawLine(r.left + 8f * density, scanY, r.right - 8f * density, scanY, strokePaint)
        }

        private fun drawLabCubeGlyph(canvas: Canvas, cx: Float, cy: Float) {
            val r = 8.5f * density
            val dy = r * 0.55f
            val dx = r * 0.86f
            strokePaint.strokeWidth = 1.35f * density
            strokePaint.color = Color.argb(185, 168, 176, 192)
            iconPath.reset()
            // Hexagon outer contour
            iconPath.moveTo(cx, cy - r)
            iconPath.lineTo(cx + dx, cy - dy)
            iconPath.lineTo(cx + dx, cy + dy)
            iconPath.lineTo(cx, cy + r)
            iconPath.lineTo(cx - dx, cy + dy)
            iconPath.lineTo(cx - dx, cy - dy)
            iconPath.close()
            // Inner Y edges of isometric cube
            iconPath.moveTo(cx - dx, cy - dy)
            iconPath.lineTo(cx, cy)
            iconPath.lineTo(cx + dx, cy - dy)
            iconPath.moveTo(cx, cy)
            iconPath.lineTo(cx, cy + r)
            canvas.drawPath(iconPath, strokePaint)
        }

        private fun drawCopyCheckMorphIcon(canvas: Canvas, rightPx: Float, centerYPx: Float, morph: Float) {
            val s = 7.5f * density
            val cx = rightPx - s
            if (morph < 0.6f) {
                val a = ((1f - morph / 0.6f).coerceIn(0f, 1f) * 190f).roundToInt()
                strokePaint.strokeWidth = 1.4f * density
                strokePaint.color = Color.argb(a, 186, 192, 206)
                bevelRect.set(cx - s * 0.7f, centerYPx - s * 0.5f, cx + s * 0.45f, centerYPx + s * 0.75f)
                canvas.drawRoundRect(bevelRect, 2f * density, 2f * density, strokePaint)
                bevelRect.offset(s * 0.32f, -s * 0.32f)
                canvas.drawRoundRect(bevelRect, 2f * density, 2f * density, strokePaint)
            }
            if (morph > 0.25f) {
                val p = ((morph - 0.25f) / 0.75f).coerceIn(0f, 1f)
                strokePaint.strokeWidth = 1.9f * density
                strokePaint.color = Color.argb((p * 245f).roundToInt(), 107, 195, 216)
                iconPath.reset()
                iconPath.moveTo(cx - s * 0.75f, centerYPx + s * 0.05f)
                iconPath.lineTo(cx - s * 0.18f, centerYPx + s * 0.62f)
                iconPath.lineTo(cx + s * 0.82f, centerYPx - s * 0.55f)
                canvas.drawPath(iconPath, strokePaint)
            }
        }

        private fun drawOverlayTypography(canvas: Canvas, sess: CoalesceUi3dNative.PairSession) {
            val ibuf = sess.instancesBuf
            val count = sess.instanceCount.coerceIn(0, 24)
            if (count == 0) return

            val vwPt = width / density
            val centerXPt = vwPt * 0.5f
            val inkPrimary = Color.rgb(245, 246, 248)
            val inkMuted = Color.rgb(154, 160, 174)
            val inkAccent = Color.rgb(107, 195, 216)
            val inkAlert = Color.rgb(244, 108, 108)

            val isModalHome = sess.mode == CoalesceUi3dNative.PAIR_MODE_HOME && sess.stateBuf.getInt(4) != 0
            val homeOff = if (isModalHome) 1 else 0
            val firstY = ibuf.getFloat(homeOff * CoalesceUi3dNative.SIZEOF_UI3D_INSTANCE + 4)

            when (sess.mode) {
                CoalesceUi3dNative.PAIR_MODE_HOME -> {
                    val cmdBase = homeOff * CoalesceUi3dNative.SIZEOF_UI3D_INSTANCE
                    val cmdX = ibuf.getFloat(cmdBase + 0)
                    val cmdY = ibuf.getFloat(cmdBase + 4)
                    val cmdH = ibuf.getFloat(cmdBase + 12)
                    glyphAtlas.drawShiftedRun(
                        canvas, atlasPaint, "Psionic Code", false, 13f, 550,
                        cmdX + 2f, (cmdY - 64f).coerceAtLeast(18f), 0f, 0f, inkMuted
                    )
                    glyphAtlas.drawShiftedRun(
                        canvas, atlasPaint, "Pair", false, 24f, 650,
                        cmdX + 2f, (cmdY - 40f).coerceAtLeast(38f), 0f, 0f, inkPrimary
                    )
                    if (isModalHome) {
                        val mx = ibuf.getFloat(0)
                        val my = ibuf.getFloat(4)
                        val mw = ibuf.getFloat(8)
                        val mh = ibuf.getFloat(12)
                        glyphAtlas.drawShiftedRun(
                            canvas, atlasPaint, "Cancel", false, 13f, 550,
                            mx + mw * 0.5f, my + (mh - 16f) * 0.5f, 0f, 0f, inkMuted, alignCenter = true
                        )
                    }
                    val copied = sess.copyElapsedSec in 0f..1.45f
                    glyphAtlas.drawShiftedRun(
                        canvas, atlasPaint, if (copied) "Copied" else "Run on your Mac", false, 11.5f, 550,
                        cmdX + 14f, cmdY + 8f, 0f, 0f, if (copied) inkAccent else inkMuted
                    )
                    glyphAtlas.drawShiftedRun(
                        canvas, atlasPaint, "$ psi pair", true, 15.5f, 450,
                        cmdX + 14f, cmdY + cmdH - 27f, 0f, 0f, inkPrimary
                    )

                    // Scan QR
                    if (count >= homeOff + 2) {
                        val b1 = (homeOff + 1) * CoalesceUi3dNative.SIZEOF_UI3D_INSTANCE
                        val sx = ibuf.getFloat(b1 + 0)
                        val sy = ibuf.getFloat(b1 + 4)
                        val sw = ibuf.getFloat(b1 + 8)
                        val sh = ibuf.getFloat(b1 + 12)
                        glyphAtlas.drawShiftedRun(
                            canvas, atlasPaint, "Scan QR", false, 15.5f, 600,
                            sx + sw * 0.5f, sy + (sh - 20f) * 0.5f, 0f, 0f, inkPrimary, alignCenter = true
                        )
                    }

                    // Connect button
                    if (count >= homeOff + 4) {
                        val b3 = (homeOff + 3) * CoalesceUi3dNative.SIZEOF_UI3D_INSTANCE
                        val cx = ibuf.getFloat(b3 + 0)
                        val cy = ibuf.getFloat(b3 + 4)
                        val cw = ibuf.getFloat(b3 + 8)
                        val ch = ibuf.getFloat(b3 + 12)
                        glyphAtlas.drawShiftedRun(
                            canvas, atlasPaint, "Connect", false, 14f, 600,
                            cx + cw * 0.5f, cy + (ch - 18f) * 0.5f, 0f, 0f, inkPrimary, alignCenter = true
                        )
                    }

                    // Scan network
                    if (count >= homeOff + 5) {
                        val b4 = (homeOff + 4) * CoalesceUi3dNative.SIZEOF_UI3D_INSTANCE
                        val lx = ibuf.getFloat(b4 + 0)
                        val ly = ibuf.getFloat(b4 + 4)
                        val lw = ibuf.getFloat(b4 + 8)
                        val lh = ibuf.getFloat(b4 + 12)
                        val label = overlayModel.statusBusy ?: "Scan network"
                        glyphAtlas.drawShiftedRun(
                            canvas, atlasPaint, label, false, 13.5f, 550,
                            lx + lw * 0.5f, ly + (lh - 18f) * 0.5f, 0f, 0f, inkPrimary, alignCenter = true
                        )
                    }

                    overlayModel.statusError?.takeIf { it.isNotEmpty() }?.let { err ->
                        val b4 = (homeOff + 4).coerceAtMost(count - 1) * CoalesceUi3dNative.SIZEOF_UI3D_INSTANCE
                        val botY = ibuf.getFloat(b4 + 4) + ibuf.getFloat(b4 + 12) + 12f
                        glyphAtlas.drawShiftedRun(
                            canvas, atlasPaint, err, false, 12.5f, 550,
                            centerXPt, botY, 0f, 0f, inkAlert, alignCenter = true
                        )
                    }
                }

                CoalesceUi3dNative.PAIR_MODE_SCANNER -> {
                    glyphAtlas.drawShiftedRun(
                        canvas, atlasPaint, "Scan QR", false, 22f, 650,
                        centerXPt, (firstY - 38f).coerceAtLeast(38f), 0f, 0f, inkPrimary, alignCenter = true
                    )
                    if (!overlayModel.hasCameraFeed && overlayModel.cameraPreviewBitmap == null) {
                        val vy = ibuf.getFloat(4)
                        val vh = ibuf.getFloat(12)
                        glyphAtlas.drawShiftedRun(
                            canvas, atlasPaint, "Point camera at psi pair QR", false, 13f, 550,
                            centerXPt, vy + vh - 48f, 0f, 0f, inkMuted, alignCenter = true
                        )
                    }
                    if (count >= 2) {
                        val b1 = 1 * CoalesceUi3dNative.SIZEOF_UI3D_INSTANCE
                        glyphAtlas.drawShiftedRun(
                            canvas, atlasPaint, "Cancel", false, 14.5f, 600,
                            ibuf.getFloat(b1) + ibuf.getFloat(b1 + 8) * 0.5f,
                            ibuf.getFloat(b1 + 4) + (ibuf.getFloat(b1 + 12) - 19f) * 0.5f,
                            0f, 0f, inkPrimary, alignCenter = true
                        )
                    }
                }

                CoalesceUi3dNative.PAIR_MODE_CONFIRM -> {
                    val cx = ibuf.getFloat(0)
                    val cy = ibuf.getFloat(4)
                    val cw = ibuf.getFloat(8)
                    val ch = ibuf.getFloat(12)
                    glyphAtlas.drawShiftedRun(
                        canvas, atlasPaint, "Confirm Mac", false, 13f, 550,
                        cx + cw * 0.5f, cy + 12f, 0f, 0f, inkMuted, alignCenter = true
                    )
                    glyphAtlas.drawShiftedRun(
                        canvas, atlasPaint, overlayModel.confirmHostName, false, 19.5f, 650,
                        cx + cw * 0.5f, cy + 32f, 0f, 0f, inkPrimary, alignCenter = true
                    )
                    glyphAtlas.drawShiftedRun(
                        canvas, atlasPaint, overlayModel.confirmAuthority, true, 11.5f, 450,
                        cx + cw * 0.5f, cy + 59f, 0f, 0f, inkMuted, alignCenter = true
                    )
                    overlayModel.confirmCode?.takeIf { it.isNotEmpty() }?.let { cc ->
                        glyphAtlas.drawShiftedRun(
                            canvas, atlasPaint, cc, true, 16.5f, 600,
                            cx + cw * 0.5f, cy + 79f, 0f, 0f, inkAccent, alignCenter = true
                        )
                    }
                    overlayModel.statusError?.takeIf { it.isNotEmpty() }?.let { err ->
                        glyphAtlas.drawShiftedRun(
                            canvas, atlasPaint, err, false, 12f, 550,
                            cx + cw * 0.5f, cy + ch + 112f, 0f, 0f, inkAlert, alignCenter = true
                        )
                    }
                    if (count >= 2) {
                        val b1 = 1 * CoalesceUi3dNative.SIZEOF_UI3D_INSTANCE
                        glyphAtlas.drawShiftedRun(
                            canvas, atlasPaint, overlayModel.statusBusy ?: "Pair", false, 15.5f, 600,
                            ibuf.getFloat(b1) + ibuf.getFloat(b1 + 8) * 0.5f,
                            ibuf.getFloat(b1 + 4) + (ibuf.getFloat(b1 + 12) - 20f) * 0.5f,
                            0f, 0f, inkPrimary, alignCenter = true
                        )
                    }
                    if (count >= 3) {
                        val b2 = 2 * CoalesceUi3dNative.SIZEOF_UI3D_INSTANCE
                        glyphAtlas.drawShiftedRun(
                            canvas, atlasPaint, "Cancel", false, 14f, 550,
                            ibuf.getFloat(b2) + ibuf.getFloat(b2 + 8) * 0.5f,
                            ibuf.getFloat(b2 + 4) + (ibuf.getFloat(b2 + 12) - 18f) * 0.5f,
                            0f, 0f, inkMuted, alignCenter = true
                        )
                    }
                }

                CoalesceUi3dNative.PAIR_MODE_LAN_RESULTS -> {
                    // Instance 0 = lan_card, Instances 1..rowCount = rows, Instance (1+rowCount) = Scan again, Instance (2+rowCount) = Back
                    val cardX = ibuf.getFloat(0)
                    val cardY = ibuf.getFloat(4)
                    val cardW = ibuf.getFloat(8)
                    val cardH = ibuf.getFloat(12)
                    glyphAtlas.drawShiftedRun(
                        canvas, atlasPaint, "Local Macs", false, 17f, 600,
                        cardX + 18f, cardY + 16f, 0f, 0f, inkPrimary
                    )
                    val rowCount = (count - 3).coerceAtLeast(0)
                    if (rowCount == 0) {
                        glyphAtlas.drawShiftedRun(
                            canvas, atlasPaint, overlayModel.statusBusy ?: "No Macs found", false, 13.5f, 500,
                            cardX + cardW * 0.5f, cardY + cardH * 0.5f - 10f, 0f, 0f, inkMuted, alignCenter = true
                        )
                    } else {
                        for (r in 0 until rowCount) {
                            val b = (1 + r) * CoalesceUi3dNative.SIZEOF_UI3D_INSTANCE
                            val rx = ibuf.getFloat(b)
                            val ry = ibuf.getFloat(b + 4)
                            val rw = ibuf.getFloat(b + 8)
                            val rh = ibuf.getFloat(b + 12)
                            val host = overlayModel.lanHosts.getOrNull(r) ?: continue
                            val addrStr = "${host.host}:${host.port}"
                            val addrW = glyphAtlas.resolveTile(addrStr, true, 11f, 450)?.widthPt ?: 88f
                            glyphAtlas.drawShiftedRun(
                                canvas, atlasPaint, host.hostName, false, 13.5f, 600,
                                rx + 12f, ry + (rh - 18f) * 0.5f, 0f, 0f, inkPrimary
                            )
                            glyphAtlas.drawShiftedRun(
                                canvas, atlasPaint, addrStr, true, 11f, 450,
                                rx + rw - 12f - addrW, ry + (rh - 15f) * 0.5f, 0f, 0f, inkAccent
                            )
                        }
                    }
                    if (count >= 2 + rowCount) {
                        val bAgain = (1 + rowCount) * CoalesceUi3dNative.SIZEOF_UI3D_INSTANCE
                        val ax = ibuf.getFloat(bAgain)
                        val ar = min(ax + ibuf.getFloat(bAgain + 8), centerXPt - 5f)
                        glyphAtlas.drawShiftedRun(
                            canvas, atlasPaint, "Scan again", false, 13.5f, 550,
                            (ax + ar) * 0.5f,
                            ibuf.getFloat(bAgain + 4) + (ibuf.getFloat(bAgain + 12) - 18f) * 0.5f,
                            0f, 0f, inkPrimary, alignCenter = true
                        )
                    }
                    if (count >= 3 + rowCount) {
                        val bBack = (2 + rowCount) * CoalesceUi3dNative.SIZEOF_UI3D_INSTANCE
                        val bx = max(ibuf.getFloat(bBack), centerXPt + 5f)
                        val br = ibuf.getFloat(bBack) + ibuf.getFloat(bBack + 8)
                        glyphAtlas.drawShiftedRun(
                            canvas, atlasPaint, "Back", false, 13.5f, 550,
                            (bx + br) * 0.5f,
                            ibuf.getFloat(bBack + 4) + (ibuf.getFloat(bBack + 12) - 18f) * 0.5f,
                            0f, 0f, inkMuted, alignCenter = true
                        )
                    }
                }
            }
        }
    }
}
