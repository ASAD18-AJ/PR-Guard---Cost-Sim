export type Status = 'pending' | 'completed' | 'failed'
export type Severity = 'low' | 'medium' | 'high'
export type Category = 'sql_n_plus_1' | 'llm_cost' | 'breaking_api' | 'security'
export type Language = 'pytest' | 'jest'

export interface Viewer {
  id: string
  username: string
  avatar_url: string | null
  plan_tier: 'free' | 'pro'
}

export interface PublicConfig {
  oauth_enabled: boolean
  oauth_login_url?: string
  install_url: string | null
  ai_enabled: boolean
  risk_gate_enabled: boolean
}

export interface Metrics {
  scanned: number
  high_risk: number
  high_risk_blocked: number
  estimated_monthly_cost_saved: string
  estimated_monthly_cost_increase: string
}

export interface Repository {
  id: string
  full_name: string
  is_active: boolean
  installation_available: boolean
  daily_request_estimate: number
  github_created_at: string | null
  merge_gate_enabled: boolean
}

export type RepositoryOverview = Repository & { metrics: Metrics; latest_pr_at: string | null }
export type Settings = Partial<Pick<Repository, 'is_active' | 'daily_request_estimate' | 'merge_gate_enabled'>>
export type OnboardingRepository = Pick<Repository, 'id' | 'is_active' | 'daily_request_estimate'>

export interface RepositoryPage {
  repositories: RepositoryOverview[]
  metrics: Metrics
  comparison?: { current: Metrics; previous: Metrics }
}

export interface Analysis {
  id: string
  repo_id: string
  pr_number: number
  pr_title: string
  commit_sha: string
  risk_score: number
  status: Status
  estimated_monthly_cost_delta: string
  comment_published: boolean
  created_at: string
}

export interface Activity extends Analysis {
  repository_name: string
}

export interface Finding {
  id: string
  category: Category
  severity: Severity
  file_path: string
  line_number: number | null
  explanation: string
  suggested_fix_diff: string
}

export interface AnalysisDetail extends Analysis {
  repository: Repository
  summary_markdown: string
  flagged_diff: string
  findings: Finding[]
  test_generation_unavailable_reason: string | null
}

export interface TrendPoint {
  date: string
  risk_score: number
  cost_delta: string
}

export interface History {
  repository: Repository
  items: Analysis[]
  total: number
  page: number
  page_size: number
  metrics: Metrics
  trend: TrendPoint[]
}

export interface HistoryFilter {
  page: number
  search: string
  status: Status | ''
  highRisk: boolean
  days: number
}

export const initialFilters: HistoryFilter = { page: 1, search: '', status: '', highRisk: false, days: 14 }
