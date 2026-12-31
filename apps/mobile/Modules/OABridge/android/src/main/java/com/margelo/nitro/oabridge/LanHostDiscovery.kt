package com.margelo.nitro.oabridge

import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.os.Build
import android.os.SystemClock
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONArray
import org.json.JSONObject
import java.net.Inet4Address
import java.net.InetAddress
import java.util.Collections
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.coroutines.resume
import kotlin.math.max
import kotlin.math.min

/**
 * Discovers local `_psionic._tcp.` mDNS/DNS-SD services via Android [NsdManager],
 * resolves hosts and TXT records, deduplicates URLs, and cleans up listeners safely.
 */
internal object LanHostDiscovery {
  private const val SERVICE_TYPE = "_psionic._tcp."
  private const val DEFAULT_PORT = 49375
  private const val MIN_TIMEOUT_MS = 300L
  private const val MAX_TIMEOUT_MS = 5000L

  suspend fun discoverJson(context: Context, timeoutMs: Double): String = withContext(Dispatchers.IO) {
    val clampedMs = if (timeoutMs.isNaN() || timeoutMs.isInfinite()) {
      900L
    } else {
      timeoutMs.toLong().coerceIn(MIN_TIMEOUT_MS, MAX_TIMEOUT_MS)
    }

    val nsd = runCatching {
      context.applicationContext.getSystemService(Context.NSD_SERVICE) as? NsdManager
    }.getOrNull() ?: return@withContext "[]"

    val deadlineMs = SystemClock.elapsedRealtime() + clampedMs
    val foundServices = Collections.synchronizedList(ArrayList<NsdServiceInfo>())
    val seenNames = Collections.synchronizedSet(HashSet<String>())
    val stopped = AtomicBoolean(false)

    val listener = object : NsdManager.DiscoveryListener {
      override fun onDiscoveryStarted(regType: String) = Unit

      override fun onServiceFound(serviceInfo: NsdServiceInfo) {
        val key = "${serviceInfo.serviceName}|${serviceInfo.serviceType}"
        if (seenNames.add(key)) {
          foundServices.add(serviceInfo)
        }
      }

      override fun onServiceLost(serviceInfo: NsdServiceInfo) = Unit

      override fun onDiscoveryStopped(serviceType: String) {
        stopped.set(true)
      }

      override fun onStartDiscoveryFailed(serviceType: String, errorCode: Int) {
        if (stopped.compareAndSet(false, true)) {
          runCatching { nsd.stopServiceDiscovery(this) }
        }
      }

      override fun onStopDiscoveryFailed(serviceType: String, errorCode: Int) {
        stopped.set(true)
      }
    }

    val started = runCatching {
      nsd.discoverServices(SERVICE_TYPE, NsdManager.PROTOCOL_DNS_SD, listener)
      true
    }.getOrDefault(false)
    if (!started) return@withContext "[]"

    try {
      // Reserve up to 350ms (or half the window for very short timeouts) for service resolution.
      val browseBudgetMs = max(150L, clampedMs - min(350L, clampedMs / 2L))
      delay(browseBudgetMs)
    } finally {
      if (stopped.compareAndSet(false, true)) {
        runCatching { nsd.stopServiceDiscovery(listener) }
      }
    }

    val snapshot = synchronized(foundServices) { ArrayList(foundServices) }
    val dedupByUrl = LinkedHashMap<String, JSONObject>()

    for (service in snapshot) {
      val remainingMs = deadlineMs - SystemClock.elapsedRealtime()
      if (remainingMs < 40L) break

      val resolved = resolveService(nsd, service, min(350L, remainingMs)) ?: continue
      val entry = buildHostEntry(resolved) ?: continue
      val normalizedUrl = entry.optString("url").lowercase()
      val existing = dedupByUrl[normalizedUrl]
      if (existing == null || (existing.optString("serverId").isEmpty() && entry.optString("serverId").isNotEmpty())) {
        dedupByUrl[normalizedUrl] = entry
      }
    }

    val out = JSONArray()
    for (item in dedupByUrl.values) {
      out.put(item)
    }
    out.toString()
  }

  private fun buildHostEntry(info: NsdServiceInfo): JSONObject? {
    val attrs = runCatching { info.attributes }.getOrNull().orEmpty()
    val serverId = txtAttr(attrs, "sid", "serverId")
    val hostName = txtAttr(attrs, "name", "hostName")
      .ifEmpty { info.serviceName.orEmpty().trim() }
      .ifEmpty { "OpenAgents Host" }
    val version = txtAttr(attrs, "v", "version")
    val txtPort = txtAttr(attrs, "port").toIntOrNull()?.takeIf { it in 1..65535 }
    val resolvedPort = info.port.takeIf { it in 1..65535 }
    val port = txtPort ?: resolvedPort ?: DEFAULT_PORT

    val hostAddress = pickBestHostAddress(info)
      .ifEmpty { txtAttr(attrs, "host") }
      .ifEmpty {
        val svc = info.serviceName.orEmpty().trim()
        if (svc.isNotEmpty()) "$svc.local" else ""
      }
    if (hostAddress.isEmpty()) return null

    val formattedHost = if (hostAddress.contains(':') && !hostAddress.startsWith('[')) {
      "[$hostAddress]"
    } else {
      hostAddress
    }
    val url = "http://$formattedHost:$port"

    return JSONObject()
      .put("hostName", hostName)
      .put("url", url)
      .put("serverId", serverId)
      .put("version", version)
      .put("port", port)
  }

  @Suppress("DEPRECATION")
  private fun pickBestHostAddress(info: NsdServiceInfo): String {
    val addresses: List<InetAddress> = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
      runCatching { info.hostAddresses }.getOrNull().orEmpty()
    } else {
      listOfNotNull(runCatching { info.host }.getOrNull())
    }
    if (addresses.isEmpty()) return ""

    // Prefer non-loopback IPv4, then any IPv4, then non-link-local IPv6, then first available.
    val preferred = addresses.firstOrNull { it is Inet4Address && !it.isLoopbackAddress }
      ?: addresses.firstOrNull { it is Inet4Address }
      ?: addresses.firstOrNull { !it.isLinkLocalAddress && !it.isLoopbackAddress }
      ?: addresses.first()

    return preferred.hostAddress?.substringBefore('%')?.trim().orEmpty()
  }

  private fun txtAttr(attrs: Map<String, ByteArray?>, vararg keys: String): String {
    for (k in keys) {
      val bytes = attrs[k] ?: continue
      val decoded = String(bytes, Charsets.UTF_8).trim()
      if (decoded.isNotEmpty()) return decoded
    }
    return ""
  }

  @Suppress("DEPRECATION")
  private suspend fun resolveService(
    nsd: NsdManager,
    service: NsdServiceInfo,
    timeoutMs: Long,
  ): NsdServiceInfo? {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
      return resolveServiceApi34(nsd, service, timeoutMs)
    }
    return withTimeoutOrNull(timeoutMs) {
      suspendCancellableCoroutine { cont ->
        val done = AtomicBoolean(false)
        try {
          nsd.resolveService(
            service,
            object : NsdManager.ResolveListener {
              override fun onResolveFailed(serviceInfo: NsdServiceInfo, errorCode: Int) {
                if (done.compareAndSet(false, true) && cont.isActive) {
                  cont.resume(null)
                }
              }

              override fun onServiceResolved(serviceInfo: NsdServiceInfo) {
                if (done.compareAndSet(false, true) && cont.isActive) {
                  cont.resume(serviceInfo)
                }
              }
            },
          )
        } catch (_: Throwable) {
          if (done.compareAndSet(false, true) && cont.isActive) {
            cont.resume(null)
          }
        }
      }
    }
  }

  private suspend fun resolveServiceApi34(
    nsd: NsdManager,
    service: NsdServiceInfo,
    timeoutMs: Long,
  ): NsdServiceInfo? {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.UPSIDE_DOWN_CAKE) return null
    val callbackRef = arrayOfNulls<NsdManager.ServiceInfoCallback>(1)
    return try {
      withTimeoutOrNull(timeoutMs) {
        suspendCancellableCoroutine { cont ->
          val done = AtomicBoolean(false)
          val cb = object : NsdManager.ServiceInfoCallback {
            override fun onServiceInfoCallbackRegistrationFailed(errorCode: Int) {
              if (done.compareAndSet(false, true) && cont.isActive) {
                cont.resume(null)
              }
            }

            override fun onServiceUpdated(serviceInfo: NsdServiceInfo) {
              if (done.compareAndSet(false, true) && cont.isActive) {
                cont.resume(serviceInfo)
              }
            }

            override fun onServiceLost() = Unit

            override fun onServiceInfoCallbackUnregistered() = Unit
          }
          callbackRef[0] = cb
          try {
            nsd.registerServiceInfoCallback(service, { it.run() }, cb)
          } catch (_: Throwable) {
            if (done.compareAndSet(false, true) && cont.isActive) {
              cont.resume(null)
            }
          }
        }
      }
    } finally {
      callbackRef[0]?.let { cb ->
        runCatching { nsd.unregisterServiceInfoCallback(cb) }
      }
    }
  }
}
