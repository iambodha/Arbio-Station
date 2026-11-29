import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { parseInlineBold, renderInlineMarkdown } from './InlineMarkdown';

describe('InlineMarkdown', () => {
  it('renders **bold** spans as <strong> elements without literal asterisks', () => {
    expect(parseInlineBold('Go to **3. OG links** and open **Nuki lock**.')).toEqual([
      { bold: false, text: 'Go to ' },
      { bold: true, text: '3. OG links' },
      { bold: false, text: ' and open ' },
      { bold: true, text: 'Nuki lock' },
      { bold: false, text: '.' },
    ]);
    const html = renderToStaticMarkup(<p>{renderInlineMarkdown('Go to **3. OG links** and open **Nuki lock**.')}</p>);
    expect(html).toBe('<p>Go to <strong>3. OG links</strong> and open <strong>Nuki lock</strong>.</p>');
  });

  it('escapes HTML tags safely without dangerouslySetInnerHTML', () => {
    const html = renderToStaticMarkup(<p>{renderInlineMarkdown('**<img src=x onerror=alert(1)>** & <script>bad()</script>')}</p>);
    expect(html).toBe('<p><strong>&lt;img src=x onerror=alert(1)&gt;</strong> &amp; &lt;script&gt;bad()&lt;/script&gt;</p>');
  });

  it('leaves plain text and unmatched asterisks untouched', () => {
    expect(renderToStaticMarkup(<p>{renderInlineMarkdown('2 * 3 = 6 and **unclosed')}</p>)).toBe('<p>2 * 3 = 6 and **unclosed</p>');
  });
});
