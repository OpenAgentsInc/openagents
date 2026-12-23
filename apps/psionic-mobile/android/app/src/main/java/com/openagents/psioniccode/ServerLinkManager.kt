package com.openagents.psioniccode

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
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

    private val runtimeStates = ConcurrentHashMap<String, RuntimeHostState>()
    private val activeStreams = ConcurrentHashMap<String, ActiveSseStream>()
    private var connectivityManager: ConnectivityManager? = null
    private var networkCallback: ConnectivityManager.NetworkCallback? = null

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

        val probes = host.candidateUrls.map { cand ->
            async(Dispatchers.IO) {
                val healthUrl = "${cand.url}/api/health".toHttpUrlOrNull()
                    ?: return@async ProbeOutcome(
                        url = cand.url,
                        kind = cand.kind,
                        authed = false,
                        serverMatches = false,
                        rttMs = 9999,
                        statusCode = 0,
                        errorMessage = "Malformed URL"
                    )
                val challenge = mintChallengeNonce()
                val req = Request.Builder()
                    .url(healthUrl)
                    .get()
                    .header("Authorization", "Bearer ${host.sessionToken}")
                    .header("Accept", "application/json")
                    .header("X-Psionic-Challenge", challenge)
                    .build()
                val t0 = System.nanoTime()
                try {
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
        }.awaitAll()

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

        if (winner != null) {
            val updated = host.copy(lastSeenAt = Instant.now().toString())
            vault.upsertHost(updated)
            val state = RuntimeHostState(
                activeUrl = winner.url,
                activeRouteKind = winner.kind,
                rttMs = winner.rttMs,
                reachability = "connected",
                lastError = null
            )
            runtimeStates[host.hostId] = state
            return@coroutineScope state
        }

        val sawAuthExpired = probes.any { it.statusCode == 401 || it.statusCode == 403 }
        val state = RuntimeHostState(
            activeUrl = null,
            activeRouteKind = null,
            rttMs = null,
            reachability = if (sawAuthExpired) "auth_expired" else "offline",
            lastError = probes.firstOrNull()?.errorMessage
        )
        runtimeStates[host.hostId] = state
        state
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
        val resolvedBase = baseUrl ?: host.candidateUrls.firstOrNull()?.url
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
        val rawOrigin = vault.getPushOptInRelayOrigin()?.trim().orEmpty()
        if (rawOrigin.isEmpty() || fcmToken.isBlank()) {
            return@withContext false
        }
        val relayOrigin = rawOrigin.trimEnd('/')
        val sealUrl = "$relayOrigin/v2/seal".toHttpUrlOrNull() ?: return@withContext false
        val sealBody = JSONObject()
            .put("platform", "fcm")
            .put("deviceToken", fcmToken.trim())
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

        val probeRows = JSONArray()
        for (cand in host.candidateUrls) {
            val healthUrl = "${cand.url}/api/health".toHttpUrlOrNull() ?: continue
            val challenge = mintChallengeNonce()
            val req = Request.Builder()
                .url(healthUrl)
                .get()
                .header("Authorization", "Bearer ${host.sessionToken}")
                .header("Accept", "application/json")
                .header("X-Psionic-Challenge", challenge)
                .build()
            val t0 = System.nanoTime()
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
            if (tsSec == null || sigBytes == null) {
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
            val proofAgeSec = nowUnixSec - tsSec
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
    }
}
