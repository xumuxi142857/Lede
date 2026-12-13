import type { CollectionColor } from '../../api/types';

export const COLLECTION_COLORS: Array<{ id: CollectionColor; hex: string; labelZh: string; labelEn: string }> = [
  { id: '', hex: '', labelZh: '默认', labelEn: 'Default' },
  { id: 'sage', hex: '#488263', labelZh: '松绿', labelEn: 'Sage' },
  { id: 'teal', hex: '#387e85', labelZh: '青蓝', labelEn: 'Teal' },
  { id: 'slate', hex: '#5276a3', labelZh: '靛灰', labelEn: 'Slate' },
  { id: 'amber', hex: '#c28b2c', labelZh: '暖黄', labelEn: 'Amber' },
  { id: 'rose', hex: '#b3616f', labelZh: '暮红', labelEn: 'Rose' },
  { id: 'violet', hex: '#7c659e', labelZh: '藕紫', labelEn: 'Violet' },
];

export function collectionColorHex(color?: CollectionColor): string | null {
  if (!color) return null;
  const hit = COLLECTION_COLORS.find((c) => c.id === color);
  return hit && hit.hex ? hit.hex : null;
}
