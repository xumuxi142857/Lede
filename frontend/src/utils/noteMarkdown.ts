import type { JSONContent } from '@tiptap/core';

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderInlineHtml(raw: string): string {
  const escaped = escapeHtml(raw);
  // Protect inline code spans first so markers inside code are left untouched.
  const codeSlots: string[] = [];
  let s = escaped.replace(/`([^`\n]+)`/g, (_m, inner: string) => {
    const idx = codeSlots.length;
    codeSlots.push(`<code>${inner}</code>`);
    return `\u0000CODE${idx}\u0000`;
  });

  s = s.replace(/==([^=\n]+)==/g, '<mark>$1</mark>');
  s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/~~([^~\n]+)~~/g, '<s>$1</s>');
  s = s.replace(/(?<!\*)\*([^*\n]+)\*(?!\*)/g, '<em>$1</em>');

  return s.replace(/\u0000CODE(\d+)\u0000/g, (_m, idx: string) => codeSlots[Number(idx)] ?? '');
}

/**
 * Deterministically converts personal Markdown notes into sanitized TipTap-compatible HTML.
 * Supports headings, paragraphs, bold/italic/strike/code/highlight, bullet/ordered/task lists,
 * blockquotes, fenced code blocks, and horizontal rules.
 */
export function markdownToHtml(source: string): string {
  const normalized = (source || '').replace(/\r\n/g, '\n');
  if (!normalized.trim()) return '<p></p>';

  const lines = normalized.split('\n');
  const out: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code block
    if (trimmed.startsWith('```')) {
      i++;
      const codeLines: string[] = [];
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      out.push(`<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
      continue;
    }

    // Heading (#, ##, ###)
    const heading = trimmed.match(/^(#{1,3})\s+(.*)$/);
    if (heading) {
      const level = heading[1].length;
      out.push(`<h${level}>${renderInlineHtml(heading[2])}</h${level}>`);
      i++;
      continue;
    }

    // Horizontal rule
    if (/^(?:---+|\*\*\*+)$/.test(trimmed)) {
      out.push('<hr>');
      i++;
      continue;
    }

    // Blockquote
    if (trimmed.startsWith('>')) {
      const qLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        qLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      const paragraphs = qLines
        .join('\n')
        .split(/\n{2,}/)
        .map((chunk) => `<p>${chunk.split('\n').map(renderInlineHtml).join('<br>')}</p>`)
        .join('');
      out.push(`<blockquote>${paragraphs}</blockquote>`);
      continue;
    }

    // Task list (- [ ] / - [x])
    if (/^[-*+]\s+\[([ xX])\]\s*/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*+]\s+\[([ xX])\]\s*/.test(lines[i].trim())) {
        const m = lines[i].trim().match(/^[-*+]\s+\[([ xX])\]\s*(.*)$/);
        const checked = Boolean(m && m[1].toLowerCase() === 'x');
        const body = m ? m[2] : '';
        items.push(
          `<li data-type="taskItem" data-checked="${checked ? 'true' : 'false'}"><label><input type="checkbox"${
            checked ? ' checked="checked"' : ''
          }><span></span></label><div><p>${renderInlineHtml(body)}</p></div></li>`,
        );
        i++;
      }
      out.push(`<ul data-type="taskList">${items.join('')}</ul>`);
      continue;
    }

    // Bullet list
    if (/^[-*+]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (
        i < lines.length &&
        /^[-*+]\s+/.test(lines[i].trim()) &&
        !/^[-*+]\s+\[([ xX])\]\s*/.test(lines[i].trim())
      ) {
        const body = lines[i].trim().replace(/^[-*+]\s+/, '');
        items.push(`<li><p>${renderInlineHtml(body)}</p></li>`);
        i++;
      }
      out.push(`<ul>${items.join('')}</ul>`);
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        const body = lines[i].trim().replace(/^\d+\.\s+/, '');
        items.push(`<li><p>${renderInlineHtml(body)}</p></li>`);
        i++;
      }
      out.push(`<ol>${items.join('')}</ol>`);
      continue;
    }

    // Standard paragraph (absorb consecutive plain lines until blank or block starter)
    const para: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !lines[i].trim().startsWith('```') &&
      !/^#{1,3}\s+/.test(lines[i].trim()) &&
      !/^(?:---+|\*\*\*+)$/.test(lines[i].trim()) &&
      !lines[i].trim().startsWith('>') &&
      !/^[-*+]\s+/.test(lines[i].trim()) &&
      !/^\d+\.\s+/.test(lines[i].trim())
    ) {
      para.push(lines[i].trim());
      i++;
    }
    out.push(`<p>${para.map(renderInlineHtml).join('<br>')}</p>`);
  }

  return out.length > 0 ? out.join('') : '<p></p>';
}

function serializeInline(nodes: JSONContent[] | undefined): string {
  if (!nodes || nodes.length === 0) return '';
  let result = '';
  for (const node of nodes) {
    if (node.type === 'hardBreak') {
      result += '\n';
      continue;
    }
    if (node.type !== 'text') continue;
    let chunk = node.text ?? '';
    const marks = node.marks ?? [];
    // Apply code innermost so formatting around code stays valid.
    const hasCode = marks.some((m) => m.type === 'code');
    if (hasCode) {
      chunk = `\`${chunk}\``;
    } else {
      for (const m of marks) {
        if (m.type === 'bold') chunk = `**${chunk}**`;
        else if (m.type === 'italic') chunk = `*${chunk}*`;
        else if (m.type === 'strike') chunk = `~~${chunk}~~`;
        else if (m.type === 'highlight') chunk = `==${chunk}==`;
      }
    }
    result += chunk;
  }
  return result;
}

function serializeListItemContent(item: JSONContent): string {
  const parts: string[] = [];
  for (const child of item.content ?? []) {
    if (child.type === 'paragraph') {
      parts.push(serializeInline(child.content));
    } else {
      const nested = serializeNode(child);
      if (nested) parts.push(nested);
    }
  }
  return parts.join('\n  ');
}

function serializeNode(node: JSONContent): string {
  switch (node.type) {
    case 'heading': {
      const level = Math.max(1, Math.min(3, Number(node.attrs?.level) || 2));
      const text = serializeInline(node.content);
      return `${'#'.repeat(level)} ${text}`.trimEnd();
    }
    case 'paragraph': {
      return serializeInline(node.content);
    }
    case 'horizontalRule': {
      return '---';
    }
    case 'codeBlock': {
      const text = (node.content ?? []).map((n) => n.text ?? '').join('');
      return `\`\`\`\n${text}\n\`\`\``;
    }
    case 'blockquote': {
      const inner = (node.content ?? []).map(serializeNode).filter((s) => s.length > 0).join('\n\n');
      return inner
        .split('\n')
        .map((ln) => (ln ? `> ${ln}` : '>'))
        .join('\n');
    }
    case 'bulletList': {
      return (node.content ?? [])
        .map((item) => `- ${serializeListItemContent(item)}`.trimEnd())
        .join('\n');
    }
    case 'orderedList': {
      const start = Number(node.attrs?.start) || 1;
      return (node.content ?? [])
        .map((item, idx) => `${start + idx}. ${serializeListItemContent(item)}`.trimEnd())
        .join('\n');
    }
    case 'taskList': {
      return (node.content ?? [])
        .map((item) => {
          const checked = Boolean(item.attrs?.checked);
          const body = serializeListItemContent(item);
          return `- [${checked ? 'x' : ' '}] ${body}`.trimEnd();
        })
        .join('\n');
    }
    default:
      return '';
  }
}

/**
 * Serializes a TipTap JSON document into clean, portable standard Markdown.
 */
export function tiptapJsonToMarkdown(doc: JSONContent): string {
  const blocks = (doc.content ?? []).map(serializeNode);
  // Drop trailing blank lines while keeping intentional empty structure minimal.
  while (blocks.length > 0 && blocks[blocks.length - 1] === '') {
    blocks.pop();
  }
  return blocks.join('\n\n');
}
