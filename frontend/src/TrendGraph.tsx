import { useId } from 'react'
import { Area, CartesianGrid, ComposedChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis, type TooltipContentProps } from 'recharts'
import type { ChartMode } from './components'
import { currency, dayLabel } from './format'
import type { TrendPoint } from './types'

function TrendTooltip({ active, payload, label, risk }: TooltipContentProps & { risk: boolean }) {
  const value = payload?.[0]?.value
  if (!active || typeof value !== 'number') return null
  return <div className="chart-tooltip">
    <span>{typeof label === 'string' ? dayLabel(label) : label}</span>
    <div><i className={'legend-dot ' + (risk ? 'risk' : 'cost')} />{risk ? 'Average risk' : 'Monthly delta'}
      <strong>{risk ? value + ' / 100' : currency(value, { signDisplay: 'exceptZero' })}</strong></div>
  </div>
}

export default function TrendGraph({ trend, mode }: { trend: TrendPoint[]; mode: ChartMode }) {
  const gradientId = useId().replace(/[^a-z0-9-]/gi, '')
  const risk = mode === 'risk'
  const data = trend.map(point => ({ date: point.date, risk: point.risk_score, cost: Number(point.cost_delta) }))
  return <div className="chart" aria-label={risk ? 'Daily average PR risk score' : 'Daily projected cost change'} role="region">
    <ResponsiveContainer width="100%" height="100%" minWidth={0} initialDimension={{ width: 480, height: 252 }}>
      <ComposedChart data={data} margin={{ top: 9, right: 14, bottom: 2, left: -10 }}>
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={risk ? 'var(--chart-risk)' : 'var(--chart-cost)'} stopOpacity={.24} />
            <stop offset="100%" stopColor="var(--chart-cost)" stopOpacity={.015} />
          </linearGradient>
        </defs>
        <CartesianGrid vertical={false} stroke="var(--line-faint)" strokeDasharray="3 5" />
        <XAxis dataKey="date" tickFormatter={dayLabel} tickLine={false} axisLine={false}
          tickMargin={12} minTickGap={24} tick={{ fill: 'var(--muted)', fontSize: 12 }} />
        <YAxis domain={risk ? [0, 100] : [(min: number) => Math.min(0, min), (max: number) => Math.max(0, max)]}
          ticks={risk ? [0, 25, 50, 75, 100] : undefined}
          tickFormatter={value => risk ? String(value) : currency(value, { maximumFractionDigits: 0, notation: 'compact' })}
          tickLine={false} axisLine={false} tickMargin={6} width={risk ? 44 : 65}
          tick={{ fill: 'var(--muted)', fontSize: 12 }} />
        <Tooltip content={props => <TrendTooltip {...props} risk={risk} />}
          cursor={{ stroke: 'var(--line)', strokeDasharray: '4 4' }} />
        {!risk && <ReferenceLine y={0} stroke="var(--line)" />}
        <Area type="monotone" dataKey={risk ? 'risk' : 'cost'} stroke={risk ? 'var(--chart-risk)' : 'var(--chart-cost)'} strokeWidth={2}
          fill={'url(#' + gradientId + ')'} baseValue={0} isAnimationActive={false}
          dot={data.length === 1} activeDot={{ r: 5, stroke: 'var(--panel)', strokeWidth: 2 }} />
      </ComposedChart>
    </ResponsiveContainer>
  </div>
}
