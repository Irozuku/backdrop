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

let state: BackdropState | null = null
let busy = false

function setStatus(text: string, error = false): void {
  statusLine.textContent = text
  statusLine.classList.toggle('error', error)
}

function describeError(error: unknown): string {
  if (error && typeof error === 'object' && 'message' in error && typeof error.message === 'string') {
    return error.message
  }
  return String(error)
}

function segmented(container: HTMLElement, options: readonly (readonly [string, string])[], key: string): void {
  for (const [value, label] of options) {
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = label
    button.dataset.value = value
    button.setAttribute('role', 'radio')
    button.setAttribute('aria-checked', 'false')
    button.addEventListener('click', () => {
      void saveSetting(key, value)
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

function render(next: BackdropState): void {
  state = next
  const { settings, image, thumbnail, writable } = next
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

  caption.textContent = image
    ? `${image.name} · ${image.width}×${image.height}`
    : 'Built-in image'
  caption.title = caption.textContent

  enabledInput.checked = settings.enabled
  opacityInput.value = String(Math.round(settings.opacity * 100))
  opacityValue.textContent = `${Math.round(settings.opacity * 100)}%`
  blurSelect.value = String(settings.blur)
  selectSegment(fitGroup, settings.fit)
  positionSelect.value = settings.position

  chooseButton.disabled = busy || !writable
  resetButton.disabled = busy || !writable
  controls.classList.toggle('disabled', !writable)
  for (const control of controls.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>('input, select, button')) {
    control.disabled = !writable
  }
  readOnlyNotice.hidden = writable
  readOnlyNotice.textContent = writable
    ? ''
    : 'This copy of Backdrop was installed from a catalog or Git, and Orca keeps installed plugins read-only. It shows the built-in image. To use your own image and settings, clone the Backdrop repository and add the folder under Settings, Plugins, Development folders.'
  panel.setAttribute('aria-busy', String(busy))
}

async function saveSetting(key: string, value: string | number | boolean): Promise<void> {
  if (!state?.writable) {
    return
  }
  try {
    await orca.settings.set(key, value)
  } catch (error) {
    setStatus(`Could not save: ${describeError(error)}`, true)
  }
}

async function upload(file: File): Promise<void> {
  if (busy || !state?.writable) {
    return
  }
  busy = true
  if (state) {
    render(state)
  }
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
    setStatus(next.settings.enabled ? `Saved. ${REPAINT_HINT}` : 'Saved. Turn on Show the image to see it.')
  } catch (error) {
    busy = false
    if (state) {
      render(state)
    }
    setStatus(describeError(error), true)
  }
}

BLUR_LEVELS.forEach((level, index) => {
  blurSelect.append(new Option(BLUR_LABELS[index] ?? String(level), String(level)))
})
segmented(fitGroup, FITS, 'fit')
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
    render(await orca.plugin.request('backdrop.reset'))
    setStatus(`Back to the built-in image and default settings. ${REPAINT_HINT}`)
  } catch (error) {
    setStatus(describeError(error), true)
  }
})

enabledInput.addEventListener('change', () => {
  void saveSetting('enabled', enabledInput.checked)
})

opacityInput.addEventListener('input', () => {
  opacityValue.textContent = `${opacityInput.value}%`
  preview.style.setProperty('--veil-opacity', String(Number(opacityInput.value) / 100))
})

opacityInput.addEventListener('change', () => {
  void saveSetting('opacity', Number(opacityInput.value) / 100)
})

blurSelect.addEventListener('change', async () => {
  await saveSetting('blur', Number(blurSelect.value))
  if (!statusLine.classList.contains('error')) {
    setStatus(`Blur saved. ${REPAINT_HINT}`)
  }
})

positionSelect.addEventListener('change', () => {
  void saveSetting('position', positionSelect.value)
})

controls.addEventListener('submit', (event) => {
  event.preventDefault()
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

new ResizeObserver(() => {
  if (state) {
    render(state)
  }
}).observe(preview)

orca.plugin.on('state.changed', (next) => {
  if (!busy) {
    render(next)
  }
})

orca.plugin
  .request('state.get')
  .then((next) => {
    render(next)
  })
  .catch((error) => {
    setStatus(`Backdrop could not start: ${describeError(error)}`, true)
  })
