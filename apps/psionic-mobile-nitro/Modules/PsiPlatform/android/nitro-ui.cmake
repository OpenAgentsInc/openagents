set(PSI_COAX_GEN "${CMAKE_CURRENT_LIST_DIR}/../coax/generated")
set(PSI_PLATFORM_TARGET "PsiPlatform")
if(DEFINED NITRO_MODULE_TARGET AND TARGET "${NITRO_MODULE_TARGET}")
  set(PSI_PLATFORM_TARGET "${NITRO_MODULE_TARGET}")
endif()

add_library(PsiPlatformCoax STATIC
  "${PSI_COAX_GEN}/psionic_mobile_core.c"
)

set_target_properties(PsiPlatformCoax PROPERTIES
  C_STANDARD 11
  C_STANDARD_REQUIRED ON
)

target_include_directories(PsiPlatformCoax
  PUBLIC "${PSI_COAX_GEN}"
)

target_compile_options(PsiPlatformCoax PRIVATE
  -O2
  -Wno-unused-function
  -Wno-unused-variable
  -Wno-unknown-attributes
  -ffp-contract=off
  -fno-fast-math
)

target_include_directories(${PSI_PLATFORM_TARGET} PRIVATE "${PSI_COAX_GEN}")
target_link_libraries(${PSI_PLATFORM_TARGET} PsiPlatformCoax m)

# PsiPlatform is linked into NitroUIRuntime as a STATIC archive without --whole-archive,
# so lld drops PsiPmcJni.cpp.o because its Java_* JNI exports are only resolved via dlsym.
if(TARGET NitroUIRuntime)
  target_sources(
    NitroUIRuntime
    PRIVATE "${CMAKE_CURRENT_LIST_DIR}/src/main/cpp/PsiPmcJni.cpp"
  )
  target_include_directories(NitroUIRuntime PRIVATE "${PSI_COAX_GEN}")
  target_link_libraries(NitroUIRuntime PRIVATE PsiPlatformCoax m)
endif()
