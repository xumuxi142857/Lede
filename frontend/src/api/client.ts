import type {
  ArxivImportResponse,
  CardField,
  Collection,
  CollectionColor,
  CollectionMatrixConfig,
  Highlight,
  HighlightColor,
  LibraryCounts,
  LibraryFacets,
  MetadataOptions,
  ModelStatus,
  Paper,
  PaperContent,
  PaperRole,
  ParseJob,
  PinnedTranslation,
  PublicSettings,
  ReadingStatus,
  SearchHit,
  SelectionTranslationResult,
  TagItem,
  UpdateCheckResult,
  UploadPdfResponse,
  VocabEntry,
  WordTranslationResult,
} from './types';

export class ApiError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const resp = await fetch(url, init);
  if (!resp.ok) {
    let code = `HTTP_${resp.status}`;
    let message = resp.statusText || `Request failed (${resp.status})`;
    try {
      const data = await resp.json();
      const detail = data?.detail;
      if (typeof detail === 'string') {
        message = detail;
      } else if (detail && typeof detail === 'object') {
        if (detail.code) code = String(detail.code);
        if (detail.message) message = String(detail.message);
      }
    } catch {
      // keep default status text
    }
    throw new ApiError(resp.status, code, message);
  }
  if (typeof window !== 'undefined' && init?.method && init.method !== 'GET'
    && /^\/api\/(papers|vocab|collections|highlights)(\/|$)/.test(url)) {
    window.dispatchEvent(new Event('lede-library-edited'));
  }
  return resp.json() as Promise<T>;
}

function jsonInit(method: string, body?: unknown): RequestInit {
  return {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  };
}

export const api = {
  listPapers(params: {
    collection_id?: string | null;
    uncategorized?: boolean;
    tag?: string | null;
    status?: ReadingStatus | null;
    starred?: boolean;
    star_level?: Paper['star_level'];
    venue_short?: string | null;
    year?: number | null;
    role?: PaperRole | null;
    include_card_evidence?: boolean;
    sort?: string;
    limit: number;
    offset: number;
  }) {
    const qs = new URLSearchParams();
    if (params.uncategorized) qs.set('uncategorized', 'true');
    else if (params.collection_id) qs.set('collection_id', params.collection_id);
    if (params.tag) qs.set('tag', params.tag);
    if (params.status) qs.set('status', params.status);
    if (params.starred) qs.set('starred', 'true');
    if (params.star_level) qs.set('star_level', String(params.star_level));
    if (params.venue_short) qs.set('venue_short', params.venue_short);
    if (params.year) qs.set('year', String(params.year));
    if (params.role) qs.set('role', params.role);
    if (params.include_card_evidence) qs.set('include_card_evidence', 'true');
    if (params.sort) qs.set('sort', params.sort);
    qs.set('limit', String(params.limit));
    qs.set('offset', String(params.offset));
    return request<{
      items: Paper[];
      counts: LibraryCounts;
      total: number;
      facets?: LibraryFacets;
      continue_reading: Paper | null;
    }>(`/api/papers?${qs}`);
  },

  listJobs() {
    return request<{ items: ParseJob[]; active_jobs: number }>('/api/papers/jobs');
  },

  getPaper(id: string) {
    return request<Paper>(`/api/papers/${encodeURIComponent(id)}`);
  },

  getPaperContent(id: string) {
    return request<PaperContent>(`/api/papers/${encodeURIComponent(id)}/content`);
  },

  getExtractedText(id: string) {
    return request<{ id: string; title: string; text: string }>(
      `/api/papers/${encodeURIComponent(id)}/extracted-text`,
    );
  },

  uploadPdfs(
    files: File[],
    collectionId?: string | null,
    force = false,
    options?: MetadataOptions,
    zoteroMeta?: Array<Record<string, unknown> | null>,
  ) {
    const form = new FormData();
    for (const f of files) form.append('files', f);
    if (collectionId) form.append('collection_id', collectionId);
    if (force) form.append('force', 'true');
    form.append('online_metadata', String(options?.online_metadata ?? false));
    form.append('llm_metadata', String(options?.llm_metadata ?? false));
    if (zoteroMeta && zoteroMeta.some(Boolean)) {
      form.append('zotero_meta', JSON.stringify(zoteroMeta));
    }
    return request<UploadPdfResponse>('/api/papers/upload', { method: 'POST', body: form });
  },

  importArxiv(body: MetadataOptions & { items: string[]; collection_id?: string | null; force?: boolean }) {
    return request<ArxivImportResponse>('/api/papers/import-arxiv', jsonInit('POST', body));
  },

  loadSample() {
    return request<{ paper: Paper; created: boolean }>('/api/papers/load-sample', { method: 'POST' });
  },

  updatePaper(id: string, body: Record<string, unknown>) {
    return request<Paper>(`/api/papers/${encodeURIComponent(id)}`, jsonInit('PATCH', body));
  },

  retryPaper(id: string) {
    return request<Paper>(`/api/papers/${encodeURIComponent(id)}/retry`, { method: 'POST' });
  },

  cancelPaper(id: string) {
    return request<Paper>(`/api/papers/${encodeURIComponent(id)}/cancel`, { method: 'POST' });
  },

  refreshMetadata(id: string, options: MetadataOptions) {
    const qs = new URLSearchParams({
      online_metadata: String(options.online_metadata),
      llm_metadata: String(options.llm_metadata),
    });
    return request<Paper>(`/api/papers/${encodeURIComponent(id)}/refresh-metadata?${qs}`, { method: 'POST' });
  },

  batchRefreshMetadata(body: {
    paper_ids?: string[];
    missing_only?: boolean;
    online_metadata?: boolean;
    llm_metadata?: boolean;
  }) {
    return request<{ queued: number; paper_ids: string[] }>('/api/papers/batch-refresh-metadata', jsonInit('POST', body));
  },

  batchUpdatePapers(body: {
    paper_ids: string[];
    reading_status?: ReadingStatus;
    role?: PaperRole;
    add_collection_id?: string;
    remove_collection_id?: string;
    add_tags?: string[];
  }) {
    return request<{ ok: boolean; updated: number }>('/api/papers/batch-update', jsonInit('POST', body));
  },

  exportBibtex(paperIds: string[]) {
    return request<{ bibtex: string; count: number }>('/api/papers/export-bibtex', jsonInit('POST', { paper_ids: paperIds }));
  },

  deletePaper(id: string) {
    return request<{ ok: boolean }>(`/api/papers/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  listCollections() {
    return request<{ items: Collection[] }>('/api/collections');
  },

  createCollection(name: string, parent_id: string | null = null, color: CollectionColor = '') {
    return request<Collection>('/api/collections', jsonInit('POST', { name, parent_id, color }));
  },

  updateCollection(
    id: string,
    body: {
      name?: string;
      parent_id?: string | null;
      move_to_root?: boolean;
      color?: CollectionColor;
      note_md?: string;
      matrix_config?: CollectionMatrixConfig;
    },
  ) {
    return request<Collection>(`/api/collections/${encodeURIComponent(id)}`, jsonInit('PATCH', body));
  },

  deleteCollection(id: string) {
    return request<{ ok: boolean }>(`/api/collections/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  addPaperToCollection(collectionId: string, paperId: string) {
    return request<{ ok: boolean }>(
      `/api/collections/${encodeURIComponent(collectionId)}/papers/${encodeURIComponent(paperId)}`,
      { method: 'POST' },
    );
  },

  removePaperFromCollection(collectionId: string, paperId: string) {
    return request<{ ok: boolean }>(
      `/api/collections/${encodeURIComponent(collectionId)}/papers/${encodeURIComponent(paperId)}`,
      { method: 'DELETE' },
    );
  },

  listTags() {
    return request<{ items: TagItem[] }>('/api/tags');
  },

  search(q: string, signal?: AbortSignal) {
    return request<{ items: SearchHit[] }>(`/api/search?q=${encodeURIComponent(q)}`, { signal });
  },

  getAnnotations(paperId: string) {
    return request<{ highlights: Highlight[]; pinned_translations: PinnedTranslation[]; vocab: VocabEntry[] }>(
      `/api/papers/${encodeURIComponent(paperId)}/annotations`,
    );
  },

  createHighlight(
    paperId: string,
    body: {
      block_id: string;
      start_offset: number;
      end_offset: number;
      quote: string;
      color: HighlightColor;
      style?: Highlight['style'];
      comment?: string;
      card_field?: CardField;
    },
  ) {
    return request<Highlight>(`/api/papers/${encodeURIComponent(paperId)}/highlights`, jsonInit('POST', body));
  },

  updateHighlight(id: string, body: Partial<Pick<Highlight, 'color' | 'style' | 'comment' | 'card_field'>>) {
    return request<Highlight>(`/api/highlights/${encodeURIComponent(id)}`, jsonInit('PATCH', body));
  },

  deleteHighlight(id: string) {
    return request<{ ok: boolean }>(`/api/highlights/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  createPinnedTranslation(
    paperId: string,
    body: {
      block_id: string;
      start_offset: number;
      end_offset: number;
      source_text: string;
      translation: string;
      note?: string;
    },
  ) {
    return request<PinnedTranslation>(
      `/api/papers/${encodeURIComponent(paperId)}/pinned-translations`,
      jsonInit('POST', body),
    );
  },

  updatePinnedTranslation(id: string, body: { collapsed?: boolean; note?: string }) {
    return request<PinnedTranslation>(`/api/pinned-translations/${encodeURIComponent(id)}`, jsonInit('PATCH', body));
  },

  deletePinnedTranslation(id: string) {
    return request<{ ok: boolean }>(`/api/pinned-translations/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  translateWord(body: { paper_id?: string; word: string; sentence: string }) {
    return request<WordTranslationResult>('/api/translate/word', jsonInit('POST', body));
  },

  translateSelection(body: { paper_id?: string; text: string; context?: string }) {
    return request<SelectionTranslationResult>('/api/translate/selection', jsonInit('POST', body));
  },

  listVocab(params: { kind?: VocabEntry['kind']; mastery?: VocabEntry['mastery']; collection_id?: string; paper_id?: string; q?: string; sort?: 'recent' | 'alpha' }) {
    const qs = new URLSearchParams();
    if (params.sort) qs.set('sort', params.sort);
    if (params.collection_id) qs.set('collection_id', params.collection_id);
    if (params.paper_id) qs.set('paper_id', params.paper_id);
    if (params.kind) qs.set('kind', params.kind);
    if (params.mastery) qs.set('mastery', params.mastery);
    if (params.q) qs.set('q', params.q);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<{ items: VocabEntry[]; total: number; papers: Pick<Paper, 'id' | 'title'>[] }>(`/api/vocab${suffix}`);
  },

  createVocab(body: Omit<VocabEntry, 'note' | 'mastery' | 'id' | 'created_at' | 'paper_title' | 'paper_venue_short' | 'paper_year'>) {
    return request<VocabEntry>('/api/vocab', jsonInit('POST', body));
  },

  updateMeaning(id: string, meaning: string) {
    return request<{ ok: boolean }>(`/api/vocab/${encodeURIComponent(id)}`, jsonInit('PATCH', { meaning }));
  },

  updateVocabNote(id: string, note: string) {
    return request<{ ok: boolean }>('/api/vocab/' + encodeURIComponent(id) + '/note', jsonInit('PATCH', { note }));
  },

  updateMastery(id: string, mastery: VocabEntry['mastery']) {
    return request<{ ok: boolean }>(`/api/vocab/${encodeURIComponent(id)}/mastery`, jsonInit('PATCH', { mastery }));
  },

  deleteVocab(id: string) {
    return request<{ ok: boolean }>(`/api/vocab/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  getSettings() {
    return request<PublicSettings>('/api/settings');
  },

  updateSettings(body: Record<string, unknown>) {
    return request<PublicSettings>('/api/settings', jsonInit('PUT', body));
  },

  openDataDir() {
    return request<{ ok: boolean; data_dir: string }>('/api/settings/open-data-dir', { method: 'POST' });
  },

  pickDataDir() {
    return request<{ cancelled: boolean; path: string | null }>('/api/settings/pick-data-dir', { method: 'POST' });
  },

  changeDataDir(body: { path: string; copy_existing: boolean }) {
    return request<PublicSettings>('/api/settings/data-dir', jsonInit('POST', body));
  },

  checkUpdate(force = false, signal?: AbortSignal) {
    return request<UpdateCheckResult>(`/api/settings/check-update${force ? '?force=true' : ''}`, { signal });
  },

  testLLM(body: { provider_id?: string; base_url?: string; api_key?: string; model?: string }) {
    return request<{ ok: boolean; latency_ms: number }>('/api/settings/test-llm', jsonInit('POST', body));
  },

  getModelStatus() {
    return request<ModelStatus>('/api/model/status');
  },

  startModelDownload() {
    return request<ModelStatus>('/api/model/download', { method: 'POST' });
  },

  restoreBackup(file: File) {
    const form = new FormData();
    form.append('file', file);
    return request<{ ok: boolean; papers: number; vocab_entries: number }>('/api/backup/restore', {
      method: 'POST',
      body: form,
    });
  },
};
