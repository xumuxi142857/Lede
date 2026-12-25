import type { ThemeId } from '../../api/types';

export interface PaperColors {
  paper: string;
  ink: string;
  accent: string;
}

export type PresetTone = Exclude<ThemeId, 'custom'>;

// The original four retain their hand-tuned UI colors in tokens.css. The
// swatches and the custom editor use these three primary colors for each.
export const PAPER_COLORS = {
  editorial: { paper: '#fffefa', ink: '#222426', accent: '#2c5278' },
  sepia: { paper: '#fbf5e8', ink: '#2d261e', accent: '#255a4f' },
  mist: { paper: '#f3f8f4', ink: '#21302b', accent: '#1b5b4d' },
  graphite: { paper: '#232528', ink: '#e5e1d8', accent: '#8bcab5' },
  frost: { paper: '#f3f7fb', ink: '#223347', accent: '#275782' },
  blush: { paper: '#faf3f2', ink: '#3c2c30', accent: '#853650' },
  midnight: { paper: '#16202f', ink: '#dce4f0', accent: '#88bfef' },
  umber: { paper: '#28211c', ink: '#ece0ce', accent: '#e4ae6d' },
} satisfies Record<PresetTone, PaperColors>;

export const PRESET_TONES = Object.keys(PAPER_COLORS) as PresetTone[];

export function validTheme(id: string | null): ThemeId {
  if (id === 'custom') return id;
  return PRESET_TONES.find(key => key === id) ?? 'editorial';
}

// Only opaque sRGB colors are accepted. Short forms and unprefixed values
// are convenient in the editor but are never copied into CSS verbatim.
export function colorHex(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const match = /^#?([\da-f]{3}|[\da-f]{6})$/i.exec(value.trim());
  if (!match) return null;
  const digits = match[1].toLowerCase();
  return '#' + (digits.length === 3 ? digits.replace(/./g, '$&$&') : digits);
}

export function normalizeColors(input: unknown): PaperColors | null {
  if (!input || typeof input !== 'object') return null;
  const values = input as Partial<PaperColors>;
  const paper = colorHex(values.paper);
  const ink = colorHex(values.ink);
  const accent = colorHex(values.accent);
  return paper && ink && accent ? { paper, ink, accent } : null;
}

function channels(hex: string) {
  const rgb = Number.parseInt(hex.slice(1), 16);
  return [rgb >> 16, (rgb >> 8) & 255, rgb & 255];
}

function mix(a: string, b: string, weight: number) {
  const target = channels(b);
  return '#' + channels(a).map((v, i) =>
    Math.round(v + (target[i] - v) * weight).toString(16).padStart(2, '0'),
  ).join('');
}

function luminance(color: string) {
  const [r, g, b] = channels(color).map(v => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string, b: string) {
  const x = luminance(a);
  const y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

const WHITE = '#ffffff';
const BLACK = '#000000';

function opposite(bg: string) {
  return contrast(WHITE, bg) > contrast(BLACK, bg) ? WHITE : BLACK;
}

export function toneMode(colors: PaperColors) {
  return luminance(colors.ink) > luminance(colors.paper) ? 'dark' : 'light';
}

export const MIN_CONTRAST = 4.5;

export function readable({ paper, ink, accent }: PaperColors) {
  return contrast(paper, ink) >= MIN_CONTRAST && contrast(paper, accent) >= MIN_CONTRAST;
}

function raiseContrast(color: string, bg: string, minimum = MIN_CONTRAST, target = opposite(bg)) {
  const sameSide = (fg: string) => (luminance(fg) > luminance(bg)) === (target === WHITE);
  if (contrast(color, bg) >= minimum && sameSide(color)) return color;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 9; i++) {
    const mid = (lo + hi) / 2;
    const candidate = mix(color, target, mid);
    if (sameSide(candidate) && contrast(candidate, bg) >= minimum) hi = mid;
    else lo = mid;
  }
  return mix(color, target, hi);
}

export function fixContrast({ paper, ink, accent }: PaperColors): PaperColors {
  return {
    paper,
    ink: contrast(ink, paper) >= MIN_CONTRAST ? ink : raiseContrast(ink, paper, 7),
    accent: contrast(accent, paper) >= MIN_CONTRAST ? accent : raiseContrast(accent, paper),
  };
}

export function parseCustomColors(raw: string | null): PaperColors | null {
  try {
    const colors = raw ? normalizeColors(JSON.parse(raw)) : null;
    return colors && readable(colors) ? colors : null;
  } catch {
    return null;
  }
}

// Bionic mode can soften trailing letters by up to 24%. Keep an accessible
// minimum for a user-chosen pair even if the requested dimming is stronger.
export function minimumTail(ink: string, paper: string) {
  for (let pct = 76; pct < 100; pct++) {
    if (contrast(mix(paper, ink, pct / 100), paper) >= MIN_CONTRAST) return pct;
  }
  return 100;
}

// Build the desk, toolbars and dialogs from the paper itself. On a mid-tone
// sheet reduce the tint until the foreground also works on the tinted layers.
export function paletteVariables({ paper, ink, accent }: PaperColors): Record<string, string> {
  const dark = toneMode({ paper, ink, accent }) === 'dark';
  const edge = dark ? WHITE : BLACK;
  const base = dark ? BLACK : WHITE;
  const layer = (target: string, amount: number) => {
    for (let step = 0; step < 9; step++) {
      const color = mix(paper, target, amount / (2 ** step));
      if (readable({ paper: color, ink, accent })) return color;
    }
    return paper;
  };
  const hover = layer(accent, dark ? .14 : .12);
  const active = layer(accent, dark ? .20 : .16);
  const tint = (amount: number) => layer(ink, amount);
  const surface = dark ? layer(WHITE, .03) : layer(WHITE, .38);
  const elevated = dark ? layer(WHITE, .065) : layer(WHITE, .72);
  const shell = dark ? layer(BLACK, .18) : tint(.035);
  const subtle = tint(dark ? .055 : .05);
  const backgrounds = [paper, hover, active, surface, elevated, shell, subtle];
  const weakest = backgrounds.reduce((a, b) => contrast(a, ink) < contrast(b, ink) ? a : b);
  // Near middle gray both black and white can pass on the paper. Keep
  // secondary UI text on the same side of the backgrounds as the main ink.
  const uiInk = (value: string) => raiseContrast(value, weakest, MIN_CONTRAST, edge);
  const soften = (amount: number) => uiInk(mix(ink, paper, amount));
  const danger = uiInk(dark ? '#ff9b8f' : '#a33a34');
  const warn = uiInk(dark ? '#efc683' : '#865614');
  return {
    '--paper': paper,
    '--ink': ink,
    '--accent': accent,
    '--canvas': dark ? layer(BLACK, .32) : tint(.09),
    '--shell': shell,
    '--shell-hover': hover,
    '--shell-active': active,
    '--surface': surface,
    '--surface-subtle': subtle,
    '--elevated': elevated,
    '--ink-anchor': mix(ink, edge, .18),
    '--ink-secondary': soften(.16),
    '--ink-muted': soften(.32),
    '--ink-faint': soften(.40),
    '--border': mix(paper, ink, dark ? .16 : .14),
    '--border-strong': mix(paper, ink, .29),
    '--accent-hover': mix(accent, opposite(paper), .18),
    '--accent-contrast': opposite(accent),
    '--cite-ink': raiseContrast(mix(accent, dark ? '#9ad8ff' : '#144a8b', .45), paper),
    '--danger': danger,
    '--warn': warn,
    '--scrollbar-thumb': mix(base, ink, .34),
    '--scrollbar-thumb-hover': mix(base, ink, .54),
  };
}
