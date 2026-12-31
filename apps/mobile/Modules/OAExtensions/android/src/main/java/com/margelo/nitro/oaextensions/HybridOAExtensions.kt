package com.margelo.nitro.oaextensions

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.graphics.drawable.Icon
import android.net.Uri
import android.os.Build
import android.os.Bundle
import androidx.annotation.RequiresApi
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import org.json.JSONObject
import java.util.concurrent.ConcurrentHashMap

/**
 * Android implementation of `OAExtensions`:
 * - Android 16 (API 36+) Promoted Live Updates via `Notification.ProgressStyle` with
 *   `android.requestPromotedOngoing` and `setShortCriticalText(...)` + API 29-35 fallback.
 * - Consumes EXIF-stripped share payloads staged by `OAShareReceiverActivity`.
 * - Persists agent snapshots for widgets and launcher shortcuts.
 */
class HybridOAExtensions : HybridOAExtensionsSpec() {
  companion object : HybridOAExtensionsSpec.Companion {
    private const val LIVE_TURN_CHANNEL_ID = "oa_live_turn_updates"
    private const val LIVE_TURN_CHANNEL_NAME = "Live agent turns"
    private const val LIVE_TURN_TAG = "oa-live-turn"
    private const val LIVE_TURN_ID_BASE = 84000
    private const val REQUEST_PROMOTED_ONGOING_EXTRA = "android.requestPromotedOngoing"

    private const val SNAPSHOT_PREFS = "com.openagents.app.agent_snapshot"
    private const val KEY_SNAPSHOT = "siri_agent_snapshot"

    private const val COLOR_CYAN = 0xFF22D3EE.toInt()
    private const val COLOR_AMBER = 0xFFFBBF24.toInt()
    private const val COLOR_EMERALD = 0xFF34D399.toInt()

    private val activeNotificationIds = ConcurrentHashMap<String, Int>()
    private val shareLock = Any()

    private fun appContext(): Context? {
      return try {
        val cls = Class.forName("com.margelo.nitro.renderer.AndroidHost")
        val field = cls.getDeclaredField("context")
        field.isAccessible = true
        field.get(null) as? Context
      } catch (_: Throwable) {
        null
      }
    }

    override fun startOrUpdateLiveTurnActivity(payloadJson: String) {
      val ctx = appContext() ?: return
      val parsed = runCatching { JSONObject(payloadJson) }.getOrNull() ?: return
      val sessionId = parsed.optString("sessionId", "").trim()
      if (sessionId.isEmpty()) return

      val notificationManager =
        ctx.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
      if (!NotificationManagerCompat.from(ctx).areNotificationsEnabled()) return

      ensureLiveTurnChannel(notificationManager)

      val agentName = parsed.optString("agentName", "").trim().ifEmpty { "OpenAgents" }
      val hostName = parsed.optString("hostName", "").trim()
      val title = parsed.optString("title", "").trim().ifEmpty { "Agent Turn" }
      val phase = parsed.optString("phase", "running").trim().lowercase()
      val toolStep = parsed.optString("toolStep", "").trim().ifEmpty { "Working..." }
      val rawProgress = parsed.optDouble("progress", -1.0)
      val pendingApprovals = parsed.optInt("pendingApprovals", 0).coerceAtLeast(0)
      val startedAtMs = parsed.optLong("startedAtMs", 0L).let {
        if (it > 0L) it else System.currentTimeMillis()
      }

      val needsApproval = pendingApprovals > 0 || phase == "approval_needed" || phase == "approval"
      val isTerminal = phase == "settled" || phase == "done" || phase == "error"
      val isOngoing = !isTerminal

      val hasDeterminateProgress = rawProgress in 0.0..1.0 && !rawProgress.isNaN()
      val progressPct = if (hasDeterminateProgress) {
        (rawProgress * 100.0).toInt().coerceIn(0, 100)
      } else if (phase == "settled" || phase == "done") {
        100
      } else {
        0
      }

      val headerTitle = if (hostName.isNotEmpty()) "$agentName · $hostName" else agentName
      val contentText = if (needsApproval) {
        val countPrefix = if (pendingApprovals > 1) "$pendingApprovals approvals needed" else "Approval Needed"
        "$countPrefix — $toolStep"
      } else {
        "$title — $toolStep"
      }
      val chipText = when {
        needsApproval -> if (pendingApprovals > 1) "Approve ($pendingApprovals)" else "Approve"
        phase == "settled" || phase == "done" -> "Done"
        phase == "error" -> "Error"
        else -> toolStep.take(16)
      }

      val notifId = notificationIdFor(sessionId)
      activeNotificationIds[sessionId] = notifId
      val contentIntent = buildSessionPendingIntent(ctx, sessionId, notifId)

      val notification = if (Build.VERSION.SDK_INT >= 36) {
        buildAndroid16PromotedNotification(
          ctx = ctx,
          headerTitle = headerTitle,
          contentText = contentText,
          chipText = chipText,
          needsApproval = needsApproval,
          isTerminal = isTerminal,
          isOngoing = isOngoing,
          hasDeterminateProgress = hasDeterminateProgress || isTerminal,
          progressPct = progressPct,
          startedAtMs = startedAtMs,
          contentIntent = contentIntent,
        )
      } else {
        buildCompatLiveNotification(
          ctx = ctx,
          headerTitle = headerTitle,
          contentText = contentText,
          chipText = chipText,
          needsApproval = needsApproval,
          isOngoing = isOngoing,
          hasDeterminateProgress = hasDeterminateProgress || isTerminal,
          progressPct = progressPct,
          startedAtMs = startedAtMs,
          contentIntent = contentIntent,
        )
      }

      notificationManager.notify(LIVE_TURN_TAG, notifId, notification)
    }

    override fun endLiveTurnActivity(sessionId: String) {
      val ctx = appContext() ?: return
      val notificationManager =
        ctx.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
      val trimmed = sessionId.trim()

      if (trimmed.isEmpty()) {
        for ((_, id) in activeNotificationIds) {
          notificationManager.cancel(LIVE_TURN_TAG, id)
        }
        activeNotificationIds.clear()
        return
      }

      val id = activeNotificationIds.remove(trimmed) ?: notificationIdFor(trimmed)
      notificationManager.cancel(LIVE_TURN_TAG, id)
    }

    override fun consumePendingSharePayload(): String {
      val ctx = appContext() ?: return ""
      return synchronized(shareLock) {
        val prefs = ctx.getSharedPreferences(
          OAShareReceiverActivity.PREFS_INCOMING_SHARE,
          Context.MODE_PRIVATE,
        )
        val staged = prefs.getString(OAShareReceiverActivity.KEY_STAGED, null)
        if (!staged.isNullOrEmpty()) {
          prefs.edit().remove(OAShareReceiverActivity.KEY_STAGED).commit()
          return@synchronized staged
        }
        val queued = prefs.getString(OAShareReceiverActivity.KEY_QUEUE, null)
        if (!queued.isNullOrEmpty()) {
          prefs.edit().remove(OAShareReceiverActivity.KEY_QUEUE).commit()
          return@synchronized queued
        }
        ""
      }
    }

    override fun updateSiriAgentSnapshot(snapshotJson: String) {
      val ctx = appContext() ?: return
      val trimmed = snapshotJson.trim()
      if (trimmed.isEmpty()) return
      ctx.getSharedPreferences(SNAPSHOT_PREFS, Context.MODE_PRIVATE)
        .edit()
        .putString(KEY_SNAPSHOT, trimmed)
        .apply()
    }

    @RequiresApi(36)
    private fun buildAndroid16PromotedNotification(
      ctx: Context,
      headerTitle: String,
      contentText: String,
      chipText: String,
      needsApproval: Boolean,
      isTerminal: Boolean,
      isOngoing: Boolean,
      hasDeterminateProgress: Boolean,
      progressPct: Int,
      startedAtMs: Long,
      contentIntent: PendingIntent?,
    ): Notification {
      val accentColor = when {
        needsApproval -> COLOR_AMBER
        isTerminal -> COLOR_EMERALD
        else -> COLOR_CYAN
      }

      val progressStyle = Notification.ProgressStyle()
        .setStyledByProgress(true)
        .addProgressSegment(Notification.ProgressStyle.Segment(100).setColor(accentColor))

      if (hasDeterminateProgress) {
        progressStyle.setProgress(progressPct.coerceIn(0, 100))
      } else {
        progressStyle.setProgressIndeterminate(true)
      }

      val promotedExtras = Bundle().apply {
        putBoolean(REQUEST_PROMOTED_ONGOING_EXTRA, isOngoing)
      }

      val builder = Notification.Builder(ctx, LIVE_TURN_CHANNEL_ID)
        .setSmallIcon(smallIconRes(ctx))
        .setContentTitle(headerTitle)
        .setContentText(contentText)
        .setStyle(progressStyle)
        .setColor(accentColor)
        .setOngoing(isOngoing)
        .setOnlyAlertOnce(true)
        .setShowWhen(true)
        .setWhen(startedAtMs)
        .setUsesChronometer(isOngoing)
        .setVisibility(Notification.VISIBILITY_PRIVATE)
        .setShortCriticalText(if (isOngoing) chipText else null)
        .addExtras(promotedExtras)

      if (contentIntent != null) {
        builder.setContentIntent(contentIntent)
        if (needsApproval) {
          val approveAction = Notification.Action.Builder(
            Icon.createWithResource(ctx, smallIconRes(ctx)),
            "Approval Needed",
            contentIntent,
          ).build()
          builder.addAction(approveAction)
        }
      }

      return builder.build()
    }

    private fun buildCompatLiveNotification(
      ctx: Context,
      headerTitle: String,
      contentText: String,
      chipText: String,
      needsApproval: Boolean,
      isOngoing: Boolean,
      hasDeterminateProgress: Boolean,
      progressPct: Int,
      startedAtMs: Long,
      contentIntent: PendingIntent?,
    ): Notification {
      val accentColor = if (needsApproval) COLOR_AMBER else COLOR_CYAN
      val builder = NotificationCompat.Builder(ctx, LIVE_TURN_CHANNEL_ID)
        .setSmallIcon(smallIconRes(ctx))
        .setContentTitle(headerTitle)
        .setContentText(contentText)
        .setColor(accentColor)
        .setOngoing(isOngoing)
        .setOnlyAlertOnce(true)
        .setSilent(true)
        .setShowWhen(true)
        .setWhen(startedAtMs)
        .setUsesChronometer(isOngoing)
        .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
        .setPriority(
          if (needsApproval) NotificationCompat.PRIORITY_HIGH else NotificationCompat.PRIORITY_LOW,
        )
        .setRequestPromotedOngoing(isOngoing)
        .setShortCriticalText(if (isOngoing) chipText else null)
        .setProgress(100, progressPct, !hasDeterminateProgress)

      if (contentIntent != null) {
        builder.setContentIntent(contentIntent)
        if (needsApproval) {
          builder.addAction(0, "Approval Needed", contentIntent)
        }
      }

      return builder.build()
    }

    private fun ensureLiveTurnChannel(manager: NotificationManager) {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        if (manager.getNotificationChannel(LIVE_TURN_CHANNEL_ID) == null) {
          val channel = NotificationChannel(
            LIVE_TURN_CHANNEL_ID,
            LIVE_TURN_CHANNEL_NAME,
            NotificationManager.IMPORTANCE_DEFAULT,
          ).apply {
            setSound(null, null)
            enableVibration(false)
            lightColor = Color.CYAN
          }
          manager.createNotificationChannel(channel)
        }
      }
    }

    private fun notificationIdFor(sessionId: String): Int {
      return LIVE_TURN_ID_BASE + ((sessionId.hashCode() and 0x7FFFFFFF) % 4096)
    }

    private fun smallIconRes(ctx: Context): Int {
      val custom = ctx.resources.getIdentifier("ic_stat_openagents", "drawable", ctx.packageName)
      return if (custom != 0) custom else ctx.applicationInfo.icon
    }

    private fun buildSessionPendingIntent(
      ctx: Context,
      sessionId: String,
      requestCode: Int,
    ): PendingIntent? {
      val encoded = Uri.encode(sessionId)
      val intent = Intent(Intent.ACTION_VIEW, Uri.parse("openagents://session/$encoded")).apply {
        setPackage(ctx.packageName)
        addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
      }
      return PendingIntent.getActivity(
        ctx,
        requestCode,
        intent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
      )
    }
  }
}
