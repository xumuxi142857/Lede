"""Create and test the Lede DMG on a native macOS host, without publishing."""
from __future__ import annotations

import json
import os
import platform
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
HERE = ROOT / "packaging" / "macos"
BUILD = ROOT / "build" / "macos"
sys.path.insert(0, str(ROOT / "backend"))

from lede import __version__  # noqa: E402
from lede.services.model_manager import DEFAULT_MODEL_SPEC  # noqa: E402


def run(*args, **kwargs):
    return subprocess.run(args, cwd=ROOT, check=True, **kwargs)


def smoke(app: Path) -> None:
    """Use fresh state and the bundled model, even on a developer's personal Mac."""
    with tempfile.TemporaryDirectory(prefix="lede-test-") as scratch:
        work = Path(scratch)
        report = work / "report.json"
        env = {k: v for k, v in os.environ.items() if not k.startswith(("LEDE_", "PYTHON"))}
        env.update(HOME=scratch, LEDE_DATA_DIR=str(work / "data"))
        result = subprocess.run(
            [app / "Contents/MacOS/Lede", "--smoke-test", "--smoke-webview", "--smoke-report", report],
            cwd=work, env=env, timeout=240,
        )
        info = json.loads(report.read_text("utf-8")) if report.exists() else {}
        print("Bundled reader check", info, flush=True)
        if (result.returncode or not info.get("ok") or not info.get("ui_verified")
                or info.get("model_state") != "ready" or info.get("version") != __version__
                or not Path(info["model_path"]).resolve().is_relative_to(app.resolve())):
            raise SystemExit("The bundled application did not pass its startup check.")


def main() -> None:
    if sys.platform != "darwin" or sys.version_info[:2] != (3, 12):
        raise SystemExit("Build on macOS with Python 3.12.")
    arch = platform.machine()
    if arch not in ("arm64", "x86_64") or os.getenv("LEDE_BUILD_ARCH", arch) != arch:
        raise SystemExit(f"Unexpected Python architecture {arch}. Use a native Python 3.12.")
    if arch == "x86_64" and subprocess.getoutput("sysctl -in sysctl.proc_translated").strip() == "1":
        raise SystemExit("Launch Terminal and Python natively, outside Rosetta.")
    if int(platform.mac_ver()[0].split(".")[0]) < 14:
        raise SystemExit("Lede requires macOS 14 or newer.")
    if not (ROOT / "frontend/dist/index.html").is_file():
        raise SystemExit("Build frontend/dist first (npm ci and npm run build in frontend).")
    identity = os.getenv("LEDE_SIGN_IDENTITY")
    profile = os.getenv("LEDE_NOTARY_PROFILE")
    if profile and not identity:
        raise SystemExit("Notarization requires a Developer ID Application identity.")

    BUILD.mkdir(parents=True, exist_ok=True)
    tools = ROOT / "packaging/windows"
    run(sys.executable, tools / "prepare_model.py")
    run(sys.executable, tools / "generate_icon.py", "--output", BUILD / "Lede.icns")
    model = ROOT / "build/staged_models" / DEFAULT_MODEL_SPEC.local_filename
    env = dict(os.environ, LEDE_STAGED_MODEL=str(model), LEDE_BUILD_VERSION=__version__)
    run(sys.executable, "-m", "PyInstaller", "--noconfirm", "--clean",
        "--distpath", BUILD / "dist", "--workpath", BUILD / "work", HERE / "lede.spec", env=env)
    app = BUILD / "dist/Lede.app"
    # PyInstaller signs nested Mach-O files and the bundle, ad hoc for local testing.
    run("codesign", "--verify", "--deep", "--strict", "--verbose=2", app)
    run("lipo", app / "Contents/MacOS/Lede", "-verify_arch", arch)
    smoke(app)

    release = ROOT / "release"
    release.mkdir(exist_ok=True)
    output = release / f"Lede-Setup-{__version__}-macos-{arch}.dmg"
    with tempfile.TemporaryDirectory(dir=release) as temp:
        folder = Path(temp) / "image"
        folder.mkdir()
        run("ditto", app, folder / "Lede.app")
        (folder / "Applications").symlink_to("/Applications", target_is_directory=True)
        dmg = Path(temp) / output.name
        run("hdiutil", "create", "-volname", "Lede", "-srcfolder", folder, "-format", "UDZO", dmg)
        if identity:
            run("codesign", "--sign", identity, "--timestamp", dmg)
        if profile:
            run("xcrun", "notarytool", "submit", dmg, "--keychain-profile", profile, "--wait")
            run("xcrun", "stapler", "staple", dmg)
            run("xcrun", "stapler", "validate", dmg)
        run("hdiutil", "verify", dmg)
        dmg.replace(output)
    print("Built", output)


if __name__ == "__main__":
    main()
