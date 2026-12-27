import assert from 'node:assert/strict'
import test from 'node:test'
import { playbackOption, readPlaybackQuality } from '../src/playbackQuality.ts'

const original = { id: '', label: '原始文件', url: 'origin' }
const hd = { id: 'hd', label: '高清 720P', url: 'hd' }
const full = { id: 'full', label: '1920×1080', url: 'full' }
const low = { id: 'low', label: '480p', url: 'low' }
const uhd = { id: 'uhd', label: '4K', url: 'uhd' }
const variants = [original, low, uhd, hd, full]

test('default and manual choices preserve original playback', () => {
  assert.equal(readPlaybackQuality(), 'original')
  assert.equal(playbackOption(variants, undefined, 'original'), original)
  assert.equal(playbackOption(variants, '', '720'), original)
  assert.equal(playbackOption(variants, 'uhd', '720'), uhd)
  assert.equal(playbackOption([], undefined, '720'), undefined)
})

test('prefer the best available stream within the selected height, then the nearest higher one', () => {
  assert.equal(playbackOption(variants, undefined, '720'), hd)
  assert.equal(playbackOption(variants, undefined, '1080'), full)
  assert.equal(playbackOption([original, full, low], undefined, '720'), low)
  assert.equal(playbackOption([uhd, full], undefined, '720'), full)
  assert.equal(playbackOption([original, hd, low], undefined, '1080'), hd)
})

test('skip unknown and original variants, even when the label matches', () => {
  assert.equal(
    playbackOption(
      [original, { ...hd, original: true }, { ...hd, url: 'origin' }, { ...low, label: 'sd' }],
      undefined,
      '720',
    ),
    original,
  )
})
