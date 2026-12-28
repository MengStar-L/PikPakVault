import { playbackQualities, readPlaybackQuality, setPlaybackQuality } from './playbackQuality'
import { applyScale, readScale, scales } from './scale'
import { useLayoutEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { motion } from 'motion/react'
import {
  Archive,
  ArrowUpRight,
  Check,
  ChevronRight,
  Clock3,
  Download,
  FileText,
  Film,
  Folder,
  HardDrive,
  KeyRound,
  Languages,
  LoaderCircle,
  LockKeyhole,
  RefreshCw,
  RotateCcw,
  Server,
  ShieldCheck,
  Scaling,
  SlidersHorizontal,
  Wifi,
} from 'lucide-react'
import { toast } from 'sonner'
import { api, bytes, dateTime, downloadBackup } from './api'
import type { Job, Summary } from './api'
import { ErrorState, Loading, Status } from './components'
import { useAccounts } from './AccountHealth'
import { Landscape } from './Landscape'
import { BackupImport, UpdatePanel } from './Maintenance'
import { TaskDetail } from './TaskDetail'

export type Preferences = {
  root_path: string
  scan_minutes: number
  folder_previews: boolean
  cinema_preload: boolean
  proxy_default: boolean
}
type Settings = Preferences & {
  root_path_applied: string
  root_job: Job | null
  active_account: string
}
const sections = [
  { key: 'general', name: '常用设置', icon: SlidersHorizontal },
  { key: 'translation', name: '影视翻译', icon: Languages },
  { key: 'backup', name: '数据备份', icon: Archive },
  { key: 'security', name: '访问安全', icon: LockKeyhole },
  { key: 'updates', name: '程序更新', icon: RefreshCw },
]
const defaultPath = 'My Pack/PikPakVault'
const intervals = [0, 5, 15, 30, 60, 180, 360, 1440]

function intervalLabel(minutes: number) {
  if (!minutes) return '仅手动检查'
  if (minutes === 1440) return '每天一次'
  return minutes % 60 ? `每 ${minutes} 分钟` : `每 ${minutes / 60} 小时`
}

type DraftProps = {
  draft: Partial<Preferences>
  setDraft: (draft: Partial<Preferences>) => void
}

export function SettingsPage(props: DraftProps) {
  const q = useQuery({
    queryKey: ['settings'],
    queryFn: () => api<Settings>('/settings'),
    refetchInterval: (query) =>
      ['queued', 'running', 'retry', 'waiting'].includes(query.state.data?.root_job?.state || '') ? 3000 : false,
  })
  if (q.isLoading) return <Loading />
  if (!q.data) return <ErrorState error={q.error} retry={() => q.refetch()} />
  return <SettingsForm settings={q.data} {...props} />
}

function SettingsForm({ settings, draft, setDraft }: DraftProps & { settings: Settings }) {
  const [params, setParams] = useSearchParams()
  const section = sections.find((item) => item.key === params.get('section')) ?? sections[0]
  const scroller = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    scroller.current?.scrollTo({ top: 0, behavior: 'instant' })
  }, [section.key])
  const general = section.key === 'general'
  const [quality, setQuality] = useState(readPlaybackQuality)
  const [scale, setScale] = useState(readScale)
  const client = useQueryClient()
  const [saving, setSaving] = useState(false)
  const [job, setJob] = useState<string | null>(null)
  const changes: Partial<Preferences> = Object.fromEntries(
    Object.entries(draft).filter(([key, value]) => settings[key as keyof Preferences] !== value),
  )
  function edit<K extends keyof Preferences>(key: K, value: Preferences[K]) {
    const next = { ...changes, [key]: value }
    if (settings[key] === value) delete next[key]
    setDraft(next)
  }
  const dirty = Object.keys(changes).length > 0
  const values = { ...settings, ...changes }
  const { scan_minutes: minutes, folder_previews: previews, proxy_default: proxy } = values
  const rootJob = settings.root_job
  const applied = settings.root_path === settings.root_path_applied
  const accounts = useAccounts()
  const account = accounts.data?.accounts.find((item) => item.id === settings.active_account)
  const summary = useQuery({ queryKey: ['summary'], queryFn: () => api<Summary>('/summary') })

  async function save(event: React.FormEvent) {
    event.preventDefault()
    if (!dirty || saving) return
    setSaving(true)
    try {
      const result = await api<{ job: Job | null }>('/settings', changes, 'PATCH')
      client.setQueryData<Settings>(
        ['settings'],
        (data) =>
          data && {
            ...data,
            ...changes,
            ...('root_path' in changes && { root_job: result.job }),
          },
      )
      void client.invalidateQueries({ queryKey: ['settings'] })
      setDraft({})
      if (result.job) void client.invalidateQueries({ queryKey: ['jobs'] })
      if ('folder_previews' in changes) void client.invalidateQueries({ queryKey: ['files'] })
      toast.success(result.job ? '已保存，正在调整专用目录' : '设置已保存')
    } catch (error) {
      toast.error((error as Error).message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="scroll-page preferences" ref={scroller}>
      <div className="prefs-wrap">
        <nav className="prefs-nav" aria-label="设置分区">
          {sections.map(({ key, name, icon: Icon }) => (
            <button
              key={key}
              disabled={saving}
              aria-current={section.key === key ? 'page' : undefined}
              onClick={() => setParams(key === 'general' ? {} : { section: key })}
            >
              {section.key === key && (
                <motion.span
                  className="prefs-indicator"
                  layoutId="preference-section"
                  transition={{ type: 'spring', stiffness: 420, damping: 36 }}
                />
              )}
              <Icon size={17} />
              {name}
              {key === 'general' && dirty && <i aria-label="有未保存的更改" />}
            </button>
          ))}
        </nav>
        <div className="prefs-layout">
          <motion.div
            className="prefs-main"
            key={section.key}
            initial={{ opacity: 0, y: 5 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.2 }}
          >
            {general && (
              <form onSubmit={save}>
                <fieldset disabled={saving}>
                  <section className="prefs-panel">
                    <div className="pref-heading">
                      <label htmlFor="root-path">
                        <Folder size={19} />
                        云端保存位置
                      </label>
                      <button
                        type="button"
                        className="text-button"
                        disabled={values.root_path === defaultPath}
                        onClick={() => edit('root_path', defaultPath)}
                      >
                        <RotateCcw size={14} />
                        恢复默认路径
                      </button>
                    </div>
                    <div className="pref-path">
                      <span>
                        全部文件 <ChevronRight size={14} />
                      </span>
                      <input
                        id="root-path"
                        aria-label="专用目录路径"
                        required
                        maxLength={1024}
                        value={values.root_path}
                        placeholder={defaultPath}
                        onChange={(e) => edit('root_path', e.target.value)}
                      />
                    </div>
                    {settings.active_account && (
                      <div className="path-state">
                        <span>
                          {applied && !('root_path' in changes)
                            ? '当前账号已应用'
                            : `当前路径　${settings.root_path_applied || '尚未应用'}`}
                        </span>
                        {rootJob && (
                          <button type="button" onClick={() => setJob(rootJob.id)}>
                            <Status state={rootJob.state} />
                            查看任务
                            <ArrowUpRight size={14} />
                          </button>
                        )}
                      </div>
                    )}
                    {rootJob?.message && rootJob.state !== 'completed' && (
                      <p className="pref-alert" role="status">
                        {rootJob.message}
                      </p>
                    )}
                    {'root_path' in changes && (
                      <p className="pref-alert" role="status">
                        更改会移动当前账号的专用目录，其他账号在切换时应用。遇到重名冲突会暂停。
                      </p>
                    )}
                  </section>
                  <section className="prefs-panel pref-options">
                    <div className="pref-row">
                      <label htmlFor="ui-scale"><span className="pref-icon"><Scaling size={18}/></span>界面比例 · 本机</label>
                      <select id="ui-scale" value={scale} onChange={e => {
                        const next = Number(e.target.value)
                        applyScale(next)
                        setScale(next)
                        try {
                          localStorage.setItem('vault-zoom',String(next))
                        } catch {
                          toast.info('当前浏览器无法保存比例，本次设置仅在当前页面生效')
                        }
                      }}>
                       {scales.map(value=><option key={value} value={value}>{value}%{value===90?'（默认）':''}</option>)}
                      </select>
                    </div>
                    <div className="pref-row">
                      <label htmlFor="scan-interval">
                        <span className="pref-icon green">
                          <Clock3 size={18} />
                        </span>
                        定期检查远端文件
                      </label>
                      <select
                        id="scan-interval"
                        aria-label="检查间隔"
                        value={minutes}
                        onChange={(e) => edit('scan_minutes', Number(e.target.value))}
                      >
                        {Array.from(new Set([...intervals, minutes])).map((v) => (
                          <option key={v} value={v}>
                            {intervalLabel(v)}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="pref-row">
                      <label htmlFor="cinema-preload">
                        <span className="pref-icon"><Film size={18} /></span>
                        影视资料获取
                      </label>
                      <select id="cinema-preload" value={values.cinema_preload === false ? 'demand' : 'auto'}
                        onChange={(e) => edit('cinema_preload', e.target.value === 'auto')}>
                        <option value="auto">入库后自动处理</option>
                        <option value="demand">按需处理</option>
                      </select>
                    </div>
                    <div className="pref-row">
                      <span id="preview-label">
                        <span className="pref-icon purple">
                          <Film size={18} />
                        </span>
                        文件夹视频预览
                      </span>
                      <button
                        type="button"
                        role="switch"
                        aria-labelledby="preview-label"
                        aria-checked={previews}
                        className={`setting-switch ${previews ? 'enabled' : ''}`}
                        onClick={() => edit('folder_previews', !previews)}
                      >
                        <span />
                      </button>
                    </div>
                    <div className="pref-row">
                      <label htmlFor="playback-quality">
                        <span className="pref-icon"><Film size={18} /></span>
                        网页起播画质 · 本机
                      </label>
                      <select
                        id="playback-quality"
                        value={quality}
                        onChange={(e) => {
                          try {
                            setQuality(setPlaybackQuality(e.target.value))
                          } catch {
                            toast.error('当前浏览器无法保存画质偏好')
                          }
                        }}
                      >
                        {playbackQualities.map(({ value, label }) => (
                          <option key={value} value={value}>{label}</option>
                        ))}
                      </select>
                    </div>
                    <div className="pref-row">
                      <span id="route-label">
                        <span className="pref-icon peach">
                          <Download size={18} />
                        </span>
                        播放与下载
                      </span>
                      <div className="route-toggle" role="group" aria-labelledby="route-label">
                        {[false, true].map((relay) => (
                          <button
                            key={String(relay)}
                            type="button"
                            aria-pressed={proxy === relay}
                            onClick={() => edit('proxy_default', relay)}
                          >
                            {relay ? (
                              <>
                                <Server size={15} />
                                服务器中转
                              </>
                            ) : (
                              <>
                                <Wifi size={15} />
                                浏览器直连
                              </>
                            )}
                          </button>
                        ))}
                      </div>
                    </div>
                    {proxy && <p className="pref-cost">中转流量由服务器承担。</p>}
                  </section>
                </fieldset>
                <div className="prefs-save">
                  <span role="status">{dirty ? `${Object.keys(changes).length} 项更改未保存` : ''}</span>
                  {dirty && (
                    <button className="text-button" type="button" disabled={saving} onClick={() => setDraft({})}>
                      撤销更改
                    </button>
                  )}
                  <button className="button primary" disabled={!dirty || saving}>
                    {saving ? <LoaderCircle className="spin" size={16} /> : <Check size={16} />}保存设置
                  </button>
                </div>
              </form>
            )}
            {section.key === 'translation' && <TranslationPanel />}
            {section.key === 'backup' && <BackupPanel />}
            {section.key === 'security' && <PasswordPanel />}
            {section.key === 'updates' && <UpdatePanel />}
          </motion.div>
          <aside className="prefs-aside" aria-label="资源库概览">
            <Link to="/files" className="library-snapshot">
              <Landscape />
              <span>
                资源库总大小 <ArrowUpRight size={16} />
              </span>
              <strong>{summary.data ? bytes(summary.data.bytes) : '—'}</strong>
              <small>
                {summary.data
                  ? `${(summary.data.count - summary.data.folders).toLocaleString()} 个文件　${summary.data.folders.toLocaleString()} 个文件夹`
                  : '—'}
              </small>
            </Link>
            <div className="prefs-panel pref-facts">
              <Link to="/accounts">
                <span>当前账号</span>
                <strong>{account?.name || (settings.active_account ? '—' : '连接账号')}</strong>
                <ChevronRight size={15} />
              </Link>
              <Link to="/tasks">
                <span>进行中任务</span>
                <strong>{summary.data?.tasks ?? '—'}</strong>
                <ChevronRight size={15} />
              </Link>
              <Link to="/recovery">
                <span>待处理资源</span>
                <strong className={summary.data?.missing ? 'requires-action' : ''}>{summary.data?.missing ?? '—'}</strong>
                <ChevronRight size={15} />
              </Link>
              <div>
                <span>当前账号最近检查</span>
                <strong>
                  {summary.data?.scan?.last ? dateTime(summary.data.scan.last) : summary.data ? '尚无记录' : '—'}
                </strong>
              </div>
            </div>
          </aside>
        </div>
      </div>
      {job && <TaskDetail jobID={job} onClose={() => setJob(null)} />}
    </div>
  )
}

function BackupPanel() {
  const [busy, setBusy] = useState(false)
  async function backup() {
    setBusy(true)
    try {
      await downloadBackup()
      toast.success('完整备份已生成，请妥善保存')
    } catch (error) {
      toast.error((error as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="prefs-panel backup-panel">
      <div className="pref-row">
        <div>
          <h2>
            <HardDrive size={18} />
            完整备份
          </h2>
          <p>含账号凭据、数据库和解密密钥。请私密保存，不含云端文件本体。</p>
        </div>
        <button type="button" className="button secondary" disabled={busy} onClick={backup}>
          {busy ? <LoaderCircle className="spin" size={16} /> : <Download size={16} />}下载完整备份
        </button>
      </div>
      <div className="pref-row">
        <div>
          <h2>
            <Archive size={18} />
            导入与迁移
          </h2>
          <p>确认后替换全部数据，自动保留导入前备份。</p>
        </div>
        <BackupImport />
      </div>
      <div className="pref-row">
        <div>
          <h2>
            <FileText size={18} />
            来源清单
          </h2>
          <p>含目录和原始链接，不含账号凭据和提取码。</p>
        </div>
        <a className="button secondary" href="/api/v1/export">
          <Download size={16} />
          导出 JSON
        </a>
      </div>
    </section>
  )
}

type TranslationSettings = { enabled: boolean; url: string; model: string; has_key: boolean }
const translationPath = '/settings/translation'

function TranslationPanel() {
  const client = useQueryClient()
  const query = useQuery({
    queryKey: ['translation-settings'],
    queryFn: () => api<TranslationSettings>(translationPath),
  })
  const [draft, edit] = useState<Partial<TranslationSettings>>({})
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState<'save' | 'test' | 'clear'>()
  if (query.isLoading) return <Loading />
  if (!query.data) return <ErrorState error={query.error} retry={() => query.refetch()} />
  const { enabled, url, model, has_key } = { ...query.data, ...draft }
  const changedAddress = has_key && url.trim().replace(/\/+$/, '') !== query.data.url
  const ready = !!(url.trim() && model.trim() && (key.trim() || (has_key && !changedAddress)))
  async function submit(action: 'save' | 'test' | 'clear') {
    if (busy || (action === 'clear' && !window.confirm('清除翻译设置、密钥和已缓存的译文？'))) return
    setBusy(action)
    try {
      if (action === 'test') {
        await api(translationPath + '/test', { enabled, url, model, key })
        toast.success('已收到中文译文，接口可用')
        return
      }
      const result = action === 'clear'
        ? await api<TranslationSettings>(translationPath, undefined, 'DELETE')
        : await api<TranslationSettings>(translationPath, { enabled, url, model, key }, 'PUT')
      client.setQueryData(['translation-settings'], result)
      void client.invalidateQueries({ queryKey: ['cinema-episodes'] })
      edit({})
      setKey('')
      toast.success(action === 'clear' ? '已清除翻译设置和缓存' : '翻译设置已保存')
    } catch (error) {
      toast.error((error as Error).message)
    } finally {
      setBusy(undefined)
    }
  }
  return (
    <form className="prefs-panel security-panel" onSubmit={(event) => { event.preventDefault(); void submit('save') }}>
      <h2><Languages size={19} />分集中文翻译</h2>
      <div className="pref-row">
        <span id="translation-enabled">缺少中文时使用大模型</span>
        <button type="button" role="switch" aria-labelledby="translation-enabled" aria-checked={enabled}
          className={'setting-switch' + (enabled ? ' enabled' : '')} disabled={!!busy}
          onClick={() => edit({ ...draft, enabled: !enabled })}><span /></button>
      </div>
      <p>仅发送缺少中文的公开集名和简介。处理时机跟随「常用设置 → 影视资料获取」，自动模式也会补齐已有剧集。译文会缓存，测试和翻译可能产生费用。</p>
      <label>
        OpenAI 兼容接口
        <input type="url" placeholder="https://api.openai.com/v1" value={url} required disabled={!!busy}
          autoComplete="off" onChange={(e) => edit({ ...draft, url: e.target.value })} />
      </label>
      <p>支持 HTTPS 基础地址、/chat/completions 或 /responses 完整地址。</p>
      <label>
        模型名称
        <input value={model} required maxLength={160} disabled={!!busy} placeholder="填写服务商提供的模型 ID"
          onChange={(e) => edit({ ...draft, model: e.target.value })} />
      </label>
      <label>
        API 密钥
        <input type="password" autoComplete="new-password" value={key} disabled={!!busy} maxLength={4096}
          placeholder={changedAddress ? '地址已更换，请重新输入密钥' : has_key ? '已加密保存，不修改请留空' : '输入接口密钥'}
          required={!has_key || changedAddress} onChange={(e) => setKey(e.target.value)} />
      </label>
      <div className="translation-actions">
        {has_key && <button type="button" className="text-button" disabled={!!busy} onClick={() => void submit('clear')}>清除配置</button>}
        <button type="button" className="button secondary" disabled={!!busy || !ready} onClick={() => void submit('test')}>
          {busy === 'test' && <LoaderCircle size={16} className="spin" />}测试翻译
        </button>
        <button className="button primary" disabled={!!busy || !ready}><Check size={16} />保存设置</button>
      </div>
    </form>
  )
}

function PasswordPanel() {
  const [saving, setSaving] = useState(false)
  async function changePassword(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const fields = new FormData(form)
    setSaving(true)
    try {
      await api('/settings', Object.fromEntries(fields), 'PATCH')
      form.reset()
      toast.success('密码已修改，其他设备已退出')
    } catch (error) {
      toast.error((error as Error).message)
    } finally {
      setSaving(false)
    }
  }
  return (
    <form className="prefs-panel security-panel" onSubmit={changePassword}>
      <h2>
        <KeyRound size={19} />
        修改访问密码
      </h2>
      <label>
        当前密码
        <input type="password" name="current_password" autoComplete="current-password" required disabled={saving} />
      </label>
      <label>
        新密码
        <input
          type="password"
          name="new_password"
          autoComplete="new-password"
          minLength={10}
          maxLength={256}
          placeholder="至少 10 位字符"
          required
          disabled={saving}
        />
      </label>
      <div className="pref-row">
        <p>修改后其他设备将退出登录。</p>
        <button className="button primary" disabled={saving}>
          {saving ? <LoaderCircle className="spin" size={16} /> : <ShieldCheck size={16} />}修改密码
        </button>
      </div>
    </form>
  )
}
