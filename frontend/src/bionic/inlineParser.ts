export type InlineNode =
  | { kind: 'text'; start: number; end: number; value: string }
  | { kind: 'inline_img'; start: number; end: number; filename: string; width: number; height: number }
  | { kind: 'citation'; start: number; end: number; raw: string; keys: string[] };

const INLINE_PATTERN =
  /\[\[INLINE_IMG:([^|\]]+)\|(\d+)\|(\d+)\]\]|\[(\d{1,4}(?:\s*(?:[-–—,]\s*\d{1,4}))*)\]/g;

export function expandCitationKeys(spec: string): string[] {
  const keys: string[] = [];
  const parts = spec.split(',');
  for (const rawPart of parts) {
    const part = rawPart.trim();
    const range = part.match(/^(\d{1,4})\s*[-–—]\s*(\d{1,4})$/);
    if (range) {
      const lo = Number(range[1]);
      const hi = Number(range[2]);
      if (hi >= lo && hi - lo <= 16) {
        for (let k = lo; k <= hi; k++) keys.push(String(k));
        continue;
      }
    }
    if (/^\d{1,4}$/.test(part)) keys.push(part);
  }
  return keys;
}

/**
 * Split raw block prose into contiguous inline nodes without dropping or shifting UTF-16 offsets.
 * Bracketed numbers are treated as citations only when at least one referenced key exists in knownRefs.
 */
export function parseInlineNodes(text: string, knownRefs: ReadonlySet<string>): InlineNode[] {
  if (!text) return [];
  const nodes: InlineNode[] = [];
  let cursor = 0;
  INLINE_PATTERN.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = INLINE_PATTERN.exec(text)) !== null) {
    const start = match.index;
    const end = start + match[0].length;

    if (match[1] !== undefined) {
      if (start > cursor) {
        nodes.push({ kind: 'text', start: cursor, end: start, value: text.slice(cursor, start) });
      }
      nodes.push({
        kind: 'inline_img',
        start,
        end,
        filename: match[1],
        width: Number(match[2]) || 24,
        height: Number(match[3]) || 16,
      });
      cursor = end;
      continue;
    }

    const spec = match[4];
    if (spec !== undefined && knownRefs.size > 0) {
      const keys = expandCitationKeys(spec);
      if (keys.length > 0 && keys.every((k) => k !== '0' && knownRefs.has(k))) {
        if (start > cursor) {
          nodes.push({ kind: 'text', start: cursor, end: start, value: text.slice(cursor, start) });
        }
        nodes.push({ kind: 'citation', start, end, raw: match[0], keys });
        cursor = end;
      }
    }
  }

  if (cursor < text.length) {
    nodes.push({ kind: 'text', start: cursor, end: text.length, value: text.slice(cursor) });
  }
  return nodes;
}
