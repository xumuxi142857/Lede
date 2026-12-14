import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowUpCircle, Check, Download, ExternalLink, Loader2, RefreshCw, X } from 'lucide-react';
import { api } from '../../api/client';
import type { UpdateCheckResult } from '../../api/types';
import { useI18n } from '../../i18n';
import type { Messages } from '../../i18n/zh';
import { flushNoteDrafts } from '../notes/useNoteDraft';
import { flushReadingPositions } from '../reader/readingPosition';
import { ModalDialog } from '../ui/ModalDialog';
import { updateLinks } from './updateLinks';
import { nextLocalDay, noticeMode, releaseText, watchForUpdates, type Reminder } from './updatePolicy';

const AUTO_KEY = 'lede.autoCheckUpdates';
const NOTICE_KEY = 'lede.updateReminder';

function readReminder(): Reminder | null {
  try {
    const value = JSON.parse(localStorage.getItem(NOTICE_KEY) || 'null');
    if (value && typeof value.version === 'string') return value;
    const version = localStorage.getItem('lede.dismissedUpdate');
    if (version) return { version, action: 'skip' };
  } catch { /* Ignore invalid local preferences. */ }
  return null;
}

interface Updates {
  info: UpdateCheckResult | null;
  notice: UpdateCheckResult | null;
  banner: boolean;
  auto: boolean;
  setAuto: (enabled: boolean) => void;
  checking: boolean;
  failed: boolean;
  checkNow: () => void;
  show: () => void;
  respond: (action: Reminder['action']) => void;
}

const UpdateContext = createContext<Updates | null>(null);

export function UpdateProvider({ libraryActive, children }: { libraryActive: boolean; children: ReactNode }) {
  const [auto, setEnabled] = useState(() => localStorage.getItem(AUTO_KEY) !== '0');
  const [info, setInfo] = useState<UpdateCheckResult | null>(null);
  const [checking, setChecking] = useState(false);
  const [failed, setFailed] = useState(false);
  const [reminder, setReminder] = useState(readReminder);
  const [presenting, setPresenting] = useState('');
  const [details, setDetails] = useState<UpdateCheckResult | null>(null);
  const manualCheckAt = useRef(-Infinity);
  const remember = useCallback((choice: Reminder) => {
    setReminder(choice);
    localStorage.setItem(NOTICE_KEY, JSON.stringify(choice));
  }, []);

  useEffect(() => {
    if (!auto || checking) return;
    return watchForUpdates(async (signal) => {
      const next = await api.checkUpdate(false, signal);
      if (signal.aborted || !next.ok) return;
      if (!next.cached) setFailed(false);
      setInfo(next);
    }, manualCheckAt.current);
  }, [auto, checking]);

  const checkNow = async () => {
    setChecking(true);
    setFailed(false);
    try {
      const result = await api.checkUpdate(true);
      if (result.ok) setInfo(result);
      else setFailed(true);
    } catch {
      setFailed(true);
    } finally {
      manualCheckAt.current = Date.now();
      setChecking(false);
    }
  };

  // A snooze can expire without another network request or a page refresh.
  useEffect(() => {
    if (reminder?.action !== 'tomorrow' || !reminder.until) return;
    const timer = window.setTimeout(() => setReminder(null), Math.max(0, reminder.until - Date.now()));
    return () => window.clearTimeout(timer);
  }, [reminder]);

  const mode = auto ? noticeMode(info, reminder, Date.now()) : 'none';
  const notice = mode === 'none' ? null : info;
  const version = notice?.latest_version;
  const banner = Boolean(libraryActive && version && (mode === 'banner' || presenting === version));
  useEffect(() => {
    if (!libraryActive || !version) {
      setPresenting('');
      return;
    }
    if (mode !== 'banner') return;
    // The library stays mounted behind paper tabs. Only count an actual visit.
    const markSeen = () => {
      if (document.hidden) return;
      setPresenting(version);
      remember({ version, action: 'compact' });
    };
    markSeen();
    document.addEventListener('visibilitychange', markSeen);
    return () => document.removeEventListener('visibilitychange', markSeen);
  }, [libraryActive, mode, version, remember]);

  const respond = (action: Reminder['action']) => {
    const target = details || notice;
    if (!target) return;
    const choice: Reminder = { version: target.latest_version, action };
    if (action === 'tomorrow') choice.until = nextLocalDay(Date.now());
    remember(choice);
    setPresenting('');
    setDetails(null);
  };

  const value: Updates = {
    info, notice, banner, checking, failed, checkNow, respond, auto,
    setAuto(enabled) {
      localStorage.setItem(AUTO_KEY, enabled ? '1' : '0');
      setEnabled(enabled);
    },
    show() {
      if (mode === 'banner' && version) remember({ version, action: 'compact' });
      setPresenting('');
      setDetails(info);
    },
  };
  return (
    <UpdateContext.Provider value={value}>
      {children}
      {details && <ReleaseDialog info={details} onClose={() => setDetails(null)} onRespond={respond} />}
    </UpdateContext.Provider>
  );
}

function sourceLabel(info: UpdateCheckResult, labels: Messages['settings']) {
  const links = updateLinks(info);
  if (links.china) return labels.updateSources;
  if (links.github) return labels.downloadGithub;
  if (info.package_pending) return labels.updatePackagePending;
  return links.release ? labels.updateReleasePage : labels.updateLinkUnavailable;
}

export function ReaderUpdateBadge({ compact = false, library = false }: { compact?: boolean; library?: boolean }) {
  const updates = useContext(UpdateContext);
  const { t } = useI18n();
  if (!updates?.notice || (library && updates.banner)) return null;
  const label = `${t.settings.newVersionLabel} v${updates.notice.latest_version}`;
  const title = `${label} · ${sourceLabel(updates.notice, t.settings)}`;
  return (
    <button
      type="button" title={title} aria-label={title} aria-haspopup="dialog" onClick={updates.show}
      className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[var(--accent-ring)] bg-[var(--accent-soft)] px-2.5 py-1.5 text-[12px] font-medium whitespace-nowrap text-[var(--accent)] transition-colors hover:border-[var(--accent)]"
    >
      <ArrowUpCircle className="h-4 w-4" aria-hidden="true" />
      {library ? label : !compact && <span className="hidden lg:inline">{t.settings.newVersionLabel}</span>}
    </button>
  );
}

const secondary = 'rounded-lg px-2 py-1.5 text-[12px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]';
const primary = 'inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3 py-1.5 text-[12.5px] font-medium whitespace-nowrap text-[var(--accent-contrast)] no-underline hover:bg-[var(--accent-hover)]';

export function LibraryUpdateBanner() {
  const updates = useContext(UpdateContext);
  const { t } = useI18n();
  if (!updates?.banner || !updates.notice) return null;
  const { notice, show, respond } = updates;
  const { summary } = releaseText(notice.notes);
  return (
    <section className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-[var(--accent-ring)] bg-[var(--accent-soft)] px-7 py-3">
      <div role="status" className="flex min-w-0 flex-[1_1_280px] items-center gap-3">
        <ArrowUpCircle className="h-5 w-5 shrink-0 text-[var(--accent)]" aria-hidden="true" />
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h2 className="text-[13.5px] font-semibold text-[var(--ink)]">Lede {notice.latest_version} {t.settings.nowAvailable}</h2>
            <span className="text-[12px] text-[var(--ink-secondary)]">{sourceLabel(notice, t.settings)}</span>
          </div>
          {summary && <p className="line-clamp-2 text-[12.5px] leading-relaxed break-words text-[var(--ink-secondary)]">{summary}</p>}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-1">
        <button type="button" className={primary} onClick={show} aria-haspopup="dialog">{t.settings.showUpdate}</button>
        <button type="button" className={secondary} onClick={() => respond('tomorrow')}>{t.settings.remindTomorrow}</button>
        <button type="button" className={secondary} onClick={() => respond('skip')}>{t.settings.dismissUpdate}</button>
        <button type="button" className={secondary} aria-label={t.settings.close} onClick={() => respond('compact')}><X className="h-3.5 w-3.5" /></button>
      </div>
    </section>
  );
}

export function ReleaseDialog({ info, onClose, onRespond }: {
  info: UpdateCheckResult;
  onClose: () => void;
  onRespond: Updates['respond'];
}) {
  const { t, lang } = useI18n();
  const [unsaved, setUnsaved] = useState(false);
  const { text } = releaseText(info.notes);
  const links = updateLinks(info);
  const published = Date.parse(info.published_at);
  useEffect(() => {
    void Promise.all([flushNoteDrafts(), flushReadingPositions()])
      .then(([saved]) => setUnsaved(!saved)).catch(() => setUnsaved(true));
  }, []);
  return (
    <ModalDialog open title={`Lede ${info.latest_version} · ${t.settings.viewRelease}`} onClose={onClose}>
      <div className="space-y-4 text-[13px] leading-relaxed text-[var(--ink-secondary)]">
        <div className="flex flex-wrap justify-between gap-2 text-[12px] text-[var(--ink-muted)]">
          <span>{t.settings.currentVersion} v{info.current_version}</span>
          {Number.isFinite(published) && <time dateTime={info.published_at}>{new Date(published).toLocaleDateString(lang)}</time>}
        </div>
        {text && <p className="whitespace-pre-wrap text-[var(--ink)] [overflow-wrap:anywhere]">{text}</p>}
        {unsaved && <p role="alert" className="text-[var(--warn)]">{t.settings.unsavedUpdate}</p>}
        {links.github ? (
          <div className="space-y-2 rounded-lg bg-[var(--surface-subtle)] p-3 text-[12.5px]">
            <div className="font-medium text-[var(--ink)] [overflow-wrap:anywhere]">
              {info.asset_name}{!!info.asset_size && ` · ${(info.asset_size / 1_048_576).toFixed(1)} MiB`}
            </div>
            {info.asset_name.toLowerCase().endsWith('.zip') && <p>{t.settings.portableHint}</p>}
            {info.asset_name.toLowerCase().endsWith('.dmg') && <p>{t.settings.macHint}</p>}
            {info.asset_name.toLowerCase().endsWith('.exe') && <p>{t.settings.installerHint}</p>}
            {links.sha256 && (
              <details className="text-[12px] text-[var(--ink-muted)]">
                <summary className="cursor-pointer">SHA-256</summary>
                <code className="mt-1 block select-all break-all text-[var(--ink)]">{links.sha256}</code>
              </details>
            )}
            <div className="flex flex-wrap items-center gap-2 pt-1">
              {links.china && (
                <a href={links.china} target="_blank" rel="noopener noreferrer" className={primary}>
                  <Download aria-hidden="true" className="h-3.5 w-3.5" />{t.settings.downloadChina}
                </a>
              )}
              <a href={links.github} target="_blank" rel="noopener noreferrer"
                className={links.china ? `${secondary} inline-flex items-center gap-1.5 border border-[var(--border-strong)] no-underline` : primary}>
                <Download aria-hidden="true" className="h-3.5 w-3.5" />
                {links.china ? t.settings.backupGithub : t.settings.downloadGithub}
              </a>
            </div>
          </div>
        ) : info.package_pending ? <p>{t.settings.updatePackagePending}</p>
          : (!links.release || info.asset_name) && <p>{t.settings.updateLinkUnavailable}</p>}
        <div className="flex flex-wrap items-center gap-2 border-t border-[var(--border)] pt-3">
          <button type="button" className={secondary} onClick={() => onRespond('tomorrow')}>{t.settings.remindTomorrow}</button>
          <button type="button" className={secondary} onClick={() => onRespond('skip')}>{t.settings.dismissUpdate}</button>
          {links.release && (
            <a href={links.release} target="_blank" rel="noopener noreferrer" className="ml-auto inline-flex items-center gap-1 text-[12px] text-[var(--accent)] hover:underline">
              {t.settings.updateReleasePage} <ExternalLink aria-hidden="true" className="h-3 w-3" />
            </a>
          )}
        </div>
      </div>
    </ModalDialog>
  );
}

export function UpdateSettings({ version }: { version?: string }) {
  const { t } = useI18n();
  const updates = useContext(UpdateContext);
  if (!updates) return null;
  const { info, auto, setAuto, checking, failed, checkNow, show } = updates;
  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-[14px] font-semibold text-[var(--ink)]">
          <RefreshCw className="h-4 w-4 text-[var(--accent)]" />
          <h3>{t.settings.sectionUpdate}</h3>
          {version && <span className="rounded-md bg-[var(--surface-subtle)] px-2 py-0.5 font-mono text-[11.5px] font-normal text-[var(--ink-muted)]">v{version}</span>}
        </div>
        <button type="button" disabled={checking} onClick={checkNow}
          className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-1.5 text-[12px] font-medium text-[var(--ink)] hover:bg-[var(--shell-hover)] disabled:opacity-50">
          {checking ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
          {checking ? t.settings.checkingUpdate : t.settings.checkUpdateBtn}
        </button>
      </div>
      <label className="flex items-center gap-2 text-[12.5px] text-[var(--ink-secondary)]">
        <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} className="accent-[var(--accent)]" />
        {t.settings.autoUpdate}
      </label>
      <div role="status" className="text-[12px] text-[var(--ink-muted)]">
        {failed && <p>{t.settings.updateFailed}</p>}
        {info && !failed && !checking && !info.has_update && (
          <p className="inline-flex items-center gap-1.5 text-[var(--accent)]">
            <Check className="h-3.5 w-3.5" />{t.settings.upToDate}
          </p>
        )}
        {info?.has_update && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[var(--accent-soft)] px-3 py-2">
            <div>
              <p className="font-medium text-[var(--ink)]">{t.settings.newVersionLabel} v{info.latest_version}</p>
              <p className="mt-0.5 text-[var(--ink-secondary)]">{sourceLabel(info, t.settings)}</p>
            </div>
            <button type="button" onClick={show} className={primary} aria-haspopup="dialog">{t.settings.showUpdate}</button>
          </div>
        )}
      </div>
    </section>
  );
}
