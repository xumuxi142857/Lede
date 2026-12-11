"""Stage and SHA-256 verify PP-DocLayoutV3-FP16 ONNX model for offline packaging."""
from __future__ import annotations

import argparse
import hashlib
import os
import shutil
import sys
import uuid
from pathlib import Path
from urllib.request import Request, urlopen

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT / "backend"))

from lede.services.model_manager import DEFAULT_MODEL_SPEC, verify_model_file  # noqa: E402


def _try_copy(src: Path, dst: Path) -> bool:
    if not src.is_file():
        return False
    try:
        verify_model_file(src, DEFAULT_MODEL_SPEC)
    except ValueError as exc:
        print(f"Skipping unverified local model {src}: {exc}")
        return False
    dst.parent.mkdir(parents=True, exist_ok=True)
    tmp = dst.with_name(f"{dst.name}.{uuid.uuid4().hex}.part")
    try:
        shutil.copy2(src, tmp)
        os.replace(tmp, dst)
    finally:
        if tmp.exists():
            tmp.unlink(missing_ok=True)
    print(f"Reused verified model from {src}")
    return True


def _download(dst: Path) -> None:
    dst.parent.mkdir(parents=True, exist_ok=True)
    errors: list[str] = []
    spec = DEFAULT_MODEL_SPEC
    for url in spec.download_urls():
        tmp = dst.with_name(f"{dst.name}.{uuid.uuid4().hex}.part")
        print(f"Downloading {spec.name} from {url} ...")
        try:
            req = Request(url, headers={"User-Agent": "Lede-Packager/1.0"})
            hasher = hashlib.sha256()
            received = 0
            with urlopen(req, timeout=120) as resp, tmp.open("wb") as fh:
                while True:
                    chunk = resp.read(1024 * 1024)
                    if not chunk:
                        break
                    received += len(chunk)
                    if received > spec.expected_bytes:
                        raise ValueError(f"Exceeded expected size {spec.expected_bytes}")
                    fh.write(chunk)
                    hasher.update(chunk)
            if received != spec.expected_bytes:
                raise ValueError(f"Incomplete download: {received}/{spec.expected_bytes} bytes")
            digest = hasher.hexdigest()
            if digest != spec.sha256:
                raise ValueError(f"SHA-256 mismatch: {digest} != {spec.sha256}")
            os.replace(tmp, dst)
            print(f"Verified model saved to {dst} ({received} bytes)")
            return
        except Exception as exc:
            errors.append(f"{url}: {exc}")
            tmp.unlink(missing_ok=True)
    raise RuntimeError("Failed to prepare bundled layout model: " + "; ".join(errors))


def main() -> None:
    parser = argparse.ArgumentParser(description="Prepare verified layout ONNX model.")
    parser.add_argument(
        "--out-dir",
        type=Path,
        default=REPO_ROOT / "build" / "staged_models",
        help="Output directory receiving the verified ONNX file.",
    )
    parser.add_argument(
        "--source",
        type=Path,
        default=None,
        help="Optional local copy to reuse instead of downloading.",
    )
    args = parser.parse_args()
    target = args.out_dir / DEFAULT_MODEL_SPEC.local_filename

    if target.is_file():
        try:
            verify_model_file(target, DEFAULT_MODEL_SPEC)
            print(f"Staged model already verified: {target}")
            return
        except ValueError as exc:
            print(f"Removing invalid staged model: {exc}")
            target.unlink(missing_ok=True)

    candidates: list[Path] = []
    if args.source is not None:
        candidates.append(args.source)
    env_src = os.getenv("LEDE_LOCAL_MODEL_SOURCE", "").strip()
    if env_src:
        candidates.append(Path(env_src))
    candidates.append(REPO_ROOT / "data" / "models" / DEFAULT_MODEL_SPEC.local_filename)

    for cand in candidates:
        if _try_copy(cand, target):
            return

    _download(target)


if __name__ == "__main__":
    main()
