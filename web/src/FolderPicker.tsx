import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import * as Dropdown from '@radix-ui/react-dropdown-menu'
import {
  ArrowUp,
  Check,
  ChevronRight,
  Ellipsis,
  Folder,
  FolderOpen,
  FolderPlus,
  Home,
  LoaderCircle,
  PencilLine,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react'
import { toast } from 'sonner'
import { api } from './api'
import type { FilesResult } from './api'
import { Modal } from './components'
import { useAccounts } from './AccountHealth'
import { canConfirmFolder, chosenFolder, folderChoice } from './folderChoice'
import type { Crumb, Location } from './folderChoice'

type FolderEdit = { account: string; kind: 'create' | 'rename' | 'trash'; id: string; name: string }
type Remote = { base: string; token: string }
type RemotePage = { items: (Crumb & { type: string })[]; meta: { currentPage: number; totalPages: number } }
type Page = { crumbs: Crumb[]; folders: Crumb[]; pages: number; account: string }
const pageSize = 100

function localPage(id: string, page: number, filter: string, signal: AbortSignal, limit = pageSize) {
  const q = new URLSearchParams({
    picker: '1',
    transfers: '0',
    kind: 'folder',
    parent: id,
    limit: String(limit),
    page: String(page),
    folder_name: filter,
  })
  return api<FilesResult>('/files?' + q, undefined, 'GET', { signal })
}
type PickerProps = {
  initial: string
  title?: string
  label?: string
  subtitle?: string
  exclude?: string[]
  readOnly?: boolean
  remote?: Remote
  initialTrail?: Crumb[]
  close: () => void
  confirm: (choice: Location) => Promise<boolean> | boolean | void
}

// A field displays only the committed value. The dialog owns all tentative
// navigation, so Esc and Cancel discard it without touching the parent form.
export function FolderField({
  value,
  label = '保存到',
  onChange,
  disabled = false,
  readOnly = false,
  placeholder = '选择文件夹',
  fallback,
}: {
  value: string
  label?: string
  onChange: (id: string) => void
  disabled?: boolean
  readOnly?: boolean
  placeholder?: string
  fallback?: string
}) {
  const [open, setOpen] = useState(false)
  const account = useAccounts().data?.active_id
  const client = useQueryClient()
  const path = useQuery({
    queryKey: ['picker', 'path', value, account],
    enabled: !!value && value !== 'root',
    queryFn: async ({ signal }) => (await localPage(value, 0, '', signal, 1)).breadcrumbs,
    retry: false,
    staleTime: 15000,
  })
  const name = !value
    ? placeholder
    : value === 'root'
      ? '我的文件'
      : path.isError
        ? '目录不可用，请重新选择'
        : path.data
          ? folderChoice(path.data, undefined).path
          : fallback || '读取中…'
  return (
    <div className="destination-section">
      <div className="destination-row">
        <span>
          <Folder size={17} />
          {label}
        </span>
        <button type="button" aria-haspopup="dialog" disabled={disabled} onClick={() => setOpen(true)}>
          <span className="destination-path" title={name}>
            {name}
          </span>
          <span className="destination-toggle">
            {value ? '更改' : '选择'}
            <ChevronRight size={15} />
          </span>
        </button>
      </div>
      {open && (
        <FolderDialog
          initial={value || 'root'}
          initialTrail={path.data}
          readOnly={readOnly}
          close={() => setOpen(false)}
          confirm={(choice) => {
            client.setQueryData(['picker', 'path', choice.id, account], choice.trail)
            onChange(choice.id)
          }}
        />
      )}
    </div>
  )
}

export function FolderDialog({
  initial,
  title = '选择文件夹',
  label = '选择此文件夹',
  subtitle,
  confirm,
  close,
  exclude = [],
  readOnly = false,
  remote,
  initialTrail = [],
}: PickerProps) {
  const root = remote ? '' : 'root'
  const [current, setCurrent] = useState(initial)
  const [page, setPage] = useState(0)
  const [trail, setTrail] = useState<Crumb[]>(initialTrail)
  const [selected, setSelected] = useState('')
  const [text, setText] = useState('')
  const [filter, setFilter] = useState('')
  const [busy, setBusy] = useState(false)
  const [editing, setEditing] = useState<FolderEdit | null>(null)
  const [draft, setDraft] = useState('')
  const [error, setError] = useState('')
  const heading = useRef<HTMLDivElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const crumbEnd = useRef<HTMLSpanElement>(null)
  const submitting = useRef(false)
  const mounted = useRef(true)
  const remoteKey = useId()
  const accounts = useAccounts()
  const client = useQueryClient()
  const editable = !remote && !readOnly
  const q = useQuery<Page>({
    queryKey: remote
      ? ['td-picker', remoteKey, current, page]
      : ['picker', 'page', current, page, filter, accounts.data?.active_id],
    queryFn: async ({ signal }) => {
      if (remote) {
        const result = await api<RemotePage>(
          '/teldrive/browse',
          { base_url: remote.base, token: remote.token, folder_id: current, page: page + 1 },
          'POST',
          { signal },
        )
        return {
          crumbs: trail,
          folders: result.items.filter((f) => f.type === 'folder').map(({ id, name }) => ({ id, name })),
          pages: Math.max(1, result.meta.totalPages),
          account: '',
        }
      }
      const result = await localPage(current, page, filter, signal)
      return {
        crumbs: result.breadcrumbs,
        folders: result.files.filter((f) => !f.transfer && f.kind === 'folder').map(({ id, name }) => ({ id, name })),
        pages: Math.max(1, Math.ceil(result.total / pageSize)),
        account: result.account_id,
      }
    },
    retry: false,
    gcTime: remote ? 0 : 300000,
    refetchOnWindowFocus: false,
  })
  const crumbs = q.data?.crumbs ?? trail
  useEffect(() => {
    if (!remote && q.data) setTrail(q.data.crumbs)
  }, [q.data, remote])
  const currentChoice = folderChoice(crumbs, undefined, !!remote)
  const canGoUp = current !== root && currentChoice.id === current
  const name = currentChoice.name
  const pages = q.data?.pages || 1
  const folders = (q.data?.folders || []).filter((f) => !exclude.includes(f.id))
  const choice = chosenFolder(folders, selected, exclude)
  const target = folderChoice(crumbs, choice, !!remote)
  const locked = busy || !!editing
  const valid =
    !!q.data &&
    !q.isError &&
    (!!remote || accounts.data?.active_id === q.data.account) &&
    currentChoice.id === current &&
    !exclude.includes(current) &&
    !crumbs.some((c) => exclude.includes(c.id)) &&
    text.trim() === filter
  const canConfirm = !locked && canConfirmFolder(valid && !q.isFetching, selected, choice, !!filter)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  useEffect(() => {
    if (text.trim() === filter) return
    const t = setTimeout(() => {
      setFilter(text.trim())
      setPage(0)
    }, 180)
    return () => clearTimeout(t)
  }, [text, filter])
  useEffect(() => {
    if (q.data && page >= pages) {
      setSelected('')
      setPage(pages - 1)
    }
  }, [q.data, page, pages])
  useLayoutEffect(() => {
    scroller.current?.scrollTo({ top: 0 })
    const nav = crumbEnd.current?.parentElement
    if (nav) nav.scrollLeft = nav.scrollWidth
  }, [current, page, filter, q.data?.crumbs.length])
  function navigate(next: Crumb[]) {
    if (locked) return
    setCurrent(next.at(-1)?.id ?? root)
    setTrail(next)
    setPage(0)
    setSelected('')
    setText('')
    setFilter('')
    setError('')
    heading.current?.focus({ preventScroll: true })
  }
  function enter(f: Crumb) {
    if (valid) navigate([...crumbs, f])
  }
  function edit(kind: FolderEdit['kind'], id = current, label = name) {
    if (!editable || locked || !q.data) return
    setEditing({ kind, id, name: label, account: q.data.account })
    setDraft(kind === 'create' ? '' : label)
    setError('')
  }
  async function saveFolder() {
    if (!editing || submitting.current || (editing.kind !== 'trash' && !draft.trim())) return
    submitting.current = true
    setBusy(true)
    setError('')
    const operation = editing,
      nextName = draft.trim()
    try {
      let next = crumbs
      if (operation.kind === 'create') {
        const result = await api<{ id: string }>('/files', {
          account_id: operation.account,
          parent_id: current,
          name: nextName,
        })
        next = [...crumbs, { id: result.id, name: nextName }]
      } else {
        await api('/files/action', {
          account_id: operation.account,
          ids: [operation.id],
          action: operation.kind,
          ...(operation.kind === 'rename' ? { name: nextName } : {}),
        })
        if (operation.kind === 'trash' && operation.id === current) next = crumbs.slice(0, -1)
        if (operation.kind === 'rename') next = crumbs.map((c) => (c.id === operation.id ? { ...c, name: nextName } : c))
      }
      await client.cancelQueries({ queryKey: ['picker'] })
      if (mounted.current) {
        const id = next.at(-1)?.id ?? root
        if (id !== current) {
          setPage(0)
          setText('')
          setFilter('')
          setSelected('')
        }
        if (operation.kind === 'trash' && operation.id === selected) setSelected('')
        setCurrent(id)
        setTrail(next)
        setEditing(null)
        heading.current?.focus({ preventScroll: true })
        toast.success(
          operation.kind === 'create' ? '文件夹已创建' : operation.kind === 'rename' ? '文件夹已重命名' : '已移到回收站',
        )
      }
      await Promise.all(
        ['picker', 'files', 'jobs', 'summary', 'rss', 'teldrive', 'cinema', 'detail'].map((key) =>
          client.invalidateQueries({ queryKey: [key] }),
        ),
      )
    } catch (e) {
      if (mounted.current) setError((e as Error).message)
    } finally {
      submitting.current = false
      if (mounted.current) setBusy(false)
    }
  }
  async function apply() {
    if (!canConfirm || submitting.current) return
    submitting.current = true
    setBusy(true)
    try {
      if ((await confirm(target)) !== false) close()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      submitting.current = false
      if (mounted.current) setBusy(false)
    }
  }
  function folderMenu(id: string, label: string, currentFolder = false) {
    return (
      <Dropdown.Root>
        <Dropdown.Trigger asChild>
          <button
            type="button"
            className="picker-menu"
            disabled={locked || !valid}
            aria-label={currentFolder ? '当前文件夹操作' : `${label} 的文件夹操作`}
            title="文件夹操作"
          >
            <Ellipsis size={17} />
          </button>
        </Dropdown.Trigger>
        <Dropdown.Portal>
          <Dropdown.Content
            className="dropdown-content"
            align="end"
            sideOffset={5}
            onCloseAutoFocus={(e) => e.preventDefault()}
          >
            <Dropdown.Item onSelect={() => edit('rename', id, label)}>
              <PencilLine size={15} />
              重命名
            </Dropdown.Item>
            <Dropdown.Item className="destructive" onSelect={() => edit('trash', id, label)}>
              <Trash2 size={15} />
              移到回收站
            </Dropdown.Item>
          </Dropdown.Content>
        </Dropdown.Portal>
      </Dropdown.Root>
    )
  }

  return (
    <Modal
      open
      title={title}
      subtitle={subtitle}
      wide
      className="folder-dialog"
      onClose={() => {
        if (!submitting.current) close()
      }}
    >
      <div
        className="folder-picker"
        aria-label="文件夹选择器"
        onKeyDown={(e) => {
          if (
            locked ||
            !e.currentTarget.contains(e.target as Node) ||
            e.target instanceof HTMLInputElement ||
            e.defaultPrevented
          )
            return
          if (e.key === 'Backspace' && canGoUp) {
            e.preventDefault()
            navigate(crumbs.slice(0, -1))
            return
          }
          if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
          const rows = Array.from(scroller.current!.querySelectorAll<HTMLButtonElement>('.folder-pick'))
          if (!rows.length) return
          e.preventDefault()
          const i = rows.indexOf(document.activeElement as HTMLButtonElement)
          const index = i < 0 ? (e.key === 'ArrowDown' ? 0 : rows.length - 1) : i + (e.key === 'ArrowDown' ? 1 : -1)
          const row = rows[Math.max(0, Math.min(rows.length - 1, index))]
          row.focus()
          row.click()
        }}
      >
        <div className="picker-toolbar" ref={heading} tabIndex={-1}>
          <button
            type="button"
            className="picker-up"
            disabled={locked || !canGoUp}
            aria-label="返回上级"
            title="返回上级"
            onClick={() => navigate(crumbs.slice(0, -1))}
          >
            <ArrowUp size={17} />
          </button>
          <nav className="picker-crumb" aria-label="文件夹路径">
            <button
              type="button"
              disabled={locked}
              aria-current={current === root ? 'location' : undefined}
              onClick={() => navigate([])}
            >
              <Home size={15} />
              {remote ? 'TelDrive' : '我的文件'}
            </button>
            {crumbs.map((c, i) => (
              <span key={c.id}>
                <ChevronRight size={13} />
                <button
                  type="button"
                  title={c.name}
                  disabled={locked}
                  aria-current={c.id === current ? 'location' : undefined}
                  onClick={() => navigate(crumbs.slice(0, i + 1))}
                >
                  {c.name}
                </button>
              </span>
            ))}
            <span className="picker-crumb-end" ref={crumbEnd} />
          </nav>
          {editable && current !== root && !!crumbs.length && folderMenu(current, name, true)}
        </div>
        {!remote && (
          <div className="folder-tools">
            <div className="folder-filter">
              <Search size={16} />
              <input
                aria-label="搜索当前目录"
                placeholder="搜索当前目录"
                value={text}
                disabled={locked}
                onChange={(e) => {
                  setSelected('')
                  setText(e.target.value)
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.preventDefault()
                }}
              />
              {text && (
                <button
                  type="button"
                  aria-label="清空搜索"
                  disabled={locked}
                  onClick={() => {
                    setText('')
                    setSelected('')
                  }}
                >
                  <X size={16} />
                </button>
              )}
            </div>
            {editable && (
              <button type="button" className="picker-create" disabled={locked || !valid} onClick={() => edit('create')}>
                <FolderPlus size={17} />
                新建文件夹
              </button>
            )}
          </div>
        )}
        {editing && (
          <div
            data-modal-escape-boundary
            className={`picker-editor ${editing.kind === 'trash' ? 'is-delete' : ''}`}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              if (e.key === 'Enter' && e.target instanceof HTMLInputElement) {
                e.stopPropagation()
                e.preventDefault()
                void saveFolder()
              }
              if (e.key === 'Escape') {
                e.preventDefault()
                e.stopPropagation()
                if (!busy) {
                  setEditing(null)
                  setError('')
                }
              }
            }}
          >
            <div className="picker-editor-inner">
              <div className="picker-editor-heading">
                <strong>
                  {accounts.data?.accounts.find((a) => a.id === editing.account)?.name || editing.account || '未连接账号'} ·{' '}
                  {editing.kind === 'create' ? '新建文件夹' : editing.kind === 'rename' ? '重命名文件夹' : '移到回收站？'}
                </strong>
                <button
                  type="button"
                  aria-label="取消文件夹操作"
                  disabled={busy}
                  onClick={() => {
                    setEditing(null)
                    setError('')
                  }}
                >
                  <X size={15} />
                </button>
              </div>
              {editing.kind === 'trash' ? (
                <p>
                  “{editing.name}”及其中的内容将移到本地和当前账号的回收站，之后可以还原。
                  {editing.id === current && '删除后将返回上一级目录。'}
                </p>
              ) : (
                <input
                  key={`${editing.kind}:${editing.id}`}
                  autoFocus
                  aria-label="文件夹名称"
                  placeholder="输入文件夹名称"
                  maxLength={300}
                  value={draft}
                  disabled={busy}
                  onChange={(e) => setDraft(e.target.value)}
                />
              )}
              {error && (
                <div role="alert" className="picker-edit-error">
                  {error}
                </div>
              )}
              <div className="picker-editor-actions">
                <button
                  type="button"
                  className="button secondary small"
                  disabled={busy}
                  onClick={() => {
                    setEditing(null)
                    setError('')
                  }}
                >
                  取消
                </button>
                <button
                  type="button"
                  className={`button small ${editing.kind === 'trash' ? 'danger' : 'primary'}`}
                  disabled={busy || (editing.kind !== 'trash' && !draft.trim())}
                  onClick={() => void saveFolder()}
                >
                  {busy && <LoaderCircle size={14} className="spin" />}
                  {editing.kind === 'create' ? '创建并进入' : editing.kind === 'rename' ? '保存名称' : '移到回收站'}
                </button>
              </div>
            </div>
          </div>
        )}
        <div className="picker-list" aria-busy={q.isFetching} ref={scroller}>
          {q.isPending || text.trim() !== filter ? (
            <div className="picker-message" role="status">
              <LoaderCircle size={21} className="spin" />
              读取中…
            </div>
          ) : q.isError ? (
            <div className="picker-message picker-error" role="alert">
              {q.error.message}
              <button className="button secondary" type="button" onClick={() => void q.refetch()}>
                <RefreshCw size={15} />
                重试
              </button>
            </div>
          ) : folders.length ? (
            folders.map((f) => (
              <div key={f.id} className={`picker-row${choice?.id === f.id ? ' chosen' : ''}`}>
                <button
                  type="button"
                  className="folder-pick"
                  aria-pressed={choice?.id === f.id}
                  disabled={locked}
                  onClick={() => setSelected(f.id)}
                  onDoubleClick={() => enter(f)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === 'ArrowRight') {
                      e.preventDefault()
                      enter(f)
                    }
                  }}
                >
                  <Folder size={21} />
                  <span title={f.name}>{f.name}</span>
                  {choice?.id === f.id && <Check size={17} />}
                </button>
                {editable && folderMenu(f.id, f.name)}
                <button
                  className="folder-enter"
                  type="button"
                  aria-label={`进入 ${f.name}`}
                  title="进入文件夹"
                  disabled={locked || !valid}
                  onClick={() => enter(f)}
                >
                  <ChevronRight size={19} />
                </button>
              </div>
            ))
          ) : (
            <div className="picker-message">
              <FolderOpen size={30} />
              {filter ? '没有匹配的文件夹' : remote ? '本页没有子文件夹' : '没有可选的子文件夹'}
            </div>
          )}
        </div>
        {pages > 1 && (
          <div className="pagination">
            <button
              type="button"
              disabled={locked || page === 0}
              onClick={() => {
                setSelected('')
                setPage(page - 1)
              }}
            >
              上一页
            </button>
            <span>
              {page + 1} / {pages}
            </span>
            <button
              type="button"
              disabled={locked || page + 1 >= pages}
              onClick={() => {
                setSelected('')
                setPage(page + 1)
              }}
            >
              下一页
            </button>
          </div>
        )}
      </div>
      <div className="picker-destination" aria-live="polite">
        <span>已选</span>
        <strong title={target.path}>
          {currentChoice.id !== current
            ? q.isError
              ? '目录不可用'
              : '读取中…'
            : !choice && (text.trim() || selected)
              ? '请选择文件夹'
              : target.path}
        </strong>
        {choice && (
          <button
            type="button"
            disabled={locked}
            onClick={() => {
              setSelected('')
              setText('')
              setFilter('')
            }}
          >
            选当前目录
          </button>
        )}
      </div>
      <div className="modal-actions">
        <button type="button" className="button secondary" disabled={busy} onClick={close}>
          取消
        </button>
        <button type="button" className="button primary" disabled={!canConfirm} onClick={() => void apply()}>
          {busy && <LoaderCircle size={15} className="spin" />}
          {label}
        </button>
      </div>
    </Modal>
  )
}
