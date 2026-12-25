# -*- mode: python ; coding: utf-8 -*-
"""Build a native, self-contained Cocoa app with no system Python dependency."""
import os
import platform
from pathlib import Path
from PyInstaller.utils.hooks import collect_all, collect_data_files

repo = Path(SPECPATH).resolve().parents[1]
windows = repo / "packaging/windows"
model = Path(os.environ["LEDE_STAGED_MODEL"])
version = os.environ["LEDE_BUILD_VERSION"]
icon = str(repo / "build/macos/Lede.icns")
identity = os.getenv("LEDE_SIGN_IDENTITY") or None
datas = [
    (str(repo / "frontend/dist"), "frontend/dist"),
    (str(repo / "sample"), "sample"),
    (str(model), "models"),
    (str(repo / "LICENSE"), "licenses"),
    *([(str(repo / "lede-cloud.json"), ".")] if (repo / "lede-cloud.json").is_file() else []),
    *collect_data_files("webview", includes=["js/**"]),
]
hidden = [
    "webview.platforms.cocoa", "AppKit", "Foundation", "WebKit", "UniformTypeIdentifiers",
    "PyObjCTools.AppHelper", "objc", "anyio._backends._asyncio",
    "uvicorn.logging", "uvicorn.loops.auto", "uvicorn.loops.asyncio",
    "uvicorn.protocols.http.auto", "uvicorn.protocols.http.h11_impl",
    "uvicorn.protocols.websockets.auto", "uvicorn.lifespan.on", "uvicorn.lifespan.off",
    "multipart", "python_multipart", "sqlite3",
    "keyring", "keyring.backends", "keyring.backends.macOS", "keyring.backends.macOS.api",
]
binaries = []
for package in ("pypdfium2", "pypdfium2_raw", "onnxruntime"):
    data, libs, imports = collect_all(package)
    datas += data
    binaries += libs
    hidden += imports

a = Analysis(
    [str(windows / "launcher.py")], pathex=[str(repo / "backend")],
    binaries=binaries, datas=datas, hiddenimports=hidden,
    excludes=["pytest", "_pytest", "tkinter", "_tkinter", "matplotlib", "scipy",
              "torch", "IPython", "webview.platforms.winforms", "webview.platforms.qt"],
)
exe = EXE(
    PYZ(a.pure), a.scripts, [], name="Lede", exclude_binaries=True,
    console=False, upx=False, target_arch=platform.machine(), codesign_identity=identity,
)
bundle = COLLECT(exe, a.binaries, a.datas, name="Lede", upx=False)
app = BUNDLE(
    bundle, name="Lede.app", icon=icon,
    bundle_identifier="io.github.xumuxi142857.Lede", version=version,
    info_plist={
        "CFBundleShortVersionString": version,
        "CFBundleVersion": version,
        "CFBundleDisplayName": "Lede",
        "LSApplicationCategoryType": "public.app-category.education",
        "LSMinimumSystemVersion": "14.0",
        "NSHighResolutionCapable": True,
        "NSAppTransportSecurity": {"NSAllowsLocalNetworking": True},
    },
)
