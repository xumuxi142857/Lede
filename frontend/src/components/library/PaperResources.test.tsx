import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { Paper } from '../../api/types';
import { getMessages, I18nContext } from '../../i18n';
import { PaperResources } from './PaperResources';

function render(expanded: boolean, data: Partial<Paper> = {}, lang: 'zh' | 'en' = 'zh') {
  const paper = {
    title: 'Talking about speech', parse_status: 'ready', page_count: 12,
    pdf_filename: 'dcmg_acl2025.pdf', note_md: '', ...data,
  } as Paper;
  return renderToStaticMarkup(
    <I18nContext.Provider value={{ lang, t: getMessages(lang), setLang: () => {} }}>
      <PaperResources paper={paper} expanded={expanded} onRead={() => {}}
        onOpenPaper={() => {}} onOpenVocab={() => {}} />
    </I18nContext.Provider>,
  );
}

const extras = { has_note: true, note_excerpt: 'A note about prosody', highlight_count: 4, vocab_count: 7 };

it('offers independent shortcuts without adding empty actions to a folded paper', () => {
  expect(render(false)).toBe('');
  const html = render(false, extras);
  expect(html.match(/<button /g)).toHaveLength(3);
  expect(html).toContain('笔记');
  expect(html).toContain('高亮与批注');
  expect(html).toContain('生词');
  expect(html).not.toContain('dcmg_acl2025.pdf');
  expect(html).not.toContain(extras.note_excerpt);
});

it('keeps read and compare separate and includes the note preview and both counts', () => {
  const html = render(true, extras);
  expect(html.match(/<button /g)).toHaveLength(5);
  for (const text of ['PDF 正文', '12 页', '对照原 PDF', extras.note_excerpt, '>4<', '>7<']) {
    expect(html).toContain(text);
  }
  const empty = render(true, { page_count: 1 }, 'en');
  expect(empty).toContain('1 page<');
  expect(empty).not.toContain('paper-counts');
  expect(empty).toContain(getMessages('en').library.childEmptyHint);
});

it('allows reading available words when a paper cannot be parsed', () => {
  const html = render(true, { ...extras, parse_status: 'failed', parse_error_code: 'PDF_MISSING' });
  expect(html).not.toContain('对照原 PDF');
  expect(html.match(/<button /g)).toHaveLength(4);
  expect(html.match(/disabled=""/g)).toHaveLength(3);
  expect(html).toMatch(/<button [^>]*paper-words">/);
});
