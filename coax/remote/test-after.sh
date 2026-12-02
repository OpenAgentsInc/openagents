#!/usr/bin/env bash
# Firm reason: 5. The check of after.sh's comparing gates (#13266) in a scratch repository: no host,
# no network, no GitHub (OA_PIPELINE_ISSUES=0) and a stand-in for check.sh (OA_AFTER_CHECK) that
# plays Everglade II's comparison and a flaky suite from marker files in the commit under check.
#   coax/remote/test-after.sh     exit 0 when every case passes
# The cases, each a push to the scratch main and one after.sh --once:
#   1. an ordinary commit: green, main-green moves
#   2. a commit that raises tools-port: red, the red list names that commit and "count tools-port"
#   3. a commit that takes the line out again: green, the entry is fixed
#   4. a commit that raises it with a "Rebaseline: tools-port: why" trailer: green
#   5. a commit worse than production in Everglade II (e2-regress), under two later ones: red, the
#      bisect names it and "e2 tick-p95"; its fix: green
#   6. main-green as bad as the head against production: reported, not red; green
#   7. a suite that fails once and passes when run again: flaky, the entry has an owner, and
#      `after.sh flaky` fails once the entry is older than 7 days
# And the host faults of #13256, none of which may blame a commit:
#   8. the toolchain moved under a host (the check can't judge: 97) until the slot's compiler is
#      installed again: green, main-green moves, nothing on the red list
#   9. a job that fails with empty output (a full host) once: green, nothing on the red list
#  10. a host that can never run the check (the pool is off: the cap): unfinished, main-green stays, nothing on the red list, and the alarm names the cause;
#      once it can, green
#  11. a check that fails on one host and passes on another (#13327): not the commit's; nothing filed
#  12. a full run that finds a culprit the fast runs passed: main-green goes back to just before
#      the culprit, not to the last full green run
# And the mutation report (#13601, #13603), which is never a verdict:
#  15. a since job beside a failing mutation part: the suites alone judge the head (green, main-green
#      moves); a surviving mutant is in the report with its file, procedure, lines, counts and the
#      command with its base, in one GitHub issue, and nothing goes on the red list or is reverted
#  16. a mutation part the tool could not finish ("no summary") and one the hosts could not: tool
#      problems in the report, a comment on that issue, no flaky entry, green; once they finish,
#      nothing is outstanding
# And its lifecycle (#13610): one issue, open exactly while an action item is outstanding:
#  17. survivors, then a later report's recheck that finds them killed, close it
#  18. a new survivor reopens it (never a second issue)
#  19. survivors only in check units (files loaded with #load ... #test) are one line a file in the
#      report and neither open it nor hold it open
#  20. a tool problem keeps it open while it still reproduces, and it closes once it doesn't
#  21. survivors in a file the change didn't touch are one line a file, not an item
#  22. a part its own head's tools can't finish runs again with the newest head's, and clears
#  23. a part that runs out of time is not run again as it is: it becomes two parts of half its
#      suites (I/N as I/2N and (I+N)/2N), again when one of those runs out, and they clear
#  24. a recheck is scoped to its item: the item's suite from the parent of the first commit that
#      changed the item's file, mutating only that file (check.sh mutate-only SUITE BASE FILE), and
#      what it finds in another file is not an item; the fixed item clears
#  25. a procedure's survivors several suites reported are rechecked once and clear in all of them
#  26. with OA_AFTER_MUTATE_TOOLS set, a part runs again at the oldest commit with those tools when
#      its own head is older, and at its own head when that has them, not at the newest head
# And the service watch (#13379):
#  13. a production crash alert's bucket gets one GitHub issue: none while GitHub can't be asked,
#      none for staging, no second when the watcher's memory is gone, a new one after its alert
#      opens again with the issue closed
# And a machine that reads the watcher's shared state (#13525):
#  14. a watcher whose state can't be read for a while is not reported quiet; one whose state is
#      read with an old heartbeat is
set -uo pipefail
export LC_ALL=C
here="$(cd "$(dirname "$0")" && pwd -P)"
w="$(mktemp -d "${TMPDIR:-/tmp}/oa-after-test.XXXXXXXX")" || exit 2
trap 'rm -rf "${w:?}"' EXIT
fails=0
ok() { echo "ok: $*"; }
bad() { echo "FAIL: $*"; fails=$((fails + 1)); }
g() { git -C "$w/repo" -c user.name=t -c user.email=t@t "$@"; }

git init -q --bare "$w/origin.git"
mkdir -p "$w/repo/coax/remote" "$w/repo/coax/web" "$w/repo/everglade" "$w/repo/proto" "$w/repo/metaverse-engine" "$w/repo/lib"
cp "$here/after.sh" "$here/pipeline-lib.sh" "$here/counts.sh" "$w/repo/coax/remote/"
# Pre-build mutants-records once before scratch runs so parallel/first-time builds never race or leak stderr (#13991).
COAX_TOOL_BUILD_ONLY=1 "$here/../web/tool.sh" "$here/mutants-records.coax" > /dev/null
cat > "$w/mutants-records" <<EOF
#!/usr/bin/env bash
exec "$here/../web/tool.sh" "$here/mutants-records.coax" "\$@"
EOF
chmod +x "$w/mutants-records"
export OA_MUTANTS_RECORDS="$w/mutants-records"
# Isolate from any caller pipeline/remote environment so scratch gates are 100% deterministic (#13991).
unset OA_PIPELINE_REMOTE OA_PIPELINE_MAIN OA_PIPELINE_GREEN OA_PIPELINE_QUEUE OA_PIPELINE_REJECTED \
      OA_PIPELINE_NOTIFY OA_PIPELINE_GH_REPO OA_AFTER_MUTATE OA_AFTER_PARTS OA_AFTER_MODULE_PARTS \
      OA_AFTER_FAST_PARTS OA_AFTER_API_PARTS OA_AFTER_TIMEOUT OA_AFTER_QUEUE OA_AFTER_UNFINISHED \
      OA_AFTER_MUTATE_TOOLS OA_AFTER_MUTATE_RECHECK OA_AFTER_MUTATE_PART_RECHECK OA_AFTER_COMPILER \
      OA_AFTER_FUZZ OA_AFTER_SOAK OA_REMOTE_AVOID OA_REMOTE_FRESH_COMPILER
export OA_PIPELINE_SHARED=0
printf '# list\na\nb\nc\n' > "$w/repo/coax/tools-port.txt"
printf '# list\nshape x\n' > "$w/repo/proto/wire-allowlist.txt"
printf '# layers\nengine-up a -> b\ntests c -> d\n' > "$w/repo/metaverse/engine/layer-allowlist.txt"
printf 'EF_KNOWN :: [2] string.[\n  "a",\n  "b"\n];\nEF_GAPS :: [1] string.[\n  "g"\n];\n' > "$w/repo/metaverse/everglade/features.coax"
printf 'CC_TO_MOVE :: [1] CcMove.[\n  CcMove.{path = "x"}\n];\n' > "$w/repo/coax/web/components-check.coax"
echo 'one :: 1;' > "$w/repo/lib/a.coax"
(cd "$w/repo" && git init -q -b main && git remote add origin "$w/origin.git") || exit 2
g add -A && g commit -qm "base

Agent: test-base" && g push -q origin main && g push -q origin main:refs/heads/main-green || exit 2

# The stand-in check: CMD COMMIT OUTDIR CHECK-ARGS. A failure ends as check.sh's does ("check
# ...: FAILED"). Everglade II (room-since/tools with production, e2) fails "e2 tick-p95" when the
# commit has e2-regress; a suite part fails once when the commit has flaky-once. The host faults
# (#13256): toolchain-moved is not judged (97) until after.sh asks for the compiler again
# (OA_REMOTE_FRESH_COMPILER=1); host-full fails with no output until then; host-broken is never
# judged; full-break fails the full run's suite parts. The mutation job's parts (mutate-since):
# mutant-survives leaves two survivors in lib/b.coax's bee, mutate-no-summary a suite the tool
# could not finish, and mutate-host-down a part no host can run; mutate-old-tools a part no host
# finishes with that commit's tools (mutate-range, the recheck of a part, is logged in ranges).
cat > "$w/check" <<'EOF'
#!/usr/bin/env bash
commit="$1" dir="$2"; shift 2
mkdir -p "$dir/build/pipeline"; : > "$dir/build/pipeline/failed"
has() { git cat-file -e "$commit:$1" 2> /dev/null; }
fail() { echo "$2" > "$dir/build/pipeline/failed"; echo "failed:"; echo "  $2"; echo "check $1: FAILED"; exit 1; }
if [[ "${OA_REMOTE_FRESH_COMPILER:-0}" != 1 ]]; then
  has toolchain-moved && { echo "check $1: not judged (97): the host's compiler doesn't match this tree"; exit 97; }
  has host-full && exit 1
fi
has host-broken && [[ ! -e "$OA_TEST_W/hosts-back" ]] && { echo "remote: the pool is off: the cap: the hosts cost about \$40.00 over 24 hours and OA_REMOTE_DAILY_USD is \$39.60. Fix: coax/remote/remote.sh status"; exit 97; }
# one-bad-host: the job fails on oa-bad (where it goes first), passes anywhere else
if has one-bad-host; then
  h=oa-bad; [[ "${OA_REMOTE_AVOID:-}" != oa-bad ]] || h=oa-good
  echo "remote: $h slot 1: checkout and compiler 1 s, command 1 s, status 0"
  [[ "$h" != oa-bad ]] || fail "$1" "compiler mutation_schedule"
fi
case "$1" in
  room-since|tools|e2)
    if { [[ "$1" == e2 ]] || [[ "$1" == tools && -n "${2:-}" ]] || [[ "$1" == room-since && -n "${3:-}" ]]; } && has e2-regress; then fail "$1" "e2 tick-p95"; fi ;;
  since)
    if has flaky-once && [[ ! -e "$OA_TEST_W/flaked" ]]; then : > "$OA_TEST_W/flaked"; fail "$1" "suite lib/a.coax"; fi ;;
  suites|only) has full-break && fail "$1" "suite lib/a.coax" ;;
  mutate-since|mutate-only|mutate-range)
    log="$dir/build/pipeline/$1.log"; : > "$log"; mb="$2"; pt="${3:-}"
    if [[ "$1" == mutate-only ]]; then mb="$3"; echo "$commit $2 $3${4:+ $4}" >> "$OA_TEST_W/onlys"
    else
      [[ "$1" != mutate-range ]] || { pt="${4:-}"; echo "$commit $2 $3 $pt" >> "$OA_TEST_W/ranges"; }
      has mutate-host-down && [[ "$pt" == 2/* && ! -e "$OA_TEST_W/hosts-back" ]] && { echo "remote: oa-x slot 1: the command ran past its time"; exit 97; }
      has mutate-old-tools && [[ "$pt" == 2/* ]] && { echo "remote: oa-x slot 1: the command ran past its time"; exit 97; }
      has mutate-down-once && [[ "$pt" == 2/* && -e "$OA_TEST_W/down26" ]] && { echo "remote: oa-x slot 1: the command ran past its time"; exit 97; }
      # a part listed in slow-parts runs out of the host's time (host-job.sh's status 124)
      grep -qxF "$pt" "$OA_TEST_W/slow-parts" 2> /dev/null && { echo "$1 $pt" >> "$OA_TEST_W/slow-runs"; echo "remote: oa-x slot 1: checkout and compiler 1 s, command 4140 s, status 124"; exit 124; }
      [[ "$pt" == 1/* ]] || exit 0
    fi
    if [[ "$1" == mutate-only ]] && has mutant-elsewhere && ! has mutant-survives; then
      { echo "FAIL lib/a.coax (mutate --changed $mb): 5 mutants, 4 killed, 1 survived (2 s)"
        echo "       c.coax:1:8: mutant survived: 3 became 4"; echo "suites: 0 of 1 passed in 2 s (0 skipped)"; } >> "$log"
      fail "$1" "suite lib/a.coax"
    fi
    if has mutant-survives; then
      { echo "FAIL lib/a.coax (mutate --changed $mb): 5 mutants, 3 killed, 2 survived (2 s)"
        echo "       b.coax:2:12: mutant survived: '+' became '-'"
        echo "       b.coax:3:5: mutant survived: 2 became 3"; echo "suites: 0 of 1 passed in 2 s (0 skipped)"; } >> "$log"
      fail "$1" "suite lib/a.coax"
    fi
    if has mutate-no-summary; then
      { echo "FAIL lib/a.coax (mutate --changed $mb): no summary (9 s)"
        echo "       "; echo "    ^"
        echo "b.coax:2:3: error[E0400]: compile-time evaluation exceeded 20000000 steps, the check's budget"; echo "suites: 0 of 1 passed in 9 s (0 skipped)"; } >> "$log"
      fail "$1" "suite lib/a.coax"
    fi
    if has mutant-check-only; then
      { echo "FAIL lib/a.coax (mutate --changed $mb): 9 mutants, 2 killed, 7 survived (2 s)"
        echo "       check-only: lib/c-checks.coax: 7 mutant(s) survived in procedures only checks reach (a check unit)"; echo "suites: 0 of 1 passed in 2 s (0 skipped)"; } >> "$log"
      fail "$1" "suite lib/a.coax"
    fi
    { echo "ok   lib/a.coax (mutate --changed $mb): 5 mutants, 5 killed, 0 survived (1 s)"; echo "suites: 1 of 1 passed in 1 s (0 skipped)"; } >> "$log" ;;
esac
exit 0
EOF
chmod +x "$w/check"
export OA_PIPELINE_DIR="$w/pl" OA_PIPELINE_ISSUES=0 OA_AFTER_CHECK="$w/check" OA_AFTER_PAGES=0 OA_AFTER_GAP=99999999 OA_TEST_W="$w"
unset OA_PIPELINE_NOTIFY
mkdir -p "$w/pl/releases/after"; date +%s > "$w/pl/releases/after/last-full"
base="$(g rev-parse HEAD)"; export OA_AFTER_PRODUCTION="$base"
red="$w/pl/releases/after/red.json"
commit_ts=$(( $(date +%s) - 7200 ))
push() {   # agent subject [trailer]: commit what is staged and push it to the scratch main
  commit_ts=$(( commit_ts + 60 ))
  GIT_AUTHOR_DATE="@$commit_ts +0000" GIT_COMMITTER_DATE="@$commit_ts +0000" \
    g add -A && GIT_AUTHOR_DATE="@$commit_ts +0000" GIT_COMMITTER_DATE="@$commit_ts +0000" g commit -qm "$2

${3:+$3
}Agent: $1" && g push -q origin main
}
run() { (cd "$w/repo" && coax/remote/after.sh --once) > "$w/run.log" 2>&1; tail -1 "$w/pl/releases/after/runs.tsv" | cut -f4; }
green_is() { [[ "$(git -C "$w/origin.git" rev-parse main-green)" == "$1" ]]; }
open_entry() { jq -r --arg c "$1" '.[] | select(.status == "open" and .check == $c) | .culprit' "$red"; }

# 1
echo 'two :: 2;' >> "$w/repo/lib/a.coax"; push agent-one "an ordinary change"; c1="$(g rev-parse HEAD)"
s="$(run)"; [[ "$s" == green ]] && green_is "$c1" && ok "1: an ordinary head is green and main-green moves" || { bad "1: status $s"; cat "$w/run.log"; }

# 2
echo d >> "$w/repo/coax/tools-port.txt"; push agent-count "a tool joins the port list"; c2="$(g rev-parse HEAD)"
echo 'three :: 3;' >> "$w/repo/lib/a.coax"; push agent-other "a later change"
s="$(run)"; e="$(open_entry "count tools-port")"
[[ "$s" == red && "$e" == "$c2" ]] && green_is "$c1" && ok "2: a raised count is red and names its commit (${c2:0:10})" || { bad "2: status $s, culprit ${e:-none}"; cat "$w/run.log"; }
(cd "$w/repo" && coax/remote/after.sh state) > "$w/state.txt" 2>&1
grep -q "tools-port.*RAISED" "$w/state.txt" && grep -q "raised: tools-port by ${c2:0:10}" "$w/state.txt" && ok "2: state shows the raised count" || { bad "2: state"; cat "$w/state.txt"; }

# 3
sed -i.bak '/^d$/d' "$w/repo/coax/tools-port.txt"; rm -f "$w/repo/coax/tools-port.txt.bak"; push agent-count "the tool is Coax now"; c3="$(g rev-parse HEAD)"
s="$(run)"; [[ "$s" == green && -z "$(open_entry "count tools-port")" ]] && green_is "$c3" && ok "3: the count back down is green and the entry is fixed" || { bad "3: status $s"; cat "$w/run.log"; }

# 4
printf 'e\nf\n' >> "$w/repo/coax/tools-port.txt"
push agent-wide "tools-check covers a new folder" "Rebaseline: tools-port: tools-check now lists the scripts under lib/ it did not read before"; c4="$(g rev-parse HEAD)"
s="$(run)"; [[ "$s" == green ]] && green_is "$c4" && ok "4: a raise with a Rebaseline trailer is green" || { bad "4: status $s"; cat "$w/run.log"; }

# 5
echo 'four :: 4;' >> "$w/repo/lib/a.coax"; push agent-x "before"
touch "$w/repo/e2-regress"; push agent-slow "a slower room"; c5="$(g rev-parse HEAD)"
echo 'five :: 5;' >> "$w/repo/lib/a.coax"; push agent-y "after one"
echo 'six :: 6;' >> "$w/repo/lib/a.coax"; push agent-z "after two"
s="$(run)"; e="$(open_entry "e2 tick-p95")"
[[ "$s" == red && "$e" == "$c5" ]] && green_is "$c4" && ok "5: worse than production is red and the bisect names its commit (${c5:0:10})" || { bad "5: status $s, culprit ${e:-none}"; cat "$w/run.log"; }
rm -f "$w/repo/e2-regress"; push agent-slow "the room is quick again"; c5b="$(g rev-parse HEAD)"
s="$(run)"; [[ "$s" == green && -z "$(open_entry "e2 tick-p95")" ]] && green_is "$c5b" && ok "5: its fix is green and the entry is fixed" || { bad "5 fix: status $s"; cat "$w/run.log"; }

# 6
touch "$w/repo/e2-regress"; push agent-slow "slow again"; c6="$(g rev-parse HEAD)"
g push -q -f origin "$c6:refs/heads/main-green"
echo 'seven :: 7;' >> "$w/repo/lib/a.coax"; push agent-y "on top"; c6b="$(g rev-parse HEAD)"
s="$(run)"
[[ "$s" == green && -z "$(open_entry "e2 tick-p95")" ]] && green_is "$c6b" && grep -q "reported, not red" "$w/run.log" && ok "6: as bad as main-green against production: reported, not red" || { bad "6: status $s"; cat "$w/run.log"; }
rm -f "$w/repo/e2-regress"

# 7
touch "$w/repo/flaky-once"; echo 'eight :: 8;' >> "$w/repo/lib/a.coax"; push agent-flake "a change under a flaky suite"; c7="$(g rev-parse HEAD)"
s="$(run)"; f="$w/pl/releases/after/flaky.tsv"
[[ "$s" == green && "$(cut -f1 "$f" 2> /dev/null)" == "suite lib/a.coax" && "$(cut -f6 "$f")" == agent-flake ]] && ok "7: a flaky suite is green with an owned entry (owner $(cut -f6 "$f"))" || { bad "7: status $s, entry $(cat "$f" 2> /dev/null)"; cat "$w/run.log"; }
(cd "$w/repo" && coax/remote/after.sh flaky) > /dev/null 2>&1 && ok "7: a new entry is not a failure" || bad "7: a new entry fails"
awk -F'\t' -v OFS='\t' '{ $3 = $3 - 8 * 86400 } { print }' "$f" > "$f.new" && mv "$f.new" "$f"
out="$( (cd "$w/repo" && coax/remote/after.sh flaky) 2>&1)"; st=$?
(( st == 1 )) && grep -q FAILING <<< "$out" && ok "7: an entry over 7 days old is a failure" || { bad "7: aged entry: status $st"; echo "$out"; }

rm -f "$w/repo/flaky-once"
open_count() { jq '[.[] | select(.status == "open")] | length' "$red"; }
before="$(open_count)"

# 8
touch "$w/repo/toolchain-moved"; echo 'nine :: 9;' >> "$w/repo/lib/a.coax"; push agent-tc "a change while nixpkgs moved"; c8="$(g rev-parse HEAD)"
s="$(run)"
[[ "$s" == green && "$(open_count)" == "$before" ]] && green_is "$c8" && grep -q "not judged (97)" "$w/pl/releases/after/$c8"/*.try1.out &&
  ok "8: a moved toolchain is not the commit's: run again with the compiler installed again, green, nothing filed" || { bad "8: status $s, open $(open_count)"; cat "$w/run.log"; }
rm -f "$w/repo/toolchain-moved"

# 9
touch "$w/repo/host-full"; echo 'ten :: 10;' >> "$w/repo/lib/a.coax"; push agent-full "a change while the hosts were full"; c9="$(g rev-parse HEAD)"
s="$(run)"
[[ "$s" == green && "$(open_count)" == "$before" ]] && green_is "$c9" && grep -q "no verdict from the check" "$w/pl/releases/after/$c9"/*.try1.out &&
  ok "9: a failure with empty output is not judged: green, nothing filed" || { bad "9: status $s, open $(open_count)"; cat "$w/run.log"; }
rm -f "$w/repo/host-full"

# 10
touch "$w/repo/host-broken"; echo 'eleven :: 11;' >> "$w/repo/lib/a.coax"; push agent-hb "a change no host can check"; c10="$(g rev-parse HEAD)"
s="$(OA_AFTER_UNFINISHED=1 run)"
[[ "$s" == unfinished && "$(open_count)" == "$before" ]] && green_is "$c9" && ok "10: a host that can't run the check leaves the head unjudged; main-green stays; nothing filed" || { bad "10: status $s, open $(open_count)"; cat "$w/run.log"; }
grep -q "the pool is off: the cap: no check of ${c10:0:10} could run" "$w/pl/ALARM" && ok "10: the alarm names the cause: the pool is off: the cap" || { bad "10: the alarm: $(cat "$w/pl/ALARM" 2> /dev/null)"; }
rm -f "$w/repo/host-broken"; push agent-hb "the hosts are back"; c10b="$(g rev-parse HEAD)"
s="$(run)"; [[ "$s" == green ]] && green_is "$c10b" && ok "10: once a host can, green" || { bad "10 after: status $s"; cat "$w/run.log"; }

# 11
touch "$w/repo/one-bad-host"; echo 'eleven2 :: 11;' >> "$w/repo/lib/a.coax"; push agent-bh "a change checked on a bad host"; c12="$(g rev-parse HEAD)"
s="$(run)"
[[ "$s" == green && "$(open_count)" == "$before" ]] && green_is "$c12" && grep -q "remote: oa-good" "$w/pl/releases/after/$c12"/bisect-0/c1-*/out &&
  ok "11: a failure on one host is run again on another, passes there, and nothing is filed" || { bad "11: status $s, open $(open_count)"; cat "$w/run.log"; }
rm -f "$w/repo/one-bad-host"; push agent-bh "off the bad host"; c10b="$(g rev-parse HEAD)"; s="$(run)"

# 15: the mutation report, with a stand-in for gh (its calls logged; one open issue at most).
# The stand-in keeps one issue's number (gh15-open) and state (gh15-state).
mkdir -p "$w/fake15"
cat > "$w/fake15/gh" <<'EOF'
#!/usr/bin/env bash
echo "$*" | head -1 >> "$OA_TEST_W/gh15.log"
n="$(cat "$OA_TEST_W/gh15-open" 2> /dev/null)"; st="$(cat "$OA_TEST_W/gh15-state" 2> /dev/null)"
case "$1 $2" in
  "issue list") [[ -z "$n" ]] || echo "$n $st" ;;
  "issue view") [[ "$3" == "$n" ]] && echo "$st" ;;
  "issue create") echo 950 > "$OA_TEST_W/gh15-open"; echo OPEN > "$OA_TEST_W/gh15-state"; echo "https://github.com/x/y/issues/950" ;;
  "issue close") echo CLOSED > "$OA_TEST_W/gh15-state" ;;
  "issue reopen") echo OPEN > "$OA_TEST_W/gh15-state" ;;
esac
exit 0
EOF
chmod +x "$w/fake15/gh"
run15() { (cd "$w/repo" && PATH="$w/fake15:$PATH" OA_PIPELINE_ISSUES=1 coax/remote/after.sh --once) > "$w/run.log" 2>&1; tail -1 "$w/pl/releases/after/runs.tsv" | cut -f4; }
reds15="$(jq length "$red")"
printf 'bee :: (x: int) -> int {\n  y := x + 1;\n  return y * 2;\n}\n' > "$w/repo/lib/b.coax"
touch "$w/repo/mutant-survives"; push agent-mut "a procedure its checks don't pin down"; c15="$(g rev-parse HEAD)"; b15="$(git -C "$w/origin.git" rev-parse main-green)"
s="$(run15)"; rep15="$w/pl/releases/after/$c15/mutants/report.md"
[[ "$s" == green && "$(jq length "$red")" == "$reds15" ]] && green_is "$c15" && ! grep -q mutate "$w/pl/releases/after/$c15/run.tsv" &&
  ok "15: a failing mutation part leaves the verdict to the suites: green, main-green moves, nothing on the red list" || { bad "15: status $s, red entries $(jq length "$red")"; cat "$w/run.log"; }
grep -qF '`lib/b.coax` `bee`, lines 2-3: 2 mutant(s) survived; the suite: lib/a.coax (5 mutants, 3 killed, 2 survived); changed by '"${c15:0:10}"' (agent `agent-mut`)' "$rep15" 2> /dev/null &&
  grep -qF "check.sh only lib/a.coax $b15\`" "$rep15" && grep -q "line 3: 2 became 3" "$rep15" &&
  [[ "$(grep -c '^issue create' "$w/gh15.log")" == 1 ]] && ! grep -q '^issue comment' "$w/gh15.log" &&
  ok "15: the survivors are in the report (file, procedure, lines, counts, the command with its base) and its one issue" || { bad "15: the report"; cat "$rep15" "$w/gh15.log" "$w/run.log" 2> /dev/null; }
! grep -qi "revert\|bisect" "$w/run.log" && ok "15: no bisect and no revert" || { bad "15: a bisect or a revert"; cat "$w/run.log"; }

# 16
rm -f "$w/repo/mutant-survives"; touch "$w/repo/mutate-no-summary" "$w/repo/mutate-host-down"
printf 'bee :: (x: int) -> int {\n  return x + 2;\n}\n' > "$w/repo/lib/b.coax"; push agent-mut "the tool can't finish its mutants"; c16="$(g rev-parse HEAD)"
flaky16="$(cat "$w/pl/releases/after/flaky.tsv")"
s="$(run15)"; rep16="$w/pl/releases/after/$c16/mutants/report.md"
[[ "$s" == green && "$(jq length "$red")" == "$reds15" && "$(cat "$w/pl/releases/after/flaky.tsv")" == "$flaky16" ]] && green_is "$c16" &&
  ok "16: mutants the tool could not finish are neither red nor flaky: green" || { bad "16: status $s, red entries $(jq length "$red")"; cat "$w/run.log"; }
grep -qF '`lib/a.coax`: no summary: `b.coax:2:3: error[E0400]' "$rep16" 2> /dev/null && grep -q "part 2/3: the hosts could not finish it" "$rep16" &&
  grep -qF "check.sh mutate-since $c15 2/3\`" "$rep16" && grep -qF "check.sh only lib/a.coax $c15\`" "$rep16" &&
  [[ "$(grep -c '^issue create' "$w/gh15.log")" == 1 && "$(grep -c '^issue comment 950' "$w/gh15.log")" == 1 ]] &&
  ok "16: they are tool problems in the report, with the commands from their base, as a comment on its issue" || { bad "16: the report"; cat "$rep16" "$w/gh15.log" "$w/run.log" 2> /dev/null; }
out_n16() { cat "$w/pl/releases/after/mutants-outstanding.tsv" 2> /dev/null | wc -l | tr -d ' '; }
touch "$w/hosts-back"; rm -f "$w/repo/mutate-no-summary" "$w/repo/mutate-host-down"; push agent-mut "off the mutants"; c10b="$(g rev-parse HEAD)"; s="$(run)"
[[ "$(out_n16)" == 0 ]] &&
  ok "16: once its suite runs again, its survivor and tool problem are cleared, and the part the hosts could not finish runs again at the newest head and clears" || { bad "16: still outstanding"; cat "$w/pl/releases/after/mutants-outstanding.tsv" "$w/run.log"; }

# 12
echo "$c10b" > "$w/pl/releases/after/full-green"
echo 'twelve :: 12;' >> "$w/repo/lib/a.coax"; push agent-a "good before the break"; c11a="$(g rev-parse HEAD)"
touch "$w/repo/full-break"; push agent-break "breaks what only the full run checks"; c11="$(g rev-parse HEAD)"
echo 'thirteen :: 13;' >> "$w/repo/lib/a.coax"; push agent-b "on top of the break"; c11b="$(g rev-parse HEAD)"
s="$(run)"; green_is "$c11b" || { bad "12: the fast run did not pass: $s"; cat "$w/run.log"; }
rm -f "$w/pl/releases/after/last-full"
s="$(run)"; e="$(open_entry "suite lib/a.coax")"
[[ "$s" == red && "$e" == "$c11" ]] && green_is "$c11a" && ok "12: a full run's culprit sets main-green back to just before it (${c11a:0:10}), not to the last full green run (${c10b:0:10})" || { bad "12: status $s, culprit ${e:-none}, main-green $(git -C "$w/origin.git" rev-parse main-green | cut -c1-10)"; cat "$w/run.log"; }

# 13: a production crash alert's bucket becomes one GitHub issue (#13379), with stand-ins for curl
# (the service health and the crashes) and gh (its calls logged; an issue it made is open after).
mkdir -p "$w/fake" "$w/pl13"
cat > "$w/fake/curl" <<'EOF'
#!/usr/bin/env bash
for a in "$@"; do url="$a"; done
case "$url" in
  https://openagents.com/*service-health) cat "$OA_TEST_W/health" ;;
  https://openagents.com/*crashes) echo '{"env":"production","now_ms":5000000,"buckets":[{"bucket":"a2dd7180bb5f3e4a78467bd7b64950aa","source":"room","sig":"SIGABRT|rm_x|main","last_ms":4999000,"reports":1,"newest":"crash 1\nsig SIGABRT|rm_x|main\n"},{"bucket":"01163983a18bf7ff2acacbf70025a95a","source":"page","sig":"trap|frame","last_ms":4999000,"reports":2,"newest":"crash 1\n"}]}' ;;
  *service-health) echo '{"alerts":[{"key":"crash:page","title":"a staging page crash"}]}' ;;
  *) exit 22 ;;
esac
EOF
cat > "$w/fake/gh" <<'EOF'
#!/usr/bin/env bash
echo "$*" | head -1 >> "$OA_TEST_W/gh.log"
[[ ! -e "$OA_TEST_W/gh-down" ]] || exit 1
case "$1 $2" in
  "issue list") tag="$(printf '%s\n' "$@" | grep -o 'bucket [0-9a-f]*' | head -1)"; grep -F -- "$tag" "$OA_TEST_W/gh-open" 2> /dev/null | cut -f1 | head -1 ;;
  "issue create") n=$((900 + $(grep -c '^issue create' "$OA_TEST_W/gh.log")))
    while [[ $# -gt 0 ]]; do [[ "$1" != --title ]] || t="$2"; shift; done
    printf '%s\t%s\n' "$n" "$t" >> "$OA_TEST_W/gh-open"; echo "https://github.com/x/y/issues/$n" ;;
esac
exit 0
EOF
chmod +x "$w/fake/curl" "$w/fake/gh"
watch13() { (export PATH="$w/fake:$PATH" OA_PIPELINE_DIR="$w/pl13" OA_SERVICE_ORIGINS="https://openagents.com https://staging.openagents.com"
  source "$here/pipeline-lib.sh"; pl_issues=1; pl_service_watch) > "$w/watch13.log" 2>&1; }
made13() { grep -c '^issue create' "$w/gh.log" 2> /dev/null || true; }
echo '{"alerts":[{"key":"crash:a2dd7180","title":"a room crash"}]}' > "$w/health"
touch "$w/gh-down"; watch13; rm -f "$w/gh-down"
[[ "$(made13)" == 0 && ! -s "$w/pl13/crash-issues" ]] && ok "13: with GitHub unreachable nothing is filed or remembered" || { bad "13: filed with GitHub down"; cat "$w/watch13.log"; }
watch13; watch13
[[ "$(made13)" == 1 ]] && grep -q "bucket a2dd7180bb5f" "$w/gh-open" && grep -q "filed as #901" "$w/pl13/inbox/foreman.log" &&
  ok "13: a production room bucket under its open alert gets one issue; the page bucket (no page alert) and staging get none" || { bad "13: $(made13) issue(s) made"; cat "$w/watch13.log" "$w/gh.log"; }
rm -f "$w/pl13/crash-issues"; watch13
[[ "$(made13)" == 1 ]] && ok "13: a watcher with no memory finds the open issue and files no second" || { bad "13: a second issue for one bucket"; cat "$w/gh.log"; }
echo '{"alerts":[{"key":"crash:a2dd7180","title":"a room crash"},{"key":"crash:page","title":"a page crash"}]}' > "$w/health"; watch13; watch13
[[ "$(made13)" == 2 ]] && grep -q "bucket 01163983a18b" "$w/gh-open" && ok "13: the page alert files the page bucket's issue once" || { bad "13: $(made13) issue(s) after the page alert"; cat "$w/gh.log"; }
echo '{"alerts":[]}' > "$w/health"; watch13; : > "$w/gh-open"
echo '{"alerts":[{"key":"crash:a2dd7180","title":"a room crash"}]}' > "$w/health"; watch13; watch13
[[ "$(made13)" == 3 ]] && ok "13: a bucket whose issue was closed gets a new one when its alert opens again" || { bad "13: $(made13) issue(s) after the alert opened again"; cat "$w/gh.log"; }

# 14: `after.sh health` on a machine that is not the watcher (#13525), with a stand-in for gcloud
# that serves the shared state from a file, or fails while gcloud-down exists.
cat > "$w/fake/gcloud" <<'EOF'
#!/usr/bin/env bash
[[ ! -e "$OA_TEST_W/gcloud-down" && "$1 $2" == "storage cp" ]] || exit 1
cp "$OA_TEST_W/state.tar.gz" "$4"
EOF
chmod +x "$w/fake/gcloud"
state14() {   # the watcher's heartbeat, seconds ago: the shared object
  rm -rf "$w/s14"; mkdir -p "$w/s14/releases/after"
  echo $(( $(date +%s) - $1 )) > "$w/s14/releases/after/heartbeat"; echo "watcher-elsewhere $(date +%s)" > "$w/s14/watcher"
  tar -czf "$w/state.tar.gz" -C "$w/s14" releases watcher
}
health14() { (cd "$w/repo" && PATH="$w/fake:$PATH" OA_PIPELINE_DIR="$w/pl14" OA_PIPELINE_SHARED="gs://test/state" CLOUDSDK_CONFIG="$w" coax/remote/after.sh health) > "$w/health14.log" 2>&1; }
quiet14() { ls "$w/pl14/alarms" 2> /dev/null | grep -c '^quiet-' || true; }
state14 10; health14; s=$?
[[ "$s" == 0 ]] && grep -q "running on watcher-elsewhere" "$w/health14.log" && ok "14: a fresh shared heartbeat: the watcher elsewhere is running" || { bad "14: status $s"; cat "$w/health14.log"; }
# The read 25 minutes ago found the watcher alive; every read since fails.
hb=$(( $(date +%s) - 1500 )); echo "$hb" > "$w/pl14/releases/after/heartbeat"; echo $(( hb + 40 )) > "$w/pl14/mirror/read"; echo 0 > "$w/pl14/mirror/fetched"
touch "$w/gcloud-down"; health14; s=$?; rm -f "$w/gcloud-down"
[[ "$s" == 0 && "$(quiet14)" == 0 ]] && grep -q "can't be read now" "$w/health14.log" && ok "14: state that can't be read raises no quiet alarm" || { bad "14: status $s, $(quiet14) quiet alarm(s)"; cat "$w/health14.log"; }
state14 1500; echo 0 > "$w/pl14/mirror/fetched"; health14; s=$?
[[ "$s" == 1 && "$(quiet14)" == 1 ]] && ok "14: state read with a 25-minute-old heartbeat raises the quiet alarm" || { bad "14: status $s, $(quiet14) quiet alarm(s)"; cat "$w/health14.log"; }

# 17-20: the mutation report's lifecycle (#13610), on the same issue: one at most, open exactly while
# something is outstanding, one comment a head at most.
gh_n() { grep -c "^issue $1" "$w/gh15.log" || true; }
out_n() { cat "$w/pl/releases/after/mutants-outstanding.tsv" 2> /dev/null | wc -l | tr -d ' '; }
outstanding() { awk -F'\t' -v k="$1" -v f="$2" -v p="$3" '$1 == k && $2 == f && $3 ~ p' "$w/pl/releases/after/mutants-outstanding.tsv" | grep -q .; }
issue_is() { [[ "$(cat "$w/gh15-state")" == "$1" ]]; }
rm -f "$w/repo/full-break"; echo 'fourteen :: 14;' >> "$w/repo/lib/a.coax"; push agent-a "an ordinary change again"; s="$(run15)"
issue_is CLOSED && [[ "$(gh_n close)" == 1 && "$(out_n)" == 0 ]] && grep -q "is closed: nothing outstanding" "$w/run.log" &&
  ok "17: with nothing outstanding the open issue closes" || { bad "17: state $(cat "$w/gh15-state"), $(gh_n close) close(s), $(out_n) outstanding"; cat "$w/gh15.log" "$w/run.log"; }
printf 'bee :: (x: int) -> int {\n  return x * 3;\n}\n' > "$w/repo/lib/b.coax"
touch "$w/repo/mutant-survives"; push agent-mut "survivors again"; s="$(run15)"
issue_is OPEN && [[ "$(gh_n reopen)" == 1 && "$(gh_n create)" == 1 && "$(out_n)" == 2 ]] && outstanding S lib/b.coax '^bee$' &&
  ok "18: a new survivor reopens the one issue (no second one) and is outstanding with its file and procedure" || { bad "18: state $(cat "$w/gh15-state"), $(gh_n reopen) reopen(s), $(gh_n create) create(s)"; cat "$w/pl/releases/after/mutants-outstanding.tsv" "$w/gh15.log" "$w/run.log"; }
rm -f "$w/repo/mutant-survives"; echo 'fifteen :: 15;' >> "$w/repo/lib/a.coax"; push agent-mut "the checks kill them"; s="$(run15)"
issue_is CLOSED && [[ "$(gh_n close)" == 2 && "$(out_n)" == 0 && "$(grep -c "^issue comment" "$w/gh15.log")" == 1 ]] &&
  awk -F'\t' '$2 == "lib/b.coax" && $3 == "bee"' "$w/pl/releases/after/$(g rev-parse HEAD)/mutants/cleared.tsv" | grep -q . &&
  ok "17: survivors, then a recheck that finds them killed, close the issue, with no comment beside the close" || { bad "17: state $(cat "$w/gh15-state"), $(gh_n close) close(s), $(out_n) outstanding"; cat "$w/gh15.log" "$w/run.log"; }
touch "$w/repo/mutant-check-only"; echo 'sixteen :: 16;' >> "$w/repo/lib/a.coax"; push agent-mut "only helper survivors"; c19="$(g rev-parse HEAD)"; s="$(run15)"
issue_is CLOSED && [[ "$(gh_n reopen)" == 1 && "$(out_n)" == 0 ]] && grep -qF '`lib/c-checks.coax`: 7 mutant(s) survived' "$w/pl/releases/after/$c19/mutants/report.md" &&
  ! grep -q "^Surviving mutants" "$w/pl/releases/after/$c19/mutants/report.md" &&
  ok "19: check-only survivors are one line a file in the report and don't reopen the issue" || { bad "19: state $(cat "$w/gh15-state"), $(out_n) outstanding"; cat "$w/pl/releases/after/$c19/mutants/report.md" "$w/gh15.log"; }
rm -f "$w/repo/mutant-check-only"; touch "$w/repo/mutant-survives"; printf 'bee :: (x: int) -> int {\n  return x * 4;\n}\n' > "$w/repo/lib/b.coax"; push agent-mut "a survivor"; s="$(run15)"
rm -f "$w/repo/mutant-survives"; touch "$w/repo/mutant-check-only"; echo 'seventeen :: 17;' >> "$w/repo/lib/a.coax"; push agent-mut "killed, helpers left"; s="$(run15)"
issue_is CLOSED && [[ "$(gh_n reopen)" == 2 && "$(gh_n close)" == 3 && "$(out_n)" == 0 ]] &&
  ok "19: with only check-only survivors left, the issue closes" || { bad "19: state $(cat "$w/gh15-state"), $(gh_n reopen) reopen(s), $(gh_n close) close(s), $(out_n) outstanding"; cat "$w/gh15.log" "$w/run.log"; }
rm -f "$w/repo/mutant-check-only"; touch "$w/repo/mutate-no-summary"; echo 'eighteen :: 18;' >> "$w/repo/lib/a.coax"; push agent-mut "the tool can't finish"; s="$(run15)"
echo 'nineteen :: 19;' >> "$w/repo/lib/a.coax"; push agent-mut "still can't"; s="$(run15)"
issue_is OPEN && [[ "$(gh_n reopen)" == 3 && "$(gh_n close)" == 3 ]] && outstanding T lib/a.coax '^no summary$' &&
  ok "20: a tool problem that still reproduces keeps the issue open" || { bad "20: state $(cat "$w/gh15-state"), $(gh_n reopen) reopen(s), $(gh_n close) close(s)"; cat "$w/pl/releases/after/mutants-outstanding.tsv" "$w/gh15.log" "$w/run.log"; }
rm -f "$w/repo/mutate-no-summary"; echo 'twenty :: 20;' >> "$w/repo/lib/a.coax"; push agent-mut "the tool finishes"; s="$(run15)"
issue_is CLOSED && [[ "$(gh_n close)" == 4 && "$(out_n)" == 0 && "$(gh_n create)" == 1 ]] &&
  ok "20: once it stops reproducing, the issue closes" || { bad "20: state $(cat "$w/gh15-state"), $(gh_n close) close(s), $(out_n) outstanding"; cat "$w/pl/releases/after/mutants-outstanding.tsv" "$w/gh15.log" "$w/run.log"; }
# 21: survivors in a file the change didn't touch (coax mutate --changed mutates what #import_proto
# generates every time, #13614) are one line a file, not an item
touch "$w/repo/mutant-survives"; echo 'twentyone :: 21;' >> "$w/repo/lib/a.coax"; push agent-mut "survivors outside the change"; c21="$(g rev-parse HEAD)"; s="$(run15)"
issue_is CLOSED && [[ "$(gh_n reopen)" == 3 && "$(out_n)" == 0 ]] && grep -qF '`lib/b.coax`: 2 mutant(s) survived' "$w/pl/releases/after/$c21/mutants/report.md" &&
  ok "21: survivors outside the change are one line a file and don't reopen the issue" || { bad "21: state $(cat "$w/gh15-state"), $(out_n) outstanding"; cat "$w/pl/releases/after/$c21/mutants/report.md"; }
rm -f "$w/repo/mutant-survives"
# 22: a part its own head's tools can't finish (#13614's swollen mutants at 7a2d5b2d5b) is run
# again with the newest head's tools, and clears once those finish it
touch "$w/repo/mutate-old-tools"; echo 'twentytwo :: 22;' >> "$w/repo/lib/a.coax"; push agent-mut "a part the old tools can't finish"; c22="$(g rev-parse HEAD)"; s="$(run15)"
issue_is OPEN && [[ "$(gh_n reopen)" == 4 ]] && outstanding P "part 2/3" '' &&
  ok "22: a part the hosts could not finish reopens the issue" || { bad "22: state $(cat "$w/gh15-state"), $(gh_n reopen) reopen(s)"; cat "$w/pl/releases/after/mutants-outstanding.tsv" "$w/gh15.log"; }
rm -f "$w/repo/mutate-old-tools"; echo 'twentythree :: 23;' >> "$w/repo/lib/a.coax"; push agent-mut "the tools are fixed"; c22b="$(g rev-parse HEAD)"; s="$(run15)"
issue_is CLOSED && [[ "$(out_n)" == 0 && "$(gh_n close)" == 5 ]] && grep -qE "^$c22b [0-9a-f]+ $c22 2/3\$" "$w/ranges" 2> /dev/null &&
  ok "22: the part runs again at the newest head (check.sh mutate-range BASE TOP 2/3), finishes, and the issue closes" || { bad "22: state $(cat "$w/gh15-state"), $(out_n) outstanding"; cat "$w/ranges" "$w/pl/releases/after/mutants-outstanding.tsv" "$w/run.log" 2> /dev/null; }

# 23: a part that runs out of time is split in two, not run again unchanged (#13610)
printf '2/3\n2/6\n' > "$w/slow-parts"; : > "$w/slow-runs"
echo 'twentyfour :: 24;' >> "$w/repo/lib/a.coax"; push agent-mut "a part too big for its time"; c23="$(g rev-parse HEAD)"; s="$(run15)"
issue_is OPEN && outstanding P "part 2/6" '' && outstanding P "part 5/6" '' && ! outstanding P "part 2/3" '' &&
  [[ "$(grep -c "mutate-since 2/3" "$w/slow-runs")" == 1 ]] && grep -q "runs again as parts 2/6 and 5/6" "$w/pl/releases/after/$c23/mutants/report.md" &&
  ok "23: a part that ran out of time runs once and becomes parts 2/6 and 5/6" || { bad "23: the split"; cat "$w/slow-runs" "$w/pl/releases/after/mutants-outstanding.tsv" "$w/pl/releases/after/$c23/mutants/report.md" 2> /dev/null; }
printf '2/6\n' > "$w/slow-parts"; echo 'twentyfive :: 25;' >> "$w/repo/lib/a.coax"; push agent-mut "one half still too big"; c23b="$(g rev-parse HEAD)"; s="$(run15)"
issue_is OPEN && outstanding P "part 2/12" '' && outstanding P "part 8/12" '' && ! outstanding P "part 2/6" '' && ! outstanding P "part 5/6" '' &&
  grep -qE "^$c23b [0-9a-f]+ $c23 5/6\$" "$w/ranges" && [[ "$(grep -c "mutate-range 2/6" "$w/slow-runs")" == 1 ]] &&
  grep -q "^Split at ${c23b:0:10}" "$w/pl/releases/after/$c23b/mutants/comment.md" &&
  ok "23: the half that finished clears, the half that ran out again becomes parts 2/12 and 8/12" || { bad "23: the second split"; cat "$w/slow-runs" "$w/ranges" "$w/pl/releases/after/mutants-outstanding.tsv" "$w/pl/releases/after/$c23b/mutants/comment.md" 2> /dev/null; }
: > "$w/slow-parts"; echo 'twentysix :: 26;' >> "$w/repo/lib/a.coax"; push agent-mut "the quarters finish"; c23c="$(g rev-parse HEAD)"; s="$(run15)"
issue_is CLOSED && [[ "$(out_n)" == 0 ]] && grep -qE "^$c23c [0-9a-f]+ $c23 8/12\$" "$w/ranges" && ! grep -qE " $c23 2/3\$" "$w/ranges" &&
  ok "23: once the finer parts finish, nothing is outstanding and the issue closes" || { bad "23: state $(cat "$w/gh15-state"), $(out_n) outstanding"; cat "$w/ranges" "$w/pl/releases/after/mutants-outstanding.tsv" "$w/run.log" 2> /dev/null; }

# 24: a recheck scoped to its item (#13610)
echo 'twentyseven :: 27;' >> "$w/repo/lib/a.coax"; push agent-a "before the survivors"; c24a="$(g rev-parse HEAD)"
printf 'bee :: (x: int) -> int {\n  y := x - 1;\n  return y * 5;\n}\n' > "$w/repo/lib/b.coax"; touch "$w/repo/mutant-survives"; push agent-mut "survivors to recheck"; c24="$(g rev-parse HEAD)"; s="$(run15)"
outstanding S lib/b.coax '^bee$' && issue_is OPEN && ok "24: survivors in lib/b.coax are outstanding" || { bad "24: no survivors"; cat "$w/pl/releases/after/mutants-outstanding.tsv"; }
rm -f "$w/repo/mutant-survives"; touch "$w/repo/mutant-elsewhere"; echo 'cee :: 3;' > "$w/repo/lib/c.coax"; push agent-mut "the checks kill them; c.coax changes"; c24b="$(g rev-parse HEAD)"; : > "$w/onlys"; s="$(run15)"
issue_is CLOSED && [[ "$(out_n)" == 0 ]] && grep -qxF "$c24b lib/a.coax $c24a lib/b.coax" "$w/onlys" && [[ "$(wc -l < "$w/onlys" | tr -d ' ')" == 1 ]] &&
  awk -F'\t' '$2 == "lib/b.coax"' "$w/pl/releases/after/$c24b/mutants/cleared.tsv" | grep -q . && ! grep -q "c.coax" "$w/pl/releases/after/$c24b/mutants/comment.md" &&
  ok "24: the recheck runs the item's suite from the parent of the commit that changed its file, clears the killed item and adds nothing from c.coax" || { bad "24: state $(cat "$w/gh15-state"), $(out_n) outstanding"; cat "$w/onlys" "$w/pl/releases/after/mutants-outstanding.tsv" "$w/pl/releases/after/$c24b/mutants/comment.md" 2> /dev/null; echo "want $c24b lib/a.coax $c24a lib/b.coax"; }
rm -f "$w/repo/mutant-elsewhere"
# 25: a procedure's survivors reported by several suites are rechecked once, in the suite of the
# newest report, and clear in all of them
printf 'bee :: (x: int) -> int {\n  y := x - 2;\n  return y * 6;\n}\n' > "$w/repo/lib/b.coax"; touch "$w/repo/mutant-survives"; push agent-mut "survivors in two suites"; c25="$(g rev-parse HEAD)"; s="$(run15)"
o25="$w/pl/releases/after/mutants-outstanding.tsv"
awk -F'\t' -v OFS='\t' -v old="$c24b" '$1 == "S" { $6 = "lib/z.coax"; $8 = old; print }' "$o25" > "$w/z.tsv"; cat "$w/z.tsv" >> "$o25"
rm -f "$w/repo/mutant-survives"; echo 'twentyeight :: 28;' >> "$w/repo/lib/a.coax"; push agent-mut "killed everywhere"; : > "$w/onlys"; s="$(run15)"
[[ -s "$w/z.tsv" && "$(out_n)" == 0 ]] && issue_is CLOSED && [[ "$(cat "$w/onlys")" == "$(g rev-parse HEAD) lib/a.coax $c24b lib/b.coax" ]] &&
  ok "25: survivors two suites reported are rechecked once, in the newest report's suite, and clear in both" || { bad "25: $(out_n) outstanding"; cat "$w/onlys" "$o25"; }

# 26: a part runs again at its own head once that head has the tools (OA_AFTER_MUTATE_TOOLS), so it
# mutates what changed in its range and nothing later (#13610)
touch "$w/repo/mutate-old-tools"; echo 'twentynine :: 29;' >> "$w/repo/lib/a.coax"; push agent-mut "a part before the tools"; c26="$(g rev-parse HEAD)"; s="$(run15)"
rm -f "$w/repo/mutate-old-tools"; echo 'thirty :: 30;' >> "$w/repo/lib/a.coax"; push agent-mut "the tools"; t26="$(g rev-parse HEAD)"
export OA_AFTER_MUTATE_TOOLS="$t26"
echo 'thirtyone :: 31;' >> "$w/repo/lib/a.coax"; push agent-mut "after the tools"; : > "$w/ranges"; s="$(run15)"
issue_is CLOSED && [[ "$(out_n)" == 0 ]] && grep -qE "^$t26 [0-9a-f]+ $c26 2/3\$" "$w/ranges" &&
  ok "26: a part whose head is older than the tools runs again at the tools' commit and clears" || { bad "26: the floor"; cat "$w/ranges" "$w/pl/releases/after/mutants-outstanding.tsv" "$w/run.log" 2> /dev/null; }
touch "$w/down26" "$w/repo/mutate-down-once"; echo 'thirtytwo :: 32;' >> "$w/repo/lib/a.coax"; push agent-mut "a part with the tools"; c26b="$(g rev-parse HEAD)"; s="$(run15)"
outstanding P "part 2/3" '' && rm -f "$w/down26" "$w/repo/mutate-down-once"; echo 'thirtythree :: 33;' >> "$w/repo/lib/a.coax"; push agent-mut "later"; : > "$w/ranges"; s="$(run15)"
issue_is CLOSED && [[ "$(out_n)" == 0 ]] && grep -qE "^$c26b [0-9a-f]+ $c26b 2/3\$" "$w/ranges" &&
  ok "26: a part whose head has the tools runs again at its own head, not the newest" || { bad "26: own head"; cat "$w/ranges" "$w/pl/releases/after/mutants-outstanding.tsv" "$w/run.log" 2> /dev/null; }
unset OA_AFTER_MUTATE_TOOLS

# 27: args_for maps coder/desktop/reports/room steps and falls back to the job arg when unknown (#13931, #13968)
a27="$(bash -c '
  eval "$(awk "/^args_for\(\)/,/^}/" "'"$here"'/after.sh")"
  printf "%s|%s|%s|%s|%s|%s\n" \
    "$(args_for "step desktop-linux-smoke")" \
    "$(args_for "step windows-build")" \
    "$(args_for "step desktop-core-smoke")" \
    "$(args_for "step desktop-units")" \
    "$(args_for "step room-webtransport")" \
    "$(args_for "step future-step" "coder")"
')"
[[ "$a27" == "coder|coder|coder|reports|room|coder" ]] &&
  grep -q 'args_for "\$check" "\$job"' "$here/after.sh" &&
  grep -q 'file_issue "\$item" "\$culprit" "\$agent" "\$out" "\${bjobs\[\$k\]}"' "$here/after.sh" &&
  ok "27: args_for maps desktop/reports/room steps and file_issue forwards the bisect job" ||
  bad "27: args_for/file_issue got '$a27'"

(( fails == 0 )) && echo "test-after: every case passed" || echo "test-after: $fails case(s) failed"
exit $(( fails > 0 ))
