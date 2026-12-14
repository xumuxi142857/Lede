#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
if [[ ! -d packaging/macos ]]; then
  cd ../..
fi

# Finder starts Terminal with a limited PATH. Include common native Python locations.
export PATH="/Library/Frameworks/Python.framework/Versions/3.12/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
if ! command -v python3.12 >/dev/null; then
  echo '请先安装 Python 3.12，再打开本文件。需要 macOS 14 或更高版本。'
  echo 'Install Python 3.12 from python.org, then reopen this file.'
  exit 1
fi

python3.12 -m venv build/venv-mac
PYTHON="$PWD/build/venv-mac/bin/python"
if [[ -d wheels ]]; then
  "$PYTHON" -m pip install --no-index --only-binary=:all: --find-links wheels -r packaging/macos/requirements-build.txt
else
  "$PYTHON" -m pip install -r packaging/macos/requirements-build.txt
fi

if [[ -f frontend/package.json ]]; then
  (cd frontend && npm ci && npm run build)
fi
"$PYTHON" packaging/macos/build.py
open "$PWD/release"
