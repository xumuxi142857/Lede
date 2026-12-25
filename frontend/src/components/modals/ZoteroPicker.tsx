import { useState } from 'react';
import { useI18n } from '../../i18n';

type Entry = { key: string; title: string; attachment?: boolean; meta?: Record<string, unknown> | null };

export function ZoteroPicker({ onPick }: { onPick: (file: File, meta?: Record<string, unknown> | null) => void }) {
  const zh = useI18n().lang === 'zh';
  const [query, setQuery] = useState('');
  const [entries, setEntries] = useState<Entry[]>([]);
  const [parent, setParent] = useState('');
  const [parentMeta, setParentMeta] = useState<Record<string, unknown> | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const run = async (action: 'search' | 'list' | 'pick', entry?: Entry) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const endpoint = action === 'search' ? 'papers?q=' + encodeURIComponent(query.trim())
        : entry!.key + (action === 'list' ? '/attachments' : '/pdf');
      const res = await fetch('/api/zotero/' + endpoint, {
        headers: { 'X-Lede-Zotero': 'read' }, cache: 'no-store',
      });
      if (!res.ok) {
        if (res.status === 413) throw new Error(zh ? '附件超过导入大小限制。' : 'Attachment exceeds the size limit.');
        if (action === 'pick') throw new Error(zh ? '请先在 Zotero 中下载并打开此 PDF。' : 'Download this PDF in Zotero first.');
        throw new Error(zh ? '请启动 Zotero，在设置 → 高级中允许本机应用与 Zotero 通信。'
          : 'Open Zotero and allow local applications to communicate with it in Settings → Advanced.');
      }
      if (action === 'pick') {
        const title = (parent || entry!.title).replace(/[\\/:*?"<>|]/g, '-').replace(/\.pdf$/i, '').slice(0, 120);
        const blob = await res.blob();
        const carriedMeta = parentMeta ?? entry?.meta ?? null;
        onPick(new File([blob], (title || entry!.key) + '.pdf', { type: 'application/pdf' }), carriedMeta);
        setEntries([]);
        setParent('');
        setParentMeta(null);
        return;
      }
      const { items }: { items: Entry[] } = await res.json();
      setEntries(items);
      setParent(action === 'list' ? entry!.title : '');
      setParentMeta(action === 'list' ? (entry?.meta ?? null) : null);
      if (!items.length) setError(zh ? '未找到匹配的条目或 PDF 附件。' : 'No matching items or PDF attachments.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Zotero unavailable');
    } finally {
      setBusy(false);
    }
  };

  return (
    <details className="rounded-lg border border-[var(--border)] px-3 py-2 text-[12px]">
      <summary className="cursor-pointer font-medium text-[var(--accent)]">
        {zh ? '从本机 Zotero 选择 PDF' : 'Choose a PDF from local Zotero'}
      </summary>
      <p className="my-2 text-[var(--ink-muted)]">
        {zh ? '只读个人文库。搜索后选择附件，导入副本，不修改 Zotero。'
          : 'Read your personal library and import a copy. Zotero stays unchanged.'}
      </p>
      <div className="flex gap-2">
        <input className="min-w-0 flex-1 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 py-1"
          value={query} maxLength={160} placeholder={zh ? '标题、作者，留空查最近条目' : 'Title, author, or leave blank for recent items'}
          onChange={e => setQuery(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); void run('search'); } }} />
        <button type="button" disabled={busy} onClick={() => void run('search')}
          className="rounded-md bg-[var(--accent)] px-3 text-[var(--accent-contrast)]">
          {busy ? '…' : zh ? '搜索' : 'Search'}
        </button>
      </div>
      {parent && <p className="mt-2 truncate font-semibold" title={parent}>{parent}</p>}
      {error && <p className="mt-2 text-[var(--danger)]" role="status">{error}</p>}
      <div className="lede-scroll max-h-40 overflow-y-auto">
        {entries.map(entry => (
          <button key={entry.key} type="button" disabled={busy} title={entry.title}
            onClick={() => void run(parent || entry.attachment ? 'pick' : 'list', entry)}
            className="block w-full truncate rounded-md px-2 py-1.5 text-left hover:bg-[var(--shell-hover)]">
            {parent || entry.attachment ? '+ PDF · ' : ''}{entry.title}
          </button>
        ))}
      </div>
    </details>
  );
}
