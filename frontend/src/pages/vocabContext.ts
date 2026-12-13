/** Match a whole word or saved phrase without treating punctuation in it as a regex. */
export function contextParts(sentence: string, term: string, lemma: string) {
  const words = [term.trim(), lemma.trim()].filter(Boolean);
  if (!words.length) return [sentence];
  const pattern = words.map(word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  return sentence.split(new RegExp('(?<![\\p{L}\\p{N}])(' + pattern + ')(?![\\p{L}\\p{N}])', 'giu'));
}
