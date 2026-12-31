package com.margelo.nitro.oabridge

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.net.Uri
import android.provider.OpenableColumns
import android.util.Base64
import androidx.exifinterface.media.ExifInterface
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import kotlin.math.floor
import kotlin.math.max

/**
 * Decodes a picked image [Uri], corrects EXIF orientation, downscales to at most 1536px on the
 * longest edge, and re-encodes as a clean JPEG (stripping EXIF/GPS metadata automatically).
 */
internal object ImagePickerProcessor {
  private const val MAX_DIMENSION = 1536
  private const val JPEG_QUALITY = 82

  fun processUriToJson(context: Context, uri: Uri): String {
    val resolver = context.contentResolver
    val suggestedBaseName = queryDisplayName(context, uri)
      ?.substringBeforeLast('.')
      ?.trim()
      ?.takeIf { it.isNotEmpty() }
      ?: "photo"

    val orientation = readExifOrientation(context, uri)

    // Pass 1: inspect dimensions without allocating full pixel buffer.
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    runCatching {
      resolver.openInputStream(uri)?.use { input ->
        BitmapFactory.decodeStream(input, null, bounds)
      }
    }
    if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return ""

    var sampleSize = 1
    var sampledMax = max(bounds.outWidth, bounds.outHeight)
    while (sampledMax >= MAX_DIMENSION * 2) {
      sampleSize *= 2
      sampledMax /= 2
    }

    // Pass 2: decode sampled bitmap.
    val decodeOpts = BitmapFactory.Options().apply {
      inSampleSize = sampleSize
      inPreferredConfig = Bitmap.Config.ARGB_8888
    }
    val decoded = runCatching {
      resolver.openInputStream(uri)?.use { input ->
        BitmapFactory.decodeStream(input, null, decodeOpts)
      }
    }.getOrNull() ?: return ""

    val oriented = applyExifOrientation(decoded, orientation)
    if (oriented !== decoded) {
      decoded.recycle()
    }

    val resized = downscaleIfNeeded(oriented, MAX_DIMENSION)
    if (resized !== oriented) {
      oriented.recycle()
    }

    return try {
      val baos = ByteArrayOutputStream()
      // Compressing a fresh Bitmap to JPEG emits clean JFIF bytes with zero EXIF/GPS metadata.
      if (!resized.compress(Bitmap.CompressFormat.JPEG, JPEG_QUALITY, baos)) {
        return ""
      }
      val jpegBytes = baos.toByteArray()
      val dataBase64 = Base64.encodeToString(jpegBytes, Base64.NO_WRAP)
      JSONObject()
        .put("name", "$suggestedBaseName.jpg")
        .put("mimeType", "image/jpeg")
        .put("dataBase64", dataBase64)
        .put("width", resized.width)
        .put("height", resized.height)
        .toString()
    } catch (_: Throwable) {
      ""
    } finally {
      resized.recycle()
    }
  }

  private fun queryDisplayName(context: Context, uri: Uri): String? {
    return runCatching {
      context.contentResolver.query(
        uri,
        arrayOf(OpenableColumns.DISPLAY_NAME),
        null,
        null,
        null,
      )?.use { cursor ->
        if (cursor.moveToFirst()) {
          val idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
          if (idx >= 0) cursor.getString(idx) else null
        } else {
          null
        }
      }
    }.getOrNull()
  }

  private fun readExifOrientation(context: Context, uri: Uri): Int {
    return runCatching {
      context.contentResolver.openInputStream(uri)?.use { input ->
        ExifInterface(input).getAttributeInt(
          ExifInterface.TAG_ORIENTATION,
          ExifInterface.ORIENTATION_NORMAL,
        )
      } ?: ExifInterface.ORIENTATION_NORMAL
    }.getOrDefault(ExifInterface.ORIENTATION_NORMAL)
  }

  private fun applyExifOrientation(bitmap: Bitmap, orientation: Int): Bitmap {
    val matrix = Matrix()
    when (orientation) {
      ExifInterface.ORIENTATION_FLIP_HORIZONTAL -> matrix.setScale(-1f, 1f)
      ExifInterface.ORIENTATION_ROTATE_180 -> matrix.setRotate(180f)
      ExifInterface.ORIENTATION_FLIP_VERTICAL -> {
        matrix.setRotate(180f)
        matrix.postScale(-1f, 1f)
      }
      ExifInterface.ORIENTATION_TRANSPOSE -> {
        matrix.setRotate(90f)
        matrix.postScale(-1f, 1f)
      }
      ExifInterface.ORIENTATION_ROTATE_90 -> matrix.setRotate(90f)
      ExifInterface.ORIENTATION_TRANSVERSE -> {
        matrix.setRotate(-90f)
        matrix.postScale(-1f, 1f)
      }
      ExifInterface.ORIENTATION_ROTATE_270 -> matrix.setRotate(-90f)
      else -> return bitmap
    }
    return runCatching {
      Bitmap.createBitmap(bitmap, 0, 0, bitmap.width, bitmap.height, matrix, true)
    }.getOrDefault(bitmap)
  }

  private fun downscaleIfNeeded(bitmap: Bitmap, maxDimension: Int): Bitmap {
    val maxSide = max(bitmap.width, bitmap.height)
    if (maxSide <= maxDimension || maxSide <= 0) return bitmap
    val scale = maxDimension.toDouble() / maxSide.toDouble()
    val targetW = max(1, floor(bitmap.width * scale).toInt())
    val targetH = max(1, floor(bitmap.height * scale).toInt())
    return Bitmap.createScaledBitmap(bitmap, targetW, targetH, true)
  }
}
