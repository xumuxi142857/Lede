from __future__ import annotations

import json
import os
import threading
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, Field

from .models import ThemeId

PROVIDER_PRESETS: tuple[dict, ...] = (
    {
        "id": "deepseek",
        "name": "DeepSeek",
        "tag_zh": "常用",
        "tag_en": "Popular",
        "base_url": "https://api.deepseek.com/v1",
        "default_model": "deepseek-chat",
        "models": ["deepseek-chat", "deepseek-reasoner"],
        "requires_key": True,
        "key_placeholder": "sk-…",
        "docs_url": "https://platform.deepseek.com/api_keys",
    },
    {
        "id": "qwen",
        "name": "通义千问 Qwen",
        "tag_zh": "阿里云百炼",
        "tag_en": "Alibaba Cloud",
        "base_url": "https://dashscope.aliyuncs.com/compatible-mode/v1",
        "default_model": "qwen-plus",
        "models": ["qwen-flash", "qwen-turbo", "qwen-plus"],
        "requires_key": True,
        "key_placeholder": "sk-…",
        "docs_url": "https://bailian.console.aliyun.com/",
    },
    {
        "id": "zhipu",
        "name": "智谱 GLM",
        "tag_zh": "智谱开放平台",
        "tag_en": "Zhipu AI",
        "base_url": "https://open.bigmodel.cn/api/paas/v4",
        "default_model": "glm-4.5-air",
        "models": ["glm-4-flash", "glm-4.5-air", "glm-4.5"],
        "requires_key": True,
        "key_placeholder": "id.secret…",
        "docs_url": "https://open.bigmodel.cn/",
    },
    {
        "id": "kimi",
        "name": "Kimi",
        "tag_zh": "月之暗面",
        "tag_en": "Moonshot",
        "base_url": "https://api.moonshot.cn/v1",
        "default_model": "kimi-k2-turbo-preview",
        "models": ["kimi-k2-turbo-preview", "moonshot-v1-8k"],
        "requires_key": True,
        "key_placeholder": "sk-…",
        "docs_url": "https://platform.moonshot.cn/console/api-keys",
    },
    {
        "id": "siliconflow",
        "name": "硅基流动",
        "tag_zh": "SiliconFlow",
        "tag_en": "SiliconFlow",
        "base_url": "https://api.siliconflow.cn/v1",
        "default_model": "deepseek-ai/DeepSeek-V3",
        "models": ["deepseek-ai/DeepSeek-V3", "Qwen/Qwen2.5-7B-Instruct"],
        "requires_key": True,
        "key_placeholder": "sk-…",
        "docs_url": "https://cloud.siliconflow.cn/",
    },
    {
        "id": "gemini",
        "name": "Gemini",
        "tag_zh": "Google",
        "tag_en": "Google AI",
        "base_url": "https://generativelanguage.googleapis.com/v1beta/openai",
        "default_model": "gemini-2.5-flash",
        "models": ["gemini-2.5-flash-lite", "gemini-2.5-flash"],
        "requires_key": True,
        "key_placeholder": "AIza…",
        "docs_url": "https://aistudio.google.com/apikey",
    },
    {
        "id": "openai",
        "name": "OpenAI",
        "tag_zh": "OpenAI",
        "tag_en": "Official",
        "base_url": "https://api.openai.com/v1",
        "default_model": "gpt-4o-mini",
        "models": ["gpt-4.1-nano", "gpt-4.1-mini", "gpt-4o-mini"],
        "requires_key": True,
        "key_placeholder": "sk-proj-…",
        "docs_url": "https://platform.openai.com/api-keys",
    },
    {
        "id": "ollama",
        "name": "Ollama",
        "tag_zh": "本地，免 Key",
        "tag_en": "Local, no key",
        "base_url": "http://127.0.0.1:11434/v1",
        "default_model": "qwen2.5:7b",
        "models": ["qwen2.5:7b", "llama3.1:8b", "gemma3:4b"],
        "requires_key": False,
        "key_placeholder": "",
        "docs_url": "https://ollama.com/",
    },
    {
        "id": "custom",
        "name": "自定义",
        "tag_zh": "OpenAI 兼容地址",
        "tag_en": "Custom endpoint",
        "base_url": "",
        "default_model": "",
        "models": [],
        "requires_key": True,
        "key_placeholder": "sk-…",
        "docs_url": "",
    },
)

PRESET_BY_ID: dict[str, dict] = {p["id"]: p for p in PROVIDER_PRESETS}


class ProviderProfile(BaseModel):
    # Selecting a preset alone does not configure a local server.
    saved_explicitly: bool = False
    base_url: str = ""
    api_key: str = ""
    model: str = ""


class LLMSettings(BaseModel):
    base_url: str = "https://api.deepseek.com/v1"
    api_key: str = ""
    model: str = "deepseek-chat"
    target_language: str = "简体中文"


class ParserSettings(BaseModel):
    custom_model_path: str = ""
    panel_confidence: float = Field(default=0.22, ge=0.15, le=0.55)


class PreferencesSettings(BaseModel):
    language: Literal["zh", "en"] = "zh"
    theme: ThemeId = "editorial"


class MetadataSettings(BaseModel):
    auto_online_metadata: bool = True
    auto_llm_metadata: bool = False


class AppSettings(BaseModel):
    active_provider: str = "deepseek"
    providers: dict[str, ProviderProfile] = Field(default_factory=dict)
    llm: LLMSettings = Field(default_factory=LLMSettings)
    parser: ParserSettings = Field(default_factory=ParserSettings)
    preferences: PreferencesSettings = Field(default_factory=PreferencesSettings)
    metadata: MetadataSettings = Field(default_factory=MetadataSettings)


def mask_secret(value: str) -> str:
    stripped = value.strip()
    if not stripped:
        return ""
    if len(stripped) <= 8:
        return "•" * len(stripped)
    return f"{stripped[:4]}••••{stripped[-4:]}"


def is_masked_placeholder(value: str) -> bool:
    return "••••" in value


def _guess_provider_id(base_url: str) -> str:
    low = base_url.strip().lower()
    if "deepseek.com" in low:
        return "deepseek"
    if "dashscope" in low:
        return "qwen"
    if "bigmodel.cn" in low:
        return "zhipu"
    if "moonshot.cn" in low:
        return "kimi"
    if "siliconflow" in low:
        return "siliconflow"
    if "generativelanguage.googleapis.com" in low:
        return "gemini"
    if "api.openai.com" in low:
        return "openai"
    if "127.0.0.1:11434" in low or "localhost:11434" in low:
        return "ollama"
    return "custom"


def _ensure_synced(settings: AppSettings) -> AppSettings:
    if settings.active_provider not in PRESET_BY_ID:
        settings.active_provider = "custom"
    # Backfill profile dict seamlessly when upgrading from a single-LLM settings.json.
    if not settings.providers and (settings.llm.api_key or settings.llm.base_url):
        guessed = _guess_provider_id(settings.llm.base_url)
        settings.active_provider = guessed
        settings.providers[guessed] = ProviderProfile(
            base_url=settings.llm.base_url,
            api_key=settings.llm.api_key,
            model=settings.llm.model,
        )
    preset = PRESET_BY_ID[settings.active_provider]
    profile = settings.providers.get(settings.active_provider)
    if profile is None:
        profile = ProviderProfile(
            base_url=preset["base_url"],
            api_key="",
            model=preset["default_model"],
        )
        settings.providers[settings.active_provider] = profile
    settings.llm.base_url = profile.base_url
    settings.llm.api_key = profile.api_key
    settings.llm.model = profile.model
    return settings


class SettingsStore:
    def __init__(self, path: Path) -> None:
        self._path = path
        self._lock = threading.Lock()

    def load(self) -> AppSettings:
        with self._lock:
            if not self._path.exists():
                return _ensure_synced(AppSettings())
            try:
                raw = json.loads(self._path.read_text(encoding="utf-8"))
                return _ensure_synced(AppSettings.model_validate(raw))
            except Exception:
                return _ensure_synced(AppSettings())

    def save(self, settings: AppSettings) -> AppSettings:
        synced = _ensure_synced(settings)
        with self._lock:
            self._path.parent.mkdir(parents=True, exist_ok=True)
            tmp = self._path.with_suffix(".json.tmp")
            payload = json.dumps(synced.model_dump(), ensure_ascii=False, indent=2)
            tmp.write_text(payload, encoding="utf-8")
            os.replace(tmp, self._path)
            return synced

    def get_provider_profile(self, provider_id: str) -> ProviderProfile:
        s = self.load()
        pid = provider_id if provider_id in PRESET_BY_ID else s.active_provider
        preset = PRESET_BY_ID[pid]
        saved = s.providers.get(pid)
        if saved is not None:
            return saved
        return ProviderProfile(base_url=preset["base_url"], api_key="", model=preset["default_model"])

    def to_public_dict(self, settings: AppSettings | None = None) -> dict:
        s = _ensure_synced(settings or self.load())
        active_preset = PRESET_BY_ID.get(s.active_provider, PRESET_BY_ID["custom"])
        provider_list = []
        for preset in PROVIDER_PRESETS:
            pid = preset["id"]
            prof = s.providers.get(pid)
            base_url = prof.base_url if prof is not None else preset["base_url"]
            model = prof.model if prof is not None else preset["default_model"]
            key = prof.api_key if prof is not None else ""
            has_key = bool(key.strip())
            # Older builds materialized the defaults just by clicking Ollama.
            saved_local = prof is not None and (
                prof.saved_explicitly or base_url != preset["base_url"] or model != preset["default_model"]
            )
            configured = bool(base_url.strip() and model.strip() and (
                has_key if preset["requires_key"] else saved_local
            ))
            provider_list.append(
                {
                    "id": pid,
                    "name": preset["name"],
                    "tag_zh": preset["tag_zh"],
                    "tag_en": preset["tag_en"],
                    "base_url": base_url,
                    "default_base_url": preset["base_url"],
                    "model": model,
                    "default_model": preset["default_model"],
                    "models": list(preset["models"]),
                    "requires_key": preset["requires_key"],
                    "key_placeholder": preset["key_placeholder"],
                    "docs_url": preset["docs_url"],
                    "has_api_key": has_key,
                    "api_key_preview": mask_secret(key),
                    "configured": configured,
                }
            )
        return {
            "active_provider": s.active_provider,
            "active_provider_name": active_preset["name"],
            "providers": provider_list,
            "llm": {
                "base_url": s.llm.base_url,
                "model": s.llm.model,
                "target_language": s.llm.target_language,
                "has_api_key": bool(s.llm.api_key.strip()),
                "api_key_preview": mask_secret(s.llm.api_key),
            },
            "parser": s.parser.model_dump(),
            "preferences": s.preferences.model_dump(),
            "metadata": s.metadata.model_dump(),
        }

    def update_from_payload(
        self,
        *,
        active_provider: str | None = None,
        provider_id: str | None = None,
        llm_base_url: str | None = None,
        llm_api_key: str | None = None,
        clear_api_key: bool = False,
        llm_model: str | None = None,
        llm_target_language: str | None = None,
        custom_model_path: str | None = None,
        panel_confidence: float | None = None,
        language: Literal["zh", "en"] | None = None,
        theme: ThemeId | None = None,
        auto_online_metadata: bool | None = None,
        auto_llm_metadata: bool | None = None,
    ) -> AppSettings:
        current = self.load()
        if active_provider is not None and active_provider in PRESET_BY_ID:
            current.active_provider = active_provider

        target_pid = (
            provider_id
            if (provider_id is not None and provider_id in PRESET_BY_ID)
            else current.active_provider
        )
        preset = PRESET_BY_ID[target_pid]
        profile = current.providers.get(target_pid)
        if profile is None:
            profile = ProviderProfile(
                base_url=preset["base_url"],
                api_key="",
                model=preset["default_model"],
            )
            current.providers[target_pid] = profile

        if llm_base_url is not None or llm_model is not None:
            profile.saved_explicitly = True
        if llm_base_url is not None:
            profile.base_url = llm_base_url.strip()
        if clear_api_key:
            profile.api_key = ""
        elif llm_api_key is not None:
            trimmed = llm_api_key.strip()
            if trimmed and not is_masked_placeholder(trimmed):
                profile.api_key = trimmed
        if llm_model is not None:
            profile.model = llm_model.strip()

        if llm_target_language is not None and llm_target_language.strip():
            current.llm.target_language = llm_target_language.strip()
        if custom_model_path is not None:
            current.parser.custom_model_path = custom_model_path.strip()
        if panel_confidence is not None:
            current.parser.panel_confidence = float(panel_confidence)
        if language is not None:
            current.preferences.language = language
        if theme is not None:
            current.preferences.theme = theme
        if auto_online_metadata is not None:
            current.metadata.auto_online_metadata = bool(auto_online_metadata)
        if auto_llm_metadata is not None:
            current.metadata.auto_llm_metadata = bool(auto_llm_metadata)
        return self.save(current)
