import { useState } from 'react';
import { Check, ChevronDown, Cloud, CloudAlert, CloudCog, ExternalLink, Laptop, Loader2, RefreshCw, Undo2 } from 'lucide-react';
import { groups, refreshSync, syncAction, useSyncStatus, type Choice, type Group } from '../../api/sync';
import { useI18n } from '../../i18n';

const labels = {
  vocab: ['生词与表达', 'Words & phrases'],
  highlights: ['高亮与批注', 'Highlights'],
  notes: ['论文笔记', 'Paper notes'],
  progress: ['阅读位置', 'Position'],
  status: ['星标与状态', 'Stars & status'],
};
const messages: Record<string, [string, string]> = {
  cloud: ['请先暂停 Lede 云书库自动同步，避免两种服务同时合并记录。', 'Pause automatic cloud sync before enabling automatic GitHub sync.'],
  repository: ['请填写 GitHub 用户名和仓库名，例如 reader/Lede-Sync。', 'Enter the owner and repository, e.g. reader/Lede-Sync.'],
  private: ['这个仓库不是私有仓库，已停止同步。请检查 GitHub 的可见性设置。', 'Sync stopped. The repository must be private.'],
  changed: ['仓库的身份已变更，请核对后重新连接。', 'Repository ID changed. Verify the repository and reconnect.'],
  token: ['请检查细粒度 Token 是否完整、有效。更换时请先断开连接。', 'Check your fine-grained token. Disconnect to replace it.'],
  vault: ['系统凭据库不可用，请解锁后重试。', 'Unlock your system credential store and try again.'],
  access: ['无法访问仓库。请检查仓库名和 Token 的授权范围。', 'Check the repository name and token access.'],
  write: ['无法写入，请确认 Contents 已设为 Read and write，且默认分支允许写入。', 'Allow Contents read and write and check the default branch rules.'],
  empty: ['请先在仓库中创建 README，再试一次。', 'Add a README to initialize this repository.'],
  network: ['暂时连不上 GitHub。记录已保留在本机，可以稍后重试。', 'GitHub is unavailable. Your work is saved locally. Retry later.'],
  limit: ['达到 GitHub 请求或文件大小限制，请稍后重试或检查仓库大小。', 'Rate or size limit reached. Retry later or check repository size.'],
  invalid: ['同步记录格式异常，请检查仓库中的文件。', 'Invalid sync data. Check the repository files.'],
  history: ['同步历史被删除或改动，已暂停写入。请先恢复仓库中的原文件。', 'Sync history changed. Restore the original files before retrying.'],
  stale: ['记录已有新改动，请重新同步后再操作。', 'A record has changed. Sync again before choosing.'],
  draft: ['有草稿尚未保存，请先处理草稿。', 'Save pending drafts before syncing.'],
  busy: ['正在同步，请稍候。', 'Already syncing. Please wait.'],
  name: ['请给这台设备取个简短的名字。', 'Enter a short device name.'],
  local: ['无法连接本机的 Lede 服务。', 'Could not reach the local Lede service.'],
};
const link = 'inline-flex items-center gap-1 font-medium text-[var(--accent)] hover:underline';
const input = 'mt-1 block w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 py-2 text-[13px] text-[var(--ink)] focus:border-[var(--accent)]';
const primary = 'inline-flex items-center justify-center gap-1.5 rounded-lg bg-[var(--accent)] px-3 py-2 font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-50';
const date = (at?: string) => at ? new Date(at).toLocaleString() : '';

export function content(choice: Choice, zh: boolean) {
  const v = choice.value;
  if (!v) return zh ? '已删除或清空' : 'Deleted or cleared';
  if ('paths' in v && Array.isArray(v.paths)) return v.paths.map(p => p.join(' / ')).join(', ');
  if ('note_md' in v) return v.note_md;
  if ('quote' in v) return [v.quote, v.comment, v.color + ' · ' + v.style].filter(Boolean).join('\n');
  return [v.term, v.meaning, v.note, v.source_sentence, v.mastery].filter(Boolean).join('\n');
}

export function SyncBadge() {
  const status = useSyncStatus();
  const { lang } = useI18n();
  if (!status?.connected) return null;
  const zh = lang === 'zh';
  const alert = !!(status.error || status.conflicts.length || status.waiting);
  const Icon = status.busy ? Loader2 : alert ? CloudAlert : status.auto ? CloudCog : Cloud;
  const title = (zh ? 'GitHub 同步' : 'GitHub sync') + ' · ' + (alert ? (zh ? '查看详情' : 'Review') : date(status.last));
  return <button type="button" title={title} aria-label={title} onClick={() => window.dispatchEvent(new Event('lede-sync-open'))}
    className="rounded-lg p-1.5 hover:bg-[var(--shell-hover)]">
    <Icon size={16} className={status.busy ? 'animate-spin' : alert ? 'text-[var(--danger)]' : 'text-[var(--accent)]'} />
  </button>;
}

export function SyncSettings({ initiallyOpen }: { initiallyOpen: boolean }) {
  const zh = useI18n().lang === 'zh';
  const ix = zh ? 0 : 1;
  const status = useSyncStatus();
  const [open, setOpen] = useState(initiallyOpen);
  const [repo, setRepo] = useState('');
  const [name, setName] = useState(zh ? '我的电脑' : 'My computer');
  const [token, setToken] = useState('');
  const [chosen, setChosen] = useState<Group[]>([...groups]);
  const [auto, setAuto] = useState(true);
  const [error, setError] = useState('');
  const [confirm, setConfirm] = useState<'disconnect' | 'undo'>();
  const connected = !!status?.connected;
  const enabled = connected ? status.groups : chosen;
  const automatic = connected ? status.auto : auto;
  const issue = error || status?.error;
  const act = async (action: Parameters<typeof syncAction>[0], body?: object) => {
    setConfirm(undefined);
    setError('');
    try {
      await syncAction(action, body);
      if (action === 'disconnect') setRepo(status?.repo ?? '');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'local');
    } finally {
      if (action === 'connect') setToken('');
    }
  };
  const options = (next: Group[], automatic: boolean) => {
    if (connected) void act('options', { groups: next, auto: automatic });
    else { setChosen(next); setAuto(automatic); }
  };
  const summary = status?.busy ? (zh ? '同步中…' : 'Syncing…')
    : !connected ? (zh ? '未连接' : 'Not connected')
    : issue || status?.conflicts.length ? (zh ? '需要处理' : 'Review')
    : !automatic ? (zh ? '手动同步' : 'Manual') : (zh ? '上次同步 ' : 'Last synced ') + date(status?.last);
  return <section className="rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] text-[12.5px] leading-relaxed text-[var(--ink-secondary)]">
    <button type="button" aria-expanded={open} onClick={() => {
      if (!open) void refreshSync().catch(() => setError('local'));
      if (open) { setToken(''); setConfirm(undefined); }
      setOpen(!open);
    }} className="flex w-full items-center gap-2 rounded-xl px-3.5 py-3 text-left hover:bg-[var(--shell-hover)]">
      <Cloud size={17} className="text-[var(--accent)]" />
      <span className="text-[14px] font-semibold text-[var(--ink)]">{zh ? 'GitHub 同步' : 'GitHub sync'}</span>
      <span className="ml-auto text-right text-[11.5px]">{summary}</span>
      <ChevronDown size={15} className={open ? 'rotate-180' : ''} />
    </button>
    {open && <fieldset disabled={status?.busy} className="min-w-0 space-y-3.5 px-3.5 pb-4">
      {!connected ? <>
        <p>{zh ? '在两台电脑导入同一份 PDF。Lede 只同步下方勾选的记录，原文件留在本机。原句和笔记会写入私有仓库，未经端到端加密。' : 'Import the same PDF on both computers. Only selected records sync. Quotes and notes go to your private repo without end-to-end encryption. PDFs stay local.'}</p>
        <div className="space-y-2">
          <p><a className={link} href="https://github.com/new" target="_blank" rel="noreferrer">{zh ? '1. 新建私有仓库' : '1. Create a private repo'}<ExternalLink size={12} /></a>　{zh ? '选择 Private，添加 README。' : 'Choose Private and add a README.'}</p>
          <div className="grid gap-2 sm:grid-cols-[1.5fr_1fr]">
            <label>{zh ? '仓库' : 'Repository'}<input className={input} autoComplete="off" spellCheck={false} placeholder="username/Lede-Sync" value={repo} onChange={e => setRepo(e.target.value)} /></label>
            <label>{zh ? '这台设备的名称' : 'Device name'}<input className={input} maxLength={48} value={name} onChange={e => setName(e.target.value)} /></label>
          </div>
          <p><a className={link} href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noreferrer">{zh ? '2. 创建细粒度 Token' : '2. Create a fine-grained token'}<ExternalLink size={12} /></a>　{zh ? '每台电脑各建一枚，只选上面的仓库。' : 'One per device, limited to this repository.'} Contents → Read and write</p>
          <label className="block"><span className="sr-only">GitHub Token</span><input type="password" spellCheck={false} autoComplete="new-password" placeholder="github_pat_…" className={input} value={token} onChange={e => setToken(e.target.value)} /></label>
          <p className="text-[11.5px] text-[var(--ink-muted)]">{zh ? 'Token 保存在系统凭据库中，不随书库备份。' : 'Stored in your system keychain and excluded from backups.'}</p>
        </div>
      </> : <>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 break-all">
          <a className={link} href={'https://github.com/' + status.repo} target="_blank" rel="noreferrer">{status.repo}<ExternalLink size={12} /></a>
          <span className="inline-flex items-center gap-1"><Laptop size={14} />{status.name}</span>
        </div>
        <p aria-live="polite">{status.last && date(status.last) + ' · '}{zh ? '发送 ' + (status.sent ?? 0) + ' 条，接收 ' + (status.received ?? 0) + ' 条' : (status.sent ?? 0) + ' sent, ' + (status.received ?? 0) + ' received'}
          {!!status.pending && (zh ? ' · 待发送 ' : ' · Pending ') + status.pending}</p>
        {status.devices.map((d, i) => <p key={i} className="text-[11.5px]">{d.name} · {zh ? '上次写入 ' : 'Last write '}{date(d.at)}</p>)}
      </>}
      <div className="flex flex-wrap gap-1.5">
        {groups.map(g => {
          const active = enabled.includes(g);
          return <button type="button" key={g} aria-pressed={active} disabled={active && enabled.length === 1}
            onClick={() => options(active ? enabled.filter(x => x !== g) : [...enabled, g], automatic)}
            className={'inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[12px] ' + (active
              ? 'border-[var(--accent)] bg-[var(--surface)] text-[var(--accent)]' : 'border-[var(--border-strong)]')}>
            {active && <Check size={12} />}{labels[g][ix]}</button>;
        })}
      </div>
      <label className="flex items-center gap-2">
        <input className="accent-[var(--accent)]" type="checkbox" checked={automatic} onChange={e => options(enabled, e.target.checked)} />
        {zh ? '自动同步 · 启动时、每 5 分钟和网络恢复时，退出时尝试上传' : 'Sync on launch, every 5 minutes and on reconnect. Try uploading on exit.'}
      </label>
      {issue && <p role="alert" className="text-[var(--danger)]">{(messages[issue] ?? messages.local)[ix]}</p>}
      {!!status?.waiting && <p>{zh ? status.waiting + ' 条记录等待匹配。请导入同一份 PDF。原文位置不明确的批注会保留在仓库中。' : status.waiting + ' records awaiting a matching PDF or an unambiguous passage.'}</p>}
      {status?.conflicts.map(c => <div key={c.key} className="space-y-2 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] p-3">
        <h4 className="font-semibold text-[var(--ink)]">{c.title} · {labels[c.kind][ix]}</h4>
        <p>{zh ? '两台设备都改过这条记录。选好之前，两份都会保留。' : 'Both copies are kept until you choose one.'}</p>
        <div className="grid gap-3 sm:grid-cols-2">{c.options.map(o => <div key={o.id} className="min-w-0 space-y-1">
          <p className="text-[11px]">{o.name} · {date(o.at)}</p>
          <p className="max-h-36 overflow-auto whitespace-pre-wrap break-words">{content(o, zh)}</p>
          <button type="button" className={link} onClick={() => void act('resolve', { key: c.key, id: o.id, options: c.options.map(o => o.id) })}>{zh ? '保留这一份' : 'Keep this copy'}</button>
        </div>)}</div>
      </div>)}
      {confirm ? <div className="space-y-2">
        <p>{confirm === 'disconnect'
          ? (zh ? '断开后移除本机的 Token，保留本机记录和 GitHub 历史。' : 'Remove this token from your keychain? Local and GitHub data stay intact.')
          : (zh ? '撤销上次接收的 ' + status?.undo?.count + ' 条改动并关闭自动同步。下次同步会把撤销结果传到其他设备。' : 'Undo the last incoming changes and turn off auto sync? The next sync shares this undo.')}</p>
        <div className="flex gap-4">
          <button type="button" className={link} onClick={() => void act(confirm, { id: status?.undo?.id })}>{zh ? '确认' : 'Confirm'}</button>
          <button type="button" onClick={() => setConfirm(undefined)}>{zh ? '取消' : 'Cancel'}</button>
        </div>
      </div> : <div className="flex flex-wrap items-center gap-3">
        <button type="button" className={primary} disabled={!status || status.busy || (!connected && (!repo.trim() || !name.trim() || !token.trim()))}
          onClick={() => void (connected ? act('run') : act('connect', { repo, name, token, groups: chosen, auto }))}>
          {status?.busy ? <Loader2 className="animate-spin" size={14} /> : <RefreshCw size={14} />}
          {connected ? (zh ? '立即同步' : 'Sync now') : (zh ? '连接并同步' : 'Connect & sync')}
        </button>
        {status?.undo && <button type="button" className={link} title={date(status.undo.at)} onClick={() => setConfirm('undo')}><Undo2 size={13} />{zh ? '撤销上次接收' : 'Undo last import'}</button>}
        {connected && <button type="button" className="ml-auto hover:text-[var(--danger)]" onClick={() => setConfirm('disconnect')}>{zh ? '断开连接' : 'Disconnect'}</button>}
      </div>}
    </fieldset>}
  </section>;
}
