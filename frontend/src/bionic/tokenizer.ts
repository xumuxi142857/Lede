import { latinWord } from './wordPattern';

export type TokenKind = 'url' | 'word' | 'number' | 'cjk' | 'space' | 'punct';

export interface TextToken {
  kind: TokenKind;
  text: string;
  start: number;
  end: number;
}

export interface SentenceSpan {
  start: number;
  end: number;
  cleanText: string;
}

const TOKEN_RE = new RegExp([
  /https?:\/\/[^\s)>,;]+|www\.[^\s)>,;]+|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.source,
  latinWord,
  /\d+(?:[.,:/-]\d+)*%?/.source,
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/u.source,
  /\s+/.source,
  /[^\s]/.source,
].map((pattern) => '(' + pattern + ')').join('|'), 'gu');

const ABBREVIATIONS = new Set([
  'al', 'approx', 'cf', 'dr', 'ed', 'eds', 'eg', 'e.g', 'eq', 'eqs', 'etc',
  'fig', 'figs', 'ie', 'i.e', 'mr', 'mrs', 'ms', 'no', 'nos', 'p', 'pp',
  'prof', 'ref', 'refs', 'sec', 'secs', 'st', 'tab', 'tabs', 'vol', 'vs',
]);

export function tokenizeTextRun(value: string, baseOffset: number): TextToken[] {
  const tokens: TextToken[] = [];
  TOKEN_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = TOKEN_RE.exec(value)) !== null) {
    const text = m[0];
    const start = baseOffset + m.index;
    const end = start + text.length;
    let kind: TokenKind = 'punct';
    if (m[1] !== undefined) kind = 'url';
    else if (m[2] !== undefined) kind = 'word';
    else if (m[3] !== undefined) kind = 'number';
    else if (m[4] !== undefined) kind = 'cjk';
    else if (m[5] !== undefined) kind = 'space';
    tokens.push({ kind, text, start, end });
  }
  return tokens;
}

export function stripInlinePlaceholders(text: string): string {
  return text
    .replace(/\[\[INLINE_IMG:[^\]]+\]\]/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function splitSentenceSpans(blockText: string, raisedOffsets?: ReadonlySet<number>): SentenceSpan[] {
  if (!blockText.trim()) return [];
  const spans: SentenceSpan[] = [];
  const len = blockText.length;
  let segStart = 0;

  // Skip leading whitespace for the first span.
  while (segStart < len && /\s/.test(blockText[segStart])) segStart++;

  for (let i = segStart; i < len; i++) {
    const ch = blockText[i];
    if (ch !== '.' && ch !== '?' && ch !== '!' && ch !== '。' && ch !== '？' && ch !== '！') {
      continue;
    }
    // A confirmed footnote belongs to neither sentence. Skip the marker
    // without changing the start/end indices used for saved annotations.
    const marker = raisedOffsets?.has(i + 1)
      ? blockText.slice(i + 1).match(/^\d+(?:,\d+)*(?=\s|$)/)?.[0]
      : undefined;
    if (ch === '.' && !marker) {
      const prev = i > 0 ? blockText[i - 1] : '';
      const next = i + 1 < len ? blockText[i + 1] : '';
      // Avoid breaking decimals (0.871) or dotted initials/abbreviations (e.g., et al., Fig. 1).
      if (/\d/.test(prev) && /\d/.test(next)) continue;
      if (next && !/[\s"'”’)\]]/.test(next)) continue;
      const before = blockText.slice(Math.max(segStart, i - 10), i);
      const wordMatch = before.match(/([A-Za-z.]+)$/);
      if (wordMatch) {
        const tokenLower = wordMatch[1].toLowerCase().replace(/^\.+/, '');
        if (ABBREVIATIONS.has(tokenLower) || tokenLower.length === 1) continue;
      }
    }

    let end = i + 1;
    while (end < len && /["'”’)\]]/.test(blockText[end])) end++;
    // Include trailing space-delimited citation only if sentence closed before a space.
    if (!marker && end < len && !/\s/.test(blockText[end]) && ch !== '。' && ch !== '？' && ch !== '！') {
      continue;
    }
    const raw = blockText.slice(segStart, end);
    const cleanText = stripInlinePlaceholders(raw);
    if (cleanText) spans.push({ start: segStart, end, cleanText });
    segStart = end + (marker?.length ?? 0);
    while (segStart < len && /\s/.test(blockText[segStart])) segStart++;
    i = segStart - 1;
  }

  if (segStart < len) {
    const raw = blockText.slice(segStart).trimEnd();
    const cleanText = stripInlinePlaceholders(raw);
    if (cleanText) spans.push({ start: segStart, end: segStart + raw.length, cleanText });
  }
  return spans;
}

export function findSentenceAtOffset(blockText: string, offset: number, raisedOffsets?: ReadonlySet<number>): SentenceSpan {
  const spans = splitSentenceSpans(blockText, raisedOffsets);
  for (const sp of spans) {
    if (offset >= sp.start && offset <= sp.end) return sp;
  }
  const trimmed = stripInlinePlaceholders(blockText);
  return { start: 0, end: blockText.length, cleanText: trimmed };
}
