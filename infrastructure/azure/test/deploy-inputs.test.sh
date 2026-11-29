#!/usr/bin/env bash
# NFR-11: missing private routing settings must abort before contacting Azure.
set -euo pipefail
repo=$(cd "$(dirname "$0")/../../.." && pwd)
scratch=$(mktemp -d); trap 'rm -rf -- "$scratch"' EXIT
cat > "$scratch/az" <<'STUB'
#!/usr/bin/env bash
touch "$AZ_CALLED"; exit 99
STUB
chmod +x "$scratch/az"
for variable in LOCATION ADMIN_USER SSH_KEY DNS_LABEL; do
  (
    export RG=qa-group VM=qa-vm LOCATION=examplecentral ADMIN_USER=fixtureadmin SSH_KEY="$scratch/test-key" DNS_LABEL=fixture-portal AZ_CALLED="$scratch/called" PATH="$scratch:$PATH"
    unset "$variable"
    if bash "$repo/infrastructure/azure/deploy.sh" up > "$scratch/result" 2>&1; then exit 1; fi
    grep -Fq "$variable" "$scratch/result" && [[ ! -e "$AZ_CALLED" ]] || { echo "Missing $variable guard failed" >&2; exit 1; }
  )
done
echo 'NFR-11: missing deployment inputs refused before cloud access'

python3 "$repo/infrastructure/azure/test/deploy-workflow-compat.test.py"
