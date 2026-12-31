package com.margelo.nitro.oahostlink

import android.app.Activity
import android.app.Application
import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Bundle
import android.os.SystemClock
import com.margelo.nitro.core.Callback
import com.margelo.nitro.core.callAndForget
import java.io.BufferedReader
import java.io.InputStream
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.Future
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import java.util.zip.GZIPInputStream

class HybridOAHostLink : HybridOAHostLinkSpec() {
  private class ActiveSseStream(val streamId: String) {
    val cancelled = AtomicBoolean(false)
    @Volatile
    var connection: HttpURLConnection? = null
    @Volatile
    var future: Future<*>? = null

    fun cancel() {
      cancelled.set(true)
      try {
        connection?.disconnect()
      } catch (_: Throwable) {
        // Ignore disconnect errors during teardown.
      }
      connection = null
      try {
        future?.cancel(true)
      } catch (_: Throwable) {
        // Ignore cancellation errors.
      }
      future = null
    }
  }

  companion object : HybridOAHostLinkSpec.Companion {
    private const val CONNECT_TIMEOUT_MS = 10_000
    private const val READ_TIMEOUT_MS = 45_000

    private val executor = Executors.newCachedThreadPool { runnable ->
      Thread(runnable, "oa-hostlink-sse").apply { isDaemon = true }
    }

    private val activeStreams = ConcurrentHashMap<String, ActiveSseStream>()

    @Volatile
    private var sseFrameListener: Callback<(streamId: String, eventType: String, data: String, eventId: String) -> Unit>? = null

    @Volatile
    private var sseErrorListener: Callback<(streamId: String, code: Double, message: String) -> Unit>? = null

    @Volatile
    private var networkChangeListener: Callback<(status: String) -> Unit>? = null

    @Volatile
    private var lastNetworkStatus: String? = null

    private val lifecycleInstalled = AtomicBoolean(false)
    private val networkInstalled = AtomicBoolean(false)
    private val startedActivities = AtomicInteger(0)
    private val backgroundedAtMs = AtomicLong(0L)
    private val lastBackgroundDurationMs = AtomicLong(0L)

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

    private fun ensurePlatformObservers() {
      val ctx = appContext() ?: return
      if (lifecycleInstalled.compareAndSet(false, true)) {
        val app = ctx.applicationContext as? Application
        app?.registerActivityLifecycleCallbacks(object : Application.ActivityLifecycleCallbacks {
          override fun onActivityStarted(activity: Activity) {
            val count = startedActivities.incrementAndGet()
            if (count == 1) {
              val startedBg = backgroundedAtMs.getAndSet(0L)
              if (startedBg > 0L) {
                val elapsed = (SystemClock.elapsedRealtime() - startedBg).coerceAtLeast(0L)
                lastBackgroundDurationMs.set(elapsed)
              }
            }
          }

          override fun onActivityStopped(activity: Activity) {
            val count = startedActivities.decrementAndGet().coerceAtLeast(0)
            startedActivities.set(count)
            if (count == 0) {
              backgroundedAtMs.compareAndSet(0L, SystemClock.elapsedRealtime())
            }
          }

          override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) {}
          override fun onActivityResumed(activity: Activity) {}
          override fun onActivityPaused(activity: Activity) {}
          override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) {}
          override fun onActivityDestroyed(activity: Activity) {}
        })
      }

      if (networkInstalled.compareAndSet(false, true)) {
        try {
          val cm = ctx.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
          cm.registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
              val caps = cm.getNetworkCapabilities(network)
              notifyNetworkStatus(classifyCapabilities(caps))
            }

            override fun onCapabilitiesChanged(network: Network, networkCapabilities: NetworkCapabilities) {
              notifyNetworkStatus(classifyCapabilities(networkCapabilities))
            }

            override fun onLost(network: Network) {
              notifyNetworkStatus("offline")
            }
          })
        } catch (_: Throwable) {
          networkInstalled.set(false)
        }
      }
    }

    private fun classifyCapabilities(caps: NetworkCapabilities?): String {
      if (caps == null) return "offline"
      if (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) return "wifi"
      if (caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)) return "cellular"
      if (caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)) return "wired"
      return "other"
    }

    private fun notifyNetworkStatus(nextStatus: String) {
      val prev = lastNetworkStatus
      lastNetworkStatus = nextStatus
      if (prev != null && prev != nextStatus) {
        networkChangeListener?.callAndForget(nextStatus)
      }
    }

    override fun openSseStream(
      streamId: String,
      url: String,
      authToken: String,
      lastEventId: String?,
    ) {
      ensurePlatformObservers()
      closeSseStream(streamId)

      val cleanUrl = url.trim()
      if (!cleanUrl.startsWith("http://") && !cleanUrl.startsWith("https://")) {
        sseErrorListener?.callAndForget(streamId, 400.0, "Invalid SSE URL")
        return
      }

      val stream = ActiveSseStream(streamId)
      activeStreams[streamId] = stream

      stream.future = executor.submit {
        runSseLoop(stream, cleanUrl, authToken, lastEventId)
      }
    }

    override fun closeSseStream(streamId: String) {
      activeStreams.remove(streamId)?.cancel()
    }

    override fun setSseFrameListener(
      callback: Callback<(streamId: String, eventType: String, data: String, eventId: String) -> Unit>?,
    ) {
      ensurePlatformObservers()
      sseFrameListener = callback
    }

    override fun setSseErrorListener(
      callback: Callback<(streamId: String, code: Double, message: String) -> Unit>?,
    ) {
      ensurePlatformObservers()
      sseErrorListener = callback
    }

    override fun setNetworkChangeListener(callback: Callback<(status: String) -> Unit>?) {
      ensurePlatformObservers()
      networkChangeListener = callback
    }

    override fun getLastBackgroundDurationMs(): Double {
      ensurePlatformObservers()
      return lastBackgroundDurationMs.get().toDouble()
    }

    private fun runSseLoop(
      stream: ActiveSseStream,
      rawUrl: String,
      authToken: String,
      lastEventId: String?,
    ) {
      var connection: HttpURLConnection? = null
      try {
        val parsed = URL(rawUrl)
        val conn = (parsed.openConnection() as HttpURLConnection).apply {
          requestMethod = "GET"
          connectTimeout = CONNECT_TIMEOUT_MS
          readTimeout = READ_TIMEOUT_MS
          useCaches = false
          doInput = true
          instanceFollowRedirects = true
          setRequestProperty("Accept", "text/event-stream")
          setRequestProperty("Accept-Encoding", "gzip")
          setRequestProperty("Cache-Control", "no-cache")
          val trimmedToken = authToken.trim()
          if (trimmedToken.isNotEmpty()) {
            setRequestProperty("Authorization", "Bearer $trimmedToken")
          }
          val trimmedEventId = lastEventId?.trim()
          if (!trimmedEventId.isNullOrEmpty()) {
            setRequestProperty("Last-Event-ID", trimmedEventId)
          }
        }
        connection = conn
        stream.connection = conn

        val responseCode = conn.responseCode
        if (stream.cancelled.get()) return
        if (responseCode !in 200..299) {
          emitErrorIfActive(stream, responseCode.toDouble(), "SSE HTTP $responseCode")
          return
        }

        val rawInput: InputStream = conn.inputStream
        val contentEncoding = conn.contentEncoding?.lowercase() ?: ""
        val decodedStream: InputStream =
          if (contentEncoding.contains("gzip")) GZIPInputStream(rawInput) else rawInput

        var currentEvent = "message"
        var currentId = ""
        val dataLines = ArrayList<String>()

        BufferedReader(InputStreamReader(decodedStream, Charsets.UTF_8)).use { reader ->
          while (!stream.cancelled.get()) {
            val line = reader.readLine() ?: break
            if (line.isEmpty()) {
              if (dataLines.isNotEmpty()) {
                val payload = dataLines.joinToString("\n")
                val eventType = if (currentEvent.isEmpty()) "message" else currentEvent
                val eventId = currentId
                currentEvent = "message"
                dataLines.clear()
                if (!stream.cancelled.get()) {
                  sseFrameListener?.callAndForget(stream.streamId, eventType, payload, eventId)
                }
              } else {
                currentEvent = "message"
              }
              continue
            }

            if (line.startsWith(":")) {
              continue
            }

            when {
              line.startsWith("event:") -> {
                currentEvent = line.substring(6).trim()
              }
              line.startsWith("id:") -> {
                val candidate = line.substring(3).trim()
                if (!candidate.contains('\u0000')) {
                  currentId = candidate
                }
              }
              line.startsWith("data:") -> {
                val rawVal = line.substring(5)
                val value = if (rawVal.startsWith(" ")) rawVal.substring(1) else rawVal
                dataLines.add(value)
              }
            }
          }

          if (!stream.cancelled.get() && dataLines.isNotEmpty()) {
            val payload = dataLines.joinToString("\n")
            val eventType = if (currentEvent.isEmpty()) "message" else currentEvent
            sseFrameListener?.callAndForget(stream.streamId, eventType, payload, currentId)
          }
        }

        if (!stream.cancelled.get()) {
          emitErrorIfActive(stream, 0.0, "SSE stream closed by peer")
        }
      } catch (err: Throwable) {
        if (!stream.cancelled.get()) {
          emitErrorIfActive(stream, -1.0, err.message ?: "SSE transport error")
        }
      } finally {
        try {
          connection?.disconnect()
        } catch (_: Throwable) {
          // Ignore teardown errors.
        }
        activeStreams.remove(stream.streamId, stream)
      }
    }

    private fun emitErrorIfActive(stream: ActiveSseStream, code: Double, message: String) {
      if (!stream.cancelled.get()) {
        sseErrorListener?.callAndForget(stream.streamId, code, message)
      }
    }
  }
}
