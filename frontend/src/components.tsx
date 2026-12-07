import { lazy, Suspense, type ReactNode } from 'react'
import { Activity, ChevronDown, CircleAlert, GitPullRequest, Layers3, ShieldCheck, TrendingDown } from 'lucide-react'
import { count, currency, riskBand } from './format'
import type { Analysis, Metrics, TrendPoint } from './types'

export function Brand() {
  return <div className="brand">
    <span className="brand-icon"><ShieldCheck size={21} strokeWidth={2.2} /></span>
    <div><strong>PR Guard</strong><span>& Cost Sim</span></div>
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

export function MetricsCards({ metrics, enabled }: { metrics: Metrics; enabled: boolean }) {
  const stats = [
    { title: 'Total PRs Scanned', value: count(metrics.scanned), note: 'Unique pull requests analyzed', icon: GitPullRequest, tone: 'mint' },
    { title: 'High-Risk PRs Blocked', value: count(metrics.high_risk_blocked), note: enabled ? 'GitHub risk gate failures' : count(metrics.high_risk) + ' flagged high risk · gate off', icon: Activity, tone: 'amber' },
    { title: 'Est. Monthly Cost Saved', value: currency(metrics.estimated_monthly_cost_saved), note: 'Projected savings at current traffic', icon: TrendingDown, tone: 'violet' },
  ]
  return <div className="metrics-grid">
    {stats.map(({ title, value, note, icon: Icon, tone }) => (
      <article className="panel metric" key={title}>
        <div className="metric-head"><span>{title}</span><span className={'metric-icon ' + tone}><Icon size={18} /></span></div>
        <div className="metric-value">{value}</div>
        <div className="metric-note">{note}</div>
      </article>
    ))}
  </div>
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
