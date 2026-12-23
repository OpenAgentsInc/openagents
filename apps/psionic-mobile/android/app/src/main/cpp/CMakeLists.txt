cmake_minimum_required(VERSION 3.22.1)
project(psionic_mobile_core LANGUAGES C)

set(GENERATED_COAX_C "${CMAKE_CURRENT_SOURCE_DIR}/Generated/psionic_mobile_core.c")
set(NATIVE_ZSTD_DIR "${CMAKE_CURRENT_SOURCE_DIR}/../../../../../native-zstd")
if(NOT EXISTS "${GENERATED_COAX_C}")
    message(FATAL_ERROR "Missing ${GENERATED_COAX_C}. Run apps/psionic-mobile/android/build.sh to generate #authority Coax C11 sources.")
endif()

add_library(
    psionic_mobile_core
    SHARED
    pmc-jni.c
    "${NATIVE_ZSTD_DIR}/pmc_zstd.c"
    "${GENERATED_COAX_C}"
)

set_target_properties(
    psionic_mobile_core
    PROPERTIES
    C_STANDARD 11
    C_STANDARD_REQUIRED ON
)

target_include_directories(
    psionic_mobile_core
    PRIVATE
    "${CMAKE_CURRENT_SOURCE_DIR}/Generated"
    "${NATIVE_ZSTD_DIR}"
)

# Enforce <= 256 KiB stack frames (#13747) and Android 15+ 16 KB page alignment.
target_compile_options(
    psionic_mobile_core
    PRIVATE
    -O2
    -fvisibility=hidden
    -Wframe-larger-than=262144
    -Werror=frame-larger-than
)

target_link_options(
    psionic_mobile_core
    PRIVATE
    "-Wl,-z,max-page-size=16384"
)

find_library(log-lib log)
if(log-lib)
    target_link_libraries(psionic_mobile_core PRIVATE "${log-lib}")
endif()
