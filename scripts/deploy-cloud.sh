#!/usr/bin/env bash
# Publish the Web viewer served by Caddy on the Ubuntu host. Leave API and hostd running.
# Usage: scripts/deploy-cloud.sh [--rollback RELEASE]
set -euo pipefail
cd "$(dirname "$0")/.."
host=cloud
remote=(ssh -o BatchMode=yes -o ConnectTimeout=12 "$host")
live=/var/www/wuwei
mode=deploy
id=
if [[ $# == 2 && $1 == --rollback && $2 =~ ^[0-9]{8}-[0-9]{6}-[a-zA-Z0-9]{8}$ ]]; then
  mode=rollback
  id=$2
elif (( $# )); then
  echo "Usage: $0 [--rollback RELEASE]" >&2
  exit 2
fi

"${remote[@]}" 'set -eu
  sudo -n true
  systemctl is-active --quiet wuwei.service
  systemctl is-active --quiet wuwei-hostd-direct.service
  test -d /var/www/wuwei/assets && test ! -L /var/www/wuwei
  test -s /var/www/wuwei/index.html
  command -v rsync python3 flock >/dev/null
  curl -fsS --max-time 8 -o /dev/null http://127.0.0.1:4318/'
if [[ $mode == deploy ]]; then
  scratch=$(mktemp -d)
  cleanup() {
    rm -rf -- "$scratch"
    if [[ -n $id ]]; then "${remote[@]}" "rm -rf -- /tmp/wuwei-web-$id" || true; fi
  }
  trap cleanup EXIT
  node viewer/scripts/ui-slop-lint.mjs
  export RUSTUP_TOOLCHAIN=${RUSTUP_TOOLCHAIN:-1.99.1}
  WUWEI_WEB_OUTDIR="$scratch/site" WUWEI_API_ORIGIN='' npm --prefix viewer run build
  (
    cd "$scratch/site"
    for entry in index.html assets/app.js assets/app.css assets/agent-portraits.webp; do
      test -s "$entry"
    done
    find . -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum > ../SHA256SUMS
  )
  stage=$("${remote[@]}" 'mktemp -d /tmp/wuwei-web-$(date +%Y%m%d-%H%M%S)-XXXXXXXX')
  [[ $stage =~ ^/tmp/wuwei-web-([0-9]{8}-[0-9]{6}-[a-zA-Z0-9]{8})$ ]] || exit 1
  id=${BASH_REMATCH[1]}
  # Unchanged PDF resources can be copied locally on the host.
  rsync -rz --checksum --copy-dest="$live" -e 'ssh -o BatchMode=yes' "$scratch/site/" "$host:$stage/site/"
  rsync -r -e 'ssh -o BatchMode=yes' "$scratch/SHA256SUMS" "$host:$stage/"
fi

"${remote[@]}" bash -s -- "$mode" "$id" "$live" <<'REMOTE'
set -euo pipefail
mode=$1 id=$2 live=$3
stage=/tmp/wuwei-web-$id
slot=/var/www/.wuwei-web-$id
exec 9>"$HOME/.local/share/wuwei/web-deploy.lock"
flock -n 9 || { echo 'Another Web deployment is running' >&2; exit 1; }

# Both directories are on the same filesystem. Exchange them in one atomic operation.
swap() {
  sudo -n python3 -I - "$live" "$slot" <<'PY'
import ctypes, os, sys
libc = ctypes.CDLL(None, use_errno=True)
if libc.renameat2(-100, os.fsencode(sys.argv[1]), -100, os.fsencode(sys.argv[2]), 2):
    err = ctypes.get_errno()
    raise OSError(err, os.strerror(err))
PY
}

verify() {
  (cd "$1" && sudo -n -u wuwei-hostd-direct sha256sum --strict --quiet -c -) < "$stage/SHA256SUMS"
}
healthy() {
  systemctl is-active --quiet wuwei.service &&
  systemctl is-active --quiet wuwei-hostd-direct.service &&
  sudo -n -u wuwei-hostd-direct test -r "$live/index.html" &&
  curl -fsS --max-time 8 -o /dev/null http://127.0.0.1:4318/
}

if [[ $mode == deploy ]]; then
  sudo -n mkdir -m 755 "$slot"
  # Preserve lazy-loaded chunks for tabs still running the previous version.
  sudo -n cp -a --reflink=auto "$live/." "$slot/"
  sudo -n rsync -rpt --checksum --chmod=D755,F644 "$stage/site/" "$slot/"
  verify "$slot"
else
  test -d "$slot" && test ! -L "$slot" || { echo 'Unknown rollback release' >&2; exit 1; }
  for file in index.html assets/app.js assets/app.css; do test -s "$slot/$file"; done
fi
swap
if ! healthy || { [[ $mode == deploy ]] && ! verify "$live"; }; then
  swap
  echo 'Validation failed. Restored the previous site.' >&2
  exit 1
fi
printf 'Web %s completed. Backup: %s\n' "$mode" "$slot"
printf 'To undo: scripts/deploy-cloud.sh --rollback %s\n' "$id"
grep -oE 'app\.(js|css)\?v=[a-f0-9]+' "$live/index.html"
REMOTE
