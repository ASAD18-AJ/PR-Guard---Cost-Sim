import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Boxes, Braces, ChevronsUpDown, CircleHelp, DatabaseZap, GitPullRequest, Github, LayoutGrid,
  LogOut, Menu, Moon, ShieldCheck, Sun, X, Zap,
} from 'lucide-react'
import { Link, NavLink, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { auth, noConfig } from './api'
import { Brand, Empty, Notice } from './components'
import { Detail } from './Detail'
import { ActivityRoute, HistoryRoute } from './History'
import { Overview } from './Overview'
import type { PublicConfig, Viewer } from './types'

function InstallLink({ config, className = 'button primary' }: { config: PublicConfig; className?: string }) {
  return config.install_url
    ? <a className={className} href={config.install_url}><Github size={18} /> Install GitHub App</a>
    : <span className={className + ' disabled-link'} aria-disabled="true"><Github size={18} /> Install GitHub App</span>
}

function Welcome({ config, signedIn }: { config: PublicConfig; signedIn: boolean }) {
  const { search } = useLocation()
  const issue = new URLSearchParams(search).get('login')
  return <div className="welcome">
    <header className="welcome-nav">
      <Link to="/"><Brand /></Link>
      <div>
        <Link className="text-button" to="/">Dashboard</Link>
        {config.oauth_enabled && !signedIn && <a href="/api/v1/auth/github/login" className="button secondary"><Github size={17} /> Sign in</a>}
      </div>
    </header>
    <main>
      <section className="welcome-hero" id="connect">
        <div>
          <div className="welcome-context"><ShieldCheck size={17} /> GitHub pull request analysis</div>
          <h1>Catch expensive changes <span>before they merge.</span></h1>
          <p>Review SQL performance, API compatibility, and cloud inference costs directly on your pull requests.</p>
          <div className="welcome-actions">
            <InstallLink config={config} />
            {config.oauth_enabled && !signedIn
              ? <a className="button secondary" href="/api/v1/auth/github/login">Sign in with GitHub</a>
              : <Link className="button secondary" to="/">{signedIn ? 'Open dashboard' : 'Explore demo workspace'}</Link>}
          </div>
          {issue && <Notice error>{issue === 'expired' ? 'The GitHub sign-in expired. Start a new sign-in.' : 'GitHub sign-in could not be completed.'}</Notice>}
          {!config.install_url && <p className="config-info">Configure a GitHub App to enable installation and sign-in.</p>}
        </div>
        <div className="panel review-preview" aria-label="Example GitHub review">
          <div className="review-top"><span className="activity-icon"><GitPullRequest size={23} /></span>
            <div><strong>Batch customer lookups</strong><small>Example review · PR #248</small></div>
            <span className="pill high"><i /> 87 high</span>
          </div>
          <div className="review-finding"><strong>Database call inside a loop</strong>
            <p>Batch lookups to keep the number of queries constant as the request grows.</p></div>
          <div className="sample-code">
            <code className="diff-line removed">− await session.get(Customer, customer_id)</code>
            <code className="diff-line added">+ await session.scalars(customers_query)</code>
          </div>
          {!signedIn && <Link className="text-button" to="/analyses/api-gateway-248">Open sample analysis</Link>}
        </div>
      </section>
      <section className="welcome-features" id="features">
        {[
          { Icon: DatabaseZap, title: 'Bound database work', description: 'Spot N+1 queries and endpoints that fetch unbounded result sets.' },
          { Icon: Braces, title: 'Keep API contracts stable', description: 'Flag route changes and required fields that can break existing clients.' },
          { Icon: Zap, title: 'Model monthly spend', description: 'Project cost changes for OpenAI, Anthropic, and Amazon Bedrock at your expected traffic.' },
        ].map(({ Icon, title, description }) => <article className="panel" key={title}>
          <span className="metric-icon mint"><Icon size={19} /></span><h2>{title}</h2><p>{description}</p>
        </article>)}
      </section>
    </main>
  </div>
}

const navigation = [
  { to: '/', label: 'Overview', Icon: LayoutGrid },
  { to: '/repositories', label: 'Repositories', Icon: Boxes },
  { to: '/activity', label: 'PR activity', Icon: GitPullRequest },
]

export function App() {
  const [dark, setDark] = useState(() => localStorage.getItem('prguard.theme') !== 'light')
  const [mobile, setMobile] = useState(false)
  const [profile, setProfile] = useState(false)
  const location = useLocation()
  const navigate = useNavigate()
  const client = useQueryClient()
  const config = useQuery({ queryKey: ['config'], queryFn: auth.config, staleTime: 120_000 })
  const viewer = useQuery({ queryKey: ['viewer'], queryFn: auth.viewer, refetchInterval: 60_000 })
  const logout = useMutation({
    mutationFn: auth.logout,
    onSuccess: () => {
      void client.cancelQueries()
      for (const name of ['repos', 'history', 'analysis', 'activity']) client.removeQueries({ queryKey: [name] })
      client.setQueryData<Viewer | null>(['viewer'], null)
      setProfile(false)
      void navigate('/')
    },
  })
  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark)
    localStorage.setItem('prguard.theme', dark ? 'dark' : 'light')
  }, [dark])
  useEffect(() => {
    setMobile(false); setProfile(false)
    if (location.hash) {
      requestAnimationFrame(() => document.getElementById(location.hash.slice(1))?.scrollIntoView())
    } else {
      window.scrollTo(0, 0)
    }
  }, [location.pathname, location.hash])
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { setMobile(false); setProfile(false) }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  const publicConfig = config.data ?? noConfig
  if (location.pathname === '/welcome') return <Welcome config={publicConfig} signedIn={Boolean(viewer.data)} />

  const demo = !viewer.data
  const actor = viewer.data?.username ?? 'Demo workspace'
  const activeSubpage = location.pathname.startsWith('/repos/') || location.pathname.startsWith('/analyses/')
  return <div className="shell">
    {mobile && <button type="button" className="mobile-overlay" aria-label="Close navigation" onClick={() => setMobile(false)} />}
    <aside className={'sidebar ' + (mobile ? 'mobile-open' : '')}>
      <div className="sidebar-top">
        <Link to="/" aria-label="PR Guard overview"><Brand /></Link>
        <button type="button" className="icon-button mobile-only" aria-label="Close navigation" onClick={() => setMobile(false)}><X size={20} /></button>
      </div>
      <div className="workspace">
        <span className="workspace-icon">{demo ? 'AC' : actor.slice(0, 2).toUpperCase()}</span>
        <div><strong>{demo ? 'Acme Engineering' : actor}</strong><small>{demo ? 'Demo workspace' : 'GitHub workspace'}</small></div>
      </div>
      <nav aria-label="Dashboard">
        <div className="nav-label">Workspace</div>
        {navigation.map(({ to, label, Icon }) => <NavLink to={to} end={to === '/'} key={to}
          className={({ isActive }) => 'nav-link' + (isActive || (to === '/activity' && activeSubpage) ? ' active' : '')}>
          <Icon size={18} strokeWidth={1.9} /> {label}
        </NavLink>)}
        <div className="nav-label nav-second">Resources</div>
        <Link className="nav-link" to="/welcome"><CircleHelp size={18} /> Product overview</Link>
        <Link className="nav-link" to="/welcome#connect"><Github size={18} /> GitHub integration</Link>
      </nav>
      <div className="sidebar-foot">
        <div className="footer-icon"><ShieldCheck size={18} /></div>
        <div><strong>PR Guard & Cost Sim</strong><small>GitHub App dashboard</small></div>
      </div>
    </aside>
    <div className="workspace-main">
      <header className="topbar">
        <div className="top-location">
          <button type="button" className="icon-button mobile-only" aria-label="Open navigation" aria-expanded={mobile}
            onClick={() => setMobile(value => !value)}><Menu size={22} /></button>
          <span className="top-workspace">Workspace</span><span className="slash" aria-hidden="true">/</span>
          <strong>{location.pathname.startsWith('/analyses/') ? 'PR analysis' : location.pathname.startsWith('/repos/') ? 'PR history' :
            location.pathname === '/repositories' ? 'Repositories' : location.pathname === '/activity' ? 'PR activity' : 'Overview'}</strong>
        </div>
        <div className="top-actions">
          {demo && <span className="demo-chip"><i /> Demo mode</span>}
          <button className="icon-button theme-button" type="button" aria-label={dark ? 'Switch to light mode' : 'Switch to dark mode'}
            onClick={() => setDark(value => !value)}>{dark ? <Sun size={18} /> : <Moon size={18} />}</button>
          <div className="profile">
            <button className="profile-button" type="button" aria-expanded={profile} aria-label="Workspace account"
              onClick={() => setProfile(value => !value)}>
              {viewer.data?.avatar_url ? <img src={viewer.data.avatar_url} alt="" /> : <span>{demo ? 'AC' : actor.slice(0, 2).toUpperCase()}</span>}
              <ChevronsUpDown size={15} />
            </button>
            {profile && <div className="profile-panel panel">
              <strong>{actor}</strong>
              {demo ? publicConfig.oauth_enabled
                ? <a className="nav-link" href="/api/v1/auth/github/login"><Github size={17} /> Sign in with GitHub</a>
                : <Link className="nav-link" to="/welcome#connect"><Github size={17} /> GitHub setup</Link>
                : <button className="nav-link" type="button" disabled={logout.isPending} onClick={() => logout.mutate()}><LogOut size={17} /> Sign out</button>}
              {logout.error && <Notice error>{logout.error.message}</Notice>}
            </div>}
          </div>
        </div>
      </header>
      <main className="main-content">
        {viewer.isPending ? <div className="panel panel-loading" role="status">Loading workspace…</div> :
          viewer.error && !(viewer.error instanceof TypeError) ?
            <Notice error>{viewer.error.message} <button className="text-button" onClick={() => void viewer.refetch()}>Retry</button></Notice> :
            <Routes>
              <Route path="/" element={<Overview demo={demo} config={publicConfig} />} />
              <Route path="/repositories" element={<Overview demo={demo} config={publicConfig} reposOnly />} />
              <Route path="/activity" element={<ActivityRoute demo={demo} />} />
              <Route path="/repos/:repoId" element={<HistoryRoute demo={demo} config={publicConfig} />} />
              <Route path="/analyses/:analysisId" element={<Detail demo={demo} config={publicConfig} />} />
              <Route path="*" element={<Empty title="Page not found"><Link className="text-button" to="/">Return to overview</Link></Empty>} />
            </Routes>}
      </main>
    </div>
  </div>
}
