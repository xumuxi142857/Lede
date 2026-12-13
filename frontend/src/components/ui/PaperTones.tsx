import { useId, useState } from 'react';
import { Check, ChevronDown, Palette } from 'lucide-react';
import type { ThemeId } from '../../api/types';
import { useI18n } from '../../i18n';
import {
  PAPER_COLORS, PRESET_TONES, colorHex, contrast, fixContrast, normalizeColors, readable, type PaperColors,
} from './paperPalette';
import { saveCustomPaper, useCustomPaper } from './usePaperTheme';
import '../../styles/readingAppearance.css';

type PaperTonesProps = {
  theme: ThemeId;
  onChange: (theme: ThemeId) => void;
  compact?: boolean;
};

export function PaperTones({ theme, onChange, compact }: PaperTonesProps) {
  const { t, lang } = useI18n();
  const zh = lang === 'zh';
  const custom = useCustomPaper();
  const [editing, setEditing] = useState(false);
  const editorId = useId();
  const labels: Record<ThemeId, string> = {
    editorial: t.reader.themeEditorial, sepia: t.reader.themeSepia,
    mist: t.reader.themeMist, graphite: t.reader.themeGraphite,
    frost: zh ? '霜蓝' : 'Frost', blush: zh ? '浅绯' : 'Blush',
    midnight: zh ? '深海' : 'Midnight', umber: zh ? '褐墨' : 'Umber',
    custom: zh ? '我的配色' : 'My colors',
  };
  const colors = (id: ThemeId) => id === 'custom' ? custom ?? PAPER_COLORS.editorial : PAPER_COLORS[id];
  const quick: ThemeId[] = ['editorial', 'sepia', 'mist'];
  quick.push(quick.includes(theme) ? 'graphite' : theme);

  const swatch = (id: ThemeId) => {
    const { paper, ink, accent } = colors(id);
    const selected = theme === id;
    return (
      <button key={id} type="button" data-tone={id} title={labels[id]} aria-label={labels[id]} aria-pressed={selected}
        style={{ backgroundColor: paper, color: ink }}
        onClick={() => {
          setEditing(false);
          onChange(id);
        }}
      >
        {compact ? selected && <Check size={13} strokeWidth={2.5} /> : (
          <>
            <span className="lede-tone-line" style={{ backgroundColor: accent }} />
            {labels[id]}
          </>
        )}
      </button>
    );
  };

  const grid = (
    <div className="lede-tones" data-compact={!!compact} role="group" aria-label={t.reader.theme}>
      {(compact ? quick : PRESET_TONES).map(swatch)}
    </div>
  );
  if (compact) return grid;
  return (
    <div className="lede-tone-picker">
      {grid}
      <div className="lede-tone-more">
        <button type="button" className="lede-appearance-link" aria-expanded={editing}
          aria-controls={editing ? editorId : undefined} onClick={() => setEditing(v => !v)}
        >
          <Palette size={14} />
          {zh ? '自定义配色' : 'Customize colors'}
          <ChevronDown size={13} />
        </button>
        {custom && <div className="lede-tones lede-saved-tone">{swatch('custom')}</div>}
      </div>
      {editing && (
        <ColorEditor key={theme} id={editorId} initial={colors(theme)}
          onApply={() => {
            onChange('custom');
            setEditing(false);
          }}
          onCancel={() => setEditing(false)}
        />
      )}
    </div>
  );
}

function ColorEditor({ id, initial, onApply, onCancel }: {
  id: string;
  initial: PaperColors;
  onApply: () => void;
  onCancel: () => void;
}) {
  const zh = useI18n().lang === 'zh';
  const [draft, setDraft] = useState(initial);
  const [failed, setFailed] = useState(false);
  const fields = [
    ['paper', zh ? '纸张' : 'Paper'], ['ink', zh ? '文字' : 'Text'], ['accent', zh ? '强调色' : 'Accent'],
  ] as const;
  const colors = normalizeColors(draft);
  const canApply = colors && readable(colors);
  const preview = colors ?? initial;
  // Round down so a ratio just below 4.5 is never shown as passing.
  const ratio = (color: string) => (Math.floor(100 * contrast(color, preview.paper)) / 100).toFixed(2);

  return (
    <div id={id} className="lede-appearance-editor">
      <div className="lede-tone-fields">
        {fields.map(([key, label]) => {
          const value = colorHex(draft[key]);
          const edit = (next: string) => setDraft({ ...draft, [key]: next });
          return (
            <div key={key}>
              <label htmlFor={id + key}>{label}</label>
              <div className="lede-tone-input">
                <input type="color" aria-label={zh ? `选择${label}颜色` : `Choose ${label.toLowerCase()} color`}
                  value={value ?? initial[key]} onChange={e => edit(e.target.value)} />
                <input id={id + key} type="text" spellCheck={false} autoComplete="off" maxLength={7}
                  aria-invalid={!value} value={draft[key]} onChange={e => edit(e.target.value)}
                  onBlur={() => { if (value) edit(value); }} />
              </div>
            </div>
          );
        })}
      </div>
      <div className="lede-appearance-sample" style={{ color: preview.ink, backgroundColor: preview.paper }}>
        {zh ? '阅读示例' : 'Reading sample'} · <span style={{ color: preview.accent }}>Figure 1</span>
        <br />The model learns from context.
      </div>
      <div role="status" className="lede-appearance-note">
        {colors ? (
          <>
            <span>{zh ? '对比度' : 'Contrast'} · {fields[1][1]} {ratio(colors.ink)} · {fields[2][1]} {ratio(colors.accent)}</span>
            {!canApply && (
              <div className="lede-appearance-warning">
                {zh ? '文字与强调色对比度需达到 4.5∶1。' : 'Both colors need at least 4.5∶1 against the paper.'}
                <button type="button" onClick={() => setDraft(fixContrast(colors))}>
                  {zh ? '自动调整' : 'Fix contrast'}
                </button>
              </div>
            )}
          </>
        ) : <span className="lede-appearance-warning">{zh ? '请输入有效的色值，例如 #264859。' : 'Enter a hex color like #264859.'}</span>}
        {failed && <div className="lede-appearance-warning">{zh ? '无法保存，请检查本机存储空间。' : 'Could not save. Check local storage.'}</div>}
      </div>
      <div className="lede-appearance-actions">
        <button type="button" onClick={() => setDraft(initial)}>{zh ? '还原' : 'Reset'}</button>
        <button type="button" onClick={onCancel}>{zh ? '取消' : 'Cancel'}</button>
        <button type="button" className="lede-appearance-apply" disabled={!canApply}
          onClick={() => {
            if (!colors || !canApply) return;
            if (saveCustomPaper(colors)) onApply();
            else setFailed(true);
          }}>
          {zh ? '保存并应用' : 'Save & apply'}
        </button>
      </div>
    </div>
  );
}
