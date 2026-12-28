import { useEffect, useRef } from 'react'
import type { RefObject } from 'react'
import type { MediaPlayerInstance } from '@vidstack/react'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { api } from './api'
import { usePlaybackHistory } from './usePlaybackHistory'

type Playback = {
  id: string
  started: boolean
  ended: boolean
  time: number
  duration: number
  last: number
  reportedEnd?: boolean
  lastFinal?: string
  pending: Promise<void>
}

// The player can emit time updates while loading a source or switching quality.
// Only persist a position after the player actually starts playing.
export function usePlaybackProgress(id: string | undefined, player: RefObject<MediaPlayerInstance | null>) {
  const client = useQueryClient()
  const record = usePlaybackHistory()
  const session = useRef<Playback | null>(null)
  const warned = useRef(false)
  function save(s: Playback, final: boolean) {
    if (!s.started || (!s.ended && s.time <= 0)) return
    const data = { position: s.ended ? 0 : s.time, duration: s.duration, ended: s.ended }
    const key = JSON.stringify(data)
    if (final && s.lastFinal === key) return
    s.lastFinal = final ? key : undefined
    s.last = Date.now()
    s.pending = s.pending.then(async () => {
      try {
        const result = await api<{ watched?: boolean }>('/files/' + encodeURIComponent(s.id) + '/position', data, 'PATCH', { keepalive: true })
        if (final || (result.watched && !s.reportedEnd)) {
          void client.invalidateQueries({ queryKey: ['cinema'] })
          void client.invalidateQueries({ queryKey: ['files'] })
          void client.invalidateQueries({ queryKey: ['detail', s.id] })
        }
        if (result.watched) s.reportedEnd = true
      } catch {
        s.lastFinal = undefined
        if (!warned.current) {
          toast.error('播放进度暂时未能保存')
          warned.current = true
        }
      }
    })
  }
  useEffect(() => {
    if (!id) return
    const s: Playback = { id, started: false, ended: false, time: 0, duration: 0, last: 0, pending: Promise.resolve() }
    warned.current = false
    session.current = s
    const flush = () => save(s, true)
    const onVisibility = () => {
      if (document.hidden) flush()
    }
    window.addEventListener('pagehide', flush)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('pagehide', flush)
      document.removeEventListener('visibilitychange', onVisibility)
      flush()
      session.current = null
    }
  }, [id])
  function playing() {
    const s = session.current
    if (!s || (s.started && !s.ended)) return
    s.started = true
    s.ended = false
    s.reportedEnd = false
    s.lastFinal = undefined
    s.time = 0
    s.last = Date.now()
    void record(s.id)
  }
  function tick(seconds: number, final = false) {
    const s = session.current
    if (!s?.started || s.ended || !Number.isFinite(seconds) || seconds <= 0) return
    const previous = s.time
    s.time = seconds
    const duration = player.current?.duration
    if (duration && Number.isFinite(duration)) s.duration = duration
    const threshold = s.duration * 0.95
    if (final || (previous < threshold && seconds >= threshold) || Date.now() - s.last >= 10000) save(s, final)
  }
  function ended() {
    const s = session.current
    if (!s?.started || s.ended) return
    const duration = player.current?.duration
    if (duration && Number.isFinite(duration)) s.duration = duration
    s.ended = true
    save(s, true)
  }
  return { playing, tick, ended, pause: () => tick(player.current?.currentTime ?? 0, true) }
}
