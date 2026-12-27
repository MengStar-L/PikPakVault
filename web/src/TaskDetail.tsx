import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronDown, LoaderCircle, RotateCcw } from 'lucide-react'
import { toast } from 'sonner'
import { api, bytes, jobDisplayState } from './api'
import type { Job } from './api'
import { ErrorState, Loading, Modal, Status } from './components'
import { useJobRetry } from './useJobRetry'
import { JobLane } from './JobLane'

export function TaskDetail({
  job = null,
  jobID,
  onClose,
}: {
  job?: Job | null
  jobID?: string | null
  onClose: () => void
}) {
  const id = jobID || job?.id
  const retry = useJobRetry()
  const client = useQueryClient()
  const [ids, setIds] = useState('')
  const [source, setSource] = useState('')
  const [busy, setBusy] = useState(false)
  const q = useQuery({
    queryKey: ['job-detail', id],
    queryFn: () =>
      api<{
        job: Job
        problems: Record<string, string>
        transfers: Record<string, { phase: string; stage_id: string; verified_by_files?: boolean }>
        scan_report?: { source: string; mode: string; count: number; bytes: number }[]
        cleanup_results?: Record<string, string>
      }>(`/jobs/${id}`),
    enabled: !!id,
    refetchInterval: (query) =>
      ['queued', 'running', 'waiting', 'retry'].includes(query.state.data?.job.state || '') ? 5000 : false,
  })
  async function associate() {
    if (!id) return
    setBusy(true)
    try {
      await api(`/jobs/${id}/associate`, {
        source_id: source || Object.keys(q.data?.transfers || {})[0] || '',
        remote_ids: ids.split(/[\s,]+/).filter(Boolean),
      })
      toast.success('已关联转存结果，任务将继续核对')
      client.invalidateQueries({ queryKey: ['jobs'] })
      onClose()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal open={!!id} onClose={onClose} title="任务详情" wide>
      <div className="modal-body">
        {q.isLoading ? (
          <Loading />
        ) : q.error ? (
          <ErrorState error={q.error} />
        ) : (
          q.data && (
            <>
              <h3 className="break-anywhere">{q.data.job.title}</h3>
              <div className="task-detail-status">
                <Status state={jobDisplayState(q.data.job)} />
                <JobLane job={q.data.job} />
              </div>
              {q.data.job.state !== 'completed' && (
                <div className="task-completion detail-progress">
                  <progress max={100} value={q.data.job.progress} aria-label="任务进度" />
                  <strong>{q.data.job.progress}%</strong>
                </div>
              )}
              {q.data.job.message && <div className="task-detail-message">{q.data.job.message}</div>}
              {!!q.data.scan_report?.length && (
                <div className="op-list">
                  {q.data.scan_report.map((g, i) => (
                    <div key={i}>
                      <span>
                        {g.source} · {g.mode} {g.count} 项
                      </span>
                      <small>
                        {g.source.toLowerCase().includes('teldrive')
                          ? '预计下载、上传各 ' + bytes(g.bytes)
                          : '文件大小 ' + bytes(g.bytes)}
                      </small>
                    </div>
                  ))}
                </div>
              )}
              {Object.entries(q.data.problems || {}).map(([id, message]) => (
                <div className="problem-row" key={id}>
                  <code>{id}</code>
                  <p>{message}</p>
                </div>
              ))}
              {Object.entries(q.data.cleanup_results || {}).map(([id, message]) => (
                <div className="problem-row" key={id}>
                  <code>{id}</code>
                  <p>{message}</p>
                </div>
              ))}
              {Object.keys(q.data.transfers || {}).length > 0 && (
                <details className="advanced-settings">
                  <summary>
                    关联无法自动识别的转存结果
                    <ChevronDown size={15} />
                  </summary>
                  <p className="muted">
                    仅填写你确认由本次转存生成的文件 / 文件夹
                    ID。程序会核对实际文件，按本地目标路径整理；已在正确位置的文件无需移动。
                  </p>
                  {Object.keys(q.data.transfers).length > 1 && (
                    <label>
                      来源批次
                      <select value={source} onChange={(e) => setSource(e.target.value)}>
                        {Object.keys(q.data.transfers).map((id) => (
                          <option key={id} value={id}>
                            {id}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  <label>
                    保存结果的文件 ID
                    <textarea
                      rows={3}
                      value={ids}
                      onChange={(e) => setIds(e.target.value)}
                      placeholder="多个 ID 用换行或逗号分隔"
                    />
                  </label>
                  <button
                    className="button primary"
                    disabled={busy || !ids.trim() || ['running', 'completed'].includes(q.data.job.state)}
                    onClick={associate}
                  >
                    关联并继续
                  </button>
                </details>
              )}
            </>
          )
        )}
      </div>
      <div className="modal-actions">
        {id &&
          q.data &&
          !['completed', 'cancelled', 'running', 'queued'].includes(q.data.job.state) &&
          jobDisplayState(q.data.job) !== 'waiting_space' && (
            <button className="button primary" disabled={!!retry.busyJob} onClick={() => void retry.retry(id)}>
              {retry.busyJob ? <LoaderCircle size={16} className="spin" /> : <RotateCcw size={16} />}{' '}
              {retry.busyJob ? '正在重试' : '重试原任务'}
            </button>
          )}
        <button className="button secondary" onClick={onClose}>
          关闭
        </button>
      </div>
    </Modal>
  )
}
