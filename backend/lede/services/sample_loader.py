from __future__ import annotations

import hashlib
import json
import shutil
import uuid

from ..config import SAMPLE_DIR, AppConfig
from ..db import Database, sync_paper_fts, utc_now


def _cache_key(kind: str, target_lang: str, source_text: str, context: str) -> str:
    norm_src = " ".join(source_text.lower().split())
    norm_ctx = " ".join(context.lower().split())
    ctx_hash = hashlib.sha256(norm_ctx.encode("utf-8")).hexdigest()[:16]
    raw = f"{kind}|{target_lang.strip().lower()}|{norm_src}|{ctx_hash}"
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def load_sample_paper(config: AppConfig, db: Database) -> dict:
    """Copy the pre-built multimodal sentiment analysis sample paper into the local library (zero model / zero key)."""
    meta_file = SAMPLE_DIR / "metadata.json"
    blocks_src = SAMPLE_DIR / "blocks.json"
    pdf_src = SAMPLE_DIR / "source.pdf"
    assets_src = SAMPLE_DIR / "assets"
    if not (meta_file.is_file() and blocks_src.is_file() and pdf_src.is_file()):
        raise FileNotFoundError("Bundled sample paper assets are missing.")

    # Return existing sample paper if already present rather than cluttering duplicates on double-click.
    with db.connect() as conn:
        existing = conn.execute("SELECT id FROM papers WHERE is_sample = 1 LIMIT 1").fetchone()
        if existing is not None:
            return {"id": existing["id"], "created": False}

    paper_id = f"p_{uuid.uuid4().hex[:12]}"
    paper_dir = config.paper_dir(paper_id)
    assets_dst = paper_dir / "assets"
    assets_dst.mkdir(parents=True, exist_ok=True)

    shutil.copy2(pdf_src, paper_dir / "source.pdf")
    if assets_src.is_dir():
        for f in assets_src.iterdir():
            if f.is_file():
                shutil.copy2(f, assets_dst / f.name)

    meta = json.loads(meta_file.read_text(encoding="utf-8"))
    blocks_text = blocks_src.read_text(encoding="utf-8").replace("__PAPER_ID__", paper_id)
    (paper_dir / "blocks.json").write_text(blocks_text, encoding="utf-8")
    parsed = json.loads(blocks_text)

    now = utc_now()
    authors = meta.get("authors", [])
    first_author = authors[0] if len(authors) >= 1 else ""
    second_author = authors[1] if len(authors) >= 2 else ""

    with db.connect() as conn:
        # Ensure a sample collection exists for immediate visual hierarchy.
        col_name = meta.get("collection", "多模态情感分析")
        col_row = conn.execute("SELECT id FROM collections WHERE name = ? AND parent_id IS NULL", (col_name,)).fetchone()
        if col_row is None:
            col_id = f"c_{uuid.uuid4().hex[:10]}"
            conn.execute(
                "INSERT INTO collections(id, name, parent_id, sort_order, created_at) VALUES (?, ?, NULL, 0, ?)",
                (col_id, col_name, now),
            )
        else:
            col_id = col_row["id"]

        conn.execute(
            """
            INSERT INTO papers(
                id, title, authors_json, first_author, second_author, venue, venue_short,
                year, doi, arxiv_id, abstract, meta_sources_json, one_liner, reading_status,
                starred, star_level, parse_status, parse_progress, page_count, pdf_filename, note_md,
                body_text, is_sample, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'reading', 1, 1, 'ready', 100, ?, ?, ?, ?, 1, ?, ?)
            """,
            (
                paper_id,
                meta["title"],
                json.dumps(authors, ensure_ascii=False),
                first_author,
                second_author,
                meta.get("venue", ""),
                meta.get("venue_short", ""),
                meta.get("year"),
                meta.get("doi", ""),
                meta.get("arxiv_id", ""),
                meta.get("abstract", ""),
                json.dumps({k: "lookup" for k in ("title", "authors", "venue", "year")}, ensure_ascii=False),
                meta.get("one_liner", ""),
                int(parsed.get("page_count", 2)),
                meta.get("pdf_filename", "sample_multimodal_sentiment.pdf"),
                meta.get("note_md", ""),
                parsed.get("plain_text", ""),
                now,
                now,
            ),
        )
        conn.execute(
            "INSERT OR IGNORE INTO paper_collections(paper_id, collection_id) VALUES (?, ?)",
            (paper_id, col_id),
        )
        for tag_name in meta.get("tags", []):
            t_row = conn.execute("SELECT id FROM tags WHERE name = ?", (tag_name,)).fetchone()
            if t_row is None:
                tid = f"t_{uuid.uuid4().hex[:8]}"
                conn.execute("INSERT INTO tags(id, name) VALUES (?, ?)", (tid, tag_name))
            else:
                tid = t_row["id"]
            conn.execute("INSERT OR IGNORE INTO paper_tags(paper_id, tag_id) VALUES (?, ?)", (paper_id, tid))

        _seed_words(conn, meta, parsed)

        sync_paper_fts(conn, paper_id)

    return {"id": paper_id, "created": True}

def _seed_words(conn, meta: dict, parsed: dict) -> None:
    # Cache keys include the sentence. The example tip mentions both of the method terms.
    tip = next((b["text"] for b in parsed["blocks"] if b["id"] == "p1-b5"), "")
    now = utc_now()
    for seed in meta.get("cached_words", []):
        word = seed["word"]
        contexts = [seed["sentence"]]
        if word in tip:
            contexts.append(tip)
        for sentence in contexts:
            ctx_hash = hashlib.sha256(" ".join(sentence.lower().split()).encode()).hexdigest()[:16]
            for lang, payload in seed["translations"].items():
                conn.execute(
                    """
                    INSERT OR IGNORE INTO translation_cache(
                        cache_key, kind, target_lang, source_text, context_hash, payload_json, model, created_at
                    ) VALUES (?, 'word', ?, ?, ?, ?, 'sample-cache', ?)
                    """,
                    (_cache_key("word", lang, word, sentence), lang, word, ctx_hash,
                     json.dumps(payload, ensure_ascii=False), now),
                )


def refresh_sample_words(db: Database) -> None:
    """Upgrade existing demo libraries without replacing their paper, notes or highlights."""
    with db.connect() as conn:
        if not conn.execute("SELECT 1 FROM papers WHERE is_sample = 1 LIMIT 1").fetchone():
            return
        meta, blocks = SAMPLE_DIR / "metadata.json", SAMPLE_DIR / "blocks.json"
        if meta.is_file() and blocks.is_file():
            _seed_words(conn, json.loads(meta.read_text("utf-8")), json.loads(blocks.read_text("utf-8")))
