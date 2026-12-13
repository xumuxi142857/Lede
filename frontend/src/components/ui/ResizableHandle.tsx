import type { PointerEvent as ReactPointerEvent } from 'react';
import { useI18n } from '../../i18n';

interface ResizableHandleProps {
  side: 'left' | 'right';
  width: number;
  min: number;
  max: number;
  defaultWidth?: number;
  scale?: number;
  onChange: (next: number) => void;
  onCommit?: (finalWidth: number) => void;
}

export function ResizableHandle({
  side,
  width,
  min,
  max,
  defaultWidth,
  scale = 1,
  onChange,
  onCommit,
}: ResizableHandleProps) {
  const { lang } = useI18n();
  const canReset = defaultWidth != null;
  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !e.isPrimary) return;
    e.preventDefault();
    const startX = e.clientX;
    const startW = width;
    let latest = startW;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    const onMove = (ev: PointerEvent) => {
      const rawDelta = side === 'left' ? ev.clientX - startX : startX - ev.clientX;
      const delta = rawDelta / (scale || 1);
      latest = Math.max(min, Math.min(max, Math.round(startW + delta)));
      onChange(latest);
    };
    const onUp = () => {
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      window.removeEventListener('blur', onUp);
      onCommit?.(latest);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    window.addEventListener('blur', onUp);
  };

  const handleDoubleClick = () => {
    if (defaultWidth == null) return;
    const clamped = Math.max(min, Math.min(max, defaultWidth));
    onChange(clamped);
    onCommit?.(clamped);
  };

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label={lang === 'zh' ? '调整栏宽' : 'Resize pane'}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={width}
      aria-orientation="vertical"
      title={lang === 'zh'
        ? '拖动或用方向键调整栏宽' + (canReset ? '，双击恢复默认宽度' : '')
        : 'Drag or use the arrow keys to resize' + (canReset ? '. Double-click to reset.' : '')}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && canReset) {
          e.preventDefault();
          handleDoubleClick();
          return;
        }
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        e.preventDefault();
        const delta = (e.key === 'ArrowLeft') === (side === 'left') ? -1 : 1;
        const next = Math.max(min, Math.min(max, width + delta * (e.shiftKey ? 32 : 8)));
        onChange(next);
        onCommit?.(next);
      }}
      onPointerDown={handlePointerDown}
      onDoubleClick={handleDoubleClick}
      className="group relative w-1.5 shrink-0 cursor-col-resize touch-none bg-transparent transition-colors hover:bg-[var(--accent-soft)]"
    >
      <div className="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-[var(--border)] transition-colors group-hover:w-[2px] group-hover:bg-[var(--accent)]" />
      <div className="pointer-events-none absolute top-1/2 left-1/2 h-8 w-1 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[var(--border-strong)] opacity-0 transition-opacity group-hover:opacity-100" />
    </div>
  );
}
