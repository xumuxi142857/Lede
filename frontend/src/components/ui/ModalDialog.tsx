import { useEffect, useId, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';

interface ModalDialogProps {
  open: boolean;
  locked?: boolean;
  onClose: () => void;
  title: string;
  size?: 'default' | 'wide';
  children: ReactNode;
  footer?: ReactNode;
}

export function ModalDialog({ open, locked = false, onClose, title, size = 'default', children, footer }: ModalDialogProps) {
  const ref = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) {
      el.showModal();
    } else if (!open && el.open) {
      el.close();
    }
  }, [open]);

  // Mandatory fallback for browsers without native <dialog closedby="any"> support.
  useEffect(() => {
    const el = ref.current;
    if (!el || locked || 'closedBy' in HTMLDialogElement.prototype) return;
    const handleClick = (event: MouseEvent) => {
      if (event.target !== el) return;
      const rect = el.getBoundingClientRect();
      const inside =
        rect.top <= event.clientY &&
        event.clientY <= rect.top + rect.height &&
        rect.left <= event.clientX &&
        event.clientX <= rect.left + rect.width;
      if (!inside) el.close();
    };
    el.addEventListener('click', handleClick);
    return () => el.removeEventListener('click', handleClick);
  }, [open, locked]);

  if (!open) return null;

  return (
    <dialog
      ref={ref}
      {...({ closedby: locked ? 'none' : 'any' } as Record<string, string>)}
      aria-modal="true"
      aria-labelledby={titleId}
      data-size={size}
      onCancel={e => { if (locked) e.preventDefault(); }}
      onClose={onClose}
      className="lede-dialog"
    >
      <div className="flex max-h-[88vh] flex-col">
        <header className="flex items-center justify-between border-b border-[var(--border)] px-6 py-4">
          <h2 id={titleId} className="text-[15.5px] font-semibold tracking-[-0.01em] text-[var(--ink)]">
            {title}
          </h2>
          <button
            type="button"
            disabled={locked}
            onClick={() => ref.current?.close()}
            aria-label="Close"
            className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--ink-muted)] transition-colors hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]"
          >
            <X className="h-4 w-4" />
          </button>
        </header>
        <div className="lede-scroll flex-1 overflow-y-auto px-6 py-5">{children}</div>
        {footer && (
          <footer className="flex items-center justify-end gap-2.5 border-t border-[var(--border)] bg-[var(--surface-subtle)] px-6 py-3.5">
            {footer}
          </footer>
        )}
      </div>
    </dialog>
  );
}
