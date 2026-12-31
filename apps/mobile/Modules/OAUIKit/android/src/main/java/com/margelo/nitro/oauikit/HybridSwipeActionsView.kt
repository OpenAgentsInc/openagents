package com.margelo.nitro.oauikit

import android.animation.Animator
import android.animation.AnimatorListenerAdapter
import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Outline
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.Typeface
import android.os.Build
import android.os.Bundle
import android.view.HapticFeedbackConstants
import android.view.MotionEvent
import android.view.VelocityTracker
import android.view.View
import android.view.ViewConfiguration
import android.view.ViewGroup
import android.view.ViewOutlineProvider
import android.view.ViewTreeObserver
import android.view.accessibility.AccessibilityEvent
import android.view.animation.DecelerateInterpolator
import android.view.animation.OvershootInterpolator
import android.view.animation.PathInterpolator
import androidx.core.view.AccessibilityDelegateCompat
import androidx.core.view.ViewCompat
import androidx.core.view.accessibility.AccessibilityNodeInfoCompat
import androidx.core.view.accessibility.AccessibilityNodeInfoCompat.AccessibilityActionCompat
import androidx.dynamicanimation.animation.FloatValueHolder
import androidx.dynamicanimation.animation.SpringAnimation
import androidx.dynamicanimation.animation.SpringForce
import com.margelo.nitro.core.Callback
import com.margelo.nitro.core.callAndForget
import com.margelo.nitro.core.callSync
import com.margelo.nitro.renderer.AndroidHost
import com.margelo.nitro.renderer.NativeView
import com.margelo.nitro.renderer.NitroViewGroup
import com.margelo.nitro.renderer.ViewOperations
import com.margelo.nitro.renderer.ViewState
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

class HybridSwipeActionsView
private constructor(
  private val hostView: SwipeActionsHostView,
  override val nativeState: ViewState,
) : HybridSwipeActionsViewSpec(), NativeView, ViewOperations by nativeState {
  override var actions: Array<SwipeAction> = emptyArray()
    set(value) {
      field = value
      hostView.setTrailingActions(value)
    }

  override var leadingActions: Array<SwipeAction> = emptyArray()
    set(value) {
      field = value
      hostView.setLeadingActions(value)
    }

  override var hasActions: Boolean = false
    set(value) {
      if (field == value) return
      field = value
      hostView.hasActions = value
    }

  override var compact: Boolean = false
    set(value) {
      if (field == value) return
      field = value
      hostView.compact = value
    }

  override var actionsBackground: String = ""
    set(value) {
      if (field == value) return
      field = value
      hostView.actionsBackgroundColor = oaParseCssColor(value)
    }

  override var labelColor: String = ""
    set(value) {
      if (field == value) return
      field = value
      hostView.labelTextColor = oaParseCssColor(value) ?: 0xFF94A3B8.toInt()
    }

  override var resetKey: String = ""
    set(value) {
      if (field == value) return
      field = value
      hostView.resetSnap()
    }

  override fun close() {
    hostView.closeAnimated()
  }

  override fun setActionProvider(provider: Callback<() -> Array<SwipeAction>>?) {
    hostView.actionProvider = provider
  }

  override fun setOnAction(listener: Callback<(id: String) -> Unit>?) {
    hostView.onAction = listener
  }

  init {
    nativeState.bind(this)
  }

  companion object : HybridSwipeActionsViewSpec.Companion {
    override fun constructor(): HybridSwipeActionsView {
      val host = SwipeActionsHostView(AndroidHost.context)
      return HybridSwipeActionsView(host, ViewState(host))
    }
  }
}

/**
 * Native Android bidirectional spring-physics swipe actions container.
 * - Swiping left (`offsetPx < 0`) reveals trailing `actions` (e.g. Archive, Delete).
 *   When 2+ trailing actions exist, releasing past the reveal tray leaves all trailing buttons
 *   open for direct tap; swiping past the full-swipe threshold commits `actions[0]`.
 * - Swiping right (`offsetPx > 0`) reveals leading `leadingActions` (e.g. Pin / Unpin).
 * - Preserves vertical ScrollView / RecyclerView scrolling and Android system edge-back gestures.
 */
private class SwipeActionsHostView(context: Context) : NitroViewGroup(context) {
  private val density = resources.displayMetrics.density
  private val touchSlop = ViewConfiguration.get(context).scaledTouchSlop
  private val minFlingVelocity = ViewConfiguration.get(context).scaledMinimumFlingVelocity
  private val slotWidthPx get() = SLOT_WIDTH_DP * density
  private val edgeBackExclusionPx get() = EDGE_BACK_EXCLUSION_DP * density

  private val bgPaint = Paint(Paint.ANTI_ALIAS_FLAG)
  private val trayBgPaint = Paint(Paint.ANTI_ALIAS_FLAG)
  private val strokePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    style = Paint.Style.STROKE
    strokeCap = Paint.Cap.ROUND
    strokeJoin = Paint.Join.ROUND
  }
  private val glyphPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    textAlign = Paint.Align.CENTER
    typeface = Typeface.create("sans-serif-medium", Typeface.BOLD)
  }
  private val labelPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    textAlign = Paint.Align.CENTER
    typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
  }

  private var trailingActions: Array<SwipeAction> = emptyArray()
  private var leadingActionList: Array<SwipeAction> = emptyArray()
  private var actionsLoaded = false
  var hasActions: Boolean = false
  var compact: Boolean = false
  var actionsBackgroundColor: Int? = null
  var labelTextColor: Int = 0xFF94A3B8.toInt()
  var actionProvider: Callback<() -> Array<SwipeAction>>? = null
    set(value) {
      field = value
      actionsLoaded = false
    }
  var onAction: Callback<(id: String) -> Unit>? = null

  /** Children's horizontal shift: negative reveals trailing actions, positive reveals leading actions. */
  private var offsetPx = 0f
  private var armed = false
  private var dragging = false
  private var downX = 0f
  private var downY = 0f
  private var startOffsetPx = 0f
  private var velocityTracker: VelocityTracker? = null
  private var springAnim: SpringAnimation? = null
  private var flyAnim: ValueAnimator? = null
  private var iconScale = 1f
  private var iconAnim: ValueAnimator? = null
  private val pillPath = Path()
  private val pillRect = RectF()
  private val slotRects = ArrayList<Pair<RectF, SwipeAction>>()
  private var cornerPx = 0f
  private val rowOutline = object : ViewOutlineProvider() {
    override fun getOutline(view: View, outline: Outline) {
      outline.setRoundRect(0, 0, view.width, view.height, cornerPx)
    }
  }

  private val trailingTrayWidth get() = slotWidthPx * trailingActions.size
  private val leadingTrayWidth get() = slotWidthPx * leadingActionList.size
  private val trailingFullThresholdPx get() = max(trailingTrayWidth + 44f * density, width * 0.56f)
  private val leadingFullThresholdPx get() = max(leadingTrayWidth + 32f * density, width * 0.38f)

  private val swipeEnabled: Boolean
    get() {
      val trailingEnabled =
        if (actionProvider != null) hasActions else hasActions || trailingActions.isNotEmpty()
      return trailingEnabled || leadingActionList.isNotEmpty()
    }

  fun setTrailingActions(next: Array<SwipeAction>) {
    trailingActions = next
    actionsLoaded = true
    if (next.isEmpty() && actionProvider == null && offsetPx < 0f) resetSnap()
    invalidate()
  }

  fun setLeadingActions(next: Array<SwipeAction>) {
    leadingActionList = next
    if (next.isEmpty() && offsetPx > 0f) resetSnap()
    invalidate()
  }

  private fun refreshLazyActions() {
    if (actionProvider != null && offsetPx == 0f && !dragging) actionsLoaded = false
  }

  private fun ensureActionsLoaded() {
    if (actionsLoaded && trailingActions.isNotEmpty()) return
    val provider = actionProvider ?: return
    val provided = runCatching { provider.callSync() }.getOrNull() ?: return
    trailingActions = provided
    actionsLoaded = true
  }

  private fun primaryActionFor(offset: Float): SwipeAction? =
    when {
      offset < 0f -> trailingActions.firstOrNull()
      offset > 0f -> leadingActionList.firstOrNull()
      else -> null
    }

  fun resetSnap() {
    gone = false
    gapClose = null
    springAnim?.cancel()
    springAnim = null
    flyAnim?.cancel()
    flyAnim = null
    armed = false
    dragging = false
    actionsLoaded = actionProvider == null
    setOffset(0f)
  }

  fun closeAnimated() {
    armed = false
    flyAnim?.cancel()
    gone = false
    gapClose?.release(restore = true)
    gapClose = null
    animateOffsetTo(0f)
  }

  private var gapClose: GapClose? = null
  private var gone = false

  private inner class GapClose(private val list: ViewGroup, cell: View) :
    ViewTreeObserver.OnGlobalLayoutListener {
    private val rows = ArrayList<Pair<View, Int>>()
    private val height = cell.height.toFloat()
    private var progress = 0f
    private var slide: ValueAnimator? = null
    private var landed = false
    private val giveUp = Runnable {
      if (!landed && gapClose === this) closeAnimated() else release(restore = false)
    }

    init {
      for (i in 0 until list.childCount) {
        val row = list.getChildAt(i)
        if (row !== cell && row.top >= cell.bottom) rows += row to row.top
      }
      slide = animateProgress(1f) { if (landed) release(restore = false) }
      list.viewTreeObserver.addOnGlobalLayoutListener(this)
      list.postDelayed(giveUp, GAP_GIVE_UP_MS)
    }

    private fun animateProgress(to: Float, onEnd: () -> Unit): ValueAnimator =
      ValueAnimator.ofFloat(progress, to).apply {
        duration = GAP_CLOSE_MS
        interpolator = STANDARD_EASING
        addUpdateListener {
          progress = it.animatedValue as Float
          place()
        }
        addListener(object : AnimatorListenerAdapter() {
          var cancelled = false
          override fun onAnimationCancel(animation: Animator) { cancelled = true }
          override fun onAnimationEnd(animation: Animator) { if (!cancelled) onEnd() }
        })
        start()
      }

    private fun place() {
      rows.removeAll { (row, _) -> row.parent !== list }
      if (!landed && rows.any { (row, top) -> row.top != top }) {
        landed = true
        list.removeCallbacks(giveUp)
        rows.removeAll { (row, top) ->
          val unmoved = row.top == top
          if (unmoved) row.translationY = 0f
          unmoved
        }
      }
      for ((row, top) in rows) row.translationY = top - height * progress - row.top
    }

    override fun onGlobalLayout() {
      place()
      if (progress >= 1f && landed) release(restore = false)
    }

    fun release(restore: Boolean) {
      list.removeCallbacks(giveUp)
      if (list.viewTreeObserver.isAlive) list.viewTreeObserver.removeOnGlobalLayoutListener(this)
      slide?.cancel()
      slide = null
      if (gapClose === this) gapClose = null
      if (restore) {
        val tracked = ArrayList(rows)
        ValueAnimator.ofFloat(progress, 0f).apply {
          duration = GAP_CLOSE_MS
          interpolator = STANDARD_EASING
          addUpdateListener { anim ->
            val p = anim.animatedValue as Float
            for ((row, top) in tracked) {
              if (row.parent === list) row.translationY = top - height * p - row.top
            }
          }
          start()
        }
      } else {
        for ((row, _) in rows) if (row.parent === list) row.translationY = 0f
      }
      rows.clear()
    }
  }

  private fun closeGap() {
    var cell: View = this
    var list = parent as? ViewGroup
    while (list != null && !list.javaClass.name.endsWith("RecyclerView")) {
      cell = list
      list = list.parent as? ViewGroup
    }
    if (list == null) return
    gapClose?.release(restore = false)
    gapClose = GapClose(list, cell)
  }

  private fun setOffset(next: Float) {
    if (offsetPx == next) return
    offsetPx = next
    val corner = min(abs(next) * 0.45f, CARD_CORNER_DP * density)
    val cornersChanged = corner != cornerPx
    cornerPx = corner
    for (i in 0 until childCount) {
      val child = getChildAt(i)
      child.translationX = next
      if (corner > 0f && child.outlineProvider !== rowOutline) {
        child.outlineProvider = rowOutline
        child.clipToOutline = true
      } else if (corner == 0f && child.outlineProvider === rowOutline) {
        child.clipToOutline = false
        child.outlineProvider = ViewOutlineProvider.BACKGROUND
      }
      if (cornersChanged && corner > 0f) child.invalidateOutline()
    }
    invalidate()
  }

  private fun animateOffsetTo(target: Float) {
    springAnim?.cancel()
    if (abs(offsetPx - target) < 0.5f) {
      setOffset(target)
      return
    }
    val anim = SpringAnimation(FloatValueHolder(offsetPx)).apply {
      spring = SpringForce(target).apply {
        stiffness = SpringForce.STIFFNESS_MEDIUM
        dampingRatio = SpringForce.DAMPING_RATIO_NO_BOUNCY
      }
      addUpdateListener { _, value, _ -> setOffset(value) }
    }
    springAnim = anim
    anim.start()
  }

  private fun flyOff(direction: Float, velocity: Float, onEnd: () -> Unit) {
    springAnim?.cancel()
    val target = direction * width
    val distance = abs(target - offsetPx)
    val speed = max(abs(velocity), 2400f * density)
    val anim = ValueAnimator.ofFloat(offsetPx, target).apply {
      duration = (distance / speed * 1000f).toLong().coerceIn(120L, 260L)
      interpolator = DecelerateInterpolator()
      addUpdateListener { setOffset(it.animatedValue as Float) }
      addListener(object : AnimatorListenerAdapter() {
        var cancelled = false
        override fun onAnimationCancel(animation: Animator) { cancelled = true }
        override fun onAnimationEnd(animation: Animator) { if (!cancelled) onEnd() }
      })
    }
    flyAnim = anim
    anim.start()
  }

  private fun setArmed(next: Boolean, destructive: Boolean) {
    if (armed == next) return
    armed = next
    val feedback = when {
      next && destructive && Build.VERSION.SDK_INT >= 30 -> HapticFeedbackConstants.REJECT
      Build.VERSION.SDK_INT < 34 -> HapticFeedbackConstants.CLOCK_TICK
      next -> HapticFeedbackConstants.GESTURE_THRESHOLD_ACTIVATE
      else -> HapticFeedbackConstants.GESTURE_THRESHOLD_DEACTIVATE
    }
    performHapticFeedback(feedback)
    iconAnim?.cancel()
    iconAnim = ValueAnimator.ofFloat(iconScale, if (next) 0.84f else 1f).apply {
      duration = 200L
      interpolator = OvershootInterpolator(2.6f)
      addUpdateListener {
        iconScale = it.animatedValue as Float
        invalidate()
      }
      start()
    }
  }

  override fun onDetachedFromWindow() {
    super.onDetachedFromWindow()
    gapClose = null
    springAnim?.cancel()
    flyAnim?.cancel()
    iconAnim?.cancel()
  }

  override fun dispatchDraw(canvas: Canvas) {
    slotRects.clear()
    if (abs(offsetPx) > 0.5f && !gone) {
      actionsBackgroundColor?.let { bg ->
        trayBgPaint.color = bg
        canvas.drawRect(0f, 0f, width.toFloat(), height.toFloat(), trayBgPaint)
      }
      if (offsetPx < 0f && trailingActions.isNotEmpty()) {
        drawActionTray(canvas, trailingActions, fromRight = true, revealPx = -offsetPx)
      } else if (offsetPx > 0f && leadingActionList.isNotEmpty()) {
        drawActionTray(canvas, leadingActionList, fromRight = false, revealPx = offsetPx)
      }
    }
    super.dispatchDraw(canvas)
  }

  private fun drawActionTray(
    canvas: Canvas,
    list: Array<SwipeAction>,
    fromRight: Boolean,
    revealPx: Float,
  ) {
    val threshold = if (fromRight) trailingFullThresholdPx else leadingFullThresholdPx
    val fullArmed = list.first().fullSwipe != "none" && revealPx >= threshold
    if (list.size == 1 || fullArmed) {
      drawSinglePill(canvas, list.first(), fromRight, revealPx)
      return
    }
    val trayWidth = slotWidthPx * list.size
    val visible = min(revealPx, trayWidth)
    val slotW = visible / list.size
    val circle = (if (compact) 30f else 36f) * density
    val showLabel = !compact && height >= circle + 22f * density
    val cy = if (showLabel) height * 0.42f else height * 0.5f
    for (i in list.indices) {
      val action = list[i]
      val left = if (fromRight) width - visible + i * slotW else i * slotW
      val right = left + slotW
      val rect = RectF(left, 0f, right, height.toFloat())
      slotRects.add(rect to action)

      val cx = rect.centerX()
      val r = min(circle / 2f, max(slotW * 0.38f, 12f * density))
      bgPaint.color = oaParseCssColor(action.fill) ?: 0xFF3F3F46.toInt()
      canvas.drawCircle(cx, cy, r, bgPaint)

      val iconColor = oaParseCssColor(action.iconColor) ?: Color.WHITE
      drawActionGlyph(canvas, action, cx, cy, r * 0.92f, iconColor)

      if (showLabel && action.title.isNotEmpty()) {
        labelPaint.color = labelTextColor
        labelPaint.textSize = 10f * density
        canvas.drawText(action.title, cx, cy + r + 13f * density, labelPaint)
      }
    }
  }

  private fun drawSinglePill(
    canvas: Canvas,
    action: SwipeAction,
    fromRight: Boolean,
    revealPx: Float,
  ) {
    val gap = PILL_GAP_DP * density
    val edge = PILL_EDGE_DP * density
    val inset = PILL_INSET_DP * density
    val reveal = revealPx - gap - edge
    if (reveal <= 0f) return
    if (fromRight) {
      pillRect.set(width - edge - reveal, inset, width - edge, height - inset)
    } else {
      pillRect.set(edge, inset, edge + reveal, height - inset)
    }
    slotRects.add(RectF(pillRect) to action)
    val radius = pillRect.height() / 2f
    pillPath.reset()
    pillPath.addRoundRect(pillRect, radius, radius, Path.Direction.CW)
    bgPaint.color = oaParseCssColor(action.fill) ?: 0xFF3F3F46.toInt()
    canvas.drawPath(pillPath, bgPaint)

    val iconColor = oaParseCssColor(action.iconColor) ?: Color.WHITE
    val glyphRadius = (if (compact) 9f else 11f) * density * iconScale
    canvas.save()
    canvas.clipPath(pillPath)
    drawActionGlyph(canvas, action, pillRect.centerX(), pillRect.centerY(), glyphRadius, iconColor)
    canvas.restore()
  }

  private fun drawActionGlyph(
    canvas: Canvas,
    action: SwipeAction,
    cx: Float,
    cy: Float,
    r: Float,
    color: Int,
  ) {
    strokePaint.color = color
    strokePaint.strokeWidth = max(1.8f * density, r * 0.19f)
    val img = action.systemImage.lowercase()
    when {
      img.startsWith("pin") -> {
        // Minimal crisp diagonal pin vector (+ slash if unpin).
        canvas.drawLine(cx - r * 0.35f, cy - r * 0.55f, cx + r * 0.55f, cy + r * 0.35f, strokePaint)
        canvas.drawLine(cx - r * 0.1f, cy - r * 0.3f, cx - r * 0.55f, cy + r * 0.55f, strokePaint)
        canvas.drawCircle(cx + r * 0.25f, cy - r * 0.25f, r * 0.28f, strokePaint)
        if (img.contains("slash")) {
          canvas.drawLine(cx - r * 0.65f, cy - r * 0.65f, cx + r * 0.65f, cy + r * 0.65f, strokePaint)
        }
      }
      img.startsWith("archivebox") -> {
        // Crisp archive box icon.
        canvas.drawRect(cx - r * 0.7f, cy - r * 0.55f, cx + r * 0.7f, cy - r * 0.2f, strokePaint)
        canvas.drawRect(cx - r * 0.55f, cy - r * 0.2f, cx + r * 0.55f, cy + r * 0.6f, strokePaint)
        canvas.drawLine(cx - r * 0.22f, cy + r * 0.15f, cx + r * 0.22f, cy + r * 0.15f, strokePaint)
      }
      img.startsWith("trash") -> {
        // Crisp trash can icon.
        canvas.drawLine(cx - r * 0.65f, cy - r * 0.45f, cx + r * 0.65f, cy - r * 0.45f, strokePaint)
        canvas.drawLine(cx - r * 0.25f, cy - r * 0.68f, cx + r * 0.25f, cy - r * 0.68f, strokePaint)
        canvas.drawRect(cx - r * 0.48f, cy - r * 0.45f, cx + r * 0.48f, cy + r * 0.65f, strokePaint)
        canvas.drawLine(cx - r * 0.16f, cy - r * 0.15f, cx - r * 0.16f, cy + r * 0.38f, strokePaint)
        canvas.drawLine(cx + r * 0.16f, cy - r * 0.15f, cx + r * 0.16f, cy + r * 0.38f, strokePaint)
      }
      else -> {
        val letter = action.title.take(1).uppercase().ifEmpty { "•" }
        glyphPaint.color = color
        glyphPaint.textSize = r * 1.35f
        canvas.drawText(
          letter,
          cx,
          cy - (glyphPaint.descent() + glyphPaint.ascent()) / 2f,
          glyphPaint,
        )
      }
    }
  }

  private fun canSwipeDirection(dx: Float): Boolean {
    if (offsetPx != 0f) return true
    if (dx < 0f) {
      ensureActionsLoaded()
      return trailingActions.isNotEmpty()
    }
    if (dx > 0f) {
      // Preserve Android system edge-back gesture when dragging from extreme leading edge.
      if (downX < edgeBackExclusionPx) return false
      return leadingActionList.isNotEmpty()
    }
    return false
  }

  override fun onInterceptTouchEvent(event: MotionEvent): Boolean {
    if (!swipeEnabled) return false
    when (event.actionMasked) {
      MotionEvent.ACTION_DOWN -> {
        refreshLazyActions()
        downX = event.x
        downY = event.y
        startOffsetPx = offsetPx
        dragging = false
        // When open, intercept taps on revealed action buttons or content area cleanly.
        if (abs(offsetPx) > 1f) {
          return true
        }
      }
      MotionEvent.ACTION_MOVE -> {
        val dx = event.x - downX
        val dy = event.y - downY
        if (abs(dx) > touchSlop && abs(dx) > abs(dy) * 1.15f && canSwipeDirection(dx)) {
          startDrag()
          return true
        }
      }
    }
    return false
  }

  private fun startDrag() {
    springAnim?.cancel()
    flyAnim?.cancel()
    dragging = true
    parent?.requestDisallowInterceptTouchEvent(true)
    post { for (i in 0 until childCount) getChildAt(i).jumpDrawablesToCurrentState() }
  }

  override fun onTouchEvent(event: MotionEvent): Boolean {
    if (!swipeEnabled) return false
    if (velocityTracker == null) velocityTracker = VelocityTracker.obtain()
    velocityTracker?.addMovement(event)
    when (event.actionMasked) {
      MotionEvent.ACTION_DOWN -> {
        refreshLazyActions()
        downX = event.x
        downY = event.y
        startOffsetPx = offsetPx
        dragging = false
        return true
      }
      MotionEvent.ACTION_MOVE -> {
        val dx = event.x - downX
        val dy = event.y - downY
        if (!dragging && abs(dx) > touchSlop && abs(dx) > abs(dy) * 1.15f && canSwipeDirection(dx)) {
          startDrag()
        }
        if (dragging) {
          val raw = startOffsetPx + dx
          val maxTrailing =
            if (trailingActions.isEmpty()) 0f
            else if (trailingActions.first().fullSwipe == "none") trailingTrayWidth
            else width.toFloat()
          val maxLeading =
            if (leadingActionList.isEmpty()) 0f
            else if (leadingActionList.first().fullSwipe == "none") leadingTrayWidth
            else width.toFloat()

          val clamped = raw.coerceIn(-maxTrailing, maxLeading)
          setOffset(clamped)

          val primary = primaryActionFor(clamped)
          val threshold = if (clamped < 0f) trailingFullThresholdPx else leadingFullThresholdPx
          val nowArmed =
            primary != null && primary.fullSwipe != "none" && abs(clamped) >= threshold
          setArmed(nowArmed, primary?.destructive == true)
          return true
        }
      }
      MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
        parent?.requestDisallowInterceptTouchEvent(false)
        val vt = velocityTracker
        vt?.computeCurrentVelocity(1000)
        val vx = vt?.xVelocity ?: 0f
        vt?.recycle()
        velocityTracker = null

        if (!dragging) {
          // Handle tap on a revealed action slot or tap to close.
          if (event.actionMasked == MotionEvent.ACTION_UP && abs(offsetPx) > 1f) {
            val tapped = slotRects.firstOrNull { (rect, _) -> rect.contains(event.x, event.y) }?.second
            if (tapped != null) {
              performHapticFeedback(
                if (tapped.destructive && Build.VERSION.SDK_INT >= 30) {
                  HapticFeedbackConstants.REJECT
                } else {
                  HapticFeedbackConstants.CONTEXT_CLICK
                },
              )
              closeAnimated()
              onAction?.callAndForget(tapped.id)
            } else {
              closeAnimated()
            }
            return true
          }
          return false
        }

        dragging = false
        val primary = primaryActionFor(offsetPx)
        val direction = if (offsetPx < 0f) -1f else 1f
        val threshold = if (offsetPx < 0f) trailingFullThresholdPx else leadingFullThresholdPx
        val flung =
          abs(vx) > minFlingVelocity * 4 && vx * direction > 0f && abs(offsetPx) > threshold * 0.4f
        val commitFull =
          event.actionMasked == MotionEvent.ACTION_UP &&
            primary != null &&
            primary.fullSwipe != "none" &&
            (armed || flung)
        setArmed(false, false)

        if (commitFull && primary != null) {
          runAction(primary, direction, vx)
          return true
        }

        // Settle open on multi-button trailing tray if dragged past halfway.
        if (event.actionMasked == MotionEvent.ACTION_UP && offsetPx < 0f && trailingActions.size > 1) {
          val opens = abs(offsetPx) >= trailingTrayWidth * 0.45f
          animateOffsetTo(if (opens) -trailingTrayWidth else 0f)
          return true
        }

        animateOffsetTo(0f)
        return true
      }
    }
    return dragging
  }

  private fun runAction(action: SwipeAction, direction: Float, velocity: Float) {
    if (action.fullSwipe == "dismiss") {
      flyOff(direction, velocity) {
        gone = true
        invalidate()
        closeGap()
        onAction?.callAndForget(action.id)
      }
    } else {
      animateOffsetTo(0f)
      onAction?.callAndForget(action.id)
    }
  }

  private val rowAccessibility = object : AccessibilityDelegateCompat() {
    override fun onInitializeAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfoCompat) {
      super.onInitializeAccessibilityNodeInfo(host, info)
      if (!swipeEnabled) return
      refreshLazyActions()
      ensureActionsLoaded()
      val allActions = leadingActionList.toList() + trailingActions.toList()
      for ((id, action) in accessibilityActionIds.zip(allActions)) {
        info.addAction(
          AccessibilityActionCompat(id, action.accessibilityLabel.ifEmpty { action.title }),
        )
      }
    }

    override fun performAccessibilityAction(host: View, id: Int, args: Bundle?): Boolean {
      val allActions = leadingActionList.toList() + trailingActions.toList()
      val action = allActions.getOrNull(accessibilityActionIds.indexOf(id))
      if (action == null || !swipeEnabled) return super.performAccessibilityAction(host, id, args)
      onAction?.callAndForget(action.id)
      return true
    }
  }

  private fun attachRowAccessibility() {
    fun tappable(view: View): View? {
      if (view.isClickable) return view
      if (view !is ViewGroup) return null
      return (0 until view.childCount).firstNotNullOfOrNull { tappable(view.getChildAt(it)) }
    }
    val row = (0 until childCount).firstNotNullOfOrNull { tappable(getChildAt(it)) } ?: return
    if (ViewCompat.getAccessibilityDelegate(row) !== rowAccessibility) {
      ViewCompat.setAccessibilityDelegate(row, rowAccessibility)
    }
  }

  override fun addChildrenForAccessibility(outChildren: ArrayList<View>) {
    attachRowAccessibility()
    super.addChildrenForAccessibility(outChildren)
  }

  override fun onRequestSendAccessibilityEvent(child: View, event: AccessibilityEvent): Boolean {
    attachRowAccessibility()
    return super.onRequestSendAccessibilityEvent(child, event)
  }

  private companion object {
    val accessibilityActionIds = listOf(
      androidx.core.R.id.accessibility_custom_action_0,
      androidx.core.R.id.accessibility_custom_action_1,
      androidx.core.R.id.accessibility_custom_action_2,
      androidx.core.R.id.accessibility_custom_action_3,
    )
    const val SLOT_WIDTH_DP = 68f
    const val EDGE_BACK_EXCLUSION_DP = 24f
    const val CARD_CORNER_DP = 16f
    const val PILL_GAP_DP = 6f
    const val PILL_EDGE_DP = 4f
    const val PILL_INSET_DP = 4f
    const val GAP_CLOSE_MS = 300L
    const val GAP_GIVE_UP_MS = 4000L
    val STANDARD_EASING = PathInterpolator(0.2f, 0f, 0f, 1f)
  }
}

internal fun oaParseCssColor(raw: String?): Int? {
  if (raw.isNullOrBlank()) return null
  val text = raw.trim()
  return try {
    when {
      text.length == 9 && text.startsWith("#") ->
        Color.parseColor("#${text.substring(7, 9)}${text.substring(1, 7)}")
      text.length == 4 && text.startsWith("#") ->
        Color.parseColor("#${text[1]}${text[1]}${text[2]}${text[2]}${text[3]}${text[3]}")
      text.startsWith("#") -> Color.parseColor(text)
      text.startsWith("rgb", ignoreCase = true) -> {
        val inner = text.substringAfter("(").substringBefore(")").split(",")
        if (inner.size < 3) null
        else {
          val r = inner[0].trim().toDouble().toInt().coerceIn(0, 255)
          val g = inner[1].trim().toDouble().toInt().coerceIn(0, 255)
          val b = inner[2].trim().toDouble().toInt().coerceIn(0, 255)
          val a =
            if (inner.size >= 4) (inner[3].trim().toDouble() * 255.0).toInt().coerceIn(0, 255)
            else 255
          Color.argb(a, r, g, b)
        }
      }
      else -> Color.parseColor(text)
    }
  } catch (_: Throwable) {
    null
  }
}
