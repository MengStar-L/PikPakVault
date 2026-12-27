import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { motion } from 'motion/react'
import { toast } from 'sonner'
import {
  AlertCircle,
  ArrowRight,
  ArrowUpRight,
  ChevronDown,
  Clock3,
  Cloud,
  FileText,
  KeyRound,
  LoaderCircle,
  LockKeyhole,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  ShieldQuestion,
} from 'lucide-react'
import { api, bytes, dateTime } from './api'
import type { Account, FilesResult, Job, Summary } from './api'
import { Confirm, EmptyState, ErrorState, FileIcon, Loading, Modal, Status } from './components'
import { TaskDetail } from './TaskDetail'
import { RecoveryDialog } from './dialogs'
import { AccountVerifyButton, accountIssue, useAccounts } from './AccountHealth'
import { AccountVerification } from './AccountVerification'

export function AccountsPage() {
  const client = useQueryClient()
  const navigate = useNavigate()
  const q = useAccounts()
  const [form, setForm] = useState<Account | null | false>(false)
  const [name, setName] = useState('')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [token, setToken] = useState('')
  const [accessToken, setAccessToken] = useState('')
  const [device, setDevice] = useState('')
  const [captcha, setCaptcha] = useState('')
  const [method, setMethod] = useState('password')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [switchTo, setSwitchTo] = useState<Account | null>(null)
  function edit(account: Account | null) {
    setForm(account)
    setName(account?.name || '')
    setUsername('')
    setPassword('')
    setToken('')
    setAccessToken('')
    setDevice('')
    setCaptcha('')
    setError('')
    setMethod('password')
  }
  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      await api(
        form ? `/accounts/${form.id}` : '/accounts',
        {
          name,
          username: method === 'password' ? username : '',
          password: method === 'password' ? password : '',
          refresh_token: method === 'token' ? token : '',
          access_token: method === 'token' ? accessToken : '',
          device_id: device,
          captcha_token: captcha,
        },
        form ? 'PATCH' : 'POST',
      )
      toast.success(form ? '账号信息已更新' : '账号已添加，正在验证连接')
      setForm(false)
      client.invalidateQueries({ queryKey: ['accounts'] })
      client.invalidateQueries({ queryKey: ['jobs'] })
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  async function activate() {
    if (!switchTo) return
    setBusy(true)
    try {
      await api(`/accounts/${switchTo.id}/activate`, {})
      toast.success('已切换账号')
      setSwitchTo(null)
      client.invalidateQueries()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const accounts = q.data?.accounts || []
  const ready = accounts.filter((account) => !accountIssue(account)).length
  return (
    <div className="scroll-page">
      <div className="section-toolbar">
        <div className="counter-line">
          <span>
            账号 <b>{accounts.length}</b>
          </span>
          <span>
            可用 <b>{ready}</b>
          </span>
          <span>
            需处理 <b>{accounts.length - ready}</b>
          </span>
        </div>
        <button className="button primary" onClick={() => edit(null)}>
          <Plus size={17} />
          添加账号
        </button>
      </div>
      <ScanStatus />
      {q.isLoading ? (
        <Loading />
      ) : q.error ? (
        <ErrorState error={q.error} />
      ) : !q.data?.accounts.length ? (
        <EmptyState icon={Cloud} title="尚未连接 PikPak 账号">
          <button className="button primary" onClick={() => edit(null)}>
            <Plus size={17} />
            连接第一个账号
          </button>
        </EmptyState>
      ) : (
        <div className="account-grid">
          {q.data.accounts.map((account, index) => {
            const active = account.id === q.data.active_id
            const issue = accountIssue(account)
            return (
              <motion.article
                key={account.id}
                className={`account-card ${active ? 'current' : ''} ${issue ? 'has-issue' : ''}`}
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: Math.min(index * 0.04, 0.2) }}
              >
                <div className="account-card-top">
                  <span className={`account-avatar tone-${index % 4}`}>{account.name.slice(0, 1).toUpperCase()}</span>
                  <div>
                    <h2>{account.name}</h2>
                    <span className="account-identity">
                      {account.identity ? 'PikPak · ' + account.identity.slice(0, 10) + '…' : '等待身份验证'}
                    </span>
                  </div>
                  {active && (
                    <span className="current-badge">
                      <i />
                      当前账号
                    </span>
                  )}
                </div>
                <div className="account-capacity">
                  <span>{issue ? '上次读取的云端容量' : '云端存储'}</span>
                  <strong>
                    {bytes(account.quota_used)}
                    <small> / {bytes(account.quota_limit)}</small>
                  </strong>
                  <div className="storage-meter">
                    <i
                      style={{
                        width: `${account.quota_limit ? Math.min((account.quota_used / account.quota_limit) * 100, 100) : 0}%`,
                      }}
                    />
                  </div>
                  {issue && <small className="capacity-stale">账号异常，容量暂未核实</small>}
                </div>
                <div className="account-meta">
                  <Status state={issue?.state || account.status} />
                  <span>
                    <LockKeyhole size={13} />
                    凭据已加密
                  </span>
                </div>
                {issue && (
                  <div className="account-error">
                    <AlertCircle size={16} />
                    <div>
                      <p>{account.error || issue.title}</p>
                      <p className="account-guidance">{issue.guidance}</p>
                    </div>
                  </div>
                )}
                {account.status === 'verification_required' && (
                  <AccountVerification account={account} onEdit={() => edit(account)} />
                )}
                <div className="account-card-actions">
                  <button className="text-button" onClick={() => edit(account)}>
                    <KeyRound size={14} />
                    更新凭据
                  </button>
                  <AccountVerifyButton account={account} compact />
                  {active ? (
                    <button className="button secondary" onClick={() => navigate('/recovery')}>
                      管理恢复
                      <ArrowRight size={14} />
                    </button>
                  ) : (
                    <button
                      className="button primary"
                      disabled={account.status !== 'ready'}
                      onClick={() => setSwitchTo(account)}
                    >
                      切换到此账号
                    </button>
                  )}
                </div>
              </motion.article>
            )
          })}
        </div>
      )}
      <Modal
        open={form !== false}
        onClose={() => setForm(false)}
        title={form ? '更新账号凭据' : '连接 PikPak 账号'}
        subtitle="账号仅用于云端存储，站点登录密码独立管理。"
      >
        <form onSubmit={submit}>
          <div className="modal-body form-stack">
            <label>
              账号名称
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="例如：我的主账号"
                required
                maxLength={100}
              />
            </label>
            <div className="segmented">
              <button type="button" className={method === 'password' ? 'active' : ''} onClick={() => setMethod('password')}>
                账号密码
              </button>
              <button type="button" className={method === 'token' ? 'active' : ''} onClick={() => setMethod('token')}>
                导入令牌
              </button>
            </div>
            {method === 'password' ? (
              <>
                <label>
                  PikPak 邮箱 / 手机号
                  <input
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="账号"
                    autoComplete="off"
                    required={!form}
                  />
                </label>
                <label>
                  PikPak 密码
                  <input
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    autoComplete="new-password"
                    required={!form}
                  />
                </label>
              </>
            ) : (
              <>
                <label>
                  Refresh Token
                  <textarea
                    value={token}
                    onChange={(e) => setToken(e.target.value)}
                    rows={3}
                    autoComplete="off"
                    placeholder="粘贴可续期令牌"
                  />
                </label>
                <label>
                  Access Token <span className="muted">（可选）</span>
                  <textarea
                    value={accessToken}
                    onChange={(e) => setAccessToken(e.target.value)}
                    rows={2}
                    autoComplete="off"
                  />
                </label>
              </>
            )}
            <details className="advanced-settings">
              <summary>
                设备与验证信息 <ChevronDown size={14} />
              </summary>
              <label>
                Device ID
                <input
                  value={device}
                  onChange={(e) => setDevice(e.target.value)}
                  autoComplete="off"
                  placeholder="令牌对应的设备 ID（如有）"
                />
              </label>
              <label>
                Captcha Token
                <input
                  value={captcha}
                  onChange={(e) => setCaptcha(e.target.value)}
                  autoComplete="off"
                  placeholder="手动完成验证后填写（如需要）"
                />
              </label>
            </details>
            {error && (
              <div className="inline-error" role="alert">
                {error}
              </div>
            )}
          </div>
          <div className="modal-actions">
            <button type="button" className="button secondary" onClick={() => setForm(false)}>
              取消
            </button>
            <button className="button primary" disabled={busy}>
              {busy ? <LoaderCircle size={16} className="spin" /> : <Cloud size={17} />} {form ? '保存凭据' : '连接账号'}
            </button>
          </div>
        </form>
      </Modal>
      <Confirm
        open={!!switchTo}
        onClose={() => setSwitchTo(null)}
        title="切换云端账号？"
        label="确认切换"
        busy={busy}
        confirm={activate}
      >
        <p>
          切换到 <strong>{switchTo?.name}</strong>。旧账号的本地任务将暂停，本地目录、收藏和来源会保留。
        </p>
        <p className="muted">切换后会检查专用目录。请在恢复中心核对缺失项。</p>
      </Confirm>
    </div>
  )
}

export { TasksPage } from './TasksPage'

const pageSize = 100

export function RecoveryPage() {
  const client = useQueryClient()
  const navigate = useNavigate()
  const [page, setPage] = useState(0)
  const [selected, setSelected] = useState<string[]>([])
  const [recover, setRecover] = useState<string[] | null>(null)
  const [scanning, setScanning] = useState(false)
  const [detail, setDetail] = useState<string | null>(null)
  const summary = useQuery({ queryKey: ['summary'], queryFn: () => api<Summary>('/summary') })
  const account = summary.data?.active_account
  const q = useQuery({
    queryKey: ['files', 'recovery', account, page],
    queryFn: () => api<FilesResult>(`/files?view=missing&limit=${pageSize}&page=${page}`),
    enabled: !!summary.data,
  })
  const files = q.data?.files ?? []
  const total = q.data?.total ?? summary.data?.missing
  const pages = Math.max(1, Math.ceil((total ?? 0) / pageSize))
  const chosen = files.filter((file) => selected.includes(file.id)).map((file) => file.id)
  const all = files.length > 0 && files.length === chosen.length

  function changePage(index: number) {
    setPage(index)
    setSelected([])
  }

  useEffect(() => {
    if (total !== undefined && page >= pages) changePage(pages - 1)
  }, [page, pages, total])

  async function scan() {
    setScanning(true)
    try {
      const job = await api<Job>('/scans', {})
      setDetail(job.id)
      void client.invalidateQueries({ queryKey: ['jobs'] })
      void client.invalidateQueries({ queryKey: ['summary'] })
    } catch (error) {
      toast.error((error as Error).message)
    } finally {
      setScanning(false)
    }
  }

  return (
    <div className="scroll-page recovery-page">
      <div className="section-toolbar">
        <button className="text-button" onClick={() => navigate('/tasks')}>
          查看传输任务
          <ArrowUpRight size={15} />
        </button>
        <div className="heading-actions">
          <button className="button secondary" disabled={!account || scanning} onClick={scan}>
            <RefreshCw size={16} className={scanning ? 'spin' : ''} />
            检查远端
          </button>
          <button className="button primary" onClick={() => setRecover([])} disabled={!account || !total}>
            <RotateCcw size={16} />
            恢复全部缺失
          </button>
        </div>
      </div>
      <div className="recovery-stats">
        <div>
          <span>本地资源记录</span>
          <strong>{summary.data?.count ?? '—'}</strong>
          <FileText size={22} />
        </div>
        <div>
          <span>待处理资源</span>
          <strong>{total ?? '—'}</strong>
          <ShieldQuestion size={23} />
        </div>
        <div>
          <span>当前账号最近检查</span>
          <strong className="date-stat">{summary.data?.scan?.last ? dateTime(summary.data.scan.last) : '尚无记录'}</strong>
          <Clock3 size={22} />
        </div>
      </div>
      <ScanStatus />
      <section className="recovery-table">
        <div className="section-head">
          <h2>
            {!!files.length && (
              <input
                type="checkbox"
                aria-label="选择本页待处理资源"
                checked={all}
                ref={(box) => {
                  if (box) box.indeterminate = !all && chosen.length > 0
                }}
                onChange={() => setSelected(all ? [] : files.map((file) => file.id))}
              />
            )}
            待处理列表
          </h2>
          {!!chosen.length && (
            <button className="button primary small" onClick={() => setRecover(chosen)}>
              <RotateCcw size={15} />
              恢复所选 {chosen.length} 项
            </button>
          )}
        </div>
        {summary.isLoading || q.isLoading ? (
          <Loading />
        ) : summary.error || q.error ? (
          <ErrorState error={summary.error || q.error} />
        ) : !account ? (
          <EmptyState icon={Cloud} title="尚未连接账号">
            <button className="button primary" onClick={() => navigate('/accounts')}>
              连接账号
            </button>
          </EmptyState>
        ) : !files.length ? (
          <EmptyState icon={ShieldCheck} title="目前没有待处理的资源" />
        ) : (
          <div className="recovery-list">
            {files.map((file) => (
              <div className="recovery-item" key={file.id}>
                <input
                  type="checkbox"
                  aria-label={`选择恢复 ${file.name}`}
                  checked={chosen.includes(file.id)}
                  onChange={() =>
                    setSelected(chosen.includes(file.id) ? chosen.filter((id) => id !== file.id) : [...chosen, file.id])
                  }
                />
                <FileIcon file={file} />
                <span className="recovery-filename">
                  <strong title={file.name}>{file.name}</strong>
                  <small>
                    {file.kind === 'folder' ? '文件夹' : bytes(file.size)} ·{' '}
                    {file.transfer
                      ? '已有原任务'
                      : file.source_id
                        ? '已保存来源'
                        : file.kind === 'folder'
                          ? '目录记录'
                          : '无来源'}
                  </small>
                </span>
                <span className="checked-time">{file.checked ? `核对于 ${dateTime(file.checked)}` : '尚未核对'}</span>
                <Status state={file.transfer?.state || file.state} />
                <button className="text-button" onClick={() => setRecover([file.id])}>
                  {file.transfer ? '处理原任务' : '核对恢复'}
                  <ArrowRight size={14} />
                </button>
              </div>
            ))}
          </div>
        )}
        {pages > 1 && (
          <div className="pagination">
            <button disabled={!page} onClick={() => changePage(page - 1)}>
              上一页
            </button>
            <span>
              第 {page + 1} / {pages} 页
            </span>
            <button disabled={page + 1 >= pages} onClick={() => changePage(page + 1)}>
              下一页
            </button>
          </div>
        )}
      </section>
      <RecoveryDialog ids={recover} onClose={() => setRecover(null)} />
      {detail && <TaskDetail jobID={detail} onClose={() => setDetail(null)} />}
    </div>
  )
}

function ScanStatus() {
  const [detail, setDetail] = useState<string | null>(null)
  const { data } = useQuery({ queryKey: ['summary'], queryFn: () => api<Summary>('/summary'), refetchInterval: 5000 })
  const scan = data?.scan
  if (!scan || !data?.active_account) return null
  const job = scan.job
  return (
    <>
      <div className="op-row scan-line">
        <strong>{scan.phase}</strong>
        {scan.error && <span role="alert">{scan.error}</span>}
        <span>下次检查 {scan.next ? dateTime(scan.next) : '未安排'}</span>
        {job && (
          <button onClick={() => setDetail(job.id)}>
            {['queued', 'running', 'retry', 'waiting'].includes(job.state) ? `查看进度 ${job.progress}%` : '查看任务详情'}{' '}
            ↗
          </button>
        )}
      </div>
      {detail && <TaskDetail jobID={detail} onClose={() => setDetail(null)} />}
    </>
  )
}
