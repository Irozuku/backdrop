export const BLUR_LEVELS = [0, 4, 12, 24, 48] as const
export const MAX_BYTES = 2048 * 1024 - 16 * 1024
export const MIN_WIDTH = 640
export const MIN_HEIGHT = 360
export const MAX_SIDE = 4096
export const TARGET_SIDE = 2560
export const THUMB_WIDTH = 480
export const THUMB_MAX_BYTES = 90 * 1024
const QUALITIES = [0.9, 0.82, 0.74, 0.66, 0.58, 0.5]

export type Size = { width: number; height: number }
export type RenderedPart = { part: string; blob: Blob }

export function targetSize(width: number, height: number, longest = TARGET_SIDE): Size {
  if (!(width > 0) || !(height > 0)) {
    throw new Error('This file has no pixels to show.')
  }
  const scale = Math.max(Math.min(1, longest / Math.max(width, height)), MIN_WIDTH / width, MIN_HEIGHT / height)
  const size = { width: Math.round(width * scale), height: Math.round(height * scale) }
  if (size.width > MAX_SIDE || size.height > MAX_SIDE) {
    throw new Error('This image is too narrow or too tall to use as a background.')
  }
  return size
}

export function shrink(size: Size, factor: number): Size | null {
  const scale = Math.max(factor, MIN_WIDTH / size.width, MIN_HEIGHT / size.height)
  if (scale >= 1) {
    return null
  }
  return { width: Math.round(size.width * scale), height: Math.round(size.height * scale) }
}

export function blurRadius(level: number, width: number): number {
  return (level * width) / 1920
}

function draw(source: ImageBitmap, size: Size, radius: number): OffscreenCanvas {
  const canvas = new OffscreenCanvas(size.width, size.height)
  const context = canvas.getContext('2d')
  if (!context) {
    throw new Error('Could not prepare the image.')
  }
  context.imageSmoothingEnabled = true
  context.imageSmoothingQuality = 'high'
  if (radius > 0) {
    const pad = Math.ceil(radius * 2)
    context.filter = `blur(${radius}px)`
    context.drawImage(source, -pad, -pad, size.width + pad * 2, size.height + pad * 2)
  } else {
    context.drawImage(source, 0, 0, size.width, size.height)
  }
  return canvas
}

async function encode(canvas: OffscreenCanvas, limit: number): Promise<Blob | null> {
  for (const quality of QUALITIES) {
    const blob = await canvas.convertToBlob({ type: 'image/webp', quality })
    if (blob.type !== 'image/webp') {
      const jpeg = await canvas.convertToBlob({ type: 'image/jpeg', quality })
      if (jpeg.size <= limit) {
        return jpeg
      }
      continue
    }
    if (blob.size <= limit) {
      return blob
    }
  }
  return null
}

export async function renderVariant(source: ImageBitmap, full: Size, level: number): Promise<Blob> {
  let size = level >= 24 ? (shrink(full, 0.5) ?? full) : full
  for (;;) {
    const blob = await encode(draw(source, size, blurRadius(level, size.width)), MAX_BYTES)
    if (blob) {
      return blob
    }
    const smaller = shrink(size, 0.8)
    if (!smaller) {
      throw new Error('This image could not be made small enough for Orca (2 MB).')
    }
    size = smaller
  }
}

export async function renderThumbnail(source: ImageBitmap): Promise<Blob> {
  const scale = Math.min(1, THUMB_WIDTH / source.width, (THUMB_WIDTH * 2) / source.height)
  const canvas = new OffscreenCanvas(
    Math.max(1, Math.round(source.width * scale)),
    Math.max(1, Math.round(source.height * scale))
  )
  const context = canvas.getContext('2d')
  if (!context) {
    throw new Error('Could not prepare the preview.')
  }
  context.imageSmoothingQuality = 'high'
  context.drawImage(source, 0, 0, canvas.width, canvas.height)
  const blob = await encode(canvas, THUMB_MAX_BYTES)
  if (!blob) {
    throw new Error('Could not prepare the preview.')
  }
  return blob
}

export async function renderAll(source: ImageBitmap, onProgress: (done: number, total: number) => void): Promise<{ size: Size; parts: RenderedPart[] }> {
  const size = targetSize(source.width, source.height)
  const parts: RenderedPart[] = []
  const total = BLUR_LEVELS.length + 1
  for (const level of BLUR_LEVELS) {
    parts.push({ part: String(level), blob: await renderVariant(source, size, level) })
    onProgress(parts.length, total)
  }
  parts.push({ part: 'thumb', blob: await renderThumbnail(source) })
  onProgress(total, total)
  return { size, parts }
}

export function toBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000))
  }
  return btoa(binary)
}
