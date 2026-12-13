import { useState } from 'react';
import { BookOpen, Keyboard, RotateCcw } from 'lucide-react';
import { useI18n } from '../../i18n';
import { ModalDialog } from './ModalDialog';

interface ShortcutsModalProps {
  open: boolean;
  onClose: () => void;
  defaultTab?: 'guide' | 'shortcuts';
  onRestoreGuide?: () => void;
}

export function ShortcutsModal({
  open,
  onClose,
  defaultTab = 'guide',
  onRestoreGuide,
}: ShortcutsModalProps) {
  const { t } = useI18n();
  const [tab, setTab] = useState<'guide' | 'shortcuts'>(defaultTab);

  const guideItems = t.reader.guideItems.split('|').filter(Boolean);

  const readGroup: Array<[string[], string]> = [
    [['B'], t.reader.scBionic],
    [['[', ']'], t.reader.scIntensity],
    [['Space'], t.reader.scSpace],
    [['Shift', 'Click'], t.reader.scShiftClick],
    [['Ctrl', 'F'], t.reader.scFind],
    [['Ctrl', '滚轮'], t.reader.scZoom],
    [['Ctrl', '0'], t.reader.scZoomReset],
  ];

  const windowGroup: Array<[string[], string]> = [
    [['P'], t.reader.scPdf],
    [['N'], t.reader.scNotes],
    [['F'], t.reader.scFocus],
    [['Ctrl', 'W'], t.reader.scCloseTab],
    [['Ctrl', 'Tab'], t.reader.scSwitchTab],
    [['?'], t.reader.scShortcuts],
    [['Esc'], t.reader.scEsc],
  ];

  const renderRows = (rows: Array<[string[], string]>) => (
    <div className="space-y-2.5">
      {rows.map(([keys, desc], idx) => (
        <div key={idx} className="flex items-center justify-between gap-3 text-[12.5px]">
          <span className="text-[var(--ink-secondary)]">{desc}</span>
          <span className="flex shrink-0 items-center gap-1">
            {keys.map((k) => (
              <kbd
                key={k}
                className="rounded-md border border-[var(--border-strong)] bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--ink)]"
                style={{ fontFamily: 'var(--font-mono)' }}
              >
                {k}
              </kbd>
            ))}
          </span>
        </div>
      ))}
    </div>
  );

  return (
    <ModalDialog open={open} onClose={onClose} title={t.reader.helpGuide}>
      <div className="mb-4 flex items-center justify-between gap-2">
        <div className="inline-flex rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] p-0.5 text-[12.5px]">
          <button
            type="button"
            onClick={() => setTab('guide')}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 font-medium transition-colors ${
              tab === 'guide'
                ? 'bg-[var(--elevated)] text-[var(--ink)] shadow-[var(--shadow-sm)]'
                : 'text-[var(--ink-muted)] hover:text-[var(--ink)]'
            }`}
          >
            <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
            {t.reader.guideTabTitle}
          </button>
          <button
            type="button"
            onClick={() => setTab('shortcuts')}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 font-medium transition-colors ${
              tab === 'shortcuts'
                ? 'bg-[var(--elevated)] text-[var(--ink)] shadow-[var(--shadow-sm)]'
                : 'text-[var(--ink-muted)] hover:text-[var(--ink)]'
            }`}
          >
            <Keyboard className="h-3.5 w-3.5" aria-hidden="true" />
            {t.reader.shortcutsTabTitle}
          </button>
        </div>

        {onRestoreGuide && (
          <button
            type="button"
            onClick={() => {
              onRestoreGuide();
              onClose();
            }}
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11.5px] text-[var(--ink-muted)] transition-colors hover:bg-[var(--shell-hover)] hover:text-[var(--accent)]"
          >
            <RotateCcw className="h-3 w-3" aria-hidden="true" />
            {t.reader.guideShowAgain}
          </button>
        )}
      </div>

      {tab === 'guide' ? (
        <ol className="space-y-2.5">
          {guideItems.map((line, idx) => (
            <li
              key={idx}
              className="flex items-start gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2.5 text-[13px] leading-relaxed text-[var(--ink-secondary)]"
            >
              <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[11px] font-semibold tabular-nums text-[var(--accent)]">
                {idx + 1}
              </span>
              <span>{line}</span>
            </li>
          ))}
        </ol>
      ) : (
        <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
          <div>
            <h4 className="mb-3 text-[11.5px] font-semibold tracking-[0.05em] uppercase text-[var(--ink-faint)]">
              {t.reader.scGroupRead}
            </h4>
            {renderRows(readGroup)}
          </div>
          <div>
            <h4 className="mb-3 text-[11.5px] font-semibold tracking-[0.05em] uppercase text-[var(--ink-faint)]">
              {t.reader.scGroupWindow}
            </h4>
            {renderRows(windowGroup)}
          </div>
        </div>
      )}
    </ModalDialog>
  );
}
