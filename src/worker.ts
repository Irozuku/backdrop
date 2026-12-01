import type { OrcaWorkerApi, JsonValue } from 'orca/worker'
import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { access, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  BASES,
  colorsKey,
  BLUR_LEVELS,
  DEFAULT_SETTINGS,
  MAX_IMAGE_BYTES,
  STATE_DIR,
  imagePathFor,
  isInstalledCopy,
  normalizeImage,
  normalizeSettings,
  themeFile,
  themePath,
  type BackdropSettings,
  type ImageRecord
} from './backdrop'
import { listInstalledThemes } from './installed-themes'
import type { BackdropState, UploadPart } from './protocol'

export type BackdropOptions = {
  root: string
  writable: boolean
  pluginsDir: string | null
  openPanel: () => Promise<boolean>
}

type Upload = {
  id: string
  name: string
  width: number
  height: number
  parts: Map<string, { type: string; bytes: Buffer; received: number }>
  startedAt: number
}

const IMAGE_KEY = 'image'
const CHUNK_SIZE = 45_000
const MAX_THUMBNAIL_BYTES = 96 * 1024
const UPLOAD_TTL_MS = 5 * 60 * 1000
const SETTINGS_SETTLE_MS = 300
const EXTENSIONS: Record<string, string> = {
  'image/webp': 'webp',
  'image/png': 'png',
  'image/jpeg': 'jpg'
}
const READ_ONLY_MESSAGE =
  'Backdrop is installed as a read-only copy, so it can only show its built-in image. To choose your own image, add a clone of the Backdrop repository under Settings > Plugins > Development folders.'

function fail(code: string, message: string): never {
  throw Object.assign(new Error(message), { code })
}

function matchesType(bytes: Buffer, type: string): boolean {
  if (type === 'image/webp') {
    return bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP'
  }
  if (type === 'image/png') {
    return bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  }
  if (type === 'image/jpeg') {
    return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
  }
  return false
}

function partLimit(part: string): number {
  return part === 'thumb' ? MAX_THUMBNAIL_BYTES : MAX_IMAGE_BYTES
}

function validParts(parts: unknown): parts is UploadPart[] {
  if (!Array.isArray(parts) || parts.length < 2 || parts.length > BLUR_LEVELS.length + 1) {
    return false
  }
  const names = new Set<string>()
  for (const entry of parts as unknown[]) {
    if (typeof entry !== 'object' || entry === null) {
      return false
    }
    const { part, type, size } = entry as Record<string, unknown>
    const known = part === 'thumb' || BLUR_LEVELS.some((level) => String(level) === part)
    if (
      typeof part !== 'string' ||
      !known ||
      names.has(part) ||
      typeof type !== 'string' ||
      !EXTENSIONS[type] ||
      typeof size !== 'number' ||
      !Number.isInteger(size) ||
      size < 12 ||
      size > partLimit(part)
    ) {
      return false
    }
    names.add(part)
  }
  return names.has('0') && names.has('thumb')
}

export function startBackdrop(orca: OrcaWorkerApi, options: BackdropOptions): { dispose(): void } {
  const { root, writable } = options
  let disposed = false
  let settleTimer: ReturnType<typeof setTimeout> | null = null
  const stateDir = join(root, ...STATE_DIR.split('/'))
  const uploads = new Map<string, Upload>()
  let queue: Promise<unknown> = Promise.resolve()
  let thumbnailCache: { path: string; url: string } | null = null

  async function loadImage(): Promise<ImageRecord | null> {
    const image = normalizeImage(await orca.storage.get(IMAGE_KEY))
    if (!image) {
      return null
    }
    try {
      await access(join(root, ...image.files['0'].split('/')))
      return image
    } catch {
      return null
    }
  }

  async function thumbnailFor(image: ImageRecord | null): Promise<string | null> {
    if (!image?.thumbnail) {
      return null
    }
    if (thumbnailCache?.path === image.thumbnail) {
      return thumbnailCache.url
    }
    try {
      const bytes = await readFile(join(root, ...image.thumbnail.split('/')))
      const type = Object.entries(EXTENSIONS).find(([, ext]) => image.thumbnail?.endsWith(`.${ext}`))?.[0] ?? 'image/webp'
      const url = `data:${type};base64,${bytes.toString('base64')}`
      thumbnailCache = { path: image.thumbnail, url }
      return url
    } catch {
      return null
    }
  }

  async function writeIfChanged(relativePath: string, content: string): Promise<void> {
    const target = join(root, ...relativePath.split('/'))
    const current = await readFile(target, 'utf8').catch(() => null)
    if (current === content) {
      return
    }
    await mkdir(stateDir, { recursive: true })
    const temporary = join(stateDir, `theme-${randomBytes(4).toString('hex')}.tmp`)
    await writeFile(temporary, content, 'utf8')
    await mkdir(dirname(target), { recursive: true })
    await rename(temporary, target)
  }

  async function updateStatusBar(settings: BackdropSettings): Promise<void> {
    if (!orca.host.has('statusBar.update')) {
      return
    }
    const tooltip = !writable
      ? 'Backdrop shows its built-in image. Open the Backdrop panel for details.'
      : settings.enabled
        ? 'Backdrop is on. Click to hide the background image.'
        : 'Backdrop is off. Click to show the background image.'
    try {
      await orca.host.call('statusBar.update', {
        id: 'backdrop',
        text: settings.enabled || !writable ? 'Backdrop' : 'Backdrop off',
        tone: settings.enabled && writable ? 'accent' : 'neutral',
        tooltip
      })
    } catch (error) {
      orca.log(`status bar update failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  async function syncNow(): Promise<BackdropState> {
    if (disposed) {
      fail('unavailable', 'Backdrop is stopping.')
    }
    const settings = normalizeSettings(await orca.settings.get())
    const image = await loadImage()
    const applied = imagePathFor(settings, image)
    const installed = await listInstalledThemes(options.pluginsDir)
    const paletteFor = (base: (typeof BASES)[number]) => {
      const ref = settings[colorsKey(base)]
      return ref ? (installed.find((theme) => theme.ref === ref && theme.base === base)?.palette ?? null) : null
    }
    if (writable) {
      for (const base of BASES) {
        await writeIfChanged(themePath(base), themeFile(base, settings, applied, paletteFor(base)))
      }
    }
    await updateStatusBar(settings)
    const choices = (base: (typeof BASES)[number]) =>
      installed.filter((theme) => theme.base === base).map(({ ref, label }) => ({ ref, label }))
    const state: BackdropState = {
      settings,
      image: image ? { name: image.name, width: image.width, height: image.height } : null,
      thumbnail: await thumbnailFor(image),
      applied: writable ? applied : null,
      writable,
      themes: { dark: choices('dark'), light: choices('light') },
      missingColors: BASES.filter((base) => settings[colorsKey(base)] !== '' && !paletteFor(base))
    }
    orca.panels.post('state.changed', state)
    return state
  }

  function sync(): Promise<BackdropState> {
    const next = queue.then(syncNow, syncNow)
    queue = next.catch((error) => {
      orca.log(`sync failed: ${error instanceof Error ? error.message : String(error)}`)
    })
    return next
  }

  async function removeImagesExcept(keepId: string | null): Promise<void> {
    const entries = await readdir(stateDir).catch(() => [] as string[])
    await Promise.all(
      entries
        .filter((entry) => !keepId || !entry.startsWith(`${keepId}-`))
        .filter((entry) => /^[a-z0-9]+-(?:\d+|thumb)\.(?:webp|png|jpg)$/.test(entry) || entry.endsWith('.tmp'))
        .map((entry) => rm(join(stateDir, entry), { force: true }))
    )
  }

  function requireWritable(): void {
    if (!writable) {
      fail('not_permitted', READ_ONLY_MESSAGE)
    }
  }

  function pruneUploads(): void {
    const now = Date.now()
    for (const [id, upload] of uploads) {
      if (now - upload.startedAt > UPLOAD_TTL_MS) {
        uploads.delete(id)
      }
    }
  }

  async function reset(): Promise<BackdropState> {
    requireWritable()
    await orca.storage.delete(IMAGE_KEY)
    await removeImagesExcept(null)
    thumbnailCache = null
    const current = normalizeSettings(await orca.settings.get())
    for (const key of Object.keys(DEFAULT_SETTINGS) as (keyof BackdropSettings)[]) {
      if (current[key] !== DEFAULT_SETTINGS[key]) {
        await orca.settings.set(key, DEFAULT_SETTINGS[key])
      }
    }
    return sync()
  }

  orca.panels.handle('state.get', () => sync())

  orca.panels.handle('backdrop.reset', () => reset())

  orca.panels.handle('settings.apply', async (input) => {
    requireWritable()
    if (typeof input !== 'object' || input === null || Array.isArray(input)) {
      fail('invalid_params', 'Settings must be an object.')
    }
    const current = normalizeSettings(await orca.settings.get())
    const next = normalizeSettings({ ...current, ...input })
    for (const key of Object.keys(next) as (keyof BackdropSettings)[]) {
      if (next[key] !== current[key]) {
        await orca.settings.set(key, next[key])
      }
    }
    return sync()
  })

  orca.panels.handle('upload.begin', (input) => {
    requireWritable()
    pruneUploads()
    const { name, width, height, parts } = (input ?? {}) as Record<string, unknown>
    if (
      typeof name !== 'string' ||
      typeof width !== 'number' ||
      typeof height !== 'number' ||
      !Number.isInteger(width) ||
      !Number.isInteger(height) ||
      width < 640 ||
      height < 360 ||
      width > 4096 ||
      height > 4096 ||
      !validParts(parts)
    ) {
      fail('invalid_params', 'The image upload was malformed.')
    }
    const id = randomBytes(6).toString('hex')
    uploads.set(id, {
      id,
      name: name.slice(0, 200),
      width,
      height,
      parts: new Map(
        parts.map(({ part, type, size }) => [part, { type, bytes: Buffer.alloc(size), received: 0 }])
      ),
      startedAt: Date.now()
    })
    return { uploadId: id, chunkSize: CHUNK_SIZE }
  })

  orca.panels.handle('upload.chunk', (input) => {
    const { uploadId, part, offset, data } = (input ?? {}) as Record<string, unknown>
    const upload = typeof uploadId === 'string' ? uploads.get(uploadId) : undefined
    const target = typeof part === 'string' ? upload?.parts.get(part) : undefined
    if (!upload || !target || typeof offset !== 'number' || typeof data !== 'string') {
      fail('invalid_params', 'Unknown upload or part.')
    }
    const chunk = Buffer.from(data, 'base64')
    if (offset !== target.received || offset + chunk.length > target.bytes.length) {
      fail('invalid_params', 'Upload chunk out of order.')
    }
    chunk.copy(target.bytes, offset)
    target.received += chunk.length
    return { received: target.received }
  })

  orca.panels.handle('upload.commit', async (input) => {
    requireWritable()
    const { uploadId } = (input ?? {}) as Record<string, unknown>
    const upload = typeof uploadId === 'string' ? uploads.get(uploadId) : undefined
    if (!upload) {
      fail('invalid_params', 'Unknown upload.')
    }
    uploads.delete(upload.id)
    for (const [part, entry] of upload.parts) {
      if (entry.received !== entry.bytes.length || !matchesType(entry.bytes, entry.type)) {
        fail('invalid_params', `Image part ${part} is incomplete or not a ${entry.type} file.`)
      }
    }
    await mkdir(stateDir, { recursive: true })
    const files: Record<string, string> = {}
    let thumbnail: string | undefined
    for (const [part, entry] of upload.parts) {
      const fileName = `${upload.id}-${part}.${EXTENSIONS[entry.type]}`
      const temporary = join(stateDir, `${fileName}.tmp`)
      await writeFile(temporary, entry.bytes)
      await rename(temporary, join(stateDir, fileName))
      if (part === 'thumb') {
        thumbnail = `${STATE_DIR}/${fileName}`
      } else {
        files[part] = `${STATE_DIR}/${fileName}`
      }
    }
    const record: ImageRecord = {
      id: upload.id,
      name: upload.name,
      width: upload.width,
      height: upload.height,
      files,
      ...(thumbnail ? { thumbnail } : {})
    }
    await orca.storage.set(IMAGE_KEY, record as unknown as JsonValue)
    await removeImagesExcept(upload.id)
    return sync()
  })

  orca.commands.register('choose-image', async () => {
    if (!writable) {
      return READ_ONLY_MESSAGE
    }
    const opened = await options.openPanel()
    return opened
      ? 'Press Choose image in the Backdrop panel to pick a PNG, JPEG or WebP file.'
      : 'Open the Backdrop panel (layers icon in the right sidebar) and press Choose image.'
  })

  orca.commands.register('toggle', async () => {
    if (!writable) {
      return READ_ONLY_MESSAGE
    }
    const settings = normalizeSettings(await orca.settings.get())
    await orca.settings.set('enabled', !settings.enabled)
    const state = await sync()
    return state.settings.enabled ? 'Backdrop image on.' : 'Backdrop image off.'
  })

  orca.commands.register('reset', async () => {
    if (!writable) {
      return READ_ONLY_MESSAGE
    }
    await reset()
    return 'Backdrop reset to its built-in image and default settings. Press Ctrl+Shift+R (Force Reload) once so Orca repaints it.'
  })

  orca.settings.onDidChange(() => {
    if (settleTimer) {
      clearTimeout(settleTimer)
    }
    settleTimer = setTimeout(() => {
      settleTimer = null
      void sync()
    }, SETTINGS_SETTLE_MS)
  })

  void sync()

  return {
    dispose() {
      disposed = true
      if (settleTimer) {
        clearTimeout(settleTimer)
        settleTimer = null
      }
    }
  }
}

function pluginRoot(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), '..')
}

async function pluginKey(root: string): Promise<string> {
  const manifest = JSON.parse(await readFile(join(root, 'orca-plugin.json'), 'utf8')) as {
    id: string
    publisher?: string
  }
  return `${manifest.publisher ?? 'local'}.${manifest.id}`
}

function openPanelWithCli(root: string): () => Promise<boolean> {
  return async () => {
    const key = await pluginKey(root).catch(() => null)
    if (!key || !/^[a-z0-9-]+\.[a-z0-9-]+$/i.test(key)) {
      return false
    }
    return new Promise((done) => {
      execFile(
        process.platform === 'win32' ? 'orca.exe' : 'orca',
        ['plugin', 'open', key, '--panel', 'backdrop', '--json'],
        { timeout: 15_000, windowsHide: true },
        (error) => done(!error)
      )
    })
  }
}

let running: { dispose(): void } | null = null

export default function activate(orca: OrcaWorkerApi): void {
  const root = pluginRoot()
  running = startBackdrop(orca, {
    root,
    writable: !isInstalledCopy(root, process.env.ORCA_USER_DATA_PATH),
    pluginsDir: process.env.ORCA_USER_DATA_PATH ? join(process.env.ORCA_USER_DATA_PATH, 'plugins') : null,
    openPanel: openPanelWithCli(root)
  })
}

export function deactivate(): void {
  running?.dispose()
  running = null
}
