import { describe, expect, it } from 'vitest';
import { markdownToHtml, tiptapJsonToMarkdown } from './noteMarkdown';

describe('noteMarkdown bidirectional conversion', () => {
  it('converts headings, inline styles, highlights, quotes, lists, and task checklists to HTML', () => {
    const md = [
      '## Key Idea',
      '',
      'Uses **free-form CoT** with ==explicit lack of knowledge== and `PICTURE`.',
      '',
      '- [ ] Reproduce Table 1',
      '- [x] Check *ToMi* baseline',
      '',
      '> "LLMs can inhibit responses when lack of knowledge is explicit."',
      '',
      '---',
    ].join('\n');

    const html = markdownToHtml(md);
    expect(html).toContain('<h2>Key Idea</h2>');
    expect(html).toContain('<strong>free-form CoT</strong>');
    expect(html).toContain('<mark>explicit lack of knowledge</mark>');
    expect(html).toContain('<code>PICTURE</code>');
    expect(html).toContain('data-type="taskList"');
    expect(html).toContain('data-checked="false"');
    expect(html).toContain('data-checked="true"');
    expect(html).toContain('<blockquote>');
    expect(html).toContain('<hr>');
  });

  it('escapes raw HTML tags safely when converting Markdown to HTML', () => {
    const html = markdownToHtml('<script>alert(1)</script> **safe**');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('<strong>safe</strong>');
  });

  it('serializes TipTap JSON AST back to clean portable Markdown', () => {
    const md = tiptapJsonToMarkdown({
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Method' }] },
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Core idea: ' },
            { type: 'text', text: 'reveal', marks: [{ type: 'bold' }] },
            { type: 'text', text: ' ' },
            { type: 'text', text: 'ignorance', marks: [{ type: 'highlight' }] },
          ],
        },
        {
          type: 'taskList',
          content: [
            {
              type: 'taskItem',
              attrs: { checked: false },
              content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Read Appendix B' }] }],
            },
            {
              type: 'taskItem',
              attrs: { checked: true },
              content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Compare SimToM' }] }],
            },
          ],
        },
        {
          type: 'blockquote',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Achieves +7.3% on false-belief.' }] }],
        },
      ],
    });

    expect(md).toBe(
      [
        '## Method',
        '',
        'Core idea: **reveal** ==ignorance==',
        '',
        '- [ ] Read Appendix B',
        '- [x] Compare SimToM',
        '',
        '> Achieves +7.3% on false-belief.',
      ].join('\n'),
    );
  });
});
