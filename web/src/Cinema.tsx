import { FolderField } from './FolderPicker'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { motion } from 'motion/react'
import { toast } from 'sonner'
import {
  ArrowLeft,
  ChevronRight,
  Clapperboard,
  Film,
  Folder,
  FolderPlus,
  LibraryBig,
  LoaderCircle,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  Trash2,
  WifiOff,
  X,
} from 'lucide-react'
import { api } from './api'
import { davEndpoint, emptyDAV, rememberDAV, clearDAV, type DavConfig } from './webdav'
import { Confirm, EmptyState, ErrorState, IconButton, Loading, Modal } from './components'
import { MediaViewer, RecoveryDialog } from './dialogs'
import { TaskDetail } from './TaskDetail'
import { canWatch, cinemaRefreshInterval, groupShows, nextEpisode, sections, viewingRows, browseShows, libraryName } from './cinemaModel'
import type { Collection, FilmInfo, Library, Show, Video, Section } from './cinemaModel'
import { Detail, Shelf, LibraryTile, FilmCard } from './CinemaBrowse'
import './cinema.css'

const kinds = { auto: '自动识别', movies: '电影', series: '剧集 / 番剧' }
type Match = { metadata?: FilmInfo; offline?: boolean; reason?: string }
const endpoint = (v: Video) => '/cinema/match/' + encodeURIComponent(v.id)

function FolderEditor({ initial, close, done }: { initial: Collection; close: () => void; done: () => void }) {
  const [id, setID] = useState(initial.id)
  const [kind, setKind] = useState(initial.kind)
  const [online, setOnline] = useState(initial.online)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const editing = !!initial.path
  const [dav, setDAV] = useState<DavConfig>(emptyDAV)
  const [loadingDAV, setLoadingDAV] = useState(!!initial.webdav)
  const [testing, setTesting] = useState(false)
  const [tested, setTested] = useState(false)
  useEffect(() => {
    if (!initial.webdav) return
    const abort = new AbortController()
    api<DavConfig>(davEndpoint(initial.id), undefined, 'GET', { signal: abort.signal })
      .then(value => { setDAV(value); setLoadingDAV(false) })
      .catch(() => { if (!abort.signal.aborted) setError('无法读取 WebDAV 设置，请重新打开目录设置') })
    return () => abort.abort()
  }, [initial.id, initial.webdav])
  function changeDAV(patch: Partial<DavConfig>) {
    setDAV({ ...dav, ...patch })
    setTested(false)
    setError('')
  }
  async function testDAV() {
    setTesting(true)
    setError('')
    setTested(false)
    try {
      await api(davEndpoint(id) + '/test', dav)
      setTested(true)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setTesting(false)
    }
  }
  async function save() {
    setBusy(true)
    setError('')
    try {
      const webdav = dav.enabled ? dav : initial.webdav ? {enabled:false} : undefined
      await api('/cinema/folders/' + encodeURIComponent(id), { kind, online, webdav }, 'PUT')
      if (dav.enabled && dav.password && dav.username) {
        const root = new URL(dav.direct.trim())
        root.pathname = root.pathname.replace(/\/*$/, '/')
        rememberDAV(root.href, dav.username.trim(), dav.password)
      }
      if (initial.webdav && !dav.enabled) clearDAV()
      if (dav.enabled && dav.direct.trim().startsWith('http://')) toast.info('首次添加 HTTP 内网地址后，请刷新网页再播放')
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
        {online && <small>片名用于查询 Bangumi、TVmaze，已匹配的剧名还可用于查询番组百科和中文维基百科。私人目录可关闭。</small>}
        {id === 'root' && <small>当前选择包含「我的文件」下所有已管理的视频。</small>}
        <section className="dav-config">
          <label>
            <input type="checkbox" checked={dav.enabled} disabled={loadingDAV || testing || busy}
              onChange={e => changeDAV({ enabled: e.target.checked })} />
            优先从 WebDAV 播放
          </label>
          {dav.enabled && <fieldset disabled={testing || busy}>
            <label>外部检查地址（HTTP / HTTPS）
              <input type="url" autoComplete="off" placeholder="https://dav.example.com/电影/" value={dav.url}
                onChange={e => changeDAV({ url: e.target.value })} />
            </label>
            {/^http:\/\//i.test(dav.url.trim()) && <small className="danger-text" role="status">外部检查使用 HTTP，文件路径和登录凭据会明文传输。公网建议使用 HTTPS。</small>}
            <label>内部播放地址
              <input type="url" autoComplete="off" placeholder="https://nas.home.example.com/电影/" value={dav.direct}
                onChange={e => changeDAV({ direct: e.target.value })} />
            </label>
            <div className="dav-credentials">
              <label>WebDAV 用户名
                <input value={dav.username} autoComplete="off" placeholder="只读账号" onChange={e => changeDAV({ username:e.target.value })} />
              </label>
              <label>密码
                <input type="password" value={dav.password || ''} autoComplete="new-password" maxLength={2048}
                  placeholder={initial.webdav ? '不修改请留空' : 'WebDAV 密码'} onChange={e => changeDAV({password:e.target.value})} />
              </label>
            </div>
            <small>两个地址指向同一文件夹。按相对路径和大小匹配，内网不可用时可回退到已保存的 PikPak 文件。</small>
            {!window.isSecureContext && <small className="danger-text">请用 HTTPS 打开 Vault，当前网页无法启用直连。</small>}
            {dav.direct.trim().startsWith('http://') && <small className="danger-text">HTTP 在局域网内明文传输密码。建议使用 HTTPS，部分浏览器会阻止 HTTP 直连。</small>}
            <div className="dav-test">
              <button type="button" className="button secondary small" disabled={!id || !dav.url || !dav.direct} onClick={testDAV}>
                {testing ? '检查中…' : '测试外部检查地址'}
              </button>
              {tested && <span role="status">服务器可读取目录</span>}
            </div>
          </fieldset>}
        </section>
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
        <button className="button primary" disabled={busy || loadingDAV || testing || !id || (dav.enabled && (!dav.url.trim() || !dav.direct.trim()))} onClick={save}>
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
      if (r.offline) throw Error(r.reason || '暂时无法连接资料源，已保留原有信息')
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
    <Modal open title="匹配影片信息" onClose={close} subtitle={video.series ? `第 ${video.season} 季共用匹配结果` : '同片名、年份和类型的影片共用匹配结果'}>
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

const blank: Collection = { id: '', kind: 'auto', online: true, path: '', inactive: false }

const nav: Section[] = ['home', 'all', 'movies', 'series', 'favorites', 'recent']
const views: Section[] = ['all', 'movies', 'series', 'favorites', 'recent', 'continue', 'next', 'watched']
const homeLimit = 12

export default function CinemaPage({ account }: { account: string }) {
  const [params, setParams] = useSearchParams()
  const location = useLocation()
  const navigate = useNavigate()
  const folder = params.get('library') || ''
  const search = params.get('q') || ''
  const seasonOpen = params.get('season') === '1'
  const detail = params.get('item') || ''
  const order = params.get('sort') || 'new'
  const watch = params.get('status') || ''
  const section = params.get('section') as Section
  const mode: Section = views.includes(section) ? section : search.trim() || folder ? 'all' : 'home'
  const top = useRef<HTMLDivElement>(null)
  const scroll = useRef<{ y: number; x: number[] }>({ y: 0, x: [] })
  const [fromStart, setFromStart] = useState(false)
  const [editor, setEditor] = useState<Collection | null>(null)
  const [manage, setManage] = useState(false)
  const [remove, setRemove] = useState<Collection | null>(null)
  const [match, setMatch] = useState<Video | null>(null)
  const [player, setPlayer] = useState<Video | null>(null)
  const [recover, setRecover] = useState<string[] | null>(null)
  const [task, setTask] = useState<string | null>(null)
  const [limit, setLimit] = useState(48)
  const [failures, setFailures] = useState<Record<string, string>>({})
  const [retryKeys, setRetryKeys] = useState<Set<string>>(new Set())
  const [artVersion, setArtVersion] = useState(0)
  useEffect(() => {
    setFailures({})
    setRetryKeys(new Set())
  }, [account])
  const client = useQueryClient()
  const q = useQuery({
    queryKey: ['cinema', account],
    queryFn: ({signal}) => api<Library>('/cinema', undefined, 'GET', {signal}),
    staleTime: 0,
    refetchInterval: query => cinemaRefreshInterval(query.state.data?.items),
    refetchIntervalInBackground: false,
  })
  const data = q.data
  const addID = params.get('add')
  useEffect(() => {
    if (addID && data) {
      setEditor(data.folders.find((x) => x.id === addID) || { ...blank, id: addID })
      setParams({}, { replace: true })
    }
  }, [addID, data, setParams])
  const folders = data?.folders || []
  const collection = folders.find((f) => f.id === folder)
  const shows = useMemo(() => {
    const videos = (data?.items || []).map((v) => {
      if (!v.lookup) return { ...v, artVersion }
      return {
        ...v,
        matched: !!failures[v.lookup] || (v.matched && !retryKeys.has(v.lookup)),
        match_reason: failures[v.lookup] || v.match_reason,
        artVersion,
        metadata: data?.metadata[v.lookup],
      }
    })
    return groupShows(videos).sort((a, b) => b.created - a.created)
  }, [data, failures, retryKeys, artVersion])
  const libraries = useMemo(() => {
    const byID = new Map<string, Show[]>()
    for (const show of shows) {
      const id = show.current.folder
      const list = byID.get(id)
      if (list) list.push(show)
      else byID.set(id, [show])
    }
    return (data?.folders || []).filter((f) => !f.inactive).map((f) => ({ folder: f, shows: byID.get(f.id) || [] }))
  }, [data?.folders, shows])
  const selected = detail ? shows.find((s) => s.videos.some((v) => v.id === detail)) : undefined
  const chosen = selected?.videos.find((v) => v.id === detail)
  const scoped = folder ? libraries.find((l) => l.folder.id === folder)?.shows || [] : shows
  const rows = useMemo(() => viewingRows(scoped), [scoped])
  const individual = mode === 'continue' || mode === 'next' || mode === 'recent' || mode === 'favorites'
  const orderedByTime = individual && mode !== 'favorites'
  const list = useMemo(
    () => (mode === 'home' || detail ? [] : browseShows(individual ? rows[mode] : scoped, mode, search, order, watch)),
    [individual, rows, scoped, mode, search, order, watch, detail],
  )
  const visible = list.slice(0, limit)
  const resume = rows.continue.slice(0, homeLimit)
  const upcoming = rows.next.slice(0, homeLimit)
  const recent = rows.recent.slice(0, homeLimit)
  const queue = detail
    ? chosen
      ? [chosen, ...(selected?.videos.filter((v, i, all) => i === 0 || v.season !== all[i - 1].season) ?? [])]
      : []
    : mode === 'home'
      ? [
          ...resume,
          ...upcoming,
          ...libraries.flatMap((l) => l.shows.slice(0, 3)),
          ...recent,
          ...libraries.flatMap((l) => l.shows.slice(3, homeLimit)),
        ].map((s) => s.current)
      : visible.map((s) => s.current)
  const failedCount = new Set(queue.filter((v) => v.lookup && failures[v.lookup]).map((v) => v.lookup)).size
  const pending = queue.find((v) => v.lookup && !v.matched)
  function browse(section: Section, library = '', replace = false) {
    const p = new URLSearchParams()
    if (section !== 'home') p.set('section', section)
    if (library) p.set('library', library)
    setParams(p, { replace })
  }
  function filter(key: string, value: string) {
    const p = new URLSearchParams(params)
    if (value) p.set(key, value)
    else p.delete(key)
    setParams(p, { replace: true })
  }
  function open(v: Video, showSeason = seasonOpen) {
    const p = new URLSearchParams(params)
    if (!detail) {
      scroll.current = {
        y: top.current?.scrollTop || 0,
        x: Array.from(top.current?.querySelectorAll<HTMLElement>('.cinema-strip') || [], (el) => el.scrollLeft),
      }
    }
    p.set('item', v.id)
    if (showSeason) p.set('season', '1')
    else p.delete('season')
    setParams(p, {
      replace: !!detail && seasonOpen === showSeason,
      state: {
        fromShelf: !detail || location.state?.fromShelf,
        fromShow: showSeason && ((!!detail && !seasonOpen) || location.state?.fromShow),
      },
    })
  }
  function back() {
    if (seasonOpen && !location.state?.fromShow) filter('season', '')
    else if (location.state?.fromShelf || location.state?.fromShow) navigate(-1)
    else filter('item', '')
  }
  useLayoutEffect(() => {
    setLimit(48)
    scroll.current = { y: 0, x: [] }
  }, [folder, mode, search, order, watch])
  useLayoutEffect(() => {
    const container = top.current
    if (!container) return
    container.scrollTop = detail ? 0 : scroll.current.y
    if (!detail) {
      container.querySelectorAll<HTMLElement>('.cinema-strip').forEach((el, i) => {
        el.scrollLeft = scroll.current.x[i] || 0
      })
    }
  }, [!!detail, seasonOpen, folder, mode, search, order, watch])
  const retry = !!pending?.lookup && retryKeys.has(pending.lookup)
  const pendingID = pending?.id,
    key = pending?.lookup

  // Query only displayed titles, sequentially. Never fetch PikPak art while
  // an online result is pending, and share one response across episodes.
  useEffect(() => {
    if (!pendingID || !key || player || editor || match) return
    const controller = new AbortController()
    const timer = setTimeout(async () => {
      try {
        const result = await api<Match>('/cinema/match/' + encodeURIComponent(pendingID), { retry }, 'POST', {
          signal: controller.signal,
        })
        if (controller.signal.aborted) return
        setRetryKeys((prev) => {
          const next = new Set(prev)
          next.delete(key)
          return next
        })
        if (result.offline) {
          setFailures((prev) => ({ ...prev, [key]: result.reason || '资料源暂时不可用' }))
          return
        }
        client.setQueryData<Library>(['cinema', account], (prev) => {
          if (!prev || !prev.items.some((v) => v.lookup === key)) return prev
          const metadata = { ...prev.metadata }
          if (result.metadata) metadata[key] = result.metadata
          else delete metadata[key]
          return {
            ...prev,
            metadata,
            items: prev.items.map((v) => (v.lookup === key ? { ...v, matched: true, match_reason: result.reason } : v)),
          }
        })
      } catch {
        if (!controller.signal.aborted) setFailures((prev) => ({ ...prev, [key]: '资料请求失败，请重试' }))
      }
    }, 100)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [pendingID, key, retry, player, editor, match, account, client])
  useEffect(() => {
    if (!Object.keys(failures).length) return
    const reset = () => setFailures({})
    const timer = window.setTimeout(reset, 60000)
    window.addEventListener('online', reset)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('online', reset)
    }
  }, [Object.keys(failures).length > 0])
  async function reload(force = false) {
    const { data: latest } = await q.refetch()
    setFailures({})
    setArtVersion((x) => x + 1)
    setRetryKeys(
      new Set(
        force ? latest?.items.flatMap((v) => (v.lookup && !latest.metadata[v.lookup]?.poster ? [v.lookup] : [])) : [],
      ),
    )
  }
  function play(v: Video, start = false) {
    if (!canWatch(v)) {
      if (v.transfer) setTask(v.transfer.job_id)
      else setRecover([v.id])
    } else {
      setFromStart(start)
      setPlayer(v)
    }
  }
  async function removeFolder() {
    if (!remove) return
    try {
      await api('/cinema/folders/' + encodeURIComponent(remove.id), {}, 'DELETE')
      if (remove.webdav) clearDAV()
      if (folder === remove.id) browse('home', '', true)
      await reload()
      toast.success('已从影视库移除，文件和播放记录已保留')
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setRemove(null)
    }
  }
  const next = nextEpisode(shows, player)
  const controls = (
    <div className="cinema-controls">
      <nav aria-label="影视库导航" className="cinema-tabs">
        {collection ? (
          <>
            <button onClick={() => browse('home')} aria-label="返回影视库首页">
              <ArrowLeft size={17} />
            </button>
            {(['all', 'movies', 'series', 'continue', 'next', 'favorites', 'recent'] as const).map((t) => (
              <button key={t} aria-pressed={mode === t} onClick={() => browse(t, collection.id, true)}>
                {t === 'all' ? libraryName(collection) : sections[t]}
              </button>
            ))}
          </>
        ) : (
          nav.map((t) => (
            <button key={t} aria-pressed={mode === t} onClick={() => browse(t)}>
              {sections[t]}
            </button>
          ))
        )}
      </nav>
      <div className="cinema-tools">
        <div className="cinema-search">
          <Search size={17} />
          <input
            type="text"
            aria-label="搜索影视库"
            placeholder={collection ? '在此媒体库中搜索' : '搜索影片、剧集或文件名'}
            value={search}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && !e.nativeEvent.isComposing) filter('q', '')
            }}
            onChange={(e) => filter('q', e.target.value)}
          />
          {search && (
            <button aria-label="清除搜索" onClick={() => filter('q', '')}>
              <X size={16} />
            </button>
          )}
        </div>
        <IconButton label="刷新影视库" onClick={() => void reload(true)}>
          <RefreshCw size={17} className={q.isFetching ? 'spin' : ''} />
        </IconButton>
        <IconButton label="管理媒体库" onClick={() => setManage(true)}>
          <Settings2 size={18} />
        </IconButton>
        <button className="button primary" aria-label="添加文件夹" onClick={() => setEditor(blank)}>
          <Plus size={17} />
          <span>添加文件夹</span>
        </button>
      </div>
    </div>
  )
  function card(s: Show, wide = false, individual = false, history = false) {
    return (
      <FilmCard
        key={s.key}
        account={account}
        show={s}
        onTask={setTask}
        open={open}
        play={play}
        wide={wide}
        individual={individual}
        recent={history}
      />
    )
  }
  const home = mode === 'home'
  return (
    <div className="scroll-page cinema" ref={top}>
      {q.isLoading ? (
        <Loading />
      ) : q.error && !data ? (
        <ErrorState error={q.error} retry={() => void q.refetch()} />
      ) : !folders.length ? (
        <div className="cinema-empty">
          <div>
            <span>
              <Clapperboard size={52} />
            </span>
            <h2>创建你的影视库</h2>
            <p>从「我的文件」选择电影或剧集文件夹。</p>
            <button className="button primary" onClick={() => setEditor(blank)}>
              <FolderPlus size={17} />
              添加文件夹
            </button>
          </div>
        </div>
      ) : detail ? (
        selected && chosen ? (
          <Detail
            key={selected.key}
            show={selected}
            video={chosen}
            onTask={setTask}
            account={account}
            back={back}
            play={play}
            seasonOpen={seasonOpen}
            select={open}
            enterSeason={(v) => open(v, true)}
            retry={() => void reload(true)}
            match={setMatch}
            collection={folders.find((f) => f.id === chosen.folder)}
            openLibrary={() => browse('all', chosen.folder, true)}
          />
        ) : (
          <EmptyState icon={Film} title="这部影片已不在影视库中">
            <button className="button secondary" onClick={back}>
              返回影视库
            </button>
          </EmptyState>
        )
      ) : (
        <>
          {controls}
          {failedCount > 0 && (
            <button className="cinema-link" onClick={() => void reload(true)}>
              <WifiOff size={15} />
              {failedCount} 部资料暂时不可用 · 重试
            </button>
          )}
          {home ? (
            <motion.div
              className="cinema-home"
              initial={{ opacity: 0, y: 5 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.24 }}
            >
              {libraries.length > 0 ? (
                <Shelf kind="library" title="我的媒体库" count={libraries.length}>
                  {libraries.map(({ folder: f, shows }, i) => (
                    <LibraryTile
                      key={f.id}
                      collection={f}
                      shows={shows}
                      account={account}
                      index={i}
                      open={() => browse('all', f.id)}
                    />
                  ))}
                </Shelf>
              ) : (
                <EmptyState icon={LibraryBig} title="媒体库中的目录已不可用">
                  <button className="button secondary" onClick={() => setManage(true)}>
                    管理媒体库
                  </button>
                </EmptyState>
              )}
              {!!resume.length && (
                <Shelf kind="wide" title="继续观看" count={rows.continue.length} more={() => browse('continue')}>
                  {resume.map((s) => card(s, true, true))}
                </Shelf>
              )}
              {!!upcoming.length && (
                <Shelf kind="wide" title="接下来播放" count={rows.next.length} more={() => browse('next')}>
                  {upcoming.map((s) => card(s, true, true))}
                </Shelf>
              )}
              {libraries.map(({ folder: f, shows }) =>
                shows.length ? (
                  <Shelf
                    key={f.id}
                    title={`最近添加 · ${libraryName(f)}`}
                    count={shows.length}
                    more={() => browse('all', f.id)}
                  >
                    {shows.slice(0, homeLimit).map((s) => card(s))}
                  </Shelf>
                ) : null,
              )}
              {!!recent.length && (
                <Shelf kind="wide" title="最近播放" count={rows.recent.length} more={() => browse('recent')}>
                  {recent.map((s) => card(s, true, true, true))}
                </Shelf>
              )}
              {!shows.length && !!libraries.length && <EmptyState icon={Film} title="已添加的目录中还没有视频" />}
            </motion.div>
          ) : (
            <section className="cinema-results">
              <div className="cinema-section-head result-header">
                {!collection && (
                  <IconButton label="返回影视库首页" onClick={() => browse('home')}>
                    <ArrowLeft size={18} />
                  </IconButton>
                )}
                <h2 title={collection?.path}>
                  {collection
                    ? [libraryName(collection), mode === 'all' ? '' : sections[mode]].filter(Boolean).join(' · ')
                    : search && mode === 'all'
                      ? '搜索结果'
                      : sections[mode]}
                </h2>
                <span className="cinema-count">{list.length}</span>
                <div className="cinema-filters">
                  {!orderedByTime && mode !== 'watched' && (
                    <select aria-label="观看状态" value={watch} onChange={(e) => filter('status', e.target.value)}>
                      <option value="">全部状态</option>
                      <option value="unwatched">未看完</option>
                      <option value="watched">已看完</option>
                    </select>
                  )}
                  {!orderedByTime && (
                    <select aria-label="影片排序" value={order} onChange={(e) => filter('sort', e.target.value)}>
                      <option value="new">最近添加</option>
                      <option value="name">片名排序</option>
                      <option value="year">上映年份</option>
                      <option value="rating">评分最高</option>
                    </select>
                  )}
                  {collection && (
                    <IconButton label="媒体库设置" onClick={() => setEditor(collection)}>
                      <Settings2 size={17} />
                    </IconButton>
                  )}
                </div>
              </div>
              {!visible.length ? (
                <EmptyState
                  icon={search ? Search : LibraryBig}
                  title={
                    search
                      ? '没有匹配的影片'
                      : folder && !collection
                        ? '媒体库已移除'
                        : mode === 'favorites'
                          ? '还没有收藏影片或单集'
                          : mode === 'recent'
                            ? '还没有播放记录'
                            : '暂无相关影片'
                  }
                />
              ) : (
                <div className={`cinema-grid${orderedByTime ? ' landscape' : ''}`}>
                  {visible.map((s) => card(s, orderedByTime, individual, mode === 'recent'))}
                </div>
              )}
              {list.length > limit && (
                <button className="button secondary cinema-more" onClick={() => setLimit((v) => v + 48)}>
                  显示更多 · 剩余 {list.length - limit}
                </button>
              )}
            </section>
          )}
        </>
      )}
      {manage && (
        <Modal open title="管理媒体库" onClose={() => setManage(false)}>
          <div className="modal-body">
            {folders.map((f) => (
              <div key={f.id} className="cinema-option">
                <Folder size={20} />
                <span>
                  <strong>{f.path === '/' ? '我的文件' : f.path}</strong>
                  <small>
                    {kinds[f.kind]} · {f.inactive ? '目录已删除' : f.online ? '联网优先' : '仅本地'} ·{' '}
                    {libraries.find((l) => l.folder.id === f.id)?.shows.reduce((n, s) => n + s.videos.length, 0) || 0}{' '}
                    个视频{f.webdav && ' · WebDAV 优先'}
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
            <div className="vault-connection">
              <strong>Findroid · 手机与电视</strong>
              <div>
                <code>{window.location.origin}</code>
                <button
                  className="cinema-link"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(window.location.origin)
                      toast.success('已复制服务器地址')
                    } catch {
                      toast.error('请手动复制服务器地址')
                    }
                  }}
                >
                  复制地址
                </button>
              </div>
              <small>用户名 vault · 使用网页访问密码</small>
            </div>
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
            if (!editor.path) browse('home', '', true)
            void reload()
          }}
        />
      )}
      <Confirm open={!!remove} title="移出影视库？" label="移出" onClose={() => setRemove(null)} confirm={removeFolder}>
        <p>{remove?.path} 下的原文件和播放记录都会保留。</p>
      </Confirm>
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
          file={data?.items.find(v => v.id === player.id) ?? player}
          onTask={(id) => { setPlayer(null); setTask(id) }}
          onRecover={() => { setPlayer(null); setRecover([player.id]) }}
          autoPlay
          fromStart={fromStart}
          onClose={() => setPlayer(null)}
          next={
            next
              ? {
                  id: next.id,
                  name: next.name,
                  available: canWatch(next),
                  open: () => {
                    setPlayer(null)
                    if (detail) open(next)
                    play(next)
                  },
                }
              : undefined
          }
        />
      )}
      <RecoveryDialog ids={recover} onClose={() => setRecover(null)} />
      {task && <TaskDetail jobID={task} onClose={() => { setTask(null); void q.refetch() }} />}
    </div>
  )
}
