import type { BackdropSettings } from '../src/backdrop'
import type { BackdropState } from '../src/protocol'
import { BLUR_LEVELS, renderAll, toBase64 } from './render'

const BLUR_LABELS = ['None', 'Soft', 'Medium', 'Strong', 'Heavy']
const FITS = [
  ['cover', 'Cover'],
  ['contain', 'Contain'],
  ['tile', 'Tile']
] as const
const POSITIONS = [
  ['center', 'Center'],
  ['top', 'Top'],
  ['bottom', 'Bottom'],
  ['left', 'Left'],
  ['right', 'Right']
] as const
const DEFAULT_IMAGE_URL = new URL('../images/default.webp', document.baseURI).href
const DEFAULT_IMAGE_SIZE = { width: 2560, height: 1600 }
const RELOAD_KEYS = /Mac/i.test(navigator.platform) ? 'Cmd+Shift+R' : 'Ctrl+Shift+R'
const REPAINT_HINT = `Press ${RELOAD_KEYS} (Force Reload) once so Orca repaints the new image.`
const STATE_KEY = 'backdrop.state'
const DRAFT_KEY = 'backdrop.draft'
const STATUS_KEY = 'backdrop.status'
const SCROLL_KEY = 'backdrop.scroll'
const STATUS_TTL_MS = 30_000

type StorageKind = 'localStorage' | 'sessionStorage'

function storageArea(kind: StorageKind): Storage | null {
  try {
    return window[kind]
  } catch {
    return null
  }
}

function readStored<T>(kind: StorageKind, key: string): T | null {
  try {
    const raw = storageArea(kind)?.getItem(key)
    return raw ? (JSON.parse(raw) as T) : null
  } catch {
    return null
  }
}

function writeStored(kind: StorageKind, key: string, value: unknown): void {
  try {
    if (value === null) {
      storageArea(kind)?.removeItem(key)
    } else {
      storageArea(kind)?.setItem(key, JSON.stringify(value))
    }
  } catch {
    return
  }
}

function element<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id)
  if (!found) {
    throw new Error(`missing #${id}`)
  }
  return found as T
}

const panel = element<HTMLElement>('panel')
const preview = element<HTMLElement>('preview')
const previewImage = element<HTMLElement>('preview-image')
const caption = element<HTMLElement>('caption')
const chooseButton = element<HTMLButtonElement>('choose')
const resetButton = element<HTMLButtonElement>('reset')
const fileInput = element<HTMLInputElement>('file')
const statusLine = element<HTMLElement>('status')
const readOnlyNotice = element<HTMLElement>('readonly')
const controls = element<HTMLFormElement>('controls')
const enabledInput = element<HTMLInputElement>('enabled')
const opacityInput = element<HTMLInputElement>('opacity')
const opacityValue = element<HTMLOutputElement>('opacity-value')
const blurSelect = element<HTMLSelectElement>('blur')
const fitGroup = element<HTMLElement>('fit')
const positionSelect = element<HTMLSelectElement>('position')
const colorSelects = {
  dark: element<HTMLSelectElement>('dark-colors'),
  light: element<HTMLSelectElement>('light-colors')
}
const colorsNote = element<HTMLElement>('colors-note')
const COLORS_NOTE = colorsNote.textContent ?? ''
const pendingBar = element<HTMLElement>('pending')
const pendingText = element<HTMLElement>('pending-text')
const applyButton = element<HTMLButtonElement>('apply')
const revertButton = element<HTMLButtonElement>('revert')

let state: BackdropState | null = null
let draft: BackdropSettings | null = null
let busy = false

function sameSettings(left: BackdropSettings, right: BackdropSettings): boolean {
  return (Object.keys(left) as (keyof BackdropSettings)[]).every((key) => left[key] === right[key])
}

function setStatus(text: string, error = false): void {
  statusLine.textContent = text
  statusLine.classList.toggle('error', error)
  writeStored('sessionStorage', STATUS_KEY, text ? { text, error, at: Date.now() } : null)
}

function describeError(error: unknown): string {
  if (error && typeof error === 'object' && 'message' in error && typeof error.message === 'string') {
    return error.message
  }
  return String(error)
}

function setDraft(next: BackdropSettings | null): void {
  draft = next && state && !sameSettings(next, state.settings) ? next : null
  writeStored('sessionStorage', DRAFT_KEY, draft)
}

function stage<K extends keyof BackdropSettings>(key: K, value: BackdropSettings[K]): void {
  if (!state?.writable) {
    return
  }
  setDraft({ ...(draft ?? state.settings), [key]: value })
  paint()
}

function segmented(container: HTMLElement, options: readonly (readonly [string, string])[]): void {
  for (const [value, label] of options) {
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = label
    button.dataset.value = value
    button.setAttribute('role', 'radio')
    button.setAttribute('aria-checked', 'false')
    button.addEventListener('click', () => {
      stage('fit', value as BackdropSettings['fit'])
    })
    container.append(button)
  }
}

function selectSegment(container: HTMLElement, value: string): void {
  for (const button of container.querySelectorAll<HTMLButtonElement>('button')) {
    const checked = button.dataset.value === value
    button.setAttribute('aria-checked', String(checked))
    button.tabIndex = checked ? 0 : -1
  }
}

function sizeFor(fit: string, width: number): string {
  if (fit === 'tile') {
    return `${Math.max(24, Math.round((width * preview.clientWidth) / 1920))}px auto`
  }
  return fit
}

function fillColors(base: 'dark' | 'light', current: string): void {
  const select = colorSelects[base]
  const choices = state?.themes?.[base] ?? []
  const options: [string, string][] = [['', 'Orca default'], ...choices.map(({ ref, label }): [string, string] => [ref, label])]
  if (current && !choices.some(({ ref }) => ref === current)) {
    options.push([current, `Not installed: ${current}`])
  }
  const signature = JSON.stringify(options)
  if (select.dataset.signature !== signature) {
    select.replaceChildren(...options.map(([value, label]) => new Option(label, value)))
    select.dataset.signature = signature
  }
  select.value = current
}

function paint(): void {
  if (!state) {
    return
  }
  const { image, thumbnail, writable } = state
  const settings = draft ?? state.settings
  const source = thumbnail ?? DEFAULT_IMAGE_URL
  const imageSize = image ?? DEFAULT_IMAGE_SIZE
  previewImage.style.backgroundImage = `url(${JSON.stringify(source)})`
  previewImage.style.backgroundSize = sizeFor(settings.fit, imageSize.width)
  previewImage.style.backgroundRepeat = settings.fit === 'tile' ? 'repeat' : 'no-repeat'
  previewImage.style.backgroundPosition = settings.position
  const blur = (settings.blur * preview.clientWidth) / 1920
  preview.style.setProperty('--preview-blur', `${blur.toFixed(2)}px`)
  preview.style.setProperty('--veil-opacity', String(settings.opacity))
  preview.classList.toggle('off', !settings.enabled)

  caption.textContent = image ? `${image.name} · ${image.width}×${image.height}` : 'Built-in image'
  caption.title = caption.textContent

  enabledInput.checked = settings.enabled
  opacityInput.value = String(Math.round(settings.opacity * 100))
  opacityValue.textContent = `${Math.round(settings.opacity * 100)}%`
  blurSelect.value = String(settings.blur)
  selectSegment(fitGroup, settings.fit)
  positionSelect.value = settings.position
  fillColors('dark', settings.darkColors ?? '')
  fillColors('light', settings.lightColors ?? '')
  const missing = state.missingColors ?? []
  colorsNote.classList.toggle('warning', missing.length > 0)
  colorsNote.textContent = missing.length
    ? `The ${missing.join(' and ')} theme you picked is not installed, so Backdrop uses Orca's default colors there.`
    : COLORS_NOTE

  chooseButton.disabled = busy || !writable
  resetButton.disabled = busy || !writable
  controls.classList.toggle('disabled', !writable)
  for (const control of controls.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>(
    'input, select, .segmented button'
  )) {
    control.disabled = !writable || busy
  }
  pendingBar.hidden = !writable
  pendingBar.classList.toggle('dirty', draft !== null)
  pendingText.textContent = draft ? 'Changes not applied yet' : 'No changes to apply'
  applyButton.disabled = busy || draft === null
  revertButton.disabled = busy || draft === null
  readOnlyNotice.hidden = writable
  readOnlyNotice.textContent = writable
    ? ''
    : 'This copy of Backdrop was installed from a catalog or Git, and Orca keeps installed plugins read-only. It shows the built-in image. To use your own image and settings, clone the Backdrop repository and add the folder under Settings, Plugins, Development folders.'
  panel.setAttribute('aria-busy', String(busy))
  panel.classList.add('ready')
}

function render(next: BackdropState): void {
  state = next
  setDraft(draft)
  writeStored('localStorage', STATE_KEY, next)
  paint()
}

async function apply(): Promise<void> {
  if (busy || !draft || !state?.writable) {
    return
  }
  const pending = draft
  const blurChanged = pending.blur !== state.settings.blur
  busy = true
  paint()
  try {
    const next = await orca.plugin.request('settings.apply', pending)
    busy = false
    setDraft(null)
    render(next)
    setStatus(blurChanged && next.settings.enabled ? `Applied. ${REPAINT_HINT}` : 'Applied.')
  } catch (error) {
    busy = false
    paint()
    setStatus(`Could not apply: ${describeError(error)}`, true)
  }
}

async function upload(file: File): Promise<void> {
  if (busy || !state?.writable) {
    return
  }
  busy = true
  paint()
  setStatus('Reading the image…')
  try {
    const bitmap = await createImageBitmap(file).catch(() => {
      throw new Error('This file is not an image Orca can read. Try a PNG, JPEG or WebP file.')
    })
    const { size, parts } = await renderAll(bitmap, (done, total) => {
      setStatus(`Preparing the image (${done} of ${total})…`)
    })
    bitmap.close()
    const begin = await orca.plugin.request('upload.begin', {
      name: file.name || 'Pasted image',
      width: size.width,
      height: size.height,
      parts: parts.map(({ part, blob }) => ({ part, type: blob.type, size: blob.size }))
    })
    const totalBytes = parts.reduce((sum, { blob }) => sum + blob.size, 0)
    let sent = 0
    for (const { part, blob } of parts) {
      const bytes = new Uint8Array(await blob.arrayBuffer())
      for (let offset = 0; offset < bytes.length; offset += begin.chunkSize) {
        const chunk = bytes.subarray(offset, offset + begin.chunkSize)
        await orca.plugin.request('upload.chunk', {
          uploadId: begin.uploadId,
          part,
          offset,
          data: toBase64(chunk)
        })
        sent += chunk.length
        setStatus(`Saving (${Math.round((sent / totalBytes) * 100)}%)…`)
      }
    }
    const next = await orca.plugin.request('upload.commit', { uploadId: begin.uploadId }, { timeoutMs: 60_000 })
    busy = false
    render(next)
    setStatus(next.settings.enabled ? `Saved. ${REPAINT_HINT}` : 'Saved. Turn on Show the image and press Apply to see it.')
  } catch (error) {
    busy = false
    paint()
    setStatus(describeError(error), true)
  }
}

BLUR_LEVELS.forEach((level, index) => {
  blurSelect.append(new Option(BLUR_LABELS[index] ?? String(level), String(level)))
})
segmented(fitGroup, FITS)
for (const [value, label] of POSITIONS) {
  positionSelect.append(new Option(label, value))
}

chooseButton.addEventListener('click', () => {
  fileInput.value = ''
  fileInput.click()
})

fileInput.addEventListener('change', () => {
  const file = fileInput.files?.[0]
  if (file) {
    void upload(file)
  }
})

resetButton.addEventListener('click', async () => {
  if (busy) {
    return
  }
  try {
    setDraft(null)
    render(await orca.plugin.request('backdrop.reset'))
    setStatus(`Back to the built-in image and default settings. ${REPAINT_HINT}`)
  } catch (error) {
    setStatus(describeError(error), true)
  }
})

enabledInput.addEventListener('change', () => {
  stage('enabled', enabledInput.checked)
})

opacityInput.addEventListener('input', () => {
  stage('opacity', Number(opacityInput.value) / 100)
})

blurSelect.addEventListener('change', () => {
  stage('blur', Number(blurSelect.value))
})

positionSelect.addEventListener('change', () => {
  stage('position', positionSelect.value as BackdropSettings['position'])
})

colorSelects.dark.addEventListener('change', () => {
  stage('darkColors', colorSelects.dark.value)
})

colorSelects.light.addEventListener('change', () => {
  stage('lightColors', colorSelects.light.value)
})

revertButton.addEventListener('click', () => {
  setDraft(null)
  paint()
  setStatus('')
})

controls.addEventListener('submit', (event) => {
  event.preventDefault()
  void apply()
})

for (const type of ['dragenter', 'dragover'] as const) {
  panel.addEventListener(type, (event) => {
    if (state?.writable && event.dataTransfer?.types.includes('Files')) {
      event.preventDefault()
      panel.classList.add('dragging')
    }
  })
}

panel.addEventListener('dragleave', (event) => {
  if (event.relatedTarget === null || !panel.contains(event.relatedTarget as Node)) {
    panel.classList.remove('dragging')
  }
})

panel.addEventListener('drop', (event) => {
  event.preventDefault()
  panel.classList.remove('dragging')
  const file = event.dataTransfer?.files[0]
  if (file) {
    void upload(file)
  }
})

new ResizeObserver(() => paint()).observe(preview)

let scrollFrame = 0
window.addEventListener('scroll', () => {
  cancelAnimationFrame(scrollFrame)
  scrollFrame = requestAnimationFrame(() => writeStored('sessionStorage', SCROLL_KEY, window.scrollY))
})

const cached = readStored<BackdropState>('localStorage', STATE_KEY)
if (cached?.settings) {
  state = cached
  draft = readStored<BackdropSettings>('sessionStorage', DRAFT_KEY)
  render(cached)
}
const savedStatus = readStored<{ text: string; error: boolean; at: number }>('sessionStorage', STATUS_KEY)
if (savedStatus && Date.now() - savedStatus.at < STATUS_TTL_MS) {
  statusLine.textContent = savedStatus.text
  statusLine.classList.toggle('error', savedStatus.error)
}
const savedScroll = readStored<number>('sessionStorage', SCROLL_KEY)
if (typeof savedScroll === 'number' && savedScroll > 0) {
  window.scrollTo(0, savedScroll)
}
setTimeout(() => panel.classList.add('ready'), 1500)

// Orca turns on reduced visual effects, and drops the theme background, whenever the OS asks for reduced transparency.
const transparencyOff = matchMedia('(prefers-reduced-transparency: reduce)')
const showTransparencyNotice = (): void => {
  element<HTMLElement>('transparency-off').hidden = !transparencyOff.matches
}
showTransparencyNotice()
transparencyOff.addEventListener('change', showTransparencyNotice)

orca.plugin.on('state.changed', (next) => {
  if (!busy) {
    render(next)
  }
})

orca.plugin
  .request('state.get')
  .then((next) => {
    if (!draft) {
      draft = readStored<BackdropSettings>('sessionStorage', DRAFT_KEY)
    }
    render(next)
  })
  .catch((error) => {
    panel.classList.add('ready')
    setStatus(`Backdrop could not start: ${describeError(error)}`, true)
  })
