import { useEffect, useState } from 'react';
import { api } from '../../api/client';
import type { MetadataOptions } from '../../api/types';
import { useI18n } from '../../i18n';

export const LOCAL_ONLY: MetadataOptions = { online_metadata: false, llm_metadata: false };
export const DEFAULT_METADATA_OPTIONS: MetadataOptions = { online_metadata: true, llm_metadata: false };

export function MetadataChoices({
  options,
  onChange,
  disabled = false,
  onSaveAsDefault,
}: {
  options: MetadataOptions;
  onChange: (next: MetadataOptions) => void;
  disabled?: boolean;
  onSaveAsDefault?: (next: MetadataOptions) => void;
}) {
  const { lang } = useI18n();
  const zh = lang === 'zh';
  const [provider, setProvider] = useState('');
  const [savedTip, setSavedTip] = useState(false);

  useEffect(() => {
    let cancelled = false;
    api.getSettings().then((settings) => {
      const selected = settings.providers.find((p) => p.id === settings.active_provider);
      if (cancelled || !selected?.configured) return;
      let host = '';
      try { host = new URL(selected.base_url).host; } catch { return; }
      setProvider(`${selected.name} (${host})`);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, []);

  return (
    <fieldset disabled={disabled} className="space-y-2 text-[12px] text-[var(--ink-secondary)]">
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <legend className="font-medium text-[var(--ink)]">
          {zh ? '题录补全' : 'Metadata enrichment'}
        </legend>
        {onSaveAsDefault && (
          <button
            type="button"
            onClick={() => {
              onSaveAsDefault(options);
              setSavedTip(true);
              window.setTimeout(() => setSavedTip(false), 1600);
            }}
            className="text-[11px] text-[var(--accent)] hover:underline"
          >
            {savedTip ? (zh ? '已设为默认' : 'Saved as default') : (zh ? '记住为默认' : 'Remember default')}
          </button>
        )}
      </div>
      <label className="flex items-start gap-2">
        <input
          type="checkbox"
          className="mt-0.5 accent-[var(--accent)]"
          checked={options.online_metadata}
          onChange={(e) => onChange({ ...options, online_metadata: e.target.checked })}
        />
        <span>{zh
          ? '查免费学术库（arXiv、Crossref、OpenAlex、DBLP），自动补全出处、年份与作者'
          : 'Look up venue, year, and authors via free scholarly APIs (arXiv, Crossref, OpenAlex, DBLP)'}</span>
      </label>
      <label className="flex items-start gap-2">
        <input
          type="checkbox"
          disabled={!provider}
          className="mt-0.5 accent-[var(--accent)]"
          checked={options.llm_metadata}
          onChange={(e) => onChange({ ...options, llm_metadata: e.target.checked })}
        />
        <span className="break-words">{provider
          ? (zh
            ? `用 ${provider} 辅助提取首页题录（最多发 2,600 字符，按需开启）`
            : `Also extract front-matter metadata with ${provider} (up to 2,600 chars)`)
          : (zh ? '用模型提取题录（请先在设置中配置翻译模型）' : 'Extract metadata with a model (configure one in Settings first)')}</span>
      </label>
    </fieldset>
  );
}
