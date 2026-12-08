package com.openagents.app

import android.content.Context
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.security.keystore.StrongBoxUnavailableException
import android.util.Base64
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URL
import java.nio.charset.StandardCharsets
import java.security.KeyStore
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

data class StoredAuthTokens(
    val accessToken: String,
    val refreshToken: String,
    val expiresAtMs: Long,
    val accountId: String,
    val email: String,
    val label: String,
)

data class WorkOSConfig(
    val enabled: Boolean,
    val clientId: String,
    val providers: List<String>,
)

sealed class WorkOSAuthOutcome {
    data class LoggedIn(val tokens: StoredAuthTokens) : WorkOSAuthOutcome()
    data object NeedOrg : WorkOSAuthOutcome()
    data object VerifyEmail : WorkOSAuthOutcome()
}

class AuthFailure(message: String, val unauthorized: Boolean = false) : Exception(message)

/**
 * Android Keystore-backed WorkOS AppAuth manager with 1:1 wire parity to `apps/shared/host/apple/AppAuth.swift`.
 * Never exposes access/refresh tokens to WebView storage or JavaScript.
 */
class MobileAuthManager(
    context: Context,
    val apiOrigin: String = BuildConfig.OA_API_ORIGIN,
) {
    private val appContext = context.applicationContext
    private val prefs = appContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    private val refreshMutex = Mutex()
    private val origin = apiOrigin.trimEnd('/')

    @Volatile
    private var cachedTokens: StoredAuthTokens? = loadTokensFromVault()

    val isLoggedIn: Boolean
        get() = cachedTokens != null

    val currentAccountId: String
        get() = cachedTokens?.accountId ?: ""

    val currentEmail: String
        get() = cachedTokens?.email ?: ""

    val currentLabel: String
        get() = cachedTokens?.label ?: ""

    fun currentTokens(): StoredAuthTokens? = cachedTokens

    fun updateProfile(accountId: String, email: String, label: String) {
        val existing = cachedTokens ?: return
        val updated = existing.copy(
            accountId = accountId.ifEmpty { existing.accountId },
            email = email.ifEmpty { existing.email },
            label = label.ifEmpty { existing.label },
        )
        saveTokensToVault(updated)
    }

    /**
     * Inject a pre-verified Bearer token in DEBUG builds only for automated emulator verification.
     */
    fun debugSetBearerToken(accessToken: String, refreshToken: String = "", accountId: String = "", email: String = "") {
        if (!BuildConfig.DEBUG) return
        val tokens = StoredAuthTokens(
            accessToken = accessToken,
            refreshToken = refreshToken,
            expiresAtMs = System.currentTimeMillis() + 3_600_000L,
            accountId = accountId,
            email = email,
            label = email,
        )
        saveTokensToVault(tokens)
    }

    suspend fun workosConfig(): WorkOSConfig = withContext(Dispatchers.IO) {
        val resp = rawRequest("GET", "/api/auth/workos/config", null, null, 10_000)
        if (resp.status !in 200..299) {
            return@withContext WorkOSConfig(false, "", emptyList())
        }
        val obj = parseJson(resp.body) ?: return@withContext WorkOSConfig(false, "", emptyList())
        val enabled = obj.optBoolean("enabled", false)
        val cid = obj.optString("client_id", "")
        val providers = mutableListOf<String>()
        val arr = obj.optJSONArray("providers")
        if (arr != null) {
            for (i in 0 until arr.length()) {
                val p = arr.optString(i, "")
                if (p.isNotEmpty()) providers.add(p)
            }
        }
        WorkOSConfig(enabled && cid.isNotEmpty(), cid, providers)
    }

    suspend fun workosMagicStart(email: String): String = withContext(Dispatchers.IO) {
        val body = JSONObject().put("email", email).put("client", "app").toString()
        val resp = rawRequest("POST", "/api/auth/workos/magic/start", body, null, 15_000)
        val obj = parseJson(resp.body)
        if (resp.status !in 200..299 || obj == null) {
            throw AuthFailure(extractError(obj, resp.status))
        }
        val pending = obj.optString("pending", "")
        if (pending.isEmpty()) throw AuthFailure("That didn't work. Try again.")
        pending
    }

    suspend fun workosMagicVerify(code: String, pending: String): WorkOSAuthOutcome = withContext(Dispatchers.IO) {
        val body = JSONObject()
            .put("code", code)
            .put("pending", pending)
            .put("client", "app")
            .toString()
        val resp = rawRequest("POST", "/api/auth/workos/magic/verify", body, null, 20_000)
        val obj = parseJson(resp.body)
        if (resp.status !in 200..299 || obj == null) {
            throw AuthFailure(extractError(obj, resp.status))
        }
        parseWorkOSOutcome(obj)
    }

    suspend fun workosExchangePkce(code: String, pkce: WorkOSPKCE): WorkOSAuthOutcome = withContext(Dispatchers.IO) {
        val body = JSONObject()
            .put("code", code)
            .put("code_verifier", pkce.verifier)
            .put("redirect_uri", pkce.redirectUri)
            .put("client", "app")
            .toString()
        val resp = rawRequest("POST", "/api/auth/workos/exchange", body, null, 20_000)
        val obj = parseJson(resp.body)
        if (resp.status !in 200..299 || obj == null) {
            throw AuthFailure(extractError(obj, resp.status))
        }
        parseWorkOSOutcome(obj)
    }

    suspend fun validAccessToken(): String {
        val tokens = cachedTokens ?: throw AuthFailure("Log in first.", unauthorized = true)
        val now = System.currentTimeMillis()
        if (tokens.accessToken.isNotEmpty() && (tokens.expiresAtMs == 0L || tokens.expiresAtMs > now + 60_000L)) {
            return tokens.accessToken
        }
        return refreshed().accessToken
    }

    suspend fun refreshed(): StoredAuthTokens = refreshMutex.withLock {
        val current = cachedTokens ?: throw AuthFailure("Log in first.", unauthorized = true)
        val now = System.currentTimeMillis()
        if (current.accessToken.isNotEmpty() && current.expiresAtMs > now + 60_000L) {
            return@withLock current
        }
        if (current.refreshToken.isEmpty()) {
            clearVault()
            throw AuthFailure("Session expired. Log in again.", unauthorized = true)
        }
        withContext(Dispatchers.IO) {
            val body = JSONObject().put("refresh_token", current.refreshToken).toString()
            val resp = rawRequest("POST", "/api/auth/refresh", body, null, 15_000)
            val obj = parseJson(resp.body)
            if (resp.status == 401 || resp.status == 403) {
                clearVault()
                throw AuthFailure(extractError(obj, resp.status), unauthorized = true)
            }
            if (resp.status !in 200..299 || obj == null) {
                throw AuthFailure(extractError(obj, resp.status))
            }
            keepTokens(obj, fallbackAccount = current.accountId, fallbackEmail = current.email, fallbackLabel = current.label)
        }
    }

    suspend fun logout() {
        val prev = cachedTokens
        clearVault()
        if (prev != null && prev.accessToken.isNotEmpty()) {
            withContext(Dispatchers.IO) {
                try {
                    rawRequest("POST", "/api/auth/logout", "{}", "Bearer ${prev.accessToken}", 10_000)
                } catch (_: Exception) {
                    // best effort
                }
            }
        }
    }

    fun deviceHeaders(path: String): Map<String, String> {
        if (path == "/api/auth/refresh" || path == "/api/auth/logout") return emptyMap()
        val model = (Build.MODEL ?: "Android").take(64)
        return mapOf(
            "OA-Device-Platform" to "android",
            "OA-Device-Name" to model,
        )
    }

    private fun parseWorkOSOutcome(obj: JSONObject): WorkOSAuthOutcome {
        val step = obj.optString("step", "")
        if (step == "select_organization" || obj.optBoolean("need_org", false)) {
            return WorkOSAuthOutcome.NeedOrg
        }
        if (step == "verify_email" || obj.optBoolean("verify_email", false)) {
            return WorkOSAuthOutcome.VerifyEmail
        }
        return WorkOSAuthOutcome.LoggedIn(keepTokens(obj))
    }

    private fun keepTokens(
        obj: JSONObject,
        fallbackAccount: String = "",
        fallbackEmail: String = "",
        fallbackLabel: String = "",
    ): StoredAuthTokens {
        val access = obj.optString("access_token", "")
        val refresh = obj.optString("refresh_token", "")
        if (!access.startsWith("oa_at_") || !refresh.startsWith("oa_rt_")) {
            throw AuthFailure("That didn't work. Try again.")
        }
        val expiresInSec = obj.optLong("expires_in", 900L).coerceAtLeast(60L)
        val expiresAtMs = obj.optLong("expires_at_ms", 0L).let {
            if (it > 0L) it else System.currentTimeMillis() + expiresInSec * 1000L
        }
        val account = obj.optString("account", "").ifEmpty { fallbackAccount }
        val email = obj.optString("email", "").ifEmpty { fallbackEmail }
        val label = obj.optString("label", "").ifEmpty { fallbackLabel.ifEmpty { email } }
        val stored = StoredAuthTokens(
            accessToken = access,
            refreshToken = refresh,
            expiresAtMs = expiresAtMs,
            accountId = account,
            email = email,
            label = label,
        )
        saveTokensToVault(stored)
        return stored
    }

    data class SimpleHttpResponse(val status: Int, val body: String)

    private fun rawRequest(
        method: String,
        path: String,
        body: String?,
        authorization: String?,
        timeoutMs: Int,
    ): SimpleHttpResponse {
        val url = URL("$origin$path")
        val conn = (url.openConnection() as HttpURLConnection).apply {
            requestMethod = method
            connectTimeout = timeoutMs
            readTimeout = timeoutMs
            useCaches = false
            setRequestProperty("Accept", "application/json")
            if (body != null) {
                setRequestProperty("Content-Type", "application/json")
            }
            if (!authorization.isNullOrEmpty()) {
                setRequestProperty("Authorization", authorization)
            }
            for ((k, v) in deviceHeaders(path)) {
                setRequestProperty(k, v)
            }
        }
        try {
            if (body != null && method != "GET" && method != "HEAD") {
                conn.doOutput = true
                conn.outputStream.use { os ->
                    os.write(body.toByteArray(StandardCharsets.UTF_8))
                }
            }
            val status = conn.responseCode
            val stream = if (status in 200..299) conn.inputStream else (conn.errorStream ?: conn.inputStream)
            val text = stream?.use { input ->
                BufferedReader(InputStreamReader(input, StandardCharsets.UTF_8)).readText()
            } ?: ""
            return SimpleHttpResponse(status, text)
        } finally {
            conn.disconnect()
        }
    }

    // ---- Android Keystore AES-256-GCM Token Vault ----

    private fun getOrCreateKey(): SecretKey {
        val keyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        val existing = keyStore.getKey(KEY_ALIAS, null) as? SecretKey
        if (existing != null) return existing
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            try {
                return generateAndroidKeyStoreAesKey(strongBoxBacked = true)
            } catch (_: StrongBoxUnavailableException) {
                // Automatic TEE fallback on devices without dedicated StrongBox hardware.
            } catch (_: Exception) {
                // Fall back to standard hardware TEE AndroidKeyStore if StrongBox fails.
            }
        }
        return generateAndroidKeyStoreAesKey(strongBoxBacked = false)
    }

    private fun generateAndroidKeyStoreAesKey(strongBoxBacked: Boolean): SecretKey {
        val keyGenerator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        val builder = KeyGenParameterSpec.Builder(
            KEY_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
        if (strongBoxBacked && Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            builder.setIsStrongBoxBacked(true)
        }
        keyGenerator.init(builder.build())
        return keyGenerator.generateKey()
    }

    /**
     * Provisions a persistent 32-byte CSPRNG key (`local_webview_db_key_v1`) sealed inside
     * the hardware-backed `AndroidKeyStore` AES-256-GCM vault for WebView IndexedDB encryption.
     */
    fun getOrCreateLocalWebViewDbKeyBase64(): String? {
        val existing = loadVaultSecret(LOCAL_WEBVIEW_DB_KEY_NAME)
        if (!existing.isNullOrEmpty()) {
            val decoded = try {
                Base64.decode(existing, Base64.NO_WRAP)
            } catch (_: Exception) {
                null
            }
            if (decoded != null && decoded.size == 32) {
                decoded.fill(0)
                return existing
            }
            decoded?.fill(0)
        }
        val fresh = ByteArray(32)
        return try {
            SecureRandom().nextBytes(fresh)
            val encoded = Base64.encodeToString(fresh, Base64.NO_WRAP)
            saveVaultSecret(LOCAL_WEBVIEW_DB_KEY_NAME, encoded)
            if (loadVaultSecret(LOCAL_WEBVIEW_DB_KEY_NAME) == encoded) encoded else null
        } catch (_: Exception) {
            null
        } finally {
            fresh.fill(0)
        }
    }

    internal fun encryptSecret(plainText: String): Pair<String, String> {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKey())
        val iv = cipher.iv
        val encrypted = cipher.doFinal(plainText.toByteArray(StandardCharsets.UTF_8))
        return Pair(
            Base64.encodeToString(iv, Base64.NO_WRAP),
            Base64.encodeToString(encrypted, Base64.NO_WRAP),
        )
    }

    internal fun decryptSecret(ivBase64: String, blobBase64: String): String {
        val iv = Base64.decode(ivBase64, Base64.NO_WRAP)
        val blob = Base64.decode(blobBase64, Base64.NO_WRAP)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, getOrCreateKey(), GCMParameterSpec(128, iv))
        return String(cipher.doFinal(blob), StandardCharsets.UTF_8)
    }

    fun saveVaultSecret(name: String, value: String) {
        val cleanName = name.trim()
        val cleanValue = value.trim()
        if (cleanName.isEmpty() || cleanValue.isEmpty()) {
            clearVaultSecret(cleanName)
            return
        }
        try {
            val (ivB64, blobB64) = encryptSecret(cleanValue)
            prefs.edit()
                .putString("secret_${cleanName}_iv", ivB64)
                .putString("secret_${cleanName}_blob", blobB64)
                .apply()
        } catch (_: Exception) {
            // Do not silently fall back to plaintext storage if AndroidKeyStore is unavailable.
        }
    }

    fun loadVaultSecret(name: String): String? {
        val cleanName = name.trim()
        if (cleanName.isEmpty()) return null
        val ivStr = prefs.getString("secret_${cleanName}_iv", null) ?: return null
        val blobStr = prefs.getString("secret_${cleanName}_blob", null) ?: return null
        return try {
            decryptSecret(ivStr, blobStr).trim().takeIf { it.isNotEmpty() }
        } catch (_: Exception) {
            clearVaultSecret(cleanName)
            null
        }
    }

    fun clearVaultSecret(name: String) {
        val cleanName = name.trim()
        if (cleanName.isEmpty()) return
        prefs.edit()
            .remove("secret_${cleanName}_iv")
            .remove("secret_${cleanName}_blob")
            .apply()
    }

    private fun saveTokensToVault(tokens: StoredAuthTokens) {
        cachedTokens = tokens
        try {
            val payload = JSONObject()
                .put("accessToken", tokens.accessToken)
                .put("refreshToken", tokens.refreshToken)
                .put("expiresAtMs", tokens.expiresAtMs)
                .put("accountId", tokens.accountId)
                .put("email", tokens.email)
                .put("label", tokens.label)
                .toString()
            val (ivB64, blobB64) = encryptSecret(payload)
            prefs.edit()
                .putString(KEY_IV, ivB64)
                .putString(KEY_BLOB, blobB64)
                .apply()
        } catch (_: Exception) {
            // Keep in-memory session even if keystore is temporarily unavailable.
        }
    }

    private fun loadTokensFromVault(): StoredAuthTokens? {
        val ivStr = prefs.getString(KEY_IV, null) ?: return null
        val blobStr = prefs.getString(KEY_BLOB, null) ?: return null
        return try {
            val plain = decryptSecret(ivStr, blobStr)
            val obj = JSONObject(plain)
            val access = obj.optString("accessToken", "")
            if (access.isEmpty()) return null
            StoredAuthTokens(
                accessToken = access,
                refreshToken = obj.optString("refreshToken", ""),
                expiresAtMs = obj.optLong("expiresAtMs", 0L),
                accountId = obj.optString("accountId", ""),
                email = obj.optString("email", ""),
                label = obj.optString("label", ""),
            )
        } catch (_: Exception) {
            clearVault()
            null
        }
    }

    fun clearVault() {
        cachedTokens = null
        prefs.edit().remove(KEY_IV).remove(KEY_BLOB).apply()
    }

    companion object {
        private const val PREFS_NAME = "oa_mobile_auth_vault"
        private const val KEY_ALIAS = "oa_mobile_auth_aes256"
        private const val KEY_IV = "vault_iv"
        private const val KEY_BLOB = "vault_blob"
        private const val LOCAL_WEBVIEW_DB_KEY_NAME = "local_webview_db_key_v1"

        private fun parseJson(raw: String): JSONObject? = try {
            val t = raw.trim()
            if (t.isEmpty()) null else JSONObject(t)
        } catch (_: Exception) {
            null
        }

        private fun extractError(obj: JSONObject?, status: Int): String {
            val err = obj?.optString("error", "").orEmpty()
            if (err.isNotEmpty()) return err
            val msg = obj?.optString("message", "").orEmpty()
            if (msg.isNotEmpty()) return msg
            return if (status == 0) {
                "Could not reach OpenAgents Cloud. Check your connection and try again."
            } else {
                "OpenAgents Cloud error (HTTP $status)."
            }
        }
    }
}
