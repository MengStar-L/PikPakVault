import {playbackOption,readPlaybackQuality} from './playbackQuality'
import {mediaEndpoint} from './usePlaybackPreparation'
import { davLoginNeeded, openDAV, reachableDAV, rememberDAV } from './webdav'
import { jobDisplayState } from './api'
import { cinemaTask } from './cinemaModel'
import type { MediaData } from './api'
import { canPlayExternally, usePotPlayer } from './usePotPlayer'
import { usePlaybackProgress } from './usePlaybackProgress'
import { JobLane, RecoveryLanesNote } from './JobLane'
import { TaskDetail } from './TaskDetail'
import { useJobRetry } from './useJobRetry'
import { useEffect, useMemo, useRef, useState } from 'react'
import { FolderField } from './FolderPicker'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { MediaPlayer, MediaProvider, isHLSProvider, AUDIO_TYPES, VIDEO_TYPES } from '@vidstack/react'
import type { MediaPlayerInstance, PlayerSrc } from '@vidstack/react'
import { DefaultVideoLayout, DefaultAudioLayout, defaultLayoutIcons } from '@vidstack/react/player/layouts/default'
import '@vidstack/react/player/styles/default/theme.css'
import '@vidstack/react/player/styles/default/layouts/video.css'
import '@vidstack/react/player/styles/default/layouts/audio.css'
import { toast } from 'sonner'
import { MonitorPlay, ArrowDownToLine, ArrowRight, ChevronDown, Copy, FileText, Folder, Link2, LoaderCircle, Pause, Play, Plus, RefreshCw, ShieldCheck, ZoomIn, ZoomOut, RotateCcw, AlertCircle, Server, Wifi } from 'lucide-react'
import { api, bytes, date, fileType } from './api'
import type { Account, Entry, FileNode, Job, Source } from './api'
import { BackupNote, EmptyState, ErrorState, FileIcon, IconButton, Loading, Modal, Status } from './components'

export function ImportDialog({open,parent,onClose}:{open:boolean;parent:string;onClose:()=>void}){
  const client=useQueryClient();const [text,setText]=useState('');const [pass,setPass]=useState('');const [target,setTarget]=useState(parent);const [entries,setEntries]=useState<Entry[]|null>(null);const [selected,setSelected]=useState<string[]>([]);const [busy,setBusy]=useState(false);const [previewing,setPreviewing]=useState(false);const [error,setError]=useState('');
  useEffect(()=>{if(open){setTarget(parent);setError('')}},[open,parent]);
  const links=text.split(/\r?\n/).map(s=>s.trim()).filter(Boolean);const isShare=links.length===1&&/^https:\/\//i.test(links[0]);
  async function preview(){setPreviewing(true);setError('');try{const v=await api<{entries:Entry[]}>('/imports/preview',{link:links[0],pass_code:pass});setEntries(v.entries);setSelected(v.entries.filter(e=>!e.path.includes('/')).map(e=>e.id))}catch(e){setError((e as Error).message)}finally{setPreviewing(false)}}
  async function submit(e:React.FormEvent){e.preventDefault();if(busy)return;setBusy(true);setError('');try{await api('/imports',{items:links.map(link=>({link,pass_code:pass,parent_id:target,selected:entries?selected:[],preview:entries?.filter(entry=>selected.includes(entry.id)&&!entry.path.includes('/'))||[]}))});toast.success(`${links.length} 个来源已保存，开始云端转存`);setText('');setPass('');setEntries(null);client.invalidateQueries({queryKey:['jobs']});client.invalidateQueries({queryKey:['summary']});client.invalidateQueries({queryKey:['files']});onClose()}catch(e){setError((e as Error).message)}finally{setBusy(false)}}
  return <Modal open={open} onClose={onClose} title="添加资源" wide><form className="import-form" onSubmit={submit}><div className="modal-body import-body"><div className="source-tabs"><span className="active"><Link2 size={16}/>磁链或 PikPak 分享链接</span><span>每行一条</span></div><label className="sr-only" htmlFor="import-links">资源链接</label><div className="link-textarea"><Link2 size={20}/><textarea id="import-links" autoFocus required value={text} onChange={e=>{setText(e.target.value);setEntries(null);setSelected([])}} placeholder={'magnet:?xt=urn:btih:…\nhttps://mypikpak.com/s/…'} rows={4}/><span>{links.length} / 100</span></div>{isShare&&<div className="share-code-row"><label>分享提取码 <span className="muted">（如有）</span><input value={pass} onChange={e=>{setPass(e.target.value);setEntries(null)}} placeholder="输入提取码" autoComplete="off"/></label><button type="button" className="button secondary" disabled={previewing} onClick={preview}>{previewing?<LoaderCircle size={16} className="spin"/>:<FileText size={16}/>}预览分享</button></div>}{entries&&<div className="share-preview"><div className="share-preview-head"><strong>选择要保存的内容</strong><button type="button" onClick={()=>setSelected(selected.length?[]:entries.filter(e=>!e.path.includes('/')).map(e=>e.id))}>{selected.length?'取消全选':'全选'}</button></div>{entries.filter(e=>!e.path.includes('/')).map(entry=><label className="share-entry" key={entry.id}><input type="checkbox" checked={selected.includes(entry.id)} onChange={()=>setSelected(s=>s.includes(entry.id)?s.filter(id=>id!==entry.id):[...s,entry.id])}/>{entry.kind==='folder'?<Folder size={18}/>:<FileText size={18}/>}<span>{entry.name}{entry.kind==='folder'&&<small>包含 {entries.filter(e=>e.path.startsWith(entry.path+'/')).length} 个子项目</small>}</span><small>{entry.kind==='folder'?'文件夹':bytes(entry.size)}</small></label>)}</div>}<FolderField value={target} onChange={setTarget} disabled={busy}/>{error&&<div className="inline-error" role="alert">{error}</div>}</div><div className="modal-actions"><button type="button" className="button secondary" onClick={onClose}>取消</button><button className="button primary" disabled={busy||!links.length||links.length>100||!!entries&&!selected.length}>{busy?<LoaderCircle className="spin" size={16}/>:<Plus size={17}/>}开始保存</button></div></form></Modal>
}

export function DetailDrawer({file,onClose}:{file:FileNode|null;onClose:()=>void}){
  const client=useQueryClient();const q=useQuery({queryKey:['detail',file?.id],queryFn:()=>api<{file:FileNode;path:string;source:Source|null}>(`/files/${file!.id}`),enabled:!!file});const [editing,setEditing]=useState(false);const [link,setLink]=useState('');const [pass,setPass]=useState('');const [busy,setBusy]=useState(false);
  useEffect(()=>{setEditing(false);setLink('');setPass('')},[file?.id]);
  async function copy(value:string){try{await navigator.clipboard.writeText(value);toast.success('已复制')}catch{toast.error('无法访问剪贴板，请手动选择复制')}}
  async function save(){if(!q.data?.source)return;setBusy(true);try{await api(`/sources/${q.data.source.id}`,{link,pass_code:pass},'PUT');toast.success('已替换恢复来源，可以重新尝试恢复');setEditing(false);client.invalidateQueries({queryKey:['detail']});client.invalidateQueries({queryKey:['files']})}catch(e){toast.error((e as Error).message)}finally{setBusy(false)}}
  return <Modal open={!!file} onClose={onClose} title="文件详情" drawer>{q.isLoading?<Loading/>:q.error?<ErrorState error={q.error}/>:q.data&&<div className="detail-body"><div className={`detail-cover ${fileType(q.data.file)}`}><FileIcon file={q.data.file} size={60}/></div><h2 className="detail-name">{q.data.file.name}</h2><Status state={q.data.file.state}/><div className="detail-section"><h3>基本信息</h3><dl><dt>大小</dt><dd>{q.data.file.kind==='folder'?'文件夹':bytes(q.data.file.size)}</dd><dt>保存时间</dt><dd>{date(q.data.file.created)}</dd><dt>最近检查</dt><dd>{date(q.data.file.checked)}</dd>{!!q.data.file.played_at&&<><dt>播放记录</dt><dd>已播放 · {date(q.data.file.played_at)}</dd></>}<dt>所在路径</dt><dd className="path-value">{q.data.path}<button onClick={()=>copy(q.data!.path)} aria-label="复制路径"><Copy size={14}/></button></dd></dl></div><div className="detail-section"><h3><Link2 size={15}/>恢复来源</h3>{q.data.source?<><span className="source-kind">{q.data.source.kind==='teldrive'?'TelDrive 文件':q.data.source.kind==='magnet'?'磁力链接':q.data.source.kind==='url'?'RSS 下载附件':'PikPak 分享'}</span><div className="source-link">{q.data.source.link}</div><div className="detail-source-actions"><button className="text-button" onClick={()=>copy(q.data!.source!.link)}><Copy size={14}/>复制链接</button>{q.data.source.kind==='teldrive'?<a className="text-button" href="/teldrive">管理 TelDrive 连接</a>:<button className="text-button" onClick={()=>{setEditing(!editing);setLink(q.data!.source!.link)}}><RefreshCw size={14}/>替换来源</button>}</div><small className="muted">来源内路径</small><p className="break-anywhere">{q.data.file.source_path||'—'}</p>{editing&&<div className="source-edit"><label>新的来源链接<textarea value={link} onChange={e=>setLink(e.target.value)} rows={3}/></label><label>提取码（如有）<input value={pass} onChange={e=>setPass(e.target.value)}/></label><button className="button primary" disabled={busy||!link} onClick={save}>保存新来源</button></div>}</>:<p className="muted">这个文件夹由本程序创建，无需来源链接。</p>}</div>{q.data.file.hash&&<div className="detail-section"><h3>文件指纹</h3><code className="hash-value">{q.data.file.hash}</code><p className="muted">用于内容核对和尝试云端秒传。</p></div>}<BackupNote/></div>}</Modal>
}

type RecoveryPendingJob = Pick<Job, 'id' | 'title' | 'kind' | 'state' | 'progress' | 'message' | 'lane'>
type RecoveryPreview = {
  account: Account; skipped_pending: number; pending_jobs?: RecoveryPendingJob[]
  items: {id:string;name:string;path:string;state:string;size:number;method:string;has_source:boolean;conflict:boolean}[]
  bytes: number; transfer_bytes: number; available: number; capacity_warning: boolean
}
export function RecoveryDialog({ids,onClose}:{ids:string[]|null;onClose:()=>void}) {
  const navigate=useNavigate();const client=useQueryClient();const retry=useJobRetry()
  const [busy,setBusy]=useState(false);const [pausing,setPausing]=useState('');const [detail,setDetail]=useState<string|null>(null)
  const q=useQuery({queryKey:['preview','recovery',ids],queryFn:()=>api<RecoveryPreview>('/recovery/preview',{ids:ids||[]}),enabled:ids!==null,retry:false,
    refetchInterval:query=>ids!==null&&(query.state.data?.skipped_pending||0)>0?2500:false})
  useEffect(()=>{if(ids===null)setDetail(null)},[ids])
  async function start() {
    setBusy(true)
    try {await api('/recovery',{ids:q.data!.items.map(item=>item.id),account_id:q.data!.account.id,confirm:true});toast.success('恢复任务已创建');client.invalidateQueries({queryKey:['jobs']});onClose();navigate('/tasks')}
    catch(e){toast.error((e as Error).message)}finally{setBusy(false)}
  }
  async function control(job:RecoveryPendingJob,action:'pause'|'retry') {
    if(action==='retry') {await retry.retry(job.id);await q.refetch();return}
    setPausing(job.id)
    try {await api(`/jobs/${job.id}/pause`,{});toast.success('原任务已暂停');await Promise.all(['jobs','summary','files','job-detail'].map(key=>client.invalidateQueries({queryKey:[key]})));await q.refetch()}
    catch(e){toast.error((e as Error).message)}finally{setPausing('')}
  }
  const methods:Record<string,string>={source:'原始来源重建',directory:'重建文件夹',verify_or_untrash:'核对 → 回收站 → 来源',instant_or_source:'云端秒传 → 原始来源'}
  const pending=q.data?.pending_jobs||[];const controlsBusy=!!pausing||!!retry.busyJob
  return <><Modal open={ids!==null} onClose={onClose} title="确认恢复资源" subtitle="先核对恢复范围，确认后才会向当前账号写入。" wide>
    <div className="modal-body">{q.isLoading?<Loading/>:q.error?<ErrorState error={q.error} retry={()=>q.refetch()}/>:q.data&&<>
      <div className="recovery-target"><span className="recovery-icon"><ShieldCheck size={24}/></span><div><small>恢复到当前账号</small><strong>{q.data.account.name}</strong></div><span>{q.data.items.length>0?`${q.data.items.length} 项待新建恢复`:q.data.skipped_pending>0?`${q.data.skipped_pending} 项由原任务处理`:'0 项待恢复'}</span></div>
      {q.data.items.length>0&&<div className="recovery-estimate"><span>预计预留空间 <strong>{bytes(q.data.transfer_bytes)}</strong></span><span>账号剩余空间 <strong>{bytes(q.data.available)}</strong></span></div>}
      {q.data.capacity_warning&&<div className="warning-box"><AlertCircle size={17}/>预计空间不足，可先减少选择范围或切换账号。</div>}
      {q.data.skipped_pending>0&&<section className="recovery-pending" aria-label="已有传输或恢复任务">
        <p className="muted" role="status">{q.data.skipped_pending} 项资源已有传输或恢复任务，仍由原任务处理。请查看进度或继续原任务，无需重复新建恢复。</p>
        {pending.map(job=><article className="recovery-pending-job" key={job.id}>
          <div className="recovery-pending-heading"><strong>{job.title}</strong><Status state={jobDisplayState(job)}/></div>
          <div className="recovery-pending-meta"><JobLane job={job}/><span>{Math.round(job.progress)}%</span></div>
          {job.message&&<p>{job.message}</p>}
          <div className="recovery-pending-actions"><button type="button" className="text-button" onClick={()=>setDetail(job.id)} aria-label={`查看任务 ${job.title}`}>查看任务<ArrowRight size={14}/></button>
            {['queued','running','waiting','retry'].includes(job.state)?<button type="button" className="button secondary small" disabled={controlsBusy} onClick={()=>void control(job,'pause')} aria-label={`暂停 ${job.title}`}>{pausing===job.id?<LoaderCircle size={14} className="spin"/>:<Pause size={14}/>}暂停</button>
              :['paused','partial','failed','attention'].includes(job.state)?<button type="button" className="button secondary small" disabled={controlsBusy} onClick={()=>void control(job,'retry')} aria-label={`${job.state==='paused'?'继续':'重试'} ${job.title}`}>{retry.busyJob===job.id?<LoaderCircle size={14} className="spin"/>:job.state==='paused'?<Play size={14}/>:<RotateCcw size={14}/>} {job.state==='paused'?'继续原任务':'重试原任务'}</button>
              :<span className="muted">正在重新核对资源状态…</span>}
          </div>
        </article>)}
        {!pending.length&&<button type="button" className="text-button" onClick={()=>{onClose();navigate('/tasks')}}>前往传输任务<ArrowRight size={14}/></button>}
      </section>}
      <div className="recovery-preview-list">{q.data.items.map(item=><div key={item.id}><span><strong>{item.name}</strong><small>{item.path}</small></span><span className={item.conflict?'danger-text':''}>{item.conflict?'内容冲突 · 需处理':methods[item.method]}</span></div>)}{!q.data.items.length&&!q.data.skipped_pending&&<p className="muted">所选资源目前无需恢复。</p>}</div>
      {q.data.items.length>0&&<><RecoveryLanesNote/><p className="recovery-disclaimer">空间按完整来源批次估算；回收站还原或秒传命中时可能更少。执行时会再次核对冲突。来源失效或云端没有可用副本时，可能无法恢复文件内容。失败项目会保留记录，不会覆盖同名的其他文件。</p></>}
    </>}</div>
    <div className="modal-actions"><button className="button secondary" onClick={onClose}>取消</button><button className="button primary" disabled={busy||controlsBusy||!q.data?.items.length} onClick={start}>{busy?<LoaderCircle size={17} className="spin"/>:<RotateCcw size={17}/>}确认开始恢复</button></div>
  </Modal><TaskDetail jobID={detail} onClose={()=>{setDetail(null);void q.refetch()}}/></>
}

// Vidstack's native provider list omits several browser-supported containers.
// Register their real MIME types so extensionless proxy URLs select the right provider.
const extraAudioTypes = ['audio/wav', 'audio/x-wav', 'audio/aac', 'audio/mp4']
const extraVideoTypes = ['video/quicktime', 'video/x-matroska', 'video/mp2t', 'video/ogg', 'video/mpeg', 'video/3gpp', 'video/x-ms-wmv', 'video/x-flv', 'video/vnd.rn-realvideo']
extraAudioTypes.forEach(mime => AUDIO_TYPES.add(mime))
extraVideoTypes.forEach(mime => VIDEO_TYPES.add(mime))
const extensionTypes: Record<string, string> = {
  wav: 'audio/wav', aac: 'audio/aac', m4a: 'audio/mp4', m4b: 'audio/mp4', mp3: 'audio/mpeg',
  flac: 'audio/flac', ogg: 'audio/ogg', mp4: 'video/mp4', m4v: 'video/mp4',
  mov: 'video/quicktime', ts: 'video/mp2t', m2ts: 'video/mp2t', ogv: 'video/ogg', mkv: 'video/x-matroska', webm: 'video/webm', avi: 'video/avi',
  mpg: 'video/mpeg', mpeg: 'video/mpeg', '3gp': 'video/3gpp', wmv: 'video/x-ms-wmv', flv: 'video/x-flv', rmvb: 'video/vnd.rn-realvideo',
}
function playerSource(src: string, originalURL: string, mime: string, name: string): PlayerSrc {
  let contentType = mime.split(';')[0].trim().toLowerCase()
  if (/\.m3u8(?:[?#]|$)/i.test(originalURL) || /mpegurl/.test(contentType)) {
    return { src, type: 'application/x-mpegurl' }
  }
  if (!AUDIO_TYPES.has(contentType) && !VIDEO_TYPES.has(contentType)) {
    contentType = extensionTypes[name.split('.').at(-1)?.toLowerCase() || ''] || ''
  }
  // The package's TypeScript MIME union is narrower than its native providers.
  return contentType ? { src, type: contentType } as PlayerSrc : src
}

export function MediaViewer({
  file,
  onClose,
  onRecover,
  onTask,
  next,
  autoPlay = false,
  fromStart = false,
  account,
}: {
  account: string
  file: FileNode | null
  onClose: () => void
  onRecover?: () => void
  onTask?: (id: string) => void
  autoPlay?: boolean
  fromStart?: boolean
  next?: { id: string; name: string; open: () => void; available: boolean }
}) {
  const potplayer = usePotPlayer(file?.id, account)
  const [generation, setGeneration] = useState(0)
  const [cloudOnly, setCloudOnly] = useState(false)
  const [localFailure, setLocalFailure] = useState('')
  const [directSrc, setDirectSrc] = useState('')
  const [davAttempt, setDavAttempt] = useState(0)
  const [askLogin, setAskLogin] = useState(false)
  const [davAvailable, setDavAvailable] = useState(!!(file && 'webdav' in file && file.webdav))
  const video = !!file && fileType(file) === 'video'
  const preferLocal = video && !cloudOnly
  const transfer = file?.transfer
  const cloudAvailable = !transfer && !!file?.remote_id && ['present', 'drift', 'unknown'].includes(file.state)
  // Completion updates the available controls, not the URL of a playing LAN stream.
  const localOnly = !!transfer && preferLocal
  const q = useQuery({
    queryKey: ['media', file?.id, account, generation, preferLocal],
    queryFn: ({ signal }) => {
      let url = mediaEndpoint(file!.id, account)
      if (preferLocal) url += '&webdav=1'
      if (localOnly) url += '&localOnly=1'
      if (generation) url += '&refresh=1'
      return api<MediaData>(url, undefined, 'GET', { signal })
    },
    enabled: !!file && !(cloudOnly && !cloudAvailable),
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })
  const [route, setRoute] = useState<boolean>()
  const proxy = route ?? q.data?.proxy_default ?? false
  const [quality, setQuality] = useState<string>()
  const [preference] = useState(readPlaybackQuality)
  const [zoom, setZoom] = useState(1)
  const [error, setError] = useState('')
  const player = useRef<MediaPlayerInstance>(null)
  const playback = usePlaybackProgress(file?.id, player)
  const resumed = useRef(false)
  const resumeAt = useRef<number | null>(fromStart ? 0 : null)
  const [continuous, setContinuous] = useState(() => {
    try {
      return localStorage.getItem('vault-continuous') === '1'
    } catch {
      return false
    }
  })
  const [countdown, setCountdown] = useState<number | null>(null)
  const scheduled = useRef<string | undefined>(undefined)
  const upcoming = useRef(next)
  useEffect(() => {
    upcoming.current = next
  }, [next])
  useEffect(() => {
    if (countdown === null) return
    if (!continuous || !next?.available || next.id !== scheduled.current) {
      setCountdown(null)
      return
    }
    const timer = window.setTimeout(() => {
      if (countdown > 1) setCountdown(countdown - 1)
      else {
        setCountdown(null)
        const target = upcoming.current
        if (target?.available && scheduled.current === target.id) target.open()
      }
    }, 1000)
    return () => window.clearTimeout(timer)
  }, [countdown, continuous, next?.id, next?.available])
  const refreshes = useRef(0)
  const dav = q.data?.webdav
  const lastTime = useRef(0)
  const stall = useRef<number | undefined>(undefined)
  const stopWatch = () => window.clearTimeout(stall.current)
  useEffect(() => {
    if (!dav || !q.data || localFailure) return
    const controller = new AbortController()
    setDavAvailable(true)
    setDirectSrc('')
    setAskLogin(false)
    const local = davLoginNeeded(q.data)
      ? reachableDAV(q.data, controller.signal)
      : openDAV(q.data, controller.signal)
    local.then(url => {
      if (controller.signal.aborted) return
      if (url) setDirectSrc(url)
      else setAskLogin(true)
    }).catch(e => {
      if (controller.signal.aborted) return
      useCloud(e instanceof TypeError ? '内网连接失败，请检查 WebDAV 跨域和本地网络权限' : e.message)
    })
    return () => { controller.abort(); stopWatch() }
  }, [dav, davAttempt, localFailure])
  const type = file ? fileType(file) : 'document'
  const current = q.data && playbackOption(q.data.options, quality, type === 'video' ? preference : 'original')
  const src =
    file && current
      ? dav ? directSrc : proxy
        ? `/api/v1/files/${file.id}/content?proxy=1&media=${encodeURIComponent(current.id)}&account=${encodeURIComponent(account)}`
        : current.url
      : ''
  const rendition = type === 'video' && !!current?.id && !current.original
  const source = useMemo(
    () => playerSource(src, current?.url || '', rendition ? 'video/mp4' : q.data?.file.mime || '', file?.name || ''),
    [src, current?.url, rendition, q.data?.file.mime, file?.name],
  )
  const pdf = !!file && /\.pdf$/i.test(file.name)
  const text = !!file && (/\.(txt|md|json|csv|log|srt|vtt|yaml|yml)$/i.test(file.name) || file.mime.startsWith('text/'))
  function resume() {
    if (resumed.current || !player.current) return
    const t = resumeAt.current ?? q.data?.file.position ?? file?.position ?? 0
    const duration = player.current.duration
    if (t > 0 && (!Number.isFinite(duration) || duration <= 0 || t < duration)) {
      try {
        player.current.currentTime = t
      } catch {
        return
      }
    }
    resumed.current = true
  }
  function remember() {
    setCountdown(null)
    if (player.current && resumed.current) resumeAt.current = player.current.currentTime || lastTime.current || resumeAt.current
    resumed.current = false
    setError('')
  }
  const textQuery = useQuery({
    queryKey: ['text-preview', file?.id, src],
    enabled: !!file && text && !!src,
    queryFn: async () => {
      const response = await fetch(
        proxy ? `/api/v1/files/${file!.id}/content?proxy=1&text=1&account=${encodeURIComponent(account)}` : src,
      )
      if (!response.ok) throw new Error(`预览失败（HTTP ${response.status}），可切换服务器中转或下载查看。`)
      const length = Number(response.headers.get('Content-Length'))
      if (length > 1048576) throw new Error('文本预览限 1 MB，请下载查看。')
      const reader = response.body?.getReader()
      if (!reader) return ''
      const decoder = new TextDecoder()
      let count = 0,
        value = ''
      while (true) {
        const chunk = await reader.read()
        if (chunk.done) break
        count += chunk.value.length
        if (count > 1048576) {
          await reader.cancel()
          throw new Error('文本预览限 1 MB，请下载查看。')
        }
        value += decoder.decode(chunk.value, { stream: true })
      }
      return value + decoder.decode()
    },
    retry: false,
  })
  function refresh() {
    remember()
    setLocalFailure('')
    setDirectSrc('')
    setGeneration((n) => n + 1)
  }
  function useCloud(reason?: string) {
    stopWatch()
    remember()
    setDirectSrc('')
    setAskLogin(false)
    if (!cloudAvailable) {
      setLocalFailure(reason || '内网副本暂时不可用')
      return
    }
    setLocalFailure('')
    setCloudOnly(true)
    refreshes.current = 0
    if (reason && cloudAvailable) toast.info('已切回 PikPak', {description:reason})
  }
  function retryLocal() {
    remember()
    setLocalFailure('')
    setDirectSrc('')
    setCloudOnly(false)
    setGeneration(n => n + 1)
    setQuality(undefined)
  }
  function monitorLocal() {
    if (!dav) return
    stopWatch()
    stall.current = window.setTimeout(() => {
      if (player.current && !player.current.paused) useCloud('WebDAV 长时间没有响应')
    }, 12000)
  }
  useEffect(() => {
    if (!directSrc || !dav) return
    const timer = window.setTimeout(() => {
      if (player.current && !resumed.current) useCloud('WebDAV 加载超时')
    }, 12000)
    return () => window.clearTimeout(timer)
  }, [directSrc, dav])
  function switchDelivery() {
    remember()
    setRoute(!proxy)
  }
  function playbackError() {
    if (dav) { useCloud('WebDAV 读取中断或文件格式不支持'); return }
    if (refreshes.current < 1) {
      refreshes.current++
      refresh()
    } else setError('暂时无法播放此资源。可以切换服务器中转，或下载后使用本地播放器打开。')
  }
  function close() {
    playback.pause()
    onClose()
  }
  return (
    <Modal open={!!file} onClose={close} title={file?.name || '预览'} wide className="media-modal">
      <div className="media-toolbar">
        {dav || transfer || localFailure || (preferLocal && davAvailable && q.isLoading) ? (
          <div className="delivery-toggle">
            <button className={directSrc ? 'active' : ''} disabled>
              <Wifi size={14} />
              {directSrc ? 'WebDAV · 内网直连' : q.isFetching ? '检查 WebDAV' : dav && !localFailure ? '连接 WebDAV' : 'WebDAV'}
            </button>
            {transfer && onTask && !localFailure && !q.error && (
              <button title="查看任务" onClick={() => { close(); onTask(transfer.job_id) }}>
                {cinemaTask(transfer).text} ›
              </button>
            )}
            {cloudAvailable && !localFailure && !askLogin && <button onClick={() => useCloud()}>切换至 PikPak</button>}
          </div>
        ) : <div className="delivery-toggle">
          <button className={!proxy ? 'active' : ''} onClick={() => proxy && switchDelivery()}>
            <Wifi size={14} />
            {davAvailable ? 'PikPak 直连' : '浏览器直连'}
          </button>
          <button className={proxy ? 'active' : ''} onClick={() => !proxy && switchDelivery()}>
            <Server size={14} />
            服务器中转
          </button>
          {davAvailable && <button disabled={q.isFetching} onClick={retryLocal}>重试 WebDAV</button>}
        </div>}
        <div className="media-tools">
          {!dav && !transfer && !localFailure && file && type === 'video' && (
            <button
              className="button secondary potplayer-button"
              disabled={!!potplayer.busy || !canPlayExternally(file)}
              onClick={() =>
                void potplayer.play(file, current?.id || '', () => {
                  player.current?.pause()
                })
              }
              title="在本机 PotPlayer 中直连播放"
            >
              {potplayer.busy ? <LoaderCircle size={16} className="spin" /> : <MonitorPlay size={16} />}
              <span>{potplayer.busy ? '正在获取地址…' : '使用 PotPlayer 播放'}</span>
            </button>
          )}
          {!dav && type === 'video' && current && q.data?.options.length === 1 && (
            <span className="only-quality" title="PikPak 当前只提供这一档清晰度，可刷新播放地址重新获取">
              {current.original || current.id === '' ? '仅原画' : current.label}
            </span>
          )}
          {q.data && q.data.options.length > 1 && (
            <select
              aria-label="播放清晰度"
              value={current?.id || ''}
              onChange={(e) => {
                remember()
                refreshes.current = 0
                setQuality(e.target.value)
              }}
            >
              {q.data.options.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </select>
          )}
          {type === 'image' && (
            <>
              <IconButton label="缩小" onClick={() => setZoom(Math.max(0.25, zoom - 0.25))}>
                <ZoomOut size={17} />
              </IconButton>
              <span>{Math.round(zoom * 100)}%</span>
              <IconButton label="放大" onClick={() => setZoom(Math.min(4, zoom + 0.25))}>
                <ZoomIn size={17} />
              </IconButton>
            </>
          )}
          <IconButton label="刷新播放地址" onClick={refresh} disabled={q.isFetching}>
            <RefreshCw size={16} />
          </IconButton>
          {file && !dav && !transfer && !localFailure && (
            <a
              className="icon-button"
              aria-label="下载文件"
              href={`/api/v1/files/${file.id}/content?download=1&proxy=${proxy ? '1' : '0'}&account=${encodeURIComponent(account)}`}
              target="_blank"
              rel="noreferrer"
            >
              <ArrowDownToLine size={18} />
            </a>
          )}
        </div>
      </div>
      <div className={`media-stage ${type} ${pdf ? 'pdf' : ''}`}>
        {q.isLoading || (dav && !directSrc && !askLogin && !localFailure) ? (
          <Loading />
        ) : dav && askLogin ? (
          <form className="dav-login" onSubmit={e => {
            e.preventDefault()
            const password = e.currentTarget.elements.namedItem('password') as HTMLInputElement
            rememberDAV(dav.root, dav.username, password.value)
            password.value = ''
            setAskLogin(false)
            setDavAttempt(n => n + 1)
          }}>
            <strong>连接家里的 WebDAV</strong>
            <span>{dav.username} · {new URL(dav.root).host}</span>
            <input autoFocus required type="password" aria-label="WebDAV 直连密码" name="password" maxLength={2048} autoComplete="off" placeholder="WebDAV 密码" />
            <small>密码只在当前页面使用{dav.root.startsWith('http:') && '，HTTP 会明文传输'}</small>
            <div>
              {cloudAvailable && <button type="button" className="button secondary" onClick={() => useCloud()}>使用 PikPak</button>}
              <button className="button primary">连接并播放</button>
            </div>
          </form>
        ) : localFailure || (!cloudAvailable && (onRecover || transfer) && (q.error || cloudOnly)) ? (
          <EmptyState icon={Server} title="本地副本不可用" description={localFailure || q.error?.message || '请检查 WebDAV 连接'}>
            <button className="button secondary" onClick={retryLocal}>重试 WebDAV</button>
            {transfer && onTask ? (
              <button className="button primary" onClick={() => onTask(transfer.job_id)}>查看任务 · {cinemaTask(transfer).text}</button>
            ) : cloudAvailable ? (
              <button className="button primary" onClick={() => useCloud()}>使用 PikPak</button>
            ) : onRecover && !transfer && <button className="button primary" onClick={onRecover}>恢复文件</button>}
          </EmptyState>
        ) : q.error ? (
          <ErrorState error={q.error} retry={refresh} />
        ) : !src ? (
          <EmptyState icon={FileText} title="这个文件暂时没有可用预览" description="可以尝试刷新链接，或先恢复资源。" />
        ) : type === 'video' || type === 'audio' ? (
          <>
            <MediaPlayer
              ref={player}
              src={source}
              load="eager"
              autoPlay={autoPlay}
              preload={autoPlay ? 'auto' : 'metadata'}
              onProviderChange={(provider) => {
                if (isHLSProvider(provider)) provider.library = () => import('hls.js')
              }}
              title={file?.name}
              playsInline
              onPlaying={() => {
                stopWatch()
                setCountdown(null)
                playback.playing()
              }}
              onWaiting={monitorLocal}
              onPause={() => { stopWatch(); playback.pause() }}
              onEnded={() => {
                stopWatch()
                playback.ended()
                if (continuous && next?.available) {
                  scheduled.current = next.id
                  setCountdown(8)
                }
              }}
              onLoadedMetadata={resume}
              onCanPlay={resume}
              onTimeUpdate={(detail) => {
                if (detail.currentTime > 0) lastTime.current = detail.currentTime
                playback.tick(detail.currentTime)
              }}
              onError={playbackError}
            >
              <MediaProvider />
              {type === 'audio' ? (
                <DefaultAudioLayout icons={defaultLayoutIcons} />
              ) : (
                <DefaultVideoLayout icons={defaultLayoutIcons} />
              )}
              {countdown !== null && next?.available && scheduled.current === next.id && (
                <div
                  className="cinema-countdown"
                  role="status"
                  onPointerUp={(e) => e.stopPropagation()}
                  onClick={(e) => e.stopPropagation()}
                >
                  <div>
                    <strong>{countdown} 秒后播放下一集</strong>
                    <small title={next.name}>{next.name}</small>
                  </div>
                  <button onClick={() => setCountdown(null)}>取消</button>
                  <button
                    className="button primary small"
                    onClick={() => {
                      setCountdown(null)
                      next.open()
                    }}
                  >
                    立即播放
                  </button>
                </div>
              )}
            </MediaPlayer>
            {error && (
              <div className="player-error" role="alert">
                <AlertCircle size={20} />
                <p>{error}</p>
                <button className="button secondary" onClick={switchDelivery}>
                  切换传输方式
                </button>
              </div>
            )}
          </>
        ) : type === 'image' ? (
          <img
            src={src}
            alt={file?.name}
            style={{ transform: `scale(${zoom})` }}
            onError={() => setError('图片加载失败，可切换中转后重试。')}
          />
        ) : pdf ? (
          <iframe title={file?.name || 'PDF 预览'} src={src} />
        ) : text ? (
          textQuery.isLoading ? (
            <Loading />
          ) : textQuery.error ? (
            <ErrorState error={textQuery.error} retry={() => textQuery.refetch()} />
          ) : (
            <pre className="text-preview">{textQuery.data}</pre>
          )
        ) : (
          <EmptyState icon={FileText} title="下载后，继续探索" description="这个格式暂不支持在线预览，请使用本地应用打开。">
            <a
              className="button primary"
              href={`/api/v1/files/${file?.id}/content?download=1&proxy=${proxy ? '1' : '0'}&account=${encodeURIComponent(account)}`}
              target="_blank"
              rel="noreferrer"
            >
              <ArrowDownToLine size={17} />
              下载文件
            </a>
          </EmptyState>
        )}
        {error && type === 'image' && <div className="player-error">{error}</div>}
      </div>
      <div className="media-footer">
        <span>
          {file && bytes(file.size)}
          <i />
          {file?.mime || file?.name.split('.').at(-1)?.toUpperCase()}
        </span>
        {next && (
          <div className="cinema-playback-tools">
            <label title="仅在本机生效">
              <input
                type="checkbox"
                checked={continuous}
                onChange={(e) => {
                  setContinuous(e.target.checked)
                  if (!e.target.checked) setCountdown(null)
                  try {
                    localStorage.setItem('vault-continuous', e.target.checked ? '1' : '0')
                  } catch {
                    toast.info('本次设置仅在当前播放器内生效')
                  }
                }}
              />
              自动连播
            </label>
            <button
              type="button"
              className="cinema-next"
              title={next.name}
              onClick={() => {
                playback.pause()
                next.open()
              }}
            >
              下一集 <ArrowRight size={14} />
            </button>
          </div>
        )}
        <span>{!src ? '' : dav ? 'WebDAV 内网直连' : proxy ? '文件流量经过你的服务器' : '文件流量直接来自 PikPak'}</span>
      </div>
    </Modal>
  )
}
