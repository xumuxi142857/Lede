from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[2]
SAMPLE_DIR = PROJECT_ROOT / "sample"
FRONTEND_DIST_DIR = PROJECT_ROOT / "frontend" / "dist"


@dataclass(frozen=True)
class AppConfig:
    host: str
    port: int
    data_dir: Path
    layout_model_env_path: str
    max_upload_bytes: int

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
    raw_data = os.getenv("LEDE_DATA_DIR", "").strip()
    if raw_data:
        data_dir = Path(raw_data).expanduser()
        if not data_dir.is_absolute():
            data_dir = (PROJECT_ROOT / data_dir).resolve()
    else:
        data_dir = (PROJECT_ROOT / "data").resolve()

    port = int(os.getenv("LEDE_PORT", "8421"))
    max_mb = max(1, int(os.getenv("LEDE_MAX_UPLOAD_MB", "100")))
    return AppConfig(
        host=os.getenv("LEDE_HOST", "127.0.0.1"),
        port=port,
        data_dir=data_dir,
        layout_model_env_path=os.getenv("LEDE_LAYOUT_MODEL_PATH", "").strip(),
        max_upload_bytes=max_mb * 1024 * 1024,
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
