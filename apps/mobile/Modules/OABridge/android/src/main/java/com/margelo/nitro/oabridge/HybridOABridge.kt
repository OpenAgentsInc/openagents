package com.margelo.nitro.oabridge

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner
import com.margelo.nitro.core.Callback
import com.margelo.nitro.core.Promise
import com.margelo.nitro.core.callAndForget
import com.margelo.nitro.renderer.AndroidHost
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import java.lang.ref.WeakReference
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Activity host hooks implemented by `MainActivity` so `HybridOABridge` can launch
 * `ActivityResultLauncher` contracts (Photo Picker and QR Scanner) cleanly across
 * Activity lifecycle boundaries.
 */
interface OABridgeActivityHost {
  fun hostAppContext(): Context
  fun launchImagePicker()
  fun launchQrScanner()
}

class HybridOABridge : HybridOABridgeSpec() {
  companion object : HybridOABridgeSpec.Companion {
    private val mainHandler = Handler(Looper.getMainLooper())
    private val ioScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    @Volatile
    private var registeredAppContext: Context? = null

    @Volatile
    private var hostRef: WeakReference<OABridgeActivityHost>? = null

    @Volatile
    private var foregroundCallback: Callback<() -> Unit>? = null

    @Volatile
    private var backgroundCallback: Callback<() -> Unit>? = null

    private val lifecycleObserverInstalled = AtomicBoolean(false)
    private val wasInBackground = AtomicBoolean(false)

    private val pendingLock = Any()
    private var pendingImagePromise: Promise<String>? = null
    private var pendingQrPromise: Promise<String>? = null

    private val processLifecycleObserver = object : DefaultLifecycleObserver {
      override fun onStop(owner: LifecycleOwner) {
        wasInBackground.set(true)
        notifyBackground()
      }

      override fun onStart(owner: LifecycleOwner) {
        if (wasInBackground.compareAndSet(true, false)) {
          notifyForeground()
        }
      }
    }

    @JvmStatic
    fun attachHost(host: OABridgeActivityHost) {
      registeredAppContext = host.hostAppContext()
      hostRef = WeakReference(host)
      ensureProcessLifecycleObserver()
    }

    @JvmStatic
    fun detachHost(host: OABridgeActivityHost, isFinishing: Boolean) {
      if (hostRef?.get() === host) {
        hostRef = null
      }
      if (isFinishing) {
        val (img, qr) = synchronized(pendingLock) {
          val pair = pendingImagePromise to pendingQrPromise
          pendingImagePromise = null
          pendingQrPromise = null
          pair
        }
        img?.resolve("")
        qr?.resolve("")
      }
    }

    @JvmStatic
    fun notifyForeground() {
      foregroundCallback?.callAndForget()
    }

    @JvmStatic
    fun notifyBackground() {
      backgroundCallback?.callAndForget()
    }

    @JvmStatic
    fun onImagePicked(uri: Uri?) {
      val promise = synchronized(pendingLock) {
        val p = pendingImagePromise
        pendingImagePromise = null
        p
      } ?: return

      if (uri == null) {
        promise.resolve("")
        return
      }
      val ctx = appContext()
      if (ctx == null) {
        promise.resolve("")
        return
      }
      ioScope.launch {
        val json = runCatching { ImagePickerProcessor.processUriToJson(ctx, uri) }.getOrDefault("")
        promise.resolve(json)
      }
    }

    @JvmStatic
    fun onQrScanned(result: String?) {
      val promise = synchronized(pendingLock) {
        val p = pendingQrPromise
        pendingQrPromise = null
        p
      } ?: return
      promise.resolve(result?.trim().orEmpty())
    }

    private fun ensureProcessLifecycleObserver() {
      if (!lifecycleObserverInstalled.compareAndSet(false, true)) return
      val install = Runnable {
        runCatching {
          ProcessLifecycleOwner.get().lifecycle.addObserver(processLifecycleObserver)
        }.onFailure {
          lifecycleObserverInstalled.set(false)
        }
      }
      if (Looper.myLooper() == Looper.getMainLooper()) {
        install.run()
      } else {
        mainHandler.post(install)
      }
    }

    private fun appContext(): Context? {
      registeredAppContext?.let { return it }
      return runCatching { AndroidHost.context.applicationContext }.getOrNull()?.also {
        registeredAppContext = it
      }
    }

    override fun deviceName(): String {
      val model = Build.MODEL?.trim().orEmpty()
      return if (model.isEmpty()) "Android" else model
    }

    override fun getSecureItem(key: String): String? {
      val ctx = appContext() ?: return null
      return SecureStorageVault.get(ctx, key)
    }

    override fun setSecureItem(key: String, value: String) {
      val ctx = appContext() ?: return
      SecureStorageVault.set(ctx, key, value)
    }

    override fun deleteSecureItem(key: String) {
      val ctx = appContext() ?: return
      SecureStorageVault.delete(ctx, key)
    }

    override fun discoverLanHosts(timeoutMs: Double): Promise<String> {
      val ctx = appContext() ?: return Promise.resolved("[]")
      return Promise.async {
        runCatching { LanHostDiscovery.discoverJson(ctx, timeoutMs) }.getOrDefault("[]")
      }
    }

    override fun resolveReverseDns(ip: String): Promise<String> {
      val trimmed = ip.trim()
      if (trimmed.isEmpty()) return Promise.resolved("")
      return Promise.async {
        runCatching {
          val addr = java.net.InetAddress.getByName(trimmed)
          val host = addr.canonicalHostName?.trim()?.trimEnd('.') ?: ""
          if (host.isNotEmpty() && host != trimmed) host else ""
        }.getOrDefault("")
      }
    }

    override fun copyToClipboard(text: String) {
      val ctx = appContext() ?: return
      mainHandler.post {
        runCatching {
          val cm = ctx.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager ?: return@runCatching
          cm.setPrimaryClip(ClipData.newPlainText("OpenAgents", text))
        }
      }
    }

    override fun haptic(kind: String) {
      val ctx = appContext() ?: return
      val duration = when (kind) {
        "medium" -> 18L
        "success" -> 14L
        "warning", "error" -> 30L
        else -> 10L
      }
      try {
        val vibrator = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
          val vm = ctx.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager
          vm?.defaultVibrator
        } else {
          @Suppress("DEPRECATION")
          ctx.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
        }
        vibrator?.vibrate(VibrationEffect.createOneShot(duration, VibrationEffect.DEFAULT_AMPLITUDE))
      } catch (_: Throwable) {
        // Ignore missing VIBRATE permission on emulators.
      }
    }

    override fun openUrl(url: String) {
      val ctx = appContext() ?: return
      val trimmed = url.trim()
      val scheme = runCatching { Uri.parse(trimmed).scheme?.lowercase() }.getOrNull()
      if (scheme != "http" && scheme != "https" && scheme != "mailto") return
      try {
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse(trimmed))
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        ctx.startActivity(intent)
      } catch (_: Throwable) {
        // Ignore if no browser/handler available.
      }
    }

    override fun openInAppBrowser(url: String) {
      val trimmed = url.trim()
      val scheme = runCatching { Uri.parse(trimmed).scheme?.lowercase() }.getOrNull()
      if (scheme != "http" && scheme != "https") return
      val ctx = appContext() ?: return
      try {
        val extras = android.os.Bundle().apply {
          putBinder("android.support.customtabs.extra.SESSION", null)
          putInt("android.support.customtabs.extra.TOOLBAR_COLOR", 0xFF000000.toInt())
        }
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse(trimmed)).apply {
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
          putExtras(extras)
        }
        ctx.startActivity(intent)
      } catch (_: Throwable) {
        openUrl(trimmed)
      }
    }

    override fun setOnForeground(callback: Callback<() -> Unit>?) {
      foregroundCallback = callback
      if (callback != null) {
        ensureProcessLifecycleObserver()
      }
    }

    override fun setOnBackground(callback: Callback<() -> Unit>?) {
      backgroundCallback = callback
      if (callback != null) {
        ensureProcessLifecycleObserver()
      }
    }

    override fun pickImage(): Promise<String> {
      val host = hostRef?.get() ?: return Promise.resolved("")
      val promise = Promise<String>()
      val stale = synchronized(pendingLock) {
        val prev = pendingImagePromise
        pendingImagePromise = promise
        prev
      }
      stale?.resolve("")

      mainHandler.post {
        try {
          host.launchImagePicker()
        } catch (_: Throwable) {
          onImagePicked(null)
        }
      }
      return promise
    }

    override fun scanQrCode(): Promise<String> {
      val host = hostRef?.get() ?: return Promise.resolved("")
      val promise = Promise<String>()
      val stale = synchronized(pendingLock) {
        val prev = pendingQrPromise
        pendingQrPromise = promise
        prev
      }
      stale?.resolve("")

      mainHandler.post {
        try {
          host.launchQrScanner()
        } catch (_: Throwable) {
          onQrScanned("")
        }
      }
      return promise
    }

    private fun resolveSafeDocumentFile(relPath: String): java.io.File? {
      val ctx = appContext() ?: return null
      val clean = relPath.trim().replace('\\', '/')
      if (clean.isEmpty() || clean.startsWith("/") || clean.contains("..")) return null
      val root = ctx.filesDir.canonicalFile
      val target = java.io.File(root, clean).canonicalFile
      if (!target.path.startsWith(root.path + java.io.File.separator)) return null
      return target
    }

    override fun readDocumentFileSync(relPath: String): String? {
      val file = resolveSafeDocumentFile(relPath) ?: return null
      if (!file.exists() || !file.isFile) return null
      return runCatching { file.readText(Charsets.UTF_8) }.getOrNull()
    }

    override fun writeDocumentFile(relPath: String, content: String) {
      val file = resolveSafeDocumentFile(relPath) ?: return
      runCatching {
        file.parentFile?.mkdirs()
        val tmp = java.io.File(file.parentFile, "${file.name}.tmp")
        tmp.writeText(content, Charsets.UTF_8)
        if (!tmp.renameTo(file)) {
          file.writeText(content, Charsets.UTF_8)
          tmp.delete()
        }
      }
    }
  }
}
