package com.margelo.nitro.oapush

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage

sealed class OADecryptedPushPlan {
  data class SilentClear(val collapseTag: String) : OADecryptedPushPlan()

  data class FailClosedFallback(val collapseTag: String) : OADecryptedPushPlan()

  data class DisplayBanner(
    val collapseTag: String,
    val channelId: String,
    val title: String,
    val body: String,
    val subText: String?,
    val hostId: String,
    val sessionId: String,
    val approvalId: String,
    val truncated: Boolean,
    val canInlineApprove: Boolean,
    val deepLink: String,
  ) : OADecryptedPushPlan()
}

/**
 * Android FCM push service for OpenAgents (`com.openagents.app`).
 *
 * All push payloads MUST be V2 E2EE encrypted (`ECDH P-256` + `HKDF-SHA256` + `AES-256-GCM`)
 * and decrypted strictly on-device via `OAPushE2eeCrypto` + `OAPushKeyStore`.
 * Any missing envelope, corrupt ciphertext, or auth-tag failure strictly fails closed to
 * generic `"Agent update"` — NEVER falling back to plaintext FCM fields.
 */
class OAFirebaseMessagingService : FirebaseMessagingService() {
  override fun onNewToken(token: String) {
    super.onNewToken(token)
    OAPushKeyStore.setCachedPushToken(applicationContext, token)
    HybridOAPush.handlePushToken(token)
  }

  override fun onMessageReceived(message: RemoteMessage) {
    super.onMessageReceived(message)
    val appCtx = applicationContext
    val plan = evaluatePushPlan(message.data, appCtx)
    applyNotificationPlan(appCtx, plan)
  }

  companion object {
    fun ensureNotificationChannels(context: Context) {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
      val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
        ?: return

      val agentFinished = NotificationChannel(
        OAPushConstants.CHANNEL_AGENT_FINISHED,
        "Agent Finished",
        NotificationManager.IMPORTANCE_HIGH,
      ).apply {
        description = "Notifications when an OpenAgents session finishes or needs your review."
      }
      val approvalNeeded = NotificationChannel(
        OAPushConstants.CHANNEL_APPROVAL_NEEDED,
        "Approval Needed",
        NotificationManager.IMPORTANCE_HIGH,
      ).apply {
        description = "High-priority tool approval requests with Approve and Deny actions."
      }
      manager.createNotificationChannels(listOf(agentFinished, approvalNeeded))
    }

    fun evaluatePushPlan(data: Map<String, String>, context: Context): OADecryptedPushPlan {
      val fallbackTag = data["collapseId"]?.trim().orEmpty().ifEmpty { "oa:fallback" }
      val fields = OAPushE2eeCrypto.extractEnvelopeFields(data)
        ?: return OADecryptedPushPlan.FailClosedFallback(collapseTag = fallbackTag)

      val keyPair = OAPushKeyStore.getOrCreateKeyPair(context)
      val payload = runCatching {
        OAPushE2eeCrypto.decryptPayloadV2(
          privateKeyPkcs8Base64Url = keyPair.privateKeyPkcs8Base64Url,
          epkBase64Url = fields.epk,
          ivBase64Url = fields.iv,
          boxBase64Url = fields.box,
        )
      }.getOrNull() ?: return OADecryptedPushPlan.FailClosedFallback(collapseTag = fallbackTag)

      val defaultCollapse = if (!payload.approvalId.isNullOrEmpty()) {
        "${payload.sessionId}:${payload.approvalId}"
      } else {
        "${payload.sessionId}:latest"
      }
      val collapseTag = (payload.collapseId ?: fields.collapseId ?: defaultCollapse).trim()

      if (payload.kind == "clear" || fields.silent) {
        return OADecryptedPushPlan.SilentClear(collapseTag = collapseTag)
      }

      val cleanHost = OAPushE2eeCrypto.sanitizeLabel(payload.hostName)
      val cleanTitle = payload.title?.trim().orEmpty()
      val bannerTitle = if (cleanTitle.isEmpty()) cleanHost else "$cleanHost · $cleanTitle"

      val approvalId = payload.approvalId?.trim().orEmpty()
      val isApprovalOrQuestion = payload.kind == "approval" ||
        payload.kind == "approval_required" ||
        payload.kind == "question"
      val canInlineApprove = isApprovalOrQuestion && !payload.truncated && approvalId.isNotEmpty()

      val subText = when {
        payload.kind == "question" || payload.approvalKind == "question" -> "Question"
        isApprovalOrQuestion && !payload.toolName.isNullOrBlank() ->
          "Approval · ${OAPushE2eeCrypto.sanitizeLabel(payload.toolName)}"
        isApprovalOrQuestion -> "Approval needed"
        payload.kind == "error" || payload.kind == "turn_error" -> "Turn failed"
        payload.kind == "ready" || payload.kind == "turn_complete" -> "Agent finished"
        else -> null
      }

      val rawBody = (payload.summary ?: payload.commandPreview).orEmpty().trim()
      val body = if (payload.truncated && isApprovalOrQuestion) {
        val preview = rawBody.ifEmpty { "Command preview truncated." }
        "$preview — Open in OpenAgents"
      } else {
        rawBody.ifEmpty { OAPushConstants.FAIL_CLOSED_BODY }
      }

      val channelId = if (isApprovalOrQuestion) {
        OAPushConstants.CHANNEL_APPROVAL_NEEDED
      } else {
        OAPushConstants.CHANNEL_AGENT_FINISHED
      }

      return OADecryptedPushPlan.DisplayBanner(
        collapseTag = collapseTag,
        channelId = channelId,
        title = bannerTitle,
        body = body,
        subText = subText,
        hostId = payload.hostId,
        sessionId = payload.sessionId,
        approvalId = approvalId,
        truncated = payload.truncated,
        canInlineApprove = canInlineApprove,
        deepLink = "openagents://session/${payload.sessionId}",
      )
    }

    fun applyNotificationPlan(context: Context, plan: OADecryptedPushPlan) {
      ensureNotificationChannels(context)

      if (plan is OADecryptedPushPlan.SilentClear) {
        NotificationManagerCompat.from(context).cancel(
          plan.collapseTag,
          OAPushConstants.NOTIFICATION_ID,
        )
        return
      }

      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
        ContextCompat.checkSelfPermission(
          context,
          Manifest.permission.POST_NOTIFICATIONS,
        ) != PackageManager.PERMISSION_GRANTED
      ) {
        return
      }

      val smallIcon = context.applicationInfo.icon.takeIf { it != 0 }
        ?: android.R.drawable.stat_notify_chat

      when (plan) {
        is OADecryptedPushPlan.FailClosedFallback -> {
          val launchIntent = context.packageManager.getLaunchIntentForPackage(context.packageName)?.apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
          }
          val openPending = launchIntent?.let {
            PendingIntent.getActivity(
              context,
              plan.collapseTag.hashCode(),
              it,
              PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
          }
          val builder = NotificationCompat.Builder(context, OAPushConstants.CHANNEL_AGENT_FINISHED)
            .setSmallIcon(smallIcon)
            .setColor(Color.BLACK)
            .setContentTitle(OAPushConstants.FAIL_CLOSED_TITLE)
            .setContentText(OAPushConstants.FAIL_CLOSED_BODY)
            .setAutoCancel(true)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
          if (openPending != null) builder.setContentIntent(openPending)

          runCatching {
            NotificationManagerCompat.from(context).notify(
              plan.collapseTag,
              OAPushConstants.NOTIFICATION_ID,
              builder.build(),
            )
          }
        }

        is OADecryptedPushPlan.DisplayBanner -> {
          val deepLinkUri = Uri.parse(plan.deepLink)
          val launchIntent = context.packageManager.getLaunchIntentForPackage(context.packageName)?.apply {
            action = Intent.ACTION_VIEW
            data = deepLinkUri
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            putExtra(OAPushConstants.EXTRA_DEEP_LINK, plan.deepLink)
            putExtra(OAPushConstants.EXTRA_SESSION_ID, plan.sessionId)
            putExtra(OAPushConstants.EXTRA_HOST_ID, plan.hostId)
            if (plan.approvalId.isNotEmpty()) {
              putExtra(OAPushConstants.EXTRA_APPROVAL_ID, plan.approvalId)
            }
          }
          val openPending = launchIntent?.let {
            PendingIntent.getActivity(
              context,
              plan.collapseTag.hashCode(),
              it,
              PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
          }

          val builder = NotificationCompat.Builder(context, plan.channelId)
            .setSmallIcon(smallIcon)
            .setColor(Color.BLACK)
            .setContentTitle(plan.title)
            .setContentText(plan.body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(plan.body))
            .setAutoCancel(true)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
          if (openPending != null) builder.setContentIntent(openPending)
          if (!plan.subText.isNullOrEmpty()) builder.setSubText(plan.subText)

          if (plan.canInlineApprove) {
            builder.addAction(
              0,
              "Approve",
              buildActionPendingIntent(context, plan, OAPushConstants.ACTION_APPROVE),
            )
            builder.addAction(
              0,
              "Deny",
              buildActionPendingIntent(context, plan, OAPushConstants.ACTION_DENY),
            )
          }

          runCatching {
            NotificationManagerCompat.from(context).notify(
              plan.collapseTag,
              OAPushConstants.NOTIFICATION_ID,
              builder.build(),
            )
          }
        }

        is OADecryptedPushPlan.SilentClear -> Unit
      }
    }

    private fun buildActionPendingIntent(
      context: Context,
      plan: OADecryptedPushPlan.DisplayBanner,
      actionId: String,
    ): PendingIntent {
      val intent = Intent(context, OAPushActionReceiver::class.java).apply {
        action = actionId
        putExtra(OAPushConstants.EXTRA_PUSH_ACTION, actionId)
        putExtra(OAPushConstants.EXTRA_HOST_ID, plan.hostId)
        putExtra(OAPushConstants.EXTRA_SESSION_ID, plan.sessionId)
        putExtra(OAPushConstants.EXTRA_APPROVAL_ID, plan.approvalId)
        putExtra(OAPushConstants.EXTRA_COLLAPSE_TAG, plan.collapseTag)
        putExtra(OAPushConstants.EXTRA_TRUNCATED, plan.truncated)
      }
      val reqCode = "${plan.collapseTag}:$actionId".hashCode()
      return PendingIntent.getBroadcast(
        context,
        reqCode,
        intent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
      )
    }
  }
}
