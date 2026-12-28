import { useEffect, useState } from 'react'
import { clearDAV } from './webdav'
import { NavLink, useLocation, useNavigate } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { LayoutGroup, motion } from 'motion/react'
import { Landscape } from './Landscape'
import { toast } from 'sonner'
import { Clapperboard, FolderClosed, Clock3, Star, Film, Image, Music2, FileText, ArrowDownToLine, Trash2, ShieldCheck, Settings2, UsersRound, Plus, Menu, ChevronsUpDown, ArrowUpRight, LockKeyhole, KeyRound, ArrowRight, Cloud, LogOut, LoaderCircle, Rss, PanelLeftClose, PanelLeftOpen, Eye, EyeOff } from 'lucide-react'
import { api, bytes, setCsrf } from './api'
import type { Summary } from './api'
import { AccountHealthAlert, accountIssue, useAccounts } from './AccountHealth'
import { Logo, IconButton, Modal, Loading, ErrorState } from './components'
import FileBrowser from './FileBrowser'
import CinemaPage from './Cinema'
import TelDrivePage from './TelDrive'
import RSSPage from './RSS'
import { AccountVerificationReturn } from './AccountVerification'
import { discardAccountVerificationReturn } from './verificationReturn'
import { ImportDialog } from './dialogs'
import { BackupImport, ImportReviewBanner } from './Maintenance'
import { SettingsPage, type Preferences } from './SettingsPage'
import { AccountsPage, TasksPage, RecoveryPage } from './pages'

const navigation=[{path:'/files',label:'我的文件',icon:FolderClosed},{path:'/cinema',label:'影视库',icon:Clapperboard},{path:'/recent',label:'最近使用',icon:Clock3},{path:'/favorites',label:'我的收藏',icon:Star}]
const categories=[{path:'/video',label:'视频',icon:Film,color:'purple'},{path:'/image',label:'图片',icon:Image,color:'rose'},{path:'/audio',label:'音频',icon:Music2,color:'amber'},{path:'/documents',label:'文档与其他',icon:FileText,color:'blue'}]

export default function App(){
  const location=useLocation();const client=useQueryClient();const auth=useQuery({queryKey:['auth'],queryFn:()=>api<{configured:boolean;authenticated:boolean;csrf?:string}>('/auth/status'),retry:false});
  useEffect(()=>{if(auth.data?.csrf)setCsrf(auth.data.csrf)},[auth.data]);
  useEffect(() => { if (!auth.data?.authenticated) clearDAV() }, [auth.data?.authenticated])
  useEffect(()=>{if(location.pathname==='/account-verification'&&auth.data&&!auth.data.authenticated)discardAccountVerificationReturn()},[location.pathname,auth.data]);
  useEffect(()=>{const expire=()=>{setCsrf('');client.setQueryData(['auth'],{configured:true,authenticated:false});client.removeQueries({predicate:q=>q.queryKey[0]!=='auth'})};window.addEventListener('vault:unauthorized',expire);return()=>window.removeEventListener('vault:unauthorized',expire)},[client]);
  if(auth.isLoading)return <div className="boot"><Logo/><Loading/></div>;
  if(auth.error)return <div className="boot"><Logo/><ErrorState error={auth.error} retry={()=>auth.refetch()}/></div>;
  if(!auth.data?.authenticated)return <Login configured={!!auth.data?.configured} onLogin={()=>auth.refetch()}/>;
  if(location.pathname==='/account-verification')return <AccountVerificationReturn csrf={auth.data.csrf||''}/>;
  return <Workspace/>;
}
function Login({configured,onLogin}:{configured:boolean;onLogin:()=>void}){
  const location=useLocation();const navigate=useNavigate();
  const [reveal,setReveal]=useState(false)
  const [password,setPassword]=useState('');const [token,setToken]=useState('');const [busy,setBusy]=useState(false);const [error,setError]=useState('');
  async function submit(e:React.FormEvent){e.preventDefault();setBusy(true);setError('');try{const v=await api<{csrf:string}>(configured?'/auth/login':'/auth/setup',configured?{password}:{password,token});setCsrf(v.csrf);onLogin();if(location.pathname==='/account-verification')navigate('/accounts',{replace:true})}catch(e){setError((e as Error).message)}finally{setBusy(false)}}
  return <div className="login-page">
    <main className="login-main">
      <section className="login-intro">
        <Landscape/>
        <Logo/>
        <div className="lakeside-caption"><h1>我的云端收藏</h1></div>
      </section>
      <section className="login-panel">
        {location.pathname==='/account-verification'&&<div className="verification-login-notice" role="status">
          资源库登录已失效。请先登录，再在账号管理重新开始安全验证。
        </div>}
        <span className="login-lock"><LockKeyhole size={23}/></span>
        <h2>{configured?'欢迎回来':'创建你的资源库'}</h2>
        <form onSubmit={submit}>
          {!configured&&<div>
            <label htmlFor="setup-code">初始化代码</label>
            <div className="input-icon">
              <KeyRound size={17}/>
              <input id="setup-code" value={token} onChange={e=>setToken(e.target.value)} required autoComplete="off" placeholder="在服务器启动日志中查看"/>
            </div>
          </div>}
          <div>
            <label htmlFor="vault-password">{configured?'访问密码':'设置访问密码'}</label>
            <div className="input-icon">
              <LockKeyhole size={17}/>
              <input id="vault-password" type={reveal?'text':'password'} value={password} onChange={e=>setPassword(e.target.value)}
                minLength={configured?undefined:10} maxLength={256} required autoComplete={configured?'current-password':'new-password'}
                placeholder={configured?'输入你的管理员密码':'至少 10 位字符'}/>
              <button type="button" aria-label={reveal?'隐藏密码':'显示密码'} onClick={()=>setReveal(v=>!v)}>
                {reveal?<EyeOff size={18}/>:<Eye size={18}/>}
              </button>
            </div>
          </div>
          {error&&<div className="inline-error" role="alert">{error}</div>}
          <button className="button primary login-submit" disabled={busy}>
            {busy?<LoaderCircle className="spin" size={18}/>:<>{configured?'进入资源库':'创建我的空间'}<ArrowRight size={18}/></>}
          </button>
        </form>
        {!configured&&<><div className="setup-import-divider">已有资源库</div><BackupImport setup onImported={onLogin}/></>}
        <div className="login-security"><ShieldCheck size={15}/><span>独立访问 · 账号凭据加密存储</span></div>
      </section>
    </main>
  </div>
}
function Workspace(){
  const client=useQueryClient();const location=useLocation();const navigate=useNavigate();const [menu,setMenu]=useState(false);const [importOpen,setImportOpen]=useState(false);const [importParent,setImportParent]=useState('root');
  const [compact,setCompact]=useState(()=>localStorage.getItem('vault-sidebar')==='compact')
  const accounts=useAccounts();
  const [preferences, setPreferences] = useState<Partial<Preferences>>({})
  const unsaved = Object.keys(preferences).length > 0
  useEffect(() => {
    if (!unsaved) return
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = true }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [unsaved])
  const summary=useQuery({queryKey:['summary'],queryFn:()=>api<Summary>('/summary')});
  const active=accounts.data?.accounts.find(a=>a.id===accounts.data?.active_id);const issue=accountIssue(active);
  useEffect(()=>{const events=new EventSource('/api/v1/events');let timer:ReturnType<typeof setTimeout>|undefined;events.addEventListener('change',()=>{clearTimeout(timer);timer=setTimeout(()=>{client.invalidateQueries({predicate:q=>q.queryKey[0]!=='auth'&&q.queryKey[0]!=='media'&&q.queryKey[0]!=='preview'&&q.queryKey[0]!=='cinema-episodes'})},200)});events.addEventListener('unauthorized',()=>window.dispatchEvent(new Event('vault:unauthorized')));events.addEventListener('open',()=>{client.invalidateQueries({queryKey:['accounts']});client.invalidateQueries({queryKey:['jobs']})});events.onerror=()=>{client.invalidateQueries({queryKey:['summary']});client.invalidateQueries({queryKey:['accounts']})};return()=>{clearTimeout(timer);events.close()}},[client]);
  useEffect(()=>{setMenu(false)},[location.key])
  useEffect(()=>{
    if(!menu)return
    const desktop=window.matchMedia('(min-width:901px)')
    const close=()=>{if(desktop.matches)setMenu(false)}
    desktop.addEventListener('change',close)
    return ()=>desktop.removeEventListener('change',close)
  },[menu])
  function openImport(parent=new URLSearchParams(location.search).get('folder')||'root'){if(!active){navigate('/accounts');toast.info('先连接一个 PikPak 账号');return}if(issue){navigate('/accounts');toast.error(issue.title+'，请先处理账号后再保存资源');return}setImportParent(parent);setImportOpen(true)}
  async function logout(){try{await api('/auth/logout',{});setCsrf('');client.clear();client.setQueryData(['auth'],{configured:true,authenticated:false})}catch(e){toast.error((e as Error).message)}}
  const usage=active?.quota_limit ? Math.min(100,active.quota_used/active.quota_limit*100) : 0
  const tools=[
    {path:'/tasks',label:'传输任务',icon:ArrowDownToLine,count:summary.data?.tasks},
    {path:'/recovery',label:'恢复中心',icon:ShieldCheck,count:summary.data?.missing},
    {path:'/teldrive',label:'TelDrive 同步',icon:Cloud},
    {path:'/rss',label:'RSS 订阅',icon:Rss},
    {path:'/trash',label:'回收站',icon:Trash2},
  ]
  function toggleSidebar(){
    setCompact(!compact)
    localStorage.setItem('vault-sidebar',compact?'expanded':'compact')
  }
  function sidebar(mobile=false) {
    const collapsed=compact&&!mobile
    function link({path,label,icon:Icon,color,count}:{path:string;label:string;icon:typeof Cloud;color?:string;count?:number}){
      return <NavLink key={path} to={path} aria-label={label} title={collapsed?label:undefined}>
        {({isActive})=><>
          {isActive&&<motion.i className="nav-highlight" layoutId="nav-highlight" transition={{type:'spring',stiffness:450,damping:38}}/>}
          <Icon size={18} className={color}/><span>{label}</span>
          {!!count&&<small className={path==='/recovery'?'attention-count':''}>{count}</small>}
        </>}
      </NavLink>
    }
    return <LayoutGroup id={mobile?'drawer':'workspace'}>
      <div className="sidebar-brand">
        <Logo/>
        {!mobile&&<IconButton label={compact?'展开侧栏':'收起侧栏'} onClick={toggleSidebar}>
          {compact?<PanelLeftOpen size={18}/>:<PanelLeftClose size={18}/>}
        </IconButton>}
      </div>
      <nav aria-label="主导航">
        <div className="nav-caption"><span>资源库</span><IconButton label="添加资源" className="add-resource" onClick={()=>{setMenu(false);openImport()}}><Plus size={17}/></IconButton></div>
        <div className="nav-group">{navigation.map(item=>link({...item,count:item.path==='/files'?summary.data?.count:undefined}))}</div>
        <div className="nav-caption"><span>文件类型</span></div>
        <div className="nav-group types">{categories.map(link)}</div>
        <div className="nav-caption"><span>管理工具</span></div>
        <div className="nav-group">{tools.map(link)}</div>
      </nav>
      <div className="sidebar-bottom">
        <div className={`storage-card ${issue?'stale':''}`}>
          <Landscape panorama/>
          <div className="storage-head"><Cloud size={17}/>云端空间<button aria-label="管理账号" onClick={()=>navigate('/accounts')}><ArrowUpRight size={16}/></button></div>
          <p>{active?.quota_limit?<><strong>{bytes(active.quota_used)}</strong> / {bytes(active.quota_limit)}</>:active?'正在获取账号容量':'连接 PikPak 账号'}</p>
          {issue&&<small className="storage-health"><span className="account-issue-dot"/>{issue.title} · 容量待核验</small>}
          <div className="storage-meter"><motion.i initial={{width:0}} animate={{width:`${usage}%`}} transition={{duration:.75,ease:'easeOut'}}/></div>
        </div>
        <div className="sidebar-foot">
          <NavLink to="/accounts" aria-label="账号管理" title="账号管理"><UsersRound size={18}/><span>账号</span>{issue&&<i className="account-issue-dot" aria-label="账号异常"/>}</NavLink>
          <NavLink to="/settings" aria-label="设置" title="设置"><Settings2 size={18}/><span>设置</span>{unsaved && <i className="unsaved-dot" title="常用设置尚未保存"/>}</NavLink>
          <IconButton label="退出登录" onClick={logout}><LogOut size={17}/></IconButton>
        </div>
      </div>
    </LayoutGroup>
  }
  const path=location.pathname;const view=path.split('/')[1]||'files';
  const isFileView=!['cinema','accounts','tasks','recovery','settings','teldrive','rss'].includes(view);
  const navigationControl=<IconButton label="打开导航" className="mobile-menu" onClick={()=>setMenu(true)}><Menu size={21}/></IconButton>;
  const accountName=active?.name||'连接账号'
  const accountControl=<button className={`account-switch ${issue?'has-issue':''}`}
    aria-label={`管理账号：${accountName}${issue?'，'+issue.title:''}`} title={`${accountName}${issue?' · '+issue.title:''}`}
    onClick={()=>navigate('/accounts')}>
    <span className="avatar">{(active?.name||'V').slice(0,1).toUpperCase()}</span>
    <span className="account-name">{accountName}</span><ChevronsUpDown size={14}/>
  </button>
  const section = [...navigation,...tools].find(item => item.path === '/' + view)
  const SectionIcon = section?.icon ?? (view === 'settings' ? Settings2 : UsersRound)
  const sectionName = section?.label ?? (view === 'settings' ? '设置' : '账号管理')
  return <div className={`app-shell${compact?' compact-nav':''}`}>
    <aside className="sidebar">{sidebar()}</aside>
    <Modal open={menu} onClose={()=>setMenu(false)} title="我的空间" className="mobile-nav-modal">
      <div className="mobile-sidebar">{sidebar(true)}</div>
    </Modal>
    <main className="main-shell">
      <ImportReviewBanner/>
      {!isFileView&&<header className="topbar">
        <div className="topbar-left">
          {navigationControl}<SectionIcon className="section-symbol" size={21}/><h1>{sectionName}</h1>
          {view === 'settings' && summary.data?.version && <span className="version-chip">v{summary.data.version}</span>}
        </div>
        <div className="topbar-right">
          {view !== 'tasks' && !!summary.data?.tasks && <NavLink className="live-count" to="/tasks"><i/>{summary.data.tasks} 项进行中</NavLink>}
          {accountControl}
        </div>
      </header>}
      <AccountHealthAlert account={active}/>
      <div className="page-area">
        {view==='cinema'?<CinemaPage key={accounts.data?.active_id} account={accounts.data?.active_id??''}/>:view==='rss'?<RSSPage/>:
          view==='teldrive'?<TelDrivePage/>:
          view==='accounts'?<AccountsPage/>:
          view==='tasks'?<TasksPage/>:
          view==='recovery'?<RecoveryPage key={accounts.data?.active_id}/>:
          view==='settings'?<SettingsPage draft={preferences} setDraft={setPreferences}/>:
          <FileBrowser key={view+":"+accounts.data?.active_id} account={accounts.data?.active_id??""} label={active?.name||"未连接账号"} view={view} onImport={openImport} navigationControl={navigationControl} accountControl={accountControl}/>}
      </div>
    </main>
    <ImportDialog open={importOpen} parent={importParent} onClose={()=>setImportOpen(false)}/>
  </div>
}
