#!/usr/bin/env bash
# Firm reason: 5 (a thin wrapper: builds a Coax tool with the host C compiler, then runs it)
# Runs a command-line tool written in Coax: coax/web/NAME.coax (or any FILE.coax
# whose `tool_main :: () -> int #export_c` is the program), built with the
# platform effects of coax/lib/sys and coax/lib/net/cdp.coax into
# coax/web/build/tools/NAME, rebuilt when a Coax or platform source is newer.
# The entropy policy (coax/lib/crypto/entropy.coax) is linked here; a tool
# does not #load it. A tool with a "// tool.sh: tls" line (in its file or a
# file it #loads from its own directory) also links tls-native.c with coax/platform/tls-env.sh's flags,
# for wss:// and https:// (coax/lib/net/relay_conn.coax, http.coax). A
# "// tool.sh: run-steps N" line in the tool's own file gives the compiler a
# larger compile-time budget (coax --run-steps), for a tool that loads the
# secp256k1 tables (openagents/daemon/host.coax). A "// tool.sh: release" line in the
# tool's own file emits release C (coax c --release: no checked-arithmetic
# traps), for a long numerical tool such as a training run (psionic/examples/fit-mnist.coax).
# A "// tool.sh: stack-gib N" line gives tool_main an N GiB stack (address space, committed
# as it is touched) in place of 1 GiB, for a tool whose buffers are larger
# (metaverse/worlds/tools/humans/pack_human.coax).
#   coax/web/tool.sh shot URL OUT.png [WxH] [WAIT_MS] [--eval JS]
#   coax/web/tool.sh clip URL OUT.mp4 [--size WxH] [--seconds S] ...
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"; repo="$(cd "$here/../.." && pwd)"
[[ $# -ge 1 ]] || { echo "usage: coax/web/tool.sh NAME|FILE.coax [ARGS...]" >&2; exit 2; }
src="$here/$1.coax"
if [[ "$1" == *.coax ]]; then
  src="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
elif [[ ! -f "$src" ]]; then
  for dir in "$repo/metaverse/tools" "$repo/metaverse/room" "$repo/services/tools"; do
    if [[ -f "$dir/$1.coax" ]]; then src="$dir/$1.coax"; break; fi
  done
fi
shift
name="$(basename "$src" .coax)"; p="$repo/coax/platform"
# An explicitly selected, qualified compiler stays separate from the
# checkout's default compiler. Its bytes also separate cached tool images.
coax="${COAX:-$repo/coax/bin/coax}"
compiler_hash="$(shasum -a 256 "$coax" | cut -d ' ' -f 1)"
bin="$here/build/tools/$name-$compiler_hash"
# Imports may live beside the entry file, beside web tools or in Verse,
# Psionic, apps, protocol and OS sources. Conservatively watch those Coax trees as well as the entry/native
# inputs when no source list was recorded; a cached executable must not silently retain an older #load.
# A build records the sources it read (coax deps) in NAME.sources; with that
# list, only those files, the compiler and the platform sources can make it
# stale, so a change elsewhere in the repository doesn't rebuild the tool.
sources="$bin.sources"
# The image is named by its file's name, which two tools can share (apps/openagents-desktop/linux/check.coax
# and metaverse/web/demos/hud/check.coax are both "check"), so each image records the entry file it
# was built from, and another entry with the same name rebuilds it rather than running the wrong program.
entry="$bin.entry"
# `// tool.sh: objc FILE.m FRAMEWORK...` (macOS): one Objective-C unit (repo-relative) for platform
# effects only a private Objective-C framework offers (the iOS Simulator shim, #13811), linked with
# those frameworks. A change to it rebuilds the tool. Elsewhere the line is ignored.
objc_src=""; objc_fw=()
if [[ "$(uname -s)" == Darwin ]]; then
  read -r objc_src objc_rest < <(sed -n 's|^// tool.sh: objc \(.*\)$|\1|p' "$src" | head -n 1) || true
  if [[ -n "$objc_src" ]]; then objc_src="$repo/$objc_src"; for f in ${objc_rest:-}; do objc_fw+=(-framework "$f"); done; fi
fi
why=""
if [[ ! -x "$bin" ]]; then why="first build"
elif [[ -n "$objc_src" && "$objc_src" -nt "$bin" ]]; then why="${objc_src#"$repo/"} changed"
elif [[ "$(cat "$entry" 2>/dev/null)" != "$src" ]]; then why="another ${name}.coax was built here last"
elif changed="$(find "$coax" "$p" "$here/tool.sh" "$repo/coax/lib/crypto/entropy.coax" -newer "$bin" -print -quit)"; [[ -n "$changed" ]]; then why="$changed changed"
elif [[ -s "$sources" ]]; then
  while IFS= read -r f; do
    if [[ ! -e "$f" || "$f" -nt "$bin" ]]; then why="$f changed"; break; fi
  done < "$sources"
  [[ -n "$why" ]] || { changed="$(find "$(dirname "$src")" -maxdepth 1 -name '*.coax' -newer "$bin" -print -quit)"; [[ -z "$changed" ]] || why="$changed changed"; }
elif changed="$(find "$src" "$(dirname "$src")" "$repo/coax" "$repo/coax-libs" "$repo/metaverse" "$repo/psionic" "$repo/services" "$repo/apps" "$repo/proto" -name '*.coax' -newer "$bin" -print -quit)"; [[ -n "$changed" ]]; then
  why="$changed changed"
fi
if [[ -n "$why" ]]; then
  started=$SECONDS
  # Say why the tool isn't up yet: a rebuild takes a while (Coder about 30 s).
  [[ ! -t 2 ]] || printf '%s: rebuilding (%s) ...\n' "$name" "${why#"$repo/"}" >&2
  if [[ "$(uname -s)" == Darwin ]]; then cc=(/usr/bin/clang -D_DARWIN_C_SOURCE); libs=(-framework Security -framework CoreFoundation); else cc=("${CC:-gcc}" -D_DEFAULT_SOURCE); libs=(-lpthread); fi
  tls=()
  near=("$src"); while read -r f; do near+=("$(dirname "$src")/$f"); done < <(sed -n 's/^#load "\([^/"]*\.coax\)";.*/\1/p' "$src")
  if grep -qs '^// tool.sh: tls' "${near[@]}"; then
    # shellcheck source=/dev/null
    source "$p/tls-env.sh"; tls=("$p/tls-native.c" $CXTLS_CFLAGS); libs+=($CXTLS_LIBS)
  fi
  if grep -qs '^// tool.sh: server' "${near[@]}"; then
    # shellcheck source=/dev/null
    [[ ${#tls[@]} -gt 0 ]] || { source "$p/tls-env.sh"; tls=("$p/tls-native.c" $CXTLS_CFLAGS); libs+=($CXTLS_LIBS); }
    tls+=("$p/socket-server-native.c")
  fi
  steps=(); n="$(sed -n 's|^// tool.sh: run-steps \([0-9][0-9]*\)$|\1|p' "$src" | head -n 1)"; [[ -z "$n" ]] || steps=(--run-steps "$n")
  release=(); ! grep -qs '^// tool.sh: release$' "$src" || release=(--release)
  stack=(); n="$(sed -n 's|^// tool.sh: stack-gib \([0-9][0-9]*\)$|\1|p' "$src" | head -n 1)"; [[ -z "$n" ]] || stack=("-DCOAX_TOOL_STACK=((size_t)$n<<30)")
  work="$(mktemp -d)"; trap 'rm -rf "$work"' EXIT
  "$coax" c "$repo/coax/lib/crypto/entropy.coax" --library --header "$work/entropy-policy.h" > "$work/entropy.c"
  "$coax" deps "$src" ${steps[@]+"${steps[@]}"} > "$work/deps.json" 2> /dev/null & deps_pid=$!
  "$coax" c "$src" --library ${steps[@]+"${steps[@]}"} ${release[@]+"${release[@]}"} > "$work/$name.c"
  mkdir -p "$(dirname "$bin")"
  # IEEE arithmetic as written (no fused multiply-adds, as coax/web/wasm.sh, and pow() the C
  # library's, not folded to x * x): a tool that reproduces another program's floats
  # (metaverse/worlds/tools/humans/pack_human.coax) needs each rounding
  build=("${cc[@]}" -std=c11 -O2 -ffp-contract=off -fno-fast-math -fno-builtin-pow ${stack[@]+"${stack[@]}"})
  units=("$p/tool-native.c" "$p/process-native.c" "$p/store-file-native.c" "$p/read-file-native.c" "$p/socket-native.c" "$p/entropy-native.c" "$p/entropy-foreign.c" "$p/agent-signer-none.c")
  # Every checkout shares the compiled tools (#13139): the C compiler takes most of a build
  # (about 15 of 17 s for shot), and a new worktree would pay it again for the same C. The
  # key is what the executable is made from: the tool's C, the platform sources, and the C
  # compiler with its flags. COAX_TOOL_CACHE names the directory (0: none). Entries go
  # 14 days after their last use.
  cache="${COAX_TOOL_CACHE:-$HOME/.cache/coax-tools}"; key=""
  if [[ "$cache" != 0 ]]; then
    key="$({ cat "$work/$name.c" "$work/entropy.c" "$work/entropy-policy.h" "$p"/*.c "$p"/*.h "$p"/*.inc ${objc_src:+"$objc_src"}
             printf '%s\n' "$name" "${build[@]}" "${units[@]##*/}" ${tls[@]+"${tls[@]}"} "${libs[@]}" ${objc_fw[@]+"${objc_fw[@]}"}; "${cc[0]}" --version; uname -sm; } 2> /dev/null | shasum -a 256 | cut -d ' ' -f 1)"
  fi
  if [[ -n "$key" && -x "$cache/$key" ]] && cp "$cache/$key" "$work/$name" 2> /dev/null; then
    touch "$cache/$key" 2> /dev/null || true
  else
    objc_o=()
    if [[ -n "$objc_src" ]]; then
      /usr/bin/clang -c -O2 -fobjc-arc -Wall -I"$p" -o "$work/objc-unit.o" "$objc_src"; objc_o=("$work/objc-unit.o" "${objc_fw[@]}")
    fi
    "${build[@]}" -I"$work" -I"$p" -o "$work/$name" "$work/$name.c" "${units[@]}" "$work/entropy.c" ${tls[@]+"${tls[@]}"} ${objc_o[@]+"${objc_o[@]}"} "${libs[@]}" -lm
    if [[ -n "$key" ]] && mkdir -p "$cache" 2> /dev/null && cp "$work/$name" "$cache/$key.$$" 2> /dev/null; then
      mv -f "$cache/$key.$$" "$cache/$key" 2> /dev/null || rm -f "$cache/$key.$$"
      find "$cache" -type f -atime +14 -mtime +14 -delete 2> /dev/null || true
    fi
  fi
  mv -f "$work/$name" "$bin"
  printf '%s' "$src" > "$entry"
  # the sources this build read, for the next staleness check (none: the broad check)
  if wait "$deps_pid" && grep -o '"sources":\[[^]]*\]' "$work/deps.json" | grep -o '"/[^"]*"' | tr -d '"' > "$work/sources" && [[ -s "$work/sources" ]]; then
    mv -f "$work/sources" "$sources"
  else rm -f "$sources"; fi
  rm -rf "$work"; trap - EXIT
  [[ ! -t 2 ]] || printf '%s: built in %d s\n' "$name" $((SECONDS - started)) >&2
fi
[[ "${COAX_TOOL_BUILD_ONLY:-0}" != "1" ]] || exit 0
COAX_TOOL_REPO="${COAX_TOOL_REPO:-$repo}" exec "$bin" "$@"
