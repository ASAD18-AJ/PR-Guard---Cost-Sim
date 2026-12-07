import { useId } from 'react'
import { Area, Bar, CartesianGrid, ComposedChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import type { ChartMode } from './components'
import { currency, dayLabel } from './format'
import type { TrendPoint } from './types'

export default function TrendGraph({ trend, mode }: { trend: TrendPoint[]; mode: ChartMode }) {
  const gradientId = useId().replace(/[^a-z0-9-]/gi, '')
  const risk = mode === 'risk'
  const data = trend.map(point => ({ date: point.date, risk: point.risk_score, cost: Number(point.cost_delta) }))
  return <div className="chart" aria-label={risk ? 'Daily average PR risk score' : 'Daily projected cost change'} role="region">
    <ResponsiveContainer width="100%" height="100%" minWidth={0}>
      <ComposedChart data={data} margin={{ top: 7, right: 12, bottom: 2, left: -13 }}>
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--accent)" stopOpacity={.28} />
            <stop offset="100%" stopColor="var(--accent)" stopOpacity={.015} />
          </linearGradient>
        </defs>
        <CartesianGrid vertical={false} stroke="var(--line)" strokeDasharray="4 5" />
        <XAxis dataKey="date" tickFormatter={dayLabel} tickLine={false} axisLine={false}
          tickMargin={12} minTickGap={24} tick={{ fill: 'var(--muted)', fontSize: 12 }} />
        <YAxis domain={risk ? [0, 100] : ['auto', 'auto']} ticks={risk ? [0, 25, 50, 75, 100] : undefined}
          tickFormatter={value => risk ? String(value) : currency(value, { maximumFractionDigits: 0, notation: 'compact' })}
          tickLine={false} axisLine={false} tickMargin={6} width={risk ? 44 : 65}
          tick={{ fill: 'var(--muted)', fontSize: 12 }} />
        <Tooltip labelFormatter={label => typeof label === 'string' ? dayLabel(label) : label} formatter={value =>
          [risk ? Number(value) + ' / 100' : currency(Number(value), { signDisplay: 'exceptZero' }), risk ? 'Average risk' : 'Monthly delta']}
          contentStyle={{ background: 'var(--panel)', border: '1px solid var(--line)', borderRadius: 10, color: 'var(--text)' }}
          labelStyle={{ color: 'var(--muted)' }} cursor={{ stroke: 'var(--line)', fill: 'var(--line-faint)' }}
          itemStyle={{ color: 'var(--text)' }}
        />
        {risk
          ? <Area type="monotone" dataKey="risk" stroke="var(--accent)" strokeWidth={2.5}
              fill={'url(#' + gradientId + ')'} isAnimationActive={false}
              dot={data.length === 1} activeDot={{ r: 5, stroke: 'var(--panel)', strokeWidth: 2 }} />
          : <Bar dataKey="cost" fill="var(--violet)" maxBarSize={22} radius={[3, 3, 3, 3]} isAnimationActive={false} />}
        {!risk && <ReferenceLine y={0} stroke="var(--muted)" />}
      </ComposedChart>
    </ResponsiveContainer>
  </div>
}
