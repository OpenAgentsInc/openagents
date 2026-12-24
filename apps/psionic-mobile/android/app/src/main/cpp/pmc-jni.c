// Firm reason: 6 (thin C11 JNI bridge forwarding PmcNativeBridge.kt calls into #authority Coax C11 compiled in Generated/psionic_mobile_core.c).
#include <jni.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include "pmc_zstd.h"
#include "pmc_zealot.h"
#include "pmc_voice.h"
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

JNIEXPORT jint JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeZealotGetThermalState(JNIEnv *env, jobject thiz) {
  (void)env; (void)thiz;
  return (jint)pmc_zealot_get_thermal_state();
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
