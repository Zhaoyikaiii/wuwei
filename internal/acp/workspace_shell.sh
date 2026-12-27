
set -eu
wuwei_mask=$(umask)
umask 077
wuwei_bin=$(mktemp -d "${TMPDIR:-/tmp}/wuwei-cli.XXXXXXXX")
trap 'rm -f "$wuwei_bin"/codex "$wuwei_bin"/claude "$wuwei_bin"/agy "$wuwei_bin"/wuwei_cli.py "$wuwei_bin"/bashrc "$wuwei_bin"/.zshrc; rmdir "$wuwei_bin" 2>/dev/null || :' EXIT
printf '%s' "${WUWEI_CLI_SOURCE:-}" > "$wuwei_bin/wuwei_cli.py"
unset WUWEI_CLI_SOURCE
for tool in codex claude agy; do
 cat > "$wuwei_bin/$tool" <<'WUWEI_TOOL'
#!/bin/sh
tool=${0##*/}
if [ -n "${WUWEI_CLI_HOSTD:-}" ]; then
 exec "$WUWEI_CLI_HOSTD" launch --agent "$tool" -- "$@"
fi
if [ "${WUWEI_HOSTD_DISABLE:-}" != "1" ] && [ -n "${HOME:-}" ] && [ -x "$HOME/.local/bin/wuwei-hostd" ]; then
 exec "$HOME/.local/bin/wuwei-hostd" launch --agent "$tool" -- "$@"
fi
exec python3 -I "${0%/*}/wuwei_cli.py" "$tool" "" "$@"
WUWEI_TOOL
 chmod 700 "$wuwei_bin/$tool"
done
export WUWEI_CLI_BIN="$wuwei_bin"
export PATH="$wuwei_bin:$PATH"
umask "$wuwei_mask"
mode=$1
shift
case "$mode" in
 agent)
  if [ "${WUWEI_HOSTD_DISABLE:-}" != "1" ] && [ -n "${HOME:-}" ] && [ -x "$HOME/.local/bin/wuwei-hostd" ]; then
   tool=$1
   target=$2
   shift 2
   # Keep the outer shell's EXIT trap to clean up the temporary launchers.
   if [ "$target" = "$tool" ]; then
    (exec "$HOME/.local/bin/wuwei-hostd" launch --agent "$tool" -- "$@")
   else
    (exec "$HOME/.local/bin/wuwei-hostd" launch --agent "$tool" --target "$target" -- "$@")
   fi
  else
   python3 -I "$wuwei_bin/wuwei_cli.py" "$@"
  fi ;;
 line) "${SHELL:-/bin/sh}" -c "$1" ;;
 shell)
  if [ "$#" -eq 0 ]; then set -- "${SHELL:-/bin/sh}"; fi
  if [ "$#" -eq 1 ]; then
   case "${1##*/}" in
    bash)
     cat > "$wuwei_bin/bashrc" <<'WUWEI_RC'
if [ -f ~/.bashrc ]; then . ~/.bashrc; fi
export PATH="$WUWEI_CLI_BIN:$PATH"
WUWEI_RC
     set -- "$1" --rcfile "$wuwei_bin/bashrc" -i ;;
    zsh)
     export WUWEI_ZDOTDIR="${ZDOTDIR:-$HOME}"
     cat > "$wuwei_bin/.zshrc" <<'WUWEI_RC'
export ZDOTDIR="$WUWEI_ZDOTDIR"
if [ -f "$ZDOTDIR/.zshrc" ]; then . "$ZDOTDIR/.zshrc"; fi
export PATH="$WUWEI_CLI_BIN:$PATH"
WUWEI_RC
     export ZDOTDIR="$wuwei_bin" ;;
   esac
  fi
  "$@" ;;
esac
