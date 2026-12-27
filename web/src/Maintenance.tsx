import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertCircle, ArrowUpRight, CheckCircle2, Download, FolderInput, Github, LoaderCircle, RefreshCw, ShieldCheck, Upload } from 'lucide-react'
import { toast } from 'sonner'
import { api, csrf, setCsrf } from './api'
import { Modal } from './components'
import './maintenance.css'

type Preview = { id: string; accounts: number; files: number; sources: number; jobs: number }
export function BackupImport({ setup = false, onImported }: { setup?: boolean; onImported?: () => void }) {
  const client = useQueryClient()
  const [open, setOpen] = useState(false)
  const [file, setFile] = useState<File | null>(null)
  const [token, setToken] = useState('')
  const [password, setPassword] = useState('')
  const [preview, setPreview] = useState<Preview | null>(null)
  const [confirmed, setConfirmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const prefix = setup ? '/auth/import' : '/data/import'
  function close() { if (!busy) { setOpen(false); setPreview(null); setConfirmed(false); setFile(null); setPassword(''); setToken(''); setError('') } }
  async function request(action: string, body: BodyInit) {
    const r = await fetch(`/api/v1${prefix}/${action}`, { method: 'POST', headers: { 'X-CSRF-Token': csrf, 'X-Setup-Token': token, 'Content-Type': action === 'preview' ? 'application/zip' : 'application/json' }, body })
    const value = await r.json()
    if (!r.ok) throw new Error(value.error || '导入失败，请稍后重试')
    return value
  }
  async function inspect() {
    if (!file) return
    setBusy(true); setError('')
    try { setPreview(await request('preview', file)); setConfirmed(false) } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }
  async function commit() {
    setBusy(true); setError('')
    try {
      await request('commit', JSON.stringify({ id: preview?.id, confirm: confirmed, current_password: password }))
      setCsrf(''); client.clear(); client.setQueryData(['auth'], { configured: true, authenticated: false }); setOpen(false)
      toast.success('数据已导入，请使用备份中的管理员密码登录'); onImported?.()
    } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }
  return <>
    <button type="button" className={`button ${setup ? 'secondary login-submit' : 'secondary'}`} onClick={() => setOpen(true)}><FolderInput size={17} />{setup ? '从完整备份导入' : '导入完整备份'}</button>
    <Modal open={open} onClose={close} title={setup ? '从备份开启资源库' : '导入完整备份'} subtitle="迁移账号、目录、来源与使用记录。" className="import-backup-modal">
      <div className="modal-body maintenance-body">
        <div className="maintenance-note"><ShieldCheck size={20} /><p>完整备份包含账号认证信息及解密密钥。请仅导入你信任的备份，并妥善保存 ZIP 文件。备份不含云端文件内容。</p></div>
        {setup && <label>初始化代码<input autoComplete="off" value={token} disabled={!!preview || busy} onChange={e => setToken(e.target.value)} placeholder="从本机启动日志中获取" /></label>}
        {!preview ? <label className="backup-drop"><Upload size={27} /><strong>{file?.name || '选择完整备份 ZIP'}</strong><span>先检查内容，再确认导入 · 最大 512 MiB</span><input aria-label="完整备份文件" type="file" accept=".zip,application/zip" disabled={busy} onChange={e => { const f = e.target.files?.[0] || null; setFile(f && f.size <= 512 * 1024 ** 2 ? f : null); setError(f && f.size > 512 * 1024 ** 2 ? '备份超过 512 MiB，请使用命令行恢复。' : '') }} /></label> : <>
          <div className="backup-preview"><span><strong>{preview.accounts}</strong>账号</span><span><strong>{preview.files}</strong>文件与目录</span><span><strong>{preview.sources}</strong>来源批次</span><span><strong>{preview.jobs}</strong>任务记录</span></div>
          <p className="maintenance-description">账号登录信息、云端映射、路径、收藏、播放进度、任务、设置和操作日志都会恢复。导入后使用<strong>备份中的管理员密码</strong>登录，浏览器会话全部退出；未完成任务暂停，等待你核对账号。</p>
          {!setup && <label>当前管理员密码<input type="password" autoComplete="current-password" disabled={busy} value={password} onChange={e => setPassword(e.target.value)} /></label>}
          <label className="maintenance-consent"><input type="checkbox" checked={confirmed} disabled={busy} onChange={e => setConfirmed(e.target.checked)} /><span>{setup ? '确认使用这份备份初始化资源库。' : '确认替换当前全部数据。程序会先在服务器保存一份导入前备份。'}</span></label>
        </>}
        {error && <div className="inline-error" role="alert">{error}</div>}
      </div>
      <div className="modal-actions"><button type="button" className="button secondary" disabled={busy} onClick={close}>取消</button><button type="button" className="button primary" disabled={busy || (preview ? !confirmed || (!setup && !password) : !file || (setup && !token))} onClick={preview ? commit : inspect}>{busy ? <LoaderCircle size={16} className="spin" /> : <FolderInput size={16} />}{busy ? '正在处理…' : preview ? '确认导入全部数据' : '校验并预览备份'}</button></div>
    </Modal>
  </>
}

type UpdateInfo = { auto:boolean;success:number; current: string; repository: string; checked: number; available: boolean; can_install: boolean; reason: string; error: string; release: { tag_name: string; html_url: string; body: string; assets: { name: string; browser_download_url: string }[] } | null; status: { phase: string; message: string; tag: string } }
const activePhases = ['queued', 'downloading', 'stopping', 'installing', 'verifying', 'rolling_back']
export function UpdatePanel() {
  const client = useQueryClient()
  const query = useQuery({ queryKey: ['updates'], queryFn: () => api<UpdateInfo>('/updates'), refetchInterval: q => activePhases.includes(q.state.data?.status.phase || '') ? 2000 : 30000, retry: false })
  const [savingAuto,setSavingAuto]=useState(false)
  const [checking, setChecking] = useState(false)
  const [installing, setInstalling] = useState(false)
  const [confirmTag, setConfirmTag] = useState('')
  const [checkError, setCheckError] = useState('')
  const data = query.data
  const pending = activePhases.includes(data?.status.phase || '')
  async function check() {
    setChecking(true)
    try {
      client.setQueryData(['updates'], await api<UpdateInfo>('/updates/check', {}))
      setCheckError('')
    } catch (e) {
      setCheckError((e as Error).message)
    } finally {
      setChecking(false)
    }
  }
  async function install() {
    if (!confirmTag || confirmTag !== data?.release?.tag_name || !data.available || !data.can_install || failed || pending) {
      setConfirmTag('')
      toast.info('版本或更新状态已变化，请重新检查')
      return
    }
    setInstalling(true)
    try {
      client.setQueryData(['updates'], await api<UpdateInfo>('/updates/install', { tag: confirmTag, confirm: true }))
      setConfirmTag('')
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setInstalling(false)
    }
  }
  const failed = !!checkError || !!data?.error || !!query.error
  const available = !failed && data?.available && data.release
  return <section className="prefs-panel update-section"><div className="update-body">
    <div className="update-version">
      <span className="update-version-icon"><RefreshCw size={23} className={pending ? 'spin' : ''}/></span>
      <div>
        <strong>{pending ? '正在更新程序' : failed ? '检查未完成' : available ? `发现新版本 ${available.tag_name}`
          : data?.release ? '未发现新版本' : data ? '尚未检查更新' : '正在读取更新状态'}</strong>
        {data?.checked ? <p>上次检查　{new Date(data.checked * 1000).toLocaleString('zh-CN')}</p> : null}
      </div>
      <button type="button" className="button secondary" disabled={checking || pending || installing} onClick={check}>
        <RefreshCw size={15} className={checking ? 'spin' : ''}/>{checking ? '检查中…' : '检查更新'}
      </button>
    </div>
    {data&&<div className="op-row"><label><input type="checkbox" checked={data.auto} disabled={savingAuto||pending} onChange={async e=>{setSavingAuto(true);try{await api('/settings',{update_auto:e.target.checked},'PATCH');await query.refetch()}catch(err){toast.error((err as Error).message)}finally{setSavingAuto(false)}}}/> 每日检查更新，安装前需确认</label>
    <span>上次成功　{data.success?new Date(data.success*1000).toLocaleString('zh-CN'):'暂无记录'}</span></div>}
    {(checkError || data?.error) && <div className="inline-error" role="alert">{checkError || data?.error}</div>}
    {query.error && <p role="status">{pending ? '服务正在重启，页面会自动重新连接…' : '暂时无法获取状态，正在重新连接…'}</p>}
    {data?.status.phase && <div className={`update-progress ${pending ? 'active' : ''}`} role="status">
      {pending ? <LoaderCircle className="spin" size={17}/> : data.status.phase === 'completed' ? <CheckCircle2 size={17}/> : <AlertCircle size={17}/>}
      <span>{!pending && `上次安装 ${data.status.tag || ''} · `}{data.status.message || data.status.phase}</span>
    </div>}
    {data?.release && <div className="release-preview">
      <a href={data.release.html_url} target="_blank" rel="noreferrer">
        {failed && '上次成功检查 · '}{data.release.tag_name} · GitHub <ArrowUpRight size={15}/>
      </a>
      {data.release.body && <details><summary>发布说明</summary><p>{data.release.body}</p></details>}
    </div>}
    {(data?.reason || available) && <div className="update-foot"><p>{data?.reason}</p>
      {available && (data.can_install
        ? <button type="button" className="button primary" disabled={pending || checking} onClick={() => setConfirmTag(available.tag_name)}><Download size={16}/>安装更新</button>
        : <a className="button secondary" target="_blank" rel="noreferrer" href={available.html_url}><Download size={16}/>下载安装包</a>)}
    </div>}
    <a className="update-repository" target="_blank" rel="noreferrer" href={`https://github.com/${data?.repository || 'MengStar-L/PikPakVault'}`}>
      <Github size={14}/>{data?.repository || 'MengStar-L/PikPakVault'}<ArrowUpRight size={13}/>
    </a>
  </div><Modal open={!!confirmTag} onClose={() => !installing && setConfirmTag('')} title={`安装 ${confirmTag}`}><div className="modal-body maintenance-body"><p>程序将下载并校验安装包，停止服务、备份数据并启动新版本。未完成的传输任务在重启后核对状态继续执行，网页会短暂断开。</p><p>如果新版本启动检查失败，将自动恢复旧程序和更新前的数据。</p></div><div className="modal-actions"><button type="button" className="button secondary" disabled={installing} onClick={() => setConfirmTag('')}>取消</button><button type="button" className="button primary" disabled={installing} onClick={install}>{installing && <LoaderCircle className="spin" size={16} />}确认更新并重启</button></div></Modal></section>
}

export function ImportReviewBanner() {
  const client = useQueryClient()
  const query = useQuery({ queryKey: ['settings'], queryFn: () => api<{ import_review_required: boolean }>('/settings') })
  const [busy, setBusy] = useState(false)
  if (!query.data?.import_review_required) return null
  async function resume() { setBusy(true); try { await api('/data/resume', {}); await client.invalidateQueries({ queryKey: ['settings'] }); toast.success('后台检查已恢复，暂停的任务可在传输任务中手动继续') } catch (e) { toast.error((e as Error).message) } finally { setBusy(false) } }
  return <div className="import-review" role="status"><ShieldCheck size={20} /><p><strong>备份已导入，后台任务暂时暂停</strong><span>请先核对账号、保存路径和任务。确认后恢复后台检查，传输任务由你手动继续。</span></p><a href="/accounts" className="text-button">核对账号</a><button type="button" className="button secondary small" disabled={busy} onClick={resume}>已核对，恢复后台检查</button></div>
}
