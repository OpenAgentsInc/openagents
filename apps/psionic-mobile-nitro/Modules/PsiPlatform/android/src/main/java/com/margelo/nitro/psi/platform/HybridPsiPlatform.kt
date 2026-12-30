package com.margelo.nitro.psi.platform

import android.Manifest
import android.app.Activity
import android.app.Application
import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.os.Trace
import android.provider.Settings
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.security.keystore.StrongBoxUnavailableException
import android.util.Base64
import android.util.Log
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.app.ActivityCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.google.android.gms.tasks.Task
import com.google.android.play.core.appupdate.AppUpdateManagerFactory
import com.google.android.play.core.install.model.UpdateAvailability
import com.google.android.play.core.review.ReviewManagerFactory
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging
import com.margelo.nitro.core.ArrayBuffer
import com.margelo.nitro.core.Callback
import com.margelo.nitro.core.Promise
import com.margelo.nitro.core.callAndForget
import com.margelo.nitro.renderer.AndroidHost
import java.io.File
import java.io.IOException
import java.math.BigInteger
import java.net.URI
import java.nio.ByteBuffer
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.MessageDigest
import java.security.PrivateKey
import java.security.ProviderException
import java.security.SecureRandom
import java.security.Signature
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.zip.GZIPInputStream
import java.util.zip.GZIPOutputStream
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.suspendCancellableCoroutine
import okhttp3.Call
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okio.BufferedSink
import okio.source
import org.json.JSONObject

class HybridPsiPlatform : HybridPsiPlatformSpec() {
  private val random = SecureRandom()

  init {
    AndroidDeviceSignals.ensureInitialized()
  }

  override fun markStartupPhase(phase: String) {
    Trace.beginSection(phase)
    Trace.endSection()
    Log.i(STARTUP_TAG, "phase=$phase t=${SystemClock.elapsedRealtime()}")
  }

  override fun markLiveThreadShellSubmitted() {
    Trace.beginSection("Live thread shell submitted")
    Trace.endSection()
    Log.i(STARTUP_TAG, "phase=Live thread shell submitted t=${SystemClock.elapsedRealtime()}")
  }

  override fun takePrefetchedGetSync(url: String): PrefetchedHttpResponse? =
    AndroidStartupPrefetch.takeIfReady(url)

  override fun takePrefetchedGet(url: String): Promise<PrefetchedHttpResponse?> =
    Promise.async { AndroidStartupPrefetch.take(url) }

  override fun randomBytes(length: Double): ArrayBuffer {
    val count = length.toInt()
    if (count < 0) throw IllegalArgumentException("Invalid randomBytes length $length")
    val bytes = ByteArray(count)
    if (count > 0) random.nextBytes(bytes)
    return ArrayBuffer.copy(ByteBuffer.wrap(bytes))
  }

  override fun digest(algorithm: String, data: ArrayBuffer): ArrayBuffer {
    if (algorithm !in DIGESTS) throw IllegalArgumentException("Unsupported digest algorithm $algorithm")
    val output = MessageDigest.getInstance(algorithm).digest(data.toByteArray())
    return ArrayBuffer.copy(ByteBuffer.wrap(output))
  }

  override fun getSecureItem(key: String): String? = AndroidSecureStore.get(key)

  override fun setSecureItem(key: String, value: String) = AndroidSecureStore.set(key, value)

  override fun removeSecureItem(key: String) = AndroidSecureStore.remove(key)

  // Non-extractable AndroidKeyStore P-256 DPoP keys.
  override fun generateDpopKey(keyId: String): ArrayBuffer {
    val publicPoint = AndroidDpopKeyStore.generateKey(keyId)
    return ArrayBuffer.copy(ByteBuffer.wrap(publicPoint))
  }

  override fun getDpopPublicKey(keyId: String): ArrayBuffer? {
    val publicPoint = AndroidDpopKeyStore.getPublicKey(keyId) ?: return null
    return ArrayBuffer.copy(ByteBuffer.wrap(publicPoint))
  }

  override fun dpopKeyMatches(keyId: String, publicKey: ArrayBuffer): Boolean {
    val stored = AndroidDpopKeyStore.getPublicKey(keyId) ?: return false
    val candidate = publicKey.toByteArray()
    return stored.size == 65 && candidate.size == 65 && MessageDigest.isEqual(stored, candidate)
  }

  override fun signDpop(keyId: String, signingInput: ArrayBuffer): ArrayBuffer {
    val signature = AndroidDpopKeyStore.sign(keyId, signingInput.toByteArray())
    return ArrayBuffer.copy(ByteBuffer.wrap(signature))
  }

  override fun deleteDpopKey(keyId: String) {
    AndroidDpopKeyStore.deleteKey(keyId)
  }

  override fun readCacheFile(path: String): Promise<String?> =
    Promise.async {
      val file = cacheFile(path)
      if (!file.isFile) null else readText(file)
    }

  override fun writeCacheFile(path: String, contents: String): Promise<Unit> =
    writeCacheData(path) { it.writeText(contents, Charsets.UTF_8) }

  override fun writeCompressedCacheFile(path: String, contents: String): Promise<Unit> =
    writeCacheData(path) { file ->
      GZIPOutputStream(file.outputStream()).use { it.write(contents.toByteArray()) }
    }

  override fun writeCacheFileBytes(path: String, contents: ArrayBuffer): Promise<Unit> {
    val bytes = contents.toByteArray()
    return writeCacheData(path) { it.writeBytes(bytes) }
  }

  // Durable Documents/filesDir helpers.
  override fun readDocumentFile(name: String): Promise<String?> =
    Promise.async {
      val file = documentFile(name)
      if (!file.isFile) null else file.readText(Charsets.UTF_8)
    }

  override fun readDocumentFileSync(name: String): String? =
    runCatching { documentFile(name).takeIf(File::isFile)?.readText(Charsets.UTF_8) }.getOrNull()

  override fun writeDocumentFile(name: String, contents: String): Promise<Unit> =
    writeFileAtomically({ documentFile(name) }) { it.writeText(contents, Charsets.UTF_8) }

  override fun deleteDocumentFile(name: String): Promise<Unit> =
    Promise.async {
      val file = documentFile(name)
      if (file.exists()) file.deleteRecursively()
    }

  private fun writeCacheData(path: String, write: (File) -> Unit): Promise<Unit> =
    writeFileAtomically({ cacheFile(path) }, write)

  private fun writeFileAtomically(target: () -> File, write: (File) -> Unit): Promise<Unit> =
    Promise.async {
      val file = target()
      file.parentFile?.mkdirs()
      val temp = File(file.parentFile, "${file.name}.tmp.${System.nanoTime()}")
      try {
        write(temp)
        if (!temp.renameTo(file)) {
          temp.copyTo(file, overwrite = true)
          temp.delete()
        }
      } catch (error: Throwable) {
        temp.delete()
        throw error
      }
    }

  override fun removeCacheFiles(path: String): Promise<Unit> =
    Promise.async {
      val file = cacheFile(path)
      if (file.exists()) file.deleteRecursively()
    }

  override fun readCacheFileSync(path: String): String? =
    runCatching { cacheFile(path).takeIf(File::isFile)?.readText(Charsets.UTF_8) }.getOrNull()

  override fun copyCacheFile(path: String, destination: String): Promise<String> =
    Promise.async {
      val copy = cacheFile(path).copyTo(cacheFile(destination))
      Uri.fromFile(copy).toString()
    }

  override fun readCacheFileBytes(path: String): Promise<ArrayBuffer> =
    Promise.async {
      val bytes = cacheFile(path).readBytes()
      ArrayBuffer.copy(ByteBuffer.wrap(bytes))
    }

  override fun cacheFilesSize(path: String): Promise<Double> =
    Promise.async {
      val file = cacheFile(path)
      if (!file.exists()) 0.0 else totalSize(file).toDouble()
    }

  override fun uploadCacheFile(
    id: String,
    url: String,
    path: String,
    contentType: String,
    onProgress: Callback<(fraction: Double) -> Unit>,
  ): Promise<Double> =
    Promise.async {
      val file = cacheFile(path)
      val total = file.length().coerceAtLeast(1L)
      val body = object : RequestBody() {
        override fun contentType() = contentType.toMediaTypeOrNull()
        override fun contentLength() = file.length()
        override fun writeTo(sink: BufferedSink) {
          var sent = 0L
          file.source().use { source ->
            val buffer = okio.Buffer()
            while (true) {
              val read = source.read(buffer, 16_384L)
              if (read == -1L) break
              sink.write(buffer, read)
              sent += read
              onProgress.callAndForget((sent.toDouble() / total.toDouble()).coerceIn(0.0, 1.0))
            }
          }
        }
      }
      val request = Request.Builder().url(url).post(body).build()
      val call = uploadClient.newCall(request)
      activeUploads[id] = call
      try {
        call.execute().use { response -> response.code.toDouble() }
      } finally {
        activeUploads.remove(id, call)
      }
    }

  override fun cancelUpload(id: String) {
    activeUploads.remove(id)?.cancel()
  }

  override fun appVersion(): String {
    val context = AndroidHost.context
    val info = context.packageManager.getPackageInfo(context.packageName, 0)
    val version = info.versionName ?: "0.0.0"
    val code = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) info.longVersionCode else @Suppress("DEPRECATION") info.versionCode.toLong()
    return "$version ($code)"
  }

  override fun getAppState(): String = AndroidDeviceSignals.appState

  override fun getLastBackgroundDurationMs(): Double? = AndroidDeviceSignals.lastBackgroundDurationMs

  override fun setAppStateListener(listener: Callback<(state: String) -> Unit>?) {
    AndroidDeviceSignals.appStateListener = listener
  }

  override fun getNetworkPath(): NetworkPath = AndroidDeviceSignals.networkPath

  override fun setNetworkPathListener(listener: Callback<(path: NetworkPath) -> Unit>?) {
    AndroidDeviceSignals.networkPathListener = listener
  }

  override fun openURL(url: String): Promise<Boolean> =
    Promise.async {
      try {
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url)).apply {
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        AndroidHost.context.startActivity(intent)
        true
      } catch (_: Throwable) {
        false
      }
    }

  override fun openAppSettings() {
    mainHandler.post {
      try {
        val context = AndroidHost.context
        val intent = Intent(
          Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
          Uri.fromParts("package", context.packageName, null),
        ).apply {
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        context.startActivity(intent)
      } catch (_: Throwable) {}
    }
  }

  override fun requestReview(): Promise<Unit> =
    Promise.async {
      val activity = runCatching { AndroidHost.activity }.getOrNull() ?: return@async
      val manager = ReviewManagerFactory.create(activity)
      val review = manager.requestReviewFlow().await()
      manager.launchReviewFlow(activity, review).await()
      Unit
    }

  override fun readPlayStoreUpdate(): Promise<Double?> =
    Promise.async {
      val info = AppUpdateManagerFactory.create(AndroidHost.context).appUpdateInfo.await()
      if (info.updateAvailability() != UpdateAvailability.UPDATE_AVAILABLE) return@async null
      info.availableVersionCode().toDouble()
    }

  private suspend fun <T> Task<T>.await(): T =
    suspendCancellableCoroutine { cont ->
      addOnSuccessListener { if (cont.isActive) cont.resume(it) }
      addOnFailureListener { if (cont.isActive) cont.resumeWithException(it) }
    }

  override fun copyText(text: String) {
    mainHandler.post {
      val manager = AndroidHost.context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
      manager?.setPrimaryClip(ClipData.newPlainText("Psionic Code", text))
    }
  }

  override fun pastedText(): Promise<String?> =
    Promise.async {
      val manager = AndroidHost.context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
      val clip = manager?.primaryClip
      if (clip != null && clip.itemCount > 0) clip.getItemAt(0).coerceToText(AndroidHost.context)?.toString() else null
    }

  override fun getAppBuild(): AppBuild {
    val context = AndroidHost.context
    val version = try {
      context.packageManager.getPackageInfo(context.packageName, 0).versionName ?: ""
    } catch (_: Throwable) {
      ""
    }
    return AppBuild(
      bundleId = context.packageName,
      version = version,
      systemVersion = Build.VERSION.SDK_INT.toString(),
      deviceName = Build.MODEL ?: "Android device",
      apsEnvironment = "",
    )
  }

  override fun setOpenURLListener(listener: Callback<(url: String) -> Unit>?) {
    AndroidAppEvents.setOpenURLListener(listener)
  }

  override fun getNotificationPermission(): Promise<String> =
    Promise.resolved(currentNotificationPermission())

  override fun requestNotificationPermission(): Promise<String> =
    Promise.async {
      val current = currentNotificationPermission()
      if (current == "granted" || Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
        return@async current
      }
      suspendCancellableCoroutine { cont ->
        mainHandler.post {
          val activity = runCatching { AndroidHost.activity }.getOrNull()
          if (activity == null) {
            if (cont.isActive) cont.resume(currentNotificationPermission())
            return@post
          }
          AndroidHost.context
            .getSharedPreferences(PERMS_PREFS, Context.MODE_PRIVATE)
            .edit()
            .putBoolean(KEY_ASKED_NOTIF, true)
            .apply()
          val key = "psi_platform_notif_${requestSeq.incrementAndGet()}"
          val launcher = activity.activityResultRegistry.register(
            key,
            ActivityResultContracts.RequestPermission(),
          ) {
            if (cont.isActive) cont.resume(currentNotificationPermission())
          }
          cont.invokeOnCancellation { mainHandler.post { launcher.unregister() } }
          launcher.launch(Manifest.permission.POST_NOTIFICATIONS)
        }
      }
    }

  override fun registerForPushNotifications(): Promise<String> =
    Promise.async {
      cachedPushToken?.takeIf { it.isNotEmpty() }?.let { return@async it }
      val context = AndroidHost.context.applicationContext
      val hasFirebase = runCatching {
        FirebaseApp.getApps(context).isNotEmpty() || FirebaseApp.initializeApp(context) != null
      }.getOrDefault(false)
      if (!hasFirebase) {
        throw IllegalStateException(
          "Firebase Messaging is not configured in this build (missing google-services.json)",
        )
      }
      suspendCancellableCoroutine { cont ->
        try {
          FirebaseMessaging.getInstance().token
            .addOnSuccessListener { token ->
              if (!token.isNullOrEmpty()) {
                cachedPushToken = token
                if (cont.isActive) cont.resume(token)
              } else if (cont.isActive) {
                cont.resumeWithException(IllegalStateException("FCM returned an empty token"))
              }
            }
            .addOnFailureListener { error ->
              if (cont.isActive) cont.resumeWithException(error)
            }
        } catch (error: Throwable) {
          if (cont.isActive) cont.resumeWithException(error)
        }
      }
    }

  override fun setNotificationResponseListener(listener: Callback<(body: String) -> Unit>?) {
    AndroidAppEvents.setNotificationResponseListener(listener)
  }

  override fun setForegroundSuppressedDeepLink(deepLink: String?) {
    AndroidAppEvents.setForegroundSuppressedDeepLink(deepLink)
    PsiAgentNotifications.setThreadOnScreen(deepLink)
  }

  private fun currentNotificationPermission(): String {
    val context = AndroidHost.context
    val notificationsEnabled = NotificationManagerCompat.from(context).areNotificationsEnabled()
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
      return if (notificationsEnabled) "granted" else "denied"
    }
    if (ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) ==
      PackageManager.PERMISSION_GRANTED
    ) {
      return if (notificationsEnabled) "granted" else "denied"
    }
    val prefs = context.getSharedPreferences(PERMS_PREFS, Context.MODE_PRIVATE)
    val askedBefore = prefs.getBoolean(KEY_ASKED_NOTIF, false)
    if (!askedBefore) return "undetermined"
    val activity = runCatching { AndroidHost.activity }.getOrNull()
    val rationale = activity != null &&
      ActivityCompat.shouldShowRequestPermissionRationale(activity, Manifest.permission.POST_NOTIFICATIONS)
    return if (rationale) "undetermined" else "denied"
  }

  override fun setAccelerometerListener(
    listener: Callback<(x: Double, y: Double, z: Double, timestampMs: Double) -> Unit>?,
  ) {
    AndroidAccelerometerSignal.setListener(listener)
  }

  override fun isSystemColorsAvailable(): Boolean = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S

  override fun getSystemColorPalettesJson(): String {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return ""
    val ctx = AndroidHost.context
    fun hex(resId: Int): String = String.format("#%06X", 0xFFFFFF and ctx.getColor(resId))
    fun toneObj(dark: Boolean): String {
      val primary = hex(if (dark) android.R.color.system_accent1_200 else android.R.color.system_accent1_600)
      val onPrimary = hex(if (dark) android.R.color.system_accent1_800 else android.R.color.system_accent1_0)
      val primaryContainer = hex(if (dark) android.R.color.system_accent1_700 else android.R.color.system_accent1_100)
      val onPrimaryContainer = hex(if (dark) android.R.color.system_accent1_100 else android.R.color.system_accent1_900)
      val inversePrimary = hex(if (dark) android.R.color.system_accent1_600 else android.R.color.system_accent1_200)
      val secondaryContainer = hex(if (dark) android.R.color.system_accent2_700 else android.R.color.system_accent2_100)
      val onSecondaryContainer = hex(if (dark) android.R.color.system_accent2_100 else android.R.color.system_accent2_900)
      val tertiary = hex(if (dark) android.R.color.system_accent3_200 else android.R.color.system_accent3_600)
      val tertiaryContainer = hex(if (dark) android.R.color.system_accent3_700 else android.R.color.system_accent3_100)
      val onTertiaryContainer = hex(if (dark) android.R.color.system_accent3_100 else android.R.color.system_accent3_900)
      val surface = hex(if (dark) android.R.color.system_neutral1_900 else android.R.color.system_neutral1_10)
      val onSurface = hex(if (dark) android.R.color.system_neutral1_100 else android.R.color.system_neutral1_900)
      val onSurfaceVariant = hex(if (dark) android.R.color.system_neutral2_200 else android.R.color.system_neutral2_700)
      val surfaceContainer = hex(if (dark) android.R.color.system_neutral1_800 else android.R.color.system_neutral1_50)
      val surfaceContainerHigh = hex(if (dark) android.R.color.system_neutral1_700 else android.R.color.system_neutral1_100)
      val surfaceContainerHighest = hex(if (dark) android.R.color.system_neutral1_700 else android.R.color.system_neutral1_200)
      val surfaceContainerLow = hex(if (dark) android.R.color.system_neutral1_900 else android.R.color.system_neutral1_50)
      val surfaceContainerLowest = hex(if (dark) android.R.color.system_neutral1_1000 else android.R.color.system_neutral1_0)
      val errorContainer = if (dark) "#93000A" else "#FFDAD6"
      val onErrorContainer = if (dark) "#FFDAD6" else "#410002"
      val outline = hex(if (dark) android.R.color.system_neutral2_400 else android.R.color.system_neutral2_500)
      val outlineVariant = hex(if (dark) android.R.color.system_neutral2_700 else android.R.color.system_neutral2_200)
      val scrim = "#000000"
      return "{" +
        "\"primary\":\"$primary\"," +
        "\"onPrimary\":\"$onPrimary\"," +
        "\"primaryContainer\":\"$primaryContainer\"," +
        "\"onPrimaryContainer\":\"$onPrimaryContainer\"," +
        "\"inversePrimary\":\"$inversePrimary\"," +
        "\"secondaryContainer\":\"$secondaryContainer\"," +
        "\"onSecondaryContainer\":\"$onSecondaryContainer\"," +
        "\"tertiary\":\"$tertiary\"," +
        "\"tertiaryContainer\":\"$tertiaryContainer\"," +
        "\"onTertiaryContainer\":\"$onTertiaryContainer\"," +
        "\"surface\":\"$surface\"," +
        "\"onSurface\":\"$onSurface\"," +
        "\"onSurfaceVariant\":\"$onSurfaceVariant\"," +
        "\"surfaceContainer\":\"$surfaceContainer\"," +
        "\"surfaceContainerHigh\":\"$surfaceContainerHigh\"," +
        "\"surfaceContainerHighest\":\"$surfaceContainerHighest\"," +
        "\"surfaceContainerLow\":\"$surfaceContainerLow\"," +
        "\"surfaceContainerLowest\":\"$surfaceContainerLowest\"," +
        "\"errorContainer\":\"$errorContainer\"," +
        "\"onErrorContainer\":\"$onErrorContainer\"," +
        "\"outline\":\"$outline\"," +
        "\"outlineVariant\":\"$outlineVariant\"," +
        "\"scrim\":\"$scrim\"" +
        "}"
    }
    return "{\"light\":${toneObj(false)},\"dark\":${toneObj(true)}}"
  }

  override fun deviceManufacturer(): String = Build.MANUFACTURER ?: ""

  override fun registerFontAsset(assetName: String): Boolean = assetName.isNotEmpty()

  override fun setWidgetSnapshot(kind: String, json: String, expiryTimestampsMs: DoubleArray) {
    PsiAndroidWidgetStore.setWidgetSnapshot(AndroidHost.context, kind, json, expiryTimestampsMs)
  }

  override fun hasInstalledWidget(kind: String): Promise<Boolean> =
    Promise.async { PsiAndroidWidgetStore.hasInstalledWidget(AndroidHost.context, kind) }

  override fun areLiveActivitiesEnabled(): Boolean =
    NotificationManagerCompat.from(AndroidHost.context).areNotificationsEnabled()

  override fun startAgentLiveActivity(propsJson: String, staleDateMs: Double): Promise<String?> =
    Promise.resolved(null)

  override fun updateAgentLiveActivity(
    activityId: String,
    propsJson: String,
    staleDateMs: Double,
  ): Promise<Unit> = Promise.resolved(Unit)

  override fun endAllAgentLiveActivities(): Promise<Unit> = Promise.resolved(Unit)

  override fun dismissEndedAgentLiveActivities() {}

  override fun getActiveAgentLiveActivityIds(): Array<String> = emptyArray()

  override fun getAgentLiveActivityPushToken(activityId: String): String? = null

  override fun setLiveActivityPushTokenListener(
    listener: Callback<(activityId: String, pushToken: String) -> Unit>?,
  ) {}

  override fun configureAndroidAgentNotifications(
    deviceId: String,
    userId: String,
    scheme: String,
    ongoingEnabled: Boolean,
  ) {
    PsiAgentNotifications.configure(AndroidHost.context, deviceId, userId, scheme, ongoingEnabled)
  }

  override fun clearAndroidAgentNotifications() {
    PsiAgentNotifications.clear(AndroidHost.context)
  }

  override fun openAndroidLiveUpdateSettings(): Boolean =
    PsiAgentNotifications.openLiveUpdateSettings(AndroidHost.context)

  override fun getIncomingSharePayloads(): Array<IncomingSharePayload> =
    PsiAndroidIncomingShareStore.getPayloads(AndroidHost.context)

  override fun clearIncomingSharePayloads() {
    PsiAndroidIncomingShareStore.clearPayloads(AndroidHost.context)
  }

  override fun setIncomingShareListener(listener: Callback<() -> Unit>?) {
    PsiAndroidIncomingShareStore.setListener(listener)
  }

  override fun removeFileAtUri(uri: String): Promise<Unit> =
    Promise.async {
      PsiAndroidIncomingShareStore.removeOwnedFile(AndroidHost.context, uri)
    }

  override fun setAppShortcuts(items: Array<AppShortcutItem>) {
    PsiAndroidAppShortcutsStore.setShortcuts(AndroidHost.context, items)
  }

  override fun setAppShortcutListener(listener: Callback<(href: String) -> Unit>?) {
    PsiAndroidAppShortcutsStore.setListener(listener)
  }

  // Android has no App Intents catalog; widget actions still reach JS through the listener.
  override fun setIntentCatalog(json: String) {}

  override fun setIntentListener(listener: Callback<(envelopeJson: String) -> Unit>?) {
    PsiAndroidIntentStore.setListener(listener)
  }

  // Widget actions open the app and nothing waits for a reply, but a failure still needs a word.
  override fun resolveIntent(id: String, replyJson: String) {
    val reply = runCatching { JSONObject(replyJson) }.getOrNull() ?: return
    if (reply.optBoolean("ok", true)) return
    val message = reply.optString("message").takeIf { it.isNotBlank() } ?: return
    mainHandler.post { Toast.makeText(AndroidHost.context, message, Toast.LENGTH_LONG).show() }
  }

  override fun readHomeWidgetEdits(): String =
    PsiAndroidHomeWidgetEdits.read(AndroidHost.context).toString()

  override fun removeHomeWidgetEdits(keys: Array<String>, revs: DoubleArray) {
    PsiAndroidHomeWidgetEdits.update(AndroidHost.context) { edits ->
      keys.forEachIndexed { index, key ->
        val stored = edits.optJSONObject(key)?.optDouble("rev", 0.0) ?: return@forEachIndexed
        if (stored == revs.getOrNull(index)) edits.remove(key)
      }
    }
  }

  override fun requestPinHomeWidget(key: String): Boolean {
    val context = AndroidHost.context
    val manager = AppWidgetManager.getInstance(context)
    if (!manager.isRequestPinAppWidgetSupported) return false
    // The app module owns the provider and receiver; this module only knows their names.
    val provider = ComponentName(context.packageName, "${context.packageName}.HomeWidgetProvider")
    val pinned = Intent()
      .setClassName(context, "${context.packageName}.HomeWidgetPinnedReceiver")
      .putExtra(EXTRA_PINNED_WIDGET_KEY, key)
    // Mutable so the launcher can add the new widget's id; explicit, so only our receiver gets it.
    val callback = PendingIntent.getBroadcast(
      context,
      // Unique per request, so a second pin can't replace the first one's widget key.
      requestSeq.incrementAndGet(),
      pinned,
      PendingIntent.FLAG_UPDATE_CURRENT or
        (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0),
    )
    return manager.requestPinAppWidget(provider, null, callback)
  }

  companion object : HybridPsiPlatformSpec.Companion {
    const val EXTRA_NOTIFICATION_BODY = "com.openagents.psioniccode.NOTIFICATION_BODY"
    const val EXTRA_SHORTCUT_HREF = PsiAndroidAppShortcutsStore.EXTRA_SHORTCUT_HREF
    const val EXTRA_PINNED_WIDGET_KEY = "com.openagents.psioniccode.PINNED_WIDGET_KEY"
    private const val STARTUP_TAG = "PsiStartup"
    private const val PERMS_PREFS = "com.openagents.psioniccode.permissions"
    private const val KEY_ASKED_NOTIF = "asked_post_notifications"
    private val DIGESTS = setOf("MD5", "SHA-1", "SHA-256", "SHA-384", "SHA-512")
    private val mainHandler = Handler(Looper.getMainLooper())
    private val uploadClient = OkHttpClient()
    private val activeUploads = ConcurrentHashMap<String, Call>()
    private val requestSeq = AtomicInteger(0)
    @Volatile private var cachedPushToken: String? = null

    fun startStartupPrefetch(appContext: Context) {
      AndroidStartupPrefetch.start(appContext.applicationContext)
    }

    fun handleOpenURL(url: String) {
      AndroidAppEvents.emitURL(url)
    }

    fun handleNotificationResponse(bodyJson: String) {
      AndroidAppEvents.emitNotificationResponse(bodyJson)
    }

    fun handleIncomingShareIntent(context: Context, intent: Intent): Boolean =
      PsiAndroidIncomingShareStore.handleIntent(context, intent)

    fun handleAppShortcut(href: String) {
      PsiAndroidAppShortcutsStore.emitShortcut(href)
    }

    /** A Home Screen widget action for JS, such as `{ action: "sendMessage", … }`. */
    fun handleWidgetAction(requestJson: String) {
      PsiAndroidIntentStore.emit(requestJson)
    }

    fun handlePushToken(token: String) {
      if (token.isNotEmpty()) cachedPushToken = token
    }

    fun isDeepLinkForegroundSuppressed(deepLink: String?): Boolean {
      if (deepLink.isNullOrEmpty()) return false
      if (AndroidDeviceSignals.appState != "active") return false
      return AndroidAppEvents.suppressedDeepLink == deepLink
    }

    private fun documentFile(name: String): File {
      if (name.isEmpty() || name.startsWith("/") || name.contains('\\')) {
        throw IllegalArgumentException("Invalid document name $name")
      }
      val parts = name.split('/')
      if (parts.isEmpty() || parts.any { it.isEmpty() || it == "." || it == ".." }) {
        throw IllegalArgumentException("Invalid document name $name")
      }
      val root = AndroidHost.context.filesDir.canonicalFile
      val resolved = parts.fold(root) { acc, segment -> File(acc, segment) }.canonicalFile
      val prefix = if (root.path.endsWith(File.separator)) root.path else root.path + File.separator
      if (!resolved.path.startsWith(prefix)) {
        throw IllegalArgumentException("Invalid document name $name")
      }
      return resolved
    }

    private fun cacheFile(path: String): File {
      val parts = path.split('/').filter { it.isNotEmpty() }
      if (parts.isEmpty() || parts.any { it == "." || it == ".." }) {
        throw IllegalArgumentException("Invalid cache path $path")
      }
      val base = File(AndroidHost.context.cacheDir, "psionic-code")
      return parts.fold(base) { acc, segment -> File(acc, segment) }
    }

    private fun readText(file: File): String? {
      val bytes = file.readBytes()
      // Gzip data starts with 1f 8b, which is not valid UTF-8. A damaged copy counts as missing.
      val packed = bytes.size > 1 && bytes[0] == 0x1f.toByte() && bytes[1] == 0x8b.toByte()
      if (!packed) return bytes.toString(Charsets.UTF_8)
      return try {
        GZIPInputStream(bytes.inputStream()).bufferedReader().use { it.readText() }
      } catch (_: IOException) {
        null
      }
    }

    private fun totalSize(file: File): Long {
      if (file.isFile) return file.length()
      var total = 0L
      file.listFiles()?.forEach { child -> total += totalSize(child) }
      return total
    }

    override fun constructor() = HybridPsiPlatform()
  }
}

/**
 * Hardware/TEE-backed non-extractable P-256 signing keys inside AndroidKeyStore.
 * Raw private key scalars never leave AndroidKeyStore and are never exposed to JavaScript.
 */
private object AndroidDpopKeyStore {
  private const val KEYSTORE_PROVIDER = "AndroidKeyStore"
  private const val ALIAS_PREFIX = "com.openagents.psioniccode.dpop."

  private val lock = Any()

  private fun aliasFor(keyId: String): String {
    if (keyId.isEmpty()) throw IllegalArgumentException("Invalid DPoP keyId")
    return "$ALIAS_PREFIX$keyId"
  }

  private fun loadKeyStore(): KeyStore =
    KeyStore.getInstance(KEYSTORE_PROVIDER).apply { load(null) }

  fun generateKey(keyId: String): ByteArray = synchronized(lock) {
    val alias = aliasFor(keyId)
    val store = loadKeyStore()
    if (store.containsAlias(alias)) {
      store.deleteEntry(alias)
    }
    val pair = generateEcKeyPair(alias, preferStrongBox = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P)
    encodePublicPoint(pair.public as ECPublicKey)
  }

  private fun generateEcKeyPair(alias: String, preferStrongBox: Boolean): java.security.KeyPair {
    fun buildSpec(strongBox: Boolean): KeyGenParameterSpec {
      val builder = KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN)
        .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
        .setDigests(KeyProperties.DIGEST_SHA256)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
        builder.setUnlockedDeviceRequired(true)
        if (strongBox) {
          builder.setIsStrongBoxBacked(true)
        }
      }
      return builder.build()
    }

    if (preferStrongBox && Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      try {
        val strongBoxGen = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, KEYSTORE_PROVIDER)
        strongBoxGen.initialize(buildSpec(strongBox = true))
        return strongBoxGen.generateKeyPair()
      } catch (_: StrongBoxUnavailableException) {
        // Fall back to TEE-backed AndroidKeyStore on devices without StrongBox.
      } catch (_: ProviderException) {
        // Fall back to TEE-backed AndroidKeyStore when StrongBox init is unsupported.
      }
    }
    val generator = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, KEYSTORE_PROVIDER)
    generator.initialize(buildSpec(strongBox = false))
    return generator.generateKeyPair()
  }

  fun getPublicKey(keyId: String): ByteArray? = synchronized(lock) {
    val alias = aliasFor(keyId)
    val store = loadKeyStore()
    val publicKey = store.getCertificate(alias)?.publicKey as? ECPublicKey ?: return null
    encodePublicPoint(publicKey)
  }

  fun sign(keyId: String, signingInput: ByteArray): ByteArray = synchronized(lock) {
    val alias = aliasFor(keyId)
    val store = loadKeyStore()
    val privateKey = store.getKey(alias, null) as? PrivateKey
      ?: throw IllegalStateException("DPoP key not found for id $keyId")
    val signer = Signature.getInstance("SHA256withECDSA")
    signer.initSign(privateKey)
    signer.update(signingInput)
    derToRaw(signer.sign())
  }

  fun deleteKey(keyId: String) = synchronized(lock) {
    val alias = aliasFor(keyId)
    val store = loadKeyStore()
    if (store.containsAlias(alias)) {
      store.deleteEntry(alias)
    }
  }

  private fun encodePublicPoint(publicKey: ECPublicKey): ByteArray =
    byteArrayOf(0x04) + fixed32(publicKey.w.affineX) + fixed32(publicKey.w.affineY)

  private fun fixed32(value: BigInteger): ByteArray {
    val bytes = value.toByteArray()
    return when {
      bytes.size == 32 -> bytes
      bytes.size > 32 -> bytes.copyOfRange(bytes.size - 32, bytes.size)
      else -> ByteArray(32 - bytes.size) + bytes
    }
  }

  private fun derToRaw(der: ByteArray): ByteArray {
    var offset = 2 + if (der[1].toInt() and 0x80 != 0) der[1].toInt() and 0x7f else 0
    val integers = List(2) {
      val length = der[offset + 1].toInt() and 0xff
      val value = BigInteger(1, der.copyOfRange(offset + 2, offset + 2 + length))
      offset += 2 + length
      fixed32(value)
    }
    return integers[0] + integers[1]
  }
}

private object AndroidStartupPrefetch {
  private const val CATALOG_KEY = "psi.nitro.connection-catalog"
  private const val PREFETCH_TTL_MS = 5_000L
  private const val MAX_PREFETCH_HOSTS = 4

  private data class Entry(
    val startedAtMs: Long,
    val future: CompletableFuture<PrefetchedHttpResponse?>,
  )

  private val client = OkHttpClient.Builder()
    .connectTimeout(3, TimeUnit.SECONDS)
    .readTimeout(3, TimeUnit.SECONDS)
    .build()

  private val executor = Executors.newCachedThreadPool { r ->
    Thread(r, "psi-startup-prefetch").apply { isDaemon = true }
  }

  private val entries = ConcurrentHashMap<String, Entry>()

  fun start(appContext: Context) {
    executor.execute {
      val raw = AndroidSecureStore.getWithContext(appContext, CATALOG_KEY) ?: return@execute
      val urls = extractDescriptorUrls(raw)
      for (url in urls.take(MAX_PREFETCH_HOSTS)) {
        beginPrefetch(url)
      }
    }
  }

  fun takeIfReady(rawUrl: String): PrefetchedHttpResponse? {
    val key = normalizeUrl(rawUrl)
    val entry = entries[key] ?: return null
    if (SystemClock.elapsedRealtime() - entry.startedAtMs > PREFETCH_TTL_MS) {
      entries.remove(key, entry)
      return null
    }
    if (!entry.future.isDone) return null
    entries.remove(key, entry)
    return runCatching { entry.future.getNow(null) }.getOrNull()
  }

  fun take(rawUrl: String): PrefetchedHttpResponse? {
    val key = normalizeUrl(rawUrl)
    val entry = entries.remove(key) ?: return null
    val elapsed = SystemClock.elapsedRealtime() - entry.startedAtMs
    if (elapsed > PREFETCH_TTL_MS) return null
    return runCatching {
      entry.future.get((PREFETCH_TTL_MS - elapsed).coerceAtLeast(100L), TimeUnit.MILLISECONDS)
    }.getOrNull()
  }

  private fun beginPrefetch(url: String) {
    val key = normalizeUrl(url)
    val future = CompletableFuture<PrefetchedHttpResponse?>()
    val entry = Entry(SystemClock.elapsedRealtime(), future)
    entries[key] = entry
    executor.execute {
      val result = runCatching {
        val req = Request.Builder()
          .url(url)
          .get()
          .header("Cache-Control", "no-cache")
          .build()
        client.newCall(req).execute().use { resp ->
          val body = resp.body?.string().orEmpty()
          val contentType = resp.header("Content-Type") ?: "application/json"
          PrefetchedHttpResponse(
            status = resp.code.toDouble(),
            body = body,
            contentType = contentType,
          )
        }
      }.getOrNull()
      future.complete(result)
    }
  }

  private fun extractDescriptorUrls(raw: String): List<String> = try {
    val json = JSONObject(raw)
    val disabled = HashSet<String>()
    json.optJSONArray("disabledEnvironmentIds")?.let { arr ->
      for (i in 0 until arr.length()) disabled.add(arr.optString(i))
    }
    val profileById = HashMap<String, String>()
    json.optJSONArray("profiles")?.let { arr ->
      for (i in 0 until arr.length()) {
        val p = arr.optJSONObject(i) ?: continue
        if (p.optString("_tag") != "BearerConnectionProfile") continue
        val connId = p.optString("connectionId")
        val httpBase = p.optString("httpBaseUrl")
        if (connId.isNotEmpty() && httpBase.isNotEmpty()) profileById[connId] = httpBase
      }
    }
    val seen = HashSet<String>()
    val urls = ArrayList<String>()
    json.optJSONArray("targets")?.let { arr ->
      for (i in 0 until arr.length()) {
        val t = arr.optJSONObject(i) ?: continue
        if (t.optString("_tag") != "BearerConnectionTarget") continue
        val envId = t.optString("environmentId")
        if (envId.isEmpty() || disabled.contains(envId)) continue
        val connId = t.optString("connectionId")
        val base = profileById[connId] ?: continue
        val resolved = runCatching {
          val baseWithSlash = if (base.endsWith("/")) base else "$base/"
          URI(baseWithSlash).resolve(".well-known/psionic/environment").toString()
        }.getOrNull() ?: continue
        val norm = normalizeUrl(resolved)
        if (seen.add(norm)) urls.add(resolved)
      }
    }
    urls
  } catch (_: Throwable) {
    emptyList()
  }

  private fun normalizeUrl(url: String): String = try {
    val uri = URI(url)
    val scheme = uri.scheme?.lowercase() ?: return url
    val host = uri.host?.lowercase() ?: return url
    val portPart = if (uri.port != -1) ":${uri.port}" else ""
    val path = uri.rawPath ?: ""
    val query = if (uri.rawQuery != null) "?${uri.rawQuery}" else ""
    "$scheme://$host$portPart$path$query"
  } catch (_: Throwable) {
    url
  }
}

/**
 * Hardened AndroidKeyStore AES-256-GCM secret store:
 * - Requires unlocked device on API 28+ (`setUnlockedDeviceRequired(true)`).
 * - Never retains decrypted plaintext secrets in a process-wide RAM cache.
 * - Zeroes intermediate plaintext byte arrays immediately after use.
 */
private object AndroidSecureStore {
  private const val KEYSTORE_PROVIDER = "AndroidKeyStore"
  private const val KEY_ALIAS = "com.openagents.psioniccode.secure-store.v1"
  private const val PREFS_NAME = "com.openagents.psioniccode.secure-store"
  private const val AES_GCM = "AES/GCM/NoPadding"
  private const val IV_BYTES = 12
  private const val TAG_BITS = 128

  private val lock = Any()

  private fun prefs(context: Context = AndroidHost.context.applicationContext) =
    context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

  private fun secretKey(): SecretKey {
    val store = KeyStore.getInstance(KEYSTORE_PROVIDER).apply { load(null) }
    (store.getKey(KEY_ALIAS, null) as? SecretKey)?.let { return it }
    val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE_PROVIDER)
    val builder = KeyGenParameterSpec.Builder(
      KEY_ALIAS,
      KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
    )
      .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
      .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
      .setKeySize(256)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      builder.setUnlockedDeviceRequired(true)
    }
    generator.init(builder.build())
    return generator.generateKey()
  }

  fun get(key: String): String? = getWithContext(AndroidHost.context.applicationContext, key)

  fun getWithContext(context: Context, key: String): String? = synchronized(lock) {
    val encoded = prefs(context).getString(key, null) ?: return null
    var plainBytes: ByteArray? = null
    return try {
      val payload = Base64.decode(encoded, Base64.NO_WRAP)
      if (payload.size <= IV_BYTES) return null
      val iv = payload.copyOfRange(0, IV_BYTES)
      val ciphertext = payload.copyOfRange(IV_BYTES, payload.size)
      val cipher = Cipher.getInstance(AES_GCM)
      cipher.init(Cipher.DECRYPT_MODE, secretKey(), GCMParameterSpec(TAG_BITS, iv))
      plainBytes = cipher.doFinal(ciphertext)
      String(plainBytes, Charsets.UTF_8)
    } catch (_: Throwable) {
      null
    } finally {
      plainBytes?.fill(0)
    }
  }

  fun set(key: String, value: String) = synchronized(lock) {
    val plainBytes = value.toByteArray(Charsets.UTF_8)
    try {
      val cipher = Cipher.getInstance(AES_GCM)
      cipher.init(Cipher.ENCRYPT_MODE, secretKey())
      val iv = cipher.iv
      val encrypted = cipher.doFinal(plainBytes)
      val payload = ByteArray(iv.size + encrypted.size)
      System.arraycopy(iv, 0, payload, 0, iv.size)
      System.arraycopy(encrypted, 0, payload, iv.size, encrypted.size)
      val encoded = Base64.encodeToString(payload, Base64.NO_WRAP)
      prefs().edit().putString(key, encoded).apply()
    } finally {
      plainBytes.fill(0)
    }
  }

  fun remove(key: String) = synchronized(lock) {
    prefs().edit().remove(key).apply()
  }
}

private object AndroidAppEvents {
  private val lock = Any()
  private var urlListener: Callback<(url: String) -> Unit>? = null
  private val pendingUrls = mutableListOf<String>()
  private var notifListener: Callback<(body: String) -> Unit>? = null
  private val pendingNotifs = mutableListOf<String>()
  @Volatile var suppressedDeepLink: String? = null
    private set

  fun emitURL(url: String) {
    val target = synchronized(lock) {
      val current = urlListener
      if (current == null) {
        pendingUrls.add(url)
        null
      } else {
        current
      }
    }
    target?.callAndForget(url)
  }

  fun setOpenURLListener(next: Callback<(url: String) -> Unit>?) {
    val queued = synchronized(lock) {
      urlListener = next
      if (next == null || pendingUrls.isEmpty()) emptyList()
      else pendingUrls.toList().also { pendingUrls.clear() }
    }
    if (next != null) {
      for (url in queued) next.callAndForget(url)
    }
  }

  fun emitNotificationResponse(body: String) {
    val target = synchronized(lock) {
      val current = notifListener
      if (current == null) {
        pendingNotifs.add(body)
        null
      } else {
        current
      }
    }
    target?.callAndForget(body)
  }

  fun setNotificationResponseListener(next: Callback<(body: String) -> Unit>?) {
    val queued = synchronized(lock) {
      notifListener = next
      if (next == null || pendingNotifs.isEmpty()) emptyList()
      else pendingNotifs.toList().also { pendingNotifs.clear() }
    }
    if (next != null) {
      for (body in queued) next.callAndForget(body)
    }
  }

  fun setForegroundSuppressedDeepLink(deepLink: String?) {
    suppressedDeepLink = deepLink
  }
}

private object AndroidDeviceSignals {
  private val lock = Any()
  private var initialized = false
  private var startedActivities = 1
  private var state = "active"
  private var backgroundedAtMs: Long? = null
  private var completedBackgroundDurationMs: Double? = null
  private var path = NetworkPath("unknown", "none")
  private var onAppState: Callback<(state: String) -> Unit>? = null
  private var onNetworkPath: Callback<(path: NetworkPath) -> Unit>? = null

  val appState: String
    get() = synchronized(lock) { state }

  val lastBackgroundDurationMs: Double?
    get() = synchronized(lock) { completedBackgroundDurationMs }

  val networkPath: NetworkPath
    get() = synchronized(lock) { path }

  var appStateListener: Callback<(state: String) -> Unit>?
    get() = synchronized(lock) { onAppState }
    set(value) = synchronized(lock) { onAppState = value }

  var networkPathListener: Callback<(path: NetworkPath) -> Unit>?
    get() = synchronized(lock) { onNetworkPath }
    set(value) = synchronized(lock) { onNetworkPath = value }

  fun ensureInitialized() {
    synchronized(lock) {
      if (initialized) return
      initialized = true
    }
    val app = AndroidHost.context.applicationContext as? Application ?: return
    app.registerActivityLifecycleCallbacks(
      object : Application.ActivityLifecycleCallbacks {
        override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) {}
        override fun onActivityStarted(activity: Activity) {
          val becameForeground = synchronized(lock) {
            startedActivities += 1
            startedActivities == 1
          }
          if (becameForeground) updateState("active")
        }
        override fun onActivityResumed(activity: Activity) {
          updateState("active")
        }
        override fun onActivityPaused(activity: Activity) {}
        override fun onActivityStopped(activity: Activity) {
          // The recreated activity's onActivityStarted re-increments, so always decrement here.
          val wentBackground = synchronized(lock) {
            startedActivities = (startedActivities - 1).coerceAtLeast(0)
            startedActivities == 0 && !activity.isChangingConfigurations
          }
          if (wentBackground) updateState("background")
        }
        override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) {}
        override fun onActivityDestroyed(activity: Activity) {}
      },
    )

    try {
      val cm = app.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
      updatePath(describeCapabilities(cm.getNetworkCapabilities(cm.activeNetwork)))
      cm.registerDefaultNetworkCallback(
        object : ConnectivityManager.NetworkCallback() {
          override fun onAvailable(network: Network) {
            updatePath(describeCapabilities(cm.getNetworkCapabilities(network)))
          }
          override fun onCapabilitiesChanged(network: Network, capabilities: NetworkCapabilities) {
            updatePath(describeCapabilities(capabilities))
          }
          override fun onLost(network: Network) {
            updatePath(describeCapabilities(cm.getNetworkCapabilities(cm.activeNetwork)))
          }
        },
      )
    } catch (_: Throwable) {}
  }

  private fun updateState(next: String) {
    val nowMs = SystemClock.elapsedRealtime()
    val listener = synchronized(lock) {
      if (state == next) return
      state = next
      if (next == "background") {
        backgroundedAtMs = nowMs
        completedBackgroundDurationMs = null
      } else if (next == "active") {
        val started = backgroundedAtMs
        completedBackgroundDurationMs = if (started != null) (nowMs - started).coerceAtLeast(0L).toDouble() else null
        backgroundedAtMs = null
      }
      onAppState
    }
    listener?.callAndForget(next)
  }

  private fun updatePath(next: NetworkPath) {
    val listener = synchronized(lock) {
      if (path.status == next.status && path.kind == next.kind) return
      path = next
      onNetworkPath
    }
    listener?.callAndForget(next)
  }

  private fun describeCapabilities(capabilities: NetworkCapabilities?): NetworkPath {
    if (capabilities == null || !capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)) {
      return NetworkPath("offline", "none")
    }
    val kind = when {
      capabilities.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "wifi"
      capabilities.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "cellular"
      capabilities.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> "wired"
      else -> "other"
    }
    return NetworkPath("online", kind)
  }
}

private object AndroidAccelerometerSignal : SensorEventListener {
  private val lock = Any()
  private var listener: Callback<(x: Double, y: Double, z: Double, timestampMs: Double) -> Unit>? = null
  private var sensorManager: SensorManager? = null

  fun setListener(
    next: Callback<(x: Double, y: Double, z: Double, timestampMs: Double) -> Unit>?,
  ) {
    synchronized(lock) {
      listener = next
      if (next == null) {
        sensorManager?.unregisterListener(this)
        sensorManager = null
        return
      }
      val manager =
        sensorManager
          ?: (AndroidHost.context.getSystemService(Context.SENSOR_SERVICE) as? SensorManager)
          ?: return
      val accelerometer = manager.getDefaultSensor(Sensor.TYPE_ACCELEROMETER) ?: return
      sensorManager = manager
      manager.unregisterListener(this)
      manager.registerListener(this, accelerometer, 50_000)
    }
  }

  override fun onSensorChanged(event: SensorEvent) {
    val active = synchronized(lock) { listener } ?: return
    val g = SensorManager.GRAVITY_EARTH.toDouble()
    active.callAndForget(
      event.values[0].toDouble() / g,
      event.values[1].toDouble() / g,
      event.values[2].toDouble() / g,
      event.timestamp.toDouble() / 1_000_000.0,
    )
  }

  override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) = Unit
}
