# Brochure Extractor

Pull the images out of real-estate brochure PDFs, sort them into **master plan**,
**floor plan** and **gallery**, and hand-fix only the ones the pipeline is unsure
about.

Point it at a folder of PDFs, watch every page process live, then work through a
review queue of the handful that need a human. When you are happy, export a zip.

Postgres holds the state; images live under one storage root; two background
workers do the processing. A PDF already processed is never processed twice.

---

## Quick start

Requires **Node 22+**, **pnpm**, a **Postgres** database, and a vision service
running `qwen2.5vl:7b` behind an OpenAI-compatible API with token logprobs
(vLLM, for the logprobs the confidence threshold depends on).

Optional: **Python 3** with `opencv-contrib-python-headless numpy scipy`, for
background-removal suggestions on master plans (`BG_PYTHON` in `.env`). Without
it that one feature is simply not offered.

```bash
cp .env.example .env        # then fill in DATABASE_URL and the secrets
pnpm install
pnpm db:deploy              # apply migrations
pnpm seed                   # create the first admin from SEED_ADMIN_* in .env
```

Then run the three processes — the app, and a worker for each queue:

```bash
pnpm dev            # the web app
pnpm worker         # extraction
pnpm worker:export  # zip building, zip uploads, amenities
```

Sign in with the seeded admin. Public sign-up is disabled by design; further
accounts are created by an admin.

Upload PDFs directly, or **upload a `.zip`** — every PDF inside it is found at
any folder depth, including inside nested archives, and queued. Anything already
processed is recognised by content hash and reused rather than re-run, so
re-uploading the same archive costs nothing.

On the first extraction the app downloads the 75 MB layout model into
`data/models/`. That happens once.

### Without the UI

```bash
pnpm batch /path/to/brochure.pdf      # enqueue; `pnpm worker` does the work
pnpm batch /path/to/folder-of-pdfs
pnpm batch /path/to/batch.zip         # queued for the archive worker to walk
```

Other commands:

```bash
pnpm typecheck    # must be clean before calling anything done
pnpm parity       # compare layout detection against the Python reference
pnpm db:migrate   # create a migration after a schema change
```

## How it works

```
 upload ──► sha256(bytes) ──► seen before?  ──yes──► reuse, queue nothing
                                   │no
                                   ▼
                            a row in `job`
                                   │
        brochure-worker ◄──────────┘  claims it with FOR UPDATE SKIP LOCKED
              │
              ├─► render the page at its own native resolution   (mupdf)
              ├─► DocLayout-YOLO finds figure regions            (onnxruntime)
              ├─► cut each one from the full-resolution render   (sharp)
              ├─► resize to exactly 1000px ──► qwen2.5-VL ──► classify
              └─► approve · split · discard · send to review
```

**The rule the whole design follows:** decide on the reduced-resolution copy,
operate on the full-resolution original. The model only ever sees a 1000px JPEG;
every image that reaches an export is cut from the original render. Boxes travel
between modules as normalised 0–1 coordinates, never pixels.

**Progress is polled, not pushed.** The workers are separate processes, so there
is nothing in the web process to subscribe to. The UI's query intervals stop
themselves the moment nothing is in flight.

### What gets kept

Only `master_plan`, `floor_plan` and `gallery` are ever written to the output.
`people`, `logo` and `other` exist so unwanted content can be *named* and dropped
with a reason recorded, rather than forced into a category that keeps it. That is
a hard rule in code, not a setting.

A figure is sent to review rather than approved when any of these hold:

| Condition | Why |
|---|---|
| confidence below the threshold | measured from token logprobs, not self-reported |
| people visible in a gallery image | a gallery shot sells the property, not its occupants |
| `tiled_repeat` | no automated fix works reliably; a human crops it |
| `cut_off` / `low_res` | the crop is defective |
| `two_distinct_images` with no clean seam | the split heuristic found no measurable boundary |

A `two_distinct_images` crop *with* a clean seam is split automatically and each
half re-classified.

Two rules decide before the model is asked at all: anything under 150 px on its
short side is dropped (north arrows, icons — the model cannot tell what a blurry
triangle is), and the prompt judges by what is *drawn*, not what is *written*, so
a title page that says "MASTER PLAN" is not a master plan.

### Working through it

- **Review** and **Curated** gather every flagged / every kept figure across the
  project into one grid, with the same Keep · Drop · re-type on each card.
- **Keep** always says where it keeps to; the ▾ beside it moves any image to any
  type. **Restore dropped** undoes a person's "Drop all", back to review.
- **Import from PDF** opens the source PDF page by page; draw a box, pick a type,
  and the region is cut server-side from the full-resolution page.
- **Remove background** on a master plan offers a transparent version side by
  side on a checkerboard. Nothing is replaced until someone accepts it, and the
  original is always kept.
- **Amenities** reads every page for the project's advertised amenities, merges
  the same amenity found on several pages into one row, and marks anything the
  model inferred from a picture rather than read as text.
- **Reprocess all** (▾ beside *Process all*) re-applies the current prompt and
  rules to every figure — **except those a person decided**, which no reprocess
  ever changes.

---

## Storage and output

```
STORAGE_ROOT/
  brochures/<sha256>/source.pdf
                    /pages/page-003.png
                    /figures/page003-fig01.png   the original cut, never overwritten
                    /derived/<figureId>-v2.png   a human re-crop
                    /vlm/page003-fig01.jpg       what the model actually saw
  exports/<exportId>.zip
```

The export downloads as `media.zip`, one folder per brochure, named by its RERA id:

```
<rera-id>/brochure/brochure.pdf
<rera-id>/gallery/001.png  002.png …
<rera-id>/masterplan/001.png
<rera-id>/unitplan/001.png …      (floor plans)
manifest.json
```

Files are addressed by a **storage key** — a relative path, which is what the
database stores. Nothing is served as a static directory; every byte goes
through an authenticated route that refuses any key escaping the root.

**There is no folder-per-category on disk.** A category is a column, so the zip
is assembled at export time from whatever the rows say. Re-categorising an image
therefore cannot leave a stale copy behind under its old category. The zip
carries a `manifest.json` listing every image, its source brochure, page and
confidence.

`vlm/` earns its keep: the first question about a wrong classification is always
*what did it actually look at*, and the review screen shows it beside the
full-resolution crop.

---

## Configuration

Everything is editable in **Settings** (admins only) and stored as a row:
service URL and fallback, model, the classification prompt, the review threshold,
detector confidence, render resolution, and which of the three categories to save.

Defaults originate in `lib/constants.ts`. A job snapshots the settings it ran
with, so changing a threshold never rewrites the history of a run that already
happened. `STORAGE_ROOT` moves everything the app produces.

---

## Layout of the code

```
app/            UI (three-pane workspace, login, settings) + API route handlers
workers/        the two long-running processes (.mts — top-level await)
services/       domain logic — pdf, layout, imaging, vision, decide, jobs,
                exports, storage, store, auth, settings
prisma/         schema, migrations (committed), seed
deploy/         systemd units, deploy scripts, runbooks (deploy/wsl/ = the live box)
lib/            constants, prisma client, fetch wrapper
scripts/        run-batch, parity-check, reclassify-failed, bg_remove.py
```

`services/` never imports from `app/`, takes plain values rather than requests,
and returns results as values instead of throwing for expected failures. See
`CLAUDE.md` for the full conventions.

---

## Deployment

**Live:** http://10.0.0.2:3200 on the office Windows machine `tl-local-2`,
as a **QC-only** install — output arrives already made and people check, fix and
export it. Nothing is extracted there and there is no vision model:
`NEXT_PUBLIC_PROCESSING_ENABLED=false` hides processing in the UI and the server
refuses it. Everything else works, including Import from PDF and background
removal.

It runs natively as Windows services, laid out like CDP Studio beside it:

```bash
TL_HOST=tl-local-2 ./deploy/deploy.sh
```

packs the committed tree (`git archive`, never the working folder), builds it in
its own release folder on the box, and only then switches the running app to it
— a failed build never touches what is live, and rollback is one command.

Start with these, in this order:

| File | For |
|---|---|
| `CLAUDE.md` | the engineering rules — read before changing code |
| `deploy/windows/README.md` | the live install: paths, deploying, rollback, logs, database |
| `deploy/RUNBOOK.md` | architecture in depth, and gotchas that already cost real time |

`deploy/wsl/` and the systemd units describe earlier Linux installs that are no
longer running; they are kept as a reference for running the full pipeline.

---

## Notes worth knowing

A few things here were settled by measuring rather than by reading docs, and are
easy to "fix" back into being wrong:

- **Layout detection runs on CPU on purpose.** Measured over 6 real pages: CPU
  333 ms/page, Apple GPU (MPS) 475 ms/page. A single 1024² inference never
  amortises the GPU transfer.
- **Render resolution follows each page.** The test brochure's pages are natively
  150 DPI, so a fixed 300 DPI would quadruple disk use and produce identical
  crops. Raising the DPI "for quality" upscales; check `nativeDpi()` first.
- **Confidence comes from token logprobs.** Asked to report its own confidence,
  the model returned a constant 0.95 across 80 crops. The logprob reading gives a
  real spread (min 0.37, median 0.98) — that is what the threshold acts on.
- **A page that is one flattened image** has no figure *region* to detect, because
  the figure is the page. There is a whole-page fallback, and it matters: those
  pages are frequently the master plan.
- **Don't add NMS.** DocLayout-YOLO is a YOLOv10 derivative and is NMS-free by
  construction — verified across 282 boxes on real pages, zero duplicates.

Run `pnpm parity` after touching anything in `services/layout/`.

---

## Compared with the original scripts

This replaces the two-script pipeline it grew out of (`extract_figures.py` +
`classify_and_sort.py`), which ran one PDF at a time from a terminal with a flat
`{filename: label}` map as its only record.

On the same 27-page brochure:

| | original | this |
|---|---|---|
| figures found | 71 | 80 |
| approved | 59 | 54 |
| surfaced for review | — | 15 |
| runtime | — | ~147 s |

Fewer approvals is the improvement: the ones that moved went to review instead of
being sorted silently, eleven of them because people were visible in a gallery shot.
