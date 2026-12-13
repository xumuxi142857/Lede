import { useI18n } from '../../i18n';
import { ModalDialog } from './ModalDialog';

interface ShortcutsModalProps {
  open: boolean;
  onClose: () => void;
}

export function ShortcutsModal({ open, onClose }: ShortcutsModalProps) {
  const { t } = useI18n();

  const readGroup: Array<[string[], string]> = [
    [['B'], t.reader.scBionic],
    [['[', ']'], t.reader.scIntensity],
    [['Space'], t.reader.scSpace],
    [['Shift', 'Click'], t.reader.scShiftClick],
    [['Ctrl', 'F'], t.reader.scFind],
  ];

  const windowGroup: Array<[string[], string]> = [
    [['P'], t.reader.scPdf],
    [['N'], t.reader.scNotes],
    [['Ctrl', 'W'], t.reader.scCloseTab],
    [['Ctrl', 'Tab'], t.reader.scSwitchTab],
    [['?'], t.reader.scShortcuts],
    [['Esc'], t.reader.scEsc],
  ];

  const renderRows = (rows: Array<[string[], string]>) => (
    <div className="space-y-2">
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
    <ModalDialog open={open} onClose={onClose} title={t.reader.shortcutsTitle}>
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
    </ModalDialog>
  );
}
