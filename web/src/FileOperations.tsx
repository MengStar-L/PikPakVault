import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Modal, Loading, ErrorState } from './components'
import { api, type FileNode } from './api'

export function PurgePreview({
  ids,
  account,
  label,
  close,
  commit,
  busy,
}: {
  ids: string[]
  account: string
  label: string
  close: () => void
  commit: (snapshot: string) => Promise<boolean>
  busy: boolean
}) {
  const q = useQuery({
    queryKey: ['preview', 'purge', account, ids],
    queryFn: () =>
      api<{ snapshot: string; folders: number; files: number; paths: string[] }>('/files/action', {
        account_id: account,
        action: 'purge',
        ids,
        preview: true,
      }),
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
  })
  const data = q.data
  return (
    <Modal
      className="operation-modal"
      open
      onClose={() => {
        if (!busy) close()
      }}
      title="永久移除备份记录"
      subtitle={label}
    >
      {q.isFetching ? (
        <Loading />
      ) : q.error ? (
        <ErrorState error={q.error} />
      ) : (
        data && (
          <>
            <p>
              共 {data.folders} 个文件夹、{data.files} 个文件。删除本地记录后无法撤销。
            </p>
            <div className="op-list">
              {data.paths.map((p, i) => (
                <div key={i}>{p}</div>
              ))}
            </div>
          </>
        )
      )}
      <div className="op-row">
        <button onClick={close} disabled={busy}>
          取消
        </button>
        <button onClick={() => void q.refetch()} disabled={busy || q.isFetching}>
          刷新范围
        </button>
        <button
          className="button danger"
          disabled={busy || q.isFetching || !!q.error || !data}
          onClick={async () => {
            if (data && (await commit(data.snapshot))) close()
          }}
        >
          永久移除
        </button>
      </div>
    </Modal>
  )
}

export function Downloads({ items, close }: { items: FileNode[]; close: () => void }) {
  const [state, setState] = useState<Record<string, string>>({})
  const [show, setShow] = useState(false)
  const url = (id: string) =>
    new URL('/api/v1/files/' + encodeURIComponent(id) + '/content?download=1', location.origin).href
  const links = items.map((f) => url(f.id)).join('\n')
  function send(files: FileNode[]) {
    const next = { ...state }
    for (const { id } of files) {
      try {
        const tab = window.open('about:blank', '_blank')
        if (!tab) throw Error()
        tab.opener = null
        tab.location.replace(url(id))
        next[id] = '已请求 · 未确认'
      } catch {
        next[id] = '未发起 · 请允许弹窗'
      }
    }
    setState(next)
  }
  const pending = items.filter((f) => !state[f.id]).slice(0, 5)
  return (
    <Modal
      className="operation-modal"
      open
      onClose={close}
      title={`下载清单 · ${items.length} 项`}
      subtitle="链接需要在已登录的浏览器中打开"
    >
      <div className="op-row">
        <button
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(links)
              toast.success('已复制下载链接')
            } catch {
              setShow(true)
            }
          }}
        >
          复制全部链接
        </button>
        <button className="button primary" disabled={!pending.length} onClick={() => send(pending)}>
          发起下一批（{pending.length}）
        </button>
      </div>
      {show && <textarea readOnly autoFocus onFocus={(e) => e.target.select()} value={links} aria-label="下载链接" />}
      <div className="op-list">
        {items.map((f) => (
          <div key={f.id}>
            <span>{f.name}</span>
            <small>{state[f.id] || '待发起'}</small>
            <button onClick={() => send([f])}>{state[f.id] ? '再次请求' : '下载'}</button>
          </div>
        ))}
      </div>
    </Modal>
  )
}

export function SelectionReview({
  items,
  selected,
  toggle,
  close,
}: {
  items: FileNode[]
  selected: Set<string>
  toggle: (id: string) => void
  close: () => void
}) {
  const [only, setOnly] = useState(false)
  const [search, setSearch] = useState('')
  const [limit, setLimit] = useState(100)
  const matches = items.filter((f) => (!only || !selected.has(f.id)) && f.name.toLowerCase().includes(search.toLowerCase()))
  return (
    <Modal
      className="operation-modal"
      open
      onClose={close}
      title={`已选 ${selected.size} 项 · 已排除 ${items.length - selected.size} 项`}
    >
      <div className="op-row">
        <input type="search" placeholder="按文件名查找" value={search} onChange={(e) => setSearch(e.target.value)} />
        <label>
          <input type="checkbox" checked={only} onChange={(e) => setOnly(e.target.checked)} />
          只看排除项
        </label>
      </div>
      <div className="op-list">
        {matches.slice(0, limit).map((f) => (
          <div key={f.id}>
            <label>
              <input type="checkbox" checked={selected.has(f.id)} onChange={() => toggle(f.id)} /> {f.name}
            </label>
          </div>
        ))}
        {matches.length > limit && <button onClick={() => setLimit(limit + 100)}>加载更多</button>}
      </div>
      <div className="op-row">
        <button onClick={close}>完成</button>
      </div>
    </Modal>
  )
}
