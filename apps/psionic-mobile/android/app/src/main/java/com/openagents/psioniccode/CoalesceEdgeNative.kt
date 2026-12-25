package com.openagents.psioniccode

data class OtaHealthEvalResult(
    val promoted: Boolean,
    val rolledBack: Boolean,
    val quarantined: Boolean,
    val nextStrikes: Int,
    val selectedSlot: Int
)

/**
 * JNI bridge for `#authority` `ota-pmu1.coax` binary-magic / PSB1 / 30s WGSL rollback
 * and compact offline `PQ4A`/`IQ4_NL`/`GGUF` edge decoder `mmap` (`#15081`).
 */
object CoalesceEdgeNative {
    init {
        PmcNativeBridge.ensureLoaded()
    }

    private external fun nativeSchemaId(): ByteArray
    private external fun nativeAdmitPackSize(packBytes: Long, pleMmapBytes: Long): Boolean
    private external fun nativePmuAdmitAssetPath(relPath: String): Boolean
    private external fun nativePmuSelectBootSlot(
        embeddedGen: Long,
        activeGen: Long,
        stagedGen: Long,
        stagedStrikes: Long,
        quarantinedGen: Long
    ): Int
    private external fun nativePmuCanApplySafeBoundary(
        voiceActive: Boolean,
        turnActive: Boolean,
        approvalPending: Boolean,
        psb1SavedOrNoDraft: Boolean
    ): Boolean
    private external fun nativePmuVerifyManifest(
        pubkey32OrNull: ByteArray?,
        canonicalMsg: ByteArray,
        sig64: ByteArray,
        manifestFp: String,
        hostFp: String,
        generation: Long,
        embeddedGen: Long,
        activeGen: Long,
        quarantinedGen: Long,
        pathsNewlineSep: String
    ): Boolean
    private external fun nativeVerifyReleaseEd25519(msg: ByteArray, sig64: ByteArray): Boolean
    private external fun nativePmuAdmitAsset(relPath: String, rawBytes: ByteArray): Boolean
    private external fun nativePmuHasExecMagic(rawBytes: ByteArray): Boolean
    private external fun nativePsb1Fnv1a64(payload: ByteArray): Long
    private external fun nativePsb1VerifyEnvelope(envelope: ByteArray): Boolean
    private external fun nativeEd25519Verify(pubkey32: ByteArray, msg: ByteArray, sig64: ByteArray): Boolean
    private external fun nativeEvalHealthWindow(
        embeddedGen: Long,
        activeGen: Long,
        stagedGen: Long,
        prevStrikes: Long,
        quarantinedGen: Long,
        bootInteractive: Boolean,
        wgslCompileOk: Boolean,
        elapsedMs: Long
    ): IntArray

    private external fun nativeSha256File(filePath: String): String?
    private external fun nativeOpenDecoder(
        packPath: String,
        optionalPlePath: String?,
        explicitPleBytes: Long,
        availableJetsamBytes: Long,
        workingSetBytes: Long,
        reserveBytes: Long,
        kvBytesPerToken: Long,
        requestedCtxTokens: Long,
        thermalState: Long,
        sha256Verified: Boolean,
        manifestSigVerified: Boolean
    ): Long
    private external fun nativeCloseDecoder(handle: Long)
    private external fun nativeGetDecoderStatsJson(handle: Long): String?
    private external fun nativeDrainBackground(handle: Long): Long
    private external fun nativeResumeForeground(handle: Long): Boolean
    private external fun nativeSummarizeDiff(handle: Long, diffText: String): String?

    fun schemaId(): String = nativeSchemaId().toString(Charsets.UTF_8)
    fun admitPackSize(packBytes: Long, pleMmapBytes: Long): Boolean =
        nativeAdmitPackSize(packBytes, pleMmapBytes)

    fun pmuAdmitAssetPath(relPath: String): Boolean =
        nativePmuAdmitAssetPath(relPath)

    fun pmuSelectBootSlot(
        embeddedGen: Long,
        activeGen: Long,
        stagedGen: Long,
        stagedStrikes: Long,
        quarantinedGen: Long
    ): Int = nativePmuSelectBootSlot(embeddedGen, activeGen, stagedGen, stagedStrikes, quarantinedGen)

    fun pmuCanApplySafeBoundary(
        voiceActive: Boolean,
        turnActive: Boolean,
        approvalPending: Boolean,
        psb1SavedOrNoDraft: Boolean
    ): Boolean = nativePmuCanApplySafeBoundary(voiceActive, turnActive, approvalPending, psb1SavedOrNoDraft)

    fun pmuVerifyManifest(
        pubkey32OrNull: ByteArray? = null,
        canonicalMsg: ByteArray,
        sig64: ByteArray,
        manifestFp: String,
        hostFp: String,
        generation: Long,
        embeddedGen: Long,
        activeGen: Long,
        quarantinedGen: Long,
        pathsNewlineSep: String
    ): Boolean = nativePmuVerifyManifest(
        pubkey32OrNull = pubkey32OrNull,
        canonicalMsg = canonicalMsg,
        sig64 = sig64,
        manifestFp = manifestFp,
        hostFp = hostFp,
        generation = generation,
        embeddedGen = embeddedGen,
        activeGen = activeGen,
        quarantinedGen = quarantinedGen,
        pathsNewlineSep = pathsNewlineSep
    )

    fun verifyReleaseEd25519(msg: ByteArray, sig64: ByteArray): Boolean =
        nativeVerifyReleaseEd25519(msg, sig64)

    fun pmuAdmitAsset(relPath: String, rawBytes: ByteArray): Boolean =
        nativePmuAdmitAsset(relPath, rawBytes)

    fun pmuHasExecMagic(rawBytes: ByteArray): Boolean =
        nativePmuHasExecMagic(rawBytes)

    fun psb1Fnv1a64(payload: ByteArray): Long =
        nativePsb1Fnv1a64(payload)

    fun psb1VerifyEnvelope(envelope: ByteArray): Boolean =
        nativePsb1VerifyEnvelope(envelope)

    fun ed25519Verify(pubkey32: ByteArray, msg: ByteArray, sig64: ByteArray): Boolean =
        nativeEd25519Verify(pubkey32, msg, sig64)

    fun evalHealthWindow(
        embeddedGen: Long,
        activeGen: Long,
        stagedGen: Long,
        prevStrikes: Long,
        quarantinedGen: Long,
        bootInteractive: Boolean,
        wgslCompileOk: Boolean,
        elapsedMs: Long
    ): OtaHealthEvalResult {
        val raw = nativeEvalHealthWindow(
            embeddedGen = embeddedGen,
            activeGen = activeGen,
            stagedGen = stagedGen,
            prevStrikes = prevStrikes,
            quarantinedGen = quarantinedGen,
            bootInteractive = bootInteractive,
            wgslCompileOk = wgslCompileOk,
            elapsedMs = elapsedMs
        )
        return OtaHealthEvalResult(
            promoted = raw[0] != 0,
            rolledBack = raw[1] != 0,
            quarantined = raw[2] != 0,
            nextStrikes = raw[3],
            selectedSlot = raw[4]
        )
    }

    fun sha256File(filePath: String): String? = nativeSha256File(filePath)

    fun openDecoder(
        packPath: String,
        optionalPlePath: String? = null,
        explicitPleBytes: Long = 0L,
        availableJetsamBytes: Long,
        workingSetBytes: Long,
        reserveBytes: Long = 268_435_456L,
        kvBytesPerToken: Long = 32_768L,
        requestedCtxTokens: Long = 2048L,
        thermalState: Long = 0L,
        sha256Verified: Boolean = true,
        manifestSigVerified: Boolean = true
    ): Long =
        nativeOpenDecoder(
            packPath = packPath,
            optionalPlePath = optionalPlePath,
            explicitPleBytes = explicitPleBytes,
            availableJetsamBytes = availableJetsamBytes,
            workingSetBytes = workingSetBytes,
            reserveBytes = reserveBytes,
            kvBytesPerToken = kvBytesPerToken,
            requestedCtxTokens = requestedCtxTokens,
            thermalState = thermalState,
            sha256Verified = sha256Verified,
            manifestSigVerified = manifestSigVerified
        )

    fun closeDecoder(handle: Long) = nativeCloseDecoder(handle)

    fun getDecoderStatsJson(handle: Long): String? = nativeGetDecoderStatsJson(handle)

    fun drainBackground(handle: Long): Long = nativeDrainBackground(handle)

    fun resumeForeground(handle: Long): Boolean = nativeResumeForeground(handle)

    fun summarizeDiff(handle: Long, diffText: String): String? =
        nativeSummarizeDiff(handle, diffText)
}
