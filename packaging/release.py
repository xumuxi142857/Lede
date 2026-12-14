"""Validate one desktop version and assemble a complete local release directory."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def version_for_build(requested: str = "") -> str:
    source = (ROOT / "backend/lede/__init__.py").read_text("utf-8")
    match = re.search(r'^__version__ = "(\d+\.\d+\.\d+)"$', source, re.M)
    if not match:
        raise ValueError("Expected a stable desktop version")
    version = match[1]
    package = json.loads((ROOT / "frontend/package.json").read_text("utf-8"))
    installer = (ROOT / "packaging/windows/lede.iss").read_text("utf-8")
    if package["version"] != version or f'#define AppVersion "{version}"' not in installer:
        raise ValueError("Backend, frontend and installer versions disagree")
    if requested and requested not in (version, "v" + version):
        raise ValueError("Requested version does not match the source tree")
    return version


def assemble(directory: Path, version: str) -> None:
    names = [f"Lede-Setup-{version}-win64.exe", f"Lede-Portable-{version}-win64.zip",
             f"Lede-Setup-{version}-macos-arm64.dmg", f"Lede-Setup-{version}-macos-x86_64.dmg"]
    sums = []
    for name in names:
        path = directory / name
        if not path.is_file() or path.is_symlink() or not path.stat().st_size:
            raise ValueError(f"Missing or empty package: {name}")
        with path.open("rb") as f:
            digest = hashlib.file_digest(f, "sha256").hexdigest()
        sums.append(f"{digest}  {name}")

    log = (ROOT / "CHANGELOG.md").read_text("utf-8")
    section = re.search(rf"^## \[{re.escape(version)}\][^\n]*\n(.*?)(?=^## |\Z)", log, re.M | re.S)
    if not section:
        raise ValueError("No release notes for this version")
    notes = f"""## Lede v{version}

{section[1].strip()}

### 选择安装包

- Windows 10 / 11（64 位）可选安装版 .exe 或便携版 .zip。升级前请从系统托盘退出，使用便携版时保留 data 文件夹。
- macOS 14 及以上请在苹果菜单的「关于本机」中查看芯片。M 系列选 arm64，Intel 选 x86_64。打开 .dmg 后将 Lede 拖入「应用程序」。
- 所有版本都内置离线版面模型。请用 SHA256SUMS.txt 核对下载。Windows 版本未使用商业签名，Mac 版本采用本地签名，尚未通过 Apple 公证，系统可能拦截首次打开。
"""
    (directory / "SHA256SUMS.txt").write_text("\n".join(sums) + "\n", encoding="ascii", newline="\n")
    (directory / "notes.md").write_text(notes, encoding="utf-8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--assemble", type=Path)
    args = parser.parse_args()
    request = os.getenv("INPUT_VERSION", "")
    if os.getenv("GITHUB_REF_TYPE") == "tag":
        request = os.environ["GITHUB_REF_NAME"]
    version = version_for_build(request)
    if args.assemble:
        assemble(args.assemble, version)
    if os.getenv("GITHUB_OUTPUT"):
        with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as output:
            print(f"version={version}", file=output)
    print(f"Lede v{version}")
