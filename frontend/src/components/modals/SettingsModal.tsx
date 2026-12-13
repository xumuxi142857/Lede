import { useEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronRight,
  Cpu,
  Download,
  ExternalLink,
  FolderArchive,
  FolderCog,
  FolderOpen,
  Globe,
  Loader2,
  RefreshCw,
  Sparkles,
  Upload,
} from 'lucide-react';
import { api } from '../../api/client';
import type { LangId, ModelStatus, ProviderPublic, PublicSettings, ThemeId, UpdateCheckResult } from '../../api/types';
import { useI18n } from '../../i18n';
import { prepareBackup } from '../../utils/prepareBackup';
import { ModalDialog } from '../ui/ModalDialog';

interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
  focusApiKey?: boolean;
  theme: ThemeId;
  onThemeChange: (next: ThemeId) => void;
  onRestored: () => void;
  onModelStatusChange: (status: ModelStatus) => void;
  updateInfo?: UpdateCheckResult | null;
  onUpdateInfoChange?: (next: UpdateCheckResult) => void;
}

export function SettingsModal({
  open,
  onClose,
  focusApiKey = false,
  theme,
  onThemeChange,
  onRestored,
  onModelStatusChange,
  updateInfo = null,
  onUpdateInfoChange,
}: SettingsModalProps) {
  const { lang, setLang, t } = useI18n();
  const restoreRef = useRef<HTMLInputElement | null>(null);
  const keyInputRef = useRef<HTMLInputElement | null>(null);

  const [settings, setSettings] = useState<PublicSettings | null>(null);
  const [selectedPid, setSelectedPid] = useState<string>('deepseek');
  const [baseUrl, setBaseUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [clearKey, setClearKey] = useState(false);
  const [model, setModel] = useState('');
  const [targetLang, setTargetLang] = useState('简体中文');
  const [customModelPath, setCustomModelPath] = useState('');
  const [modelStatus, setModelStatus] = useState<ModelStatus | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState('');
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [backupMsg, setBackupMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [editingDir, setEditingDir] = useState(false);
  const [nextDataDir, setNextDataDir] = useState('');
  const [copyExistingDir, setCopyExistingDir] = useState(true);
  const [pickingDir, setPickingDir] = useState(false);
  const [applyingDir, setApplyingDir] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [localUpdate, setLocalUpdate] = useState<UpdateCheckResult | null>(updateInfo);

  useEffect(() => {
    setLocalUpdate(updateInfo);
  }, [updateInfo]);

  const hydrateProvider = (prov: ProviderPublic) => {
    setSelectedPid(prov.id);
    setBaseUrl(prov.base_url || prov.default_base_url);
    setApiKey(prov.has_api_key ? prov.api_key_preview : '');
    setClearKey(false);
    setModel(prov.model || prov.default_model);
    setTestResult(null);
  };

  const flashSaved = (text = t.settings.saved) => {
    setSavedNotice(text);
    window.setTimeout(() => setSavedNotice((cur) => (cur === text ? '' : cur)), 2000);
  };

  useEffect(() => {
    if (!open) return;
    setSavedNotice('');
    setTestResult(null);
    setBackupMsg(null);
    setEditingDir(false);
    api
      .getSettings()
      .then((s) => {
        setSettings(s);
        setNextDataDir(s.pending_data_dir || s.data_dir);
        setTargetLang(s.llm.target_language);
        setCustomModelPath(s.parser.custom_model_path);
        setModelStatus(s.model_status);
        onModelStatusChange(s.model_status);
        const active = s.providers.find((p) => p.id === s.active_provider) ?? s.providers[0];
        if (active) hydrateProvider(active);
        if (focusApiKey) {
          window.setTimeout(() => keyInputRef.current?.focus(), 80);
        }
      })
      .catch(() => {});
  }, [open, focusApiKey, onModelStatusChange]);

  useEffect(() => {
    if (!open || modelStatus?.state !== 'downloading') return;
    const timer = window.setInterval(async () => {
      try {
        const st = await api.getModelStatus();
        setModelStatus(st);
        onModelStatusChange(st);
      } catch {
        // ignore transient poll error
      }
    }, 900);
    return () => window.clearInterval(timer);
  }, [open, modelStatus?.state, onModelStatusChange]);

  const handleSelectCard = async (prov: ProviderPublic) => {
    hydrateProvider(prov);
    // One-click switch when picking a provider that already has credentials (or keyless Ollama).
    if (prov.configured && settings && prov.id !== settings.active_provider) {
      try {
        const updated = await api.updateSettings({ active_provider: prov.id });
        setSettings(updated);
        flashSaved(`${t.settings.activeBadge}: ${prov.name}`);
      } catch {
        // user can still save manually
      }
    } else if (prov.requires_key && !prov.has_api_key) {
      window.setTimeout(() => keyInputRef.current?.focus(), 30);
    }
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const updated = await api.updateSettings({
        active_provider: selectedPid,
        provider_id: selectedPid,
        llm_base_url: baseUrl,
        llm_api_key: apiKey,
        clear_api_key: clearKey,
        llm_model: model,
        llm_target_language: targetLang,
        custom_model_path: customModelPath,
        language: lang,
        theme,
      });
      setSettings(updated);
      const cur = updated.providers.find((p) => p.id === selectedPid);
      if (cur) hydrateProvider(cur);
      setModelStatus(updated.model_status);
      onModelStatusChange(updated.model_status);
      flashSaved();
    } finally {
      setSaving(false);
    }
  };

  const handleTargetLangChange = async (nextLang: string) => {
    setTargetLang(nextLang);
    try {
      const updated = await api.updateSettings({ llm_target_language: nextLang });
      setSettings(updated);
      flashSaved();
    } catch {
      // handled on explicit save
    }
  };

  const handleTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await api.testLLM({
        provider_id: selectedPid,
        base_url: baseUrl,
        api_key: clearKey ? '' : apiKey,
        model,
      });
      setTestResult({ ok: true, text: `${t.settings.testOk} (${res.latency_ms} ms)` });
    } catch (err) {
      setTestResult({ ok: false, text: err instanceof Error ? err.message : 'Connection failed' });
    } finally {
      setTesting(false);
    }
  };

  const handleDownloadModel = async () => {
    try {
      const st = await api.startModelDownload();
      setModelStatus(st);
      onModelStatusChange(st);
    } catch (err) {
      setBackupMsg({ ok: false, text: err instanceof Error ? err.message : 'Download error' });
    }
  };

  const handleExportBackup = async () => {
    setBackupMsg(null);
    try {
      await prepareBackup(lang);
      const link = document.createElement('a');
      link.href = '/api/backup/export';
      link.download = '';
      document.body.appendChild(link);
      link.click();
      link.remove();
    } catch (err) {
      setBackupMsg({ ok: false, text: err instanceof Error ? err.message : 'Export failed' });
    }
  };

  const handleRestoreFile = async (file: File) => {
    if (restoring || !window.confirm(t.settings.restoreConfirm)) return;
    setRestoring(true);
    setBackupMsg(null);
    try {
      await prepareBackup(lang);
      await api.restoreBackup(file);
      setBackupMsg({ ok: true, text: t.settings.restoreSuccess });
      onRestored();
      onClose();
    } catch (err) {
      setBackupMsg({ ok: false, text: err instanceof Error ? err.message : 'Restore failed' });
    } finally {
      setRestoring(false);
    }
  };

  const handleOpenDataDir = async () => {
    setBackupMsg(null);
    try {
      await api.openDataDir();
    } catch (err) {
      setBackupMsg({ ok: false, text: err instanceof Error ? err.message : 'Failed to open folder' });
    }
  };

  const handlePickDataDir = async () => {
    setPickingDir(true);
    setBackupMsg(null);
    try {
      const res = await api.pickDataDir();
      if (!res.cancelled && res.path) {
        setNextDataDir(res.path);
      }
    } catch (err) {
      setBackupMsg({ ok: false, text: err instanceof Error ? err.message : 'Failed to pick folder' });
    } finally {
      setPickingDir(false);
    }
  };

  const handleApplyDataDir = async () => {
    const trimmed = nextDataDir.trim();
    if (!trimmed) return;
    setApplyingDir(true);
    setBackupMsg(null);
    try {
      const updated = await api.changeDataDir({ path: trimmed, copy_existing: copyExistingDir });
      setSettings(updated);
      setNextDataDir(updated.pending_data_dir || updated.data_dir);
      setEditingDir(false);
      flashSaved();
    } catch (err) {
      setBackupMsg({ ok: false, text: err instanceof Error ? err.message : 'Failed to update folder' });
    } finally {
      setApplyingDir(false);
    }
  };

  const handleCheckUpdate = async () => {
    setCheckingUpdate(true);
    try {
      const res = await api.checkUpdate(true);
      setLocalUpdate(res);
      onUpdateInfoChange?.(res);
    } catch (err) {
      setLocalUpdate({
        ok: false,
        cached: false,
        current_version: settings?.app_version || '0.1.0',
        latest_version: '',
        has_update: false,
        release_url: 'https://github.com/xumuxi142857/Lede/releases',
        download_url: 'https://github.com/xumuxi142857/Lede/releases',
        asset_name: '',
        published_at: '',
        notes: '',
        error: err instanceof Error ? err.message : 'Request failed',
      });
    } finally {
      setCheckingUpdate(false);
    }
  };

  const activeProv = settings?.providers.find((p) => p.id === selectedPid) ?? null;
  const showUrlByDefault = selectedPid === 'custom' || selectedPid === 'ollama';

  const statusBadge = () => {
    if (!modelStatus) return null;
    if (modelStatus.state === 'ready') {
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-soft)] px-2.5 py-0.5 text-[12px] font-medium text-[var(--accent)]">
          <Check className="h-3 w-3" /> {t.settings.modelReady}
        </span>
      );
    }
    if (modelStatus.state === 'downloading') {
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-[var(--warn-soft)] px-2.5 py-0.5 text-[12px] font-medium text-[var(--warn)]">
          <Loader2 className="h-3 w-3 animate-spin" /> {t.settings.modelDownloading} {modelStatus.progress}%
        </span>
      );
    }
    if (modelStatus.state === 'error') {
      return (
        <span className="inline-flex items-center rounded-full bg-[var(--danger-soft)] px-2.5 py-0.5 text-[12px] font-medium text-[var(--danger)]">
          {t.settings.modelError}
        </span>
      );
    }
    return (
      <span className="inline-flex items-center rounded-full bg-[var(--shell-hover)] px-2.5 py-0.5 text-[12px] font-medium text-[var(--ink-muted)]">
        {t.settings.modelMissing}
      </span>
    );
  };

  return (
    <ModalDialog
      open={open}
      locked={restoring}
      onClose={onClose}
      title={t.settings.title}
      size="wide"
      footer={restoring ? (
        <p role="status">{lang === 'zh' ? '正在验证并恢复备份，请稍候…' : 'Validating and restoring your backup…'}</p>
      ) : (
        <div className="flex w-full items-center justify-between">
          <span className="text-[12.5px] font-medium text-[var(--accent)]">{savedNotice}</span>
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg px-3.5 py-2 text-[13px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--shell-hover)]"
            >
              {t.settings.close}
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={handleSave}
              className="rounded-lg bg-[var(--accent)] px-4 py-2 text-[13px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)]"
            >
              {t.settings.save}
            </button>
          </div>
        </div>
      )}
    >
      <div
        inert={restoring}
        className="space-y-7"
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
            e.preventDefault();
            handleSave();
          }
        }}
      >
        {/* CC-Switch style LLM provider switcher */}
        <section className="space-y-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-[14px] font-semibold text-[var(--ink)]">
              <Sparkles className="h-4 w-4 text-[var(--accent)]" />
              <h3>{t.settings.sectionLlm}</h3>
            </div>
            <label className="inline-flex items-center gap-2 text-[12px] text-[var(--ink-muted)]">
              <span>{t.settings.targetLang}</span>
              <select
                value={targetLang}
                onChange={(e) => handleTargetLangChange(e.target.value)}
                className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-[12px] text-[var(--ink)]"
              >
                <option value="简体中文">简体中文</option>
                <option value="繁體中文">繁體中文</option>
                <option value="English">English</option>
                <option value="日本語">日本語</option>
                <option value="한국어">한국어</option>
              </select>
            </label>
          </div>
          <p className="text-[12.5px] leading-relaxed text-[var(--ink-muted)]">{t.settings.llmDesc}</p>

          {/* Preset provider cards */}
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {(settings?.providers ?? []).map((prov) => {
              const isActive = settings?.active_provider === prov.id;
              const isSelected = selectedPid === prov.id;
              return (
                <button
                  key={prov.id}
                  type="button"
                  onClick={() => handleSelectCard(prov)}
                  className={`flex flex-col items-start rounded-xl border px-3.5 py-2.5 text-left transition-all ${
                    isSelected
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] ring-1 ring-[var(--accent-ring)]'
                      : 'border-[var(--border)] bg-[var(--surface)] hover:border-[var(--border-strong)] hover:bg-[var(--surface-subtle)]'
                  }`}
                >
                  <div className="flex w-full items-center justify-between gap-1.5">
                    <span className="truncate text-[13px] font-semibold text-[var(--ink)]">{prov.name}</span>
                    {isActive ? (
                      <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-[var(--accent)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--accent-contrast)]">
                        <Check className="h-2.5 w-2.5" />
                        {t.settings.activeBadge}
                      </span>
                    ) : prov.configured ? (
                      <span
                        title={t.settings.readyBadge}
                        className="h-2 w-2 shrink-0 rounded-full bg-[var(--accent)]"
                      />
                    ) : null}
                  </div>
                  <span className="mt-0.5 truncate text-[11px] text-[var(--ink-muted)]">
                    {lang === 'en' ? prov.tag_en : prov.tag_zh}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Focused configuration card for the selected provider */}
          {activeProv && (
            <div className="space-y-3.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
              <div className="flex items-center justify-between gap-2">
                <div className="text-[13.5px] font-semibold text-[var(--ink)]">{activeProv.name}</div>
                {activeProv.docs_url && (
                  <a
                    href={activeProv.docs_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-[12px] text-[var(--accent)] no-underline hover:underline"
                  >
                    {t.settings.getKey}
                    <ExternalLink className="h-3 w-3" />
                  </a>
                )}
              </div>

              {activeProv.requires_key ? (
                <label className="block">
                  <div className="mb-1 flex items-center justify-between">
                    <span className="text-[12px] font-medium text-[var(--ink-secondary)]">{t.settings.apiKey}</span>
                    {activeProv.has_api_key && !clearKey && (
                      <button
                        type="button"
                        onClick={() => {
                          setClearKey(true);
                          setApiKey('');
                          keyInputRef.current?.focus();
                        }}
                        className="text-[11.5px] text-[var(--danger)] hover:underline"
                      >
                        {t.settings.clearKey}
                      </button>
                    )}
                  </div>
                  <input
                    ref={keyInputRef}
                    type="password"
                    value={apiKey}
                    onFocus={() => {
                      if (apiKey.includes('••••')) setApiKey('');
                    }}
                    onChange={(e) => {
                      setClearKey(false);
                      setApiKey(e.target.value);
                    }}
                    placeholder={activeProv.key_placeholder || t.settings.apiKeyPlaceholder}
                    className="w-full rounded-lg border border-[var(--border)] bg-[var(--elevated)] px-3 py-2 text-[13px] focus:border-[var(--accent)] focus:outline-none"
                    style={{ fontFamily: 'var(--font-mono)' }}
                  />
                </label>
              ) : (
                <p className="rounded-lg bg-[var(--surface-subtle)] px-3 py-2 text-[12px] text-[var(--ink-secondary)]">
                  {t.settings.noKeyNeeded}
                </p>
              )}

              <div>
                <span className="mb-1.5 block text-[12px] font-medium text-[var(--ink-secondary)]">
                  {t.settings.model}
                </span>
                {activeProv.models.length > 0 && (
                  <div className="mb-2 flex flex-wrap gap-1.5">
                    {activeProv.models.map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setModel(m)}
                        className={`rounded-full border px-2.5 py-0.5 text-[11.5px] transition-colors ${
                          model === m
                            ? 'border-[var(--accent)] bg-[var(--accent-soft)] font-medium text-[var(--accent)]'
                            : 'border-[var(--border)] bg-[var(--elevated)] text-[var(--ink-secondary)] hover:border-[var(--border-strong)]'
                        }`}
                        style={{ fontFamily: 'var(--font-mono)' }}
                      >
                        {m}
                      </button>
                    ))}
                  </div>
                )}
                <input
                  type="text"
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  placeholder={activeProv.default_model || 'deepseek-chat / gpt-4o-mini'}
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--elevated)] px-3 py-1.5 text-[12.5px] focus:border-[var(--accent)] focus:outline-none"
                  style={{ fontFamily: 'var(--font-mono)' }}
                />
              </div>

              {showUrlByDefault ? (
                <label className="block">
                  <span className="mb-1 block text-[12px] font-medium text-[var(--ink-secondary)]">
                    {t.settings.baseUrl}
                  </span>
                  <input
                    type="url"
                    value={baseUrl}
                    onChange={(e) => setBaseUrl(e.target.value)}
                    placeholder="https://your-endpoint.example/v1"
                    className="w-full rounded-lg border border-[var(--border)] bg-[var(--elevated)] px-3 py-1.5 text-[12.5px] focus:border-[var(--accent)] focus:outline-none"
                    style={{ fontFamily: 'var(--font-mono)' }}
                  />
                </label>
              ) : (
                <details className="group text-[12px]">
                  <summary className="inline-flex cursor-pointer list-none items-center gap-1 text-[var(--ink-muted)] hover:text-[var(--ink)]">
                    <ChevronRight className="h-3.5 w-3.5 transition-transform group-open:rotate-90" />
                    {t.settings.advancedUrl}
                  </summary>
                  <input
                    type="url"
                    value={baseUrl}
                    onChange={(e) => setBaseUrl(e.target.value)}
                    className="mt-2 w-full rounded-lg border border-[var(--border)] bg-[var(--elevated)] px-3 py-1.5 text-[12px]"
                    style={{ fontFamily: 'var(--font-mono)' }}
                  />
                </details>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2.5 pt-1">
                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    disabled={testing}
                    onClick={handleTest}
                    className="rounded-lg border border-[var(--border-strong)] bg-[var(--elevated)] px-3 py-1.5 text-[12px] font-medium hover:bg-[var(--shell-hover)]"
                  >
                    {testing ? t.settings.testing : t.settings.testBtn}
                  </button>
                  {testResult && (
                    <span className={`text-[12px] ${testResult.ok ? 'text-[var(--accent)]' : 'text-[var(--danger)]'}`}>
                      {testResult.text}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  disabled={saving}
                  onClick={handleSave}
                  className="rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-[12px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)]"
                >
                  {settings?.active_provider === selectedPid ? t.settings.save : t.settings.useProvider}
                </button>
              </div>
            </div>
          )}
        </section>

        <hr className="border-[var(--border)]" />

        {/* Local ONNX layout model */}
        <section className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-[14px] font-semibold text-[var(--ink)]">
              <Cpu className="h-4 w-4 text-[var(--accent)]" />
              <h3>{t.settings.sectionModel}</h3>
            </div>
            {statusBadge()}
          </div>
          <p className="text-[12.5px] leading-relaxed text-[var(--ink-muted)]">{t.settings.modelDesc}</p>
          {modelStatus?.state === 'downloading' && (
            <div className="space-y-1">
              <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--shell-hover)]">
                <div
                  className="h-full rounded-full bg-[var(--accent)] transition-[width] duration-300"
                  style={{ width: `${modelStatus.progress}%` }}
                />
              </div>
              <p className="text-[11.5px] text-[var(--ink-faint)]">
                {(modelStatus.downloaded_bytes / (1024 * 1024)).toFixed(1)} /{' '}
                {(modelStatus.total_bytes / (1024 * 1024)).toFixed(1)} MB
                {modelStatus.source ? ` · ${modelStatus.source}` : ''}
              </p>
            </div>
          )}
          {modelStatus?.error && (
            <p className="rounded-lg bg-[var(--danger-soft)] px-3 py-2 text-[12px] text-[var(--danger)]">
              {modelStatus.error}
            </p>
          )}
          {modelStatus?.state !== 'ready' && modelStatus?.state !== 'downloading' && (
            <button
              type="button"
              onClick={handleDownloadModel}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3.5 py-1.5 text-[12.5px] font-medium hover:bg-[var(--shell-hover)]"
            >
              <Download className="h-3.5 w-3.5" />
              {t.settings.downloadModel}
            </button>
          )}
          <details className="group text-[12px]">
            <summary className="inline-flex cursor-pointer list-none items-center gap-1 text-[var(--ink-muted)] hover:text-[var(--ink)]">
              <ChevronRight className="h-3.5 w-3.5 transition-transform group-open:rotate-90" />
              {t.settings.customModelPath}
            </summary>
            <input
              type="text"
              value={customModelPath}
              onChange={(e) => setCustomModelPath(e.target.value)}
              placeholder={modelStatus?.path ?? ''}
              className="mt-2 w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[12px]"
              style={{ fontFamily: 'var(--font-mono)' }}
            />
          </details>
        </section>

        <hr className="border-[var(--border)]" />

        {/* Appearance & language */}
        <section className="space-y-3">
          <div className="flex items-center gap-2 text-[14px] font-semibold text-[var(--ink)]">
            <Globe className="h-4 w-4 text-[var(--accent)]" />
            <h3>{t.settings.sectionAppearance}</h3>
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <span className="mb-1.5 block text-[12px] font-medium text-[var(--ink-secondary)]">
                {t.settings.uiLanguage}
              </span>
              <div className="inline-flex rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] p-0.5">
                {(['zh', 'en'] as LangId[]).map((code) => (
                  <button
                    key={code}
                    type="button"
                    onClick={() => setLang(code)}
                    className={`rounded-md px-3.5 py-1.5 text-[12.5px] font-medium transition-colors ${
                      lang === code ? 'bg-[var(--elevated)] text-[var(--ink)] shadow-[var(--shadow-sm)]' : 'text-[var(--ink-muted)]'
                    }`}
                  >
                    {code === 'zh' ? '简体中文' : 'English'}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <span className="mb-1.5 block text-[12px] font-medium text-[var(--ink-secondary)]">
                {t.settings.defaultTheme}
              </span>
              <div className="flex gap-2">
                {(
                  [
                    ['editorial', t.reader.themeEditorial, '#F8F7F2', '#222320'],
                    ['sepia', t.reader.themeSepia, '#F4EFE4', '#2A241D'],
                    ['mist', t.reader.themeMist, '#EEF2EC', '#1F2520'],
                    ['graphite', t.reader.themeGraphite, '#242522', '#D5D1C8'],
                  ] as const
                ).map(([id, label, bg, fg]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => onThemeChange(id)}
                    style={{ backgroundColor: bg, color: fg }}
                    className={`rounded-lg border px-3 py-1.5 text-[12px] font-medium transition-shadow ${
                      theme === id ? 'border-[var(--accent)] ring-2 ring-[var(--accent-ring)]' : 'border-[var(--border-strong)]'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </section>

        <hr className="border-[var(--border)]" />

        {/* Backup & data */}
        <section className="space-y-3">
          <div className="flex items-center gap-2 text-[14px] font-semibold text-[var(--ink)]">
            <FolderArchive className="h-4 w-4 text-[var(--accent)]" />
            <h3>{t.settings.sectionBackup}</h3>
          </div>
          {settings?.data_dir && (
            <div className="space-y-2.5 rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] px-3 py-2.5 text-[12px] text-[var(--ink-secondary)]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0 flex-1 break-all">
                  <span className="mr-2 text-[var(--ink-muted)]">{t.settings.dataDir}:</span>
                  <code style={{ fontFamily: 'var(--font-mono)' }}>{settings.data_dir}</code>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={handleOpenDataDir}
                    className="inline-flex items-center gap-1 rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--ink)] hover:bg-[var(--shell-hover)]"
                  >
                    <FolderOpen className="h-3 w-3" />
                    {t.settings.openDataDir}
                  </button>
                  {settings.can_change_data_dir && (
                    <button
                      type="button"
                      onClick={() => {
                        setNextDataDir(settings.pending_data_dir || settings.data_dir);
                        setEditingDir((v) => !v);
                        setBackupMsg(null);
                      }}
                      className="inline-flex items-center gap-1 rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--ink)] hover:bg-[var(--shell-hover)]"
                    >
                      <FolderCog className="h-3 w-3" />
                      {t.settings.changeDataDir}
                    </button>
                  )}
                </div>
              </div>
              {settings.pending_data_dir && !editingDir && (
                <p className="rounded-md bg-[var(--accent-soft)] px-2.5 py-1.5 text-[11.5px] text-[var(--accent)]">
                  {t.settings.dataDirPending}:{' '}
                  <code className="break-all" style={{ fontFamily: 'var(--font-mono)' }}>
                    {settings.pending_data_dir}
                  </code>
                </p>
              )}
              {editingDir && settings.can_change_data_dir && (
                <div className="space-y-2 border-t border-[var(--border)] pt-2.5">
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={nextDataDir}
                      onChange={(e) => setNextDataDir(e.target.value)}
                      placeholder={t.settings.dataDirPathPlaceholder}
                      className="min-w-0 flex-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[12px] text-[var(--ink)] focus:border-[var(--accent)] focus:outline-none"
                      style={{ fontFamily: 'var(--font-mono)' }}
                    />
                    {settings.can_pick_data_dir && (
                      <button
                        type="button"
                        disabled={pickingDir}
                        onClick={handlePickDataDir}
                        className="shrink-0 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 py-1.5 text-[12px] font-medium text-[var(--ink)] hover:bg-[var(--shell-hover)]"
                      >
                        {t.settings.browseDir}
                      </button>
                    )}
                  </div>
                  <label className="flex items-center gap-2 text-[11.5px] text-[var(--ink-secondary)]">
                    <input
                      type="checkbox"
                      checked={copyExistingDir}
                      onChange={(e) => setCopyExistingDir(e.target.checked)}
                      className="h-3.5 w-3.5 accent-[var(--accent)]"
                    />
                    <span>{t.settings.copyExistingData}</span>
                  </label>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={applyingDir || !nextDataDir.trim()}
                      onClick={handleApplyDataDir}
                      className="rounded-md bg-[var(--accent)] px-3 py-1 text-[11.5px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-50"
                    >
                      {applyingDir ? t.settings.applyingDataDir : t.settings.applyDataDir}
                    </button>
                    <button
                      type="button"
                      disabled={applyingDir}
                      onClick={() => setEditingDir(false)}
                      className="rounded-md px-2.5 py-1 text-[11.5px] text-[var(--ink-muted)] hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]"
                    >
                      {t.settings.cancel}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
          <p className="text-[12.5px] leading-relaxed text-[var(--ink-muted)]">{t.settings.backupDesc}</p>
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={handleExportBackup}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3.5 py-2 text-[12.5px] font-medium text-[var(--ink)] no-underline hover:bg-[var(--shell-hover)]"
            >
              <Download className="h-3.5 w-3.5" />
              {t.settings.exportBackup}
            </button>
            <button
              type="button"
              onClick={() => restoreRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3.5 py-2 text-[12.5px] font-medium text-[var(--ink)] hover:bg-[var(--shell-hover)]"
            >
              <Upload className="h-3.5 w-3.5" />
              {t.settings.restoreBackup}
            </button>
            <input
              ref={restoreRef}
              type="file"
              accept=".zip,application/zip"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) handleRestoreFile(file);
              }}
            />
          </div>
          {backupMsg && (
            <p className={`text-[12.5px] ${backupMsg.ok ? 'text-[var(--accent)]' : 'text-[var(--danger)]'}`}>
              {backupMsg.text}
            </p>
          )}
        </section>

        <hr className="border-[var(--border)]" />

        {/* Version & GitHub Releases update check */}
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-[14px] font-semibold text-[var(--ink)]">
              <RefreshCw className="h-4 w-4 text-[var(--accent)]" />
              <h3>{t.settings.sectionUpdate}</h3>
              {settings?.app_version && (
                <span
                  className="rounded-md bg-[var(--surface-subtle)] px-2 py-0.5 text-[11.5px] font-normal text-[var(--ink-muted)]"
                  style={{ fontFamily: 'var(--font-mono)' }}
                >
                  v{settings.app_version}
                </span>
              )}
            </div>
            <button
              type="button"
              disabled={checkingUpdate}
              onClick={handleCheckUpdate}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-1.5 text-[12px] font-medium text-[var(--ink)] hover:bg-[var(--shell-hover)] disabled:opacity-50"
            >
              {checkingUpdate ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
              {checkingUpdate ? t.settings.checkingUpdate : t.settings.checkUpdateBtn}
            </button>
          </div>
          {localUpdate && !localUpdate.ok && (
            <p className="text-[12px] text-[var(--ink-muted)]">{t.settings.updateFailed}</p>
          )}
          {localUpdate?.ok && !localUpdate.has_update && (
            <p className="inline-flex items-center gap-1.5 text-[12px] text-[var(--accent)]">
              <Check className="h-3.5 w-3.5" />
              {t.settings.upToDate} (v{localUpdate.current_version})
            </p>
          )}
          {localUpdate?.ok && localUpdate.has_update && (
            <div className="space-y-2.5 rounded-xl border border-[var(--accent)]/30 bg-[var(--accent-soft)]/55 p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[13px] font-semibold text-[var(--ink)]">
                  {t.settings.newVersionLabel} v{localUpdate.latest_version}
                </span>
                <div className="flex items-center gap-2">
                  <a
                    href={localUpdate.release_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-[12px] text-[var(--ink-secondary)] no-underline hover:text-[var(--ink)] hover:underline"
                  >
                    {t.settings.viewRelease}
                    <ExternalLink className="h-3 w-3" />
                  </a>
                  <a
                    href={localUpdate.download_url || localUpdate.release_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3 py-1.5 text-[12px] font-medium text-[var(--accent-contrast)] no-underline hover:bg-[var(--accent-hover)]"
                  >
                    <Download className="h-3.5 w-3.5" />
                    {t.settings.downloadUpdate}
                  </a>
                </div>
              </div>
              {localUpdate.notes && (
                <pre
                  className="lede-scroll max-h-36 overflow-y-auto whitespace-pre-wrap rounded-lg border border-[var(--border)] bg-[var(--surface)] p-2.5 text-[11.5px] leading-relaxed text-[var(--ink-secondary)]"
                  style={{ fontFamily: 'inherit' }}
                >
                  {localUpdate.notes}
                </pre>
              )}
            </div>
          )}
        </section>
      </div>
    </ModalDialog>
  );
}
