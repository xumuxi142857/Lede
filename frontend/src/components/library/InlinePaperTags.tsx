import { useEffect, useMemo, useRef, useState } from 'react';
import { Plus, X } from 'lucide-react';
import { useI18n } from '../../i18n';

interface InlinePaperTagsProps {
  paperTitle: string;
  tags: string[];
  allTags: string[];
  onSaveTags: (nextTags: string[]) => Promise<void>;
  onSelectTag?: (tag: string) => void;
}

export function InlinePaperTags({
  paperTitle,
  tags,
  allTags,
  onSaveTags,
  onSelectTag,
}: InlinePaperTagsProps) {
  const zh = useI18n().lang === 'zh';
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!adding) return;
    inputRef.current?.focus();
    const onDown = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) {
        setAdding(false);
        setDraft('');
      }
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [adding]);

  const existingLower = useMemo(() => new Set(tags.map((t) => t.toLowerCase())), [tags]);

  const suggestions = useMemo(() => {
    const q = draft.trim().toLowerCase();
    return allTags
      .filter((t) => !existingLower.has(t.toLowerCase()) && (!q || t.toLowerCase().includes(q)))
      .slice(0, 8);
  }, [allTags, draft, existingLower]);

  const commitTokens = async (raw: string) => {
    const incoming = raw
      .split(/[,，、;；]+/)
      .map((s) => s.trim().replace(/^#+/, '').replace(/\s+/g, ' ').slice(0, 60))
      .filter(Boolean);
    if (incoming.length === 0) {
      setAdding(false);
      setDraft('');
      return;
    }
    const merged = [...tags];
    const seen = new Set(existingLower);
    for (const item of incoming) {
      if (!seen.has(item.toLowerCase())) {
        seen.add(item.toLowerCase());
        merged.push(item);
      }
    }
    setBusy(true);
    try {
      await onSaveTags(merged);
      setDraft('');
      setAdding(false);
    } finally {
      setBusy(false);
    }
  };

  const removeTag = async (target: string) => {
    if (busy) return;
    setBusy(true);
    try {
      await onSaveTags(tags.filter((t) => t !== target));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      ref={boxRef}
      className="relative flex flex-wrap items-center gap-1"
      onClick={(e) => e.stopPropagation()}
    >
      {tags.map((tg) => (
        <span
          key={tg}
          className="group/tag inline-flex max-w-[132px] items-center gap-0.5 rounded-full border border-[var(--border)] bg-[var(--surface-subtle)] py-0.5 pr-1 pl-2 text-[11px] leading-tight text-[var(--ink-secondary)] transition-colors hover:border-[var(--border-strong)]"
        >
          {onSelectTag ? (
            <button
              type="button"
              onClick={() => onSelectTag(tg)}
              title={zh ? `按标签「${tg}」筛选` : `Filter by #${tg}`}
              className="truncate text-left hover:text-[var(--accent)]"
            >
              {tg}
            </button>
          ) : (
            <span className="truncate">{tg}</span>
          )}
          <button
            type="button"
            disabled={busy}
            aria-label={zh ? `移除标签 ${tg}` : `Remove tag ${tg}`}
            onClick={() => void removeTag(tg)}
            className="shrink-0 rounded-full p-0.5 text-[var(--ink-faint)] opacity-60 transition-opacity hover:bg-[var(--shell-hover)] hover:text-[var(--danger)] group-hover/tag:opacity-100"
          >
            <X className="h-2.5 w-2.5" />
          </button>
        </span>
      ))}

      {adding ? (
        <div className="relative z-20">
          <input
            ref={inputRef}
            type="text"
            disabled={busy}
            value={draft}
            maxLength={120}
            aria-label={zh ? `为 ${paperTitle} 添加标签` : `Add tags for ${paperTitle}`}
            placeholder={zh ? '输入标签，回车添加' : 'Tag name, Enter'}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void commitTokens(draft);
              } else if (e.key === 'Escape') {
                e.preventDefault();
                setAdding(false);
                setDraft('');
              }
            }}
            className="w-[148px] rounded-full border border-[var(--accent)] bg-[var(--elevated)] px-2.5 py-0.5 text-[11.5px] text-[var(--ink)] placeholder:text-[var(--ink-faint)] shadow-[var(--shadow-sm)] focus:outline-none"
          />
          <div className="absolute top-full right-0 z-30 mt-1 w-[216px] rounded-xl border border-[var(--border-strong)] bg-[var(--elevated)] p-2 shadow-[var(--shadow-popover)]">
            {suggestions.length > 0 && (
              <div className="mb-1.5 flex flex-wrap gap-1">
                {suggestions.map((sug) => (
                  <button
                    key={sug}
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => void commitTokens(sug)}
                    className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-2 py-0.5 text-[11px] text-[var(--ink-secondary)] hover:border-[var(--accent)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)]"
                  >
                    + {sug}
                  </button>
                ))}
              </div>
            )}
            <p className="text-[10.5px] leading-snug text-[var(--ink-faint)]">
              {zh ? '回车保存 · 逗号分隔可加多个 · Esc 取消' : 'Enter to add · Comma for multiple · Esc'}
            </p>
          </div>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setAdding(true)}
          title={zh ? '添加关键词标签（逗号分隔可一次加多个）' : 'Add keyword tags'}
          className="inline-flex items-center gap-0.5 rounded-full border border-dashed border-[var(--border-strong)] px-2 py-0.5 text-[11px] text-[var(--ink-muted)] opacity-0 transition-all hover:border-[var(--accent)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)] group-hover:opacity-100 focus:opacity-100"
        >
          <Plus className="h-2.5 w-2.5" />
          {tags.length === 0 && <span>{zh ? '标签' : 'Tag'}</span>}
        </button>
      )}
    </div>
  );
}
