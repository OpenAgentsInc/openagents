package com.margelo.nitro.psi.platform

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
import org.json.JSONObject

sealed class DecryptedPushNotificationPlan {
  data object Ignored : DecryptedPushNotificationPlan()

  data class SilentClear(
    val collapseTag: String,
    val hostId: String,
    val sessionId: String,
    val approvalId: String?,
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
    val actionIds: List<String>,
  ) : DecryptedPushNotificationPlan()
}

/**
 * Android FCM push service supporting:
 * 1. `psi_kind == "agent_activity"` native ongoing Live Update notifications.
 * 2. V2 E2EE encrypted envelopes (`data["envelope"]`, `data["v"] == "2"`, or `epk`/`iv`/`box`),
 *    decrypted strictly on-device with `PushE2eeCrypto` + `KeystoreHostVault` and gated via
 *    `#authority` Coax `PsiPmcBridge.canInlineApprove(...)`, failing closed with zero plaintext
 *    fallback on decryption failure.
 * 3. Standard non-E2EE notification payloads when no V2 envelope is present.
 */
class PsiFirebaseMessagingService : FirebaseMessagingService() {
  private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

  override fun onNewToken(token: String) {
    super.onNewToken(token)
    HybridPsiPlatform.handlePushToken(token)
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
    if (data["psi_kind"] == "agent_activity") {
      PsiAgentNotifications.receive(this, data)
      return
    }

    // Encrypted V2 envelopes MUST be decrypted on-device and NEVER fall back to plaintext fields.
    if (PushE2eeCrypto.isEncryptedV2Message(data)) {
      val appCtx = applicationContext
      val vault = KeystoreHostVault.getInstance(appCtx)
      val plan = evaluateDecryptedPushPlan(data, vault)
      applyNotificationPlan(appCtx, plan)
      return
    }

    val bodyJson = extractBodyJson(data)
    val deepLink = bodyJson?.optString("deepLink")?.takeIf { it.isNotEmpty() }
      ?: data["deepLink"]?.takeIf { it.isNotEmpty() }

    if (HybridPsiPlatform.isDeepLinkForegroundSuppressed(deepLink)) {
      return
    }

    val title = message.notification?.title
      ?: data["title"]
      ?: "Psionic Code"
    val text = message.notification?.body
      ?: data["message"]
      ?: data["subtitle"]
      ?: ""

    showNotification(title, text, bodyJson?.toString())
  }

  private fun extractBodyJson(data: Map<String, String>): JSONObject? {
    data["body"]?.takeIf { it.isNotBlank() }?.let { raw ->
      runCatching { return JSONObject(raw) }
    }
    val environmentId = data["environmentId"]
    val threadId = data["threadId"]
    val deepLink = data["deepLink"]
    if (environmentId == null && threadId == null && deepLink == null) return null
    return JSONObject().apply {
      if (!environmentId.isNullOrEmpty()) put("environmentId", environmentId)
      if (!threadId.isNullOrEmpty()) put("threadId", threadId)
      if (!deepLink.isNullOrEmpty()) put("deepLink", deepLink)
    }
  }

  private fun showNotification(title: String, text: String, bodyJson: String?) {
    ensureChannel()
    val launchIntent = packageManager.getLaunchIntentForPackage(packageName)?.apply {
      flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
      if (!bodyJson.isNullOrEmpty()) {
        putExtra(HybridPsiPlatform.EXTRA_NOTIFICATION_BODY, bodyJson)
      }
    }
    val pendingIntent = launchIntent?.let {
      PendingIntent.getActivity(
        this,
        bodyJson?.hashCode() ?: System.currentTimeMillis().toInt(),
        it,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
      )
    }
    val builder = NotificationCompat.Builder(this, CHANNEL_ID)
      .setSmallIcon(applicationInfo.icon)
      .setContentTitle(title)
      .setContentText(text)
      .setStyle(NotificationCompat.BigTextStyle().bigText(text))
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setAutoCancel(true)
    if (pendingIntent != null) builder.setContentIntent(pendingIntent)

    runCatching {
      NotificationManagerCompat.from(this).notify(
        bodyJson?.hashCode() ?: System.currentTimeMillis().toInt(),
        builder.build(),
      )
    }
  }

  private fun ensureChannel() {
    val manager = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
    if (manager.getNotificationChannel(CHANNEL_ID) != null) return
    val channel = NotificationChannel(
      CHANNEL_ID,
      "Agent updates",
      NotificationManager.IMPORTANCE_HIGH,
    ).apply {
      description = "Notifications when coding agents need input, approval, or finish a task."
    }
    manager.createNotificationChannel(channel)
  }

  companion object {
    const val CHANNEL_ID = "psi_agent_updates"
    const val CHANNEL_APPROVALS = "psionic_push_approvals"
    const val CHANNEL_ACTIVITY = "psionic_push_activity"
    const val E2EE_NOTIFICATION_ID = 49375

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
      vault: HostCredentialVault,
    ): DecryptedPushNotificationPlan {
      val fields = PushE2eeCrypto.extractEnvelopeFields(data)
        ?: return DecryptedPushNotificationPlan.Ignored
      val keyPair = vault.getOrCreatePushKeyPair()
      val payload = runCatching {
        PushE2eeCrypto.decryptPayloadV2(
          privateKeyPkcs8Base64Url = keyPair.privateKeyPkcs8Base64Url,
          epkBase64Url = fields.epk,
          ivBase64Url = fields.iv,
          boxBase64Url = fields.box,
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
          approvalId = payload.approvalId,
        )
      }

      val cleanHost = ServerLinkManager.sanitizeHostLabel(payload.hostName)
      val cleanTitle = payload.title?.trim().orEmpty()
      val bannerTitle = if (cleanTitle.isEmpty()) cleanHost else "$cleanHost · $cleanTitle"

      val approvalId = payload.approvalId?.trim().orEmpty()
      val isApprovalOrQuestion = payload.kind == "approval" || payload.kind == "question"
      val canInlineApprove = isApprovalOrQuestion &&
        PsiPmcBridge.canInlineApprove(payload.truncated, approvalId.isNotEmpty())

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
        actionIds = actions,
      )
    }

    fun ensureE2eeChannels(context: Context) {
      val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
        ?: return
      val approvals = NotificationChannel(
        CHANNEL_APPROVALS,
        "Tool approvals",
        NotificationManager.IMPORTANCE_HIGH,
      ).apply {
        description = "Pending tool approvals and questions from paired computers"
      }
      val activity = NotificationChannel(
        CHANNEL_ACTIVITY,
        "Turn updates",
        NotificationManager.IMPORTANCE_DEFAULT,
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
          NotificationManagerCompat.from(context).cancel(plan.collapseTag, E2EE_NOTIFICATION_ID)
        }
        is DecryptedPushNotificationPlan.DisplayBanner -> {
          ensureE2eeChannels(context)
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(
              context,
              Manifest.permission.POST_NOTIFICATIONS,
            ) != PackageManager.PERMISSION_GRANTED
          ) {
            return
          }

          val deepLinkUri = Uri.Builder()
            .scheme("psionic")
            .authority("session")
            .appendQueryParameter("hostId", plan.hostId)
            .appendQueryParameter("sessionId", plan.sessionId)
            .build()
          val deepLinkString = deepLinkUri.toString()
          if (HybridPsiPlatform.isDeepLinkForegroundSuppressed(deepLinkString)) {
            return
          }

          val bodyJson = JSONObject()
            .put("hostId", plan.hostId)
            .put("sessionId", plan.sessionId)
            .put("deepLink", deepLinkString)
            .apply {
              if (plan.approvalId.isNotEmpty()) put("approvalId", plan.approvalId)
            }
            .toString()

          val launchIntent = context.packageManager.getLaunchIntentForPackage(context.packageName)?.apply {
            action = Intent.ACTION_VIEW
            data = deepLinkUri
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            putExtra(HybridPsiPlatform.EXTRA_NOTIFICATION_BODY, bodyJson)
          }
          val openPending = launchIntent?.let {
            PendingIntent.getActivity(
              context,
              plan.collapseTag.hashCode(),
              it,
              PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
          }

          val channelId = if (plan.approvalId.isNotEmpty()) CHANNEL_APPROVALS else CHANNEL_ACTIVITY
          val smallIcon = context.applicationInfo.icon.takeIf { it != 0 }
            ?: android.R.drawable.stat_notify_chat
          val builder = NotificationCompat.Builder(context, channelId)
            .setSmallIcon(smallIcon)
            .setColor(Color.BLACK)
            .setContentTitle(plan.title)
            .setContentText(plan.body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(plan.body))
            .setAutoCancel(true)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPriority(
              if (plan.approvalId.isNotEmpty()) {
                NotificationCompat.PRIORITY_HIGH
              } else {
                NotificationCompat.PRIORITY_DEFAULT
              },
            )
          if (openPending != null) {
            builder.setContentIntent(openPending)
          }
          if (!plan.subText.isNullOrEmpty()) {
            builder.setSubText(plan.subText)
          }

          for (actionId in plan.actionIds) {
            when (actionId) {
              ACTION_ALLOW_ONCE -> {
                builder.addAction(
                  0,
                  "Allow",
                  buildActionPendingIntent(context, plan, ACTION_ALLOW_ONCE, mutable = false),
                )
              }
              ACTION_DENY -> {
                builder.addAction(
                  0,
                  "Deny",
                  buildActionPendingIntent(context, plan, ACTION_DENY, mutable = false),
                )
              }
              ACTION_INLINE_REPLY -> {
                val remoteInput = RemoteInput.Builder(REMOTE_INPUT_REPLY_KEY)
                  .setLabel("Reply")
                  .build()
                val replyAction = NotificationCompat.Action.Builder(
                  0,
                  "Reply",
                  buildActionPendingIntent(context, plan, ACTION_INLINE_REPLY, mutable = true),
                )
                  .addRemoteInput(remoteInput)
                  .build()
                builder.addAction(replyAction)
              }
              ACTION_OPEN_IN_APP -> {
                if (openPending != null) {
                  builder.addAction(0, "Open in Psionic Code", openPending)
                }
              }
            }
          }

          runCatching {
            NotificationManagerCompat.from(context)
              .notify(plan.collapseTag, E2EE_NOTIFICATION_ID, builder.build())
          }
        }
      }
    }

    private fun buildActionPendingIntent(
      context: Context,
      plan: DecryptedPushNotificationPlan.DisplayBanner,
      actionId: String,
      mutable: Boolean,
    ): PendingIntent {
      val intent = Intent(context, PsiPushActionReceiver::class.java).apply {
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
        PendingIntent.FLAG_UPDATE_CURRENT or mutabilityFlag,
      )
    }

    suspend fun executePushActionSettlement(
      serverLink: ServerLinkManager,
      actionId: String,
      hostId: String,
      sessionId: String,
      approvalId: String,
      truncated: Boolean,
      inlineReplyText: String? = null,
    ): PushApprovalSettlement? {
      if (hostId.isBlank() || sessionId.isBlank() || approvalId.isBlank()) {
        return null
      }
      return when (actionId) {
        ACTION_ALLOW_ONCE -> {
          if (!PsiPmcBridge.canInlineApprove(truncated, approvalId.isNotEmpty())) {
            null
          } else {
            serverLink.settlePushApproval(
              hostId = hostId,
              sessionId = sessionId,
              approvalId = approvalId,
              decision = "allow",
            )
          }
        }
        ACTION_DENY -> {
          serverLink.settlePushApproval(
            hostId = hostId,
            sessionId = sessionId,
            approvalId = approvalId,
            decision = "deny",
          )
        }
        ACTION_INLINE_REPLY -> {
          if (!PsiPmcBridge.canInlineApprove(truncated, approvalId.isNotEmpty())) {
            null
          } else {
            serverLink.settlePushApproval(
              hostId = hostId,
              sessionId = sessionId,
              approvalId = approvalId,
              decision = "allow",
              inlineReplyText = inlineReplyText,
            )
          }
        }
        else -> null
      }
    }
  }
}

class PsiPushActionReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val actionId = intent.getStringExtra(PsiFirebaseMessagingService.EXTRA_PUSH_ACTION).orEmpty()
    val hostId = intent.getStringExtra(PsiFirebaseMessagingService.EXTRA_HOST_ID).orEmpty()
    val sessionId = intent.getStringExtra(PsiFirebaseMessagingService.EXTRA_SESSION_ID).orEmpty()
    val approvalId = intent.getStringExtra(PsiFirebaseMessagingService.EXTRA_APPROVAL_ID).orEmpty()
    val collapseTag = intent.getStringExtra(PsiFirebaseMessagingService.EXTRA_COLLAPSE_TAG).orEmpty()
    val truncated = intent.getBooleanExtra(PsiFirebaseMessagingService.EXTRA_TRUNCATED, true)
    val inlineReply = RemoteInput.getResultsFromIntent(intent)
      ?.getCharSequence(PsiFirebaseMessagingService.REMOTE_INPUT_REPLY_KEY)
      ?.toString()

    val pendingResult = goAsync()
    val appCtx = context.applicationContext
    CoroutineScope(Dispatchers.IO).launch {
      val vault = KeystoreHostVault.getInstance(appCtx)
      val link = ServerLinkManager(vault = vault, context = appCtx)
      try {
        runCatching {
          PsiFirebaseMessagingService.executePushActionSettlement(
            serverLink = link,
            actionId = actionId,
            hostId = hostId,
            sessionId = sessionId,
            approvalId = approvalId,
            truncated = truncated,
            inlineReplyText = inlineReply,
          )
        }
        if (collapseTag.isNotEmpty()) {
          NotificationManagerCompat.from(appCtx)
            .cancel(collapseTag, PsiFirebaseMessagingService.E2EE_NOTIFICATION_ID)
        }
      } finally {
        link.shutdown()
        pendingResult.finish()
      }
    }
  }
}
