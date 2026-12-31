// JNI bridge forwarding OALocalAiBridge.kt calls into native C11/NEON/Vulkan
// FeZealotQ8 (pmc_zealot.c), #authority mobile-hw-policy / apple-fm-inproc (zealot_gym_bundle.c),
// and Dragoon-Compact-300M (pmc_dragoon.c + dragoon_dq8.c).
#include <dlfcn.h>
#include <jni.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <string.h>

#include <string>
#include <vector>

#include "pmc_dragoon.h"
#include "pmc_zealot.h"

namespace {

std::string bytesToStdString(JNIEnv* env, jbyteArray arr) {
  if (arr == nullptr) {
    return std::string();
  }
  jsize len = env->GetArrayLength(arr);
  if (len <= 0) {
    return std::string();
  }
  std::string out(static_cast<size_t>(len), '\0');
  env->GetByteArrayRegion(arr, 0, len, reinterpret_cast<jbyte*>(out.data()));
  return out;
}

jbyteArray bytesFromCString(JNIEnv* env, const char* data, size_t len) {
  if (data == nullptr) {
    len = 0;
  }
  jbyteArray arr = env->NewByteArray(static_cast<jsize>(len));
  if (arr != nullptr && len > 0) {
    env->SetByteArrayRegion(
        arr, 0, static_cast<jsize>(len), reinterpret_cast<const jbyte*>(data));
  }
  return arr;
}

jstring safeNewString(JNIEnv* env, const char* s) {
  return env->NewStringUTF(s != nullptr ? s : "");
}

}  // namespace

extern "C" {

JNIEXPORT jstring JNICALL
Java_com_margelo_nitro_oalocalai_OALocalAiBridge_nativeGetExpectedZq8Sha256(
    JNIEnv* env, jclass) {
  return safeNewString(env, pmc_zealot_expected_zq8_sha256());
}

JNIEXPORT jstring JNICALL
Java_com_margelo_nitro_oalocalai_OALocalAiBridge_nativeGetExpectedDragoonDq8Sha256(
    JNIEnv* env, jclass) {
  return safeNewString(env, pmc_zealot_expected_dragoon_dq8_sha256());
}

JNIEXPORT jstring JNICALL
Java_com_margelo_nitro_oalocalai_OALocalAiBridge_nativeGetExpectedQwen3GgufSha256(
    JNIEnv* env, jclass) {
  return safeNewString(env, pmc_zealot_expected_qwen3_gguf_sha256());
}

JNIEXPORT jstring JNICALL
Java_com_margelo_nitro_oalocalai_OALocalAiBridge_nativeGetActiveBackendId(
    JNIEnv* env, jclass) {
  return safeNewString(env, pmc_zealot_active_backend_id());
}

JNIEXPORT jstring JNICALL
Java_com_margelo_nitro_oalocalai_OALocalAiBridge_nativeGetDeviceName(
    JNIEnv* env, jclass) {
  return safeNewString(env, pmc_zealot_device_name());
}

JNIEXPORT jint JNICALL
Java_com_margelo_nitro_oalocalai_OALocalAiBridge_nativeGetPreferredBackend(
    JNIEnv*, jclass) {
  return static_cast<jint>(pmc_zealot_get_preferred_backend());
}

JNIEXPORT void JNICALL
Java_com_margelo_nitro_oalocalai_OALocalAiBridge_nativeSetPreferredBackend(
    JNIEnv*, jclass, jint backend) {
  pmc_zealot_set_preferred_backend(static_cast<int>(backend));
}

JNIEXPORT jint JNICALL
Java_com_margelo_nitro_oalocalai_OALocalAiBridge_nativeGetThermalState(
    JNIEnv*, jclass) {
  return static_cast<jint>(pmc_zealot_get_thermal_state());
}

JNIEXPORT void JNICALL
Java_com_margelo_nitro_oalocalai_OALocalAiBridge_nativeSetThermalState(
    JNIEnv*, jclass, jint thermalState) {
  pmc_zealot_set_thermal_state(static_cast<int>(thermalState));
}

JNIEXPORT jboolean JNICALL
Java_com_margelo_nitro_oalocalai_OALocalAiBridge_nativeIsMetalAvailable(
    JNIEnv*, jclass) {
  return pmc_zealot_metal_available() ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jboolean JNICALL
Java_com_margelo_nitro_oalocalai_OALocalAiBridge_nativeIsVulkanAvailable(
    JNIEnv*, jclass) {
  if (pmc_zealot_vulkan_available()) {
    return JNI_TRUE;
  }
  void* lib = dlopen("libvulkan.so", RTLD_NOW | RTLD_LOCAL);
  if (lib != nullptr) {
    dlclose(lib);
    return JNI_TRUE;
  }
  return JNI_FALSE;
}

JNIEXPORT jboolean JNICALL
Java_com_margelo_nitro_oalocalai_OALocalAiBridge_nativeIsVulkan16BitStorageAvailable(
    JNIEnv*, jclass) {
  return pmc_zealot_vulkan_has_16bit_storage() ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jboolean JNICALL
Java_com_margelo_nitro_oalocalai_OALocalAiBridge_nativeIsGpuGateOpen(
    JNIEnv*, jclass) {
  return pmc_zealot_gpu_gate_open() ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jlong JNICALL
Java_com_margelo_nitro_oalocalai_OALocalAiBridge_nativeGetBgDrainCount(
    JNIEnv*, jclass) {
  return static_cast<jlong>(pmc_zealot_bg_drain_count());
}

JNIEXPORT jlong JNICALL
Java_com_margelo_nitro_oalocalai_OALocalAiBridge_nativeGetGpuScratchBytes(
    JNIEnv*, jclass) {
  return static_cast<jlong>(pmc_zealot_gpu_scratch_bytes());
}

JNIEXPORT jlong JNICALL
Java_com_margelo_nitro_oalocalai_OALocalAiBridge_nativeSampleDirtyRssBytes(
    JNIEnv*, jclass) {
  return static_cast<jlong>(pmc_zealot_sample_dirty_rss_bytes());
}

JNIEXPORT jlong JNICALL
Java_com_margelo_nitro_oalocalai_OALocalAiBridge_nativeSampleAvailHeadroomBytes(
    JNIEnv*, jclass) {
  return static_cast<jlong>(pmc_zealot_sample_avail_headroom_bytes());
}

JNIEXPORT jboolean JNICALL
Java_com_margelo_nitro_oalocalai_OALocalAiBridge_nativeIsZealotLoaded(
    JNIEnv*, jclass) {
  return pmc_zealot_is_loaded() ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jboolean JNICALL
Java_com_margelo_nitro_oalocalai_OALocalAiBridge_nativeIsDragoonLoaded(
    JNIEnv*, jclass) {
  return pmc_dragoon_is_loaded() ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT void JNICALL
Java_com_margelo_nitro_oalocalai_OALocalAiBridge_nativeUnloadZealot(
    JNIEnv*, jclass) {
  pmc_zealot_unload();
}

JNIEXPORT void JNICALL
Java_com_margelo_nitro_oalocalai_OALocalAiBridge_nativeUnloadDragoon(
    JNIEnv*, jclass) {
  pmc_dragoon_unload();
}

JNIEXPORT jint JNICALL
Java_com_margelo_nitro_oalocalai_OALocalAiBridge_nativeGetCartridgeCount(
    JNIEnv*, jclass) {
  return static_cast<jint>(pmc_zealot_cartridge_count());
}

JNIEXPORT jlong JNICALL
Java_com_margelo_nitro_oalocalai_OALocalAiBridge_nativeMaxBgDrainMs(
    JNIEnv*, jclass) {
  return static_cast<jlong>(pmc_mhp_max_bg_drain_ms());
}

JNIEXPORT jlongArray JNICALL
Java_com_margelo_nitro_oalocalai_OALocalAiBridge_nativeAdmitModelLoad(
    JNIEnv* env,
    jclass,
    jlong availJetsamBytes,
    jlong workingSetBytes,
    jlong baseDirtyBytes,
    jlong kvBytesPerToken,
    jlong requestedCtxTokens,
    jlong reserveBytes,
    jint thermalState) {
  int64_t budgetBytes = 0;
  int64_t maxSafeCtx = 0;
  uint8_t escalateTier = 1;
  int code = pmc_mhp_admit_model_load(
      static_cast<int64_t>(availJetsamBytes),
      static_cast<int64_t>(workingSetBytes),
      static_cast<int64_t>(baseDirtyBytes),
      static_cast<int64_t>(kvBytesPerToken),
      static_cast<int64_t>(requestedCtxTokens),
      static_cast<int64_t>(reserveBytes),
      static_cast<int32_t>(thermalState),
      &budgetBytes,
      &maxSafeCtx,
      &escalateTier);
  int64_t maxBgDrainMs = pmc_mhp_max_bg_drain_ms();

  jlong result[5] = {
      static_cast<jlong>(code),
      static_cast<jlong>(budgetBytes),
      static_cast<jlong>(maxSafeCtx),
      static_cast<jlong>(escalateTier),
      static_cast<jlong>(maxBgDrainMs),
  };
  jlongArray arr = env->NewLongArray(5);
  if (arr != nullptr) {
    env->SetLongArrayRegion(arr, 0, 5, result);
  }
  return arr;
}

JNIEXPORT jdoubleArray JNICALL
Java_com_margelo_nitro_oalocalai_OALocalAiBridge_nativeRunBgFgStress(
    JNIEnv* env, jclass, jint cycles, jdouble maxWaitMs) {
  double maxDrainMs = 0.0;
  int rc = pmc_zealot_run_bg_fg_stress(
      static_cast<int>(cycles), static_cast<double>(maxWaitMs), &maxDrainMs);
  jdouble result[5] = {
      static_cast<jdouble>(rc),
      static_cast<jdouble>(maxDrainMs),
      static_cast<jdouble>(pmc_mhp_max_bg_drain_ms()),
      static_cast<jdouble>(pmc_zealot_bg_drain_count()),
      static_cast<jdouble>(pmc_zealot_gpu_scratch_bytes()),
  };
  jdoubleArray arr = env->NewDoubleArray(5);
  if (arr != nullptr) {
    env->SetDoubleArrayRegion(arr, 0, 5, result);
  }
  return arr;
}

JNIEXPORT jlong JNICALL
Java_com_margelo_nitro_oalocalai_OALocalAiBridge_nativeNotifyBackgroundDrain(
    JNIEnv*, jclass, jdouble maxWaitMs) {
  return static_cast<jlong>(
      pmc_zealot_notify_background_drain(static_cast<double>(maxWaitMs)));
}

JNIEXPORT void JNICALL
Java_com_margelo_nitro_oalocalai_OALocalAiBridge_nativeNotifyForegroundResume(
    JNIEnv*, jclass) {
  pmc_zealot_notify_foreground_resume();
}

JNIEXPORT jbyteArray JNICALL
Java_com_margelo_nitro_oalocalai_OALocalAiBridge_nativeListCartridgesJson(
    JNIEnv* env, jclass) {
  char* outJson = nullptr;
  size_t outLen = 0;
  if (pmc_zealot_list_cartridges_json(&outJson, &outLen) != 0 || outJson == nullptr) {
    const char* empty =
        "{\"ok\":true,\"baseTrunkLoaded\":false,\"cartridgeCount\":0,\"cartridges\":[]}";
    return bytesFromCString(env, empty, strlen(empty));
  }
  jbyteArray res = bytesFromCString(env, outJson, outLen);
  pmc_zealot_free_str(outJson);
  return res;
}

JNIEXPORT jbyteArray JNICALL
Java_com_margelo_nitro_oalocalai_OALocalAiBridge_nativeProbeZealotJson(
    JNIEnv* env, jclass, jbyteArray reqUtf8, jintArray outRc) {
  std::string req = bytesToStdString(env, reqUtf8);
  char* outJson = nullptr;
  size_t outLen = 0;
  char errBuf[512] = {0};
  int rc = pmc_zealot_probe_json(
      req.data(), req.size(), &outJson, &outLen, errBuf, sizeof(errBuf));
  if (outRc != nullptr && env->GetArrayLength(outRc) > 0) {
    jint rcVal = static_cast<jint>(rc);
    env->SetIntArrayRegion(outRc, 0, 1, &rcVal);
  }
  if (rc == 0 && outJson != nullptr) {
    jbyteArray res = bytesFromCString(env, outJson, outLen);
    pmc_zealot_free_str(outJson);
    return res;
  }
  if (outJson != nullptr) {
    pmc_zealot_free_str(outJson);
  }
  return bytesFromCString(env, errBuf, strlen(errBuf));
}

JNIEXPORT jint JNICALL
Java_com_margelo_nitro_oalocalai_OALocalAiBridge_nativeScoreDictationWords(
    JNIEnv* env,
    jclass,
    jobjectArray wordsArr,
    jintArray outTags,
    jintArray outPunct,
    jintArray outCase,
    jdoubleArray outLatencyMs) {
  if (wordsArr == nullptr) return -1;
  jsize n = env->GetArrayLength(wordsArr);
  if (n <= 0 || n > 256) return -1;

  std::vector<std::string> storage;
  storage.reserve(static_cast<size_t>(n));
  std::vector<const char*> ptrs(static_cast<size_t>(n));
  std::vector<size_t> lens(static_cast<size_t>(n));
  for (jsize i = 0; i < n; i++) {
    auto jstr = static_cast<jstring>(env->GetObjectArrayElement(wordsArr, i));
    const char* utf = jstr != nullptr ? env->GetStringUTFChars(jstr, nullptr) : "";
    storage.emplace_back(utf != nullptr ? utf : "");
    if (jstr != nullptr && utf != nullptr) {
      env->ReleaseStringUTFChars(jstr, utf);
    }
    ptrs[static_cast<size_t>(i)] = storage.back().c_str();
    lens[static_cast<size_t>(i)] = storage.back().size();
  }

  std::vector<uint8_t> tags(static_cast<size_t>(n), 0);
  std::vector<int> probs(static_cast<size_t>(n), 0);
  std::vector<int> punct(static_cast<size_t>(n), 0);
  std::vector<int> casing(static_cast<size_t>(n), 0);
  double latency = 0.0;

  int rc = pmc_zealot_score_dictation_words(
      ptrs.data(),
      lens.data(),
      static_cast<int>(n),
      tags.data(),
      probs.data(),
      punct.data(),
      casing.data(),
      &latency);

  if (rc == 0) {
    std::vector<jint> jTags(static_cast<size_t>(n));
    std::vector<jint> jPunct(static_cast<size_t>(n));
    std::vector<jint> jCase(static_cast<size_t>(n));
    for (jsize i = 0; i < n; i++) {
      jTags[static_cast<size_t>(i)] = static_cast<jint>(tags[static_cast<size_t>(i)]);
      jPunct[static_cast<size_t>(i)] = static_cast<jint>(punct[static_cast<size_t>(i)]);
      jCase[static_cast<size_t>(i)] = static_cast<jint>(casing[static_cast<size_t>(i)]);
    }
    if (outTags != nullptr && env->GetArrayLength(outTags) >= n) {
      env->SetIntArrayRegion(outTags, 0, n, jTags.data());
    }
    if (outPunct != nullptr && env->GetArrayLength(outPunct) >= n) {
      env->SetIntArrayRegion(outPunct, 0, n, jPunct.data());
    }
    if (outCase != nullptr && env->GetArrayLength(outCase) >= n) {
      env->SetIntArrayRegion(outCase, 0, n, jCase.data());
    }
    if (outLatencyMs != nullptr && env->GetArrayLength(outLatencyMs) >= 1) {
      jdouble lat = static_cast<jdouble>(latency);
      env->SetDoubleArrayRegion(outLatencyMs, 0, 1, &lat);
    }
  }
  return static_cast<jint>(rc);
}

JNIEXPORT jboolean JNICALL
Java_com_margelo_nitro_oalocalai_OALocalAiBridge_nativeAfmiAdmitOp(
    JNIEnv* env, jclass, jbyteArray opUtf8) {
  std::string op = bytesToStdString(env, opUtf8);
  return pmc_afmi_admit_op(op.c_str()) ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jboolean JNICALL
Java_com_margelo_nitro_oalocalai_OALocalAiBridge_nativeAfmiAdmitKind(
    JNIEnv* env, jclass, jbyteArray kindUtf8) {
  std::string kind = bytesToStdString(env, kindUtf8);
  return pmc_afmi_admit_kind(kind.c_str()) ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jboolean JNICALL
Java_com_margelo_nitro_oalocalai_OALocalAiBridge_nativeAfmiAdmitRecapRequest(
    JNIEnv* env, jclass, jbyteArray opUtf8, jlong promptBytes, jint thermalState) {
  std::string op = bytesToStdString(env, opUtf8);
  return pmc_afmi_admit_recap_request(
             op.c_str(),
             static_cast<int64_t>(promptBytes),
             static_cast<int32_t>(thermalState))
      ? JNI_TRUE
      : JNI_FALSE;
}

JNIEXPORT jlong JNICALL
Java_com_margelo_nitro_oalocalai_OALocalAiBridge_nativeAfmiClampRecapTokens(
    JNIEnv*, jclass, jlong requestedTokens) {
  return static_cast<jlong>(
      pmc_afmi_clamp_recap_tokens(static_cast<int64_t>(requestedTokens)));
}

JNIEXPORT jbyteArray JNICALL
Java_com_margelo_nitro_oalocalai_OALocalAiBridge_nativeCompactWithDragoon(
    JNIEnv* env,
    jclass,
    jbyteArray goalUtf8,
    jbyteArray toolOutputUtf8,
    jint maxTokens,
    jdoubleArray outStats) {
  std::string goal = bytesToStdString(env, goalUtf8);
  std::string toolOutput = bytesToStdString(env, toolOutputUtf8);
  char* outText = nullptr;
  size_t outLen = 0;
  pmc_dragoon_compact_stats_t stats;
  memset(&stats, 0, sizeof(stats));
  char errBuf[512] = {0};

  int rc = pmc_dragoon_compact(
      goal.c_str(),
      toolOutput.data(),
      toolOutput.size(),
      static_cast<int32_t>(maxTokens),
      0,
      &outText,
      &outLen,
      &stats,
      errBuf,
      sizeof(errBuf));

  if (outStats != nullptr && env->GetArrayLength(outStats) >= 11) {
    jdouble packed[11] = {
        static_cast<jdouble>(rc),
        static_cast<jdouble>(stats.input_tokens),
        static_cast<jdouble>(stats.raw_input_tokens),
        static_cast<jdouble>(stats.output_tokens),
        static_cast<jdouble>(stats.ffn_width),
        static_cast<jdouble>(stats.verbatim_appended),
        static_cast<jdouble>(stats.hallucinated_dropped),
        static_cast<jdouble>(stats.prefill_ms),
        static_cast<jdouble>(stats.decode_ms),
        static_cast<jdouble>(stats.total_ms),
        static_cast<jdouble>(stats.tokens_per_sec),
    };
    env->SetDoubleArrayRegion(outStats, 0, 11, packed);
  }

  if (rc == 0 && outText != nullptr) {
    jbyteArray res = bytesFromCString(env, outText, outLen);
    pmc_dragoon_free_str(outText);
    return res;
  }
  if (outText != nullptr) {
    pmc_dragoon_free_str(outText);
  }
  return bytesFromCString(env, errBuf, strlen(errBuf));
}

}  // extern "C"
