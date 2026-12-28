# broucher-extractor — engineering conventions

A local batch workstation for pulling images out of real-estate brochure PDFs.
Point it at PDFs, it renders each page, detects figure regions with DocLayout-YOLO,
classifies each crop with qwen2.5-VL, and sorts them into `master_plan` /
`floor_plan` / `gallery`. Anything low-confidence or defective goes to a review
queue where a human re-crops or re-labels it.

Next.js 16 (App Router) · TypeScript · Tailwind 4 · shadcn/ui · **Prisma 7 on
Postgres** · Better Auth · onnxruntime-node · mupdf · sharp.

Three processes: the web app, an extraction worker, an export worker. They share
only Postgres and one storage root — no in-process singletons between them.
Deployed to the office box as three systemd *user* units (see `deploy/`).

When in doubt, follow the conventions below. Don't invent new patterns when an
existing one fits.

---

## Top-of-mind rules

1. **Don't commit until explicitly asked.** Stage work, surface diffs, run typecheck — `git commit` happens only when the user says so.
2. **pnpm only.** `pnpm dev`, `pnpm exec tsc --noEmit`, `pnpm dlx shadcn@latest add …`. A `package-lock.json` in a diff is a bug.
3. **All paths come from `lib/constants.ts` via `lib/paths.ts`.** Nothing else joins path fragments or hardcodes a directory name, threshold, or URL. Relocating the data root must stay a one-file change.
4. **Cross-folder imports use `@/…`.** No `../../../`. Relative imports (`./`) stay inside a single feature folder.
5. **Run typecheck after non-trivial changes:** `pnpm typecheck`, EXIT=0 before declaring done.
6. **Don't restart the dev server "to be safe."** Restart only when it's needed for the test at hand.

---

## The one principle everything else follows

> Decide on the reduced-resolution copy. Operate on the full-resolution original.

```
page render @ 300 DPI ──────────────────────────────┐   THE MAIN THING
  (mupdf)                                           │   never downscaled
       ├─► letterbox 1024² → YOLO ──► boxes ────────┤
       │                              normalised    │
       └─► sharp.extract(box × fullW/H) ────────────┘
                    │
                    ▼
          figures/pageNNN-figNN.png   ← full-res crop
                    │
                    ├─► resize to EXACTLY 1000px → vlm/*.jpg → qwen ── DECIDE
                    └──────── crop/split applied here ◄──────────────────┘
```

Two rules fall out of this, and both are load-bearing:

- **Boxes cross every module boundary normalised 0..1**, never in pixels (`NormBox` in `types/`). Pixel coordinates are built only at the point of use, from the dimensions of the specific image being operated on. A scale bug then cannot survive a refactor.
- **Never write a downscaled image into `output/`.** The reduced copy exists to be looked at by a model, not to be delivered. `data/jobs/<id>/vlm/` holds exactly what the model saw and is for debugging a bad classification — it is never a source for a crop.

## Resize to an exact width, not "at most"

`VISION.targetWidth` is an exact target. vLLM preallocates its GPU memory and
caps each image at ~1280 tokens (`max_pixels`), so an oversized image is shrunk
or refused rather than OOMing the server as it once did under Ollama with a raw
3600px page. The rule stays because the logprob confidence threshold was
calibrated on images of exactly this size. Never send a full-resolution image
to the VLM.

---

## Folder structure

```
app/                      Next.js App Router
  _components/              Cross-page UI (shell, providers)
  (workspace)/              The three-pane workstation
    _components/            Page-private: pdf-list, work-area, status-panel
    _hooks/ _stores/ _lib/
  settings/                 Settings page + its own _components
  api/                      Route handlers

workers/                  Long-running processes (.mts — see gotchas)
  extract.mts               claims EXTRACT jobs
  export.mts                claims EXPORT (and INGEST) jobs
  runtime.ts                the shared claim/heartbeat/finish loop

prisma/                   schema.prisma, migrations (committed), seed.ts
deploy/                   systemd units, deploy.sh, runbook

services/                 Domain logic — pure, no HTTP, no React
  auth/                     Better Auth config + user provisioning
  jobs/                     queue (claim, heartbeat, transition) + extract handler
  exports/                  zip building
  storage/                  the storage root and every key under it
  pdf/                      mupdf render + page count
  layout/                   DocLayout-YOLO: model, preprocess, postprocess, detect
  imaging/                  crop, prepare (VLM resize), seam split
  vision/                   qwen client, prompt, response parsing
  decide/                   classification -> approve | split | review
  pipeline/                 worker pool, stage runner
  store/                    JSON persistence for jobs, results, batches, outputs
  settings/                 settings schema + read/write

lib/                      constants.ts, prisma.ts, paths.ts, api.ts, utils.ts
types/                    Shared types. Result, NormBox, Job, FigureRecord, …
scripts/                  CLI entry points (run-batch, parity-check)
data/                     Local cache for the layout model only. Gitignored.
storage/                  STORAGE_ROOT in dev. Gitignored.
```

**Page-private code rule.** Anything used by exactly one page lives beside it in
`_components` / `_hooks` / `_lib` / `_stores`. The `_` prefix excludes it from routing.

**Hoist to the nearest common parent — never higher.** When a second caller
appears, move shared code to the nearest folder owning *both* callers, not to the
root. Three near-duplicates beat one premature abstraction; wait for the second
real caller. Domain logic callable from any layer goes in `services/<domain>/`;
framework-agnostic primitives with no domain coupling go in `lib/`.

---

## Service layer pattern

Expected failures are values, not exceptions:

```ts
type Result<T> = ({ ok: true } & T) | { ok: false; code: ErrorCode; message: string }
```

- **Don't throw for expected failures** (validation, NOT_FOUND, an unreachable vision service). Throw only for "we should never get here" bugs.
- **Services take primitives** — ids, paths, plain objects. Never a `Request`, `NextRequest`, or a React thing. The same function then runs from a route handler, a worker thread, and a CLI script.
- **Side effects are best-effort.** A failed SSE broadcast must never fail the pipeline stage that emitted it.

---

## Concurrency

Within one extraction, page processing and classification overlap by one page:
while the model works through page N's figures, page N+1 is already rendering
and detecting. The vision step dominates wall-clock about 5:1, so one page of
lookahead hides page processing entirely.

**Vision calls can now run in parallel.** The server is vLLM, which batches
concurrent requests on the GPU: 72 real crops took 9.6s serially and 1.0s all
at once. (Under Ollama they queued instead, hence the old rule.) `extract.ts`
still classifies one figure at a time — wiring `vlmConcurrency` into it is the
next step.

## State: Postgres, and one storage root

- **Postgres is the source of truth.** Figures, jobs, exports, review decisions and settings are rows. There is no JSON state file left.
- **Only `prisma` from `@/lib/prisma`.** One client per process, stashed on globalThis so dev HMR does not open a new pool per reload.
- **Files live under `STORAGE_ROOT`, addressed by a storage key** — a relative path, which is what the database stores. `services/storage/` is the only module that builds one, and `resolveKey()` returns null for anything escaping the root. Every route serving bytes goes through it.
- **There is no `output/` tree.** A figure's category is a column; the zip is assembled at export time from whatever the rows say. Re-categorising something therefore cannot leave a stale copy behind in a folder named after the old category.
- **A re-crop derives, it never overwrites.** `originalStorageKey` stays put and the new file is written under a versioned `derived/` key. Repeated crops always cut from the original, so they do not compound.

## The queue is rows in Postgres

`services/jobs/queue.ts`. No Redis, no broker. Three rules make it safe with more
than one worker, and each exists because the obvious alternative breaks:

1. **Claiming is a single `UPDATE ... FOR UPDATE SKIP LOCKED`.** Two workers polling at the same instant cannot take the same job.
2. **Every transition is conditional on the state it leaves** (`updateMany` with `status: { in: from }`, `count === 0` → refused). A job cancelled mid-flight can never be resurrected as `DONE` by the worker still running it.
3. **The heartbeat is also the cancel channel** — one statement writes liveness and reads the current status back. There is no second mechanism to keep in sync.

`failStale(0)` at worker boot fails anything still marked `RUNNING`, because
nothing can legitimately be running before we start.

**Restart a worker whenever you like.** An interrupted job is failed at the next
boot, and a retry skips pages that already produced figures.

**Workers do not hot-reload.** Restart after changing their code or anything they
import.

## Archives are hostile input

`services/jobs/ingest.ts` walks an uploaded zip. A zip is attacker-controlled
even when a colleague sent it, so the `ZIP` budgets in `lib/constants.ts` are
enforced **from the central directory, before anything is extracted** — which is
the whole reason the reader is `yauzl` rather than something simpler. Entry
names and both sizes are known up front, so the budget is a check, not a race.

**Zip-slip is structurally impossible here, not defended against.** A traversal
attack needs the entry name to reach the filesystem, and it never does: a PDF
goes to `brochures/<sha256>/source.pdf`, a nested archive to a UUID temp path.
The entry name is only ever stored as text. Never "simplify" that into
`path.join(dir, entry.fileName)`.

One unreadable entry is reported as `skipped` with a reason rather than failing
the whole archive — losing ninety-nine good files to one bad one is worse than
the alternative.

**Upload is streamed, never buffered.** `request.formData()` would hold a
multi-hundred-megabyte archive in memory; `app/api/brochures/zip/route.ts` pipes
the raw body to disk through a byte meter instead, and queues the walking as an
INGEST job so a dropped connection costs the upload rather than a half-registered
batch.

## Duplicates are refused by the database, not by a check

`brochure.sha256` is unique and **global** — the same bytes anywhere reuse the
existing row and its figures, whatever the filename or project. Figures therefore
hang off the brochure, not the project: two projects holding the same PDF share
one extraction *and one set of review decisions*.

A partial unique index does the rest:

```sql
CREATE UNIQUE INDEX job_one_active_per_brochure ON job (brochure_id)
  WHERE status IN ('QUEUED','RUNNING','CANCEL_REQUESTED') AND kind = 'EXTRACT';
```

Two requests arriving together cannot both queue work: the second INSERT is
refused by the index rather than losing a check-then-act race in application
code. Catch the failure and treat it as "already queued" — that is the design,
not an error.

## Three categories, and only three

`master_plan`, `floor_plan`, `gallery` are the only categories ever written to
`output/`. `KEEP_CATEGORIES` in `lib/constants.ts` is the single source of that
truth, and `decide()` enforces it *before* consulting settings — so no
configuration can put a logo into a deliverable folder. The other three labels
(`people`, `logo`, `other`) exist so unwanted content can be named and dropped
with a reason in the manifest, rather than silently forced into a kept bucket.

The review UI offers only the three; anything else is expressed as Discard. The
review route applies the same rule, so an approve with a non-kept category
becomes a discard rather than a stray output file.

### People do not belong in a gallery image

A gallery shot sells the property, not its occupants. Two mechanisms, because
one is not enough:

- The prompt sends anything where a person is *the subject* to `people`, which
  is discarded outright.
- `people_present` is reported separately for *any* recognisable person, however
  incidental — someone walking through an elevation render. A gallery image with
  that flag is never auto-approved; it goes to review so a human can crop the
  person out or drop it.

The second exists because the model reliably under-calls `people` for background
figures. Don't collapse the two into one signal.

## Rendering resolution

`RENDER.defaultDpi` is `"auto"`: each page renders at the resolution of the
largest raster it actually contains (`nativeDpi()` walks the page with a mupdf
device and reads each image's true pixel size). Rendering above that upscales —
it costs disk and time and recovers no detail that is not in the file.

Measured on a real brochure: pages are natively 150 DPI, so a fixed 300 DPI
produced 36 MB page renders where auto produces 10 MB, three times slower, with
identical crops. If you are tempted to raise the DPI "for quality", check
`nativeDpi()` first.

## Pages that are one flattened image

Plenty of brochure pages are a single full-bleed image with no text layer — on
the fixture, *every* page is. The layout model finds no figure *region* on such
a page, because the figure is the page. `processPage()` therefore falls back to
emitting the whole page as one figure when nothing is detected. Without that
fallback those pages silently yield nothing, and they are often the master plan.

## Layout detection — hard-won specifics

`services/layout/` runs the same DocStructBench checkpoint the Python pipeline
uses, exported to ONNX and run through `onnxruntime-node` on CPU.

- **CPU is the right device, not a compromise.** Measured on this machine over 6 real pages: CPU 333 ms/page vs MPS 475 ms/page. A single 1024² inference never amortises the GPU transfer.
- **No NMS.** DocLayout-YOLO is a YOLOv10 derivative and is NMS-free by construction — verified on real pages, zero duplicate boxes out of 282. Output rows are `[x1, y1, x2, y2, conf, cls]` in input-space pixels. Don't add NMS.
- **Class names are read from the model**, not hardcoded — `onnx-metadata.ts` parses `metadata_props` (ORT exposes no metadata API, and a full protobuf library for two strings isn't worth it). `figure` happens to be class 3; never rely on that.
- **Channel order and letterbox geometry were determined empirically** against the Python reference, not from the ONNX author's example, which disagrees with ultralytics. If you change either, re-run the parity check — the failure mode is subtly worse boxes, not an error.
- **Parity is approximate by nature.** High-confidence detections match the PyTorch reference almost exactly (mean IoU ≈0.97); borderline detections near the threshold differ in both directions from ONNX-vs-PyTorch numerics. That is why the default threshold favours recall: a spurious crop is cheap (the VLM discards it), a lost master plan is not.

Re-run after any change to preprocessing, the threshold, or the model:

```
pnpm parity <dir-with-pages-and-reference.json>
```

---

## Vision service

- **`services/vision/` is the only place that talks to the model.** It owns the fixed-width resize, the prompt, the fallback URL, the timeout, and response parsing.
- **Always try the fallback URL** on a connection failure — the LAN address and the Tailscale address are the same machine.
- **The reply (`choices[0].message.content`) is sometimes fence-wrapped** in ` ```json … ``` `. Strip before parsing, then validate with zod. Keep the raw text on the record so a parse failure is debuggable afterwards.
- **Never trust the model's bounding boxes as pixel-accurate.** It generates numbers as language; verified failure modes include missed regions, the same region under two labels, and coordinates exceeding the image. Use the deterministic seam heuristic for splitting instead.
- **`tiled_repeat` has no reliable automated fix** — both the model's bbox and an autocorrelation pass were tried and both failed on real data. Route to human review; don't auto-crop it.
- **Timeout ≥90s.** Steady state is 1–5s, but allow headroom.

### Confidence comes from logprobs, not from the model's opinion

Asking the model to report `confidence` does not work: across 80 real crops it
returned a constant 0.95, which makes a threshold inert. The service (vLLM,
OpenAI API) returns per-token logprobs, and the category value is emitted as a single
discriminative token, so `services/vision/logprobs.ts` reads the real
probability plus the runner-up categories. Measured over the same 80 crops that
gives min 0.37 / median 0.98 — an actual distribution to threshold against.

`Classification.confidenceSource` records which was used. If it ever reads
`self_reported`, the number is decorative and the UI dims it — do not tighten a
threshold based on it.

---

## API route conventions

- Validate every input with **zod** `safeParse`. Never trust the client.
- Return shape:
  ```ts
  NextResponse.json({ success: true, data })
  NextResponse.json({ success: false, error, code? }, { status })
  ```
- Status: `400` validation · `404` not found · `409` conflict · `500` unexpected.
- **Any route that serves a file goes through `resolveInDataRoot()`.** It refuses paths escaping `DATA_ROOT`. No exceptions.
- Routes are thin: parse, call a service, map the `Result` to a response.

---

## Frontend conventions

- **shadcn/ui** in `components/ui/`, added with `pnpm dlx shadcn@latest add <name>` — never hand-rolled.
- **Tailwind only.** No CSS files, no CSS modules.
- **lucide-react** only, no other icon set.
- **TanStack Query** for server state. Flat key for top-level (`["pdfs"]`), array hierarchy for nested (`["jobs", id, "figures"]`). Invalidate from the prefix. Mutations invalidate on success, not on settled.
- **Zustand** for cross-pane state (which PDF and figure are selected). Not for trivial local UI state — `useState` is fine.
- **Progress arrives by polling, not SSE.** The worker is a different process now; there is nothing in the web process to subscribe to. TanStack Query intervals are self-stopping — they return `false` the moment nothing is in flight, so an idle workspace makes no requests.
- **Loading and empty states.** Match the real row shape with `<Skeleton />`, not a generic bar. Empty states get an icon, a short hint, and a CTA where one makes sense.

---

## Don't reinvent

Before writing new code, check:

- `services/storage/` — any path under the storage root, and the SHA-256 of a PDF
- `services/jobs/queue.ts` — claiming, heartbeating or transitioning a job
- `services/layout/detect.ts` — figure detection on a page image
- `services/pdf/render.ts` — rasterising a PDF page
- `services/imaging/prepare.ts` — the exact-width resize for the VLM
- `services/imaging/crop.ts` — a normalised box to a full-res crop
- `services/vision/classify.ts` — any call to the vision model
- `services/decide/` — whether a figure is approved or needs review

If a service is close-but-not-quite, extend it. Don't fork it.

---

## Gotchas

- **`mupdf` is ESM-only with top-level await.** It cannot be `require()`d. It's listed in `serverExternalPackages`; import it dynamically from server code, never from a client component.
- **`onnxruntime-node` is a CJS namespace with no default export.** Use `import * as ort`; `import ort from` resolves to `undefined` when the importing module compiles as CJS.
- **`pos += readVarint()` is a bug**, in protobuf parsing and anywhere else: JS evaluates the left operand before the call, discarding the bytes the call consumed. Read into a local first. (This one cost real debugging time.)
- **Worker threads don't share the `@/` alias for free** — they're launched through tsx/the Next runtime, so check resolution when adding one.
- **The crop editor is hand-built** (`app/_components/crop-editor.tsx`), not react-easy-crop, which offers pan/zoom rather than draggable corners. It holds the box in normalised coordinates and converts to screen pixels only inside the drag handlers — the `object-contain` fit rectangle is computed once and every conversion goes through it.
- **Cropping has two outcomes.** `recrop` overwrites the figure in place; `crop_new` cuts an additional asset out of it and leaves the original — the case where one detected box holds two images. `crop_new` keeps the dialog open so a second region can be cut immediately.
- **`.mts` files are ESM, `.ts` files compile as CJS** under tsx. Top-level await in a `.ts` file is a build error, which is why the worker entrypoints are `.mts`.
- **Prisma 7 is not Prisma 6.** The `datasource` block carries no `url` — it comes from `prisma.config.ts`, where `import "dotenv/config"` is load-bearing. There is no `--skip-generate` flag. `migrate dev` needs `CREATEDB` for its shadow database; `migrate deploy` does not.
- **archiver 8 is ESM and class-based.** The `archiver("zip", opts)` factory is gone; use `new ZipArchive(opts)`.
- **Public sign-up is disabled**, so `auth.api.signUpEmail` refuses. Accounts are created through `services/auth/users.ts`, which uses a second Better Auth instance so the password is hashed by the same code that will verify it.
- **The shadcn primitives here are Base UI (`@base-ui/react`), not Radix.** The API differs in ways that fail quietly or loudly:
  - A menu item's handler is **`onClick`**, not `onSelect`. `onSelect` type-checks, renders, and does nothing.
  - **`DropdownMenuLabel` is a `GroupLabel` and throws outside a `DropdownMenuGroup`** — this crashed the whole page, not just the menu.
  - Open state is **`data-open` / `data-closed`**, not `data-state="open"`. A `data-[state=open]:` variant silently never matches.
  - **`SelectValue` renders the raw value, not the chosen item's label** — a select of uuids displays a uuid. Give it a function child that maps the value to a label.
  - `CollapsibleContent` is a `Panel`; `DropdownMenuContent` already wraps Portal + Positioner + Popup, so do not add your own.
  When a component does nothing on click, check which library it actually is before debugging your own code.
- **`react-resizable-panels` v4 changed its API.** It is `orientation`, not `direction`, and **numeric sizes are pixels** — `defaultSize={20}` means 20px. Percentages are strings: `defaultSize="20"`.
- **This shadcn style (`base-nova`) has no `asChild` on `Button`.** Style the `Link` directly instead of composing them.
- **Port 3000–3002 are usually taken** by other apps in `tlDevLab`, so `pnpm dev` lands on 3003 or higher. Read the port from the dev server output rather than assuming.

---

## Pre-flight before declaring done

- [ ] `pnpm typecheck` → EXIT=0
- [ ] Layout parity re-run if anything in `services/layout/` changed
- [ ] New settings added to the zod schema, the defaults, and the Settings page
- [ ] New env vars added to `.env.example`
- [ ] Nothing downscaled has been published as a figure's `storageKey`
- [ ] A schema change has a committed migration (`prisma/migrations/`), never an edited applied one
- [ ] Workers restarted if you touched them or anything they import

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
