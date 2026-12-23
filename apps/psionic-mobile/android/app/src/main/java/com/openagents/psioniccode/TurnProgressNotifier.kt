package com.openagents.psioniccode

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import org.json.JSONObject

/**
 * Android ongoing turn progress notifications (`#15047`) mirroring iOS
 * `LiveActivityExtension`: `1.5 s` streaming update throttle, lock-screen
 * `VISIBILITY_PRIVATE` redaction, `25 s` post-completion hold, and 1-tap
 * thread deep-linking (`psioniccode://session?...`).
 */
class TurnProgressNotifier(
    private val context: Context? = null
) {
    private val mainHandler by lazy { Handler(Looper.getMainLooper()) }
    private val lastSentUptimeBySession = LinkedHashMap<String, Long>()
    private val lastPhaseBySession = LinkedHashMap<String, String>()
    private val holdRunnables = LinkedHashMap<String, Runnable>()

    init {
        ensureChannel()
    }

    @Synchronized
    fun update(
        sessionID: String,
        hostId: String?,
        title: String,
        phase: String,
        stepLabel: String?,
        stepNumber: Int,
        totalSteps: Int,
        deepLinkUrl: String?,
        nowUptimeMs: Long = SystemClock.elapsedRealtime()
    ): JSONObject {
        val cleanSession = sessionID.trim()
        if (cleanSession.isEmpty()) {
            return JSONObject().put("ok", false).put("activityActive", false)
        }

        holdRunnables.remove(cleanSession)?.let {
            if (context != null) {
                mainHandler.removeCallbacks(it)
            }
        }

        if (phase == "dismiss") {
            cancelNotification(cleanSession)
            return JSONObject()
                .put("ok", true)
                .put("activityActive", false)
                .put("throttled", false)
        }

        val prevPhase = lastPhaseBySession[cleanSession]
        val lastSent = lastSentUptimeBySession[cleanSession] ?: Long.MIN_VALUE / 2
        if (phase == "running" && prevPhase == "running" && (nowUptimeMs - lastSent) < THROTTLE_MS) {
            return JSONObject()
                .put("ok", true)
                .put("activityActive", true)
                .put("throttled", true)
        }

        lastSentUptimeBySession[cleanSession] = nowUptimeMs
        lastPhaseBySession[cleanSession] = phase

        val effectiveDeepLink = deepLinkUrl?.trim()?.takeIf { it.isNotEmpty() }
            ?: buildDeepLink(cleanSession, hostId)
        postOrUpdateNotification(
            sessionID = cleanSession,
            title = title.ifBlank { "Psionic session" },
            phase = phase,
            stepLabel = stepLabel?.trim()?.takeIf { it.isNotEmpty() } ?: defaultPhaseLabel(phase),
            stepNumber = stepNumber.coerceAtLeast(0),
            totalSteps = totalSteps.coerceAtLeast(0),
            deepLinkUrl = effectiveDeepLink
        )

        if (phase == "completed" || phase == "error") {
            val holdTask = Runnable {
                synchronized(this) {
                    holdRunnables.remove(cleanSession)
                    cancelNotification(cleanSession)
                }
            }
            holdRunnables[cleanSession] = holdTask
            if (context != null) {
                mainHandler.postDelayed(holdTask, COMPLETION_HOLD_MS)
            }
        }

        return JSONObject()
            .put("ok", true)
            .put("activityActive", true)
            .put("throttled", false)
    }

    private fun postOrUpdateNotification(
        sessionID: String,
        title: String,
        phase: String,
        stepLabel: String,
        stepNumber: Int,
        totalSteps: Int,
        deepLinkUrl: String
    ) {
        val ctx = context ?: return
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS) !=
            PackageManager.PERMISSION_GRANTED
        ) {
            return
        }

        val tapIntent = Intent(Intent.ACTION_VIEW, Uri.parse(deepLinkUrl)).apply {
            setPackage(ctx.packageName)
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val pendingTap = PendingIntent.getActivity(
            ctx,
            notificationIdFor(sessionID),
            tapIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val publicLockScreenSummary = NotificationCompat.Builder(ctx, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setContentTitle("Psionic Code")
            .setContentText(defaultPhaseLabel(phase))
            .build()

        val ongoing = phase == "running" || phase == "waiting_approval"
        val builder = NotificationCompat.Builder(ctx, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setContentTitle(title)
            .setContentText(stepLabel)
            .setOngoing(ongoing)
            .setOnlyAlertOnce(true)
            .setAutoCancel(!ongoing)
            .setCategory(NotificationCompat.CATEGORY_PROGRESS)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(publicLockScreenSummary)
            .setContentIntent(pendingTap)

        if (ongoing) {
            if (totalSteps > 0) {
                builder.setProgress(totalSteps, stepNumber.coerceAtMost(totalSteps), false)
            } else {
                builder.setProgress(0, 0, true)
            }
        } else {
            builder.setProgress(0, 0, false)
        }

        try {
            NotificationManagerCompat.from(ctx)
                .notify(notificationIdFor(sessionID), builder.build())
        } catch (_: SecurityException) {
            // Permission revoked mid-flight
        }
    }

    private fun cancelNotification(sessionID: String) {
        lastPhaseBySession.remove(sessionID)
        lastSentUptimeBySession.remove(sessionID)
        val ctx = context ?: return
        NotificationManagerCompat.from(ctx).cancel(notificationIdFor(sessionID))
    }

    private fun ensureChannel() {
        val ctx = context ?: return
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val mgr = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
                ?: return
            val channel = NotificationChannel(
                CHANNEL_ID,
                "Active Session Progress",
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = "Live progress for running Psionic Code turns"
                setShowBadge(false)
            }
            mgr.createNotificationChannel(channel)
        }
    }

    companion object {
        const val CHANNEL_ID = "psionic_live_turn_progress"
        const val THROTTLE_MS = 1_500L
        const val COMPLETION_HOLD_MS = 25_000L

        fun notificationIdFor(sessionID: String): Int =
            0x4C495645 xor sessionID.hashCode()

        fun buildDeepLink(sessionID: String, hostId: String?): String {
            val encSession = java.net.URLEncoder.encode(sessionID, Charsets.UTF_8.name())
            return if (!hostId.isNullOrBlank()) {
                val encHost = java.net.URLEncoder.encode(hostId, Charsets.UTF_8.name())
                "psioniccode://session?sessionID=$encSession&hostId=$encHost"
            } else {
                "psioniccode://session?sessionID=$encSession"
            }
        }

        private fun defaultPhaseLabel(phase: String): String = when (phase) {
            "waiting_approval" -> "Approval needed"
            "completed" -> "Turn complete"
            "error" -> "Turn stopped"
            else -> "Working"
        }
    }
}
