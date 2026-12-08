package com.openagents.app

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.util.Log
import androidx.core.app.NotificationCompat
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlin.coroutines.resume

/**
 * Android FCM token cache & zero-secret notification delivery (#14438).
 * Safely guards Firebase initialization when `google-services.json` is absent in local dev builds.
 */
object MobilePushRegistry {
    private const val PREFS_NAME = "oa_mobile_push_v1"
    private const val KEY_FCM_TOKEN = "fcm_token"
    const val CHANNEL_ID = "openagents_turns"

    @Volatile
    var onTokenRotated: ((String) -> Unit)? = null

    fun getCachedToken(context: Context): String? {
        val raw = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .getString(KEY_FCM_TOKEN, null)
            ?.trim()
            .orEmpty()
        return raw.ifEmpty { null }
    }

    fun saveToken(context: Context, token: String) {
        val clean = token.trim()
        if (clean.isEmpty()) return
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putString(KEY_FCM_TOKEN, clean)
            .apply()
        onTokenRotated?.invoke(clean)
    }

    fun isFirebaseConfigured(context: Context): Boolean = runCatching {
        FirebaseApp.getApps(context).isNotEmpty()
    }.getOrDefault(false)

    suspend fun fetchCurrentToken(context: Context): String? {
        if (!isFirebaseConfigured(context)) {
            return getCachedToken(context)
        }
        return suspendCancellableCoroutine { cont ->
            runCatching {
                FirebaseMessaging.getInstance().token.addOnCompleteListener { task ->
                    val token = if (task.isSuccessful) task.result?.trim().orEmpty() else ""
                    if (token.isNotEmpty()) {
                        saveToken(context, token)
                        cont.resume(token)
                    } else {
                        cont.resume(getCachedToken(context))
                    }
                }
            }.onFailure {
                cont.resume(getCachedToken(context))
            }
        }
    }

    fun ensureNotificationChannel(context: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        val channel = NotificationChannel(
            CHANNEL_ID,
            "OpenAgents",
            NotificationManager.IMPORTANCE_DEFAULT,
        ).apply {
            description = "Turn completions and approval requests."
        }
        manager.createNotificationChannel(channel)
    }
}

class OpenAgentsMessagingService : FirebaseMessagingService() {
    override fun onNewToken(token: String) {
        super.onNewToken(token)
        Log.i("OAPush", "Received rotated FCM registration token")
        MobilePushRegistry.saveToken(applicationContext, token)
    }

    override fun onMessageReceived(message: RemoteMessage) {
        super.onMessageReceived(message)
        MobilePushRegistry.ensureNotificationChannel(applicationContext)

        val title: String
        val body: String
        val deepLink: String?

        if (OpaqueWakeHandler.isOpaqueWake(message.data)) {
            val preview = OpaqueWakeHandler.handleIncomingData(message.data) ?: return
            title = preview.title
            body = preview.body
            deepLink = preview.deepLink
        } else {
            title = message.notification?.title?.trim()?.ifEmpty { null }
                ?: message.data["title"]?.trim()?.ifEmpty { null }
                ?: "OpenAgents"
            body = message.notification?.body?.trim()?.ifEmpty { null }
                ?: message.data["body"]?.trim()?.ifEmpty { null }
                ?: "OpenAgents has an update."
            deepLink = message.data["deepLink"]?.trim()?.ifEmpty { null }
        }

        val launchIntent = Intent(applicationContext, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            if (deepLink != null) {
                action = Intent.ACTION_VIEW
                data = Uri.parse(deepLink)
            }
        }
        val pendingIntent = PendingIntent.getActivity(
            applicationContext,
            0,
            launchIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

        val notification = NotificationCompat.Builder(applicationContext, MobilePushRegistry.CHANNEL_ID)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(title)
            .setContentText(body)
            .setAutoCancel(true)
            .setContentIntent(pendingIntent)
            .build()

        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
        manager?.notify((System.currentTimeMillis() and 0x7fffffff).toInt(), notification)
    }
}
