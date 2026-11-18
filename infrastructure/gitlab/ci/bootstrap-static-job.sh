#!/usr/bin/env bash
# Root performs the ephemeral checkout and ownership setup. It never runs product tests.
set -euo pipefail
[[ "$(uname -s)" == Linux && "$(id -u)" -eq 0 ]] ||
  { echo 'The isolated Alpine verifier must begin with its normal container root setup' >&2; exit 1; }
work="$(mktemp -d /tmp/imbc-static-ci.XXXXXXXX)"
trap 'rm -rf -- "$work"' EXIT
uid="$(id -u node)"
gid="$(id -g node)"
[[ "$uid" -gt 0 && "$gid" -gt 0 ]] || { echo 'Verification identity must be unprivileged' >&2; exit 1; }
bash "${CI_PROJECT_DIR:?}/infrastructure/gitlab/ci/stage-static-checkout.sh" "$CI_PROJECT_DIR" "${CI_COMMIT_SHA:?}" "$work/source"
install -d -m 0700 "$work/home" "$work/tmp"
chown -hR "$uid:$gid" -- "$work"
cd -- "$work/source"
setpriv --reuid "$uid" --regid "$gid" --clear-groups --no-new-privs \
  env -i PATH=/usr/local/bin:/usr/bin:/bin HOME="$work/home" TMPDIR="$work/tmp" CI=true \
    TURBO_TELEMETRY_DISABLED=1 LANG=C.UTF-8 bash infrastructure/gitlab/ci/run-static-checks.sh
