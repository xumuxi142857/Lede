import type { VocabEntry } from '../api/types';

// Only group for display. Each source keeps its own translation, level and ID.
export function termKey({ term, lemma, kind }: Pick<VocabEntry, 'term' | 'lemma' | 'kind'>) {
  const surface = term.trim().normalize();
  if (kind === 'expression') return 'expression:' + surface.replace(/\s+/g, ' ').toLowerCase();
  if (/[A-Z].*[A-Z]|[a-z][A-Z]|\d/.test(surface)) return surface;
  return (lemma.trim().normalize() || surface).toLowerCase();
}

export function groupContexts(records: VocabEntry[]) {
  const groups = new Map<string, VocabEntry[]>();
  for (const record of records) {
    const key = termKey(record);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(record);
  }
  return groups;
}

/** Match a whole word or saved phrase without treating punctuation in it as a regex. */
export function contextParts(sentence: string, term: string, lemma: string) {
  const words = [term.trim(), lemma.trim()].filter(Boolean);
  if (!words.length) return [sentence];
  const pattern = words.map(word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  return sentence.split(new RegExp('(?<![\\p{L}\\p{N}])(' + pattern + ')(?![\\p{L}\\p{N}])', 'giu'));
}
