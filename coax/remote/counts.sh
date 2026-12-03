#!/usr/bin/env bash
# Firm reason: 5. The allowlist counts of the green-main pipeline
# (docs/metaverse/green-main-pipeline.md, "The allowlist counts", #13266): git show
# and awk over five files at a commit, so after.sh reads them with no host and
# no build.
#
#   coax/remote/counts.sh show [REV]        NAME VALUE for each count at REV (default HEAD)
#   coax/remote/counts.sh check BASE [REV]  the counts a commit in BASE..REV raised and REV
#                                           still holds raised: one line each,
#                                           "count NAME CULPRIT BASELINE NOW"; status 1 when any
#
# The counts: parity-known and parity-gaps (metaverse/everglade/features.coax EF_KNOWN and
# EF_GAPS), components-to-move (coax/web/components-check.coax CC_TO_MOVE),
# wire-allowlist (the lines of proto/wire-allowlist.txt), tools-port (the lines of
# coax/tools-port.txt), layer-RULE (metaverse/engine/layer-allowlist.txt's lines per rule)
# and sql-rules-routes (services/api/*.c calling plpgsql functions in schema.sql, directly or
# through sql functions that call them).
#
# The rule. Walking BASE..REV (first parent), the baseline of a count starts at
# its value at BASE and falls with it: the lowest value since BASE. REV is red
# for a count when its value is above that baseline, and the culprit is the
# first commit after the lowest point that went above it. A commit whose
# message has a trailer "Rebaseline: NAME: why" (the why at least ten
# characters) sets the baseline to its own value: a count that grows because a
# check covers more (tools-port: 755 to 1,243 on 2026-11-02, when tools-check
# began to list every untracked tool, 45bdff5358) says so in the commit, and
# the growth is not red. A count that falls is the new baseline.
set -uo pipefail
export LC_ALL=C
CN_FILES=(metaverse/everglade/features.coax everglade/features.coax proto/wire-allowlist.txt coax/tools-port.txt metaverse/engine/layer-allowlist.txt metaverse-engine/layer-allowlist.txt contexts.txt services/api/schema.sql ':(glob)services/api/*.c')
CN_NAMES="parity-known parity-gaps wire-allowlist tools-port layer-engine-up layer-everglade-up layer-tests layer-context sql-rules-routes"
cn_show() {   # rev: NAME VALUE lines (a count whose file is missing at REV is left out)
  local r="$1" feat_path="" allow_path=""
  if git cat-file -e "$r:metaverse/everglade/features.coax" 2> /dev/null; then
    feat_path="metaverse/everglade/features.coax"
  elif git cat-file -e "$r:everglade/features.coax" 2> /dev/null; then
    feat_path="everglade/features.coax"
  fi
  if [[ -n "$feat_path" ]]; then
    git show "$r:$feat_path" 2> /dev/null | awk '
      /^EF_KNOWN_COUNT :: [0-9]+/ { sub(/^EF_KNOWN_COUNT :: /, ""); sub(/;.*/, ""); pk = $0; next }
      /^EF_GAPS_COUNT :: [0-9]+/  { sub(/^EF_GAPS_COUNT :: /, "");  sub(/;.*/, ""); pg = $0; next }
      /^EF_KNOWN :: \[[0-9]+\]/ && pk == "" { sub(/^EF_KNOWN :: \[/, ""); sub(/\].*/, ""); pk = $0 }
      /^EF_GAPS :: \[[0-9]+\]/  && pg == "" { sub(/^EF_GAPS :: \[/, "");  sub(/\].*/, ""); pg = $0 }
      END { if (pk != "") print "parity-known " pk; if (pg != "") print "parity-gaps " pg }'
  fi
  git show "$r:coax/web/components-check.coax" 2> /dev/null | awk '
    /^CC_TO_MOVE_COUNT :: [0-9]+/ { sub(/^CC_TO_MOVE_COUNT :: /, ""); sub(/;.*/, ""); n = $0; next }
    /^CC_TO_MOVE :: \[[0-9]+\]/ && n == "" { sub(/^CC_TO_MOVE :: \[/, ""); sub(/\].*/, ""); n = $0 }
    END { if (n != "") print "components-to-move " n }'
  local f n
  for f in wire-allowlist:proto/wire-allowlist.txt tools-port:coax/tools-port.txt; do
    git cat-file -e "$r:${f#*:}" 2> /dev/null || continue
    echo "${f%%:*} $(git show "$r:${f#*:}" | grep -cvE '^[[:space:]]*(#|$)')"
  done
  if git cat-file -e "$r:metaverse/engine/layer-allowlist.txt" 2> /dev/null; then
    allow_path="metaverse/engine/layer-allowlist.txt"
  elif git cat-file -e "$r:metaverse-engine/layer-allowlist.txt" 2> /dev/null; then
    allow_path="metaverse-engine/layer-allowlist.txt"
  fi
  if [[ -n "$allow_path" ]]; then
    local has_ctx=0
    git cat-file -e "$r:contexts.txt" 2> /dev/null && has_ctx=1
    git show "$r:$allow_path" |
      awk -v has_ctx="$has_ctx" '!/^[[:space:]]*(#|$)/ { n[$1]++ } END { m = has_ctx ? 4 : 3; split("engine-up everglade-up tests context", k, " "); for (i = 1; i <= m; i++) print "layer-" k[i], n[k[i]] + 0 }'
  fi
  if git cat-file -e "$r:services/api/schema.sql" 2> /dev/null; then
    local fns
    # The plpgsql functions, and the sql functions that call one at any depth: a route that asks
    # verse.edit_switch, a sql wrapper of the plpgsql verse.edit_switch_0110 (migrations/0110), asks
    # plpgsql rules too. A function's text runs from its CREATE line to pg_dump's next "--" line.
    fns="$(git show "$r:services/api/schema.sql" | awk '
      function flush() { if (fn != "" && fn ~ /\./) { nm[++N] = fn; lg[N] = lang; bd[N] = body } fn = ""; lang = ""; body = "" }
      /^CREATE (OR REPLACE )?FUNCTION / { flush(); fn = $0; sub(/^CREATE (OR REPLACE )?FUNCTION /, "", fn); sub(/\(.*/, "", fn) }
      fn != "" && lang == "" && /LANGUAGE / { lang = ($0 ~ /LANGUAGE plpgsql([;[:space:]]|$)/) ? "plpgsql" : "other" }
      fn != "" && /^--$/ { flush(); next }
      fn != "" { body = body "\n" $0 }
      END {
        flush()
        for (i = 1; i <= N; i++) if (lg[i] == "plpgsql") rules[nm[i]] = 1
        do {
          grew = 0
          for (i = 1; i <= N; i++) {
            if (nm[i] in rules) continue
            for (f in rules) if (index(bd[i], f "(")) { rules[nm[i]] = 1; grew = 1; break }
          }
        } while (grew)
        for (f in rules) print f "("
      }
    ' | sort -u)"
    n=0
    [[ -z "$fns" ]] || n="$(git grep -Fl -f <(printf '%s\n' "$fns") "$r" -- ':(glob)services/api/*.c' 2> /dev/null | wc -l | tr -d ' ')"
    echo "sql-rules-routes $n"
  fi
}
cn_rebaselined() {   # commit: the names its "Rebaseline: NAME: why" trailers name
  git log -1 --format='%(trailers:key=Rebaseline,valueonly,separator=%x0a)' "$1" 2> /dev/null |
    awk '{ i = index($0, ":"); if (i < 2) next; name = substr($0, 1, i - 1); why = substr($0, i + 1); gsub(/^[ \t]+|[ \t]+$/, "", name); gsub(/^[ \t]+/, "", why); if (length(why) >= 10) print name }'
}
cn_check() {   # base rev: "count NAME CULPRIT BASELINE NOW" lines; status 1 when any
  local base="$1" rev="${2:-HEAD}" c rows
  git rev-parse -q --verify "$base^{commit}" > /dev/null 2>&1 || { echo "counts: no commit $base" >&2; return 2; }
  # The commits that touch a counted file, oldest first; each one's counts and rebaselines.
  rows="$( { cn_show "$base" | sed 's/^/0 base /'
    local i=0
    while read -r c; do
      i=$((i + 1))
      cn_show "$c" | sed "s/^/$i $c /"
      cn_rebaselined "$c" | sed "s/^/$i $c rebaseline /"
    done < <(git rev-list --reverse --first-parent "$base..$rev" -- "${CN_FILES[@]}")
  } )"
  awk -v names="$CN_NAMES" '
    # rows: INDEX COMMIT NAME VALUE, or INDEX COMMIT rebaseline NAME
    $3 == "rebaseline" { rb[$1 SUBSEP $4] = 1; next }
    { v[$1 SUBSEP $3] = $4; at[$1] = $2; if ($1 > last) last = $1 }
    END {
      n = split(names, nm, " "); bad = 0
      for (k = 1; k <= n; k++) {
        name = nm[k]; have = 0
        for (i = 0; i <= last; i++) {
          if (!((i SUBSEP name) in v)) continue
          x = v[i SUBSEP name] + 0
          if (!have || x <= low || (i SUBSEP name) in rb) { low = x; lowat = i; have = 1 }
          now = x
        }
        if (!have || now <= low) continue
        for (i = lowat + 1; i <= last; i++) if ((i SUBSEP name) in v && v[i SUBSEP name] + 0 > low) break
        print "count", name, at[i], low, now; bad = 1
      }
      exit bad
    }' <<< "$rows"
}
if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  case "${1:-}" in
    show) cn_show "${2:-HEAD}" ;;
    check) [[ -n "${2:-}" ]] || { echo "counts.sh check BASE [REV]" >&2; exit 2; }; cn_check "$2" "${3:-HEAD}" ;;
    *) sed -n '6,10p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2 ;;
  esac
fi
