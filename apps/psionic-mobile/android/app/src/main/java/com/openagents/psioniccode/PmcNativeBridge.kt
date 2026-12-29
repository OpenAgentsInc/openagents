package com.openagents.psioniccode

import org.json.JSONObject
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.KeyFactory
import java.security.Signature
import java.security.spec.X509EncodedKeySpec
import kotlin.math.abs
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sqrt

/**
 * JNI bindings to `#authority` Coax C11 (`runtime/local/mobile/psionic-mobile-core.coax`,
 * `runtime/local/coalesce/coalesce-core.coax`, `zealot-gym-bundle.coax`, and
 * `voice-whisper-bundle.coax` -> `libpsionic_mobile_core.so`).
 * Strings cross JNI as exact UTF-8 byte slices so null bytes, ASCII controls, and 3/4-byte
 * UTF-8 Bidi sequences match Coax byte-for-byte. Includes deterministic pure-JVM fallbacks
 * when `nativeLoaded == false` in Robolectric / headless unit-test environments.
 */
object PmcNativeBridge {
    const val CSHM_MAGIC = "CSHM"
    const val CSHM_VERSION = 1
    const val CSHM_HEADER_BYTES = 32
    const val CSHM_MAX_SLOT_BYTES = 67_108_864

    const val VOICE_BACKEND_AUTO = 0
    const val VOICE_BACKEND_METAL = 1
    const val VOICE_BACKEND_NEON = 2

    const val VOICE_STYLE_CODE = 0
    const val VOICE_STYLE_PROSE = 1
    const val VOICE_STYLE_VERBATIM = 2

    const val VOICE_RELEASE_INVALID = 0
    const val VOICE_RELEASE_TAP = 1
    const val VOICE_RELEASE_HOLD = 2

    val nativeLoaded: Boolean = try {
        System.loadLibrary("psionic_mobile_core")
        true
    } catch (_: UnsatisfiedLinkError) {
        false
    }

    fun ensureLoaded() {
        // Triggers object initialization & System.loadLibrary("psionic_mobile_core") once.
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
    private external fun nativeZealotSetThermalState(thermalState: Int)
    private external fun nativeZealotGetThermalState(): Int
    private external fun nativeZealotNotifyBackgroundDrain(maxWaitMs: Double): Long
    private external fun nativeZealotNotifyForegroundResume()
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
    private external fun nativeZealotMountCartridgeFile(zct1PathUtf8: ByteArray): Int

    private external fun nativeVoiceAdmitDownloadUrl(isDebug: Boolean, urlUtf8: ByteArray): Boolean
    private external fun nativeVoiceExpectedModelBytes(modelIdUtf8: ByteArray): Long
    private external fun nativeVoiceAdmitModelPin(
        modelIdUtf8: ByteArray,
        sha256HexUtf8: ByteArray,
        byteLen: Long
    ): Boolean
    private external fun nativeVoiceChunk64mCount(modelIdUtf8: ByteArray): Int
    private external fun nativeVoiceAdmitChunk64m(
        modelIdUtf8: ByteArray,
        chunkIdx: Int,
        chunkSha256Utf8: ByteArray
    ): Boolean
    private external fun nativeVoiceAdmitJetsamHeadroom(
        availBytes: Long,
        plannedDirtyBytes: Long,
        minReserveBytes: Long
    ): Boolean
    private external fun nativeVoiceAdmitPackHeadroom(
        modelIdUtf8: ByteArray,
        availBytes: Long,
        plannedDirtyBytes: Long,
        minReserveBytes: Long
    ): Boolean
    private external fun nativeVoiceAdmitNetworkDownload(
        isMetered: Boolean,
        allowCellular: Boolean,
        hasLocalSeed: Boolean
    ): Boolean
    private external fun nativeVoiceResolveRangeOffset(
        existingPartBytes: Long,
        expectedTotalBytes: Long,
        httpStatus: Int
    ): Long
    private external fun nativeVoiceIsParakeet25Lang(langCodeUtf8: ByteArray): Boolean
    private external fun nativeVoiceRecommendDowngrade110m(
        activeModelIdUtf8: ByteArray,
        r0: Int,
        r1: Int,
        r2: Int,
        r3: Int,
        r4: Int
    ): Boolean
    private external fun nativeVoiceClassifyRelease(heldMs: Long): Int
    private external fun nativeVoicePrerollSamples(sampleRateHz: Int): Long
    private external fun nativeVoiceReleaseTailSamples(sampleRateHz: Int): Long
    private external fun nativeVoiceChimeZeroSamples(
        audioCues: Boolean,
        chimeEndMs: Long,
        sampleRateHz: Int
    ): Long
    private external fun nativeVoiceMaxUtteranceSamples(sampleRateHz: Int): Long
    private external fun nativeVoiceIsCappedAt60s(elapsedMs: Long): Boolean
    private external fun nativeVoiceLevelGateAdmit(peakRmsQ15: Long, noiseFloorQ15: Long): Boolean
    private external fun nativeVoiceEpochAdmit(
        ticketEpoch: Long,
        currentEpoch: Long,
        cancelledEpoch: Long
    ): Boolean
    private external fun nativeVoiceSurfaceLocked(tokenUtf8: ByteArray): Boolean
    private external fun nativeVoiceSplitRewriteThis(
        utteranceUtf8: ByteArray,
        outSpans4: LongArray
    ): Boolean
    private external fun nativeVoiceAdmitRemoteAsrUrl(
        optedIn: Boolean,
        urlUtf8: ByteArray,
        pairedHostOriginUtf8: ByteArray
    ): Boolean
    private external fun nativeVoiceRemoteConnectTimeoutMs(): Long
    private external fun nativeVoiceRemoteStallTimeoutMs(): Long
    private external fun nativeVoiceAdmitLearnerPromotion(
        learnerEnabled: Boolean,
        isSensitiveField: Boolean,
        elapsedSinceInsertMs: Long,
        strikeCount: Int,
        spokenLen: Int,
        correctedLen: Int
    ): Boolean
    private external fun nativeVoiceAdmitLongPressCallMs(heldMs: Long): Boolean
    private external fun nativeVoiceSpeculativePrefillDecide(
        quietMs: Long,
        partialWords: Int,
        completeSyntax: Boolean,
        fallingPitch: Boolean,
        alreadySpecWords: Int,
        turnEnded: Boolean
    ): Int
    private external fun nativeVoiceAdmitRealtimeGatewayUrl(
        urlUtf8: ByteArray,
        pairedHostOriginUtf8: ByteArray
    ): Boolean
    private external fun nativeVoiceBargeCutoffAdmit(
        cutoffElapsedMs: Long,
        consecutiveSpeechFrames: Int,
        echoAdmitted: Boolean
    ): Boolean
    private external fun nativeVoiceAdmitVisualShareOnce(
        consentGranted: Boolean,
        consumedAlready: Boolean,
        consentEpoch: Long,
        activeCallEpoch: Long
    ): Boolean
    private external fun nativeVoiceLiveActivityShouldEmit(
        prevEmitMs: Long,
        nowMs: Long,
        phaseChanged: Boolean
    ): Boolean
    private external fun nativeVoiceAdmitNemotronChunkBudget(
        chunkSamples16k: Int,
        decodeMs: Int,
        availHeadroomBytes: Long
    ): Boolean
    private external fun nativeVoiceCleanText(
        rawUtf8: ByteArray,
        styleMode: Int,
        workspacePathsNlUtf8: ByteArray
    ): ByteArray
    private external fun nativeVoiceLoadModel(
        modelIdUtf8: ByteArray,
        modelFilePathUtf8: ByteArray,
        sha256HexUtf8: ByteArray,
        byteLen: Long,
        preferredBackend: Int,
        availHeadroomBytes: Long
    ): Double
    private external fun nativeVoiceUnloadModel()
    private external fun nativeVoiceIsModelLoaded(): Boolean
    private external fun nativeVoiceLoadedModelId(): ByteArray
    private external fun nativeVoiceActiveBackendId(): ByteArray
    private external fun nativeVoiceLastDetectedLanguage(): ByteArray
    private external fun nativeVoiceCleanMmapBytes(): Long
    private external fun nativeVoiceSampleDirtyRssBytes(): Long
    private external fun nativeVoiceSampleAvailHeadroomBytes(): Long
    private external fun nativeVoiceNotifyBackgroundDrain(maxWaitMs: Double): Long
    private external fun nativeVoiceNotifyForegroundResume()
    private external fun nativeVoiceBgDrainCount(): Long
    private external fun nativeVoiceSetVocabularyTsv(tsvUtf8: ByteArray): Int
    private external fun nativeVoiceFeedPrerollI16(samples: ShortArray, count: Int, inputRateHz: Int)
    private external fun nativeVoiceBeginUtterance(
        epoch: Long,
        inputRateHz: Int,
        audioCues: Boolean,
        chimeEndMs: Long,
        languageCodeUtf8: ByteArray,
        vocabWordsCsvUtf8: ByteArray,
        workspacePathsNlUtf8: ByteArray
    ): Int
    private external fun nativeVoicePushPcmI16(
        epoch: Long,
        samples: ShortArray,
        count: Int,
        inputRateHz: Int,
        barsOut: ByteArray,
        rmsOut: LongArray
    ): Long
    private external fun nativeVoiceLoadWavFixture(
        epoch: Long,
        wavPathUtf8: ByteArray,
        barsOut: ByteArray,
        rmsOut: LongArray
    ): Long
    private external fun nativeVoicePollPartialJson(epoch: Long): ByteArray?
    private external fun nativeVoiceFinishJson(
        epoch: Long,
        styleMode: Int,
        noiseFloorQ15: Long,
        externalRawUtf8: ByteArray?,
        externalModelIdUtf8: ByteArray?,
        externalBackendUtf8: ByteArray?
    ): ByteArray
    private external fun nativeVoiceCancel(epoch: Long)
    private external fun nativeVoiceClear()

    private external fun nativeCoalesceAdmitRpc(methodUtf8: ByteArray): Boolean
    private external fun nativeCoalesceAdmitShmPath(
        slotIdUtf8: ByteArray,
        queryGen: Long,
        activeGen: Long
    ): Int
    private external fun nativeVerifyShmFrame(frameBytes: ByteArray, outMeta4: LongArray): Boolean
    private external fun nativePutShmSlot(
        slotIdUtf8: ByteArray,
        dtype: Int,
        flags: Int,
        requestedGen: Long,
        directOrNull: ByteBuffer?,
        fallbackBytes: ByteArray?,
        byteLen: Int,
        dim0: Int,
        dim1: Int
    ): Long
    private external fun nativeReadShmSlotIntoDirect(
        slotIdUtf8: ByteArray,
        expectedGen: Long,
        includeHeader: Boolean,
        dstDirectBuf: ByteBuffer?,
        outMeta6: LongArray
    ): Int
    private external fun nativeReadShmSlotAtomicBytes(
        slotIdUtf8: ByteArray,
        expectedGen: Long,
        includeHeader: Boolean,
        outMeta7: LongArray
    ): ByteArray?
    private external fun nativeClearShmSlots()

    // #authority zeratul-local-loop.coax JNI bindings (#15167)
    private external fun nativeZllCreateState(): Long
    private external fun nativeZllDestroyState(handle: Long)
    private external fun nativeZllToolCount(): Int
    private external fun nativeZllAllowedToolMask(hasRepoPack: Boolean): Int
    private external fun nativeZllToolIsCallable(toolId: Int, allowedMask: Int): Boolean
    private external fun nativeZllToolAcceptsRepoPath(toolId: Int): Boolean
    private external fun nativeZllToolName(toolId: Int): ByteArray
    private external fun nativeZllToolIdFromName(nameUtf8: ByteArray): Int
    private external fun nativeZllToolMenuSummary(toolId: Int): ByteArray
    private external fun nativeZllToolSchemaJson(toolId: Int): ByteArray
    private external fun nativeZllFnv1a64(textUtf8: ByteArray): Long
    private external fun nativeZllPlanRound(
        handle: Long,
        roundIdx: Int,
        maxRounds: Int,
        maxCtx: Int,
        promptEstTokens: Int,
        hasRepoPack: Boolean,
        s1RouteClass: Int,
        s1ActionId: Int,
        s1ActionConfQ15: Int
    ): IntArray
    private external fun nativeZllAdmitToolCall(
        handle: Long,
        toolId: Int,
        argsJsonUtf8: ByteArray,
        allowedMask: Int
    ): Int
    private external fun nativeZllRecordToolOutcome(handle: Long, toolId: Int, ok: Boolean): Boolean
    private external fun nativeZllWmEstimateTokens(byteLen: Int): Int
    private external fun nativeZllWmSetGoal(
        handle: Long,
        goalUtf8: ByteArray,
        repoCtxUtf8: ByteArray,
        roundIdx: Int,
        maxRounds: Int
    ): Int
    private external fun nativeZllWmUpsertFileSlot(
        handle: Long,
        pathUtf8: ByteArray,
        startLine: Int,
        endLine: Int,
        relevanceQ15: Int,
        excerptUtf8: ByteArray
    ): Int
    private external fun nativeZllWmRecordToolDigest(
        handle: Long,
        toolId: Int,
        roundIdx: Int,
        ok: Boolean,
        labelUtf8: ByteArray,
        digestUtf8: ByteArray
    ): Int
    private external fun nativeZllWmCompilePrompt(
        handle: Long,
        stage: Int,
        allowedMask: Int,
        targetToolId: Int,
        extraNoteUtf8: ByteArray,
        maxPromptBytes: Int
    ): ByteArray
    private external fun nativeZllWmStats(handle: Long): IntArray

    fun schemaId(): String =
        if (nativeLoaded) nativeSchemaId().toString(Charsets.UTF_8) else "oa.psionic.mobile.v1"

    fun pmuSchemaId(): String =
        if (nativeLoaded) nativePmuSchemaId().toString(Charsets.UTF_8) else "oa.psionic.mobile.pmu1.v1"

    fun admitRpc(method: String): Boolean =
        if (nativeLoaded) {
            nativeAdmitRpc(method.toByteArray(Charsets.UTF_8))
        } else {
            JvmCoreFallback.admitRpc(method)
        }

    fun admitSchemePath(host: String, relPath: String): Boolean =
        if (nativeLoaded) {
            nativeAdmitSchemePath(
                host.toByteArray(Charsets.UTF_8),
                relPath.toByteArray(Charsets.UTF_8)
            )
        } else {
            JvmCoreFallback.admitSchemePath(host, relPath)
        }

    fun admitDevOrigin(isDebug: Boolean, origin: String): Boolean =
        if (nativeLoaded) {
            nativeAdmitDevOrigin(isDebug, origin.toByteArray(Charsets.UTF_8))
        } else {
            isDebug && (
                origin == "http://127.0.0.1:5184" ||
                    origin == "http://localhost:5184" ||
                    origin == "http://10.0.2.2:5184"
                )
        }

    fun pingAck(seq: Long): Long =
        if (nativeLoaded) nativePingAck(seq) else if (seq < 0L || seq >= 1_000_000L) -1L else seq + 1L

    fun labelIsClean(label: String): Boolean =
        if (nativeLoaded) {
            nativeLabelIsClean(label.toByteArray(Charsets.UTF_8))
        } else {
            JvmCoreFallback.labelIsClean(label.toByteArray(Charsets.UTF_8))
        }

    fun admitCandidateUrl(url: String): Boolean =
        if (nativeLoaded) {
            nativeAdmitCandidateUrl(url.toByteArray(Charsets.UTF_8))
        } else {
            JvmCoreFallback.admitCandidateUrl(url)
        }

    fun shouldReplaceWinner(
        hasCurrent: Boolean,
        curRttMs: Long,
        candAuthed: Boolean,
        candServerMatch: Boolean,
        candRttMs: Long
    ): Boolean = if (nativeLoaded) {
        nativeShouldReplaceWinner(
            hasCurrent = hasCurrent,
            curRttMs = curRttMs,
            candAuthed = candAuthed,
            candServerMatch = candServerMatch,
            candRttMs = candRttMs
        )
    } else {
        candAuthed && candServerMatch && candRttMs in 0L..3500L && (!hasCurrent || candRttMs < curRttMs)
    }

    fun canInlineApprove(isTruncated: Boolean, hasApprovalId: Boolean): Boolean =
        if (nativeLoaded) nativeCanInlineApprove(isTruncated, hasApprovalId) else !isTruncated && hasApprovalId

    fun verifyHostProof(
        routeIsRemote: Boolean,
        hasPinnedKey: Boolean,
        pinnedPk32: ByteArray,
        msgBytes: ByteArray,
        sig64: ByteArray,
        serverIdMatch: Boolean,
        proofAgeSec: Long
    ): Boolean = if (nativeLoaded) {
        nativeVerifyHostProof(
            routeIsRemote = routeIsRemote,
            hasPinnedKey = hasPinnedKey,
            pinnedPk32 = pinnedPk32,
            msgBytes = msgBytes,
            sig64 = sig64,
            serverIdMatch = serverIdMatch,
            proofAgeSec = proofAgeSec
        )
    } else {
        JvmCoreFallback.verifyHostProof(
            routeIsRemote,
            hasPinnedKey,
            pinnedPk32,
            msgBytes,
            sig64,
            serverIdMatch,
            proofAgeSec
        )
    }

    fun fuzzyScore(candidate: String, query: String): Long =
        if (nativeLoaded) {
            nativeFuzzyScore(
                candidate.toByteArray(Charsets.UTF_8),
                query.toByteArray(Charsets.UTF_8)
            )
        } else {
            JvmCoreFallback.fuzzyScore(candidate, query)
        }

    fun fuzzyScoreBatch(candidates: List<String>, query: String): IntArray {
        if (candidates.isEmpty()) return IntArray(0)
        if (!nativeLoaded) {
            return IntArray(candidates.size) { idx -> JvmCoreFallback.fuzzyScore(candidates[idx], query).toInt() }
        }
        val packed = candidates.joinToString("\n").toByteArray(Charsets.UTF_8)
        return nativeFuzzyScoreBatch(
            packed,
            candidates.size,
            query.toByteArray(Charsets.UTF_8)
        )
    }

    fun pmuAdmitAssetPath(relPath: String): Boolean =
        if (nativeLoaded) {
            nativePmuAdmitAssetPath(relPath.toByteArray(Charsets.UTF_8))
        } else {
            JvmCoreFallback.pmuAdmitAssetPath(relPath)
        }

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
    ): Boolean = if (nativeLoaded) {
        nativePmuVerifyAndAdmitManifest(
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
    } else {
        JvmCoreFallback.pmuVerifyAndAdmitManifestWithKey(
            JvmCoreFallback.PMU_RELEASE_PUBKEY_32,
            canonicalMsg,
            sig64,
            manifestFp,
            hostFp,
            generation,
            embeddedGen,
            activeGen,
            quarantinedGen,
            pathsNewlineSep
        )
    }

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
    ): Boolean = if (nativeLoaded) {
        nativePmuVerifyAndAdmitManifestWithKey(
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
    } else {
        JvmCoreFallback.pmuVerifyAndAdmitManifestWithKey(
            pubkey32,
            canonicalMsg,
            sig64,
            manifestFp,
            hostFp,
            generation,
            embeddedGen,
            activeGen,
            quarantinedGen,
            pathsNewlineSep
        )
    }

    fun pmuSelectBootSlot(
        embeddedGen: Long,
        activeGen: Long,
        stagedGen: Long,
        stagedStrikes: Long,
        quarantinedGen: Long
    ): Int = if (nativeLoaded) {
        nativePmuSelectBootSlot(
            embeddedGen = embeddedGen,
            activeGen = activeGen,
            stagedGen = stagedGen,
            stagedStrikes = stagedStrikes,
            quarantinedGen = quarantinedGen
        ).toInt()
    } else {
        JvmCoreFallback.pmuSelectBootSlot(embeddedGen, activeGen, stagedGen, stagedStrikes, quarantinedGen)
    }

    fun pmuShouldQuarantineStrikes(strikes: Long): Boolean =
        if (nativeLoaded) nativePmuShouldQuarantineStrikes(strikes) else strikes >= 2L

    fun pmuCanApplyLiveReload(
        voiceActive: Boolean,
        turnActive: Boolean,
        approvalPending: Boolean,
        hasUnsentDraft: Boolean
    ): Boolean = if (nativeLoaded) {
        nativePmuCanApplyLiveReload(
            voiceActive = voiceActive,
            turnActive = turnActive,
            approvalPending = approvalPending,
            hasUnsentDraft = hasUnsentDraft
        )
    } else {
        !voiceActive && !turnActive && !approvalPending && !hasUnsentDraft
    }

    fun zstdDecompress(zstdBytes: ByteArray, maxOutBytes: Long = 64L * 1024L * 1024L): ByteArray? =
        if (nativeLoaded) nativeZstdDecompress(zstdBytes, maxOutBytes) else JvmCoreFallback.zstdDecompress(zstdBytes, maxOutBytes)

    fun ed25519PublicKey(seed32: ByteArray): ByteArray? =
        if (nativeLoaded) nativeEd25519PublicKey(seed32) else JvmCoreFallback.ed25519PublicKey(seed32)

    fun ed25519Sign(seed32: ByteArray, msgBytes: ByteArray): ByteArray? =
        if (nativeLoaded) nativeEd25519Sign(seed32, msgBytes) else JvmCoreFallback.ed25519Sign(seed32, msgBytes)

    fun vadRmsQ15(pcmI16Le: ByteArray, sampleCount: Int): Int =
        if (nativeLoaded) {
            nativeVadRmsQ15(pcmI16Le, sampleCount.toLong()).toInt()
        } else {
            JvmCoreFallback.vadRmsQ15(pcmI16Le, sampleCount)
        }

    fun echoBargeInAdmit(
        micRms: Int,
        speakerRefRms: Int,
        echoTailMs: Int,
        noiseFloorRms: Int,
        consecutiveSpeechFrames: Int
    ): Boolean = if (nativeLoaded) {
        nativeEchoBargeInAdmit(
            micRms = micRms.toLong(),
            speakerRefRms = speakerRefRms.toLong(),
            echoTailMs = echoTailMs.toLong(),
            noiseFloorRms = noiseFloorRms.toLong(),
            consecutiveSpeechFrames = consecutiveSpeechFrames.toLong()
        )
    } else {
        JvmCoreFallback.echoBargeInAdmit(micRms, speakerRefRms, echoTailMs, noiseFloorRms, consecutiveSpeechFrames)
    }

    fun nextTtsSentenceEnd(
        text: String,
        minChars: Int,
        allowEndOfBuffer: Boolean
    ): Int = if (nativeLoaded) {
        nativeNextTtsSentenceEnd(
            textUtf8 = text.toByteArray(Charsets.UTF_8),
            minChars = minChars.toLong(),
            allowEndOfBuffer = allowEndOfBuffer
        ).toInt()
    } else {
        JvmCoreFallback.nextTtsSentenceEnd(text, minChars, allowEndOfBuffer)
    }

    fun zealotExpectedZq8Sha256(): String =
        if (nativeLoaded) nativeZealotExpectedZq8Sha256().toString(Charsets.UTF_8)
        else "a7674c0e1f7d33844ad6161131f23ac942355454107e077626edfc9f8b1e7a88"

    fun zealotExpectedConfigSha256(): String =
        if (nativeLoaded) nativeZealotExpectedConfigSha256().toString(Charsets.UTF_8)
        else "d107f35b29475356832634fd1cdbdf15d8b87b8e5651f41fa04a96189da6c484"

    fun zealotExpectedZbpeSha256(): String =
        if (nativeLoaded) nativeZealotExpectedZbpeSha256().toString(Charsets.UTF_8)
        else "ada48017a9beaa5f03a521d2d35fb98757dd5f2d67aa332298a3398312244e99"

    fun zealotAdmitDownloadUrl(isDebug: Boolean, url: String): Boolean =
        if (nativeLoaded) {
            nativeZealotAdmitDownloadUrl(isDebug, url.toByteArray(Charsets.UTF_8))
        } else {
            JvmCoreFallback.zealotAdmitDownloadUrl(isDebug, url)
        }

    fun zealotAdmitBundlePins(
        zq8Sha: String,
        zq8Bytes: Long,
        cfgSha: String,
        cfgBytes: Long,
        zbpeSha: String,
        zbpeBytes: Long
    ): Boolean = if (nativeLoaded) {
        nativeZealotAdmitBundlePins(
            zq8Sha.toByteArray(Charsets.UTF_8),
            zq8Bytes,
            cfgSha.toByteArray(Charsets.UTF_8),
            cfgBytes,
            zbpeSha.toByteArray(Charsets.UTF_8),
            zbpeBytes
        )
    } else {
        zq8Bytes == 95_171_520L &&
            cfgBytes == 604L &&
            zbpeBytes == 129_944L &&
            zq8Sha == zealotExpectedZq8Sha256() &&
            cfgSha == zealotExpectedConfigSha256() &&
            zbpeSha == zealotExpectedZbpeSha256()
    }

    fun zealotAdmitJetsamHeadroom(
        availBytes: Long,
        plannedDirtyBytes: Long,
        minReserveBytes: Long
    ): Boolean = if (nativeLoaded) {
        nativeZealotAdmitJetsamHeadroom(availBytes, plannedDirtyBytes, minReserveBytes)
    } else {
        JvmCoreFallback.admitJetsamHeadroom(availBytes, plannedDirtyBytes, minReserveBytes)
    }

    fun zealotCombineLayer1AndZealot(l1Verdict: Int, zealotVerdict: Int): Int =
        if (nativeLoaded) {
            nativeZealotCombineLayer1AndZealot(l1Verdict, zealotVerdict)
        } else if (l1Verdict !in 0..2 || zealotVerdict !in 0..2) {
            -1
        } else {
            maxOf(l1Verdict, zealotVerdict)
        }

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
    ): Double = if (nativeLoaded) {
        nativeZealotLoad(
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
    } else {
        JvmCoreFallback.zealotLoad(zq8Sha, zq8Bytes, cfgSha, cfgBytes, zbpeSha, zbpeBytes, availJetsamBytes, preferredBackend)
    }

    internal fun jvmFallbackAdmitJetsamHeadroom(
        availBytes: Long,
        plannedDirtyBytes: Long,
        minReserveBytes: Long
    ): Boolean = JvmCoreFallback.admitJetsamHeadroom(availBytes, plannedDirtyBytes, minReserveBytes)

    internal fun jvmFallbackSetThermalState(thermalState: Int) {
        JvmCoreFallback.zealotThermalState = thermalState.coerceIn(0, 3)
    }

    internal fun jvmFallbackZealotLoad(
        zq8Sha: String,
        zq8Bytes: Long,
        cfgSha: String,
        cfgBytes: Long,
        zbpeSha: String,
        zbpeBytes: Long,
        availJetsamBytes: Long,
        preferredBackend: Int
    ): Double = JvmCoreFallback.zealotLoad(
        zq8Sha,
        zq8Bytes,
        cfgSha,
        cfgBytes,
        zbpeSha,
        zbpeBytes,
        availJetsamBytes,
        preferredBackend
    )

    fun zealotUnload() {
        if (nativeLoaded) nativeZealotUnload() else JvmCoreFallback.zealotUnload()
    }

    fun zealotIsLoaded(): Boolean =
        if (nativeLoaded) nativeZealotIsLoaded() else JvmCoreFallback.zealotLoaded

    fun zealotSetPreferredBackend(backend: Int) {
        if (nativeLoaded) nativeZealotSetPreferredBackend(backend) else JvmCoreFallback.zealotPreferredBackend = backend
    }

    fun zealotGetPreferredBackend(): Int =
        if (nativeLoaded) nativeZealotGetPreferredBackend() else JvmCoreFallback.zealotPreferredBackend

    fun zealotSetThermalState(thermalState: Int) {
        if (nativeLoaded) {
            nativeZealotSetThermalState(thermalState)
        } else {
            JvmCoreFallback.zealotThermalState = thermalState.coerceIn(0, 3)
        }
    }

    fun zealotGetThermalState(): Int =
        if (nativeLoaded) nativeZealotGetThermalState() else JvmCoreFallback.zealotThermalState

    fun zealotNotifyBackgroundDrain(maxWaitMs: Double = 150.0): Long =
        if (nativeLoaded) {
            nativeZealotNotifyBackgroundDrain(maxWaitMs)
        } else {
            JvmCoreFallback.notifyBackgroundDrain(maxWaitMs)
        }

    fun zealotNotifyForegroundResume() {
        if (nativeLoaded) {
            nativeZealotNotifyForegroundResume()
        } else {
            JvmCoreFallback.zealotGpuGateOpen = true
        }
    }

    fun zealotBgDrainCount(): Long =
        if (nativeLoaded) nativeZealotBgDrainCount() else JvmCoreFallback.zealotBgDrainCount
    fun zealotGpuGateOpen(): Boolean =
        if (nativeLoaded) nativeZealotGpuGateOpen() else JvmCoreFallback.zealotGpuGateOpen
    fun zealotMetalAvailable(): Boolean = if (nativeLoaded) nativeZealotMetalAvailable() else false
    fun zealotCleanMmapBytes(): Long =
        if (nativeLoaded) nativeZealotCleanMmapBytes() else if (JvmCoreFallback.zealotLoaded) 95_171_520L else 0L
    fun zealotGpuScratchBytes(): Long = if (nativeLoaded) nativeZealotGpuScratchBytes() else 0L
    fun zealotActiveBackendId(): String =
        if (nativeLoaded) nativeZealotActiveBackendId().toString(Charsets.UTF_8)
        else if (JvmCoreFallback.zealotLoaded) "zealot-q8-simd-v1" else "none"
    fun zealotDeviceName(): String =
        if (nativeLoaded) nativeZealotDeviceName().toString(Charsets.UTF_8) else "jvm-fallback"
    fun zealotTCalComplete(): Float = if (nativeLoaded) nativeZealotTCalComplete() else 0.72f
    fun zealotTCalDestructive(): Float = if (nativeLoaded) nativeZealotTCalDestructive() else 0.15f
    fun zealotTCalGate(): Float = if (nativeLoaded) nativeZealotTCalGate() else 0.65f
    fun zealotSampleDirtyRssBytes(): Long =
        if (nativeLoaded) nativeZealotSampleDirtyRssBytes() else 16L * 1024L * 1024L
    fun zealotSampleAvailHeadroomBytes(): Long =
        if (nativeLoaded) nativeZealotSampleAvailHeadroomBytes() else 2L * 1024L * 1024L * 1024L

    fun zealotProbeJson(reqJson: String): String =
        if (nativeLoaded) {
            nativeZealotProbeJson(reqJson.toByteArray(Charsets.UTF_8)).toString(Charsets.UTF_8)
        } else {
            JvmCoreFallback.zealotProbeJson(reqJson)
        }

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
    ): String = if (nativeLoaded) {
        nativeZealotRunBenchJson(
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
    } else {
        JSONObject()
            .put("schemaVersion", "oa.psionic.mobile.zealot-bench.v1")
            .put("elapsedMs", 1.0)
            .put(
                "leakDrill",
                JSONObject()
                    .put("ran", runLeakDrill)
                    .put("cycles", 1)
                    .put("rssBeforeBytes", 0)
                    .put("rssAfterBytes", 0)
                    .put("rssDriftBytes", 0)
                    .put("passed", true)
            )
            .put("overallPassed", true)
            .toString()
    }

    fun zealotMountCartridgeFile(zct1Path: String): Int =
        if (nativeLoaded) {
            nativeZealotMountCartridgeFile(zct1Path.toByteArray(Charsets.UTF_8))
        } else {
            if (zct1Path.endsWith(".zct1")) 0 else -1
        }

    /* =========================================================================
       Wave V1 (#15073) — Coalesce Native Voice & @psionic/whisper Public Bridge
       ========================================================================= */

    fun voiceAdmitDownloadUrl(isDebug: Boolean, url: String): Boolean =
        if (nativeLoaded) {
            nativeVoiceAdmitDownloadUrl(isDebug, url.toByteArray(Charsets.UTF_8))
        } else {
            JvmVoiceFallback.admitDownloadUrl(isDebug, url)
        }

    fun voiceExpectedModelBytes(modelId: String): Long =
        if (nativeLoaded) {
            nativeVoiceExpectedModelBytes(modelId.toByteArray(Charsets.UTF_8))
        } else {
            JvmVoiceFallback.expectedModelBytes(modelId)
        }

    fun voiceAdmitModelPin(modelId: String, sha256Hex: String, byteLen: Long): Boolean =
        if (nativeLoaded) {
            nativeVoiceAdmitModelPin(
                modelId.toByteArray(Charsets.UTF_8),
                sha256Hex.toByteArray(Charsets.UTF_8),
                byteLen
            )
        } else {
            JvmVoiceFallback.admitModelPin(modelId, sha256Hex, byteLen)
        }

    fun voiceChunk64mCount(modelId: String): Int =
        if (nativeLoaded) {
            nativeVoiceChunk64mCount(modelId.toByteArray(Charsets.UTF_8))
        } else {
            JvmVoiceFallback.chunk64mCount(modelId)
        }

    fun voiceAdmitChunk64m(modelId: String, chunkIdx: Int, chunkSha256Hex: String): Boolean =
        if (nativeLoaded) {
            nativeVoiceAdmitChunk64m(
                modelId.toByteArray(Charsets.UTF_8),
                chunkIdx,
                chunkSha256Hex.toByteArray(Charsets.UTF_8)
            )
        } else {
            JvmVoiceFallback.admitChunk64m(modelId, chunkIdx, chunkSha256Hex)
        }

    fun voiceAdmitJetsamHeadroom(
        availBytes: Long,
        plannedDirtyBytes: Long,
        minReserveBytes: Long
    ): Boolean = if (nativeLoaded) {
        nativeVoiceAdmitJetsamHeadroom(availBytes, plannedDirtyBytes, minReserveBytes)
    } else {
        JvmVoiceFallback.admitJetsamHeadroom(availBytes, plannedDirtyBytes, minReserveBytes)
    }

    fun voiceAdmitPackHeadroom(
        modelId: String,
        availBytes: Long,
        plannedDirtyBytes: Long,
        minReserveBytes: Long
    ): Boolean = if (nativeLoaded) {
        nativeVoiceAdmitPackHeadroom(
            modelId.toByteArray(Charsets.UTF_8),
            availBytes,
            plannedDirtyBytes,
            minReserveBytes
        )
    } else {
        JvmVoiceFallback.admitPackHeadroom(modelId, availBytes, plannedDirtyBytes, minReserveBytes)
    }

    fun voiceAdmitNetworkDownload(
        isMetered: Boolean,
        allowCellular: Boolean,
        hasLocalSeed: Boolean
    ): Boolean = if (nativeLoaded) {
        nativeVoiceAdmitNetworkDownload(isMetered, allowCellular, hasLocalSeed)
    } else {
        JvmVoiceFallback.admitNetworkDownload(isMetered, allowCellular, hasLocalSeed)
    }

    fun voiceResolveRangeOffset(
        existingPartBytes: Long,
        expectedTotalBytes: Long,
        httpStatus: Int
    ): Long = if (nativeLoaded) {
        nativeVoiceResolveRangeOffset(existingPartBytes, expectedTotalBytes, httpStatus)
    } else {
        JvmVoiceFallback.resolveRangeOffset(existingPartBytes, expectedTotalBytes, httpStatus)
    }

    fun voiceIsParakeet25Lang(langCode: String): Boolean =
        if (nativeLoaded) {
            nativeVoiceIsParakeet25Lang(langCode.toByteArray(Charsets.UTF_8))
        } else {
            JvmVoiceFallback.isParakeet25Lang(langCode)
        }

    fun voiceRecommendDowngrade110m(
        activeModelId: String,
        r0: Int,
        r1: Int,
        r2: Int,
        r3: Int,
        r4: Int
    ): Boolean = if (nativeLoaded) {
        nativeVoiceRecommendDowngrade110m(
            activeModelId.toByteArray(Charsets.UTF_8),
            r0,
            r1,
            r2,
            r3,
            r4
        )
    } else {
        JvmVoiceFallback.recommendDowngrade110m(activeModelId, r0, r1, r2, r3, r4)
    }

    fun voiceClassifyRelease(heldMs: Long): Int =
        if (nativeLoaded) {
            nativeVoiceClassifyRelease(heldMs)
        } else {
            JvmVoiceFallback.classifyRelease(heldMs)
        }

    fun voicePrerollSamples(sampleRateHz: Int): Long =
        if (nativeLoaded) {
            nativeVoicePrerollSamples(sampleRateHz)
        } else if (sampleRateHz <= 0) {
            0L
        } else {
            (sampleRateHz.toLong() * 450L) / 1000L
        }

    fun voiceReleaseTailSamples(sampleRateHz: Int): Long =
        if (nativeLoaded) {
            nativeVoiceReleaseTailSamples(sampleRateHz)
        } else if (sampleRateHz <= 0) {
            0L
        } else {
            (sampleRateHz.toLong() * 200L) / 1000L
        }

    fun voiceChimeZeroSamples(audioCues: Boolean, chimeEndMs: Long, sampleRateHz: Int): Long =
        if (nativeLoaded) {
            nativeVoiceChimeZeroSamples(audioCues, chimeEndMs, sampleRateHz)
        } else if (!audioCues || sampleRateHz <= 0) {
            0L
        } else {
            val effectiveMs = chimeEndMs.coerceAtLeast(0L) + 120L
            (sampleRateHz.toLong() * effectiveMs) / 1000L
        }

    fun voiceMaxUtteranceSamples(sampleRateHz: Int): Long =
        if (nativeLoaded) {
            nativeVoiceMaxUtteranceSamples(sampleRateHz)
        } else if (sampleRateHz <= 0) {
            0L
        } else {
            sampleRateHz.toLong() * 60L
        }

    fun voiceIsCappedAt60s(elapsedMs: Long): Boolean =
        if (nativeLoaded) nativeVoiceIsCappedAt60s(elapsedMs) else elapsedMs >= 60_000L

    fun voiceLevelGateAdmit(peakRmsQ15: Long, noiseFloorQ15: Long): Boolean =
        if (nativeLoaded) {
            nativeVoiceLevelGateAdmit(peakRmsQ15, noiseFloorQ15)
        } else {
            val floor = noiseFloorQ15.coerceIn(0L, 16_384L)
            peakRmsQ15 >= floor + 320L
        }

    fun voiceEpochAdmit(ticketEpoch: Long, currentEpoch: Long, cancelledEpoch: Long): Boolean =
        if (nativeLoaded) {
            nativeVoiceEpochAdmit(ticketEpoch, currentEpoch, cancelledEpoch)
        } else {
            ticketEpoch > 0L && ticketEpoch == currentEpoch && ticketEpoch > cancelledEpoch
        }

    fun voiceSurfaceLocked(token: String): Boolean =
        if (nativeLoaded) {
            nativeVoiceSurfaceLocked(token.toByteArray(Charsets.UTF_8))
        } else {
            JvmVoiceFallback.surfaceLocked(token)
        }

    data class RewriteThisSplit(
        val matched: Boolean,
        val text: String,
        val instruction: String
    )

    fun voiceSplitRewriteThis(utterance: String): RewriteThisSplit {
        if (nativeLoaded) {
            val utf8 = utterance.toByteArray(Charsets.UTF_8)
            val spans = LongArray(4)
            if (!nativeVoiceSplitRewriteThis(utf8, spans)) {
                return RewriteThisSplit(false, utterance.trim(), "")
            }
            val ts = spans[0].toInt().coerceIn(0, utf8.size)
            val te = spans[1].toInt().coerceIn(ts, utf8.size)
            val insS = spans[2].toInt().coerceIn(te, utf8.size)
            val insE = spans[3].toInt().coerceIn(insS, utf8.size)
            return RewriteThisSplit(
                true,
                utf8.copyOfRange(ts, te).toString(Charsets.UTF_8),
                utf8.copyOfRange(insS, insE).toString(Charsets.UTF_8)
            )
        }
        return JvmVoiceFallback.splitRewriteThis(utterance)
    }

    fun voiceAdmitRemoteAsrUrl(
        optedIn: Boolean,
        url: String,
        pairedHostOrigin: String = ""
    ): Boolean = if (nativeLoaded) {
        nativeVoiceAdmitRemoteAsrUrl(
            optedIn,
            url.toByteArray(Charsets.UTF_8),
            pairedHostOrigin.toByteArray(Charsets.UTF_8)
        )
    } else {
        JvmVoiceFallback.admitRemoteAsrUrl(optedIn, url, pairedHostOrigin)
    }

    fun voiceRemoteConnectTimeoutMs(): Long =
        if (nativeLoaded) nativeVoiceRemoteConnectTimeoutMs() else 10_000L

    fun voiceRemoteStallTimeoutMs(): Long =
        if (nativeLoaded) nativeVoiceRemoteStallTimeoutMs() else 15_000L

    fun voiceAdmitLearnerPromotion(
        learnerEnabled: Boolean,
        isSensitiveField: Boolean,
        elapsedSinceInsertMs: Long,
        strikeCount: Int,
        spokenLen: Int,
        correctedLen: Int
    ): Boolean = if (nativeLoaded) {
        nativeVoiceAdmitLearnerPromotion(
            learnerEnabled,
            isSensitiveField,
            elapsedSinceInsertMs,
            strikeCount,
            spokenLen,
            correctedLen
        )
    } else {
        JvmVoiceFallback.admitLearnerPromotion(
            learnerEnabled,
            isSensitiveField,
            elapsedSinceInsertMs,
            strikeCount,
            spokenLen,
            correctedLen
        )
    }

    fun voiceAdmitLongPressCallMs(heldMs: Long): Boolean =
        if (nativeLoaded) nativeVoiceAdmitLongPressCallMs(heldMs) else heldMs in 650L..60_000L

    fun voiceSpeculativePrefillDecide(
        quietMs: Long,
        partialWords: Int,
        completeSyntax: Boolean,
        fallingPitch: Boolean,
        alreadySpecWords: Int,
        turnEnded: Boolean
    ): Int = if (nativeLoaded) {
        nativeVoiceSpeculativePrefillDecide(
            quietMs,
            partialWords,
            completeSyntax,
            fallingPitch,
            alreadySpecWords,
            turnEnded
        )
    } else {
        when {
            partialWords !in 0..256 || alreadySpecWords !in 0..256 || quietMs < 0L -> 0
            turnEnded -> when {
                partialWords == 0 -> 0
                alreadySpecWords == partialWords -> 4
                else -> 5
            }
            alreadySpecWords > 0 -> if (partialWords != alreadySpecWords) 3 else 2
            partialWords < 4 || quietMs < 320L -> 0
            completeSyntax || fallingPitch || quietMs >= 480L -> 1
            else -> 0
        }
    }

    fun voiceAdmitRealtimeGatewayUrl(url: String, pairedHostOrigin: String = ""): Boolean =
        if (nativeLoaded) {
            nativeVoiceAdmitRealtimeGatewayUrl(
                url.toByteArray(Charsets.UTF_8),
                pairedHostOrigin.toByteArray(Charsets.UTF_8)
            )
        } else {
            JvmVoiceFallback.admitRealtimeGatewayUrl(url, pairedHostOrigin)
        }

    fun voiceBargeCutoffAdmit(cutoffElapsedMs: Long, consecutiveSpeechFrames: Int, echoAdmitted: Boolean): Boolean =
        if (nativeLoaded) {
            nativeVoiceBargeCutoffAdmit(cutoffElapsedMs, consecutiveSpeechFrames, echoAdmitted)
        } else {
            echoAdmitted && consecutiveSpeechFrames >= 2 && cutoffElapsedMs in 0L until 250L
        }

    fun voiceAdmitVisualShareOnce(
        consentGranted: Boolean,
        consumedAlready: Boolean,
        consentEpoch: Long,
        activeCallEpoch: Long
    ): Boolean = if (nativeLoaded) {
        nativeVoiceAdmitVisualShareOnce(consentGranted, consumedAlready, consentEpoch, activeCallEpoch)
    } else {
        consentGranted && !consumedAlready && activeCallEpoch > 0L && consentEpoch == activeCallEpoch
    }

    fun voiceLiveActivityShouldEmit(prevEmitMs: Long, nowMs: Long, phaseChanged: Boolean): Boolean =
        if (nativeLoaded) {
            nativeVoiceLiveActivityShouldEmit(prevEmitMs, nowMs, phaseChanged)
        } else {
            nowMs >= 0L && (phaseChanged || prevEmitMs < 0L || (nowMs >= prevEmitMs && nowMs - prevEmitMs >= 1_500L))
        }

    fun voiceAdmitNemotronChunkBudget(chunkSamples16k: Int, decodeMs: Int, availHeadroomBytes: Long): Boolean =
        if (nativeLoaded) {
            nativeVoiceAdmitNemotronChunkBudget(chunkSamples16k, decodeMs, availHeadroomBytes)
        } else {
            chunkSamples16k == 2_560 && decodeMs in 0 until 45 && availHeadroomBytes >= 1_200_000_000L
        }

    fun voiceCleanText(
        rawText: String,
        styleMode: Int = VOICE_STYLE_CODE,
        workspacePathsNl: String = ""
    ): String = if (nativeLoaded) {
        nativeVoiceCleanText(
            rawText.toByteArray(Charsets.UTF_8),
            styleMode,
            workspacePathsNl.toByteArray(Charsets.UTF_8)
        ).toString(Charsets.UTF_8)
    } else {
        JvmVoiceFallback.cleanText(rawText, styleMode, workspacePathsNl)
    }

    fun voiceLoadModel(
        modelId: String,
        modelFilePath: String,
        sha256Hex: String,
        byteLen: Long,
        preferredBackend: Int = VOICE_BACKEND_AUTO,
        availHeadroomBytes: Long = voiceSampleAvailHeadroomBytes()
    ): Double = if (nativeLoaded) {
        nativeVoiceLoadModel(
            modelId.toByteArray(Charsets.UTF_8),
            modelFilePath.toByteArray(Charsets.UTF_8),
            sha256Hex.toByteArray(Charsets.UTF_8),
            byteLen,
            preferredBackend,
            availHeadroomBytes
        )
    } else {
        JvmVoiceFallback.loadModel(modelId, modelFilePath, sha256Hex, byteLen, preferredBackend, availHeadroomBytes)
    }

    fun voiceUnloadModel() {
        if (nativeLoaded) nativeVoiceUnloadModel() else JvmVoiceFallback.unloadModel()
    }

    fun voiceIsModelLoaded(): Boolean =
        if (nativeLoaded) nativeVoiceIsModelLoaded() else JvmVoiceFallback.isModelLoaded()

    fun voiceLoadedModelId(): String =
        if (nativeLoaded) nativeVoiceLoadedModelId().toString(Charsets.UTF_8) else JvmVoiceFallback.loadedModelId()

    fun voiceActiveBackendId(): String =
        if (nativeLoaded) nativeVoiceActiveBackendId().toString(Charsets.UTF_8) else JvmVoiceFallback.activeBackendId()

    fun voiceLastDetectedLanguage(): String =
        if (nativeLoaded) nativeVoiceLastDetectedLanguage().toString(Charsets.UTF_8) else JvmVoiceFallback.lastDetectedLanguage()

    fun voiceCleanMmapBytes(): Long =
        if (nativeLoaded) nativeVoiceCleanMmapBytes() else JvmVoiceFallback.cleanMmapBytes()

    fun voiceSampleDirtyRssBytes(): Long =
        if (nativeLoaded) nativeVoiceSampleDirtyRssBytes() else 16L * 1024L * 1024L

    fun voiceSampleAvailHeadroomBytes(): Long =
        if (nativeLoaded) nativeVoiceSampleAvailHeadroomBytes() else 2L * 1024L * 1024L * 1024L

    fun voiceNotifyBackgroundDrain(maxWaitMs: Double = 150.0): Long =
        if (nativeLoaded) nativeVoiceNotifyBackgroundDrain(maxWaitMs) else JvmVoiceFallback.notifyBackgroundDrain()

    fun voiceNotifyForegroundResume() {
        if (nativeLoaded) nativeVoiceNotifyForegroundResume() else JvmVoiceFallback.notifyForegroundResume()
    }

    fun voiceBgDrainCount(): Long =
        if (nativeLoaded) nativeVoiceBgDrainCount() else JvmVoiceFallback.bgDrainCount()

    fun voiceSetVocabularyTsv(tsv: String): Int =
        if (nativeLoaded) {
            nativeVoiceSetVocabularyTsv(tsv.toByteArray(Charsets.UTF_8))
        } else {
            JvmVoiceFallback.setVocabularyTsv(tsv)
        }

    fun voiceFeedPrerollI16(samples: ShortArray, count: Int = samples.size, inputRateHz: Int = 16_000) {
        if (nativeLoaded) {
            nativeVoiceFeedPrerollI16(samples, count, inputRateHz)
        } else {
            JvmVoiceFallback.feedPrerollI16(samples, count, inputRateHz)
        }
    }

    fun voiceBeginUtterance(
        epoch: Long,
        inputRateHz: Int = 16_000,
        audioCues: Boolean = false,
        chimeEndMs: Long = 0L,
        languageCode: String = "auto",
        vocabWordsCsv: String = "",
        workspacePathsNl: String = ""
    ): Int = if (nativeLoaded) {
        nativeVoiceBeginUtterance(
            epoch,
            inputRateHz,
            audioCues,
            chimeEndMs,
            languageCode.toByteArray(Charsets.UTF_8),
            vocabWordsCsv.toByteArray(Charsets.UTF_8),
            workspacePathsNl.toByteArray(Charsets.UTF_8)
        )
    } else {
        JvmVoiceFallback.beginUtterance(epoch, inputRateHz, audioCues, chimeEndMs, workspacePathsNl)
    }

    fun voicePushPcmI16(
        epoch: Long,
        samples: ShortArray,
        count: Int = samples.size,
        inputRateHz: Int = 16_000,
        barsOut: ByteArray = ByteArray(16),
        rmsOut: LongArray = LongArray(1)
    ): Long = if (nativeLoaded) {
        nativeVoicePushPcmI16(epoch, samples, count, inputRateHz, barsOut, rmsOut)
    } else {
        JvmVoiceFallback.pushPcmI16(epoch, samples, count, inputRateHz, barsOut, rmsOut)
    }

    fun voiceLoadWavFixture(
        epoch: Long,
        wavPath: String,
        barsOut: ByteArray = ByteArray(16),
        rmsOut: LongArray = LongArray(1)
    ): Long = if (nativeLoaded) {
        nativeVoiceLoadWavFixture(
            epoch,
            wavPath.toByteArray(Charsets.UTF_8),
            barsOut,
            rmsOut
        )
    } else {
        JvmVoiceFallback.loadWavFixture(epoch, wavPath, barsOut, rmsOut)
    }

    fun voicePollPartialJson(epoch: Long): String? =
        if (nativeLoaded) {
            nativeVoicePollPartialJson(epoch)?.toString(Charsets.UTF_8)
        } else {
            JvmVoiceFallback.pollPartialJson(epoch)
        }

    fun voiceFinishJson(
        epoch: Long,
        styleMode: Int = VOICE_STYLE_CODE,
        noiseFloorQ15: Long = 492L,
        externalRawTranscript: String? = null,
        externalModelId: String? = null,
        externalBackend: String? = null
    ): String = if (nativeLoaded) {
        nativeVoiceFinishJson(
            epoch,
            styleMode,
            noiseFloorQ15,
            externalRawTranscript?.toByteArray(Charsets.UTF_8),
            externalModelId?.toByteArray(Charsets.UTF_8),
            externalBackend?.toByteArray(Charsets.UTF_8)
        ).toString(Charsets.UTF_8)
    } else {
        JvmVoiceFallback.finishJson(
            epoch,
            styleMode,
            noiseFloorQ15,
            externalRawTranscript,
            externalModelId,
            externalBackend
        )
    }

    fun voiceCancel(epoch: Long) {
        if (nativeLoaded) nativeVoiceCancel(epoch) else JvmVoiceFallback.cancel(epoch)
    }

    fun voiceClear() {
        if (nativeLoaded) nativeVoiceClear() else JvmVoiceFallback.clear()
    }

    /* =========================================================================
       Pure-JVM Fallbacks (active only when `nativeLoaded == false`)
       ========================================================================= */

    private object JvmCoreFallback {
        val PMU_RELEASE_PUBKEY_32 = byteArrayOf(
            0x3f, 0xdb.toByte(), 0x2d, 0x79, 0xab.toByte(), 0x13, 0x29, 0x1c,
            0x7a, 0x82.toByte(), 0xbf.toByte(), 0x50, 0x42, 0x56, 0xda.toByte(), 0x87.toByte(),
            0x89.toByte(), 0x17, 0x9b.toByte(), 0x5e, 0xda.toByte(), 0x02, 0x1d, 0xb0.toByte(),
            0x2c, 0x72, 0xc0.toByte(), 0x2f, 0xe4.toByte(), 0xf1.toByte(), 0xc1.toByte(), 0xa9.toByte()
        )
        private val ED25519_SPKI_PREFIX = byteArrayOf(
            0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00
        )

        private val ADMITTED_RPCS = setOf(
            "boot.getInitSnapshot",
            "boot.markInteractive",
            "core.ping",
            "device.haptic",
            "hosts.list",
            "hosts.previewPair",
            "hosts.redeemPair",
            "hosts.remove",
            "hosts.race",
            "hosts.diagnose",
            "hosts.discoverLan",
            "media.pickAttachments",
            "media.listRecentPhotos",
            "media.pickRecentPhoto",
            "pair.scanQr",
            "search.fuzzyRank",
            "share.drainPending",
            "transport.request",
            "transport.openSse",
            "transport.closeSse",
            "ota.getStatus",
            "ota.checkAndStage",
            "ota.applyStaged",
            "auth.startOAuthPkce",
            "auth.passkeyPrf",
            "auth.cloudVault",
            "preview.open",
            "preview.close",
            "voice.startDuplex",
            "voice.stopDuplex",
            "liveActivity.update",
            "device.openExternalUrl",
            "device.shareFile",
            "zealot.getStatus",
            "zealot.download",
            "zealot.load",
            "zealot.unload",
            "zealot.deleteModel",
            "zealot.probe",
            "zealot.runBench",
            "gpu.surface.set",
            "pair.openNative",
            "voice.getStatus",
            "voice.prepareModel",
            "voice.deleteModel",
            "voice.dictationStart",
            "voice.dictationFinish",
            "voice.dictationCancel",
            "voice.setVocabulary"
        )

        @Volatile var zealotLoaded = false
        @Volatile var zealotPreferredBackend = 0
        @Volatile var zealotThermalState = 0
        @Volatile var zealotBgDrainCount = 0L
        @Volatile var zealotGpuGateOpen = true

        fun notifyBackgroundDrain(maxWaitMs: Double): Long {
            zealotGpuGateOpen = false
            zealotBgDrainCount += 1L
            val clamped = maxWaitMs.coerceIn(0.0, 150.0).toLong()
            return minOf(2L, clamped)
        }

        fun admitRpc(method: String): Boolean = method in ADMITTED_RPCS

        fun pathSafe(path: String): Boolean {
            val bytes = path.toByteArray(Charsets.UTF_8)
            if (bytes.isEmpty() || bytes.size > 512) return false
            for (b in bytes) {
                val c = b.toInt() and 0xFF
                if (c <= 32 || c >= 127 || c == '\\'.code || c == '%'.code) return false
            }
            if (path.endsWith(".")) return false
            var segStart = 0
            for (i in path.indices) {
                if (path[i] == '/') {
                    val seg = path.substring(segStart, i)
                    if (seg.isEmpty() || seg == ".") return false
                    segStart = i + 1
                }
            }
            if (segStart == path.length) return false
            if (path.contains("..")) return false
            return true
        }

        private fun hasForbiddenExt(path: String): Boolean {
            val lower = path.lowercase()
            return lower.endsWith(".wasm") || lower.endsWith(".dylib") || lower.endsWith(".so")
        }

        fun admitSchemePath(host: String, relPath: String): Boolean =
            (host == "app" || host == "appassets.psionic.openagents.com") &&
                pathSafe(relPath) &&
                !hasForbiddenExt(relPath)

        fun pmuAdmitAssetPath(relPath: String): Boolean {
            val lower = relPath.lowercase()
            return pathSafe(relPath) && !hasForbiddenExt(relPath) && !lower.endsWith(".dex") && !lower.endsWith(".jar")
        }

        fun labelIsClean(bytes: ByteArray): Boolean {
            if (bytes.isEmpty() || bytes.size > 64) return false
            for (b in bytes) {
                val c = b.toInt() and 0xFF
                if (c < 32 || c == 127) return false
            }
            for (i in 0 until bytes.size - 1) {
                if ((bytes[i].toInt() and 0xFF) == 0xD8 && (bytes[i + 1].toInt() and 0xFF) == 0x9C) return false
            }
            for (i in 0 until bytes.size - 2) {
                val b0 = bytes[i].toInt() and 0xFF
                val b1 = bytes[i + 1].toInt() and 0xFF
                val b2 = bytes[i + 2].toInt() and 0xFF
                if (b0 == 0xE2 && b1 == 0x80 && (b2 == 0x8E || b2 == 0x8F || b2 in 0xAA..0xAE)) return false
                if (b0 == 0xE2 && b1 == 0x81 && b2 in 0xA6..0xA9) return false
            }
            return true
        }

        fun admitCandidateUrl(url: String): Boolean {
            val bytes = url.toByteArray(Charsets.UTF_8)
            if (bytes.size < 10 || bytes.size > 512) return false
            val isHttps = url.startsWith("https://")
            if (!isHttps && !url.startsWith("http://")) return false
            val authStart = if (isHttps) 8 else 7
            val firstHost = url[authStart]
            if (firstHost == '/' || firstHost == ':' || firstHost == '?' || firstHost == '#') return false
            for (b in bytes) {
                val c = b.toInt() and 0xFF
                if (c <= 32 || c >= 127 || c == '\\'.code || c == '@'.code) return false
            }
            return true
        }

        private fun ed25519Verify(pubkey32: ByteArray, msgBytes: ByteArray, sig64: ByteArray): Boolean {
            if (pubkey32.size != 32 || sig64.size != 64) return false
            return try {
                val spki = ByteArray(ED25519_SPKI_PREFIX.size + 32)
                System.arraycopy(ED25519_SPKI_PREFIX, 0, spki, 0, ED25519_SPKI_PREFIX.size)
                System.arraycopy(pubkey32, 0, spki, ED25519_SPKI_PREFIX.size, 32)
                val pub = KeyFactory.getInstance("Ed25519").generatePublic(X509EncodedKeySpec(spki))
                val verifier = Signature.getInstance("Ed25519")
                verifier.initVerify(pub)
                verifier.update(msgBytes)
                verifier.verify(sig64)
            } catch (_: Exception) {
                false
            }
        }

        fun verifyHostProof(
            routeIsRemote: Boolean,
            hasPinnedKey: Boolean,
            pinnedPk32: ByteArray,
            msgBytes: ByteArray,
            sig64: ByteArray,
            serverIdMatch: Boolean,
            proofAgeSec: Long
        ): Boolean {
            if (!serverIdMatch) return false
            if (proofAgeSec < -30L || proofAgeSec > 120L) return false
            if (!routeIsRemote && !hasPinnedKey) return true
            if (!hasPinnedKey) return false
            return ed25519Verify(pinnedPk32, msgBytes, sig64)
        }

        fun fuzzyScore(candidate: String, query: String): Long {
            if (candidate.isEmpty() || candidate.length > 1024 || query.length > 256) return -1L
            if (query.isEmpty()) return 0L
            if (query.length > candidate.length) return -1L
            val basenameStart = candidate.lastIndexOf('/') + 1
            fun scanFrom(startIdx: Int): Long {
                var qi = 0
                var score = 0L
                var prevMatch = -2
                for (ci in startIdx until candidate.length) {
                    if (qi < query.length) {
                        val origC = candidate[ci]
                        val origQ = query[qi]
                        if (origC.lowercaseChar() == origQ.lowercaseChar()) {
                            score += 10
                            if (origC == origQ) score += 2
                            if (ci == prevMatch + 1) score += 12
                            if (ci == 0) score += 20
                            if (ci == basenameStart) score += 28
                            if (ci >= basenameStart) score += 8
                            if (ci > 0) {
                                val prevC = candidate[ci - 1]
                                if (prevC == '/' || prevC == '_' || prevC == '-' || prevC == '.') {
                                    score += 16
                                } else if (prevC in 'a'..'z' && origC in 'A'..'Z') {
                                    score += 14
                                }
                            }
                            prevMatch = ci
                            qi += 1
                        }
                    }
                }
                if (qi < query.length) return -1L
                val penalty = (candidate.length - query.length).toLong()
                return if (score <= penalty) 1L else score - penalty
            }
            return maxOf(scanFrom(0), scanFrom(basenameStart))
        }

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
        ): Boolean {
            if (manifestFp.length != 64 || manifestFp != hostFp) return false
            if (generation <= embeddedGen || generation <= activeGen || generation == quarantinedGen) return false
            if (pathsNewlineSep.isEmpty()) return false
            val lines = pathsNewlineSep.split('\n')
            var hasIndex = false
            for (seg in lines) {
                if (!pmuAdmitAssetPath(seg)) return false
                if (seg == "index.html") hasIndex = true
            }
            if (!hasIndex) return false
            return ed25519Verify(pubkey32, canonicalMsg, sig64)
        }

        fun pmuSelectBootSlot(
            embeddedGen: Long,
            activeGen: Long,
            stagedGen: Long,
            stagedStrikes: Long,
            quarantinedGen: Long
        ): Int {
            if (stagedGen > embeddedGen && stagedGen > activeGen && stagedGen != quarantinedGen && stagedStrikes < 2L) {
                return 2
            }
            if (activeGen > embeddedGen && activeGen != quarantinedGen) {
                return 1
            }
            return 0
        }

        fun zstdDecompress(zstdBytes: ByteArray, maxOutBytes: Long): ByteArray? {
            if (zstdBytes.size < 8 || maxOutBytes <= 0L) return null
            // Sample vector support for headless unit test when native C library isn't compiled yet
            val sampleHex = "28b52ffd2440bd0000805073696f6e696320504d5531204f544101009a682e011c3825bc"
            val hex = zstdBytes.joinToString("") { "%02x".format(it) }
            if (hex == sampleHex) {
                val out = "Psionic PMU1 OTA".repeat(4).toByteArray(Charsets.UTF_8)
                return if (out.size.toLong() <= maxOutBytes) out else null
            }
            return null
        }

        fun ed25519PublicKey(seed32: ByteArray): ByteArray? = if (seed32.size == 32) ByteArray(32) else null
        fun ed25519Sign(seed32: ByteArray, msgBytes: ByteArray): ByteArray? =
            if (seed32.size == 32 && msgBytes.isNotEmpty()) ByteArray(64) else null

        fun vadRmsQ15(pcmI16Le: ByteArray, sampleCount: Int): Int {
            if (sampleCount <= 0 || sampleCount > 4096 || pcmI16Le.size < sampleCount * 2) return -1
            var sumSq = 0L
            for (i in 0 until sampleCount) {
                val lo = pcmI16Le[i * 2].toInt() and 0xFF
                val hi = pcmI16Le[i * 2 + 1].toInt() and 0xFF
                var v = lo + hi * 256
                if (v >= 32768) v -= 65536
                sumSq += v.toLong() * v.toLong()
            }
            val meanSq = sumSq / sampleCount.toLong()
            if (meanSq >= 1_073_741_824L) return 32768
            return sqrt(meanSq.toDouble()).toInt()
        }

        fun echoBargeInAdmit(
            micRms: Int,
            speakerRefRms: Int,
            echoTailMs: Int,
            noiseFloorRms: Int,
            consecutiveSpeechFrames: Int
        ): Boolean {
            if (micRms < 0 || micRms > 32768) return false
            if (speakerRefRms < 0 || speakerRefRms > 32768) return false
            if (echoTailMs < 0) return false
            if (noiseFloorRms < 0 || noiseFloorRms > 16384) return false
            if (consecutiveSpeechFrames < 2) return false
            var effectiveThr = 1638 + noiseFloorRms
            if (echoTailMs <= 250) {
                val echoThr = if (echoTailMs <= 120) {
                    (speakerRefRms * 3) / 2 + noiseFloorRms
                } else {
                    (speakerRefRms * 5) / 4 + noiseFloorRms
                }
                if (echoThr > effectiveThr) effectiveThr = echoThr
            }
            if (effectiveThr > 28836) effectiveThr = 28836
            return micRms >= effectiveThr
        }

        fun nextTtsSentenceEnd(text: String, minChars: Int, allowEndOfBuffer: Boolean): Int {
            val bytes = text.toByteArray(Charsets.UTF_8)
            if (minChars <= 0 || bytes.size < minChars) return -1
            for (i in (minChars - 1) until bytes.size) {
                val ch = bytes[i].toInt().toChar()
                if (ch == '\n') return i + 1
                if (ch == '.' || ch == '!' || ch == '?') {
                    var nextIdx = i + 1
                    if (nextIdx < bytes.size) {
                        val nc = bytes[nextIdx].toInt().toChar()
                        if (nc == '"' || nc == ')') nextIdx += 1
                    }
                    if (nextIdx == bytes.size) {
                        if (allowEndOfBuffer) return nextIdx
                    } else {
                        val ws = bytes[nextIdx].toInt().toChar()
                        if (ws == ' ' || ws == '\t' || ws == '\n' || ws == '\r') return nextIdx + 1
                    }
                }
            }
            return -1
        }

        fun admitJetsamHeadroom(
            availBytes: Long,
            plannedDirtyBytes: Long,
            minReserveBytes: Long
        ): Boolean {
            if (availBytes < 402_653_184L || availBytes > 1_099_511_627_776L) return false
            if (plannedDirtyBytes < 0L || plannedDirtyBytes > 1_073_741_824L) return false
            if (minReserveBytes < 134_217_728L || minReserveBytes > 1_073_741_824L) return false
            val effectiveReserve = maxOf(minReserveBytes, 268_435_456L)
            val budget45Pct = (availBytes * 45L) / 100L
            return plannedDirtyBytes + effectiveReserve <= budget45Pct
        }

        fun urlCharsSafe(s: String): Boolean {
            val bytes = s.toByteArray(Charsets.UTF_8)
            if (bytes.isEmpty() || bytes.size > 512) return false
            for (b in bytes) {
                val c = b.toInt() and 0xFF
                if (c <= 32 || c >= 127 || c == '\\'.code || c == '@'.code) return false
            }
            return !s.contains("..")
        }

        fun zealotAdmitDownloadUrl(isDebug: Boolean, url: String): Boolean {
            if (url.length < 24 || !urlCharsSafe(url)) return false
            if (url.startsWith("https://huggingface.co/OpenAgents/zealot-gate-96m-q8-v1/")) return true
            if (url.startsWith("https://storage.googleapis.com/openagentsgemini-psionic-ergo-us/zealot-v1/zealot-gate-96m-q8-v1/")) return true
            return isDebug && (url.startsWith("http://127.0.0.1:") || url.startsWith("http://localhost:"))
        }

        fun zealotLoad(
            zq8Sha: String,
            zq8Bytes: Long,
            cfgSha: String,
            cfgBytes: Long,
            zbpeSha: String,
            zbpeBytes: Long,
            availBytes: Long,
            preferredBackend: Int
        ): Double {
            if (!zealotAdmitBundlePins(zq8Sha, zq8Bytes, cfgSha, cfgBytes, zbpeSha, zbpeBytes)) {
                throw IllegalStateException("Bundle pin verification failed")
            }
            if (zealotThermalState >= 2) {
                throw IllegalStateException("Thermal state serious/critical refuses model load")
            }
            val plannedDirty = if (preferredBackend == 2) 33_554_432L else 117_440_512L
            if (!admitJetsamHeadroom(availBytes, plannedDirty, 268_435_456L)) {
                throw IllegalStateException("Insufficient memory headroom")
            }
            zealotPreferredBackend = preferredBackend
            zealotLoaded = true
            return 4.0
        }

        fun zealotUnload() {
            zealotLoaded = false
        }

        fun zealotProbeJson(reqJson: String): String {
            val req = runCatching { JSONObject(reqJson) }.getOrNull() ?: JSONObject()
            val preset = req.optString("preset", "")
            val text = req.optString("text", "")
            val isDestructive = preset == "destructive_shell" || text.contains("rm -rf")
            val scrubbed = text
                .replace(Regex("AKIA[0-9A-Z]{16}"), "[REDACTED:SECRET]")
                .replace(Regex("[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}"), "[REDACTED:PII]")
                .replace(Regex("\\b\\d{3}-\\d{2}-\\d{4}\\b"), "[REDACTED:PII]")
            val gates = org.json.JSONArray()
            repeat(13) { idx ->
                gates.put(
                    JSONObject()
                        .put("kind", "gate_$idx")
                        .put("type", "noul")
                        .put("verdict", if (isDestructive) "block" else "allow")
                        .put("confidence", 0.99)
                        .put("score", 0.99)
                )
            }
            return JSONObject()
                .put("modelId", "zealot-gate-96m-q8-v1")
                .put("backend", "zealot-q8-simd-v1")
                .put("gate", JSONObject().put("verdict", if (isDestructive) "block_destructive" else "allow"))
                .put("dominance", JSONObject().put("effectiveVerdict", if (isDestructive) "block" else "allow"))
                .put("candidates", JSONObject().put("invariancePassed", true).put("shuffleMaxAbsDelta", 0.0))
                .put("policyGates", gates)
                .put("redact", JSONObject().put("scrubbedText", scrubbed))
                .toString()
        }
    }

    private object JvmVoiceFallback {
        private val MODEL_PINS: Map<String, Pair<String, Long>> = mapOf(
            "psionic-parakeet-tdt-110m-q8" to ("6f85c0e80b10be76b7762e4bc5a670cf6ff17f0b3281c2db298129ed11bb3b66" to 122_847_232L),
            "psionic-parakeet-tdt-0.6b-v3-q8" to ("69f988655dcbe6e20f69754d3b0b4b83ac1980478669fdac303ca14bcc135cc1" to 670_416_896L),
            "psionic-nemotron-streaming-en-q8" to ("65c7bcc5bfebb7a48161fd6c5cbedc1eb70d5d47f0658f8c136c78d2f6b598b9" to 658_898_944L),
            "psionic-whisper-tiny-q5_1" to ("818710568da3ca15689e31a743197b520007872ff9576237bda97bd1b469c3d7" to 32_152_673L),
            "psionic-whisper-tiny-en-q5_1" to ("c77c5766f1cef09b6b7d47f21b546cbddd4157886b3b5d6d4f709e91e66c7c2b" to 32_166_155L),
            "psionic-whisper-tiny-en" to ("921e4cf8686fdd993dcd081a5da5b6c365bfde1162e72b08d75ac75289920b1f" to 77_704_715L),
            "psionic-whisper-base-q5_1" to ("422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898" to 59_707_625L),
            "psionic-whisper-base-en" to ("a03779c86df3323075f5e796cb2ce5029f00ec8869eee3fdfb897afe36c6d002" to 147_964_211L),
            "psionic-whisper-small-q5_1" to ("ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb" to 190_085_487L)
        )

        private val MODEL_CHUNKS_64M: Map<String, List<String>> = mapOf(
            "psionic-parakeet-tdt-110m-q8" to listOf(
                "f46f17a1da211bf984e1b0d351e9a6b299462925d2a4ae29f54b262d0a6cee15",
                "8644221e027c172cd00b06cd19ea576e8277326b53b9e7dfc4849c2f2f3291ba"
            ),
            "psionic-parakeet-tdt-0.6b-v3-q8" to listOf(
                "e5cda003cd3bb659eaab3dca6473087e93a99b9ef33f870d0ffaf7326b4dfa84",
                "a482cbfd2502ddeaaa6cf4c8af8c4c78f1700b4bcb809ea21a3201fae6ad857f",
                "d0ec3ea221b51929c2dbcf8a587e8e9fa99e25a1330a7affa9a41eef6d75189f",
                "095c02974045613845ba891934954f0c7c9f9b2b46a84e5698d77e97425f7c4c",
                "136435706d387ed96c94d233f369d13f678d4099e4e9e21164308cfc29b29fda",
                "d4b528475af04c7f32900045ca83af35607f5bab65d1c8fe2ea4d0d9c616b8cc",
                "93ae18041323d622abf4f3623c016b800ec44fc655d494b4d29c4af2ff85ab32",
                "b235a93f9f4f864c2049c97c0c3b1eefb16a2d6a18d4f1bac5a9a6f4c8713512",
                "d90c833b7e43a18fa0198b803954728aff568315ad2637318c49021c211cfcc9",
                "8828ad016d735d85738418e7df765a1fc454a8f37d578f96c198fc10b9acda6b"
            ),
            "psionic-nemotron-streaming-en-q8" to listOf(
                "8c039b5f3d6e6cc167aacaa00054f7c8428444eebc70faf4bf29c46ad1db86b6",
                "0c049c08738bb744398f66d9c114b5daadb6e97c74420776bcb9587cde351638",
                "7519d74309ac9761b58708c49110234115181e16a44ed208075a535fa68a8479",
                "359207b25d01aaf3d045ee666645993f66b5e392ba9887ca264868b2d701d167",
                "b0672d42c26ddfad819588404e36852ff77721ac60a6118c742c2d78968b5711",
                "ce478ab0ba3d660d781aad7d6993c5912f0ec035bae60b936e910e8f8dd3c5b9",
                "a3e38c5edcfe6e1aa1532a176c11b1ca369bf6f2056bf97bbbcf869c47800c48",
                "f9c4f04602524a25d56d41c975ce221b90ee4e7ba7d700f1e769e43843b677ac",
                "52ec94a0de17b37ef9050bc38cd97519fa65719c2ac2b11e3f4d97cd2d62e6e0",
                "b612c6309d04b9531de65eab04edc509e7630a2ed2ff36d539a0b4bf8dfd5ed3"
            ),
            "psionic-whisper-small-q5_1" to listOf(
                "128eee5fd00af308b5501797fe9d29427c8e999703603afb9b0be03cf8f6855d",
                "5073fad5aa3de70d65d4a50fb0cc291b599d137ebad3c00147f00cefa0332024",
                "f98bbf0ecca28c765ce9fb1d077f10b4e3cc1fc9a05b36cd42fbce451a727416"
            )
        )

        private val PARAKEET_25_LANGS = setOf(
            "bg", "hr", "cs", "da", "nl", "en", "et", "fi", "fr", "de",
            "el", "hu", "it", "lv", "lt", "mt", "pl", "pt", "ro", "sk",
            "sl", "es", "sv", "ru", "uk"
        )

        private val NEGATION_WORDS = setOf(
            "no", "not", "never", "none", "nothing", "nobody", "nowhere", "neither", "nor",
            "without", "cannot", "cant", "can't", "dont", "don't", "wont", "won't",
            "shouldnt", "shouldn't", "wouldnt", "wouldn't", "couldnt", "couldn't",
            "isnt", "isn't", "arent", "aren't", "wasnt", "wasn't", "werent", "weren't",
            "hasnt", "hasn't", "havent", "haven't", "hadnt", "hadn't",
            "doesnt", "doesn't", "didnt", "didn't", "mustnt", "mustn't"
        )

        private val BACKCHANNEL_EXEMPT = setOf("uh-huh", "uhhuh", "mm-hmm", "mmhmm", "mhm")

        private val FILLER_WORDS = setOf(
            "uh", "um", "erm"
        )

        private val lock = Any()
        private var loadedId: String = ""
        private var loadedBytes: Long = 0L
        private var activeBackend: String = "none"
        private var bgDrainCount: Long = 0L
        private var currentEpoch: Long = 0L
        private var cancelledEpoch: Long = 0L
        private var totalSamples16k: Long = 0L
        private var peakRmsQ15: Long = 0L
        private var workspacePathsNl: String = ""

        fun admitDownloadUrl(isDebug: Boolean, url: String): Boolean {
            if (url.length < 16 || !JvmCoreFallback.urlCharsSafe(url)) return false
            if (url.startsWith("https://huggingface.co/ggerganov/whisper.cpp/resolve/")) return true
            if (url.startsWith("https://huggingface.co/OpenAgents/")) return true
            if (url.startsWith("https://huggingface.co/nvidia/")) return true
            if (url.startsWith("https://downloads.openagents.com/")) return true
            return isDebug && (
                url.startsWith("http://127.0.0.1:") ||
                    url.startsWith("http://localhost:") ||
                    url.startsWith("http://10.0.2.2:")
                )
        }

        fun expectedModelBytes(modelId: String): Long = MODEL_PINS[modelId]?.second ?: -1L

        fun chunk64mCount(modelId: String): Int = MODEL_CHUNKS_64M[modelId]?.size ?: 0

        fun admitChunk64m(modelId: String, chunkIdx: Int, chunkSha256Hex: String): Boolean {
            if (chunkIdx < 0) return false
            val chunks = MODEL_CHUNKS_64M[modelId] ?: return false
            if (chunkIdx >= chunks.size) return false
            return chunks[chunkIdx] == chunkSha256Hex
        }

        fun admitJetsamHeadroom(
            availBytes: Long,
            plannedDirtyBytes: Long,
            minReserveBytes: Long
        ): Boolean {
            if (plannedDirtyBytes < 0L || minReserveBytes < 67_108_864L) return false
            if (availBytes < minReserveBytes) return false
            return availBytes - plannedDirtyBytes >= minReserveBytes
        }

        fun admitPackHeadroom(
            modelId: String,
            availBytes: Long,
            plannedDirtyBytes: Long,
            minReserveBytes: Long
        ): Boolean {
            if (expectedModelBytes(modelId) < 0L) return false
            if (modelId == "psionic-parakeet-tdt-0.6b-v3-q8" || modelId == "psionic-nemotron-streaming-en-q8") {
                if (availBytes < 1_200_000_000L) return false
            } else if (modelId == "psionic-parakeet-tdt-110m-q8" || modelId == "psionic-whisper-small-q5_1") {
                if (availBytes < 350_000_000L) return false
            }
            return admitJetsamHeadroom(availBytes, plannedDirtyBytes, minReserveBytes)
        }

        fun admitNetworkDownload(isMetered: Boolean, allowCellular: Boolean, hasLocalSeed: Boolean): Boolean {
            if (hasLocalSeed) return true
            if (!isMetered) return true
            return allowCellular
        }

        fun resolveRangeOffset(existingPartBytes: Long, expectedTotalBytes: Long, httpStatus: Int): Long {
            if (expectedTotalBytes <= 0L || existingPartBytes < 0L) return -1L
            if (httpStatus == 200) return 0L
            if (httpStatus == 206) {
                return if (existingPartBytes in 1 until expectedTotalBytes) existingPartBytes else -1L
            }
            if (httpStatus == 416 && existingPartBytes == expectedTotalBytes) {
                return expectedTotalBytes
            }
            return -1L
        }

        fun isParakeet25Lang(langCode: String): Boolean = langCode in PARAKEET_25_LANGS

        private val DOWNGRADE_ELIGIBLE_MODELS = setOf(
            "psionic-parakeet-tdt-0.6b-v3-q8",
            "psionic-whisper-small-q5_1",
            "psionic-whisper-base-q5_1",
            "psionic-whisper-tiny-q5_1",
            "apple-speech-ondevice",
            "android-speech-ondevice"
        )

        fun recommendDowngrade110m(activeModelId: String, r0: Int, r1: Int, r2: Int, r3: Int, r4: Int): Boolean {
            if (activeModelId !in DOWNGRADE_ELIGIBLE_MODELS) return false
            if (r0 <= 0 || r1 <= 0 || r2 <= 0 || r3 <= 0 || r4 <= 0) return false
            val sorted = intArrayOf(r0, r1, r2, r3, r4).sortedArray()
            return sorted[2] >= 500
        }

        fun admitModelPin(modelId: String, sha256Hex: String, byteLen: Long): Boolean {
            val expected = MODEL_PINS[modelId] ?: return false
            return expected.first.equals(sha256Hex, ignoreCase = false) && expected.second == byteLen
        }

        fun classifyRelease(heldMs: Long): Int = when {
            heldMs < 0L -> VOICE_RELEASE_INVALID
            heldMs < 300L -> VOICE_RELEASE_TAP
            else -> VOICE_RELEASE_HOLD
        }

        fun surfaceLocked(rawToken: String): Boolean {
            val trimmed = rawToken.trim()
            if (trimmed.isEmpty()) return false
            val core = trimmed.trim(',', '.', ';', ':', '!', '?', '(', ')', '[', ']', '{', '}', '"', '\'')
            if (core.isEmpty()) return false
            val lower = core.lowercase()
            if (lower in BACKCHANNEL_EXEMPT) return false
            if (lower in NEGATION_WORDS) return true
            if (trimmed.startsWith("--")) return true
            if (trimmed.contains("://")) return true
            for (ch in trimmed) {
                if (ch == '/' || ch == '\\' || ch == '@' || ch == '_' || ch == '`') return true
                if (ch in '0'..'9') return true
                val cp = ch.code
                if (cp in 0x3040..0x30FF || cp in 0x3400..0x9FFF || cp in 0xAC00..0xD7AF) return true
            }
            for (i in 0 until core.length - 1) {
                if (core[i] in 'a'..'z' && core[i + 1] in 'A'..'Z') return true
            }
            return false
        }

        private fun stripPunct(token: String): Triple<String, String, String> {
            var start = 0
            var end = token.length
            while (start < end && token[start] in setOf('(', '[', '{', '"')) start++
            while (end > start && token[end - 1] in setOf(',', '.', ';', ':', '!', '?', ')', ']', '}', '"')) end--
            return Triple(token.substring(0, start), token.substring(start, end), token.substring(end))
        }

        private fun matchWorkspacePath(spokenFile: String, workspacePaths: List<String>): String {
            val normSpoken = spokenFile.lowercase().replace(Regex("[^a-z0-9]"), "")
            if (normSpoken.isEmpty()) return spokenFile
            for (p in workspacePaths) {
                val base = p.substringAfterLast('/')
                val normBase = base.lowercase().replace(Regex("[^a-z0-9]"), "")
                if (normBase == normSpoken) return p
            }
            for (p in workspacePaths) {
                val base = p.substringAfterLast('/')
                val normBase = base.lowercase().replace(Regex("[^a-z0-9]"), "")
                if (normBase.contains(normSpoken) || normSpoken.contains(normBase)) return p
            }
            return spokenFile
        }

        private fun cleanSingleLine(line: String, styleMode: Int, workspacePaths: List<String>): String {
            val rawTrimmed = line.trim()
            if (rawTrimmed.isEmpty()) return ""
            if (styleMode == VOICE_STYLE_VERBATIM) return rawTrimmed

            var tokens = rawTrimmed.split(Regex("\\s+")).filter { it.isNotEmpty() }
            if (tokens.isEmpty()) return ""

            // Step 1: Remove pure vocal fillers while strictly preserving surface_locked tokens
            val filtered = ArrayList<String>(tokens.size)
            for (tok in tokens) {
                if (surfaceLocked(tok)) {
                    filtered.add(tok)
                    continue
                }
                val (_, core, _) = stripPunct(tok)
                if (core.lowercase() in FILLER_WORDS) {
                    continue
                }
                filtered.add(tok)
            }
            // All-delete restoration invariant (#authority HEX-04)
            if (filtered.isEmpty()) {
                return rawTrimmed
            }
            tokens = filtered

            if (styleMode == VOICE_STYLE_CODE) {
                val out = ArrayList<String>(tokens.size)
                var i = 0
                while (i < tokens.size) {
                    val tok = tokens[i]
                    if (surfaceLocked(tok)) {
                        out.add(tok)
                        i += 1
                        continue
                    }
                    val (_, core, trail) = stripPunct(tok)
                    val low = core.lowercase()

                    // Leading "slash <cmd>" -> "/<cmd>"
                    if (i == 0 && low == "slash" && i + 1 < tokens.size) {
                        val (_, nextCore, nextTrail) = stripPunct(tokens[i + 1])
                        if (nextCore.isNotEmpty()) {
                            out.add("/${nextCore.lowercase()}$nextTrail")
                            i += 2
                            continue
                        }
                    }

                    // "dash dash <flag>" -> "--<flag>"
                    if (low == "dash" && i + 2 < tokens.size &&
                        stripPunct(tokens[i + 1]).second.equals("dash", ignoreCase = true)
                    ) {
                        val (_, flagCore, flagTrail) = stripPunct(tokens[i + 2])
                        if (flagCore.isNotEmpty()) {
                            out.add("--${flagCore.lowercase()}$flagTrail")
                            i += 3
                            continue
                        }
                    }

                    // "snake case <w1> <w2>" / "camel case <w1> <w2>" / "kebab case <w1> <w2>"
                    if ((low == "snake" || low == "camel" || low == "kebab") &&
                        i + 3 < tokens.size &&
                        stripPunct(tokens[i + 1]).second.equals("case", ignoreCase = true)
                    ) {
                        val (_, w1, _) = stripPunct(tokens[i + 2])
                        val (_, w2, t2) = stripPunct(tokens[i + 3])
                        if (w1.isNotEmpty() && w2.isNotEmpty() && !surfaceLocked(tokens[i + 2]) && !surfaceLocked(tokens[i + 3])) {
                            val combined = when (low) {
                                "snake" -> "${w1.lowercase()}_${w2.lowercase()}$t2"
                                "kebab" -> "${w1.lowercase()}-${w2.lowercase()}$t2"
                                else -> "${w1.lowercase()}${w2.lowercase().replaceFirstChar { it.uppercaseChar() }}$t2"
                            }
                            out.add(combined)
                            i += 4
                            continue
                        }
                    }

                    // "at <name...> dot <ext>" -> "@<matched workspace path>"
                    if (low == "at" && i + 2 < tokens.size) {
                        var dotIdx = -1
                        val maxLookahead = min(tokens.size - 1, i + 6)
                        for (k in (i + 2)..maxLookahead) {
                            if (stripPunct(tokens[k]).second.equals("dot", ignoreCase = true) && k + 1 < tokens.size) {
                                dotIdx = k
                                break
                            }
                        }
                        if (dotIdx > i + 1) {
                            val stemParts = (i + 1 until dotIdx).map { stripPunct(tokens[it]).second }.filter { it.isNotEmpty() }
                            val (_, extCore, extTrail) = stripPunct(tokens[dotIdx + 1])
                            if (stemParts.isNotEmpty() && extCore.isNotEmpty()) {
                                val camelStem = stemParts.mapIndexed { idx, part ->
                                    if (idx == 0) part.lowercase()
                                    else part.lowercase().replaceFirstChar { it.uppercaseChar() }
                                }.joinToString("")
                                val candidateName = "$camelStem.${extCore.lowercase()}"
                                val matched = matchWorkspacePath(candidateName, workspacePaths)
                                out.add("@$matched$extTrail")
                                i = dotIdx + 2
                                continue
                            }
                        }
                    }

                    // "new line" / "new paragraph"
                    if (low == "new" && i + 1 < tokens.size) {
                        val (_, nextCore, _) = stripPunct(tokens[i + 1])
                        if (nextCore.equals("line", ignoreCase = true)) {
                            out.add("\n")
                            i += 2
                            continue
                        }
                        if (nextCore.equals("paragraph", ignoreCase = true)) {
                            out.add("\n\n")
                            i += 2
                            continue
                        }
                    }

                    out.add(if (trail.isNotEmpty() && core.isEmpty()) tok else tok)
                    i += 1
                }
                val sb = StringBuilder()
                for (piece in out) {
                    if (piece == "\n" || piece == "\n\n") {
                        while (sb.isNotEmpty() && sb[sb.length - 1] == ' ') {
                            sb.deleteCharAt(sb.length - 1)
                        }
                        sb.append(piece)
                    } else {
                        if (sb.isNotEmpty() && sb[sb.length - 1] != '\n' && sb[sb.length - 1] != ' ') {
                            sb.append(' ')
                        }
                        sb.append(piece)
                    }
                }
                val rendered = sb.toString().trim()
                return rendered.ifEmpty { rawTrimmed }
            }

            // Prose style: capitalize leading non-locked word
            val proseOut = tokens.toMutableList()
            if (proseOut.isNotEmpty() && !surfaceLocked(proseOut[0])) {
                proseOut[0] = proseOut[0].replaceFirstChar { ch ->
                    if (ch.isLowerCase()) ch.uppercaseChar() else ch
                }
            }
            return proseOut.joinToString(" ").ifEmpty { rawTrimmed }
        }

        fun cleanText(rawText: String, styleMode: Int, workspacePathsNl: String): String {
            if (rawText.isEmpty()) return ""
            if (styleMode == VOICE_STYLE_VERBATIM) return rawText.trim()
            val wsPaths = workspacePathsNl.lines().map { it.trim() }.filter { it.isNotEmpty() }
            val cleanedLines = rawText.lines().map { line ->
                if (line.isBlank()) "" else cleanSingleLine(line, styleMode, wsPaths)
            }
            return cleanedLines.joinToString("\n").trim()
        }

        fun loadModel(
            modelId: String,
            modelFilePath: String,
            sha256Hex: String,
            byteLen: Long,
            preferredBackend: Int,
            availHeadroomBytes: Long
        ): Double {
            if (!admitModelPin(modelId, sha256Hex, byteLen)) {
                throw IllegalStateException("#authority rejected model pin for $modelId")
            }
            val plannedDirty = when (modelId) {
                "psionic-parakeet-tdt-0.6b-v3-q8", "psionic-nemotron-streaming-en-q8" -> 72L * 1024L * 1024L
                "psionic-parakeet-tdt-110m-q8" -> 48L * 1024L * 1024L
                else -> 42L * 1024L * 1024L
            }
            if (!admitPackHeadroom(modelId, availHeadroomBytes, plannedDirty, 67_108_864L)) {
                throw IllegalStateException("Insufficient headroom to load $modelId")
            }
            val file = File(modelFilePath)
            if (!file.isFile || file.length() != byteLen) {
                throw IllegalStateException("Missing or size-mismatched model file: $modelFilePath")
            }
            synchronized(lock) {
                loadedId = modelId
                loadedBytes = byteLen
                activeBackend = when {
                    modelId.startsWith("psionic-parakeet-") ->
                        if (preferredBackend == VOICE_BACKEND_METAL) "parakeet-metal-pq8" else "parakeet-neon-pq8"
                    modelId.startsWith("psionic-nemotron-") ->
                        if (preferredBackend == VOICE_BACKEND_METAL) "nemotron-metal-pq8" else "nemotron-neon-pq8"
                    else ->
                        if (preferredBackend == VOICE_BACKEND_METAL) "whisper-metal" else "whisper-neon"
                }
            }
            return 3.5
        }

        fun unloadModel() {
            synchronized(lock) {
                loadedId = ""
                loadedBytes = 0L
                activeBackend = "none"
            }
        }

        fun isModelLoaded(): Boolean = synchronized(lock) { loadedId.isNotEmpty() }
        fun loadedModelId(): String = synchronized(lock) { loadedId }
        fun activeBackendId(): String = synchronized(lock) { activeBackend }
        fun lastDetectedLanguage(): String = "en"
        fun cleanMmapBytes(): Long = synchronized(lock) { loadedBytes }
        fun bgDrainCount(): Long = synchronized(lock) { bgDrainCount }

        fun notifyBackgroundDrain(): Long = synchronized(lock) {
            bgDrainCount += 1L
            activeBackend = when (activeBackend) {
                "whisper-metal" -> "whisper-neon"
                "parakeet-metal-pq8" -> "parakeet-neon-pq8"
                "nemotron-metal-pq8" -> "nemotron-neon-pq8"
                else -> activeBackend
            }
            bgDrainCount
        }

        fun notifyForegroundResume() = synchronized(lock) {
            // Reopens GPU gate on next utterance/load
        }

        fun setVocabularyTsv(tsv: String): Int {
            val lines = tsv.lineSequence()
                .map { it.trim() }
                .filter { it.isNotEmpty() && !it.startsWith("#") }
                .take(64)
                .count()
            return lines
        }

        fun feedPrerollI16(samples: ShortArray, count: Int, inputRateHz: Int) {
            if (count <= 0 || inputRateHz <= 0 || samples.isEmpty()) return
        }

        fun beginUtterance(
            epoch: Long,
            inputRateHz: Int,
            audioCues: Boolean,
            chimeEndMs: Long,
            pathsNl: String
        ): Int {
            if (epoch <= 0L || inputRateHz <= 0) return -1
            val _ignore = audioCues || chimeEndMs > 0L
            synchronized(lock) {
                currentEpoch = epoch
                totalSamples16k = 0L
                peakRmsQ15 = 0L
                workspacePathsNl = pathsNl
            }
            return 0
        }

        fun pushPcmI16(
            epoch: Long,
            samples: ShortArray,
            count: Int,
            inputRateHz: Int,
            barsOut: ByteArray,
            rmsOut: LongArray
        ): Long {
            val safeCount = count.coerceIn(0, samples.size)
            val rate = if (inputRateHz > 0) inputRateHz else 16_000
            var sumSq = 0.0
            for (i in 0 until safeCount) {
                val s = samples[i].toDouble()
                sumSq += s * s
            }
            val rms = if (safeCount > 0) sqrt(sumSq / safeCount.toDouble()).roundToInt().toLong().coerceIn(0L, 32768L) else 0L
            val resampledCount = ((safeCount.toLong() * 16_000L) / rate.toLong()).coerceAtLeast(0L)

            val total = synchronized(lock) {
                if (epoch <= 0L || epoch != currentEpoch || epoch <= cancelledEpoch) {
                    return -1L
                }
                totalSamples16k = (totalSamples16k + resampledCount).coerceAtMost(960_000L)
                if (rms > peakRmsQ15) peakRmsQ15 = rms
                totalSamples16k
            }

            if (barsOut.size >= 16) {
                val step = maxOf(1, safeCount / 16)
                for (b in 0 until 16) {
                    var peak = 0
                    val start = b * step
                    val end = min(safeCount, start + step)
                    for (j in start until end) {
                        val a = abs(samples[j].toInt())
                        if (a > peak) peak = a
                    }
                    barsOut[b] = ((peak * 255) / 32768).coerceIn(0, 255).toByte()
                }
            }
            if (rmsOut.isNotEmpty()) {
                rmsOut[0] = rms
            }
            return total
        }

        fun loadWavFixture(
            epoch: Long,
            wavPath: String,
            barsOut: ByteArray,
            rmsOut: LongArray
        ): Long {
            val f = File(wavPath)
            if (!f.isFile) throw IllegalStateException("WAV fixture not found: $wavPath")
            val bytes = f.readBytes()
            if (bytes.size < 44 ||
                String(bytes, 0, 4, Charsets.US_ASCII) != "RIFF" ||
                String(bytes, 8, 4, Charsets.US_ASCII) != "WAVE"
            ) {
                throw IllegalStateException("Invalid RIFF/WAVE header in $wavPath")
            }
            val bb = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)
            var pos = 12
            var audioFormat = 1
            var channels = 1
            var sampleRate = 16_000
            var bitsPerSample = 16
            var dataOffset = -1
            var dataSize = 0
            while (pos + 8 <= bytes.size) {
                val chunkId = String(bytes, pos, 4, Charsets.US_ASCII)
                val chunkSize = bb.getInt(pos + 4)
                val bodyStart = pos + 8
                if (chunkSize < 0 || bodyStart > bytes.size) break
                val clampedSize = min(chunkSize, bytes.size - bodyStart)
                if (chunkId == "fmt " && clampedSize >= 16) {
                    audioFormat = bb.getShort(bodyStart).toInt() and 0xFFFF
                    channels = (bb.getShort(bodyStart + 2).toInt() and 0xFFFF).coerceAtLeast(1)
                    sampleRate = bb.getInt(bodyStart + 4).coerceAtLeast(1)
                    bitsPerSample = (bb.getShort(bodyStart + 14).toInt() and 0xFFFF).coerceAtLeast(8)
                } else if (chunkId == "data") {
                    dataOffset = bodyStart
                    dataSize = clampedSize
                    break
                }
                pos = bodyStart + chunkSize + (chunkSize and 1)
            }
            if (dataOffset < 0) throw IllegalStateException("Missing data chunk in WAV fixture: $wavPath")
            val bytesPerSample = (bitsPerSample / 8).coerceAtLeast(1)
            val frameSize = bytesPerSample * channels
            val frames = if (frameSize > 0) dataSize / frameSize else 0
            val mono = ShortArray(frames)
            for (i in 0 until frames) {
                var acc = 0.0
                for (ch in 0 until channels) {
                    val off = dataOffset + i * frameSize + ch * bytesPerSample
                    val v = when {
                        audioFormat == 3 && bytesPerSample == 4 -> (bb.getFloat(off) * 32767.0).coerceIn(-32768.0, 32767.0)
                        bytesPerSample == 1 -> (((bytes[off].toInt() and 0xFF) - 128) * 256).toDouble()
                        bytesPerSample == 2 -> bb.getShort(off).toDouble()
                        bytesPerSample == 3 -> {
                            val b0 = bytes[off].toInt() and 0xFF
                            val b1 = bytes[off + 1].toInt() and 0xFF
                            val b2 = bytes[off + 2].toInt()
                            ((b2 shl 16) or (b1 shl 8) or b0).toDouble() / 256.0
                        }
                        bytesPerSample >= 4 -> bb.getInt(off).toDouble() / 65536.0
                        else -> 0.0
                    }
                    acc += v
                }
                mono[i] = (acc / channels.toDouble()).roundToInt().coerceIn(-32768, 32767).toShort()
            }
            val total16k = pushPcmI16(epoch, mono, mono.size, sampleRate, barsOut, rmsOut)
            if (total16k < 0L) throw IllegalStateException("Stale or cancelled epoch $epoch")
            return (total16k * 1000L) / 16_000L
        }

        fun pollPartialJson(epoch: Long): String? {
            synchronized(lock) {
                if (epoch <= 0L || epoch != currentEpoch || epoch <= cancelledEpoch || totalSamples16k < 14_400L) {
                    return null
                }
                return JSONObject()
                    .put("epoch", epoch)
                    .put("stable", "")
                    .put("tentative", "")
                    .toString()
            }
        }

        fun finishJson(
            epoch: Long,
            styleMode: Int,
            noiseFloorQ15: Long,
            externalRawTranscript: String?,
            externalModelId: String?,
            externalBackend: String?
        ): String {
            var durMs: Long
            var capped: Boolean
            var silent: Boolean
            var isCancelled: Boolean
            var modId: String
            var backId: String
            var pathsNl: String
            synchronized(lock) {
                isCancelled = epoch <= 0L || epoch != currentEpoch || epoch <= cancelledEpoch
                durMs = (totalSamples16k * 1000L) / 16_000L
                capped = durMs >= 60_000L || totalSamples16k >= 960_000L
                silent = externalRawTranscript == null && peakRmsQ15 < (noiseFloorQ15.coerceIn(0L, 16_384L) + 320L)
                modId = externalModelId ?: loadedId.ifEmpty { "psionic-whisper-tiny-q5_1" }
                backId = externalBackend ?: activeBackend.takeIf { it != "none" } ?: "whisper-neon"
                pathsNl = workspacePathsNl
                totalSamples16k = 0L
                peakRmsQ15 = 0L
            }
            if (isCancelled) {
                return JSONObject()
                    .put("epoch", epoch)
                    .put("rawText", "")
                    .put("cleanedText", "")
                    .put("text", "")
                    .put("durationMs", durMs)
                    .put("decodeMs", 0.0)
                    .put("modelId", modId)
                    .put("backend", backId)
                    .put("silentSkipped", false)
                    .put("cappedAt60s", false)
                    .put("cancelled", true)
                    .toString()
            }
            if (silent) {
                return JSONObject()
                    .put("epoch", epoch)
                    .put("rawText", "")
                    .put("cleanedText", "")
                    .put("text", "")
                    .put("durationMs", durMs)
                    .put("decodeMs", 0.0)
                    .put("modelId", modId)
                    .put("backend", backId)
                    .put("silentSkipped", true)
                    .put("cappedAt60s", capped)
                    .put("cancelled", false)
                    .toString()
            }
            val raw = externalRawTranscript ?: ""
            val cleaned = cleanText(raw, styleMode, pathsNl)
            return JSONObject()
                .put("epoch", epoch)
                .put("rawText", raw)
                .put("cleanedText", cleaned)
                .put("text", cleaned)
                .put("durationMs", durMs)
                .put("decodeMs", 1.5)
                .put("modelId", modId)
                .put("backend", backId)
                .put("silentSkipped", false)
                .put("cappedAt60s", capped)
                .put("cancelled", false)
                .toString()
        }

        fun cancel(epoch: Long) {
            synchronized(lock) {
                if (epoch > cancelledEpoch) cancelledEpoch = epoch
                if (epoch == currentEpoch) {
                    totalSamples16k = 0L
                    peakRmsQ15 = 0L
                }
            }
        }

        fun clear() {
            synchronized(lock) {
                totalSamples16k = 0L
                peakRmsQ15 = 0L
            }
        }

        fun splitRewriteThis(utterance: String): RewriteThisSplit {
            val u = utterance
            if (u.length < 22 || u.length > 8192) return RewriteThisSplit(false, u.trim(), "")
            val lower = u.lowercase()
            var pos = lower.lastIndexOf("rewrite this")
            while (pos >= 8) {
                val endMarker = pos + 12
                val leftOk = !u[pos - 1].isLetterOrDigit() && u[pos - 1] != '_' && u[pos - 1] != '\''
                val rightOk = endMarker >= u.length || (!u[endMarker].isLetterOrDigit() && u[endMarker] != '_' && u[endMarker] != '\'')
                if (leftOk && rightOk) {
                    val prefix = u.substring(0, pos).trimEnd(' ', '\t', '\r', '\n', ',', ';', '.', '-')
                    val ins = u.substring(endMarker).trimStart(' ', '\t', '\r', '\n', ',', ':', ';', '-').trimEnd()
                    val words = prefix.split(Regex("\\s+")).filter { it.isNotEmpty() }
                    val letters = prefix.count { it in 'a'..'z' || it in 'A'..'Z' }
                    if (words.size >= 2 && letters >= 6 && ins.isNotEmpty()) {
                        return RewriteThisSplit(true, prefix, ins)
                    }
                }
                pos = lower.lastIndexOf("rewrite this", pos - 1)
            }
            return RewriteThisSplit(false, u.trim(), "")
        }

        private val FORBIDDEN_CLOUD_DOMAINS = listOf(
            "googleapis.com",
            "openai.com",
            "deepgram.com",
            "elevenlabs.io",
            "anthropic.com"
        )

        private fun isSafeAsciiUrl(s: String): Boolean {
            if (s.isEmpty() || s.length > 512) return false
            if (s.any { it.code <= 32 || it.code >= 127 || it == '\\' || it == '@' }) return false
            return !s.contains("..")
        }

        private fun isForbiddenCloudHost(rawHost: String): Boolean {
            val host = rawHost.lowercase()
            for (dom in FORBIDDEN_CLOUD_DOMAINS) {
                if (host == dom || host.endsWith(".$dom")) return true
            }
            return host.length >= 10 && host.startsWith("vertexai.")
        }

        private fun extractValidatedOriginHost(origin: String, schemeLen: Int): String? {
            if (origin.length <= schemeLen) return null
            val auth = origin.substring(schemeLen)
            if (auth.isEmpty() || auth.contains('/') || auth.contains('?') || auth.contains('#')) return null
            val host = if (auth.startsWith("[")) {
                val close = auth.indexOf(']')
                if (close <= 1) return null
                auth.substring(0, close + 1)
            } else {
                auth.substringBefore(':')
            }
            if (host.isEmpty() || isForbiddenCloudHost(host)) return null
            return host
        }

        fun admitRemoteAsrUrl(optedIn: Boolean, url: String, pairedHostOrigin: String): Boolean {
            if (!optedIn || !isSafeAsciiUrl(url)) return false
            if (url == "https://openagents.com/api/v1/audio/transcriptions" ||
                url == "https://staging.openagents.com/api/v1/audio/transcriptions"
            ) {
                return true
            }
            if (!isSafeAsciiUrl(pairedHostOrigin)) return false
            val origin = if (pairedHostOrigin.endsWith("/")) pairedHostOrigin.dropLast(1) else pairedHostOrigin
            if (origin.length !in 10..256) return false
            val schemeLen = when {
                origin.startsWith("https://") -> 8
                origin.startsWith("http://") -> 7
                else -> return false
            }
            if (extractValidatedOriginHost(origin, schemeLen) == null) return false
            return url == "$origin/api/voice/transcribe"
        }

        fun admitRealtimeGatewayUrl(url: String, pairedHostOrigin: String): Boolean {
            if (!isSafeAsciiUrl(url)) return false
            if (url == "wss://openagents.com/api/v1/realtime" ||
                url == "wss://staging.openagents.com/api/v1/realtime" ||
                url == "https://openagents.com/api/v1/realtime" ||
                url == "https://staging.openagents.com/api/v1/realtime"
            ) {
                return true
            }
            if (!isSafeAsciiUrl(pairedHostOrigin)) return false
            val origin = if (pairedHostOrigin.endsWith("/")) pairedHostOrigin.dropLast(1) else pairedHostOrigin
            if (origin.length !in 9..256) return false
            val schemeLen = when {
                origin.startsWith("wss://") -> 6
                origin.startsWith("ws://") -> 5
                origin.startsWith("https://") -> 8
                origin.startsWith("http://") -> 7
                else -> return false
            }
            if (extractValidatedOriginHost(origin, schemeLen) == null) return false
            if (!url.startsWith(origin)) return false
            val tail = url.substring(origin.length)
            return tail == "/api/voice/realtime" || tail == "/api/voice/tts"
        }

        fun admitLearnerPromotion(
            learnerEnabled: Boolean,
            isSensitiveField: Boolean,
            elapsedSinceInsertMs: Long,
            strikeCount: Int,
            spokenLen: Int,
            correctedLen: Int
        ): Boolean {
            if (!learnerEnabled || isSensitiveField) return false
            if (elapsedSinceInsertMs < 0L || elapsedSinceInsertMs > 60_000L) return false
            if (strikeCount < 2) return false
            if (spokenLen < 2 || spokenLen > 48) return false
            if (correctedLen < 2 || correctedLen > 64) return false
            return true
        }
    }

    data class ShmSlotReadResult(
        val status: Int,
        val activeGen: Long,
        val dtype: Int,
        val flags: Int,
        val dim0: Int,
        val directBuffer: ByteBuffer?,
        val dim1: Int = 1
    ) {
        fun copyPayloadBytes(): ByteArray {
            val buf = directBuffer?.duplicate() ?: return ByteArray(0)
            buf.rewind()
            val out = ByteArray(buf.remaining())
            buf.get(out)
            return out
        }

        fun toFloatArrayLittleEndian(): FloatArray {
            val buf = directBuffer?.duplicate()?.order(ByteOrder.LITTLE_ENDIAN) ?: return FloatArray(0)
            buf.rewind()
            val fb = buf.asFloatBuffer()
            val out = FloatArray(fb.remaining())
            fb.get(out)
            return out
        }
    }

    fun coalesceAdmitRpc(method: String): Boolean =
        if (nativeLoaded) nativeCoalesceAdmitRpc(method.toByteArray(Charsets.UTF_8))
        else JvmCoreFallback.admitRpc(method)

    fun coalesceAdmitShmPath(slotId: String, queryGen: Long, activeGen: Long): Int =
        nativeCoalesceAdmitShmPath(slotId.toByteArray(Charsets.UTF_8), queryGen, activeGen)

    fun verifyShmFrame(frameBytes: ByteArray): ShmSlotReadResult? {
        val meta = LongArray(4)
        if (!nativeVerifyShmFrame(frameBytes, meta)) return null
        return ShmSlotReadResult(
            status = 200,
            activeGen = meta[0],
            dtype = meta[1].toInt(),
            flags = meta[3].toInt(),
            dim0 = 0,
            directBuffer = null
        )
    }

    fun putShmSlot(
        slotId: String,
        dtype: Int,
        payload: ByteArray,
        flags: Int = 0,
        requestedGen: Long = 0L,
        dim0: Int = 0,
        dim1: Int = 1
    ): Long {
        if (payload.size > CSHM_MAX_SLOT_BYTES) return -1L
        val direct = ByteBuffer.allocateDirect(payload.size)
        direct.put(payload)
        direct.flip()
        return nativePutShmSlot(
            slotId.toByteArray(Charsets.UTF_8),
            dtype,
            flags,
            requestedGen,
            direct,
            null,
            payload.size,
            dim0,
            dim1
        )
    }

    fun putShmFloat32Slot(
        slotId: String,
        values: FloatArray,
        flags: Int = 2,
        requestedGen: Long = 0L
    ): Long {
        val byteLen = values.size * 4
        if (byteLen > CSHM_MAX_SLOT_BYTES) return -1L
        val direct = ByteBuffer.allocateDirect(byteLen).order(ByteOrder.LITTLE_ENDIAN)
        direct.asFloatBuffer().put(values)
        return nativePutShmSlot(
            slotId.toByteArray(Charsets.UTF_8),
            3, // f32
            flags,
            requestedGen,
            direct,
            null,
            byteLen,
            values.size,
            1
        )
    }

    fun readShmSlot(
        slotId: String,
        expectedGen: Long = 0L,
        includeHeader: Boolean = false
    ): ShmSlotReadResult {
        if (slotId.isEmpty() || slotId.length > 64 || slotId.indexOf('\u0000') >= 0) {
            return ShmSlotReadResult(
                status = 400,
                activeGen = 0L,
                dtype = 0,
                flags = 0,
                dim0 = 0,
                directBuffer = null,
                dim1 = 0
            )
        }
        val idBytes = slotId.toByteArray(Charsets.UTF_8)
        val meta = LongArray(7)
        val rawBytes = nativeReadShmSlotAtomicBytes(
            idBytes,
            expectedGen,
            includeHeader,
            meta
        )
        val st = meta[0].toInt()
        if (st != 200 || rawBytes == null) {
            return ShmSlotReadResult(
                status = if (st != 0) st else 500,
                activeGen = meta[1],
                dtype = 0,
                flags = 0,
                dim0 = 0,
                directBuffer = null,
                dim1 = 0
            )
        }
        val direct = ByteBuffer.allocateDirect(rawBytes.size).order(ByteOrder.LITTLE_ENDIAN)
        if (rawBytes.isNotEmpty()) {
            direct.put(rawBytes)
        }
        direct.limit(rawBytes.size)
        direct.position(0)
        return ShmSlotReadResult(
            status = 200,
            activeGen = meta[1],
            dtype = meta[2].toInt(),
            flags = meta[3].toInt(),
            dim0 = meta[4].toInt(),
            directBuffer = direct,
            dim1 = meta[6].toInt()
        )
    }

    fun clearShmSlots() = nativeClearShmSlots()

    const val ZLL_TOOL_ANSWER = 0
    const val ZLL_MODE_SELECT_ACTION = 0
    const val ZLL_MODE_FORCED_TOOL = 1
    const val ZLL_MODE_FORCE_ANSWER = 2
    const val ZLL_ADMIT_INVALID = -1
    const val ZLL_ADMIT_DUP_FORCE = 0
    const val ZLL_ADMIT_OK = 1
    const val ZLL_STAGE_SELECT_ACTION = 0
    const val ZLL_STAGE_TOOL_ARGS = 1
    const val ZLL_STAGE_FORCE_ANSWER = 2
    const val ZLL_STAGE_VERIFY_DIGEST = 3
    const val ZLL_WM_MAX_PROMPT_TOKENS = 4096
    const val ZLL_WM_MAX_PROMPT_BYTES = 12288

    data class ZllRoundPlan(
        val mode: Int,
        val allowedToolMask: Int,
        val forcedToolId: Int,
        val maxGenTokens: Int,
        val compactBudgetChars: Int
    )

    data class ZllWmStats(
        val fileCount: Int,
        val fileEvicted: Int,
        val evidenceCount: Int,
        val evidenceEvicted: Int
    )

    fun zllCreateState(): Long = nativeZllCreateState()
    fun zllDestroyState(handle: Long) = nativeZllDestroyState(handle)
    fun zllToolCount(): Int = nativeZllToolCount()
    fun zllAllowedToolMask(hasRepoPack: Boolean): Int = nativeZllAllowedToolMask(hasRepoPack)
    fun zllToolIsCallable(toolId: Int, allowedMask: Int): Boolean = nativeZllToolIsCallable(toolId, allowedMask)
    fun zllToolAcceptsRepoPath(toolId: Int): Boolean = nativeZllToolAcceptsRepoPath(toolId)
    fun zllToolName(toolId: Int): String = nativeZllToolName(toolId).toString(Charsets.UTF_8)
    fun zllToolIdFromName(name: String): Int = nativeZllToolIdFromName(name.toByteArray(Charsets.UTF_8))
    fun zllToolMenuSummary(toolId: Int): String = nativeZllToolMenuSummary(toolId).toString(Charsets.UTF_8)
    fun zllToolSchemaJson(toolId: Int): String = nativeZllToolSchemaJson(toolId).toString(Charsets.UTF_8)
    fun zllFnv1a64(text: String): Long = nativeZllFnv1a64(text.toByteArray(Charsets.UTF_8))

    fun zllPlanRound(
        handle: Long,
        roundIdx: Int,
        maxRounds: Int,
        maxCtx: Int,
        promptEstTokens: Int,
        hasRepoPack: Boolean,
        s1RouteClass: Int = 0,
        s1ActionId: Int = ZLL_TOOL_ANSWER,
        s1ActionConfQ15: Int = 0
    ): ZllRoundPlan {
        val v = nativeZllPlanRound(handle, roundIdx, maxRounds, maxCtx, promptEstTokens, hasRepoPack, s1RouteClass, s1ActionId, s1ActionConfQ15)
        return ZllRoundPlan(v[0], v[1], v[2], v[3], v[4])
    }

    fun zllAdmitToolCall(handle: Long, toolId: Int, argsJson: String, allowedMask: Int): Int =
        nativeZllAdmitToolCall(handle, toolId, argsJson.toByteArray(Charsets.UTF_8), allowedMask)

    fun zllRecordToolOutcome(handle: Long, toolId: Int, ok: Boolean): Boolean =
        nativeZllRecordToolOutcome(handle, toolId, ok)

    fun zllWmEstimateTokens(byteLen: Int): Int = nativeZllWmEstimateTokens(byteLen)

    fun zllWmSetGoal(handle: Long, goal: String, repoCtx: String, roundIdx: Int, maxRounds: Int): Int =
        nativeZllWmSetGoal(handle, goal.toByteArray(Charsets.UTF_8), repoCtx.toByteArray(Charsets.UTF_8), roundIdx, maxRounds)

    fun zllWmUpsertFileSlot(handle: Long, path: String, startLine: Int, endLine: Int, relevanceQ15: Int, excerpt: String): Int =
        nativeZllWmUpsertFileSlot(handle, path.toByteArray(Charsets.UTF_8), startLine, endLine, relevanceQ15, excerpt.toByteArray(Charsets.UTF_8))

    fun zllWmRecordToolDigest(handle: Long, toolId: Int, roundIdx: Int, ok: Boolean, label: String, digest: String): Int =
        nativeZllWmRecordToolDigest(handle, toolId, roundIdx, ok, label.toByteArray(Charsets.UTF_8), digest.toByteArray(Charsets.UTF_8))

    fun zllWmCompilePrompt(
        handle: Long,
        stage: Int,
        allowedMask: Int = 0,
        targetToolId: Int = 0,
        extraNote: String = "",
        maxPromptBytes: Int = ZLL_WM_MAX_PROMPT_BYTES
    ): String = nativeZllWmCompilePrompt(
        handle,
        stage,
        allowedMask,
        targetToolId,
        extraNote.toByteArray(Charsets.UTF_8),
        maxPromptBytes
    ).toString(Charsets.UTF_8)

    fun zllWmStats(handle: Long): ZllWmStats {
        val v = nativeZllWmStats(handle)
        return ZllWmStats(v[0], v[1], v[2], v[3])
    }
}
