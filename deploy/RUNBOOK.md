# Brochure Extractor — operator's runbook

Everything needed to change the code, deploy it, read the logs, and keep the GPU
healthy. Written for someone who has never touched this box.

- **App:** http://10.0.0.1:3200 (office LAN or Tailscale only — not public)
- **Box:** `devbox` → `10.0.0.1`, user `devbox`, hostname `REDACTED-HOST`
- **Sign in:** `admin@example.com` / `<set-your-own>`
- **Hardware:** i9-14900K (28 threads, cores 8–11 offlined), 61 GB RAM, RTX 4080 SUPER 16 GB

---

## 1. What it does

Point it at real-estate brochure PDFs. It renders each page, finds figure
regions, asks a vision model what each one is, and sorts them into
`master_plan` / `floor_plan` / `gallery`. Anything uncertain goes to a review
queue where a human keeps, drops, or re-crops it. Then it exports a zip.

### The one principle everything follows

> **Decide on the reduced-resolution copy. Operate on the full-resolution original.**

```
page render at native DPI ─────────────────────────┐   THE MAIN THING
  (mupdf)                                          │   never downscaled
       ├─► letterbox 1024² → DocLayout-YOLO ───────┤
       │                     boxes, normalised 0..1│
       └─► sharp.extract(box × fullW/H) ───────────┘
                    │
                    ▼
        full-resolution PNG crop  ── stored, exported
                    │
                    └─► resized to exactly 1000px → qwen2.5-VL ── DECIDE
```

Two rules fall out of this and both are load-bearing:

- **Boxes cross every module boundary normalised 0..1**, never in pixels. Pixels
  are built at the point of use from the dimensions of the image being cut. A
  scale bug then cannot survive a refactor.
- **A downscaled image is never delivered.** The reduced copy exists to be
  looked at by a model, not shipped.

---

## 2. Architecture

### Three processes, one database, one storage root

```
                    ┌──────────────────────────────────────────────┐
   browser ────────►│  brochure-ui        :3200                    │
                    │  Next.js 16 — pages, API routes, Better Auth │
                    └───────────────┬──────────────────────────────┘
                                    │ writes job rows
                                    ▼
      ┌──────────────────────────────────────────────────────────┐
      │   Postgres 17   (docker: pg-dev, 127.0.0.1:5432)         │
      │   the ONLY thing the three processes share               │
      │   job · brochure · figure · export · project · settings  │
      └───┬──────────────────────────────────────────┬───────────┘
          │ claim EXTRACT                            │ claim EXPORT / INGEST
          ▼                                          ▼
 ┌──────────────────────┐                  ┌────────────────────────┐
 │  brochure-worker     │                  │  brochure-export       │
 │  render → detect →   │                  │  builds media.zip      │
 │  crop → classify     │                  │  walks uploaded zips   │
 └────┬──────────┬──────┘                  └───────────┬────────────┘
      │          │                                     │
      │ CPU      │ HTTP                                │
      ▼          ▼                                     ▼
  onnxruntime   vLLM :8000                    ~/tLab/brochure/storage
  DocLayout-    Qwen2.5-VL-7B-AWQ             (23 GB — PDFs, crops, zips)
  YOLO (CPU)    on the RTX 4080 SUPER
```

**Nothing routes between the processes except rows in Postgres.** No Redis, no
broker, no in-process singletons. That is why any of them can be restarted at
any moment without coordinating.

### Inside one extraction

```
claim job ──► for each page:
                render page (mupdf, native DPI)
                     │
                detect figures (DocLayout-YOLO, ONNX, CPU)
                     │         └─ nothing found? emit the whole page as one
                     │            figure — many brochure pages ARE one image
                crop each box at full resolution (sharp)
                     │
                resize a copy to exactly 1000px
                     │
                classify (vLLM) ──► category + confidence from logprobs
                     │
                decide() ──► approved | needs_review | discarded
                     │
                write figure rows + heartbeat progress
```

Page N+1 renders while page N's figures are being classified — the vision step
dominates wall-clock about 5:1, so one page of lookahead hides the rest.

### Why the queue is safe with more than one worker

Three rules in `services/jobs/queue.ts`, each because the obvious alternative
breaks:

1. **Claiming is one `UPDATE ... FOR UPDATE SKIP LOCKED`.** Two workers polling
   at the same instant cannot take the same job.
2. **Every transition is conditional on the state it leaves.** A job cancelled
   mid-flight can never be resurrected as `DONE` by the worker still running it.
3. **The heartbeat is also the cancel channel** — one statement writes liveness
   and reads the current status back. No second mechanism to keep in sync.

Plus a partial unique index, so two requests arriving together cannot both queue
work for the same brochure:

```sql
CREATE UNIQUE INDEX job_one_active_per_brochure ON job (brochure_id)
  WHERE status IN ('QUEUED','RUNNING','CANCEL_REQUESTED') AND kind = 'EXTRACT';
```

A duplicate INSERT is *refused by the database*. Catching that and treating it
as "already queued" is the design, not an error.

---

## 3. Getting access

Two ways in. **Option A** is one file and thirty seconds. **Option B** costs one
extra message and lets you remove one person without locking out everyone else.

### Option A — use the shared key

Whoever already has access sends you one file:

```
~/.ssh/tl-local
```

That is the private key. Save it at the same path on your own machine, then:

```bash
chmod 600 ~/.ssh/tl-local
```

Add this to your `~/.ssh/config`:

```
Host devbox
  HostName 10.0.0.1
  User devbox
  IdentityFile ~/.ssh/tl-local
  IdentitiesOnly yes
  AddKeysToAgent yes
  UseKeychain yes          # macOS only
```

Test it: `ssh devbox true` should return silently.

Ignore the `.pub` file — it is already on the box and grants nothing on its own.

Send the file itself. Do not paste a private key into Slack, email or a ticket.

**The cost of this option:** everyone holds the same key, so removing one person
means generating a new key, replacing `authorized_keys`, and redistributing to
everybody who is left.

### Option B — your own key (preferred for more than one or two people)

The public key travels **to** the box, never between people. You keep your
private key; nobody else ever sees it.

**On your laptop:**

```bash
ssh-keygen -t ed25519 -C "you@example.com" -f ~/.ssh/tl-local
cat ~/.ssh/tl-local.pub          # send this line to whoever holds the box
```

**Someone who already has access appends it:**

```bash
ssh devbox 'cat >> ~/.ssh/authorized_keys' < their-key.pub
```

Then the same `~/.ssh/config` block as Option A, and the same test.

**To revoke someone:** delete their line from `~/.ssh/authorized_keys`. Everyone
else keeps working. That is the whole reason for per-person keys.

### Either way, you are `devbox`

`authorized_keys` belongs to that one Linux account and can hold any number of
keys — all of them log in as `devbox`. So the logs cannot tell you who did
what, whichever option you pick. Separate accounts would fix that and need sudo,
which this box does not give out.

You must be on the **office LAN or Tailscale**. `10.0.0.1` is private.

### What you cannot do

There is **no passwordless sudo** on this box. Everything in this runbook is
user-level on purpose. If you need a system change (the `vllm.service` unit, a
package), you need someone with the sudo password.

---

## 4. Changing the code

### Where things live

| | |
|---|---|
| Your laptop | `~/Documents/tlDevLab/broucher-extractor` — **edit here** |
| The box | `~/tLab/brochure/app` — a deploy target, **do not edit here** |
| Storage | `~/tLab/brochure/storage` (23 GB) |
| Logs | `~/tLab/brochure/logs/` |

Edits made directly on the box are **destroyed by the next deploy** — the sync
runs `rsync --delete`. Always change code on your laptop and deploy.

### Which file to change

| To change… | Edit |
|---|---|
| Any page or layout | `app/**` — `_components/` is page-private |
| The left brochure list | `app/_components/brochure-list.tsx` |
| The figure grid + bulk actions | `app/_components/work-area.tsx` |
| The crop editor | `app/_components/crop-editor.tsx` |
| Review / Curated grids | `app/review/_components/review-view.tsx` |
| An API endpoint | `app/api/**/route.ts` — keep it thin |
| Extraction logic | `services/jobs/extract.ts` |
| The queue | `services/jobs/queue.ts` |
| Figure detection | `services/layout/` |
| Cropping / resizing | `services/imaging/` |
| The VLM prompt or parsing | `services/vision/` |
| Approve / review / discard rules | `services/decide/` |
| Export zip layout | `services/exports/index.ts` |
| List queries, bulk actions | `services/store/brochures.ts` |
| Paths, thresholds, constants | `lib/constants.ts` |
| Database shape | `prisma/schema.prisma` + a migration |

**Rules that will bite you if ignored:**

- **All paths come from `lib/constants.ts` via `lib/paths.ts`.** Nothing else
  joins path fragments or hardcodes a directory or threshold.
- **Cross-folder imports use `@/…`.** No `../../../`.
- **pnpm only.** A `package-lock.json` in a diff is a bug.
- **Anything used by exactly one page lives beside it** in `_components` /
  `_hooks` / `_lib`. The `_` prefix keeps it out of routing.

### Deploy

```bash
cd ~/Documents/tlDevLab/broucher-extractor
pnpm typecheck                  # must be EXIT=0 before you deploy
./deploy/deploy.sh              # sync, install, migrate, build, restart
./deploy/deploy.sh --no-build   # config-only change
```

The script syncs, installs, runs `prisma generate`, applies migrations, builds
under a memory/CPU cap, and restarts all three units. It refuses to start if the
box is unreachable.

**`.env` is never synced.** It lives only on the box, because it holds that
box's `DATABASE_URL` and its own auth secret. Overwriting it from a laptop
breaks sign-in in a confusing way.

### A database change

```bash
# 1. edit prisma/schema.prisma
pnpm db:migrate --name what_changed     # creates prisma/migrations/<ts>_what_changed
# 2. commit the migration — deploy applies it with `migrate deploy`
```

Never edit a migration that has already been applied. Add a new one.

---

## 5. Do and don't

### Do

- **Run `pnpm typecheck` before every deploy.** EXIT=0 or don't ship.
- **Restart workers freely.** An interrupted job is re-queued at the next boot
  and its retry resumes from the page watermark rather than starting over.
- **Let the database refuse duplicates.** Catch the unique-violation and treat
  it as "already queued" instead of checking first — a check-then-act races.
- **Read failures as values.** Services return `Result<T>`; throw only for
  "we should never get here".
- **Commit migrations** alongside the schema change.
- **Re-run the layout parity check** after touching `services/layout/`:
  `pnpm parity <dir-with-pages-and-reference.json>`.

### Don't

- **Don't edit code on the box.** `rsync --delete` will erase it.
- **Don't send a full-resolution image to the VLM.** The confidence threshold
  was calibrated on images of exactly 1000px.
- **Don't write a downscaled image where a figure is stored.** The reduced copy
  is for the model to look at, never for delivery.
- **Don't add NMS to the layout model.** DocLayout-YOLO is a YOLOv10 derivative
  and NMS-free by construction — verified, zero duplicate boxes in 282.
- **Don't raise the render DPI "for quality".** Pages are natively 150 DPI;
  300 produced 36 MB renders where auto produces 10 MB, three times slower,
  with identical crops.
- **Don't trust the model's bounding boxes.** It generates coordinates as
  language. Verified failure modes include missed regions, one region under two
  labels, and coordinates past the image edge.
- **Don't trust the model's self-reported confidence.** Across 80 real crops it
  returned a constant 0.95. Real confidence comes from token logprobs
  (`services/vision/logprobs.ts`): min 0.37 / median 0.98.
- **Don't collapse `people` and `people_present`.** The first means a person is
  the subject (discard); the second means anyone is visible at all (review).
  The model reliably under-calls the first for background figures.
- **Don't let a non-kept category reach an export.** `KEEP_CATEGORIES` is
  enforced in `decide()` *before* settings are consulted, so no configuration
  can put a logo in a deliverable.
- **Don't restart `vllm.service` casually.** It needs sudo and takes ~40s to
  load the model; every in-flight classification fails meanwhile.

---

## 6. Debugging

### Are the services up?

```bash
ssh devbox 'systemctl --user status brochure-ui brochure-worker brochure-export --no-pager'
ssh devbox 'systemctl --user restart brochure-worker'
```

### Logs

```bash
ssh devbox 'tail -f ~/tLab/brochure/logs/worker.log'   # extraction
ssh devbox 'tail -f ~/tLab/brochure/logs/ui.log'       # web + API
ssh devbox 'tail -f ~/tLab/brochure/logs/export.log'   # zips, ingest
```

systemd also keeps its own copy: `journalctl --user -u brochure-worker -f`.

### The database

```bash
ssh devbox "docker exec -i pg-dev psql -U brochure -d brochure_extractor"
```

Useful queries:

```sql
-- what is the queue doing right now
SELECT status, count(*) FROM job WHERE kind='EXTRACT' GROUP BY 1;

-- why did something fail
SELECT b.original_name, j.attempt, j.error
  FROM job j JOIN brochure b ON b.id = j.brochure_id
 WHERE j.status = 'FAILED';

-- where the work stands
SELECT status, count(*) FROM figure GROUP BY 1;

-- compute spent (queue wait excluded)
SELECT count(*) FILTER (WHERE processing_ms > 0) AS timed,
       round(sum(processing_ms)/60000.0, 1) AS minutes
  FROM brochure;
```

### Nothing is being classified

Check in this order — the failure has been each of these at least once:

1. `curl http://127.0.0.1:8000/v1/models` on the box — is vLLM answering?
2. `SELECT key, value FROM setting;` — **the database row overrides `.env`.**
   A stale `visionUrl` there points the app at a dead port while `.env` looks
   perfectly correct. This has cost real debugging time.
3. `tail ~/tLab/brochure/logs/worker.log` for the actual HTTP error.

### A job is stuck

`failStale()` re-queues anything left `RUNNING` when the worker boots, so a
restart clears it:

```bash
ssh devbox 'systemctl --user restart brochure-worker'
```

A job interrupted 3 times is failed for real and needs the **Process all** button
in the failed filter to retry. Note this counts deploy restarts too — three
deploys while one PDF is mid-flight will exhaust its budget.

---

## 7. The GPU and vLLM

### What is running

```
vllm serve Qwen/Qwen2.5-VL-7B-Instruct-AWQ
  --served-model-name qwen2.5vl:7b
  --host 0.0.0.0 --port 8000
  --max-model-len 4096
  --gpu-memory-utilization 0.85
  --max-num-seqs 16
  --limit-mm-per-prompt {"image":1}
  --mm-processor-kwargs {"max_pixels":1003520}
  --max-logprobs 20
```

A **system** unit (`/etc/systemd/system/vllm.service`), so it needs sudo —
unlike the three app services.

### Health

```bash
ssh devbox 'nvidia-smi'
ssh devbox 'curl -s http://127.0.0.1:8000/v1/models'

# throttling — every counter should read 0
ssh devbox 'nvidia-smi --query-gpu=clocks_throttle_reasons.active --format=csv'

# hardware errors
ssh devbox 'dmesg | grep -i xid'
```

Healthy idle looks like ~14.4 GB of 16 GB used (that is the model resident, not
a leak), ~41 °C, 0 % utilisation.

### Facts worth knowing

- **`--max-logprobs 20` is load-bearing.** Confidence is read from the category
  token's logprob. Remove it and every figure silently falls back to the model's
  useless self-reported 0.95.
- **`max_pixels` caps each image**, which is why an oversized request is shrunk
  rather than OOMing the server as it once did under Ollama.
- **Concurrent requests are fine.** vLLM batches them: 72 real crops took 9.6s
  serially and 1.0s all at once. The old "never parallelise" rule came from
  Ollama, which queued instead.
- **Restarting needs sudo** and ~40s of model loading, during which every
  classification fails.

---

## 8. Export format

One zip, `media.zip`, brochure-first:

```
<rera-id>/
├── brochure/brochure.pdf
├── gallery/001.png  002.png …
├── masterplan/001.png …
└── unitplan/001.png …
manifest.json
```

`floor_plan` → `unitplan` and `master_plan` → `masterplan` are mapped at the
export boundary, so the database keeps one vocabulary and the deliverable
another. Numbering restarts at `001` per brochure per category. A category with
no approved figures simply has no folder.

**Only `APPROVED` figures are included.** Anything still in review is silently
absent, so clear the review queue before exporting if completeness matters.

---

## 9. Gotchas that have already cost time

- **`mupdf` is ESM-only with top-level await.** It cannot be `require()`d.
  Import it dynamically from server code, never from a client component.
- **`onnxruntime-node` is a CJS namespace with no default export.** Use
  `import * as ort`; `import ort from` resolves to `undefined`.
- **`pos += readVarint()` is a bug.** JS evaluates the left operand before the
  call, discarding the bytes it consumed. Read into a local first.
- **`.mts` is ESM, `.ts` compiles as CJS.** Worker entrypoints are `.mts`
  because of top-level await.
- **The shadcn primitives here are Base UI, not Radix.** A menu item's handler
  is `onClick`, not `onSelect` (which type-checks and does nothing).
  `DropdownMenuLabel` throws outside a `DropdownMenuGroup` — it crashed a whole
  page. Open state is `data-open`, not `data-state="open"`. `SelectValue`
  renders the raw value, so a select of uuids shows a uuid unless you give it a
  function child.
- **`react-resizable-panels` v4:** it is `orientation`, not `direction`, and
  numeric sizes are **pixels** — `defaultSize={20}` means 20px, not 20%.
- **Prisma 7 is not Prisma 6.** The `datasource` block carries no `url`; it
  comes from `prisma.config.ts`, where `import "dotenv/config"` is load-bearing.
- **rsync excludes must be anchored.** `--exclude storage` also drops
  `services/storage/` and fails the build with a module-not-found that looks
  nothing like an rsync problem.
- **Postgres casts bind parameters at parse time**, so `OR` does not
  short-circuit a bad cast. An empty string reaching `::uuid` fails the whole
  query. Omit the clause with `Prisma.empty` instead of neutralising it.

---

## 10. Known limitations

- **The CPU is degraded.** Cores 8–11 are offlined after crashes. It works, but
  it is an i9-14900K with the known degradation issue; a BIOS/microcode update
  has not been applied.
- **The confidence threshold (0.75) was calibrated against Ollama's GGUF build**,
  not the AWQ one now serving. It behaves sensibly but has not been re-measured.
- **A deploy restart counts against a job's retry budget.** Three deploys while
  one PDF is mid-flight will fail it for real. `failStale` cannot yet tell a
  graceful SIGTERM from a crash.
- **Brochures extracted before 2026-09-25 report 0 compute.** The column did not
  exist when they ran; the value is honestly absent rather than guessed.
