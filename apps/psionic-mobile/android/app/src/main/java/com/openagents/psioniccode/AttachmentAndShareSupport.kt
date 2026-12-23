package com.openagents.psioniccode

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.Base64
import java.util.UUID
import java.util.concurrent.atomic.AtomicInteger

data class PickedAttachmentRecord(
    val id: String,
    val fileName: String,
    val mediaType: String,
    val base64Data: String,
    val byteLength: Int,
    val width: Int? = null,
    val height: Int? = null,
    val exifStripped: Boolean = false
) {
    fun toJson(): JSONObject {
        val obj = JSONObject()
            .put("id", id)
            .put("fileName", fileName)
            .put("mediaType", mediaType)
            .put("base64Data", base64Data)
            .put("byteLength", byteLength)
            .put("exifStripped", exifStripped)
        if (width != null) obj.put("width", width)
        if (height != null) obj.put("height", height)
        return obj
    }

    companion object {
        fun fromJson(obj: JSONObject): PickedAttachmentRecord = PickedAttachmentRecord(
            id = obj.optString("id", "att_${UUID.randomUUID().toString().take(8)}"),
            fileName = obj.optString("fileName", "attachment.jpg"),
            mediaType = obj.optString("mediaType", "image/jpeg"),
            base64Data = obj.optString("base64Data", ""),
            byteLength = obj.optInt("byteLength", 0),
            width = if (obj.has("width")) obj.optInt("width") else null,
            height = if (obj.has("height")) obj.optInt("height") else null,
            exifStripped = obj.optBoolean("exifStripped", false)
        )
    }
}

data class PendingShareRecord(
    val shareId: String,
    val hostId: String,
    val sessionId: String,
    val clientMessageId: String,
    val isNewSession: Boolean,
    val sessionTitle: String? = null,
    val prompt: String,
    val attachments: List<PickedAttachmentRecord>,
    val createdAtMs: Long
) {
    fun toJson(): JSONObject {
        val attArr = JSONArray()
        for (att in attachments) attArr.put(att.toJson())
        val obj = JSONObject()
            .put("shareId", shareId)
            .put("hostId", hostId)
            .put("sessionId", sessionId)
            .put("clientMessageId", clientMessageId)
            .put("isNewSession", isNewSession)
            .put("prompt", prompt)
            .put("attachments", attArr)
            .put("createdAtMs", createdAtMs)
        if (!sessionTitle.isNullOrEmpty()) obj.put("sessionTitle", sessionTitle)
        return obj
    }

    companion object {
        fun fromJson(obj: JSONObject): PendingShareRecord {
            val rawArr = obj.optJSONArray("attachments") ?: JSONArray()
            val list = ArrayList<PickedAttachmentRecord>(rawArr.length())
            for (i in 0 until rawArr.length()) {
                rawArr.optJSONObject(i)?.let { list.add(PickedAttachmentRecord.fromJson(it)) }
            }
            return PendingShareRecord(
                shareId = obj.optString("shareId", ""),
                hostId = obj.optString("hostId", ""),
                sessionId = obj.optString("sessionId", ""),
                clientMessageId = obj.optString("clientMessageId", ""),
                isNewSession = obj.optBoolean("isNewSession", false),
                sessionTitle = obj.optString("sessionTitle", "").takeIf { it.isNotEmpty() },
                prompt = obj.optString("prompt", ""),
                attachments = list,
                createdAtMs = obj.optLong("createdAtMs", 0L)
            )
        }
    }
}

object AttachmentMediaNormalizer {
    const val MAX_DECODED_BYTES = 25 * 1024 * 1024
    const val MAX_LONG_EDGE_PX = 1568
    const val JPEG_QUALITY = 82

    private fun asciiMatchAt(bytes: ByteArray, offset: Int, ascii: String): Boolean {
        if (offset < 0 || offset + ascii.length > bytes.size) return false
        for (i in ascii.indices) {
            if ((bytes[offset + i].toInt() and 0xFF) != ascii[i].code) return false
        }
        return true
    }

    /**
     * Pure byte-level JPEG `APP1` (`0xFFE1` Exif\0\0 & Adobe XMP GPS) segment stripper.
     * Runs deterministically in both Android runtime and host JVM unit tests.
     */
    fun stripJpegExifApp1Segments(bytes: ByteArray): Pair<ByteArray, Boolean> {
        if (bytes.size < 4 ||
            (bytes[0].toInt() and 0xFF) != 0xFF ||
            (bytes[1].toInt() and 0xFF) != 0xD8
        ) {
            return bytes to false
        }
        val out = ByteArrayOutputStream(bytes.size)
        out.write(bytes, 0, 2)
        var cursor = 2
        var stripped = false

        while (cursor < bytes.size) {
            if ((bytes[cursor].toInt() and 0xFF) != 0xFF) {
                out.write(bytes, cursor, bytes.size - cursor)
                break
            }
            var markerPos = cursor + 1
            while (markerPos < bytes.size && (bytes[markerPos].toInt() and 0xFF) == 0xFF) {
                markerPos += 1
            }
            if (markerPos >= bytes.size) {
                out.write(bytes, cursor, bytes.size - cursor)
                break
            }
            val marker = bytes[markerPos].toInt() and 0xFF
            if (marker == 0x01 || marker in 0xD0..0xD9) {
                out.write(bytes, cursor, (markerPos + 1) - cursor)
                cursor = markerPos + 1
                if (marker == 0xD9) break
                continue
            }
            if (marker == 0xDA) {
                out.write(bytes, cursor, bytes.size - cursor)
                break
            }
            if (markerPos + 2 >= bytes.size) {
                out.write(bytes, cursor, bytes.size - cursor)
                break
            }
            val segLen = ((bytes[markerPos + 1].toInt() and 0xFF) shl 8) or
                (bytes[markerPos + 2].toInt() and 0xFF)
            if (segLen < 2 || markerPos + 1 + segLen > bytes.size) {
                out.write(bytes, cursor, bytes.size - cursor)
                break
            }
            val payloadOffset = markerPos + 3
            val nextCursor = markerPos + 1 + segLen
            val isExifOrXmp = marker == 0xE1 && (
                asciiMatchAt(bytes, payloadOffset, "Exif\u0000\u0000") ||
                    asciiMatchAt(bytes, payloadOffset, "http://ns.adobe.com/xap/1.0/")
                )
            if (isExifOrXmp) {
                stripped = true
            } else {
                out.write(bytes, cursor, nextCursor - cursor)
            }
            cursor = nextCursor
        }
        return if (stripped) out.toByteArray() to true else bytes to false
    }

    fun computeDownscaledDimensions(
        width: Int,
        height: Int,
        maxLongEdge: Int = MAX_LONG_EDGE_PX
    ): Pair<Int, Int> {
        if (width <= 0 || height <= 0) return 0 to 0
        val longEdge = maxOf(width, height)
        if (longEdge <= maxLongEdge) return width to height
        val ratio = maxLongEdge.toDouble() / longEdge.toDouble()
        val targetW = maxOf(1, Math.round(width * ratio).toInt())
        val targetH = maxOf(1, Math.round(height * ratio).toInt())
        return targetW to targetH
    }

    fun normalizeImageBytes(
        rawBytes: ByteArray,
        fileName: String,
        maxLongEdge: Int = MAX_LONG_EDGE_PX,
        jpegQuality: Int = JPEG_QUALITY
    ): PickedAttachmentRecord? {
        if (rawBytes.isEmpty() || rawBytes.size > MAX_DECODED_BYTES * 2) return null
        val (strippedBytes, _) = stripJpegExifApp1Segments(rawBytes)

        val decodedBitmap: Bitmap? = runCatching {
            BitmapFactory.decodeByteArray(strippedBytes, 0, strippedBytes.size)
        }.getOrNull()

        val finalBytes: ByteArray
        val finalW: Int?
        val finalH: Int?

        if (decodedBitmap != null && decodedBitmap.width > 0 && decodedBitmap.height > 0) {
            val (targetW, targetH) = computeDownscaledDimensions(
                decodedBitmap.width,
                decodedBitmap.height,
                maxLongEdge
            )
            val bitmapToEncode = if (targetW != decodedBitmap.width || targetH != decodedBitmap.height) {
                Bitmap.createScaledBitmap(decodedBitmap, targetW, targetH, true)
            } else {
                decodedBitmap
            }
            val bos = ByteArrayOutputStream()
            bitmapToEncode.compress(Bitmap.CompressFormat.JPEG, jpegQuality, bos)
            if (bitmapToEncode !== decodedBitmap) {
                bitmapToEncode.recycle()
            }
            decodedBitmap.recycle()
            finalBytes = bos.toByteArray()
            finalW = targetW
            finalH = targetH
        } else {
            // Host JVM unit-test fallback (where android.graphics.BitmapFactory returns null)
            finalBytes = strippedBytes
            finalW = null
            finalH = null
        }

        if (finalBytes.isEmpty() || finalBytes.size > MAX_DECODED_BYTES) return null
        val stem = fileName.substringBeforeLast('.').replace(Regex("[^A-Za-z0-9._ -]"), "_").trim()
        val safeName = (stem.ifEmpty { "photo" }.take(96)) + ".jpg"

        return PickedAttachmentRecord(
            id = "att_${UUID.randomUUID().toString().replace("-", "").take(12)}",
            fileName = safeName,
            mediaType = "image/jpeg",
            base64Data = Base64.getEncoder().encodeToString(finalBytes),
            byteLength = finalBytes.size,
            width = finalW,
            height = finalH,
            exifStripped = true
        )
    }

    fun normalizeFileBytes(
        rawBytes: ByteArray,
        fileName: String,
        explicitMimeType: String? = null
    ): PickedAttachmentRecord? {
        if (rawBytes.isEmpty() || rawBytes.size > MAX_DECODED_BYTES) return null
        val ext = fileName.substringAfterLast('.', "").lowercase()
        val inferredMime = explicitMimeType?.lowercase()?.substringBefore(';')?.trim()
            ?: mimeForExt(ext)
        if (inferredMime.startsWith("image/")) {
            return normalizeImageBytes(rawBytes, fileName = fileName)
        }
        val allowedNonImage = setOf(
            "application/pdf",
            "text/plain",
            "text/markdown",
            "text/csv",
            "application/json"
        )
        val cleanMime = if (allowedNonImage.contains(inferredMime)) inferredMime else "text/plain"
        val safeName = fileName.substringAfterLast('/').replace(Regex("[^A-Za-z0-9._ -]"), "_")
            .ifEmpty { "attachment.txt" }
            .take(110)

        return PickedAttachmentRecord(
            id = "att_${UUID.randomUUID().toString().replace("-", "").take(12)}",
            fileName = safeName,
            mediaType = cleanMime,
            base64Data = Base64.getEncoder().encodeToString(rawBytes),
            byteLength = rawBytes.size,
            width = null,
            height = null,
            exifStripped = false
        )
    }

    private fun mimeForExt(ext: String): String = when (ext) {
        "png" -> "image/png"
        "jpg", "jpeg", "webp", "gif" -> "image/jpeg"
        "pdf" -> "application/pdf"
        "md", "markdown" -> "text/markdown"
        "csv", "tsv" -> "text/csv"
        "json", "jsonl" -> "application/json"
        else -> "text/plain"
    }
}

object PendingShareQueueStore {
    private val lock = Any()
    private val seqCounter = AtomicInteger(0)

    fun mintSortableId(prefix: String, nowMs: Long = System.currentTimeMillis()): String {
        val seq = (seqCounter.incrementAndGet() and 0x7FFFFFFF) % 1_679_616
        val tsPart = nowMs.coerceAtLeast(0L).toString(36).padStart(9, '0')
        val seqPart = seq.toString(36).padStart(4, '0')
        val randPart = ((Math.random() * 1_679_616).toInt().coerceIn(0, 1_679_615))
            .toString(36)
            .padStart(4, '0')
        return "${prefix}_${tsPart}_${seqPart}_${randPart}"
    }

    fun defaultQueueDir(context: Context): File =
        File(context.noBackupFilesDir, "pending_shares")

    fun stagePendingShare(queueDir: File, item: PendingShareRecord): File {
        synchronized(lock) {
            if (!queueDir.exists()) {
                queueDir.mkdirs()
                queueDir.setReadable(false, false)
                queueDir.setReadable(true, true)
                queueDir.setWritable(false, false)
                queueDir.setWritable(true, true)
                queueDir.setExecutable(false, false)
                queueDir.setExecutable(true, true)
            }
            val safeId = item.shareId.replace(Regex("[^A-Za-z0-9._-]"), "_")
            val finalFile = File(queueDir, "${item.createdAtMs}_${safeId}.json")
            val tmpFile = File(queueDir, ".${safeId}.${UUID.randomUUID()}.tmp")
            tmpFile.writeText(item.toJson().toString(), Charsets.UTF_8)
            tmpFile.setReadable(false, false)
            tmpFile.setReadable(true, true)
            tmpFile.setWritable(false, false)
            tmpFile.setWritable(true, true)
            if (!tmpFile.renameTo(finalFile)) {
                tmpFile.copyTo(finalFile, overwrite = true)
                tmpFile.delete()
            }
            return finalFile
        }
    }

    fun drainPendingShares(queueDir: File): List<PendingShareRecord> {
        synchronized(lock) {
            if (!queueDir.isDirectory) return emptyList()
            val files = queueDir.listFiles { f -> f.isFile && f.name.endsWith(".json") }
                ?.sortedBy { it.name }
                ?: return emptyList()
            val out = ArrayList<PendingShareRecord>(files.size)
            for (file in files) {
                runCatching {
                    val json = JSONObject(file.readText(Charsets.UTF_8))
                    out.add(PendingShareRecord.fromJson(json))
                }
                file.delete()
            }
            return out
        }
    }

    suspend fun deliverOrStageWithinDeadline(
        queueDir: File,
        serverLink: ServerLinkManager,
        share: PendingShareRecord,
        deadlineMs: Long = 3_500L
    ): Boolean {
        val delivered = withTimeoutOrNull(deadlineMs) {
            runCatching {
                if (share.isNewSession) {
                    val createBody = JSONObject()
                        .put("sessionID", share.sessionId)
                        .put("title", share.sessionTitle ?: "Shared thread")
                        .toString()
                    val (createStatus, createRespBody) = serverLink.performAuthenticatedRequest(
                        hostId = share.hostId,
                        method = "POST",
                        path = "/api/session",
                        query = null,
                        body = createBody,
                        timeoutMs = 2_800
                    )
                    val alreadyExists = createStatus == 409 || (createStatus == 400 && createRespBody.contains("already exists"))
                    if (createStatus !in 200..299 && !alreadyExists) return@runCatching false
                }

                val uploadedImages = JSONArray()
                val filePaths = ArrayList<String>()
                for (att in share.attachments) {
                    val upBody = JSONObject()
                        .put("fileName", att.fileName)
                        .put("mediaType", att.mediaType)
                        .put("base64Data", att.base64Data)
                    if (att.width != null) upBody.put("width", att.width)
                    if (att.height != null) upBody.put("height", att.height)
                    val (upStatus, upRespBody) = serverLink.performAuthenticatedRequest(
                        hostId = share.hostId,
                        method = "POST",
                        path = "/api/session/${share.sessionId}/upload",
                        query = null,
                        body = upBody.toString(),
                        timeoutMs = 3_000
                    )
                    if (upStatus != 200) return@runCatching false
                    val upJson = JSONObject(upRespBody)
                    val attObj = upJson.optJSONObject("attachment")
                    val imgObj = attObj?.optJSONObject("image")
                    if (imgObj != null) {
                        uploadedImages.put(imgObj)
                    } else {
                        val sp = attObj?.optString("storedPath", "").orEmpty()
                        if (sp.isNotEmpty()) {
                            filePaths.add(sp)
                        }
                    }
                }

                val promptText = if (filePaths.isEmpty()) {
                    share.prompt
                } else {
                    share.prompt + "\n\nAttached files:\n" + filePaths.joinToString("\n") { "- $it" }
                }
                val promptBody = JSONObject()
                    .put("prompt", promptText)
                    .put("clientMessageId", share.clientMessageId)
                    .put(
                        "metadata",
                        JSONObject()
                            .put("clientMessageId", share.clientMessageId)
                            .put("source", "psionic-mobile-share")
                    )
                if (uploadedImages.length() > 0) {
                    promptBody.put("images", uploadedImages)
                }
                val (pStatus, _) = serverLink.performAuthenticatedRequest(
                    hostId = share.hostId,
                    method = "POST",
                    path = "/api/session/${share.sessionId}/prompt",
                    query = null,
                    body = promptBody.toString(),
                    timeoutMs = 3_000
                )
                pStatus in 200..299
            }.getOrDefault(false)
        } ?: false

        if (!delivered) {
            stagePendingShare(queueDir, share)
        }
        return delivered
    }
}
