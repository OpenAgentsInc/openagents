#!/usr/bin/env bash
# Firm reason: 5 (thin wrapper: builds the hook with tool.sh, makes scratch repositories with git, feeds it JSON)
# Checks the PreToolUse git guard (coax/lib/agent/workers/gitguard.coax, GitHub #13771) against a real main
# checkout and a worktree of it under a throwaway folder:
#   coax/lib/agent/workers/tests/gitguard-test.sh
set -euo pipefail
repo="$(cd "$(dirname "$0")/../../.." && pwd)"
t="${TMPDIR:-/tmp}"; tmp="$(mktemp -d "${t%/}/gg-test.XXXXXX")"
trap 'rm -rf "$tmp"' EXIT
"$repo/coax/web/tool.sh" "$repo/coax/lib/agent/workers/gitguard.coax" < /dev/null > /dev/null 2>&1 || true
hook="$repo/coax/web/build/tools/gitguard-$(shasum -a 256 "${COAX:-$repo/coax/bin/coax}" | cut -d ' ' -f 1)"
[[ -x "$hook" ]] || { echo "FAIL the hook did not build"; exit 1; }

main="$tmp/main repo"; wt="$tmp/wt"
mkdir -p "$main/sub"
git -C "$main" init -q -b main
git -C "$main" -c user.name=t -c user.email=t@example.invalid commit -q --allow-empty -m start
git -C "$main" worktree add -q -b coder/x "$wt"

failed=0
# expect EXIT TOOL COMMAND CWD: the hook's exit for that call
expect() {
  local want="$1" tool="$2" cmd="$3" cwd="$4" got=0 err
  local json
  json="$(TOOL="$tool" CMD="$cmd" CWD="$cwd" /usr/bin/python3 -I -c 'import json, os; print(json.dumps({"hook_event_name": "PreToolUse", "tool_name": os.environ["TOOL"], "tool_input": {"command": os.environ["CMD"]}, "cwd": os.environ["CWD"]}))')"
  err="$(HOME="$tmp" "$hook" <<< "$json" 2>&1 >/dev/null)" || got=$?
  if [[ "$got" == "$want" ]]; then echo "ok   $tool \`$cmd\` in ${cwd#$tmp/} -> $got"
  else echo "FAIL $tool \`$cmd\` in ${cwd#$tmp/} -> $got (wanted $want) $err"; failed=$((failed + 1)); fi
}
expect 2 Bash "git stash" "$main"
expect 2 Bash "git stash" "$main/sub"
expect 2 Bash "cd sub && git reset --hard" "$main"
expect 2 Bash "git -C '$main' clean -fd" "$wt"
expect 2 Bash "cd \$X && git stash" "$main"
expect 0 Bash "git stash list" "$main"
expect 0 Bash "git status && git diff" "$main"
expect 0 Bash "git stash" "$wt"
expect 0 Bash "git reset --hard origin/main" "$wt"
expect 0 Bash "git stash" "$tmp"
expect 0 Read "git stash" "$main"
# the refusal Claude is handed names the form and the folder
why="$(HOME="$tmp" "$hook" <<< "{\"tool_name\":\"Bash\",\"tool_input\":{\"command\":\"git stash\"},\"cwd\":\"$main\"}" 2>&1 >/dev/null || true)"
if [[ "$why" == "Refused: \`git stash\` would change the files of a shared checkout ($main)"* ]]; then echo "ok   the refusal names the form and the folder"
else echo "FAIL refusal text: $why"; failed=$((failed + 1)); fi
[[ "$(git -C "$main" stash list | wc -l | tr -d ' ')" == 0 ]] || { echo "FAIL a stash was made"; failed=$((failed + 1)); }

echo "$( [[ $failed == 0 ]] && echo "gitguard checks: ok" || echo "gitguard checks: $failed FAILED")"
exit $(( failed == 0 ? 0 : 1 ))
