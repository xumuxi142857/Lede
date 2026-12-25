import type { TocItem } from '../../api/types';

export interface OutlineRow extends TocItem {
  parents: string[];
  hasChildren: boolean;
}

const TEMPLATE_PLACEHOLDER_RE = /^\{[^}]{1,48}\}$/;
const PROMPT_VAR_RE = /\{[a-z_][a-z0-9_\s-]{0,28}\}/i;
const BACKMATTER_START_RE = /^(?:appendix\b|appendices\b|supplementary\b|references\b|a\.\d*\s)/i;

/** Drop prompt-template placeholders and repeatedly duplicated appendix sub-labels (e.g. Llama-2-chat x8). */
function filterOutlineNoise(items: TocItem[]): TocItem[] {
  let inBackmatter = false;
  const backmatterCounts = new Map<string, number>();
  for (const item of items) {
    const clean = item.text.trim();
    if (!inBackmatter && BACKMATTER_START_RE.test(clean)) inBackmatter = true;
    if (inBackmatter) {
      const key = clean.toLowerCase();
      backmatterCounts.set(key, (backmatterCounts.get(key) ?? 0) + 1);
    }
  }
  inBackmatter = false;
  return items.filter((item) => {
    const clean = item.text.trim();
    if (!clean || TEMPLATE_PLACEHOLDER_RE.test(clean)) return false;
    if (!inBackmatter && BACKMATTER_START_RE.test(clean)) inBackmatter = true;
    if (inBackmatter && (PROMPT_VAR_RE.test(clean) || (backmatterCounts.get(clean.toLowerCase()) ?? 0) >= 3)) {
      return false;
    }
    return true;
  });
}

/** PDF headings may skip levels. Indent by actual parents, not by a missing level. */
export function outlineRows(items: TocItem[]) {
  const stack: OutlineRow[] = [];
  return filterOutlineNoise(items).map((item) => {
    while (stack.length && stack[stack.length - 1].level >= item.level) stack.pop();
    if (stack.length) stack[stack.length - 1].hasChildren = true;
    const row: OutlineRow = { ...item, parents: stack.map(parent => parent.block_id), hasChildren: false };
    stack.push(row);
    return row;
  });
}

export function visibleSection(row: OutlineRow | undefined, collapsed: ReadonlySet<string>) {
  return row?.parents.find(id => collapsed.has(id)) ?? row?.block_id;
}
