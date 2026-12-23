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
}
