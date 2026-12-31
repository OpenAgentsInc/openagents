set(OAH_LEXER "${CMAKE_CURRENT_LIST_DIR}/../lexer")

add_library(OAHighlightsLexer STATIC
  "${OAH_LEXER}/oa_highlights.c"
  "${OAH_LEXER}/Vendor/highlights/highlights.c"
  "${OAH_LEXER}/Vendor/wasm2c/wasm-rt-impl.c"
  "${OAH_LEXER}/Vendor/wasm2c/wasm-rt-mem-impl.c"
)

set_target_properties(OAHighlightsLexer PROPERTIES
  C_STANDARD 99
  C_EXTENSIONS ON
)

target_include_directories(OAHighlightsLexer
  PUBLIC "${OAH_LEXER}/include"
  PRIVATE
    "${OAH_LEXER}"
    "${OAH_LEXER}/Vendor"
    "${OAH_LEXER}/Vendor/highlights"
    "${OAH_LEXER}/Vendor/wasm2c"
)

# Plain malloc memory with explicit bounds checks: no guard-page signal handlers competing with ART.
target_compile_definitions(OAHighlightsLexer PRIVATE
  WASM_RT_USE_MMAP=0
  WASM_RT_MEMCHECK_BOUNDS_CHECK=1
  WASM_RT_SKIP_SIGNAL_RECOVERY=1
)

# Generated lexers are several times slower unoptimized, so Debug builds use -O2 too.
target_compile_options(OAHighlightsLexer PRIVATE -O2)

target_link_libraries(OAHighlights OAHighlightsLexer)
