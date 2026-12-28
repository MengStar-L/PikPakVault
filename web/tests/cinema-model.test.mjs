import assert from 'node:assert/strict'
import test from 'node:test'
import {
  canWatch,
  cinemaTask,
  cinemaRefreshInterval,
  clockTime,
  coverSource,
  groupShows,
  playLabel,
  progress,
  progressLabel,
  nextEpisode,
  viewingRows,
  browseShows,
  libraryName,
  seasonLabel,
  seriesName,
} from '../src/cinemaModel.ts'
import { applyScale, readScale } from '../src/scale.ts'

const video = (id, season, episode, extra = {}) => ({
  id,
  season,
  episode,
  group: 'a',
  name: id,
  title: '晨光',
  series: true,
  remote_id: 'r' + id,
  state: 'present',
  created: 0,
  ...extra,
})

test('跨季续播保留剧名，并按季号和集号排序', () => {
  const [show] = groupShows([
    video('new', 5, 2, { title: '爱情公寓', metadata: { name: '爱情公寓5' }, played_at: 20, position: 12 }),
    video('old', 1, 1, { title: '爱情公寓', metadata: { name: '爱情公寓' } }),
  ])
  assert.equal(show.current.id, 'new')
  assert.equal(seriesName(show), '爱情公寓')
  assert.deepEqual(show.videos.map((v) => v.season), [1, 5])
})

test('影视库展示任务状态和任务进度，按活跃程度刷新', () => {
  const t = { kind: 'teldrive_upload', state: 'running', progress: 42 }
  assert.equal(cinemaTask(t).text, '上传中 · 42%')
  for (const [stage, label] of Object.entries({
    prepare: '准备下载', download: '下载中', verify: '校验中', upload: '上传中', check: '核对中',
  })) {
    assert.equal(cinemaTask({ ...t, stage }).label, label)
    assert.equal(cinemaTask({ ...t, stage, state: 'paused' }).label, '已暂停')
  }
  assert.equal(cinemaTask({...t, kind:'recover'}).text, '恢复中 · 42%')
  assert.equal(cinemaTask({...t, kind:'import'}).label, '转存中')
  assert.equal(cinemaTask({...t, state:'waiting', wait_reason:'disk_space'}).label, '等待磁盘空间')
  for (const [state, label] of Object.entries({
    queued:'排队中', waiting:'云端处理中', retry:'等待重试', paused:'已暂停',
    failed:'失败', partial:'部分完成', attention:'需要处理',
  })) assert.equal(cinemaTask({...t,state}).text, label + ' · 42%')
  assert.equal(cinemaTask({...t, state:'partial', progress:100}).text, '部分完成 · 100%')
  assert.equal(cinemaRefreshInterval([{}]), false)
  assert.equal(cinemaRefreshInterval([{transfer:{state:'paused'}}]), 20000)
  assert.equal(cinemaRefreshInterval([{transfer:{state:'failed'}},{transfer:t}]), 5000)
})

test('任务未完成仍可尝试 WebDAV，未映射或大小未知时只查看任务', () => {
  const v = video('1',1,1,{ webdav:true, size:1234, transfer:{ job_id:'a',state:'paused' } })
  assert.equal(canWatch(v),true)
  assert.equal(playLabel(v),'用 WebDAV 播放')
  assert.equal(playLabel({...v,position:4}),'用 WebDAV 继续播放')
  assert.equal(playLabel({...v,size:0}),'查看任务')
  assert.equal(playLabel({...v,webdav:false}),'查看任务')
})

test('剧集按季和集排序，恢复最近一次播放的位置，看完后提示下一集', () => {
  const first = video('1', 1, 1, { watched: true, played_at: 10 })
  const second = video('2', 1, 2, { played_at: 20, position: 18, duration: 60 })
  const third = video('3', 2, 1, { created: 5 })
  const [show] = groupShows([third, second, first])
  assert.deepEqual(
    show.videos.map((v) => v.id),
    ['1', '2', '3'],
  )
  assert.equal(show.current, second)
  assert.equal(show.created, 5)
  assert.equal(playLabel(show.current), '继续播放')
  assert.equal(progress(show.current), 30)
  assert.equal(progressLabel(second), '00:18 / 01:00')
  const [next] = groupShows([third, { ...second, position: 0, watched: true }, first])
  assert.equal(next.current, third)
  assert.equal(next.last.id, '2')
  assert.equal(next.finished, false)
  assert.equal(nextEpisode([show], second), third)
  assert.equal(nextEpisode([show], third), undefined)
  assert.equal(nextEpisode([show], { ...third, id: 'missing' }), undefined)
})

test('完成和重看不混淆，未绑定或传输中的文件提供操作入口', () => {
  const done = video('1', 1, 1, { watched: true, played_at: 30 })
  const film = video('2', 1, 1, { group: 'b', series: false, duration: 3601, position: 3601 })
  const [show, movie] = groupShows([done, film])
  assert.equal(show.finished, true)
  assert.equal(playLabel(done), '重新播放')
  assert.equal(progress(done), 100)
  assert.equal(movie.finished, false)
  assert.equal(progress(film), 99)
  assert.equal(clockTime(3601), '1:00:01')
  assert.equal(playLabel({ ...film, remote_id: '' }), '恢复文件')
  assert.equal(playLabel({ ...film, transfer: { job_id: 'test' } }), '查看任务')
})

test('网络匹配优先，仅在无海报或加载失败后请求缩略图', () => {
  const pic = 'https://lain.bgm.tv/cover.jpg'
  const fallback = '/api/v1/files/abc/thumbnail'
  assert.equal(coverSource(pic, true, fallback, []), pic)
  assert.equal(coverSource(undefined, false, fallback, []), '')
  assert.equal(coverSource(pic, false, fallback, [pic]), '')
  assert.equal(coverSource(undefined, true, fallback, []), fallback)
  assert.equal(coverSource(pic, true, fallback, [pic]), fallback)
  assert.equal(coverSource(pic, true, fallback, [pic, fallback]), '')
})

test('界面比例默认 90%，可恢复为 100%，异常值回退到默认比例', () => {
  const values = new Map()
  globalThis.localStorage = { getItem: (k) => values.get(k) ?? null }
  globalThis.document = { documentElement: { style: { setProperty: (k, v) => values.set(k, v) } } }
  assert.equal(readScale(), 90)
  applyScale(readScale())
  assert.equal(values.get('--ui-scale'), '0.9')
  values.set('vault-zoom', '100')
  assert.equal(readScale(), 100)
  values.set('vault-zoom', '5')
  assert.equal(readScale(), 90)
})

test('首页把未完视频、下一集和最近播放分开，下一集可以跨季', () => {
  const shows = groupShows([
    video('1', 1, 1, { watched: true, played_at: 15 }),
    video('2', 1, 2, { position: 23, played_at: 40 }),
    video('3', 1, 3),
    video('4', 1, 1, { group: 'b', watched: true, played_at: 50 }),
    video('5', 2, 1, { group: 'b' }),
    video('6', 1, 1, { group: 'c', series: false, position: 9, played_at: 60 }),
    video('7', 1, 1, { group: 'd', series: false, watched: true, played_at: 70 }),
  ])
  const rows = viewingRows(shows)
  const ids = (items) => items.map((s) => s.current.id)
  assert.deepEqual(ids(rows.continue), ['6', '2'])
  assert.deepEqual(ids(rows.next), ['5'])
  assert.deepEqual(ids(rows.recent), ['7', '6', '4', '2', '1'])
  assert.equal(nextEpisode(shows, rows.recent[2].current).id, '5')
})

test('未开始、看完最后一集、手动标记和重看都不会误报下一集', () => {
  const shows = groupShows([
    video('1', 1, 1),
    video('2', 1, 2, { watched: true, played_at: 12 }),
    video('3', 1, 1, { group: 'untouched' }),
    video('4', 1, 1, { group: 'manual', watched: true }),
    video('5', 1, 2, { group: 'manual' }),
    video('6', 1, 1, { group: 'again', position: 19, played_at: 4 }),
    video('7', 1, 2, { group: 'again', watched: true, played_at: 8 }),
    video('8', 1, 3, { group: 'again' }),
  ])
  const rows = viewingRows(shows)
  assert.deepEqual(
    rows.next.map((s) => s.current.id),
    ['5'],
  )
  assert.deepEqual(
    rows.continue.map((s) => s.current.id),
    ['6'],
  )
  assert.ok(rows.recent.every((s) => s.current.group !== 'manual'))
})

test('收藏保留到单集，搜索文件名可定位该集，筛选与排序不改变播放顺序', () => {
  const shows = groupShows([
    video('a1', 1, 1, { name: '晨光 01', favorite: true }),
    video('a2', 1, 2, { name: '晨光 02' }),
    video('b', 1, 1, {
      group: 'b',
      series: false,
      watched: true,
      created: 90,
      metadata: { name: '夜色', original: 'Night', score: 8, date: '2022-03-02' },
    }),
    video('c', 1, 1, { group: 'c', series: false, year: '2025', metadata: { score: 9 } }),
  ])
  const rows = viewingRows(shows)
  assert.deepEqual(
    rows.favorites.map((s) => s.current.id),
    ['a1'],
  )
  assert.equal(browseShows(rows.favorites, 'favorites', '02', 'new', '').length, 0)
  assert.equal(browseShows(shows, 'series', '02', 'new', '')[0].current.id, 'a2')
  assert.equal(browseShows(shows, 'movies', 'night', 'name', '')[0].current.id, 'b')
  assert.equal(browseShows(shows, 'all', '', 'year', '')[0].current.id, 'c')
  assert.equal(browseShows(shows, 'all', '', 'rating', '')[0].current.id, 'c')
  assert.equal(browseShows(shows, 'all', '', 'new', 'watched')[0].current.id, 'b')
  assert.deepEqual(
    browseShows(shows, 'movies', '', 'new', 'unwatched').map((s) => s.current.id),
    ['c'],
  )
  assert.equal(shows[0].current.id, 'a1')
  assert.equal(libraryName({ path: '/家人/电影' }), '电影')
  assert.equal(libraryName({ path: '/' }), '我的文件')
  assert.equal(seasonLabel(0), '特别篇')
})

test('连播只检查紧邻的下一集，不跳过缺失文件，也不启动恢复和传输任务', () => {
  const current = video('first', 1, 1)
  const third = video('third', 1, 3)
  for (const extra of [
    { state: 'missing' },
    { remote_id: '' },
    { state: 'unbound' },
    { state: 'conflict' },
    { transfer: { job_id: 'pending' } },
  ]) {
    const second = video('second', 1, 2, extra)
    const next = nextEpisode(groupShows([current, second, third]), current)
    assert.equal(next, second)
    assert.equal(canWatch(next), false)
  }
  assert.equal(canWatch(third), true)
})
