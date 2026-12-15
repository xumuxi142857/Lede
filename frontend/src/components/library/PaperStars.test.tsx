import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { getMessages, I18nContext } from '../../i18n';
import { PaperStars, StarFilter } from './PaperStars';

it('fills up to the chosen star and identifies only the button that clears it', () => {
  const html = renderToStaticMarkup(
    <I18nContext.Provider value={{ lang: 'zh', t: getMessages('zh'), setLang: () => {} }}>
      <PaperStars value={2} onChange={async () => {}} />
    </I18nContext.Provider>,
  );
  expect(html.match(/data-filled="true"/g)).toHaveLength(2);
  expect(html.match(/aria-pressed="true"/g)).toHaveLength(1);
  expect(html).toContain('aria-label="取消星标（当前 2 星）"');
  expect(html).toContain('aria-label="设为 1 星"');
  expect(html).toContain('aria-label="设为 3 星"');
});

it('offers all ratings together and each of the three levels separately', () => {
  const html = renderToStaticMarkup(
    <I18nContext.Provider value={{ lang: 'en', t: getMessages('en'), setLang: () => {} }}>
      <StarFilter value={3} onChange={() => {}} />
    </I18nContext.Provider>,
  );
  expect(html.match(/<option /g)).toHaveLength(4);
  expect(html).toContain('All ratings');
  expect(html).toContain('selected="">3 stars');
});
