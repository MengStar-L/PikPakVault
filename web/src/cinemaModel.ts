import type { FileNode } from './api'
export type Collection = {
  id: string
  path: string
  kind: 'auto' | 'movies' | 'series'
  online: boolean
  inactive: boolean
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
export type Video = FileNode & {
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
}
export type Library = { account_id: string; folders: Collection[]; items: Video[]; metadata: Record<string, FilmInfo> }

export type Show = { key: string; videos: Video[]; current: Video; last?: Video; finished: boolean; created: number }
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
        a.season - b.season || (a.episode || 0) - (b.episode || 0) || a.name.localeCompare(b.name, 'zh', { numeric: true }),
    )
    const last = videos.reduce<Video | undefined>(
      (latest, v) => (v.played_at && v.played_at > (latest?.played_at || 0) ? v : latest),
      undefined,
    )
    const next = last?.watched ? videos.slice(videos.indexOf(last) + 1).find((v) => !v.watched) : undefined
    const first = videos.find((v) => !v.watched)
    const current =
      last && !last.watched ? last : next || videos.find((v) => !v.watched && v.position > 0) || first || videos[0]
    return { key, videos, current, last, finished: !first, created: videos.reduce((n, v) => Math.max(n, v.created), 0) }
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
  return v.series ? (v.episode ? `第 ${v.season} 季 · 第 ${v.episode} 集` : v.name) : ''
}
export function displayName(v: Video) {
  return v.metadata?.name || v.title || v.name
}
export function canWatch(v: Video) {
  return !!v.remote_id && !v.transfer && ['present', 'drift', 'unknown'].includes(v.state)
}
export function playLabel(v: Video) {
  if (v.transfer) return '查看任务'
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
