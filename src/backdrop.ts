export type Base = 'dark' | 'light'
export type Fit = 'cover' | 'contain' | 'tile'
export type Position = 'center' | 'top' | 'bottom' | 'left' | 'right'

export type BackdropSettings = {
  enabled: boolean
  opacity: number
  blur: number
  fit: Fit
  position: Position
  darkColors: string
  lightColors: string
}

export type Palette = {
  tokens: Record<string, string>
  tokenColors?: unknown[]
}

export type ThemeChoice = { ref: string; label: string }

export type ImageRecord = {
  id: string
  name: string
  width: number
  height: number
  files: Record<string, string>
  thumbnail?: string
}

export const BASES: readonly Base[] = ['dark', 'light']
export const BLUR_LEVELS = [0, 4, 12, 24, 48] as const
export const FITS: readonly Fit[] = ['cover', 'contain', 'tile']
export const POSITIONS: readonly Position[] = ['center', 'top', 'bottom', 'left', 'right']
export const DEFAULT_IMAGE = 'images/default.webp'
export const STATE_DIR = '.orca/backdrop'
export const MAX_IMAGE_BYTES = 2048 * 1024
export const MAX_THEME_BYTES = 16 * 1024
export const THEME_REF_PATTERN = /^[a-z0-9][a-z0-9-]*\.[a-z0-9][a-z0-9-]*\/[A-Za-z0-9._-]{1,128}$/

export const DEFAULT_SETTINGS: BackdropSettings = {
  enabled: true,
  opacity: 0.5,
  blur: 0,
  fit: 'cover',
  position: 'center',
  darkColors: '',
  lightColors: ''
}

export function colorsKey(base: Base): 'darkColors' | 'lightColors' {
  return base === 'dark' ? 'darkColors' : 'lightColors'
}

function themeRef(value: unknown): string {
  return typeof value === 'string' && THEME_REF_PATTERN.test(value) ? value : ''
}

export function themePath(base: Base): string {
  return `themes/backdrop-${base}.json`
}

function pick<T>(value: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.includes(value as T) ? (value as T) : fallback
}

export function normalizeSettings(raw: unknown): BackdropSettings {
  const source = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {}
  const opacity = typeof source.opacity === 'number' && Number.isFinite(source.opacity)
    ? Math.min(1, Math.max(0.05, source.opacity))
    : DEFAULT_SETTINGS.opacity
  return {
    enabled: typeof source.enabled === 'boolean' ? source.enabled : DEFAULT_SETTINGS.enabled,
    opacity: Math.round(opacity * 100) / 100,
    blur: pick(source.blur, BLUR_LEVELS as readonly number[], DEFAULT_SETTINGS.blur),
    fit: pick(source.fit, FITS, DEFAULT_SETTINGS.fit),
    position: pick(source.position, POSITIONS, DEFAULT_SETTINGS.position),
    darkColors: themeRef(source.darkColors),
    lightColors: themeRef(source.lightColors)
  }
}

export function readPalette(text: string, base: Base): Palette | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return null
  }
  if (typeof parsed !== 'object' || parsed === null) {
    return null
  }
  const theme = parsed as Record<string, unknown>
  if (theme.base !== base || typeof theme.tokens !== 'object' || theme.tokens === null) {
    return null
  }
  const tokens: Record<string, string> = {}
  for (const [key, value] of Object.entries(theme.tokens as Record<string, unknown>)) {
    if (/^--[a-z0-9-]{1,64}$/.test(key) && typeof value === 'string' && value.length <= 200) {
      tokens[key] = value
    }
  }
  if (!tokens['--background'] || !tokens['--foreground']) {
    return null
  }
  return Array.isArray(theme.tokenColors) ? { tokens, tokenColors: theme.tokenColors } : { tokens }
}

export function normalizeImage(raw: unknown): ImageRecord | null {
  if (typeof raw !== 'object' || raw === null) {
    return null
  }
  const record = raw as Record<string, unknown>
  const files = record.files
  if (
    typeof record.id !== 'string' ||
    !/^[a-z0-9]{6,32}$/.test(record.id) ||
    typeof record.name !== 'string' ||
    typeof record.width !== 'number' ||
    typeof record.height !== 'number' ||
    typeof files !== 'object' ||
    files === null
  ) {
    return null
  }
  const clean: Record<string, string> = {}
  for (const [level, path] of Object.entries(files as Record<string, unknown>)) {
    if (
      BLUR_LEVELS.includes(Number(level) as (typeof BLUR_LEVELS)[number]) &&
      typeof path === 'string' &&
      path.startsWith(`${STATE_DIR}/${record.id}-`) &&
      !path.includes('..')
    ) {
      clean[level] = path
    }
  }
  if (!clean['0']) {
    return null
  }
  return {
    id: record.id,
    name: record.name.slice(0, 200),
    width: record.width,
    height: record.height,
    files: clean,
    ...(typeof record.thumbnail === 'string' && record.thumbnail.startsWith(`${STATE_DIR}/`)
      ? { thumbnail: record.thumbnail }
      : {})
  }
}

export function imagePathFor(settings: BackdropSettings, image: ImageRecord | null): string | null {
  if (!settings.enabled) {
    return null
  }
  if (!image) {
    return DEFAULT_IMAGE
  }
  return image.files[String(settings.blur)] ?? image.files['0'] ?? DEFAULT_IMAGE
}

const TOKENS: Record<Base, Record<string, string>> = {
  dark: {
    '--background': '#0a0a0a',
    '--editor-surface': '#1e1e1e',
    '--foreground': '#f0f0f0',
    '--card': '#171717',
    '--card-foreground': '#f0f0f0',
    '--popover': '#171717',
    '--popover-foreground': '#f0f0f0',
    '--primary': '#e5e5e5',
    '--primary-foreground': '#171717',
    '--secondary': '#262626',
    '--secondary-foreground': '#f0f0f0',
    '--muted': '#262626',
    '--muted-foreground': '#acacac',
    '--accent': '#404040',
    '--accent-foreground': '#f0f0f0',
    '--border': '#1c1c1c',
    '--input': '#2f2f2f',
    '--ring': '#737373',
    '--sidebar': '#171717',
    '--sidebar-foreground': '#f0f0f0',
    '--sidebar-primary': '#1447e6',
    '--sidebar-primary-foreground': '#f0f0f0',
    '--sidebar-accent': '#262626',
    '--sidebar-accent-foreground': '#f0f0f0',
    '--sidebar-border': '#1c1c1c',
    '--sidebar-ring': '#525252',
    '--worktree-sidebar': '#2a2a2a',
    '--worktree-sidebar-foreground': '#f0f0f0',
    '--worktree-sidebar-accent': '#353535',
    '--worktree-sidebar-accent-foreground': '#f0f0f0',
    '--worktree-sidebar-border': '#1c1c1c',
    '--worktree-sidebar-ring': '#737373'
  },
  light: {
    '--background': '#ffffff',
    '--editor-surface': '#ffffff',
    '--foreground': '#0a0a0a',
    '--card': '#ffffff',
    '--card-foreground': '#0a0a0a',
    '--popover': '#ffffff',
    '--popover-foreground': '#0a0a0a',
    '--primary': '#171717',
    '--primary-foreground': '#fafafa',
    '--secondary': '#f5f5f5',
    '--secondary-foreground': '#171717',
    '--muted': '#f5f5f5',
    '--muted-foreground': '#696969',
    '--accent': '#f5f5f5',
    '--accent-foreground': '#171717',
    '--border': '#e5e5e5',
    '--input': '#e5e5e5',
    '--ring': '#a1a1a1',
    '--sidebar': '#fafafa',
    '--sidebar-foreground': '#0a0a0a',
    '--sidebar-primary': '#171717',
    '--sidebar-primary-foreground': '#fafafa',
    '--sidebar-accent': '#f5f5f5',
    '--sidebar-accent-foreground': '#171717',
    '--sidebar-border': '#e5e5e5',
    '--sidebar-ring': '#a1a1a1',
    '--worktree-sidebar': '#f5f5f5',
    '--worktree-sidebar-foreground': '#0a0a0a',
    '--worktree-sidebar-accent': '#eaeaea',
    '--worktree-sidebar-accent-foreground': '#171717',
    '--worktree-sidebar-border': '#e5e5e5',
    '--worktree-sidebar-ring': '#a1a1a1'
  }
}

function serializeTheme(
  base: Base,
  settings: BackdropSettings,
  path: string | null,
  palette: Palette | null
): string {
  const theme: Record<string, unknown> = {
    schemaVersion: 1,
    base,
    tokens: palette?.tokens ?? TOKENS[base]
  }
  if (palette?.tokenColors) {
    theme.tokenColors = palette.tokenColors
  }
  if (path) {
    theme.background = {
      path,
      opacity: settings.opacity,
      size: settings.fit,
      position: settings.position
    }
  }
  return `${JSON.stringify(theme, null, 2)}\n`
}

function fitsThemeLimit(text: string): boolean {
  return new TextEncoder().encode(text).length <= MAX_THEME_BYTES
}

export function themeFile(
  base: Base,
  settings: BackdropSettings,
  path: string | null,
  palette: Palette | null = null
): string {
  if (palette) {
    const full = serializeTheme(base, settings, path, palette)
    if (fitsThemeLimit(full)) {
      return full
    }
    const plain = serializeTheme(base, settings, path, { tokens: palette.tokens })
    if (fitsThemeLimit(plain)) {
      return plain
    }
  }
  return serializeTheme(base, settings, path, null)
}

export function isInstalledCopy(
  root: string,
  userDataPath: string | undefined,
  platform: string = process.platform
): boolean {
  const normalize = (value: string) => {
    const slashed = value.replace(/\\/g, '/').replace(/\/+$/, '')
    return platform === 'win32' || platform === 'darwin' ? slashed.toLowerCase() : slashed
  }
  const folder = normalize(root)
  const name = folder.slice(folder.lastIndexOf('/') + 1)
  if (/^[0-9a-f]{32}(?:[0-9a-f]{32})?$/.test(name)) {
    return true
  }
  if (!userDataPath) {
    return false
  }
  const installed = `${normalize(userDataPath)}/plugins/`
  return folder.startsWith(installed)
}
