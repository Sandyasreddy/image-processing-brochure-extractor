# Deploying to the office box

> Full operator's guide — architecture, access, debugging, GPU:
> **[RUNBOOK.md](./RUNBOOK.md)**

Three user-level systemd services on `devbox` (10.0.0.1):

| unit | what it does | port |
|---|---|---|
| `brochure-ui` | Next.js — UI, API, auth | 3200 |
| `brochure-worker` | claims `EXTRACT` jobs | — |
| `brochure-export` | claims `EXPORT` jobs | — |

They are **user** units, not system ones: that box has no passwordless sudo, and
`loginctl enable-linger` already keeps user units running across logout and
reboot. This is the same pattern `cdp-dev.service` already uses there.

## First run

```bash
./deploy/deploy.sh --setup      # creates dirs, installs units, enables linger
```

Then write `~/tLab/brochure/app/.env` **on the box** — it is deliberately never
rsynced, because it holds that box's database URL and its own auth secret:

```
DATABASE_URL=postgresql://brochure:<password>@localhost:5432/brochure_extractor
STORAGE_ROOT=/home/devbox/tLab/brochure/storage
VISION_URL=http://127.0.0.1:8000
VISION_MODEL=qwen2.5vl:7b
BETTER_AUTH_SECRET=<openssl rand -base64 32>
BETTER_AUTH_URL=http://10.0.0.1:3200
SEED_ADMIN_EMAIL=you@example.com
SEED_ADMIN_PASSWORD=<something long>
WORKER_POLL_MS=2000
```

`BETTER_AUTH_URL` must match the URL in the browser, or sign-in fails in a way
that looks like a wrong password.

Then, once:

```bash
ssh devbox 'cd ~/tLab/brochure/app && pnpm seed'
```

Or use `./deploy/finish-setup.sh`, which deploys, creates the admin login and
checks the vision service in one go.

## The vision service is a separate dependency

Full details — setup, benchmarks, operations, and the CPU fault: [VLLM.md](VLLM.md).

vLLM runs on the same box as a **system** service (`vllm.service`, port 8000),
serving `Qwen/Qwen2.5-VL-7B-Instruct-AWQ` under the name `qwen2.5vl:7b`. It is
enabled at boot and takes ~45s to load; until then every classification fails
with `fetch failed`. It holds ~14 GB of the GPU for as long as it runs.

`cpu-offline-bad-cores.service` starts before it and takes CPUs 8–11 offline:
this i9-14900K has degraded boost cores that segfaulted vLLM, pip and Postgres.
Disable that unit only after a BIOS/microcode fix or a CPU replacement.

Ollama is still installed but disabled; `sudo systemctl enable --now ollama`
brings it back (stop vllm first — they share the GPU, and the app's client now
speaks vLLM's OpenAI API, not Ollama's).

## Every deploy after that

```bash
./deploy/deploy.sh
```

Sync → install → **explicit `db:generate`** → `db:deploy` → capped build →
restart. The explicit generate matters: pnpm skips `postinstall` when the
lockfile has not changed, which would otherwise leave a Prisma client that has
never heard of a table the new migration just added.

## The database

`pg-dev` is a Docker container on the box (`postgis/postgis:17-3.5`, published on
`127.0.0.1:5432`). It already hosts `cdp_studio`; this app uses its own
`brochure_extractor` database and `brochure` role.

The role needs `CREATEDB` **only** if you ever run `prisma migrate dev` against
it — that command builds a shadow database. `migrate deploy`, which is what
deploys use, does not.

## Checking on it

```bash
systemctl --user status brochure-worker
tail -f ~/tLab/brochure/logs/worker.log
systemctl --user restart brochure-worker     # safe at any time
```

Restarting a worker mid-batch is safe by design: the interrupted job is marked
failed by `failStale()` at the next boot, and retrying it skips the pages that
already produced figures.
