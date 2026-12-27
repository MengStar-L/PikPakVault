import type { MediaData } from './api'

export const playbackQualities = [
  { value: 'original', label: '原始文件（默认）' },
  { value: '1080', label: '高清优先 · 1080P' },
  { value: '720', label: '流畅优先 · 720P' },
] as const
type Preference = (typeof playbackQualities)[number]['value']
type Option = MediaData['options'][number]
const key = 'vault-playback-quality'

export function readPlaybackQuality(): Preference {
  try {
    const stored = localStorage.getItem(key)
    return playbackQualities.find((q) => q.value === stored)?.value ?? 'original'
  } catch {
    return 'original'
  }
}

export function setPlaybackQuality(value: string) {
  const next = playbackQualities.find((q) => q.value === value)
  if (!next) throw new Error('清晰度不可用')
  localStorage.setItem(key, next.value)
  return next.value
}

function resolution(label: string) {
  const dimensions = label.match(/(\d{3,5})\s*[x×]\s*(\d{3,5})/i)
  if (dimensions) return Math.min(Number(dimensions[1]), Number(dimensions[2]))
  if (/(?:^|\D)4k(?:\D|$)/i.test(label)) return 2160
  const height = label.match(/(?:^|\D)(2160|1440|1080|720|540|480|360|240)(?:p|\D|$)/i)
  return height ? Number(height[1]) : 0
}

// Keep a manual choice (including id="" for the original). A preferred
// variant should never accidentally select a large source labelled "720P".
export function playbackOption(options: Option[], manual: string | undefined, preference: Preference) {
  const fallback = options.find((o) => o.id === '') ?? options[0]
  if (manual !== undefined) return options.find((o) => o.id === manual) ?? fallback
  if (preference === 'original') return fallback
  const target = Number(preference)
  let best: Option | undefined
  let height = 0
  for (const option of options) {
    if (!option.id || option.original || (option.url === fallback?.url && fallback.id === '')) continue
    const h = resolution(option.label)
    if (!h) continue
    if (!best || (height > target ? h < height : h <= target && h > height)) {
      height = h
      best = option
    }
  }
  return best ?? fallback
}
