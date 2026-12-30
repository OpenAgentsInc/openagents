set(PSIH_LEXER "${CMAKE_CURRENT_LIST_DIR}/../lexer")

add_library(PsiHighlightsLexer STATIC
  "${PSIH_LEXER}/psi_highlights.c"
  "${PSIH_LEXER}/Vendor/highlights/highlights.c"
  "${PSIH_LEXER}/Vendor/wasm2c/wasm-rt-impl.c"
  "${PSIH_LEXER}/Vendor/wasm2c/wasm-rt-mem-impl.c"
)

set_target_properties(PsiHighlightsLexer PROPERTIES
  C_STANDARD 99
  C_EXTENSIONS ON
)

target_include_directories(PsiHighlightsLexer
  PUBLIC "${PSIH_LEXER}/include"
  PRIVATE
    "${PSIH_LEXER}"
    "${PSIH_LEXER}/Vendor"
    "${PSIH_LEXER}/Vendor/highlights"
    "${PSIH_LEXER}/Vendor/wasm2c"
)

# Plain malloc memory with explicit bounds checks: no guard-page signal handlers competing with ART.
target_compile_definitions(PsiHighlightsLexer PRIVATE
  WASM_RT_USE_MMAP=0
  WASM_RT_MEMCHECK_BOUNDS_CHECK=1
  WASM_RT_SKIP_SIGNAL_RECOVERY=1
)

# Generated lexers are several times slower unoptimized, so Debug builds use -O2 too.
target_compile_options(PsiHighlightsLexer PRIVATE -O2)

target_link_libraries(PsiHighlights PsiHighlightsLexer)
