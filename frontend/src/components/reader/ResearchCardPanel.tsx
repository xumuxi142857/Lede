import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUpRight, Check, CornerDownLeft, FileDown, Loader2, Sparkles, X } from 'lucide-react';
import type { ActiveCardField, Highlight, Paper, PaperCard, PaperRole } from '../../api/types';
import { useI18n } from '../../i18n';
import {
  CARD_FIELD_META,
  CARD_FIELD_ORDER,
  PAPER_ROLE_META,
  PAPER_ROLE_ORDER,
  cardFieldLabel,
  normalizeCard,
  paperRoleLabel,
} from '../knowledge/researchCardMeta';

interface ResearchCardPanelProps {
  paper: Paper;
  highlights: Highlight[];
  pageByBlock: Map<string, number>;
  onSaveCard: (patch: { one_liner?: string; card?: Partial<PaperCard> }) => Promise<void>;
  onJumpToHighlight: (hl: Highlight) => void;
  onUnassignEvidence: (hlId: string) => Promise<boolean>;
  onSendToNote: () => void;
  onExportMd: () => void;
}

export function ResearchCardPanel({
  paper,
  highlights,
  pageByBlock,
  onSaveCard,
  onJumpToHighlight,
  onUnassignEvidence,
  onSendToNote,
  onExportMd,
}: ResearchCardPanelProps) {
  const { lang } = useI18n();
  const zh = lang === 'zh';

  const [oneLiner, setOneLiner] = useState(paper.one_liner || '');
  const [card, setCard] = useState<PaperCard>(() => normalizeCard(paper.card));
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const dirtyRef = useRef<{ one_liner?: string; card?: Partial<PaperCard> }>({});
  const timerRef = useRef<number | null>(null);
  const paperIdRef = useRef(paper.id);

  // Sync from server when switching paper or external updates arrive while idle
  useEffect(() => {
    if (paperIdRef.current !== paper.id) {
      paperIdRef.current = paper.id;
      dirtyRef.current = {};
      if (timerRef.current) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      setOneLiner(paper.one_liner || '');
      setCard(normalizeCard(paper.card));
      setSaveState('idle');
      return;
    }
    if (Object.keys(dirtyRef.current).length === 0) {
      setOneLiner(paper.one_liner || '');
      setCard(normalizeCard(paper.card));
    }
  }, [paper.id, paper.one_liner, paper.card]);

  useEffect(() => {
    return () => {
      if (timerRef.current) window.clearTimeout(timerRef.current);
    };
  }, []);

  const flushSave = async () => {
    if (timerRef.current) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const payload = dirtyRef.current;
    if (Object.keys(payload).length === 0) return;
    dirtyRef.current = {};
    setSaveState('saving');
    try {
      await onSaveCard(payload);
      setSaveState('saved');
      window.setTimeout(() => setSaveState((s) => (s === 'saved' ? 'idle' : s)), 1400);
    } catch {
      dirtyRef.current = payload;
      setSaveState('error');
    }
  };

  const schedulePatch = (patch: { one_liner?: string; card?: Partial<PaperCard> }, immediate = false) => {
    dirtyRef.current = {
      ...dirtyRef.current,
      ...(patch.one_liner !== undefined ? { one_liner: patch.one_liner } : {}),
      ...(patch.card ? { card: { ...(dirtyRef.current.card ?? {}), ...patch.card } } : {}),
    };
    if (immediate) {
      void flushSave();
      return;
    }
    if (timerRef.current) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      void flushSave();
    }, 650);
  };

  const toggleRole = (next: Exclude<PaperRole, ''>) => {
    const updatedRole: PaperRole = card.role === next ? '' : next;
    setCard((prev) => ({ ...prev, role: updatedRole }));
    schedulePatch({ card: { role: updatedRole } }, true);
  };

  const updateField = (field: ActiveCardField, value: string) => {
    setCard((prev) => ({ ...prev, [field]: value }));
    schedulePatch({ card: { [field]: value } });
  };

  const appendQuoteToField = (field: ActiveCardField, quote: string) => {
    const clean = quote.replace(/\s+/g, ' ').trim();
    if (!clean) return;
    const current = card[field].trim();
    const next = current ? `${current}\n${clean}` : clean;
    setCard((prev) => ({ ...prev, [field]: next }));
    schedulePatch({ card: { [field]: next } }, true);
  };

  const evidenceByField = useMemo(() => {
    const map: Record<ActiveCardField, Highlight[]> = {
      problem: [],
      method: [],
      benchmarks: [],
      findings: [],
      limitations: [],
    };
    for (const h of highlights) {
      if (h.card_field && h.card_field in map) {
        map[h.card_field as ActiveCardField].push(h);
      }
    }
    return map;
  }, [highlights]);

  const totalEvidence = useMemo(
    () => CARD_FIELD_ORDER.reduce((sum, f) => sum + evidenceByField[f].length, 0),
    [evidenceByField],
  );

  const hasAnyContent =
    Boolean(card.role || oneLiner.trim() || totalEvidence > 0) ||
    CARD_FIELD_ORDER.some((f) => Boolean(card[f].trim()));

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="lede-scroll flex-1 space-y-3.5 overflow-y-auto px-3.5 pt-3 pb-7">
        {/* Role & One-liner header card */}
        <section className="rounded-xl border border-[var(--border)] bg-[var(--elevated)] p-3 shadow-[var(--shadow-sm)]">
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="text-[11.5px] font-semibold tracking-wide text-[var(--ink-muted)]">
              {zh ? '课题角色' : 'Role in research'}
            </span>
            <span className="text-[11px] text-[var(--ink-faint)]" aria-live="polite">
              {saveState === 'saving' && (
                <span className="inline-flex items-center gap-1">
                  <Loader2 className="h-3 w-3 animate-spin" />
                  {zh ? '保存中…' : 'Saving…'}
                </span>
              )}
              {saveState === 'saved' && (
                <span className="inline-flex items-center gap-1 text-[var(--accent)]">
                  <Check className="h-3 w-3" />
                  {zh ? '已保存' : 'Saved'}
                </span>
              )}
              {saveState === 'error' && (
                <button
                  type="button"
                  onClick={() => void flushSave()}
                  className="text-[var(--danger)] underline"
                >
                  {zh ? '保存失败，点此重试' : 'Save failed · Retry'}
                </button>
              )}
            </span>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {PAPER_ROLE_ORDER.map((r) => {
              const spec = PAPER_ROLE_META[r];
              const active = card.role === r;
              return (
                <button
                  key={r}
                  type="button"
                  aria-pressed={active}
                  onClick={() => toggleRole(r)}
                  className={`rounded-full border px-2.5 py-0.5 text-[11.5px] transition-colors ${
                    active
                      ? 'font-medium text-[var(--ink)]'
                      : 'border-[var(--border)] bg-[var(--surface)] text-[var(--ink-muted)] hover:border-[var(--border-strong)] hover:text-[var(--ink)]'
                  }`}
                  style={
                    active
                      ? { backgroundColor: spec.bgVar, borderColor: spec.borderVar }
                      : undefined
                  }
                >
                  {paperRoleLabel(r, lang)}
                </button>
              );
            })}
          </div>

          <label className="mt-2.5 block">
            <span className="mb-1 block text-[11.5px] font-medium text-[var(--ink-muted)]">
              {zh ? '一句话定位' : 'One-line takeaway'}
            </span>
            <textarea
              rows={2}
              maxLength={600}
              value={oneLiner}
              onChange={(e) => {
                setOneLiner(e.target.value);
                schedulePatch({ one_liner: e.target.value });
              }}
              onBlur={() => void flushSave()}
              placeholder={zh ? '一句话概括这篇文章对我课题的价值…' : 'One sentence on why this paper matters to your work…'}
              className="w-full resize-none rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[12.5px] leading-relaxed text-[var(--ink)] placeholder:text-[var(--ink-faint)] focus:border-[var(--accent)] focus:outline-none"
            />
          </label>
        </section>

        {/* Tip for selection archiving when no evidence yet */}
        {totalEvidence === 0 && (
          <p className="rounded-lg border border-dashed border-[var(--border-strong)] bg-[var(--surface-subtle)] px-2.5 py-2 text-[11.5px] leading-relaxed text-[var(--ink-muted)]">
            {zh
              ? '提示：阅读正文时划选句子，点悬浮条的「归入卡片」，即可一键把原文证据收到对应维度并保留原句跳转。'
              : 'Tip: Select any sentence while reading and click “File to Card” to anchor quotes directly under these fields.'}
          </p>
        )}

        {/* 5 Structured synthesis sections */}
        {CARD_FIELD_ORDER.map((field) => {
          const spec = CARD_FIELD_META[field];
          const evidence = evidenceByField[field];
          return (
            <section
              key={field}
              className="rounded-xl border border-[var(--border)] bg-[var(--elevated)] p-3 shadow-[var(--shadow-sm)]"
            >
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <label
                  htmlFor={`card-field-${paper.id}-${field}`}
                  className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--ink)]"
                >
                  <span
                    className="inline-block h-2.5 w-1 rounded-full"
                    style={{ backgroundColor: spec.barVar }}
                    aria-hidden="true"
                  />
                  {cardFieldLabel(field, lang)}
                </label>
                {evidence.length > 0 && (
                  <span className="rounded-full bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[10.5px] tabular-nums text-[var(--ink-muted)]">
                    {zh ? `${evidence.length} 条原文` : `${evidence.length} quote${evidence.length > 1 ? 's' : ''}`}
                  </span>
                )}
              </div>

              <textarea
                id={`card-field-${paper.id}-${field}`}
                rows={card[field].length > 90 ? 3 : 2}
                maxLength={2000}
                value={card[field]}
                onChange={(e) => updateField(field, e.target.value)}
                onBlur={() => void flushSave()}
                placeholder={zh ? spec.placeholderZh : spec.placeholderEn}
                className="w-full resize-y rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[12.5px] leading-relaxed text-[var(--ink)] placeholder:text-[var(--ink-faint)] focus:border-[var(--accent)] focus:outline-none"
              />

              {evidence.length > 0 && (
                <ul className="mt-2 space-y-1.5">
                  {evidence.map((hl) => {
                    const pageIdx = pageByBlock.get(hl.block_id);
                    return (
                      <li
                        key={hl.id}
                        className="group rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] px-2.5 py-1.5 text-[11.5px]"
                      >
                        <button
                          type="button"
                          onClick={() => onJumpToHighlight(hl)}
                          className="block w-full border-l-2 pl-2 text-left leading-relaxed text-[var(--ink-secondary)] hover:text-[var(--ink)]"
                          style={{ borderColor: spec.barVar, fontFamily: 'var(--font-reading-stix)' }}
                        >
                          “{hl.quote}”
                        </button>
                        <div className="mt-1 flex items-center justify-between gap-2 text-[10.5px] text-[var(--ink-faint)]">
                          <button
                            type="button"
                            onClick={() => onJumpToHighlight(hl)}
                            className="inline-flex items-center gap-0.5 text-[var(--accent)] hover:underline"
                          >
                            <CornerDownLeft className="h-3 w-3" />
                            {pageIdx !== undefined ? `p.${pageIdx + 1}` : (zh ? '跳回原文' : 'Jump')}
                          </button>
                          <div className="flex items-center gap-2 opacity-80 group-hover:opacity-100">
                            <button
                              type="button"
                              onClick={() => appendQuoteToField(field, hl.quote)}
                              title={zh ? '追加到上方总结' : 'Copy into summary above'}
                              className="inline-flex items-center gap-0.5 text-[var(--ink-muted)] hover:text-[var(--ink)]"
                            >
                              <ArrowUpRight className="h-3 w-3" />
                              {zh ? '摘入总结' : 'Use'}
                            </button>
                            <button
                              type="button"
                              onClick={() => void onUnassignEvidence(hl.id)}
                              title={zh ? '从卡片移出（保留原文高亮）' : 'Remove from card (keep highlight)'}
                              className="rounded p-0.5 text-[var(--ink-muted)] hover:text-[var(--danger)]"
                            >
                              <X className="h-3 w-3" />
                            </button>
                          </div>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          );
        })}
      </div>

      {/* Footer actions */}
      <footer className="flex shrink-0 items-center justify-between gap-2 border-t border-[var(--border)] px-3.5 py-2 text-[11.5px]">
        <button
          type="button"
          disabled={!hasAnyContent}
          onClick={onSendToNote}
          className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[var(--accent)] transition-colors hover:bg-[var(--accent-soft)] disabled:opacity-40"
        >
          <Sparkles className="h-3.5 w-3.5" />
          {zh ? '汇总到笔记' : 'Copy to notes'}
        </button>
        <button
          type="button"
          onClick={onExportMd}
          className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[var(--ink-muted)] transition-colors hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]"
        >
          <FileDown className="h-3.5 w-3.5" />
          <span>.md</span>
        </button>
      </footer>
    </div>
  );
}
