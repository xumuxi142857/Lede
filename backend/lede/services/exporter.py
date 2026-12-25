from __future__ import annotations

import csv
import io
import json


def export_paper_markdown(
    paper: dict,
    *,
    collections: list[str],
    tags: list[str],
    highlights: list[dict],
    pinned: list[dict],
) -> str:
    authors = json.loads(paper.get("authors_json") or "[]")
    lines = [f"# {paper['title']}", ""]
    lines.append("| Field | Value |")
    lines.append("| --- | --- |")
    if authors:
        lines.append(f"| Authors | {', '.join(authors)} |")
    if paper.get("venue"):
        short = f" ({paper['venue_short']})" if paper.get("venue_short") and paper["venue_short"] != paper["venue"] else ""
        lines.append(f"| Venue | {paper['venue']}{short} |")
    if paper.get("year"):
        lines.append(f"| Year | {paper['year']} |")
    if paper.get("doi"):
        lines.append(f"| DOI | {paper['doi']} |")
    if paper.get("arxiv_id"):
        lines.append(f"| arXiv | {paper['arxiv_id']} |")
    lines.append(f"| Status | {paper.get('reading_status', 'unread')} |")
    if collections:
        lines.append(f"| Collections | {', '.join(collections)} |")
    if tags:
        lines.append(f"| Tags | {', '.join(f'#{t}' for t in tags)} |")
    lines.append("")

    if paper.get("one_liner"):
        lines.extend(["## Takeaway", "", f"> {paper['one_liner'].strip()}", ""])

    card_raw = paper.get("card_json")
    if card_raw:
        try:
            card = json.loads(card_raw) if isinstance(card_raw, str) else card_raw
        except Exception:
            card = {}
        if isinstance(card, dict):
            card_labels = (
                ("role", "Role"),
                ("problem", "Research Problem"),
                ("method", "Method"),
                ("benchmarks", "Benchmarks & Datasets"),
                ("findings", "Key Findings"),
                ("limitations", "Limitations & Gaps"),
            )
            card_lines = [f"- **{label}**: {card[k].strip()}" for k, label in card_labels if isinstance(card.get(k), str) and card[k].strip()]
            if card_lines:
                lines.extend(["## Research Card", "", *card_lines, ""])

    if paper.get("note_md", "").strip():
        lines.extend(["## Notes", "", paper["note_md"].strip(), ""])

    if highlights:
        lines.extend(["## Highlights & Comments", ""])
        for hl in highlights:
            style = hl.get("style", "highlight")
            parts = [hl["color"]]
            if style != "highlight":
                parts.append(style)
            if hl.get("card_field"):
                parts.append(f"card:{hl['card_field']}")
            label = " · ".join(parts)
            lines.append(f"- **[{label}]** “{hl['quote'].strip()}”")
            if hl.get("comment", "").strip():
                lines.append(f"  - Note: {hl['comment'].strip()}")
        lines.append("")

    if pinned:
        lines.extend(["## Pinned Translations", ""])
        for p in pinned:
            lines.append(f"> {p['source_text'].strip()}")
            lines.append(f">")
            lines.append(f"> {p['translation'].strip()}")
            if p.get("note", "").strip():
                lines.append(f"> — *{p['note'].strip()}*")
            lines.append("")

    return "\n".join(lines).rstrip() + "\n"


def export_vocab_markdown(entries: list[dict]) -> str:
    lines = ["# Lede Vocabulary", ""]
    if not entries:
        lines.append("_No saved words yet._")
        return "\n".join(lines) + "\n"
    for item in entries:
        phon = f" `{item['phonetic']}`" if item.get("phonetic") else ""
        pos = f" *{item['pos']}*" if item.get("pos") else ""
        kind = " *expression*" if item.get("kind") == "expression" else ""
        meaning = f" — {item['meaning']}" if item.get("meaning") else ""
        lines.append(f"- **{item['term']}**{kind}{phon}{pos}{meaning} · {item.get('mastery', 'new')}")
        if item.get("note"):
            lines.append("  - Note: " + item["note"].replace("\n", "\n    "))
        if item.get("source_sentence"):
            src = item.get("paper_title", "")
            suffix = f" ({src})" if src else ""
            lines.append(f"  - “{item['source_sentence'].strip()}”{suffix}")
    lines.append("")
    return "\n".join(lines)


def export_vocab_csv(entries: list[dict]) -> bytes:
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(["term", "lemma", "phonetic", "pos", "meaning", "source_sentence", "paper_title", "created_at", "mastery", "kind", "note"])
    for item in entries:
        writer.writerow(
            [
                item.get("term", ""),
                item.get("lemma", ""),
                item.get("phonetic", ""),
                item.get("pos", ""),
                item.get("meaning", ""),
                item.get("source_sentence", ""),
                item.get("paper_title", ""),
                item.get("created_at", ""),
                item.get("mastery", "new"),
                item.get("kind", "word"),
                item.get("note", ""),
            ]
        )
    # UTF-8 with BOM so Excel on Windows displays Chinese meanings cleanly on double-click.
    return ("\ufeff" + buf.getvalue()).encode("utf-8")
