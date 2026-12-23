package com.openagents.psioniccode

/**
 * JNI bindings to `#authority` Coax C11 (`runtime/local/mobile/psionic-mobile-core.coax` ->
 * `libpsionic_mobile_core.so`). Strings cross JNI as exact UTF-8 byte slices so null bytes,
 * ASCII controls, and 3/4-byte UTF-8 Bidi sequences match Coax byte-for-byte.
 */
object PmcNativeBridge {
    init {
        System.loadLibrary("psionic_mobile_core")
    }

    private external fun nativeSchemaId(): ByteArray
    private external fun nativeAdmitRpc(methodUtf8: ByteArray): Boolean
    private external fun nativeAdmitSchemePath(hostUtf8: ByteArray, relPathUtf8: ByteArray): Boolean
    private external fun nativeAdmitDevOrigin(isDebug: Boolean, originUtf8: ByteArray): Boolean
    private external fun nativePingAck(seq: Long): Long
    private external fun nativeLabelIsClean(labelUtf8: ByteArray): Boolean
    private external fun nativeAdmitCandidateUrl(urlUtf8: ByteArray): Boolean
    private external fun nativeShouldReplaceWinner(
        hasCurrent: Boolean,
        curRttMs: Long,
        candAuthed: Boolean,
        candServerMatch: Boolean,
        candRttMs: Long
    ): Boolean
    private external fun nativeCanInlineApprove(isTruncated: Boolean, hasApprovalId: Boolean): Boolean
    private external fun nativeVerifyHostProof(
        routeIsRemote: Boolean,
        hasPinnedKey: Boolean,
        pinnedPk32: ByteArray,
        msgBytes: ByteArray,
        sig64: ByteArray,
        serverIdMatch: Boolean,
        proofAgeSec: Long
    ): Boolean
    private external fun nativeFuzzyScore(candidateUtf8: ByteArray, queryUtf8: ByteArray): Long
    private external fun nativeFuzzyScoreBatch(
        packedNewlineUtf8: ByteArray,
        candidateCount: Int,
        queryUtf8: ByteArray
    ): IntArray
    private external fun nativePmuSchemaId(): ByteArray
    private external fun nativePmuAdmitAssetPath(relPathUtf8: ByteArray): Boolean
    private external fun nativePmuVerifyAndAdmitManifest(
        canonicalMsg: ByteArray,
        sig64: ByteArray,
        manifestFpUtf8: ByteArray,
        hostFpUtf8: ByteArray,
        generation: Long,
        embeddedGen: Long,
        activeGen: Long,
        quarantinedGen: Long,
        pathsNewlineSepUtf8: ByteArray
    ): Boolean
    private external fun nativePmuVerifyAndAdmitManifestWithKey(
        pubkey32: ByteArray,
        canonicalMsg: ByteArray,
        sig64: ByteArray,
        manifestFpUtf8: ByteArray,
        hostFpUtf8: ByteArray,
        generation: Long,
        embeddedGen: Long,
        activeGen: Long,
        quarantinedGen: Long,
        pathsNewlineSepUtf8: ByteArray
    ): Boolean
    private external fun nativePmuSelectBootSlot(
        embeddedGen: Long,
        activeGen: Long,
        stagedGen: Long,
        stagedStrikes: Long,
        quarantinedGen: Long
    ): Long
    private external fun nativePmuShouldQuarantineStrikes(strikes: Long): Boolean
    private external fun nativePmuCanApplyLiveReload(
        voiceActive: Boolean,
        turnActive: Boolean,
        approvalPending: Boolean,
        hasUnsentDraft: Boolean
    ): Boolean
    private external fun nativeZstdDecompress(zstdBytes: ByteArray, maxOutBytes: Long): ByteArray?
    private external fun nativeEd25519PublicKey(seed32: ByteArray): ByteArray?
    private external fun nativeEd25519Sign(seed32: ByteArray, msgBytes: ByteArray): ByteArray?
    private external fun nativeVadRmsQ15(pcmI16Le: ByteArray, sampleCount: Long): Long
    private external fun nativeEchoBargeInAdmit(
        micRms: Long,
        speakerRefRms: Long,
        echoTailMs: Long,
        noiseFloorRms: Long,
        consecutiveSpeechFrames: Long
    ): Boolean
    private external fun nativeNextTtsSentenceEnd(
        textUtf8: ByteArray,
        minChars: Long,
        allowEndOfBuffer: Boolean
    ): Long

    private external fun nativeZealotExpectedZq8Sha256(): ByteArray
    private external fun nativeZealotExpectedConfigSha256(): ByteArray
    private external fun nativeZealotExpectedZbpeSha256(): ByteArray
    private external fun nativeZealotAdmitDownloadUrl(isDebug: Boolean, urlUtf8: ByteArray): Boolean
    private external fun nativeZealotAdmitBundlePins(
        zq8Sha: ByteArray,
        zq8Bytes: Long,
        cfgSha: ByteArray,
        cfgBytes: Long,
        zbpeSha: ByteArray,
        zbpeBytes: Long
    ): Boolean
    private external fun nativeZealotAdmitJetsamHeadroom(
        availBytes: Long,
        plannedDirtyBytes: Long,
        minReserveBytes: Long
    ): Boolean
    private external fun nativeZealotCombineLayer1AndZealot(l1Verdict: Int, zealotVerdict: Int): Int
    private external fun nativeZealotLoad(
        modelDirUtf8: ByteArray,
        zq8Sha: ByteArray,
        zq8Bytes: Long,
        cfgSha: ByteArray,
        cfgBytes: Long,
        zbpeSha: ByteArray,
        zbpeBytes: Long,
        availBytes: Long,
        preferredBackend: Int
    ): Double
    private external fun nativeZealotUnload()
    private external fun nativeZealotIsLoaded(): Boolean
    private external fun nativeZealotSetPreferredBackend(backend: Int)
    private external fun nativeZealotGetPreferredBackend(): Int
    private external fun nativeZealotGetThermalState(): Int
    private external fun nativeZealotBgDrainCount(): Long
    private external fun nativeZealotGpuGateOpen(): Boolean
    private external fun nativeZealotMetalAvailable(): Boolean
    private external fun nativeZealotCleanMmapBytes(): Long
    private external fun nativeZealotGpuScratchBytes(): Long
    private external fun nativeZealotActiveBackendId(): ByteArray
    private external fun nativeZealotDeviceName(): ByteArray
    private external fun nativeZealotTCalComplete(): Float
    private external fun nativeZealotTCalDestructive(): Float
    private external fun nativeZealotTCalGate(): Float
    private external fun nativeZealotSampleDirtyRssBytes(): Long
    private external fun nativeZealotSampleAvailHeadroomBytes(): Long
    private external fun nativeZealotProbeJson(reqJsonUtf8: ByteArray): ByteArray
    private external fun nativeZealotRunBenchJson(
        modelDirUtf8: ByteArray,
        zq8Sha: ByteArray,
        zq8Bytes: Long,
        cfgSha: ByteArray,
        cfgBytes: Long,
        zbpeSha: ByteArray,
        zbpeBytes: Long,
        availBytes: Long,
        runLeakDrill: Boolean,
        leakDrillOnly: Boolean
    ): ByteArray

    fun schemaId(): String = nativeSchemaId().toString(Charsets.UTF_8)
    fun pmuSchemaId(): String = nativePmuSchemaId().toString(Charsets.UTF_8)

    fun admitRpc(method: String): Boolean =
        nativeAdmitRpc(method.toByteArray(Charsets.UTF_8))

    fun admitSchemePath(host: String, relPath: String): Boolean =
        nativeAdmitSchemePath(
            host.toByteArray(Charsets.UTF_8),
            relPath.toByteArray(Charsets.UTF_8)
        )

    fun admitDevOrigin(isDebug: Boolean, origin: String): Boolean =
        nativeAdmitDevOrigin(isDebug, origin.toByteArray(Charsets.UTF_8))

    fun pingAck(seq: Long): Long = nativePingAck(seq)

    fun labelIsClean(label: String): Boolean =
        nativeLabelIsClean(label.toByteArray(Charsets.UTF_8))

    fun admitCandidateUrl(url: String): Boolean =
        nativeAdmitCandidateUrl(url.toByteArray(Charsets.UTF_8))

    fun shouldReplaceWinner(
        hasCurrent: Boolean,
        curRttMs: Long,
        candAuthed: Boolean,
        candServerMatch: Boolean,
        candRttMs: Long
    ): Boolean = nativeShouldReplaceWinner(
        hasCurrent = hasCurrent,
        curRttMs = curRttMs,
        candAuthed = candAuthed,
        candServerMatch = candServerMatch,
        candRttMs = candRttMs
    )

    fun canInlineApprove(isTruncated: Boolean, hasApprovalId: Boolean): Boolean =
        nativeCanInlineApprove(isTruncated, hasApprovalId)

    fun verifyHostProof(
        routeIsRemote: Boolean,
        hasPinnedKey: Boolean,
        pinnedPk32: ByteArray,
        msgBytes: ByteArray,
        sig64: ByteArray,
        serverIdMatch: Boolean,
        proofAgeSec: Long
    ): Boolean = nativeVerifyHostProof(
        routeIsRemote = routeIsRemote,
        hasPinnedKey = hasPinnedKey,
        pinnedPk32 = pinnedPk32,
        msgBytes = msgBytes,
        sig64 = sig64,
        serverIdMatch = serverIdMatch,
        proofAgeSec = proofAgeSec
    )

    fun fuzzyScore(candidate: String, query: String): Long =
        nativeFuzzyScore(
            candidate.toByteArray(Charsets.UTF_8),
            query.toByteArray(Charsets.UTF_8)
        )

    fun fuzzyScoreBatch(candidates: List<String>, query: String): IntArray {
        if (candidates.isEmpty()) return IntArray(0)
        val packed = candidates.joinToString("\n").toByteArray(Charsets.UTF_8)
        return nativeFuzzyScoreBatch(
            packed,
            candidates.size,
            query.toByteArray(Charsets.UTF_8)
        )
    }

    fun pmuAdmitAssetPath(relPath: String): Boolean =
        nativePmuAdmitAssetPath(relPath.toByteArray(Charsets.UTF_8))

    fun pmuVerifyAndAdmitManifest(
        canonicalMsg: ByteArray,
        sig64: ByteArray,
        manifestFp: String,
        hostFp: String,
        generation: Long,
        embeddedGen: Long,
        activeGen: Long,
        quarantinedGen: Long,
        pathsNewlineSep: String
    ): Boolean = nativePmuVerifyAndAdmitManifest(
        canonicalMsg = canonicalMsg,
        sig64 = sig64,
        manifestFpUtf8 = manifestFp.toByteArray(Charsets.UTF_8),
        hostFpUtf8 = hostFp.toByteArray(Charsets.UTF_8),
        generation = generation,
        embeddedGen = embeddedGen,
        activeGen = activeGen,
        quarantinedGen = quarantinedGen,
        pathsNewlineSepUtf8 = pathsNewlineSep.toByteArray(Charsets.UTF_8)
    )

    fun pmuVerifyAndAdmitManifestWithKey(
        pubkey32: ByteArray,
        canonicalMsg: ByteArray,
        sig64: ByteArray,
        manifestFp: String,
        hostFp: String,
        generation: Long,
        embeddedGen: Long,
        activeGen: Long,
        quarantinedGen: Long,
        pathsNewlineSep: String
    ): Boolean = nativePmuVerifyAndAdmitManifestWithKey(
        pubkey32 = pubkey32,
        canonicalMsg = canonicalMsg,
        sig64 = sig64,
        manifestFpUtf8 = manifestFp.toByteArray(Charsets.UTF_8),
        hostFpUtf8 = hostFp.toByteArray(Charsets.UTF_8),
        generation = generation,
        embeddedGen = embeddedGen,
        activeGen = activeGen,
        quarantinedGen = quarantinedGen,
        pathsNewlineSepUtf8 = pathsNewlineSep.toByteArray(Charsets.UTF_8)
    )

    fun pmuSelectBootSlot(
        embeddedGen: Long,
        activeGen: Long,
        stagedGen: Long,
        stagedStrikes: Long,
        quarantinedGen: Long
    ): Int = nativePmuSelectBootSlot(
        embeddedGen = embeddedGen,
        activeGen = activeGen,
        stagedGen = stagedGen,
        stagedStrikes = stagedStrikes,
        quarantinedGen = quarantinedGen
    ).toInt()

    fun pmuShouldQuarantineStrikes(strikes: Long): Boolean =
        nativePmuShouldQuarantineStrikes(strikes)

    fun pmuCanApplyLiveReload(
        voiceActive: Boolean,
        turnActive: Boolean,
        approvalPending: Boolean,
        hasUnsentDraft: Boolean
    ): Boolean = nativePmuCanApplyLiveReload(
        voiceActive = voiceActive,
        turnActive = turnActive,
        approvalPending = approvalPending,
        hasUnsentDraft = hasUnsentDraft
    )

    fun zstdDecompress(zstdBytes: ByteArray, maxOutBytes: Long = 64L * 1024L * 1024L): ByteArray? =
        nativeZstdDecompress(zstdBytes, maxOutBytes)

    fun ed25519PublicKey(seed32: ByteArray): ByteArray? = nativeEd25519PublicKey(seed32)

    fun ed25519Sign(seed32: ByteArray, msgBytes: ByteArray): ByteArray? =
        nativeEd25519Sign(seed32, msgBytes)

    fun vadRmsQ15(pcmI16Le: ByteArray, sampleCount: Int): Int =
        nativeVadRmsQ15(pcmI16Le, sampleCount.toLong()).toInt()

    fun echoBargeInAdmit(
        micRms: Int,
        speakerRefRms: Int,
        echoTailMs: Int,
        noiseFloorRms: Int,
        consecutiveSpeechFrames: Int
    ): Boolean = nativeEchoBargeInAdmit(
        micRms = micRms.toLong(),
        speakerRefRms = speakerRefRms.toLong(),
        echoTailMs = echoTailMs.toLong(),
        noiseFloorRms = noiseFloorRms.toLong(),
        consecutiveSpeechFrames = consecutiveSpeechFrames.toLong()
    )

    fun nextTtsSentenceEnd(
        text: String,
        minChars: Int,
        allowEndOfBuffer: Boolean
    ): Int = nativeNextTtsSentenceEnd(
        textUtf8 = text.toByteArray(Charsets.UTF_8),
        minChars = minChars.toLong(),
        allowEndOfBuffer = allowEndOfBuffer
    ).toInt()

    fun zealotExpectedZq8Sha256(): String = nativeZealotExpectedZq8Sha256().toString(Charsets.UTF_8)
    fun zealotExpectedConfigSha256(): String = nativeZealotExpectedConfigSha256().toString(Charsets.UTF_8)
    fun zealotExpectedZbpeSha256(): String = nativeZealotExpectedZbpeSha256().toString(Charsets.UTF_8)

    fun zealotAdmitDownloadUrl(isDebug: Boolean, url: String): Boolean =
        nativeZealotAdmitDownloadUrl(isDebug, url.toByteArray(Charsets.UTF_8))

    fun zealotAdmitBundlePins(
        zq8Sha: String,
        zq8Bytes: Long,
        cfgSha: String,
        cfgBytes: Long,
        zbpeSha: String,
        zbpeBytes: Long
    ): Boolean = nativeZealotAdmitBundlePins(
        zq8Sha.toByteArray(Charsets.UTF_8),
        zq8Bytes,
        cfgSha.toByteArray(Charsets.UTF_8),
        cfgBytes,
        zbpeSha.toByteArray(Charsets.UTF_8),
        zbpeBytes
    )

    fun zealotAdmitJetsamHeadroom(
        availBytes: Long,
        plannedDirtyBytes: Long,
        minReserveBytes: Long
    ): Boolean = nativeZealotAdmitJetsamHeadroom(availBytes, plannedDirtyBytes, minReserveBytes)

    fun zealotCombineLayer1AndZealot(l1Verdict: Int, zealotVerdict: Int): Int =
        nativeZealotCombineLayer1AndZealot(l1Verdict, zealotVerdict)

    fun zealotLoad(
        modelDir: String,
        zq8Sha: String,
        zq8Bytes: Long,
        cfgSha: String,
        cfgBytes: Long,
        zbpeSha: String,
        zbpeBytes: Long,
        availJetsamBytes: Long,
        preferredBackend: Int
    ): Double = nativeZealotLoad(
        modelDir.toByteArray(Charsets.UTF_8),
        zq8Sha.toByteArray(Charsets.UTF_8),
        zq8Bytes,
        cfgSha.toByteArray(Charsets.UTF_8),
        cfgBytes,
        zbpeSha.toByteArray(Charsets.UTF_8),
        zbpeBytes,
        availJetsamBytes,
        preferredBackend
    )

    fun zealotUnload() = nativeZealotUnload()
    fun zealotIsLoaded(): Boolean = nativeZealotIsLoaded()
    fun zealotSetPreferredBackend(backend: Int) = nativeZealotSetPreferredBackend(backend)
    fun zealotGetPreferredBackend(): Int = nativeZealotGetPreferredBackend()
    fun zealotGetThermalState(): Int = nativeZealotGetThermalState()
    fun zealotBgDrainCount(): Long = nativeZealotBgDrainCount()
    fun zealotGpuGateOpen(): Boolean = nativeZealotGpuGateOpen()
    fun zealotMetalAvailable(): Boolean = nativeZealotMetalAvailable()
    fun zealotCleanMmapBytes(): Long = nativeZealotCleanMmapBytes()
    fun zealotGpuScratchBytes(): Long = nativeZealotGpuScratchBytes()
    fun zealotActiveBackendId(): String = nativeZealotActiveBackendId().toString(Charsets.UTF_8)
    fun zealotDeviceName(): String = nativeZealotDeviceName().toString(Charsets.UTF_8)
    fun zealotTCalComplete(): Float = nativeZealotTCalComplete()
    fun zealotTCalDestructive(): Float = nativeZealotTCalDestructive()
    fun zealotTCalGate(): Float = nativeZealotTCalGate()
    fun zealotSampleDirtyRssBytes(): Long = nativeZealotSampleDirtyRssBytes()
    fun zealotSampleAvailHeadroomBytes(): Long = nativeZealotSampleAvailHeadroomBytes()

    fun zealotProbeJson(reqJson: String): String =
        nativeZealotProbeJson(reqJson.toByteArray(Charsets.UTF_8)).toString(Charsets.UTF_8)

    fun zealotRunBenchJson(
        modelDir: String,
        zq8Sha: String,
        zq8Bytes: Long,
        cfgSha: String,
        cfgBytes: Long,
        zbpeSha: String,
        zbpeBytes: Long,
        availJetsamBytes: Long,
        runLeakDrill: Boolean,
        leakDrillOnly: Boolean
    ): String = nativeZealotRunBenchJson(
        modelDir.toByteArray(Charsets.UTF_8),
        zq8Sha.toByteArray(Charsets.UTF_8),
        zq8Bytes,
        cfgSha.toByteArray(Charsets.UTF_8),
        cfgBytes,
        zbpeSha.toByteArray(Charsets.UTF_8),
        zbpeBytes,
        availJetsamBytes,
        runLeakDrill,
        leakDrillOnly
    ).toString(Charsets.UTF_8)
}
