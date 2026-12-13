import { useEffect, useState } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Filter, GitPullRequest, Search } from 'lucide-react'
import { Link, Navigate, useParams } from 'react-router-dom'
import { dataSource } from './api'
import { Empty, MetricsCards, Notice, Risk, Select, TrendChart, TrendControls, type ChartMode } from './components'
import { costDelta, count, dayLabel } from './format'
import { workspacePath } from './navigation'
import { useRepositories } from './Overview'
import { initialFilters, type PublicConfig, type Status } from './types'

function RepositoryHistory({ repoId, demo, config }: { repoId: string; demo: boolean; config: PublicConfig }) {
  const [filter, setFilter] = useState(initialFilters)
  const [search, setSearch] = useState('')
  const [mode, setMode] = useState<ChartMode>('risk')
  const client = useQueryClient()
  const gate = useMutation({
    mutationFn: (enabled: boolean) => dataSource(demo).settings(repoId, { merge_gate_enabled: enabled }),
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: ['history', demo, repoId] }),
        client.invalidateQueries({ queryKey: ['repos', demo] }),
      ])
    },
  })
  const query = useQuery({
    queryKey: ['history', demo, repoId, filter],
    queryFn: () => dataSource(demo).history(repoId, filter),
    placeholderData: keepPreviousData, refetchInterval: demo ? false : 30_000,
  })
  useEffect(() => {
    const timeout = setTimeout(() => setFilter(previous =>
      previous.search === search ? previous : { ...previous, search, page: 1 }
    ), 220)
    return () => clearTimeout(timeout)
  }, [search])

  if (query.isPending) return <div className="panel panel-loading" role="status">Loading PR history…</div>
  if (query.error || !query.data) return <Notice error>{query.error?.message || 'Repository history is unavailable'}</Notice>
  const data = query.data
  const pages = Math.max(1, Math.ceil(data.total / data.page_size))
  return <>
    <header className="page-head">
      <div><Link className="breadcrumb" to={workspacePath(demo, '/repositories')}>Repositories</Link>
        <h1>{data.repository.full_name}</h1><p>Risk scores and estimated monthly cost changes by pull request.</p></div>
      {!demo && <a className="button secondary" href={'https://github.com/' + data.repository.full_name}
        target="_blank" rel="noreferrer">View on GitHub</a>}
    </header>
    {!demo && <section className="panel merge-gate">
      <div><h2>Merge Gate</h2><p>Request changes on GitHub when a PR scores 70 or higher.</p></div>
      <button className="switch" type="button" role="switch" aria-label="Merge Gate"
        aria-checked={data.repository.merge_gate_enabled}
        disabled={gate.isPending || !data.repository.installation_available}
        onClick={() => gate.mutate(!data.repository.merge_gate_enabled)}><span /></button>
      {gate.error && <Notice error>{gate.error.message}</Notice>}
    </section>}
    <MetricsCards metrics={data.metrics} enabled={demo || config.risk_gate_enabled || data.repository.merge_gate_enabled} />
    <section className="panel trend-panel wide-chart" aria-labelledby="history-trend-title">
      <div className="section-head">
        <div><h2 id="history-trend-title">Risk & cost trends</h2>
          <p>{mode === 'risk' ? 'Daily average risk score' : 'Daily sum of projected monthly cost deltas'}</p></div>
        <TrendControls mode={mode} setMode={setMode} days={filter.days}
          setDays={days => setFilter(previous => ({ ...previous, days }))} />
      </div>
      <TrendChart trend={data.trend} mode={mode} />
    </section>
    <section className="panel table-panel history-panel" aria-labelledby="pr-table-title">
      <div className="section-head">
        <div className="heading-with-count"><h2 id="pr-table-title">Pull request history</h2><span className="number-chip">{data.total}</span></div>
        <div className="table-filters">
          <label className="search-box"><Search size={17} /><span className="sr-only">Search pull requests</span>
            <input value={search} placeholder="Search pull requests…" onChange={event => setSearch(event.target.value)} /></label>
          <Select label="Analysis status" value={filter.status} onChange={status =>
            setFilter(previous => ({ ...previous, status: status as Status | '', page: 1 }))}
            options={[
              { value: '', label: 'All statuses' }, { value: 'completed', label: 'Completed' },
              { value: 'pending', label: 'Pending' }, { value: 'failed', label: 'Failed' },
            ]} />
          <button className="button secondary risk-filter" type="button" aria-pressed={filter.highRisk}
            onClick={() => setFilter(previous => ({ ...previous, highRisk: !previous.highRisk, page: 1 }))}>
            <Filter size={15} /> High risk
          </button>
        </div>
      </div>
      {!data.items.length ? <Empty title={data.total ? 'No results on this page' : 'No matching pull requests'}>
        Scan a pull request or adjust the filters.
      </Empty> : <div className="table-scroll"><table>
        <thead><tr><th scope="col">Pull request</th><th scope="col">Risk score</th>
          <th scope="col">Monthly cost delta</th><th scope="col">Commit</th><th scope="col">Scanned</th></tr></thead>
        <tbody>{data.items.map(analysis => <tr key={analysis.id}>
          <td><Link className="repo-cell" to={workspacePath(demo, '/analyses/' + analysis.id)}>
            <span className="repo-icon"><GitPullRequest size={17} /></span>
            <span><strong>{analysis.pr_title || 'Pull request'}</strong><small>#{analysis.pr_number}</small></span>
          </Link></td>
          <td><Risk analysis={analysis} /></td>
          <td className={'mono ' + (Number(analysis.estimated_monthly_cost_delta) < 0 ? 'good-text' : '')}>
            {analysis.status === 'completed' ? costDelta(analysis.estimated_monthly_cost_delta) : '—'}
          </td>
          <td><code className="commit">{analysis.commit_sha.slice(0, 7)}</code></td>
          <td><time dateTime={analysis.created_at}>{dayLabel(analysis.created_at)}</time></td>
        </tr>)}</tbody>
      </table></div>}
      {pages > 1 && <div className="pagination">
        <span>{count(data.total)} revisions · Page {data.page} of {pages}</span>
        <div>
          <button className="button secondary" type="button" disabled={filter.page <= 1 || query.isPlaceholderData}
            onClick={() => setFilter(previous => ({ ...previous, page: previous.page - 1 }))}>Previous</button>
          <button className="button secondary" type="button" disabled={filter.page >= pages || query.isPlaceholderData}
            onClick={() => setFilter(previous => ({ ...previous, page: previous.page + 1 }))}>Next</button>
        </div>
      </div>}
    </section>
  </>
}

export function HistoryRoute({ demo, config }: { demo: boolean; config: PublicConfig }) {
  const { repoId } = useParams()
  return repoId ? <RepositoryHistory key={repoId} repoId={repoId} demo={demo} config={config} /> : <Navigate to={workspacePath(demo)} replace />
}

export function ActivityRoute({ demo }: { demo: boolean }) {
  const repos = useRepositories(demo)
  const activity = useQuery({
    queryKey: ['activity', demo], queryFn: dataSource(demo).activity, refetchInterval: demo ? false : 30_000,
  })
  const [selected, setSelected] = useState('')
  const rows = (activity.data || []).filter(row => !selected || row.repo_id === selected)
  return <>
    <header className="page-head"><div><h1>PR activity</h1><p>Recent scans across connected repositories.</p></div></header>
    {activity.isPending ? <div className="panel panel-loading" role="status">Loading PR activity…</div> :
      activity.error ? <Notice error>{activity.error.message}</Notice> :
      <section className="panel table-panel" aria-labelledby="latest-scans">
        <div className="section-head">
          <h2 id="latest-scans">Latest scans</h2>
          <Select label="Repository for PR activity" value={selected} onChange={setSelected}
            options={[{ value: '', label: 'All repositories' }, ...(repos.data?.repositories || []).map(repo => ({
              value: repo.id, label: repo.full_name,
            }))]} />
        </div>
        {!rows.length ? <Empty title="No recent scans" /> : <div className="table-scroll"><table>
          <thead><tr><th scope="col">Pull request</th><th scope="col">Repository</th><th scope="col">Risk score</th>
            <th scope="col">Monthly cost delta</th><th scope="col">Scanned</th></tr></thead>
          <tbody>{rows.map(row => <tr key={row.id}>
            <td><Link className="repo-cell" to={workspacePath(demo, '/analyses/' + row.id)}><span className="repo-icon"><GitPullRequest size={17} /></span>
              <span><strong>{row.pr_title || 'Pull request'}</strong><small>#{row.pr_number}</small></span></Link></td>
            <td><Link className="table-link" to={workspacePath(demo, '/repos/' + row.repo_id)}>{row.repository_name}</Link></td>
            <td><Risk analysis={row} /></td>
            <td className="mono">{row.status === 'completed' ? costDelta(row.estimated_monthly_cost_delta) : '—'}</td>
            <td><time dateTime={row.created_at}>{dayLabel(row.created_at)}</time></td>
          </tr>)}</tbody>
        </table></div>}
      </section>}
  </>
}
