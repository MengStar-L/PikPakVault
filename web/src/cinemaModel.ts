import type { FileNode, FileTransfer } from './api'
import { jobDisplayState, stateLabels } from './jobState.ts'
export type Collection = {
  id: string
  path: string
  kind: 'auto' | 'movies' | 'series'
  online: boolean
  inactive: boolean
  webdav?: boolean
}
export type FilmInfo = {
  source: 'Bangumi' | 'TVmaze'
  id: number
  name: string
  original?: string
  date?: string
  poster?: string
  summary?: string
  score?: number
}
export type EpisodeInfo = {
  translated?: boolean
  wiki_page?: number
  anime_id?: number
  name?: string
  original?: string
  date?: string
  summary?: string
  still?: string
  duration?: number
}
export type Video = FileNode & {
  webdav?: boolean
  folder: string
  group: string
  title: string
  year?: string
  series: boolean
  season: number
  episode?: number
  metadata?: FilmInfo
  lookup?: string
  matched: boolean
  match_reason?: string
  artVersion?: number
}
export type Library = { account_id: string; folders: Collection[]; items: Video[]; metadata: Record<string, FilmInfo> }

export type Show = {
  key: string
  videos: Video[]
  current: Video
  last?: Video
  next?: Video
  finished: boolean
  created: number
}
export function groupShows(items: Video[]): Show[] {
  const groups = new Map<string, Video[]>()
  for (const video of items) {
    const list = groups.get(video.group)
    if (list) list.push(video)
    else groups.set(video.group, [video])
  }
  return Array.from(groups, ([key, videos]) => {
    videos.sort(
      (a, b) =>
        (a.season || 0) - (b.season || 0) ||
        (a.episode || 0) - (b.episode || 0) ||
        a.name.localeCompare(b.name, 'zh', { numeric: true }),
    )
    const last = videos.reduce<Video | undefined>(
      (latest, v) => (v.played_at && v.played_at > (latest?.played_at || 0) ? v : latest),
      undefined,
    )
    const first = videos.find((v) => !v.watched)
    const unfinished = videos.reduce<Video | undefined>(
      (latest, v) =>
        !v.watched && v.position > 0 && (!latest || (v.played_at || 0) > (latest.played_at || 0)) ? v : latest,
      undefined,
    )
    // Only advance forward from a completed episode. Don't suggest an older
    // skipped episode after the finale. Manually watched items have no play date.
    const anchor = last?.watched ? last : !last ? videos.find((v) => v.watched) : undefined
    const next =
      videos[0].series && anchor && !unfinished
        ? videos.slice(videos.indexOf(anchor) + 1).find((v) => !v.watched)
        : undefined
    const current = unfinished || next || (last && !last.watched ? last : first) || videos[0]
    return {
      key,
      videos,
      current,
      last,
      next,
      finished: !first,
      created: videos.reduce((n, v) => Math.max(n, v.created), 0),
    }
  })
}

export function clockTime(seconds: number) {
  const s = Math.floor(seconds)
  const parts = [Math.floor(s / 60) % 60, s % 60].map((v) => String(v).padStart(2, '0'))
  if (s >= 3600) parts.unshift(String(Math.floor(s / 3600)))
  return parts.join(':')
}
export function progress(v: Video) {
  if (v.watched) return 100
  if (!v.duration || !v.position) return 0
  return Math.min(99, Math.max(1, Math.round((100 * v.position) / v.duration)))
}
export function progressLabel(v: Video) {
  if (v.watched) return '已看完'
  if (v.position) return clockTime(v.position) + (v.duration ? ' / ' + clockTime(v.duration) : '')
  return v.duration ? clockTime(v.duration) : v.played_at ? '已播放' : '未观看'
}
export function episode(v: Video) {
  return v.series ? (v.episode ? `${seasonLabel(v.season)} · 第 ${v.episode} 集` : v.name) : ''
}
export function displayName(v: Video) {
  return v.metadata?.name || v.title || v.name
}
export function seriesName(show: Show) {
  const first = show.videos[0]
  if (!first || first.season === show.videos.at(-1)?.season) return displayName(show.current)
  return first.season === 1 ? displayName(first) : first.title
}
export function canWatch(v: Video) {
  if (v.transfer) return !!v.webdav && v.size > 0
  return !!v.webdav || (!!v.remote_id && ['present', 'drift', 'unknown'].includes(v.state))
}

const runningLabels: Record<string, string> = {
  recover: '恢复中', teldrive_upload: '上传中', import: '转存中', sync: '同步中',
}
const uploadStages: Record<string, string> = {
  prepare: '准备下载', download: '下载中', verify: '校验中', upload: '上传中', check: '核对中',
}
export function cinemaTask(t: FileTransfer) {
  const state = jobDisplayState(t)
  const stage = t.kind === 'teldrive_upload' && t.stage ? uploadStages[t.stage] : undefined
  const label = (state === 'running' && (stage || runningLabels[t.kind || ''])) || stateLabels[state] || state
  const percent = Math.max(0, Math.min(100, t.progress || 0))
  const tone = ['attention', 'failed', 'partial'].includes(state) ? 'error'
    : state === 'running' ? 'active' : state === 'paused' ? 'paused' : 'waiting'
  return { label, percent, tone, text: `${label} · ${percent}%` }
}

// SSE covers newly created jobs. Poll as a fallback while a transfer is visible,
// including paused and failed tasks that can be resumed on another device.
export function cinemaRefreshInterval(items: Video[] = []) {
  let interval: number | false = false
  for (const item of items) {
    if (!item.transfer) continue
    if (['running', 'queued', 'waiting', 'retry'].includes(item.transfer.state)) return 5000
    interval = 20000
  }
  return interval
}
export function playLabel(v: Video) {
  if (v.transfer) return canWatch(v) ? (v.position && !v.watched ? '用 WebDAV 继续播放' : '用 WebDAV 播放') : '查看任务'
  if (!canWatch(v)) return '恢复文件'
  if (v.watched) return '重新播放'
  return v.position ? '继续播放' : '播放'
}
export function nextEpisode(shows: Show[], player: Video | null) {
  if (!player?.series) return
  const videos = shows.find((s) => s.key === player.group)?.videos
  if (!videos) return
  const index = videos.findIndex((v) => v.id === player.id)
  if (index >= 0) return videos[index + 1]
}

export function coverSource(poster: string | undefined, matched: boolean, fallback: string, errors: string[]) {
  if (poster && !errors.includes(poster)) return poster
  if (!matched || errors.includes(fallback)) return ''
  return fallback
}

export function seasonLabel(season: number) {
  return season ? `第 ${season} 季` : '特别篇'
}

export const sections = {
  home: '首页',
  all: '全部影片',
  movies: '电影',
  series: '剧集',
  favorites: '收藏',
  recent: '最近播放',
  continue: '继续观看',
  next: '接下来播放',
  watched: '已看完',
}
export type Section = keyof typeof sections

export function viewingRows(shows: Show[]) {
  const byPlay = (a: Show, b: Show) => (b.current.played_at || 0) - (a.current.played_at || 0)
  return {
    continue: shows.filter((s) => !s.current.watched && s.current.position > 0).sort(byPlay),
    next: shows
      .filter((s) => s.next)
      .sort((a, b) => (b.last?.played_at || 0) - (a.last?.played_at || 0) || b.created - a.created),
    recent: shows
      .flatMap((s) => s.videos.filter((v) => v.played_at).map((v) => ({ ...s, key: v.id, current: v })))
      .sort(byPlay),
    favorites: shows.flatMap((s) => s.videos.filter((v) => v.favorite).map((v) => ({ ...s, key: v.id, current: v }))),
  }
}

export function browseShows(shows: Show[], section: Section, query: string, order: string, watch: string) {
  const needle = query.trim().toLowerCase()
  const individual = section === 'recent' || section === 'favorites' || section === 'continue' || section === 'next'
  const matches = (v: Video) =>
    [v.title, v.name, v.metadata?.name, v.metadata?.original].some((name) => name?.toLowerCase().includes(needle))
  const results: Show[] = []
  for (const show of shows) {
    if ((section === 'movies' && show.current.series) || (section === 'series' && !show.current.series)) continue
    const complete = individual ? show.current.watched : show.finished
    if (((section === 'watched' || watch === 'watched') && !complete) || (watch === 'unwatched' && complete)) continue
    if (needle && !matches(show.current)) {
      const hit = !individual && show.videos.find(matches)
      if (!hit) continue
      results.push({ ...show, current: hit })
    } else results.push(show)
  }
  if (section === 'next' || section === 'continue' || section === 'recent') return results
  const year = (s: Show) => Number(s.current.metadata?.date?.slice(0, 4) || s.current.year) || 0
  const created = (s: Show) => (individual ? s.current.created : s.created)
  switch (order) {
    case 'name':
      return results.sort((a, b) => displayName(a.current).localeCompare(displayName(b.current), 'zh', { numeric: true }))
    case 'year':
      return results.sort((a, b) => year(b) - year(a))
    case 'rating':
      return results.sort((a, b) => (b.current.metadata?.score || 0) - (a.current.metadata?.score || 0))
    default:
      return results.sort((a, b) => created(b) - created(a))
  }
}

export function libraryName(collection: Collection) {
  return collection.path.split('/').filter(Boolean).at(-1) || '我的文件'
}
