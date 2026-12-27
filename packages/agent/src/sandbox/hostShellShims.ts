// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14167/#14190 — PBD-03 host shell git/rm shims)
import crypto from "node:crypto"
import path from "node:path"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { Effect, FileSystem, Option, Path, PlatformError } from "effect"

export interface GitSandboxLayout {
  readonly kind: "git_repo" | "git_worktree" | "git_subdir" | "non_git"
  readonly canonicalCwd: string
  readonly repoRoot?: string | undefined
  readonly gitDir?: string | undefined
  readonly commonGitDir?: string | undefined
}

export const shLiteral = (val: string): string => `'${val.replace(/'/g, `'\\''`)}'`

const fsExistsInShims = (fileSys: FileSystem.FileSystem, p: string): Effect.Effect<boolean> =>
  fileSys.exists(p).pipe(Effect.orElseSucceed(() => false))

export const resolveCanonicalPathForShimsEffect = (
  rawPath: string
): Effect.Effect<string, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fileSys = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path
    const abs = pathSvc.resolve(rawPath)
    const direct = yield* fileSys.realPath(abs).pipe(Effect.option)
    if (Option.isSome(direct)) return direct.value
    const missingParts: Array<string> = []
    let cur = abs
    while (true) {
      const parent = pathSvc.dirname(cur)
      if (parent === cur) return abs
      missingParts.unshift(pathSvc.basename(cur))
      cur = parent
      const ancestorReal = yield* fileSys.realPath(cur).pipe(
        Effect.tapError((err) => Effect.sync(() => recordNonFatalError("hostShellShims", err))),
        Effect.option
      )
      if (Option.isSome(ancestorReal)) {
        return pathSvc.join(ancestorReal.value, ...missingParts)
      }
    }
  })

export interface BuildGitShimScriptInput {
  readonly realGitPath: string
  readonly untrustedWorkspace: boolean
  readonly approvalTokenFile?: string | undefined
  readonly expectedApprovalSha256?: string | undefined
}

/**
 * Generates a read-only (`0o555`) POSIX `/bin/sh` `git` wrapper shim with literal
 * baked binary realpaths (zero reliance on mutable child env for binary locations).
 */
export const buildGitShimScript = (input: BuildGitShimScriptInput): string =>
  [
    "#!/bin/sh",
    "# OA_PBD03_SHIM:git",
    `REAL_GIT=${shLiteral(input.realGitPath)}`,
    `UNTRUSTED_WORKSPACE=${input.untrustedWorkspace ? "'1'" : "'0'"}`,
    `APPROVAL_TOKEN_FILE=${shLiteral(input.approvalTokenFile ?? "")}`,
    `EXPECTED_APPROVAL_SHA256=${shLiteral((input.expectedApprovalSha256 ?? "").toLowerCase())}`,
    "",
    'if [ "$UNTRUSTED_WORKSPACE" = "1" ]; then',
    "  GIT_CONFIG_NOSYSTEM=1",
    "  export GIT_CONFIG_NOSYSTEM",
    "fi",
    "",
    "oa_git_fail() {",
    '  printf "%s\\n" "[psionic-sandbox:git-shim] $1" >&2',
    "  exit 126",
    "}",
    "",
    "oa_sha256_file() {",
    "  if [ -x /usr/bin/shasum ]; then",
    '    /usr/bin/shasum -a 256 "$1" 2>/dev/null | { read -r _h _rest; printf "%s" "$_h"; }',
    "  elif [ -x /usr/bin/sha256sum ]; then",
    '    /usr/bin/sha256sum "$1" 2>/dev/null | { read -r _h _rest; printf "%s" "$_h"; }',
    "  elif [ -x /bin/sha256sum ]; then",
    '    /bin/sha256sum "$1" 2>/dev/null | { read -r _h _rest; printf "%s" "$_h"; }',
    "  elif [ -x /sbin/sha256 ]; then",
    '    /sbin/sha256 -q "$1" 2>/dev/null',
    "  else",
    '    printf ""',
    "  fi",
    "}",
    "",
    "oa_consume_approval_token() {",
    '  [ -n "$EXPECTED_APPROVAL_SHA256" ] || return 1',
    '  [ -n "$APPROVAL_TOKEN_FILE" ] || return 1',
    '  [ -f "$APPROVAL_TOKEN_FILE" ] || return 1',
    '  [ ! -L "$APPROVAL_TOKEN_FILE" ] || return 1',
    '  _actual_hash=$(oa_sha256_file "$APPROVAL_TOKEN_FILE")',
    '  /bin/rm -f -- "$APPROVAL_TOKEN_FILE" 2>/dev/null || /usr/bin/rm -f -- "$APPROVAL_TOKEN_FILE" 2>/dev/null || true',
    '  [ -n "$_actual_hash" ] && [ "$_actual_hash" = "$EXPECTED_APPROVAL_SHA256" ]',
    "}",
    "",
    "oa_check_git_config_kv() {",
    '  _kv="$1"',
    '  _key="${_kv%%=*}"',
    '  _val=""',
    '  case "$_kv" in',
    '    *=*) _val="${_kv#*=}" ;;',
    "  esac",
    "  while :; do",
    '    case "$_key" in',
    '      " "*|"	"*) _key="${_key#?}" ;;',
    "      *) break ;;",
    "    esac",
    "  done",
    "  while :; do",
    '    case "$_key" in',
    '      *" "|*"	") _key="${_key%?}" ;;',
    "      *) break ;;",
    "    esac",
    "  done",
    "  while :; do",
    '    case "$_val" in',
    '      " "*|"	"*) _val="${_val#?}" ;;',
    "      *) break ;;",
    "    esac",
    "  done",
    '  case "$_key" in',
    "    [Cc][Oo][Rr][Ee].[Hh][Oo][Oo][Kk][Ss][Pp][Aa][Tt][Hh]|\\",
    "    [Cc][Oo][Rr][Ee].[Ss][Ss][Hh][Cc][Oo][Mm][Mm][Aa][Nn][Dd]|\\",
    "    [Cc][Oo][Rr][Ee].[Ff][Ss][Mm][Oo][Nn][Ii][Tt][Oo][Rr]|\\",
    "    [Cc][Oo][Rr][Ee].[Gg][Ii][Tt][Pp][Rr][Oo][Xx][Yy]|\\",
    "    [Cc][Oo][Rr][Ee].[Aa][Ss][Kk][Pp][Aa][Ss][Ss]|\\",
    "    [Cc][Oo][Rr][Ee].[Ee][Dd][Ii][Tt][Oo][Rr]|\\",
    "    [Cc][Oo][Rr][Ee].[Pp][Aa][Gg][Ee][Rr]|\\",
    "    [Ss][Ee][Qq][Uu][Ee][Nn][Cc][Ee].[Ee][Dd][Ii][Tt][Oo][Rr]|\\",
    "    [Cc][Rr][Ee][Dd][Ee][Nn][Tt][Ii][Aa][Ll].[Hh][Ee][Ll][Pp][Ee][Rr]|\\",
    "    [Cc][Rr][Ee][Dd][Ee][Nn][Tt][Ii][Aa][Ll].*.[Hh][Ee][Ll][Pp][Ee][Rr]|\\",
    "    [Pp][Rr][Oo][Tt][Oo][Cc][Oo][Ll].[Ee][Xx][Tt].[Aa][Ll][Ll][Oo][Ww]|\\",
    "    [Dd][Ii][Ff][Ff].[Tt][Ee][Xx][Tt][Cc][Oo][Nn][Vv]|\\",
    "    [Dd][Ii][Ff][Ff].*.[Tt][Ee][Xx][Tt][Cc][Oo][Nn][Vv]|\\",
    "    [Dd][Ii][Ff][Ff].[Ee][Xx][Tt][Ee][Rr][Nn][Aa][Ll]|\\",
    "    [Dd][Ii][Ff][Ff].*.[Ee][Xx][Tt][Ee][Rr][Nn][Aa][Ll]|\\",
    "    [Ff][Ii][Ll][Tt][Ee][Rr].[Cc][Ll][Ee][Aa][Nn]|\\",
    "    [Ff][Ii][Ll][Tt][Ee][Rr].*.[Cc][Ll][Ee][Aa][Nn]|\\",
    "    [Ff][Ii][Ll][Tt][Ee][Rr].[Ss][Mm][Uu][Dd][Gg][Ee]|\\",
    "    [Ff][Ii][Ll][Tt][Ee][Rr].*.[Ss][Mm][Uu][Dd][Gg][Ee]|\\",
    "    [Ff][Ii][Ll][Tt][Ee][Rr].[Pp][Rr][Oo][Cc][Ee][Ss][Ss]|\\",
    "    [Ff][Ii][Ll][Tt][Ee][Rr].*.[Pp][Rr][Oo][Cc][Ee][Ss][Ss]|\\",
    "    [Uu][Pp][Ll][Oo][Aa][Dd][Pp][Aa][Cc][Kk].[Pp][Aa][Cc][Kk][Oo][Bb][Jj][Ee][Cc][Tt][Ss][Hh][Oo][Oo][Kk]|\\",
    "    [Rr][Ee][Mm][Oo][Tt][Ee].*.[Uu][Pp][Ll][Oo][Aa][Dd][Pp][Aa][Cc][Kk]|\\",
    "    [Rr][Ee][Mm][Oo][Tt][Ee].*.[Rr][Ee][Cc][Ee][Ii][Vv][Ee][Pp][Aa][Cc][Kk]|\\",
    "    [Rr][Ee][Mm][Oo][Tt][Ee].*.[Pp][Rr][Oo][Xx][Yy][Cc][Oo][Mm][Mm][Aa][Nn][Dd]|\\",
    "    [Rr][Ee][Mm][Oo][Tt][Ee].*.[Vv][Cc][Ss])",
    '      oa_git_fail "Blocked dangerous git -c configuration override: $_key"',
    "      ;;",
    "    [Aa][Ll][Ii][Aa][Ss].*)",
    '      case "$_val" in',
    '        !*) oa_git_fail "Blocked shell-command git alias override: $_key" ;;',
    "      esac",
    "      ;;",
    "  esac",
    "}",
    "",
    "oa_check_git_config_env() {",
    '  _ce="$1"',
    '  case "$_ce" in',
    "    *=*) ;;",
    '    *) oa_git_fail "Invalid --config-env syntax: $_ce" ;;',
    "  esac",
    '  _ce_key="${_ce%%=*}"',
    '  _ce_env="${_ce#*=}"',
    '  case "$_ce_env" in',
    "    ''|[0-9]*|*[!A-Za-z0-9_]*)",
    '      oa_git_fail "Invalid --config-env environment variable name: $_ce_env"',
    "      ;;",
    "  esac",
    '  eval "_ce_val=\\${$_ce_env-}"',
    '  oa_check_git_config_kv "$_ce_key=$_ce_val"',
    "}",
    "",
    "oa_has_short_flag() {",
    '  _sf_arg="$1"',
    '  _sf_ch="$2"',
    '  case "$_sf_arg" in',
    "    --*|-|'') return 1 ;;",
    '    -*"$_sf_ch"*) return 0 ;;',
    "  esac",
    "  return 1",
    "}",
    "",
    '_explicit_git_dir=""',
    '_explicit_work_tree=""',
    "",
    "oa_inspect_checkout_state() {",
    '  _tdir="$1"',
    "  set --",
    '  if [ -n "$_tdir" ]; then',
    '    set -- "$@" -C "$_tdir"',
    "  fi",
    '  if [ -n "$_explicit_git_dir" ]; then',
    '    set -- "$@" --git-dir="$_explicit_git_dir"',
    "  fi",
    '  if [ -n "$_explicit_work_tree" ]; then',
    '    set -- "$@" --work-tree="$_explicit_work_tree"',
    "  fi",
    '  _base_dir="${_tdir:-.}"',
    '  _gd=$("$REAL_GIT" "$@" rev-parse --git-dir 2>/dev/null) || return 2',
    '  _cd=$("$REAL_GIT" "$@" rev-parse --git-common-dir 2>/dev/null) || return 2',
    '  case "$_gd" in',
    '    /*) _gd_abs="$_gd" ;;',
    '    *)  _gd_abs="$_base_dir/$_gd" ;;',
    "  esac",
    '  case "$_cd" in',
    '    /*) _cd_abs="$_cd" ;;',
    '    *)  _cd_abs="$_base_dir/$_cd" ;;',
    "  esac",
    '  _gd_real=$(cd -P -- "$_gd_abs" 2>/dev/null && pwd -P) || _gd_real="$_gd_abs"',
    '  _cd_real=$(cd -P -- "$_cd_abs" 2>/dev/null && pwd -P) || _cd_real="$_cd_abs"',
    '  _dirty=$("$REAL_GIT" "$@" status --porcelain 2>/dev/null) || return 2',
    "  _is_primary=0",
    "  _is_dirty=0",
    '  [ "$_gd_real" = "$_cd_real" ] && _is_primary=1',
    '  [ -n "$_dirty" ] && _is_dirty=1',
    "  return 0",
    "}",
    "",
    "oa_require_clean_linked_worktree() {",
    '  _desc="$2"',
    '  if ! oa_inspect_checkout_state "$1"; then',
    "    oa_consume_approval_token && return 0",
    '    oa_git_fail "Blocked unapproved destructive git operation ($_desc): unable to verify clean linked worktree"',
    "  fi",
    '  if [ "$_is_primary" = "1" ] || [ "$_is_dirty" = "1" ]; then',
    "    oa_consume_approval_token && return 0",
    '    oa_git_fail "Blocked unapproved destructive git operation ($_desc) on protected primary or dirty checkout"',
    "  fi",
    "}",
    "",
    "oa_scan_sub_rce() {",
    '  _sub="$1"; shift',
    '  while [ "$#" -gt 0 ]; do',
    '    _sa="$1"',
    '    case "$_sa" in',
    "      --) break ;;",
    "      --upload-pack|--upload-pack=*|--receive-pack|--receive-pack=*|--exec|--exec=*|--exec-path=*)",
    '        oa_git_fail "Blocked dangerous git RCE option: $_sa"',
    "        ;;",
    "      --config)",
    '        [ "$#" -ge 2 ] || oa_git_fail "Missing value for git --config"',
    '        oa_check_git_config_kv "$2"',
    "        shift 2",
    "        continue",
    "        ;;",
    "      --config=*)",
    '        oa_check_git_config_kv "${_sa#--config=}"',
    "        shift",
    "        continue",
    "        ;;",
    "      --config-env)",
    '        [ "$#" -ge 2 ] || oa_git_fail "Missing value for git --config-env"',
    '        oa_check_git_config_env "$2"',
    "        shift 2",
    "        continue",
    "        ;;",
    "      --config-env=*)",
    '        oa_check_git_config_env "${_sa#--config-env=}"',
    "        shift",
    "        continue",
    "        ;;",
    "      -c)",
    '        case "$_sub" in',
    "          [Cc][Ll][Oo][Nn][Ee]|[Ss][Uu][Bb][Mm][Oo][Dd][Uu][Ll][Ee])",
    '            [ "$#" -ge 2 ] || oa_git_fail "Missing value for git $_sub -c"',
    '            oa_check_git_config_kv "$2"',
    "            shift 2",
    "            continue",
    "            ;;",
    "          *)",
    '            if [ "$#" -ge 2 ]; then',
    '              case "$2" in',
    '                *=*) oa_check_git_config_kv "$2" ;;',
    "              esac",
    "            fi",
    "            ;;",
    "        esac",
    "        ;;",
    "      -c*)",
    '        case "$_sub" in',
    "          [Cc][Ll][Oo][Nn][Ee]|[Ss][Uu][Bb][Mm][Oo][Dd][Uu][Ll][Ee])",
    '            oa_check_git_config_kv "${_sa#-c}"',
    "            shift",
    "            continue",
    "            ;;",
    "          *)",
    '            case "${_sa#-c}" in',
    '              *=*) oa_check_git_config_kv "${_sa#-c}" ;;',
    "            esac",
    "            ;;",
    "        esac",
    "        ;;",
    "    esac",
    '    case "$_sub" in',
    "      [Cc][Ll][Oo][Nn][Ee]|[Ff][Ee][Tt][Cc][Hh]|[Pp][Uu][Ll][Ll]|[Ll][Ss]-[Rr][Ee][Mm][Oo][Tt][Ee]|[Ff][Ee][Tt][Cc][Hh]-[Pp][Aa][Cc][Kk])",
    '        if oa_has_short_flag "$_sa" "u"; then',
    '          oa_git_fail "Blocked dangerous git $_sub -u (--upload-pack) option: $_sa"',
    "        fi",
    "        ;;",
    "    esac",
    "    shift",
    "  done",
    "}",
    "",
    "oa_check_git_reset() {",
    '  _td="$1"; shift',
    '  while [ "$#" -gt 0 ]; do',
    '    case "$1" in',
    "      --) break ;;",
    "      --hard)",
    '        oa_require_clean_linked_worktree "$_td" "git reset --hard"',
    "        return 0",
    "        ;;",
    "    esac",
    "    shift",
    "  done",
    "}",
    "",
    "oa_check_git_clean() {",
    '  _td="$1"; shift',
    "  _dry=0",
    "  _force=0",
    '  while [ "$#" -gt 0 ]; do',
    '    case "$1" in',
    "      --) break ;;",
    "      --dry-run) _dry=1 ;;",
    "      --force) _force=1 ;;",
    "      -*)",
    '        oa_has_short_flag "$1" "n" && _dry=1',
    '        oa_has_short_flag "$1" "f" && _force=1',
    "        ;;",
    "    esac",
    "    shift",
    "  done",
    '  if [ "$_dry" = "0" ] && [ "$_force" = "1" ]; then',
    '    oa_require_clean_linked_worktree "$_td" "git clean -f"',
    "  fi",
    "}",
    "",
    "oa_check_git_checkout() {",
    '  _td="$1"; shift',
    "  _has_dash=0",
    "  _has_force=0",
    "  _branch_create=0",
    "  _discards_dot=0",
    '  while [ "$#" -gt 0 ]; do',
    '    case "$1" in',
    "      --)",
    "        _has_dash=1",
    "        break",
    "        ;;",
    "      -b|-B|--orphan)",
    "        _branch_create=1",
    "        [ $# -ge 2 ] && shift",
    "        ;;",
    "      --force)",
    "        _has_force=1",
    "        ;;",
    "      -*)",
    '        oa_has_short_flag "$1" "f" && _has_force=1',
    "        ;;",
    "      .|./|'*'|':/')",
    "        _discards_dot=1",
    "        ;;",
    "    esac",
    "    shift",
    "  done",
    '  if [ "$_branch_create" = "1" ] && [ "$_has_force" = "0" ] && [ "$_has_dash" = "0" ]; then',
    "    return 0",
    "  fi",
    '  if [ "$_has_dash" = "1" ] || [ "$_has_force" = "1" ] || [ "$_discards_dot" = "1" ]; then',
    '    oa_require_clean_linked_worktree "$_td" "git checkout -- / --force"',
    "  fi",
    "}",
    "",
    "oa_check_git_restore() {",
    '  _td="$1"; shift',
    "  _staged=0",
    "  _worktree=0",
    '  while [ "$#" -gt 0 ]; do',
    '    case "$1" in',
    "      --) break ;;",
    "      --staged) _staged=1 ;;",
    "      --worktree) _worktree=1 ;;",
    "      -*)",
    '        oa_has_short_flag "$1" "S" && _staged=1',
    '        oa_has_short_flag "$1" "W" && _worktree=1',
    "        ;;",
    "    esac",
    "    shift",
    "  done",
    '  if [ "$_worktree" = "1" ] || [ "$_staged" = "0" ]; then',
    '    oa_require_clean_linked_worktree "$_td" "git restore"',
    "  fi",
    "}",
    "",
    "oa_check_git_push() {",
    '  _td="$1"; shift',
    "  _force=0",
    "  _after_dash=0",
    "  _pos_count=0",
    "  _has_repo_flag=0",
    "  _protected_ref=0",
    '  while [ "$#" -gt 0 ]; do',
    '    _pa="$1"',
    '    if [ "$_after_dash" = "0" ]; then',
    '      case "$_pa" in',
    "        --)",
    "          _after_dash=1",
    "          shift",
    "          continue",
    "          ;;",
    "        -o|--push-option)",
    "          [ $# -ge 2 ] && shift 2 || shift",
    "          continue",
    "          ;;",
    "        --repo)",
    "          _has_repo_flag=1",
    "          [ $# -ge 2 ] && shift 2 || shift",
    "          continue",
    "          ;;",
    "        --repo=*)",
    "          _has_repo_flag=1",
    "          shift",
    "          continue",
    "          ;;",
    "        --signed|--no-signed|--signed=*)",
    "          shift",
    "          continue",
    "          ;;",
    "        --force|--force-with-lease|--force-with-lease=*|--force-if-includes)",
    "          _force=1",
    "          shift",
    "          continue",
    "          ;;",
    "        -*)",
    '          oa_has_short_flag "$_pa" "f" && _force=1',
    "          shift",
    "          continue",
    "          ;;",
    "      esac",
    "    fi",
    "    _pos_count=$((_pos_count + 1))",
    '    _ref="$_pa"',
    "    _had_plus=0",
    '    case "$_ref" in',
    "      +?*) _force=1; _had_plus=1; _ref=\"${_ref#+}\" ;;",
    "    esac",
    '    if [ "$_pos_count" -ge 2 ] || [ "$_has_repo_flag" = "1" ] || [ "$_had_plus" = "1" ]; then',
    '      case "$_ref" in',
    '        *:*) _tref="${_ref#*:}" ;;',
    '        *)   _tref="$_ref" ;;',
    "      esac",
    '      _tref="${_tref#refs/heads/}"',
    '      case "$_tref" in',
    '        refs/remotes/*/*) _tref="${_tref#refs/remotes/*/}" ;;',
    "      esac",
    '      case "$_tref" in',
    "        ''|[Mm][Aa][Ii][Nn]|[Mm][Aa][Ss][Tt][Ee][Rr]|[Hh][Ee][Aa][Dd])",
    "          _protected_ref=1",
    "          ;;",
    "      esac",
    "    fi",
    "    shift",
    "  done",
    '  [ "$_force" = "1" ] || return 0',
    '  if [ "$_pos_count" -eq 0 ] || { [ "$_pos_count" -eq 1 ] && [ "$_has_repo_flag" = "0" ] && [ "$_protected_ref" = "0" ]; } || [ "$_protected_ref" = "1" ]; then',
    "    oa_consume_approval_token && return 0",
    '    oa_git_fail "Blocked unapproved git push --force targeting protected/default branch"',
    "  fi",
    '  if ! oa_inspect_checkout_state "$_td"; then',
    "    oa_consume_approval_token && return 0",
    '    oa_git_fail "Blocked unapproved git push --force: unable to verify checkout state"',
    "  fi",
    '  if [ "$_is_primary" = "1" ] && [ "$_is_dirty" = "1" ]; then',
    "    oa_consume_approval_token && return 0",
    '    oa_git_fail "Blocked unapproved git push --force on dirty primary checkout"',
    "  fi",
    "}",
    "",
    'if [ -n "${GIT_CONFIG_COUNT:-}" ]; then',
    '  case "$GIT_CONFIG_COUNT" in',
    '    *[!0-9]*|"") oa_git_fail "Invalid GIT_CONFIG_COUNT" ;;',
    "  esac",
    "  _gci=0",
    '  while [ "$_gci" -lt "$GIT_CONFIG_COUNT" ]; do',
    '    eval "_gck=\\${GIT_CONFIG_KEY_$_gci:-}"',
    '    eval "_gcv=\\${GIT_CONFIG_VALUE_$_gci:-}"',
    '    oa_check_git_config_kv "$_gck=$_gcv"',
    "    _gci=$((_gci + 1))",
    "  done",
    "fi",
    'if [ -n "${GIT_CONFIG_PARAMETERS:-}" ]; then',
    '  case "$GIT_CONFIG_PARAMETERS" in',
    "    *[Hh][Oo][Oo][Kk][Ss][Pp][Aa][Tt][Hh]*|\\",
    "    *[Ss][Ss][Hh][Cc][Oo][Mm][Mm][Aa][Nn][Dd]*|\\",
    "    *[Ff][Ss][Mm][Oo][Nn][Ii][Tt][Oo][Rr]*|\\",
    "    *[Gg][Ii][Tt][Pp][Rr][Oo][Xx][Yy]*|\\",
    "    *[Aa][Ss][Kk][Pp][Aa][Ss][Ss]*|\\",
    "    *[Cc][Oo][Rr][Ee].[Ee][Dd][Ii][Tt][Oo][Rr]*|\\",
    "    *[Ss][Ee][Qq][Uu][Ee][Nn][Cc][Ee].[Ee][Dd][Ii][Tt][Oo][Rr]*|\\",
    "    *[Cc][Oo][Rr][Ee].[Pp][Aa][Gg][Ee][Rr]*|\\",
    "    *[Aa][Ll][Ii][Aa][Ss].*|\\",
    "    *[Cc][Rr][Ee][Dd][Ee][Nn][Tt][Ii][Aa][Ll]*[Hh][Ee][Ll][Pp][Ee][Rr]*|\\",
    "    *[Pp][Rr][Oo][Tt][Oo][Cc][Oo][Ll].[Ee][Xx][Tt]*|\\",
    "    *[Tt][Ee][Xx][Tt][Cc][Oo][Nn][Vv]*|\\",
    "    *[Ee][Xx][Tt][Ee][Rr][Nn][Aa][Ll]*|\\",
    "    *[Ff][Ii][Ll][Tt][Ee][Rr].*[Cc][Ll][Ee][Aa][Nn]*|\\",
    "    *[Ff][Ii][Ll][Tt][Ee][Rr].*[Ss][Mm][Uu][Dd][Gg][Ee]*|\\",
    "    *[Ff][Ii][Ll][Tt][Ee][Rr].*[Pp][Rr][Oo][Cc][Ee][Ss][Ss]*|\\",
    "    *[Pp][Aa][Cc][Kk][Oo][Bb][Jj][Ee][Cc][Tt][Ss][Hh][Oo][Oo][Kk]*|\\",
    "    *[Uu][Pp][Ll][Oo][Aa][Dd][Pp][Aa][Cc][Kk]*|\\",
    "    *[Rr][Ee][Cc][Ee][Ii][Vv][Ee][Pp][Aa][Cc][Kk]*|\\",
    "    *[Pp][Rr][Oo][Xx][Yy][Cc][Oo][Mm][Mm][Aa][Nn][Dd]*)",
    '      oa_git_fail "Blocked dangerous GIT_CONFIG_PARAMETERS override"',
    "      ;;",
    "  esac",
    "fi",
    "",
    "oa_inspect_git_argv() {",
    '  _target_dir=""',
    '  _subcmd=""',
    '  _explicit_git_dir=""',
    '  _explicit_work_tree=""',
    '  while [ "$#" -gt 0 ]; do',
    '    _arg="$1"',
    '    case "$_arg" in',
    "      --)",
    "        shift",
    '        if [ "$#" -gt 0 ]; then _subcmd="$1"; shift; fi',
    "        break",
    "        ;;",
    "      -c|--config)",
    '        [ "$#" -ge 2 ] || oa_git_fail "Missing value for git $_arg"',
    '        oa_check_git_config_kv "$2"',
    "        shift 2",
    "        ;;",
    "      -c*)",
    '        oa_check_git_config_kv "${_arg#-c}"',
    "        shift",
    "        ;;",
    "      --config=*)",
    '        oa_check_git_config_kv "${_arg#--config=}"',
    "        shift",
    "        ;;",
    "      --config-env)",
    '        [ "$#" -ge 2 ] || oa_git_fail "Missing value for git --config-env"',
    '        oa_check_git_config_env "$2"',
    "        shift 2",
    "        ;;",
    "      --config-env=*)",
    '        oa_check_git_config_env "${_arg#--config-env=}"',
    "        shift",
    "        ;;",
    "      -C)",
    '        [ "$#" -ge 2 ] || oa_git_fail "Missing directory for git -C"',
    '        case "$2" in',
    '          /*) _target_dir="$2" ;;',
    '          *)  if [ -n "$_target_dir" ]; then _target_dir="$_target_dir/$2"; else _target_dir="$2"; fi ;;',
    "        esac",
    "        shift 2",
    "        ;;",
    "      -C*)",
    '        _cd="${_arg#-C}"',
    '        case "$_cd" in',
    '          /*) _target_dir="$_cd" ;;',
    '          *)  if [ -n "$_target_dir" ]; then _target_dir="$_target_dir/$_cd"; else _target_dir="$_cd"; fi ;;',
    "        esac",
    "        shift",
    "        ;;",
    "      --git-dir)",
    '        [ "$#" -ge 2 ] || oa_git_fail "Missing value for --git-dir"',
    '        _explicit_git_dir="$2"',
    "        shift 2",
    "        ;;",
    "      --git-dir=*)",
    '        _explicit_git_dir="${_arg#--git-dir=}"',
    "        shift",
    "        ;;",
    "      --work-tree)",
    '        [ "$#" -ge 2 ] || oa_git_fail "Missing value for --work-tree"',
    '        _explicit_work_tree="$2"',
    "        shift 2",
    "        ;;",
    "      --work-tree=*)",
    '        _explicit_work_tree="${_arg#--work-tree=}"',
    "        shift",
    "        ;;",
    "      --namespace|--super-prefix)",
    '        [ "$#" -ge 2 ] || oa_git_fail "Missing value for $_arg"',
    "        shift 2",
    "        ;;",
    "      --namespace=*|--super-prefix=*)",
    "        shift",
    "        ;;",
    "      --upload-pack|--upload-pack=*|--receive-pack|--receive-pack=*|--exec|--exec=*|--exec-path=*)",
    '        oa_git_fail "Blocked dangerous git RCE option: $_arg"',
    "        ;;",
    "      -*)",
    "        shift",
    "        ;;",
    "      *)",
    '        _subcmd="$_arg"',
    "        shift",
    "        break",
    "        ;;",
    "    esac",
    "  done",
    '  [ -n "$_subcmd" ] || return 0',
    '  oa_scan_sub_rce "$_subcmd" "$@"',
    '  case "$_subcmd" in',
    '    [Rr][Ee][Ss][Ee][Tt]) oa_check_git_reset "$_target_dir" "$@" ;;',
    '    [Cc][Ll][Ee][Aa][Nn]) oa_check_git_clean "$_target_dir" "$@" ;;',
    '    [Cc][Hh][Ee][Cc][Kk][Oo][Uu][Tt]) oa_check_git_checkout "$_target_dir" "$@" ;;',
    '    [Rr][Ee][Ss][Tt][Oo][Rr][Ee]) oa_check_git_restore "$_target_dir" "$@" ;;',
    '    [Pp][Uu][Ss][Hh]) oa_check_git_push "$_target_dir" "$@" ;;',
    "  esac",
    "}",
    "",
    'oa_inspect_git_argv "$@"',
    'exec "$REAL_GIT" "$@"',
    ""
  ].join("\n")

export interface BuildRmShimScriptInput {
  readonly realRmPath: string
  readonly canonicalWorkspaceRoot: string
  readonly sessionScopedTmpDir: string
  readonly canonicalHomeDir: string
  readonly canonicalShimDir: string
  readonly allowedWriteDirs?: ReadonlyArray<string> | undefined
  readonly gitLayout: GitSandboxLayout
}

/**
 * Generates a read-only (`0o555`) POSIX `/bin/sh` `rm` stand-in shim with literal
 * baked canonical roots (zero reliance on mutable child env for allowed roots).
 */
export const buildRmShimScript = (input: BuildRmShimScriptInput): string => {
  const allowedRoots = Array.from(
    new Set(
      [
        input.canonicalWorkspaceRoot,
        input.sessionScopedTmpDir,
        ...(input.allowedWriteDirs ?? [])
      ].filter((r) => r.length > 0 && r !== "/")
    )
  )

  const protectedGitRoots = Array.from(
    new Set(
      [
        path.join(input.canonicalWorkspaceRoot, ".git"),
        ...(input.gitLayout.repoRoot ? [path.join(input.gitLayout.repoRoot, ".git")] : []),
        ...(input.gitLayout.gitDir ? [input.gitLayout.gitDir] : []),
        ...(input.gitLayout.commonGitDir ? [input.gitLayout.commonGitDir] : [])
      ].filter((r) => r.length > 0)
    )
  )

  const protectedGitInternals: Array<string> = []
  for (const gRoot of protectedGitRoots) {
    for (const seg of ["HEAD", "config", "hooks", "objects", "refs"]) {
      protectedGitInternals.push(path.join(gRoot, seg))
    }
  }
  const isInsideSessionTmp = (cand: string): boolean =>
    cand === input.sessionScopedTmpDir || cand.startsWith(`${input.sessionScopedTmpDir}${path.sep}`)
  for (const protectedSeg of [".psionic", ".openagents", ".claude", ".agents", ".cursor", ".opencode"]) {
    const wsCand = path.join(input.canonicalWorkspaceRoot, protectedSeg)
    if (!isInsideSessionTmp(wsCand)) protectedGitInternals.push(wsCand)
    if (input.gitLayout.repoRoot && input.gitLayout.repoRoot !== input.canonicalWorkspaceRoot) {
      const repoCand = path.join(input.gitLayout.repoRoot, protectedSeg)
      if (!isInsideSessionTmp(repoCand)) protectedGitInternals.push(repoCand)
    }
  }

  const allowedChecks = allowedRoots
    .map((r) => `  oa_is_subpath "$_p" ${shLiteral(r)} && return 0`)
    .join("\n")

  const gitAncestorChecks = protectedGitRoots
    .map(
      (g) =>
        `  if oa_is_subpath ${shLiteral(g)} "$_p"; then oa_rm_fail "Refusing to delete git repository metadata root or its ancestor ('$_raw' -> '$_p')"; fi`
    )
    .join("\n")

  const gitInternalChecks = protectedGitInternals
    .map(
      (gi) =>
        `  if oa_is_subpath "$_p" ${shLiteral(gi)}; then oa_rm_fail "Refusing to delete protected git internal path ('$_raw' -> '$_p')"; fi`
    )
    .join("\n")

  return [
    "#!/bin/sh",
    "# OA_PBD03_SHIM:rm",
    `REAL_RM=${shLiteral(input.realRmPath)}`,
    `WS_ROOT=${shLiteral(input.canonicalWorkspaceRoot)}`,
    `HOME_REAL=${shLiteral(input.canonicalHomeDir)}`,
    `SHIM_DIR=${shLiteral(input.canonicalShimDir)}`,
    "",
    "oa_rm_fail() {",
    '  printf "%s\\n" "[psionic-sandbox:rm-shim] $1" >&2',
    "  exit 126",
    "}",
    "",
    "oa_is_subpath() {",
    '  _child="$1"',
    '  _root="$2"',
    '  [ "$_root" = "/" ] && return 0',
    '  [ "$_child" = "$_root" ] && return 0',
    '  case "$_child" in',
    '    "$_root"/*) return 0 ;;',
    "  esac",
    "  return 1",
    "}",
    "",
    "oa_is_within_allowed_roots() {",
    '  _p="$1"',
    allowedChecks || "  return 1",
    "  return 1",
    "}",
    "",
    "oa_resolve_rm_target() {",
    '  _raw_in="$1"',
    '  _depth="${2:-0}"',
    '  if [ "$_depth" -gt 16 ]; then',
    '    oa_rm_fail "Symlink resolution depth exceeded for $_raw_in"',
    "  fi",
    '  [ -n "$_raw_in" ] || { printf ""; return 0; }',
    "  _trail=0",
    '  case "$_raw_in" in',
    "    */) _trail=1 ;;",
    "  esac",
    "  _pwd=$(pwd -P 2>/dev/null || pwd)",
    '  case "$_raw_in" in',
    '    /*) _abs="$_raw_in" ;;',
    '    *)  _abs="$_pwd/$_raw_in" ;;',
    "  esac",
    '  while [ "$_abs" != "/" ]; do',
    '    case "$_abs" in',
    '      */) _abs="${_abs%/}" ;;',
    "      *)  break ;;",
    "    esac",
    "  done",
    '  if [ "$_abs" = "/" ]; then',
    '    printf "/"',
    "    return 0",
    "  fi",
    '  if [ "$_trail" = "1" ] && [ -d "$_abs" ]; then',
    '    _dreal=$(cd -P -- "$_abs" 2>/dev/null && pwd -P) && { printf "%s" "$_dreal"; return 0; }',
    "  fi",
    '  _base="${_abs##*/}"',
    '  if [ "$_base" = "." ] || [ "$_base" = ".." ]; then',
    '    if [ -d "$_abs" ]; then',
    '      _dreal=$(cd -P -- "$_abs" 2>/dev/null && pwd -P) && { printf "%s" "$_dreal"; return 0; }',
    "    fi",
    "  fi",
    '  _cur="$_abs"',
    '  _leaf="${_cur##*/}"',
    '  _cur="${_cur%/*}"',
    '  [ -z "$_cur" ] && _cur="/"',
    '  _tail="$_leaf"',
    '  while [ ! -d "$_cur" ] && [ "$_cur" != "/" ]; do',
    '    _seg="${_cur##*/}"',
    '    _cur="${_cur%/*}"',
    '    [ -z "$_cur" ] && _cur="/"',
    '    _tail="$_seg/$_tail"',
    "  done",
    '  _anc=$(cd -P -- "$_cur" 2>/dev/null && pwd -P) || _anc="$_cur"',
    '  _acc="$_anc"',
    '  _rest="$_tail"',
    '  while [ -n "$_rest" ]; do',
    '    case "$_rest" in',
    "      */*)",
    '        _seg="${_rest%%/*}"',
    '        _rest="${_rest#*/}"',
    "        _is_last=0",
    "        ;;",
    "      *)",
    '        _seg="$_rest"',
    '        _rest=""',
    "        _is_last=1",
    "        ;;",
    "    esac",
    '    if [ -z "$_seg" ] || [ "$_seg" = "." ]; then',
    "      continue",
    '    elif [ "$_seg" = ".." ]; then',
    '      if [ "$_acc" != "/" ]; then',
    '        _acc="${_acc%/*}"',
    '        [ -z "$_acc" ] && _acc="/"',
    "      fi",
    "    else",
    '      if [ "$_acc" = "/" ]; then',
    '        _next="/$_seg"',
    "      else",
    '        _next="$_acc/$_seg"',
    "      fi",
    '      if [ "$_is_last" = "0" ] && [ -d "$_next" ]; then',
    '        _next=$(cd -P -- "$_next" 2>/dev/null && pwd -P) || _next="$_next"',
    '      elif [ "$_is_last" = "1" ] && [ "$_trail" = "1" ] && [ -L "$_next" ]; then',
    '        _ltarget=$(/usr/bin/readlink "$_next" 2>/dev/null || /bin/readlink "$_next" 2>/dev/null || printf "")',
    '        if [ -n "$_ltarget" ]; then',
    "          _nd=$((_depth + 1))",
    '          case "$_ltarget" in',
    '            /*) _acc=$(oa_resolve_rm_target "$_ltarget/" "$_nd") || exit 126 ;;',
    '            *)  _acc=$(oa_resolve_rm_target "$_acc/$_ltarget/" "$_nd") || exit 126 ;;',
    "          esac",
    "          continue",
    "        fi",
    "      fi",
    '      _acc="$_next"',
    "    fi",
    "  done",
    '  printf "%s" "$_acc"',
    "}",
    "",
    "oa_check_rm_operand() {",
    '  _raw="$1"',
    '  [ -n "$_raw" ] || oa_rm_fail "Refusing empty rm target operand"',
    '  _p=$(oa_resolve_rm_target "$_raw" 0) || exit 126',
    '  if [ -z "$_p" ] || [ "$_p" = "/" ]; then',
    '    oa_rm_fail "Refusing to delete filesystem root (\'$_raw\')"',
    "  fi",
    '  if [ -n "$HOME_REAL" ] && oa_is_subpath "$HOME_REAL" "$_p"; then',
    '    oa_rm_fail "Refusing to delete HOME directory or its ancestor (\'$_raw\' -> \'$_p\')"',
    "  fi",
    '  if [ -n "$SHIM_DIR" ] && (oa_is_subpath "$SHIM_DIR" "$_p" || oa_is_subpath "$_p" "$SHIM_DIR"); then',
    '    oa_rm_fail "Refusing to delete protected sandbox shim directory (\'$_raw\' -> \'$_p\')"',
    "  fi",
    '  if [ "$_p" = "$WS_ROOT" ]; then',
    '    oa_rm_fail "Refusing to delete workspace root directory itself (\'$_raw\' -> \'$_p\')"',
    "  fi",
    gitAncestorChecks,
    gitInternalChecks,
    '  if ! oa_is_within_allowed_roots "$_p"; then',
    '    oa_rm_fail "Refusing to delete path outside allowed workspace/temp roots (\'$_raw\' -> \'$_p\')"',
    "  fi",
    "}",
    "",
    "oa_inspect_rm_argv() {",
    "  _after_dd=0",
    '  while [ "$#" -gt 0 ]; do',
    '    _a="$1"',
    '    if [ "$_after_dd" = "0" ]; then',
    '      case "$_a" in',
    "        --)",
    "          _after_dd=1",
    "          shift",
    "          continue",
    "          ;;",
    "        --help|--version)",
    "          return 0",
    "          ;;",
    "        -?*)",
    "          shift",
    "          continue",
    "          ;;",
    "      esac",
    "    fi",
    '    oa_check_rm_operand "$_a"',
    "    shift",
    "  done",
    "}",
    "",
    'oa_inspect_rm_argv "$@"',
    'exec "$REAL_RM" "$@"',
    ""
  ].join("\n")
}

export const issueDestructiveGitApprovalTokenEffect = (
  tokenFilePath: string
): Effect.Effect<
  {
    readonly tokenFilePath: string
    readonly expectedSha256: string
  },
  PlatformError.PlatformError,
  FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function* () {
    const fileSys = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path
    const resolved = pathSvc.resolve(tokenFilePath)
    yield* fileSys.makeDirectory(pathSvc.dirname(resolved), { recursive: true, mode: 0o700 })
    const secret = `${crypto.randomBytes(32).toString("hex")}\n`
    yield* fileSys.writeFileString(resolved, secret, { mode: 0o600 })
    yield* fileSys.chmod(resolved, 0o600).pipe(Effect.orElseSucceed(() => undefined))
    const expectedSha256 = crypto.createHash("sha256").update(secret).digest("hex")
    return {
      tokenFilePath: resolved,
      expectedSha256
    }
  })

export const unsealSessionShimDirForCleanupEffect = (
  shimDir: string | undefined
): Effect.Effect<void, never, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    if (!shimDir || process.platform === "win32") return
    const fileSys = yield* FileSystem.FileSystem
    const stOpt = yield* fileSys.stat(shimDir).pipe(Effect.option)
    if (
      Option.isSome(stOpt) &&
      stOpt.value.type === "Directory" &&
      (stOpt.value.mode & 0o700) !== 0o700
    ) {
      yield* fileSys.chmod(shimDir, 0o700).pipe(
        Effect.tapError((err) => Effect.sync(() => recordNonFatalError("hostShellShims", err))),
        Effect.orElseSucceed(() => undefined)
      )
    }
  })

export const removeSessionShimDirEffect = (
  shimDir: string | undefined
): Effect.Effect<void, never, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    if (!shimDir) return
    const fileSys = yield* FileSystem.FileSystem
    yield* unsealSessionShimDirForCleanupEffect(shimDir)
    yield* fileSys.remove(shimDir, { recursive: true, force: true }).pipe(
      Effect.tapError((err) => Effect.sync(() => recordNonFatalError("hostShellShims", err))),
      Effect.orElseSucceed(() => undefined)
    )
  })

export const resolveSystemRmPathEffect = (): Effect.Effect<string, never, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fileSys = yield* FileSystem.FileSystem
    for (const candidate of ["/bin/rm", "/usr/bin/rm"]) {
      if (yield* fsExistsInShims(fileSys, candidate)) {
        const realOpt = yield* fileSys.realPath(candidate).pipe(Effect.option)
        return Option.isSome(realOpt) ? realOpt.value : candidate
      }
    }
    return "/bin/rm"
  })

export const buildMktempShimScript = (input: {
  readonly realMktempPath: string
  readonly sessionScopedTmpDir: string
}): string =>
  [
    "#!/bin/sh",
    "# OA_PBD03_SHIM:mktemp",
    `REAL_MKTEMP=${shLiteral(input.realMktempPath)}`,
    `SESSION_TMP=${shLiteral(input.sessionScopedTmpDir)}`,
    "",
    "# On macOS, BSD mktemp without an explicit template ignores $TMPDIR and uses",
    "# _CS_DARWIN_USER_TEMP_DIR (/var/folders/...), which falls outside rm-shim's",
    "# session-scoped temp root. Route template-less invocations into $SESSION_TMP.",
    "_has_template=0",
    "_has_explicit_dir=0",
    "_prefix=tmp",
    "_flag_d=0",
    "_flag_q=0",
    "_flag_u=0",
    "_end_opts=0",
    "_expect_val=''",
    'for _arg in "$@"; do',
    '  if [ -n "$_expect_val" ]; then',
    '    if [ "$_expect_val" = "t" ]; then',
    '      _prefix="$_arg"',
    '    elif [ "$_expect_val" = "p" ]; then',
    '      _has_explicit_dir=1',
    "    fi",
    '    _expect_val=""',
    "    continue",
    "  fi",
    '  if [ "$_end_opts" = "1" ]; then',
    "    _has_template=1",
    "    continue",
    "  fi",
    '  case "$_arg" in',
    '    --) _end_opts=1 ;;',
    '    -p|--tmpdir) _expect_val=p ;;',
    '    -p*|--tmpdir=*) _has_explicit_dir=1 ;;',
    '    -t) _expect_val=t ;;',
    '    -t*) _prefix="${_arg#-t}" ;;',
    '    -d|--directory) _flag_d=1 ;;',
    '    -q|--quiet) _flag_q=1 ;;',
    '    -u|--dry-run) _flag_u=1 ;;',
    '    -dq|-qd) _flag_d=1; _flag_q=1 ;;',
    '    -du|-ud) _flag_d=1; _flag_u=1 ;;',
    '    -qu|-uq) _flag_q=1; _flag_u=1 ;;',
    '    -dqu|-duq|-qdu|-qud|-udq|-uqd) _flag_d=1; _flag_q=1; _flag_u=1 ;;',
    '    -*) _has_explicit_dir=1 ;;',
    '    *) _has_template=1 ;;',
    "  esac",
    "done",
    "",
    'if [ "$_has_template" = "1" ] || [ "$_has_explicit_dir" = "1" ] || [ -n "$_expect_val" ]; then',
    '  exec "$REAL_MKTEMP" "$@"',
    "fi",
    "",
    'mkdir -p "$SESSION_TMP" 2>/dev/null || true',
    '_safe_prefix=$(printf "%s" "$_prefix" | tr -cd "A-Za-z0-9._-")',
    '[ -n "$_safe_prefix" ] || _safe_prefix=tmp',
    'set --',
    '[ "$_flag_d" = "1" ] && set -- "$@" -d',
    '[ "$_flag_q" = "1" ] && set -- "$@" -q',
    '[ "$_flag_u" = "1" ] && set -- "$@" -u',
    'exec "$REAL_MKTEMP" "$@" "$SESSION_TMP/${_safe_prefix}.XXXXXXXXXX"',
    ""
  ].join("\n")

export const materializeSessionShimsEffect = (
  shimDir: string,
  gitScript: string,
  rmScript: string,
  chmodMode: (
    p: string,
    mode: number
  ) => Effect.Effect<void, PlatformError.PlatformError, FileSystem.FileSystem>,
  mktempScript?: string | undefined
): Effect.Effect<
  {
    readonly canonicalShimDir: string
    readonly gitShimPath: string
    readonly rmShimPath: string
    readonly mktempShimPath?: string | undefined
  },
  PlatformError.PlatformError,
  FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function* () {
    const fileSys = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path

    if (yield* fsExistsInShims(fileSys, shimDir)) {
      yield* chmodMode(shimDir, 0o700).pipe(Effect.orElseSucceed(() => undefined))
    } else {
      yield* fileSys.makeDirectory(shimDir, { recursive: true, mode: 0o700 })
    }
    const canonicalShimDir = yield* resolveCanonicalPathForShimsEffect(shimDir)
    const gitShimPath = pathSvc.join(canonicalShimDir, "git")
    const rmShimPath = pathSvc.join(canonicalShimDir, "rm")
    const mktempShimPath =
      mktempScript !== undefined ? pathSvc.join(canonicalShimDir, "mktemp") : undefined

    const writeShimIfChanged = (targetPath: string, content: string) =>
      Effect.gen(function* () {
        const existingOpt = yield* fileSys.readFileString(targetPath).pipe(Effect.option)
        if (Option.isSome(existingOpt) && existingOpt.value === content) {
          yield* chmodMode(targetPath, 0o555)
          return
        }
        const tmpPath = `${targetPath}.tmp.${process.pid}.${crypto.randomBytes(4).toString("hex")}`
        yield* fileSys.writeFileString(tmpPath, content, { mode: 0o555 })
        yield* chmodMode(tmpPath, 0o555)
        yield* fileSys.rename(tmpPath, targetPath)
        yield* chmodMode(targetPath, 0o555)
      })

    yield* writeShimIfChanged(gitShimPath, gitScript)
    yield* writeShimIfChanged(rmShimPath, rmScript)
    if (mktempShimPath !== undefined && mktempScript !== undefined) {
      yield* writeShimIfChanged(mktempShimPath, mktempScript)
    }
    yield* chmodMode(canonicalShimDir, 0o500)

    return {
      canonicalShimDir,
      gitShimPath,
      rmShimPath,
      ...(mktempShimPath !== undefined ? { mktempShimPath } : {})
    }
  })

export const ensureExecutableLauncherScriptEffect = (
  launcherDir: string,
  shellBasename: string,
  chmodMode: (p: string, mode: number) => Effect.Effect<void, PlatformError.PlatformError, FileSystem.FileSystem>
): Effect.Effect<string, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fileSys = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path
    yield* fileSys.makeDirectory(launcherDir, { recursive: true })
    const safeBase = /^[a-z0-9._-]+$/i.test(shellBasename) ? shellBasename : "zsh"
    const launcherPath = pathSvc.join(launcherDir, safeBase)
    const script = [
      "#!/bin/sh",
      'if [ -n "$OA_SANDBOX_PID_FILE" ]; then printf "%s" "$$" > "$OA_SANDBOX_PID_FILE" 2>/dev/null || true; fi',
      'if [ -n "$OA_SANDBOX_ULIMIT_BLOCKS" ]; then ulimit -f "$OA_SANDBOX_ULIMIT_BLOCKS" 2>/dev/null || true; fi',
      'if [ "$OA_SANDBOX_BACKEND" = "macos_seatbelt" ] && [ -n "$OA_SANDBOX_PROFILE" ]; then',
      '  exec "${OA_SANDBOX_EXEC_BIN:-/usr/bin/sandbox-exec}" -f "$OA_SANDBOX_PROFILE" "$OA_SANDBOX_REAL_SHELL" "$@"',
      'elif [ "$OA_SANDBOX_BACKEND" = "linux_bwrap" ] && [ -n "$OA_SANDBOX_BWRAP_RUNNER" ]; then',
      '  exec "$OA_SANDBOX_BWRAP_RUNNER" "$@"',
      "else",
      '  exec "$OA_SANDBOX_REAL_SHELL" "$@"',
      "fi",
      ""
    ].join("\n")

    const existing = yield* fileSys.readFileString(launcherPath).pipe(Effect.option)
    if (Option.isNone(existing) || existing.value !== script) {
      yield* fileSys.writeFileString(launcherPath, script, { mode: 0o755 })
      yield* chmodMode(launcherPath, 0o755)
    }
    return launcherPath
  })

export const buildBwrapLoopbackBridgeScript = (): string =>
  [
    `"use strict";`,
    `const net = require("node:net");`,
    `const { spawn } = require("node:child_process");`,
    `const port = Number(process.argv[2]);`,
    `const sockPath = process.argv[3];`,
    `const shellBin = process.argv[4];`,
    `const shellArgs = process.argv.slice(5);`,
    `const srv = net.createServer((client) => {`,
    `  const upstream = net.createConnection(sockPath);`,
    `  client.pipe(upstream);`,
    `  upstream.pipe(client);`,
    `  client.on("error", () => upstream.destroy());`,
    `  upstream.on("error", () => client.destroy());`,
    `});`,
    `srv.unref();`,
    `srv.listen(port, "127.0.0.1", () => {`,
    `  const child = spawn(shellBin, shellArgs, { stdio: "inherit" });`,
    `  child.on("exit", (code, sig) => {`,
    `    try { srv.close(); } catch {}`,
    `    if (sig) { process.kill(process.pid, sig); } else { process.exit(code ?? 1); }`,
    `  });`,
    `  child.on("error", () => { try { srv.close(); } catch {} process.exit(126); });`,
    `});`,
    `srv.on("error", () => {`,
    `  const child = spawn(shellBin, shellArgs, { stdio: "inherit" });`,
    `  child.on("exit", (code) => process.exit(code ?? 1));`,
    `});`,
    ""
  ].join("\n")

export const buildBwrapInnerLauncherScript = (input: {
  readonly realShell: string
  readonly bridgePort: number
  readonly bridgeSockPath: string
  readonly bridgeScriptPath: string
  readonly pinnedSocatPath: string
}): string =>
  [
    "#!/bin/sh",
    `REAL_SHELL=${shLiteral(input.realShell)}`,
    `BRIDGE_PORT=${shLiteral(String(input.bridgePort))}`,
    `BRIDGE_SOCK=${shLiteral(input.bridgeSockPath)}`,
    `BRIDGE_JS=${shLiteral(input.bridgeScriptPath)}`,
    `PINNED_SOCAT=${shLiteral(input.pinnedSocatPath)}`,
    "/sbin/ip link set lo up 2>/dev/null || /usr/sbin/ip link set lo up 2>/dev/null || /bin/ip link set lo up 2>/dev/null || /sbin/ifconfig lo up 2>/dev/null || true",
    'if command -v node >/dev/null 2>&1; then',
    '  exec node "$BRIDGE_JS" "$BRIDGE_PORT" "$BRIDGE_SOCK" "$REAL_SHELL" "$@"',
    'elif [ -n "$PINNED_SOCAT" ] && [ -x "$PINNED_SOCAT" ]; then',
    '  "$PINNED_SOCAT" "TCP-LISTEN:${BRIDGE_PORT},bind=127.0.0.1,reuseaddr,fork" "UNIX-CONNECT:${BRIDGE_SOCK}" >/dev/null 2>&1 &',
    "  _oa_socat_pid=$!",
    '  trap \'kill "$_oa_socat_pid" 2>/dev/null || true\' EXIT INT TERM',
    '  "$REAL_SHELL" "$@"',
    "  _oa_rc=$?",
    '  kill "$_oa_socat_pid" 2>/dev/null || true',
    '  exit "$_oa_rc"',
    "fi",
    'exec "$REAL_SHELL" "$@"',
    ""
  ].join("\n")
