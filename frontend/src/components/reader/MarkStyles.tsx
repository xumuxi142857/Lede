import { Highlighter, Underline, Waves } from 'lucide-react';
import type { HighlightStyle } from '../../api/types';
import { useI18n } from '../../i18n';

const styles = [
  ['highlight', Highlighter, '高亮', 'Highlight'],
  ['underline', Underline, '下划线', 'Underline'],
  ['wavy', Waves, '波浪线', 'Wavy underline'],
] as const;

export function MarkStyles({ value, onSelect }: {
  value?: HighlightStyle;
  onSelect: (style: HighlightStyle) => void;
}) {
  const { lang } = useI18n();
  return (
    <div className="lede-mark-styles" role="group" aria-label={lang === 'zh' ? '标记样式' : 'Mark style'}>
      {styles.map(([key, Icon, zh, en]) => (
        <button key={key} type="button" title={lang === 'zh' ? zh : en} aria-label={lang === 'zh' ? zh : en}
          aria-pressed={value && value === key} onClick={() => onSelect(key)}>
          <Icon size={15} />
        </button>
      ))}
    </div>
  );
}
