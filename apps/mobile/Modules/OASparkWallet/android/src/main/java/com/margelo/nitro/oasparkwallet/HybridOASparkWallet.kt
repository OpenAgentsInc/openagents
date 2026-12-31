package com.margelo.nitro.oasparkwallet

import android.content.Context
import com.margelo.nitro.core.Promise
import org.json.JSONArray
import org.json.JSONObject

/**
 * Native Android HybridObject for OpenAgents Breez Spark Wallet (`OASparkWallet`).
 *
 * Implements full non-destructive multi-slot AndroidKeyStore seed custody (recovering both
 * retired pre-Nuke `com.openagents.app.spark-v1` and canonical `com.openagents.app.spark.seed-v1`
 * seeds, BIP-39 creation, import, and backup reveal).
 *
 * Note on Breez Spark Android SDK (`breez_sdk_spark:bindings-android:0.32.0`):
 * Breez publishes Android AARs on `https://mvn.breez.technology/releases` rather than
 * Maven Central. Once `android/settings.gradle.kts` adds that repository and links
 * `breez_sdk_spark:bindings-android:0.32.0`, the network transport calls below can be
 * bound directly to `breez_sdk_spark.connect(...)`. Until then, Android builds cleanly
 * without breaking `:app:assembleDebug` / `:app:assembleRelease` and preserves all
 * hardware-backed KeyStore seed recovery & backup operations.
 */
class HybridOASparkWallet : HybridOASparkWalletSpec() {
  companion object : HybridOASparkWalletSpec.Companion {
    private const val ANDROID_SDK_UNLINKED_ERROR =
      "Breez Spark Android AAR (breez_sdk_spark:bindings-android:0.32.0) requires https://mvn.breez.technology/releases in android/settings.gradle.kts."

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

    override fun probeSeedStatus(): String {
      val ctx = appContext()
        ?: return JSONObject()
          .put("hasSeed", false)
          .put("slotCountChecked", 0)
          .put("slotsChecked", 0)
          .toString()

      return when (val probe = OASparkKeyStore.probeAllSlots(ctx)) {
        is OASparkKeyStore.ProbeOutcome.Found -> JSONObject()
          .put("hasSeed", true)
          .put("sourceSlot", probe.seed.sourceSlot)
          .put("recoveredFromSlot", probe.seed.sourceSlot)
          .put("slotCountChecked", probe.slotsChecked)
          .put("slotsChecked", probe.slotsChecked)
          .toString()
        is OASparkKeyStore.ProbeOutcome.NotFound -> JSONObject()
          .put("hasSeed", false)
          .put("slotCountChecked", probe.slotsChecked)
          .put("slotsChecked", probe.slotsChecked)
          .toString()
        is OASparkKeyStore.ProbeOutcome.Locked -> JSONObject()
          .put("hasSeed", false)
          .put("locked", true)
          .put("sourceSlot", probe.slotId)
          .put("slotCountChecked", probe.slotsChecked)
          .put("slotsChecked", probe.slotsChecked)
          .toString()
        is OASparkKeyStore.ProbeOutcome.Unreadable -> JSONObject()
          .put("hasSeed", false)
          .put("unreadable", true)
          .put("sourceSlot", probe.slotId)
          .put("slotCountChecked", probe.slotsChecked)
          .put("slotsChecked", probe.slotsChecked)
          .toString()
      }
    }

    override fun connectWallet(apiKey: String, network: String): Promise<String> {
      val ctx = appContext()
        ?: return Promise.resolved(errorJson("Android application context unavailable."))
      return when (val probe = OASparkKeyStore.probeAllSlots(ctx)) {
        is OASparkKeyStore.ProbeOutcome.Found -> Promise.resolved(
          JSONObject()
            .put("ok", false)
            .put("balanceSats", 0)
            .put("sparkAddress", "")
            .put("btcAddress", "")
            .put("identityPubkey", "")
            .put("sourceSlot", probe.seed.sourceSlot)
            .put("error", ANDROID_SDK_UNLINKED_ERROR)
            .toString()
        )
        is OASparkKeyStore.ProbeOutcome.NotFound -> Promise.resolved(
          errorJson("No existing wallet seed found in Android KeyStore.")
        )
        is OASparkKeyStore.ProbeOutcome.Locked -> Promise.resolved(
          errorJson("Android KeyStore is locked on ${probe.slotId}. Unlock device and retry.")
        )
        is OASparkKeyStore.ProbeOutcome.Unreadable -> Promise.resolved(
          errorJson("Existing seed in ${probe.slotId} could not be decrypted and was left untouched.")
        )
      }
    }

    override fun createNewWallet(apiKey: String, network: String): Promise<String> {
      val ctx = appContext()
        ?: return Promise.resolved(errorJson("Android application context unavailable."))
      val entropy = OASparkBip39.generateEntropy16()
      return when (val res = OASparkKeyStore.addEntropyIfNoSeedExists(ctx, entropy)) {
        is OASparkKeyStore.StoreOutcome.Added -> Promise.resolved(
          JSONObject()
            .put("ok", false)
            .put("balanceSats", 0)
            .put("sparkAddress", "")
            .put("btcAddress", "")
            .put("identityPubkey", "")
            .put("sourceSlot", res.seed.sourceSlot)
            .put("error", ANDROID_SDK_UNLINKED_ERROR)
            .toString()
        )
        is OASparkKeyStore.StoreOutcome.AlreadyExistsSameSeed -> Promise.resolved(
          JSONObject()
            .put("ok", false)
            .put("sourceSlot", res.seed.sourceSlot)
            .put("error", ANDROID_SDK_UNLINKED_ERROR)
            .toString()
        )
        is OASparkKeyStore.StoreOutcome.AlreadyExistsDifferentSeed -> Promise.resolved(
          errorJson("Refusing to create a new wallet: existing seed found in ${res.slotId}.")
        )
        is OASparkKeyStore.StoreOutcome.Locked -> Promise.resolved(
          errorJson("Android KeyStore locked on ${res.slotId}; refusing to create wallet.")
        )
        is OASparkKeyStore.StoreOutcome.UnreadableExisting -> Promise.resolved(
          errorJson("Unreadable seed exists in ${res.slotId}; left untouched.")
        )
        is OASparkKeyStore.StoreOutcome.InvalidSeed -> Promise.resolved(
          errorJson("Generated entropy failed BIP-39 validation.")
        )
        is OASparkKeyStore.StoreOutcome.Failed -> Promise.resolved(
          errorJson(res.reason)
        )
      }
    }

    override fun importMnemonicAndConnect(
      mnemonic: String,
      apiKey: String,
      network: String,
    ): Promise<String> {
      val ctx = appContext()
        ?: return Promise.resolved(errorJson("Android application context unavailable."))
      val entropy = OASparkBip39.mnemonicToEntropy(mnemonic)
        ?: return Promise.resolved(
          errorJson("Invalid BIP-39 recovery phrase. Enter 12 or 24 valid English words.")
        )
      return when (val res = OASparkKeyStore.addEntropyIfNoSeedExists(ctx, entropy)) {
        is OASparkKeyStore.StoreOutcome.Added -> Promise.resolved(
          JSONObject()
            .put("ok", false)
            .put("sourceSlot", res.seed.sourceSlot)
            .put("error", ANDROID_SDK_UNLINKED_ERROR)
            .toString()
        )
        is OASparkKeyStore.StoreOutcome.AlreadyExistsSameSeed -> Promise.resolved(
          JSONObject()
            .put("ok", false)
            .put("sourceSlot", res.seed.sourceSlot)
            .put("error", ANDROID_SDK_UNLINKED_ERROR)
            .toString()
        )
        is OASparkKeyStore.StoreOutcome.AlreadyExistsDifferentSeed -> Promise.resolved(
          errorJson("Another wallet seed is already safely stored in ${res.slotId}. Existing seeds are never overwritten.")
        )
        is OASparkKeyStore.StoreOutcome.Locked -> Promise.resolved(
          errorJson("Android KeyStore locked on ${res.slotId}.")
        )
        is OASparkKeyStore.StoreOutcome.UnreadableExisting -> Promise.resolved(
          errorJson("Unreadable seed exists in ${res.slotId}; left untouched.")
        )
        is OASparkKeyStore.StoreOutcome.InvalidSeed -> Promise.resolved(
          errorJson("Invalid BIP-39 recovery phrase.")
        )
        is OASparkKeyStore.StoreOutcome.Failed -> Promise.resolved(
          errorJson(res.reason)
        )
      }
    }

    override fun syncAndGetBalance(): Promise<String> =
      Promise.resolved(errorJson(ANDROID_SDK_UNLINKED_ERROR))

    override fun createLightningInvoice(amountSats: Double, description: String): Promise<String> =
      Promise.resolved(
        JSONObject()
          .put("ok", false)
          .put("invoice", "")
          .put("feeSats", 0)
          .put("error", ANDROID_SDK_UNLINKED_ERROR)
          .toString()
      )

    override fun prepareSendPayment(destination: String, amountSats: Double): Promise<String> =
      Promise.resolved(
        JSONObject()
          .put("ok", false)
          .put("kind", "unknown")
          .put("amountSats", amountSats.toLong().coerceAtLeast(0L))
          .put("feeSats", 0)
          .put("displayDestination", destination.trim())
          .put("error", ANDROID_SDK_UNLINKED_ERROR)
          .toString()
      )

    override fun sendPayment(destination: String, amountSats: Double): Promise<String> =
      Promise.resolved(
        JSONObject()
          .put("ok", false)
          .put("paymentId", "")
          .put("status", "failed")
          .put("amountSats", amountSats.toLong().coerceAtLeast(0L))
          .put("feeSats", 0)
          .put("error", ANDROID_SDK_UNLINKED_ERROR)
          .toString()
      )

    override fun listPayments(limit: Double): Promise<String> =
      Promise.resolved(JSONArray().toString())

    override fun revealMnemonicForBackup(): String {
      val ctx = appContext() ?: return ""
      return when (val probe = OASparkKeyStore.probeAllSlots(ctx)) {
        is OASparkKeyStore.ProbeOutcome.Found -> probe.seed.mnemonic
        else -> ""
      }
    }

    private fun errorJson(message: String): String =
      JSONObject().put("ok", false).put("error", message).toString()
  }
}
