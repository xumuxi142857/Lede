[CmdletBinding()]
param(
    [string]$Version = "",
    [string]$Python = "",
    [switch]$SkipFrontend,
    [switch]$SkipSmokeTest,
    [switch]$RequireInstaller
)

$ErrorActionPreference = "Stop"

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$PackDir = $PSScriptRoot

if (-not $Version) {
    $initText = Get-Content (Join-Path $RepoRoot "backend\lede\__init__.py") -Raw -Encoding UTF8
    if ($initText -match '__version__\s*=\s*"([^"]+)"') {
        $Version = $Matches[1]
    } else {
        throw "Could not determine version from backend/lede/__init__.py"
    }
}
$Version = $Version.TrimStart("v")

if (-not $Python) {
    $venvPy = Join-Path $RepoRoot ".venv\Scripts\python.exe"
    $Python = if (Test-Path $venvPy) { $venvPy } else { "python" }
}

Write-Host "[Lede] Building Windows release v$Version using $Python"

if (-not $SkipFrontend) {
    Write-Host "[Lede] Building frontend bundle..."
    Push-Location (Join-Path $RepoRoot "frontend")
    try {
        npm.cmd run build
        if ($LASTEXITCODE -ne 0) { throw "Frontend build failed (exit $LASTEXITCODE)" }
    } finally {
        Pop-Location
    }
}

Write-Host "[Lede] Staging verified PP-DocLayoutV3-FP16 model..."
& $Python (Join-Path $PackDir "prepare_model.py") --out-dir (Join-Path $RepoRoot "build\staged_models")
if ($LASTEXITCODE -ne 0) { throw "Model staging failed (exit $LASTEXITCODE)" }

Write-Host "[Lede] Generating lede.ico..."
& $Python (Join-Path $PackDir "generate_icon.py") --output (Join-Path $PackDir "lede.ico")
if ($LASTEXITCODE -ne 0) { throw "Icon generation failed (exit $LASTEXITCODE)" }

$pyWork = Join-Path $RepoRoot "build\pyinstaller"
$distRoot = Join-Path $RepoRoot "dist"
$appDist = Join-Path $distRoot "Lede"
if (Test-Path $pyWork) { Remove-Item $pyWork -Recurse -Force }
if (Test-Path $appDist) { Remove-Item $appDist -Recurse -Force }

Write-Host "[Lede] Running PyInstaller..."
& $Python -m PyInstaller --noconfirm --clean --workpath $pyWork --distpath $distRoot (Join-Path $PackDir "lede.spec")
if ($LASTEXITCODE -ne 0) { throw "PyInstaller failed (exit $LASTEXITCODE)" }

$exePath = Join-Path $appDist "Lede.exe"
if (-not (Test-Path $exePath)) {
    throw "Expected executable not found: $exePath"
}

if (-not $SkipSmokeTest) {
    Write-Host "[Lede] Running packaged smoke test..."
    $smokeData = Join-Path $RepoRoot "build\smoke-data"
    $smokeReport = Join-Path $RepoRoot "build\smoke-report.json"
    if (Test-Path $smokeData) { Remove-Item $smokeData -Recurse -Force }
    if (Test-Path $smokeReport) { Remove-Item $smokeReport -Force }
    $prevDataEnv = $env:LEDE_DATA_DIR
    try {
        $env:LEDE_DATA_DIR = $smokeData
        $proc = Start-Process -FilePath $exePath -ArgumentList @("--smoke-test", "--smoke-report", $smokeReport) -Wait -PassThru
        if (Test-Path $smokeReport) {
            Write-Host "[Lede] Smoke report: $(Get-Content $smokeReport -Raw -Encoding UTF8)"
        }
        if ($proc.ExitCode -ne 0) {
            throw "Packaged smoke test failed with exit code $($proc.ExitCode)"
        }
    } finally {
        if ($null -eq $prevDataEnv) {
            Remove-Item Env:LEDE_DATA_DIR -ErrorAction SilentlyContinue
        } else {
            $env:LEDE_DATA_DIR = $prevDataEnv
        }
        if (Test-Path $smokeData) { Remove-Item $smokeData -Recurse -Force }
    }
}

$releaseDir = Join-Path $RepoRoot "release"
New-Item -ItemType Directory -Force -Path $releaseDir | Out-Null

$portableZip = Join-Path $releaseDir "Lede-Portable-$Version-win64.zip"
$portableStage = Join-Path $RepoRoot "build\portable"
if (Test-Path $portableStage) { Remove-Item $portableStage -Recurse -Force }
if (Test-Path $portableZip) { Remove-Item $portableZip -Force }

Write-Host "[Lede] Creating portable archive $portableZip ..."
$portableApp = Join-Path $portableStage "Lede"
New-Item -ItemType Directory -Force -Path $portableApp | Out-Null
Copy-Item (Join-Path $appDist "*") $portableApp -Recurse -Force
Set-Content -Path (Join-Path $portableApp "portable.flag") -Value "Keep this file next to Lede.exe to store data in .\data by default." -Encoding ASCII
Copy-Item (Join-Path $RepoRoot "LICENSE") (Join-Path $portableApp "LICENSE.txt") -Force

Add-Type -AssemblyName System.IO.Compression.FileSystem
[System.IO.Compression.ZipFile]::CreateFromDirectory(
    $portableStage,
    $portableZip,
    [System.IO.Compression.CompressionLevel]::Optimal,
    $false
)
Remove-Item $portableStage -Recurse -Force

$isccCandidates = @(
    (Get-Command "ISCC.exe" -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source -ErrorAction SilentlyContinue),
    (Get-Command "iscc" -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source -ErrorAction SilentlyContinue),
    "C:\Program Files (x86)\Inno Setup 6\ISCC.exe",
    "C:\Program Files\Inno Setup 6\ISCC.exe"
) | Where-Object { $_ -and (Test-Path $_) }

$iscc = $isccCandidates | Select-Object -First 1
if ($iscc) {
    Write-Host "[Lede] Building Inno Setup installer with $iscc ..."
    & $iscc "/DAppVersion=$Version" (Join-Path $PackDir "lede.iss")
    if ($LASTEXITCODE -ne 0) { throw "Inno Setup build failed (exit $LASTEXITCODE)" }
} elseif ($RequireInstaller) {
    throw "Inno Setup 6 (ISCC.exe) not found."
} else {
    Write-Warning "Inno Setup 6 (ISCC.exe) not found; skipped Setup.exe (portable zip is ready)."
}

$artifacts = Get-ChildItem $releaseDir -File | Where-Object { $_.Name -like "Lede-*-$Version-win64.*" } | Sort-Object Name
$sumLines = foreach ($f in $artifacts) {
    $hash = (Get-FileHash -Path $f.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
    "$hash  $($f.Name)"
}
Set-Content -Path (Join-Path $releaseDir "SHA256SUMS.txt") -Value $sumLines -Encoding ASCII

Write-Host "[Lede] Release outputs:"
Get-ChildItem $releaseDir -File | ForEach-Object {
    $mb = [math]::Round($_.Length / 1MB, 1)
    Write-Host "  - $($_.Name) ($mb MB)"
}
