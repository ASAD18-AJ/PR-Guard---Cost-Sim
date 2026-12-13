import { useEffect, useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowRight, Box, Check, GitPullRequest, Plus, Search, X } from 'lucide-react'
import { Link } from 'react-router-dom'
import { dataSource } from './api'
import { Empty, MetricsCards, Notice, Risk, Select, TrendChart, TrendControls, type ChartMode } from './components'
import { count, costDelta, dateLabel, relativeTime, shortRepo } from './format'
import { workspacePath } from './navigation'
import { initialFilters, type PublicConfig, type RepositoryOverview, type RepositoryPage, type Settings } from './types'

const REPOSITORIES_PER_PAGE = 10

export function ConnectButton({ config }: { config: PublicConfig }) {
  return config.install_url
    ? <Link className="button primary" to="/onboarding"><Plus size={17} /> Connect repository</Link>
    : null
}

function RequestsEditor({ repo, save }: { repo: RepositoryOverview; save: (changes: Settings) => Promise<void> }) {
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState('')
  const [saving, setSaving] = useState(false)

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!value.trim() || !Number.isInteger(Number(value)) || Number(value) < 0 || Number(value) > 10_000_000) return
    setSaving(true)
    try {
      await save({ daily_request_estimate: Number(value) })
      setEditing(false)
    } catch {
      // The table announces the mutation error and keeps the editor open.
    } finally {
      setSaving(false)
    }
  }
  if (!editing) return <button className="requests-value" type="button" title="Edit daily requests"
    aria-label={'Edit daily requests for ' + shortRepo(repo.full_name)}
    onClick={() => { setValue(String(repo.daily_request_estimate)); setEditing(true) }}>
    {count(repo.daily_request_estimate)}
  </button>
  return <form className="inline-editor" onSubmit={submit} onKeyDown={event => {
    if (event.key === 'Escape') setEditing(false)
  }}>
    <input aria-label="Daily requests" type="number" min="0" max="10000000" step="1" required autoFocus
      value={value} onChange={event => setValue(event.target.value)} disabled={saving} />
    <button className="icon-button" type="submit" aria-label="Save daily requests" disabled={saving}><Check size={15} /></button>
    <button className="icon-button" type="button" aria-label="Cancel edit" disabled={saving}
      onClick={() => setEditing(false)}><X size={15} /></button>
  </form>
}

function RepositoryTable({ page, demo, config }: { page: RepositoryPage; demo: boolean; config: PublicConfig }) {
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState('all')
  const [sortOrder, setSortOrder] = useState('newest')
  const [pageNumber, setPageNumber] = useState(1)
  const client = useQueryClient()
  const { mutateAsync, reset, variables, isPending, error } = useMutation({
    mutationFn: ({ id, settings }: { id: string; settings: Settings }) => dataSource(demo).settings(id, settings),
    onSuccess: repo => {
      client.setQueryData<RepositoryPage>(['repos', demo], previous => previous && ({
        ...previous, repositories: previous.repositories.map(item => item.id === repo.id ? { ...item, ...repo } : item),
      }))
      void client.invalidateQueries({ queryKey: ['history', demo, repo.id] })
    },
  })
  const active = (repo: RepositoryOverview) => repo.is_active && repo.installation_available
  const normalizedSearch = search.trim().toLowerCase()
  const latestPrSort = sortOrder === 'latest_pr'
  const matchingRepos = page.repositories
    .filter(repo =>
      repo.full_name.toLowerCase().includes(normalizedSearch) &&
      (filter === 'all' || (filter === 'active' ? active(repo) : !active(repo)))
    )
    .map(repo => ({ ...repo, displayedDate: latestPrSort ? repo.latest_pr_at : repo.github_created_at }))
    .sort((left, right) => {
      const byName = left.full_name.localeCompare(right.full_name)
      if (sortOrder === 'name') return byName
      if (!left.displayedDate) return right.displayedDate ? 1 : byName
      if (!right.displayedDate) return -1
      const byDate = Date.parse(right.displayedDate) - Date.parse(left.displayedDate)
      return (sortOrder === 'oldest' ? -byDate : byDate) || byName
    })
  const totalPages = Math.max(1, Math.ceil(matchingRepos.length / REPOSITORIES_PER_PAGE))
  const currentPage = Math.min(pageNumber, totalPages)
  const firstIndex = (currentPage - 1) * REPOSITORIES_PER_PAGE
  const repos = matchingRepos.slice(firstIndex, firstIndex + REPOSITORIES_PER_PAGE)

  useEffect(() => {
    setPageNumber(previous => Math.min(previous, totalPages))
  }, [totalPages])

  return <section className="panel table-panel" id="connected-repositories" aria-labelledby="repo-table-title">
    <div className="section-head">
      <div>
        <div className="heading-with-count"><h2 id="repo-table-title">Connected repositories</h2><span className="number-chip">{page.repositories.length}</span></div>
        <p>Manage monitoring and traffic assumptions.</p>
      </div>
      <label className="search-box">
        <Search size={17} /><span className="sr-only">Find a repository</span>
        <input placeholder="Find a repository…" value={search} onChange={event => {
          setSearch(event.target.value)
          setPageNumber(1)
        }} />
      </label>
    </div>
    <div className="table-controls">
      {['all', 'active', 'paused'].map(item => (
        <button type="button" key={item} aria-pressed={filter === item} onClick={() => {
          setFilter(item)
          setPageNumber(1)
        }}>
          {item === 'all' ? 'All repositories' : item === 'active' ? 'Active' : 'Paused / disconnected'}
        </button>
      ))}
      {page.repositories.length > 1 && <div className="repository-sort">
        <span aria-hidden="true">Sort by</span>
        <Select label="Repository sort order" value={sortOrder} onChange={value => {
          setSortOrder(value)
          setPageNumber(1)
        }} options={[
          { value: 'newest', label: 'Newest first' },
          { value: 'latest_pr', label: 'Latest PR' },
          { value: 'oldest', label: 'Oldest first' },
          { value: 'name', label: 'Name A–Z' },
        ]} />
      </div>}
    </div>
    {error && <Notice error>{error.message} <button className="text-button" onClick={() => reset()}>Dismiss</button></Notice>}
    {!repos.length ? <Empty title={page.repositories.length ? 'No matching repositories' : 'No repositories connected'}>
      {page.repositories.length ? 'Adjust the search or status filter.' : <ConnectButton config={config} />}
    </Empty> : <div className="table-scroll"><table>
      <thead><tr><th scope="col">Repository</th><th scope="col">{latestPrSort ? 'Latest PR activity' : 'Created on GitHub'}</th><th scope="col">Status</th><th scope="col">Daily requests</th>
        <th scope="col">PRs scanned</th><th scope="col"><span className="sr-only">History</span></th></tr></thead>
      <tbody>{repos.map(repo => (
        <tr key={repo.id}>
          <td><Link className="repo-cell" to={workspacePath(demo, '/repos/' + repo.id)}><span className="repo-icon"><Box size={17} /></span>
            <span><strong>{shortRepo(repo.full_name)}</strong><small>{repo.full_name}</small></span></Link></td>
          <td className="mono">{repo.displayedDate
            ? <time dateTime={repo.displayedDate} title={new Date(repo.displayedDate).toLocaleString()}>{dateLabel(repo.displayedDate)}</time>
            : <span aria-label={latestPrSort ? 'No recorded PR activity' : 'Creation date unavailable'}>—</span>}</td>
          <td><div className="status-cell">
            {!demo && <button className="switch" type="button" role="switch" aria-checked={active(repo)}
              aria-label={'Monitor ' + shortRepo(repo.full_name)}
              disabled={!repo.installation_available || (isPending && variables?.id === repo.id)}
              onClick={() => void mutateAsync({ id: repo.id, settings: { is_active: !repo.is_active } }).catch(() => undefined)}>
              <span />
            </button>}
            <span>{!repo.installation_available ? 'Disconnected' : repo.is_active ? 'Active' : 'Paused'}</span>
          </div></td>
          <td>{demo ? count(repo.daily_request_estimate) :
            <RequestsEditor repo={repo} save={settings => mutateAsync({ id: repo.id, settings }).then(() => undefined)} />}</td>
          <td className="mono">{count(repo.metrics.scanned)}</td>
          <td><Link className="table-link" to={workspacePath(demo, '/repos/' + repo.id)}>View history</Link></td>
        </tr>
      ))}</tbody>
    </table></div>}
    {totalPages > 1 && <nav className="pagination" aria-label="Repository pagination">
      <span role="status">
        Repositories {count(firstIndex + 1)}–{count(firstIndex + repos.length)} of {count(matchingRepos.length)}
        {' · '}Page {count(currentPage)} of {count(totalPages)}
      </span>
      <div>
        <button className="button secondary" type="button" disabled={currentPage === 1}
          onClick={() => setPageNumber(currentPage - 1)}>Previous</button>
        <button className="button secondary" type="button" disabled={currentPage === totalPages}
          onClick={() => setPageNumber(currentPage + 1)}>Next</button>
      </div>
    </nav>}
  </section>
}

function RecentActivity({ demo }: { demo: boolean }) {
  const activity = useQuery({ queryKey: ['activity', demo], queryFn: dataSource(demo).activity, refetchInterval: demo ? false : 30_000 })
  return <section className="panel activity-panel" aria-labelledby="activity-title">
    <div className="section-head">
      <div><h2 id="activity-title">Recent PR activity</h2><p>Latest scans across repositories</p></div>
      <Link className="text-button" to={workspacePath(demo, '/activity')}>View all <ArrowRight size={14} /></Link>
    </div>
    {activity.isPending ? <div className="panel-loading" role="status">Loading activity…</div> :
      activity.error ? <Notice error>{activity.error.message}</Notice> :
      !activity.data?.length ? <Empty title="No pull requests scanned" /> :
      <div className="activity-list">{activity.data.slice(0, 4).map(row => (
        <Link className="activity-row" to={workspacePath(demo, '/analyses/' + row.id)} key={row.id}>
          <span className="activity-icon"><GitPullRequest size={17} /></span>
          <span className="activity-copy">
            <strong title={row.pr_title}>{row.pr_title || 'Pull request #' + row.pr_number}</strong>
            <small>{shortRepo(row.repository_name)} #{row.pr_number} <span aria-hidden="true">·</span> {relativeTime(row.created_at)}</small>
          </span>
          {Number(row.estimated_monthly_cost_delta) < 0
            ? <span className="pill low">{costDelta(row.estimated_monthly_cost_delta)}</span> : <Risk analysis={row} />}
        </Link>
      ))}</div>}
  </section>
}

export function useRepositories(demo: boolean) {
  return useQuery({ queryKey: ['repos', demo], queryFn: dataSource(demo).repos, refetchInterval: demo ? false : 30_000 })
}

export function Overview({ demo, config, reposOnly = false }: { demo: boolean; config: PublicConfig; reposOnly?: boolean }) {
  const repos = useRepositories(demo)
  const [selected, setSelected] = useState('')
  const [days, setDays] = useState(14)
  const [mode, setMode] = useState<ChartMode>('risk')
  const repository = repos.data?.repositories.find(item => item.id === selected) ?? repos.data?.repositories[0]
  const trend = useQuery({
    queryKey: ['history', demo, repository?.id, { ...initialFilters, days }],
    queryFn: () => dataSource(demo).history(repository!.id, { ...initialFilters, days }),
    enabled: Boolean(repository) && !reposOnly, refetchInterval: demo ? false : 30_000,
  })
  return <>
    <header className="page-head">
      <div><h1>{reposOnly ? 'Repositories' : 'Overview'}</h1>
        <p>{reposOnly ? 'Set up and manage pull request monitoring for your GitHub repositories.'
          : 'Monitor pull request risk, database performance, and projected costs.'}</p></div>
      {!demo && <ConnectButton config={config} />}
    </header>
    {repos.isPending ? <div className="panel panel-loading" role="status">Loading repositories…</div> :
      repos.error || !repos.data ? <Notice error>{repos.error?.message || 'Repository data is unavailable'}</Notice> : <>
        {!reposOnly && <>
          <MetricsCards metrics={repos.data.metrics} comparison={repos.data.comparison} enabled={demo || config.risk_gate_enabled ||
            repos.data.repositories.some(repo => repo.merge_gate_enabled)} />
          <div className="insight-grid">
            <section className="panel trend-panel" aria-labelledby="trend-title">
              <div className="section-head">
                <div><h2 id="trend-title">Risk & cost trends</h2>
                  <p>{mode === 'risk' ? 'Daily average PR risk score' : 'Daily projected monthly cost delta'}</p></div>
                <TrendControls {...{ mode, setMode, days, setDays }} />
              </div>
              {trend.isFetching && !trend.data ? <div className="panel-loading chart" role="status">Loading trend…</div> :
                trend.error ? <Notice error>{trend.error.message}</Notice> : <TrendChart trend={trend.data?.trend || []} mode={mode} />}
              <div className="chart-foot">
                <span><i className={'legend-dot ' + mode} /> {mode === 'risk' ? 'Risk score' : 'Cost delta'}</span>
                {repository && <Select label="Repository for chart" value={repository.id} onChange={setSelected}
                  options={repos.data.repositories.map(repo => ({ value: repo.id, label: shortRepo(repo.full_name) }))} />}
              </div>
            </section>
            <RecentActivity demo={demo} />
          </div>
        </>}
        <RepositoryTable page={repos.data} demo={demo} config={config} />
      </>}
  </>
}
