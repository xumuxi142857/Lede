from __future__ import annotations

from contextlib import closing
import json
import logging
import shutil
import sqlite3
import tempfile
import os
import sys
import uuid
from dataclasses import dataclass
from pathlib import Path


def is_frozen() -> bool:
    """Return True when running inside a PyInstaller bundle."""
    return bool(getattr(sys, "frozen", False))


def get_bundle_root() -> Path:
    """Return directory holding read-only bundled assets (frontend, sample, models)."""
    if is_frozen():
        meipass = getattr(sys, "_MEIPASS", None)
        if meipass:
            return Path(meipass).resolve()
        return Path(sys.executable).resolve().parent
    return Path(__file__).resolve().parents[2]


def get_exec_dir() -> Path:
    """Return directory containing Lede.exe when frozen, or repo root in source mode."""
    if is_frozen():
        return Path(sys.executable).resolve().parent
    return Path(__file__).resolve().parents[2]


def is_portable() -> bool:
    """Return True when packaged executable sits alongside a portable.flag marker."""
    return sys.platform != "darwin" and is_frozen() and (get_exec_dir() / "portable.flag").is_file()


def get_state_dir() -> Path:
    """Return per-user launcher metadata/log directory (outside read-only install dir)."""
    if is_portable():
        return get_exec_dir()
    if is_frozen():
        if sys.platform == "darwin":
            return (Path.home() / "Library" / "Application Support" / "Lede").resolve()
        if sys.platform == "win32":
            base = os.getenv("LOCALAPPDATA", "").strip()
            root = Path(base) if base else (Path.home() / "AppData" / "Local")
            return (root / "Lede").resolve()
        xdg = os.getenv("XDG_DATA_HOME", "").strip()
        root = Path(xdg) if xdg else (Path.home() / ".local" / "share")
        return (root / "lede").resolve()
    return (Path(__file__).resolve().parents[2] / "data").resolve()


def get_launcher_config_path() -> Path:
    return get_state_dir() / "launcher.json"


def read_configured_data_dir() -> Path | None:
    cfg_path = get_launcher_config_path()
    if not cfg_path.is_file():
        return None
    try:
        raw = json.loads(cfg_path.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError):
        return None
    if not isinstance(raw, dict):
        return None
    value = str(raw.get("data_dir") or "").strip()
    if not value:
        return None
    candidate = Path(value).expanduser()
    if not candidate.is_absolute():
        candidate = get_exec_dir() / candidate
    try:
        return candidate.resolve()
    except OSError:
        return None


def ensure_writable_dir(target: Path) -> Path:
    resolved = target.expanduser().resolve()
    resolved.mkdir(parents=True, exist_ok=True)
    probe = resolved / f".lede-write-check-{uuid.uuid4().hex}"
    try:
        probe.write_bytes(b"ok")
    finally:
        if probe.exists():
            try:
                probe.unlink()
            except OSError:
                pass
    return resolved


def write_configured_data_dir(target: Path, *, copy_from: Path | None = None) -> Path:
    resolved = ensure_writable_dir(target)
    cfg_path = get_launcher_config_path()
    cfg_path.parent.mkdir(parents=True, exist_ok=True)
    existing: dict = {}
    if cfg_path.is_file():
        try:
            loaded = json.loads(cfg_path.read_text(encoding="utf-8-sig"))
            if isinstance(loaded, dict):
                existing = loaded
        except (OSError, ValueError):
            existing = {}
    existing["data_dir"] = str(resolved)
    if copy_from is None:
        existing.pop("copy_from", None)
    else:
        existing["copy_from"] = str(copy_from.resolve())
    tmp = cfg_path.with_name(f"{cfg_path.name}.{uuid.uuid4().hex}.tmp")
    tmp.write_text(json.dumps(existing, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, cfg_path)
    return resolved


_LIBRARY_FILES = ("papers", "models", "settings.json", "lede.db")


def has_library_files(folder: Path) -> bool:
    return any((folder / name).exists() for name in (*_LIBRARY_FILES, "lede.db-wal", "lede.db-shm"))


def _finish_pending_copy(target: Path) -> Path:
    """Run before the server starts. On failure keep using the original library."""
    raw = json.loads(get_launcher_config_path().read_text(encoding="utf-8-sig"))
    if not raw.get("copy_from"):
        return target
    source = Path(raw["copy_from"]).resolve()
    if not (source / "lede.db").is_file():
        raise FileNotFoundError(f"Cannot find the original Lede library at {source}")
    try:
        if source == target or source in target.parents or target in source.parents or has_library_files(target):
            raise ValueError("The new data folder is no longer empty or overlaps the old library.")
        ensure_writable_dir(target)
        with tempfile.TemporaryDirectory(prefix=".lede-move-", dir=target) as work:
            stage = Path(work)
            with closing(sqlite3.connect(str(source / "lede.db"))) as src, closing(
                sqlite3.connect(str(stage / "lede.db"))
            ) as dst:
                src.backup(dst)
                if dst.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
                    raise ValueError("The copied database failed its integrity check.")
            for name in ("papers", "models"):
                if (source / name).is_dir():
                    shutil.copytree(source / name, stage / name)
            if (source / "settings.json").is_file():
                shutil.copy2(source / "settings.json", stage / "settings.json")
            for name in _LIBRARY_FILES:
                if (stage / name).exists():
                    if (target / name).exists():
                        raise FileExistsError(name)
                    (stage / name).rename(target / name)
        write_configured_data_dir(target)
        return target
    except (OSError, sqlite3.Error, ValueError):
        logging.getLogger(__name__).exception("Data migration failed. Retaining the original library.")
        write_configured_data_dir(source)
        return source


def resolve_data_dir() -> tuple[Path, str]:
    raw_data = os.getenv("LEDE_DATA_DIR", "").strip()
    if raw_data:
        data_dir = Path(raw_data).expanduser()
        if not data_dir.is_absolute():
            data_dir = get_exec_dir() / data_dir
        return data_dir.resolve(), "env"
    if is_frozen():
        configured = read_configured_data_dir()
        if configured is not None:
            return _finish_pending_copy(configured), "launcher"
        if is_portable():
            return (get_exec_dir() / "data").resolve(), "portable"
        return (get_state_dir() / "data").resolve(), "default"
    return (Path(__file__).resolve().parents[2] / "data").resolve(), "dev"


def can_change_data_dir() -> bool:
    return is_frozen() and not os.getenv("LEDE_DATA_DIR", "").strip()


PROJECT_ROOT = get_bundle_root()
SAMPLE_DIR = PROJECT_ROOT / "sample"
FRONTEND_DIST_DIR = PROJECT_ROOT / "frontend" / "dist"
BUNDLED_MODELS_DIR = PROJECT_ROOT / "models"


@dataclass(frozen=True)
class AppConfig:
    host: str
    port: int
    data_dir: Path
    layout_model_env_path: str
    max_upload_bytes: int
    bundled_models_dir: Path = BUNDLED_MODELS_DIR
    data_dir_source: str = "dev"

    @property
    def db_path(self) -> Path:
        return self.data_dir / "lede.db"

    @property
    def settings_path(self) -> Path:
        return self.data_dir / "settings.json"

    @property
    def models_dir(self) -> Path:
        return self.data_dir / "models"

    @property
    def papers_dir(self) -> Path:
        return self.data_dir / "papers"

    @property
    def backups_tmp_dir(self) -> Path:
        return self.data_dir / "backups_tmp"

    def ensure_dirs(self) -> None:
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.models_dir.mkdir(parents=True, exist_ok=True)
        self.papers_dir.mkdir(parents=True, exist_ok=True)
        self.backups_tmp_dir.mkdir(parents=True, exist_ok=True)

    def paper_dir(self, paper_id: str) -> Path:
        return safe_resolve(self.papers_dir, paper_id)


def load_config() -> AppConfig:
    data_dir, source = resolve_data_dir()
    port = int(os.getenv("LEDE_PORT", "8421"))
    max_mb = max(1, int(os.getenv("LEDE_MAX_UPLOAD_MB", "100")))
    return AppConfig(
        host=os.getenv("LEDE_HOST", "127.0.0.1"),
        port=port,
        data_dir=data_dir,
        layout_model_env_path=os.getenv("LEDE_LAYOUT_MODEL_PATH", "").strip(),
        max_upload_bytes=max_mb * 1024 * 1024,
        bundled_models_dir=get_bundle_root() / "models",
        data_dir_source=source,
    )


def safe_resolve(base: Path, *parts: str) -> Path:
    """Resolve child path under base, rejecting traversal outside base."""
    base_resolved = base.resolve()
    candidate = base_resolved
    for part in parts:
        cleaned = part.replace("\\", "/")
        if cleaned.startswith("/") or (len(cleaned) >= 2 and cleaned[1] == ":"):
            raise ValueError(f"Absolute path rejected: {part}")
        candidate = candidate / cleaned
    resolved = candidate.resolve()
    if resolved != base_resolved and base_resolved not in resolved.parents:
        raise ValueError(f"Path traversal rejected: {parts}")
    return resolved
