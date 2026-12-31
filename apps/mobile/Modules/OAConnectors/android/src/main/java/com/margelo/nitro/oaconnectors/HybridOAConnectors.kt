package com.margelo.nitro.oaconnectors

import android.Manifest
import android.app.Activity
import android.content.ContentUris
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.CalendarContract
import android.provider.ContactsContract
import androidx.browser.customtabs.CustomTabsIntent
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import com.margelo.nitro.core.Promise
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import org.json.JSONArray
import org.json.JSONObject

class HybridOAConnectors : HybridOAConnectorsSpec() {
  companion object : HybridOAConnectorsSpec.Companion {
    private const val MAX_CALENDAR_DAYS_AHEAD = 30
    private const val DEFAULT_CALENDAR_DAYS_AHEAD = 7
    private const val MAX_BOUNDED_ITEMS = 25
    private const val DEFAULT_BOUNDED_ITEMS = 10
    private const val MAX_CONTACTS_ITEMS = 10
    private const val DEFAULT_CONTACTS_ITEMS = 5
    private const val MIN_CONTACT_QUERY_LENGTH = 2
    private const val PERMISSION_REQUEST_CODE = 4912

    @Volatile
    private var pendingOAuthPromise: Promise<String>? = null

    @Volatile
    private var pendingCallbackScheme: String? = null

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

    private fun currentActivity(): Activity? {
      val ctx = appContext()
      if (ctx is Activity) return ctx
      return try {
        val cls = Class.forName("com.margelo.nitro.renderer.AndroidHost")
        val field = cls.getDeclaredField("activity")
        field.isAccessible = true
        field.get(null) as? Activity
      } catch (_: Throwable) {
        null
      }
    }

    /**
     * Hook invoked by MainActivity.onNewIntent when Android delivers an OAuth redirect URI
     * (`openagents://oauth/callback?...`) back from Chrome Custom Tabs.
     */
    @JvmStatic
    fun completeOAuthCallback(callbackUrl: String): Boolean {
      val promise = pendingOAuthPromise ?: return false
      val expectedScheme = pendingCallbackScheme ?: return false
      val parsed = try {
        Uri.parse(callbackUrl)
      } catch (_: Throwable) {
        return false
      }
      if (!expectedScheme.equals(parsed.scheme, ignoreCase = true)) {
        return false
      }
      pendingOAuthPromise = null
      pendingCallbackScheme = null
      promise.resolve(callbackUrl)
      return true
    }

    /**
     * Hook invoked when the user returns to the app without completing the Custom Tab OAuth flow.
     */
    @JvmStatic
    fun cancelPendingOAuthSession() {
      val promise = pendingOAuthPromise ?: return
      pendingOAuthPromise = null
      pendingCallbackScheme = null
      promise.resolve("")
    }

    override fun startOAuthSession(authorizeUrl: String, callbackScheme: String): Promise<String> {
      val ctx = appContext() ?: return Promise.resolved("")
      val trimmedUrl = authorizeUrl.trim()
      val trimmedScheme = callbackScheme.trim().replace("://", "").replace(":", "")
      if (trimmedScheme.isEmpty()) return Promise.resolved("")

      val uri = try {
        Uri.parse(trimmedUrl)
      } catch (_: Throwable) {
        return Promise.resolved("")
      }
      val scheme = uri.scheme?.lowercase(Locale.US) ?: ""
      val host = uri.host?.lowercase(Locale.US) ?: ""
      val isLoopback = host == "localhost" || host == "127.0.0.1" || host == "::1"
      if (scheme != "https" && !(scheme == "http" && isLoopback)) {
        return Promise.resolved("")
      }

      // Cancel any stale pending session cleanly before launching a new one.
      cancelPendingOAuthSession()

      val promise = Promise<String>()
      pendingOAuthPromise = promise
      pendingCallbackScheme = trimmedScheme

      return try {
        val customTabsIntent = CustomTabsIntent.Builder()
          .setShowTitle(true)
          .build()
        val activity = currentActivity()
        if (activity != null) {
          customTabsIntent.launchUrl(activity, uri)
        } else {
          customTabsIntent.intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
          customTabsIntent.launchUrl(ctx, uri)
        }
        promise
      } catch (_: Throwable) {
        pendingOAuthPromise = null
        pendingCallbackScheme = null
        Promise.resolved("")
      }
    }

    override fun getPhoneConnectorPermission(kind: String): Promise<String> {
      val normalized = kind.trim().lowercase(Locale.US)
      return Promise.resolved(checkPermissionStatus(normalized))
    }

    override fun requestPhoneConnectorPermission(kind: String): Promise<String> {
      val normalized = kind.trim().lowercase(Locale.US)
      val permission = when (normalized) {
        "calendar" -> Manifest.permission.READ_CALENDAR
        "contacts" -> Manifest.permission.READ_CONTACTS
        else -> return Promise.resolved("unavailable")
      }
      val current = checkPermissionStatus(normalized)
      if (current == "granted") return Promise.resolved("granted")

      val activity = currentActivity()
      if (activity != null) {
        try {
          ActivityCompat.requestPermissions(activity, arrayOf(permission), PERMISSION_REQUEST_CODE)
        } catch (_: Throwable) {
          // Return current status if request dialog cannot be presented.
        }
      }
      return Promise.resolved(checkPermissionStatus(normalized))
    }

    override fun queryPhoneConnectorOnDemand(kind: String, queryJson: String): Promise<String> {
      val normalized = kind.trim().lowercase(Locale.US)
      val status = checkPermissionStatus(normalized)
      if (status != "granted") {
        val err = JSONObject()
          .put("ok", false)
          .put("kind", normalized)
          .put("permission", status)
          .put("error", "permission_not_granted")
          .put("items", JSONArray())
          .put("count", 0)
          .put("truncated", false)
        return Promise.resolved(err.toString())
      }

      val params = try {
        JSONObject(if (queryJson.isBlank()) "{}" else queryJson)
      } catch (_: Throwable) {
        JSONObject()
      }

      val result = when (normalized) {
        "calendar" -> queryCalendarOnDemand(params)
        "contacts" -> queryContactsOnDemand(params)
        "reminders" -> JSONObject()
          .put("ok", false)
          .put("kind", "reminders")
          .put("error", "unavailable_on_android")
          .put("items", JSONArray())
          .put("count", 0)
          .put("truncated", false)
          .toString()
        else -> JSONObject()
          .put("ok", false)
          .put("kind", normalized)
          .put("error", "unsupported_connector_kind")
          .put("items", JSONArray())
          .put("count", 0)
          .put("truncated", false)
          .toString()
      }
      return Promise.resolved(result)
    }

    private fun checkPermissionStatus(kind: String): String {
      val ctx = appContext() ?: return "unavailable"
      val permission = when (kind) {
        "calendar" -> Manifest.permission.READ_CALENDAR
        "contacts" -> Manifest.permission.READ_CONTACTS
        "reminders" -> return "unavailable"
        else -> return "unavailable"
      }
      val granted = ContextCompat.checkSelfPermission(ctx, permission) == PackageManager.PERMISSION_GRANTED
      return if (granted) "granted" else "not_determined"
    }

    private fun clampInt(obj: JSONObject, key: String, defaultValue: Int, minValue: Int, maxValue: Int): Int {
      val raw = if (obj.has(key)) obj.optInt(key, defaultValue) else defaultValue
      return raw.coerceIn(minValue, maxValue)
    }

    private fun isoFormat(millis: Long): String {
      val sdf = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale.US)
      sdf.timeZone = TimeZone.getTimeZone("UTC")
      return sdf.format(Date(millis))
    }

    private fun queryCalendarOnDemand(params: JSONObject): String {
      val ctx = appContext() ?: return errorJson("calendar", "context_unavailable")
      val daysAhead = clampInt(params, "daysAhead", DEFAULT_CALENDAR_DAYS_AHEAD, 1, MAX_CALENDAR_DAYS_AHEAD)
      val limit = clampInt(params, "limit", DEFAULT_BOUNDED_ITEMS, 1, MAX_BOUNDED_ITEMS)
      val filterText = params.optString("query", "").trim().lowercase(Locale.US)

      val now = System.currentTimeMillis()
      val end = now + daysAhead.toLong() * 86_400_000L
      val builder = CalendarContract.Instances.CONTENT_URI.buildUpon()
      ContentUris.appendId(builder, now)
      ContentUris.appendId(builder, end)

      val projection = arrayOf(
        CalendarContract.Instances.EVENT_ID,
        CalendarContract.Instances.TITLE,
        CalendarContract.Instances.BEGIN,
        CalendarContract.Instances.END,
        CalendarContract.Instances.ALL_DAY,
        CalendarContract.Instances.EVENT_LOCATION
      )

      val items = JSONArray()
      var truncated = false
      try {
        ctx.contentResolver.query(
          builder.build(),
          projection,
          null,
          null,
          "${CalendarContract.Instances.BEGIN} ASC"
        )?.use { cursor ->
          while (cursor.moveToNext()) {
            val title = cursor.getString(1) ?: "(Untitled event)"
            val location = cursor.getString(5) ?: ""
            if (filterText.isNotEmpty() &&
              !title.lowercase(Locale.US).contains(filterText) &&
              !location.lowercase(Locale.US).contains(filterText)
            ) {
              continue
            }
            if (items.length() >= limit) {
              truncated = true
              break
            }
            items.put(
              JSONObject()
                .put("id", cursor.getLong(0).toString())
                .put("title", title)
                .put("startIso", isoFormat(cursor.getLong(2)))
                .put("endIso", isoFormat(cursor.getLong(3)))
                .put("isAllDay", cursor.getInt(4) == 1)
                .put("location", location)
                .put("calendar", "Calendar")
            )
          }
        }
      } catch (_: Throwable) {
        return errorJson("calendar", "calendar_query_failed")
      }

      return JSONObject()
        .put("ok", true)
        .put("kind", "calendar")
        .put("daysAhead", daysAhead)
        .put("limit", limit)
        .put("count", items.length())
        .put("truncated", truncated)
        .put("items", items)
        .toString()
    }

    private fun queryContactsOnDemand(params: JSONObject): String {
      val ctx = appContext() ?: return errorJson("contacts", "context_unavailable")
      // Privacy invariant: NEVER bulk dump address book; require a specific search query.
      val query = params.optString("query", "").trim()
      if (query.length < MIN_CONTACT_QUERY_LENGTH) {
        return errorJson("contacts", "query_required_min_2_chars")
      }
      val limit = clampInt(params, "limit", DEFAULT_CONTACTS_ITEMS, 1, MAX_CONTACTS_ITEMS)

      val filterUri = Uri.withAppendedPath(
        ContactsContract.Contacts.CONTENT_FILTER_URI,
        Uri.encode(query)
      )
      val projection = arrayOf(
        ContactsContract.Contacts._ID,
        ContactsContract.Contacts.DISPLAY_NAME_PRIMARY
      )

      val items = JSONArray()
      var truncated = false
      try {
        ctx.contentResolver.query(
          filterUri,
          projection,
          null,
          null,
          "${ContactsContract.Contacts.DISPLAY_NAME_PRIMARY} ASC"
        )?.use { cursor ->
          while (cursor.moveToNext()) {
            if (items.length() >= limit) {
              truncated = true
              break
            }
            val contactId = cursor.getString(0) ?: ""
            val name = cursor.getString(1) ?: ""
            items.put(
              JSONObject()
                .put("id", contactId)
                .put("name", name)
                .put("organization", "")
                .put("email", "")
                .put("phone", "")
            )
          }
        }
      } catch (_: Throwable) {
        return errorJson("contacts", "contacts_query_failed")
      }

      return JSONObject()
        .put("ok", true)
        .put("kind", "contacts")
        .put("limit", limit)
        .put("count", items.length())
        .put("truncated", truncated)
        .put("items", items)
        .toString()
    }

    private fun errorJson(kind: String, error: String): String {
      return JSONObject()
        .put("ok", false)
        .put("kind", kind)
        .put("error", error)
        .put("items", JSONArray())
        .put("count", 0)
        .put("truncated", false)
        .toString()
    }
  }
}
