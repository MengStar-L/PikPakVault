import { useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import { useNavigate, useNavigationType, useSearchParams } from 'react-router-dom'
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query'
import { useVirtualizer } from '@tanstack/react-virtual'
import * as ContextMenu from '@radix-ui/react-context-menu'
import * as Dropdown from '@radix-ui/react-dropdown-menu'
import { FolderCover } from './FolderCover'
import { FileBreadcrumb } from './FileBreadcrumb'
import { useContentMotion } from './useContentMotion'
import type { TravelDirection } from './useContentMotion'
import { toast } from 'sonner'
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  ArrowDownToLine,
  Check,
  CheckSquare2,
  ChevronDown,
  Clapperboard,
  Ellipsis,
  Folder,
  FolderInput,
  FolderPlus,
  Grid2X2,
  Info,
  LayoutList,
  Play,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Star,
  Trash2,
  X,
  PencilLine,
  RotateCcw,
  FileText,
  MonitorPlay,
} from 'lucide-react'
import { api, bytes, date, dateTime, fileType, stateLabels } from './api'
import type { FileNode, FilesResult } from './api'
import { Confirm, EmptyState, ErrorState, FileIcon, FolderPicker, IconButton, Loading, Modal, Status } from './components'
import { TaskDetail } from './TaskDetail'
import { TransferCard } from './TransferCard'
import { canPlayExternally, usePotPlayer } from './usePotPlayer'
import { DetailDrawer, MediaViewer, RecoveryDialog } from './dialogs'

function entrySize(file: FileNode) {
  if (file.kind !== 'folder') return bytes(file.size)
  return file.child_count === undefined ? '文件夹' : `${file.child_count.toLocaleString()} 项`
}

import { Downloads, PurgePreview, SelectionReview } from './FileOperations'
type BatchReport = {
  succeeded: number
  skipped: number
  failed: Record<string, string>
  action: string
  extra: Record<string, unknown>
  names: Map<string, string>
}

const titles: Record<string, string> = {
  files: '我的文件',
  recent: '最近使用',
  favorites: '我的收藏',
  video: '视频',
  image: '图片',
  audio: '音频',
  documents: '文档与其他',
  trash: '回收站',
}
export default function FileBrowser({
  account,
  label,
  view,
  onImport,
  navigationControl,
  accountControl,
}: {
  account: string
  label: string
  view: string
  onImport: (parent: string) => void
  navigationControl: ReactNode
  accountControl: ReactNode
}) {
  const [transferJob, setTransferJob] = useState<string | null>(null)
  const navigate = useNavigate()
  const client = useQueryClient()
  const [params] = useSearchParams()
  const parent = params.get('folder') || 'root'
  const [search, setSearch] = useState('')
  const [term, setTerm] = useState('')
  const [mode, setMode] = useState(localStorage.getItem('vault-view') || 'grid')
  const [sort, setSort] = useState('name')
  const [direction, setDirection] = useState('asc')
  const [range, setRange] = useState('folder')
  const [snapshot, setSnapshot] = useState<FileNode[] | null>(null)
  const [review, setReview] = useState(false)
  const [downloads, setDownloads] = useState<FileNode[] | null>(null)
  const [report, setReport] = useState<BatchReport | null>(null)
  const [selection, setSelected] = useState<string[]>([])
  const [detail, setDetail] = useState<FileNode | null>(null)
  const [preview, setPreview] = useState<FileNode | null>(null)
  const [rename, setRename] = useState<FileNode | null>(null)
  const [name, setName] = useState('')
  const [create, setCreate] = useState(false)
  const [move, setMove] = useState<string[] | null>(null)
  const [destination, setDestination] = useState('root')
  const [folderEditing, setFolderEditing] = useState(false)
  const [deleting, setDeleting] = useState<string[] | null>(null)
  const [purging, setPurging] = useState<string[] | null>(null)
  const [recover, setRecover] = useState<string[] | null>(null)
  const [busy, setBusy] = useState(false)
  const scroller = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(1000)
  const lastSelected = useRef<string>('')
  const navigationType = useNavigationType()
  const [opening, setOpening] = useState('')
  const [hint, setHint] = useState<{
    id: string
    name: string
    crumbs: FilesResult['breadcrumbs']
    direction: TravelDirection
  } | null>(null)
  const settledCrumbs = useRef<FilesResult['breadcrumbs']>([])
  const headingRef = useRef<HTMLHeadingElement>(null)
  const focusAfterOpen = useRef(false)
  const searchBox = useRef<HTMLInputElement>(null)
  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey) return
      const command = event.ctrlKey || event.metaKey
      if (command ? event.key.toLowerCase() !== 'k' : event.key !== '/') return
      if (
        document.querySelector('[role=dialog],[role=menu]') ||
        document.activeElement?.closest('input,textarea,select,[contenteditable=true]')
      )
        return
      event.preventDefault()
      searchBox.current?.focus()
      searchBox.current?.select()
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [])
  const potplayer = usePotPlayer(`${view}:${parent}`)
  useEffect(() => {
    const timer = setTimeout(() => setTerm(search), 220)
    return () => clearTimeout(timer)
  }, [search])
  useEffect(() => {
    setSelected([])
    setSnapshot(null)
    setReview(false)
    lastSelected.current = ''
    setOpening('')
  }, [parent, term, sort, direction, range])
  useEffect(() => {
    const element = scroller.current
    if (!element) return
    const resize = new ResizeObserver((entries) => setWidth(entries[0].contentRect.width))
    resize.observe(element)
    return () => resize.disconnect()
  }, [])
  const listing = `/files?view=${view}&parent=${encodeURIComponent(parent)}&search=${encodeURIComponent(term)}&sort=${sort}&direction=${direction}&scope=${range}`
  const listingRef = useRef(listing)
  listingRef.current = listing
  async function selectAll() {
    setBusy(true)
    try {
      const data = await api<{ items: FileNode[]; account_id: string; skipped: number }>(listing + '&snapshot=1')
      if (listingRef.current !== listing || data.account_id !== account) {
        invalidate()
        throw Error('账号或筛选条件已变化，请重新选择')
      }
      setSnapshot(data.items)
      setSelected(data.items.map((f) => f.id))
      if (data.skipped) toast.info(`已跳过 ${data.skipped} 个传输中的项目`)
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const query = useInfiniteQuery({
    queryKey: ['files', view, parent, term, sort, direction, range, account],
    initialPageParam: 0,
    queryFn: ({ pageParam }) => api<FilesResult>(`${listing}&page=${pageParam}&limit=100`),
    refetchInterval: (query) => (query.state.data?.pages[0]?.transferring ? 4000 : false),
    getNextPageParam: (last) => ((last.page + 1) * last.limit < last.total ? last.page + 1 : undefined),
  })
  const files = useMemo(
    () =>
      Array.from(new Map((query.data?.pages.flatMap((page) => page.files) || []).map((file) => [file.id, file])).values()),
    [query.data],
  )
  const selectable = useMemo(() => files.filter((file) => !file.transfer), [files])
  const pool = snapshot ?? selectable
  const selectableIDs = useMemo(() => new Set(pool.map((file) => file.id)), [pool])
  const selected = useMemo(() => selection.filter((id) => selectableIDs.has(id)), [selection, selectableIDs])
  const selectedIDs = useMemo(() => new Set(selected), [selected])
  const scope = useMemo(
    () => (selected.length ? pool.filter((file) => selectedIDs.has(file.id)) : selectable),
    [selected, selectedIDs, selectable, pool],
  )
  const scopeFiles = useMemo(() => scope.filter((file) => file.kind !== 'folder'), [scope])
  const scopeBytes = useMemo(() => scopeFiles.reduce((sum, file) => sum + file.size, 0), [scopeFiles])
  const total = query.data?.pages[0]?.total || 0
  const recent = view === 'recent'
  const timeLabel = recent ? '最近打开' : sort === 'modified' ? '修改时间' : '添加时间'
  const timeFor = (file: FileNode) => (recent ? file.opened : sort === 'modified' ? file.modified : file.created)
  const crumbs =
    query.data?.pages[0]?.breadcrumbs ||
    (hint?.id === parent ? hint.crumbs : parent === 'root' ? [] : settledCrumbs.current)
  // Keep server ordering, including pinned transfers and the interleaved recent view.
  // Only the contiguous block of folders uses shallow rows on desktop.
  const narrow = width < 620
  const columns =
    mode === 'list' ? 1 : narrow ? Math.max(2, Math.floor((width + 12) / 162)) : Math.floor((width + 14) / 204)
  const rowHeight = mode === 'list' ? 58 : narrow ? 184 : 206
  const folderColumns = Math.max(2, Math.floor((width + 14) / 252))
  const { rows, firstFolderRow, afterFolderRow } = useMemo(() => {
    const rows: { start: number; count: number; folder: boolean }[] = []
    let index = 0
    function appendRows(end: number, count: number, folder: boolean) {
      while (index < end) {
        const length = Math.min(count, end - index)
        rows.push({ start: index, count: length, folder })
        index += length
      }
    }
    let firstFolderRow = 0
    let afterFolderRow = 0
    if (mode === 'grid' && !narrow && !recent) {
      let start = 0
      while (files[start]?.transfer) start++
      let end = start
      while (files[end]?.kind === 'folder' && !files[end].transfer) end++
      if (end > start) {
        appendRows(start, columns, false)
        firstFolderRow = rows.length
        appendRows(end, folderColumns, true)
        afterFolderRow = rows.length
      }
    }
    appendRows(files.length, columns, false)
    return { rows, firstFolderRow, afterFolderRow }
  }, [files, mode, narrow, recent, columns, folderColumns])
  const rowCount = rows.length
  const virtualizer = useVirtualizer({
    count: rowCount + (query.hasNextPage ? 1 : 0),
    getScrollElement: () => scroller.current,
    estimateSize: (index) => (rows[index]?.folder ? 102 : rowHeight),
    overscan: 3,
  })
  useEffect(() => {
    if (query.data) settledCrumbs.current = query.data.pages[0].breadcrumbs
  }, [query.data])
  const motionDirection: TravelDirection =
    hint?.id === parent ? hint.direction : navigationType === 'POP' ? 'back' : 'switch'
  const contentMotion = useContentMotion(
    JSON.stringify([view, parent, term, sort, direction, mode]),
    query.isPending,
    scroller,
    motionDirection,
    JSON.stringify([view, parent]),
  )
  useEffect(() => {
    if (!query.isPending && focusAfterOpen.current) {
      headingRef.current?.focus({ preventScroll: true })
      focusAfterOpen.current = false
    }
  }, [parent, query.isPending])
  const pendingNavigation = contentMotion.phase === 'leaving'
  function enterFolder(id: string, name = '我的文件') {
    if (id === parent && view === 'files' && !search) {
      contentMotion.cancel()
      setOpening('')
      return
    }
    focusAfterOpen.current = !!document.activeElement?.closest('.file-card,.breadcrumb')
    const ancestor = crumbs.findIndex((c) => c.id === id)
    const backward = id === 'root' || ancestor >= 0
    const nextCrumbs =
      id === 'root'
        ? []
        : backward
          ? crumbs.slice(0, ancestor + 1)
          : view === 'files' && !term
            ? [...crumbs, { id, name }]
            : [{ id, name }]
    setOpening(id)
    void client.prefetchInfiniteQuery({
      queryKey: ['files', 'files', id, '', sort, direction, range, account],
      initialPageParam: 0,
      queryFn: ({ pageParam }) =>
        api<FilesResult>(
          `/files?view=files&parent=${encodeURIComponent(id)}&search=&sort=${sort}&direction=${direction}&page=${pageParam}&limit=100`,
        ),
    })
    void contentMotion.transition(
      () => {
        setHint({ id, name, crumbs: nextCrumbs, direction: backward ? 'back' : 'forward' })
        setSearch('')
        setTerm('')
        setSelected([])
        navigate(id === 'root' ? '/files' : `/files?folder=${encodeURIComponent(id)}`)
      },
      backward ? 'back' : 'forward',
    )
  }
  const lastVirtual = virtualizer.getVirtualItems().at(-1)?.index || 0
  useEffect(() => {
    if (lastVirtual >= rowCount - 2 && query.hasNextPage && !query.isFetchingNextPage) query.fetchNextPage()
  }, [lastVirtual, rowCount, query.hasNextPage, query.isFetchingNextPage])
  useEffect(() => {
    localStorage.setItem('vault-view', mode)
  }, [mode])
  useEffect(() => {
    virtualizer.measure()
  }, [virtualizer, columns, rowHeight, folderColumns, firstFolderRow, afterFolderRow])
  function invalidate() {
    client.invalidateQueries({ queryKey: ['files'] })
    client.invalidateQueries({ queryKey: ['summary'] })
    client.invalidateQueries({ queryKey: ['jobs'] })
    client.invalidateQueries({ queryKey: ['picker'] })
  }
  function locateFile(file: FileNode) {
    setSearch('')
    setTerm('')
    navigate('/files?folder=' + encodeURIComponent(file.parent_id) + '&locate=' + encodeURIComponent(file.id))
  }
  const locate = params.get('locate')
  useEffect(() => {
    if (!locate || term || query.isFetching || query.isPending || query.error) return
    const index = files.findIndex((f) => f.id === locate)
    if (index < 0 && query.hasNextPage) {
      void query.fetchNextPage()
      return
    }
    if (index >= 0) {
      if (files[index].transfer) setTransferJob(files[index].transfer!.job_id)
      else setSelected([locate])
      const row = rows.findIndex((r) => r.start <= index && index < r.start + r.count)
      if (row >= 0) virtualizer.scrollToIndex(row, { align: 'center' })
    } else toast.info('文件已移动或删除')
    navigate(parent === 'root' ? '/files' : '/files?folder=' + encodeURIComponent(parent), { replace: true })
  }, [locate, term, files, rows, query.isFetching, query.isPending, query.error, query.hasNextPage, parent])
  async function action(action: string, ids: string[], extra: Record<string, unknown> = {}, retry?: BatchReport) {
    if (busy) return false
    setBusy(true)
    try {
      const batch = ids.length > 1 || !!retry || !!snapshot
      const names = retry?.names ?? new Map(pool.map((f) => [f.id, f.name]))
      const revisions = Object.fromEntries(pool.map((f) => [f.id, f.revision]))
      const result = await api<BatchReport>('/files/action', {
        ids,
        account_id: account,
        action,
        batch,
        revisions: Object.fromEntries(ids.filter((id) => revisions[id] !== undefined).map((id) => [id, revisions[id]])),
        ...extra,
      })
      if (batch && action !== 'purge') setReport({ ...result, action, extra, names })
      else
        toast.success(
          action === 'favorite' ? '收藏已更新' : action === 'purge' ? '备份记录已移除' : '操作已保存，正在同步到云端',
        )
      setSelected([])
      setSnapshot(null)
      invalidate()
      return true
    } catch (error) {
      toast.error((error as Error).message)
      invalidate()
      void client.invalidateQueries({ queryKey: ['accounts'] })
      return false
    } finally {
      setBusy(false)
    }
  }
  function open(file: FileNode) {
    if (file.transfer) {
      setTransferJob(file.transfer.job_id)
      return
    }
    if (file.kind === 'folder') {
      enterFolder(file.id, file.name)
    } else if (file.state === 'missing' || file.state === 'unbound') {
      setRecover([file.id])
    } else {
      setPreview(file)
    }
  }
  function select(file: FileNode, event: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }) {
    if (snapshot) {
      if (selectableIDs.has(file.id)) toggle(file.id)
      else toast.info('该项目不在已选范围内')
      return
    }
    if (event.shiftKey && selected.length && selectableIDs.has(lastSelected.current)) {
      const from = files.findIndex((f) => f.id === lastSelected.current)
      const to = files.findIndex((f) => f.id === file.id)
      setSelected(
        files
          .slice(Math.max(0, Math.min(from, to)), Math.max(from, to) + 1)
          .filter((f) => !f.transfer)
          .map((f) => f.id),
      )
    } else if (event.ctrlKey || event.metaKey) {
      setSelected((s) => (s.includes(file.id) ? s.filter((id) => id !== file.id) : [...s, file.id]))
      lastSelected.current = file.id
    } else {
      setSelected([file.id])
      lastSelected.current = file.id
    }
  }
  function clickFile(file: FileNode, event: React.MouseEvent) {
    if ((event.nativeEvent as PointerEvent).pointerType === 'touch') {
      if (selected.length) toggle(file.id)
      else open(file)
      return
    }
    select(file, event)
  }
  function toggle(id: string) {
    if (snapshot && !selectableIDs.has(id)) return
    lastSelected.current = id
    setSelected((s) => (s.includes(id) ? s.filter((v) => v !== id) : [...s, id]))
  }
  function download(ids: string[]) {
    const requested = new Set(ids)
    const items = pool.filter((file) => requested.has(file.id) && file.kind !== 'folder')
    if (items.length < requested.size) toast.info('已跳过文件夹或不可用的条目')
    if (items.length > 1) {
      setDownloads(items)
      return
    }
    for (const { id } of items) {
      const link = document.createElement('a')
      link.href = `/api/v1/files/${id}/content?download=1`
      link.target = '_blank'
      link.rel = 'noopener'
      link.click()
    }
  }
  function drop(event: React.DragEvent, target: string) {
    event.preventDefault()
    event.currentTarget.classList.remove('drag-over')
    try {
      const { ids, account_id } = JSON.parse(event.dataTransfer.getData('application/x-vault-files'))
      if (account_id !== account) {
        toast.error('账号已切换')
        return
      }
      if (Array.isArray(ids) && ids.length) action('move', ids, { parent_id: target })
    } catch {}
  }
  function addToCinema(file:FileNode){
    navigate('/cinema?add='+encodeURIComponent(file.id))
  }
  function menuItems(file: FileNode) {
    const ids = selectedIDs.has(file.id) ? selected : [file.id]
    return (
      <>
        {view === 'trash' ? (
          <>
            <ContextMenu.Item onSelect={() => action('restore', ids)}>
              <RotateCcw size={16} />
              还原资源
            </ContextMenu.Item>
            <ContextMenu.Item className="destructive" onSelect={() => setPurging(ids)}>
              <Trash2 size={16} />
              永久移除备份记录
            </ContextMenu.Item>
          </>
        ) : (
          <>
            <ContextMenu.Item onSelect={() => open(file)}>
              <Play size={16} />
              {file.kind === 'folder' ? '打开文件夹' : '打开预览'}
            </ContextMenu.Item>
            {file.kind==='folder'&&<ContextMenu.Item onSelect={()=>addToCinema(file)}><Clapperboard size={16}/>添加到影视库</ContextMenu.Item>}
            {fileType(file) === 'video' && (
              <ContextMenu.Item
                disabled={!canPlayExternally(file) || !!potplayer.busy}
                onSelect={() => void potplayer.play(file)}
              >
                <MonitorPlay size={16} />
                使用 PotPlayer 播放
              </ContextMenu.Item>
            )}
            <ContextMenu.Item
              onSelect={() => {
                setRename(file)
                setName(file.name)
              }}
            >
              <PencilLine size={16} />
              重命名
            </ContextMenu.Item>
            <ContextMenu.Item onSelect={() => action('favorite', ids, { favorite: !file.favorite })}>
              <Star size={16} />
              {file.favorite ? '取消收藏' : '添加收藏'}
            </ContextMenu.Item>
            <ContextMenu.Item
              onSelect={() => {
                setMove(ids)
                setDestination('root')
              }}
            >
              <FolderInput size={16} />
              移动到…
            </ContextMenu.Item>
            {file.kind !== 'folder' && (
              <ContextMenu.Item onSelect={() => download(ids)}>
                <ArrowDownToLine size={16} />
                下载
              </ContextMenu.Item>
            )}
            <ContextMenu.Separator />
            <ContextMenu.Item onSelect={() => setRecover(ids)}>
              <ShieldCheck size={16} />
              恢复资源
            </ContextMenu.Item>
            <ContextMenu.Item onSelect={() => setDetail(file)}>
              <Info size={16} />
              详情与来源
            </ContextMenu.Item>
            <ContextMenu.Separator />
            <ContextMenu.Item className="destructive" onSelect={() => setDeleting(ids)}>
              <Trash2 size={16} />
              移到回收站
            </ContextMenu.Item>
          </>
        )}
      </>
    )
  }
  const header = titles[view] || titles.files
  const title = view === 'files' && crumbs.length ? crumbs.at(-1)!.name : header
  return (
    <div
      className="file-browser compact-browser"
      onKeyDown={(e) => {
        if (!e.currentTarget.contains(e.target as Node) || (e.target as HTMLElement).matches('input,textarea,select'))
          return
        if ((e.ctrlKey || e.metaKey) && e.key === 'a') {
          e.preventDefault()
          setSnapshot(null)
          setSelected(selectable.map((f) => f.id))
        }
        if (e.key === 'Escape') {
          setSelected([])
          setSnapshot(null)
        }
        if (e.key === 'Delete' && selected.length) {
          e.preventDefault()
          view === 'trash' ? setPurging(selected) : setDeleting(selected)
        }
      }}
    >
      <header className="compact-file-header">
        <div className="file-location">
          {navigationControl}
          <FileBreadcrumb
            crumbs={crumbs}
            parent={parent}
            title={title}
            reduce={contentMotion.reduce}
            headingRef={headingRef}
            onNavigate={enterFolder}
            onDrop={drop}
          />
        </div>
        <div className="file-header-tools">
          <div
            className="search-box"
            onClick={(e) => {
              if (!(e.target as Element).closest('button')) searchBox.current?.focus()
            }}
          >
            <Search size={17} />
            <input
              ref={searchBox}
              value={search}
              onKeyDown={(e) => {
                if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
                  if (search) setSearch('')
                  else searchBox.current?.blur()
                }
              }}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={view === 'files' ? '搜索整个资源库' : '搜索' + header}
              aria-label="搜索文件"
              aria-keyshortcuts="/ Control+k Meta+k"
            />
            {search ? (
              <button
                onClick={() => {
                  setSearch('')
                  searchBox.current?.focus()
                }}
                aria-label="清空搜索"
              >
                <X size={16} />
              </button>
            ) : (
              <kbd aria-hidden="true">/</kbd>
            )}
          </div>
          <div className="heading-actions">
            {view === 'trash' ? (
              <button
                className="button secondary"
                onClick={() => setPurging(selectable.map((f) => f.id))}
                disabled={!selectable.length}
              >
                <Trash2 size={16} />
                <span>移除已加载的 {selectable.length} 项</span>
              </button>
            ) : (
              <>
                <button
                  className="button secondary new-folder-button"
                  aria-label="新建文件夹"
                  title="新建文件夹"
                  onClick={() => {
                    setCreate(true)
                    setName('')
                  }}
                >
                  <FolderPlus size={17} />
                  <span>新建文件夹</span>
                </button>
                <button className="button primary" aria-label="添加资源" onClick={() => onImport(parent)}>
                  <Plus size={18} />
                  <span>添加资源</span>
                </button>
              </>
            )}
          </div>
        </div>
        <div className="file-account">{accountControl}</div>
      </header>

      <div className={`file-controls ${selected.length ? 'has-selection' : ''}`}>
        <div className="file-controls-left">
          <button
            className="selection-control"
            disabled={!selectable.length}
            title={selected.length ? '取消选择' : `选择已加载的 ${selectable.length} 项`}
            aria-label={selected.length ? '取消选择' : '选择已加载的全部项目'}
            onClick={() => {
              setSnapshot(null)
              setSelected(selected.length ? [] : selectable.map((f) => f.id))
            }}
          >
            {selected.length ? <CheckSquare2 size={18} /> : <span className="checkbox-empty" />}
          </button>
          {selected.length ? (
            <>
              <span className="selected-count">已选择 {selected.length} 项</span>
              {view === 'trash' ? (
                <>
                  <IconButton label="还原所选" onClick={() => action('restore', selected)}>
                    <RotateCcw size={17} />
                  </IconButton>
                  <IconButton label="永久移除所选" onClick={() => setPurging(selected)}>
                    <Trash2 size={17} />
                  </IconButton>
                </>
              ) : (
                <>
                  <IconButton
                    label="移动所选"
                    onClick={() => {
                      setMove(selected)
                      setDestination('root')
                    }}
                  >
                    <FolderInput size={17} />
                  </IconButton>
                  <IconButton
                    label={scopeFiles.length ? `下载所选的 ${scopeFiles.length} 个文件` : '不支持直接下载文件夹'}
                    disabled={!scopeFiles.length}
                    onClick={() => download(selected)}
                  >
                    <ArrowDownToLine size={17} />
                  </IconButton>
                  <IconButton label="收藏所选" onClick={() => action('favorite', selected, { favorite: true })}>
                    <Star size={17} />
                  </IconButton>
                  <IconButton label="删除所选" onClick={() => setDeleting(selected)}>
                    <Trash2 size={17} />
                  </IconButton>
                </>
              )}
            </>
          ) : (
            <span className="item-count" aria-live="polite">
              {term ? '搜索结果' : '全部内容'} <span>{total}</span>
            </span>
          )}
        </div>
        <div className="file-controls-right">
          {recent ? (
            <span className="recent-order">
              <ArrowDown size={15} />
              最近打开
            </span>
          ) : (
            <Dropdown.Root>
              <Dropdown.Trigger className="sort-button">
                {direction === 'asc' ? <ArrowUp size={15} aria-label="升序" /> : <ArrowDown size={15} aria-label="降序" />}
                <span>{{ name: '名称', size: '大小', modified: '修改时间', created: '添加时间' }[sort]}</span>
                <ChevronDown size={13} />
              </Dropdown.Trigger>
              <Dropdown.Portal>
                <Dropdown.Content className="dropdown-content" sideOffset={8}>
                  {Object.entries({ name: '名称', size: '大小', modified: '修改时间', created: '添加时间' }).map(
                    ([key, label]) => (
                      <Dropdown.Item key={key} onSelect={() => setSort(key)}>
                        {label}
                        {sort === key && <Check size={14} />}
                      </Dropdown.Item>
                    ),
                  )}
                  <Dropdown.Separator />
                  <Dropdown.Item onSelect={() => setDirection(direction === 'asc' ? 'desc' : 'asc')}>
                    {direction === 'asc' ? '改为降序' : '改为升序'}
                    <ArrowDown size={14} />
                  </Dropdown.Item>
                </Dropdown.Content>
              </Dropdown.Portal>
            </Dropdown.Root>
          )}
          <IconButton label="刷新文件" onClick={() => query.refetch()}>
            <RefreshCw size={16} className={query.isRefetching ? 'spin' : ''} />
          </IconButton>
          <span className="control-separator" />
          <div className="view-toggle">
            <IconButton label="网格视图" active={mode === 'grid'} onClick={() => setMode('grid')}>
              <Grid2X2 size={17} />
            </IconButton>
            <IconButton label="列表视图" active={mode === 'list'} onClick={() => setMode('list')}>
              <LayoutList size={19} />
            </IconButton>
          </div>
        </div>
      </div>
      {((view === 'files' && parent !== 'root' && (search || term)) || snapshot || selected.length > 0) && (
        <div className="op-row selection-options">
          {view === 'files' && parent !== 'root' && (search || term) && (
            <select aria-label="搜索范围" value={range} onChange={(e) => setRange(e.target.value)}>
              <option value="folder">当前目录及子目录</option>
              <option value="all">整个资源库</option>
            </select>
          )}
          {!snapshot && selected.length > 0 && (
            <button disabled={busy || query.isFetching || term !== search} onClick={selectAll}>
              选择所有匹配项（{total}）
            </button>
          )}
          {snapshot && (
            <button onClick={() => setReview(true)}>核对清单 · 已排除 {snapshot.length - selected.length} 项</button>
          )}
          {snapshot && (
            <button
              onClick={() => {
                setSnapshot(null)
                setSelected([])
              }}
            >
              取消全选
            </button>
          )}
        </div>
      )}
      {mode === 'list' && files.length > 0 && (
        <div className={`list-header ${narrow ? 'narrow' : ''}`}>
          <span>文件名</span>
          <span>大小 / 项数</span>
          <span>{timeLabel}</span>
          <span>状态</span>
          <span />
        </div>
      )}
      <div className="files-viewport" data-motion-phase={contentMotion.phase} data-motion-direction={motionDirection}>
        <div className={`navigation-progress ${query.isPending || pendingNavigation ? 'visible' : ''}`} aria-hidden="true">
          <i />
        </div>
        <div
          ref={scroller}
          className={`files-scroll ${selected.length ? 'selecting' : ''} ${narrow ? 'narrow' : ''} ${mode} ${search !== term ? 'filtering' : ''}`}
          aria-busy={search !== term || query.isFetching || pendingNavigation}
          data-testid="file-scroll"
          inert={pendingNavigation || undefined}
        >
          <div ref={contentMotion.surface} className="file-results">
            {query.isLoading ? (
              <div className="skeleton-grid">
                {Array.from({ length: 8 }, (_, i) => (
                  <div key={i} className="skeleton-card">
                    <div />
                    <span />
                    <i />
                  </div>
                ))}
              </div>
            ) : query.error ? (
              <ErrorState error={query.error} retry={() => query.refetch()} />
            ) : files.length === 0 ? (
              <EmptyState
                icon={view === 'favorites' ? Star : view === 'trash' ? Trash2 : Folder}
                title={
                  term
                    ? '没有找到相关内容'
                    : view === 'trash'
                      ? '回收站是空的'
                      : view === 'favorites'
                        ? '还没有收藏'
                        : view === 'recent'
                          ? '还没有浏览记录'
                          : view === 'files'
                            ? '这里还没有文件'
                            : `暂无${header}`
                }
              >
                {term ? (
                  <button className="button secondary" onClick={() => setSearch('')}>
                    查看全部内容
                  </button>
                ) : view === 'recent' || view === 'favorites' ? (
                  <button className="button secondary" onClick={() => enterFolder('root')}>
                    浏览我的文件
                  </button>
                ) : (
                  view !== 'trash' && (
                    <button className="button primary" onClick={() => onImport(parent)}>
                      <Plus size={17} />
                      添加资源
                    </button>
                  )
                )}
              </EmptyState>
            ) : (
              <div className="virtual-files" style={{ height: virtualizer.getTotalSize() }}>
                {virtualizer.getVirtualItems().map((row) => {
                  const group = rows[row.index]
                  const columnCount = group?.folder ? folderColumns : columns
                  return (
                    <div
                      key={row.key}
                      className={`virtual-row${group?.folder ? ' folder-row' : ''}`}
                      style={{
                        transform: `translateY(${row.start}px)`,
                        height: row.size,
                        gridTemplateColumns: `repeat(${columnCount},minmax(0,1fr))`,
                      }}
                    >
                      {!group ? (
                        <Loading />
                      ) : (
                        files.slice(group.start, group.start + group.count).map((file, index) =>
                          file.transfer ? (
                            <TransferCard
                              key={file.id}
                              file={file}
                              mode={mode}
                              timestamp={timeFor(file)}
                              onLocate={() => locateFile(file)}
                              onDetails={() => setTransferJob(file.transfer!.job_id)}
                            />
                          ) : (
                            <ContextMenu.Root key={file.id}>
                              <ContextMenu.Trigger asChild>
                                <div
                                  className={`file-card ${mode} ${selectedIDs.has(file.id) ? 'selected' : ''} ${fileType(file)} ${opening === file.id ? 'opening' : ''}`}
                                  style={{ '--file-order': Math.min(group.start + index, 9) } as CSSProperties}
                                  role="button"
                                  tabIndex={0}
                                  aria-label={file.name}
                                  aria-pressed={selectedIDs.has(file.id)}
                                  onClick={(e) => clickFile(file, e)}
                                  onDoubleClick={(e) => {
                                    if (!(e.target as Element).closest('button')) open(file)
                                  }}
                                  onKeyDown={(e) => {
                                    if (e.target !== e.currentTarget) return
                                    if (e.key === 'Enter') {
                                      e.preventDefault()
                                      open(file)
                                    }
                                    if (e.key === ' ') {
                                      e.preventDefault()
                                      toggle(file.id)
                                    }
                                  }}
                                  draggable={view !== 'trash' && !pendingNavigation}
                                  onDragStart={(e) => {
                                    const ids = selectedIDs.has(file.id) ? selected : [file.id]
                                    e.dataTransfer.setData(
                                      'application/x-vault-files',
                                      JSON.stringify({ ids, account_id: account }),
                                    )
                                    e.dataTransfer.effectAllowed = 'move'
                                  }}
                                  onDragOver={(e) => {
                                    if (file.kind === 'folder') {
                                      e.preventDefault()
                                      e.currentTarget.classList.add('drag-over')
                                    }
                                  }}
                                  onDragLeave={(e) => e.currentTarget.classList.remove('drag-over')}
                                  onDrop={(e) => {
                                    if (file.kind === 'folder') drop(e, file.id)
                                  }}
                                >
                                  <button
                                    className={`file-check ${selectedIDs.has(file.id) ? 'checked' : ''}`}
                                    aria-pressed={selectedIDs.has(file.id)}
                                    aria-label={`选择 ${file.name}`}
                                    onClick={(e) => {
                                      e.stopPropagation()
                                      toggle(file.id)
                                    }}
                                  >
                                    {selectedIDs.has(file.id) && <Check size={13} />}
                                  </button>
                                  <FileCover file={file} mode={mode} onOpen={() => open(file)} />
                                  <div className="file-info">
                                    <span className="file-title" title={file.name}>
                                      {file.name}
                                    </span>
                                    {mode === 'list' && !!file.played_at && (
                                      <span className="played-badge" title={`已播放 · ${date(file.played_at)}`}>
                                        <Check size={12} aria-hidden="true" />
                                        已播放
                                      </span>
                                    )}
                                    {term && file.parent_path && view !== 'trash' ? (
                                      <button
                                        className="locate-file"
                                        title={'定位到 ' + file.parent_path}
                                        onDoubleClick={(e) => e.stopPropagation()}
                                        onClick={(e) => {
                                          e.stopPropagation()
                                          locateFile(file)
                                        }}
                                      >
                                        ↗ {file.parent_path}
                                      </button>
                                    ) : (
                                      <span className="file-subtitle" title={`${timeLabel} · ${dateTime(timeFor(file))}`}>
                                        {entrySize(file)}
                                        {(!group.folder || file.state === 'present') && (
                                          <>
                                            <i />
                                            {date(timeFor(file))}
                                          </>
                                        )}
                                      </span>
                                    )}
                                  </div>
                                  {mode === 'list' && (
                                    <>
                                      <span className="list-size">
                                        {entrySize(file)}
                                        {narrow && file.state !== 'present' && (
                                          <small>{stateLabels[file.state] || file.state}</small>
                                        )}
                                      </span>
                                      <span className="list-date" title={dateTime(timeFor(file))}>
                                        {width >= 860 ? dateTime(timeFor(file)) : date(timeFor(file))}
                                      </span>
                                    </>
                                  )}
                                  <div className="file-status">
                                    {mode === 'grid' && !!file.played_at && (
                                      <span className="played-badge" title={`已播放 · ${date(file.played_at)}`}>
                                        <Check size={12} aria-hidden="true" />
                                        已播放
                                      </span>
                                    )}
                                    {file.favorite && <Star className="favorite-star" size={14} fill="currentColor" />}
                                    {mode === 'list' ? (
                                      <Status state={file.state} />
                                    ) : (
                                      file.state !== 'present' && <Status state={file.state} />
                                    )}
                                  </div>
                                  <Dropdown.Root>
                                    <Dropdown.Trigger asChild>
                                      <button
                                        className="file-more"
                                        aria-label={`${file.name} 的更多操作`}
                                        onClick={(e) => e.stopPropagation()}
                                      >
                                        <Ellipsis size={17} />
                                      </button>
                                    </Dropdown.Trigger>
                                    <Dropdown.Portal>
                                      <Dropdown.Content className="dropdown-content" sideOffset={6} align="end">
                                        {view === 'trash' ? (
                                          <>
                                            <Dropdown.Item onSelect={() => action('restore', [file.id])}>
                                              <RotateCcw size={15} />
                                              还原
                                            </Dropdown.Item>
                                            <Dropdown.Item onSelect={() => setPurging([file.id])} className="destructive">
                                              <Trash2 size={15} />
                                              永久移除
                                            </Dropdown.Item>
                                          </>
                                        ) : (
                                          <>
                                            <Dropdown.Item onSelect={() => open(file)}>
                                              <Play size={15} />
                                              打开
                                            </Dropdown.Item>
                                            {fileType(file) === 'video' && (
                                              <Dropdown.Item
                                                disabled={!canPlayExternally(file) || !!potplayer.busy}
                                                onSelect={() => void potplayer.play(file)}
                                              >
                                                <MonitorPlay size={15} />
                                                使用 PotPlayer 播放
                                              </Dropdown.Item>
                                            )}
                                            {file.kind==='folder'&&<Dropdown.Item onSelect={()=>addToCinema(file)}><Clapperboard size={15}/>添加到影视库</Dropdown.Item>}
                                            <Dropdown.Item onSelect={() => setDetail(file)}>
                                              <Info size={15} />
                                              详情与来源
                                            </Dropdown.Item>
                                            <Dropdown.Item
                                              onSelect={() => {
                                                setRename(file)
                                                setName(file.name)
                                              }}
                                            >
                                              <PencilLine size={15} />
                                              重命名
                                            </Dropdown.Item>
                                            <Dropdown.Item
                                              onSelect={() => action('favorite', [file.id], { favorite: !file.favorite })}
                                            >
                                              <Star size={15} />
                                              {file.favorite ? '取消收藏' : '收藏'}
                                            </Dropdown.Item>
                                            <Dropdown.Item
                                              onSelect={() => {
                                                setMove([file.id])
                                                setDestination('root')
                                              }}
                                            >
                                              <FolderInput size={15} />
                                              移动到…
                                            </Dropdown.Item>
                                            {file.kind !== 'folder' && (
                                              <Dropdown.Item onSelect={() => download([file.id])}>
                                                <ArrowDownToLine size={15} />
                                                下载
                                              </Dropdown.Item>
                                            )}
                                            <Dropdown.Item onSelect={() => setRecover([file.id])}>
                                              <ShieldCheck size={15} />
                                              恢复
                                            </Dropdown.Item>
                                            <Dropdown.Separator />
                                            <Dropdown.Item onSelect={() => setDeleting([file.id])} className="destructive">
                                              <Trash2 size={15} />
                                              移到回收站
                                            </Dropdown.Item>
                                          </>
                                        )}
                                      </Dropdown.Content>
                                    </Dropdown.Portal>
                                  </Dropdown.Root>
                                </div>
                              </ContextMenu.Trigger>
                              <ContextMenu.Portal>
                                <ContextMenu.Content className="dropdown-content">{menuItems(file)}</ContextMenu.Content>
                              </ContextMenu.Portal>
                            </ContextMenu.Root>
                          ),
                        )
                      )}
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        </div>
      </div>
      <footer className="library-footer">
        <span>
          {!selected.length && files.length < total && (
            <>
              已加载
              <i />
            </>
          )}
          <Folder size={15} />
          {scope.length - scopeFiles.length} 个文件夹
          <i />
          <FileText size={15} />
          {scopeFiles.length} 个文件
          {!selected.length && files.length > selectable.length && (
            <>
              <i />
              {files.length - selectable.length} 项传输
            </>
          )}
        </span>
        <span>
          {selected.length
            ? `已选 ${selected.length} 项`
            : files.length < total
              ? `已加载 ${files.length} / ${total} 项`
              : `共 ${total} 项`}
          <i />
          文件合计 {bytes(scopeBytes)}
        </span>
      </footer>
      <Modal
        open={create || !!rename}
        onClose={() => {
          setCreate(false)
          setRename(null)
        }}
        title={create ? '新建文件夹' : '重命名'}
        subtitle={label}
      >
        <form
          onSubmit={async (e) => {
            e.preventDefault()
            if (create) {
              setBusy(true)
              try {
                await api('/files', { account_id: account, name, parent_id: parent })
                setCreate(false)
                invalidate()
                toast.success('文件夹已创建')
              } catch (e) {
                toast.error((e as Error).message)
              } finally {
                setBusy(false)
              }
            } else if (rename && (await action('rename', [rename.id], { name }))) {
              setRename(null)
            }
          }}
        >
          <div className="modal-body">
            <label>
              名称
              <input
                autoFocus
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={300}
                placeholder="给它起一个好名字"
              />
            </label>
          </div>
          <div className="modal-actions">
            <button
              type="button"
              className="button secondary"
              onClick={() => {
                setCreate(false)
                setRename(null)
              }}
            >
              取消
            </button>
            <button disabled={busy} className="button primary">
              {create ? '创建文件夹' : '保存名称'}
            </button>
          </div>
        </form>
      </Modal>
      <Modal open={!!move} onClose={() => setMove(null)} title="移动到文件夹" subtitle={label}>
        <div className="modal-body">
          <FolderPicker
            value={destination}
            onBusyChange={setFolderEditing}
            onChange={(id) => setDestination(id)}
            exclude={move || []}
          />
        </div>
        <div className="modal-actions">
          <button className="button secondary" onClick={() => setMove(null)}>
            取消
          </button>
          <button
            className="button primary"
            disabled={busy || folderEditing}
            onClick={async () => {
              if (move && !folderEditing && (await action('move', move, { parent_id: destination }))) setMove(null)
            }}
          >
            移动到这里
          </button>
        </div>
      </Modal>
      <Confirm
        open={!!deleting}
        onClose={() => setDeleting(null)}
        title="移到回收站？"
        danger
        label="移到回收站"
        busy={busy}
        confirm={async () => {
          if (deleting && (await action('trash', deleting))) setDeleting(null)
        }}
      >
        <p>
          将所选 {deleting?.length} 项及其全部子项移到本地和 {label} 的回收站。
        </p>
      </Confirm>
      {purging && (
        <PurgePreview
          ids={purging}
          account={account}
          label={label}
          busy={busy}
          close={() => setPurging(null)}
          commit={(snapshot) => action('purge', purging, { confirm: true, snapshot })}
        />
      )}
      {review && snapshot && (
        <SelectionReview items={snapshot} selected={selectedIDs} toggle={toggle} close={() => setReview(false)} />
      )}
      {downloads && <Downloads items={downloads} close={() => setDownloads(null)} />}
      {report && (
        <Modal className="operation-modal" open onClose={() => setReport(null)} title="本地处理结果" subtitle={label}>
          <p>
            成功 {report.succeeded} 项 · 失败 {Object.keys(report.failed).length} 项 · 跳过 {report.skipped} 项
          </p>
          <div className="op-list">
            {Object.entries(report.failed).map(([id, error]) => (
              <div key={id}>
                {report.names.get(id) || id} · {error}
              </div>
            ))}
          </div>
          <div className="op-row">
            <button onClick={() => setReport(null)}>关闭</button>
            {!!Object.keys(report.failed).length && (
              <button
                disabled={busy}
                onClick={() => void action(report.action, Object.keys(report.failed), report.extra, report)}
              >
                仅重试失败项
              </button>
            )}
          </div>
        </Modal>
      )}
      <TaskDetail jobID={transferJob} onClose={() => setTransferJob(null)} />
      <DetailDrawer file={detail} onClose={() => setDetail(null)} />
      <MediaViewer file={preview} onClose={() => setPreview(null)} />
      <RecoveryDialog ids={recover} onClose={() => setRecover(null)} />
    </div>
  )
}

// Keep the same colour when a folder is renamed, moved or re-sorted.
const tones = ['sky', 'mango', 'mint', 'iris', 'rose', 'lagoon']
function folderTone(id: string) {
  let seed = 0
  for (const char of id) seed = (seed * 31 + char.charCodeAt(0)) >>> 0
  return tones[seed % tones.length]
}

function FileCover({ file, mode, onOpen }: { file: FileNode; mode: string; onOpen: () => void }) {
  const [broken, setBroken] = useState('')
  const type = fileType(file)
  const grid = mode === 'grid'
  const folder = type === 'folder'
  const playable = type === 'video' || type === 'audio'
  const thumb = !folder && file.thumbnail && broken !== file.thumbnail
  const extension = file.name.includes('.') ? file.name.split('.').at(-1)?.toUpperCase().slice(0, 8) : ''
  return (
    <div className={`file-cover ${type}`} data-tone={folder ? folderTone(file.id) : undefined}>
      {thumb ? (
        <img
          src={`/api/v1/files/${file.id}/thumbnail`}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => setBroken(file.thumbnail || '')}
        />
      ) : !grid ? (
        <FileIcon file={file} size={25} />
      ) : folder ? (
        <FolderCover key={file.folder_previews?.map((p) => p.url).join('|')} file={file} />
      ) : (
        <span className="file-art" aria-hidden="true">
          <FileIcon file={file} size={36} />
        </span>
      )}
      {grid && extension && !folder && <span className="cover-extension">{extension}</span>}
      {grid && (
        <button
          title={playable ? '播放' : '打开'}
          aria-label={`${playable ? '播放' : '打开'} ${file.name}`}
          className={playable ? 'cover-play' : 'cover-open'}
          onClick={(e) => {
            e.stopPropagation()
            onOpen()
          }}
        >
          {playable ? <Play size={18} fill="currentColor" /> : <ArrowUpRight size={18} />}
        </button>
      )}
    </div>
  )
}
