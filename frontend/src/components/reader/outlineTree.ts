import type { TocItem } from '../../api/types';

export interface OutlineRow extends TocItem {
  parents: string[];
  hasChildren: boolean;
}

/** PDF headings may skip levels. Indent by actual parents, not by a missing level. */
export function outlineRows(items: TocItem[]) {
  const stack: OutlineRow[] = [];
  return items.map((item) => {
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
