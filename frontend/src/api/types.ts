export type ThemeId = 'editorial' | 'sepia' | 'mist' | 'graphite' | 'frost' | 'blush' | 'midnight' | 'umber' | 'custom';
export type LangId = 'zh' | 'en';
export type StarLevel = 0 | 1 | 2 | 3;
export type ReadingStatus = 'unread' | 'reading' | 'done';
export type HighlightStyle = 'highlight' | 'underline' | 'wavy';
export type HighlightColor = 'amber' | 'sage' | 'slate' | 'rose';
export type CardField = '' | 'problem' | 'method' | 'benchmarks' | 'findings' | 'limitations';
export type ActiveCardField = Exclude<CardField, ''>;
export type PaperRole = '' | 'motivation' | 'baseline' | 'method' | 'dataset' | 'survey' | 'related';

export interface PaperCard {
  role: PaperRole;
  problem: string;
  method: string;
  benchmarks: string;
  findings: string;
  limitations: string;
}

export interface CollectionMatrixConfig {
  columns?: string[];
  default_view?: 'list' | 'matrix';
}

export interface LibraryFacets {
  venues: string[];
  years: number[];
  roles: PaperRole[];
  missing_metadata: number;
}
export type CollectionColor = '' | 'sage' | 'amber' | 'slate' | 'rose' | 'violet' | 'teal';
export type BionicPreset = 'off' | 'light' | 'medium' | 'heavy';
export type ReadingFontId =
  | `local:${string}`
  | 'stix'
  | 'literata'
  | 'newsreader'
  | 'source'
  | 'palatino'
  | 'inter'
  | 'paper'
  | 'latex'
  | 'cambria'
  | 'sans'
  | 'humanist';

export type ReadingLayout = 'single' | 'two';
export type ReadingAlign = 'auto' | 'justify' | 'left';

export interface BionicPrefs {
  version?: number;
  preset: BionicPreset;
  lastActivePreset: Exclude<BionicPreset, 'off'>;
  ratio: number;
  tailOpacity: number;
  skipStopwords: boolean;
  skipAcronyms: boolean;
  fontFamily: ReadingFontId;
  columns: ReadingLayout;
  textAlign?: ReadingAlign;
  fontSize: number;
  lineHeight: number;
  measure: number;
  /** Unset uses the preferred line length (single) or adaptive desktop width (two). */
  pageWidths?: Partial<Record<ReadingLayout, number>>;
  marginWheel?: boolean;
}

export interface Paper {
  id: string;
  title: string;
  authors: string[];
  first_author: string;
  second_author: string;
  venue: string;
  venue_short: string;
  year: number | null;
  doi: string;
  arxiv_id: string;
  abstract: string;
  meta_sources: Record<string, string>;
  one_liner: string;
  card?: PaperCard;
  card_evidence?: Record<ActiveCardField, Highlight[]>;
  reading_status: ReadingStatus;
  starred: boolean;
  star_level: StarLevel;
  parse_status: 'queued' | 'downloading_model' | 'parsing' | 'extracting_meta' | 'ready' | 'failed';
  parse_progress: number;
  parse_error_code: string;
  parse_error: string;
  metadata_pending?: boolean;
  page_count: number;
  pdf_filename: string;
  last_block_id: string;
  last_read_excerpt?: string;
  scroll_ratio: number;
  note_md: string;
  has_note?: boolean;
  note_excerpt?: string;
  highlight_count?: number;
  vocab_count?: number;
  is_sample: boolean;
  collection_ids: string[];
  tags: string[];
  created_at: string;
  updated_at: string;
}

export interface LibraryCounts {
  total: number;
  uncategorized?: number;
  starred: number;
  unread: number;
  reading: number;
  done: number;
  active_jobs: number;
  vocab: number;
}

export type ParseJob = Pick<Paper, 'id' | 'title' | 'parse_status' | 'parse_progress' | 'parse_error_code' | 'parse_error' | 'metadata_pending'>;

export interface MetadataOptions {
  online_metadata: boolean;
  llm_metadata: boolean;
}

export interface DuplicateUpload {
  filename: string;
  arxiv_id?: string;
  index?: number;
  reason: 'sha256' | 'arxiv';
  existing_paper: Paper;
}

export interface UploadPdfResponse {
  items: Paper[];
  duplicates: DuplicateUpload[];
  errors: Array<{ filename: string; message: string; code: string; index: number }>;
}

export interface ArxivImportResponse {
  items: Paper[];
  duplicates: DuplicateUpload[];
  errors: Array<{ input: string; arxiv_id?: string; message: string }>;
}

export interface Collection {
  id: string;
  name: string;
  parent_id: string | null;
  sort_order: number;
  color?: CollectionColor;
  note_md?: string;
  has_note?: boolean;
  matrix_config?: CollectionMatrixConfig;
  direct_count: number;
  paper_count: number;
  created_at: string;
}

export interface TagItem {
  id: string;
  name: string;
  paper_count: number;
}

export interface PaperTocEntry {
  label: string;
  title: string;
  page: string;
  level: number;
}

export interface PaperBlock {
  id: string;
  raised_offsets?: number[];
  type: 'title' | 'abstract' | 'heading' | 'paragraph' | 'list_item' | 'toc' | 'asset' | 'footnote' | 'reference';
  level?: number;
  text: string;
  toc_title?: string;
  toc_entries?: PaperTocEntry[];
  list_marker?: string;
  callout_group?: string;
  callout_role?: 'title' | 'body';
  caption?: string;
  asset_label?: string;
  asset_kind?: 'ink' | 'figure';
  asset_url?: string;
  width?: number;
  height?: number;
  page_idx: number;
  bbox: [number, number, number, number];
  section: 'body' | 'references';
}

export interface TocItem {
  block_id: string;
  level: number;
  text: string;
  page_idx: number;
}

export interface ReferenceItem {
  key: string;
  text: string;
  block_id: string;
}

export interface PaperContent {
  schema_version: number;
  coord_space: string;
  page_count: number;
  blocks: PaperBlock[];
  toc: TocItem[];
  references: ReferenceItem[];
}

export interface Highlight {
  id: string;
  paper_id: string;
  block_id: string;
  start_offset: number;
  end_offset: number;
  quote: string;
  color: HighlightColor;
  style: HighlightStyle;
  comment: string;
  card_field?: CardField;
  created_at: string;
  updated_at: string;
}

export type VocabLevel = 'new' | 'learning' | 'known';

export interface VocabEntry {
  kind: 'word' | 'expression';
  note: string;
  mastery: VocabLevel;
  id: string;
  paper_id: string;
  block_id: string;
  start_offset: number;
  end_offset: number;
  term: string;
  lemma: string;
  phonetic: string;
  pos: string;
  meaning: string;
  source_sentence: string;
  paper_title?: string;
  paper_venue_short?: string;
  paper_year?: number | null;
  created_at: string;
}

export interface PinnedTranslation {
  id: string;
  paper_id: string;
  block_id: string;
  start_offset: number;
  end_offset: number;
  source_text: string;
  translation: string;
  note: string;
  collapsed: boolean;
  created_at: string;
}

export interface WordTranslationResult {
  word: string;
  lemma: string;
  phonetic: string;
  pos: string;
  meaning: string;
  note: string;
  target_lang: string;
  cached: boolean;
  model: string;
}

export interface SelectionTranslationResult {
  text: string;
  translation: string;
  note: string;
  target_lang: string;
  cached: boolean;
  model: string;
}

export interface SearchHit {
  paper: Paper;
  snippet: string;
  match_field: string;
  block_id?: string | null;
}

export interface ModelStatus {
  name: string;
  state: 'missing' | 'downloading' | 'ready' | 'error';
  downloaded_bytes: number;
  total_bytes: number;
  progress: number;
  path: string;
  source: string;
  sha256: string;
  error: string;
}

export interface ProviderPublic {
  id: string;
  name: string;
  tag_zh: string;
  tag_en: string;
  base_url: string;
  default_base_url: string;
  model: string;
  default_model: string;
  models: string[];
  requires_key: boolean;
  key_placeholder: string;
  docs_url: string;
  has_api_key: boolean;
  api_key_preview: string;
  configured: boolean;
}

export interface PublicSettings {
  active_provider: string;
  active_provider_name: string;
  providers: ProviderPublic[];
  llm: {
    base_url: string;
    model: string;
    target_language: string;
    has_api_key: boolean;
    api_key_preview: string;
  };
  parser: {
    custom_model_path: string;
    panel_confidence: number;
  };
  preferences: {
    language: LangId;
    theme: ThemeId;
  };
  metadata?: {
    auto_online_metadata: boolean;
    auto_llm_metadata: boolean;
  };
  app_version?: string;
  data_dir: string;
  data_dir_source?: 'env' | 'launcher' | 'portable' | 'default' | 'dev';
  can_change_data_dir?: boolean;
  can_pick_data_dir?: boolean;
  pending_data_dir?: string | null;
  model_status: ModelStatus;
}

export interface UpdateCheckResult {
  ok: boolean;
  cached: boolean;
  current_version: string;
  latest_version: string;
  has_update: boolean;
  release_url: string;
  download_url: string;
  download_source?: 'cos' | 'github';
  github_repo?: string;
  github_download_url?: string;
  asset_name: string;
  asset_size?: number;
  asset_sha256?: string;
  package_pending?: boolean;
  published_at: string;
  notes: string;
  error: string;
}
