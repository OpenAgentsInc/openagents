package com.openagents.app

import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.net.ConnectException
import java.net.NoRouteToHostException
import java.net.SocketTimeoutException
import java.net.URI
import java.net.URLEncoder
import java.net.UnknownHostException
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import javax.net.ssl.SSLException

// ---- Live openagents.com SessionSnapshot Wire Models (1:1 parity with iOS MobileCloudSessionBridge.swift) ----

data class AppSnapshotActivityItem(
    val id: String,
    val kind: String, // "thought" | "said" | "command" | "view"
    val text: String,
    val command: String,
    val path: String,
    val found: Boolean,
    val exit: Int?,
    val timedOut: Boolean,
    val output: String,
    val running: Boolean,
    val interrupted: Boolean,
) {
    companion object {
        fun parse(obj: JSONObject, fallbackIndex: Int): AppSnapshotActivityItem? {
            val rawKind = obj.optString("kind", "").trim()
            if (rawKind !in setOf("thought", "said", "command", "view")) return null
            val id = obj.optString("id", "").ifEmpty { "act-$fallbackIndex" }
            val exitVal = if (obj.has("exit") && !obj.isNull("exit")) obj.optInt("exit") else null
            val timedOut = obj.optBoolean("timedOut", false) || obj.optBoolean("timed_out", false)
            return AppSnapshotActivityItem(
                id = id,
                kind = rawKind,
                text = obj.optString("text", ""),
                command = obj.optString("command", ""),
                path = obj.optString("path", ""),
                found = if (obj.has("found") && !obj.isNull("found")) obj.optBoolean("found", true) else true,
                exit = exitVal,
                timedOut = timedOut,
                output = obj.optString("output", ""),
                running = obj.optBoolean("running", false),
                interrupted = obj.optBoolean("interrupted", false),
            )
        }
    }
}

data class AppSnapshotMessage(
    val id: String,
    val role: String,
    val turn: Int,
    val thinking: String,
    val text: String,
    val activity: List<AppSnapshotActivityItem>,
    val ending: String?,
    val streaming: Boolean,
) {
    companion object {
        fun parse(obj: JSONObject, fallbackIndex: Int): AppSnapshotMessage? {
            val role = obj.optString("role", "")
            if (role != "user" && role != "assistant") return null
            val id = obj.optString("id", "").ifEmpty { "msg-$fallbackIndex" }
            val turn = obj.optInt("turn", 0)
            val thinking = obj.optString("thinking", "")
            val text = obj.optString("text", "")
            val ending = obj.optString("ending", "").ifEmpty { null }
            val streaming = obj.optBoolean("streaming", false)

            val activity = mutableListOf<AppSnapshotActivityItem>()
            val rawActivity = obj.optJSONArray("activity")
            if (rawActivity != null && rawActivity.length() > 0) {
                for (i in 0 until rawActivity.length()) {
                    val row = rawActivity.optJSONObject(i) ?: continue
                    AppSnapshotActivityItem.parse(row, i + 1)?.let { activity.add(it) }
                }
            } else if (role == "assistant") {
                if (thinking.isNotEmpty()) {
                    activity.add(
                        AppSnapshotActivityItem(
                            id = "$id-thought-1",
                            kind = "thought",
                            text = thinking,
                            command = "",
                            path = "",
                            found = true,
                            exit = null,
                            timedOut = false,
                            output = "",
                            running = streaming && text.isEmpty(),
                            interrupted = false,
                        )
                    )
                }
                val rawTools = obj.optJSONArray("tools")
                if (rawTools != null) {
                    for (i in 0 until rawTools.length()) {
                        val row = rawTools.optJSONObject(i) ?: continue
                        val tKind = row.optString("kind", "command")
                        val tid = row.optString("id", "").ifEmpty { "$id-tool-${i + 1}" }
                        if (tKind == "view") {
                            activity.add(
                                AppSnapshotActivityItem(
                                    id = tid,
                                    kind = "view",
                                    text = "",
                                    command = "",
                                    path = row.optString("path", ""),
                                    found = row.optBoolean("found", true),
                                    exit = null,
                                    timedOut = false,
                                    output = "",
                                    running = false,
                                    interrupted = false,
                                )
                            )
                        } else {
                            val exitVal = if (row.has("exit") && !row.isNull("exit")) row.optInt("exit") else null
                            val timedOut = row.optBoolean("timedOut", false) || row.optBoolean("timed_out", false)
                            activity.add(
                                AppSnapshotActivityItem(
                                    id = tid,
                                    kind = "command",
                                    text = "",
                                    command = row.optString("command", "command").ifEmpty { "command" },
                                    path = "",
                                    found = true,
                                    exit = exitVal,
                                    timedOut = timedOut,
                                    output = row.optString("output", ""),
                                    running = exitVal == null && !timedOut && streaming,
                                    interrupted = false,
                                )
                            )
                        }
                    }
                }
            }

            return AppSnapshotMessage(
                id = id,
                role = role,
                turn = turn,
                thinking = thinking,
                text = text,
                activity = activity,
                ending = ending,
                streaming = streaming,
            )
        }
    }
}

data class AppSnapshotPendingPermit(
    val ticket: Int,
    val kind: String,
    val question: Boolean,
    val title: String,
    val command: String,
    val options: List<String>,
) {
    companion object {
        fun parse(obj: JSONObject): AppSnapshotPendingPermit? {
            if (!obj.has("ticket") || obj.isNull("ticket")) return null
            val ticket = obj.optInt("ticket", -1)
            if (ticket < 0) return null
            val opts = mutableListOf<String>()
            val rawOpts = obj.optJSONArray("options")
            if (rawOpts != null) {
                for (i in 0 until rawOpts.length()) {
                    val s = rawOpts.optString(i, "")
                    if (s.isNotEmpty()) opts.add(s)
                }
            }
            return AppSnapshotPendingPermit(
                ticket = ticket,
                kind = obj.optString("kind", "permit").ifEmpty { "permit" },
                question = obj.optBoolean("question", false),
                title = obj.optString("title", ""),
                command = obj.optString("command", ""),
                options = opts,
            )
        }
    }
}

data class AppSessionStats(
    val inputTokens: Int,
    val outputTokens: Int,
    val reasoningTokens: Int,
    val cacheReadTokens: Int,
    val cacheWriteTokens: Int,
    val costUsd: Double,
) {
    companion object {
        fun parse(obj: JSONObject): AppSessionStats? {
            val inputTokens = optFirstInt(obj, "inputTokens", "input_tokens", "promptTokens")
            val outputTokens = optFirstInt(obj, "outputTokens", "output_tokens", "completionTokens")
            val reasoningTokens = optFirstInt(obj, "reasoningTokens", "reasoning_tokens")
            val cacheReadTokens = optFirstInt(obj, "cacheReadTokens", "cache_read_tokens")
            val cacheWriteTokens = optFirstInt(obj, "cacheWriteTokens", "cache_write_tokens")
            val costUsd = when {
                obj.has("costUsd") && !obj.isNull("costUsd") -> obj.optDouble("costUsd", 0.0)
                obj.has("cost_usd") && !obj.isNull("cost_usd") -> obj.optDouble("cost_usd", 0.0)
                else -> 0.0
            }
            if (inputTokens == 0 && outputTokens == 0 && reasoningTokens == 0 && costUsd == 0.0) {
                return null
            }
            return AppSessionStats(
                inputTokens = inputTokens,
                outputTokens = outputTokens,
                reasoningTokens = reasoningTokens,
                cacheReadTokens = cacheReadTokens,
                cacheWriteTokens = cacheWriteTokens,
                costUsd = costUsd,
            )
        }

        private fun optFirstInt(obj: JSONObject, vararg keys: String): Int {
            for (key in keys) {
                if (obj.has(key) && !obj.isNull(key)) {
                    return obj.optInt(key, 0)
                }
            }
            return 0
        }
    }
}

data class AppSessionSnapshot(
    val sessionId: String,
    val seq: Int,
    val status: String,
    val activeTurn: Int,
    val cwd: String,
    val model: String,
    val stats: AppSessionStats?,
    val messages: List<AppSnapshotMessage>,
    val pendingPermit: AppSnapshotPendingPermit?,
    val lastError: String?,
) {
    companion object {
        fun parse(obj: JSONObject): AppSessionSnapshot? {
            val sessionId = obj.optString("sessionId", "")
            if (sessionId.isEmpty()) return null
            val rawMessages = obj.optJSONArray("messages")
            val messages = mutableListOf<AppSnapshotMessage>()
            if (rawMessages != null) {
                for (i in 0 until rawMessages.length()) {
                    val row = rawMessages.optJSONObject(i) ?: continue
                    AppSnapshotMessage.parse(row, i + 1)?.let { messages.add(it) }
                }
            }
            val stats = obj.optJSONObject("stats")?.let { AppSessionStats.parse(it) }
            val permit = obj.optJSONObject("pendingPermit")?.let { AppSnapshotPendingPermit.parse(it) }
            val lastError = obj.optString("lastError", "").ifEmpty { null }
            return AppSessionSnapshot(
                sessionId = sessionId,
                seq = obj.optInt("seq", 0),
                status = obj.optString("status", "ready").ifEmpty { "ready" },
                activeTurn = obj.optInt("activeTurn", 0),
                cwd = obj.optString("cwd", ""),
                model = obj.optString("model", ""),
                stats = stats,
                messages = messages,
                pendingPermit = permit,
                lastError = lastError,
            )
        }

        fun parseJson(raw: String): AppSessionSnapshot? {
            val trimmed = raw.trim()
            if (trimmed.isEmpty()) return null
            return try {
                parse(JSONObject(trimmed))
            } catch (_: Exception) {
                null
            }
        }
    }
}

// ---- Incremental SessionSnapshot -> OpenAgentsApp Event Differ ----

class AppSessionSnapshotDiffer(
    targetTurn: Int,
    baselineAssistantCount: Int,
) {
    val targetTurn: Int = maxOf(1, targetTurn)
    val baselineAssistantCount: Int = maxOf(0, baselineAssistantCount)

    private var matchedAssistantId: String? = null
    private val thoughtEmitted = mutableMapOf<Int, String>()
    private val saidCompleted = mutableSetOf<Int>()
    private val commandAskEmitted = mutableSetOf<Int>()
    private val commandSettled = mutableSetOf<Int>()
    private val viewEmitted = mutableSetOf<Int>()
    private var emittedReplyText: String = ""
    var isFinished: Boolean = false
        private set

    companion object {
        fun fromTurnStartSnapshot(snapshot: AppSessionSnapshot): AppSessionSnapshotDiffer {
            val priorAssistants = snapshot.messages.count { it.role == "assistant" }
            return AppSessionSnapshotDiffer(
                targetTurn = maxOf(1, snapshot.activeTurn),
                baselineAssistantCount = priorAssistants,
            )
        }

        private fun normalizeEnding(rawEnding: String, snapshotStatus: String): String {
            return when (rawEnding.lowercase()) {
                "" -> if (snapshotStatus == "error" || snapshotStatus == "exited") "error" else "finished"
                "finished", "completed", "end_turn", "done" -> "finished"
                "interrupted", "stopped", "cancelled", "canceled" -> "interrupted"
                "usage_limit" -> "usage_limit"
                "auth_required" -> "auth_required"
                "failed", "error" -> "error"
                else -> rawEnding.lowercase()
            }
        }
    }

    fun apply(snapshot: AppSessionSnapshot): List<JSONObject> {
        if (isFinished) return emptyList()

        val msg = resolveTargetAssistant(snapshot)
        if (msg == null) {
            val trimmedErr = (snapshot.lastError ?: "").trim()
            if (snapshot.status == "error" || snapshot.status == "exited" || (snapshot.status == "ready" && trimmedErr.isNotEmpty())) {
                isFinished = true
                return listOf(
                    JSONObject().apply {
                        put("kind", "ended")
                        put("ending", "error")
                        put("text", trimmedErr.ifEmpty { "OpenAgents Cloud turn failed." })
                    }
                )
            }
            return emptyList()
        }

        matchedAssistantId = msg.id
        val events = mutableListOf<JSONObject>()

        val rawEnding = (msg.ending ?: "").trim()
        val isTerminal = !msg.streaming || rawEnding.isNotEmpty() || snapshot.status == "error" || snapshot.status == "exited"
        val normalizedEnding = normalizeEnding(rawEnding, snapshot.status)
        val isErrorEnding = normalizedEnding in setOf("error", "usage_limit", "auth_required")
        val trimmedLastError = (snapshot.lastError ?: "").trim()
        val resolvedErrorText = when {
            trimmedLastError.isNotEmpty() -> trimmedLastError
            isErrorEnding -> msg.text.trim().ifEmpty { "OpenAgents Cloud turn failed." }
            else -> ""
        }

        // 1. Chronological activity items (append-only by index)
        for ((idx, item) in msg.activity.withIndex()) {
            when (item.kind) {
                "thought" -> {
                    val current = item.text
                    val prev = thoughtEmitted[idx]
                    if (prev != null) {
                        if (current.length > prev.length && current.startsWith(prev)) {
                            val delta = current.substring(prev.length)
                            if (delta.isNotEmpty()) {
                                events.add(JSONObject().put("kind", "thought").put("text", delta))
                                thoughtEmitted[idx] = current
                            }
                        }
                    } else if (current.isNotEmpty()) {
                        events.add(JSONObject().put("kind", "thought").put("text", current))
                        thoughtEmitted[idx] = current
                        emittedReplyText = ""
                    }
                }

                "said" -> {
                    if (idx !in saidCompleted) {
                        val saidText = item.text.trim()
                        if (saidText.isNotEmpty()) {
                            val emittedTrim = emittedReplyText.trim()
                            when {
                                saidText == emittedTrim || emittedReplyText.startsWith(saidText) -> Unit
                                emittedReplyText.isNotEmpty() && saidText.startsWith(emittedReplyText) -> {
                                    val suffix = saidText.substring(emittedReplyText.length)
                                    if (suffix.isNotEmpty()) {
                                        events.add(JSONObject().put("kind", "reply").put("text", suffix))
                                    }
                                    emittedReplyText = saidText
                                }
                                emittedTrim.isNotEmpty() && saidText.startsWith(emittedTrim) -> {
                                    val suffix = saidText.substring(emittedTrim.length)
                                    if (suffix.isNotEmpty()) {
                                        events.add(JSONObject().put("kind", "reply").put("text", suffix))
                                    }
                                    emittedReplyText = saidText
                                }
                                else -> {
                                    events.add(JSONObject().put("kind", "reply").put("text", saidText))
                                    emittedReplyText = saidText
                                }
                            }
                        }
                        saidCompleted.add(idx)
                    }
                }

                "command" -> {
                    val cmd = item.command.ifEmpty { "command" }
                    if (item.running && !isTerminal) {
                        if (idx !in commandAskEmitted) {
                            commandAskEmitted.add(idx)
                            events.add(
                                JSONObject()
                                    .put("kind", "ask")
                                    .put("command", cmd)
                                    .put("ticket", idx + 1)
                            )
                            emittedReplyText = ""
                        }
                    } else if (idx !in commandSettled) {
                        commandAskEmitted.add(idx)
                        commandSettled.add(idx)
                        events.add(
                            JSONObject()
                                .put("kind", "command")
                                .put("command", cmd)
                                .put("exit", item.exit ?: 0)
                                .put("timed_out", item.timedOut)
                                .put("output", item.output)
                        )
                        emittedReplyText = ""
                    }
                }

                "view" -> {
                    if ((!item.running || isTerminal) && idx !in viewEmitted) {
                        viewEmitted.add(idx)
                        events.add(
                            JSONObject()
                                .put("kind", "view")
                                .put("path", item.path)
                                .put("found", item.found)
                        )
                        emittedReplyText = ""
                    }
                }
            }
        }

        // 2. Reply text prefix delta (avoiding duplicate error echo)
        val msgTrimmed = msg.text.trim()
        val isPureErrorEcho =
            isTerminal && isErrorEnding && emittedReplyText.isEmpty() && resolvedErrorText.isNotEmpty() && msgTrimmed == resolvedErrorText
        if (!isPureErrorEcho && msg.text.isNotEmpty()) {
            if (emittedReplyText.isEmpty()) {
                events.add(JSONObject().put("kind", "reply").put("text", msg.text))
                emittedReplyText = msg.text
            } else if (msg.text.length > emittedReplyText.length && msg.text.startsWith(emittedReplyText)) {
                val delta = msg.text.substring(emittedReplyText.length)
                if (delta.isNotEmpty()) {
                    events.add(JSONObject().put("kind", "reply").put("text", delta))
                    emittedReplyText = msg.text
                }
            }
        }

        // 3. Terminal ended event exactly once
        if (isTerminal) {
            isFinished = true
            events.add(
                JSONObject()
                    .put("kind", "ended")
                    .put("ending", normalizedEnding)
                    .put("text", if (isErrorEnding) resolvedErrorText else "")
            )
        }

        return events
    }

    private fun resolveTargetAssistant(snapshot: AppSessionSnapshot): AppSnapshotMessage? {
        matchedAssistantId?.let { id ->
            snapshot.messages.firstOrNull { it.id == id && it.role == "assistant" }?.let { return it }
        }
        val assistants = snapshot.messages.filter { it.role == "assistant" }
        assistants.lastOrNull { it.turn >= targetTurn }?.let { return it }
        if (assistants.size > baselineAssistantCount) {
            return assistants.lastOrNull()
        }
        return null
    }
}

// ---- Byte-Safe SSE Frame Parser ----

data class AppSSEFrame(
    val event: String,
    val data: String,
)

class AppSSEFrameParser {
    private val lineBuffer = ByteArrayOutputStream()
    private var currentEvent: String = ""
    private val currentDataLines = mutableListOf<String>()

    fun append(byte: Int): AppSSEFrame? {
        val b = byte and 0xFF
        if (b == 0x0A) { // '\n'
            val raw = lineBuffer.toByteArray()
            lineBuffer.reset()
            val len = if (raw.isNotEmpty() && raw[raw.size - 1] == 0x0D.toByte()) raw.size - 1 else raw.size
            val line = String(raw, 0, len, StandardCharsets.UTF_8)
            return processLine(line)
        }
        lineBuffer.write(b)
        return null
    }

    fun append(bytes: ByteArray, length: Int = bytes.size): List<AppSSEFrame> {
        val frames = mutableListOf<AppSSEFrame>()
        for (i in 0 until length) {
            append(bytes[i].toInt())?.let { frames.add(it) }
        }
        return frames
    }

    fun finish(): AppSSEFrame? {
        if (lineBuffer.size() > 0) {
            val raw = lineBuffer.toByteArray()
            lineBuffer.reset()
            val len = if (raw.isNotEmpty() && raw[raw.size - 1] == 0x0D.toByte()) raw.size - 1 else raw.size
            val line = String(raw, 0, len, StandardCharsets.UTF_8)
            processLine(line)
        }
        return flushFrame()
    }

    private fun processLine(line: String): AppSSEFrame? {
        if (line.isEmpty()) return flushFrame()
        if (line.startsWith(":")) return null
        if (line.startsWith("event:")) {
            var v = line.substring("event:".length)
            if (v.startsWith(" ")) v = v.substring(1)
            currentEvent = v
            return null
        }
        if (line.startsWith("data:")) {
            var v = line.substring("data:".length)
            if (v.startsWith(" ")) v = v.substring(1)
            currentDataLines.add(v)
            return null
        }
        return null
    }

    private fun flushFrame(): AppSSEFrame? {
        if (currentDataLines.isEmpty()) {
            currentEvent = ""
            return null
        }
        val frame = AppSSEFrame(
            event = currentEvent,
            data = currentDataLines.joinToString("\n"),
        )
        currentEvent = ""
        currentDataLines.clear()
        return frame
    }
}

// ---- Security & PKCE Helpers ----

object ApiSecurity {
    fun validatedApiUrl(rawPath: String, apiOrigin: String): String {
        val trimmed = rawPath.trim()
        if (!trimmed.startsWith("/api/") || trimmed.startsWith("//") || trimmed.contains('\r') || trimmed.contains('\n')) {
            throw IllegalArgumentException("Only relative /api/ paths are allowed")
        }
        val base = apiOrigin.trimEnd('/')
        val full = "$base$trimmed"
        val parsed = URI(full)
        val scheme = (parsed.scheme ?: "").lowercase()
        if (scheme != "https" && scheme != "http") {
            throw IllegalArgumentException("Invalid API URL scheme")
        }
        return full
    }

    fun isSafeSessionId(id: String): Boolean {
        if (id.isEmpty() || id.length > 64) return false
        return id.all { ch ->
            (ch in 'a'..'z') || (ch in 'A'..'Z') || (ch in '0'..'9') || ch == '.' || ch == '_' || ch == '-'
        }
    }

    fun isAllowedExternalUrl(rawUrl: String): Boolean {
        return try {
            val uri = URI(rawUrl.trim())
            val scheme = (uri.scheme ?: "").lowercase()
            (scheme == "https" || scheme == "http") && !uri.host.isNullOrBlank()
        } catch (_: Exception) {
            false
        }
    }

    fun isProtectedHeader(headerName: String): Boolean {
        return when (headerName.trim().lowercase()) {
            "authorization", "cookie", "host", "origin" -> true
            else -> false
        }
    }

    const val TRUSTED_WEBUI_HOST = "appassets.androidplatform.net"
    const val TRUSTED_WEBUI_ORIGIN = "https://$TRUSTED_WEBUI_HOST"

    fun isTrustedWebUiUrl(rawUrl: String?): Boolean {
        val trimmed = rawUrl?.trim().orEmpty()
        if (trimmed.isEmpty()) return false
        return try {
            val uri = URI(trimmed)
            val scheme = (uri.scheme ?: "").lowercase()
            val host = (uri.host ?: "").lowercase()
            val port = uri.port
            scheme == "https" &&
                host == TRUSTED_WEBUI_HOST &&
                (port == -1 || port == 443) &&
                uri.rawUserInfo == null
        } catch (_: Exception) {
            false
        }
    }

    fun isTrustedBootstrapScriptRequest(headers: Map<String, String>): Boolean {
        var fetchSite: String? = null
        var fetchDest: String? = null
        var origin: String? = null
        var referer: String? = null
        for ((k, v) in headers) {
            when (k.trim().lowercase()) {
                "sec-fetch-site" -> fetchSite = v.trim().lowercase()
                "sec-fetch-dest" -> fetchDest = v.trim().lowercase()
                "origin" -> origin = v.trim()
                "referer" -> referer = v.trim()
            }
        }
        if (fetchSite != null && fetchSite != "same-origin" && fetchSite != "none") {
            return false
        }
        if (fetchDest != null && fetchDest != "script" && fetchDest != "empty") {
            return false
        }
        if (origin != null && !origin.equals(TRUSTED_WEBUI_ORIGIN, ignoreCase = true)) {
            return false
        }
        if (referer != null && !isTrustedWebUiUrl(referer)) {
            return false
        }
        return true
    }

    fun isSafeAssetRelativePath(rawPath: String): Boolean {
        val clean = rawPath.trim().removePrefix("/")
        if (clean.isEmpty()) return true
        if (clean.contains("..") || clean.contains("\\") || clean.contains('\u0000')) return false
        return true
    }

    /**
     * Returns true when `err` failed strictly before a TCP connection could be established
     * (DNS lookup or socket connect failure), making an immediate retry safe even for POST/PATCH.
     */
    fun isRetryablePreConnectException(err: Throwable?): Boolean {
        var cur: Throwable? = err
        var depth = 0
        while (cur != null && depth < 6) {
            if (cur is UnknownHostException || cur is ConnectException || cur is NoRouteToHostException) {
                return true
            }
            cur = cur.cause
            depth += 1
        }
        return false
    }

    /**
     * Maps raw Java/Bionic socket & DNS exceptions (e.g. `Unable to resolve host "openagents.com":
     * No address associated with hostname`) to clean user-facing error copy.
     */
    fun friendlyCloudError(
        err: Throwable?,
        fallback: String = "Could not reach OpenAgents Cloud. Check your connection and try again.",
    ): String {
        var cur: Throwable? = err
        var depth = 0
        while (cur != null && depth < 6) {
            when (cur) {
                is UnknownHostException, is ConnectException, is NoRouteToHostException ->
                    return "Could not reach OpenAgents Cloud. Check your internet connection and try again."
                is SocketTimeoutException ->
                    return "OpenAgents Cloud request timed out. Check your connection and try again."
                is SSLException ->
                    return "Secure connection to OpenAgents Cloud failed. Check your network and try again."
            }
            cur = cur.cause
            depth += 1
        }
        val msg = err?.message?.trim().orEmpty()
        if (msg.contains("Unable to resolve host", ignoreCase = true) ||
            msg.contains("No address associated with hostname", ignoreCase = true)
        ) {
            return "Could not reach OpenAgents Cloud. Check your internet connection and try again."
        }
        return msg.ifEmpty { fallback }
    }

    /**
     * Returns the longest prefix length `0..bytes.size` that ends on a complete UTF-8 codepoint
     * boundary so streaming chunk flushes never split multi-byte characters into U+FFFD.
     */
    fun utf8SafeFlushPrefixLength(bytes: ByteArray): Int {
        val n = bytes.size
        if (n == 0) return 0
        var leadIdx = n - 1
        var continuations = 0
        while (leadIdx >= 0 && continuations < 3 && (bytes[leadIdx].toInt() and 0xC0) == 0x80) {
            leadIdx -= 1
            continuations += 1
        }
        if (leadIdx < 0) return n
        val lead = bytes[leadIdx].toInt() and 0xFF
        val expectedLen = when {
            (lead and 0x80) == 0x00 -> 1
            (lead and 0xE0) == 0xC0 -> 2
            (lead and 0xF0) == 0xE0 -> 3
            (lead and 0xF8) == 0xF0 -> 4
            else -> 1
        }
        val actualLen = n - leadIdx
        return if (actualLen < expectedLen) leadIdx else n
    }
}

data class WorkOSPKCE(
    val verifier: String,
    val challenge: String,
    val state: String,
    val redirectUri: String,
    val authorizeUrl: String,
)

object PkceHelper {
    private val rng = SecureRandom()

    fun base64UrlEncode(bytes: ByteArray): String =
        Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)

    fun createPkce(
        clientId: String,
        provider: String?,
        loginHint: String?,
        redirectUri: String = "openagents://auth/callback",
        workosOrigin: String = "https://api.workos.com",
    ): WorkOSPKCE {
        require(clientId.isNotBlank() && redirectUri.isNotBlank()) { "WorkOS sign-in is not configured." }
        val vBytes = ByteArray(32).also { rng.nextBytes(it) }
        val sBytes = ByteArray(32).also { rng.nextBytes(it) }
        val verifier = base64UrlEncode(vBytes)
        val digest = MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray(StandardCharsets.UTF_8))
        val challenge = base64UrlEncode(digest)
        val state = base64UrlEncode(sBytes)

        val params = linkedMapOf(
            "client_id" to clientId,
            "redirect_uri" to redirectUri,
            "response_type" to "code",
            "code_challenge" to challenge,
            "code_challenge_method" to "S256",
            "state" to state,
        )
        if (!provider.isNullOrBlank()) params["provider"] = provider
        if (!loginHint.isNullOrBlank()) params["login_hint"] = loginHint

        val query = params.entries.joinToString("&") { (k, v) ->
            "${URLEncoder.encode(k, "UTF-8")}=${URLEncoder.encode(v, "UTF-8")}"
        }
        val base = workosOrigin.trimEnd('/')
        return WorkOSPKCE(
            verifier = verifier,
            challenge = challenge,
            state = state,
            redirectUri = redirectUri,
            authorizeUrl = "$base/user_management/authorize?$query",
        )
    }

    fun constantTimeEquals(a: String, b: String): Boolean {
        val ab = a.toByteArray(StandardCharsets.UTF_8)
        val bb = b.toByteArray(StandardCharsets.UTF_8)
        if (ab.isEmpty() || ab.size != bb.size) return false
        var diff = 0
        for (i in ab.indices) {
            diff = diff or (ab[i].toInt() xor bb[i].toInt())
        }
        return diff == 0
    }

    fun extractCallbackCode(callbackUrl: String, expectedState: String): String {
        val uri = URI(callbackUrl)
        val rawQuery = uri.rawQuery ?: throw IllegalArgumentException("Sign-in did not return an authorization code.")
        val map = mutableMapOf<String, String>()
        for (pair in rawQuery.split("&")) {
            if (pair.isEmpty()) continue
            val idx = pair.indexOf('=')
            val key = if (idx >= 0) java.net.URLDecoder.decode(pair.substring(0, idx), "UTF-8") else pair
            val value = if (idx >= 0) java.net.URLDecoder.decode(pair.substring(idx + 1), "UTF-8") else ""
            if (key !in map) map[key] = value
        }
        val err = map["error"]
        if (!err.isNullOrEmpty()) {
            throw IllegalArgumentException(map["error_description"]?.ifEmpty { null } ?: "Sign-in was cancelled or denied.")
        }
        val gotState = map["state"] ?: ""
        if (gotState.isEmpty() || !constantTimeEquals(gotState, expectedState)) {
            throw IllegalArgumentException("Sign-in state did not match. Try again.")
        }
        val code = map["code"] ?: ""
        if (code.isEmpty()) {
            throw IllegalArgumentException("Sign-in did not return an authorization code.")
        }
        return code
    }
}
