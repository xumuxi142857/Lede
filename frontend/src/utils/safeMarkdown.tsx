import type { ReactNode } from 'react';

const INLINE_MD_RE = /(\*\*[^*]+\*\*|==[^=]+==|`[^`]+`|\*[^*]+\*|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\))/g;

function renderInline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let cursor = 0;
  let key = 0;
  INLINE_MD_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = INLINE_MD_RE.exec(text)) !== null) {
    if (m.index > cursor) out.push(text.slice(cursor, m.index));
    const full = m[0];
    if (full.startsWith('**')) {
      out.push(<strong key={key++} className="font-semibold text-[var(--ink)]">{full.slice(2, -2)}</strong>);
    } else if (full.startsWith('==')) {
      out.push(<mark key={key++} className="rounded bg-[var(--hl-amber)] px-0.5 text-[var(--ink)]">{full.slice(2, -2)}</mark>);
    } else if (full.startsWith('`')) {
      out.push(
        <code
          key={key++}
          className="rounded bg-[var(--surface-subtle)] px-1 py-0.5 text-[0.88em]"
          style={{ fontFamily: 'var(--font-mono)' }}
        >
          {full.slice(1, -1)}
        </code>,
      );
    } else if (full.startsWith('*')) {
      out.push(<em key={key++}>{full.slice(1, -1)}</em>);
    } else if (m[2] && m[3]) {
      out.push(
        <a
          key={key++}
          href={m[3]}
          target="_blank"
          rel="noopener noreferrer"
          className="text-[var(--accent)] underline underline-offset-2"
        >
          {m[2]}
        </a>,
      );
    }
    cursor = m.index + full.length;
  }
  if (cursor < text.length) out.push(text.slice(cursor));
  return out;
}

/** Zero-innerHTML lightweight Markdown preview renderer for personal paper notes. */
export function SafeMarkdown({ source }: { source: string }) {
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  const blocks: ReactNode[] = [];
  let i = 0;
  let key = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed) {
      i++;
      continue;
    }

    const heading = trimmed.match(/^(#{1,3})\s+(.+)$/);
    if (heading) {
      const level = heading[1].length;
      const cls =
        level === 1
          ? 'text-[16px] font-semibold mt-3 mb-1.5 text-[var(--ink)]'
          : level === 2
            ? 'text-[14.5px] font-semibold mt-2.5 mb-1 text-[var(--ink)]'
            : 'text-[13.5px] font-semibold mt-2 mb-1 text-[var(--ink)]';
      blocks.push(<div key={key++} className={cls}>{renderInline(heading[2])}</div>);
      i++;
      continue;
    }

    if (trimmed.startsWith('> ')) {
      const quotes: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('> ')) {
        quotes.push(lines[i].trim().slice(2));
        i++;
      }
      blocks.push(
        <blockquote
          key={key++}
          className="my-2 border-l-2 border-[var(--accent)] pl-3 text-[var(--ink-secondary)] italic"
        >
          {renderInline(quotes.join(' '))}
        </blockquote>,
      );
      continue;
    }

    if (/^---+$|^\*\*\*+$/.test(trimmed)) {
      blocks.push(<hr key={key++} className="my-3 border-[var(--border)]" />);
      i++;
      continue;
    }

    if (trimmed.startsWith('```')) {
      i++;
      const codeLines: string[] = [];
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      blocks.push(
        <pre
          key={key++}
          className="my-2 overflow-x-auto rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] p-2.5 text-[12px] leading-relaxed text-[var(--ink)]"
          style={{ fontFamily: 'var(--font-mono)' }}
        >
          <code>{codeLines.join('\n')}</code>
        </pre>,
      );
      continue;
    }

    if (/^[-*+]\s+\[([ xX])\]\s*/.test(trimmed)) {
      const items: Array<{ checked: boolean; text: string }> = [];
      while (i < lines.length && /^[-*+]\s+\[([ xX])\]\s*/.test(lines[i].trim())) {
        const m = lines[i].trim().match(/^[-*+]\s+\[([ xX])\]\s*(.*)$/);
        items.push({ checked: Boolean(m && m[1].toLowerCase() === 'x'), text: m ? m[2] : '' });
        i++;
      }
      blocks.push(
        <ul key={key++} className="my-1.5 list-none space-y-1 pl-0 text-[var(--ink-secondary)]">
          {items.map((it, idx) => (
            <li key={idx} className="flex items-start gap-2">
              <span className="mt-0.5 text-[var(--accent)]">{it.checked ? '☑' : '☐'}</span>
              <span className={it.checked ? 'text-[var(--ink-muted)] line-through' : ''}>
                {renderInline(it.text)}
              </span>
            </li>
          ))}
        </ul>,
      );
      continue;
    }

    if (/^[-*+]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*+]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*+]\s+/, ''));
        i++;
      }
      blocks.push(
        <ul key={key++} className="my-1.5 list-disc space-y-1 pl-5 text-[var(--ink-secondary)]">
          {items.map((it, idx) => (
            <li key={idx}>{renderInline(it)}</li>
          ))}
        </ul>,
      );
      continue;
    }

    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+\.\s+/, ''));
        i++;
      }
      blocks.push(
        <ol key={key++} className="my-1.5 list-decimal space-y-1 pl-5 text-[var(--ink-secondary)]">
          {items.map((it, idx) => (
            <li key={idx}>{renderInline(it)}</li>
          ))}
        </ol>,
      );
      continue;
    }

    const para: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^#{1,3}\s+/.test(lines[i].trim()) &&
      !/^---+$|^\*\*\*+$/.test(lines[i].trim()) &&
      !lines[i].trim().startsWith('```') &&
      !lines[i].trim().startsWith('> ') &&
      !/^[-*+]\s+/.test(lines[i].trim()) &&
      !/^\d+\.\s+/.test(lines[i].trim())
    ) {
      para.push(lines[i].trim());
      i++;
    }
    blocks.push(
      <p key={key++} className="my-1.5 leading-relaxed text-[var(--ink-secondary)]">
        {renderInline(para.join(' '))}
      </p>,
    );
  }

  return <div className="text-[13.5px]">{blocks}</div>;
}

export function speakEnglish(text: string): void {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  try {
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = 'en-US';
    utter.rate = 0.96;
    window.speechSynthesis.speak(utter);
  } catch {
    // ignore unsupported platform speech backend
  }
}
