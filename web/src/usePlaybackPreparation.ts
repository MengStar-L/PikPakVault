import { useEffect, useRef } from 'react'
import { preconnect } from 'react-dom'
import { api, fileType } from './api'
import type { FileNode } from './api'

// Only warm a single deliberate selection. Never fetch video bytes in a list,
// when merely hovering a poster, or during multi-selection.
export function usePlaybackPreparation(file: FileNode | undefined, account: string) {
  const warmed = useRef<{ key: string; at: number } | null>(null)
  const id =
    file &&
    !file.trashed &&
    !file.transfer &&
    fileType(file) === 'video' &&
    file.remote_id &&
    ['present', 'drift', 'unknown'].includes(file.state)
      ? file.id
      : undefined
  useEffect(() => {
    if (!id || !account || document.hidden) return
    const key = JSON.stringify([account, id, file?.remote_id, file?.revision])
    if (warmed.current?.key === key && Date.now() - warmed.current.at < 30000) return
    const timer = setTimeout(() => {
      if (document.hidden) return
      warmed.current = { key, at: Date.now() }
      void api<{ origin: string }>(mediaEndpoint(id, account) + '&prepare=1')
        .then(({ origin }) => {
          if (origin.startsWith('https://')) preconnect(origin)
        })
        .catch(() => {}) // Only the normal playback request should report errors.
    }, 160)
    // A request that already started can be shared with the opening player.
    return () => clearTimeout(timer)
  }, [id, account, file?.remote_id, file?.revision])
}
export function mediaEndpoint(id: string, account: string) {
  return '/files/' + encodeURIComponent(id) + '/media?account=' + encodeURIComponent(account)
}
