import { useState, type FormEvent } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, ArrowRight, Github, LogOut, RefreshCw, SlidersHorizontal } from 'lucide-react'
import { Link, useNavigate } from 'react-router-dom'
import { ApiError, auth } from './api'
import { Brand, Notice } from './components'
import { useRepositories } from './Overview'
import type { PublicConfig, Viewer } from './types'

type Draft = { active: boolean; traffic: string }

export function Onboarding({ user, config, signOut, signingOut, logoutError }: {
  user: Viewer; config: PublicConfig; signOut: () => void; signingOut: boolean; logoutError?: string
}) {
  const repositories = useRepositories(false)
  const [draft, setDraft] = useState<Record<string, Draft>>({})
  const client = useQueryClient()
  const navigate = useNavigate()
  const sync = useMutation({
    mutationFn: auth.sync,
    onSuccess: () => client.invalidateQueries({ queryKey: ['repos', false] }),
  })
  const save = useMutation({
    mutationFn: auth.configure,
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ['repos', false] })
      void navigate('/dashboard')
    },
  })
  const available = (repositories.data?.repositories ?? []).filter(repo => repo.installation_available)
  const settingsFor = (repo: typeof available[number]): Draft => draft[repo.id] ?? {
    active: repo.is_active, traffic: String(repo.daily_request_estimate),
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    save.mutate(available.map(repo => {
      const settings = settingsFor(repo)
      return { id: repo.id, is_active: settings.active, daily_request_estimate: Number(settings.traffic) }
    }))
  }

  return <div className="welcome onboarding">
    <header className="welcome-nav">
      <Link to="/" aria-label="PR-Guard home"><Brand compact /></Link>
      <div>
        {user.avatar_url && <img className="workspace-icon" src={user.avatar_url} alt="" />}
        <strong>@{user.username}</strong>
        <button className="button secondary" type="button" disabled={signingOut} onClick={signOut}><LogOut size={15} /> Sign Out</button>
      </div>
    </header>
    <main>
      {Boolean(available.length) && <Link className="text-button onboarding-back" to="/dashboard"><ArrowLeft size={15} /> Dashboard</Link>}
      <h1>Connect your repositories</h1>
      <p>Set up PR reviews for the repositories you want to monitor.</p>
      {logoutError && <Notice error>{logoutError}</Notice>}
      <section className="panel setup-step" aria-labelledby="install-title">
        <div className="setup-heading"><span className="feature-icon"><Github size={19} /></span><div>
          <h2 id="install-title">Step 1 · Install the GitHub App</h2>
          <p>Install PR-Guard on your selected GitHub repositories, then sync them here.</p>
        </div></div>
        <div className="welcome-actions">
          {config.install_url && <a className="button primary" href={config.install_url} target="_blank" rel="noreferrer">
            <Github size={18} /> Install the PR Guard GitHub App</a>}
          <button className="button secondary" type="button" disabled={sync.isPending || save.isPending} onClick={() => sync.mutate()}>
            <RefreshCw size={17} /> {sync.isPending ? 'Syncing…' : 'Refresh / Sync Repositories'}
          </button>
        </div>
        {sync.isSuccess && <p className="setup-status" role="status">{available.length} repositories available.</p>}
        {sync.error && <Notice error>{sync.error.message}{sync.error instanceof ApiError && sync.error.status === 409 &&
          <> <a className="text-button" href="/api/v1/auth/github/setup">Continue with GitHub</a></>}</Notice>}
      </section>
      <form className="panel setup-step" onSubmit={submit} aria-labelledby="configure-title">
        <div className="setup-heading"><span className="feature-icon"><SlidersHorizontal size={19} /></span><div>
          <h2 id="configure-title">Step 2 · Choose monitoring and daily traffic</h2>
          <p>Enable monitoring for each repository and enter its expected daily requests for cost estimates.</p>
        </div></div>
        {repositories.error && <Notice error>{repositories.error.message}</Notice>}
        {repositories.isPending && <p role="status">Loading repositories…</p>}
        {!repositories.isPending && !repositories.error && !available.length && <p className="setup-status">Install and sync to load your repositories.</p>}
        {Boolean(available.length) && <div className="setup-repos">
          {available.map(repo => {
            const settings = settingsFor(repo)
            return <div className="setup-repo" key={repo.id}>
              <label><input type="checkbox" checked={settings.active} onChange={event =>
                setDraft(previous => ({ ...previous, [repo.id]: { ...settings, active: event.target.checked } }))
              } /> <span>{repo.full_name}</span></label>
              <input aria-label={'Daily requests for ' + repo.full_name} type="number" min="0" max="10000000" step="1" required
                value={settings.traffic} onChange={event =>
                  setDraft(previous => ({ ...previous, [repo.id]: { ...settings, traffic: event.target.value } }))
                } />
            </div>
          })}
        </div>}
        {save.error && <Notice error>{save.error.message}</Notice>}
        <button className="button primary" type="submit" disabled={!available.length || save.isPending || sync.isPending}>
          {save.isPending ? 'Saving…' : 'Go to Dashboard'} <ArrowRight size={16} />
        </button>
      </form>
    </main>
  </div>
}
