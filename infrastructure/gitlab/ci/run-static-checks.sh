#!/usr/bin/env bash
set -euo pipefail
[[ "$(uname -s)" == Linux && "$(id -u)" -ne 0 && -O . && -w . && -w "$HOME" && -w "$TMPDIR" ]] ||
  { echo 'Static checks require Linux, a non-root user, and its own writable checkout and temporary paths' >&2; exit 1; }
for command in bash curl find flock git grep gzip node pdfinfo pdftoppm pnpm python3 rsync sed stat tar; do
  command -v "$command" >/dev/null || { printf 'Required verification command is missing: %s\n' "$command" >&2; exit 1; }
done
[[ "$(node -p 'process.versions.node.split(".")[0]')" == 26 && "$(pnpm --version)" == 10.28.0 ]] ||
  { echo 'Verification requires Node 26 and pnpm 10.28.0' >&2; exit 1; }
stat --version | grep -F 'GNU coreutils' >/dev/null
tar --version | grep -F 'GNU tar' >/dev/null
python3 -c 'import sys, tarfile; assert sys.version_info >= (3, 12) and hasattr(tarfile, "data_filter")'
test "$(git rev-parse --is-shallow-repository)" = false
test -z "$(git status --porcelain=v1 --untracked-files=normal)"
pnpm install --frozen-lockfile
node --test scripts/check-requirements.test.mjs scripts/requirements-history.test.mjs scripts/run-api-native.test.mjs \
  infrastructure/gitlab/ci/native-preflight.test.mjs infrastructure/gitlab/ci/stage-static-checkout.test.mjs
pnpm check:requirements
pnpm exec turbo run typecheck lint build --concurrency=1
pnpm --filter @imbc/contracts test
pnpm --filter @imbc/web test
bash infrastructure/azure/test/vm-deploy.test.sh
bash infrastructure/azure/test/setup-github-deploy.test.sh
python3 infrastructure/azure/test/sync-realm.test.py
python3 infrastructure/azure/test/catalog-cutover.test.py
python3 -B -m unittest discover -s infrastructure/technical-requirements
# Fail the job even if the dedicated renderer suite exits zero by skipping its real case.
report="$(mktemp "$TMPDIR/imbc-poppler.XXXXXXXX")"
node --test --test-reporter=tap scripts/technical-requirements-renderer.test.mjs | tee "$report"
grep -Eq '^# pass [1-9][0-9]*$' "$report"
grep -Fxq '# skipped 0' "$report"
grep -Fxq '# todo 0' "$report"
