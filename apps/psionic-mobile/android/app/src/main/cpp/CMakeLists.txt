cmake_minimum_required(VERSION 3.22.1)
project(psionic_mobile_core LANGUAGES C)

set(GENERATED_COAX_C "${CMAKE_CURRENT_SOURCE_DIR}/Generated/psionic_mobile_core.c")
set(GENERATED_ZEALOT_C "${CMAKE_CURRENT_SOURCE_DIR}/Generated/zealot_gym_bundle.c")
set(NATIVE_ZSTD_DIR "${CMAKE_CURRENT_SOURCE_DIR}/../../../../../native-zstd")
set(NATIVE_ZEALOT_DIR "${CMAKE_CURRENT_SOURCE_DIR}/../../../../../native-zealot")
if(NOT EXISTS "${GENERATED_COAX_C}" OR NOT EXISTS "${GENERATED_ZEALOT_C}")
    message(FATAL_ERROR "Missing ${GENERATED_COAX_C} or ${GENERATED_ZEALOT_C}. Run apps/psionic-mobile/android/build.sh to generate #authority Coax C11 sources.")
endif()

add_library(
    psionic_mobile_core
    SHARED
    pmc-jni.c
    "${NATIVE_ZSTD_DIR}/pmc_zstd.c"
    "${NATIVE_ZEALOT_DIR}/pmc_zealot.c"
    "${GENERATED_COAX_C}"
    "${GENERATED_ZEALOT_C}"
)

set_source_files_properties(
    "${GENERATED_COAX_C}"
    PROPERTIES
    COMPILE_OPTIONS "-Wno-unused-function;-Wno-unused-variable;-Wno-unknown-attributes;-ffp-contract=off;-fno-fast-math"
)

set_source_files_properties(
    "${GENERATED_ZEALOT_C}"
    PROPERTIES
    COMPILE_OPTIONS "-Wno-unused-function;-Wno-unused-variable;-Wno-unknown-attributes;-ffp-contract=off;-fno-fast-math;-Wframe-larger-than=1048576;-Dcb_load_be32=zgb_cb_load_be32;-Dcb_load_be64=zgb_cb_load_be64;-Dcb_load_le32=zgb_cb_load_le32;-Dcb_load_le64=zgb_cb_load_le64;-Dcb_store_be32=zgb_cb_store_be32;-Dcb_store_be64=zgb_cb_store_be64;-Dcb_store_le32=zgb_cb_store_le32;-Dcb_store_le64=zgb_cb_store_le64;-Dcb_ct_equal=zgb_cb_ct_equal;-Dcb_ct_select32=zgb_cb_ct_select32;-Dcb_ct_select64=zgb_cb_ct_select64;-Dcb_mask=zgb_cb_mask;-Dcb_span=zgb_cb_span"
)

if(ANDROID_ABI STREQUAL "arm64-v8a")
    set_source_files_properties(
        "${NATIVE_ZEALOT_DIR}/pmc_zealot.c"
        PROPERTIES
        COMPILE_OPTIONS "-march=armv8.2-a+dotprod"
    )
endif()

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
    "${NATIVE_ZEALOT_DIR}"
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
    target_link_libraries(psionic_mobile_core PRIVATE "${log-lib}" m)
else()
    target_link_libraries(psionic_mobile_core PRIVATE m)
endif()
