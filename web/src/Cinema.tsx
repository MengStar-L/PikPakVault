import { FolderField } from './FolderPicker'
import { usePlaybackPreparation } from './usePlaybackPreparation'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { motion } from 'motion/react'
import { toast } from 'sonner'
import {
  Check,
  CheckCircle2,
  ChevronRight,
  Clapperboard,
  Clock3,
  ExternalLink,
  Film,
  Folder,
  FolderPlus,
  History,
  Info,
  LibraryBig,
  LoaderCircle,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Settings2,
  Star,
  Trash2,
  Tv,
  WifiOff,
  X,
} from 'lucide-react'
import { api, bytes, dateTime } from './api'
import { Confirm, EmptyState, ErrorState, IconButton, Loading, Modal } from './components'
import { MediaViewer, RecoveryDialog } from './dialogs'
import { TaskDetail } from './TaskDetail'
import {
  canWatch,
  clockTime,
  displayName,
  episode,
  groupShows,
  nextEpisode,
  playLabel,
  progress,
  progressLabel,
  coverSource,
} from './cinemaModel'
import type { Collection, FilmInfo, Library, Show, Video } from './cinemaModel'
import './cinema.css'

const kinds = { auto: '自动识别', movies: '电影', series: '剧集 / 番剧' }
const tabs = {
  home: '精选',
  all: '全部影片',
  series: '剧集',
  movies: '电影',
  continue: '继续观看',
  recent: '最近播放',
  watched: '已看完',
}
type Tab = keyof typeof tabs
type Match = { metadata?: FilmInfo; offline?: boolean }
const endpoint = (v: Video) => '/cinema/match/' + encodeURIComponent(v.id)

function Cover({ video: v, account }: { video: Video; account: string }) {
  const remote = v.metadata?.poster
  const thumbnail = `/api/v1/files/${encodeURIComponent(v.id)}/thumbnail`
  const fallback =
    v.remote_id && ['present', 'drift'].includes(v.state)
      ? thumbnail
      : `${thumbnail}?cinema=1&account=${encodeURIComponent(account)}&remote=${encodeURIComponent(v.remote_id || '')}`
  const [errors, setErrors] = useState<string[]>([])
  useEffect(() => {
    if (!errors.length) return
    const retry = () => setErrors([])
    window.addEventListener('online', retry)
    return () => window.removeEventListener('online', retry)
  }, [errors.length])
  const src = coverSource(remote, v.matched, fallback, errors)
  return (
    <span className={`cinema-cover palette-${(v.title.codePointAt(0) || 0) % 5}`}>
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
        !v.matched && <i />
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

function FolderEditor({ initial, close, done }: { initial: Collection; close: () => void; done: () => void }) {
  const [id, setID] = useState(initial.id)
  const [kind, setKind] = useState(initial.kind)
  const [online, setOnline] = useState(initial.online)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const editing = !!initial.path
  async function save() {
    setBusy(true)
    setError('')
    try {
      await api('/cinema/folders/' + encodeURIComponent(id), { kind, online }, 'PUT')
      toast.success(editing ? '目录设置已更新' : '已添加到影视库')
      done()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal open title={editing ? '目录设置' : '添加影视文件夹'} onClose={close}>
      <div className="modal-body cinema-editor">
        {editing ? (
          <strong>{initial.path}</strong>
        ) : (
          <FolderField label="影视目录" readOnly value={id} onChange={setID} disabled={busy} />
        )}
        <div className="cinema-kind">
          {(Object.keys(kinds) as Collection['kind'][]).map((k) => (
            <button key={k} aria-pressed={kind === k} onClick={() => setKind(k)}>
              {kinds[k]}
            </button>
          ))}
        </div>
        <label>
          <input type="checkbox" checked={online} onChange={(e) => setOnline(e.target.checked)} />
          优先联网匹配海报和简介
        </label>
        {online && <small>提取的片名会发送给 Bangumi，剧集还可能查询 TVmaze。私人目录可关闭。</small>}
        {id === 'root' && <small>当前选择包含「我的文件」下所有已管理的视频。</small>}
        {error && (
          <p role="alert" className="inline-error">
            {error}
          </p>
        )}
      </div>
      <div className="modal-actions">
        <button className="button secondary" onClick={close}>
          取消
        </button>
        <button className="button primary" disabled={busy || !id} onClick={save}>
          {editing ? '保存设置' : '添加到影视库'}
        </button>
      </div>
    </Modal>
  )
}

function MatchEditor({ video, close, done }: { video: Video; close: () => void; done: () => void }) {
  const [text, setText] = useState(video.title)
  const [results, setResults] = useState<FilmInfo[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function lookup(pick?: FilmInfo, refresh = false) {
    setBusy(true)
    setError('')
    try {
      const r = await api<Match & { results?: FilmInfo[] }>(
        endpoint(video),
        refresh ? { refresh: true } : { query: text.trim(), source: pick?.source, choose: pick?.id },
      )
      if (r.offline) throw Error('暂时无法连接资料源，已保留原有信息')
      if (pick || refresh) {
        done()
        toast.success(r.metadata ? '影片信息已更新' : '没有精确匹配，使用文件封面')
      } else setResults(r.results || [])
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal open title="匹配影片信息" onClose={close} subtitle="同片名、年份和类型的影片共用匹配结果">
      <div className="modal-body">
        <form
          className="cinema-match"
          onSubmit={(e) => {
            e.preventDefault()
            void lookup()
          }}
        >
          <input
            autoFocus
            disabled={busy}
            aria-label="搜索网上片名"
            value={text}
            onChange={(e) => {
              setText(e.target.value)
              setResults(null)
            }}
            maxLength={120}
          />
          <button type="submit" className="button primary" disabled={busy || !text.trim()}>
            {busy ? <LoaderCircle size={15} className="spin" /> : <Search size={15} />}搜索
          </button>
        </form>
        {results?.map((f) => (
          <button className="cinema-option" disabled={busy} key={f.source + f.id} onClick={() => void lookup(f)}>
            {f.poster ? <img src={f.poster} alt="" referrerPolicy="no-referrer" /> : <Film size={24} />}
            <span>
              <strong>{f.name}</strong>
              <small>
                {[f.original !== f.name && f.original, f.date?.slice(0, 4), f.source].filter(Boolean).join(' · ')}
              </small>
            </span>
            <ChevronRight size={16} />
          </button>
        ))}
        {results?.length === 0 && <p>没有匹配结果，试试其他译名。</p>}
        {error && (
          <p className="inline-error" role="alert">
            {error}
          </p>
        )}
      </div>
      <div className="modal-actions">
        <button disabled={busy} className="button secondary" onClick={() => void lookup(undefined, true)}>
          恢复自动匹配
        </button>
      </div>
    </Modal>
  )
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

function Detail({
  show,
  initialID,
  account,
  online,
  close,
  play,
  match,
}: {
  show: Show
  initialID: string
  account: string
  online: boolean
  close: () => void
  play: (v: Video) => void
  match: (v: Video) => void
}) {
  const client = useQueryClient()
  const navigate = useNavigate()
  const [choice, setChoice] = useState(initialID)
  const v = show.videos.find((x) => x.id === choice) || show.current
  const [busy, setBusy] = useState(false)
  usePlaybackPreparation(v, account)
  const seasons = [...new Set(show.videos.map((x) => x.season))]
  async function history(action: 'reset' | 'watched') {
    try {
      setBusy(true)
      await api('/cinema/history/' + encodeURIComponent(v.id), { action }, 'PATCH')
      await Promise.all(['cinema', 'files', 'media', 'detail'].map((key) => client.invalidateQueries({ queryKey: [key] })))
      toast.success(action === 'reset' ? '已清除该视频的播放记录' : '已标记为看完')
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal open wide className="cinema-detail" title={displayName(v)} onClose={close}>
      <div className="modal-body">
        <div className="cinema-summary">
          <Cover video={v} account={account} />
          <div>
            <div className="cinema-meta">
              {v.series ? <Tv size={16} /> : <Film size={16} />}
              {v.series ? '剧集' : '电影'} {v.metadata?.date?.slice(0, 4) || v.year}
              {!!v.metadata?.score && (
                <span>
                  <Star size={14} fill="currentColor" />
                  {v.metadata.score.toFixed(1)}
                </span>
              )}
              {v.metadata && <FilmSource film={v.metadata} />}
            </div>
            {v.metadata?.original && v.metadata.original !== displayName(v) && <h3>{v.metadata.original}</h3>}
            {v.metadata?.summary && <p>{v.metadata.summary}</p>}
            {online && (
              <button className="cinema-link" onClick={() => match(v)}>
                <Search size={13} />
                重新匹配
              </button>
            )}
          </div>
        </div>
        <div className="cinema-current">
          <strong>{v.name}</strong>
          <button
            onClick={() =>
              navigate('/files?folder=' + encodeURIComponent(v.parent_id) + '&locate=' + encodeURIComponent(v.id))
            }
          >
            <Folder size={14} />
            {v.parent_path} <ExternalLink size={13} />
          </button>
          <Progress video={v} />
          <small>
            {progressLabel(v)} · {bytes(v.size)}
            {v.played_at ? ' · 上次播放 ' + dateTime(v.played_at) : ''}
          </small>
          <div className="cinema-actions">
            <button className="button primary" onClick={() => play(v)}>
              <Play size={15} fill="currentColor" />
              {playLabel(v)}
            </button>
            {!v.watched && (
              <button className="button secondary" disabled={busy} onClick={() => history('watched')}>
                <CheckCircle2 size={15} />
                标为看完
              </button>
            )}
            {(v.watched || !!v.played_at || !!v.position) && (
              <button className="button secondary" disabled={busy} onClick={() => history('reset')}>
                <RotateCcw size={14} />
                重置记录
              </button>
            )}
          </div>
        </div>
        {v.series && (
          <>
            <div className="cinema-section-head">
              <h3>选集 · {show.videos.length} 集</h3>
              {seasons.length > 1 && (
                <select
                  value={v.season}
                  aria-label="选择季"
                  onChange={(e) => setChoice(show.videos.find((x) => x.season === Number(e.target.value))!.id)}
                >
                  {seasons.map((s) => (
                    <option key={s} value={s}>
                      第 {s} 季
                    </option>
                  ))}
                </select>
              )}
            </div>
            <div className="cinema-episodes">
              {show.videos
                .filter((x) => x.season === v.season)
                .map((x) => (
                  <button title={x.name} key={x.id} aria-pressed={choice === x.id} onClick={() => setChoice(x.id)}>
                    {x.watched && <Check size={14} />}
                    <span>{x.episode ? `第 ${x.episode} 集` : x.name}</span>
                    <Progress video={x} />
                  </button>
                ))}
            </div>
          </>
        )}
      </div>
    </Modal>
  )
}

function byActivity(a: Show, b: Show) {
  return (b.last?.played_at || 0) - (a.last?.played_at || 0)
}
const blank: Collection = { id: '', kind: 'auto', online: true, path: '', inactive: false }

export default function CinemaPage({ account }: { account: string }) {
  const [params, setParams] = useSearchParams()
  const [tab, setTab] = useState<Tab>('home')
  const [folder, setFolder] = useState('')
  const [search, setSearch] = useState('')
  const [editor, setEditor] = useState<Collection | null>(null)
  const [manage, setManage] = useState(false)
  const [remove, setRemove] = useState<Collection | null>(null)
  const [detail, setDetail] = useState<string>('')
  const [match, setMatch] = useState<Video | null>(null)
  const [player, setPlayer] = useState<Video | null>(null)
  const [recover, setRecover] = useState<string[] | null>(null)
  const [task, setTask] = useState<string | null>(null)
  const [limit, setLimit] = useState(48)
  const [offline, setOffline] = useState(false)
  const client = useQueryClient()
  const [order, setOrder] = useState('new')
  const q = useQuery({ queryKey: ['cinema', account], queryFn: () => api<Library>('/cinema'), staleTime: 0 })
  const loading = q.isLoading
  const data = q.data
  const addID = params.get('add')
  useEffect(() => {
    if (addID && data) {
      setEditor(data.folders.find((x) => x.id === addID) || { ...blank, id: addID })
      setParams({}, { replace: true })
    }
  }, [addID, data, setParams])
  const folders = data?.folders || []
  useEffect(() => {
    if (folder && data && !data.folders.some((f) => f.id === folder)) setFolder('')
  }, [folder, data])
  const shows = useMemo(() => {
    const videos = (data?.items || [])
      .filter((v) => !folder || v.folder === folder)
      .map((v) => {
        if (!v.lookup) return v
        return { ...v, matched: v.matched || offline, metadata: data?.metadata[v.lookup] }
      })
    return groupShows(videos)
  }, [data, folder, offline])
  const filtered = useMemo(() => {
    const needle = search.trim().toLowerCase()
    return shows.filter(
      (s) =>
        !needle ||
        s.videos.some((v) =>
          [v.title, v.name, v.metadata?.name, v.metadata?.original].some((name) => name?.toLowerCase().includes(needle)),
        ),
    )
  }, [shows, search])
  const ongoing = filtered.filter((s) => !s.finished && (s.current.position > 0 || s.last?.watched)).sort(byActivity)
  const recent = filtered
    .flatMap((s) => s.videos.filter((v) => v.played_at).map((v) => ({ ...s, key: v.id, current: v, last: v })))
    .sort(byActivity)
  const mode = search.trim() && tab === 'home' ? 'all' : tab
  const featured = mode === 'home' ? ongoing[0] || filtered[0] : undefined
  let list =
    mode === 'recent'
      ? recent
      : mode === 'continue'
        ? ongoing
        : filtered.filter((s) =>
            mode === 'movies'
              ? !s.current.series
              : mode === 'series'
                ? s.current.series
                : mode === 'watched'
                  ? s.finished
                  : true,
          )
  if (mode !== 'recent' && mode !== 'continue' && order === 'name')
    list = [...list].sort((a, b) => displayName(a.current).localeCompare(displayName(b.current), 'zh', { numeric: true }))
  const visible = list.slice(0, limit)
  const selected = detail ? shows.find((s) => s.videos.some((v) => v.id === detail)) : undefined
  const queue = [
    ...(selected ? [selected] : []),
    ...(featured ? [featured] : []),
    ...(mode === 'home' ? [...ongoing.slice(0, 8), ...recent.slice(0, 8)] : []),
    ...visible,
  ]
  const pending = queue.map((s) => s.current).find((v) => !v.matched)
  const pendingID = pending?.id,
    key = pending?.lookup

  // Query only displayed titles, sequentially. Never fetch PikPak art while
  // an online result is pending, and share one response across episodes.
  useEffect(() => {
    if (!pendingID || !key || player || editor || match) return
    const controller = new AbortController()
    const timer = setTimeout(async () => {
      try {
        const result = await api<Match>('/cinema/match/' + encodeURIComponent(pendingID), {}, 'POST', {
          signal: controller.signal,
        })
        if (controller.signal.aborted) return
        if (result.offline) {
          setOffline(true)
          return
        }
        client.setQueryData<Library>(['cinema', account], (prev) => {
          if (!prev || !prev.items.some((v) => v.lookup === key)) return prev
          const metadata = { ...prev.metadata }
          if (result.metadata) metadata[key] = result.metadata
          else delete metadata[key]
          return { ...prev, metadata, items: prev.items.map((v) => (v.lookup === key ? { ...v, matched: true } : v)) }
        })
      } catch {
        if (!controller.signal.aborted) setOffline(true)
      }
    }, 100)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [pendingID, key, player, editor, match, account, client])
  useEffect(() => {
    if (!offline) return
    const retry = () => setOffline(false)
    const timer = window.setTimeout(retry, 60000)
    window.addEventListener('online', retry)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('online', retry)
    }
  }, [offline])
  async function reload() {
    await q.refetch()
    setOffline(false)
  }
  function play(v: Video) {
    if (v.transfer) setTask(v.transfer.job_id)
    else if (!canWatch(v)) setRecover([v.id])
    else setPlayer(v)
  }
  async function removeFolder() {
    if (!remove) return
    try {
      await api('/cinema/folders/' + encodeURIComponent(remove.id), {}, 'DELETE')
      if (folder === remove.id) setFolder('')
      await reload()
      toast.success('已从影视库移除，文件和播放记录已保留')
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setRemove(null)
    }
  }
  const top = useRef<HTMLDivElement>(null)
  function changeTab(t: Tab) {
    setTab(t)
    setLimit(48)
    top.current?.scrollTo({ top: 0 })
  }
  function card(show: Show, wide = false) {
    const v = show.current
    const watched = mode === 'recent' || wide ? v.watched : show.finished
    return (
      <article className={`cinema-card${wide ? ' wide' : ''}`} key={show.key}>
        <button
          className="cinema-art"
          onClick={() => (wide || mode === 'recent' ? play(v) : setDetail(v.id))}
          title={v.name}
          aria-label={`${wide ? playLabel(v) : '查看'} ${displayName(v)} ${episode(v)}`}
        >
          <Cover video={v} account={account} />
          {watched ? (
            <span className="cinema-badge watched">
              <Check size={14} />
              已看完
            </span>
          ) : !canWatch(v) ? (
            <span className="cinema-badge">{v.transfer ? '传输中' : '待恢复'}</span>
          ) : !wide && !!v.metadata?.score ? (
            <span className="cinema-badge score">
              <Star size={12} fill="currentColor" />
              {v.metadata.score.toFixed(1)}
            </span>
          ) : null}
          <span className="cinema-hover">
            {wide || mode === 'recent' ? <Play size={25} fill="currentColor" /> : <Info size={25} />}
          </span>
          {!watched && <Progress video={v} />}
        </button>
        <button className="cinema-caption" onClick={() => setDetail(v.id)} title={v.name}>
          <strong>{displayName(v)}</strong>
          <small>
            {wide || mode === 'recent'
              ? [episode(v), mode === 'recent' ? dateTime(v.played_at || 0) : progressLabel(v)].filter(Boolean).join(' · ')
              : [
                  v.metadata?.date?.slice(0, 4) || v.year,
                  v.series ? `${show.videos.length} 集` : '电影',
                  v.position > 0 && !watched ? `看到 ${clockTime(v.position)}` : '',
                ]
                  .filter(Boolean)
                  .join(' · ')}
          </small>
        </button>
      </article>
    )
  }
  function rail(title: string, values: Show[], target: Tab) {
    if (!values.length) return null
    return (
      <section className="cinema-rail">
        <div className="cinema-section-head">
          <h2>{title}</h2>
          <button onClick={() => changeTab(target)}>
            查看全部 <ChevronRight size={15} />
          </button>
        </div>
        <div className="cinema-strip">{values.slice(0, 8).map((s) => card(s, true))}</div>
      </section>
    )
  }
  const hero = featured?.current
  const next = nextEpisode(shows, player)
  return (
    <div className="scroll-page cinema" ref={top}>
      <div className="cinema-controls">
        <div className="cinema-search">
          <Search size={16} />
          <input
            aria-label="搜索影视库"
            value={search}
            placeholder="搜索片名、剧集或文件名"
            onChange={(e) => {
              setSearch(e.target.value)
              setLimit(48)
            }}
          />
          {search && (
            <button aria-label="清除搜索" onClick={() => setSearch('')}>
              <X size={15} />
            </button>
          )}
        </div>
        <select
          aria-label="选择影视目录"
          value={folder}
          onChange={(e) => {
            setFolder(e.target.value)
            setLimit(48)
          }}
        >
          <option value="">全部目录</option>
          {folders.map((f) => (
            <option key={f.id} value={f.id}>
              {f.path}
            </option>
          ))}
        </select>
        <IconButton label="刷新影视库" onClick={() => void reload()}>
          <RefreshCw size={17} className={q.isFetching ? 'spin' : ''} />
        </IconButton>
        {!!folders.length && (
          <IconButton label="管理目录" onClick={() => setManage(true)}>
            <Settings2 size={18} />
          </IconButton>
        )}
        <button className="button primary" onClick={() => setEditor(blank)}>
          <Plus size={17} />
          添加文件夹
        </button>
      </div>
      {loading ? (
        <Loading />
      ) : q.error ? (
        <ErrorState error={q.error} retry={() => void q.refetch()} />
      ) : !folders.length ? (
        <div className="cinema-empty">
          <div>
            <span>
              <Clapperboard size={52} />
            </span>
            <h2>创建你的影视库</h2>
            <p>选择已管理的文件夹，自动整理电影和剧集。</p>
            <button className="button primary" onClick={() => setEditor(blank)}>
              <FolderPlus size={17} />
              选择文件夹
            </button>
          </div>
        </div>
      ) : (
        <>
          <nav className="cinema-tabs">
            {(Object.keys(tabs) as Tab[]).map((t) => (
              <button
                key={t}
                aria-pressed={mode === t}
                onClick={() => {
                  if (t === 'home') setSearch('')
                  changeTab(t)
                }}
              >
                {tabs[t]}
              </button>
            ))}
          </nav>
          {offline && (
            <button className="cinema-link" onClick={() => void reload()}>
              <WifiOff size={14} />
              部分资料暂时不可用 · 重试
            </button>
          )}
          {hero && (
            <motion.section
              key={hero.id}
              initial={{ opacity: 0, y: 5 }}
              animate={{ opacity: 1, y: 0 }}
              className="cinema-hero"
            >
              <Cover video={hero} account={account} />
              <div className="cinema-hero-copy">
                <div className="cinema-kicker">
                  {ongoing.length ? (
                    <>
                      <History size={16} />
                      接着看
                    </>
                  ) : (
                    <>
                      <Clapperboard size={16} />
                      最近添加
                    </>
                  )}
                </div>
                <h2>{displayName(hero)}</h2>
                <div className="cinema-meta">
                  {hero.metadata?.date?.slice(0, 4) || hero.year} {hero.series ? episode(hero) : '电影'}{' '}
                  {hero.position > 0 && progressLabel(hero)}{' '}
                  {!!hero.metadata?.score && (
                    <span>
                      <Star size={14} fill="currentColor" />
                      {hero.metadata.score.toFixed(1)}
                    </span>
                  )}{' '}
                  {hero.metadata && <FilmSource film={hero.metadata} />}
                </div>
                {hero.metadata?.summary && <p>{hero.metadata.summary}</p>}
                <div className="cinema-actions">
                  <button className="button primary" onClick={() => play(hero)}>
                    <Play size={16} fill="currentColor" />
                    {playLabel(hero)}
                  </button>
                  <button className="button secondary" onClick={() => setDetail(hero.id)}>
                    <Info size={16} />
                    {hero.series ? '详情与选集' : '影片详情'}
                  </button>
                </div>
              </div>
            </motion.section>
          )}
          {mode === 'home' && rail('继续观看', ongoing, 'continue')}
          {mode === 'home' && rail('最近播放', recent, 'recent')}
          <section>
            <div className="cinema-section-head">
              <h2>
                {mode === 'home' ? '最近添加' : tabs[mode]} <small>{list.length}</small>
              </h2>
              {pending && (
                <span className="cinema-link">
                  <LoaderCircle className="spin" size={14} />
                  匹配资料
                </span>
              )}
              {mode !== 'continue' && mode !== 'recent' && mode !== 'home' && (
                <select value={order} aria-label="影片排序" onChange={(e) => setOrder(e.target.value)}>
                  <option value="new">最新添加</option>
                  <option value="name">片名排序</option>
                </select>
              )}
            </div>
            {!list.length ? (
              <EmptyState
                icon={search ? Search : mode === 'recent' ? Clock3 : LibraryBig}
                title={search ? '没有匹配的影片' : !shows.length ? '该目录下暂无视频' : '暂无相关记录'}
              />
            ) : (
              <div className="cinema-grid">{visible.map((s) => card(s))}</div>
            )}
            {list.length > limit && (
              <button className="button secondary cinema-more" onClick={() => setLimit((v) => v + 48)}>
                显示更多 · 剩余 {list.length - limit}
              </button>
            )}
          </section>
        </>
      )}
      {manage && (
        <Modal open title="管理影视目录" onClose={() => setManage(false)}>
          <div className="modal-body">
            {folders.map((f) => (
              <div key={f.id} className="cinema-option">
                <Folder size={20} />
                <span>
                  <strong>{f.path}</strong>
                  <small>
                    {kinds[f.kind]} · {f.inactive ? '目录已删除' : f.online ? '联网优先' : '仅本地'} ·{' '}
                    {data?.items.filter((v) => v.folder === f.id).length} 个视频
                  </small>
                </span>
                <IconButton label="修改目录设置" onClick={() => setEditor(f)}>
                  <Settings2 size={16} />
                </IconButton>
                <IconButton label="移出影视库" onClick={() => setRemove(f)}>
                  <Trash2 size={16} />
                </IconButton>
              </div>
            ))}
          </div>
        </Modal>
      )}
      {editor && (
        <FolderEditor
          initial={editor}
          close={() => setEditor(null)}
          done={() => {
            setEditor(null)
            setManage(false)
            setFolder('')
            setSearch('')
            changeTab('home')
            void reload()
          }}
        />
      )}
      <Confirm open={!!remove} title="移出影视库？" label="移出" onClose={() => setRemove(null)} confirm={removeFolder}>
        <p>{remove?.path} 下的原文件和播放记录都会保留。</p>
      </Confirm>
      {selected && (
        <Detail
          key={detail}
          initialID={detail}
          show={selected}
          online={!!folders.find((f) => f.id === selected.current.folder)?.online}
          account={account}
          close={() => setDetail('')}
          play={play}
          match={setMatch}
        />
      )}
      {match && (
        <MatchEditor
          video={match}
          close={() => setMatch(null)}
          done={() => {
            setMatch(null)
            void reload()
          }}
        />
      )}
      {player && (
        <MediaViewer
          key={account + ':' + player.id}
          account={account}
          file={player}
          onClose={() => setPlayer(null)}
          next={
            next
              ? {
                  name: next.name,
                  open: () => {
                    setPlayer(null)
                    if (detail) setDetail(next.id)
                    play(next)
                  },
                }
              : undefined
          }
        />
      )}
      <RecoveryDialog ids={recover} onClose={() => setRecover(null)} />
      {task && <TaskDetail jobID={task} onClose={() => setTask(null)} />}
    </div>
  )
}
