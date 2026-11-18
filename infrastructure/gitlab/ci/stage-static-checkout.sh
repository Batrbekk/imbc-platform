#!/usr/bin/env bash
# Copy only the verified Git objects and checked-out source, not the original job checkout/config.
set -euo pipefail
source_checkout="${1:?source Git checkout required}"
release_sha="${2:?exact CI source SHA required}"
work_checkout="${3:?new private checkout required}"
[[ "$release_sha" =~ ^[0-9a-f]{40}$ && ! -e "$work_checkout" && ! -L "$work_checkout" ]] ||
  { echo 'Expected a full source SHA and a new private checkout' >&2; exit 1; }
git_local() {
  env -i PATH="$PATH" HOME=/nonexistent GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_TERMINAL_PROMPT=0 git -c core.hooksPath=/dev/null "$@"
}
[[ "$(git_local -C "$source_checkout" rev-parse HEAD)" == "$release_sha" ]] ||
  { echo 'Source checkout does not match the requested Git SHA' >&2; exit 1; }
[[ "$(git_local -C "$source_checkout" rev-parse --is-shallow-repository)" == false ]] ||
  { echo 'Static verification requires full history (GIT_DEPTH=0)' >&2; exit 1; }
git_local clone --quiet --no-local --no-tags --single-branch --template='' -- "$source_checkout" "$work_checkout"
git_local -C "$work_checkout" remote remove origin
[[ "$(git_local -C "$work_checkout" rev-parse HEAD)" == "$release_sha" &&
   "$(git_local -C "$work_checkout" rev-parse --is-shallow-repository)" == false &&
   -z "$(git_local -C "$work_checkout" status --porcelain=v1 --untracked-files=normal)" ]] ||
  { echo 'Staged source must be the exact clean Git snapshot with history' >&2; exit 1; }
