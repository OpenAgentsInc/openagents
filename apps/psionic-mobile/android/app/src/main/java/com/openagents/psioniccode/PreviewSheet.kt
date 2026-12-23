package com.openagents.psioniccode

import android.annotation.SuppressLint
import android.content.DialogInterface
import android.graphics.Color
import android.os.Bundle
import android.util.TypedValue
import android.view.Gravity
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import java.net.URI
import android.widget.LinearLayout
import android.widget.TextView
import com.google.android.material.bottomsheet.BottomSheetBehavior
import com.google.android.material.bottomsheet.BottomSheetDialog
import com.google.android.material.bottomsheet.BottomSheetDialogFragment

/**
 * Isolated localhost dev-server preview bottom sheet (`#15049`).
 *
 * - Attaches ZERO `@JavascriptInterface` bridges so previewed web apps never see
 *   `psionicMobileAndroid` or `pss1.*` paired tokens.
 * - Navigates top-level to `<host>/api/browser-tunnel?ticket=...` -> `302` `/_preview/<port>/`
 *   so first-party `HttpOnly; SameSite=Strict; Path=/_preview/<port>` cookies work natively.
 * - Exposes native `Reload` and `Close` actions and tears down the `WebView` cleanly on dismiss.
 */
class PreviewSheet : BottomSheetDialogFragment() {
    var initialUrl: String = ""
    var sheetTitle: String = "Preview"
    var onClosed: (() -> Unit)? = null

    internal var previewWebView: WebView? = null
        private set

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreateView(
        inflater: LayoutInflater,
        container: ViewGroup?,
        savedInstanceState: Bundle?
    ): View {
        val ctx = requireContext()
        val dp = { v: Int ->
            TypedValue.applyDimension(
                TypedValue.COMPLEX_UNIT_DIP,
                v.toFloat(),
                ctx.resources.displayMetrics
            ).toInt()
        }

        val root = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.rgb(3, 3, 3))
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                dp(620)
            )
            minimumHeight = dp(620)
        }

        val header = LinearLayout(ctx).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(20), 0, dp(20), 0)
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                dp(48)
            )
        }

        val titleView = TextView(ctx).apply {
            text = sheetTitle
            setTextColor(Color.rgb(245, 245, 247))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
            contentDescription = "Preview title"
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
        }

        val reloadBtn = TextView(ctx).apply {
            text = "Reload"
            setTextColor(Color.rgb(200, 200, 206))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
            setPadding(dp(12), dp(8), dp(12), dp(8))
            contentDescription = "Reload"
            setOnClickListener {
                val wv = previewWebView ?: return@setOnClickListener
                val cur = wv.url
                if (!cur.isNullOrEmpty() && cur != "about:blank") {
                    wv.reload()
                } else if (initialUrl.isNotEmpty()) {
                    wv.loadUrl(initialUrl)
                }
            }
        }

        val closeBtn = TextView(ctx).apply {
            text = "Close"
            setTextColor(Color.rgb(200, 200, 206))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
            setPadding(dp(12), dp(8), 0, dp(8))
            contentDescription = "Close"
            setOnClickListener {
                dismissAllowingStateLoss()
            }
        }

        header.addView(titleView)
        header.addView(reloadBtn)
        header.addView(closeBtn)

        val divider = View(ctx).apply {
            setBackgroundColor(Color.argb(20, 255, 255, 255))
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                dp(1)
            )
        }

        val wv = WebView(ctx).apply {
            setBackgroundColor(Color.BLACK)
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                0,
                1f
            )
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.allowFileAccess = false
            settings.allowContentAccess = false
            settings.javaScriptCanOpenWindowsAutomatically = false
            settings.setSupportMultipleWindows(false)
            settings.cacheMode = WebSettings.LOAD_NO_CACHE
            webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(
                    view: WebView?,
                    request: WebResourceRequest?
                ): Boolean {
                    val req = request ?: return true
                    if (req.isForMainFrame) {
                        val target = req.url?.toString().orEmpty()
                        if (!isAllowedPreviewNavigation(target, initialUrl)) {
                            return true
                        }
                    }
                    return false
                }

                @Deprecated("Deprecated in Java")
                override fun shouldOverrideUrlLoading(view: WebView?, url: String?): Boolean {
                    return !isAllowedPreviewNavigation(url.orEmpty(), initialUrl)
                }
            }
        }
        val cookieManager = CookieManager.getInstance()
        cookieManager.setAcceptCookie(true)
        cookieManager.setAcceptThirdPartyCookies(wv, false)

        previewWebView = wv
        root.addView(header)
        root.addView(divider)
        root.addView(wv)

        if (initialUrl.isNotEmpty()) {
            wv.loadUrl(initialUrl)
        }
        return root
    }

    override fun onStart() {
        super.onStart()
        (dialog as? BottomSheetDialog)?.behavior?.apply {
            state = BottomSheetBehavior.STATE_EXPANDED
            skipCollapsed = true
        }
    }

    override fun onDestroyView() {
        previewWebView?.apply {
            stopLoading()
            clearHistory()
            clearCache(true)
            loadUrl("about:blank")
            destroy()
        }
        previewWebView = null
        super.onDestroyView()
    }

    override fun onDismiss(dialog: DialogInterface) {
        super.onDismiss(dialog)
        onClosed?.invoke()
    }

    companion object {
        fun isAllowedPreviewNavigation(candidateUrl: String, initialUrl: String): Boolean {
            val trimmedCand = candidateUrl.trim()
            if (trimmedCand == "about:blank") return true
            val initUri = runCatching { URI(initialUrl.trim()) }.getOrNull() ?: return false
            val candUri = runCatching { URI(trimmedCand) }.getOrNull() ?: return false
            val initScheme = initUri.scheme?.lowercase() ?: return false
            if (initScheme != "http" && initScheme != "https") return false
            if (candUri.scheme?.lowercase() != initScheme) return false
            val initHost = initUri.host?.lowercase()?.takeIf { it.isNotEmpty() } ?: return false
            val candHost = candUri.host?.lowercase()?.takeIf { it.isNotEmpty() } ?: return false
            if (candHost != initHost) return false
            if (effectivePort(candUri) != effectivePort(initUri)) return false

            val rawCandPath = candUri.rawPath ?: "/"
            val canonPath = canonicalizePreviewPath(rawCandPath) ?: return false
            if (canonPath == "/api/browser-tunnel" || canonPath == "/browser-tunnel") {
                return true
            }
            val pinnedPort = extractPinnedPreviewPort(initUri)
            if (pinnedPort != null) {
                val prefix = "/_preview/$pinnedPort"
                return canonPath == prefix || canonPath.startsWith("$prefix/")
            }
            val port = extractPreviewPathPort(canonPath) ?: return false
            return port in 1024..65535
        }

        private fun effectivePort(uri: URI): Int {
            if (uri.port > 0) return uri.port
            return if (uri.scheme?.lowercase() == "https") 443 else 80
        }

        private fun extractPinnedPreviewPort(uri: URI): Int? {
            val pathPort = extractPreviewPathPort(uri.rawPath ?: "")
            if (pathPort != null && pathPort in 1024..65535) return pathPort
            val rawQuery = uri.rawQuery ?: return null
            for (pair in rawQuery.split("&")) {
                val eq = pair.indexOf('=')
                if (eq <= 0) continue
                val key = pair.substring(0, eq)
                if (key != "ticket") continue
                val decoded = runCatching {
                    java.net.URLDecoder.decode(pair.substring(eq + 1), "UTF-8")
                }.getOrNull() ?: continue
                if (!decoded.startsWith("ppt1.")) continue
                val parts = decoded.split(".")
                if (parts.size == 5) {
                    val p = parts[2].toIntOrNull()
                    if (p != null && p in 1024..65535) return p
                }
            }
            return null
        }

        private fun extractPreviewPathPort(path: String): Int? {
            if (!path.startsWith("/_preview/")) return null
            val rest = path.removePrefix("/_preview/")
            val slash = rest.indexOf('/')
            val digits = if (slash >= 0) rest.substring(0, slash) else rest
            if (digits.isEmpty() || !digits.all { it.isDigit() }) return null
            return digits.toIntOrNull()
        }

        private fun canonicalizePreviewPath(rawPath: String): String? {
            if (rawPath.contains('\\') || rawPath.lowercase().contains("%5c")) return null
            val decoded = runCatching {
                java.net.URLDecoder.decode(rawPath.replace("+", "%2B"), "UTF-8")
            }.getOrNull() ?: return null
            if (decoded.contains('\\') || decoded.any { it.code < 32 || it.code == 127 }) return null
            val path = if (rawPath.isEmpty()) "/" else rawPath.replace(Regex("(?i)%2e"), ".")
            if (!path.startsWith("/") || path.startsWith("//")) return null
            val stack = ArrayList<String>()
            for (seg in path.split('/')) {
                if (seg.isEmpty() || seg == ".") continue
                if (seg == "..") {
                    if (stack.isEmpty()) return null
                    stack.removeAt(stack.size - 1)
                } else {
                    stack.add(seg)
                }
            }
            return "/" + stack.joinToString("/")
        }
    }
}
