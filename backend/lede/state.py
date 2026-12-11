from __future__ import annotations

from dataclasses import dataclass

from fastapi import Request

from .config import AppConfig
from .db import Database
from .services.job_queue import ParseJobQueue
from .services.layout_detector import LayoutDetector
from .services.llm_client import LLMClient
from .services.model_manager import ModelManager
from .settings_store import SettingsStore


@dataclass
class AppServices:
    config: AppConfig
    db: Database
    settings_store: SettingsStore
    model_manager: ModelManager
    detector: LayoutDetector
    llm_client: LLMClient
    job_queue: ParseJobQueue


def get_services(request: Request) -> AppServices:
    return request.app.state.services
