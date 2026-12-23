import { it, expect } from 'vitest';
import { paragraphs, type Run } from './parse';

function line(x: number, y: number, text: string, w = 220): Run {
  return { x, y, w, h: 10, text };
}
it('reads a full-width title before columns, keeps their order and removes a standalone footer', () => {
  const lines = [{ ...line(52,30,'Research paper',480),h:18 },line(300,792,'42',10)];
  for (let i=0; i<4; i++) lines.push(line(324,80+i*12,'Right'+i),line(40,80+i*12,'Left'+i));
  const result = paragraphs(lines,600,800,0);
  expect(result.map(b => b.text)).toEqual(['Research paper','Left0 Left1 Left2 Left3','Right0 Right1 Right2 Right3']);
  expect(result[0].type).toBe('title');
});
it('joins wrapped text while keeping prefixes and paragraph breaks', () => {
  const result = paragraphs([line(20,35,'Computa-'),line(20,47,'tion is well-'),line(20,59,'known.'),line(20,100,'Conclusion.')],600,800,1);
  expect(result.map(b => b.text)).toEqual(['Computation is well-known.','Conclusion.']);
  expect(result[0].id).toBe('p2-b1');
  expect(paragraphs([],600,800,0)).toEqual([]);
});
