set(PSI_APP_ROOT "${CMAKE_CURRENT_LIST_DIR}/../../..")
set(PSI_GHOSTTY_ROOT "${PSI_APP_ROOT}/vendor-sources/ghostty-vt")
set(PSI_GHOSTTY_JNILIBS "${PSI_GHOSTTY_ROOT}/android/jniLibs")
set(PSI_GHOSTTY_INCLUDE "${PSI_GHOSTTY_ROOT}/include")

add_library(psi-ghostty-vt SHARED IMPORTED)
set_target_properties(
  psi-ghostty-vt
  PROPERTIES IMPORTED_LOCATION "${PSI_GHOSTTY_JNILIBS}/${ANDROID_ABI}/libghostty-vt.so"
)

target_include_directories(
  PsiTerminal
  PRIVATE "${PSI_GHOSTTY_INCLUDE}"
)

target_link_libraries(PsiTerminal psi-ghostty-vt log)

# PsiTerminal is linked into NitroUIRuntime as a STATIC archive without --whole-archive,
# so lld drops PsiTerminalJni.cpp.o because its Java_* JNI exports are only resolved via dlsym.
target_sources(
  NitroUIRuntime
  PRIVATE "${CMAKE_CURRENT_LIST_DIR}/src/main/cpp/PsiTerminalJni.cpp"
)
target_include_directories(
  NitroUIRuntime
  PRIVATE "${PSI_GHOSTTY_INCLUDE}"
)
target_link_libraries(NitroUIRuntime PRIVATE psi-ghostty-vt log)
