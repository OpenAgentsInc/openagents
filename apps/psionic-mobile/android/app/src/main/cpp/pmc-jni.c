// Firm reason: 6 (thin C11 JNI bridge forwarding PmcNativeBridge.kt calls into #authority Coax C11 compiled in Generated/psionic_mobile_core.c).
#include <jni.h>
#include <pthread.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include "pmc_zstd.h"
#include "pmc_zealot.h"
#include "pmc_voice.h"
#include "psionic_mobile_core.h"
#include "coalesce_core.h"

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

static jbyteArray pmc_cstr_to_jbytes(JNIEnv *env, const char *s) {
  const char *safe = s != NULL ? s : "";
  jsize len = (jsize)strlen(safe);
  jbyteArray out = (*env)->NewByteArray(env, len);
  if (out != NULL && len > 0) {
    (*env)->SetByteArrayRegion(env, out, 0, len, (const jbyte *)safe);
  }
  return out;
}

static char *pmc_dup_nul_utf8(JNIEnv *env, jbyteArray arr) {
  pmc_utf8_pin pin = pmc_pin_bytes(env, arr);
  size_t len = pin.len > 0 ? (size_t)pin.len : 0;
  char *buf = (char *)malloc(len + 1);
  if (buf != NULL) {
    if (len > 0 && pin.elems != NULL) memcpy(buf, pin.elems, len);
    buf[len] = '\0';
  }
  pmc_unpin_bytes(env, arr, pin);
  return buf;
}

JNIEXPORT jbyteArray JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeZealotExpectedZq8Sha256(JNIEnv *env, jobject thiz) {
  (void)thiz;
  return pmc_cstr_to_jbytes(env, pmc_zealot_expected_zq8_sha256());
}

JNIEXPORT jbyteArray JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeZealotExpectedConfigSha256(JNIEnv *env, jobject thiz) {
  (void)thiz;
  return pmc_cstr_to_jbytes(env, pmc_zealot_expected_config_sha256());
}

JNIEXPORT jbyteArray JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeZealotExpectedZbpeSha256(JNIEnv *env, jobject thiz) {
  (void)thiz;
  return pmc_cstr_to_jbytes(env, pmc_zealot_expected_zbpe_sha256());
}

JNIEXPORT jboolean JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeZealotAdmitDownloadUrl(
    JNIEnv *env, jobject thiz, jboolean isDebug, jbyteArray urlUtf8
) {
  (void)thiz;
  char *u = pmc_dup_nul_utf8(env, urlUtf8);
  bool ok = u != NULL && pmc_zealot_admit_download_url(isDebug == JNI_TRUE, u);
  free(u);
  return ok ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jboolean JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeZealotAdmitBundlePins(
    JNIEnv *env, jobject thiz,
    jbyteArray zq8Sha, jlong zq8Bytes,
    jbyteArray cfgSha, jlong cfgBytes,
    jbyteArray zbpeSha, jlong zbpeBytes
) {
  (void)thiz;
  char *s1 = pmc_dup_nul_utf8(env, zq8Sha);
  char *s2 = pmc_dup_nul_utf8(env, cfgSha);
  char *s3 = pmc_dup_nul_utf8(env, zbpeSha);
  bool ok = (s1 && s2 && s3) &&
      pmc_zealot_admit_bundle_pins(s1, (int64_t)zq8Bytes, s2, (int64_t)cfgBytes, s3, (int64_t)zbpeBytes);
  free(s1); free(s2); free(s3);
  return ok ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jboolean JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeZealotAdmitJetsamHeadroom(
    JNIEnv *env, jobject thiz, jlong availBytes, jlong plannedDirtyBytes, jlong minReserveBytes
) {
  (void)env; (void)thiz;
  return pmc_zealot_admit_jetsam_headroom(
      (int64_t)availBytes, (int64_t)plannedDirtyBytes, (int64_t)minReserveBytes
  ) ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jint JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeZealotCombineLayer1AndZealot(
    JNIEnv *env, jobject thiz, jint l1Verdict, jint zealotVerdict
) {
  (void)env; (void)thiz;
  return (jint)pmc_zealot_combine_layer1_and_zealot((int)l1Verdict, (int)zealotVerdict);
}

JNIEXPORT jdouble JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeZealotLoad(
    JNIEnv *env, jobject thiz,
    jbyteArray modelDirUtf8,
    jbyteArray zq8Sha, jlong zq8Bytes,
    jbyteArray cfgSha, jlong cfgBytes,
    jbyteArray zbpeSha, jlong zbpeBytes,
    jlong availBytes, jint preferredBackend
) {
  (void)thiz;
  char *dir = pmc_dup_nul_utf8(env, modelDirUtf8);
  char *s1  = pmc_dup_nul_utf8(env, zq8Sha);
  char *s2  = pmc_dup_nul_utf8(env, cfgSha);
  char *s3  = pmc_dup_nul_utf8(env, zbpeSha);
  char err[512] = {0};
  double loadMs = 0.0;
  int rc = pmc_zealot_load(
      dir, s1, (int64_t)zq8Bytes, s2, (int64_t)cfgBytes, s3, (int64_t)zbpeBytes,
      (int64_t)availBytes, (int)preferredBackend, &loadMs, err, sizeof(err)
  );
  free(dir); free(s1); free(s2); free(s3);
  if (rc != 0) {
    jclass exCls = (*env)->FindClass(env, "java/lang/IllegalStateException");
    if (exCls != NULL) (*env)->ThrowNew(env, exCls, err[0] ? err : "pmc_zealot_load failed");
    return -1.0;
  }
  return (jdouble)loadMs;
}

JNIEXPORT void JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeZealotUnload(JNIEnv *env, jobject thiz) {
  (void)env; (void)thiz;
  pmc_zealot_unload();
}

JNIEXPORT jboolean JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeZealotIsLoaded(JNIEnv *env, jobject thiz) {
  (void)env; (void)thiz;
  return pmc_zealot_is_loaded() ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT void JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeZealotSetPreferredBackend(
    JNIEnv *env, jobject thiz, jint backend
) {
  (void)env; (void)thiz;
  pmc_zealot_set_preferred_backend((int)backend);
}

JNIEXPORT jint JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeZealotGetPreferredBackend(JNIEnv *env, jobject thiz) {
  (void)env; (void)thiz;
  return (jint)pmc_zealot_get_preferred_backend();
}

JNIEXPORT void JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeZealotSetThermalState(
    JNIEnv *env, jobject thiz, jint thermalState
) {
  (void)env; (void)thiz;
  pmc_zealot_set_thermal_state((int)thermalState);
}

JNIEXPORT jint JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeZealotGetThermalState(JNIEnv *env, jobject thiz) {
  (void)env; (void)thiz;
  return (jint)pmc_zealot_get_thermal_state();
}

JNIEXPORT jlong JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeZealotNotifyBackgroundDrain(
    JNIEnv *env, jobject thiz, jdouble maxWaitMs
) {
  (void)env; (void)thiz;
  return (jlong)pmc_zealot_notify_background_drain((double)maxWaitMs);
}

JNIEXPORT void JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeZealotNotifyForegroundResume(
    JNIEnv *env, jobject thiz
) {
  (void)env; (void)thiz;
  pmc_zealot_notify_foreground_resume();
}

JNIEXPORT jlong JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeZealotBgDrainCount(JNIEnv *env, jobject thiz) {
  (void)env; (void)thiz;
  return (jlong)pmc_zealot_bg_drain_count();
}

JNIEXPORT jboolean JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeZealotGpuGateOpen(JNIEnv *env, jobject thiz) {
  (void)env; (void)thiz;
  return pmc_zealot_gpu_gate_open() ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jboolean JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeZealotMetalAvailable(JNIEnv *env, jobject thiz) {
  (void)env; (void)thiz;
  return pmc_zealot_metal_available() ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jlong JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeZealotCleanMmapBytes(JNIEnv *env, jobject thiz) {
  (void)env; (void)thiz;
  return (jlong)pmc_zealot_clean_mmap_bytes();
}

JNIEXPORT jlong JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeZealotGpuScratchBytes(JNIEnv *env, jobject thiz) {
  (void)env; (void)thiz;
  return (jlong)pmc_zealot_gpu_scratch_bytes();
}

JNIEXPORT jbyteArray JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeZealotActiveBackendId(JNIEnv *env, jobject thiz) {
  (void)thiz;
  return pmc_cstr_to_jbytes(env, pmc_zealot_active_backend_id());
}

JNIEXPORT jbyteArray JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeZealotDeviceName(JNIEnv *env, jobject thiz) {
  (void)thiz;
  return pmc_cstr_to_jbytes(env, pmc_zealot_device_name());
}

JNIEXPORT jfloat JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeZealotTCalComplete(JNIEnv *env, jobject thiz) {
  (void)env; (void)thiz;
  return (jfloat)pmc_zealot_t_cal_complete();
}

JNIEXPORT jfloat JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeZealotTCalDestructive(JNIEnv *env, jobject thiz) {
  (void)env; (void)thiz;
  return (jfloat)pmc_zealot_t_cal_destructive();
}

JNIEXPORT jfloat JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeZealotTCalGate(JNIEnv *env, jobject thiz) {
  (void)env; (void)thiz;
  return (jfloat)pmc_zealot_t_cal_gate();
}

JNIEXPORT jlong JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeZealotSampleDirtyRssBytes(JNIEnv *env, jobject thiz) {
  (void)env; (void)thiz;
  return (jlong)pmc_zealot_sample_dirty_rss_bytes();
}

JNIEXPORT jlong JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeZealotSampleAvailHeadroomBytes(JNIEnv *env, jobject thiz) {
  (void)env; (void)thiz;
  return (jlong)pmc_zealot_sample_avail_headroom_bytes();
}

JNIEXPORT jbyteArray JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeZealotProbeJson(
    JNIEnv *env, jobject thiz, jbyteArray reqJsonUtf8
) {
  (void)thiz;
  char *req = pmc_dup_nul_utf8(env, reqJsonUtf8);
  char *outJson = NULL;
  size_t outLen = 0;
  char err[512] = {0};
  int rc = pmc_zealot_probe_json(req ? req : "{}", req ? strlen(req) : 2, &outJson, &outLen, err, sizeof(err));
  free(req);
  if (rc != 0 || outJson == NULL) {
    pmc_zealot_free_str(outJson);
    jclass exCls = (*env)->FindClass(env, "java/lang/IllegalStateException");
    if (exCls != NULL) (*env)->ThrowNew(env, exCls, err[0] ? err : "pmc_zealot_probe_json failed");
    return NULL;
  }
  jbyteArray res = (*env)->NewByteArray(env, (jsize)outLen);
  if (res != NULL && outLen > 0) {
    (*env)->SetByteArrayRegion(env, res, 0, (jsize)outLen, (const jbyte *)outJson);
  }
  pmc_zealot_free_str(outJson);
  return res;
}

JNIEXPORT jbyteArray JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeZealotRunBenchJson(
    JNIEnv *env, jobject thiz,
    jbyteArray modelDirUtf8,
    jbyteArray zq8Sha, jlong zq8Bytes,
    jbyteArray cfgSha, jlong cfgBytes,
    jbyteArray zbpeSha, jlong zbpeBytes,
    jlong availBytes, jboolean runLeakDrill, jboolean leakDrillOnly
) {
  (void)thiz;
  char *dir = pmc_dup_nul_utf8(env, modelDirUtf8);
  char *s1  = pmc_dup_nul_utf8(env, zq8Sha);
  char *s2  = pmc_dup_nul_utf8(env, cfgSha);
  char *s3  = pmc_dup_nul_utf8(env, zbpeSha);
  char *outJson = NULL;
  size_t outLen = 0;
  char err[512] = {0};
  int rc = pmc_zealot_run_bench_json(
      dir, s1, (int64_t)zq8Bytes, s2, (int64_t)cfgBytes, s3, (int64_t)zbpeBytes,
      (int64_t)availBytes, runLeakDrill == JNI_TRUE ? 1 : 0, leakDrillOnly == JNI_TRUE ? 1 : 0,
      &outJson, &outLen, err, sizeof(err)
  );
  free(dir); free(s1); free(s2); free(s3);
  if (rc != 0 || outJson == NULL) {
    pmc_zealot_free_str(outJson);
    jclass exCls = (*env)->FindClass(env, "java/lang/IllegalStateException");
    if (exCls != NULL) (*env)->ThrowNew(env, exCls, err[0] ? err : "pmc_zealot_run_bench_json failed");
    return NULL;
  }
  jbyteArray res = (*env)->NewByteArray(env, (jsize)outLen);
  if (res != NULL && outLen > 0) {
    (*env)->SetByteArrayRegion(env, res, 0, (jsize)outLen, (const jbyte *)outJson);
  }
  pmc_zealot_free_str(outJson);
  return res;
}

JNIEXPORT jint JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeZealotMountCartridgeFile(
    JNIEnv *env, jobject thiz, jbyteArray zct1PathUtf8
) {
  (void)thiz;
  char *path = pmc_dup_nul_utf8(env, zct1PathUtf8);
  int rc = pmc_zealot_mount_cartridge_file(path != NULL ? path : "");
  free(path);
  return (jint)rc;
}

/* ============================================================================
   Wave V1 (#15073) — Coalesce Native Voice & @psionic/whisper JNI Bindings
   ============================================================================ */

static char *pmc_dup_nul_utf8_checked(JNIEnv *env, jbyteArray arr, bool *outHasEmbeddedNul) {
  if (outHasEmbeddedNul != NULL) {
    *outHasEmbeddedNul = false;
  }
  if (arr == NULL) {
    return NULL;
  }
  pmc_utf8_pin pin = pmc_pin_bytes(env, arr);
  size_t len = pin.len > 0 ? (size_t)pin.len : 0;
  if (outHasEmbeddedNul != NULL && len > 0 && pin.elems != NULL) {
    if (memchr(pin.elems, '\0', len) != NULL) {
      *outHasEmbeddedNul = true;
    }
  }
  char *buf = (char *)malloc(len + 1);
  if (buf != NULL) {
    if (len > 0 && pin.elems != NULL) {
      memcpy(buf, pin.elems, len);
    }
    buf[len] = '\0';
  }
  pmc_unpin_bytes(env, arr, pin);
  return buf;
}

JNIEXPORT jboolean JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeVoiceAdmitDownloadUrl(
    JNIEnv *env, jobject thiz, jboolean isDebug, jbyteArray urlUtf8
) {
  (void)thiz;
  bool hasNul = false;
  char *url = pmc_dup_nul_utf8_checked(env, urlUtf8, &hasNul);
  bool ok = (url != NULL && !hasNul) && pmc_voice_admit_download_url(isDebug == JNI_TRUE, url);
  free(url);
  return ok ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jboolean JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeVoiceAdmitModelPin(
    JNIEnv *env, jobject thiz, jbyteArray modelIdUtf8, jbyteArray sha256HexUtf8, jlong byteLen
) {
  (void)thiz;
  bool idNul = false;
  bool shaNul = false;
  char *modelId = pmc_dup_nul_utf8_checked(env, modelIdUtf8, &idNul);
  char *sha256Hex = pmc_dup_nul_utf8_checked(env, sha256HexUtf8, &shaNul);
  bool ok = (modelId != NULL && sha256Hex != NULL && !idNul && !shaNul) &&
      pmc_voice_admit_model_pin(modelId, sha256Hex, (int64_t)byteLen);
  free(modelId);
  free(sha256Hex);
  return ok ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jlong JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeVoiceExpectedModelBytes(
    JNIEnv *env, jobject thiz, jbyteArray modelIdUtf8
) {
  (void)thiz;
  bool idNul = false;
  char *modelId = pmc_dup_nul_utf8_checked(env, modelIdUtf8, &idNul);
  int64_t expected = (modelId != NULL && !idNul) ? pmc_voice_expected_model_bytes(modelId) : -1;
  free(modelId);
  return (jlong)expected;
}

JNIEXPORT jint JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeVoiceChunk64mCount(
    JNIEnv *env, jobject thiz, jbyteArray modelIdUtf8
) {
  (void)thiz;
  bool idNul = false;
  char *modelId = pmc_dup_nul_utf8_checked(env, modelIdUtf8, &idNul);
  int cnt = (modelId != NULL && !idNul) ? pmc_voice_chunk_64m_count(modelId) : 0;
  free(modelId);
  return (jint)cnt;
}

JNIEXPORT jboolean JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeVoiceAdmitChunk64m(
    JNIEnv *env, jobject thiz, jbyteArray modelIdUtf8, jint chunkIdx, jbyteArray chunkSha256Utf8
) {
  (void)thiz;
  bool idNul = false;
  bool shaNul = false;
  char *modelId = pmc_dup_nul_utf8_checked(env, modelIdUtf8, &idNul);
  char *sha256Hex = pmc_dup_nul_utf8_checked(env, chunkSha256Utf8, &shaNul);
  bool ok = (modelId != NULL && sha256Hex != NULL && !idNul && !shaNul) &&
      pmc_voice_admit_chunk_64m(modelId, (int)chunkIdx, sha256Hex);
  free(modelId);
  free(sha256Hex);
  return ok ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jboolean JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeVoiceAdmitPackHeadroom(
    JNIEnv *env,
    jobject thiz,
    jbyteArray modelIdUtf8,
    jlong availBytes,
    jlong plannedDirtyBytes,
    jlong minReserveBytes
) {
  (void)thiz;
  bool idNul = false;
  char *modelId = pmc_dup_nul_utf8_checked(env, modelIdUtf8, &idNul);
  bool ok = (modelId != NULL && !idNul) && pmc_voice_admit_pack_headroom(
      modelId,
      (int64_t)availBytes,
      (int64_t)plannedDirtyBytes,
      (int64_t)minReserveBytes
  );
  free(modelId);
  return ok ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jboolean JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeVoiceAdmitNetworkDownload(
    JNIEnv *env, jobject thiz, jboolean isMetered, jboolean allowCellular, jboolean hasLocalSeed
) {
  (void)env;
  (void)thiz;
  return pmc_voice_admit_network_download(
      isMetered == JNI_TRUE,
      allowCellular == JNI_TRUE,
      hasLocalSeed == JNI_TRUE
  ) ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jlong JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeVoiceResolveRangeOffset(
    JNIEnv *env, jobject thiz, jlong existingPartBytes, jlong expectedTotalBytes, jint httpStatus
) {
  (void)env;
  (void)thiz;
  return (jlong)pmc_voice_resolve_range_offset(
      (int64_t)existingPartBytes,
      (int64_t)expectedTotalBytes,
      (int)httpStatus
  );
}

JNIEXPORT jboolean JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeVoiceIsParakeet25Lang(
    JNIEnv *env, jobject thiz, jbyteArray langCodeUtf8
) {
  (void)thiz;
  bool langNul = false;
  char *lang = pmc_dup_nul_utf8_checked(env, langCodeUtf8, &langNul);
  bool ok = (lang != NULL && !langNul) && pmc_voice_is_parakeet_25_lang(lang);
  free(lang);
  return ok ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jboolean JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeVoiceRecommendDowngrade110m(
    JNIEnv *env,
    jobject thiz,
    jbyteArray activeModelIdUtf8,
    jint r0,
    jint r1,
    jint r2,
    jint r3,
    jint r4
) {
  (void)thiz;
  bool idNul = false;
  char *activeId = pmc_dup_nul_utf8_checked(env, activeModelIdUtf8, &idNul);
  bool ok = (activeId != NULL && !idNul) && pmc_voice_recommend_downgrade_110m(
      activeId,
      (int)r0,
      (int)r1,
      (int)r2,
      (int)r3,
      (int)r4
  );
  free(activeId);
  return ok ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jboolean JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeVoiceAdmitJetsamHeadroom(
    JNIEnv *env, jobject thiz, jlong availBytes, jlong plannedDirtyBytes, jlong minReserveBytes
) {
  (void)env;
  (void)thiz;
  return pmc_voice_admit_jetsam_headroom(
      (int64_t)availBytes,
      (int64_t)plannedDirtyBytes,
      (int64_t)minReserveBytes
  ) ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jint JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeVoiceClassifyRelease(
    JNIEnv *env, jobject thiz, jlong heldMs
) {
  (void)env;
  (void)thiz;
  return (jint)pmc_voice_classify_release((int64_t)heldMs);
}

JNIEXPORT jlong JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeVoicePrerollSamples(
    JNIEnv *env, jobject thiz, jint sampleRateHz
) {
  (void)env;
  (void)thiz;
  return (jlong)pmc_voice_preroll_samples((int)sampleRateHz);
}

JNIEXPORT jlong JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeVoiceReleaseTailSamples(
    JNIEnv *env, jobject thiz, jint sampleRateHz
) {
  (void)env;
  (void)thiz;
  return (jlong)pmc_voice_release_tail_samples((int)sampleRateHz);
}

JNIEXPORT jlong JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeVoiceChimeZeroSamples(
    JNIEnv *env, jobject thiz, jboolean audioCues, jlong chimeEndMs, jint sampleRateHz
) {
  (void)env;
  (void)thiz;
  return (jlong)pmc_voice_chime_zero_samples(
      audioCues == JNI_TRUE,
      (int64_t)chimeEndMs,
      (int)sampleRateHz
  );
}

JNIEXPORT jlong JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeVoiceMaxUtteranceSamples(
    JNIEnv *env, jobject thiz, jint sampleRateHz
) {
  (void)env;
  (void)thiz;
  return (jlong)pmc_voice_max_utterance_samples((int)sampleRateHz);
}

JNIEXPORT jboolean JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeVoiceIsCappedAt60s(
    JNIEnv *env, jobject thiz, jlong elapsedMs
) {
  (void)env;
  (void)thiz;
  return pmc_voice_is_capped_at_60s((int64_t)elapsedMs) ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jboolean JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeVoiceLevelGateAdmit(
    JNIEnv *env, jobject thiz, jlong peakRmsQ15, jlong noiseFloorQ15
) {
  (void)env;
  (void)thiz;
  return pmc_voice_level_gate_admit((int64_t)peakRmsQ15, (int64_t)noiseFloorQ15)
      ? JNI_TRUE
      : JNI_FALSE;
}

JNIEXPORT jboolean JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeVoiceEpochAdmit(
    JNIEnv *env, jobject thiz, jlong ticketEpoch, jlong currentEpoch, jlong cancelledEpoch
) {
  (void)env;
  (void)thiz;
  return pmc_voice_epoch_admit(
      (uint64_t)ticketEpoch,
      (uint64_t)currentEpoch,
      (uint64_t)cancelledEpoch
  ) ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jboolean JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeVoiceSurfaceLocked(
    JNIEnv *env, jobject thiz, jbyteArray tokenUtf8
) {
  (void)thiz;
  bool hasNul = false;
  char *tok = pmc_dup_nul_utf8_checked(env, tokenUtf8, &hasNul);
  bool ok = (tok != NULL && !hasNul) && pmc_voice_surface_locked(tok);
  free(tok);
  return ok ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jboolean JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeVoiceSplitRewriteThis(
    JNIEnv *env, jobject thiz, jbyteArray utteranceUtf8, jlongArray outSpans4
) {
  (void)thiz;
  bool hasNul = false;
  char *utt = pmc_dup_nul_utf8_checked(env, utteranceUtf8, &hasNul);
  int64_t ts = 0, te = 0, is = 0, ie = 0;
  bool matched = (utt != NULL && !hasNul) &&
      pmc_voice_split_rewrite_this(utt, &ts, &te, &is, &ie);
  free(utt);
  if (matched && outSpans4 != NULL && (*env)->GetArrayLength(env, outSpans4) >= 4) {
    jlong spans[4] = {(jlong)ts, (jlong)te, (jlong)is, (jlong)ie};
    (*env)->SetLongArrayRegion(env, outSpans4, 0, 4, spans);
  }
  return matched ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jboolean JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeVoiceAdmitRemoteAsrUrl(
    JNIEnv *env, jobject thiz, jboolean optedIn, jbyteArray urlUtf8, jbyteArray pairedHostOriginUtf8
) {
  (void)thiz;
  bool urlNul = false, originNul = false;
  char *url = pmc_dup_nul_utf8_checked(env, urlUtf8, &urlNul);
  char *origin = pmc_dup_nul_utf8_checked(env, pairedHostOriginUtf8, &originNul);
  bool ok = (!urlNul && !originNul) && pmc_voice_admit_remote_asr_url(
      optedIn == JNI_TRUE,
      url != NULL ? url : "",
      origin != NULL ? origin : ""
  );
  free(url);
  free(origin);
  return ok ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jlong JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeVoiceRemoteConnectTimeoutMs(
    JNIEnv *env, jobject thiz
) {
  (void)env;
  (void)thiz;
  return (jlong)pmc_voice_remote_connect_timeout_ms();
}

JNIEXPORT jlong JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeVoiceRemoteStallTimeoutMs(
    JNIEnv *env, jobject thiz
) {
  (void)env;
  (void)thiz;
  return (jlong)pmc_voice_remote_stall_timeout_ms();
}

JNIEXPORT jint JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeVoiceSpeculativePrefillDecide(
    JNIEnv *env,
    jobject thiz,
    jlong quietMs,
    jint partialWords,
    jboolean completeSyntax,
    jboolean fallingPitch,
    jint alreadySpecWords,
    jboolean turnEnded
) {
  (void)env;
  (void)thiz;
  bool allowTools = false;
  int wasted = 0;
  return (jint)pmc_voice_speculative_prefill_decide(
      (int64_t)quietMs,
      (int)partialWords,
      completeSyntax == JNI_TRUE,
      fallingPitch == JNI_TRUE,
      (int)alreadySpecWords,
      turnEnded == JNI_TRUE,
      &allowTools,
      &wasted
  );
}

JNIEXPORT jboolean JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeVoiceAdmitLearnerPromotion(
    JNIEnv *env,
    jobject thiz,
    jboolean learnerEnabled,
    jboolean isSensitiveField,
    jlong elapsedSinceInsertMs,
    jint strikeCount,
    jint spokenLen,
    jint correctedLen
) {
  (void)env;
  (void)thiz;
  return pmc_voice_admit_learner_promotion(
      learnerEnabled == JNI_TRUE,
      isSensitiveField == JNI_TRUE,
      (int64_t)elapsedSinceInsertMs,
      (int)strikeCount,
      (int)spokenLen,
      (int)correctedLen
  ) ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jboolean JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeVoiceAdmitLongPressCallMs(
    JNIEnv *env, jobject thiz, jlong heldMs
) {
  (void)env;
  (void)thiz;
  return pmc_voice_admit_long_press_call_ms((int64_t)heldMs) ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jboolean JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeVoiceAdmitRealtimeGatewayUrl(
    JNIEnv *env, jobject thiz, jbyteArray urlUtf8, jbyteArray pairedHostOriginUtf8
) {
  (void)thiz;
  bool urlNul = false, orgNul = false;
  char *url = pmc_dup_nul_utf8_checked(env, urlUtf8, &urlNul);
  char *org = pmc_dup_nul_utf8_checked(env, pairedHostOriginUtf8, &orgNul);
  bool ok = (!urlNul && !orgNul) && pmc_voice_admit_realtime_gateway_url(
      url != NULL ? url : "",
      org != NULL ? org : ""
  );
  free(url);
  free(org);
  return ok ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jboolean JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeVoiceBargeCutoffAdmit(
    JNIEnv *env, jobject thiz, jlong cutoffElapsedMs, jint consecutiveSpeechFrames, jboolean echoAdmitted
) {
  (void)env;
  (void)thiz;
  return pmc_voice_barge_cutoff_admit(
      (int64_t)cutoffElapsedMs,
      (int)consecutiveSpeechFrames,
      echoAdmitted == JNI_TRUE
  ) ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jboolean JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeVoiceAdmitVisualShareOnce(
    JNIEnv *env, jobject thiz, jboolean consentGranted, jboolean consumedAlready, jlong consentEpoch, jlong activeCallEpoch
) {
  (void)env;
  (void)thiz;
  return pmc_voice_admit_visual_share_once(
      consentGranted == JNI_TRUE,
      consumedAlready == JNI_TRUE,
      (int64_t)consentEpoch,
      (int64_t)activeCallEpoch
  ) ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jboolean JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeVoiceLiveActivityShouldEmit(
    JNIEnv *env, jobject thiz, jlong prevEmitMs, jlong nowMs, jboolean phaseChanged
) {
  (void)env;
  (void)thiz;
  return pmc_voice_live_activity_should_emit(
      (int64_t)prevEmitMs,
      (int64_t)nowMs,
      phaseChanged == JNI_TRUE
  ) ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jboolean JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeVoiceAdmitNemotronChunkBudget(
    JNIEnv *env, jobject thiz, jint chunkSamples16k, jint decodeMs, jlong availHeadroomBytes
) {
  (void)env;
  (void)thiz;
  return pmc_voice_admit_nemotron_chunk_budget(
      (int)chunkSamples16k,
      (int)decodeMs,
      (int64_t)availHeadroomBytes
  ) ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jbyteArray JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeVoiceCleanText(
    JNIEnv *env, jobject thiz, jbyteArray rawUtf8, jint styleMode, jbyteArray workspacePathsNlUtf8
) {
  (void)thiz;
  char *raw = pmc_dup_nul_utf8(env, rawUtf8);
  char *paths = pmc_dup_nul_utf8(env, workspacePathsNlUtf8);
  char *outUtf8 = NULL;
  size_t outLen = 0;
  int rc = pmc_voice_clean_text(
      raw != NULL ? raw : "",
      (int)styleMode,
      paths != NULL ? paths : "",
      &outUtf8,
      &outLen
  );
  free(raw);
  free(paths);
  if (rc != 0 || outUtf8 == NULL) {
    pmc_voice_free_string(outUtf8);
    jclass exCls = (*env)->FindClass(env, "java/lang/IllegalStateException");
    if (exCls != NULL) (*env)->ThrowNew(env, exCls, "pmc_voice_clean_text failed");
    return NULL;
  }
  jbyteArray res = (*env)->NewByteArray(env, (jsize)outLen);
  if (res != NULL && outLen > 0) {
    (*env)->SetByteArrayRegion(env, res, 0, (jsize)outLen, (const jbyte *)outUtf8);
  }
  pmc_voice_free_string(outUtf8);
  return res;
}

JNIEXPORT jdouble JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeVoiceLoadModel(
    JNIEnv *env,
    jobject thiz,
    jbyteArray modelIdUtf8,
    jbyteArray modelFilePathUtf8,
    jbyteArray sha256HexUtf8,
    jlong byteLen,
    jint preferredBackend,
    jlong availHeadroomBytes
) {
  (void)thiz;
  char *modelId = pmc_dup_nul_utf8(env, modelIdUtf8);
  char *filePath = pmc_dup_nul_utf8(env, modelFilePathUtf8);
  char *sha256Hex = pmc_dup_nul_utf8(env, sha256HexUtf8);
  char err[512] = {0};
  double loadMs = 0.0;
  int rc = pmc_voice_load_model(
      modelId != NULL ? modelId : "",
      filePath != NULL ? filePath : "",
      sha256Hex != NULL ? sha256Hex : "",
      (int64_t)byteLen,
      (int)preferredBackend,
      (int64_t)availHeadroomBytes,
      &loadMs,
      err,
      sizeof(err)
  );
  free(modelId);
  free(filePath);
  free(sha256Hex);
  if (rc != 0) {
    jclass exCls = (*env)->FindClass(env, "java/lang/IllegalStateException");
    if (exCls != NULL) (*env)->ThrowNew(env, exCls, err[0] ? err : "pmc_voice_load_model failed");
    return -1.0;
  }
  return (jdouble)loadMs;
}

JNIEXPORT void JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeVoiceUnloadModel(JNIEnv *env, jobject thiz) {
  (void)env;
  (void)thiz;
  pmc_voice_unload_model();
}

JNIEXPORT jboolean JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeVoiceIsModelLoaded(JNIEnv *env, jobject thiz) {
  (void)env;
  (void)thiz;
  return pmc_voice_is_model_loaded() ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jbyteArray JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeVoiceLoadedModelId(JNIEnv *env, jobject thiz) {
  (void)thiz;
  return pmc_cstr_to_jbytes(env, pmc_voice_loaded_model_id());
}

JNIEXPORT jbyteArray JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeVoiceActiveBackendId(JNIEnv *env, jobject thiz) {
  (void)thiz;
  return pmc_cstr_to_jbytes(env, pmc_voice_active_backend_id());
}

JNIEXPORT jbyteArray JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeVoiceLastDetectedLanguage(JNIEnv *env, jobject thiz) {
  (void)thiz;
  return pmc_cstr_to_jbytes(env, pmc_voice_last_detected_language());
}

JNIEXPORT jlong JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeVoiceCleanMmapBytes(JNIEnv *env, jobject thiz) {
  (void)env;
  (void)thiz;
  return (jlong)pmc_voice_clean_mmap_bytes();
}

JNIEXPORT jlong JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeVoiceSampleDirtyRssBytes(JNIEnv *env, jobject thiz) {
  (void)env;
  (void)thiz;
  return (jlong)pmc_voice_sample_dirty_rss_bytes();
}

JNIEXPORT jlong JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeVoiceSampleAvailHeadroomBytes(
    JNIEnv *env, jobject thiz
) {
  (void)env;
  (void)thiz;
  return (jlong)pmc_voice_sample_avail_headroom_bytes();
}

JNIEXPORT jlong JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeVoiceNotifyBackgroundDrain(
    JNIEnv *env, jobject thiz, jdouble maxWaitMs
) {
  (void)env;
  (void)thiz;
  return (jlong)pmc_voice_notify_background_drain((double)maxWaitMs);
}

JNIEXPORT void JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeVoiceNotifyForegroundResume(
    JNIEnv *env, jobject thiz
) {
  (void)env;
  (void)thiz;
  pmc_voice_notify_foreground_resume();
}

JNIEXPORT jlong JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeVoiceBgDrainCount(
    JNIEnv *env, jobject thiz
) {
  (void)env;
  (void)thiz;
  return (jlong)pmc_voice_bg_drain_count();
}

JNIEXPORT jint JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeVoiceSetVocabularyTsv(
    JNIEnv *env, jobject thiz, jbyteArray tsvUtf8
) {
  (void)thiz;
  char *tsv = pmc_dup_nul_utf8(env, tsvUtf8);
  int dropped = 0;
  int admitted = pmc_voice_set_vocabulary_tsv(tsv != NULL ? tsv : "", &dropped);
  free(tsv);
  return (jint)admitted;
}

JNIEXPORT void JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeVoiceFeedPrerollI16(
    JNIEnv *env, jobject thiz, jshortArray samples, jint count, jint inputRateHz
) {
  (void)thiz;
  if (samples == NULL || count <= 0 || inputRateHz <= 0) {
    return;
  }
  jsize arrLen = (*env)->GetArrayLength(env, samples);
  jsize safeCount = count < arrLen ? count : arrLen;
  if (safeCount <= 0) {
    return;
  }
  jshort *elems = (*env)->GetShortArrayElements(env, samples, NULL);
  if (elems != NULL) {
    pmc_voice_feed_preroll_i16((const int16_t *)elems, (size_t)safeCount, (int)inputRateHz);
    (*env)->ReleaseShortArrayElements(env, samples, elems, JNI_ABORT);
  }
}

JNIEXPORT jint JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeVoiceBeginUtterance(
    JNIEnv *env,
    jobject thiz,
    jlong epoch,
    jint inputRateHz,
    jboolean audioCues,
    jlong chimeEndMs,
    jbyteArray languageCodeUtf8,
    jbyteArray vocabWordsCsvUtf8,
    jbyteArray workspacePathsNlUtf8
) {
  (void)thiz;
  char *lang = pmc_dup_nul_utf8(env, languageCodeUtf8);
  char *vocab = pmc_dup_nul_utf8(env, vocabWordsCsvUtf8);
  char *paths = pmc_dup_nul_utf8(env, workspacePathsNlUtf8);
  int rc = pmc_voice_begin_utterance(
      (uint64_t)epoch,
      (int)inputRateHz,
      audioCues == JNI_TRUE,
      (int64_t)chimeEndMs,
      lang != NULL ? lang : "",
      vocab != NULL ? vocab : "",
      paths != NULL ? paths : ""
  );
  free(lang);
  free(vocab);
  free(paths);
  return (jint)rc;
}

JNIEXPORT jlong JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeVoicePushPcmI16(
    JNIEnv *env,
    jobject thiz,
    jlong epoch,
    jshortArray samples,
    jint count,
    jint inputRateHz,
    jbyteArray barsOut,
    jlongArray rmsOut
) {
  (void)thiz;
  uint8_t bars16[16] = {0};
  int64_t rmsQ15 = 0;
  int64_t totalSamples = 0;

  if (samples != NULL && count > 0) {
    jsize arrLen = (*env)->GetArrayLength(env, samples);
    jsize safeCount = count < arrLen ? count : arrLen;
    if (safeCount > 0) {
      jshort *elems = (*env)->GetShortArrayElements(env, samples, NULL);
      if (elems != NULL) {
        totalSamples = pmc_voice_push_pcm_i16(
            (uint64_t)epoch,
            (const int16_t *)elems,
            (size_t)safeCount,
            (int)inputRateHz,
            bars16,
            &rmsQ15
        );
        (*env)->ReleaseShortArrayElements(env, samples, elems, JNI_ABORT);
      }
    }
  } else {
    totalSamples = pmc_voice_push_pcm_i16(
        (uint64_t)epoch,
        NULL,
        0,
        (int)inputRateHz,
        bars16,
        &rmsQ15
    );
  }

  if (barsOut != NULL && (*env)->GetArrayLength(env, barsOut) >= 16) {
    (*env)->SetByteArrayRegion(env, barsOut, 0, 16, (const jbyte *)bars16);
  }
  if (rmsOut != NULL && (*env)->GetArrayLength(env, rmsOut) >= 1) {
    jlong rmsVal = (jlong)rmsQ15;
    (*env)->SetLongArrayRegion(env, rmsOut, 0, 1, &rmsVal);
  }
  return (jlong)totalSamples;
}

JNIEXPORT jlong JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeVoiceLoadWavFixture(
    JNIEnv *env,
    jobject thiz,
    jlong epoch,
    jbyteArray wavPathUtf8,
    jbyteArray barsOut,
    jlongArray rmsOut
) {
  (void)thiz;
  char *wavPath = pmc_dup_nul_utf8(env, wavPathUtf8);
  uint8_t bars16[16] = {0};
  int64_t rmsQ15 = 0;
  int64_t durationMs = 0;
  char err[512] = {0};
  int rc = pmc_voice_load_wav_fixture_into_utterance(
      (uint64_t)epoch,
      wavPath != NULL ? wavPath : "",
      bars16,
      &rmsQ15,
      &durationMs,
      err,
      sizeof(err)
  );
  free(wavPath);
  if (rc != 0) {
    jclass exCls = (*env)->FindClass(env, "java/lang/IllegalStateException");
    if (exCls != NULL) {
      (*env)->ThrowNew(env, exCls, err[0] ? err : "pmc_voice_load_wav_fixture_into_utterance failed");
    }
    return -1;
  }
  if (barsOut != NULL && (*env)->GetArrayLength(env, barsOut) >= 16) {
    (*env)->SetByteArrayRegion(env, barsOut, 0, 16, (const jbyte *)bars16);
  }
  if (rmsOut != NULL && (*env)->GetArrayLength(env, rmsOut) >= 1) {
    jlong rmsVal = (jlong)rmsQ15;
    (*env)->SetLongArrayRegion(env, rmsOut, 0, 1, &rmsVal);
  }
  return (jlong)durationMs;
}

JNIEXPORT jbyteArray JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeVoicePollPartialJson(
    JNIEnv *env, jobject thiz, jlong epoch
) {
  (void)thiz;
  char *outJson = NULL;
  size_t outLen = 0;
  int rc = pmc_voice_poll_partial_json((uint64_t)epoch, &outJson, &outLen);
  if (rc != 0 || outJson == NULL || outLen == 0) {
    pmc_voice_free_string(outJson);
    return NULL;
  }
  jbyteArray res = (*env)->NewByteArray(env, (jsize)outLen);
  if (res != NULL) {
    (*env)->SetByteArrayRegion(env, res, 0, (jsize)outLen, (const jbyte *)outJson);
  }
  pmc_voice_free_string(outJson);
  return res;
}

JNIEXPORT jbyteArray JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeVoiceFinishJson(
    JNIEnv *env,
    jobject thiz,
    jlong epoch,
    jint styleMode,
    jlong noiseFloorQ15,
    jbyteArray externalRawUtf8,
    jbyteArray externalModelIdUtf8,
    jbyteArray externalBackendUtf8
) {
  (void)thiz;
  char *extRaw = externalRawUtf8 != NULL ? pmc_dup_nul_utf8(env, externalRawUtf8) : NULL;
  char *extModel = externalModelIdUtf8 != NULL ? pmc_dup_nul_utf8(env, externalModelIdUtf8) : NULL;
  char *extBackend = externalBackendUtf8 != NULL ? pmc_dup_nul_utf8(env, externalBackendUtf8) : NULL;
  char *outJson = NULL;
  size_t outLen = 0;
  char err[512] = {0};
  int rc = pmc_voice_finish_json(
      (uint64_t)epoch,
      (int)styleMode,
      (int64_t)noiseFloorQ15,
      extRaw,
      extModel,
      extBackend,
      &outJson,
      &outLen,
      err,
      sizeof(err)
  );
  free(extRaw);
  free(extModel);
  free(extBackend);
  if (rc != 0 || outJson == NULL) {
    pmc_voice_free_string(outJson);
    jclass exCls = (*env)->FindClass(env, "java/lang/IllegalStateException");
    if (exCls != NULL) (*env)->ThrowNew(env, exCls, err[0] ? err : "pmc_voice_finish_json failed");
    return NULL;
  }
  jbyteArray res = (*env)->NewByteArray(env, (jsize)outLen);
  if (res != NULL && outLen > 0) {
    (*env)->SetByteArrayRegion(env, res, 0, (jsize)outLen, (const jbyte *)outJson);
  }
  pmc_voice_free_string(outJson);
  return res;
}

JNIEXPORT void JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeVoiceCancel(
    JNIEnv *env, jobject thiz, jlong epoch
) {
  (void)env;
  (void)thiz;
  pmc_voice_cancel((uint64_t)epoch);
}

JNIEXPORT void JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeVoiceClear(JNIEnv *env, jobject thiz) {
  (void)env;
  (void)thiz;
  pmc_voice_clear();
}

// ---- Coalesce #authority C11 core & zero-base64 CSHM direct-ByteBuffer slot ring (#15054) ----

#define PMC_JNI_SHM_MAX_SLOTS 32
#define PMC_JNI_SHM_HEADER_BYTES 32
#define PMC_JNI_SHM_MAX_PAYLOAD_BYTES 67108864u

typedef struct {
  bool occupied;
  char slot_id[65];
  uint64_t generation;
  uint64_t last_write_seq;
  uint8_t *framed_bytes;
  size_t framed_len;
} pmc_jni_shm_slot_t;

static pthread_mutex_t g_jni_shm_mu = PTHREAD_MUTEX_INITIALIZER;
static pmc_jni_shm_slot_t g_jni_shm_slots[PMC_JNI_SHM_MAX_SLOTS];
static uint64_t g_jni_shm_lru_clock = 0;
static uint64_t g_jni_shm_evicted_max_gen = 0;

JNIEXPORT jboolean JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeCoalesceAdmitRpc(
    JNIEnv *env,
    jobject thiz,
    jbyteArray methodUtf8
) {
  (void)thiz;
  pmc_utf8_pin pin = pmc_pin_bytes(env, methodUtf8);
  bool ok = coalesce_admit_rpc(pmc_as_coax_str(pin));
  pmc_unpin_bytes(env, methodUtf8, pin);
  return ok ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jint JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeCoalesceAdmitShmPath(
    JNIEnv *env,
    jobject thiz,
    jbyteArray slotIdUtf8,
    jlong queryGen,
    jlong activeGen
) {
  (void)thiz;
  pmc_utf8_pin pin = pmc_pin_bytes(env, slotIdUtf8);
  int64_t st = coalesce_admit_shm_path(
      pmc_as_coax_str(pin),
      (uint64_t)queryGen,
      (uint64_t)activeGen
  );
  pmc_unpin_bytes(env, slotIdUtf8, pin);
  return (jint)st;
}

static coax_rv_u8 pmc_as_coax_rv_u8(pmc_utf8_pin pin) {
  static const uint8_t empty = 0;
  if (pin.elems == NULL || pin.len <= 0) {
    return (coax_rv_u8){&empty, 0};
  }
  return (coax_rv_u8){(const uint8_t *)pin.elems, (int64_t)pin.len};
}

JNIEXPORT jboolean JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeVerifyShmFrame(
    JNIEnv *env,
    jobject thiz,
    jbyteArray frameBytes,
    jlongArray outMeta4
) {
  (void)thiz;
  pmc_utf8_pin pin = pmc_pin_bytes(env, frameBytes);
  coax_t_CshmParsedHeader parsed = cshm_verify_header(pmc_as_coax_rv_u8(pin));
  pmc_unpin_bytes(env, frameBytes, pin);
  if (!parsed.valid) {
    return JNI_FALSE;
  }
  if (outMeta4 != NULL && (*env)->GetArrayLength(env, outMeta4) >= 4) {
    jlong meta[4] = {
        (jlong)parsed.generation,
        (jlong)parsed.dtype,
        (jlong)parsed.byte_length,
        (jlong)parsed.flags
    };
    (*env)->SetLongArrayRegion(env, outMeta4, 0, 4, meta);
  }
  return JNI_TRUE;
}

JNIEXPORT jlong JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativePutShmSlot(
    JNIEnv *env,
    jobject thiz,
    jbyteArray slotIdUtf8,
    jint dtype,
    jint flags,
    jlong requestedGen,
    jobject directOrNull,
    jbyteArray fallbackBytes,
    jint byteLen,
    jint dim0,
    jint dim1
) {
  (void)thiz;
  if (((uint32_t)flags & ~0x7u) != 0u) {
    return -1;
  }
  if (byteLen < 0 || (uint32_t)byteLen > PMC_JNI_SHM_MAX_PAYLOAD_BYTES) {
    return -1;
  }
  pmc_utf8_pin idPin = pmc_pin_bytes(env, slotIdUtf8);
  coax_string slotStr = pmc_as_coax_str(idPin);
  for (int64_t bi = 0; bi < slotStr.count; bi++) {
    if (slotStr.data[bi] == '\0') {
      pmc_unpin_bytes(env, slotIdUtf8, idPin);
      return -1;
    }
  }
  if (!coalesce_admit_shm_slot_id(slotStr) || slotStr.count <= 0 || slotStr.count > 64) {
    pmc_unpin_bytes(env, slotIdUtf8, idPin);
    return -1;
  }
  char cSlotId[65];
  memcpy(cSlotId, slotStr.data, (size_t)slotStr.count);
  cSlotId[slotStr.count] = '\0';
  pmc_unpin_bytes(env, slotIdUtf8, idPin);

  const uint8_t *srcPtr = NULL;
  pmc_utf8_pin payPin = {NULL, 0};
  if (directOrNull != NULL) {
    srcPtr = (const uint8_t *)(*env)->GetDirectBufferAddress(env, directOrNull);
  }
  if (srcPtr == NULL && fallbackBytes != NULL && byteLen > 0) {
    payPin = pmc_pin_bytes(env, fallbackBytes);
    if (payPin.len < byteLen) {
      pmc_unpin_bytes(env, fallbackBytes, payPin);
      return -1;
    }
    srcPtr = (const uint8_t *)payPin.elems;
  }
  if (byteLen > 0 && srcPtr == NULL) {
    pmc_unpin_bytes(env, fallbackBytes, payPin);
    return -1;
  }

  pthread_mutex_lock(&g_jni_shm_mu);
  int targetIdx = -1;
  int emptyIdx = -1;
  int oldestIdx = 0;
  for (int i = 0; i < PMC_JNI_SHM_MAX_SLOTS; i++) {
    if (g_jni_shm_slots[i].occupied) {
      if (strcmp(g_jni_shm_slots[i].slot_id, cSlotId) == 0) {
        targetIdx = i;
        break;
      }
      if (!g_jni_shm_slots[oldestIdx].occupied ||
          g_jni_shm_slots[i].last_write_seq < g_jni_shm_slots[oldestIdx].last_write_seq) {
        oldestIdx = i;
      }
    } else if (emptyIdx < 0) {
      emptyIdx = i;
    }
  }

  uint64_t prevSlotGen = (targetIdx >= 0) ? g_jni_shm_slots[targetIdx].generation : 0;
  uint64_t floorGen = prevSlotGen > g_jni_shm_evicted_max_gen ? prevSlotGen : g_jni_shm_evicted_max_gen;
  uint64_t reqU64 = (uint64_t)requestedGen;
  uint64_t nextGen = 0;
  if (reqU64 != 0ULL) {
    nextGen = reqU64 > floorGen ? reqU64 : (floorGen == UINT64_MAX ? 0ULL : (floorGen + 1ULL));
  } else {
    nextGen = (floorGen == UINT64_MAX) ? 0ULL : (floorGen + 1ULL);
  }
  if (nextGen == 0ULL) {
    pthread_mutex_unlock(&g_jni_shm_mu);
    pmc_unpin_bytes(env, fallbackBytes, payPin);
    return -1;
  }

  size_t totalLen = PMC_JNI_SHM_HEADER_BYTES + (size_t)byteLen;
  uint8_t *buf = (uint8_t *)malloc(totalLen);
  if (buf == NULL) {
    pthread_mutex_unlock(&g_jni_shm_mu);
    pmc_unpin_bytes(env, fallbackBytes, payPin);
    return -1;
  }

  static const uint8_t emptyByte = 0;
  coax_v_u8 hdrSlice = {buf, PMC_JNI_SHM_HEADER_BYTES};
  coax_rv_u8 paySlice = {
      byteLen > 0 ? srcPtr : &emptyByte,
      (int64_t)byteLen
  };
  uint8_t effFlags = (uint8_t)(((uint32_t)flags & 0x7u) | 0x4u);
  if (!cshm_encode_header(
          hdrSlice,
          (uint8_t)dtype,
          effFlags,
          nextGen,
          paySlice,
          (uint32_t)dim0,
          (uint32_t)dim1
      )) {
    free(buf);
    pthread_mutex_unlock(&g_jni_shm_mu);
    pmc_unpin_bytes(env, fallbackBytes, payPin);
    return -1;
  }
  if (byteLen > 0) {
    memcpy(buf + PMC_JNI_SHM_HEADER_BYTES, srcPtr, (size_t)byteLen);
  }
  pmc_unpin_bytes(env, fallbackBytes, payPin);

  int slotIdx = targetIdx >= 0 ? targetIdx : (emptyIdx >= 0 ? emptyIdx : oldestIdx);
  if (targetIdx < 0 && emptyIdx < 0 && g_jni_shm_slots[slotIdx].occupied) {
    if (g_jni_shm_slots[slotIdx].generation > g_jni_shm_evicted_max_gen) {
      g_jni_shm_evicted_max_gen = g_jni_shm_slots[slotIdx].generation;
    }
  }
  if (g_jni_shm_slots[slotIdx].framed_bytes != NULL) {
    free(g_jni_shm_slots[slotIdx].framed_bytes);
  }
  g_jni_shm_slots[slotIdx].occupied = true;
  memcpy(g_jni_shm_slots[slotIdx].slot_id, cSlotId, sizeof(cSlotId));
  g_jni_shm_slots[slotIdx].generation = nextGen;
  g_jni_shm_slots[slotIdx].last_write_seq = ++g_jni_shm_lru_clock;
  g_jni_shm_slots[slotIdx].framed_bytes = buf;
  g_jni_shm_slots[slotIdx].framed_len = totalLen;
  pthread_mutex_unlock(&g_jni_shm_mu);
  return (jlong)nextGen;
}

// Atomically probes + copies slot into a direct ByteBuffer (when dstDirectBuf != NULL and large enough)
// or reports required byte length in outMeta6 = [status, activeGen, dtype, flags, dim0, byteOrFramedLen].
JNIEXPORT jint JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeReadShmSlotIntoDirect(
    JNIEnv *env,
    jobject thiz,
    jbyteArray slotIdUtf8,
    jlong expectedGen,
    jboolean includeHeader,
    jobject dstDirectBuf,
    jlongArray outMeta6
) {
  (void)thiz;
  pmc_utf8_pin idPin = pmc_pin_bytes(env, slotIdUtf8);
  coax_string slotStr = pmc_as_coax_str(idPin);

  pthread_mutex_lock(&g_jni_shm_mu);
  int found = -1;
  if (slotStr.count > 0 && slotStr.count <= 64) {
    for (int i = 0; i < PMC_JNI_SHM_MAX_SLOTS; i++) {
      if (g_jni_shm_slots[i].occupied &&
          (int64_t)strlen(g_jni_shm_slots[i].slot_id) == slotStr.count &&
          memcmp(g_jni_shm_slots[i].slot_id, slotStr.data, (size_t)slotStr.count) == 0) {
        found = i;
        break;
      }
    }
  }
  uint64_t activeGen = (found >= 0) ? g_jni_shm_slots[found].generation : 0;
  int64_t status = coalesce_admit_shm_path(
      slotStr,
      (uint64_t)expectedGen,
      activeGen
  );
  pmc_unpin_bytes(env, slotIdUtf8, idPin);

  jlong meta[7] = {(jlong)status, (jlong)activeGen, 0, 0, 0, 0, 0};
  jsize metaCap = outMeta6 != NULL ? (*env)->GetArrayLength(env, outMeta6) : 0;
  jsize writeMetaCount = metaCap >= 7 ? 7 : (metaCap >= 6 ? 6 : 0);
  if (status != 200 || found < 0) {
    pthread_mutex_unlock(&g_jni_shm_mu);
    if (writeMetaCount > 0) {
      (*env)->SetLongArrayRegion(env, outMeta6, 0, writeMetaCount, meta);
    }
    return (jint)status;
  }

  const uint8_t *srcFrame = g_jni_shm_slots[found].framed_bytes;
  size_t srcLen = g_jni_shm_slots[found].framed_len;
  coax_rv_u8 frameSlice = {srcFrame, (int64_t)srcLen};
  coax_t_CshmParsedHeader parsed = cshm_verify_header(frameSlice);
  if (!parsed.valid) {
    pthread_mutex_unlock(&g_jni_shm_mu);
    meta[0] = 500;
    if (writeMetaCount > 0) {
      (*env)->SetLongArrayRegion(env, outMeta6, 0, writeMetaCount, meta);
    }
    return 500;
  }

  size_t copyOff = (includeHeader == JNI_TRUE) ? 0 : PMC_JNI_SHM_HEADER_BYTES;
  size_t copyLen = (includeHeader == JNI_TRUE) ? srcLen : (size_t)parsed.byte_length;
  meta[2] = (jlong)parsed.dtype;
  meta[3] = (jlong)parsed.flags;
  meta[4] = (jlong)parsed.dim0;
  meta[5] = (jlong)copyLen;
  meta[6] = (jlong)parsed.dim1;

  if (dstDirectBuf != NULL && copyLen > 0) {
    uint8_t *dstPtr = (uint8_t *)(*env)->GetDirectBufferAddress(env, dstDirectBuf);
    jlong dstCap = (*env)->GetDirectBufferCapacity(env, dstDirectBuf);
    if (dstPtr == NULL || dstCap < (jlong)copyLen) {
      pthread_mutex_unlock(&g_jni_shm_mu);
      meta[0] = 500;
      if (writeMetaCount > 0) {
        (*env)->SetLongArrayRegion(env, outMeta6, 0, writeMetaCount, meta);
      }
      return 500;
    }
    memcpy(dstPtr, srcFrame + copyOff, copyLen);
  }

  pthread_mutex_unlock(&g_jni_shm_mu);
  if (writeMetaCount > 0) {
    (*env)->SetLongArrayRegion(env, outMeta6, 0, writeMetaCount, meta);
  }
  return 200;
}

JNIEXPORT jbyteArray JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeReadShmSlotAtomicBytes(
    JNIEnv *env,
    jobject thiz,
    jbyteArray slotIdUtf8,
    jlong expectedGen,
    jboolean includeHeader,
    jlongArray outMeta7
) {
  (void)thiz;
  pmc_utf8_pin idPin = pmc_pin_bytes(env, slotIdUtf8);
  coax_string slotStr = pmc_as_coax_str(idPin);
  bool hasNul = false;
  for (int64_t bi = 0; bi < slotStr.count; bi++) {
    if (slotStr.data[bi] == '\0') {
      hasNul = true;
      break;
    }
  }

  pthread_mutex_lock(&g_jni_shm_mu);
  int found = -1;
  if (!hasNul && slotStr.count > 0 && slotStr.count <= 64) {
    for (int i = 0; i < PMC_JNI_SHM_MAX_SLOTS; i++) {
      if (g_jni_shm_slots[i].occupied &&
          (int64_t)strlen(g_jni_shm_slots[i].slot_id) == slotStr.count &&
          memcmp(g_jni_shm_slots[i].slot_id, slotStr.data, (size_t)slotStr.count) == 0) {
        found = i;
        break;
      }
    }
  }
  uint64_t activeGen = (found >= 0) ? g_jni_shm_slots[found].generation : 0;
  int64_t status = hasNul
      ? 400
      : coalesce_admit_shm_path(slotStr, (uint64_t)expectedGen, activeGen);
  pmc_unpin_bytes(env, slotIdUtf8, idPin);

  jlong meta[7] = {(jlong)status, (jlong)activeGen, 0, 0, 0, 0, 0};
  jsize metaCap = outMeta7 != NULL ? (*env)->GetArrayLength(env, outMeta7) : 0;
  jsize writeCount = metaCap >= 7 ? 7 : (metaCap >= 6 ? 6 : 0);
  if (status != 200 || found < 0) {
    pthread_mutex_unlock(&g_jni_shm_mu);
    if (writeCount > 0) {
      (*env)->SetLongArrayRegion(env, outMeta7, 0, writeCount, meta);
    }
    return NULL;
  }

  const uint8_t *srcFrame = g_jni_shm_slots[found].framed_bytes;
  size_t srcLen = g_jni_shm_slots[found].framed_len;
  coax_rv_u8 frameSlice = {srcFrame, (int64_t)srcLen};
  coax_t_CshmParsedHeader parsed = cshm_verify_header(frameSlice);
  if (!parsed.valid) {
    pthread_mutex_unlock(&g_jni_shm_mu);
    meta[0] = 500;
    if (writeCount > 0) {
      (*env)->SetLongArrayRegion(env, outMeta7, 0, writeCount, meta);
    }
    return NULL;
  }

  size_t copyOff = (includeHeader == JNI_TRUE) ? 0 : PMC_JNI_SHM_HEADER_BYTES;
  size_t copyLen = (includeHeader == JNI_TRUE) ? srcLen : (size_t)parsed.byte_length;
  uint8_t *tmpCopy = NULL;
  if (copyLen > 0) {
    tmpCopy = (uint8_t *)malloc(copyLen);
    if (tmpCopy == NULL) {
      pthread_mutex_unlock(&g_jni_shm_mu);
      meta[0] = 500;
      if (writeCount > 0) {
        (*env)->SetLongArrayRegion(env, outMeta7, 0, writeCount, meta);
      }
      return NULL;
    }
    memcpy(tmpCopy, srcFrame + copyOff, copyLen);
  }
  meta[2] = (jlong)parsed.dtype;
  meta[3] = (jlong)parsed.flags;
  meta[4] = (jlong)parsed.dim0;
  meta[5] = (jlong)copyLen;
  meta[6] = (jlong)parsed.dim1;
  pthread_mutex_unlock(&g_jni_shm_mu);

  jbyteArray outArr = (*env)->NewByteArray(env, (jsize)copyLen);
  if (outArr != NULL && copyLen > 0 && tmpCopy != NULL) {
    (*env)->SetByteArrayRegion(env, outArr, 0, (jsize)copyLen, (const jbyte *)tmpCopy);
  }
  free(tmpCopy);
  if (writeCount > 0) {
    (*env)->SetLongArrayRegion(env, outMeta7, 0, writeCount, meta);
  }
  return outArr;
}

JNIEXPORT void JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeClearShmSlots(JNIEnv *env, jobject thiz) {
  (void)env;
  (void)thiz;
  pthread_mutex_lock(&g_jni_shm_mu);
  for (int i = 0; i < PMC_JNI_SHM_MAX_SLOTS; i++) {
    if (g_jni_shm_slots[i].framed_bytes != NULL) {
      free(g_jni_shm_slots[i].framed_bytes);
      g_jni_shm_slots[i].framed_bytes = NULL;
    }
    g_jni_shm_slots[i].occupied = false;
    g_jni_shm_slots[i].generation = 0;
    g_jni_shm_slots[i].framed_len = 0;
  }
  g_jni_shm_lru_clock = 0;
  g_jni_shm_evicted_max_gen = 0;
  pthread_mutex_unlock(&g_jni_shm_mu);
}
