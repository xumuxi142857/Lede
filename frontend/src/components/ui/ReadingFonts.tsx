import { useId, useMemo, useState } from 'react';
import { ChevronDown, Monitor } from 'lucide-react';
import type { BionicPrefs, ReadingFontId } from '../../api/types';
import { DEFAULT_BIONIC_PREFS, READING_FONT_PRESETS, localFontId, resolveReadingFont } from '../../bionic/fixation';
import { useI18n } from '../../i18n';
import { canListFonts, commonFonts, createFontProbe, listFonts } from './localFonts';
import '../../styles/readingAppearance.css';

interface ReadingFontsProps {
  prefs: BionicPrefs;
  onChange: (prefs: BionicPrefs) => void;
}

export function ReadingFonts({ prefs, onChange }: ReadingFontsProps) {
  const { lang, t } = useI18n();
  const zh = lang === 'zh';
  const active = resolveReadingFont(prefs.fontFamily);
  const [editing, setEditing] = useState(false);
  const editorId = useId();
  const local = active.id.startsWith('local:');
  const select = (fontFamily: ReadingFontId) => {
    onChange({ ...prefs, fontFamily });
    setEditing(false);
  };

  return (
    <div className="lede-reading-fonts">
      <div className="lede-font-heading">
        <span>{t.reader.font}</span>
        <button type="button" className="lede-appearance-link" aria-expanded={editing}
          aria-controls={editing ? editorId : undefined} onClick={() => setEditing(v => !v)}>
          <Monitor size={14} />
          {zh ? '本机字体' : 'Local fonts'}
          <ChevronDown size={13} />
        </button>
      </div>
      <div className="lede-font-grid" role="group" aria-label={t.reader.font}>
        {READING_FONT_PRESETS.map(fp => (
          <button key={fp.id} type="button" aria-pressed={active.id === fp.id} title={zh ? fp.subZh : fp.subEn}
            onClick={() => select(fp.id)}>
            <span className="lede-font-name" style={{ fontFamily: fp.cssVar }}>{fp.name}</span>
            <span className="lede-font-sub">{zh ? fp.subZh : fp.subEn}</span>
          </button>
        ))}
      </div>
      {local && !editing && (
        <div className="lede-font-current">
          <button type="button" style={{ fontFamily: active.cssVar }} title={active.name} onClick={() => setEditing(true)}>
            {active.name}
          </button>
          <button type="button" onClick={() => select(DEFAULT_BIONIC_PREFS.fontFamily)}>
            {zh ? '还原字体' : 'Reset font'}
          </button>
        </div>
      )}
      {editing && (
        <LocalFontEditor id={editorId} key={active.id} initial={local ? active.name : ''}
          prefs={prefs} select={select} onCancel={() => setEditing(false)} />
      )}
    </div>
  );
}

function LocalFontEditor({ id, initial, prefs, select, onCancel }: {
  id: string;
  initial: string;
  prefs: BionicPrefs;
  select: (font: ReadingFontId) => void;
  onCancel: () => void;
}) {
  const zh = useI18n().lang === 'zh';
  const probe = useMemo(createFontProbe, []);
  const [choices, setChoices] = useState(() => commonFonts(probe));
  const [status, setStatus] = useState<'common' | 'loading' | 'all' | 'blocked'>('common');
  const [family, setFamily] = useState(initial);
  const safe = localFontId(family);
  const known = safe && (choices.includes(safe.slice(6)) || probe(safe.slice(6)));
  const preview = resolveReadingFont(safe ?? prefs.fontFamily);
  const loadAll = async () => {
    setStatus('loading');
    try {
      const all = await listFonts();
      if (all.length) {
        setChoices(all);
        setStatus('all');
      } else setStatus('blocked');
    } catch {
      setStatus('blocked');
    }
  };

  return (
    <div id={id} className="lede-appearance-editor">
      <div className="lede-font-heading">
        <label htmlFor={id + 'select'}>
          {status === 'all' ? (zh ? '已安装字体' : 'Installed fonts') : (zh ? '常用字体' : 'Common fonts')}
        </label>
        {canListFonts() && status !== 'all' && (
          <button type="button" className="lede-appearance-link" disabled={status === 'loading'} onClick={loadAll}>
            {zh ? '授权列出全部' : 'Allow listing all fonts'}
          </button>
        )}
      </div>
      <select id={id + 'select'} value={choices.includes(family) ? family : ''} onChange={e => setFamily(e.target.value)}>
        <option value="">{zh ? '选择已安装字体' : 'Choose an installed font'}</option>
        {choices.map(name => <option key={name} value={name}>{name}</option>)}
      </select>
      <label htmlFor={id + 'input'}>{zh ? '或输入本机字体名称' : 'Or enter a local font family'}</label>
      <input id={id + 'input'} type="text" autoComplete="off" spellCheck={false} maxLength={110}
        value={family} aria-invalid={!!family && !safe} onChange={e => setFamily(e.target.value)}
        placeholder={zh ? '例如 思源宋体 SC' : 'e.g. Georgia'} />
      <div className="lede-appearance-sample" style={{ fontFamily: preview.cssVar, fontSize: prefs.fontSize }}>
        The model learns from context.<br />阅读示例 · Abc 0123
      </div>
      <div role="status" className="lede-appearance-note">
        {status === 'blocked' && (
          <div>{zh ? '未能获取完整列表，仍可输入名称。' : 'Full list unavailable. You can type the name.'}</div>
        )}
        {family && !safe ? (
          <span className="lede-appearance-warning">{zh ? '请只输入一个字体名称。' : 'Enter one font family name.'}</span>
        ) : safe && !known ? (
          <span className="lede-appearance-warning">
            {zh ? '未检测到此字体，若不可用将显示 STIX Two。' : 'Font not detected. STIX Two will be used if unavailable.'}
          </span>
        ) : zh ? '仅在本机预览和使用字体。' : 'Fonts stay on this device.'}
      </div>
      <div className="lede-appearance-actions">
        <button type="button" onClick={() => select(DEFAULT_BIONIC_PREFS.fontFamily)}>{zh ? '还原字体' : 'Reset font'}</button>
        <button type="button" onClick={onCancel}>{zh ? '取消' : 'Cancel'}</button>
        <button type="button" className="lede-appearance-apply" disabled={!safe} onClick={() => { if (safe) select(safe); }}>
          {zh ? '应用字体' : 'Apply font'}
        </button>
      </div>
    </div>
  );
}
