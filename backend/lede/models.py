from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field, field_validator


ReadingStatus = Literal["unread", "reading", "done"]
HighlightStyle = Literal["highlight", "underline", "wavy"]
VocabKind = Literal["word", "expression"]
HighlightColor = Literal["amber", "sage", "slate", "rose"]
CardField = Literal["", "problem", "method", "benchmarks", "findings", "limitations"]
PaperRole = Literal["", "motivation", "baseline", "method", "dataset", "survey", "related"]
CARD_FIELDS: tuple[str, ...] = ("problem", "method", "benchmarks", "findings", "limitations")
PAPER_ROLES: tuple[str, ...] = ("motivation", "baseline", "method", "dataset", "survey", "related")
ThemeId = Literal["editorial", "sepia", "mist", "graphite", "frost", "blush", "midnight", "umber", "custom"]
CollectionColor = Literal["", "sage", "amber", "slate", "rose", "violet", "teal"]


class PaperCard(BaseModel):
    role: PaperRole = ""
    problem: str = Field(default="", max_length=2000)
    method: str = Field(default="", max_length=2000)
    benchmarks: str = Field(default="", max_length=2000)
    findings: str = Field(default="", max_length=2000)
    limitations: str = Field(default="", max_length=2000)


class PaperCardPatch(BaseModel):
    role: PaperRole | None = None
    problem: str | None = Field(default=None, max_length=2000)
    method: str | None = Field(default=None, max_length=2000)
    benchmarks: str | None = Field(default=None, max_length=2000)
    findings: str | None = Field(default=None, max_length=2000)
    limitations: str | None = Field(default=None, max_length=2000)


class CollectionMatrixConfig(BaseModel):
    columns: list[str] | None = Field(default=None, max_length=16)
    default_view: Literal["list", "matrix"] | None = None


class PaperUpdateRequest(BaseModel):
    title: str | None = Field(default=None, max_length=500)
    authors: list[str] | None = None
    venue: str | None = Field(default=None, max_length=300)
    venue_short: str | None = Field(default=None, max_length=60)
    year: int | None = Field(default=None, ge=1800, le=2100)
    clear_year: bool = False
    doi: str | None = Field(default=None, max_length=200)
    arxiv_id: str | None = Field(default=None, max_length=100)
    abstract: str | None = Field(default=None, max_length=15000)
    one_liner: str | None = Field(default=None, max_length=600)
    card: PaperCardPatch | None = None
    reading_status: ReadingStatus | None = None
    starred: bool | None = None
    star_level: int | None = Field(default=None, strict=True, ge=0, le=3)
    note_md: str | None = Field(default=None, max_length=500000)
    last_block_id: str | None = Field(default=None, max_length=80)
    last_read_excerpt: str | None = Field(default=None, max_length=400)
    scroll_ratio: float | None = Field(default=None, ge=0.0, le=1.0)
    collection_ids: list[str] | None = None
    tags: list[str] | None = None


class CollectionCreateRequest(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    parent_id: str | None = None
    color: CollectionColor = ""

    @field_validator("name")
    @classmethod
    def strip_name(cls, v: str) -> str:
        s = v.strip()
        if not s:
            raise ValueError("Collection name cannot be empty")
        return s


class CollectionUpdateRequest(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    parent_id: str | None = None
    move_to_root: bool = False
    sort_order: int | None = None
    color: CollectionColor | None = None
    note_md: str | None = Field(default=None, max_length=500000)
    matrix_config: CollectionMatrixConfig | None = None

    @field_validator("name")
    @classmethod
    def strip_name(cls, v: str | None) -> str | None:
        if v is None:
            return None
        s = v.strip()
        if not s:
            raise ValueError("Collection name cannot be empty")
        return s


# Hard length guardrails enforcing on-demand word/sentence translation only (no full-text endpoint).
class WordTranslateRequest(BaseModel):
    paper_id: str | None = None
    word: str = Field(min_length=1, max_length=120)
    sentence: str = Field(min_length=1, max_length=1200)

    @field_validator("word", "sentence")
    @classmethod
    def clean_non_empty(cls, v: str) -> str:
        s = " ".join(v.split())
        if not s:
            raise ValueError("Field cannot be empty")
        return s


class SelectionTranslateRequest(BaseModel):
    paper_id: str | None = None
    text: str = Field(min_length=1, max_length=1800)
    context: str = Field(default="", max_length=2000)

    @field_validator("text")
    @classmethod
    def clean_text(cls, v: str) -> str:
        s = " ".join(v.split())
        if not s:
            raise ValueError("Selection cannot be empty")
        return s


class HighlightCreateRequest(BaseModel):
    block_id: str = Field(min_length=1, max_length=80)
    start_offset: int = Field(ge=0)
    end_offset: int = Field(gt=0)
    quote: str = Field(min_length=1, max_length=4000)
    color: HighlightColor = "amber"
    style: HighlightStyle = "highlight"
    comment: str = Field(default="", max_length=4000)
    card_field: CardField = ""


class HighlightUpdateRequest(BaseModel):
    color: HighlightColor | None = None
    style: HighlightStyle | None = None
    comment: str | None = Field(default=None, max_length=4000)
    card_field: CardField | None = None


class VocabCreateRequest(BaseModel):
    paper_id: str = Field(min_length=1, max_length=80)
    block_id: str = Field(min_length=1, max_length=80)
    start_offset: int = Field(ge=0)
    end_offset: int = Field(gt=0)
    kind: VocabKind = "word"
    term: str = Field(min_length=1, max_length=1800)
    lemma: str = Field(default="", max_length=160)
    phonetic: str = Field(default="", max_length=120)
    pos: str = Field(default="", max_length=60)
    meaning: str = Field(default="", max_length=1800)
    source_sentence: str = Field(min_length=1, max_length=4000)

    @field_validator("term", "source_sentence")
    @classmethod
    def require_text(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("A term and source are required.")
        return value.strip()


VocabLevel = Literal["new", "learning", "known"]


class VocabMasteryUpdate(BaseModel):
    mastery: VocabLevel


class VocabNoteUpdate(BaseModel):
    note: str = Field(max_length=4000)


class VocabMeaningUpdate(BaseModel):
    meaning: str = Field(min_length=1, max_length=1800)

    @field_validator("meaning")
    @classmethod
    def strip_meaning(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("A meaning is required.")
        return value.strip()


class PinnedTranslationCreateRequest(BaseModel):
    block_id: str = Field(min_length=1, max_length=80)
    start_offset: int = Field(ge=0)
    end_offset: int = Field(gt=0)
    source_text: str = Field(min_length=1, max_length=2000)
    translation: str = Field(min_length=1, max_length=4000)
    note: str = Field(default="", max_length=1000)


class PinnedTranslationUpdateRequest(BaseModel):
    collapsed: bool | None = None
    note: str | None = Field(default=None, max_length=1000)


class SettingsUpdateRequest(BaseModel):
    active_provider: str | None = Field(default=None, max_length=60)
    provider_id: str | None = Field(default=None, max_length=60)
    llm_base_url: str | None = Field(default=None, max_length=500)
    llm_api_key: str | None = Field(default=None, max_length=500)
    clear_api_key: bool = False
    llm_model: str | None = Field(default=None, max_length=200)
    llm_target_language: str | None = Field(default=None, max_length=80)
    custom_model_path: str | None = Field(default=None, max_length=1000)
    panel_confidence: float | None = Field(default=None, ge=0.15, le=0.55)
    language: Literal["zh", "en"] | None = None
    theme: ThemeId | None = None
    auto_online_metadata: bool | None = None
    auto_llm_metadata: bool | None = None


class TestLLMRequest(BaseModel):
    provider_id: str | None = None
    base_url: str | None = None
    api_key: str | None = None
    model: str | None = None


class DataDirUpdateRequest(BaseModel):
    path: str = Field(min_length=1, max_length=1000)
    copy_existing: bool = True


class ArxivImportRequest(BaseModel):
    online_metadata: bool = False
    llm_metadata: bool = False
    items: list[str] = Field(min_length=1, max_length=20)
    collection_id: str | None = None
    force: bool = False


class BatchRefreshMetadataRequest(BaseModel):
    paper_ids: list[str] = Field(default_factory=list, max_length=200)
    missing_only: bool = False
    online_metadata: bool = True
    llm_metadata: bool = False


class BatchPapersUpdateRequest(BaseModel):
    paper_ids: list[str] = Field(min_length=1, max_length=200)
    reading_status: ReadingStatus | None = None
    role: PaperRole | None = None
    add_collection_id: str | None = None
    remove_collection_id: str | None = None
    add_tags: list[str] | None = None
