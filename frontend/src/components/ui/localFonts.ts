import { localFontId } from '../../bionic/fixation';

const COMMON_FAMILIES = [
  'Arial', 'Aptos', 'Book Antiqua', 'Calibri', 'Cambria', 'Charter', 'Consolas',
  'Courier New', 'DejaVu Sans', 'Garamond', 'Georgia', 'Helvetica Neue',
  'Iowan Old Style', 'Liberation Serif', 'Microsoft YaHei', 'Noto Sans',
  'Noto Sans CJK SC', 'Noto Serif', 'Noto Serif CJK SC', 'OpenDyslexic',
  'Palatino', 'Palatino Linotype', 'PingFang SC', 'Segoe UI', 'SimHei', 'SimSun',
  'Songti SC', 'Source Han Sans SC', 'Source Han Serif SC', 'Times New Roman',
  'Trebuchet MS', 'Verdana',
];

type FontWindow = Window & { queryLocalFonts?: () => Promise<{ family: string }[]> };

export function canListFonts() {
  return typeof window !== 'undefined' && typeof (window as FontWindow).queryLocalFonts === 'function';
}

// Only the explicit "List all" button may trigger the browser permission
// request. Do not persist or send the list of installed font families.
export async function listFonts() {
  const fonts = await (window as FontWindow).queryLocalFonts?.();
  const names = new Set<string>();
  for (const font of fonts ?? []) {
    const id = localFontId(font.family);
    if (id) names.add(id.slice(6));
  }
  return [...names].sort((a, b) => a.localeCompare(b));
}

// FontFaceSet.check() also returns true for missing system fonts because
// fallback can render the text. Compare against two different fallback stacks.
export function createFontProbe() {
  const ctx = typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d');
  const samples = ['iMWaleg 123!', '本地阅读字体'];
  const measure = (family: string) => {
    ctx!.font = `27px ${family}`;
    return samples.map(sample => ctx!.measureText(sample).width);
  };
  const baselines = ctx ? ['monospace', 'serif'].map(name => ({ name, widths: measure(name) })) : [];
  return (family: string) => {
    const id = localFontId(family);
    if (!id) return false;
    return baselines.some(({ name, widths }) =>
      measure(`"${id.slice(6)}", ${name}`).some((width, i) => width !== widths[i]),
    );
  };
}

export function commonFonts(probe: (family: string) => boolean) {
  return COMMON_FAMILIES.filter(probe);
}
