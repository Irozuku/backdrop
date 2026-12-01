import { assert, test } from 'orca/testing'
import {
  DEFAULT_IMAGE,
  DEFAULT_SETTINGS,
  imagePathFor,
  isInstalledCopy,
  normalizeImage,
  normalizeSettings,
  readPalette,
  themeFile
} from './backdrop'

const image = {
  id: 'abc123def456',
  name: 'dusk.jpg',
  width: 2560,
  height: 1600,
  files: {
    '0': '.orca/backdrop/abc123def456-0.webp',
    '12': '.orca/backdrop/abc123def456-12.webp'
  }
}

test('fills missing settings with defaults and clamps opacity', () => {
  assert.deepEqual(normalizeSettings(undefined), DEFAULT_SETTINGS)
  assert.deepEqual(normalizeSettings({ opacity: 7, blur: 5, fit: 'stretch', position: 'top', enabled: false }), {
    enabled: false,
    opacity: 1,
    blur: 0,
    fit: 'cover',
    position: 'top',
    darkColors: '',
    lightColors: ''
  })
  assert.equal(normalizeSettings({ opacity: 0 }).opacity, 0.05)
})

test('keeps only image files inside the state folder', () => {
  assert.equal(normalizeImage({ ...image, files: { '0': '../escape.webp' } }), null)
  assert.equal(normalizeImage({ ...image, id: 'Bad Id' }), null)
  const clean = normalizeImage({ ...image, files: { ...image.files, '99': '.orca/backdrop/abc123def456-99.webp' } })
  assert.deepEqual(Object.keys(clean?.files ?? {}).sort(), ['0', '12'])
})

test('picks the blurred file for the blur setting and falls back to the sharp one', () => {
  assert.equal(imagePathFor({ ...DEFAULT_SETTINGS, blur: 12 }, image), image.files['12'])
  assert.equal(imagePathFor({ ...DEFAULT_SETTINGS, blur: 48 }, image), image.files['0'])
  assert.equal(imagePathFor(DEFAULT_SETTINGS, null), DEFAULT_IMAGE)
  assert.equal(imagePathFor({ ...DEFAULT_SETTINGS, enabled: false }, image), null)
})

test('writes a theme background only while the image is on', () => {
  const on = JSON.parse(themeFile('dark', { ...DEFAULT_SETTINGS, fit: 'tile', opacity: 0.3 }, 'images/default.webp'))
  assert.equal(on.base, 'dark')
  assert.deepEqual(on.background, { path: 'images/default.webp', opacity: 0.3, size: 'tile', position: 'center' })
  const off = JSON.parse(themeFile('light', DEFAULT_SETTINGS, null))
  assert.equal(off.base, 'light')
  assert.equal(off.background, undefined)
  assert.equal(off.tokens['--background'], '#ffffff')
})

test('tells installed copies from development folders', () => {
  const userData = 'C:\\Users\\me\\AppData\\Roaming\\orca'
  assert.equal(isInstalledCopy('C:\\Users\\me\\code\\backdrop', userData, 'win32'), false)
  assert.equal(isInstalledCopy(`${userData}\\plugins\\irozuku.backdrop\\${'a'.repeat(64)}`, userData, 'win32'), true)
  assert.equal(isInstalledCopy('c:\\users\\ME\\appdata\\roaming\\ORCA\\plugins\\x.y\\v', userData, 'win32'), true)
  assert.equal(isInstalledCopy(`/home/me/.config/orca/plugins/x.y/${'b'.repeat(32)}`, undefined, 'linux'), true)
  assert.equal(isInstalledCopy('/home/me/backdrop', '/home/me/.config/orca', 'linux'), false)
})

test('reads another theme as a palette only when it fits the slot', () => {
  const night = JSON.stringify({
    base: 'dark',
    tokens: { '--background': '#1a1b26', '--foreground': '#c0caf5', 'bad key': 'red' },
    tokenColors: [{ scope: 'comment', settings: { foreground: '#565f89' } }]
  })
  assert.deepEqual(readPalette(night, 'dark')?.tokens, { '--background': '#1a1b26', '--foreground': '#c0caf5' })
  assert.equal(readPalette(night, 'light'), null)
  assert.equal(readPalette('{"base":"dark","tokens":{"--background":"#000"}}', 'dark'), null)
  assert.equal(readPalette('not json', 'dark'), null)
})

test('keeps a borrowed theme under the 16 KiB limit', () => {
  const tokens = { '--background': '#1a1b26', '--foreground': '#c0caf5' }
  const huge = Array.from({ length: 400 }, (_, index) => ({ scope: `scope.${index}.with.a.long.name`, settings: { foreground: '#123456' } }))
  const file = JSON.parse(themeFile('dark', DEFAULT_SETTINGS, DEFAULT_IMAGE, { tokens, tokenColors: huge }))
  assert.deepEqual(file.tokens, tokens)
  assert.equal(file.tokenColors, undefined)
  const small = JSON.parse(themeFile('dark', DEFAULT_SETTINGS, null, { tokens, tokenColors: huge.slice(0, 2) }))
  assert.equal(small.tokenColors.length, 2)
  assert.equal(normalizeSettings({ darkColors: 'not a ref', lightColors: 'vale-c.tokyonight/day' }).lightColors, 'vale-c.tokyonight/day')
  assert.equal(normalizeSettings({ darkColors: 'not a ref' }).darkColors, '')
})
