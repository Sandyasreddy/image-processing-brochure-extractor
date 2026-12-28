#!/usr/bin/env bash
# Finishes setup on the box: deploys the current code, creates the admin login,
# and checks the vision service. Safe to re-run.
set -euo pipefail

HOST="${TL_HOST:-devbox}"
APP="\$HOME/tLab/brochure/app"
EMAIL="${ADMIN_EMAIL:-admin@example.com}"
PASSWORD="${ADMIN_PASSWORD:?set-your-own}"

say() { printf '\n\033[1m==> %s\033[0m\n' "$1"; }

say "deploying"
./deploy/deploy.sh

say "creating $EMAIL"
# Idempotent: an existing account reports ALREADY_EXISTS and is left alone.
ssh "$HOST" "cd $APP && pnpm exec tsx scripts/create-user.mts '$EMAIL' '$PASSWORD' admin" || true

say "checking the vision service"
if ssh "$HOST" 'curl -sf -m 5 http://127.0.0.1:8000/v1/models >/dev/null'; then
  echo "  vllm is up"
else
  cat <<'WARN'
  vllm is NOT answering — every classification will fail with "fetch failed".

  It is a SYSTEM service and takes ~45s to load after a start or reboot. If it
  stays down, check it (needs a password, so run it yourself):

      ssh devbox 'sudo systemctl status vllm; sudo journalctl -u vllm -n 50'
WARN
fi

say "done — http://10.0.0.1:3200"
