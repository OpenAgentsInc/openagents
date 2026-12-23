package com.openagents.psioniccode

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.os.Build
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import okhttp3.Call
import okhttp3.Callback
import okhttp3.ConnectionPool
import okhttp3.Headers
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.io.InputStreamReader
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.net.NetworkInterface
import java.net.SocketTimeoutException
import java.net.URI
import java.net.URLDecoder
import java.net.URLEncoder
import java.security.SecureRandom
import java.time.Instant
import java.util.Base64
import java.util.Collections
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlin.math.max

data class RuntimeHostState(
    val activeUrl: String?,
    val activeRouteKind: String?,
    val rttMs: Int?,
    val reachability: String,
    val lastError: String?
)

data class PushApprovalSettlement(
    val settled: Boolean,
    val alreadySettled: Boolean,
    val status: Int
)

data class DiscoveredLanHostRecord(
    val serverId: String,
    val hostName: String,
    val version: String,
    val host: String,
    val port: Int,
    val url: String
) {
    fun toJson(): JSONObject = JSONObject()
        .put("serverId", serverId)
        .put("hostName", hostName)
        .put("version", version)
        .put("host", host)
        .put("port", port)
        .put("url", url)
}

/**
 * Native Android `ServerLink` multi-address racer (`3.5 s`), `TRANSPORT_VPN` / `tun*`-aware
 * rotating `OkHttpClient` pool (`connectionPool.evictAll()` without killing active calls),
 * `45 s`-watchdog SSE multiplexer, and 2-stage `ConnectionDoctor`.
 */
class ServerLinkManager(
    internal val vault: HostCredentialVault,
    context: Context? = null,
    baseClient: OkHttpClient? = null,
    private val isPhysicalDevice: Boolean = !isRunningOnEmulator(),
    private val defaultDeviceName: String = defaultAndroidDeviceName(),
    private val sseInitialWatchdogMs: Long = 6_000L,
    private val sseReadWatchdogMs: Long = 45_000L
) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val connectionPool = ConnectionPool(8, 2, TimeUnit.MINUTES)
    private val httpClient: OkHttpClient = (baseClient ?: OkHttpClient.Builder().build())
        .newBuilder()
        .connectionPool(connectionPool)
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(15, TimeUnit.SECONDS)
        .writeTimeout(15, TimeUnit.SECONDS)
        .followRedirects(false)
        .followSslRedirects(false)
        .build()

    private val sseHttpClient: OkHttpClient = httpClient.newBuilder()
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(0, TimeUnit.MILLISECONDS)
        .writeTimeout(15, TimeUnit.SECONDS)
        .build()

    private val appContext: Context? = context?.applicationContext
    private val runtimeStates = ConcurrentHashMap<String, RuntimeHostState>()
    private val activeStreams = ConcurrentHashMap<String, ActiveSseStream>()
    private var connectivityManager: ConnectivityManager? = null
    private var networkCallback: ConnectivityManager.NetworkCallback? = null
    var lanDiscoveryOverride: (suspend (Int) -> List<DiscoveredLanHostRecord>)? = null
    @Volatile
    var debugLoopbackMdnsPorts: List<Int>? = null

    @Volatile
    var networkType: String = "wifi"
        private set

    @Volatile
    var vpnActive: Boolean = false
        private set

    @Volatile
    private var lastTunnelSignature: String = ""

    var onSseFrame: ((JSONObject) -> Unit)? = null
    var onNetworkChange: ((JSONObject) -> Unit)? = null

    private class ActiveSseStream(
        val streamId: String,
        val hostId: String,
        val call: Call,
        val readerJob: Job,
        val watchdogJob: Job,
        val closedExplicitly: AtomicBoolean = AtomicBoolean(false)
    ) {
        fun cancel() {
            closedExplicitly.set(true)
            watchdogJob.cancel()
            call.cancel()
            readerJob.cancel()
        }
    }

    init {
        lastTunnelSignature = scanTunnelInterfacesSignature()
        vpnActive = lastTunnelSignature.isNotEmpty()
        if (context != null) {
            startNetworkMonitoring(context.applicationContext)
        }
    }

    fun shutdown() {
        val cm = connectivityManager
        val cb = networkCallback
        if (cm != null && cb != null) {
            runCatching { cm.unregisterNetworkCallback(cb) }
        }
        for (stream in activeStreams.values) {
            stream.cancel()
        }
        activeStreams.clear()
        evictPoolOffMainThread(connectionPool)
    }

    private fun rotateSocketPool() {
        // OPC-20 invariant: evict idle sockets so newly raced connections bind the new
        // Wi-Fi / Cellular / Tailscale interface without canceling in-flight requests!
        evictPoolOffMainThread(httpClient.connectionPool)
    }

    private fun evictPoolOffMainThread(pool: ConnectionPool) {
        val onMain = runCatching {
            android.os.Looper.myLooper() == android.os.Looper.getMainLooper()
        }.getOrDefault(false)
        if (onMain) {
            Thread { runCatching { pool.evictAll() } }.start()
        } else {
            runCatching { pool.evictAll() }
        }
    }

    private fun startNetworkMonitoring(appContext: Context) {
        val cm = appContext.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
            ?: return
        connectivityManager = cm
        refreshSnapshotFromConnectivity(cm, notifyAndRace = false)

        val callback = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                refreshSnapshotFromConnectivity(cm, notifyAndRace = true)
            }

            override fun onLost(network: Network) {
                refreshSnapshotFromConnectivity(cm, notifyAndRace = true)
            }

            override fun onCapabilitiesChanged(network: Network, networkCapabilities: NetworkCapabilities) {
                refreshSnapshotFromConnectivity(cm, notifyAndRace = true)
            }
        }
        networkCallback = callback
        runCatching {
            val req = NetworkRequest.Builder()
                .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                .build()
            cm.registerNetworkCallback(req, callback)
        }
    }

    private fun refreshSnapshotFromConnectivity(cm: ConnectivityManager, notifyAndRace: Boolean) {
        val active = runCatching { cm.activeNetwork }.getOrNull()
        val caps = active?.let { runCatching { cm.getNetworkCapabilities(it) }.getOrNull() }
        val tunSig = scanTunnelInterfacesSignature()
        val hasVpn = (caps?.hasTransport(NetworkCapabilities.TRANSPORT_VPN) == true) || tunSig.isNotEmpty()
        val nextKind = when {
            caps == null -> "offline"
            caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "wifi"
            caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "cellular"
            caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> "wired"
            caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) -> "other"
            else -> "offline"
        }
        val changed = nextKind != networkType || hasVpn != vpnActive || tunSig != lastTunnelSignature
        networkType = nextKind
        vpnActive = hasVpn
        lastTunnelSignature = tunSig
        if (notifyAndRace && changed) {
            rotateSocketPool()
            onNetworkChange?.invoke(
                JSONObject()
                    .put("networkType", networkType)
                    .put("vpnActive", vpnActive)
            )
            scope.launch {
                runCatching { raceHosts(null) }
            }
        }
    }

    fun listHostSummaries(): JSONArray {
        val arr = JSONArray()
        for (host in vault.loadHosts()) {
            arr.put(serializeSummary(host))
        }
        return arr
    }

    private fun serializeSummary(host: StoredPairedHost): JSONObject {
        val rt = runtimeStates[host.hostId]
        val cands = JSONArray()
        for (c in host.candidateUrls) {
            cands.put(JSONObject().put("kind", c.kind).put("url", c.url))
        }
        val obj = JSONObject()
            .put("hostId", host.hostId)
            .put("displayName", host.displayName)
            .put("authority", host.authority)
            .put("platform", host.platform)
            .put("version", host.version)
            .put("deviceId", host.deviceId)
            .put("expiresAt", host.expiresAt)
            .put("reachability", rt?.reachability ?: "offline")
            .put("candidateUrls", cands)
        if (rt?.activeUrl != null) obj.put("activeUrl", rt.activeUrl)
        if (rt?.activeRouteKind != null) obj.put("activeRouteKind", rt.activeRouteKind)
        if (rt?.rttMs != null) obj.put("rttMs", rt.rttMs)
        if (!host.lastSeenAt.isNullOrEmpty()) obj.put("lastSeenAt", host.lastSeenAt)
        if (!rt?.lastError.isNullOrEmpty()) obj.put("lastError", rt?.lastError)
        return obj
    }

    suspend fun previewPairInput(rawInput: String): JSONObject = withContext(Dispatchers.IO) {
        val trimmed = rawInput.trim()
        if (trimmed.isEmpty()) {
            throw IllegalArgumentException("Enter a valid psioniccode://pair link or connect URL.")
        }
        val parsed = try {
            URI(trimmed)
        } catch (_: Exception) {
            throw IllegalArgumentException("Enter a valid psioniccode://pair link or connect URL.")
        }

        val scheme = (parsed.scheme ?: "").lowercase()
        if (scheme == "psioniccode" || scheme == "openagents") {
            val queryItems = parseQueryItems(parsed.rawQuery)
            val code = firstQueryValue(queryItems, "c", "code")?.let { decodePercentOnly(it).trim() }.orEmpty()
            val confirm = firstQueryValue(queryItems, "cc", "confirm")?.let { decodePercentOnly(it).trim() }
            val uriHostKey = firstQueryValue(queryItems, "hk", "hostKey")?.let { decodePercentOnly(it).trim() }
            if (!uriHostKey.isNullOrEmpty() && extractEd25519Raw32(uriHostKey) == null) {
                throw IllegalArgumentException("Invalid host identity public key in pairing link.")
            }
            val rawName = firstQueryValue(queryItems, "n", "name")
                ?.let { URLDecoder.decode(it, "UTF-8") }
                ?: "Psionic Host"

            val rawUrls = mutableListOf<String>()
            for ((k, v) in queryItems) {
                if (k == "u" || k == "url" || k == "relay") {
                    rawUrls.add(decodePercentOnly(v).trim().trimEnd('/'))
                } else if (k == "urls") {
                    for (item in decodePercentOnly(v).split(",")) {
                        val cleaned = item.trim().trimEnd('/')
                        if (cleaned.isNotEmpty()) rawUrls.add(cleaned)
                    }
                }
            }
            val admittedUrls = rawUrls.filter { PmcNativeBridge.admitCandidateUrl(it) }.distinct()
            val primaryUrl = admittedUrls.firstOrNull()
            if (code.isEmpty() || primaryUrl == null) {
                throw IllegalArgumentException("Pairing link is missing a valid host URL or code.")
            }
            val primaryParsed = URI(primaryUrl)
            val authority = formatAuthority(primaryParsed)
            var sanitizedName = sanitizeHostLabel(rawName)
            var confirmationCode = confirm?.takeIf { it.isNotEmpty() }
            var hostPublicKeySpki = uriHostKey?.takeIf { it.isNotEmpty() }
            var candList = admittedUrls.map { CandidateUrlRecord(classifyRouteKind(it), it) }

            // Optional non-consuming metadata probe (`X-Psionic-Redeem: 1`)
            probeRedeemPreview(primaryUrl, code)?.let { probed ->
                probed.optString("hostName", "").takeIf { it.isNotEmpty() }?.let {
                    sanitizedName = sanitizeHostLabel(it)
                }
                probed.optString("confirmationCode", "").takeIf { it.isNotEmpty() }?.let {
                    confirmationCode = it
                }
                probed.optString("hostPublicKeySpki", "").trim().takeIf { it.isNotEmpty() }?.let { probedKey ->
                    if (!uriHostKey.isNullOrEmpty() && uriHostKey != probedKey) {
                        throw IllegalArgumentException("Host identity key mismatch during pairing preview.")
                    }
                    if (hostPublicKeySpki == null && extractEd25519Raw32(probedKey) != null) {
                        hostPublicKeySpki = probedKey
                    }
                }
                parseAdmittedServerCandidates(probed.optJSONArray("candidateUrls")).takeIf { it.isNotEmpty() }?.let {
                    candList = it
                }
            }

            val candJson = JSONArray()
            for (c in candList) {
                candJson.put(JSONObject().put("kind", c.kind).put("url", c.url))
            }
            return@withContext JSONObject()
                .put("rawInput", trimmed)
                .put("authority", authority)
                .put("sanitizedName", sanitizedName)
                .put("code", code)
                .put("redeemUrl", primaryUrl)
                .put("candidateUrls", candJson)
                .apply {
                    if (!confirmationCode.isNullOrEmpty()) {
                        put("confirmationCode", confirmationCode)
                    }
                    if (!hostPublicKeySpki.isNullOrEmpty()) {
                        put("hostPublicKeySpki", hostPublicKeySpki)
                    }
                }
        }

        if (scheme == "http" || scheme == "https") {
            val host = parsed.host
            if (host.isNullOrEmpty()) {
                throw IllegalArgumentException("URL is missing a hostname.")
            }
            val baseOrigin = if (parsed.port > 0) "$scheme://$host:${parsed.port}" else "$scheme://$host"
            if (!PmcNativeBridge.admitCandidateUrl(baseOrigin)) {
                throw IllegalArgumentException("Candidate host URL rejected by security policy.")
            }

            val queryItems = parseQueryItems(parsed.rawQuery)
            val rawPath = parsed.rawPath ?: ""
            val rawFrag = parsed.rawFragment ?: ""
            var code = when {
                rawPath.startsWith("/auth/connect/") -> decodePercentOnly(rawPath.removePrefix("/auth/connect/")).trim()
                rawFrag.startsWith("pair=") -> decodePercentOnly(rawFrag.removePrefix("pair=")).trim()
                else -> firstQueryValue(queryItems, "code", "c")?.let { decodePercentOnly(it).trim() }.orEmpty()
            }
            if (code.isEmpty()) {
                throw IllegalArgumentException("Connect URL does not contain a pairing code.")
            }

            val authority = formatAuthority(parsed)
            var sanitizedName = sanitizeHostLabel(host)
            var candList = listOf(CandidateUrlRecord(classifyRouteKind(baseOrigin), baseOrigin))
            var confirmationCode: String? = null
            var hostPublicKeySpki: String? = null

            probeRedeemPreview(baseOrigin, code)?.let { probed ->
                probed.optString("hostName", "").takeIf { it.isNotEmpty() }?.let {
                    sanitizedName = sanitizeHostLabel(it)
                }
                probed.optString("confirmationCode", "").takeIf { it.isNotEmpty() }?.let {
                    confirmationCode = it
                }
                probed.optString("hostPublicKeySpki", "").trim().takeIf {
                    it.isNotEmpty() && extractEd25519Raw32(it) != null
                }?.let {
                    hostPublicKeySpki = it
                }
                parseAdmittedServerCandidates(probed.optJSONArray("candidateUrls")).takeIf { it.isNotEmpty() }?.let {
                    candList = it
                }
            }

            val candJson = JSONArray()
            for (c in candList) {
                candJson.put(JSONObject().put("kind", c.kind).put("url", c.url))
            }
            return@withContext JSONObject()
                .put("rawInput", trimmed)
                .put("authority", authority)
                .put("sanitizedName", sanitizedName)
                .put("code", code)
                .put("redeemUrl", baseOrigin)
                .put("candidateUrls", candJson)
                .apply {
                    if (!confirmationCode.isNullOrEmpty()) {
                        put("confirmationCode", confirmationCode)
                    }
                    if (!hostPublicKeySpki.isNullOrEmpty()) {
                        put("hostPublicKeySpki", hostPublicKeySpki)
                    }
                }
        }

        throw IllegalArgumentException("Unsupported pairing link scheme '$scheme'.")
    }

    private suspend fun probeRedeemPreview(baseOrigin: String, code: String): JSONObject? {
        val encodedCode = URLEncoder.encode(code, "UTF-8").replace("+", "%20")
        val url = "$baseOrigin/auth/connect/$encodedCode".toHttpUrlOrNull() ?: return null
        val client = httpClient.newBuilder()
            .callTimeout(3_500, TimeUnit.MILLISECONDS)
            .build()
        val req = Request.Builder()
            .url(url)
            .get()
            .header("Accept", "application/json")
            .header("X-Psionic-Redeem", "1")
            .build()
        return try {
            val (status, body) = executeAwait(client, req)
            if (status == 200 && body.isNotEmpty()) JSONObject(body) else null
        } catch (_: Exception) {
            null
        }
    }

    suspend fun redeemPair(rawInput: String, deviceName: String?): JSONObject = withContext(Dispatchers.IO) {
        val preview = previewPairInput(rawInput)
        val code = preview.optString("code", "")
        val candsJson = preview.optJSONArray("candidateUrls") ?: JSONArray()
        if (code.isEmpty() || candsJson.length() == 0) {
            throw IllegalArgumentException("Invalid pairing preview parameters.")
        }

        val effectiveDevice = sanitizeHostLabel(deviceName?.takeIf { it.isNotBlank() } ?: defaultDeviceName)
        var lastErr: Exception? = null
        var redeemedJson: JSONObject? = null
        var winningRedeemBase = candsJson.optJSONObject(0)?.optString("url", "").orEmpty()

        val redeemClient = httpClient.newBuilder()
            .callTimeout(5_000, TimeUnit.MILLISECONDS)
            .build()
        val payloadStr = JSONObject()
            .put("code", code)
            .put("deviceName", effectiveDevice)
            .toString()

        for (i in 0 until candsJson.length()) {
            val base = candsJson.optJSONObject(i)?.optString("url", "").orEmpty()
            val redeemUrl = "$base/api/pair/redeem".toHttpUrlOrNull() ?: continue
            val req = Request.Builder()
                .url(redeemUrl)
                .post(payloadStr.toRequestBody(JSON_MEDIA_TYPE))
                .header("Accept", "application/json")
                .build()
            try {
                val (status, body) = executeAwait(redeemClient, req)
                val parsed = runCatching { JSONObject(body) }.getOrNull()
                if (status == 200 && parsed != null) {
                    redeemedJson = parsed
                    winningRedeemBase = base
                    break
                } else {
                    val msg = parsed?.optString("message", "")?.takeIf { it.isNotEmpty() }
                        ?: "Pairing failed (HTTP $status)"
                    lastErr = IOException(msg)
                    if (status == 409 || status == 410) {
                        break
                    }
                }
            } catch (e: Exception) {
                lastErr = e
            }
        }

        val json = redeemedJson
            ?: throw (lastErr ?: IOException("Could not reach computer to redeem pairing code."))
        val serverId = json.optString("serverId", "").ifEmpty { json.optString("hostId", "") }
        val sessionToken = json.optString("sessionToken", "").ifEmpty { json.optString("token", "") }
        val deviceId = json.optString("deviceId", "")
        if (serverId.isEmpty() || sessionToken.isEmpty() || deviceId.isEmpty()) {
            throw IOException("Incomplete pairing redeem response from host.")
        }

        val hostName = sanitizeHostLabel(json.optString("hostName", "Psionic Host"))
        val platform = json.optString("platform", "darwin")
        val version = json.optString("version", "0.6.0")
        val expiresAt = json.optString("expiresAt", "")

        val savedCands = parseAdmittedServerCandidates(json.optJSONArray("candidateUrls")).toMutableList()
        if (savedCands.none { it.url == winningRedeemBase } && PmcNativeBridge.admitCandidateUrl(winningRedeemBase)) {
            savedCands.add(0, CandidateUrlRecord(classifyRouteKind(winningRedeemBase), winningRedeemBase))
        }

        val uriPinnedKey = preview.optString("hostPublicKeySpki", "").trim().takeIf { it.isNotEmpty() }
        val serverHostKey = json.optString("hostPublicKeySpki", "").trim().takeIf { it.isNotEmpty() }
        if (uriPinnedKey != null && serverHostKey != null && uriPinnedKey != serverHostKey) {
            throw IOException("Host identity key mismatch during pairing.")
        }
        val resolvedPinnedKey = when {
            uriPinnedKey != null -> uriPinnedKey
            serverHostKey != null -> {
                if (extractEd25519Raw32(serverHostKey) == null) {
                    throw IOException("Host returned an invalid identity public key.")
                }
                serverHostKey
            }
            else -> null
        }

        val authority = runCatching { formatAuthority(URI(winningRedeemBase)) }.getOrDefault(winningRedeemBase)
        val record = StoredPairedHost(
            hostId = serverId,
            displayName = hostName,
            authority = authority,
            platform = platform,
            version = version,
            deviceId = deviceId,
            sessionToken = sessionToken,
            expiresAt = expiresAt,
            candidateUrls = savedCands,
            lastSeenAt = Instant.now().toString(),
            pinnedHostKey = resolvedPinnedKey
        )
        vault.upsertHost(record)
        raceSingleHost(record)
        val optInOrigin = vault.getPushOptInRelayOrigin()?.trim().orEmpty()
        val cachedToken = vault.getCachedPushDeviceToken()?.trim().orEmpty()
        if (optInOrigin.isNotEmpty() && cachedToken.isNotEmpty()) {
            runCatching { rotatePushDeviceTokenIfOptedIn(cachedToken) }
        }
        serializeSummary(vault.getHost(serverId) ?: record)
    }

    fun removeHost(hostId: String) {
        vault.removeHost(hostId)
        runtimeStates.remove(hostId)
        val matchingIds = activeStreams.entries.filter { it.value.hostId == hostId }.map { it.key }
        for (sid in matchingIds) {
            closeSseStream(sid)
        }
    }

    suspend fun raceHosts(targetHostId: String?): JSONArray = coroutineScope {
        val all = vault.loadHosts()
        val targets = if (targetHostId != null) all.filter { it.hostId == targetHostId } else all
        targets.map { host ->
            async(Dispatchers.IO) {
                raceSingleHost(host)
            }
        }.awaitAll()
        listHostSummaries()
    }

    private data class ProbeOutcome(
        val url: String,
        val kind: String,
        val authed: Boolean,
        val serverMatches: Boolean,
        val rttMs: Int,
        val statusCode: Int,
        val errorMessage: String?
    )

    suspend fun raceSingleHost(host: StoredPairedHost): RuntimeHostState = coroutineScope {
        val probeClient = httpClient.newBuilder()
            .callTimeout(3_500, TimeUnit.MILLISECONDS)
            .connectTimeout(3_500, TimeUnit.MILLISECONDS)
            .readTimeout(3_500, TimeUnit.MILLISECONDS)
            .build()

        suspend fun probeCandidate(cand: CandidateUrlRecord): ProbeOutcome {
            val healthUrl = "${cand.url}/api/health".toHttpUrlOrNull()
                ?: return ProbeOutcome(
                    url = cand.url,
                    kind = cand.kind,
                    authed = false,
                    serverMatches = false,
                    rttMs = 9999,
                    statusCode = 0,
                    errorMessage = "Malformed URL"
                )
            val routeIsRemote = (cand.kind == "blind_tunnel" || cand.kind == "custom")
            val hasPinnedKey = !host.pinnedHostKey?.trim().isNullOrEmpty()
            if (routeIsRemote && !hasPinnedKey) {
                return ProbeOutcome(
                    url = cand.url,
                    kind = cand.kind,
                    authed = false,
                    serverMatches = false,
                    rttMs = 0,
                    statusCode = 0,
                    errorMessage = "Missing pinned host key for remote route"
                )
            }
            val t0 = System.nanoTime()
            if (routeIsRemote || hasPinnedKey) {
                // Zero-bearer cryptographic preflight: verify Ed25519 X-Psionic-Host-Proof BEFORE
                // ever transmitting `Authorization: Bearer pss1.*` over the wire.
                val preChallenge = mintChallengeNonce()
                val preReq = Request.Builder()
                    .url(healthUrl)
                    .get()
                    .header("Accept", "application/json")
                    .header("X-Psionic-Challenge", preChallenge)
                    .build()
                try {
                    val (preStatus, preBody, preHeaders) = executeAwaitWithHeaders(probeClient, preReq)
                    val preRtt = max(0, ((System.nanoTime() - t0) / 1_000_000L).toInt())
                    val headerSid = preHeaders["X-Psionic-Server-Id"]?.trim().orEmpty()
                    val bodySid = if (preStatus == 200) {
                        runCatching { JSONObject(preBody).optString("id", "") }.getOrDefault("")
                    } else {
                        ""
                    }
                    val actualSid = headerSid.ifEmpty { bodySid }
                    val preOk = verifyHostProofHeader(
                        routeKind = cand.kind,
                        pinnedHostKey = host.pinnedHostKey,
                        expectedServerId = host.hostId,
                        actualServerId = actualSid,
                        expectedChallenge = preChallenge,
                        hostProofHeader = preHeaders["X-Psionic-Host-Proof"]
                    )
                    if (!preOk) {
                        return ProbeOutcome(
                            url = cand.url,
                            kind = cand.kind,
                            authed = false,
                            serverMatches = false,
                            rttMs = preRtt,
                            statusCode = 0,
                            errorMessage = "Host identity proof failed"
                        )
                    }
                } catch (e: Exception) {
                    val preRtt = max(0, ((System.nanoTime() - t0) / 1_000_000L).toInt())
                    return ProbeOutcome(
                        url = cand.url,
                        kind = cand.kind,
                        authed = false,
                        serverMatches = false,
                        rttMs = preRtt,
                        statusCode = 0,
                        errorMessage = e.message ?: "Unreachable"
                    )
                }
            }
            val challenge = mintChallengeNonce()
            val req = Request.Builder()
                .url(healthUrl)
                .get()
                .header("Authorization", "Bearer ${host.sessionToken}")
                .header("Accept", "application/json")
                .header("X-Psionic-Challenge", challenge)
                .build()
            return try {
                val (status, body, headers) = executeAwaitWithHeaders(probeClient, req)
                val rtt = max(0, ((System.nanoTime() - t0) / 1_000_000L).toInt())
                if (status == 200) {
                    val remoteId = runCatching { JSONObject(body).optString("id", "") }.getOrDefault("")
                    val proofOk = verifyHostProofHeader(
                        routeKind = cand.kind,
                        pinnedHostKey = host.pinnedHostKey,
                        expectedServerId = host.hostId,
                        actualServerId = remoteId,
                        expectedChallenge = challenge,
                        hostProofHeader = headers["X-Psionic-Host-Proof"]
                    )
                    ProbeOutcome(
                        url = cand.url,
                        kind = cand.kind,
                        authed = remoteId.isNotEmpty() && proofOk,
                        serverMatches = remoteId == host.hostId,
                        rttMs = rtt,
                        statusCode = 200,
                        errorMessage = if (proofOk) null else "Host identity proof failed"
                    )
                } else {
                    ProbeOutcome(
                        url = cand.url,
                        kind = cand.kind,
                        authed = false,
                        serverMatches = false,
                        rttMs = rtt,
                        statusCode = status,
                        errorMessage = "HTTP $status"
                    )
                }
            } catch (e: Exception) {
                val rtt = max(0, ((System.nanoTime() - t0) / 1_000_000L).toInt())
                ProbeOutcome(
                    url = cand.url,
                    kind = cand.kind,
                    authed = false,
                    serverMatches = false,
                    rttMs = rtt,
                    statusCode = 0,
                    errorMessage = e.message ?: "Unreachable"
                )
            }
        }

        val probes = host.candidateUrls.map { cand ->
            async(Dispatchers.IO) { probeCandidate(cand) }
        }.awaitAll().toMutableList()

        var winner: ProbeOutcome? = null
        for (p in probes) {
            val shouldReplace = PmcNativeBridge.shouldReplaceWinner(
                hasCurrent = winner != null,
                curRttMs = (winner?.rttMs ?: 0).toLong(),
                candAuthed = p.authed,
                candServerMatch = p.serverMatches,
                candRttMs = p.rttMs.toLong()
            )
            if (shouldReplace) {
                winner = p
            }
        }

        var recoveredMdnsUrl: String? = null
        val initialAuthExpired = probes.any { it.statusCode == 401 || it.statusCode == 403 }
        if (winner == null && !initialAuthExpired) {
            // DHCP IP/port-change recovery (#15048): query `_psionic._tcp` for TXT `sid == host.hostId`,
            // admit via `PmcNativeBridge.admitCandidateUrl`, and arbitrate strictly through
            // `PmcNativeBridge.shouldReplaceWinner` (`candAuthed && candServerMatch`).
            val discovered = runCatching { discoverLanHosts(timeoutMs = 900) }.getOrDefault(emptyList())
            val matching = discovered.filter { item ->
                item.serverId == host.hostId &&
                    PmcNativeBridge.admitCandidateUrl(item.url) &&
                    host.candidateUrls.none { it.url == item.url }
            }
            for (item in matching) {
                val mdnsProbe = probeCandidate(CandidateUrlRecord(kind = "lan", url = item.url))
                probes.add(mdnsProbe)
                val shouldReplace = PmcNativeBridge.shouldReplaceWinner(
                    hasCurrent = winner != null,
                    curRttMs = (winner?.rttMs ?: 0).toLong(),
                    candAuthed = mdnsProbe.authed,
                    candServerMatch = mdnsProbe.serverMatches,
                    candRttMs = mdnsProbe.rttMs.toLong()
                )
                if (shouldReplace) {
                    winner = mdnsProbe
                    recoveredMdnsUrl = item.url
                }
            }
        }

        val finalWinner = winner
        if (finalWinner != null) {
            val nextCandidates = if (recoveredMdnsUrl != null) {
                val list = ArrayList<CandidateUrlRecord>()
                list.add(CandidateUrlRecord(kind = "lan", url = recoveredMdnsUrl))
                for (existing in host.candidateUrls) {
                    if (existing.url != recoveredMdnsUrl && list.size < 8) {
                        list.add(existing)
                    }
                }
                list
            } else {
                host.candidateUrls
            }
            val nextAuthority = if (recoveredMdnsUrl != null) {
                runCatching {
                    val u = URI(recoveredMdnsUrl)
                    if (u.port > 0) "${u.host}:${u.port}" else (u.host ?: host.authority)
                }.getOrDefault(host.authority)
            } else {
                host.authority
            }
            val updated = host.copy(
                authority = nextAuthority,
                candidateUrls = nextCandidates,
                lastSeenAt = Instant.now().toString()
            )
            vault.upsertHost(updated)
            val state = RuntimeHostState(
                activeUrl = finalWinner.url,
                activeRouteKind = finalWinner.kind,
                rttMs = finalWinner.rttMs,
                reachability = "connected",
                lastError = null
            )
            runtimeStates[host.hostId] = state
            return@coroutineScope state
        }

        val state = RuntimeHostState(
            activeUrl = null,
            activeRouteKind = null,
            rttMs = null,
            reachability = if (initialAuthExpired) "auth_expired" else "offline",
            lastError = probes.firstOrNull()?.errorMessage
        )
        runtimeStates[host.hostId] = state
        state
    }

    suspend fun resolvePreviewTicketUrl(
        hostId: String,
        rawTicketUrl: String
    ): String = withContext(Dispatchers.IO) {
        val trimmed = rawTicketUrl.trim()
        require(trimmed.isNotEmpty()) { "Preview ticket URL is empty." }
        if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
            require(PmcNativeBridge.admitCandidateUrl(trimmed)) { "Invalid preview URL." }
            return@withContext trimmed
        }
        require(trimmed.startsWith("/") && !trimmed.startsWith("//")) {
            "Preview ticket path must start with '/'."
        }
        val host = vault.getHost(hostId)
            ?: throw IOException("Unknown paired computer '$hostId'.")
        var baseUrl = runtimeStates[hostId]?.activeUrl
        if (baseUrl == null) {
            baseUrl = raceSingleHost(host).activeUrl
        }
        val resolvedBase = baseUrl?.trimEnd('/')
            ?: throw IOException("${host.displayName} is offline.")
        "$resolvedBase$trimmed"
    }

    suspend fun performAuthenticatedRequest(
        hostId: String,
        method: String,
        path: String,
        query: Map<String, String>?,
        body: String?,
        timeoutMs: Int?
    ): Pair<Int, String> = withContext(Dispatchers.IO) {
        if (hostId == "__cloud__") {
            val normalizedPath = if (path.startsWith("/")) path else "/$path"
            require(normalizedPath.startsWith("/api/")) {
                "Cloud transport only permits /api/* paths."
            }
            val cloudObj = vault.loadCloudVaultJson()?.let {
                runCatching { JSONObject(it) }.getOrNull()
            }
            val rawOrigin = cloudObj?.optString("origin", "")?.trim().orEmpty()
            val baseOrigin = (if (rawOrigin.isEmpty()) "https://openagents.com" else rawOrigin).trimEnd('/')
            val urlBuilder = "$baseOrigin$normalizedPath".toHttpUrlOrNull()?.newBuilder()
                ?: throw IllegalArgumentException("Invalid Cloud request URL.")
            var bearerOverride: String? = null
            query?.forEach { (k, v) ->
                if (k == "__bearerOverride") {
                    bearerOverride = v
                } else {
                    urlBuilder.addQueryParameter(k, v)
                }
            }
            val timeout = max(2_000L, (timeoutMs ?: 30_000).toLong())
            val callClient = httpClient.newBuilder()
                .callTimeout(timeout, TimeUnit.MILLISECONDS)
                .readTimeout(timeout, TimeUnit.MILLISECONDS)
                .build()
            val upperMethod = method.uppercase()
            val reqBody = when {
                body != null -> body.toRequestBody(JSON_MEDIA_TYPE)
                upperMethod == "POST" -> "".toRequestBody(JSON_MEDIA_TYPE)
                else -> null
            }
            val effectiveToken = (bearerOverride ?: cloudObj?.optString("accessToken", "")).orEmpty().trim()
            val reqBuilder = Request.Builder()
                .url(urlBuilder.build())
                .method(upperMethod, reqBody)
                .header("Accept", "application/json")
            if (effectiveToken.isNotEmpty()) {
                reqBuilder.header("Authorization", "Bearer $effectiveToken")
            }
            return@withContext executeAwait(callClient, reqBuilder.build())
        }

        val host = vault.getHost(hostId)
            ?: throw IOException("Unknown paired computer '$hostId'.")

        var baseUrl = runtimeStates[hostId]?.activeUrl
        if (baseUrl == null) {
            baseUrl = raceSingleHost(host).activeUrl
        }
        val resolvedBase = baseUrl
            ?: throw IOException("${host.displayName} is offline.")

        val timeout = max(2_000L, (timeoutMs ?: 15_000).toLong())
        val callClient = httpClient.newBuilder()
            .callTimeout(timeout, TimeUnit.MILLISECONDS)
            .readTimeout(timeout, TimeUnit.MILLISECONDS)
            .build()

        suspend fun executeOnce(base: String): Pair<Int, String> {
            val normalizedPath = if (path.startsWith("/")) path else "/$path"
            val urlBuilder = "${base.trimEnd('/')}$normalizedPath".toHttpUrlOrNull()?.newBuilder()
                ?: throw IllegalArgumentException("Invalid request URL.")
            query?.forEach { (k, v) -> urlBuilder.addQueryParameter(k, v) }
            val upperMethod = method.uppercase()
            val reqBody = when {
                body != null -> body.toRequestBody(JSON_MEDIA_TYPE)
                upperMethod == "POST" -> "".toRequestBody(JSON_MEDIA_TYPE)
                else -> null
            }
            val req = Request.Builder()
                .url(urlBuilder.build())
                .method(upperMethod, reqBody)
                .header("Authorization", "Bearer ${host.sessionToken}")
                .header("Accept", "application/json")
                .build()
            return executeAwait(callClient, req)
        }

        try {
            executeOnce(resolvedBase)
        } catch (err: Exception) {
            val reraced = raceSingleHost(host)
            val newBase = reraced.activeUrl
            if (method.equals("GET", ignoreCase = true) && newBase != null && newBase != resolvedBase) {
                executeOnce(newBase)
            } else {
                throw err
            }
        }
    }

    suspend fun openSseStream(
        streamId: String,
        hostId: String,
        path: String,
        query: Map<String, String>?
    ) = withContext(Dispatchers.IO) {
        closeSseStream(streamId)
        val host = vault.getHost(hostId)
            ?: throw IOException("Unknown paired computer '$hostId'.")
        var baseUrl = runtimeStates[hostId]?.activeUrl
        if (baseUrl == null) {
            baseUrl = raceSingleHost(host).activeUrl
        }
        val resolvedBase = baseUrl
            ?: throw IOException("${host.displayName} is offline.")

        val normalizedPath = if (path.startsWith("/")) path else "/$path"
        val urlBuilder = "${resolvedBase.trimEnd('/')}$normalizedPath".toHttpUrlOrNull()?.newBuilder()
            ?: throw IllegalArgumentException("Invalid SSE URL.")
        query?.forEach { (k, v) -> urlBuilder.addQueryParameter(k, v) }

        val req = Request.Builder()
            .url(urlBuilder.build())
            .get()
            .header("Authorization", "Bearer ${host.sessionToken}")
            .header("Accept", "text/event-stream")
            .header("Cache-Control", "no-cache")
            .build()

        val call = sseHttpClient.newCall(req)
        val closedExplicitly = AtomicBoolean(false)
        val deadlineEpochMs = AtomicLong(System.currentTimeMillis() + sseInitialWatchdogMs)

        val watchdogJob = scope.launch {
            while (isActive && !closedExplicitly.get()) {
                val remaining = deadlineEpochMs.get() - System.currentTimeMillis()
                if (remaining <= 0L) {
                    if (closedExplicitly.compareAndSet(false, true)) {
                        activeStreams.remove(streamId)
                        call.cancel()
                        onSseFrame?.invoke(
                            JSONObject()
                                .put("streamId", streamId)
                                .put("hostId", hostId)
                                .put("kind", "error")
                                .put("error", "SSE stream watchdog timeout")
                        )
                    }
                    break
                }
                delay(minOf(remaining, 500L))
            }
        }

        val readerJob = scope.launch {
            var opened = false
            try {
                call.execute().use { resp ->
                    if (!resp.isSuccessful || resp.body == null) {
                        if (closedExplicitly.compareAndSet(false, true)) {
                            watchdogJob.cancel()
                            activeStreams.remove(streamId)
                            onSseFrame?.invoke(
                                JSONObject()
                                    .put("streamId", streamId)
                                    .put("hostId", hostId)
                                    .put("kind", "error")
                                    .put("error", "SSE HTTP ${resp.code}")
                            )
                        }
                        return@use
                    }

                    opened = true
                    deadlineEpochMs.set(System.currentTimeMillis() + sseReadWatchdogMs)
                    onSseFrame?.invoke(
                        JSONObject()
                            .put("streamId", streamId)
                            .put("hostId", hostId)
                            .put("kind", "open")
                    )

                    val reader = InputStreamReader(resp.body!!.byteStream(), Charsets.UTF_8).buffered()
                    var currentEvent = "message"
                    var currentId = ""
                    val currentDataLines = ArrayList<String>()

                    while (isActive && !closedExplicitly.get()) {
                        val rawLine = reader.readLine() ?: break
                        deadlineEpochMs.set(System.currentTimeMillis() + sseReadWatchdogMs)
                        if (rawLine.isEmpty()) {
                            if (currentDataLines.isNotEmpty()) {
                                val frame = JSONObject()
                                    .put("streamId", streamId)
                                    .put("hostId", hostId)
                                    .put("kind", "event")
                                    .put("eventType", currentEvent)
                                    .put("data", currentDataLines.joinToString("\n"))
                                if (currentId.isNotEmpty()) {
                                    frame.put("lastEventId", currentId)
                                }
                                onSseFrame?.invoke(frame)
                            }
                            currentEvent = "message"
                            currentDataLines.clear()
                        } else if (rawLine.startsWith(":")) {
                            // Heartbeat comment; watchdog refreshed above.
                        } else if (rawLine.startsWith("event:")) {
                            currentEvent = rawLine.substring(6).trim()
                        } else if (rawLine.startsWith("id:")) {
                            currentId = rawLine.substring(3).trim()
                        } else if (rawLine.startsWith("data:")) {
                            val rawVal = rawLine.substring(5)
                            currentDataLines.add(if (rawVal.startsWith(" ")) rawVal.substring(1) else rawVal)
                        }
                    }

                    if (closedExplicitly.compareAndSet(false, true)) {
                        watchdogJob.cancel()
                        activeStreams.remove(streamId)
                        onSseFrame?.invoke(
                            JSONObject()
                                .put("streamId", streamId)
                                .put("hostId", hostId)
                                .put("kind", "closed")
                        )
                    }
                }
            } catch (e: Exception) {
                if (closedExplicitly.compareAndSet(false, true)) {
                    watchdogJob.cancel()
                    activeStreams.remove(streamId)
                    val msg = if (opened && e is IOException && call.isCanceled()) {
                        "Stream closed"
                    } else {
                        e.message ?: "SSE error"
                    }
                    onSseFrame?.invoke(
                        JSONObject()
                            .put("streamId", streamId)
                            .put("hostId", hostId)
                            .put("kind", "error")
                            .put("error", msg)
                    )
                }
            }
        }

        activeStreams[streamId] = ActiveSseStream(
            streamId = streamId,
            hostId = hostId,
            call = call,
            readerJob = readerJob,
            watchdogJob = watchdogJob,
            closedExplicitly = closedExplicitly
        )
    }

    fun closeSseStream(streamId: String) {
        activeStreams.remove(streamId)?.cancel()
    }

    /**
     * Settles a background notification approval (`ALLOW_ONCE`, `DENY`, or `INLINE_REPLY`),
     * treating `409 ApprovalAlreadySettledError` as an idempotent success (`#15036`).
     */
    suspend fun settlePushApproval(
        hostId: String,
        sessionId: String,
        approvalId: String,
        decision: String,
        inlineReplyText: String? = null
    ): PushApprovalSettlement = withContext(Dispatchers.IO) {
        val safeSession = URLEncoder.encode(sessionId, "UTF-8").replace("+", "%20")
        val safeApproval = URLEncoder.encode(approvalId, "UTF-8").replace("+", "%20")
        val payload = JSONObject()
            .put("decision", decision)
            .put("source", "mobile-push")
        val cleanReply = inlineReplyText?.trim().orEmpty()
        if (cleanReply.isNotEmpty()) {
            payload.put("feedback", cleanReply)
            payload.put("answers", JSONObject().put("reply", cleanReply))
        }
        val (status, _) = performAuthenticatedRequest(
            hostId = hostId,
            method = "POST",
            path = "/api/session/$safeSession/approval/$safeApproval",
            query = null,
            body = payload.toString(),
            timeoutMs = 10_000
        )
        if (status in 200..299) {
            return@withContext PushApprovalSettlement(settled = true, alreadySettled = false, status = status)
        }
        if (status == 409) {
            return@withContext PushApprovalSettlement(settled = true, alreadySettled = true, status = 409)
        }
        throw IOException("Approval settlement failed (HTTP $status).")
    }

    /**
     * Mode-1 Zero-Cloud Guard (`#15036` / `#15046`): ONLY contacts `notifyOrigin/v2/seal` and
     * rotates `POST /api/pair/push` when the user has explicitly opted into push notifications.
     */
    suspend fun rotatePushDeviceTokenIfOptedIn(fcmToken: String): Boolean = withContext(Dispatchers.IO) {
        val trimmedToken = fcmToken.trim()
        if (trimmedToken.isEmpty()) {
            return@withContext false
        }
        vault.setCachedPushDeviceToken(trimmedToken)
        val rawOrigin = vault.getPushOptInRelayOrigin()?.trim().orEmpty()
        if (rawOrigin.isEmpty()) {
            return@withContext false
        }
        val relayOrigin = rawOrigin.trimEnd('/')
        val sealUrl = "$relayOrigin/v2/seal".toHttpUrlOrNull() ?: return@withContext false
        val sealBody = JSONObject()
            .put("platform", "fcm")
            .put("deviceToken", trimmedToken)
            .toString()
            .toRequestBody(JSON_MEDIA_TYPE)
        val sealReq = Request.Builder()
            .url(sealUrl)
            .post(sealBody)
            .header("Accept", "application/json")
            .build()

        val (sealStatus, sealText) = runCatching { executeAwait(httpClient, sealReq) }
            .getOrElse { return@withContext false }
        if (sealStatus != 200) return@withContext false
        val notifyPath = runCatching { JSONObject(sealText).optString("notifyPath", "") }
            .getOrDefault("")
        if (!notifyPath.startsWith("/v2/notify/")) return@withContext false

        val fullNotifyUrl = "$relayOrigin$notifyPath"
        vault.setSealedPushNotifyUrl(fullNotifyUrl)
        val keyPair = vault.getOrCreatePushKeyPair()
        val regBody = JSONObject()
            .put("pushNotifyUrl", fullNotifyUrl)
            .put("pushPublicKey", keyPair.publicKeySpkiBase64Url)
            .toString()

        var anySucceeded = false
        for (host in vault.loadHosts()) {
            val ok = runCatching {
                val (st, _) = performAuthenticatedRequest(
                    hostId = host.hostId,
                    method = "POST",
                    path = "/api/pair/push",
                    query = null,
                    body = regBody,
                    timeoutMs = 6_000
                )
                st in 200..299
            }.getOrDefault(false)
            if (ok) anySucceeded = true
        }
        anySucceeded
    }

    suspend fun diagnoseHost(hostId: String): JSONObject = withContext(Dispatchers.IO) {
        val host = vault.getHost(hostId)
            ?: throw IOException("Unknown paired computer.")

        val stage1 = JSONArray()
        if (networkType == "offline") {
            stage1.put("Phone has no active network connection.")
        }
        if (isPhysicalDevice && host.candidateUrls.all {
                it.url.contains("127.0.0.1") || it.url.contains("localhost")
            }
        ) {
            stage1.put("Only loopback (127.0.0.1) URL saved; run 'psi pair' on your computer for LAN or tunnel routes.")
        }
        if (host.candidateUrls.any { it.kind == "tailscale" } && !vpnActive) {
            stage1.put("Tailscale route configured, but VPN tunnel is currently inactive on this phone.")
        }

        val probeClient = httpClient.newBuilder()
            .callTimeout(3_500, TimeUnit.MILLISECONDS)
            .connectTimeout(3_500, TimeUnit.MILLISECONDS)
            .readTimeout(3_500, TimeUnit.MILLISECONDS)
            .build()

        val hasPinnedKey = !host.pinnedHostKey?.trim().isNullOrEmpty()
        val probeRows = JSONArray()
        for (cand in host.candidateUrls) {
            val healthUrl = "${cand.url}/api/health".toHttpUrlOrNull() ?: continue
            val routeIsRemote = (cand.kind == "blind_tunnel" || cand.kind == "custom")
            if (routeIsRemote && !hasPinnedKey) {
                probeRows.put(
                    JSONObject()
                        .put("url", cand.url)
                        .put("kind", cand.kind)
                        .put("status", "auth_failed")
                        .put("detail", "Host identity proof rejected")
                )
                continue
            }
            val t0 = System.nanoTime()
            if (routeIsRemote || hasPinnedKey) {
                val preChallenge = mintChallengeNonce()
                val preReq = Request.Builder()
                    .url(healthUrl)
                    .get()
                    .header("Accept", "application/json")
                    .header("X-Psionic-Challenge", preChallenge)
                    .build()
                try {
                    val (preCode, preBody, preHeaders) = executeAwaitWithHeaders(probeClient, preReq)
                    val preRtt = max(0, ((System.nanoTime() - t0) / 1_000_000L).toInt())
                    val headerSid = preHeaders["X-Psionic-Server-Id"]?.trim().orEmpty()
                    val bodySid = if (preCode == 200) {
                        runCatching { JSONObject(preBody).optString("id", "") }.getOrDefault("")
                    } else {
                        ""
                    }
                    val preOk = verifyHostProofHeader(
                        routeKind = cand.kind,
                        pinnedHostKey = host.pinnedHostKey,
                        expectedServerId = host.hostId,
                        actualServerId = headerSid.ifEmpty { bodySid },
                        expectedChallenge = preChallenge,
                        hostProofHeader = preHeaders["X-Psionic-Host-Proof"]
                    )
                    if (!preOk) {
                        probeRows.put(
                            JSONObject()
                                .put("url", cand.url)
                                .put("kind", cand.kind)
                                .put("status", "auth_failed")
                                .put("rttMs", preRtt)
                                .put("detail", "Host identity proof rejected")
                        )
                        continue
                    }
                } catch (e: SocketTimeoutException) {
                    probeRows.put(
                        JSONObject()
                            .put("url", cand.url)
                            .put("kind", cand.kind)
                            .put("status", "timeout")
                            .put("detail", "Timed out after 3.5 s")
                    )
                    continue
                } catch (e: Exception) {
                    probeRows.put(
                        JSONObject()
                            .put("url", cand.url)
                            .put("kind", cand.kind)
                            .put("status", "unreachable")
                            .put("detail", e.message ?: "Unreachable")
                    )
                    continue
                }
            }
            val challenge = mintChallengeNonce()
            val req = Request.Builder()
                .url(healthUrl)
                .get()
                .header("Authorization", "Bearer ${host.sessionToken}")
                .header("Accept", "application/json")
                .header("X-Psionic-Challenge", challenge)
                .build()
            try {
                val (code, body, headers) = executeAwaitWithHeaders(probeClient, req)
                val rtt = max(0, ((System.nanoTime() - t0) / 1_000_000L).toInt())
                when {
                    code == 200 -> {
                        val remoteId = runCatching { JSONObject(body).optString("id", "") }.getOrDefault("")
                        val proofOk = verifyHostProofHeader(
                            routeKind = cand.kind,
                            pinnedHostKey = host.pinnedHostKey,
                            expectedServerId = host.hostId,
                            actualServerId = remoteId,
                            expectedChallenge = challenge,
                            hostProofHeader = headers["X-Psionic-Host-Proof"]
                        )
                        if (proofOk) {
                            probeRows.put(
                                JSONObject()
                                    .put("url", cand.url)
                                    .put("kind", cand.kind)
                                    .put("status", "ok")
                                    .put("rttMs", rtt)
                                    .put("detail", "Healthy ($rtt ms)")
                            )
                        } else {
                            probeRows.put(
                                JSONObject()
                                    .put("url", cand.url)
                                    .put("kind", cand.kind)
                                    .put("status", "auth_failed")
                                    .put("rttMs", rtt)
                                    .put("detail", "Host identity proof rejected")
                            )
                        }
                    }
                    code == 401 || code == 403 -> probeRows.put(
                        JSONObject()
                            .put("url", cand.url)
                            .put("kind", cand.kind)
                            .put("status", "auth_failed")
                            .put("rttMs", rtt)
                            .put("detail", "Token rejected or revoked (HTTP $code)")
                    )
                    else -> probeRows.put(
                        JSONObject()
                            .put("url", cand.url)
                            .put("kind", cand.kind)
                            .put("status", "unreachable")
                            .put("rttMs", rtt)
                            .put("detail", "Unexpected HTTP $code")
                    )
                }
            } catch (e: SocketTimeoutException) {
                probeRows.put(
                    JSONObject()
                        .put("url", cand.url)
                        .put("kind", cand.kind)
                        .put("status", "timeout")
                        .put("detail", "Timed out after 3.5 s")
                )
            } catch (e: Exception) {
                val isTimedOut = e.message?.lowercase()?.contains("timeout") == true ||
                    e.message?.lowercase()?.contains("canceled") == true
                probeRows.put(
                    JSONObject()
                        .put("url", cand.url)
                        .put("kind", cand.kind)
                        .put("status", if (isTimedOut) "timeout" else "unreachable")
                        .put("detail", if (isTimedOut) "Timed out after 3.5 s" else (e.message ?: "Unreachable"))
                )
            }
        }

        JSONObject()
            .put("hostId", hostId)
            .put("stage1Issues", stage1)
            .put("vpnActive", vpnActive)
            .put("networkType", networkType)
            .put("probes", probeRows)
    }

    private suspend fun executeAwait(client: OkHttpClient, request: Request): Pair<Int, String> {
        val (code, text, _) = executeAwaitWithHeaders(client, request)
        return code to text
    }

    private suspend fun executeAwaitWithHeaders(
        client: OkHttpClient,
        request: Request
    ): Triple<Int, String, Headers> =
        suspendCancellableCoroutine { cont ->
            val call = client.newCall(request)
            cont.invokeOnCancellation { call.cancel() }
            call.enqueue(object : Callback {
                override fun onFailure(call: Call, e: IOException) {
                    if (cont.isActive) cont.resumeWithException(e)
                }

                override fun onResponse(call: Call, response: Response) {
                    response.use { resp ->
                        val text = runCatching { resp.body?.string().orEmpty() }.getOrDefault("")
                        if (cont.isActive) cont.resume(Triple(resp.code, text, resp.headers))
                    }
                }
            })
        }

    suspend fun discoverLanHosts(timeoutMs: Int = 1_500): List<DiscoveredLanHostRecord> =
        coroutineScope {
            val clampedMs = timeoutMs.coerceIn(120, 8_000)
            val overrideFn = lanDiscoveryOverride
            if (overrideFn != null) {
                return@coroutineScope normalizeDiscoveredLanHosts(overrideFn(clampedMs))
            }
            val loopbackPorts = debugLoopbackMdnsPorts
            if (BuildConfig.DEBUG && !loopbackPorts.isNullOrEmpty()) {
                val merged = ArrayList<DiscoveredLanHostRecord>()
                for (p in loopbackPorts) {
                    if (p in 1..65535) {
                        merged.addAll(
                            withContext(Dispatchers.IO) {
                                queryMdnsUdpServices(
                                    timeoutMs = (clampedMs / loopbackPorts.size).coerceAtLeast(150),
                                    targetPort = p,
                                    explicitTargetHosts = listOf("127.0.0.1")
                                )
                            }
                        )
                    }
                }
                return@coroutineScope normalizeDiscoveredLanHosts(merged)
            }

            val nsdJob = async(Dispatchers.IO) {
                browseNsdServices(clampedMs)
            }
            val udpJob = async(Dispatchers.IO) {
                queryMdnsUdpServices(
                    timeoutMs = clampedMs,
                    includeEmulatorSlirpBridge = !isPhysicalDevice
                )
            }
            normalizeDiscoveredLanHosts(nsdJob.await() + udpJob.await())
        }

    @Suppress("DEPRECATION")
    private suspend fun browseNsdServices(timeoutMs: Int): List<DiscoveredLanHostRecord> {
        val ctx = appContext ?: return emptyList()
        val nsd = runCatching {
            ctx.getSystemService(Context.NSD_SERVICE) as? NsdManager
        }.getOrNull() ?: return emptyList()

        val foundInfos = Collections.synchronizedList(ArrayList<NsdServiceInfo>())
        val listener = object : NsdManager.DiscoveryListener {
            override fun onDiscoveryStarted(regType: String) {}
            override fun onServiceFound(service: NsdServiceInfo) {
                foundInfos.add(service)
            }
            override fun onServiceLost(service: NsdServiceInfo) {}
            override fun onDiscoveryStopped(serviceType: String) {}
            override fun onStartDiscoveryFailed(serviceType: String, errorCode: Int) {
                runCatching { nsd.stopServiceDiscovery(this) }
            }
            override fun onStopDiscoveryFailed(serviceType: String, errorCode: Int) {}
        }

        val started = runCatching {
            nsd.discoverServices("_psionic._tcp.", NsdManager.PROTOCOL_DNS_SD, listener)
            true
        }.getOrDefault(false)
        if (!started) return emptyList()

        try {
            delay(max(100L, (timeoutMs - 300).toLong()))
        } finally {
            runCatching { nsd.stopServiceDiscovery(listener) }
        }

        val snapshot = synchronized(foundInfos) { ArrayList(foundInfos) }
        val resolved = ArrayList<DiscoveredLanHostRecord>()
        for (info in snapshot) {
            val resolvedInfo = resolveSingleNsdService(nsd, info) ?: continue
            val attrs = runCatching { resolvedInfo.attributes }.getOrNull() ?: emptyMap()
            val sidBytes = attrs["sid"]
            val sid = if (sidBytes != null) String(sidBytes, Charsets.UTF_8).trim() else ""
            if (sid.isEmpty()) continue
            val rawName = attrs["name"]?.let { String(it, Charsets.UTF_8) } ?: resolvedInfo.serviceName
            val rawVer = attrs["v"]?.let { String(it, Charsets.UTF_8) } ?: "0.6.0"
            val hostAddr = resolvedInfo.host?.hostAddress?.substringBefore('%').orEmpty()
            val port = resolvedInfo.port
            if (hostAddr.isNotEmpty() && port in 1..65535) {
                val urlHost = if (hostAddr.contains(":") && !hostAddr.startsWith("[")) {
                    "[$hostAddr]"
                } else {
                    hostAddr
                }
                resolved.add(
                    DiscoveredLanHostRecord(
                        serverId = sid,
                        hostName = sanitizeHostLabel(rawName),
                        version = rawVer,
                        host = hostAddr,
                        port = port,
                        url = "http://$urlHost:$port"
                    )
                )
            }
        }
        return resolved
    }

    @Suppress("DEPRECATION")
    private suspend fun resolveSingleNsdService(
        nsd: NsdManager,
        info: NsdServiceInfo
    ): NsdServiceInfo? = withContext(Dispatchers.IO) {
        kotlinx.coroutines.withTimeoutOrNull(350L) {
            suspendCancellableCoroutine { cont ->
                val done = AtomicBoolean(false)
                nsd.resolveService(
                    info,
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
                    }
                )
            }
        }
    }

    companion object {
        private val JSON_MEDIA_TYPE = "application/json; charset=utf-8".toMediaType()
        private val SECURE_RANDOM = SecureRandom()
        private val ED25519_SPKI_PREFIX = byteArrayOf(
            0x30, 0x2A, 0x30, 0x05, 0x06, 0x03, 0x2B, 0x65, 0x70, 0x03, 0x21, 0x00
        )

        fun mintChallengeNonce(): String {
            val buf = ByteArray(18)
            SECURE_RANDOM.nextBytes(buf)
            return Base64.getUrlEncoder().withoutPadding().encodeToString(buf)
        }

        fun decodeBase64Url(raw: String): ByteArray? {
            val trimmed = raw.trim().trimEnd('=')
            if (trimmed.isEmpty() || trimmed.length % 4 == 1) return null
            for (ch in trimmed) {
                val ok = (ch in '0'..'9') || (ch in 'A'..'Z') || (ch in 'a'..'z') || ch == '-' || ch == '_'
                if (!ok) return null
            }
            return try {
                Base64.getUrlDecoder().decode(trimmed)
            } catch (_: Exception) {
                null
            }
        }

        fun extractEd25519Raw32(spkiOrRawB64Url: String): ByteArray? {
            val bytes = decodeBase64Url(spkiOrRawB64Url) ?: return null
            if (bytes.size == 44) {
                for (i in ED25519_SPKI_PREFIX.indices) {
                    if (bytes[i] != ED25519_SPKI_PREFIX[i]) return null
                }
                return bytes.copyOfRange(12, 44)
            }
            if (bytes.size == 32) {
                return bytes
            }
            return null
        }

        fun verifyHostProofHeader(
            routeKind: String,
            pinnedHostKey: String?,
            expectedServerId: String,
            actualServerId: String,
            expectedChallenge: String,
            hostProofHeader: String?,
            nowUnixSec: Long = System.currentTimeMillis() / 1_000L
        ): Boolean {
            val routeIsRemote = (routeKind == "blind_tunnel" || routeKind == "custom")
            val serverMatches = expectedServerId.isNotEmpty() && actualServerId == expectedServerId
            val trimmedPinned = pinnedHostKey?.trim().orEmpty()
            val hasPinnedKey = trimmedPinned.isNotEmpty()
            if (!routeIsRemote && !hasPinnedKey) {
                return PmcNativeBridge.verifyHostProof(
                    routeIsRemote = false,
                    hasPinnedKey = false,
                    pinnedPk32 = ByteArray(0),
                    msgBytes = ByteArray(0),
                    sig64 = ByteArray(0),
                    serverIdMatch = serverMatches,
                    proofAgeSec = 0L
                )
            }
            val pkBytes = if (hasPinnedKey) (extractEd25519Raw32(trimmedPinned) ?: ByteArray(0)) else ByteArray(0)
            val rawProof = hostProofHeader?.trim().orEmpty()
            val parts = rawProof.split(".")
            if (parts.size != 3 || parts[1] != expectedChallenge) {
                return PmcNativeBridge.verifyHostProof(
                    routeIsRemote = routeIsRemote,
                    hasPinnedKey = hasPinnedKey,
                    pinnedPk32 = pkBytes,
                    msgBytes = ByteArray(0),
                    sig64 = ByteArray(0),
                    serverIdMatch = serverMatches,
                    proofAgeSec = 0L
                )
            }
            val tsSec = parts[0].toLongOrNull()
            val sigBytes = decodeBase64Url(parts[2])
            if (tsSec == null || tsSec <= 0L || sigBytes == null) {
                return PmcNativeBridge.verifyHostProof(
                    routeIsRemote = routeIsRemote,
                    hasPinnedKey = hasPinnedKey,
                    pinnedPk32 = pkBytes,
                    msgBytes = ByteArray(0),
                    sig64 = ByteArray(0),
                    serverIdMatch = serverMatches,
                    proofAgeSec = 0L
                )
            }
            val proofAgeSec = try {
                Math.subtractExact(nowUnixSec, tsSec)
            } catch (_: ArithmeticException) {
                return false
            }
            val msgBytes = "psionic-host-proof-v1:$actualServerId:$tsSec:$expectedChallenge"
                .toByteArray(Charsets.UTF_8)
            return PmcNativeBridge.verifyHostProof(
                routeIsRemote = routeIsRemote,
                hasPinnedKey = hasPinnedKey,
                pinnedPk32 = pkBytes,
                msgBytes = msgBytes,
                sig64 = sigBytes,
                serverIdMatch = serverMatches,
                proofAgeSec = proofAgeSec
            )
        }

        fun sanitizeHostLabel(raw: String): String {
            val sb = StringBuilder(raw.length)
            var i = 0
            while (i < raw.length) {
                val cp = raw.codePointAt(i)
                i += Character.charCount(cp)
                if (cp < 32 || (cp in 0x7F..0x9F)) continue
                if (cp == 0x061C || cp == 0x200E || cp == 0x200F) continue
                if ((cp in 0x202A..0x202E) || (cp in 0x2066..0x2069)) continue
                sb.appendCodePoint(cp)
            }
            var candidate = sb.toString().trim()
            if (candidate.length > 64) {
                candidate = candidate.substring(0, 64)
            }
            if (candidate.isEmpty()) {
                candidate = "Psionic Host"
            }
            return if (PmcNativeBridge.labelIsClean(candidate)) candidate else "Psionic Host"
        }

        fun classifyRouteKind(rawUrl: String): String {
            val host = runCatching { URI(rawUrl).host?.lowercase() }.getOrNull() ?: return "custom"
            if (host.endsWith(".ts.net") || host.startsWith("100.")) return "tailscale"
            if (host.contains(".tunnel.") || host.endsWith(".opentunnel.xyz")) return "blind_tunnel"
            if (host == "127.0.0.1" || host == "localhost" || host.endsWith(".local") ||
                host.startsWith("192.168.") || host.startsWith("10.") || host.startsWith("172.")
            ) {
                return "lan"
            }
            return "custom"
        }

        fun scanTunnelInterfacesSignature(): String {
            return try {
                val ifaces = NetworkInterface.getNetworkInterfaces() ?: return ""
                val names = ArrayList<String>()
                for (ni in Collections.list(ifaces)) {
                    if (!ni.isUp || ni.isLoopback) continue
                    val n = ni.name.lowercase()
                    if (n.startsWith("tun") || n.startsWith("utun") || n.startsWith("wg") ||
                        n.startsWith("tailscale") || n.startsWith("ppp") || n.startsWith("ipsec")
                    ) {
                        if (ni.inetAddresses.hasMoreElements()) {
                            names.add(ni.name)
                        }
                    }
                }
                names.sorted().joinToString(",")
            } catch (_: Exception) {
                ""
            }
        }

        internal fun isRunningOnEmulator(): Boolean {
            val fp = Build.FINGERPRINT ?: return true
            val model = Build.MODEL ?: ""
            val product = Build.PRODUCT ?: ""
            return fp.startsWith("generic") ||
                fp.lowercase().contains("emulator") ||
                model.contains("Emulator") ||
                model.contains("Android SDK built for") ||
                product.contains("sdk_gphone") ||
                product.contains("emulator")
        }

        private fun defaultAndroidDeviceName(): String {
            val manufacturer = (Build.MANUFACTURER ?: "").trim()
            val model = (Build.MODEL ?: "").trim()
            val combined = "$manufacturer $model".trim()
            return combined.ifEmpty { "Psionic Android" }
        }

        private fun formatAuthority(uri: URI): String {
            val h = uri.host ?: return uri.authority ?: ""
            return if (uri.port > 0) "$h:${uri.port}" else h
        }

        private fun decodePercentOnly(raw: String): String =
            URLDecoder.decode(raw.replace("+", "%2B"), "UTF-8")

        private fun parseQueryItems(rawQuery: String?): List<Pair<String, String>> {
            if (rawQuery.isNullOrEmpty()) return emptyList()
            return rawQuery.split("&").mapNotNull { part ->
                if (part.isEmpty()) return@mapNotNull null
                val eq = part.indexOf('=')
                if (eq < 0) {
                    decodePercentOnly(part) to ""
                } else {
                    decodePercentOnly(part.substring(0, eq)) to part.substring(eq + 1)
                }
            }
        }

        private fun firstQueryValue(items: List<Pair<String, String>>, vararg keys: String): String? {
            for (key in keys) {
                val match = items.firstOrNull { it.first == key }?.second
                if (!match.isNullOrEmpty()) return match
            }
            return null
        }

        private fun parseAdmittedServerCandidates(arr: JSONArray?): List<CandidateUrlRecord> {
            if (arr == null) return emptyList()
            val out = ArrayList<CandidateUrlRecord>(arr.length())
            for (i in 0 until arr.length()) {
                val item = arr.optJSONObject(i) ?: continue
                val url = item.optString("url", "").trim().trimEnd('/')
                if (url.isNotEmpty() && PmcNativeBridge.admitCandidateUrl(url) && out.none { it.url == url }) {
                    val kind = item.optString("kind", "").ifEmpty { classifyRouteKind(url) }
                    out.add(CandidateUrlRecord(kind = kind, url = url))
                }
            }
            return out
        }

        fun normalizeDiscoveredLanHosts(
            items: List<DiscoveredLanHostRecord>
        ): List<DiscoveredLanHostRecord> {
            val seen = HashSet<String>()
            val out = ArrayList<DiscoveredLanHostRecord>()
            for (item in items) {
                val sid = item.serverId.trim()
                if (sid.isEmpty() || item.port !in 1..65535 || !seen.add(sid)) continue
                val cleanUrl = item.url.trim().trimEnd('/')
                if (!PmcNativeBridge.admitCandidateUrl(cleanUrl)) {
                    seen.remove(sid)
                    continue
                }
                val cleanName = sanitizeHostLabel(item.hostName)
                val cleanVer = item.version.trim().ifEmpty { "0.6.0" }.take(32)
                out.add(
                    DiscoveredLanHostRecord(
                        serverId = sid,
                        hostName = cleanName,
                        version = cleanVer,
                        host = item.host,
                        port = item.port,
                        url = cleanUrl
                    )
                )
            }
            return out
        }

        fun queryMdnsUdpServices(
            timeoutMs: Int,
            targetPort: Int = 5353,
            explicitTargetHosts: List<String>? = null,
            includeEmulatorSlirpBridge: Boolean = false
        ): List<DiscoveredLanHostRecord> {
            val queryBytes = byteArrayOf(
                0x00, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
                0x08, 0x5F, 0x70, 0x73, 0x69, 0x6F, 0x6E, 0x69, 0x63, // _psionic
                0x04, 0x5F, 0x74, 0x63, 0x70,                         // _tcp
                0x05, 0x6C, 0x6F, 0x63, 0x61, 0x6C,                   // local
                0x00,
                0x00, 0x0C, // QTYPE = PTR (12)
                0x80.toByte(), 0x01 // QCLASS = IN | QU
            )

            val targets = explicitTargetHosts ?: buildList {
                add("224.0.0.251")
                if (includeEmulatorSlirpBridge) {
                    add("10.0.2.2")
                }
            }

            val byServerId = LinkedHashMap<String, DiscoveredLanHostRecord>()
            runCatching {
                DatagramSocket().use { sock ->
                    sock.reuseAddress = true
                    for (hostStr in targets) {
                        runCatching {
                            val addr = InetAddress.getByName(hostStr)
                            sock.send(DatagramPacket(queryBytes, queryBytes.size, addr, targetPort))
                        }
                    }

                    val deadline = System.currentTimeMillis() + max(80, timeoutMs).toLong()
                    val buf = ByteArray(2048)
                    while (true) {
                        val rem = (deadline - System.currentTimeMillis()).toInt()
                        if (rem <= 0) break
                        sock.soTimeout = rem
                        val pkt = DatagramPacket(buf, buf.size)
                        try {
                            sock.receive(pkt)
                        } catch (_: SocketTimeoutException) {
                            break
                        }
                        val senderIp = pkt.address?.hostAddress?.substringBefore('%')
                        val rawCopy = buf.copyOfRange(0, pkt.length)
                        val parsed = parsePsionicMdnsPacket(rawCopy, senderIp) ?: continue
                        if (parsed.first) {
                            byServerId.remove(parsed.second.serverId)
                        } else {
                            byServerId[parsed.second.serverId] = parsed.second
                        }
                    }
                }
            }
            return ArrayList(byServerId.values)
        }

        fun parsePsionicMdnsPacket(
            bytes: ByteArray,
            senderAddress: String?
        ): Pair<Boolean, DiscoveredLanHostRecord>? {
            if (bytes.size < 12) return null
            val flags = ((bytes[2].toInt() and 0xFF) shl 8) or (bytes[3].toInt() and 0xFF)
            if ((flags and 0x8000) == 0) return null
            val qdCount = ((bytes[4].toInt() and 0xFF) shl 8) or (bytes[5].toInt() and 0xFF)
            val anCount = ((bytes[6].toInt() and 0xFF) shl 8) or (bytes[7].toInt() and 0xFF)
            val nsCount = ((bytes[8].toInt() and 0xFF) shl 8) or (bytes[9].toInt() and 0xFF)
            val arCount = ((bytes[10].toInt() and 0xFF) shl 8) or (bytes[11].toInt() and 0xFF)
            if (qdCount > 64 || anCount > 128 || nsCount > 64 || arCount > 128) return null

            fun readName(start: Int): Pair<String, Int>? {
                if (start < 0 || start >= bytes.size) return null
                val labels = ArrayList<String>()
                var idx = start
                var nextAfterPtr = -1
                var hops = 0
                var totalLen = 0
                while (idx < bytes.size) {
                    val b = bytes[idx].toInt() and 0xFF
                    if (b == 0) {
                        return labels.joinToString(".") to (if (nextAfterPtr >= 0) nextAfterPtr else idx + 1)
                    }
                    if ((b and 0xC0) == 0xC0) {
                        if (idx + 1 >= bytes.size || hops >= 16) return null
                        hops += 1
                        val ptr = ((b and 0x3F) shl 8) or (bytes[idx + 1].toInt() and 0xFF)
                        if (ptr >= bytes.size || ptr == idx) return null
                        if (nextAfterPtr < 0) nextAfterPtr = idx + 2
                        idx = ptr
                        continue
                    }
                    if ((b and 0xC0) != 0) return null
                    if (idx + 1 + b > bytes.size) return null
                    val label = String(bytes, idx + 1, b, Charsets.UTF_8)
                    totalLen += label.length + 1
                    if (totalLen > 255) return null
                    labels.add(label)
                    idx += 1 + b
                }
                return null
            }

            var offset = 12
            repeat(qdCount) {
                val (_, next) = readName(offset) ?: return null
                if (next + 4 > bytes.size) return null
                offset = next + 4
            }

            class RawRR(
                val name: String,
                val rtype: Int,
                val ttl: Long,
                val rdataOffset: Int,
                val rdataLen: Int
            )
            val records = ArrayList<RawRR>()
            repeat(anCount + nsCount + arCount) {
                val (name, next) = readName(offset) ?: return null
                if (next + 10 > bytes.size) return null
                val rtype = ((bytes[next].toInt() and 0xFF) shl 8) or (bytes[next + 1].toInt() and 0xFF)
                val ttl = ((bytes[next + 4].toLong() and 0xFF) shl 24) or
                    ((bytes[next + 5].toLong() and 0xFF) shl 16) or
                    ((bytes[next + 6].toLong() and 0xFF) shl 8) or
                    (bytes[next + 7].toLong() and 0xFF)
                val rdlen = ((bytes[next + 8].toInt() and 0xFF) shl 8) or (bytes[next + 9].toInt() and 0xFF)
                val rdataStart = next + 10
                if (rdataStart + rdlen > bytes.size) return null
                records.add(RawRR(name.lowercase(), rtype, ttl, rdataStart, rdlen))
                offset = rdataStart + rdlen
            }

            val ptr = records.firstOrNull { it.rtype == 12 && it.name == "_psionic._tcp.local" }
                ?: return null
            val ptrTarget = readName(ptr.rdataOffset)?.first?.lowercase() ?: return null
            val srv = records.firstOrNull { it.rtype == 33 && it.name == ptrTarget } ?: return null
            if (srv.rdataLen < 7) return null
            val txt = records.firstOrNull { it.rtype == 16 && it.name == ptrTarget } ?: return null

            val port = ((bytes[srv.rdataOffset + 4].toInt() and 0xFF) shl 8) or
                (bytes[srv.rdataOffset + 5].toInt() and 0xFF)
            val srvTarget = readName(srv.rdataOffset + 6)?.first?.lowercase().orEmpty()

            val txtMap = HashMap<String, String>()
            var tIdx = txt.rdataOffset
            val tEnd = txt.rdataOffset + txt.rdataLen
            while (tIdx < tEnd) {
                val slen = bytes[tIdx].toInt() and 0xFF
                tIdx += 1
                if (slen == 0) continue
                if (tIdx + slen > tEnd) break
                val kv = String(bytes, tIdx, slen, Charsets.UTF_8)
                val eq = kv.indexOf('=')
                if (eq > 0) {
                    txtMap[kv.substring(0, eq)] = kv.substring(eq + 1)
                }
                tIdx += slen
            }

            val sid = txtMap["sid"]?.trim().orEmpty()
            if (sid.isEmpty() || port !in 1..65535) return null

            val aRec = records.firstOrNull { it.rtype == 1 && it.name == srvTarget && it.rdataLen == 4 }
            val resolvedIpv4 = if (aRec != null) {
                val o = aRec.rdataOffset
                "${bytes[o].toInt() and 0xFF}.${bytes[o + 1].toInt() and 0xFF}.${bytes[o + 2].toInt() and 0xFF}.${bytes[o + 3].toInt() and 0xFF}"
            } else {
                null
            }

            val effectiveHost = when (senderAddress) {
                "10.0.2.2", "127.0.0.1" -> senderAddress
                else -> resolvedIpv4 ?: senderAddress ?: srvTarget
            }
            if (effectiveHost.isEmpty()) return null

            val goodbye = ptr.ttl == 0L || srv.ttl == 0L || txt.ttl == 0L
            val url = "http://$effectiveHost:$port"
            return goodbye to DiscoveredLanHostRecord(
                serverId = sid,
                hostName = sanitizeHostLabel(txtMap["name"] ?: sid),
                version = txtMap["v"] ?: "0.6.0",
                host = effectiveHost,
                port = port,
                url = url
            )
        }
    }
}
