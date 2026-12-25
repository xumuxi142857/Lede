# -*- mode: python ; coding: utf-8 -*-
"""PyInstaller --onedir build spec for Lede Windows release."""

from pathlib import Path
from PyInstaller.utils.hooks import collect_all

spec_dir = Path(SPECPATH).resolve()
repo_root = spec_dir.parent.parent
frontend_dist = repo_root / "frontend" / "dist"
sample_dir = repo_root / "sample"
staged_models = repo_root / "build" / "staged_models"
icon_file = spec_dir / "lede.ico"

if not (frontend_dist / "index.html").is_file():
    raise SystemExit(f"Frontend dist missing: {frontend_dist}")
if not sample_dir.is_dir():
    raise SystemExit(f"Sample directory missing: {sample_dir}")
onnx_files = sorted(staged_models.glob("*.onnx"))
if not onnx_files:
    raise SystemExit(f"No staged .onnx model found in {staged_models}. Run prepare_model.py first.")
if not icon_file.is_file():
    raise SystemExit(f"Application icon missing: {icon_file}. Run generate_icon.py first.")

datas = [
    (str(frontend_dist), "frontend/dist"),
    (str(sample_dir), "sample"),
    (str(icon_file), "assets"),
]
for model_file in onnx_files:
    datas.append((str(model_file), "models"))
cloud_cfg = repo_root / "lede-cloud.json"
if cloud_cfg.is_file():
    datas.append((str(cloud_cfg), "."))

binaries = []
hiddenimports = [
    "lede",
    "lede.main",
    "lede.services.update_checker",
    "webview",
    "webview.platforms.winforms",
    "webview.platforms.edgechromium",
    "clr",
    "uvicorn.logging",
    "uvicorn.loops",
    "uvicorn.loops.auto",
    "uvicorn.loops.asyncio",
    "uvicorn.protocols",
    "uvicorn.protocols.http",
    "uvicorn.protocols.http.auto",
    "uvicorn.protocols.http.h11_impl",
    "uvicorn.protocols.websockets",
    "uvicorn.protocols.websockets.auto",
    "uvicorn.lifespan",
    "uvicorn.lifespan.on",
    "uvicorn.lifespan.off",
    "anyio._backends._asyncio",
    "multipart",
    "python_multipart",
    "sqlite3",
    "keyring",
    "keyring.backends",
    "keyring.backends.Windows",
    "win32ctypes",
    "win32ctypes.pywin32",
    "win32ctypes.pywin32.win32cred",
]

for pkg in ("pypdfium2", "pypdfium2_raw", "onnxruntime", "webview", "clr_loader", "pythonnet"):
    pkg_datas, pkg_binaries, pkg_hidden = collect_all(pkg)
    datas += pkg_datas
    binaries += pkg_binaries
    hiddenimports += pkg_hidden

a = Analysis(
    [str(spec_dir / "launcher.py")],
    pathex=[str(repo_root / "backend")],
    binaries=binaries,
    datas=datas,
    hiddenimports=hiddenimports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[
        "pytest",
        "_pytest",
        "tkinter",
        "_tkinter",
        "matplotlib",
        "scipy",
        "torch",
        "IPython",
    ],
    noarchive=False,
    optimize=0,
)

pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="Lede",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=False,
    disable_windowed_traceback=False,
    icon=str(icon_file),
)

coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=False,
    name="Lede",
)
