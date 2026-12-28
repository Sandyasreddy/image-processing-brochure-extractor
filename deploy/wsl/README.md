# Brochure Extractor — on this machine

You are on **tl-wsl**: Ubuntu 24.04 inside WSL on the Windows box `tl-local-2`
(10.0.0.2). This file is `/opt/brochure/README.md`.

- **App:** http://10.0.0.2:3200 · sign in `admin@example.com` / `<set-your-own>`
- **GPU:** RTX 4090, 24 GB · NVIDIA driver 617.42 · CUDA 13.4

Read these two as well, in this order:

1. **This file** — where things are and how to change them on this box.
2. **`/opt/brochure/app/CLAUDE.md`** — the engineering rules for the code itself:
   folder layout, how a service is written, what must never be done and why.
   It is short on purpose and every rule in it was learned the hard way.
3. `/opt/brochure/app/deploy/RUNBOOK.md` — the architecture in depth, and
   gotchas that have already cost real time.

If you use Claude Code, open it **in your clone** (below), not in
`/opt/brochure/app`. It reads `CLAUDE.md` from the folder it starts in, so it
will follow the same rules automatically.

---

## Where everything is

```
/opt/brochure/
├── README.md      this file (a link into the repo)
├── deploy.sh      deploys main — run with sudo
├── repo.git/      THE source of truth. Push here. Never edit inside it.
├── app/           what is running. A checkout of repo.git. Do not edit.
├── storage/       PDFs, page renders, crops, export zips
├── logs/          ui.log · worker.log · export.log · vllm.log
└── pyenv/bg/      python for background removal

/opt/vllm/
├── venv/          vLLM 0.31
└── hf/            the Qwen model weights

/etc/systemd/system/  brochure-ui · brochure-worker · brochure-export · vllm
```

`app/.env` exists only here and is never in git. It holds this machine's
database password and auth secret. Do not commit it, do not copy it elsewhere.

---

## How to change the code

There is **one** way code reaches the running app:

```
your clone  ──commit──►  push to repo.git  ──►  sudo /opt/brochure/deploy.sh
```

Nobody's working folder is ever copied over the running app. That is the whole
point: two people edit this code — you here, and REDACTED on his Mac — and
both push to the same `repo.git`. Deploying always takes what is committed on
`main`, so neither of you can wipe the other's work.

### First time only

```bash
git clone /opt/brochure/repo.git ~/broucher-extractor
cd ~/broucher-extractor
git config user.name  "Sandhya"
git config user.email "you@example.com"
pnpm install
```

To run it locally while you work, you also need a `.env` — copy the shape from
`.env.example`. Point it at a **separate** database, not `brochure_extractor`:
that one is live.

### Every change

```bash
cd ~/broucher-extractor
git pull --rebase                 # pick up anything pushed since last time
# ...edit...
pnpm typecheck                    # must exit 0 — CLAUDE.md rule 5
git add -A && git commit -m "What changed and why"
git push
sudo /opt/brochure/deploy.sh      # pull, install, migrate, build, restart
```

`deploy.sh --no-build` skips the build, for a change to a unit file or config.

### What deploy.sh protects you from

- **It refuses if `/opt/brochure/app` has been edited directly.** It will not
  overwrite work it cannot see in git. It tells you how to recover it.
- **Pushes that would overwrite history are rejected** (`denyNonFastForwards`).
  If `git push` fails, someone pushed first: `git pull --rebase`, then push again.
- **vLLM is not restarted on a normal deploy** — that drops the model for about
  a minute. It restarts only when `deploy/wsl/vllm.service` itself changed.
- **Database migrations run every deploy.** A schema change needs a committed
  migration in `prisma/migrations/`; never edit one that has already been applied.

### Don't

- **Don't edit files in `/opt/brochure/app`.** Deploy will refuse, and if you
  force it the edit is gone.
- **Don't `git push --force`.** It is blocked; don't work around it.
- **Don't commit `.env`**, `node_modules`, `storage/` or `data/` — `.gitignore`
  already excludes them.
- **Don't restart vLLM casually.** It takes a minute and every classification in
  flight fails meanwhile.

---

## Running it

You have sudo, without a password.

```bash
# status of everything
systemctl status brochure-ui brochure-worker brochure-export vllm --no-pager

# restart one
sudo systemctl restart brochure-worker

# logs
tail -f /opt/brochure/logs/worker.log     # extraction
tail -f /opt/brochure/logs/ui.log         # web + API
tail -f /opt/brochure/logs/export.log     # zips, zip upload, amenities
tail -f /opt/brochure/logs/vllm.log       # the model
journalctl -u brochure-worker -f          # systemd's own view
```

The three app services wait for Postgres before starting, so after a reboot
they come up on their own once the database is ready.

### The database

Postgres runs in the `spatial_db` Docker container — shared with CDP Studio, so
**stay inside `brochure_extractor`**.

```bash
docker exec -it spatial_db psql -U brochure -d brochure_extractor
```

```sql
-- what is the queue doing
SELECT kind, status, count(*) FROM job
 WHERE created_at > now() - interval '1 day' GROUP BY 1, 2;

-- why did something fail
SELECT b.original_name, j.error FROM job j JOIN brochure b ON b.id = j.brochure_id
 WHERE j.status = 'FAILED' ORDER BY j.created_at DESC LIMIT 10;

-- where the work stands
SELECT status, category, count(*) FROM figure GROUP BY 1, 2 ORDER BY 3 DESC;
```

### The model

```bash
curl -s http://127.0.0.1:8000/v1/models          # is it serving?
/usr/lib/wsl/lib/nvidia-smi                       # GPU (not on PATH in WSL)
```

Healthy and idle looks like ~14 GB of 24 GB used and 0 % utilisation — that is
the model resident, not a leak. `--max-logprobs 20` in `vllm.service` is
load-bearing: confidence is read from the logprob of the category token, and
without it every figure falls back to a useless constant 0.95.

---

## When something is wrong

**Nothing is being classified.** Check in this order: is `vllm` active and
does `curl …/v1/models` answer; then the error in `worker.log`. Figures that
failed while vLLM was down keep no category — re-classify just those with:

```bash
cd /opt/brochure/app
sudo pnpm exec tsx --env-file-if-exists=.env scripts/reclassify-failed.mts --dry   # preview
sudo pnpm exec tsx --env-file-if-exists=.env scripts/reclassify-failed.mts
```

**A brochure shows everything dropped.** Probably a "Drop all". *Restore
dropped* on its Dropped tab brings back what a person dropped, to review.

**The box rebooted overnight.** Windows Update does this on its own. Everything
is enabled at boot and comes back; check with `systemctl status` above.

**`nvidia-smi` segfaults inside WSL.** The Windows driver changed under a
running WSL. A Windows reboot fixes it.

---

## Decisions already made — ask before changing

- **Master plans are held for review** when reprocessed (`REPROCESS_HOLD` in
  `services/jobs/reclassify.ts`). Brochures repeat a small "site key plan" on
  every floor-plan page; whether those count as master plans is still open.
- **A person's keep / drop is never overwritten** by any reprocess. That line is
  `reviewedById`. Do not add a path that changes a human decision.
- **Only master plans, floor plans and gallery are ever exported.**
  `KEEP_CATEGORIES` enforces it before any setting is read.
