import { lazy, Suspense, useState } from 'react'
import { ArrowLeft, ChevronRight, LayoutDashboard, ListChecks, Network, FolderTree, Tags, Star, Lightbulb, Settings } from 'lucide-react'
import { useT } from '@/i18n'
import ErrorBoundary from '@/components/ui/ErrorBoundary'

const Dashboard = lazy(() => import('@/components/dashboard/Dashboard').then(m => ({default:m.Dashboard})))
const Tasks = lazy(() => import('@/components/tasks/TaskList').then(m => ({default:m.TaskList})))
const Flows = lazy(() => import('@/components/sop/SOPPage').then(m => ({default:m.SOPPage})))
const Maps = lazy(() => import('@/components/mindmap/MindMapPage').then(m => ({default:m.MindMapPage})))
const Areas = lazy(() => import('@/components/worldmap/WorldMap').then(m => ({default:m.WorldMap})))
const Milestones = lazy(() => import('@/components/milestone/MilestoneHall').then(m => ({default:m.MilestoneHall})))
const Ideas = lazy(() => import('@/components/ui/InspirationModal').then(m => ({default:m.InspirationModal})))
const Preferences = lazy(() => import('@/components/layout/SettingsModal').then(m => ({default:m.SettingsModal})))

export type WorkspacePage = 'menu'|'dashboard'|'tasks'|'sop'|'mindmap'|'worldmap'|'milestone'|'inspiration'|'settings'

export function Workspace({page, open}:{page:WorkspacePage;open:(p:WorkspacePage)=>void}) {
  const t = useT()
  const [quickIdea,setQuickIdea] = useState(false)
  const items = [
    {id:'dashboard',label:t.sidebar_dashboard,Icon:LayoutDashboard},
    {id:'tasks',label:t.mobile.taskLibrary,Icon:ListChecks},
    {id:'sop',label:t.mobile.flowLibrary,Icon:FolderTree},
    {id:'mindmap',label:t.sidebar_mindmap,Icon:Network},
    {id:'worldmap',label:t.sidebar_worldmap,Icon:Tags},
    {id:'milestone',label:t.sidebar_milestone,Icon:Star},
    {id:'inspiration',label:t.inspiration_list,Icon:Lightbulb},
    {id:'settings',label:t.settings_title,Icon:Settings},
  ] as const
  const modal = page==='settings' || page==='inspiration'
  return <div className="mobile-workspace">
    <header className="workspace-heading">{page!=='menu' && !modal &&
      <button type="button" onClick={()=>open('menu')} aria-label={t.mobile.more}><ArrowLeft size={20}/></button>}
      <h1>{items.find(item=>item.id===page && !modal)?.label ?? t.mobile.more}</h1></header>
    <ErrorBoundary key={page}><Suspense fallback={<p role="status">{t.mindmap_loading}</p>}>
      {(page==='menu' || modal) && <div className="workspace-menu">{items.map(({id,label,Icon})=>
        <button key={id} data-workspace-page={id} onClick={()=>open(id)}><Icon size={19}/>{label}<ChevronRight size={16}/></button>)}</div>}
      {page==='settings' && <Preferences open personalOnly onClose={()=>open('menu')}/>}
      {page==='inspiration' && <Ideas open onClose={()=>open('menu')}/>}
      {!modal && page!=='menu' && <div className={'workspace-view view-'+page}>
        {page==='dashboard' && <Dashboard onNavigate={id=>open(id==='timeline'?'milestone':id)} onOpenInspiration={()=>setQuickIdea(true)}/>}
        {page==='tasks' && <Tasks/>}
        {page==='sop' && <Flows touchControls/>}
        {page==='mindmap' && <Maps touchControls/>}
        {page==='worldmap' && <Areas/>}
        {page==='milestone' && <Milestones/>}
      </div>}
      {quickIdea && page==='dashboard' && <Ideas open onClose={()=>setQuickIdea(false)}/>}
    </Suspense></ErrorBoundary>
  </div>
}
