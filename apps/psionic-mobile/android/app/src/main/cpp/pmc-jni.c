// Firm reason: 6 (thin C11 JNI bridge forwarding PmcNativeBridge.kt calls into #authority Coax C11 compiled in Generated/psionic_mobile_core.c).
#include <jni.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include "pmc_zstd.h"
#include "psionic_mobile_core.h"

extern _Bool ed25519_public_key(coax_v_u8 seed32, coax_v_u8 out_pk32);
extern _Bool ed25519_sign(coax_v_u8 seed32, coax_v_u8 message, coax_v_u8 out_sig64);

typedef struct {
  jbyte *elems;
  jsize len;
} pmc_utf8_pin;

static pmc_utf8_pin pmc_pin_bytes(JNIEnv *env, jbyteArray arr) {
  pmc_utf8_pin pin = {NULL, 0};
  if (arr == NULL) {
    return pin;
  }
  pin.len = (*env)->GetArrayLength(env, arr);
  if (pin.len > 0) {
    pin.elems = (*env)->GetByteArrayElements(env, arr, NULL);
  }
  return pin;
}

static void pmc_unpin_bytes(JNIEnv *env, jbyteArray arr, pmc_utf8_pin pin) {
  if (arr != NULL && pin.elems != NULL) {
    (*env)->ReleaseByteArrayElements(env, arr, pin.elems, JNI_ABORT);
  }
}

static coax_string pmc_as_coax_str(pmc_utf8_pin pin) {
  if (pin.elems == NULL || pin.len <= 0) {
    return (coax_string){"", 0};
  }
  return (coax_string){(const char *)pin.elems, (int64_t)pin.len};
}

static coax_v_u8 pmc_as_coax_u8(pmc_utf8_pin pin) {
  static uint8_t empty = 0;
  if (pin.elems == NULL || pin.len <= 0) {
    return (coax_v_u8){&empty, 0};
  }
  return (coax_v_u8){(uint8_t *)pin.elems, (int64_t)pin.len};
}

JNIEXPORT jbyteArray JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeSchemaId(JNIEnv *env, jobject thiz) {
  (void)thiz;
  coax_string s = pmc_schema_id();
  jsize len = s.count > 0 ? (jsize)s.count : 0;
  jbyteArray out = (*env)->NewByteArray(env, len);
  if (out != NULL && len > 0) {
    (*env)->SetByteArrayRegion(env, out, 0, len, (const jbyte *)s.data);
  }
  return out;
}

JNIEXPORT jboolean JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeAdmitRpc(
    JNIEnv *env,
    jobject thiz,
    jbyteArray methodUtf8
) {
  (void)thiz;
  pmc_utf8_pin pin = pmc_pin_bytes(env, methodUtf8);
  bool ok = pmc_admit_rpc(pmc_as_coax_str(pin));
  pmc_unpin_bytes(env, methodUtf8, pin);
  return ok ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jboolean JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeAdmitSchemePath(
    JNIEnv *env,
    jobject thiz,
    jbyteArray hostUtf8,
    jbyteArray relPathUtf8
) {
  (void)thiz;
  pmc_utf8_pin hostPin = pmc_pin_bytes(env, hostUtf8);
  pmc_utf8_pin pathPin = pmc_pin_bytes(env, relPathUtf8);
  bool ok = pmc_admit_scheme_path(pmc_as_coax_str(hostPin), pmc_as_coax_str(pathPin));
  pmc_unpin_bytes(env, relPathUtf8, pathPin);
  pmc_unpin_bytes(env, hostUtf8, hostPin);
  return ok ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jboolean JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeAdmitDevOrigin(
    JNIEnv *env,
    jobject thiz,
    jboolean isDebug,
    jbyteArray originUtf8
) {
  (void)thiz;
  pmc_utf8_pin pin = pmc_pin_bytes(env, originUtf8);
  bool ok = pmc_admit_dev_origin(isDebug == JNI_TRUE, pmc_as_coax_str(pin));
  pmc_unpin_bytes(env, originUtf8, pin);
  return ok ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jlong JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativePingAck(
    JNIEnv *env,
    jobject thiz,
    jlong seq
) {
  (void)env;
  (void)thiz;
  return (jlong)pmc_ping_ack((int64_t)seq);
}

JNIEXPORT jboolean JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeLabelIsClean(
    JNIEnv *env,
    jobject thiz,
    jbyteArray labelUtf8
) {
  (void)thiz;
  pmc_utf8_pin pin = pmc_pin_bytes(env, labelUtf8);
  bool ok = pmc_label_is_clean(pmc_as_coax_str(pin));
  pmc_unpin_bytes(env, labelUtf8, pin);
  return ok ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jboolean JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeAdmitCandidateUrl(
    JNIEnv *env,
    jobject thiz,
    jbyteArray urlUtf8
) {
  (void)thiz;
  pmc_utf8_pin pin = pmc_pin_bytes(env, urlUtf8);
  bool ok = pmc_admit_candidate_url(pmc_as_coax_str(pin));
  pmc_unpin_bytes(env, urlUtf8, pin);
  return ok ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jboolean JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeShouldReplaceWinner(
    JNIEnv *env,
    jobject thiz,
    jboolean hasCurrent,
    jlong curRttMs,
    jboolean candAuthed,
    jboolean candServerMatch,
    jlong candRttMs
) {
  (void)env;
  (void)thiz;
  bool ok = pmc_should_replace_winner(
      hasCurrent == JNI_TRUE,
      (int64_t)curRttMs,
      candAuthed == JNI_TRUE,
      candServerMatch == JNI_TRUE,
      (int64_t)candRttMs
  );
  return ok ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jboolean JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeCanInlineApprove(
    JNIEnv *env,
    jobject thiz,
    jboolean isTruncated,
    jboolean hasApprovalId
) {
  (void)env;
  (void)thiz;
  return pmc_can_inline_approve(isTruncated == JNI_TRUE, hasApprovalId == JNI_TRUE)
      ? JNI_TRUE
      : JNI_FALSE;
}

JNIEXPORT jboolean JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeVerifyHostProof(
    JNIEnv *env,
    jobject thiz,
    jboolean routeIsRemote,
    jboolean hasPinnedKey,
    jbyteArray pinnedPk32,
    jbyteArray msgBytes,
    jbyteArray sig64,
    jboolean serverIdMatch,
    jlong proofAgeSec
) {
  (void)thiz;
  pmc_utf8_pin pkPin = pmc_pin_bytes(env, pinnedPk32);
  pmc_utf8_pin msgPin = pmc_pin_bytes(env, msgBytes);
  pmc_utf8_pin sigPin = pmc_pin_bytes(env, sig64);
  bool ok = pmc_verify_host_proof(
      routeIsRemote == JNI_TRUE,
      hasPinnedKey == JNI_TRUE,
      pmc_as_coax_u8(pkPin),
      pmc_as_coax_u8(msgPin),
      pmc_as_coax_u8(sigPin),
      serverIdMatch == JNI_TRUE,
      (int64_t)proofAgeSec
  );
  pmc_unpin_bytes(env, sig64, sigPin);
  pmc_unpin_bytes(env, msgBytes, msgPin);
  pmc_unpin_bytes(env, pinnedPk32, pkPin);
  return ok ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jlong JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeFuzzyScore(
    JNIEnv *env,
    jobject thiz,
    jbyteArray candidateUtf8,
    jbyteArray queryUtf8
) {
  (void)thiz;
  pmc_utf8_pin candPin = pmc_pin_bytes(env, candidateUtf8);
  pmc_utf8_pin queryPin = pmc_pin_bytes(env, queryUtf8);
  int64_t score = pmc_fuzzy_score(pmc_as_coax_str(candPin), pmc_as_coax_str(queryPin));
  pmc_unpin_bytes(env, queryUtf8, queryPin);
  pmc_unpin_bytes(env, candidateUtf8, candPin);
  return (jlong)score;
}

JNIEXPORT jintArray JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeFuzzyScoreBatch(
    JNIEnv *env,
    jobject thiz,
    jbyteArray packedNewlineUtf8,
    jint candidateCount,
    jbyteArray queryUtf8
) {
  (void)thiz;
  if (candidateCount <= 0) {
    return (*env)->NewIntArray(env, 0);
  }
  jintArray out = (*env)->NewIntArray(env, candidateCount);
  if (out == NULL) {
    return NULL;
  }
  pmc_utf8_pin packPin = pmc_pin_bytes(env, packedNewlineUtf8);
  pmc_utf8_pin queryPin = pmc_pin_bytes(env, queryUtf8);
  coax_string qStr = pmc_as_coax_str(queryPin);
  jint *scores = (jint *)malloc((size_t)candidateCount * sizeof(jint));
  if (scores != NULL) {
    const char *base = packPin.elems != NULL ? (const char *)packPin.elems : "";
    jsize totalLen = packPin.len;
    jsize lineStart = 0;
    jint idx = 0;
    for (jsize pos = 0; pos <= totalLen && idx < candidateCount; pos++) {
      if (pos == totalLen || base[pos] == '\n') {
        coax_string cand = {base + lineStart, (int64_t)(pos - lineStart)};
        scores[idx++] = (jint)pmc_fuzzy_score(cand, qStr);
        lineStart = pos + 1;
      }
    }
    while (idx < candidateCount) {
      scores[idx++] = -1;
    }
    (*env)->SetIntArrayRegion(env, out, 0, candidateCount, scores);
    free(scores);
  }
  pmc_unpin_bytes(env, queryUtf8, queryPin);
  pmc_unpin_bytes(env, packedNewlineUtf8, packPin);
  return out;
}

JNIEXPORT jbyteArray JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativePmuSchemaId(JNIEnv *env, jobject thiz) {
  (void)thiz;
  coax_string s = pmu_schema_id();
  jsize len = s.count > 0 ? (jsize)s.count : 0;
  jbyteArray out = (*env)->NewByteArray(env, len);
  if (out != NULL && len > 0) {
    (*env)->SetByteArrayRegion(env, out, 0, len, (const jbyte *)s.data);
  }
  return out;
}

JNIEXPORT jboolean JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativePmuAdmitAssetPath(
    JNIEnv *env,
    jobject thiz,
    jbyteArray relPathUtf8
) {
  (void)thiz;
  pmc_utf8_pin pin = pmc_pin_bytes(env, relPathUtf8);
  bool ok = pmu_admit_asset_path(pmc_as_coax_str(pin));
  pmc_unpin_bytes(env, relPathUtf8, pin);
  return ok ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jboolean JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativePmuVerifyAndAdmitManifest(
    JNIEnv *env,
    jobject thiz,
    jbyteArray canonicalMsg,
    jbyteArray sig64,
    jbyteArray manifestFpUtf8,
    jbyteArray hostFpUtf8,
    jlong generation,
    jlong embeddedGen,
    jlong activeGen,
    jlong quarantinedGen,
    jbyteArray pathsNewlineSepUtf8
) {
  (void)thiz;
  pmc_utf8_pin msgPin = pmc_pin_bytes(env, canonicalMsg);
  pmc_utf8_pin sigPin = pmc_pin_bytes(env, sig64);
  pmc_utf8_pin mfpPin = pmc_pin_bytes(env, manifestFpUtf8);
  pmc_utf8_pin hfpPin = pmc_pin_bytes(env, hostFpUtf8);
  pmc_utf8_pin pathsPin = pmc_pin_bytes(env, pathsNewlineSepUtf8);

  bool ok = pmu_verify_and_admit_manifest(
      pmc_as_coax_u8(msgPin),
      pmc_as_coax_u8(sigPin),
      pmc_as_coax_str(mfpPin),
      pmc_as_coax_str(hfpPin),
      (int64_t)generation,
      (int64_t)embeddedGen,
      (int64_t)activeGen,
      (int64_t)quarantinedGen,
      pmc_as_coax_str(pathsPin)
  );

  pmc_unpin_bytes(env, pathsNewlineSepUtf8, pathsPin);
  pmc_unpin_bytes(env, hostFpUtf8, hfpPin);
  pmc_unpin_bytes(env, manifestFpUtf8, mfpPin);
  pmc_unpin_bytes(env, sig64, sigPin);
  pmc_unpin_bytes(env, canonicalMsg, msgPin);
  return ok ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jboolean JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativePmuVerifyAndAdmitManifestWithKey(
    JNIEnv *env,
    jobject thiz,
    jbyteArray pubkey32,
    jbyteArray canonicalMsg,
    jbyteArray sig64,
    jbyteArray manifestFpUtf8,
    jbyteArray hostFpUtf8,
    jlong generation,
    jlong embeddedGen,
    jlong activeGen,
    jlong quarantinedGen,
    jbyteArray pathsNewlineSepUtf8
) {
  (void)thiz;
  pmc_utf8_pin pkPin = pmc_pin_bytes(env, pubkey32);
  pmc_utf8_pin msgPin = pmc_pin_bytes(env, canonicalMsg);
  pmc_utf8_pin sigPin = pmc_pin_bytes(env, sig64);
  pmc_utf8_pin mfpPin = pmc_pin_bytes(env, manifestFpUtf8);
  pmc_utf8_pin hfpPin = pmc_pin_bytes(env, hostFpUtf8);
  pmc_utf8_pin pathsPin = pmc_pin_bytes(env, pathsNewlineSepUtf8);

  bool ok = pmu_verify_and_admit_manifest_with_key(
      pmc_as_coax_u8(pkPin),
      pmc_as_coax_u8(msgPin),
      pmc_as_coax_u8(sigPin),
      pmc_as_coax_str(mfpPin),
      pmc_as_coax_str(hfpPin),
      (int64_t)generation,
      (int64_t)embeddedGen,
      (int64_t)activeGen,
      (int64_t)quarantinedGen,
      pmc_as_coax_str(pathsPin)
  );

  pmc_unpin_bytes(env, pathsNewlineSepUtf8, pathsPin);
  pmc_unpin_bytes(env, hostFpUtf8, hfpPin);
  pmc_unpin_bytes(env, manifestFpUtf8, mfpPin);
  pmc_unpin_bytes(env, sig64, sigPin);
  pmc_unpin_bytes(env, canonicalMsg, msgPin);
  pmc_unpin_bytes(env, pubkey32, pkPin);
  return ok ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jlong JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativePmuSelectBootSlot(
    JNIEnv *env,
    jobject thiz,
    jlong embeddedGen,
    jlong activeGen,
    jlong stagedGen,
    jlong stagedStrikes,
    jlong quarantinedGen
) {
  (void)env;
  (void)thiz;
  return (jlong)pmu_select_boot_slot(
      (int64_t)embeddedGen,
      (int64_t)activeGen,
      (int64_t)stagedGen,
      (int64_t)stagedStrikes,
      (int64_t)quarantinedGen
  );
}

JNIEXPORT jboolean JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativePmuShouldQuarantineStrikes(
    JNIEnv *env,
    jobject thiz,
    jlong strikes
) {
  (void)env;
  (void)thiz;
  return pmu_should_quarantine_strikes((int64_t)strikes) ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jboolean JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativePmuCanApplyLiveReload(
    JNIEnv *env,
    jobject thiz,
    jboolean voiceActive,
    jboolean turnActive,
    jboolean approvalPending,
    jboolean hasUnsentDraft
) {
  (void)env;
  (void)thiz;
  bool ok = pmu_can_apply_live_reload(
      voiceActive == JNI_TRUE,
      turnActive == JNI_TRUE,
      approvalPending == JNI_TRUE,
      hasUnsentDraft == JNI_TRUE
  );
  return ok ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jbyteArray JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeZstdDecompress(
    JNIEnv *env,
    jobject thiz,
    jbyteArray zstdBytes,
    jlong maxOutBytes
) {
  (void)thiz;
  if (zstdBytes == NULL || maxOutBytes <= 0) {
    return NULL;
  }
  pmc_utf8_pin pin = pmc_pin_bytes(env, zstdBytes);
  if (pin.elems == NULL || pin.len <= 0) {
    pmc_unpin_bytes(env, zstdBytes, pin);
    return NULL;
  }
  uint8_t *outBuf = NULL;
  size_t outLen = 0;
  pmc_zstd_status st = pmc_zstd_decompress(
      (const uint8_t *)pin.elems,
      (size_t)pin.len,
      (size_t)maxOutBytes,
      &outBuf,
      &outLen
  );
  pmc_unpin_bytes(env, zstdBytes, pin);
  if (st != PMC_ZSTD_OK || outBuf == NULL || outLen > 0x7FFFFFFFU) {
    pmc_zstd_free(outBuf);
    return NULL;
  }
  jbyteArray result = (*env)->NewByteArray(env, (jsize)outLen);
  if (result != NULL && outLen > 0) {
    (*env)->SetByteArrayRegion(env, result, 0, (jsize)outLen, (const jbyte *)outBuf);
  }
  pmc_zstd_free(outBuf);
  return result;
}

JNIEXPORT jbyteArray JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeEd25519PublicKey(
    JNIEnv *env,
    jobject thiz,
    jbyteArray seed32
) {
  (void)thiz;
  pmc_utf8_pin seedPin = pmc_pin_bytes(env, seed32);
  uint8_t pk[32] = {0};
  bool ok = ed25519_public_key(pmc_as_coax_u8(seedPin), (coax_v_u8){pk, 32});
  pmc_unpin_bytes(env, seed32, seedPin);
  if (!ok) return NULL;
  jbyteArray out = (*env)->NewByteArray(env, 32);
  if (out != NULL) {
    (*env)->SetByteArrayRegion(env, out, 0, 32, (const jbyte *)pk);
  }
  return out;
}

JNIEXPORT jbyteArray JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeEd25519Sign(
    JNIEnv *env,
    jobject thiz,
    jbyteArray seed32,
    jbyteArray msgBytes
) {
  (void)thiz;
  pmc_utf8_pin seedPin = pmc_pin_bytes(env, seed32);
  pmc_utf8_pin msgPin = pmc_pin_bytes(env, msgBytes);
  uint8_t sig[64] = {0};
  bool ok = ed25519_sign(
      pmc_as_coax_u8(seedPin),
      pmc_as_coax_u8(msgPin),
      (coax_v_u8){sig, 64}
  );
  pmc_unpin_bytes(env, msgBytes, msgPin);
  pmc_unpin_bytes(env, seed32, seedPin);
  if (!ok) return NULL;
  jbyteArray out = (*env)->NewByteArray(env, 64);
  if (out != NULL) {
    (*env)->SetByteArrayRegion(env, out, 0, 64, (const jbyte *)sig);
  }
  return out;
}

JNIEXPORT jlong JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeVadRmsQ15(
    JNIEnv *env,
    jobject thiz,
    jbyteArray pcmI16Le,
    jlong sampleCount
) {
  (void)thiz;
  pmc_utf8_pin pin = pmc_pin_bytes(env, pcmI16Le);
  int64_t rms = pmc_vad_rms_q15(pmc_as_coax_u8(pin), (int64_t)sampleCount);
  pmc_unpin_bytes(env, pcmI16Le, pin);
  return (jlong)rms;
}

JNIEXPORT jboolean JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeEchoBargeInAdmit(
    JNIEnv *env,
    jobject thiz,
    jlong micRms,
    jlong speakerRefRms,
    jlong echoTailMs,
    jlong noiseFloorRms,
    jlong consecutiveSpeechFrames
) {
  (void)env;
  (void)thiz;
  bool ok = pmc_echo_barge_in_admit(
      (int64_t)micRms,
      (int64_t)speakerRefRms,
      (int64_t)echoTailMs,
      (int64_t)noiseFloorRms,
      (int64_t)consecutiveSpeechFrames
  );
  return ok ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jlong JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeNextTtsSentenceEnd(
    JNIEnv *env,
    jobject thiz,
    jbyteArray textUtf8,
    jlong minChars,
    jboolean allowEndOfBuffer
) {
  (void)thiz;
  pmc_utf8_pin pin = pmc_pin_bytes(env, textUtf8);
  int64_t endIdx = pmc_next_tts_sentence_end(
      pmc_as_coax_str(pin),
      (int64_t)minChars,
      allowEndOfBuffer == JNI_TRUE
  );
  pmc_unpin_bytes(env, textUtf8, pin);
  return (jlong)endIdx;
}
