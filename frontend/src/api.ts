import { demoActivity, demoDetail, demoHistory, demoRepos, demoTests } from './demo'
import type { Activity, AnalysisDetail, History, HistoryFilter, Language, OnboardingRepository, PublicConfig, Repository, RepositoryPage, Settings, Viewer } from './types'

const root = '/api/v1'

export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message) }
}

async function check(response: Response) {
  if (response.ok) return response
  const body = await response.json().catch(() => null)
  const description = typeof body?.detail === 'string' ? body.detail : 'Request failed (' + response.status + ')'
  throw new ApiError(response.status, description)
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await check(await fetch(root + path, init))
  return response.status === 204 ? undefined as T : response.json()
}

const json = (method: string, data?: unknown) => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: data === undefined ? undefined : JSON.stringify(data),
})

export const noConfig: PublicConfig = {
  oauth_enabled: false, install_url: null, ai_enabled: false, risk_gate_enabled: false,
}

export function githubLoginUrl(config?: PublicConfig) {
  return config?.oauth_login_url || root + '/auth/github/login'
}

export const auth = {
  config: () => request<PublicConfig>('/auth/config'),
  viewer: () => request<Viewer | null>('/auth/session'),
  logout: () => request<void>('/auth/logout', { method: 'POST' }),
  sync: () => request<{ connected: number }>('/auth/github/sync', { method: 'POST' }),
  configure: (repositories: OnboardingRepository[]) => request<void>('/repos/onboarding', json('POST', repositories)),
}

export function dataSource(demo: boolean) {
  return {
    repos: async () => demo ? demoRepos() : request<RepositoryPage>('/repos'),
    activity: async () => demo ? demoActivity() : request<Activity[]>('/repos/activity'),
    settings: async (id: string, settings: Settings) => {
      if (demo) throw new Error('The demo workspace is read-only')
      return request<Repository>('/repos/' + id + '/settings', json('PATCH', settings))
    },
    history: async (repo: string, filter: HistoryFilter) => {
      if (demo) return demoHistory(repo, filter)
      const query = new URLSearchParams({
        page: String(filter.page), search: filter.search, high_risk: String(filter.highRisk), days: String(filter.days),
      })
      if (filter.status) query.set('status', filter.status)
      return request<History>('/repos/' + repo + '/analyses?' + query)
    },
    detail: async (id: string) => demo ? demoDetail(id) : request<AnalysisDetail>('/analyses/' + id),
  }
}

export async function generateTests(
  id: string, language: Language, demo: boolean, update: (text: string) => void, signal: AbortSignal,
) {
  if (demo) {
    for (const line of demoTests(id, language).split('\n')) {
      await new Promise(resolve => setTimeout(resolve, 55))
      signal.throwIfAborted()
      update(line + '\n')
    }
    return
  }
  const response = await check(await fetch(root + '/analyses/' + id + '/generate-tests', {
    ...json('POST', { language }), signal,
  }))
  const reader = response.body?.getReader()
  if (!reader) throw new Error('The browser could not open the test stream')
  const decoder = new TextDecoder()
  let buffer = ''
  let finished = false
  try {
    while (!finished) {
      const { done, value } = await reader.read()
      buffer += decoder.decode(value, { stream: !done }).replace(/\r/g, '')
      const messages = buffer.split('\n\n')
      buffer = messages.pop() || ''
      for (const message of messages) {
        const lines = message.split('\n')
        const event = lines.find(line => line.startsWith('event:'))?.slice(6).trim()
        const payload = lines.filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n')
        if (!payload) continue
        const data = JSON.parse(payload)
        if (event === 'token' && typeof data.text === 'string') update(data.text)
        if (event === 'error') throw new Error(data.message || 'Generation failed')
        if (event === 'done') finished = true
      }
      if (done && !finished) throw new Error('The test stream closed before completion')
    }
  } finally {
    await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}
