#!/usr/bin/env bash
# Installs the Quota layout and mods into a herdr-app home, or removes what it
# installed.
#
#   scripts/install.sh install     copy quota-* mods and layouts/quota.json
#   scripts/install.sh uninstall   remove exactly what install recorded
#   scripts/install.sh status      show what is installed where
#
# Environment:
#   HERDR_APP_HOME            herdr-app home (default ~/.config/herdr-app)
#   QUOTA_CLI_BIN             explicit path to quota-cli binary
#   HERDR_APP_QUOTA_STATE_DIR directory storing install manifest
#                             (default ~/.config/herdr-app-quota)
set -euo pipefail

windows=0
case "${OSTYPE:-}" in
  msys*) windows=1 ;;
  cygwin*)
    if ! sysname="$(MSYSTEM=MSYS /usr/bin/uname -s)" || [[ "$sysname" != MSYS_NT-* ]]; then
      echo "herdr-app-quota: Cygwin is unsupported; use Git Bash (Git for Windows)" >&2
      exit 1
    fi
    windows=1
    ;;
esac

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
app_home="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
state_dir="${HERDR_APP_QUOTA_STATE_DIR:-$HOME/.config/herdr-app-quota}"
manifest="$state_dir/install.manifest"

die() { echo "herdr-app-quota: $*" >&2; exit 1; }
say() { echo "herdr-app-quota: $*"; }
recorded() { [[ -f "$manifest" ]] && grep -qxF "$1" "$manifest"; }

targets=()
staged=()
backups=()
states=()
target_count=0

stage_target() {
  local dst="$1" tmp="$1.tmp.$$" prev="$1.prev.$$"
  if [[ -e "$tmp" || -L "$tmp" || -e "$prev" || -L "$prev" ]]; then
    echo "herdr-app-quota: staging or backup path already exists for $dst" >&2
    return 1
  fi
  targets[target_count]="$dst"
  staged[target_count]="$tmp"
  backups[target_count]="$prev"
  states[target_count]=0
  target_count=$((target_count + 1))
}

install_failed() {
  local status=$?
  [[ $# -gt 0 ]] && status=$1
  trap - ERR
  set +e
  local i path prev state
  i=$((target_count - 1))
  while [[ $i -ge 0 ]]; do
    path="${targets[$i]}"
    prev="${backups[$i]}"
    state="${states[$i]}"
    case "$state" in
      1)
        if rm -rf "$path" && { mv "$prev" "$path" || cp -Rp "$prev" "$path"; }; then
          if [[ -e "$prev" || -L "$prev" ]]; then
            rm -rf "$prev" || echo "herdr-app-quota: restored $path; backup remains at $prev" >&2
          fi
        else
          echo "herdr-app-quota: could not restore $path; previous install remains at $prev" >&2
        fi
        ;;
      2) rm -rf "$path" || echo "herdr-app-quota: could not remove $path" >&2 ;;
    esac
    rm -rf "${staged[$i]}" || echo "herdr-app-quota: could not remove staging path ${staged[$i]}" >&2
    i=$((i - 1))
  done
  rm -f "$manifest.new" || echo "herdr-app-quota: could not remove $manifest.new" >&2
  exit "$status"
}

publish_staged() {
  local i=0 path prev
  while [[ $i -lt $target_count ]]; do
    path="${targets[$i]}"
    prev="${backups[$i]}"
    if [[ -e "$path" || -L "$path" ]]; then
      if [[ -d "${staged[$i]}" || -d "$path" ]]; then
        mv "$path" "$prev"
      elif ! cp -Rp "$path" "$prev"; then
        rm -rf "$prev" || echo "herdr-app-quota: could not remove incomplete backup $prev" >&2
        return 1
      fi
      states[i]=1
    else
      states[i]=2
    fi
    mv -f "${staged[$i]}" "$path"
    i=$((i + 1))
  done
}

discard_backups() {
  local i=0 prev
  while [[ $i -lt $target_count ]]; do
    prev="${backups[$i]}"
    if [[ -e "$prev" || -L "$prev" ]]; then
      rm -rf "$prev" || echo "herdr-app-quota: installed successfully; old backup remains at $prev" >&2
    fi
    i=$((i + 1))
  done
}

sources() {
  local d f
  for d in "$repo"/mods/*/; do echo "mods/$(basename "$d")"; done
  for f in "$repo"/layouts/*.json; do echo "layouts/$(basename "$f")"; done
}

shipped() {
  [[ -f "$app_home/installed.json" ]] && grep -q "\"$1\"" "$app_home/installed.json"
}

json_string() {
  local s="$1"
  s="${s//\\/\\\\}"; s="${s//\"/\\\"}"
  s="${s//$'\n'/\\n}"; s="${s//$'\r'/\\r}"; s="${s//$'\t'/\\t}"
  printf '"%s"' "$s"
}

native_path() {
  if [[ $windows -eq 1 ]] && command -v cygpath >/dev/null; then
    cygpath -m "$1"
  else
    printf '%s' "$1"
  fi
}

detect_quota_cli() {
  if [[ -n "${QUOTA_CLI_BIN:-}" ]]; then
    if [[ -x "$QUOTA_CLI_BIN" ]]; then
      printf '%s' "$QUOTA_CLI_BIN"
      return 0
    fi
    say "warning: QUOTA_CLI_BIN=$QUOTA_CLI_BIN is not executable"
    return 1
  fi

  local found=""
  if found="$(command -v quota-cli 2>/dev/null)" && [[ -n "$found" ]]; then
    printf '%s' "$found"
    return 0
  fi

  local exe="quota-cli"
  [[ $windows -eq 1 ]] && exe="quota-cli.exe"
  local candidate
  for candidate in "$HOME/.local/bin/$exe" "$HOME/.cargo/bin/$exe"; do
    if [[ -x "$candidate" ]]; then
      printf '%s' "$candidate"
      return 0
    fi
  done
  return 1
}

CAPTURED_ENV_VARS=(
  http_proxy https_proxy all_proxy no_proxy
  HTTP_PROXY HTTPS_PROXY ALL_PROXY NO_PROXY
  CODEX_HOME KIMI_CODE_HOME KIMI_CODE_BASE_URL GROK_HOME
)

has_captured_env() {
  local name
  for name in "${CAPTURED_ENV_VARS[@]}"; do
    if [[ -n "${!name:-}" ]]; then
      return 0
    fi
  done
  return 1
}

write_local_json() {
  local dir="$1" bin="$2"
  local first=1 name first_env=1
  {
    printf '{\n'
    if [[ -n "$bin" ]]; then
      printf '  "binary": %s' "$(json_string "$(native_path "$bin")")"
      first=0
    fi
    if has_captured_env; then
      [[ $first -eq 0 ]] && printf ',\n'
      printf '  "env": {\n'
      for name in "${CAPTURED_ENV_VARS[@]}"; do
        if [[ -n "${!name:-}" ]]; then
          [[ $first_env -eq 0 ]] && printf ',\n'
          printf '    %s: %s' "$(json_string "$name")" "$(json_string "${!name}")"
          first_env=0
        fi
      done
      printf '\n  }'
    fi
    printf '\n}\n'
  } > "$dir/local.json"
}

preflight() {
  [[ -d "$app_home" ]] || die "no herdr-app home at $app_home (start herdr-app once, or set HERDR_APP_HOME)"
  command -v herdr-app >/dev/null || die "herdr-app is not on PATH"
  local rel name clash=0
  while IFS= read -r rel; do
    name="$(basename "$rel" .json)"
    [[ "$name" == quota* ]] || die "refusing to install $rel: only quota* names are allowed"
    if shipped "$name" || shipped "layout:$name"; then
      echo "  $rel: herdr-app ships this name" >&2; clash=1
    elif [[ ( -e "$app_home/$rel" || -L "$app_home/$rel" ) ]] && ! recorded "$app_home/$rel"; then
      echo "  $app_home/$rel exists and was not installed by this script" >&2; clash=1
    fi
  done < <(sources)
  [[ $clash -eq 0 ]] || die "name clash, nothing was changed"
}

stage_app() {
  local quota_bin="$1"
  local rel src dst tmp
  while IFS= read -r rel; do
    src="$repo/$rel"; dst="$app_home/$rel"
    tmp="$dst.tmp.$$"
    stage_target "$dst"
    mkdir -p "$(dirname "$dst")"
    if [[ -d "$src" ]]; then
      mkdir -p "$tmp"
      cp -R "$src/." "$tmp/"
      find "$tmp" -type f \( -name gpui-kit.d.ts -o -name jsconfig.json -o -name '*.test.js' \) -delete
      if [[ "$rel" == "mods/quota-panel" ]] && { [[ -n "$quota_bin" ]] || has_captured_env; }; then
        write_local_json "$tmp" "$quota_bin"
      fi
    else
      cp "$src" "$tmp"
    fi
    echo "$dst" >> "$manifest.new"
  done < <(sources)
}

check_mods() {
  local d failed=0
  for d in "$repo"/mods/*/; do
    herdr-app check "$app_home/mods/$(basename "$d")" || failed=1
  done
  return $failed
}

remove_recorded() {
  local path
  [[ -f "$manifest" ]] || return 0
  while IFS= read -r path; do
    case "$path" in
      "$app_home"/mods/quota-*|"$app_home"/layouts/quota.json) rm -rf "$path" ;;
      *) echo "  skipping unexpected manifest entry $path" >&2 ;;
    esac
  done < "$manifest"
  rm -f "$manifest"
}

leave_layout() {
  if [[ -S "$app_home/herdr-app.sock" ]] && HERDR_APP_HOME="$app_home" herdr-app status 2>/dev/null | grep -q '"layout": "quota"'; then
    HERDR_APP_HOME="$app_home" herdr-app "do" layout.switch '{"name":"main"}' >/dev/null || true
  fi
}

cmd_install() {
  preflight
  local quota_bin=""
  if quota_bin="$(detect_quota_cli)"; then
    say "detected quota-cli at $quota_bin"
  else
    say "warning: quota-cli not found on PATH, ~/.local/bin, or ~/.cargo/bin."
    say "         Install it with: cargo install quota-cli"
    quota_bin=""
  fi

  mkdir -p "$state_dir"
  rm -f "$manifest.new"
  targets=()
  staged=()
  backups=()
  states=()
  target_count=0
  set -E
  trap install_failed ERR
  : > "$manifest.new"
  stage_app "$quota_bin"
  publish_staged
  if ! check_mods; then
    say "herdr-app check failed; rolling back this attempt"
    leave_layout || true
    install_failed 1
  fi
  mv -f "$manifest.new" "$manifest"
  trap - ERR
  set +E
  discard_backups
  say "installed (recorded in $manifest):"
  sed 's/^/  /' "$manifest"
  say "switch to it: herdr-app do layout.switch '{\"name\":\"quota\"}'"
  say "back to stock: herdr-app do layout.switch '{\"name\":\"main\"}'"
}

cmd_uninstall() {
  [[ -f "$manifest" ]] || die "nothing recorded in $manifest"
  leave_layout
  remove_recorded
  say "removed installed Quota layout and mods."
}

cmd_status() {
  echo "herdr-app home: $app_home"
  echo "state dir:      $state_dir"
  local quota_bin=""
  if quota_bin="$(detect_quota_cli)"; then
    echo "quota-cli:      $quota_bin"
  else
    echo "quota-cli:      not found"
  fi
  if [[ -f "$manifest" ]]; then
    echo "installed:"
    sed 's/^/  /' "$manifest"
  else
    echo "installed:      nothing"
  fi
}

case "${1:-}" in
  install) cmd_install ;;
  uninstall) cmd_uninstall ;;
  status) cmd_status ;;
  *) echo "usage: $0 install|uninstall|status" >&2; exit 2 ;;
esac
