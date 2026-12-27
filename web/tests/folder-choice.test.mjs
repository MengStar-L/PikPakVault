import assert from 'node:assert/strict'
import test from 'node:test'
import { folderChoice, chosenFolder, canConfirmFolder } from '../src/folderChoice.ts'

const root = { id: 'root', name: '我的文件', path: '我的文件', trail: [] }
const series = { id: 's', name: '剧集' }
const season = { id: '2', name: '第 2 季 & 特辑' }

test('selecting a child and entering it produce the same target and preserve the original path', () => {
  const trail = [series]
  assert.deepEqual(folderChoice([], undefined), root)
  const selected = folderChoice(trail, season)
  assert.equal(selected.path, '我的文件 / 剧集 / 第 2 季 & 特辑')
  assert.deepEqual(folderChoice([series, season], undefined), selected)
  assert.deepEqual(trail, [series])
  assert.equal(folderChoice(trail, undefined).id, 's')
})

test('a vanished or excluded selection never silently falls back to the parent', () => {
  const rows = [series, season]
  assert.equal(chosenFolder(rows, 's', ['s']), undefined)
  assert.equal(chosenFolder(rows, 'missing', []), undefined)
  assert.equal(chosenFolder(rows, '2', ['s']), season)
  assert.equal(canConfirmFolder(true, 's', undefined, false), false)
  assert.equal(canConfirmFolder(false, '2', season, false), false)
  assert.equal(canConfirmFolder(true, '', undefined, true), false)
  assert.equal(canConfirmFolder(true, '2', season, true), true)
  assert.equal(canConfirmFolder(true, '', undefined, false), true)
})

test('TelDrive root and child paths use remote ids and slash separators', () => {
  assert.deepEqual(folderChoice([], undefined, true), { id: '', name: 'TelDrive', trail: [], path: '/' })
  assert.equal(folderChoice([series], season, true).path, '/剧集/第 2 季 & 特辑')
})
