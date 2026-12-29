#!/usr/bin/env bash
# Publish the Linux API before running deploy-cloud.sh for the viewer.
# Only wuwei.service is restarted. Restore a saved API with --rollback ID.
set -euo pipefail
cd "$(dirname "$0")/.."
cloud_ssh() { ssh -o BatchMode=yes -o ConnectTimeout=12 cloud "$@"; }
mode=publish
id=
if [[ $# == 2 && $1 == --rollback && $2 =~ ^[0-9]{8}-[0-9]{6}-[[:alnum:]]{8}$ ]]; then
  id=$2
  mode=rollback
elif (( $# )); then
  echo "Usage: $0 [--rollback ID]" >&2
  exit 2
fi
bin=/home/ubuntu/.local/share/wuwei/bin
cloud_ssh bash -s -- "$bin" <<'CHECK'
set -eu
cd "$1"
test "$(uname -m)" = x86_64
test -x wuwei
test ! -L wuwei
sudo -n true
systemctl is-active --quiet wuwei.service
test "$(readlink /proc/$(systemctl show wuwei.service --value -p MainPID)/exe)" = "$PWD/wuwei"
command -v rsync flock sha256sum >/dev/null
CHECK
digest=none
if [[ $mode == publish ]]; then
  scratch=$(mktemp -d)
  cleanup() {
    rm -rf -- "$scratch"
    if [[ -n $id ]]; then cloud_ssh "rm -f -- $bin/.api-$id" || true; fi
  }
  trap cleanup EXIT
  test "$(go env GOOS)/$(go env GOARCH)" = linux/amd64
  go build -trimpath -o "$scratch/wuwei" .
  digest=$(sha256sum "$scratch/wuwei" | cut -d' ' -f1)
  stage=$(cloud_ssh "cd $bin && mktemp .api-\$(date +%Y%m%d-%H%M%S)-XXXXXXXX")
  [[ $stage =~ ^\.api-([0-9]{8}-[0-9]{6}-[[:alnum:]]{8})$ ]] || exit 1
  id=${BASH_REMATCH[1]}
  rsync -z -e 'ssh -o BatchMode=yes' "$scratch/wuwei" "cloud:$bin/$stage"
fi

cloud_ssh bash -s -- "$bin" "$id" "$mode" "$digest" <<'REMOTE'
set -euo pipefail
cd "$1"
id=$2 mode=$3 digest=$4
exec 9>../api-deploy.lock
flock -n 9 || exit 1
if [[ $mode == publish ]]; then
  candidate=.api-$id
  printf '%s  %s\n' "$digest" "$candidate" | sha256sum --check --strict
  chmod --reference=wuwei "$candidate"
else
  test -x "wuwei.backup-$id"
  candidate=$(mktemp .api-rollback-XXXXXXXX)
  cp -p -- "wuwei.backup-$id" "$candidate"
  id=$(date +%Y%m%d-%H%M%S)-${candidate##*-}
fi
"./$candidate" --version
backup=wuwei.backup-$id
test ! -e "$backup"
ln -- wuwei "$backup"
echo "Saved previous API as $id"
healthy() {
  systemctl is-active --quiet wuwei.service &&
  curl -fsS --max-time 3 -o /dev/null http://127.0.0.1:4318/ &&
  { [[ $mode == rollback ]] || [[ $(curl -sS --max-time 3 -o /dev/null -w '%{http_code}' \
    -H 'Content-Type: application/json' -H 'X-Wuwei-Request: 1' -d '{}' \
    http://127.0.0.1:4318/api/personal/session-images) == 400 ]]; }
}
mv -f -- "$candidate" wuwei
if sudo -n systemctl restart wuwei.service; then
  for ((i=0; i<24; i++)); do
    sleep 1
    if healthy && sleep 1 && healthy; then
      echo "API healthy. Rollback ID $id"
      exit 0
    fi
  done
fi
echo 'API failed health checks. Restoring previous version.' >&2
mv -f -- "$backup" wuwei
sudo -n systemctl restart wuwei.service
exit 1
REMOTE
