# Brochure Extractor on Windows (QC-only: no extraction, no vision model). ASCII only.
#
#   -Stage setup                      once: folders, tools, python, database, secrets, .env, ACLs, firewall
#   -Stage release -Tar <t> -Commit c unpack a release, install, migrate, seed (if empty), build,
#                                     then switch repo\app to it and (re)start the services
#   -Stage rollback                   point repo\app back at the previous release and restart
#   -Stage status                     services, health, current release
#
# Mirrors F:\tl-local-prod\gis\cdp\ops\10-app.ps1: a release is unpacked into
# repo\releases\<timestamp>, prepared and built THERE, and only then does the
# repo\app junction move to it. A failed build never touches what is running,
# and rolling back is moving the junction back.
#
# ASCII only: PowerShell 5 reads a BOM-less UTF-8 script as ANSI and mangles it.
param(
  [Parameter(Mandatory)][ValidateSet("setup","release","rollback","status","seed")][string]$Stage,
  [string]$Tar,
  [string]$Commit = "unknown"
)
$ErrorActionPreference = "Stop"

$R    = "F:\tl-local-prod\data-en\brochure-extractor"
$CDP  = "F:\tl-local-prod\gis\cdp"
$P    = "F:\tl-local-prod\Programme"
$Port = 3200
$Services = @("brochure-ui", "brochure-export")

$env:PATH = "$R\tools\node;$R\tools\Python312;$P\postgres\17\bin;$env:SystemRoot\System32;$env:SystemRoot;$env:SystemRoot\System32\WindowsPowerShell\v1.0"
$env:npm_config_store_dir = "$R\tools\pnpm-store"
$env:TEMP = "$R\tmp"; $env:TMP = "$R\tmp"
$env:NEXT_TELEMETRY_DISABLED = "1"

function Rand($n) { $chars = [char[]]'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'; $b = New-Object byte[] $n; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); -join ($b | ForEach-Object { $chars[$_ % $chars.Length] }) }
function Must($what) { if ($LASTEXITCODE -ne 0) { throw "$what failed (exit $LASTEXITCODE)" } }
function Say($m) { "==> $m" }
# SQL goes in on stdin, never as -c "...": PowerShell 5 strips embedded double
# quotes from arguments to native programs, so -c 'FROM "user"' reached Postgres
# as FROM user - which is current_user, always one row. The seed check then saw
# "1 user" in an empty table and skipped creating the admin.
function Psql($sql, $user = "postgres", $db = "postgres", $pwFile = "$P\postgres\secrets\pg_superuser.txt") {
  $env:PGPASSWORD = (Get-Content $pwFile -Raw).Trim()
  try { $sql | & psql.exe -h 127.0.0.1 -p 5434 -U $user -d $db -At -v ON_ERROR_STOP=1 } finally { Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue }
}

# -------------------------------------------------------------------- setup --
if ($Stage -eq "setup") {
  Say "folders"
  foreach ($d in "repo\releases","repo\shared","services","storage","logs","tmp","secrets","ops","tools","pyenv") {
    New-Item -ItemType Directory -Force "$R\$d" | Out-Null
  }

  # Own copies, not CDP's: an upgrade of CDP's tools must not change this app.
  Say "tools (copied from CDP)"
  foreach ($t in "node","winsw","Python312") {
    if (-not (Test-Path "$R\tools\$t")) {
      robocopy "$CDP\tools\$t" "$R\tools\$t" /E /NFL /NDL /NJH /NJS /NP | Out-Null
      if ($LASTEXITCODE -ge 8) { throw "copy $t failed (robocopy $LASTEXITCODE)" }
      "  copied $t"
    } else { "  $t present" }
  }
  "  node " + (& node.exe -v) + ", pnpm " + (& "$R\tools\node\pnpm.cmd" -v)

  # Background removal is OpenCV, not a model, so it still works on a QC box.
  Say "python for background removal"
  if (-not (Test-Path "$R\pyenv\bg\Scripts\python.exe")) {
    $ErrorActionPreference = "Continue"
    & "$R\tools\Python312\python.exe" -m venv "$R\pyenv\bg"; Must "venv"
    & "$R\pyenv\bg\Scripts\python.exe" -m pip install -q --disable-pip-version-check opencv-contrib-python-headless numpy scipy 2>&1 | Select-Object -Last 3; Must "pip install"
    $ErrorActionPreference = "Stop"
  }
  & "$R\pyenv\bg\Scripts\python.exe" -c "import cv2, numpy, scipy; print('  cv2', cv2.__version__, 'ximgproc', hasattr(cv2, 'ximgproc'))"

  Say "database (native Postgres 17 on 5434)"
  $pwFile = "$R\secrets\pg_brochure_app.txt"
  if (-not (Test-Path $pwFile)) { Rand 32 | Set-Content -Encoding ascii $pwFile }
  $pw = (Get-Content $pwFile -Raw).Trim()
  if ((Psql "SELECT 1 FROM pg_roles WHERE rolname = 'brochure'") -ne "1") {
    Psql "CREATE ROLE brochure LOGIN PASSWORD '$pw'" | Out-Null; "  role created"
  } else { "  role exists" }
  if ((Psql "SELECT 1 FROM pg_database WHERE datname = 'brochure_extractor'") -ne "1") {
    Psql "CREATE DATABASE brochure_extractor OWNER brochure" | Out-Null; "  database created"
  } else { "  database exists" }

  Say ".env (written once, never printed)"
  $envFile = "$R\repo\shared\.env"
  if (-not (Test-Path $envFile)) {
    # Forward slashes on purpose: in a double-quoted dotenv value \n becomes a
    # newline, and Windows paths are full of backslashes. Node takes either.
    $r = $R -replace '\\','/'
    @"
# Brochure Extractor on Windows, QC-only. Written by ops\brochure.ps1 -Stage setup.
DATABASE_URL="postgresql://brochure:$pw@127.0.0.1:5434/brochure_extractor"
STORAGE_ROOT="$r/storage"
BETTER_AUTH_SECRET="$(Rand 48)"
BETTER_AUTH_URL="http://10.0.0.2:$Port"
AUTH_TRUSTED_ORIGINS="http://10.0.0.2:$Port,http://10.0.0.4:$Port,http://localhost:$Port,http://127.0.0.1:$Port"
# QC only: uploads are stored, nothing is extracted. Read at build time.
NEXT_PUBLIC_PROCESSING_ENABLED="false"
BG_PYTHON="$r/pyenv/bg/Scripts/python.exe"
WORKER_POLL_MS=2000
NODE_ENV=production
"@ | Set-Content -Encoding ascii $envFile
    "  written"
  } else { "  exists - left alone" }
  Remove-Variable pw

  Say "permissions"
  # The services run as NetworkService and may write only where the app writes.
  foreach ($d in "repo","storage","logs","tmp") { icacls "$R\$d" /grant "NT AUTHORITY\NetworkService:(OI)(CI)M" | Out-Null }
  foreach ($d in "tools","pyenv") { icacls "$R\$d" /grant "NT AUTHORITY\NetworkService:(OI)(CI)RX" | Out-Null }
  icacls "$R\secrets" /inheritance:r /grant:r "Administrators:(OI)(CI)F" "SYSTEM:(OI)(CI)F" "$([Security.Principal.WindowsIdentity]::GetCurrent().Name):(OI)(CI)F" | Out-Null
  icacls $envFile /inheritance:r /grant:r "Administrators:F" "SYSTEM:F" "NT AUTHORITY\NetworkService:R" "$([Security.Principal.WindowsIdentity]::GetCurrent().Name):R" | Out-Null
  "  done"

  Say "firewall"
  if (-not (Get-NetFirewallRule -DisplayName "Brochure Extractor $Port" -ErrorAction SilentlyContinue)) {
    New-NetFirewallRule -DisplayName "Brochure Extractor $Port" -Direction Inbound -Protocol TCP -LocalPort $Port -Action Allow -Profile Any | Out-Null; "  rule added"
  } else { "  rule exists" }
  Say "setup complete"
}

# ------------------------------------------------------------------ release --
function Write-Service($id, $name, $desc, $arguments, $app) {
  $dir = "$R\services\$id"
  New-Item -ItemType Directory -Force $dir, "$R\logs\$id" | Out-Null
  Copy-Item "$R\tools\winsw\WinSW-x64.exe" "$dir\$id.exe" -Force
  @"
<service>
  <id>$id</id>
  <name>$name</name>
  <description>$desc</description>
  <executable>$R\tools\node\node.exe</executable>
  <arguments>$arguments</arguments>
  <workingdirectory>$app</workingdirectory>
  <env name="NODE_ENV" value="production"/>
  <env name="NEXT_TELEMETRY_DISABLED" value="1"/>
  <env name="PATH" value="$R\tools\node;$R\pyenv\bg\Scripts;%SystemRoot%\System32;%SystemRoot%"/>
  <env name="TEMP" value="$R\tmp"/>
  <env name="TMP" value="$R\tmp"/>
  <startmode>Automatic</startmode>
  <depend>postgresql-x64-17</depend>
  <onfailure action="restart" delay="5 sec"/>
  <resetfailure>1 hour</resetfailure>
  <stoptimeout>20 sec</stoptimeout>
  <logpath>$R\logs\$id</logpath>
  <log mode="roll-by-size"><sizeThreshold>20480</sizeThreshold><keepFiles>10</keepFiles></log>
  <serviceaccount><domain>NT AUTHORITY</domain><user>NetworkService</user><allowservicelogon>true</allowservicelogon></serviceaccount>
</service>
"@ | Set-Content -Encoding ascii "$dir\$id.xml"
  if (-not (Get-Service $id -ErrorAction SilentlyContinue)) { & "$dir\$id.exe" install | Out-Null; "  installed $id" }
}

function Switch-To($rel) {
  $app = "$R\repo\app"
  foreach ($s in $Services) { if (Get-Service $s -ErrorAction SilentlyContinue) { Stop-Service $s -ErrorAction SilentlyContinue } }
  if (Test-Path $app) { cmd /c rmdir "$app" | Out-Null }
  cmd /c mklink /J "$app" "$rel" | Out-Null
  "  repo\app -> $((Get-Item $app).Target)"
  Write-Service "brochure-ui" "Brochure Extractor (web app)" "Brochure Extractor QC web app on :$Port." "node_modules\next\dist\bin\next start --port $Port --hostname 0.0.0.0" $app
  Write-Service "brochure-export" "Brochure Extractor (export worker)" "Builds media.zip exports and registers uploaded zips." "node_modules\tsx\dist\cli.mjs --env-file=.env workers\export.mts" $app
  foreach ($s in $Services) { Start-Service $s }
  foreach ($i in 1..40) {
    Start-Sleep 2
    try { $r = Invoke-WebRequest -Uri "http://127.0.0.1:$Port/login" -UseBasicParsing -TimeoutSec 5; "  /login -> $($r.StatusCode) after $($i*2)s"; break } catch { }
    if ($i -eq 40) { throw "the web app did not answer on :$Port within 80s - see $R\logs\brochure-ui" }
  }
  Get-Service $Services | Select-Object Name, Status, StartType | Format-Table -AutoSize | Out-String
}

if ($Stage -eq "release") {
  if (-not $Tar -or -not (Test-Path $Tar)) { throw "-Tar must point at a release tarball" }
  if (-not (Test-Path "$R\repo\shared\.env")) { throw "run -Stage setup first" }
  $ts = Get-Date -Format "yyyyMMddTHHmmss"
  $rel = "$R\repo\releases\$ts-$Commit"
  New-Item -ItemType Directory -Force $rel | Out-Null
  Say "unpacking $Commit into $rel"
  & "$env:SystemRoot\System32\tar.exe" -xf $Tar -C $rel; Must "tar"
  Copy-Item "$R\repo\shared\.env" "$rel\.env" -Force
  $Commit | Set-Content -Encoding ascii "$rel\RELEASE"

  Push-Location $rel
  # Native tools write progress to stderr, which PowerShell 5 would treat as a
  # terminating error. Exit codes decide (Must), as in CDP's scripts.
  $ErrorActionPreference = "Continue"
  try {
    Say "pnpm install";   & pnpm.cmd install --frozen-lockfile 2>&1 | Select-Object -Last 4; Must "pnpm install"
    Say "prisma client";  & pnpm.cmd db:generate 2>&1 | Select-Object -Last 2; Must "prisma generate"
    Say "migrations";     & pnpm.cmd db:deploy 2>&1 | Select-Object -Last 3; Must "migrate deploy"
    $users = Psql 'SELECT count(*) FROM "user"' "brochure" "brochure_extractor" "$R\secrets\pg_brochure_app.txt"
    if ($users -eq "0") {
      Say "seeding the admin"
      $env:SEED_ADMIN_EMAIL = "admin@example.com"; $env:SEED_ADMIN_PASSWORD = "1234567890"
      & node.exe node_modules\tsx\dist\cli.mjs --env-file=.env prisma\seed.ts 2>&1 | Select-Object -Last 3; Must "seed"
      Remove-Item Env:SEED_ADMIN_PASSWORD
    } else { "  $users users already - no seed" }
    Say "build";          & pnpm.cmd build 2>&1 | Select-Object -Last 6; Must "build"
  } finally { Pop-Location; $ErrorActionPreference = "Stop" }

  Say "switching to the new release"
  Switch-To $rel

  # Keep the last five releases; older ones are only disk.
  $current = (Get-Item "$R\repo\app").Target
  Get-ChildItem "$R\repo\releases" -Directory | Sort-Object Name -Descending | Select-Object -Skip 5 |
    Where-Object { $_.FullName -ne $current } | ForEach-Object { Remove-Item $_.FullName -Recurse -Force; "  pruned $($_.Name)" }
  Remove-Item $Tar -Force -ErrorAction SilentlyContinue
  Say "released $Commit"
}

# ----------------------------------------------------------------- rollback --
if ($Stage -eq "rollback") {
  $current = (Get-Item "$R\repo\app").Target
  $all = Get-ChildItem "$R\repo\releases" -Directory | Sort-Object Name -Descending
  $idx = [array]::IndexOf(@($all.FullName), "$current")
  if ($idx -lt 0 -or $idx + 1 -ge $all.Count) { throw "no earlier release to roll back to" }
  Say "rolling back to $($all[$idx + 1].Name)"
  Switch-To $all[$idx + 1].FullName
}

# --------------------------------------------------------------------- seed --
if ($Stage -eq "seed") {
  $users = Psql 'SELECT count(*) FROM "user"' "brochure" "brochure_extractor" "$R\secrets\pg_brochure_app.txt"
  if ($users -ne "0") { "$users users already - no seed" } else {
    Push-Location "$R\repo\app"
    $ErrorActionPreference = "Continue"
    try {
      $env:SEED_ADMIN_EMAIL = "admin@example.com"; $env:SEED_ADMIN_PASSWORD = "1234567890"
      & node.exe node_modules\tsx\dist\cli.mjs --env-file=.env prisma\seed.ts 2>&1 | Select-Object -Last 3; Must "seed"
      Remove-Item Env:SEED_ADMIN_PASSWORD
    } finally { Pop-Location; $ErrorActionPreference = "Stop" }
  }
}

# ------------------------------------------------------------------- status --
if ($Stage -eq "status") {
  Get-Service $Services -ErrorAction SilentlyContinue | Select-Object Name, Status, StartType | Format-Table -AutoSize | Out-String
  if (Test-Path "$R\repo\app") { "release: " + (Get-Content "$R\repo\app\RELEASE" -ErrorAction SilentlyContinue) + "  (" + (Get-Item "$R\repo\app").Target + ")" }
  try { $r = Invoke-WebRequest -Uri "http://127.0.0.1:$Port/login" -UseBasicParsing -TimeoutSec 5; "web: $($r.StatusCode)" } catch { "web: not answering" }
}
