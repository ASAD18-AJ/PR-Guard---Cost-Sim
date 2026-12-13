import type { Activity, Analysis, AnalysisDetail, History, HistoryFilter, Language, Metrics, RepositoryOverview } from './types'

const numberOfDays = 30
const day = 86_400_000
const startingTime = Date.now()
const dateAt = (days: number, hours = 0) => new Date(startingTime - (days * day + hours * 3_600_000)).toISOString()

const catalog = [
  { id: 'api-gateway', full_name: 'acme-engineering/api-gateway', requests: 24_000, active: true, count: 46 },
  { id: 'web-console', full_name: 'acme-engineering/web-console', requests: 10_000, active: true, count: 32 },
  { id: 'inference-service', full_name: 'acme-engineering/inference-service', requests: 85_000, active: true, count: 38 },
  { id: 'data-pipeline', full_name: 'acme-engineering/data-pipeline', requests: 5_000, active: false, count: 12 },
]

const spotlight = [
  { repo: 0, number: 248, title: 'Batch customer lookups', risk: 87, cost: 0, hours: .25 },
  { repo: 2, number: 147, title: 'Route summaries to GPT-4o mini', risk: 28, cost: -184.60, hours: 2 },
  { repo: 1, number: 91, title: 'Update analytics response schema', risk: 64, cost: 0, hours: 4 },
  { repo: 0, number: 245, title: 'Paginate account activity', risk: 18, cost: -48.20, hours: 7 },
  { repo: 2, number: 145, title: 'Add streaming completion handler', risk: 74, cost: 221.48, hours: 10 },
]

const titles = [
  'Add request validation for billing', 'Tune search result pagination', 'Improve webhook retry handling',
  'Normalize response error payloads', 'Cache repository permissions', 'Update client request types',
  'Add inference fallback', 'Batch data enrichment', 'Move query to the read replica',
  'Tighten product filters', 'Adjust prompt budget', 'Refactor integration routes',
]
const recentRisk = [0, 43, 35, 41, 73, 60, 51, 29, 37, 24, 59, 69, 42, 27]
const makeAnalysis = (repo_id: string, pr_number: number, pr_title: string, risk_score: number, cost: number, created_at: string): Analysis => ({
  id: repo_id + '-' + pr_number, repo_id, pr_number, pr_title, risk_score,
  estimated_monthly_cost_delta: cost.toFixed(2), created_at, status: 'completed', comment_published: true,
  commit_sha: (pr_number * 9737).toString(16) + 'e96544ae7dc04698920970d896b83c364ea3',
})

const highlighted = spotlight.map(item =>
  makeAnalysis(catalog[item.repo].id, item.number, item.title, item.risk, item.cost, dateAt(0, item.hours))
)
const samples = catalog.flatMap((repo, offset) =>
  Array.from({ length: repo.count - highlighted.filter(item => item.repo_id === repo.id).length }, (_, index) => {
    const daysAgo = 1 + index % (numberOfDays - 1)
    const risk = offset === 0 && daysAgo < recentRisk.length
      ? recentRisk[daysAgo] + (index >= numberOfDays ? 7 : 0)
      : 9 + (index * 7 + offset * 17) % 65
    const cost = index % 9 === 0 ? -(45.5 + index * 9.35 + offset * 15) : index % 13 === 0 ? 31.30 + offset * 21 : 0
    return makeAnalysis(repo.id, 82 - index, titles[(index + offset * 2) % titles.length], risk, cost, dateAt(daysAgo))
  })
)
const analyses = [...highlighted, ...samples].sort((a, b) => b.created_at.localeCompare(a.created_at))

function metrics(rows: Analysis[]): Metrics {
  return {
    scanned: rows.length,
    high_risk: rows.filter(row => row.risk_score >= 70).length,
    high_risk_blocked: rows.filter(row => row.risk_score >= 70).length,
    estimated_monthly_cost_saved: (-rows.reduce((sum, row) => sum + Math.min(0, Number(row.estimated_monthly_cost_delta)), 0)).toFixed(2),
    estimated_monthly_cost_increase: rows.reduce((sum, row) => sum + Math.max(0, Number(row.estimated_monthly_cost_delta)), 0).toFixed(2),
  }
}

const repos: RepositoryOverview[] = catalog.map((repo, index) => {
  const rows = analyses.filter(row => row.repo_id === repo.id)
  return {
    id: repo.id, full_name: repo.full_name, is_active: repo.active, installation_available: true,
    daily_request_estimate: repo.requests, metrics: metrics(rows),
    github_created_at: dateAt(45 + index * 38), latest_pr_at: rows[0]?.created_at ?? null, merge_gate_enabled: false,
  }
})

export function demoRepos() {
  const last14Days = startingTime - 14 * day
  const last28Days = startingTime - 28 * day
  return {
    repositories: repos.map(repo => ({ ...repo })),
    metrics: metrics(analyses),
    comparison: {
      current: metrics(analyses.filter(row => Date.parse(row.created_at) >= last14Days)),
      previous: metrics(analyses.filter(row => {
        const time = Date.parse(row.created_at)
        return time >= last28Days && time < last14Days
      })),
    },
  }
}

export function demoActivity(): Activity[] {
  return analyses.slice(0, 5).map(row => ({
    ...row, repository_name: repos.find(repo => repo.id === row.repo_id)?.full_name ?? row.repo_id,
  }))
}

export function demoHistory(id: string, filter: HistoryFilter): History {
  const repository = repos.find(repo => repo.id === id)
  if (!repository) throw new Error('Repository was not found')
  const rows = analyses.filter(row => row.repo_id === id)
  const search = filter.search.trim().toLowerCase().replace(/^#/, '')
  const items = rows.filter(row =>
    (!filter.status || filter.status === row.status) &&
    (!filter.highRisk || row.risk_score >= 70) &&
    (!search || row.pr_title.toLowerCase().includes(search) || String(row.pr_number) === search)
  )
  const groups = new Map<string, Analysis[]>()
  for (const row of rows) {
    if (Date.parse(row.created_at) < startingTime - filter.days * day) continue
    const date = row.created_at.slice(0, 10)
    const group = groups.get(date) || []
    group.push(row)
    groups.set(date, group)
  }
  const trend = [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([date, group]) => ({
    date, risk_score: Math.round(group.reduce((sum, row) => sum + row.risk_score, 0) / group.length),
    cost_delta: group.reduce((sum, row) => sum + Number(row.estimated_monthly_cost_delta), 0).toFixed(2),
  }))
  return {
    repository, items: items.slice((filter.page - 1) * 20, filter.page * 20), total: items.length,
    page: filter.page, page_size: 20, metrics: repository.metrics, trend,
  }
}

const customerDiff = [
  '--- a/app/services/customers.py', '+++ b/app/services/customers.py', '@@ -18,2 +18,6 @@',
  ' async def list_customers(ids, session):',
  '-    return await fetch_customers(ids, session)',
  '+    customers = []',
  '+    for customer_id in ids:',
  '+        customer = await session.get(Customer, customer_id)',
  '+        customers.append(customer)',
  '+    return customers',
].join('\n')

const customerFix = [
  '--- a/app/services/customers.py', '+++ b/app/services/customers.py', '@@ -19,5 +19,3 @@',
  '-    customers = []', '-    for customer_id in ids:', '-        customer = await session.get(Customer, customer_id)',
  '-        customers.append(customer)', '-    return customers',
  '+    result = await session.scalars(select(Customer).where(Customer.id.in_(ids)))',
  '+    by_id = {customer.id: customer for customer in result}',
  '+    return [by_id.get(customer_id) for customer_id in ids]',
].join('\n')

export function demoDetail(id: string): AnalysisDetail {
  const row = analyses.find(item => item.id === id)
  const repository = repos.find(repo => repo.id === row?.repo_id)
  if (!row || !repository) throw new Error('Analysis was not found')
  const customer = id === highlighted[0].id
  const inference = row.repo_id === 'inference-service' && Number(row.estimated_monthly_cost_delta) !== 0
  const saving = Number(row.estimated_monthly_cost_delta) < 0
  const contract = id === highlighted[2].id
  const flags = customer || inference || contract || row.risk_score >= 70
  const path = customer ? 'app/services/customers.py' : inference ? 'src/services/summary.ts' : contract ? 'src/api/analytics.ts' : 'app/api/records.py'
  const category = inference ? 'llm_cost' : contract ? 'breaking_api' : 'sql_n_plus_1'
  const explanation = customer ? 'The database lookup runs once per customer. Batch fetching preserves response order while keeping query count constant.'
    : inference ? 'The model invocation changes the projected cost per request. Confirm the token budget against expected traffic.'
    : contract ? 'The new response schema makes period mandatory. Existing consumers may rely on responses without that field.'
    : 'The endpoint can read an unbounded result set. Apply an explicit page size.'
  const patch = customer ? customerDiff : [
    '--- a/' + path, '+++ b/' + path, '@@ -1 +1 @@',
    inference ? '-return client.responses.create({ model: "' + (saving ? 'gpt-4o' : 'gpt-4o-mini') + '", input });'
      : contract ? '-period: z.string().optional(),' : '-return await records(session, limit=100)',
    inference ? '+return client.responses.create({ model: "' + (saving ? 'gpt-4o-mini' : 'gpt-4o') + '", input });'
      : contract ? '+period: z.string(),' : '+return await records(session)',
  ].join('\n')
  return {
    ...row, repository,
    summary_markdown: flags ? explanation : 'No regressions matched the configured scanners.',
    flagged_diff: flags ? patch : '',
    test_generation_unavailable_reason: flags ? null : 'Test generation needs a flagged code change with an available diff.',
    findings: flags ? [{
      id: id + '-finding', category, file_path: path, line_number: customer ? 21 : 1,
      severity: row.risk_score >= 70 ? 'high' : Number(row.estimated_monthly_cost_delta) < 0 ? 'low' : 'medium',
      explanation, suggested_fix_diff: customer ? customerFix : '',
    }] : [],
  }
}

export function demoTests(id: string, language: Language) {
  const review = demoDetail(id)
  const finding = review.findings[0]
  if (!finding) return ''
  if (language === 'jest') return [
    "import { jest } from '@jest/globals';", '', 'test("batch lookup preserves request order", async () => {',
    '  const fetchBatch = jest.fn(async () => [{ id: 1 }, { id: 2 }]);',
    '  const requested = [2, 1, 2];', '  const rows = await fetchBatch();',
    '  const byId = new Map(rows.map(row => [row.id, row]));',
    '  expect(requested.map(id => byId.get(id)?.id)).toEqual(requested);',
    '  expect(fetchBatch).toHaveBeenCalledTimes(1);', '});',
  ].join('\n')
  return [
    'from types import SimpleNamespace', 'from unittest.mock import AsyncMock', '',
    'import pytest', '', 'from app.services.customers import list_customers', '',
    '@pytest.mark.asyncio', 'async def test_batch_lookup_keeps_order_and_duplicates():',
    '    result = [SimpleNamespace(id=1), SimpleNamespace(id=2)]',
    '    session = SimpleNamespace(scalars=AsyncMock(return_value=result))',
    '    customers = await list_customers([2, 1, 2], session)',
    '    assert [customer.id for customer in customers] == [2, 1, 2]',
    '    session.scalars.assert_awaited_once()', '',
  ].join('\n')
}
