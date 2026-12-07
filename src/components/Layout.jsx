import { Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import {
  ArrowLeft, Award, Bell, BookOpen, Bot, Brain, Bus, CalendarCheck, CalendarDays, CalendarRange, CalendarX2, ChevronDown, ChevronLeft, ClipboardCheck, ClipboardList, Gauge,
  Cloud, CloudOff, GraduationCap, IndianRupee, KeyRound, Library, ListChecks, RefreshCw, LayoutDashboard, LayoutGrid, LogOut, Menu, MonitorPlay, Moon, Plus, Search, Sun, UserRound, Users2,
  Video,
} from 'lucide-react'
import { can, useAuth, WING_LABEL } from '../lib/auth.jsx'
import { api } from '../lib/api.js'
import { timeAgo } from '../lib/format.js'
import { flatLinks, menuFor, QUICK_ADD } from '../lib/modules.js'
import { PORTALS, portalOfRole } from '../lib/portals.js'
import { hasModule } from '../../shared/modules.js'
import { Avatar, ErrorBoundary, Field, Loading, Modal, PasswordInput, useAction, useApi } from './ui.jsx'
import { AssistantProvider, useAssistant } from '../lib/assistant.jsx'
import { AssistantPopup } from './AssistantChat.jsx'

// The robot button: opens the assistant chat over the current page.
function AssistantButton() {
  const [open, setOpen] = useState(false)
  const { busy } = useAssistant()
  return (
    <>
      {open && <AssistantPopup onClose={() => setOpen(false)} />}
      <button
        className={`ai-fab ${busy ? 'is-busy' : ''}`}
        onClick={() => setOpen((v) => !v)}
        aria-label={open ? 'Close the AI assistant' : 'Ask the AI assistant'}
        title={open ? 'Close the AI assistant' : 'Ask the AI assistant'}
        aria-expanded={open}
      >
        <Bot size={26} />
      </button>
    </>
  )
}

const PORTAL_MENU = [
  { title: 'My Campus', items: [
    { to: '/', label: 'Home', icon: LayoutDashboard, end: true },
    { to: '/my/profile', label: 'My Profile', icon: UserRound },
    { to: '/my/attendance', label: 'Attendance', icon: ClipboardCheck, mod: 'academics' },
    { to: '/my/timetable', label: 'Timetable', icon: CalendarDays, mod: 'academics' },
    { to: '/my/calendar', label: 'Calendar', icon: CalendarRange },
    { to: '/my/exams', label: 'Exams & Admit Card', icon: CalendarCheck, mod: 'academics' },
    { to: '/my/results', label: 'Results & Report Cards', icon: GraduationCap, mod: 'academics' },
    { to: '/my/tests', label: 'MCQ Tests', icon: ListChecks, mod: 'onlineExams' },
    { to: '/my/assignments', label: 'Homework', icon: ClipboardList, mod: 'lms' },
    { to: '/my/courses', label: 'Courses', icon: MonitorPlay, mod: 'lms' },
    { to: '/my/seminars', label: 'Seminars & Live Classes', icon: Video, mod: 'lms' },
    { to: '/my/materials', label: 'Study Material', icon: BookOpen, mod: 'academics' },
    { to: '/my/library', label: 'Library', icon: Library, mod: 'academics' },
    { to: '/my/doubts', label: 'AI Tutor & Doubts', icon: Brain, ai: true, mod: 'academics' },
    { to: '/my/fees', label: 'Fees', icon: IndianRupee, mod: 'fees' },
    { to: '/my/notices', label: 'Notices', icon: Bell },
    { to: '/my/leaves', label: 'Leave', icon: CalendarX2, mod: 'academics' },
    { to: '/my/transport', label: 'Transport', icon: Bus, mod: 'transport' },
    { to: '/my/certificates', label: 'Certificates', icon: Award, mod: 'certificates' },
  ] },
]

// Parent menu: the pages of the child being viewed.
function parentMenu(user, childId) {
  const child = user.children?.find((c) => c._id === childId) || user.children?.[0]
  const sections = []
  if (user.children?.length > 1) sections.push({ title: 'Family', items: [{ to: '/children', label: 'All children', icon: Users2, end: true }] })
  if (!child) return sections
  const base = `/child/${child._id}`
  sections.push({ title: child.name.split(' ')[0], items: [
    { to: base, label: 'Overview', icon: LayoutDashboard, end: true },
    { to: `${base}/profile`, label: 'Profile & Guardian Info', icon: UserRound },
    { to: `${base}/attendance`, label: 'Attendance', icon: ClipboardCheck, mod: 'academics' },
    { to: `${base}/timetable`, label: 'Timetable', icon: CalendarDays, mod: 'academics' },
    { to: `${base}/calendar`, label: 'Calendar', icon: CalendarRange },
    { to: `${base}/exams`, label: 'Exams & Admit Card', icon: CalendarCheck, mod: 'academics' },
    { to: `${base}/results`, label: 'Results & Report Cards', icon: GraduationCap, mod: 'academics' },
    { to: `${base}/tests`, label: 'MCQ Tests', icon: ListChecks, mod: 'onlineExams' },
    { to: `${base}/assignments`, label: 'Homework', icon: ClipboardList, mod: 'lms' },
    { to: `${base}/courses`, label: 'Courses', icon: MonitorPlay, mod: 'lms' },
    { to: `${base}/seminars`, label: 'Seminars & Live Classes', icon: Video, mod: 'lms' },
    { to: `${base}/materials`, label: 'Study Material', icon: BookOpen, mod: 'academics' },
    { to: `${base}/library`, label: 'Library', icon: Library, mod: 'academics' },
    { to: `${base}/fees`, label: 'Fees', icon: IndianRupee, mod: 'fees' },
    { to: `${base}/notices`, label: 'Notices', icon: Bell },
    { to: `${base}/leaves`, label: 'Leave', icon: CalendarX2, mod: 'academics' },
    { to: `${base}/transport`, label: 'Transport', icon: Bus, mod: 'transport' },
    { to: `${base}/certificates`, label: 'Certificates', icon: Award, mod: 'certificates' },
  ] })
  return sections
}

// Switches between siblings, staying on the same page.
function ChildSwitcher({ user, childId }) {
  const navigate = useNavigate()
  const location = useLocation()
  const { pathname } = location
  if (!(user.children?.length > 1)) return null
  const change = (id) => navigate(childId ? pathname.replace(`/child/${childId}`, `/child/${id}`) : `/child/${id}`)
  return (
    <div className="child-switch">
      <label className="small" htmlFor="child-switch">Viewing</label>
      <select id="child-switch" className="select" value={childId || ''} onChange={(e) => change(e.target.value)}>
        {!childId && <option value="">Choose a child…</option>}
        {user.children.map((c) => <option key={c._id} value={c._id}>{c.name} · {c.batch?.name}</option>)}
      </select>
    </div>
  )
}

function useStored(key, initial) {
  const [value, setValue] = useState(() => {
    try { return localStorage.getItem(key) ?? initial } catch { return initial }
  })
  useEffect(() => {
    try { value ? localStorage.setItem(key, value) : localStorage.removeItem(key) } catch { /* private mode */ }
  }, [key, value])
  return [value, setValue]
}

function useTheme() {
  const [theme, setTheme] = useStored('theme', '')
  useEffect(() => {
    if (theme) document.documentElement.dataset.theme = theme
    else delete document.documentElement.dataset.theme
  }, [theme])
  const isDark = theme ? theme === 'dark' : window.matchMedia('(prefers-color-scheme: dark)').matches
  return [isDark, () => setTheme(isDark ? 'light' : 'dark')]
}

// A topbar dropdown that closes on outside click or Escape.
// `button(toggle, open)` renders the trigger; `children(close)` renders the menu.
function Dropdown({ button, children, width }) {
  const [open, setOpen] = useState(false)
  const ref = useRef(null)
  useEffect(() => {
    if (!open) return undefined
    const onDown = (e) => { if (!ref.current?.contains(e.target)) setOpen(false) }
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey) }
  }, [open])
  return (
    <div className="dd" ref={ref}>
      {button(() => setOpen((o) => !o), open)}
      {open && <div className="dd-menu" style={width ? { width } : undefined}>{children(() => setOpen(false))}</div>}
    </div>
  )
}

// Desktop app only: online/offline state of the sync with the central server.
function SyncBadge() {
  const [status, setStatus] = useState(null)
  const [run, busy] = useAction()
  useEffect(() => {
    let alive = true
    const load = () => api.get('/desktop/status').then((s) => alive && setStatus(s)).catch(() => {})
    load()
    const timer = setInterval(load, 15_000)
    return () => { alive = false; clearInterval(timer) }
  }, [])
  if (!status) return null
  const offline = !status.online
  const syncNow = () => run(async () => setStatus(await api.post('/desktop/sync')))
  return (
    <Dropdown width={320} button={(toggle, open) => (
      <button className={`badge ${status.locked ? 'badge-bad' : offline ? 'badge-warn' : 'badge-good'}`} style={{ cursor: 'pointer', border: 0 }} onClick={toggle} aria-expanded={open}
        title={offline ? 'Working offline - changes are saved on this computer' : 'Synced with the server'}>
        {offline ? <CloudOff size={13} /> : <Cloud size={13} />}
        <span className="hide-sm">{status.syncing ? 'Syncing…' : offline ? 'Offline' : 'Online'}</span>
      </button>
    )}>
      {() => (
        <div style={{ padding: '10px 14px' }} className="stack">
          <div className="dd-head" style={{ padding: 0 }}>{status.license?.institute} · {status.license?.label} ({status.license?.deviceCode})</div>
          {status.locked && <div className="alert alert-error small">{status.locked}</div>}
          <div className="small">Last sync: <strong>{status.lastSyncAt ? timeAgo(status.lastSyncAt) : 'never'}</strong></div>
          {status.lastError && <div className="small muted">{status.lastError}</div>}
          {status.license?.validUntil && <div className="small muted">Works offline until {new Date(status.license.validUntil).toLocaleDateString('en-IN')}</div>}
          {status.conflicts?.length > 0 && (
            <details className="small">
              <summary>{status.conflicts.length} record{status.conflicts.length === 1 ? '' : 's'} could not sync</summary>
              {status.conflicts.slice(0, 10).map((c, i) => <div key={i} className="muted">{c.model}: {c.reason}</div>)}
            </details>
          )}
          <button className="btn btn-sm" onClick={syncNow} disabled={busy || status.syncing}><RefreshCw size={14} /> Sync now</button>
        </div>
      )}
    </Dropdown>
  )
}

export function PasswordModal({ onClose }) {
  const [form, setForm] = useState({ current: '', next: '', confirm: '' })
  const [error, setError] = useState('')
  const [run, busy] = useAction()
  const set = (k) => (e) => { setError(''); setForm({ ...form, [k]: e.target.value }) }
  const submit = async (e) => {
    e.preventDefault()
    if (form.next.length < 6) return setError('The new password must be at least 6 characters.')
    if (form.next !== form.confirm) return setError('The two new passwords do not match.')
    if (form.next === form.current) return setError('The new password must be different from the current one.')
    const ok = await run(() => api.post('/auth/password', { current: form.current, next: form.next }), 'Password changed. Use the new password next time you sign in.')
    if (ok) onClose()
  }
  return (
    <Modal title="Change password" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" form="pw-form" disabled={busy}>{busy ? 'Saving…' : 'Save password'}</button></>}>
      <form id="pw-form" className="stack" onSubmit={submit}>
        {error && <div className="alert alert-error small">{error}</div>}
        <Field label="Current password"><PasswordInput value={form.current} onChange={set('current')} autoComplete="current-password" required /></Field>
        <Field label="New password" hint="At least 6 characters"><PasswordInput value={form.next} onChange={set('next')} minLength={6} required /></Field>
        <Field label="Confirm new password"><PasswordInput value={form.confirm} onChange={set('confirm')} minLength={6} required /></Field>
        <p className="small muted">Forgot your current password? Sign out and use “Forgot password?” on the sign-in page.</p>
      </form>
    </Modal>
  )
}

// Ctrl+K jump-to-module palette.
function CommandPalette({ links, onClose }) {
  const navigate = useNavigate()
  const [q, setQ] = useState('')
  const [active, setActive] = useState(0)
  const results = links.filter((l) => l.label.toLowerCase().includes(q.trim().toLowerCase())).slice(0, 12)
  const go = (l) => { navigate(l.to); onClose() }
  const onKey = (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(a + 1, results.length - 1)) }
    if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)) }
    if (e.key === 'Enter' && results[active]) go(results[active])
  }
  // Escape closes it wherever the focus is (not only while typing in the box).
  useEffect(() => {
    const onEsc = (e) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onEsc)
    return () => window.removeEventListener('keydown', onEsc)
  }, [onClose])
  return (
    <div className="modal-backdrop palette-backdrop" onMouseDown={onClose}>
      <div className="palette" onMouseDown={(e) => e.stopPropagation()} role="dialog" aria-label="Command center">
        <div className="palette-search">
          <Search size={18} />
          <input autoFocus placeholder="Jump to a module…" value={q} onChange={(e) => { setQ(e.target.value); setActive(0) }} onKeyDown={onKey} />
          <button type="button" className="palette-esc" onClick={onClose} aria-label="Close" title="Close (Esc)"><kbd>Esc</kbd></button>
        </div>
        <div className="palette-list">
          {results.map((l, i) => (
            <button key={l.to} className={i === active ? 'active' : ''} onMouseEnter={() => setActive(i)} onClick={() => go(l)}>
              <span className={`tile-ic sm tone-${l.color || 'blue'}`}><l.icon size={15} /></span>
              {l.label}
              {l.cat && <span className="muted small" style={{ marginLeft: 'auto' }}>{l.cat}</span>}
            </button>
          ))}
          {!results.length && <div className="muted small" style={{ padding: 16 }}>No module matches “{q}”.</div>}
        </div>
      </div>
    </div>
  )
}

function SideLink({ item, counts, onNavigate, child, mini }) {
  return (
    <NavLink to={item.to} end={item.end} onClick={onNavigate} className={child ? 'sub' : undefined} title={mini ? item.label : undefined}>
      {child ? <span className="dot" /> : <item.icon size={18} />}
      <span className="lbl">{item.label}</span>
      {item.ai && <span className="ai-tag">AI</span>}
      {item.count && counts[item.count] > 0 && <span className="nav-count">{counts[item.count]}</span>}
    </NavLink>
  )
}

// Collapsed (icon-only) sidebar: a group's pages open in a panel beside its icon.
function Flyout({ group, counts, anchor, onClose, onNavigate }) {
  const ref = useRef(null)
  useEffect(() => {
    const onDown = (e) => { if (!ref.current?.contains(e.target) && !anchor.contains(e.target)) onClose() }
    const onKey = (e) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey) }
  }, [anchor, onClose])
  const rect = anchor.getBoundingClientRect()
  const height = 46 + group.children.length * 36
  const top = Math.max(8, Math.min(rect.top, window.innerHeight - height - 8))
  const sidebar = anchor.closest('.sidebar')
  return createPortal(
    <div ref={ref} className="nav nav-flyout" style={{ top, maxHeight: window.innerHeight - top - 8 }} role="menu" aria-label={group.label}>
      <div className="nav-flyout-title">{group.label}</div>
      {group.children.map((c) => <SideLink key={c.to} item={c} counts={counts} onNavigate={() => { onClose(); onNavigate?.() }} child />)}
    </div>,
    sidebar || document.body,
  )
}

function SideGroup({ group, counts, onNavigate, mini }) {
  const [fly, setFly] = useState(null) // the icon button whose panel is open
  if (fly && !mini) setFly(null) // sidebar expanded again: drop the panel
  const { pathname } = useLocation()
  const hasActive = group.children.some((c) => (c.end ? pathname === c.to : pathname === c.to || pathname.startsWith(`${c.to}/`)))
  const [open, setOpen] = useState(hasActive)
  const [seen, setSeen] = useState(pathname)
  // Re-open the group when navigation lands inside it.
  if (seen !== pathname) { setSeen(pathname); if (hasActive && !open) setOpen(true) }
  const total = group.children.reduce((n, c) => n + (c.count ? counts[c.count] || 0 : 0), 0)
  return (
    <div className={`nav-tree ${open ? 'open' : ''}`}>
      <button className={`nav-parent ${hasActive ? 'has-active' : ''} ${fly ? 'flying' : ''}`} onClick={(e) => (mini ? setFly(fly ? null : e.currentTarget) : setOpen(!open))} aria-expanded={mini ? Boolean(fly) : open} title={mini ? group.label : undefined}>
        <group.icon size={18} />
        <span className="lbl">{group.label}</span>
        {total > 0 && !open && <span className="nav-count">{total}</span>}
        <ChevronLeft size={15} className="chev" />
      </button>
      {open && !mini && <div className="nav-children">{group.children.map((c) => <SideLink key={c.to} item={c} counts={counts} onNavigate={onNavigate} child />)}</div>}
      {mini && fly && <Flyout group={group} counts={counts} anchor={fly} onClose={() => setFly(null)} onNavigate={onNavigate} />}
    </div>
  )
}

const ROLE_LABEL = { superadmin: 'Super Admin', admin: 'Wing Admin', teacher: 'Teacher', accountant: 'Accountant', counsellor: 'Counsellor', student: 'Student', parent: 'Parent' }

export default function Layout() {
  const { user, institute, logout, desktop } = useAuth()
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const [collapsed, setCollapsed] = useStored('sidebar-collapsed', '')
  // On wide screens "collapsed" is an icon-only sidebar; on phones the menu slides in instead.
  const [wide, setWide] = useState(() => window.matchMedia('(min-width: 961px)').matches)
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 961px)')
    const onChange = () => setWide(mq.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])
  const mini = Boolean(collapsed) && wide
  const [pwd, setPwd] = useState(false)
  const [palette, setPalette] = useState(false)
  const [menuQ, setMenuQ] = useState('')
  const [isDark, toggleTheme] = useTheme()

  const location = useLocation()
  const { pathname } = location
  const isStaff = !['student', 'parent'].includes(user.role)
  const childId = user.role === 'parent' ? pathname.match(/^\/child\/([^/]+)/)?.[1] : null
  const pendingLeaves = useApi('/leaves/pending-count', { skip: !can(user, 'leaves') })
  const resetRequests = useApi('/reset-requests/count', { skip: !can(user, 'resetRequests') })
  const transportRequests = useApi('/transport/requests/pending-count', { skip: !can(user, 'transport') })
  const counts = { leaves: pendingLeaves.data?.count, resets: resetRequests.data?.count, transportRequests: transportRequests.data?.count }
  const reloadLeaves = pendingLeaves.reload
  const reloadResets = resetRequests.reload
  const reloadTransport = transportRequests.reload
  useEffect(() => {
    window.addEventListener('leaves-changed', reloadLeaves)
    window.addEventListener('resets-changed', reloadResets)
    window.addEventListener('transport-requests-changed', reloadTransport)
    return () => {
      window.removeEventListener('leaves-changed', reloadLeaves)
      window.removeEventListener('resets-changed', reloadResets)
      window.removeEventListener('transport-requests-changed', reloadTransport)
    }
  }, [reloadLeaves, reloadResets, reloadTransport])

  const menu = useMemo(() => {
    if (user.role !== 'student' && user.role !== 'parent') return menuFor(user)
    // Student / parent pages of modules the institute does not have are hidden.
    const base = user.role === 'student' ? PORTAL_MENU : parentMenu(user, childId)
    return base.map((s) => ({ ...s, items: s.items.filter((i) => hasModule(user.modules, i.mod)) }))
  }, [user, childId])
  const links = useMemo(() => flatLinks(menu), [menu])
  const matches = menuQ.trim() ? links.filter((l) => l.label.toLowerCase().includes(menuQ.trim().toLowerCase())) : null
  const quick = QUICK_ADD.filter((q) => can(user, q.section))

  // Ctrl/Cmd+K opens the command palette.
  useEffect(() => {
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setPalette(true) }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const toggleMenu = () => (window.matchMedia('(max-width: 960px)').matches ? setOpen(true) : setCollapsed(collapsed ? '' : '1'))
  const closeMobile = () => setOpen(false)
  const instituteName = institute?.instituteName || 'Smart Campus'
  const portal = PORTALS[portalOfRole(user.role)]
  const alerts = [
    counts.leaves > 0 && { to: '/leaves', icon: CalendarX2, text: `${counts.leaves} leave request${counts.leaves > 1 ? 's' : ''} waiting for approval` },
    counts.resets > 0 && { to: '/reset-requests', icon: KeyRound, text: `${counts.resets} forgotten password${counts.resets > 1 ? 's' : ''} to reset` },
    counts.transportRequests > 0 && { to: '/transport/assignments?tab=requests', icon: Bus, text: `${counts.transportRequests} transport application${counts.transportRequests > 1 ? 's' : ''} waiting` },
  ].filter(Boolean)
  const alertTotal = (counts.leaves || 0) + (counts.resets || 0) + (counts.transportRequests || 0)
  const profileLink = user.role === 'student' ? '/my/profile' : user.role === 'parent' ? (childId || user.children?.[0]?._id ? `/child/${childId || user.children[0]._id}/profile` : null) : null
  const avatarPhoto = user.role === 'student' ? user.photo : user.role === 'parent' ? user.children?.find((c) => c._id === childId)?.photo : null
  // Opened straight from a link (no page to go back to): back goes home instead of
  // leaving the site, which on a phone app looks like the app closing.
  const goBack = () => navigate(location.key === 'default' || window.history.length <= 1 ? '/' : -1)

  const assistantOn = isStaff && can(user, 'assistant')
  const app = (
    <div className={`app ${collapsed ? 'collapsed' : ''}`} data-portal={portal.key}>
      <aside className={`sidebar ${open ? 'open' : ''}`}>
        <Link to="/" className="brand" onClick={closeMobile}>
          <div className="brand-logo"><portal.icon size={19} /></div>
          <div style={{ minWidth: 0 }}>
            <div className="brand-name">{instituteName}</div>
            <div className="brand-sub">{portal.name}</div>
          </div>
        </Link>
        <div className="side-search">
          <input placeholder="Search menu…" value={menuQ} onChange={(e) => setMenuQ(e.target.value)} aria-label="Search menu" />
          <span><Search size={16} /></span>
        </div>
        {user.role === 'parent' && <ChildSwitcher user={user} childId={childId} />}
        <nav className="nav">
          {matches ? (
            <div>
              <div className="nav-group">{matches.length} result{matches.length === 1 ? '' : 's'}</div>
              {matches.map((l) => <SideLink key={l.to} item={l} counts={counts} onNavigate={() => { setMenuQ(''); closeMobile() }} />)}
            </div>
          ) : menu.map((s) => (
            <div key={s.title}>
              <div className="nav-group">{s.title}</div>
              {s.items.map((item) => (item.children
                ? <SideGroup key={item.label} group={item} counts={counts} onNavigate={closeMobile} mini={mini} />
                : <SideLink key={item.to} item={item} counts={counts} onNavigate={closeMobile} mini={mini} />))}
            </div>
          ))}
        </nav>
      </aside>
      <div className={`backdrop ${open ? 'show' : ''}`} onClick={closeMobile} />
      <div className="main">
        <header className="topbar">
          <button className="btn btn-ghost btn-icon" onClick={toggleMenu} aria-label="Toggle menu"><Menu size={20} /></button>
          {pathname !== '/' && <button className="btn btn-ghost btn-icon" onClick={goBack} aria-label="Go back" title="Go back"><ArrowLeft size={19} /></button>}
          <div className="topbar-title hide-sm">{instituteName}</div>
          <span className="portal-pill hide-md">{portal.name}</span>
          {isStaff && (
            <button className="cmd-btn" onClick={() => setPalette(true)} title="Jump to any module (Ctrl+K)">
              <Gauge size={16} /> <span className="hide-sm">Command Center</span> <ChevronDown size={14} />
            </button>
          )}
          <div className="spacer" />
          {user.wings && isStaff && (
            <span className="badge badge-warn hide-md" title="You only see and manage these wings">{user.wings.map((w) => WING_LABEL[w]).join(' + ')} wing</span>
          )}
          <button className="btn btn-ghost btn-icon hide-sm" onClick={() => setPalette(true)} aria-label="Search modules" title="Search (Ctrl+K)"><Search size={19} /></button>
          {quick.length > 0 && (
            <Dropdown button={(toggle, open) => <button className="btn btn-ghost add-btn" onClick={toggle} aria-label="Quick add" aria-expanded={open}><span className="plus"><Plus size={14} /></span><ChevronDown size={14} /></button>}>
              {(close) => (
                <>
                  <div className="dd-head">Quick add</div>
                  {quick.map((q) => <button key={q.to} onClick={() => { close(); navigate(q.to) }}><q.icon size={16} /> {q.label}</button>)}
                </>
              )}
            </Dropdown>
          )}
          {isStaff && (
            <Dropdown width={300} button={(toggle, open) => (
              <button className="btn btn-ghost bell-btn" onClick={toggle} aria-label="Notifications" aria-expanded={open}>
                <Bell size={19} />{alertTotal > 0 && <span className="bell-count">{alertTotal}</span>}
              </button>
            )}>
              {(close) => (
                <>
                  <div className="dd-head">Notifications</div>
                  {alerts.length
                    ? alerts.map((a) => <button key={a.to} onClick={() => { close(); navigate(a.to) }}><a.icon size={16} /> {a.text}</button>)
                    : <div className="muted small" style={{ padding: '10px 14px' }}>You're all caught up.</div>}
                  {can(user, 'notices') && <button className="dd-foot" onClick={() => { close(); navigate('/notices') }}>Open notice board →</button>}
                </>
              )}
            </Dropdown>
          )}
          {desktop && <SyncBadge />}
          <button className="btn btn-ghost btn-icon" onClick={toggleTheme} aria-label="Toggle dark mode" title="Toggle dark mode">{isDark ? <Sun size={19} /> : <Moon size={19} />}</button>
          {isStaff && <Link className="btn btn-ghost btn-icon hide-sm" to="/#hub" aria-label="All modules" title="All modules"><LayoutGrid size={19} /></Link>}
          <Dropdown button={(toggle, open) => (
            <button className="avatar-btn" onClick={toggle} aria-label="Account menu" aria-expanded={open}><Avatar name={user.name} photo={avatarPhoto} /></button>
          )}>
            {(close) => (
              <>
                <div className="dd-user">
                  <div style={{ fontWeight: 650 }}>{user.name}</div>
                  <div className="small muted">{ROLE_LABEL[user.role]} · <span className="mono">{user.loginId}</span></div>
                </div>
                {profileLink && <button onClick={() => { close(); navigate(profileLink) }}><UserRound size={16} /> {user.role === 'parent' ? 'Profile & guardian info' : 'My profile'}</button>}
                <button onClick={() => { close(); setPwd(true) }}><KeyRound size={16} /> Change password</button>
                <button onClick={logout} className="danger"><LogOut size={16} /> Log out</button>
              </>
            )}
          </Dropdown>
        </header>
        <main className="content">
          <ErrorBoundary key={pathname}>
            <Suspense fallback={<Loading />}>
              <Outlet />
            </Suspense>
          </ErrorBoundary>
        </main>
      </div>
      {assistantOn && pathname !== '/assistant' && <AssistantButton />}
      {pwd && <PasswordModal onClose={() => setPwd(false)} />}
      {palette && <CommandPalette links={links} onClose={() => setPalette(false)} />}
    </div>
  )
  // One assistant conversation for all staff pages (popup and the AI Assistant page).
  return assistantOn ? <AssistantProvider>{app}</AssistantProvider> : app
}
