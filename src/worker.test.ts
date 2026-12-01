import { assert, mockHost, mountWorker, test } from 'orca/testing'
import type { OrcaWorkerApi } from 'orca/worker'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startBackdrop } from './worker'
import type { BackdropState } from './protocol'

const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(40, 7)])

const NIGHT = {
  schemaVersion: 1,
  base: 'dark',
  tokens: { '--background': '#1a1b26', '--foreground': '#c0caf5', '--primary': '#7aa2f7' },
  tokenColors: [{ scope: 'comment', settings: { foreground: '#565f89' } }]
}

async function makePluginsDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'backdrop-plugins-'))
  const hash = 'a'.repeat(64)
  const root = join(dir, 'vale-c.tokyonight', hash)
  await mkdir(join(root, 'themes'), { recursive: true })
  await writeFile(join(dir, 'vale-c.tokyonight', 'current'), hash)
  await writeFile(
    join(root, 'orca-plugin.json'),
    JSON.stringify({
      name: 'Tokyo Night for Orca',
      contributes: {
        themes: [
          { id: 'night', title: 'Tokyo Night', path: 'themes/night.json' },
          { id: 'escape', title: 'Escape', path: '../../outside.json' }
        ]
      }
    })
  )
  await writeFile(join(root, 'themes', 'night.json'), JSON.stringify(NIGHT))
  await writeFile(join(dir, 'outside.json'), JSON.stringify(NIGHT))
  return dir
}

async function setup(writable = true, pluginsDir: string | null = null) {
  const root = await mkdtemp(join(tmpdir(), 'backdrop-test-'))
  const host = mockHost({ settings: {} })
  let opened = 0
  let running: { dispose(): void } | null = null
  const worker = await mountWorker(
    {
      default: (orca: OrcaWorkerApi) => {
        running = startBackdrop(orca, {
          root,
          writable,
          pluginsDir,
          openPanel: async () => {
            opened += 1
            return true
          }
        })
      },
      deactivate: () => running?.dispose()
    },
    { host }
  )
  const theme = async (base: 'dark' | 'light') =>
    JSON.parse(await readFile(join(root, 'themes', `backdrop-${base}.json`), 'utf8'))
  const done = async () => {
    await worker.deactivate()
    await rm(root, { recursive: true, force: true })
  }
  return { root, host, worker, theme, done, opened: () => opened }
}

async function uploadImage(worker: Awaited<ReturnType<typeof setup>>['worker']): Promise<BackdropState> {
  const parts = ['0', '12', 'thumb'].map((part) => ({ part, type: 'image/webp', size: WEBP.length }))
  const { uploadId, chunkSize } = (await worker.request('upload.begin', {
    name: 'dusk.jpg',
    width: 2560,
    height: 1600,
    parts
  })) as { uploadId: string; chunkSize: number }
  assert.ok(chunkSize > 0)
  for (const { part } of parts) {
    await worker.request('upload.chunk', { uploadId, part, offset: 0, data: WEBP.toString('base64') })
  }
  return (await worker.request('upload.commit', { uploadId })) as BackdropState
}

test('writes both themes with the built-in image on start', async () => {
  const { worker, theme, done } = await setup()
  const state = (await worker.request('state.get')) as BackdropState
  assert.equal(state.applied, 'images/default.webp')
  assert.equal(state.writable, true)
  assert.equal((await theme('dark')).background.path, 'images/default.webp')
  assert.equal((await theme('light')).base, 'light')
  await done()
})

test('stores an uploaded image and replaces the previous one', async () => {
  const { root, worker, theme, done } = await setup()
  const state = await uploadImage(worker)
  assert.deepEqual(state.image, { name: 'dusk.jpg', width: 2560, height: 1600 })
  assert.ok(state.thumbnail?.startsWith('data:image/webp;base64,'))
  const sharp = (await theme('dark')).background.path as string
  assert.match(sharp, /^\.orca\/backdrop\/[a-f0-9]+-0\.webp$/)

  const files = await readdir(join(root, '.orca', 'backdrop'))
  assert.equal(files.filter((name) => name.endsWith('.webp')).length, 3)

  const second = await uploadImage(worker)
  assert.notEqual(second.applied, sharp)
  const remaining = await readdir(join(root, '.orca', 'backdrop'))
  assert.equal(remaining.filter((name) => name.endsWith('.webp')).length, 3)
  await done()
})

test('toggle removes the image from both themes and brings it back', async () => {
  const { worker, theme, done } = await setup()
  await worker.request('state.get')
  assert.equal(await worker.command('toggle'), 'Backdrop image off.')
  assert.equal((await theme('dark')).background, undefined)
  assert.equal((await theme('light')).background, undefined)
  assert.equal(await worker.command('toggle'), 'Backdrop image on.')
  assert.equal((await theme('light')).background.path, 'images/default.webp')
  await done()
})

test('reset forgets the image and the settings', async () => {
  const { root, host, worker, theme, done } = await setup()
  await uploadImage(worker)
  await worker.command('toggle')
  await worker.command('reset')
  const state = (await worker.request('state.get')) as BackdropState
  assert.equal(state.image, null)
  assert.equal(state.settings.enabled, true)
  assert.equal((await theme('dark')).background.path, 'images/default.webp')
  assert.equal(host.data().storage.image, undefined)
  const left = await readdir(join(root, '.orca', 'backdrop')).catch(() => [] as string[])
  assert.equal(left.filter((name) => name.endsWith('.webp')).length, 0)
  await done()
})

test('apply saves every changed setting and updates both themes', async () => {
  const { host, worker, theme, done } = await setup()
  const state = (await worker.request('settings.apply', {
    opacity: 0.3,
    fit: 'tile',
    position: 'top',
    blur: 7
  })) as BackdropState
  assert.deepEqual(state.settings, {
    enabled: true,
    opacity: 0.3,
    blur: 0,
    fit: 'tile',
    position: 'top',
    darkColors: '',
    lightColors: ''
  })
  assert.deepEqual((await theme('dark')).background, {
    path: 'images/default.webp',
    opacity: 0.3,
    size: 'tile',
    position: 'top'
  })
  assert.equal(host.data().settings.opacity, 0.3)
  assert.equal(host.data().settings.blur, undefined)
  await assert.rejects(worker.request('settings.apply', ['bad'] as unknown as { opacity: number }), /object/)
  await done()
})

test('lists installed themes and copies the picked one into its slot', async () => {
  const pluginsDir = await makePluginsDir()
  const { worker, theme, done } = await setup(true, pluginsDir)
  const first = (await worker.request('state.get')) as BackdropState
  assert.deepEqual(first.themes, {
    dark: [{ ref: 'vale-c.tokyonight/night', label: 'Tokyo Night (Tokyo Night for Orca)' }],
    light: []
  })
  const state = (await worker.request('settings.apply', {
    darkColors: 'vale-c.tokyonight/night',
    lightColors: 'vale-c.tokyonight/night'
  })) as BackdropState
  const dark = await theme('dark')
  assert.deepEqual(dark.tokens, NIGHT.tokens)
  assert.deepEqual(dark.tokenColors, NIGHT.tokenColors)
  assert.equal(dark.background.path, 'images/default.webp')
  const light = await theme('light')
  assert.equal(light.tokens['--background'], '#ffffff')
  assert.deepEqual(state.missingColors, ['light'])
  await done()
  await rm(pluginsDir, { recursive: true, force: true })
})

test('choose image opens the panel', async () => {
  const { worker, done, opened } = await setup()
  const message = await worker.command('choose-image')
  assert.match(String(message), /Choose image/)
  assert.equal(opened(), 1)
  await done()
})

test('a read-only copy never writes and explains why', async () => {
  const { root, worker, done } = await setup(false)
  const state = (await worker.request('state.get')) as BackdropState
  assert.equal(state.writable, false)
  assert.match(String(await worker.command('toggle')), /read-only/)
  await assert.rejects(worker.request('settings.apply', { opacity: 0.2 }), /read-only/)
  await assert.rejects(
    worker.request('upload.begin', { name: 'x', width: 800, height: 600, parts: [] }),
    /read-only/
  )
  assert.deepEqual(await readdir(root), [])
  await done()
})

test('refuses malformed uploads', async () => {
  const { worker, done } = await setup()
  await assert.rejects(
    worker.request('upload.begin', {
      name: 'x',
      width: 100,
      height: 100,
      parts: [{ part: '0', type: 'image/webp', size: 10 }]
    }),
    /malformed/
  )
  const { uploadId } = (await worker.request('upload.begin', {
    name: 'x',
    width: 800,
    height: 600,
    parts: [
      { part: '0', type: 'image/png', size: WEBP.length },
      { part: 'thumb', type: 'image/webp', size: WEBP.length }
    ]
  })) as { uploadId: string }
  await worker.request('upload.chunk', { uploadId, part: '0', offset: 0, data: WEBP.toString('base64') })
  await worker.request('upload.chunk', { uploadId, part: 'thumb', offset: 0, data: WEBP.toString('base64') })
  await assert.rejects(worker.request('upload.commit', { uploadId }), /not a image\/png/)
  await done()
})
