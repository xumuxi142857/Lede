#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

PYTHON_BIN="${PYTHON_BIN:-python3}"
if ! command -v "$PYTHON_BIN" >/dev/null 2>&1; then
  echo "[Lede] Python 3.12+ is required."
  exit 1
fi

if [ ! -x ".venv/bin/python" ]; then
  echo "[Lede] Creating Python virtual environment..."
  "$PYTHON_BIN" -m venv .venv
  .venv/bin/python -m pip install --upgrade pip
  .venv/bin/python -m pip install -r backend/requirements.txt
fi

if [ ! -f "frontend/dist/index.html" ]; then
  if ! command -v npm >/dev/null 2>&1; then
    echo "[Lede] Node.js / npm is required to build the frontend bundle once."
    exit 1
  fi
  echo "[Lede] Building frontend..."
  (cd frontend && npm install && npm run build)
fi

export LEDE_HOST="${LEDE_HOST:-127.0.0.1}"
export LEDE_PORT="${LEDE_PORT:-8421}"
URL="http://${LEDE_HOST}:${LEDE_PORT}"
echo "[Lede] Starting server at ${URL}"

if command -v open >/dev/null 2>&1; then
  (sleep 1.2 && open "$URL") &
elif command -v xdg-open >/dev/null 2>&1; then
  (sleep 1.2 && xdg-open "$URL") &
fi

exec .venv/bin/python -m uvicorn lede.main:app --app-dir backend --host "$LEDE_HOST" --port "$LEDE_PORT"
