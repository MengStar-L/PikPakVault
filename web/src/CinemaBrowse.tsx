import { useEffect, useRef, useState, useLayoutEffect } from 'react'
import type { ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { motion } from 'motion/react'
import { toast } from 'sonner'
import {
  ArrowLeft,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clapperboard,
  ExternalLink,
  Film,
  Folder,
  Heart,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  Star,
  Tv,
  LibraryBig,
  CloudDownload,
  ListChecks,
} from 'lucide-react'
import { api, bytes, dateTime, type FileTransfer } from './api'
import { IconButton } from './components'
import { usePlaybackPreparation } from './usePlaybackPreparation'
import {
  canWatch,
  cinemaTask,
  clockTime,
  displayName,
  seriesName,
  episode,
  playLabel,
  progress,
  progressLabel,
  coverSource,
  seasonLabel,
  libraryName,
} from './cinemaModel'
import type { Collection, EpisodeInfo, FilmInfo, Show, Video } from './cinemaModel'

type EpisodeDetails = { episodes: Record<number, EpisodeInfo>; pending?: boolean; notice?: string }

function Cover({
  video: v,
  account,
  still = false,
  episodeStill,
  loadingStill = false,
  onFailure,
}: {
  video: Video
  account: string
  still?: boolean
  episodeStill?: string
  loadingStill?: boolean
  onFailure?: (bad: boolean) => void
}) {
  const remote = still ? episodeStill : v.metadata?.poster
  const thumbnail = `/api/v1/files/${encodeURIComponent(v.id)}/thumbnail`
  const fallback = `${thumbnail}?cinema=1&account=${encodeURIComponent(account)}&remote=${encodeURIComponent(v.remote_id || '')}`
  const [errors, setErrors] = useState<string[]>([])
  useEffect(() => {
    if (!errors.length) return
    const retry = () => setErrors([])
    window.addEventListener('online', retry)
    return () => window.removeEventListener('online', retry)
  }, [errors.length])
  useEffect(() => {
    setErrors([])
  }, [v.artVersion, remote, v.id, v.remote_id, v.state, v.transfer?.job_id])
  const src = coverSource(remote, still ? !loadingStill : v.matched, fallback, errors)
  useEffect(() => {
    onFailure?.(!!remote && errors.includes(remote))
  }, [remote, errors, onFailure])
  return (
    <span aria-hidden="true" className={`cinema-cover palette-${((v.title || v.name).codePointAt(0) || 0) % 5}`}>
      <Clapperboard size={54} strokeWidth={1.25} />
      {src ? (
        <img
          key={src}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          src={src}
          alt=""
          onError={() => setErrors((prev) => [...prev, src])}
        />
      ) : (
        (!v.matched || loadingStill) && <i />
      )}
    </span>
  )
}

function Progress({ video }: { video: Video }) {
  const n = progress(video)
  return n ? (
    <span className="cinema-progress" aria-label={`已观看 ${n}%`}>
      <i style={{ width: n + '%' }} />
    </span>
  ) : null
}

function FilmSource({ film }: { film: FilmInfo }) {
  const base = film.source === 'TVmaze' ? 'https://www.tvmaze.com/shows/' : 'https://bgm.tv/subject/'
  return (
    <a className="cinema-source" href={base + film.id} target="_blank" rel="noreferrer">
      {film.source}
      <ExternalLink size={12} />
    </a>
  )
}

type Play = (video: Video, fromStart?: boolean) => void

function PlayIcon({ video }: { video: Video }) {
  if (video.transfer && !canWatch(video)) return <ListChecks size={19} />
  if (!canWatch(video)) return <CloudDownload size={20} />
  return <Play size={19} fill="currentColor" />
}

function TaskStatus({ transfer, onTask, compact = false }: {
  transfer: FileTransfer
  onTask: (id: string) => void
  compact?: boolean
}) {
  const { text, tone, percent } = cinemaTask(transfer)
  return (
    <button
      type="button"
      className={compact ? 'cinema-badge cinema-task' : 'cinema-task cinema-task-detail'}
      data-tone={tone}
      title={['查看任务进度', transfer.message].filter(Boolean).join(' · ')}
      aria-label={`查看任务，${text}`}
      onClick={() => onTask(transfer.job_id)}
    >
      <span>{text}</span>
      <span className="cinema-task-meter" aria-hidden="true"><i style={{ width: percent + '%' }} /></span>
      {!compact && <><small>{transfer.message}</small><span>查看任务 ›</span></>}
    </button>
  )
}

export function Shelf({
  title,
  more,
  children,
  kind = 'poster',
  count,
}: {
  title: string
  more?: () => void
  children: ReactNode
  kind?: 'poster' | 'wide' | 'library'
  count: number
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [left, setLeft] = useState(false)
  const [right, setRight] = useState(false)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    function update() {
      if (!el) return
      setLeft(el.scrollLeft > 2)
      setRight(el.scrollWidth - el.clientWidth - el.scrollLeft > 2)
    }
    const observer = new ResizeObserver(update)
    observer.observe(el)
    el.addEventListener('scroll', update, { passive: true })
    update()
    return () => {
      observer.disconnect()
      el.removeEventListener('scroll', update)
    }
  }, [count])
  function scroll(direction: number) {
    const el = ref.current
    if (el)
      el.scrollBy({
        left: direction * el.clientWidth * 0.86,
        behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
      })
  }
  return (
    <section className={`cinema-shelf shelf-${kind}`} aria-label={title}>
      <div className="cinema-section-head">
        <h2>
          {more ? (
            <button onClick={more}>
              <span>{title}</span>
              <ChevronRight size={21} />
            </button>
          ) : (
            title
          )}
        </h2>
        <span className="cinema-count">{count}</span>
        <div className="shelf-controls">
          {more && (
            <button className="cinema-link" onClick={more} aria-label={`查看全部${title}`}>
              查看全部
            </button>
          )}
          {(left || right) && (
            <>
              <IconButton label={`向左浏览${title}`} disabled={!left} onClick={() => scroll(-1)}>
                <ChevronLeft size={17} />
              </IconButton>
              <IconButton label={`向右浏览${title}`} disabled={!right} onClick={() => scroll(1)}>
                <ChevronRight size={17} />
              </IconButton>
            </>
          )}
        </div>
      </div>
      <div ref={ref} className="cinema-strip">
        {children}
      </div>
    </section>
  )
}

export function LibraryTile({
  collection,
  shows,
  index,
  account,
  open,
}: {
  collection: Collection
  shows: Show[]
  index: number
  account: string
  open: () => void
}) {
  const Icon = collection.kind === 'series' ? Tv : collection.kind === 'movies' ? Film : LibraryBig
  return (
    <button className={`cinema-library palette-${index % 5}`} title={collection.path} onClick={open}>
      <span className="library-art">
        {shows
          .slice(0, 3)
          .reverse()
          .map((s) => (
            <span key={s.key}>
              <Cover video={s.current} account={account} />
            </span>
          ))}
      </span>
      <Icon size={22} strokeWidth={1.8} />
      <strong>{libraryName(collection)}</strong>
      <small>
        {shows.length} 部 · {collection.kind === 'series' ? '剧集' : collection.kind === 'movies' ? '电影' : '混合'}
      </small>
    </button>
  )
}

function useVideoActions(account: string) {
  const client = useQueryClient()
  const [busy, setBusy] = useState(false)
  async function update(item: Video, action: 'reset' | 'watched' | 'favorite') {
    if (busy) return
    setBusy(true)
    try {
      if (action === 'favorite')
        await api('/files/action', { account_id: account, ids: [item.id], action, favorite: !item.favorite })
      else await api('/cinema/history/' + encodeURIComponent(item.id), { action }, 'PATCH')
      await Promise.all(['cinema', 'files', 'detail'].map((key) => client.invalidateQueries({ queryKey: [key] })))
      toast.success(
        action === 'favorite'
          ? item.favorite
            ? '已取消收藏'
            : '已加入收藏'
          : action === 'reset'
            ? '已重置播放记录'
            : '已标记为看完',
      )
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return { busy, update }
}

export function FilmCard({
  show,
  account,
  play,
  onTask,
  open,
  wide = false,
  recent = false,
  individual = false,
}: {
  show: Show
  account: string
  play: Play
  onTask: (id: string) => void
  open: (v: Video) => void
  wide?: boolean
  recent?: boolean
  individual?: boolean
}) {
  const { busy, update } = useVideoActions(account)
  const v = show.current
  const title = individual ? displayName(v) : seriesName(show)
  const label = [title, episode(v)].filter(Boolean).join(' · ')
  const watched = individual ? v.watched : show.finished
  const remaining = individual ? 0 : show.videos.filter((x) => !x.watched).length
  const year = v.metadata?.date?.slice(0, 4) || v.year
  const sub = individual
    ? [episode(v), recent ? dateTime(v.played_at || 0) : v.position || v.watched || !v.series ? progressLabel(v) : '']
    : [
        year,
        v.series ? `${show.videos.length} 集` : '电影',
        v.position > 0 && !watched ? `看到 ${clockTime(v.position)}` : '',
      ]
  return (
    <article className={`cinema-card${wide ? ' wide' : ''}`}>
      <div className="cinema-frame">
        <button
          className="cinema-art"
          title={label}
          aria-label={`${wide ? playLabel(v) : '查看详情'} ${label}`}
          onClick={() => (wide ? play(v) : open(v))}
        >
          <Cover video={v} account={account} still={wide && v.series} />
          {wide && (
            <span className="cinema-play">
              <PlayIcon video={v} />
            </span>
          )}
          {v.transfer ? null : !canWatch(v) ? (
            <span className="cinema-badge">待恢复</span>
          ) : watched ? (
            <span className="cinema-badge watched" aria-label="已看完">
              <Check size={15} />
            </span>
          ) : v.series && !individual ? (
            <span className="cinema-badge unwatched" title={`还有 ${remaining} 集未看完`}>
              {remaining}
            </span>
          ) : !wide && !!v.metadata?.score ? (
            <span className="cinema-badge score">
              <Star size={12} fill="currentColor" />
              {v.metadata.score.toFixed(1)}
            </span>
          ) : null}
          {v.favorite && !v.transfer && (
            <span className="cinema-heart" aria-label="已收藏">
              <Heart size={14} fill="currentColor" />
            </span>
          )}
          {!watched && <Progress video={v} />}
        </button>
        {v.transfer && <TaskStatus transfer={v.transfer} onTask={onTask} compact />}
        <div className="cinema-shortcuts">
          <button
            aria-label={v.favorite ? '取消收藏 ' + label : '收藏 ' + label}
            title={v.favorite ? '取消收藏' : v.series ? '收藏本集' : '收藏影片'}
            aria-pressed={!!v.favorite}
            disabled={busy}
            onClick={() => void update(v, 'favorite')}
          >
            <Heart size={16} fill={v.favorite ? 'currentColor' : 'none'} />
          </button>
          <button
            aria-label={(v.watched ? '标为未看 ' : '标为看完 ') + label}
            title={(v.series ? '本集' : '') + (v.watched ? '标为未看' : '标为看完')}
            aria-pressed={!!v.watched}
            disabled={busy}
            onClick={() => void update(v, v.watched ? 'reset' : 'watched')}
          >
            <CheckCircle2 size={17} />
          </button>
        </div>
        {!wide && (
          <button
            className="cinema-quick"
            aria-label={`${playLabel(v)} ${label}`}
            title={playLabel(v)}
            onClick={() => play(v)}
          >
            <PlayIcon video={v} />
          </button>
        )}
      </div>
      <button className="cinema-caption" onClick={() => open(v)} title={v.name}>
        <strong>{title}</strong>
        <small>{sub.filter(Boolean).join(' · ')}</small>
      </button>
    </article>
  )
}

type DetailProps = {
  show: Show
  video: Video
  collection?: Collection
  account: string
  back: () => void
  seasonOpen: boolean
  enterSeason: (v: Video) => void
  retry: () => void
  select: (v: Video) => void
  play: Play
  onTask: (id: string) => void
  match: (v: Video) => void
  openLibrary: () => void
}
export function Detail({
  show,
  video: v,
  collection,
  account,
  back,
  select,
  play,
  onTask,
  match,
  openLibrary,
  seasonOpen,
  enterSeason,
  retry,
}: DetailProps) {
  const { busy, update } = useVideoActions(account)
  const [expanded, setExpanded] = useState(false)
  usePlaybackPreparation(v.webdav ? undefined : v, account)
  const [posterFailed, setPosterFailed] = useState(false)
  const seasons = [...new Set(show.videos.map((x) => x.season))]
  const episodes = show.videos.filter((x) => x.season === v.season)
  const overview = v.series && seasons.length > 1 && !seasonOpen
  const detailsEnabled = !!(v.series && v.season && !overview && collection?.online && v.lookup && v.metadata)
  const client = useQueryClient()
  const [refreshing, setRefreshing] = useState(false)
  const detailKey = ['cinema-episodes', account, v.folder, v.lookup, v.season, v.metadata?.source, v.metadata?.id, v.artVersion]
  const detailPath = '/cinema/episodes/' + encodeURIComponent(v.id)
  const details = useQuery({
    queryKey: detailKey,
    queryFn: ({ signal }) =>
      api<EpisodeDetails>(detailPath + '?detail=1', undefined, 'GET', { signal }),
    enabled: detailsEnabled,
    refetchInterval: (query) => query.state.data?.pending && !query.state.error ? 3000 : false,
    staleTime: 5 * 60_000,
    retry: false,
  })
  async function refreshEpisodes() {
    setRefreshing(true)
    try {
      await client.cancelQueries({ queryKey: detailKey })
      const result = await api<EpisodeDetails>(detailPath + '/refresh?detail=1', {}, 'POST')
      client.setQueryData(detailKey, result)
    } catch (err) {
      toast.error((err as Error).message)
    } finally {
      setRefreshing(false)
    }
  }
  const byNumber = detailsEnabled ? details.data?.episodes : undefined
  const episodeData = Object.values(byNumber ?? {})
  const wikiPage = episodeData.find((item) => item.wiki_page)?.wiki_page
  const animeID = episodeData.find((item) => item.anime_id)?.anime_id
  const activeEpisode = byNumber?.[v.episode || 0]
  const loadingStills = !!(collection?.online && (!v.matched || (detailsEnabled && details.isLoading)))
  const counted = overview ? show.videos : episodes
  const completed = counted.filter((x) => x.watched).length
  const playable = canWatch(v)
  const resume = playable && !v.watched && v.position > 0
  const title = seasons.length > 1 ? seriesName(show) : displayName(v)
  const fileLink = '/files?folder=' + encodeURIComponent(v.parent_id) + '&locate=' + encodeURIComponent(v.id)
  const activeRow = useRef<HTMLDivElement>(null)
  const activeSeason = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    const button = activeSeason.current
    const track = button?.parentElement
    if (button && track) track.scrollLeft = button.offsetLeft - track.clientWidth / 2 + button.offsetWidth / 2
    const row = activeRow.current
    const list = row?.parentElement
    if (
      row &&
      list &&
      (row.offsetTop < list.scrollTop || row.offsetTop + row.offsetHeight > list.scrollTop + list.clientHeight)
    )
      list.scrollTop = row.offsetTop - list.clientHeight / 2 + row.offsetHeight / 2
  }, [v.season, v.id])
  const summary = v.metadata?.summary
  return (
    <motion.div
      className="cinema-detail"
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.25 }}
    >
      <nav className="cinema-trail" aria-label="影片位置">
        <button onClick={back}>
          <ArrowLeft size={17} />
          返回
        </button>
        {collection && (
          <>
            <ChevronRight size={15} />
            <button title={collection.path} onClick={openLibrary}>
              {libraryName(collection)}
            </button>
          </>
        )}
        <ChevronRight size={15} />
        {seasonOpen ? (
          <>
            <button onClick={back}>{title}</button>
            <ChevronRight size={15} />
            <span>{seasonLabel(v.season)}</span>
          </>
        ) : (
          <span>{title}</span>
        )}
      </nav>
      <section className="cinema-feature">
        <div className="cinema-backdrop">
          <Cover video={v} account={account} />
        </div>
        <div className="cinema-poster">
          <Cover video={v} account={account} onFailure={setPosterFailed} />
        </div>
        <div className="feature-title">
          <div className="cinema-meta">
            {v.series ? (
              <>
                <Tv size={17} />
                剧集
              </>
            ) : (
              <>
                <Film size={17} />
                电影
              </>
            )}
            {v.metadata?.date?.slice(0, 4) || v.year || ''}
            {v.series && (
              <span>
                {seasons.length} 季 · {show.videos.length} 集
              </span>
            )}
            {!!v.metadata?.score && (
              <span className="feature-score">
                <Star size={14} fill="currentColor" />
                {v.metadata.score.toFixed(1)}
              </span>
            )}
            {v.metadata && <FilmSource film={v.metadata} />}
          </div>
          <h2>
            {title}
            {seasonOpen ? ` · ${seasonLabel(v.season)}` : ''}
          </h2>
          {v.metadata?.original && v.metadata.original !== title && <p>{v.metadata.original}</p>}
        </div>
        <div className="feature-data">
          <div className="feature-status">
            {v.series && <strong>{[episode(v), activeEpisode?.name].filter(Boolean).join(' · ')}</strong>}
            <span>{progressLabel(v)}</span>
            {resume && !!v.duration && <Progress video={v} />}
            {!!v.played_at && <span>上次播放 {dateTime(v.played_at)}</span>}
          </div>
          {v.transfer && <TaskStatus transfer={v.transfer} onTask={onTask} />}
          <div className="cinema-actions">
            {(!v.transfer || playable) && (
              <button className="button primary" onClick={() => play(v)}>
                <PlayIcon video={v} />
                {resume && !v.transfer ? `从 ${clockTime(v.position)} 继续` : playLabel(v)}
              </button>
            )}
            {resume && (
              <button className="button secondary" onClick={() => play(v, true)}>
                <RotateCcw size={15} />
                从头播放
              </button>
            )}
            <IconButton
              label={v.favorite ? '取消收藏' : v.series ? '收藏本集' : '收藏影片'}
              disabled={busy}
              active={v.favorite}
              className="like-film"
              onClick={() => void update(v, 'favorite')}
            >
              <Heart size={19} fill={v.favorite ? 'currentColor' : 'none'} />
            </IconButton>
            <IconButton
              label={v.watched ? '标为未看' : '标为看完'}
              disabled={busy}
              active={!!v.watched}
              onClick={() => void update(v, v.watched ? 'reset' : 'watched')}
            >
              <CheckCircle2 size={20} />
            </IconButton>
            {!v.watched && !!(v.played_at || v.position) && (
              <IconButton label="重置播放记录" disabled={busy} onClick={() => void update(v, 'reset')}>
                <RefreshCw size={17} />
              </IconButton>
            )}
          </div>
          {collection?.online && (posterFailed || v.match_reason || !v.matched) && (
            <div role="status" className="match-reason">
              {posterFailed ? '在线海报加载失败，已尝试文件封面' : !v.matched ? '正在匹配影片资料…' : v.match_reason}
              {v.matched && (
                <button className="cinema-link" onClick={retry}>
                  <RefreshCw size={13} />
                  重试
                </button>
              )}
            </div>
          )}
          {summary && (
            <div className="feature-synopsis">
              <p className={expanded || summary.length <= 140 ? '' : 'clamped'}>{summary}</p>
              {summary.length > 140 && (
                <button className="cinema-link" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
                  {expanded ? '收起' : '展开简介'}
                </button>
              )}
            </div>
          )}
          <div className="feature-links">
            <Link to={fileLink} title={v.parent_path + '/' + v.name}>
              <Folder size={15} />
              <span>{v.name}</span>
              <ExternalLink size={13} />
            </Link>
            <span>{bytes(v.size)}</span>
            {v.webdav && <span className="dav-label">WebDAV 优先</span>}
            {collection?.online && (
              <button className="cinema-link" onClick={() => match(v)}>
                <Search size={14} />
                重新匹配
              </button>
            )}
          </div>
        </div>
      </section>
      {v.series && (
        <section className="cinema-seasons">
          <div className="cinema-section-head">
            <h2>{overview ? '季' : seasonOpen ? '分集' : seasonLabel(v.season)}</h2>
            <span className="cinema-count">
              已看 {completed} / {counted.length}
            </span>
            {!overview && loadingStills && <small className="episode-source" role="status">正在匹配分集…</small>}
            {detailsEnabled && details.isError && (
              <button className="episode-source" onClick={() => void details.refetch()}>分集加载失败 · 重试</button>
            )}
            {byNumber && !details.isError && !loadingStills && !episodeData.some((ep) => ep.name) && (
              <small className="episode-source">暂未获取到分集标题</small>
            )}
            {byNumber && !details.isError && (
              <>
                {details.data?.pending ? (
                  <small className="episode-source" role="status">正在翻译分集资料…</small>
                ) : (
                  <>
                    {details.data?.notice && !refreshing && <small className="episode-source">{details.data.notice}</small>}
                    <button className="episode-source" disabled={refreshing} onClick={() => void refreshEpisodes()}>
                      <RefreshCw size={12} className={refreshing ? 'spin' : ''} />
                      {refreshing ? '正在重新匹配…' : '重新获取中文资料'}
                    </button>
                  </>
                )}
              </>
            )}
            {animeID && (
              <a className="episode-source" href={'https://www.anibk.com/bk/' + animeID} target="_blank" rel="noreferrer">
                番组百科 <ExternalLink size={12} />
              </a>
            )}
            {wikiPage && (
              <a className="episode-source" href={'https://zh.wikipedia.org/?curid=' + wikiPage} target="_blank"
                rel="noreferrer" title="分集资料摘自中文维基百科，由条目贡献者以 CC BY-SA 4.0 授权，已简化排版并可能截短">
                中文维基百科 <ExternalLink size={12} />
              </a>
            )}
            {episodeData.some((ep) => ep.still) && (
              <a className="episode-source" href="https://www.tvmaze.com/" target="_blank" rel="noreferrer">
                剧照来自 TVmaze <ExternalLink size={12} />
              </a>
            )}
          </div>
          {overview && (
            <div className="season-tabs season-posters" role="group" aria-label="选择季">
              {seasons.map((season) => (
                <button
                  key={season}
                  ref={season === v.season ? activeSeason : undefined}
                  aria-pressed={v.season === season}
                  onClick={() => {
                    const seasonVideos = show.videos.filter((x) => x.season === season)
                    enterSeason(
                      show.current.season === season
                        ? show.current
                        : seasonVideos.find((x) => !x.watched) || seasonVideos[0],
                    )
                  }}
                >
                  <span className="season-art">
                    <Cover account={account} video={show.videos.find((x) => x.season === season)!} />
                    <b>{show.videos.filter((x) => x.season === season && !x.watched).length || <Check size={14} />}</b>
                  </span>
                  {seasonLabel(season)}
                </button>
              ))}
            </div>
          )}
          {!overview && (
            <div className="season-episodes">
              {episodes.map((x, i) => {
                const info = x.lookup === v.lookup ? byNumber?.[x.episode || 0] : undefined
                const name = [`第 ${x.episode || i + 1} 集`, info?.name].filter(Boolean).join(' · ')
                const duration = x.duration || info?.duration
                const meta = [info?.date, duration ? clockTime(duration) : ''].filter(Boolean).join(' · ')
                return (
                  <div
                    className="cinema-episode"
                    key={x.id}
                    ref={v.id === x.id ? activeRow : undefined}
                    data-active={x.id === v.id}
                  >
                    <button
                      className="episode-play"
                      aria-label={`${playLabel(x)} ${name}`}
                      title={playLabel(x)}
                      onClick={() => {
                        select(x)
                        play(x)
                      }}
                    >
                      <Cover video={x} account={account} still episodeStill={info?.still} loadingStill={loadingStills} />
                      <span>
                        <PlayIcon video={x} />
                      </span>
                      <Progress video={x} />
                    </button>
                    <button className="episode-info" title={x.name} aria-pressed={v.id === x.id} onClick={() => select(x)}>
                      <strong>
                        {name}
                        {info?.translated && <small className="episode-translation">AI 翻译</small>}
                        {x.favorite && <Heart size={13} fill="currentColor" />}
                        {!x.transfer && !canWatch(x) && <small>待恢复</small>}
                      </strong>
                      {x.transfer && <small title={x.transfer.message}>{cinemaTask(x.transfer).text}</small>}
                      {info && meta && <span className="episode-meta">{meta}</span>}
                      {info?.summary ? (
                        <span className="episode-summary">{info.summary}</span>
                      ) : info?.original && info.original !== info.name ? (
                        <span>{info.original}</span>
                      ) : !info?.name && !/^\d+\.\w+$/.test(x.name) && <span>{x.name}</span>}
                    </button>
                    <div className="episode-time">
                      {progressLabel(x)}
                      {!!x.position && !x.watched && <Progress video={x} />}
                    </div>
                    <IconButton
                      label={`${name}${x.watched ? '标为未看' : '标为看完'}`}
                      active={!!x.watched}
                      disabled={busy}
                      onClick={() => void update(x, x.watched ? 'reset' : 'watched')}
                    >
                      <CheckCircle2 size={18} />
                    </IconButton>
                  </div>
                )
              })}
            </div>
          )}
        </section>
      )}
    </motion.div>
  )
}
