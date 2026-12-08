package com.openagents.app

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest
import java.util.UUID

interface SparkAndroidTransport {
    val network: String
    fun getStatus(): Triple<Int, Long, String?>
    fun receive(kind: String, amountSats: Long?, description: String): Pair<String, Long>
    fun quote(destination: String, amountSats: Long?): SparkQuote
    fun send(destination: String, amountSats: Long, feeSats: Long, idempotencyUuid: String): Pair<String, Long>
    fun exportExitState(): ByteArray
}

data class SparkQuote(
    val rail: String,
    val amountSats: Long,
    val feeSats: Long,
    val expiresAtSec: Long,
)

class SimulatedDevSparkAndroidTransport(
    override val network: String = "regtest",
    initialBalanceSats: Long = 25_000L,
    private val sparkAddress: String = "spark1pgssy689z40w8qrgawmakt5c054rfjvffjwpj9anaa390d9xmtksl36wetzhxk",
) : SparkAndroidTransport {
    private var balanceSats: Long = initialBalanceSats
    private val sentByKey = LinkedHashMap<String, String>()

    override fun getStatus(): Triple<Int, Long, String?> = Triple(1, balanceSats, sparkAddress)

    override fun receive(kind: String, amountSats: Long?, description: String): Pair<String, Long> =
        when (kind) {
            "bitcoin" -> "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4" to 0L
            "lightning" -> "lnbc${amountSats ?: 100L}n1androiddevinvoice" to 0L
            else -> sparkAddress to 0L
        }

    override fun quote(destination: String, amountSats: Long?): SparkQuote {
        val lower = destination.lowercase()
        val rail = when {
            lower.startsWith("spark1") -> "spark"
            lower.startsWith("bc1") -> "bitcoin"
            else -> "lightning"
        }
        val now = System.currentTimeMillis() / 1000L
        return SparkQuote(rail = rail, amountSats = amountSats ?: 100L, feeSats = 0L, expiresAtSec = now + 300L)
    }

    override fun send(
        destination: String,
        amountSats: Long,
        feeSats: Long,
        idempotencyUuid: String,
    ): Pair<String, Long> {
        sentByKey[idempotencyUuid]?.let { return it to feeSats }
        val total = amountSats + feeSats
        require(balanceSats >= total) { "Insufficient funds" }
        balanceSats -= total
        val paymentId = "and_pay_${idempotencyUuid.take(8)}"
        sentByKey[idempotencyUuid] = paymentId
        return paymentId to feeSats
    }

    override fun exportExitState(): ByteArray = "OASP-ANDROID-EXIT-V1".toByteArray(Charsets.UTF_8)
}

/**
 * 1:1 Android port of iOS `SparkBridgeHost.swift` (#14554).
 *
 * Strictly gated behind `BuildConfig.DEBUG && BuildConfig.OA_DEV_WALLET` so
 * Release APKs never expose Spark wallet UI or runtime paths.
 */
class SparkBridgeHost(
    private val context: Context? = null,
    private val transport: SparkAndroidTransport = SimulatedDevSparkAndroidTransport(),
    private val dailyLimitSats: Long = 20_000L,
    private val feeCapSats: Long = 500L,
) {
    private var dailySpentSats: Long = 0L
    private val receipts = ArrayList<JSONObject>()
    @Volatile private var overrideEnabledForTests: Boolean? = null

    fun setEnabledForTests(enabled: Boolean?) {
        overrideEnabledForTests = enabled
    }

    val isDevWalletEnabled: Boolean
        get() = overrideEnabledForTests ?: (BuildConfig.DEBUG && BuildConfig.OA_DEV_WALLET)

    fun canHandle(method: String): Boolean = method.startsWith("wallet.")

    fun handle(method: String, params: JSONObject): JSONObject {
        if (!isDevWalletEnabled) {
            return JSONObject()
                .put("ok", false)
                .put("status", "disabled")
                .put("error", "Dev wallet feature flag is disabled")
        }

        return when (method) {
            "wallet.status" -> {
                val (code, sats, addr) = transport.getStatus()
                val remaining = (dailyLimitSats - dailySpentSats).coerceAtLeast(0L)
                JSONObject()
                    .put("ok", code == 1)
                    .put("status", if (code == 1) "ready" else "not_ready")
                    .put("network", transport.network)
                    .put("balanceSats", if (code == 1) sats.coerceAtLeast(0L) else 0L)
                    .apply { if (!addr.isNullOrEmpty()) put("sparkAddress", addr) }
                    .put("dailyLimitSats", dailyLimitSats)
                    .put("dailySpentSats", dailySpentSats)
                    .put("dailyRemainingSats", remaining)
                    .put("transport", "android-bridge")
            }

            "wallet.receive" -> {
                val kind = params.optString("kind", "spark").ifEmpty { "spark" }
                val amt = if (params.has("amountSats") && !params.isNull("amountSats")) {
                    params.optLong("amountSats")
                } else null
                val desc = params.optString("description", "OpenAgents Android Dev")
                val (paymentReq, feeSats) = transport.receive(kind, amt, desc)
                JSONObject()
                    .put("ok", true)
                    .put("kind", kind)
                    .put("paymentRequest", paymentReq)
                    .put("feeSats", feeSats)
            }

            "wallet.quote" -> {
                val dest = params.optString("destination", "").trim()
                if (dest.isEmpty()) {
                    return JSONObject().put("ok", false).put("error", "destination is required")
                }
                val amt = if (params.has("amountSats") && !params.isNull("amountSats")) {
                    params.optLong("amountSats")
                } else null
                val q = transport.quote(dest, amt)
                JSONObject()
                    .put("ok", true)
                    .put("rail", q.rail)
                    .put("recipient", dest.take(64))
                    .put("amountSats", q.amountSats)
                    .put("feeSats", q.feeSats)
                    .put("expiresAtSec", q.expiresAtSec)
                    .put("highFeeWarning", q.amountSats > 0L && q.feeSats * 20L > q.amountSats)
            }

            "wallet.pay" -> {
                val dest = params.optString("destination", "").trim()
                if (dest.isEmpty()) {
                    return JSONObject().put("ok", false).put("status", "failed").put("error", "destination is required")
                }
                val amt = if (params.has("amountSats") && !params.isNull("amountSats")) {
                    params.optLong("amountSats")
                } else null
                val approved = params.optBoolean("approved", false)
                val reason = params.optString("reason", "android-dev-ui").ifEmpty { "android-dev-ui" }
                val rawIdem = params.optString("idempotencyKey", "").ifEmpty { UUID.randomUUID().toString() }
                val uuid = normalizeTransferId(rawIdem)

                val q = transport.quote(dest, amt)
                val now = System.currentTimeMillis() / 1000L
                val remaining = (dailyLimitSats - dailySpentSats).coerceAtLeast(0L)

                if (q.amountSats <= 0L || q.feeSats < 0L || q.amountSats > MAX_SAT) {
                    return recordRefusal(now, q, dest, "refused_by_policy", "bad_amount")
                }
                if (now >= q.expiresAtSec) {
                    return recordRefusal(now, q, dest, "refused_by_policy", "expired")
                }
                if (q.feeSats > feeCapSats) {
                    return recordRefusal(now, q, dest, "refused_by_policy", "over_fee_cap")
                }
                if (q.amountSats > remaining - q.feeSats) {
                    return recordRefusal(now, q, dest, "refused_by_policy", "over_daily_limit")
                }
                if (!approved) {
                    return recordRefusal(now, q, dest, "refused_by_user", "needs_approval")
                }

                runCatching {
                    val (paymentId, feePaid) = transport.send(dest, q.amountSats, q.feeSats, uuid)
                    dailySpentSats += q.amountSats + feePaid
                    receipts.add(
                        JSONObject()
                            .put("timestamp", now)
                            .put("id", paymentId)
                            .put("rail", q.rail)
                            .put("recipient", dest.take(64))
                            .put("amountSats", q.amountSats)
                            .put("feeSats", feePaid)
                            .put("outcome", "sent")
                            .put("reason", reason),
                    )
                    JSONObject()
                        .put("ok", true)
                        .put("status", "sent")
                        .put("paymentId", paymentId)
                        .put("idempotencyUuid", uuid)
                        .put("amountSats", q.amountSats)
                        .put("feeSats", feePaid)
                }.getOrElse { err ->
                    JSONObject().put("ok", false).put("status", "failed").put("error", err.message ?: "send failed")
                }
            }

            "wallet.history" -> {
                val arr = JSONArray()
                receipts.forEach { arr.put(it) }
                JSONObject().put("ok", true).put("receipts", arr)
            }

            "wallet.backupStatus" -> {
                val hasSeed = context?.let { OAWalletKeystore.readSeed(it) is OAWalletKeystore.ReadResult.Found } ?: false
                JSONObject()
                    .put("ok", true)
                    .put("hasSeed", hasSeed)
                    .put("custodyKind", "android-keystore-aes256-gcm")
                    .put("hasExitBackup", true)
                    .put("lastExitSyncSec", System.currentTimeMillis() / 1000L)
            }

            "wallet.exportExit" -> {
                val bytes = transport.exportExitState()
                val hash = sha256Hex(bytes)
                JSONObject()
                    .put("ok", true)
                    .put("byteLength", bytes.size)
                    .put("sha256Hex", hash)
                    .put("exportedAtSec", System.currentTimeMillis() / 1000L)
            }

            "wallet.verifyP2mrSweep" -> {
                val dest = params.optString("destAddress", "").trim().lowercase()
                val bal = params.optLong("balanceSat", 0L)
                val fee = params.optLong("feeSat", 0L)
                val maxBps = params.optLong("maxFeeBps", 500L)
                val isBc1z = dest.startsWith("bc1z") && dest.length in 58..66
                val maxFee = (bal / 10_000L) * maxBps + ((bal % 10_000L) * maxBps) / 10_000L
                val (admitted, verdict, msg) = when {
                    bal <= 0L || bal > MAX_SAT || fee <= 0L || maxBps <= 0L || maxBps > 5_000L ->
                        Triple(false, "wp_3", "Invalid sweep amount, fee, or fee cap.")
                    !isBc1z ->
                        Triple(false, "wp_21", "An emergency post-quantum sweep requires a mainnet BIP-360 bc1z address.")
                    bal - fee < 546L ->
                        Triple(false, "wp_19", "After fees, that sweep leaves less than the 546-sat dust floor.")
                    fee > maxFee ->
                        Triple(false, "wp_20", "That sweep fee exceeds the allowed emergency exit cap.")
                    else ->
                        Triple(true, "wp_ok", "BIP-360 bc1z P2MR emergency sweep admitted.")
                }
                JSONObject()
                    .put("ok", true)
                    .put("admitted", admitted)
                    .put("verdict", verdict)
                    .put("message", msg)
            }

            else -> JSONObject().put("ok", false).put("error", "Unknown wallet method: $method")
        }
    }

    private fun recordRefusal(
        now: Long,
        q: SparkQuote,
        dest: String,
        status: String,
        verdict: String,
    ): JSONObject {
        receipts.add(
            JSONObject()
                .put("timestamp", now)
                .put("rail", q.rail)
                .put("recipient", dest.take(64))
                .put("amountSats", q.amountSats)
                .put("feeSats", q.feeSats)
                .put("outcome", status)
                .put("reason", verdict),
        )
        return JSONObject()
            .put("ok", false)
            .put("status", status)
            .put("error", "Refused by wallet policy ($verdict)")
    }

    companion object {
        private const val MAX_SAT = 2_100_000_000_000_000L
        private val UUID_RE = Regex("^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$", RegexOption.IGNORE_CASE)

        /** Deterministic RFC-4122 UUIDv5 TransferId normalizer matching TypeScript & iOS Swift. */
        fun normalizeTransferId(raw: String): String {
            val trimmed = raw.trim()
            if (trimmed.isEmpty()) return UUID.randomUUID().toString().lowercase()
            if (UUID_RE.matches(trimmed)) return trimmed.lowercase()
            val digest = MessageDigest.getInstance("SHA-256")
                .digest("openagents.spark-idempotency.v1:$trimmed".toByteArray(Charsets.UTF_8))
            val b = digest.copyOfRange(0, 16)
            b[6] = ((b[6].toInt() and 0x0F) or 0x50).toByte()
            b[8] = ((b[8].toInt() and 0x3F) or 0x80).toByte()
            val hex = b.joinToString("") { "%02x".format(it) }
            return "${hex.substring(0, 8)}-${hex.substring(8, 12)}-${hex.substring(12, 16)}-${hex.substring(16, 20)}-${hex.substring(20, 32)}"
        }

        private fun sha256Hex(bytes: ByteArray): String =
            MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
    }
}
