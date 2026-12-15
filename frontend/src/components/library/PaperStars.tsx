import { useState } from 'react';
import { Star } from 'lucide-react';
import type { StarLevel } from '../../api/types';
import { useI18n } from '../../i18n';
import '../../styles/paperStars.css';

const levels = [1, 2, 3] as const;

function levelName(level: StarLevel, zh: boolean) {
  if (!level) return zh ? '全部星级' : 'All ratings';
  return zh ? level + ' 星' : level + (level === 1 ? ' star' : ' stars');
}

export function PaperStars({ value, onChange }: {
  value: StarLevel;
  onChange: (level: StarLevel) => Promise<void>;
}) {
  const { lang } = useI18n();
  const zh = lang === 'zh';
  const [pending, setPending] = useState<StarLevel | null>(null);
  const rating = pending ?? value;
  const choose = async (level: StarLevel) => {
    if (pending !== null) return;
    setPending(level);
    try { await onChange(level); }
    finally { setPending(null); }
  };
  return (
    <div className="paper-stars" role="group" aria-label={zh ? '星标等级' : 'Star rating'}
      aria-busy={pending !== null} onClick={e => e.stopPropagation()}>
      {levels.map(level => {
        const selected = rating === level;
        const label = levelName(level, zh);
        const action = selected
          ? (zh ? '取消星标（当前 ' + label + '）' : 'Clear rating (' + label + ')')
          : (zh ? '设为 ' : 'Set to ') + label;
        return (
          <button key={level} type="button" aria-pressed={selected} data-filled={level <= rating}
            aria-label={action} title={action}
            onClick={() => void choose(selected ? 0 : level)}>
            <Star size={15} aria-hidden="true" strokeWidth={1.7} />
          </button>
        );
      })}
    </div>
  );
}

export function StarFilter({ value, onChange }: { value: StarLevel; onChange: (level: StarLevel) => void }) {
  const { lang } = useI18n();
  const zh = lang === 'zh';
  return (
    <select aria-label={zh ? '按星级筛选' : 'Filter by rating'} value={value}
      onChange={event => onChange(Number(event.target.value) as StarLevel)}
      className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-xs text-[var(--ink-secondary)]">
      {([0, ...levels] as const).map(level => <option key={level} value={level}>{levelName(level, zh)}</option>)}
    </select>
  );
}
