export type ThemePreset = 'auto' | 'leaf' | 'night' | 'ember' | 'mono' | 'custom'
export type WeatherKind = 'off' | 'rain' | 'snow' | 'leaves'
export type BackgroundMode = 'cover' | 'custom' | 'color' | 'gif'

/**
 * Everything the look of the app exposes to its owner. Empty accent and background mean
 * "follow the cover": the palette sampled from the artwork keeps repainting the interface,
 * which is what Leafy does by default and what the presets deliberately do not remove.
 */
export type Theme = {
  preset: ThemePreset
  /** #rrggbb, or empty to keep the cover colour. */
  accent: string
  /** #rrggbb, or empty to keep the cover tint. */
  background: string
  /** Cover-derived drifting colour or a background the listener chose. */
  backgroundMode: BackgroundMode
  /** Compressed data URL for a chosen photo; empty falls back to the chosen colour. */
  backgroundImage: string
  /** `stored` means a GIF is waiting in IndexedDB; the bytes never enter localStorage. */
  backgroundGif: string
  liveBackground: boolean
  glow: boolean
  /** 0–1; 0 removes the film grain entirely. */
  grain: number
  /** Smooth the progress fill between its four clock updates. */
  animatedSeek: boolean
  weather: WeatherKind
  /** 0–1 weather density; the effect stays invisible at 0. */
  weatherLevel: number
}

export const DEFAULT_THEME: Theme = {
  preset: 'auto',
  accent: '',
  background: '',
  backgroundMode: 'cover',
  backgroundImage: '',
  backgroundGif: '',
  liveBackground: true,
  glow: true,
  grain: 0.09,
  animatedSeek: true,
  weather: 'off',
  weatherLevel: 0.45,
}

export const THEME_PRESETS: Record<Exclude<ThemePreset, 'custom'>, { accent: string; background: string }> = {
  auto: { accent: '', background: '' },
  leaf: { accent: '#93d9aa', background: '#07110b' },
  night: { accent: '#91b8ff', background: '#05070e' },
  ember: { accent: '#ffb37a', background: '#100908' },
  mono: { accent: '#dfe4dc', background: '#080a09' },
}

const HEX = /^#[0-9a-f]{6}$/i
const WEATHERS: WeatherKind[] = ['off', 'rain', 'snow', 'leaves']
const PRESETS: ThemePreset[] = ['auto', 'leaf', 'night', 'ember', 'mono', 'custom']
const BACKGROUND_MODES: BackgroundMode[] = ['cover', 'custom', 'color', 'gif']
const IMAGE_DATA = /^data:image\/(?:jpeg|jpg|png|webp);base64,[a-z0-9+/=]+$/i

function color(value: unknown, fallback: string): string {
  return typeof value === 'string' && HEX.test(value) ? value.toLowerCase() : fallback
}

function unit(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : fallback
}

/** Saved state comes from localStorage and may be older than the current shape. */
export function normalizeTheme(value: unknown): Theme {
  const source = (value && typeof value === 'object' ? value : {}) as Partial<Theme>
  const preset = PRESETS.includes(source.preset as ThemePreset) ? source.preset as ThemePreset : 'auto'
  const fallback = preset === 'custom' || preset === 'auto' ? { accent: '', background: '' } : THEME_PRESETS[preset]
  return {
    preset,
    accent: color(source.accent, fallback.accent),
    background: color(source.background, fallback.background),
    backgroundMode: BACKGROUND_MODES.includes(source.backgroundMode as BackgroundMode) ? source.backgroundMode as BackgroundMode : 'cover',
    backgroundImage: typeof source.backgroundImage === 'string' && source.backgroundImage.length < 4_000_000 && IMAGE_DATA.test(source.backgroundImage) ? source.backgroundImage : '',
    backgroundGif: source.backgroundGif === 'stored' ? 'stored' : '',
    liveBackground: source.liveBackground !== false,
    glow: source.glow !== false,
    grain: unit(source.grain, DEFAULT_THEME.grain),
    animatedSeek: source.animatedSeek !== false,
    weather: WEATHERS.includes(source.weather as WeatherKind) ? source.weather as WeatherKind : 'off',
    weatherLevel: unit(source.weatherLevel, DEFAULT_THEME.weatherLevel),
  }
}

function channel(value: string): number {
  const n = Number.parseInt(value.slice(1), 16)
  return ((n >> 16) & 255) * 0.2126 + ((n >> 8) & 255) * 0.7152 + (n & 255) * 0.0722
}

/** Whether a custom background is light enough that the default pale ink would disappear. */
export function themeIsLight(theme: Theme): boolean {
  return Boolean(theme.background && channel(theme.background) > 168)
}

/** Hue of a #rrggbb colour, for the drifting background layers. */
export function themeHue(color: string | undefined): number | null {
  if (!color || !HEX.test(color)) return null
  const n = Number.parseInt(color.slice(1), 16)
  const r = (n >> 16) & 255
  const g = (n >> 8) & 255
  const b = n & 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const delta = max - min
  if (delta === 0) return null
  let hue = max === r ? ((g - b) / delta) % 6 : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4
  hue *= 60
  return hue < 0 ? hue + 360 : hue
}

export function themeVars(theme: Theme): React.CSSProperties {
  const vars: Record<string, string> = {
    '--grain-opacity': String(theme.grain),
  }
  const light = themeIsLight(theme)
  if (theme.background) {
    vars['--bg-base'] = theme.background
    vars['--surface-solid'] = theme.background
    vars['--surface-tint'] = theme.background
  }
  if (theme.accent) {
    vars['--accent'] = theme.accent
    vars['--accent-soft'] = `color-mix(in srgb, ${theme.accent} 14%, transparent)`
    vars['--glow'] = theme.accent
  }
  if (light) {
    vars['--ink'] = '#111711'
    vars['--ink-soft'] = 'rgba(17, 23, 17, 0.7)'
    vars['--ink-faint'] = 'rgba(17, 23, 17, 0.46)'
    vars['--line'] = 'rgba(8, 14, 9, 0.12)'
    vars['--line-strong'] = 'rgba(8, 14, 9, 0.2)'
    vars['--surface'] = 'rgba(255, 255, 255, 0.52)'
  }
  return vars as React.CSSProperties
}

export function applyPreset(theme: Theme, preset: ThemePreset): Theme {
  if (preset === 'custom') return { ...theme, preset }
  const colors = THEME_PRESETS[preset]
  return { ...theme, preset, accent: colors.accent, background: colors.background }
}

export function isCustomTheme(theme: Theme): boolean {
  return theme.preset === 'custom'
}
