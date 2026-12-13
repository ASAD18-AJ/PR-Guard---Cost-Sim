import { lazy, Suspense, type ReactNode } from 'react'
import { Activity, ArrowDownRight, ArrowUpRight, ChevronDown, CircleAlert, GitPullRequest, Layers3, TrendingDown } from 'lucide-react'
import { count, currency, riskBand } from './format'
import type { Analysis, Metrics, RepositoryPage, TrendPoint } from './types'

export function Brand({ compact = false }: { compact?: boolean }) {
  return <div className="brand">
    <span className="brand-icon"><svg viewBox="0 0 28 28" width="23" height="23" fill="none" aria-hidden="true">
      <path d="M14 2.8 23 6v6.7c0 5.1-3.5 9.4-9 12.2-5.5-2.8-9-7.1-9-12.2V6L14 2.8Z"
        stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" />
      <path d="M9.4 10.6h3.4m3.1 5.3h3.6m-1.8-1.8v3.6" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
    </svg></span>
    <div><strong>PR-Guard</strong>{!compact && <span>&amp; Cost-Sim</span>}</div>
  </div>
}

export function Notice({ children, error = false }: { children: ReactNode; error?: boolean }) {
  return <div className={error ? 'notice error' : 'notice'} role={error ? 'alert' : 'status'}>
    <CircleAlert size={17} /> <span>{children}</span>
  </div>
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return <div className="empty">
    <div className="empty-icon"><Layers3 size={22} /></div>
    <strong>{title}</strong>
    {children && <div>{children}</div>}
  </div>
}

export function Risk({ analysis }: { analysis: Pick<Analysis, 'status' | 'risk_score'> }) {
  if (analysis.status !== 'completed') return <span className={'pill ' + analysis.status}>{analysis.status}</span>
  return <span className={'pill ' + riskBand(analysis.risk_score)} title={riskBand(analysis.risk_score) + ' risk'}>
    <i /> {analysis.risk_score}
  </span>
}

export function MetricsCards({ metrics, enabled, comparison }: {
  metrics: Metrics; enabled: boolean; comparison?: RepositoryPage['comparison']
}) {
  const stats = [
    { field: 'scanned', title: 'PRs scanned', value: count(metrics.scanned), note: 'Unique pull requests analyzed', icon: GitPullRequest, tone: 'mint' },
    { field: 'high_risk_blocked', title: 'High-risk PRs blocked', value: count(metrics.high_risk_blocked), note: enabled ? 'GitHub risk gate failures' : count(metrics.high_risk) + ' flagged high risk · gate off', icon: Activity, tone: 'amber' },
    { field: 'estimated_monthly_cost_saved', title: 'Estimated monthly savings', value: currency(metrics.estimated_monthly_cost_saved), note: 'Projected savings at current traffic', icon: TrendingDown, tone: 'violet' },
  ] as const
  return <div className="metrics-grid">
    {stats.map(({ field, title, value, note, icon: Icon, tone }) => (
      <article className="panel metric" key={title}>
        <div className="metric-head"><span>{title}</span><span className={'metric-icon ' + tone}><Icon size={18} /></span></div>
        <div className="metric-value">{value}</div>
        <div className="metric-footer">
          {comparison && <MetricChange current={Number(comparison.current[field])} previous={Number(comparison.previous[field])}
            dollars={field === 'estimated_monthly_cost_saved'} />}
          <span className="metric-note">{note}</span>
        </div>
      </article>
    ))}
  </div>
}

function MetricChange({ current, previous, dollars }: { current: number; previous: number; dollars: boolean }) {
  const delta = current - previous
  const Arrow = delta > 0 ? ArrowUpRight : ArrowDownRight
  let value = 'No change'
  if (delta !== 0) {
    value = previous > 0
      ? new Intl.NumberFormat('en-US', { style: 'percent', signDisplay: 'always', maximumFractionDigits: 1 }).format(delta / previous)
      : dollars ? currency(delta, { signDisplay: 'always' }) : '+' + count(delta)
  }
  return <span className={'metric-delta' + (delta > 0 ? ' positive' : delta < 0 ? ' negative' : '')}
    title="Compares activity in the last 14 days with the preceding 14 days">
    {delta !== 0 && <Arrow size={13} />}{value}<span>vs prior 14d</span>
  </span>
}

export type ChartMode = 'risk' | 'cost'
const TrendGraph = lazy(() => import('./TrendGraph'))

export function TrendChart({ trend, mode }: { trend: TrendPoint[]; mode: ChartMode }) {
  if (!trend.length) return <Empty title="No analyses in this period">New PR scans will appear here.</Empty>
  return <Suspense fallback={<div className="chart panel-loading" role="status">Loading chart…</div>}>
    <TrendGraph trend={trend} mode={mode} />
  </Suspense>
}

export function Select({ label, value, onChange, options, disabled = false }: {
  label: string
  value: string
  onChange: (value: string) => void
  options: { value: string; label: string }[]
  disabled?: boolean
}) {
  return <label className="select-wrap">
    <span className="sr-only">{label}</span>
    <select value={value} disabled={disabled} onChange={event => onChange(event.target.value)}>
      {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select>
    <ChevronDown size={15} />
  </label>
}

export function TrendControls({ mode, setMode, days, setDays }: {
  mode: ChartMode; setMode: (mode: ChartMode) => void; days: number; setDays: (days: number) => void
}) {
  return <div className="trend-controls">
    <div className="segments" aria-label="Chart metric">
      <button type="button" aria-pressed={mode === 'risk'} onClick={() => setMode('risk')}>Risk</button>
      <button type="button" aria-pressed={mode === 'cost'} onClick={() => setMode('cost')}>Cost</button>
    </div>
    <Select label="Trend period" value={String(days)} onChange={value => setDays(Number(value))}
      options={[14, 30, 90].map(value => ({ value: String(value), label: value + ' days' }))} />
  </div>
}
