import { expect, it } from 'vitest';
import type { VocabEntry } from '../api/types';
import { contextParts, groupContexts } from './vocabContext';

function entry(id: string, term: string, lemma = '', mastery: VocabEntry['mastery'] = 'new'): VocabEntry {
  return { id, term, lemma, mastery, meaning: id, paper_id: id, source_sentence: term, pos: '', phonetic: '',
    block_id: 'b', start_offset: 0, end_offset: term.length, created_at: '' };
}

it('groups inflections by lemma without losing contexts or combining US with us', () => {
  const rows = [entry('paper1', 'Traces', 'trace'), entry('paper2', 'trace'), entry('x', 'US', 'us'), entry('y', 'us')];
  const groups = groupContexts(rows);
  expect(groups.size).toBe(3);
  expect(groups.get('trace')).toEqual(rows.slice(0, 2));
  expect(groups.get('US')?.[0].meaning).toBe('x');
});

it('keeps every context available regardless of when it was saved or its level', () => {
  const entries = [entry('1', 'trace', '', 'known'), entry('2', 'trace', '', 'learning'),
    ...['one', 'two', 'three', 'four', 'five', 'six'].map(word => entry(word, word))];
  const groups = groupContexts(entries);
  expect(groups.size).toBe(7);
  expect(groups.get('trace')).toEqual(entries.slice(0, 2));
  expect([...groups.values()].flat()).toEqual(entries);
});

it('highlights the word and lemma without marking substrings or using regex metacharacters', () => {
  expect(contextParts('Traces and trace, retrace.', 'traces', 'trace')).toEqual(['', 'Traces', ' and ', 'trace', ', retrace.']);
  expect(contextParts('C++ (C++)', 'C++', '')).toEqual(['', 'C++', ' (', 'C++', ')']);
  expect(contextParts('A model name.', 'not here', '')).toEqual(['A model name.']);
});
