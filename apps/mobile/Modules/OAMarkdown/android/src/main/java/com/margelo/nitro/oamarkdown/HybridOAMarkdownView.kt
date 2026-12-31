package com.margelo.nitro.oamarkdown

import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.net.Uri
import android.os.Build
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.TextPaint
import android.text.method.LinkMovementMethod
import android.text.style.AbsoluteSizeSpan
import android.text.style.BackgroundColorSpan
import android.text.style.ClickableSpan
import android.text.style.ForegroundColorSpan
import android.text.style.MetricAffectingSpan
import android.text.style.StrikethroughSpan
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.widget.TextView
import com.margelo.nitro.core.Callback
import com.margelo.nitro.core.callAndForget
import com.margelo.nitro.renderer.AndroidHost
import com.margelo.nitro.renderer.LayoutNode
import com.margelo.nitro.renderer.NativeView
import com.margelo.nitro.renderer.ViewOperations
import com.margelo.nitro.renderer.ViewState
import java.io.File
import java.util.regex.Pattern
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

private class PsionicTypefaceSpan(
  private val typeface: Typeface?,
  private val oblique: Boolean = false,
) : MetricAffectingSpan() {
  override fun updateDrawState(tp: TextPaint) {
    apply(tp)
  }

  override fun updateMeasureState(tp: TextPaint) {
    apply(tp)
  }

  private fun apply(tp: TextPaint) {
    if (typeface != null) {
      tp.typeface = typeface
    }
    if (oblique) {
      tp.textSkewX = -0.20f
    }
  }
}

private object PsionicAndroidFontLoader {
  private val cache = HashMap<String, Typeface>()

  fun load(context: Context, assetName: String, fallback: Typeface): Typeface {
    if (assetName.isEmpty()) return fallback
    cache[assetName]?.let { return it }

    // 1. Nitro UI dev font cache (`cacheDir/fonts/<assetName>`).
    val cachedFile = File(File(context.cacheDir, "fonts"), assetName)
    if (cachedFile.exists()) {
      try {
        val tf = Typeface.createFromFile(cachedFile)
        cache[assetName] = tf
        return tf
      } catch (_: Throwable) {}
    }

    // 2. Release Android resource font (`res/font/<assetName>`).
    try {
      val id = context.resources.getIdentifier(assetName, "font", context.packageName)
      if (id != 0) {
        val tf = context.resources.getFont(id)
        cache[assetName] = tf
        return tf
      }
    } catch (_: Throwable) {}

    return fallback
  }
}

private object AndroidColorParser {
  fun parse(hex: String, fallback: Int): Int {
    var cleaned = hex.trim()
    if (cleaned.startsWith("#")) cleaned = cleaned.substring(1)
    return try {
      when (cleaned.length) {
        6 -> (0xFF000000L or cleaned.toLong(16)).toInt()
        8 -> {
          val rgba = cleaned.toLong(16)
          val r = (rgba shr 24) and 0xFF
          val g = (rgba shr 16) and 0xFF
          val b = (rgba shr 8) and 0xFF
          val a = rgba and 0xFF
          ((a shl 24) or (r shl 16) or (g shl 8) or b).toInt()
        }
        else -> fallback
      }
    } catch (_: Throwable) {
      fallback
    }
  }
}

class HybridOAMarkdownView
private constructor(
  private val textView: TextView,
  override val nativeState: ViewState,
) : HybridOAMarkdownViewSpec(), NativeView, ViewOperations by nativeState {
  private var needsRender = true
  private var onLinkPressListener: Callback<(url: String) -> Unit>? = null
  private var onCitationPressListener: Callback<(citation: String) -> Unit>? = null

  init {
    nativeState.bind(this)
  }

  override var markdown: String = ""
    set(value) {
      if (field == value) return
      field = value
      markNeedsRender()
    }

  override var fontSize: Double = 15.0
    set(value) {
      if (field == value) return
      field = value
      markNeedsRender()
    }

  override var lineHeight: Double = 22.0
    set(value) {
      if (field == value) return
      field = value
      markNeedsRender()
    }

  override var textColor: String = "#F4F6F8"
    set(value) {
      if (field == value) return
      field = value
      markNeedsRender()
    }

  override var accentColor: String = "#22D3EE"
    set(value) {
      if (field == value) return
      field = value
      markNeedsRender()
    }

  override var codeBackgroundColor: String = "#14161A"
    set(value) {
      if (field == value) return
      field = value
      markNeedsRender()
    }

  override var mutedColor: String = "#94A3B8"
    set(value) {
      if (field == value) return
      field = value
      markNeedsRender()
    }

  override var textAlign: String = "left"
    set(value) {
      if (field == value) return
      field = value
      markNeedsRender()
    }

  override var selectable: Boolean = true
    set(value) {
      if (field == value) return
      field = value
      textView.setTextIsSelectable(value)
    }

  override var sansRegularFont: String = ""
    set(value) {
      if (field == value) return
      field = value
      markNeedsRender()
    }

  override var sansMediumFont: String = ""
    set(value) {
      if (field == value) return
      field = value
      markNeedsRender()
    }

  override var sansBoldFont: String = ""
    set(value) {
      if (field == value) return
      field = value
      markNeedsRender()
    }

  override var monoRegularFont: String = ""
    set(value) {
      if (field == value) return
      field = value
      markNeedsRender()
    }

  override fun setOnLinkPress(listener: Callback<(url: String) -> Unit>?) {
    onLinkPressListener = listener
  }

  override fun setOnCitationPress(listener: Callback<(citation: String) -> Unit>?) {
    onCitationPressListener = listener
  }

  override fun afterUpdate() {
    nativeState.afterUpdate()
    applyRenderIfNeeded()
  }

  private fun markNeedsRender() {
    needsRender = true
    nativeState.layoutNode.markDirty()
  }

  private fun handleLinkPress(url: String) {
    val listener = onLinkPressListener
    if (listener != null) {
      listener.callAndForget(url)
      return
    }
    try {
      val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url)).apply {
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      AndroidHost.context.startActivity(intent)
    } catch (_: Throwable) {}
  }

  private fun handleCitationPress(citation: String) {
    onCitationPressListener?.callAndForget(citation)
  }

  internal fun applyRenderIfNeeded() {
    if (!needsRender) return
    needsRender = false

    val ctx = textView.context
    val metrics = ctx.resources.displayMetrics
    val sizeSp = if (fontSize > 0.0 && fontSize.isFinite()) fontSize.toFloat() else 15f
    val lhSp = if (lineHeight > 0.0 && lineHeight.isFinite()) lineHeight.toFloat() else max(sizeSp + 6f, 18f)

    val fg = AndroidColorParser.parse(textColor, 0xFFF4F6F8.toInt())
    val accent = AndroidColorParser.parse(accentColor, 0xFF22D3EE.toInt())
    val codeBg = AndroidColorParser.parse(codeBackgroundColor, 0xFF14161A.toInt())
    val muted = AndroidColorParser.parse(mutedColor, 0xFF94A3B8.toInt())
    val citeBg = 0xFF0E1D26.toInt()
    val boldFg = 0xFFF4F6F8.toInt()

    val sansRegular = PsionicAndroidFontLoader.load(ctx, sansRegularFont, Typeface.SANS_SERIF)
    val sansMedium = PsionicAndroidFontLoader.load(ctx, sansMediumFont, sansRegular)
    val sansBold = PsionicAndroidFontLoader.load(
      ctx,
      sansBoldFont,
      Typeface.create(sansRegular, Typeface.BOLD),
    )
    val monoRegular = PsionicAndroidFontLoader.load(ctx, monoRegularFont, Typeface.MONOSPACE)

    textView.setTextSize(TypedValue.COMPLEX_UNIT_SP, sizeSp)
    textView.setTextColor(fg)
    textView.typeface = sansRegular
    textView.setLinkTextColor(accent)
    textView.setTextIsSelectable(selectable)
    textView.movementMethod = LinkMovementMethod.getInstance()
    textView.gravity = when (textAlign) {
      "center" -> Gravity.CENTER_HORIZONTAL
      "right" -> Gravity.END
      else -> Gravity.START
    }

    val lhPx = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, lhSp, metrics).roundToInt()
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && lhPx > 0) {
      textView.lineHeight = lhPx
    }

    val sb = SpannableStringBuilder()
    appendInline(
      input = markdown,
      out = sb,
      bold = false,
      italic = false,
      strikethrough = false,
      sizeSp = sizeSp,
      fg = fg,
      boldFg = boldFg,
      accent = accent,
      codeBg = codeBg,
      citeBg = citeBg,
      muted = muted,
      sansRegular = sansRegular,
      sansMedium = sansMedium,
      sansBold = sansBold,
      monoRegular = monoRegular,
    )
    textView.text = sb
  }

  private fun appendInline(
    input: String,
    out: SpannableStringBuilder,
    bold: Boolean,
    italic: Boolean,
    strikethrough: Boolean,
    sizeSp: Float,
    fg: Int,
    boldFg: Int,
    accent: Int,
    codeBg: Int,
    citeBg: Int,
    muted: Int,
    sansRegular: Typeface,
    sansMedium: Typeface,
    sansBold: Typeface,
    monoRegular: Typeface,
  ) {
    val matcher = INLINE_PATTERN.matcher(input)
    var cursor = 0
    while (matcher.find()) {
      val start = matcher.start()
      if (start > cursor) {
        appendStyledText(
          input.substring(cursor, start),
          out,
          bold,
          italic,
          strikethrough,
          fg,
          boldFg,
          muted,
          sansRegular,
          sansMedium,
          sansBold,
        )
      }

      val tok = matcher.group(0) ?: ""
      val citeDigits = matcher.group(2)

      when {
        tok.startsWith("`") && tok.endsWith("`") && tok.length > 2 -> {
          val code = tok.substring(1, tok.length - 1)
          val s = out.length
          out.append("\u2009").append(code).append("\u2009")
          val e = out.length
          out.setSpan(PsionicTypefaceSpan(monoRegular), s, e, EXCLUSIVE)
          out.setSpan(AbsoluteSizeSpan(max(12, (sizeSp - 2f).roundToInt()), true), s, e, EXCLUSIVE)
          out.setSpan(ForegroundColorSpan(accent), s, e, EXCLUSIVE)
          out.setSpan(BackgroundColorSpan(codeBg), s, e, EXCLUSIVE)
        }
        citeDigits != null -> {
          val label = "#$citeDigits"
          val s = out.length
          out.append("\u2009").append(label).append("\u2009")
          val e = out.length
          out.setSpan(PsionicTypefaceSpan(monoRegular), s, e, EXCLUSIVE)
          out.setSpan(AbsoluteSizeSpan(max(11, (sizeSp - 2.5f).roundToInt()), true), s, e, EXCLUSIVE)
          out.setSpan(ForegroundColorSpan(accent), s, e, EXCLUSIVE)
          out.setSpan(BackgroundColorSpan(citeBg), s, e, EXCLUSIVE)
          out.setSpan(
            object : ClickableSpan() {
              override fun onClick(widget: View) {
                handleCitationPress(label)
              }

              override fun updateDrawState(ds: TextPaint) {
                ds.color = accent
                ds.isUnderlineText = false
              }
            },
            s,
            e,
            EXCLUSIVE,
          )
        }
        tok.startsWith("[") -> {
          val split = tok.indexOf("](")
          if (split > 1 && tok.endsWith(")")) {
            val label = tok.substring(1, split)
            val url = tok.substring(split + 2, tok.length - 1)
            appendLink(out, label, url, bold, accent, sansMedium, sansBold)
          } else {
            appendStyledText(tok, out, bold, italic, strikethrough, fg, boldFg, muted, sansRegular, sansMedium, sansBold)
          }
        }
        tok.startsWith("http://") || tok.startsWith("https://") -> {
          val (cleanUrl, trailing) = splitTrailingPunctuation(tok)
          appendLink(out, cleanUrl, cleanUrl, bold, accent, sansMedium, sansBold)
          if (trailing.isNotEmpty()) {
            appendStyledText(trailing, out, bold, italic, strikethrough, fg, boldFg, muted, sansRegular, sansMedium, sansBold)
          }
        }
        tok.startsWith("~~") && tok.endsWith("~~") && tok.length > 4 -> {
          appendInline(
            tok.substring(2, tok.length - 2),
            out,
            bold,
            italic,
            true,
            sizeSp,
            fg,
            boldFg,
            accent,
            codeBg,
            citeBg,
            muted,
            sansRegular,
            sansMedium,
            sansBold,
            monoRegular,
          )
        }
        tok.startsWith("**") && tok.endsWith("**") && tok.length > 4 -> {
          appendInline(
            tok.substring(2, tok.length - 2),
            out,
            true,
            italic,
            strikethrough,
            sizeSp,
            fg,
            boldFg,
            accent,
            codeBg,
            citeBg,
            muted,
            sansRegular,
            sansMedium,
            sansBold,
            monoRegular,
          )
        }
        tok.startsWith("*") && tok.endsWith("*") && tok.length > 2 -> {
          appendInline(
            tok.substring(1, tok.length - 1),
            out,
            bold,
            true,
            strikethrough,
            sizeSp,
            fg,
            boldFg,
            accent,
            codeBg,
            citeBg,
            muted,
            sansRegular,
            sansMedium,
            sansBold,
            monoRegular,
          )
        }
        else -> {
          appendStyledText(tok, out, bold, italic, strikethrough, fg, boldFg, muted, sansRegular, sansMedium, sansBold)
        }
      }

      cursor = matcher.end()
    }

    if (cursor < input.length) {
      appendStyledText(
        input.substring(cursor),
        out,
        bold,
        italic,
        strikethrough,
        fg,
        boldFg,
        muted,
        sansRegular,
        sansMedium,
        sansBold,
      )
    }
  }

  private fun appendLink(
    out: SpannableStringBuilder,
    label: String,
    url: String,
    bold: Boolean,
    accent: Int,
    sansMedium: Typeface,
    sansBold: Typeface,
  ) {
    val s = out.length
    out.append(label)
    val e = out.length
    out.setSpan(PsionicTypefaceSpan(if (bold) sansBold else sansMedium), s, e, EXCLUSIVE)
    out.setSpan(
      object : ClickableSpan() {
        override fun onClick(widget: View) {
          handleLinkPress(url)
        }

        override fun updateDrawState(ds: TextPaint) {
          ds.color = accent
          ds.isUnderlineText = true
        }
      },
      s,
      e,
      EXCLUSIVE,
    )
  }

  private fun appendStyledText(
    text: String,
    out: SpannableStringBuilder,
    bold: Boolean,
    italic: Boolean,
    strikethrough: Boolean,
    fg: Int,
    boldFg: Int,
    muted: Int,
    sansRegular: Typeface,
    sansMedium: Typeface,
    sansBold: Typeface,
  ) {
    if (text.isEmpty()) return
    val s = out.length
    out.append(text)
    val e = out.length
    val tf = when {
      bold -> sansBold
      italic -> sansMedium
      else -> sansRegular
    }
    out.setSpan(PsionicTypefaceSpan(tf, oblique = italic), s, e, EXCLUSIVE)
    val color = when {
      bold -> boldFg
      strikethrough || italic -> muted
      else -> fg
    }
    out.setSpan(ForegroundColorSpan(color), s, e, EXCLUSIVE)
    if (strikethrough) {
      out.setSpan(StrikethroughSpan(), s, e, EXCLUSIVE)
    }
  }

  companion object : HybridOAMarkdownViewSpec.Companion {
    private const val EXCLUSIVE = Spanned.SPAN_EXCLUSIVE_EXCLUSIVE
    private val INLINE_PATTERN: Pattern = Pattern.compile(
      "(`[^`\\n]+`|\\[[^\\]\\n]+\\]\\(https?://[^)\\s]+\\)|\\[#([0-9]{1,8})\\](?!\\()|~~[^~\\n]+~~|\\*\\*[^*\\n]+\\*\\*|https?://[^\\s<>]+|\\*[^*\\n]+\\*)",
    )

    private fun splitTrailingPunctuation(rawUrl: String): Pair<String, String> {
      var url = rawUrl
      val trailing = StringBuilder()
      val punct = ".,;:!?]}>"
      while (url.isNotEmpty()) {
        val last = url[url.length - 1]
        if (punct.indexOf(last) >= 0) {
          trailing.insert(0, last)
          url = url.substring(0, url.length - 1)
        } else if (last == ')') {
          val opens = url.count { it == '(' }
          val closes = url.count { it == ')' }
          if (closes > opens) {
            trailing.insert(0, last)
            url = url.substring(0, url.length - 1)
          } else {
            break
          }
        } else {
          break
        }
      }
      return Pair(url, trailing.toString())
    }

    override fun constructor(): HybridOAMarkdownView {
      val ctx = AndroidHost.context
      val tv = TextView(ctx).apply {
        setBackgroundColor(Color.TRANSPARENT)
        includeFontPadding = false
        setPadding(0, 0, 0, 0)
        highlightColor = 0x3322D3EE
        linksClickable = true
        setTextIsSelectable(true)
        movementMethod = LinkMovementMethod.getInstance()
      }
      var holder: HybridOAMarkdownView? = null
      val measure = LayoutNode.Measure { width, widthMode, height, heightMode ->
        holder?.applyRenderIfNeeded()
        if (tv.text.isNullOrEmpty()) {
          return@Measure LayoutNode.measuredSize(0f, 0f)
        }
        val density = ctx.resources.displayMetrics.density.coerceAtLeast(1f)
        val widthSpec = when (widthMode) {
          LayoutNode.MEASURE_EXACTLY -> View.MeasureSpec.makeMeasureSpec(
            ceil(max(0f, width) * density).toInt(),
            View.MeasureSpec.EXACTLY,
          )
          LayoutNode.MEASURE_AT_MOST -> View.MeasureSpec.makeMeasureSpec(
            ceil(max(0f, width) * density).toInt(),
            View.MeasureSpec.AT_MOST,
          )
          else -> View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED)
        }
        val heightSpec = when (heightMode) {
          LayoutNode.MEASURE_EXACTLY -> View.MeasureSpec.makeMeasureSpec(
            ceil(max(0f, height) * density).toInt(),
            View.MeasureSpec.EXACTLY,
          )
          LayoutNode.MEASURE_AT_MOST -> View.MeasureSpec.makeMeasureSpec(
            ceil(max(0f, height) * density).toInt(),
            View.MeasureSpec.AT_MOST,
          )
          else -> View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED)
        }
        tv.measure(widthSpec, heightSpec)
        val measuredW = ceil(tv.measuredWidth.toFloat() / density)
        val measuredH = ceil(tv.measuredHeight.toFloat() / density)
        val outW = when (widthMode) {
          LayoutNode.MEASURE_EXACTLY -> width
          LayoutNode.MEASURE_AT_MOST -> min(measuredW, width)
          else -> measuredW
        }
        val outH = when (heightMode) {
          LayoutNode.MEASURE_EXACTLY -> height
          LayoutNode.MEASURE_AT_MOST -> min(measuredH, height)
          else -> measuredH
        }
        LayoutNode.measuredSize(max(0f, outW), max(0f, outH))
      }
      val instance = HybridOAMarkdownView(tv, ViewState(tv, measure))
      holder = instance
      return instance
    }
  }
}
