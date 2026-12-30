#include <jni.h>
#include <cstdint>
#include <mutex>
#include <string>

#include "psi_highlights.h"

namespace margelo::nitro::psi::highlights {
std::mutex& psiHighlightsLexerMutex();
}

extern "C" JNIEXPORT jintArray JNICALL
Java_com_margelo_nitro_psi_highlights_PsiHighlightsNative_nativeTokenize(
    JNIEnv* env, jclass /*clazz*/, jbyteArray utf8Source, jint languageId) {
  if (utf8Source == nullptr || languageId <= 0 || languageId > UINT8_MAX) {
    return nullptr;
  }
  const jsize len = env->GetArrayLength(utf8Source);
  if (len <= 0) {
    return env->NewIntArray(0);
  }
  std::string buffer(static_cast<size_t>(len), '\0');
  env->GetByteArrayRegion(utf8Source, 0, len, reinterpret_cast<jbyte*>(buffer.data()));
  if (env->ExceptionCheck()) {
    return nullptr;
  }

  std::lock_guard lock(margelo::nitro::psi::highlights::psiHighlightsLexerMutex());
  const uint32_t* records = nullptr;
  const int64_t count = psi_highlights_tokenize(
      reinterpret_cast<const uint8_t*>(buffer.data()),
      buffer.size(),
      static_cast<uint8_t>(languageId),
      &records);
  if (count < 0) {
    return nullptr;
  }
  const jsize outLen = static_cast<jsize>(count);
  jintArray result = env->NewIntArray(outLen);
  if (result == nullptr) {
    return nullptr;
  }
  if (outLen > 0 && records != nullptr) {
    env->SetIntArrayRegion(result, 0, outLen, reinterpret_cast<const jint*>(records));
  }
  return result;
}
