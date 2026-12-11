import type { PointerEvent as ReactPointerEvent } from 'react';

interface ResizableHandleProps {
  side: 'left' | 'right';
  width: number;
  min: number;
  max: number;
  onChange: (next: number) => void;
  onCommit?: (finalWidth: number) => void;
}

export function ResizableHandle({ side, width, min, max, onChange, onCommit }: ResizableHandleProps) {
  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = width;
    let latest = startW;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    const onMove = (ev: PointerEvent) => {
      const delta = side === 'left' ? ev.clientX - startX : startX - ev.clientX;
      latest = Math.max(min, Math.min(max, Math.round(startW + delta)));
      onChange(latest);
    };
    const onUp = () => {
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      onCommit?.(latest);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      onPointerDown={handlePointerDown}
      className="group relative w-1 shrink-0 cursor-col-resize bg-transparent transition-colors hover:bg-[var(--accent-ring)]"
    >
      <div className="absolute inset-y-0 left-0 w-px bg-[var(--border)] group-hover:bg-[var(--accent)]" />
    </div>
  );
}
