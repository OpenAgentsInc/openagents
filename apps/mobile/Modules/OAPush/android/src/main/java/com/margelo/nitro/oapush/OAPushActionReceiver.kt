package com.margelo.nitro.oapush

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationManagerCompat
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import org.json.JSONObject

/**
 * Handles Lock Screen / Notification Shade / Wear OS `Approve` (`APPROVE_ACTION`) and
 * `Deny` (`DENY_ACTION`) button taps in the background without launching the foreground UI.
 */
class OAPushActionReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val actionId = intent.getStringExtra(OAPushConstants.EXTRA_PUSH_ACTION)
      ?: intent.action.orEmpty()
    val hostId = intent.getStringExtra(OAPushConstants.EXTRA_HOST_ID).orEmpty()
    val sessionId = intent.getStringExtra(OAPushConstants.EXTRA_SESSION_ID).orEmpty()
    val approvalId = intent.getStringExtra(OAPushConstants.EXTRA_APPROVAL_ID).orEmpty()
    val collapseTag = intent.getStringExtra(OAPushConstants.EXTRA_COLLAPSE_TAG).orEmpty()
    val truncated = intent.getBooleanExtra(OAPushConstants.EXTRA_TRUNCATED, true)

    val decision = when (actionId) {
      OAPushConstants.ACTION_APPROVE -> {
        // Refuse blind approval if command preview was truncated or approvalId is empty.
        if (truncated || approvalId.isBlank()) return
        "allow"
      }
      OAPushConstants.ACTION_DENY -> {
        if (approvalId.isBlank()) return
        "deny"
      }
      else -> return
    }

    val pendingResult = goAsync()
    val appCtx = context.applicationContext
    CoroutineScope(Dispatchers.IO).launch {
      try {
        val actionRecord = JSONObject()
          .put("actionId", actionId)
          .put("decision", decision)
          .put("hostId", hostId)
          .put("sessionId", sessionId)
          .put("approvalId", approvalId)
          .put("timestampMs", System.currentTimeMillis())

        OAPushKeyStore.recordPendingAction(appCtx, actionRecord)
        HybridOAPush.handleApprovalAction(actionRecord.toString())

        if (collapseTag.isNotEmpty()) {
          NotificationManagerCompat.from(appCtx)
            .cancel(collapseTag, OAPushConstants.NOTIFICATION_ID)
        }
      } finally {
        pendingResult.finish()
      }
    }
  }
}
