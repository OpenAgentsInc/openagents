package com.openagents.app

/**
 * Zero-plaintext FCM opaque wake push payload (`RFC-001` §2.3, `confect/shared/notifications.ts`).
 *
 * For `e2ee_pq` conversations, FCM sends a data-only message containing ONLY:
 * `{ mode: "opaque_wake", conversationId, eventSeq, triggerKind }`.
 * Any unexpected plaintext fields (`title`, `body`, `text`, `threadTitle`, `toolName`, etc.)
 * are stripped unconditionally before dispatch.
 */
data class OpaqueWakePayload(
    val mode: String,
    val conversationId: String,
    val eventSeq: Long,
    val triggerKind: String,
)

data class OpaqueWakeNotificationPreview(
    val title: String,
    val body: String,
    val conversationId: String,
    val eventSeq: Long,
    val deepLink: String,
)

object OpaqueWakeHandler {
    const val MODE_OPAQUE_WAKE = "opaque_wake"

    private val ALLOWED_KEYS = setOf("mode", "conversationId", "eventSeq", "triggerKind")
    private val SAFE_TRIGGER_KIND_RE = Regex("^[a-z0-9_]{1,48}$")

    /**
     * Optional on-device wake hook that fetches the encrypted event `(conversationId, eventSeq)`
     * and decrypts a local notification preview using the AndroidKeyStore-backed key.
     */
    @Volatile
    var onWakeReceived: ((OpaqueWakePayload) -> OpaqueWakeNotificationPreview?)? = null

    /**
     * Returns a sanitized copy of the incoming FCM data map containing ONLY the four opaque wake
     * routing fields. Strips all unexpected plaintext keys (`title`, `body`, `text`, `threadTitle`,
     * `toolName`, `alert`, etc.).
     */
    fun sanitizePayloadMap(data: Map<String, String>): Map<String, String> {
        val out = LinkedHashMap<String, String>(4)
        for (key in ALLOWED_KEYS) {
            val raw = data[key]?.trim()
            if (!raw.isNullOrEmpty()) {
                out[key] = raw
            }
        }
        return out
    }

    fun isOpaqueWake(data: Map<String, String>): Boolean =
        data["mode"]?.trim() == MODE_OPAQUE_WAKE

    fun parse(data: Map<String, String>): OpaqueWakePayload? {
        val clean = sanitizePayloadMap(data)
        if (clean["mode"] != MODE_OPAQUE_WAKE) return null

        val conversationId = clean["conversationId"] ?: return null
        if (!ApiSecurity.isSafeSessionId(conversationId)) return null

        val eventSeq = clean["eventSeq"]?.toLongOrNull() ?: return null
        if (eventSeq < 0L) return null

        val triggerKind = clean["triggerKind"] ?: return null
        if (!SAFE_TRIGGER_KIND_RE.matches(triggerKind)) return null

        return OpaqueWakePayload(
            mode = MODE_OPAQUE_WAKE,
            conversationId = conversationId,
            eventSeq = eventSeq,
            triggerKind = triggerKind,
        )
    }

    /**
     * Generic zero-plaintext notification copy used when offline or when no local decryptor hook
     * returned a decrypted preview.
     */
    fun defaultSafePreview(payload: OpaqueWakePayload): OpaqueWakeNotificationPreview {
        val body = when (payload.triggerKind) {
            "approval_pending" -> "Encrypted approval request. Open OpenAgents to review."
            "waiting_on_user" -> "Encrypted agent update waiting for your input."
            "ready_for_review" -> "Encrypted work is ready for review."
            "turn_completed" -> "Encrypted reply ready."
            "turn_failed" -> "Encrypted run needs attention."
            "turn_cancelled" -> "Encrypted run stopped."
            "turn_started" -> "Encrypted run started."
            "resolved" -> "Encrypted thread resolved."
            else -> "New encrypted update."
        }
        return OpaqueWakeNotificationPreview(
            title = "OpenAgents",
            body = body,
            conversationId = payload.conversationId,
            eventSeq = payload.eventSeq,
            deepLink = "openagents://chat/${payload.conversationId}",
        )
    }

    /**
     * Parses an incoming FCM `data` payload, strips any unexpected plaintext fields, invokes the
     * registered on-device wake decryptor hook (if present), and falls back safely to a generic
     * zero-plaintext preview on error or timeout.
     */
    fun handleIncomingData(data: Map<String, String>): OpaqueWakeNotificationPreview? {
        val payload = parse(data) ?: return null
        val decrypted = runCatching { onWakeReceived?.invoke(payload) }.getOrNull()
        return decrypted ?: defaultSafePreview(payload)
    }
}
