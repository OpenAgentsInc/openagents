package com.margelo.nitro.psi.uikit

import android.annotation.SuppressLint
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.graphics.Color
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import com.margelo.nitro.core.Callback
import com.margelo.nitro.core.callAndForget
import com.margelo.nitro.renderer.AndroidHost
import com.margelo.nitro.renderer.NativeView
import com.margelo.nitro.renderer.ViewOperations
import com.margelo.nitro.renderer.ViewState
import java.util.Locale
import org.json.JSONObject

class HybridWebView
private constructor(
  private val webView: WebView,
  override val nativeState: ViewState,
) : HybridWebViewSpec(), NativeView, ViewOperations by nativeState {
  private val mainHandler = Handler(Looper.getMainLooper())
  private var dirtySource = false
  private var loadedOrigin: String? = null
  private var onMessageListener: Callback<(data: String) -> Unit>? = null
  private var onLoadEndListener: Callback<(url: String) -> Unit>? = null
  private var onLoadErrorListener: Callback<(status: Double, description: String) -> Unit>? = null
  private var onTerminateListener: Callback<() -> Unit>? = null

  override var source: WebViewSource? = null
    set(value) {
      if (field == value) return
      field = value
      dirtySource = true
    }

  override var allowedURLs: Array<String> = emptyArray()
    set(value) {
      field = value
      allowedKeys = value.mapNotNull(::allowedDocumentKey).toSet()
    }

  private var allowedKeys: Set<String> = emptySet()

  override var opensLinksExternally: Boolean = false

  override var javaScriptEnabled: Boolean = true
    @SuppressLint("SetJavaScriptEnabled")
    set(value) {
      field = value
      webView.settings.javaScriptEnabled = value
    }

  override var ephemeral: Boolean = false
  override var nested: Boolean = false

  override var scrollEnabled: Boolean = true
    set(value) {
      field = value
      webView.isVerticalScrollBarEnabled = value && !nested
      webView.isHorizontalScrollBarEnabled = value && !nested
    }

  override var injectedScript: String = ""

  override var mediaPlaybackRequiresUserAction: Boolean = true
    set(value) {
      field = value
      webView.settings.mediaPlaybackRequiresUserGesture = value
    }

  override fun afterUpdate() {
    nativeState.afterUpdate()
    if (!dirtySource) return
    dirtySource = false
    val src = source ?: return
    val html = src.html
    val url = src.url
    when {
      html != null -> {
        val rawBase = src.baseURL
        val parsedBase = rawBase?.let { runCatching { Uri.parse(it) }.getOrNull() }
        val safeBase = when {
          parsedBase != null && httpsOriginKey(parsedBase) != null -> {
            loadedOrigin = httpsOriginKey(parsedBase)
            rawBase
          }
          parsedBase != null && isAboutBlank(parsedBase) -> {
            loadedOrigin = null
            "about:blank"
          }
          else -> {
            loadedOrigin = null
            "about:blank"
          }
        }
        webView.loadDataWithBaseURL(safeBase, html, "text/html", "UTF-8", null)
      }
      url != null -> {
        val parsed = runCatching { Uri.parse(url) }.getOrNull()
        loadedOrigin = parsed?.let(::httpsOriginKey)
        if (parsed == null || !isAllowedTopFrameUri(parsed, hasUserGesture = false)) {
          onLoadErrorListener?.callAndForget(0.0, "Blocked disallowed URL")
          return
        }
        webView.loadUrl(url)
      }
      else -> {
        loadedOrigin = null
        webView.loadUrl("about:blank")
      }
    }
  }

  override fun postToPage(json: String) {
    mainHandler.post {
      val quoted = JSONObject.quote(json)
      val script =
        "(function(){try{window.dispatchEvent(new MessageEvent('message',{data:JSON.parse($quoted)}));}catch(e){}})();"
      webView.evaluateJavascript(script, null)
    }
  }

  override fun runScript(source: String) {
    mainHandler.post {
      webView.evaluateJavascript(source, null)
    }
  }

  override fun setOnMessage(listener: Callback<(data: String) -> Unit>?) {
    onMessageListener = listener
  }

  override fun setOnLoadEnd(listener: Callback<(url: String) -> Unit>?) {
    onLoadEndListener = listener
  }

  override fun setOnLoadError(listener: Callback<(status: Double, description: String) -> Unit>?) {
    onLoadErrorListener = listener
  }

  override fun setOnTerminate(listener: Callback<() -> Unit>?) {
    onTerminateListener = listener
  }

  private inner class Bridge {
    @JavascriptInterface
    fun postMessage(data: String) {
      mainHandler.post { onMessageListener?.callAndForget(data) }
    }
  }

  private fun isAllowedTopFrameUri(uri: Uri, hasUserGesture: Boolean): Boolean {
    if (isAboutBlank(uri)) return true
    if (isSafeDataUri(uri)) {
      return !hasUserGesture || allowedKeys.contains(documentKey(uri.toString()))
    }
    val origin = httpsOriginKey(uri) ?: return false
    if (allowedURLs.isNotEmpty()) {
      return allowedKeys.contains(documentKey(uri.toString()))
    }
    val expected = loadedOrigin ?: return false
    return origin == expected
  }

  private fun openExternally(uri: Uri?) {
    if (!opensLinksExternally || uri == null) return
    val scheme = uri.scheme?.lowercase(Locale.ROOT) ?: return
    if (scheme !in EXTERNAL_ALLOWED_SCHEMES) return
    runCatching {
      val intent = Intent(Intent.ACTION_VIEW, uri).apply {
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      webView.context.startActivity(intent)
    }
  }

  @SuppressLint("SetJavaScriptEnabled")
  private fun configureWebView() {
    val isDebuggable =
      (webView.context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0
    WebView.setWebContentsDebuggingEnabled(isDebuggable)

    webView.setBackgroundColor(Color.TRANSPARENT)
    webView.settings.apply {
      javaScriptEnabled = this@HybridWebView.javaScriptEnabled
      domStorageEnabled = true
      mediaPlaybackRequiresUserGesture = this@HybridWebView.mediaPlaybackRequiresUserAction
      mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
      setSupportMultipleWindows(false)
      allowFileAccess = false
      allowContentAccess = false
    }
    webView.addJavascriptInterface(Bridge(), "ReactNativeWebView")
    webView.webViewClient = object : WebViewClient() {
      override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
        val uri = request.url ?: return true
        if (!request.isForMainFrame) {
          val scheme = uri.scheme?.lowercase(Locale.ROOT)
          return scheme != null && scheme in BLOCKED_SUBFRAME_SCHEMES
        }
        if (isAllowedTopFrameUri(uri, hasUserGesture = request.hasGesture())) {
          return false
        }
        if (request.hasGesture()) {
          openExternally(uri)
        }
        return true
      }

      override fun onPageFinished(view: WebView, url: String?) {
        if (injectedScript.isNotEmpty()) {
          view.evaluateJavascript(injectedScript, null)
        }
        onLoadEndListener?.callAndForget(url ?: "")
      }

      override fun onReceivedError(
        view: WebView,
        request: WebResourceRequest,
        error: WebResourceError,
      ) {
        if (request.isForMainFrame) {
          onLoadErrorListener?.callAndForget(0.0, error.description?.toString() ?: "Load failed")
        }
      }

      override fun onReceivedHttpError(
        view: WebView,
        request: WebResourceRequest,
        errorResponse: WebResourceResponse,
      ) {
        if (request.isForMainFrame) {
          onLoadErrorListener?.callAndForget(
            errorResponse.statusCode.toDouble(),
            errorResponse.reasonPhrase ?: "HTTP ${errorResponse.statusCode}",
          )
        }
      }

      override fun onRenderProcessGone(
        view: WebView,
        detail: RenderProcessGoneDetail,
      ): Boolean {
        mainHandler.post { onTerminateListener?.callAndForget() }
        return true
      }
    }
  }

  init {
    nativeState.bind(this)
    configureWebView()
  }

  companion object : HybridWebViewSpec.Companion {
    private val EXTERNAL_ALLOWED_SCHEMES = setOf("https", "http", "mailto")
    private val BLOCKED_SUBFRAME_SCHEMES = setOf("file", "javascript", "vbscript", "content", "intent")
    private val SAFE_DATA_PREFIXES = listOf(
      "data:text/html",
      "data:application/pdf",
      "data:image/png",
      "data:image/jpeg",
      "data:image/webp",
      "data:image/gif",
    )

    private fun isAboutBlank(uri: Uri): Boolean =
      uri.toString().equals("about:blank", ignoreCase = true)

    private fun isSafeDataUri(uri: Uri): Boolean {
      val lower = uri.toString().lowercase(Locale.ROOT)
      return SAFE_DATA_PREFIXES.any { prefix ->
        lower.startsWith("$prefix,") || lower.startsWith("$prefix;")
      }
    }

    private fun httpsOriginKey(uri: Uri): String? {
      if (!uri.scheme.equals("https", ignoreCase = true)) return null
      val host = uri.host?.lowercase(Locale.ROOT)?.takeIf { it.isNotEmpty() } ?: return null
      val port = if (uri.port > 0) uri.port else 443
      return "https://$host:$port"
    }

    private fun documentKey(raw: String): String =
      raw.substringBefore('#').trimEnd('/')

    private fun allowedDocumentKey(raw: String): String? {
      val uri = runCatching { Uri.parse(raw) }.getOrNull() ?: return null
      return if (isAboutBlank(uri) || isSafeDataUri(uri) || httpsOriginKey(uri) != null) {
        documentKey(raw)
      } else {
        null
      }
    }

    override fun constructor(): HybridWebView {
      val webView = WebView(AndroidHost.context)
      return HybridWebView(webView, ViewState(webView))
    }
  }
}
