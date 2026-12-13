import { useRef, useState, type KeyboardEvent } from 'react'
import {
  ArrowRight, ArrowUpRight, Braces, Check, ChevronRight, Database, FileCode2, GitCommitHorizontal,
  GitPullRequest, Github, Menu, Orbit, Play, ScanLine, ShieldCheck, Sparkles, Terminal, Zap,
} from 'lucide-react'
import { Link, useLocation } from 'react-router-dom'
import { githubLoginUrl } from './api'
import { Brand, Notice } from './components'
import { DiffViewer } from './Detail'
import type { PublicConfig } from './types'

const scenarios = [
  {
    tone: 'sql', repo: 'acme/api-gateway', pr: 248,
    path: 'app/services/customers.py', line: 21, score: 87, cost: '$0.00', sha: 'a6b4e92',
    title: 'Database lookup inside a loop',
    removed: 'for customer_id in ids:\n    await session.get(Customer, customer_id)',
    added: 'customers = await fetch_customers(ids, session)',
    example: {
      Icon: Database, title: 'A page gets slower',
      situation: 'Loading 100 customers now takes 100 separate database requests.',
      review: 'PR-Guard suggests loading all customers in one database request.',
    },
  },
  {
    tone: 'cost', repo: 'acme/inference', pr: 147,
    path: 'app/services/summaries.py', line: 38, score: 72, cost: '+$420/mo', sha: 'b921df5',
    title: 'A model call now runs for every item',
    removed: 'for row in rows:\n    await summarize(row, model="gpt-4o")',
    added: 'await summarize_batch(rows, model="gpt-4o-mini", max_tokens=256)',
    example: {
      Icon: Zap, title: 'The AI bill goes up',
      situation: 'Summarizing each support message separately could add $420 a month in this example.',
      review: 'PR-Guard suggests summarizing messages together and limiting the length of the AI response.',
    },
  },
  {
    tone: 'contract', repo: 'acme/orders-api', pr: 91,
    path: 'app/schemas/orders.py', line: 12, score: 79, cost: '$0.00', sha: 'c80f3ae',
    title: 'The request contract adds a required field',
    removed: 'currency: str',
    added: 'currency: str = "USD"',
    example: {
      Icon: Braces, title: 'An older mobile app breaks',
      situation: 'An older mobile app can no longer place orders because checkout now requires a currency.',
      review: 'PR-Guard suggests keeping USD as the default so older apps can still place orders.',
    },
  },
]

const steps = [
  { Icon: Github, title: 'Connect GitHub', description: 'Install PR-Guard, select the repositories to monitor, and set expected daily traffic.' },
  { Icon: GitPullRequest, title: 'Open a pull request', description: 'PR-Guard reviews changed lines for query regressions, breaking API contracts, and projected costs.' },
  { Icon: ShieldCheck, title: 'Review and apply', description: 'Read the findings inline, then apply an eligible suggestion using GitHub’s Commit suggestion button.' },
]

function ProductHeader({ signedIn, loginUrl }: { signedIn: boolean; loginUrl: string }) {
  return <header className="product-header">
    <div className="product-wrap product-nav">
      <Link className="product-brand" to="/" aria-label="PR-Guard home"><Brand compact /><span className="release-pill">v1.0</span></Link>
      <nav className="product-links" aria-label="Product">
        <Link to="/#examples">Examples</Link><Link to="/#features">Features</Link><Link to="/#how-it-works">How it works</Link><Link to="/demo">Live Demo</Link>
      </nav>
      <div className="product-actions">
        {signedIn ? <Link className="button primary" to="/dashboard">Dashboard <ArrowUpRight size={15} /></Link> : <>
          <a className="button ghost" href={loginUrl}>Sign in</a>
          <a className="button primary" href={loginUrl}>Get Started <ArrowUpRight size={15} /></a>
        </>}
        <details className="product-mobile-nav">
          <summary className="icon-button" aria-label="Product menu"><Menu size={18} /></summary>
          <nav aria-label="Product menu" onClick={event => { if ((event.target as HTMLElement).closest('a')) event.currentTarget.parentElement?.removeAttribute('open') }}>
            <Link to="/#examples">Examples</Link><Link to="/#features">Features</Link><Link to="/#how-it-works">How it works</Link><Link to="/demo">Live Demo</Link>
          </nav>
        </details>
      </div>
    </div>
  </header>
}

function ReviewPreview() {
  const [selected, setSelected] = useState(0)
  const [committed, setCommitted] = useState<number[]>([])
  const tabsRef = useRef<(HTMLButtonElement | null)[]>([])
  const reviewRef = useRef<HTMLElement>(null)
  const scenario = scenarios[selected]
  const applied = committed.includes(selected)
  const oldLines = scenario.removed.split('\n')
  const newLines = scenario.added.split('\n')
  const diff = [
    '@@ -' + scenario.line + ',' + oldLines.length + ' +' + scenario.line + ',' + newLines.length + ' @@',
    ...oldLines.map(line => '-' + line), ...newLines.map(line => '+' + line),
  ].join('\n')

  function moveBetweenExamples(event: KeyboardEvent<HTMLButtonElement>) {
    const last = scenarios.length - 1
    let next
    switch (event.key) {
      case 'ArrowDown': next = selected === last ? 0 : selected + 1; break
      case 'ArrowUp': next = selected === 0 ? last : selected - 1; break
      case 'Home': next = 0; break
      case 'End': next = last; break
      default: return
    }
    event.preventDefault()
    setSelected(next)
    tabsRef.current[next]?.focus()
  }

  return <section className="homepage-examples" id="examples" aria-labelledby="examples-title">
    <div className="marketing-title">
      <h2 id="examples-title">See what PR-Guard catches</h2>
      <p>A pull request is a proposal to change code. Choose an example to see what PR-Guard would flag on GitHub before it goes live.</p>
    </div>
    <div className="example-layout">
      <div className="example-tabs" role="tablist" aria-label="Code change examples" aria-orientation="vertical">
        {scenarios.map(({ tone, example: { Icon, title, situation } }, index) => <button
          key={tone} type="button" className={'example-tab tone-' + tone}
          id={'example-tab-' + index} role="tab" aria-selected={selected === index} aria-controls="example-review"
          aria-label={title} aria-describedby={'example-description-' + index} tabIndex={selected === index ? 0 : -1}
          ref={element => { tabsRef.current[index] = element }}
          onKeyDown={moveBetweenExamples}
          onClick={event => {
            setSelected(index)
            if (event.detail > 0 && window.matchMedia('(max-width: 820px)').matches) {
              requestAnimationFrame(() => reviewRef.current?.scrollIntoView({ block: 'start' }))
            }
          }}
        >
          <span className="example-icon"><Icon size={19} aria-hidden="true" /></span>
          <span className="example-tab-copy">
            <strong>{title}</strong>
            <span id={'example-description-' + index}>{situation}</span>
          </span>
          <ChevronRight className="example-chevron" aria-hidden="true" size={16} />
        </button>)}
      </div>
      <section className={'review-stage tone-' + scenario.tone} id="example-review" role="tabpanel"
        tabIndex={0} aria-labelledby={'example-tab-' + selected} ref={reviewRef}>
        <div className="review-window">
          <header className="review-window-bar">
            <span className="review-repo"><Github size={17} /><span>{scenario.repo}</span><span className="muted">/</span><GitPullRequest size={15} /><span>#{scenario.pr}</span></span>
            <span className="preview-label"><i /> Interactive preview</span>
          </header>
          <div className="review-thread">
            <div className="review-author"><span className="review-avatar"><ShieldCheck size={17} aria-hidden="true" /></span>
              <strong>@pr-guard-asad[bot]</strong><small>reviewed this pull request</small>
            </div>
            <h3 className="review-title">{scenario.title}</h3>
            <p className="review-explanation">{scenario.example.review}</p>
            <dl className="review-metrics">
              <div><dt>Risk score</dt><dd className="review-risk">{scenario.score}<span> / 100</span></dd></div>
              <div><dt>Estimated monthly cost change</dt><dd className={scenario.tone === 'cost' ? 'review-cost' : ''}>{scenario.cost}</dd></div>
            </dl>
            <div className="review-patch">
              <div className="review-file"><FileCode2 size={15} /><code>{scenario.path}</code></div>
              <DiffViewer diff={diff} label="Example suggestion diff" />
            </div>
            <div className="review-footer">
              <button className={'button ' + (applied ? 'secondary applied-suggestion' : 'suggestion-button')} type="button"
                disabled={applied} onClick={() => setCommitted(previous => [...previous, selected])}>
                {applied ? <Check size={15} /> : <GitCommitHorizontal size={16} />}
                {applied ? 'Suggestion committed' : 'Commit suggestion'}
              </button>
              <span aria-live="polite">{applied ? <>Simulated commit <code>{scenario.sha}</code></> : 'Simulated GitHub action'}</span>
            </div>
          </div>
        </div>
      </section>
    </div>
  </section>
}

function StackStrip() {
  return <div className="stack-strip">
    <p>Built for modern engineering stacks</p>
    <ul aria-label="Supported technologies">
      {[
        { label: 'GitHub', Icon: Github }, { label: 'FastAPI', Icon: Zap },
        { label: 'PostgreSQL', Icon: Database }, { label: 'OpenAI', Icon: Orbit },
      ].map(({ label, Icon }) => <li key={label}><Icon size={20} strokeWidth={1.8} aria-hidden="true" />{label}</li>)}
      <li><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M3 15c4.9 3.6 10.8 4.1 16 1.3m-2-2.3H21l-.7 3.5M6 11l2.5-5 2.5 5M7 9h3" />
      </svg>AWS</li>
    </ul>
  </div>
}

function Features() {
  return <section className="product-wrap marketing-section" id="features" aria-labelledby="features-title">
    <div className="marketing-title"><h2 id="features-title">What PR-Guard checks</h2>
      <p>Catch database slowdowns, costly AI calls, and breaking changes. Turn the findings into tests your team can keep.</p></div>
    <div className="product-bento">
      <article className="panel feature-card feature-sql tone-sql">
        <span className="feature-icon"><ScanLine size={19} /></span>
        <h3>Catch slow database queries</h3><p>Spot queries that repeat once per item and get a fix that fetches the records together.</p>
        <div className="feature-visual feature-code">
          <div><FileCode2 size={14} /> customers.py <span className="pill high">Repeated query</span></div>
          <pre><span className="feature-code-line"><span aria-hidden="true">21</span><code><span className="syntax-keyword">for</span> customer_id <span className="syntax-keyword">in</span> ids:</code></span>
            <span className="feature-code-line feature-code-alert"><span aria-hidden="true">22</span><code>{'    '}<span className="syntax-keyword">await</span> session.get(Customer, customer_id)</code></span></pre>
        </div>
      </article>
      <article className="panel feature-card feature-cost tone-cost">
        <span className="feature-icon"><Zap size={19} /></span>
        <h3>Estimate changes to AI spend</h3><p>See what a new model or extra AI calls could cost at your expected traffic.</p>
        <div className="feature-visual cost-visual">
          <div className="cost-visual-head"><span>Example monthly estimate</span><strong>+$420</strong></div>
          <div className="cost-bars">
            <div><span>Current</span><strong>$132</strong><span className="cost-track" aria-hidden="true"><i /></span></div>
            <div><span>Proposed</span><strong>$552</strong><span className="cost-track" aria-hidden="true"><i /></span></div>
          </div>
        </div>
      </article>
      <article className="panel feature-card feature-contract tone-contract">
        <span className="feature-icon"><Braces size={19} /></span>
        <h3>Keep existing apps working</h3><p>Flag changes to the information your server accepts, such as a newly required field.</p>
        <div className="feature-visual contract-visual">
          <div className="contract-head"><code>POST /v1/orders</code><span className="pill high">Breaking change</span></div>
          <div className="contract-change">
            <code>currency</code><span className="contract-value">Optional</span><ArrowRight size={14} aria-hidden="true" /><strong className="contract-value">Required</strong>
          </div>
        </div>
      </article>
      <article className="panel feature-card feature-tests">
        <span className="feature-icon"><Terminal size={19} /></span>
        <h3>Turn findings into tests</h3><p>Generate Pytest or Jest tests that check whether the same bug comes back.</p>
        <div className="feature-visual feature-code">
          <div><Terminal size={14} /> test_customers.py <span className="pill low">Pytest</span></div>
          <pre><span className="feature-code-line"><span aria-hidden="true">1</span><code><span className="syntax-keyword">async def</span> test_customer_lookup_batches_queries():</code></span>
            <span className="feature-code-line"><span aria-hidden="true">2</span><code>{'    '}<span className="syntax-keyword">assert</span> session.query_count == <span className="syntax-numeric">1</span></code></span></pre>
        </div>
      </article>
    </div>
  </section>
}

function ProductFooter({ installUrl }: { installUrl: string }) {
  return <footer className="product-footer">
    <div className="product-wrap">
      <Link to="/"><Brand compact /></Link>
      <nav aria-label="Footer"><a href={installUrl}>Install GitHub App <ArrowUpRight size={13} /></a>
        <Link to="/demo">Live Demo</Link><Link to="/docs">Documentation</Link></nav>
    </div>
  </footer>
}

export function Landing({ signedIn, config }: { signedIn: boolean; config: PublicConfig }) {
  const { search } = useLocation()
  const issue = new URLSearchParams(search).get('login')
  const loginUrl = githubLoginUrl(config)
  return <div className="product landing">
    <ProductHeader {...{ signedIn, loginUrl }} />
    <main>
      <section className="product-hero">
        <div className="product-wrap">
          <div className="hero-copy">
            <span className="announcement"><Sparkles size={14} /> Autonomous GitHub PR Guardrails &amp; FinOps Engine</span>
            <h1>Ship AI-speed code without production regressions or <span>surprise cloud bills.</span></h1>
            <p>When someone proposes a code change on GitHub, PR-Guard checks whether it could slow down your app, break an existing feature, or increase your AI bill.</p>
            <div className="hero-actions">
              {signedIn ? <Link className="button primary" to="/dashboard">Open dashboard <ArrowRight size={17} /></Link>
                : <a className="button primary" href={loginUrl}><Github size={18} /> Continue with GitHub <ArrowRight size={17} /></a>}
              <Link className="button secondary" to="/demo"><Play size={15} /> Explore Live Sandbox</Link>
            </div>
            {issue && <Notice error>{issue === 'expired' ? 'Your GitHub sign-in expired. Start a new sign-in.' : 'GitHub sign-in could not be completed. Try again.'}</Notice>}
          </div>
          <StackStrip />
          <ReviewPreview />
        </div>
      </section>
      <Features />
      <section className="product-wrap marketing-section steps-section" id="how-it-works" aria-labelledby="steps-title">
        <div className="marketing-title"><h2 id="steps-title">How it works</h2><p>Connect GitHub once and get reviews for the repositories you monitor.</p></div>
        <ol className="product-steps landing-steps">{steps.map(({ Icon, title, description }, index) => <li key={title}>
          <div className="step-top"><span className="feature-icon"><Icon size={19} /></span>
            {index < steps.length - 1 && <span className="step-connector" aria-hidden="true"><ArrowRight size={15} /></span>}
          </div>
          <h3>{title}</h3><p>{description}</p>
        </li>)}</ol>
      </section>
    </main>
    <ProductFooter installUrl={config.install_url ?? (signedIn ? '/onboarding' : loginUrl)} />
  </div>
}

export function Documentation({ signedIn, config }: { signedIn: boolean; config: PublicConfig }) {
  const loginUrl = githubLoginUrl(config)
  return <div className="product">
    <ProductHeader {...{ signedIn, loginUrl }} />
    <main className="product-wrap product-docs">
      <header className="marketing-title"><h1>Documentation</h1><p>Set up automated pull request reviews for your workspace.</p></header>
      <ol className="product-steps">{steps.map(({ Icon, title, description }) => <li key={title}>
        <span className="feature-icon"><Icon size={19} /></span><h3>{title}</h3><p>{description}</p>
      </li>)}</ol>
      <section className="panel docs-note"><h2>Read a PR review</h2>
        <p>The risk score runs from 0 to 100. The monthly cost delta uses your expected daily traffic and model pricing. Open a finding to inspect its diff and copy an eligible fix or generated test.</p>
        <Link to="/demo" className="text-button">Explore an example <ArrowRight size={15} /></Link>
      </section>
    </main>
    <ProductFooter installUrl={config.install_url ?? (signedIn ? '/onboarding' : loginUrl)} />
  </div>
}
