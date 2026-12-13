import type { ThemeId } from '../../api/types';
import { useI18n } from '../../i18n';

type PaperTonesProps = {
  theme: ThemeId;
  onChange: (theme: ThemeId) => void;
  compact?: boolean;
};

export function PaperTones({ theme, onChange, compact }: PaperTonesProps) {
  const { t } = useI18n();
  const tones = [
    ['editorial', t.reader.themeEditorial], ['sepia', t.reader.themeSepia],
    ['mist', t.reader.themeMist], ['graphite', t.reader.themeGraphite],
  ] as const;
  return (
    <div className="lede-tones" data-compact={compact} role="group" aria-label={t.reader.theme}>
      {tones.map(([id, label]) => (
        <button key={id} type="button" data-tone={id} title={label} aria-label={label} aria-pressed={theme === id} onClick={() => onChange(id)}>
          {!compact && label}
        </button>
      ))}
    </div>
  );
}
