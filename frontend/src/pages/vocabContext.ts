import type { VocabEntry } from '../api/types';

// Only group for display. Each source keeps its own translation, level and ID.
export function termKey({ term, lemma }: Pick<VocabEntry, 'term' | 'lemma'>) {
  const surface = term.trim().normalize();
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

// Rotate the shortlist each local day, prioritising terms saved repeatedly.
export function dailyWords(groups: Map<string, VocabEntry[]>, date = new Date()) {
  const day = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000;
  const candidates = [...groups.values()].flatMap(contexts => {
    const target = contexts.find(c => c.mastery !== 'known');
    return target ? [{ target, count: contexts.length }] : [];
  });
  if (!candidates.length) return [];
  const rotated = candidates.slice(day % candidates.length).concat(candidates.slice(0, day % candidates.length));
  return rotated.sort((a, b) => b.count - a.count).slice(0, 5).map(c => c.target.id);
}

/** Match a whole word or saved phrase without treating punctuation in it as a regex. */
export function contextParts(sentence: string, term: string, lemma: string) {
  const words = [term.trim(), lemma.trim()].filter(Boolean);
  if (!words.length) return [sentence];
  const pattern = words.map(word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  return sentence.split(new RegExp('(?<![\\p{L}\\p{N}])(' + pattern + ')(?![\\p{L}\\p{N}])', 'giu'));
}
