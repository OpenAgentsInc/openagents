package com.openagents.psioniccode

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.RemoteInput
import androidx.core.content.ContextCompat
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

sealed class DecryptedPushNotificationPlan {
    data object Ignored : DecryptedPushNotificationPlan()

    data class SilentClear(
        val collapseTag: String,
        val hostId: String,
        val sessionId: String,
        val approvalId: String?
    ) : DecryptedPushNotificationPlan()

    data class DisplayBanner(
        val collapseTag: String,
        val title: String,
        val body: String,
        val subText: String?,
        val hostId: String,
        val sessionId: String,
        val approvalId: String,
        val truncated: Boolean,
        val canInlineApprove: Boolean,
        val actionIds: List<String>
    ) : DecryptedPushNotificationPlan()
}

/**
 * Android FCM background push handler (`#15036`) decrypting `notify.openagents.com` V2 E2EE
 * envelopes on-device (`ECDH P-256` + `HKDF-SHA256` + `AES-256-GCM`) and gating 1-tap
 * `ALLOW_ONCE` / `DENY` / `INLINE_REPLY` actions via `#authority` Coax
 * `PmcNativeBridge.canInlineApprove(truncated, approvalId.isNotEmpty())`.
 */
class PsionicMessagingService : FirebaseMessagingService() {
    private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    override fun onNewToken(token: String) {
        super.onNewToken(token)
        val appCtx = applicationContext
        serviceScope.launch {
            val vault = KeystoreHostVault.getInstance(appCtx)
            vault.setCachedPushDeviceToken(token)
            val link = ServerLinkManager(vault = vault, context = appCtx)
            try {
                link.rotatePushDeviceTokenIfOptedIn(token)
            } finally {
                link.shutdown()
            }
        }
    }

    override fun onMessageReceived(message: RemoteMessage) {
        super.onMessageReceived(message)
        val data = message.data
        if (data.isEmpty()) return
        val appCtx = applicationContext
        val vault = KeystoreHostVault.getInstance(appCtx)
        val plan = evaluateDecryptedPushPlan(data, vault)
        applyNotificationPlan(appCtx, plan)
    }

    companion object {
        const val CHANNEL_APPROVALS = "psionic_push_approvals"
        const val CHANNEL_ACTIVITY = "psionic_push_activity"
        const val NOTIFICATION_ID = 49375

        const val ACTION_ALLOW_ONCE = "ALLOW_ONCE"
        const val ACTION_DENY = "DENY"
        const val ACTION_INLINE_REPLY = "INLINE_REPLY"
        const val ACTION_OPEN_IN_APP = "OPEN_IN_APP"
        const val REMOTE_INPUT_REPLY_KEY = "psionic_inline_reply_text"

        const val EXTRA_PUSH_ACTION = "com.openagents.psioniccode.EXTRA_PUSH_ACTION"
        const val EXTRA_HOST_ID = "com.openagents.psioniccode.EXTRA_HOST_ID"
        const val EXTRA_SESSION_ID = "com.openagents.psioniccode.EXTRA_SESSION_ID"
        const val EXTRA_APPROVAL_ID = "com.openagents.psioniccode.EXTRA_APPROVAL_ID"
        const val EXTRA_COLLAPSE_TAG = "com.openagents.psioniccode.EXTRA_COLLAPSE_TAG"
        const val EXTRA_TRUNCATED = "com.openagents.psioniccode.EXTRA_TRUNCATED"

        fun evaluateDecryptedPushPlan(
            data: Map<String, String>,
            vault: HostCredentialVault
        ): DecryptedPushNotificationPlan {
            val fields = PushE2eeCrypto.extractEnvelopeFields(data)
                ?: return DecryptedPushNotificationPlan.Ignored
            val keyPair = vault.getOrCreatePushKeyPair()
            val payload = runCatching {
                PushE2eeCrypto.decryptPayloadV2(
                    privateKeyPkcs8Base64Url = keyPair.privateKeyPkcs8Base64Url,
                    epkBase64Url = fields.epk,
                    ivBase64Url = fields.iv,
                    boxBase64Url = fields.box
                )
            }.getOrNull() ?: return DecryptedPushNotificationPlan.Ignored

            val fallbackCollapse = if (!payload.approvalId.isNullOrEmpty()) {
                "${payload.sessionId}:${payload.approvalId}"
            } else {
                "${payload.sessionId}:latest"
            }
            val collapseTag = (payload.collapseId ?: fields.collapseId ?: fallbackCollapse).trim()

            if (payload.kind == "clear" || fields.silent) {
                return DecryptedPushNotificationPlan.SilentClear(
                    collapseTag = collapseTag,
                    hostId = payload.hostId,
                    sessionId = payload.sessionId,
                    approvalId = payload.approvalId
                )
            }

            val cleanHost = ServerLinkManager.sanitizeHostLabel(payload.hostName)
            val cleanTitle = payload.title?.trim().orEmpty()
            val bannerTitle = if (cleanTitle.isEmpty()) cleanHost else "$cleanHost · $cleanTitle"

            val approvalId = payload.approvalId?.trim().orEmpty()
            val isApprovalOrQuestion = payload.kind == "approval" || payload.kind == "question"
            val canInlineApprove = isApprovalOrQuestion &&
                PmcNativeBridge.canInlineApprove(payload.truncated, approvalId.isNotEmpty())

            val subText = when {
                payload.kind == "question" || payload.approvalKind == "question" -> "Question"
                payload.kind == "approval" && !payload.toolName.isNullOrBlank() -> "Approval · ${payload.toolName}"
                payload.kind == "approval" -> "Approval required"
                payload.kind == "error" -> "Turn failed"
                payload.kind == "ready" -> "Turn complete"
                else -> null
            }

            val rawBody = (payload.summary ?: payload.commandPreview).orEmpty().trim()
            val body = if (payload.truncated && isApprovalOrQuestion) {
                val preview = rawBody.ifEmpty { "Command preview truncated." }
                "$preview — Open in Psionic Code"
            } else {
                rawBody.ifEmpty { "Open in Psionic Code" }
            }

            val actions = if (canInlineApprove) {
                if (payload.kind == "question" || payload.approvalKind == "question") {
                    listOf(ACTION_INLINE_REPLY, ACTION_ALLOW_ONCE, ACTION_DENY)
                } else {
                    listOf(ACTION_ALLOW_ONCE, ACTION_DENY)
                }
            } else {
                listOf(ACTION_OPEN_IN_APP)
            }

            return DecryptedPushNotificationPlan.DisplayBanner(
                collapseTag = collapseTag,
                title = bannerTitle,
                body = body,
                subText = subText,
                hostId = payload.hostId,
                sessionId = payload.sessionId,
                approvalId = approvalId,
                truncated = payload.truncated,
                canInlineApprove = canInlineApprove,
                actionIds = actions
            )
        }

        fun ensureChannels(context: Context) {
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
                ?: return
            val approvals = NotificationChannel(
                CHANNEL_APPROVALS,
                "Tool approvals",
                NotificationManager.IMPORTANCE_HIGH
            ).apply {
                description = "Pending tool approvals and questions from paired computers"
            }
            val activity = NotificationChannel(
                CHANNEL_ACTIVITY,
                "Turn updates",
                NotificationManager.IMPORTANCE_DEFAULT
            ).apply {
                description = "Background turn completion notifications"
            }
            nm.createNotificationChannel(approvals)
            nm.createNotificationChannel(activity)
        }

        fun applyNotificationPlan(context: Context, plan: DecryptedPushNotificationPlan) {
            when (plan) {
                is DecryptedPushNotificationPlan.Ignored -> return
                is DecryptedPushNotificationPlan.SilentClear -> {
                    NotificationManagerCompat.from(context).cancel(plan.collapseTag, NOTIFICATION_ID)
                }
                is DecryptedPushNotificationPlan.DisplayBanner -> {
                    ensureChannels(context)
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                        ContextCompat.checkSelfPermission(
                            context,
                            Manifest.permission.POST_NOTIFICATIONS
                        ) != PackageManager.PERMISSION_GRANTED
                    ) {
                        return
                    }

                    val deepLinkUri = Uri.Builder()
                        .scheme("psioniccode")
                        .authority("session")
                        .appendQueryParameter("hostId", plan.hostId)
                        .appendQueryParameter("sessionId", plan.sessionId)
                        .build()
                    val openIntent = Intent(context, MainActivity::class.java).apply {
                        action = Intent.ACTION_VIEW
                        data = deepLinkUri
                        flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
                    }
                    val openPending = PendingIntent.getActivity(
                        context,
                        plan.collapseTag.hashCode(),
                        openIntent,
                        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                    )

                    val channelId = if (plan.approvalId.isNotEmpty()) CHANNEL_APPROVALS else CHANNEL_ACTIVITY
                    val builder = NotificationCompat.Builder(context, channelId)
                        .setSmallIcon(android.R.drawable.stat_notify_chat)
                        .setColor(Color.BLACK)
                        .setContentTitle(plan.title)
                        .setContentText(plan.body)
                        .setStyle(NotificationCompat.BigTextStyle().bigText(plan.body))
                        .setContentIntent(openPending)
                        .setAutoCancel(true)
                        .setPriority(
                            if (plan.approvalId.isNotEmpty()) {
                                NotificationCompat.PRIORITY_HIGH
                            } else {
                                NotificationCompat.PRIORITY_DEFAULT
                            }
                        )

                    if (!plan.subText.isNullOrEmpty()) {
                        builder.setSubText(plan.subText)
                    }

                    for (actionId in plan.actionIds) {
                        when (actionId) {
                            ACTION_ALLOW_ONCE -> {
                                builder.addAction(
                                    0,
                                    "Allow",
                                    buildActionPendingIntent(context, plan, ACTION_ALLOW_ONCE, mutable = false)
                                )
                            }
                            ACTION_DENY -> {
                                builder.addAction(
                                    0,
                                    "Deny",
                                    buildActionPendingIntent(context, plan, ACTION_DENY, mutable = false)
                                )
                            }
                            ACTION_INLINE_REPLY -> {
                                val remoteInput = RemoteInput.Builder(REMOTE_INPUT_REPLY_KEY)
                                    .setLabel("Reply")
                                    .build()
                                val replyAction = NotificationCompat.Action.Builder(
                                    0,
                                    "Reply",
                                    buildActionPendingIntent(context, plan, ACTION_INLINE_REPLY, mutable = true)
                                )
                                    .addRemoteInput(remoteInput)
                                    .build()
                                builder.addAction(replyAction)
                            }
                            ACTION_OPEN_IN_APP -> {
                                builder.addAction(0, "Open in Psionic Code", openPending)
                            }
                        }
                    }

                    NotificationManagerCompat.from(context)
                        .notify(plan.collapseTag, NOTIFICATION_ID, builder.build())
                }
            }
        }

        private fun buildActionPendingIntent(
            context: Context,
            plan: DecryptedPushNotificationPlan.DisplayBanner,
            actionId: String,
            mutable: Boolean
        ): PendingIntent {
            val intent = Intent(context, PsionicPushActionReceiver::class.java).apply {
                putExtra(EXTRA_PUSH_ACTION, actionId)
                putExtra(EXTRA_HOST_ID, plan.hostId)
                putExtra(EXTRA_SESSION_ID, plan.sessionId)
                putExtra(EXTRA_APPROVAL_ID, plan.approvalId)
                putExtra(EXTRA_COLLAPSE_TAG, plan.collapseTag)
                putExtra(EXTRA_TRUNCATED, plan.truncated)
            }
            val reqCode = (plan.collapseTag + ":" + actionId).hashCode()
            val mutabilityFlag = if (mutable && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                PendingIntent.FLAG_MUTABLE
            } else {
                PendingIntent.FLAG_IMMUTABLE
            }
            return PendingIntent.getBroadcast(
                context,
                reqCode,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT or mutabilityFlag
            )
        }

        suspend fun executePushActionSettlement(
            serverLink: ServerLinkManager,
            actionId: String,
            hostId: String,
            sessionId: String,
            approvalId: String,
            truncated: Boolean,
            inlineReplyText: String? = null
        ): PushApprovalSettlement? {
            if (hostId.isBlank() || sessionId.isBlank() || approvalId.isBlank()) {
                return null
            }
            return when (actionId) {
                ACTION_ALLOW_ONCE -> {
                    if (!PmcNativeBridge.canInlineApprove(truncated, approvalId.isNotEmpty())) {
                        null
                    } else {
                        serverLink.settlePushApproval(
                            hostId = hostId,
                            sessionId = sessionId,
                            approvalId = approvalId,
                            decision = "allow"
                        )
                    }
                }
                ACTION_DENY -> {
                    serverLink.settlePushApproval(
                        hostId = hostId,
                        sessionId = sessionId,
                        approvalId = approvalId,
                        decision = "deny"
                    )
                }
                ACTION_INLINE_REPLY -> {
                    if (!PmcNativeBridge.canInlineApprove(truncated, approvalId.isNotEmpty())) {
                        null
                    } else {
                        serverLink.settlePushApproval(
                            hostId = hostId,
                            sessionId = sessionId,
                            approvalId = approvalId,
                            decision = "allow",
                            inlineReplyText = inlineReplyText
                        )
                    }
                }
                else -> null
            }
        }
    }
}

class PsionicPushActionReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val actionId = intent.getStringExtra(PsionicMessagingService.EXTRA_PUSH_ACTION).orEmpty()
        val hostId = intent.getStringExtra(PsionicMessagingService.EXTRA_HOST_ID).orEmpty()
        val sessionId = intent.getStringExtra(PsionicMessagingService.EXTRA_SESSION_ID).orEmpty()
        val approvalId = intent.getStringExtra(PsionicMessagingService.EXTRA_APPROVAL_ID).orEmpty()
        val collapseTag = intent.getStringExtra(PsionicMessagingService.EXTRA_COLLAPSE_TAG).orEmpty()
        val truncated = intent.getBooleanExtra(PsionicMessagingService.EXTRA_TRUNCATED, true)
        val inlineReply = RemoteInput.getResultsFromIntent(intent)
            ?.getCharSequence(PsionicMessagingService.REMOTE_INPUT_REPLY_KEY)
            ?.toString()

        val pendingResult = goAsync()
        val appCtx = context.applicationContext
        CoroutineScope(Dispatchers.IO).launch {
            val vault = KeystoreHostVault.getInstance(appCtx)
            val link = ServerLinkManager(vault = vault, context = appCtx)
            try {
                runCatching {
                    PsionicMessagingService.executePushActionSettlement(
                        serverLink = link,
                        actionId = actionId,
                        hostId = hostId,
                        sessionId = sessionId,
                        approvalId = approvalId,
                        truncated = truncated,
                        inlineReplyText = inlineReply
                    )
                }
                if (collapseTag.isNotEmpty()) {
                    NotificationManagerCompat.from(appCtx)
                        .cancel(collapseTag, PsionicMessagingService.NOTIFICATION_ID)
                }
            } finally {
                link.shutdown()
                pendingResult.finish()
            }
        }
    }
}
