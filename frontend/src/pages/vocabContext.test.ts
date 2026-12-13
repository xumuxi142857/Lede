import { expect, it } from 'vitest';
import { contextParts } from './vocabContext';

it('highlights the word and lemma without marking substrings or using regex metacharacters', () => {
  expect(contextParts('Traces and trace, retrace.', 'traces', 'trace')).toEqual(['', 'Traces', ' and ', 'trace', ', retrace.']);
  expect(contextParts('C++ (C++)', 'C++', '')).toEqual(['', 'C++', ' (', 'C++', ')']);
  expect(contextParts('A model name.', 'not here', '')).toEqual(['A model name.']);
});
