package com.margelo.nitro.oaextensions

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.OpenableColumns
import android.webkit.MimeTypeMap
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.io.InputStream
import java.io.OutputStream
import java.util.Locale
import java.util.UUID

/**
 * Receives Android `ACTION_SEND` / `ACTION_SEND_MULTIPLE` share intents for OpenAgents,
 * strips 100% of EXIF GPS, camera model/serial, and embedded XMP/IPTC metadata from shared
 * images via `BitmapFactory` decode + PNG/JPEG pixel re-encode into `filesDir/incoming-shares`,
 * stages the batch in `SharedPreferences("com.openagents.app.incoming_share")`, and launches
 * the host app via `openagents://share`.
 */
class OAShareReceiverActivity : Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    try {
      handleIncomingShareIntent(intent)
    } finally {
      finish()
    }
  }

  private fun handleIncomingShareIntent(shareIntent: Intent?) {
    if (shareIntent == null) return
    val action = shareIntent.action
    if (action != Intent.ACTION_SEND && action != Intent.ACTION_SEND_MULTIPLE) return

    val stagedItems = ArrayList<JSONObject>()
    val nowMs = System.currentTimeMillis()
    val subject = shareIntent.getStringExtra(Intent.EXTRA_SUBJECT)?.trim().orEmpty()

    val sharedText = shareIntent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()?.trim()
    if (!sharedText.isNullOrEmpty()) {
      val isUrl =
        (sharedText.startsWith("http://") || sharedText.startsWith("https://")) &&
          !sharedText.contains(' ') &&
          !sharedText.contains('\n')
      stagedItems.add(
        JSONObject().apply {
          put("id", UUID.randomUUID().toString())
          put("shareType", if (isUrl) "url" else "text")
          put("value", sharedText)
          put("mimeType", shareIntent.type?.takeIf { it.isNotBlank() } ?: "text/plain")
          put("originalName", if (isUrl) "shared-link" else "shared-text.txt")
          put("sizeBytes", sharedText.toByteArray(Charsets.UTF_8).size)
          put("gpsStripped", false)
          put("exifStripped", false)
          put("receivedAtMs", nowMs)
          if (subject.isNotEmpty()) put("subject", subject)
        },
      )
    }

    val streamUris = collectStreamUris(shareIntent, action)
    if (streamUris.isNotEmpty()) {
      val stagingDir = File(filesDir, INCOMING_SHARES_DIR).apply { mkdirs() }
      pruneStaleFiles(stagingDir, nowMs)
      streamUris.take(MAX_ITEMS_PER_SHARE).forEachIndexed { index, uri ->
        stageStreamUri(uri, shareIntent.type, stagingDir, index, nowMs, subject)?.let {
          stagedItems.add(it)
        }
      }
    }

    if (stagedItems.isEmpty()) return

    stageBatchForHost(stagedItems, nowMs, subject)
    launchHostShareDeepLink()
  }

  private fun collectStreamUris(shareIntent: Intent, action: String): List<Uri> {
    val uris = LinkedHashSet<Uri>()
    if (action == Intent.ACTION_SEND) {
      extractSingleStreamUri(shareIntent)?.let { uris.add(it) }
    } else if (action == Intent.ACTION_SEND_MULTIPLE) {
      uris.addAll(extractMultipleStreamUris(shareIntent))
    }

    val clipData = shareIntent.clipData
    if (uris.isEmpty() && clipData != null) {
      for (i in 0 until clipData.itemCount) {
        clipData.getItemAt(i)?.uri?.let { uris.add(it) }
      }
    }
    return uris.toList()
  }

  @Suppress("DEPRECATION")
  private fun extractSingleStreamUri(shareIntent: Intent): Uri? =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      shareIntent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
    } else {
      shareIntent.getParcelableExtra(Intent.EXTRA_STREAM)
    }

  @Suppress("DEPRECATION")
  private fun extractMultipleStreamUris(shareIntent: Intent): List<Uri> =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      shareIntent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java).orEmpty()
    } else {
      shareIntent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM).orEmpty()
    }

  private fun stageStreamUri(
    uri: Uri,
    intentMimeType: String?,
    stagingDir: File,
    index: Int,
    nowMs: Long,
    subject: String,
  ): JSONObject? {
    val resolvedMime = contentResolver.getType(uri)
      ?.takeIf { it.isNotBlank() && it != "*/*" }
      ?: intentMimeType?.takeIf { it.isNotBlank() && it != "*/*" }
      ?: "application/octet-stream"

    val displayName = queryDisplayName(uri)
    val inferredMimeFromExt = displayName
      ?.substringAfterLast('.', "")
      ?.lowercase(Locale.ROOT)
      ?.takeIf { it.isNotEmpty() }
      ?.let { MimeTypeMap.getSingleton().getMimeTypeFromExtension(it) }

    val effectiveMime = if (resolvedMime == "application/octet-stream" && inferredMimeFromExt != null) {
      inferredMimeFromExt
    } else {
      resolvedMime
    }

    val isImage = effectiveMime.startsWith("image/", ignoreCase = true) ||
      (intentMimeType?.startsWith("image/", ignoreCase = true) == true)

    return if (isImage) {
      stageSanitizedImage(uri, effectiveMime, displayName, stagingDir, index, nowMs, subject)
    } else {
      stageGenericFile(uri, effectiveMime, displayName, stagingDir, index, nowMs, subject)
    }
  }

  /**
   * Decodes the shared image via `BitmapFactory` and re-encodes raw pixels to PNG or JPEG.
   * Re-encoding strips 100% of EXIF GPS coordinates, camera metadata, and XMP/IPTC tags
   * before staging into the app-private incoming-shares directory.
   */
  private fun stageSanitizedImage(
    uri: Uri,
    mimeType: String,
    displayName: String?,
    stagingDir: File,
    index: Int,
    nowMs: Long,
    subject: String,
  ): JSONObject? {
    val sampleSize = computeSafeSampleSize(uri) ?: return null
    val decodeOptions = BitmapFactory.Options().apply {
      inSampleSize = sampleSize
      inPreferredConfig = Bitmap.Config.ARGB_8888
    }

    val bitmap = runCatching {
      contentResolver.openInputStream(uri)?.use { stream ->
        BitmapFactory.decodeStream(stream, null, decodeOptions)
      }
    }.getOrNull() ?: return null

    val preferPng = mimeType.equals("image/png", ignoreCase = true) ||
      mimeType.equals("image/webp", ignoreCase = true) ||
      bitmap.hasAlpha()
    val compressFormat = if (preferPng) Bitmap.CompressFormat.PNG else Bitmap.CompressFormat.JPEG
    val outExt = if (preferPng) "png" else "jpg"
    val outMime = if (preferPng) "image/png" else "image/jpeg"
    val quality = if (preferPng) 100 else JPEG_REENCODE_QUALITY

    val baseName = sanitizeFileName(
      displayName?.substringBeforeLast('.')?.takeIf { it.isNotBlank() }
        ?: "shared-image-${index + 1}",
    )
    val outputFile = File(stagingDir, "${UUID.randomUUID()}-$baseName.$outExt")

    val written = try {
      FileOutputStream(outputFile).use { out ->
        bitmap.compress(compressFormat, quality, out)
      }
    } catch (_: Throwable) {
      false
    } finally {
      bitmap.recycle()
    }

    if (!written || !outputFile.isFile || outputFile.length() <= 0L) {
      outputFile.delete()
      return null
    }

    return JSONObject().apply {
      put("id", UUID.randomUUID().toString())
      put("shareType", "image")
      put("value", Uri.fromFile(outputFile).toString())
      put("mimeType", outMime)
      put("originalName", "$baseName.$outExt")
      put("sizeBytes", outputFile.length())
      put("gpsStripped", true)
      put("exifStripped", true)
      put("receivedAtMs", nowMs)
      if (subject.isNotEmpty()) put("subject", subject)
    }
  }

  private fun computeSafeSampleSize(uri: Uri): Int? {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    val opened = runCatching {
      contentResolver.openInputStream(uri)?.use { stream ->
        BitmapFactory.decodeStream(stream, null, bounds)
        true
      } ?: false
    }.getOrDefault(false)

    if (!opened || bounds.outWidth <= 0 || bounds.outHeight <= 0) return null

    var sampleSize = 1
    var width = bounds.outWidth
    var height = bounds.outHeight
    while (width > MAX_IMAGE_DIMENSION || height > MAX_IMAGE_DIMENSION) {
      sampleSize *= 2
      width /= 2
      height /= 2
    }
    return sampleSize
  }

  private fun stageGenericFile(
    uri: Uri,
    mimeType: String,
    displayName: String?,
    stagingDir: File,
    index: Int,
    nowMs: Long,
    subject: String,
  ): JSONObject? {
    val shareType = when {
      mimeType.startsWith("video/", ignoreCase = true) -> "video"
      mimeType.startsWith("audio/", ignoreCase = true) -> "audio"
      else -> "file"
    }
    val ext = MimeTypeMap.getSingleton().getExtensionFromMimeType(mimeType) ?: "bin"
    val safeName = sanitizeFileName(
      displayName?.takeIf { it.isNotBlank() } ?: "shared-$shareType-${index + 1}.$ext",
    )
    val outputFile = File(stagingDir, "${UUID.randomUUID()}-$safeName")

    val copied = runCatching {
      contentResolver.openInputStream(uri)?.use { input ->
        FileOutputStream(outputFile).use { output ->
          copyAtMost(input, output, MAX_FILE_BYTES + 1L)
        }
        true
      } ?: false
    }.getOrDefault(false)

    if (!copied || !outputFile.isFile) {
      outputFile.delete()
      return null
    }

    val sizeBytes = outputFile.length()
    val tooLarge = sizeBytes > MAX_FILE_BYTES
    if (tooLarge) {
      outputFile.delete()
    }

    return JSONObject().apply {
      put("id", UUID.randomUUID().toString())
      put("shareType", if (tooLarge) "too-large" else shareType)
      put("value", if (tooLarge) "" else Uri.fromFile(outputFile).toString())
      put("mimeType", mimeType)
      put("originalName", safeName)
      put("sizeBytes", sizeBytes)
      put("gpsStripped", false)
      put("exifStripped", false)
      put("receivedAtMs", nowMs)
      if (subject.isNotEmpty()) put("subject", subject)
    }
  }

  private fun queryDisplayName(uri: Uri): String? =
    runCatching {
      contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
        if (cursor.moveToFirst()) {
          val idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
          if (idx >= 0) cursor.getString(idx)?.trim()?.takeIf { it.isNotEmpty() } else null
        } else {
          null
        }
      }
    }.getOrNull()

  private fun sanitizeFileName(raw: String): String =
    raw.trim()
      .replace('/', '_')
      .replace('\\', '_')
      .replace(':', '_')
      .replace("..", "_")
      .ifBlank { "shared-item" }

  private fun copyAtMost(input: InputStream, output: OutputStream, maxBytes: Long) {
    val buffer = ByteArray(DEFAULT_BUFFER_SIZE)
    var remaining = maxBytes
    while (remaining > 0L) {
      val toRead = minOf(buffer.size.toLong(), remaining).toInt()
      val read = input.read(buffer, 0, toRead)
      if (read < 0) return
      output.write(buffer, 0, read)
      remaining -= read
    }
  }

  private fun pruneStaleFiles(stagingDir: File, nowMs: Long) {
    val cutoff = nowMs - STALE_FILE_TTL_MS
    stagingDir.listFiles()?.forEach { file ->
      if (file.lastModified() < cutoff) {
        file.deleteRecursively()
      }
    }
  }

  private fun stageBatchForHost(items: List<JSONObject>, nowMs: Long, subject: String) {
    val itemsArray = JSONArray()
    for (item in items) {
      itemsArray.put(item)
    }
    val batch = JSONObject().apply {
      put("id", UUID.randomUUID().toString())
      put("createdAtMs", nowMs)
      put("mode", "open_now")
      put("note", subject)
      put("items", itemsArray)
    }

    val prefs = getSharedPreferences(PREFS_INCOMING_SHARE, Context.MODE_PRIVATE)
    prefs.edit().putString(KEY_STAGED, batch.toString()).commit()
  }

  private fun launchHostShareDeepLink() {
    val launchIntent = Intent(Intent.ACTION_VIEW, Uri.parse(SHARE_DEEP_LINK)).apply {
      setPackage(packageName)
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
    }
    startActivity(launchIntent)
  }

  companion object {
    const val PREFS_INCOMING_SHARE = "com.openagents.app.incoming_share"
    const val KEY_STAGED = "staged"
    const val KEY_QUEUE = "queue"
    const val INCOMING_SHARES_DIR = "incoming-shares"
    const val SHARE_DEEP_LINK = "openagents://share"

    private const val MAX_ITEMS_PER_SHARE = 8
    private const val MAX_IMAGE_DIMENSION = 4096
    private const val JPEG_REENCODE_QUALITY = 92
    private const val MAX_FILE_BYTES = 50L * 1024L * 1024L
    private const val STALE_FILE_TTL_MS = 24L * 60L * 60L * 1000L
  }
}
