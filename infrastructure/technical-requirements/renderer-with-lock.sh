#!/bin/sh
# Kubernetes only: all writers use this launcher and the BFF mounts the directory read-only.
set -eu
umask 077
socket=${RENDER_SOCKET:-/run/imbc-renderer/pages.sock}
case "$socket" in
  /*/pages.sock) ;;
  *) echo 'Renderer needs an absolute pages.sock path' >&2; exit 1 ;;
esac
lock=${socket%/*}/.writer.lock
if [ -L "$lock" ] || { [ -e "$lock" ] && [ ! -f "$lock" ]; }; then
  echo 'Renderer writer lock path is unsafe' >&2
  exit 1
fi
# Preserve the open file description across exec; never unlink the lock file.
exec 9>>"$lock"
if ! flock -n 9; then
  echo 'Renderer writer lock is already held or unavailable' >&2
  exit 1
fi
if [ -e "$socket" ] || [ -L "$socket" ]; then
  if [ ! -S "$socket" ] || [ -L "$socket" ]; then
    echo 'Renderer socket path is not a regular Unix socket' >&2
    exit 1
  fi
  rm -- "$socket"
fi
export RENDER_SOCKET="$socket"
exec node "${0%/*}/renderer.mjs" </dev/null >/dev/null 2>&1
