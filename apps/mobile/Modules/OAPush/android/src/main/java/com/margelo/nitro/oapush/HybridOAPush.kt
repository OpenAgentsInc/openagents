package com.margelo.nitro.oapush

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.google.firebase.messaging.FirebaseMessaging
import com.margelo.nitro.core.Promise

/**
 * Native Android HybridObject for OpenAgents E2EE Push Notifications (`OAPush`).
 */
class HybridOAPush : HybridOAPushSpec() {
  companion object : HybridOAPushSpec.Companion {
    @Volatile
    private var lastActionJson: String? = null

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

    fun handlePushToken(token: String) {
      OAPushKeyStore.setCachedPushToken(appContext(), token)
    }

    fun handleApprovalAction(actionJson: String) {
      lastActionJson = actionJson
    }

    override fun getDevicePublicKeyBase64(): String {
      return OAPushKeyStore.getOrCreateKeyPair(appContext()).publicKeySpkiBase64Url
    }

    override fun getPermissionStatus(): Promise<String> {
      val ctx = appContext() ?: return Promise.resolved("not_determined")
      val status = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        val granted = ContextCompat.checkSelfPermission(
          ctx,
          Manifest.permission.POST_NOTIFICATIONS,
        ) == PackageManager.PERMISSION_GRANTED
        if (granted && NotificationManagerCompat.from(ctx).areNotificationsEnabled()) {
          "authorized"
        } else if (!NotificationManagerCompat.from(ctx).areNotificationsEnabled()) {
          "denied"
        } else {
          "not_determined"
        }
      } else {
        if (NotificationManagerCompat.from(ctx).areNotificationsEnabled()) "authorized" else "denied"
      }
      return Promise.resolved(status)
    }

    override fun requestPermission(): Promise<Boolean> {
      val ctx = appContext() ?: return Promise.resolved(false)
      OAFirebaseMessagingService.ensureNotificationChannels(ctx)
      val granted = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        ContextCompat.checkSelfPermission(
          ctx,
          Manifest.permission.POST_NOTIFICATIONS,
        ) == PackageManager.PERMISSION_GRANTED
      } else {
        NotificationManagerCompat.from(ctx).areNotificationsEnabled()
      }
      return Promise.resolved(granted)
    }

    override fun getPushToken(): Promise<String> {
      val ctx = appContext()
      val cached = OAPushKeyStore.getCachedPushToken(ctx)
      if (cached.isNotEmpty()) {
        return Promise.resolved(cached)
      }
      val promise = Promise<String>()
      try {
        FirebaseMessaging.getInstance().token
          .addOnSuccessListener { token ->
            val clean = token?.trim().orEmpty()
            if (clean.isNotEmpty()) {
              OAPushKeyStore.setCachedPushToken(ctx, clean)
            }
            promise.resolve(clean)
          }
          .addOnFailureListener {
            promise.resolve("")
          }
      } catch (_: Throwable) {
        promise.resolve("")
      }
      return promise
    }

    override fun registerNotificationCategories() {
      val ctx = appContext() ?: return
      OAFirebaseMessagingService.ensureNotificationChannels(ctx)
    }

    override fun decryptTestEnvelope(envelopeJson: String): String {
      val keyPair = OAPushKeyStore.getOrCreateKeyPair(appContext())
      return OAPushE2eeCrypto.decryptEnvelopeJsonFailClosed(envelopeJson, keyPair)
    }
  }
}
