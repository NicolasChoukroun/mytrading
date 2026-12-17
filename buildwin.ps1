#Requires -Version 5.1
<#
.SYNOPSIS
  MyTrading - build the standalone Windows desktop app and copy the binaries to Binaries\.

.DESCRIPTION
  The download-and-upload web page is one file, but the same page also runs as a real
  desktop program: an Electron window that loads MyTrading.html, so the app and the
  web site are the same terminal on the same data. This script builds that program on
  Windows and puts the finished installers in Binaries\.

  What it does:

    1. finds Node.js (PATH, or the usual install folders). Node.js 18 or newer is needed;
       https://nodejs.org - install it once and open a new terminal;
    2. installs the build tools (electron and electron-builder) with npm when
       node_modules\ is missing;
    3. runs npm run dist:win, which rebuilds MyTrading.html and packages it with
       electron-builder (--publish never, so nothing is sent anywhere). Electron's and
       electron-builder's files are downloaded the first time, so it needs the network.
       The working output is dist-desktop\;
    4. empties Binaries\ and copies the built executables into it, then checks every
       copy, so Binaries\ always holds the installers of this build and nothing older:

         Binaries\MyTrading-<version>-win-x64-setup.exe     installer: Start-menu and
                                                                 Desktop shortcut, per-user
         Binaries\MyTrading-<version>-win-portable.exe      single .exe, no install

  The installers are unsigned, so Windows SmartScreen asks "More info -> Run anyway" on
  first run. The .exe files in Binaries\ are build output: they are git-ignored and are
  never committed.

  Not on Windows? Run  npm install  then  npm run dist:mac  or  npm run dist:linux  in
  this folder - electron-builder builds for the system it runs on, and writes to
  dist-desktop\ (a macOS .dmg has to be built on macOS).

.PARAMETER SkipInstall
  Do not run npm install; fail if node_modules\ is missing (for an offline rebuild).

.EXAMPLE
  .\buildwin.ps1
  powershell -ExecutionPolicy Bypass -File .\buildwin.ps1      (if scripts are blocked)

.NOTES
  Pure ASCII on purpose: Windows PowerShell 5.1 reads a BOM-less UTF-8 script as ANSI,
  and one accented character would break the file at parse time.
#>
[CmdletBinding()]
param(
  [switch]$SkipInstall
)

$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$Root = $PSScriptRoot

function Step([string]$msg) { Write-Host ''; Write-Host "== $msg" -ForegroundColor Cyan }
function Note([string]$msg) { Write-Host "   $msg" -ForegroundColor DarkGray }
function Fail([string]$msg) { Write-Host ''; Write-Host $msg -ForegroundColor Red; exit 1 }

# Console output in UTF-8, or a path with an accented letter comes back as '?'. Guarded: a
# host without a console has no encoding to set, and that must not stop the build.
try {
  $utf8 = New-Object System.Text.UTF8Encoding($false)
  [Console]::OutputEncoding = $utf8
  $OutputEncoding = $utf8
} catch { }

$Dist     = Join-Path $Root 'dist-desktop'
$Binaries = Join-Path $Root 'Binaries'

# ---------------------------------------------------------------------------
Step 'Reading package.json'

$pkgPath = Join-Path $Root 'package.json'
if (-not (Test-Path -LiteralPath $pkgPath)) { Fail 'package.json is missing - run this from the project folder.' }
$Version = ''
$ProductName = 'MyTrading'
try {
  $pkg = Get-Content -LiteralPath $pkgPath -Raw | ConvertFrom-Json
  $Version = [string]$pkg.version
  if ($pkg.productName) { $ProductName = [string]$pkg.productName }
} catch { }
if (-not $Version) { Fail 'package.json holds no "version": the installers take their name and version from it.' }
Write-Host "   $ProductName $Version"

# ---------------------------------------------------------------------------
Step 'Finding Node.js'

# node.exe is not always on PATH in every window. Find it in the usual install locations
# and add its folder to PATH for this run, so `node` and `npm` resolve below.
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  $candidates = @()
  if ($env:ProgramFiles)        { $candidates += Join-Path $env:ProgramFiles 'nodejs\node.exe' }
  if (${env:ProgramFiles(x86)}) { $candidates += Join-Path ${env:ProgramFiles(x86)} 'nodejs\node.exe' }
  if ($env:NVM_HOME)            { $candidates += Join-Path $env:NVM_HOME 'node.exe' }
  if ($env:APPDATA)             { $candidates += Join-Path $env:APPDATA 'nvm\node.exe' }
  if ($env:ProgramData)         { $candidates += Join-Path $env:ProgramData 'chocolatey\bin\node.exe' }
  if ($env:USERPROFILE) {
    $candidates += Join-Path $env:USERPROFILE 'scoop\apps\nodejs\current\node.exe'
    $candidates += Join-Path $env:USERPROFILE 'scoop\apps\nodejs-lts\current\node.exe'
    $candidates += Join-Path $env:USERPROFILE 'scoop\shims\node.exe'
  }
  foreach ($p in $candidates) {
    if (Test-Path -LiteralPath $p) {
      $env:PATH = (Split-Path $p) + ';' + $env:PATH
      Write-Host "   found Node.js at $p (it was not on PATH)" -ForegroundColor Yellow
      break
    }
  }
}
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Fail @"
   Node.js was not found, and it is needed to build the desktop app.
   Install it once:
       1. open https://nodejs.org
       2. click the button for the LTS release - it downloads a Windows installer (.msi)
       3. run it: Next, Next, Finish (leave "Add to PATH" ticked, it is on by default)
       4. close this window, open a new PowerShell in this folder and run .\buildwin.ps1 again
"@
}

$nodeExe = (Get-Command node).Source
$nodeVer = ''
$prev = $ErrorActionPreference
$ErrorActionPreference = 'Continue'
try { $nodeVer = ([string](& $nodeExe --version 2>$null)).Trim() } finally { $ErrorActionPreference = $prev }
$nodeMajor = 0
if ($nodeVer -match '^v?(\d+)') { $nodeMajor = [int]$Matches[1] }
if ($nodeMajor -lt 18) {
  Fail @"
   Node.js 18 or newer is needed (found $nodeVer).
   Open https://nodejs.org, download the LTS installer for Windows, run it (it upgrades
   in place), then open a new PowerShell in this folder and run .\buildwin.ps1 again.
"@
}
Write-Host "   Node.js $nodeVer"

$npmCandidates = @()
$npmCmd = Get-Command npm.cmd -ErrorAction SilentlyContinue
if ($npmCmd) { $npmCandidates += $npmCmd.Source }
$npmCandidates += (Join-Path (Split-Path $nodeExe) 'npm.cmd')
$npmExe = $npmCandidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
if (-not $npmExe) {
  Fail @"
   npm was not found beside Node.js (it is installed with Node.js).
   Reinstall Node.js from https://nodejs.org (the Windows installer includes npm), open
   a new PowerShell in this folder and run .\buildwin.ps1 again.
"@
}

# npm is a batch file and writes progress to stderr; under 'Stop' that becomes a
# terminating error, so a call is judged by its exit code instead.
function Invoke-Npm([string[]]$NpmArgs, [string]$What, [string]$Hint = '') {
  $soft = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try { & $npmExe @NpmArgs } finally { $ErrorActionPreference = $soft }
  if ($LASTEXITCODE -ne 0) {
    $msg = "{0} failed (exit code {1}). The cause is printed in the lines above. Nothing was copied to Binaries\." -f $What, $LASTEXITCODE
    if ($Hint) { $msg = $msg + "`n" + $Hint }
    Fail $msg
  }
}

# ---------------------------------------------------------------------------
Step 'Installing the build tools'

$haveElectron = Test-Path -LiteralPath (Join-Path $Root 'node_modules\electron')
$haveBuilder  = Test-Path -LiteralPath (Join-Path $Root 'node_modules\electron-builder')
if ($haveElectron -and $haveBuilder) {
  Note 'electron and electron-builder are already installed (node_modules\)'
} elseif ($SkipInstall) {
  Fail 'node_modules\ is missing electron or electron-builder, and -SkipInstall was given. Run without -SkipInstall once (needs the network).'
} else {
  Note 'fetching electron and electron-builder with npm (about 400 MB, the first time only)'
  Invoke-Npm @('install', '--no-audit', '--no-fund') 'npm install'
}

# ---------------------------------------------------------------------------
Step 'Building the desktop app (npm run dist:win)'

# dist:win runs `npm run build` (which rebuilds MyTrading.html from index.html and
# assets\) and then electron-builder --win --publish never. The output is dist-desktop\.
$hint = @"
   If the error mentions symbolic links or a required privilege: turn on Windows
   Developer Mode (Settings > Privacy & security > For developers) or open PowerShell
   with "Run as administrator", then run .\buildwin.ps1 again.
   If it mentions a download failing: check the internet connection and run it again.
"@
Invoke-Npm @('run', 'dist:win') 'npm run dist:win' $hint

# Only the executables of THIS version are copied: an older installer left in
# dist-desktop\ by a previous build (or a different version) never gets in.
$exes = @()
if (Test-Path -LiteralPath $Dist) {
  $exes = @(Get-ChildItem -LiteralPath $Dist -File -Filter "$ProductName-$Version-win-*.exe" | Sort-Object Name)
}
if ($exes.Count -eq 0) {
  Fail "The build finished but put no $ProductName-$Version-win-*.exe in $Dist - nothing was copied to Binaries\."
}

$setup    = @($exes | Where-Object { $_.Name -like '*-setup.exe' })
$portable = @($exes | Where-Object { $_.Name -like '*-portable.exe' })
if ($setup.Count -eq 0)    { Write-Host '   WARNING: no *-setup.exe installer was produced' -ForegroundColor Yellow }
if ($portable.Count -eq 0) { Write-Host '   WARNING: no *-portable.exe was produced' -ForegroundColor Yellow }
foreach ($f in $exes) { Write-Host ("   built  {0,8:N2} MB  {1}" -f ($f.Length / 1MB), $f.Name) }

# ---------------------------------------------------------------------------
Step 'Copying the binaries to Binaries\'

# Binaries\ holds the installers of THIS build only: it is emptied first, so a build of a
# new version never sits beside the old one.
if (Test-Path -LiteralPath $Binaries) {
  try {
    Get-ChildItem -LiteralPath $Binaries -Force | Remove-Item -Recurse -Force -ErrorAction Stop
  } catch {
    Fail ("Binaries\ could not be emptied: {0}`n   A file in it is open (a running MyTrading, an Explorer preview). Close it and run the build again." -f $_.Exception.Message)
  }
} else {
  New-Item -ItemType Directory -Force -Path $Binaries | Out-Null
}

foreach ($f in $exes) {
  Copy-Item -LiteralPath $f.FullName -Destination $Binaries -Force
}

# A copy that did not land is a failed build: Binaries\ is what people run.
foreach ($f in $exes) {
  $dest = Join-Path $Binaries $f.Name
  if (-not (Test-Path -LiteralPath $dest)) { Fail "Copy to Binaries\ failed: $($f.Name)" }
  if ((Get-Item -LiteralPath $dest).Length -ne $f.Length) { Fail "The copy in Binaries\ does not match what was built: $($f.Name)" }
}

# ---------------------------------------------------------------------------
Write-Host ''
Write-Host ("Done - {0} {1}, desktop build" -f $ProductName, $Version) -ForegroundColor Green
Write-Host ''
Write-Host $Binaries -ForegroundColor Cyan
Get-ChildItem -LiteralPath $Binaries -File | Sort-Object Name | ForEach-Object {
  Write-Host ("   {0,8:N2} MB  {1}" -f ($_.Length / 1MB), $_.Name) -ForegroundColor Green
}
Write-Host ''
Write-Host 'The *-setup.exe installs the app (Start menu + Desktop shortcut, per user).' -ForegroundColor DarkGray
Write-Host 'The *-portable.exe runs without installing anything.' -ForegroundColor DarkGray
Write-Host 'The installers are unsigned: if Windows SmartScreen warns, choose "More info" then "Run anyway".' -ForegroundColor DarkGray
Write-Host 'The web page itself needs no build: MyTrading.html works on its own.' -ForegroundColor DarkGray
exit 0
