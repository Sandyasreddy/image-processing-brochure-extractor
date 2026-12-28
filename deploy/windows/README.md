# Brochure Extractor on Windows — QC only

Runs natively on the Windows machine **tl-local-2** (10.0.0.2) as Windows
services, laid out exactly like CDP Studio next to it. No WSL, no Docker, no
vision model.

- **App:** http://10.0.0.2:3200 (also http://10.0.0.4:3200 over Tailscale)
- **Sign in:** `admin@example.com` / `1234567890`

## What this deployment is for

**QC, not processing.** Output arrives already made; people open it, check it,
fix it and export it. `NEXT_PUBLIC_PROCESSING_ENABLED=false`, so:

| Works | Paused |
|---|---|
| Upload PDFs / zips (stored, nothing queued) | Extraction, Process all, Reprocess all |
| Review, Curated, Keep / Drop / re-type, Restore dropped | Amenities (needs the vision model) |
| Crop, re-crop, **Import from PDF** | |
| Background-removal suggestions (OpenCV, not a model) | |
| Export as `media.zip` | |

The server refuses processing requests with a 409, and the UI stops offering
them. To turn processing back on: set the flag to `true` in
`repo\shared\.env`, deploy (it is read at build time), and add an extraction
worker and a vision service.

## Where everything is

```
F:\tl-local-prod\data-en\brochure-extractor\
├── repo\
│   ├── app\          junction -> the active release (what the services run)
│   ├── releases\     <timestamp>-<commit>\, last five kept
│   └── shared\.env   the one .env, copied into each release
├── services\         WinSW: brochure-ui\ and brochure-export\ (.exe + .xml)
├── storage\          PDFs, page renders, crops, export zips
├── logs\             brochure-ui\, brochure-export\ — rolling, 10 x 20 MB
├── secrets\          pg_brochure_app.txt (Administrators/SYSTEM/User only)
├── ops\brochure.ps1  setup / release / rollback / status
├── tools\            node (v26) + pnpm 11.9.0, winsw, Python312 — own copies
├── pyenv\bg\         python + opencv for background removal
└── tmp\
```

| | |
|---|---|
| Database | `brochure_extractor`, role `brochure`, on the native **Postgres 17, port 5434** (service `postgresql-x64-17`), beside CDP's databases |
| Services | `brochure-ui` (web, :3200) and `brochure-export` (zips, zip uploads). Automatic start, run as NetworkService, depend on Postgres, restart on failure |
| Firewall | inbound TCP 3200, rule "Brochure Extractor 3200" |

The tools are **copies** of CDP's, not shared with it, so upgrading CDP's Node
cannot change this app.

## Deploying a change

From a clone of the repo, with everything committed:

```bash
TL_HOST=tl-local-2 ./deploy/deploy.sh
```

That packs the committed tree (`git archive`, never the working folder),
uploads it, and runs `ops\brochure.ps1 -Stage release` on the box, which:

1. unpacks into `repo\releases\<timestamp>-<commit>\`
2. `pnpm install`, `prisma generate`, migrations, seeds the admin if there are no users
3. builds
4. **only then** stops the services, moves `repo\app` to the new release, starts
   them, and waits for `/login` to answer

A failed install or build stops before step 4 and the running app is untouched.

### Rolling back

```powershell
powershell -ExecutionPolicy Bypass -File F:\tl-local-prod\data-en\brochure-extractor\ops\brochure.ps1 -Stage rollback
```

Points `repo\app` at the previous release and restarts. Migrations are not
reversed — a rollback across a schema change needs care.

## Running it

```powershell
$o = "F:\tl-local-prod\data-en\brochure-extractor\ops\brochure.ps1"
powershell -ExecutionPolicy Bypass -File $o -Stage status

# change a password (hashed by the app itself; signs that user out everywhere)
cd F:\tl-local-prod\data-en\brochure-extractor\repo\app
..\..\tools\node\node.exe node_modules\tsx\dist\cli.mjs --env-file=.env scripts\set-password.mts admin@example.com <new-password>

Restart-Service brochure-ui
Get-Content F:\tl-local-prod\data-en\brochure-extractor\logs\brochure-ui\brochure-ui.out.log -Tail 50 -Wait
```

Database:

```powershell
$env:PGPASSWORD = (Get-Content F:\tl-local-prod\data-en\brochure-extractor\secrets\pg_brochure_app.txt -Raw).Trim()
& F:\tl-local-prod\Programme\postgres\17\bin\psql.exe -h 127.0.0.1 -p 5434 -U brochure -d brochure_extractor
```

## Don't

- **Don't edit files under `repo\app`.** It is a release; the next deploy
  replaces it. Change code in a clone and deploy.
- **Don't touch CDP's folders** (`F:\tl-local-prod\gis\cdp`) or its databases —
  same Postgres, different owner.
- **Don't re-enable WSL.** It was removed from this machine on purpose.

## Gotchas

- `.ps1` files here are **ASCII only** — PowerShell 5 reads BOM-less UTF-8 as
  ANSI and mangles anything else.
- `.env` paths use **forward slashes**: in a double-quoted dotenv value `\n`
  becomes a newline, and Windows paths are full of backslashes.
- Native tools print progress to stderr, which PowerShell 5 treats as an error;
  the scripts decide success by exit code instead.
- **F: has limited space** (~50 GB free at install). Storage grows with every
  uploaded PDF and its page renders.
