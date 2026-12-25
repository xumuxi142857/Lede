import { useEffect, useState } from 'react';
import { ChevronDown, Cloud, CloudAlert, CloudCog, CloudOff, Copy, Loader2, RefreshCw } from 'lucide-react';
import { cloudAction, refreshCloud, useCloud, type CloudPaper } from '../../api/cloud';
import { useI18n } from '../../i18n';
import { content } from './SyncSettings';
import setupSql from '../../../../packaging/cloudbase/setup.sql?raw';

const errors: Record<string, [string, string]> = {
  environment: ['云服务地址配置有误，请检查环境 ID。', 'Check the cloud environment ID.'],
  key_format: ['密钥格式不完整，请重新复制完整的客户端 Publishable Key。', 'Copy the complete client Publishable Key.'],
  server_key: ['检测到服务端密钥，已自动拦截。请使用客户端 Publishable Key。', 'Server credential blocked. Use a client Publishable Key.'],
  key: ['云端未接受该密钥，请核对环境 ID 和密钥是否匹配。', 'Check that the Publishable Key matches the environment ID.'],
  auth_version: ['请重新打开云书库后重试。', 'Reopen Cloud library and try again.'],
  auth_rejected: ['登录请求被拒绝，请确认邮箱已开启注册或核对环境配置。', 'Authentication rejected. Check your account or cloud settings.'],
  captcha: ['云端要求人机验证，当前桌面端暂不支持。', 'Captcha verification is required and not supported here.'],
  email: ['请输入有效的邮箱地址。', 'Enter a valid email address.'],
  weak: ['密码至少需要 8 位字符。', 'Use a password with at least 8 characters.'],
  password: ['邮箱或密码不正确，请重试。', 'Incorrect email or password.'],
  signup: ['注册未完成，请检查密码长度（至少 8 位），或直接登录已有账号。', 'Could not register. Check password length (8+) or sign in.'],
  provider: ['云端尚未开启邮箱注册登录。', 'Email sign-in is not enabled on this cloud environment.'],
  unverified: ['验证码或确认邮件已发送，请查收邮箱后继续。', 'Check your inbox for the verification code or confirmation link.'],
  code: ['验证码无效或已过期，请重新获取。', 'Verification code is invalid or expired.'],
  expired: ['登录状态已过期，请重新登录。', 'Session expired. Please sign in again.'],
  vault: ['无法访问系统凭据库，请先解锁系统凭据。', 'Unlock your system credential store.'],
  account: ['当前本地书库已绑定其他账号，请使用原账号登录，或切换数据目录。', 'This library is linked to another account.'],
  github: ['请先在下方暂停 GitHub 自动同步，避免重复合并。', 'Pause automatic GitHub sync first.'],
  draft: ['请先保存正在编辑的笔记。', 'Save your draft notes first.'],
  busy: ['正在同步中，请稍候。', 'Sync is already running.'],
  network: ['暂时连不上云端，请检查网络。离线期间可照常阅读。', 'Cannot reach the cloud right now. Local reading works offline.'],
  setup: ['云端尚未初始化数据表，请在高级设置中执行初始化 SQL。', 'Cloud tables are not initialized yet.'],
  policy: ['没有读写权限，请检查云端权限规则。', 'Permission denied by cloud storage/database policy.'],
  size: ['有论文体积超过云端限制，请先在同步列表中取消勾选该篇。', 'A paper exceeds the size limit. Exclude it and retry.'],
  limit: ['请求过于频繁，请稍后再试。', 'Too many requests. Try again shortly.'],
  disk: ['无法读写本机文件，请检查磁盘空间和权限。', 'Check local disk space and permissions.'],
  integrity: ['文件校验失败，请检查对应论文后重试。', 'File verification failed.'],
  stale: ['云端记录已有变化，请先同步一次。', 'Records changed. Sync again first.'],
  local: ['本机服务暂未响应，请重新打开设置。', 'Local app did not respond. Reopen Settings.'],
  cloud: ['云端同步失败，请稍后重试或检查云服务额度。', 'Cloud sync failed. Check your connection and quota.'],
};

const box = 'w-full rounded-lg bg-[var(--surface)] px-3 py-2 border border-[var(--border-strong)] text-[var(--ink)] placeholder:text-[var(--ink-faint)] focus:border-[var(--accent)] focus:outline-none';
const link = 'inline-flex items-center gap-1 text-[var(--accent)] hover:underline';
const button = 'inline-flex items-center justify-center gap-1.5 rounded-lg bg-[var(--accent)] px-4 py-2 font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-45';
const human = (size: number) => size < 1048576 ? Math.ceil(size / 1024) + ' KB'
  : size >= 1073741824 ? (size / 1073741824).toFixed(2) + ' GB' : (size / 1048576).toFixed(1) + ' MB';

export function CloudBadge() {
  const status = useCloud();
  const zh = useI18n().lang === 'zh';
  const expired = status?.error === 'expired';
  const alert = !!(status?.error && !expired) || !!(status?.conflicts.length);
  const Icon = status?.busy ? Loader2 : alert ? CloudAlert : expired ? CloudOff : status?.signed && status.auto ? CloudCog : Cloud;
  return (
    <button
      type="button"
      className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-[13px] text-[var(--ink-secondary)] hover:bg-[var(--shell-hover)]"
      onClick={() => window.dispatchEvent(new Event('lede-cloud-open'))}
    >
      <Icon size={16} className={status?.busy ? 'animate-spin' : alert ? 'text-[var(--danger)]' : expired ? 'text-[var(--warn)]' : 'text-[var(--accent)]'} />
      <span>{zh ? '云书库' : 'Cloud library'}</span>
      <span className="ml-auto text-[11px] text-[var(--ink-muted)]">
        {status?.busy
          ? (zh ? '同步中' : 'Syncing')
          : expired
            ? (zh ? '重新登录' : 'Sign in again')
            : alert
              ? (zh ? '查看详情' : 'Review')
              : !status?.signed
                ? (zh ? '登录同步' : 'Sign in')
                : !status.enabled
                  ? (zh ? '待开启' : 'Set up')
                  : human(status.bytes ?? 0)}
      </span>
    </button>
  );
}

export function CloudSettings({ initiallyOpen }: { initiallyOpen: boolean }) {
  const status = useCloud();
  const zh = useI18n().lang === 'zh';
  const [open, setOpen] = useState(initiallyOpen);
  const [mode, setMode] = useState<'login' | 'signup' | 'verify'>('login');
  const [version, setVersion] = useState<'v3' | 'v4'>();
  const [env, setEnv] = useState('');
  const [customOpen, setCustomOpen] = useState(false);

  const isManaged = Boolean(status?.managed);
  const effectiveEnv = env.trim().toLowerCase() || status?.suggestedEnv || status?.env || '';
  const usingPreset = Boolean(isManaged && (!env.trim() || env.trim().toLowerCase() === status?.suggestedEnv));
  const configured = status?.suggestedEnv && status.suggestedEnv === effectiveEnv ? status.suggestedVersion : undefined;
  const authVersion = configured ?? version ?? status?.authVersion ?? 'v3';
  const native = authVersion === 'v3';
  const needsPassword = mode === 'login' || (native ? mode === 'verify' : mode === 'signup');

  const [key, setKey] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [selection, setSelection] = useState<Record<string, boolean>>({});
  const [automatic, setAutomatic] = useState<boolean>();
  const [future, setFuture] = useState<boolean>();
  const [issue, setIssue] = useState('');
  const [query, setQuery] = useState('');
  const [copied, setCopied] = useState(false);
  const [confirm, setConfirm] = useState<{ action: 'undo' | 'forget' | 'logout'; paper?: CloudPaper }>();

  useEffect(() => { if (open) void refreshCloud().catch(() => setIssue('local')); }, [open]);
  useEffect(() => {
    if (status?.env) setEnv(status.env);
    else if (status?.suggestedEnv) setEnv(status.suggestedEnv);
  }, [status?.env, status?.suggestedEnv]);

  const error = issue || status?.error;
  const busy = status?.busy;
  const papers = status?.papers ?? [];
  const chosen = (p: CloudPaper) => selection[p.digest] ?? p.selected;
  const selected = papers.filter(chosen).map(p => p.digest);
  const filtered = papers.filter(p => p.title.toLowerCase().includes(query.trim().toLowerCase()));
  const auto = automatic ?? (status?.enabled ? !!status.auto : true);
  const newOnes = future ?? status?.future ?? true;
  const edited = automatic !== undefined || future !== undefined || Object.keys(selection).length > 0;
  const clearSecret = () => { setPassword(''); setKey(''); setCode(''); };

  const act = async (action: Parameters<typeof cloudAction>[0], payload?: object) => {
    setIssue('');
    setConfirm(undefined);
    try {
      await cloudAction(action, payload);
      setMode('login'); setKey('');
      if (action === 'logout' || action === 'options' || action === 'undo' || action === 'forget') {
        setSelection({}); setAutomatic(undefined); setFuture(undefined); setQuery('');
      }
      if (action === 'logout') setEmail('');
    } catch (e) {
      const detail = e instanceof Error ? e.message : 'local';
      if (detail === 'unverified') { setKey(''); setMode('verify'); }
      setIssue(detail);
    } finally {
      setPassword(''); setCode('');
      if (action === 'logout') setKey('');
    }
  };

  const run = (saveOnly = false) => {
    if (!status?.enabled || edited) {
      void act('options', { selected, listed: papers.map(p => p.digest), auto, future: newOnes, saveOnly });
    } else void act('run');
  };

  const signIn = () => void act(mode, {
    email,
    password,
    env: effectiveEnv,
    key: usingPreset ? '' : key,
    code,
    authVersion,
  });

  const hasCloudTarget = Boolean(usingPreset || (effectiveEnv && (key.trim() || status?.env)));
  const canSubmitAuth = Boolean(
    hasCloudTarget && email.trim() && (mode !== 'verify' || code.trim()) && (!needsPassword || password),
  );

  const phase = status?.phase;
  const phaseName = phase?.kind === 'download' ? (zh ? '下载' : 'Download') : phase?.kind === 'upload' ? (zh ? '上传' : 'Upload') : '';
  const summary = busy ? phaseName && phase ? phaseName + ' ' + phase.index + ' / ' + phase.total : (zh ? '正在连接…' : 'Connecting…')
    : !status?.signed ? (zh ? '未登录' : 'Signed out') : !status.enabled ? (zh ? '待开启同步' : 'Ready to sync')
    : !status.auto ? (zh ? '手动同步' : 'Manual') : (zh ? '自动同步中' : 'Auto-sync on');

  return (
    <section className="rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] text-[12.5px] leading-relaxed text-[var(--ink-secondary)]">
      <button
        type="button"
        aria-expanded={open}
        className="flex w-full items-center gap-2 rounded-xl px-3.5 py-3 hover:bg-[var(--shell-hover)]"
        onClick={() => { setOpen(!open); clearSecret(); setConfirm(undefined); }}
      >
        {busy ? <Loader2 size={17} className="animate-spin" /> : <Cloud size={17} className="text-[var(--accent)]" />}
        <span className="text-[14px] font-semibold text-[var(--ink)]">{zh ? 'Lede 云书库' : 'Lede Cloud'}</span>
        <span className="ml-auto text-[11.5px]">{summary}</span>
        <ChevronDown size={15} className={open ? 'rotate-180 transition-transform' : 'transition-transform'} />
      </button>

      {open && (
        <fieldset data-cloud-editing={edited || confirm ? true : undefined} disabled={busy} className="min-w-0 space-y-3 px-3.5 pb-4">
          {error && (
            <p role="alert" className={error === 'unverified' ? 'rounded-lg bg-[var(--accent-soft)] px-3 py-2 text-[var(--accent)]' : 'rounded-lg bg-[var(--danger-soft)] px-3 py-2 text-[var(--danger)]'}>
              {error === 'unverified' && native
                ? (zh ? '验证码已发至你的邮箱，输入验证码并设置登录密码即可完成注册。' : 'Check your email for a code and set your password.')
                : (errors[error] ?? errors.cloud)[zh ? 0 : 1]}
            </p>
          )}

          {!status?.signed ? (
            <div className="space-y-3">
              <p className="text-[12.5px] text-[var(--ink-secondary)]">
                {zh
                  ? '在两台电脑登录同一个账号，自动同步你的论文、科研卡片、标签、笔记与阅读进度。'
                  : 'Sign in with the same account on your devices to sync papers, research cards, tags, notes, and reading progress.'}
              </p>

              {/* Simple Login / Create Account mode tabs */}
              <div className="inline-flex rounded-lg border border-[var(--border)] bg-[var(--surface)] p-0.5 text-[12px]">
                <button
                  type="button"
                  onClick={() => { setIssue(''); setMode('login'); setPassword(''); setCode(''); }}
                  className={`rounded-md px-3.5 py-1 font-medium transition-colors ${
                    mode === 'login' ? 'bg-[var(--elevated)] text-[var(--ink)] shadow-[var(--shadow-sm)]' : 'text-[var(--ink-muted)] hover:text-[var(--ink)]'
                  }`}
                >
                  {zh ? '账号登录' : 'Sign in'}
                </button>
                <button
                  type="button"
                  onClick={() => { setIssue(''); setMode('signup'); setPassword(''); setCode(''); }}
                  className={`rounded-md px-3.5 py-1 font-medium transition-colors ${
                    mode !== 'login' ? 'bg-[var(--elevated)] text-[var(--ink)] shadow-[var(--shadow-sm)]' : 'text-[var(--ink-muted)] hover:text-[var(--ink)]'
                  }`}
                >
                  {zh ? '注册新账号' : 'Create account'}
                </button>
              </div>

              {!hasCloudTarget && (
                <div className="rounded-lg border border-dashed border-[var(--border-strong)] bg-[var(--surface)] px-3 py-2 text-[12px] text-[var(--ink-muted)]">
                  {zh
                    ? '当前本地开发版尚未内置默认云服务。请先展开下方「自定义云服务」填入你的环境 ID 和公开密钥（只需配置一次），或打包内置云配置后即可免配直接登录。'
                    : 'No default cloud service is bundled in this build yet. Configure your cloud environment below once to enable sign-in.'}
                </div>
              )}

              {/* Clean email + password form */}
              <div
                className="grid gap-2 sm:grid-cols-2"
                onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && canSubmitAuth) { e.preventDefault(); signIn(); } }}
              >
                <input
                  className={box}
                  type="email"
                  autoComplete="email"
                  readOnly={mode === 'verify'}
                  placeholder={zh ? '邮箱地址' : 'Email address'}
                  aria-label={zh ? '邮箱' : 'Email'}
                  value={email}
                  onChange={e => setEmail(e.target.value)}
                />
                {mode === 'verify' && (
                  <input
                    className={box}
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    placeholder={zh ? '邮箱验证码' : 'Verification code'}
                    value={code}
                    onChange={e => setCode(e.target.value)}
                  />
                )}
                {needsPassword && (
                  <input
                    className={box}
                    type="password"
                    autoComplete={mode !== 'login' ? 'new-password' : 'current-password'}
                    placeholder={mode !== 'login' ? (zh ? '设置密码（至少 8 位）' : 'Password (8+ chars)') : (zh ? '输入密码' : 'Password')}
                    value={password}
                    onChange={e => setPassword(e.target.value)}
                  />
                )}
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <button type="button" className={button} disabled={!canSubmitAuth} onClick={signIn}>
                  {mode === 'signup'
                    ? native ? (zh ? '发送邮箱验证码' : 'Send code') : (zh ? '注册并验证邮箱' : 'Create account')
                    : mode === 'verify'
                      ? (zh ? '完成注册并登录' : 'Verify & sign in')
                      : (zh ? '登录云书库' : 'Sign in')}
                </button>
                {mode === 'verify' && (
                  <button type="button" className={link} onClick={() => { setMode('signup'); setCode(''); setIssue(''); }}>
                    {zh ? '重新发送验证码' : 'Resend code'}
                  </button>
                )}
              </div>

              {/* Advanced self-hosted cloud settings — completely tucked away when managed */}
              <details
                open={(!isManaged && !status?.env && customOpen) || customOpen || undefined}
                onToggle={(e) => setCustomOpen((e.currentTarget as HTMLDetailsElement).open)}
                className="pt-1 text-[11.5px] text-[var(--ink-muted)]"
              >
                <summary className="cursor-pointer select-none hover:text-[var(--ink)]">
                  {isManaged
                    ? (zh ? '高级：使用自建云服务' : 'Advanced: custom cloud server')
                    : (zh ? '自定义云服务配置（自建腾讯云 CloudBase）' : 'Custom cloud server setup (CloudBase)')}
                  {!isManaged && status?.env && !usingPreset ? ` · ${status.env}` : ''}
                </summary>
                <div className="mt-2 space-y-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <a className={link} target="_blank" rel="noreferrer" href="https://tcb.cloud.tencent.com/">
                      {zh ? '打开腾讯云云开发控制台' : 'Open CloudBase console'}
                    </a>
                    <details>
                      <summary className="cursor-pointer text-[var(--accent)]">{zh ? '初始化 SQL 脚本' : 'Setup SQL'}</summary>
                      <div className="mt-2 space-y-1.5">
                        <textarea readOnly aria-label="SQL" rows={4} className={box + ' font-mono text-[11px]'} value={setupSql} onFocus={e => e.target.select()} />
                        <button
                          type="button"
                          className={link}
                          onClick={async () => {
                            try { await navigator.clipboard.writeText(setupSql); setCopied(true); } catch { setCopied(false); }
                          }}
                        >
                          <Copy size={12} />{copied ? (zh ? '已复制' : 'Copied') : (zh ? '复制 SQL' : 'Copy SQL')}
                        </button>
                      </div>
                    </details>
                  </div>
                  <div className="grid gap-2 sm:grid-cols-2">
                    <input
                      aria-label="CloudBase Env ID"
                      placeholder={zh ? '环境 ID' : 'Environment ID'}
                      className={box}
                      autoComplete="off"
                      spellCheck={false}
                      disabled={status?.bound || mode === 'verify'}
                      value={env}
                      onChange={e => setEnv(e.target.value)}
                    />
                    <select
                      aria-label="auth_version"
                      className={box}
                      value={authVersion}
                      disabled={!!configured || status?.bound || mode === 'verify'}
                      onChange={e => setVersion(e.target.value as 'v3' | 'v4')}
                    >
                      <option value="v3">{zh ? '认证版本 v3' : 'Auth v3'}</option>
                      <option value="v4">{zh ? '认证版本 v4' : 'Auth v4'}</option>
                    </select>
                  </div>
                  <input
                    aria-label="Publishable Key"
                    type="password"
                    autoComplete="new-password"
                    className={box}
                    placeholder={usingPreset ? (zh ? '已内置默认客户端密钥' : 'Built-in client key active') : status?.env ? (zh ? '留空沿用已保存的 Publishable Key' : 'Blank to keep saved key') : 'Publishable Key'}
                    value={key}
                    onChange={e => setKey(e.target.value)}
                  />
                  <p className="text-[11px] text-[var(--ink-faint)]">
                    {zh ? '仅填写客户端 Publishable Key，切勿填写服务端密钥。' : 'Client Publishable Key only.'}
                  </p>
                </div>
              </details>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2">
                <div>
                  <strong className="block break-all text-[13px] text-[var(--ink)]">{status.email}</strong>
                  <span className="text-[11.5px] text-[var(--ink-muted)]">
                    {zh ? '云端 ' : 'Cloud · '}{papers.filter(p => p.remote).length}{zh ? ' 篇论文' : ' papers'} · {human(status.bytes || 0)}
                    {status.last && ` · ${zh ? '上次同步 ' : 'Synced '}${new Date(status.last).toLocaleString()}`}
                  </span>
                </div>
                <button type="button" className={link} onClick={() => setConfirm({ action: 'logout' })}>
                  {zh ? '退出账号' : 'Sign out'}
                </button>
              </div>

              {!status.enabled && (
                <p className="text-[12px] text-[var(--ink-secondary)]">
                  {zh
                    ? '点击下方按钮即可开启自动同步：云端论文会自动下载，本机论文与科研卡片、标签、笔记也会上传并持续保持同步。'
                    : 'Click below to start syncing papers, research cards, tags, notes, and reading progress across your devices.'}
                </p>
              )}

              {confirm ? (
                <div className="space-y-2 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] p-3">
                  <p>
                    {confirm.action === 'logout'
                      ? (zh ? '退出后本机仍保留所有论文和笔记。' : 'Papers and notes stay on this device.')
                      : confirm.action === 'forget'
                        ? (zh ? '从云端删除这篇论文及同步记录？（本机文件保留）' : 'Remove this paper from the cloud? Local copies stay.') + ' ' + confirm.paper?.title
                        : (zh ? '撤销上次接收的阅读记录并暂停自动同步？已下载的 PDF 保留。' : 'Undo incoming records and pause automatic sync?')}
                  </p>
                  <div className="flex gap-4">
                    <button type="button" className={link} onClick={() => void act(confirm.action, { digest: confirm.paper?.digest, id: status.undo?.id })}>
                      {zh ? '确认' : 'Confirm'}
                    </button>
                    <button type="button" onClick={() => setConfirm(undefined)}>
                      {zh ? '取消' : 'Cancel'}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-3">
                  <button type="button" className={button} onClick={() => run()}>
                    <RefreshCw size={14} />
                    {!status.enabled ? (zh ? '开启自动同步' : 'Start cloud sync') : edited ? (zh ? '保存并同步' : 'Save & sync') : (zh ? '立即同步' : 'Sync now')}
                  </button>
                  {edited && status.enabled && (
                    <button type="button" className={link} onClick={() => run(true)}>
                      {zh ? '仅保存设置' : 'Save only'}
                    </button>
                  )}
                  {status.undo && (
                    <button type="button" className={link} onClick={() => setConfirm({ action: 'undo' })}>
                      {zh ? '撤销上次接收' : 'Undo last sync'}
                    </button>
                  )}
                </div>
              )}

              {!!status.waiting && <p>{zh ? '等待匹配的原文位置 ' : 'Pending text anchors '}{status.waiting}</p>}

              {status.conflicts.map(c => (
                <div key={c.key} className="space-y-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] p-2.5">
                  <strong className="text-[var(--ink)]">{c.title}</strong>
                  <p>{zh ? '两台电脑同时改了这条记录，点选想保留的一份：' : 'Edited on both devices. Choose which version to keep:'}</p>
                  <div className="grid gap-2 sm:grid-cols-2">
                    {c.options.map(o => (
                      <div key={o.id} className="rounded-lg border border-[var(--border)] bg-[var(--elevated)] p-2">
                        <div className="text-[11px] text-[var(--ink-muted)]">{o.name} · {new Date(o.at).toLocaleString()}</div>
                        <p className="max-h-28 overflow-auto whitespace-pre-wrap break-words py-1">{content(o, zh)}</p>
                        <button type="button" className={link} onClick={() => void act('resolve', { key: c.key, id: o.id, options: c.options.map(x => x.id) })}>
                          {zh ? '保留这一份' : 'Keep this'}
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              ))}

              <details className="pt-0.5 text-[12px]">
                <summary className="cursor-pointer font-medium text-[var(--ink-secondary)] hover:text-[var(--ink)]">
                  {zh ? `管理同步论文与偏好（已选 ${selected.length} / ${papers.length} 篇）` : `Manage synced papers & options (${selected.length} / ${papers.length})`}
                </summary>
                <div className="mt-2.5 space-y-2.5">
                  <div className="flex flex-wrap gap-x-5 gap-y-2">
                    <label className="flex items-center gap-2">
                      <input type="checkbox" className="accent-[var(--accent)]" checked={auto} onChange={e => setAutomatic(e.target.checked)} />
                      {zh ? '后台自动同步' : 'Automatic sync'}
                    </label>
                    <label className="flex items-center gap-2">
                      <input type="checkbox" className="accent-[var(--accent)]" checked={newOnes} onChange={e => setFuture(e.target.checked)} />
                      {zh ? '自动包含新导入论文' : 'Include new imports'}
                    </label>
                  </div>
                  {!!papers.length && (
                    <div className="space-y-2">
                      <div className="flex items-center gap-3">
                        <input className={box + ' min-w-0 flex-1'} type="search" value={query} placeholder={zh ? '搜索论文标题' : 'Search titles'} onChange={e => setQuery(e.target.value)} />
                        {[true, false].map(value => (
                          <button
                            className={link}
                            type="button"
                            key={String(value)}
                            onClick={() => setSelection(v => ({ ...v, ...Object.fromEntries(filtered.map(p => [p.digest, value])) }))}
                          >
                            {value ? (zh ? '全选' : 'All') : (zh ? '全不选' : 'None')}
                          </button>
                        ))}
                      </div>
                      <div className="max-h-44 divide-y divide-[var(--border)] overflow-y-auto rounded-lg bg-[var(--surface)] px-2.5">
                        {filtered.map(p => (
                          <div key={p.digest} className="flex items-center gap-2 py-1.5">
                            <label className="flex min-w-0 flex-1 items-center gap-2">
                              <input type="checkbox" className="accent-[var(--accent)]" checked={chosen(p)} onChange={e => setSelection({ ...selection, [p.digest]: e.target.checked })} />
                              <span className="truncate" title={p.title}>{p.title}</span>
                            </label>
                            <span className="text-[11px] text-[var(--ink-muted)]">
                              {!p.ready ? (zh ? '解析中' : 'Parsing') : p.remote ? (p.local ? (zh ? '两端' : 'Both') : (zh ? '云端' : 'Cloud')) : (zh ? '本机' : 'Local')}
                            </span>
                            {p.remote && (
                              <button type="button" title={zh ? '移除云端副本' : 'Delete cloud copy'} className="p-1 hover:text-[var(--danger)]" onClick={() => setConfirm({ action: 'forget', paper: p })}>
                                <CloudOff size={14} />
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </details>
            </div>
          )}
        </fieldset>
      )}
    </section>
  );
}
