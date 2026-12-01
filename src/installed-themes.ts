import { readFile, readdir } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { MAX_THEME_BYTES, THEME_REF_PATTERN, readPalette, type Base, type Palette, type ThemeChoice } from './backdrop'

export type InstalledTheme = ThemeChoice & { base: Base; palette: Palette }

const PLUGIN_KEY = /^[a-z0-9][a-z0-9-]*\.[a-z0-9][a-z0-9-]*$/
const CONTENT_HASH = /^[0-9a-f]{32}(?:[0-9a-f]{32})?$/
const MAX_MANIFEST_BYTES = 256 * 1024
const MAX_THEMES = 400

async function readLimited(file: string, limit: number): Promise<string | null> {
  try {
    const bytes = await readFile(file)
    return bytes.length <= limit ? bytes.toString('utf8') : null
  } catch {
    return null
  }
}

function parseJson(text: string | null): Record<string, unknown> | null {
  if (!text) {
    return null
  }
  try {
    const value: unknown = JSON.parse(text)
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null
  } catch {
    return null
  }
}

function inside(root: string, file: string): boolean {
  const base = resolve(root)
  return resolve(file).startsWith(base + sep)
}

async function themesOf(pluginsDir: string, key: string): Promise<InstalledTheme[]> {
  const pointer = (await readLimited(join(pluginsDir, key, 'current'), 256))?.trim() ?? ''
  if (!CONTENT_HASH.test(pointer)) {
    return []
  }
  const root = join(pluginsDir, key, pointer)
  const manifest = parseJson(await readLimited(join(root, 'orca-plugin.json'), MAX_MANIFEST_BYTES))
  const contributes = manifest?.contributes as Record<string, unknown> | undefined
  const themes = Array.isArray(contributes?.themes) ? (contributes.themes as unknown[]) : []
  const pluginName = typeof manifest?.name === 'string' ? manifest.name : key
  const found: InstalledTheme[] = []
  for (const entry of themes.slice(0, 64)) {
    const theme = typeof entry === 'object' && entry !== null ? (entry as Record<string, unknown>) : {}
    if (typeof theme.id !== 'string' || typeof theme.title !== 'string' || typeof theme.path !== 'string') {
      continue
    }
    const ref = `${key}/${theme.id}`
    const file = join(root, ...theme.path.split(/[\\/]/))
    if (!THEME_REF_PATTERN.test(ref) || !inside(root, file)) {
      continue
    }
    const text = await readLimited(file, MAX_THEME_BYTES)
    const base = parseJson(text)?.base
    if (!text || (base !== 'dark' && base !== 'light')) {
      continue
    }
    const palette = readPalette(text, base)
    if (palette) {
      found.push({ ref, label: `${theme.title.slice(0, 80)} (${pluginName.slice(0, 60)})`, base, palette })
    }
  }
  return found
}

export async function listInstalledThemes(pluginsDir: string | null, ownKey?: string): Promise<InstalledTheme[]> {
  if (!pluginsDir) {
    return []
  }
  let keys: string[]
  try {
    keys = (await readdir(pluginsDir, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory() && PLUGIN_KEY.test(entry.name) && entry.name !== ownKey)
      .map((entry) => entry.name)
  } catch {
    return []
  }
  const themes = (await Promise.all(keys.map((key) => themesOf(pluginsDir, key)))).flat().slice(0, MAX_THEMES)
  const counts = new Map<string, number>()
  for (const theme of themes) {
    counts.set(theme.label, (counts.get(theme.label) ?? 0) + 1)
  }
  return themes
    .map((theme) =>
      (counts.get(theme.label) ?? 0) > 1 ? { ...theme, label: `${theme.label} · ${theme.ref.split('.')[0]}` } : theme
    )
    .sort((left, right) => left.label.localeCompare(right.label))
}
