#!/usr/bin/env bash
# Deploy to the office box.
#
#   ./deploy/deploy.sh              # sync, install, migrate, build, restart
#   ./deploy/deploy.sh --no-build   # skip the build (config-only change)
#   ./deploy/deploy.sh --setup      # first run: units, dirs, .env scaffold
#
# The box has no passwordless sudo, so everything here is user-level.
set -euo pipefail

# Two boxes, two shapes. devbox runs user units under a login account;
# tl-wsl runs system units as root under WSL's own systemd, matching the
# cdp-studio services already on that host. SYSTEMCTL carries the difference so
# nothing below has to branch.
HOST="${TL_HOST:-devbox}"
case "$HOST" in
  tl-wsl)
    REMOTE_ROOT="${TL_ROOT:-/opt/brochure}"
    SYSTEMCTL="systemctl"
    URL="http://10.0.0.2:3200"
    ;;
  *)
    REMOTE_ROOT="${TL_ROOT:-\$HOME/tLab/brochure}"
    SYSTEMCTL="systemctl --user"
    URL="http://10.0.0.1:3200"
    ;;
esac
APP_DIR="$REMOTE_ROOT/app"

BUILD=1
SETUP=0
for arg in "$@"; do
  case "$arg" in
    --no-build) BUILD=0 ;;
    --setup) SETUP=1 ;;
    *) echo "unknown option: $arg" >&2; exit 1 ;;
  esac
done

say() { printf '\n\033[1m==> %s\033[0m\n' "$1"; }

say "checking $HOST is reachable"
# `exit` rather than `true`: the Windows box answers in cmd, which has no `true`.
ssh -o ConnectTimeout=10 -o BatchMode=yes "$HOST" exit || {
  echo "cannot reach $HOST — are you on the office LAN or Tailscale?" >&2
  exit 1
}

# The Windows box (tl-local-2) runs it natively as Windows services, QC-only,
# laid out like CDP Studio. A release is the committed tree as a tarball — never
# this working folder — unpacked and built beside the running one, then switched
# to. See deploy/windows/README.md.
if [ "$HOST" = "tl-local-2" ]; then
  if [ -n "$(git status --porcelain)" ]; then
    echo "refusing: uncommitted changes would not be in the release:" >&2
    git status --short >&2
    exit 1
  fi
  WR="F:/tl-local-prod/data-en/brochure-extractor"
  SHA=$(git rev-parse --short HEAD)
  TARBALL="brochure-$SHA.tar"
  say "packing $SHA"
  git archive --format=tar -o "/tmp/$TARBALL" HEAD
  say "uploading"
  scp -q deploy/windows/ops/brochure.ps1 "$HOST:$WR/ops/brochure.ps1"
  scp -q "/tmp/$TARBALL" "$HOST:$WR/tmp/$TARBALL"
  rm -f "/tmp/$TARBALL"
  say "releasing on $HOST"
  ssh "$HOST" "powershell -NoProfile -ExecutionPolicy Bypass -File $WR/ops/brochure.ps1 -Stage release -Tar $WR/tmp/$TARBALL -Commit $SHA"
  exit 0
fi

# The WSL box deploys from git, not from this folder. Two people edit there —
# one on this Mac, one on the box — and copying a working folder over the
# deployed app is what let whoever deployed second wipe the other's work. So:
# commit, push to the shared repo on the box, and let the box deploy main.
if [ "$HOST" = "tl-wsl" ]; then
  if [ -n "$(git status --porcelain)" ]; then
    echo "refusing: uncommitted changes would not reach the box:" >&2
    git status --short >&2
    exit 1
  fi
  say "pushing main to the shared repo"
  # Rejected if someone else pushed first — pull and rebase, then deploy again.
  git push box main || {
    echo "push rejected: the box has commits you don't. git pull --rebase box main, then retry." >&2
    exit 1
  }
  ARGS=""
  [ "$BUILD" = "0" ] && ARGS="--no-build"
  ssh "$HOST" "/opt/brochure/deploy.sh $ARGS"
  exit 0
fi

if [ "$SETUP" = "1" ]; then
  say "first-time setup"
  if [ "$HOST" = "tl-wsl" ]; then
    ssh "$HOST" "mkdir -p $REMOTE_ROOT/app $REMOTE_ROOT/storage $REMOTE_ROOT/logs"
    scp deploy/wsl/*.service "$HOST:/etc/systemd/system/"
    ssh "$HOST" "systemctl daemon-reload"
  else
    ssh "$HOST" "mkdir -p $REMOTE_ROOT/app $REMOTE_ROOT/storage $REMOTE_ROOT/logs ~/.config/systemd/user"
    scp deploy/*.service "$HOST:~/.config/systemd/user/"
    ssh "$HOST" "systemctl daemon-reload && loginctl enable-linger \$USER || true"
  fi
  echo
  echo "Now write $REMOTE_ROOT/app/.env on the box (it is never rsynced):"
  echo "  DATABASE_URL=postgresql://brochure:<password>@localhost:5432/brochure_extractor"
  echo "  STORAGE_ROOT=$REMOTE_ROOT/storage"
  echo "  VISION_URL=http://127.0.0.1:8000"
  echo "  VISION_MODEL=qwen2.5vl:7b"
  echo "  BETTER_AUTH_SECRET=\$(openssl rand -base64 32)"
  echo "  BETTER_AUTH_URL=http://10.0.0.1:3200"
  echo "  SEED_ADMIN_EMAIL=... SEED_ADMIN_PASSWORD=..."
  echo
fi

say "syncing source"
# .env stays on the box: it holds that box's DATABASE_URL and its own auth
# secret, and overwriting it from a laptop breaks sign-in in a confusing way.
# Leading slashes anchor these to the project root. Without them rsync matches
# the name at ANY depth — `--exclude storage` also drops services/storage/,
# which fails the build with a module-not-found that looks nothing like rsync.
rsync -az --delete \
  --exclude /node_modules --exclude /.next --exclude /.git \
  --exclude /.env --exclude /storage --exclude /data \
  --exclude /lib/generated --exclude '*.log' \
  ./ "$HOST:$APP_DIR/"

say "installing dependencies"
ssh "$HOST" "cd $APP_DIR && nice -n 10 ionice -c3 pnpm install --frozen-lockfile"

# pnpm skips postinstall when the lockfile has not moved, which would leave a
# Prisma client that has never heard of a new table. Always generate explicitly.
say "generating the Prisma client"
ssh "$HOST" "cd $APP_DIR && pnpm db:generate"

say "applying migrations"
ssh "$HOST" "cd $APP_DIR && pnpm db:deploy"

if [ "$BUILD" = "1" ]; then
  say "building (capped)"
  # The box has been wedged by unbounded builds before. Nothing runs uncapped.
  # The box has been wedged by unbounded builds before, so nothing runs
  # uncapped. --user has no meaning when systemd is running as root.
  SCOPE="systemd-run --user --scope"
  [ "$HOST" = "tl-wsl" ] && SCOPE="systemd-run --scope"
  ssh "$HOST" "cd $APP_DIR && $SCOPE -q \
    -p MemoryMax=8G -p CPUQuota=600% \
    nice -n 10 ionice -c3 env NODE_OPTIONS=--max-old-space-size=6144 pnpm build"
fi

say "restarting services"
ssh "$HOST" "$SYSTEMCTL daemon-reload && $SYSTEMCTL restart brochure-ui brochure-worker brochure-export"
sleep 3
ssh "$HOST" "$SYSTEMCTL --no-pager is-active brochure-ui brochure-worker brochure-export"

say "done — $URL"
echo "logs:  ssh $HOST 'tail -f $REMOTE_ROOT/logs/worker.log'"
