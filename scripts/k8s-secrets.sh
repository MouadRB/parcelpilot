#!/usr/bin/env bash
# Creates k8s/overlays/<overlay>/secrets.env (git-ignored) with random values, once per
# environment. The overlay's secretGenerator turns it into the `app-secrets` Secret.
#   ./scripts/k8s-secrets.sh kind|eks
set -euo pipefail
cd "$(dirname "$0")/.."
OVERLAY=${1:?usage: $0 kind|eks}
FILE="k8s/overlays/$OVERLAY/secrets.env"
[[ -d "k8s/overlays/$OVERLAY" ]] || { echo "unknown overlay $OVERLAY" >&2; exit 1; }
if [[ -f "$FILE" ]]; then echo "   $FILE already exists (kept)"; exit 0; fi

hex() { openssl rand -hex "$1"; }
umask 077
cat >"$FILE" <<SECRETS
POSTGRES_PASSWORD=$(hex 16)
RABBITMQ_PASSWORD=$(hex 16)
JWT_SECRET=$(hex 32)
INTERNAL_API_KEY=$(hex 24)
ADMIN_PASSWORD=Pp$(hex 8)9a
STAFF_PASSWORD=Pp$(hex 8)9a
SECRETS
echo "   generated $FILE (admin/staff passwords are in this file)"
