#!/usr/bin/env bash
# Deploy whatever is on main in the shared repo, on the WSL box itself.
#
#   sudo /opt/brochure/deploy.sh             # pull, install, migrate, build, restart
#   sudo /opt/brochure/deploy.sh --no-build  # config or unit change only
#
# There is one way code reaches /opt/brochure/app: committed, pushed to
# /opt/brochure/repo.git, then this script. Nobody's working folder is ever
# copied over it, so two people editing cannot silently wipe each other — which
# is exactly what the older rsync deploy did to whoever deployed first.
#
# Everything is inside main(), called on the last line. This script lives in the
# checkout it updates, so `git reset` replaces it mid-run; bash reads a script
# as it goes, but a function body is parsed whole before any of it runs.
set -euo pipefail

APP=/opt/brochure/app
UNITS=(brochure-ui brochure-worker brochure-export)

say() { printf '\n\033[1m==> %s\033[0m\n' "$1"; }

main() {
  if [ "$EUID" -ne 0 ]; then
    echo "run with sudo: it installs units and restarts services" >&2
    exit 1
  fi

  local build=1
  for arg in "$@"; do
    case "$arg" in
      --no-build) build=0 ;;
      *) echo "unknown option: $arg" >&2; exit 1 ;;
    esac
  done

  cd "$APP"

  # The deployed copy must match a commit. If someone edited it in place, stop:
  # a reset here would destroy that work without a trace.
  if [ -n "$(git status --porcelain)" ]; then
    echo "refusing: $APP has changes that are not in the repo:" >&2
    git status --short >&2
    echo >&2
    echo "Edit in your own clone, commit and push, then deploy." >&2
    echo "To keep these edits, copy them out first; to discard them: git -C $APP checkout -- ." >&2
    exit 1
  fi

  say "fetching main"
  git fetch -q origin
  local before after
  before=$(git rev-parse --short HEAD)
  after=$(git rev-parse --short origin/main)
  if [ "$before" = "$after" ]; then
    echo "already at $after — redeploying the same commit"
  else
    echo "$before -> $after"
    git log --oneline "$before..origin/main" | sed 's/^/  /'
  fi
  git reset -q --hard origin/main

  say "installing dependencies"
  nice -n 10 ionice -c3 pnpm install --frozen-lockfile

  # pnpm skips postinstall when the lockfile has not moved, which would leave a
  # Prisma client that has never heard of a new column. Always generate.
  say "generating the Prisma client"
  pnpm db:generate

  say "applying migrations"
  pnpm db:deploy

  if [ "$build" = 1 ]; then
    say "building (capped)"
    # Bounded so a build cannot starve CDP Studio, which shares this machine.
    systemd-run --scope -q -p MemoryMax=8G -p CPUQuota=600% \
      nice -n 10 ionice -c3 env NODE_OPTIONS=--max-old-space-size=6144 pnpm build
  fi

  say "installing systemd units"
  local changed=0 vllm_changed=0 unit
  for unit in deploy/wsl/*.service; do
    local name
    name=$(basename "$unit")
    if ! cmp -s "$unit" "/etc/systemd/system/$name"; then
      install -m 0644 "$unit" "/etc/systemd/system/$name"
      echo "  updated $name"
      changed=1
      if [ "$name" = vllm.service ]; then vllm_changed=1; fi
    fi
  done
  # Plain ifs, not `[ ] && cmd`: under set -e a false test at the end of a block
  # can leave a non-zero status behind and abort the deploy halfway.
  if [ "$changed" = 1 ]; then systemctl daemon-reload; else echo "  unchanged"; fi

  # Keep the doc and this script reachable from /opt/brochure itself.
  ln -sfn "$APP/deploy/wsl/README.md" /opt/brochure/README.md
  ln -sfn "$APP/deploy/wsl/deploy-on-box.sh" /opt/brochure/deploy.sh

  say "restarting"
  systemctl restart "${UNITS[@]}"
  # vLLM is left alone unless its own unit changed: a restart drops the model
  # and takes about a minute, and no code deploy needs one.
  if [ "$vllm_changed" = 1 ]; then
    echo "  vllm.service changed — restarting vLLM (about a minute)"
    systemctl restart vllm
  fi
  sleep 4
  systemctl --no-pager is-active "${UNITS[@]}"

  say "done — $(git log --oneline -1) — http://10.0.0.2:3200"
}

main "$@"
exit
