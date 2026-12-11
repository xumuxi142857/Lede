@echo off
setlocal enabledelayedexpansion
chcp 65001 >nul

cd /d "%~dp0"

where python >nul 2>nul
if errorlevel 1 (
    echo [Lede] Python 3.12+ is required. Please install Python and re-run.
    pause
    exit /b 1
)

if not exist ".venv\Scripts\python.exe" (
    echo [Lede] Creating Python virtual environment...
    python -m venv .venv
    if errorlevel 1 exit /b 1
    echo [Lede] Installing backend dependencies...
    ".venv\Scripts\python.exe" -m pip install --upgrade pip
    ".venv\Scripts\python.exe" -m pip install -r backend\requirements.txt
    if errorlevel 1 exit /b 1
)

if not exist "frontend\dist\index.html" (
    where npm.cmd >nul 2>nul
    if errorlevel 1 (
        echo [Lede] Node.js / npm is required to build the frontend bundle once.
        pause
        exit /b 1
    )
    echo [Lede] Installing frontend dependencies and building UI...
    pushd frontend
    call npm.cmd install
    if errorlevel 1 (
        popd
        exit /b 1
    )
    call npm.cmd run build
    if errorlevel 1 (
        popd
        exit /b 1
    )
    popd
)

if "%LEDE_HOST%"=="" set LEDE_HOST=127.0.0.1
if "%LEDE_PORT%"=="" set LEDE_PORT=8421

echo [Lede] Starting server at http://%LEDE_HOST%:%LEDE_PORT%
start "" "http://%LEDE_HOST%:%LEDE_PORT%"
".venv\Scripts\python.exe" -m uvicorn lede.main:app --app-dir backend --host %LEDE_HOST% --port %LEDE_PORT%
