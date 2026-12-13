import { useEffect, useState } from 'react';
import { api } from '../../api/client';
import type { MetadataOptions } from '../../api/types';
import { useI18n } from '../../i18n';

export const LOCAL_ONLY: MetadataOptions = { online_metadata: false, llm_metadata: false };

export function MetadataChoices({ options, onChange, disabled = false }: {
  options: MetadataOptions;
  onChange: (next: MetadataOptions) => void;
  disabled?: boolean;
}) {
  const { lang } = useI18n();
  const zh = lang === 'zh';
  const [provider, setProvider] = useState('');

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
      <legend className="mb-2 font-medium text-[var(--ink)]">
        {zh ? '题录补全 · 仅对本次操作生效' : 'Metadata options for this request only'}
      </legend>
      <label className="flex items-start gap-2">
        <input
          type="checkbox"
          className="mt-0.5"
          checked={options.online_metadata}
          onChange={(e) => onChange({ ...options, online_metadata: e.target.checked })}
        />
        <span>{zh
          ? '在线查题录，向 arXiv、Crossref 或 Semantic Scholar 发送标题、DOI 或 arXiv 编号'
          : 'Look up the title, DOI or arXiv ID on arXiv, Crossref or Semantic Scholar'}</span>
      </label>
      <label className="flex items-start gap-2">
        <input
          type="checkbox"
          disabled={!provider}
          className="mt-0.5"
          checked={options.llm_metadata}
          onChange={(e) => onChange({ ...options, llm_metadata: e.target.checked })}
        />
        <span className="break-words">{provider
          ? (zh
            ? `用 ${provider} 提取题录，发送 PDF 元数据和开头最多 2,400 字符，可能计费`
            : `Send PDF metadata and up to 2,400 opening characters to ${provider}. Fees may apply.`)
          : (zh ? '用模型提取题录（请先在设置中配置翻译模型）' : 'Extract metadata with a model (configure one in Settings first)')}</span>
      </label>
    </fieldset>
  );
}
