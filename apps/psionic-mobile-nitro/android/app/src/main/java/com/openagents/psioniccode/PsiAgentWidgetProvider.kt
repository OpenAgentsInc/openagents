package com.openagents.psioniccode

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.widget.RemoteViews
import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONTokener
import java.util.Locale

/**
 * Pure-OLED Home Screen AppWidget displaying live Needs Input / Active / Settled agent counts
 * and the top session title from `SharedPreferences("psi.widget", MODE_PRIVATE)` (`agents_json`).
 */
class PsiAgentWidgetProvider : AppWidgetProvider() {
  override fun onUpdate(
    context: Context,
    appWidgetManager: AppWidgetManager,
    appWidgetIds: IntArray,
  ) {
    val snapshot = readSnapshot(context)
    for (appWidgetId in appWidgetIds) {
      updateWidget(context, appWidgetManager, appWidgetId, snapshot)
    }
  }

  private data class WidgetSnapshot(
    val needsInput: Int,
    val active: Int,
    val settled: Int,
    val topSessionTitle: String,
  )

  companion object {
    const val PREFS_WIDGET = "psi.widget"
    const val KEY_AGENTS_JSON = "agents_json"
    private const val DEFAULT_SUBTITLE = "No active sessions"

    fun updateAllWidgets(context: Context) {
      val appContext = context.applicationContext
      val manager = AppWidgetManager.getInstance(appContext)
      val component = ComponentName(appContext, PsiAgentWidgetProvider::class.java)
      val ids = manager.getAppWidgetIds(component)
      if (ids.isEmpty()) return
      val snapshot = readSnapshot(appContext)
      for (id in ids) {
        updateWidget(appContext, manager, id, snapshot)
      }
    }

    private fun updateWidget(
      context: Context,
      appWidgetManager: AppWidgetManager,
      appWidgetId: Int,
      snapshot: WidgetSnapshot,
    ) {
      val views = RemoteViews(context.packageName, R.layout.psi_agent_widget)
      views.setTextViewText(R.id.psi_widget_title, context.getString(R.string.app_name))
      views.setTextViewText(R.id.psi_widget_active_count, snapshot.active.toString())
      views.setTextViewText(R.id.psi_widget_needs_input_count, snapshot.needsInput.toString())
      views.setTextViewText(R.id.psi_widget_settled_count, snapshot.settled.toString())
      views.setTextViewText(R.id.psi_widget_top_session, snapshot.topSessionTitle)

      val launchIntent = Intent(context, MainActivity::class.java).apply {
        flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
      }
      val pendingIntent = PendingIntent.getActivity(
        context,
        appWidgetId,
        launchIntent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
      )
      views.setOnClickPendingIntent(R.id.psi_widget_root, pendingIntent)

      appWidgetManager.updateAppWidget(appWidgetId, views)
    }

    private fun readSnapshot(context: Context): WidgetSnapshot {
      val raw = context.applicationContext
        .getSharedPreferences(PREFS_WIDGET, Context.MODE_PRIVATE)
        .getString(KEY_AGENTS_JSON, null)
        ?.trim()
        .orEmpty()

      if (raw.isEmpty()) {
        return WidgetSnapshot(0, 0, 0, DEFAULT_SUBTITLE)
      }

      return runCatching {
        when (val parsed = JSONTokener(raw).nextValue()) {
          is JSONObject -> parseObjectSnapshot(parsed)
          is JSONArray -> parseArraySnapshot(parsed)
          else -> WidgetSnapshot(0, 0, 0, DEFAULT_SUBTITLE)
        }
      }.getOrDefault(WidgetSnapshot(0, 0, 0, DEFAULT_SUBTITLE))
    }

    private fun parseObjectSnapshot(obj: JSONObject): WidgetSnapshot {
      val sessionsArray = obj.optJSONArray("sessions") ?: obj.optJSONArray("agents")
      val derived = sessionsArray?.let { parseArraySnapshot(it) }

      val needsInput = optFirstInt(obj, "needsInput", "needs_input", "needsInputCount")
        ?: derived?.needsInput
        ?: 0
      val active = optFirstInt(obj, "active", "activeCount", "running")
        ?: derived?.active
        ?: 0
      val settled = optFirstInt(obj, "settled", "settledCount", "completed", "idle")
        ?: derived?.settled
        ?: 0

      val topTitle = optFirstNonBlankString(
        obj,
        "topSessionTitle",
        "top_session_title",
        "topTitle",
        "sessionTitle",
        "subtitle",
        "title",
      ) ?: derived?.topSessionTitle ?: DEFAULT_SUBTITLE

      return WidgetSnapshot(
        needsInput = needsInput.coerceAtLeast(0),
        active = active.coerceAtLeast(0),
        settled = settled.coerceAtLeast(0),
        topSessionTitle = topTitle,
      )
    }

    private fun parseArraySnapshot(array: JSONArray): WidgetSnapshot {
      var needsInput = 0
      var active = 0
      var settled = 0
      var needsInputTitle: String? = null
      var activeTitle: String? = null
      var fallbackTitle: String? = null

      for (i in 0 until array.length()) {
        val item = array.optJSONObject(i) ?: continue
        val status = optFirstNonBlankString(item, "status", "state", "phase")
          ?.lowercase(Locale.ROOT)
          .orEmpty()
        val title = optFirstNonBlankString(item, "title", "sessionTitle", "name", "label")
        if (fallbackTitle == null && title != null) fallbackTitle = title

        when (status) {
          "needs_input", "needsinput", "needs-input", "waiting", "approval", "blocked" -> {
            needsInput++
            if (needsInputTitle == null && title != null) needsInputTitle = title
          }
          "active", "running", "working", "streaming", "in_progress" -> {
            active++
            if (activeTitle == null && title != null) activeTitle = title
          }
          "settled", "done", "completed", "idle", "finished" -> {
            settled++
          }
          else -> {
            if (item.optBoolean("needsInput", false)) {
              needsInput++
              if (needsInputTitle == null && title != null) needsInputTitle = title
            } else if (item.optBoolean("active", false)) {
              active++
              if (activeTitle == null && title != null) activeTitle = title
            } else {
              settled++
            }
          }
        }
      }

      val topTitle = needsInputTitle ?: activeTitle ?: fallbackTitle ?: DEFAULT_SUBTITLE
      return WidgetSnapshot(needsInput, active, settled, topTitle)
    }

    private fun optFirstInt(obj: JSONObject, vararg keys: String): Int? {
      for (key in keys) {
        if (obj.has(key) && !obj.isNull(key)) {
          val value = obj.optInt(key, Int.MIN_VALUE)
          if (value != Int.MIN_VALUE) return value
        }
      }
      return null
    }

    private fun optFirstNonBlankString(obj: JSONObject, vararg keys: String): String? {
      for (key in keys) {
        if (obj.has(key) && !obj.isNull(key)) {
          val value = obj.optString(key, "").trim()
          if (value.isNotEmpty()) return value
        }
      }
      return null
    }
  }
}
