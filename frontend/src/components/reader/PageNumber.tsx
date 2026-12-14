import { useState } from 'react';
import { useI18n } from '../../i18n';

export function parsePage(value: string, total: number) {
  const digits = value.normalize('NFKC').trim();
  const page = Number(digits);
  return /^\d+$/.test(digits) && page >= 1 && page <= total ? page : null;
}

/** Page numbers are one-based here, including the value sent to the caller. */
export function PageNumber({ page, total, onJump }: {
  page: number; total: number; onJump: (page: number) => void;
}) {
  const { lang } = useI18n();
  const [draft, setDraft] = useState<string | null>(null);
  const label = lang === 'zh' ? '输入页码，回车跳转' : 'Enter a page number and press Enter';
  return (
    <label className="lede-page-number" title={label}>
      <input type="text" inputMode="numeric" aria-label={label}
        value={draft ?? page} style={{ width: (String(total).length + 1.8) + 'ch' }}
        onFocus={e => e.currentTarget.select()}
        onChange={e => {
          e.currentTarget.setCustomValidity('');
          setDraft(e.target.value);
        }}
        onBlur={e => {
          e.currentTarget.setCustomValidity('');
          setDraft(null);
        }}
        onKeyDown={e => {
          if (e.nativeEvent.isComposing || !['Enter', 'Escape'].includes(e.key)) return;
          e.preventDefault();
          e.stopPropagation();
          const el = e.currentTarget;
          if (e.key === 'Escape') { el.blur(); return; }
          const n = parsePage(el.value, total);
          if (n === null) {
            el.setCustomValidity((lang === 'zh' ? '请输入有效页码 1–' : 'Enter a page from 1–') + total);
            el.reportValidity();
            el.select();
            return;
          }
          el.blur();
          onJump(n);
        }} />
      <span>/ {total}</span>
    </label>
  );
}
