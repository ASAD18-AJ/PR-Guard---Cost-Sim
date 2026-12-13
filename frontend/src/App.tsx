import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, ArrowRight, ArrowUpRight, Boxes, ChevronsUpDown, CircleHelp, GitPullRequest, Github, LayoutGrid, LogOut, Menu, Moon, Search, Sun, X } from 'lucide-react'
import { Link, Navigate, NavLink, Outlet, Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom'
import { auth, githubLoginUrl, noConfig } from './api'
import { Brand, Empty, Notice } from './components'
import { Detail } from './Detail'
import { ActivityRoute, HistoryRoute } from './History'
import { Documentation, Landing } from './Landing'
import { workspacePath } from './navigation'
import { Onboarding } from './Onboarding'
import { Overview, useRepositories } from './Overview'
import type { PublicConfig, Viewer } from './types'

const navigation = [
  { path: '', label: 'Overview', Icon: LayoutGrid, key: 'o' },
  { path: '/repositories', label: 'Repositories', Icon: Boxes, key: 'r' },
  { path: '/activity', label: 'PR activity', Icon: GitPullRequest, key: 'a' },
]

function Login({ config, user }: { config: PublicConfig; user: Viewer | null }) {
  if (user) return <Navigate to="/auth/callback" replace />
  return <div className="product login-page">
    <header className="login-nav product-wrap"><Link to="/"><Brand compact /></Link>
      <Link className="button ghost" to="/"><ArrowLeft size={16} /> Home</Link>
    </header>
    <main className="login-main">
      <section className="panel login-card">
        <span className="feature-icon"><Github size={25} /></span>
        <h1>Sign in to PR-Guard</h1>
        <p>Connect your GitHub account to review pull requests and track their projected costs.</p>
        <a className="button primary" href={githubLoginUrl(config)}><Github size={18} /> Continue with GitHub <ArrowRight size={16} /></a>
        <Link className="button secondary" to="/demo">Explore the sandbox</Link>
      </section>
    </main>
  </div>
}

function DashboardEntry({ config, callback = false }: { config: PublicConfig; callback?: boolean }) {
  const repos = useRepositories(false)
  if (repos.isPending) return <div className="panel panel-loading" role="status">Loading repositories…</div>
  if (repos.error) return <Notice error>{repos.error.message}</Notice>
  if (!repos.data?.repositories.some(repo => repo.installation_available)) return <Navigate to="/onboarding" replace />
  return callback ? <Navigate to="/dashboard" replace /> : <Overview demo={false} config={config} />
}

function LegacyDetail({ analysis = false }: { analysis?: boolean }) {
  const { id } = useParams()
  return <Navigate to={workspacePath(false, analysis ? '/analyses/' + id : '/repos/' + id)} replace />
}

function WorkspaceSearch({ demo, close }: { demo: boolean; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [search, setSearch] = useState('')
  const repos = useRepositories(demo)
  const navigate = useNavigate()
  const query = search.trim().toLowerCase()
  const pages = navigation.filter(item => item.label.toLowerCase().includes(query))
  const matchingRepos = (repos.data?.repositories ?? [])
    .filter(repo => repo.full_name.toLowerCase().includes(query)).slice(0, 6)

  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])

  function open(path: string) {
    close()
    void navigate(workspacePath(demo, path))
  }

  return <dialog className="search-dialog" ref={dialog} aria-labelledby="workspace-search-title"
    onCancel={event => { event.preventDefault(); close() }}
    onClick={event => { if (event.target === event.currentTarget) close() }}>
    <div className="search-dialog-content">
      <h2 id="workspace-search-title" className="sr-only">Search workspace</h2>
      <form className="search-dialog-input" onSubmit={event => {
        event.preventDefault()
        if (pages.length) open(pages[0].path)
        else if (matchingRepos.length) open('/repos/' + matchingRepos[0].id)
      }}>
        <Search size={19} />
        <input autoFocus aria-label="Search pages and repositories" placeholder="Search pages and repositories…" value={search}
          onChange={event => setSearch(event.target.value)} />
        <button className="keycap" type="button" onClick={close} aria-label="Close search">Esc</button>
      </form>
      <div className="search-results">
        {pages.length > 0 && <section aria-label="Pages">
          <h3>Pages</h3>
          {pages.map(({ path, label, Icon }) => <button type="button" key={path} onClick={() => open(path)}>
            <Icon size={17} /> {label} <ArrowRight size={14} />
          </button>)}
        </section>}
        {matchingRepos.length > 0 && <section aria-label="Repositories">
          <h3>Repositories</h3>
          {matchingRepos.map(repo => <button type="button" key={repo.id} onClick={() => open('/repos/' + repo.id)}>
            <Boxes size={17} /> <span>{repo.full_name}</span> <ArrowRight size={14} />
          </button>)}
        </section>}
        {pages.length === 0 && matchingRepos.length === 0 && <p role="status">
          {repos.isPending ? 'Loading repositories…' : repos.isError ? 'Could not load repositories.' : 'No matching pages or repositories.'}
        </p>}
      </div>
    </div>
  </dialog>
}

function Workspace({ user, config, dark, toggleTheme, signOut, signingOut, logoutError }: {
  user: Viewer | null; config: PublicConfig; dark: boolean; toggleTheme: () => void;
  signOut: () => void; signingOut: boolean; logoutError?: string
}) {
  const [mobile, setMobile] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const location = useLocation()
  const navigate = useNavigate()
  const demo = user === null
  const base = workspacePath(demo)
  const subpath = location.pathname.slice(base.length)
  const onAnalysis = subpath.startsWith('/analyses/')
  const onHistory = subpath.startsWith('/repos/')
  const workspaceName = user ? '@' + user.username : 'Acme Engineering'
  const avatar = user?.avatar_url ? <img className="workspace-icon" src={user.avatar_url} alt="" /> :
    <span className="workspace-icon">{user?.username.slice(0, 2).toUpperCase() ?? 'AE'}</span>

  useEffect(() => { setMobile(false) }, [location.pathname])
  useEffect(() => {
    let shortcutUntil = 0
    const onKey = (event: KeyboardEvent) => {
      const key = event.key.toLowerCase()
      if (key === 'escape') setMobile(false)
      if (key === 'k' && (event.metaKey || event.ctrlKey) && !event.altKey) {
        event.preventDefault()
        setSearchOpen(true)
      }
      if (searchOpen || event.metaKey || event.ctrlKey || event.altKey || event.repeat ||
          (event.target instanceof HTMLElement && event.target.closest('input, textarea, select, [contenteditable]'))) return
      if (key === 'g') {
        shortcutUntil = Date.now() + 900
        return
      }
      const item = Date.now() < shortcutUntil && navigation.find(entry => entry.key === key)
      shortcutUntil = 0
      if (item) {
        event.preventDefault()
        void navigate(base + item.path)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [base, navigate, searchOpen])

  return <div className="shell">
    {mobile && <button type="button" className="mobile-overlay" aria-label="Close navigation" onClick={() => setMobile(false)} />}
    <aside className={'sidebar ' + (mobile ? 'mobile-open' : '')}>
      <div className="sidebar-top">
        <Link to={base} aria-label="PR-Guard overview"><Brand compact /></Link>
        <button type="button" className="icon-button mobile-only" aria-label="Close navigation" onClick={() => setMobile(false)}><X size={20} /></button>
      </div>
      <div className="workspace">
        {avatar}
        <div><strong>{workspaceName}</strong><small>{demo ? 'Demo workspace' : 'GitHub workspace'}</small></div>
      </div>
      <nav aria-label="Dashboard">
        <div className="nav-label">Workspace</div>
        {navigation.map(({ path, label, Icon, key }) => <NavLink to={base + path} end={!path} key={path}
          className={({ isActive }) => 'nav-link' + (isActive || (path === '/activity' && onAnalysis) || (path === '/repositories' && onHistory) ? ' active' : '')}>
          <Icon size={17} strokeWidth={1.8} /> {label}<span className="shortcut" aria-hidden="true"><kbd>G</kbd><kbd>{key.toUpperCase()}</kbd></span>
        </NavLink>)}
        <div className="nav-label nav-second">Resources</div>
        <Link className="nav-link" to="/docs"><CircleHelp size={17} /> Documentation</Link>
        {!demo && <Link className="nav-link" to="/onboarding"><Github size={18} /> GitHub integration</Link>}
      </nav>
      <div className="sidebar-footer">
        <details className="profile">
          <summary className="profile-button">{avatar}<span className="profile-copy"><strong>{workspaceName}</strong>
            <small>{demo ? 'Sandbox' : user.plan_tier === 'pro' ? 'Pro plan' : 'Free plan'}</small></span><ChevronsUpDown size={15} /></summary>
          <div className="panel profile-panel">
            <button className="nav-link" type="button" onClick={toggleTheme}>{dark ? <Sun size={16} /> : <Moon size={16} />}
              {dark ? 'Switch to light mode' : 'Switch to dark mode'}</button>
            {demo ? <a className="nav-link" href={githubLoginUrl(config)}><Github size={16} /> Sign in with GitHub</a>
              : <button className="nav-link" type="button" onClick={signOut} disabled={signingOut}><LogOut size={16} /> Sign Out</button>}
          </div>
        </details>
      </div>
    </aside>
    <div className="workspace-main">
      <header className="topbar workspace-topbar">
        <div className="top-location">
          <button type="button" className="icon-button mobile-only" aria-label="Open navigation" aria-expanded={mobile}
            onClick={() => setMobile(value => !value)}><Menu size={22} /></button>
          <span className="top-workspace">Workspace</span><span className="slash" aria-hidden="true">/</span>
          <strong>{onAnalysis ? 'PR analysis' : onHistory ? 'PR history' : navigation.find(item => item.path === subpath)?.label ?? 'Overview'}</strong>
        </div>
        <div className="top-actions">
          {demo && <span className="demo-chip"><i /> Demo</span>}
          <button className="quick-search" type="button" onClick={() => setSearchOpen(true)} aria-label="Search workspace">
            <Search size={16} /><span>Search</span><kbd className="keycap">{navigator.platform.includes('Mac') ? '⌘ K' : 'Ctrl K'}</kbd>
          </button>
          {config.install_url ? <a className="button secondary install-more" href={config.install_url} target="_blank" rel="noreferrer">
            <Github size={16} /> <span>Install on GitHub</span><ArrowUpRight size={13} />
          </a> : demo ? <a className="button secondary install-more" href={githubLoginUrl(config)}><Github size={16} /><span>Sign in</span></a>
            : <Link className="button secondary install-more" to="/onboarding"><Github size={16} /><span>GitHub setup</span></Link>}
        </div>
      </header>
      <main className="main-content">
        {logoutError && <Notice error>{logoutError}</Notice>}
        <Routes>
          <Route index element={demo ? <Overview demo config={config} /> : <DashboardEntry config={config} />} />
          <Route path="repositories" element={<Overview demo={demo} config={config} reposOnly />} />
          <Route path="activity" element={<ActivityRoute demo={demo} />} />
          <Route path="repos/:repoId" element={<HistoryRoute demo={demo} config={config} />} />
          <Route path="analyses/:analysisId" element={<Detail demo={demo} config={config} />} />
          <Route path="*" element={<Empty title="Page not found"><Link className="text-button" to={base}>Return to overview</Link></Empty>} />
        </Routes>
      </main>
    </div>
    {searchOpen && <WorkspaceSearch demo={demo} close={() => setSearchOpen(false)} />}
  </div>
}

export function App() {
  const [dark, setDark] = useState(() => localStorage.getItem('prguard.theme') !== 'light')
  const location = useLocation()
  const navigate = useNavigate()
  const client = useQueryClient()
  const config = useQuery({ queryKey: ['config'], queryFn: auth.config, staleTime: 120_000 })
  const viewer = useQuery({ queryKey: ['viewer'], queryFn: auth.viewer, refetchInterval: 60_000 })
  const logout = useMutation({
    mutationFn: auth.logout,
    onSuccess: async () => {
      await client.cancelQueries()
      client.setQueryData<Viewer | null>(['viewer'], null)
      for (const name of ['repos', 'history', 'analysis', 'activity']) client.removeQueries({ queryKey: [name] })
      void navigate('/', { replace: true })
    },
  })
  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark)
    localStorage.setItem('prguard.theme', dark ? 'dark' : 'light')
  }, [dark])
  useEffect(() => {
    if (location.hash) requestAnimationFrame(() => document.getElementById(location.hash.slice(1))?.scrollIntoView())
    else window.scrollTo(0, 0)
  }, [location.pathname, location.hash])

  const user = viewer.data ?? null
  const publicConfig = config.data ?? noConfig
  const workspaceProps = {
    config: publicConfig, dark, toggleTheme: () => setDark(value => !value),
    signOut: () => logout.mutate(), signingOut: logout.isPending, logoutError: logout.error?.message,
  }
  const protectedView = viewer.isPending
    ? <div className="panel-loading" role="status">Loading workspace…</div>
    : viewer.error
      ? <Notice error>{viewer.error.message} <button className="text-button" onClick={() => void viewer.refetch()}>Retry</button></Notice>
      : user ? <Outlet /> : <Navigate to="/" replace />

  return <Routes>
    <Route path="/" element={<Landing signedIn={Boolean(user)} config={publicConfig} />} />
    <Route path="/docs" element={<Documentation signedIn={Boolean(user)} config={publicConfig} />} />
    <Route path="/welcome" element={<Navigate to={'/' + location.search} replace />} />
    <Route path="/login" element={<Login config={publicConfig} user={user} />} />
    <Route path="/demo/*" element={<Workspace user={null} {...workspaceProps} />} />
    <Route element={protectedView}>
      <Route path="/auth/callback" element={<DashboardEntry config={publicConfig} callback />} />
      <Route path="/onboarding" element={user && <Onboarding user={user} {...workspaceProps} />} />
      <Route path="/dashboard/*" element={user && <Workspace user={user} {...workspaceProps} />} />
      <Route path="/repos/:id" element={<LegacyDetail />} />
      <Route path="/repos/*" element={<Navigate to="/dashboard/repositories" replace />} />
      <Route path="/analyses/:id" element={<LegacyDetail analysis />} />
      <Route path="/repositories" element={<Navigate to="/dashboard/repositories" replace />} />
      <Route path="/activity" element={<Navigate to="/dashboard/activity" replace />} />
    </Route>
    <Route path="*" element={<Navigate to="/" replace />} />
  </Routes>
}
