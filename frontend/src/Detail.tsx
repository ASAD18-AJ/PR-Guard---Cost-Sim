import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ArrowUpRight, Check, ChevronDown, Code2, Copy, Database, FlaskConical, GitPullRequest, ShieldAlert, Terminal, Zap } from 'lucide-react'
import { Link, useParams } from 'react-router-dom'
import { dataSource, generateTests } from './api'
import { Empty, Notice, Risk, Select } from './components'
import { costDelta, dayLabel } from './format'
import { workspacePath } from './navigation'
import type { AnalysisDetail, Finding, Language, PublicConfig } from './types'

const categories = {
  sql_n_plus_1: { label: 'SQL performance', Icon: Database },
  breaking_api: { label: 'API / schema compatibility', Icon: Code2 },
  llm_cost: { label: 'LLM & cloud cost', Icon: Zap },
  security: { label: 'Secret exposure', Icon: ShieldAlert },
}

const tokens = /("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\b(?:SELECT|FROM|WHERE|LIMIT|import|from|return|await|async|def|for|in|if|else|class|with|assert|const|let|function|new|export|None|True|False|null|undefined|true|false)\b|\b\d+(\.\d+)?\b)/gi

function highlight(line: string) {
  const result = []
  let end = 0
  for (const match of line.matchAll(tokens)) {
    const start = match.index!
    if (start > end) result.push(line.slice(end, start))
    const kind = /^['"]/.test(match[0]) ? 'string' : /^\d/.test(match[0]) ? 'numeric' : 'keyword'
    result.push(<span className={'syntax-' + kind} key={start}>{match[0]}</span>)
    end = start + match[0].length
  }
  result.push(line.slice(end))
  return result
}

export function DiffViewer({ diff, label }: { diff: string; label: string }) {
  let source = 0
  let target = 0
  return <div className="code-frame" role="region" aria-label={label} tabIndex={0}>
    <pre>{diff.trimEnd().split('\n').map((line, idx) => {
      const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line)
      if (hunk) {
        source = Number(hunk[1]); target = Number(hunk[2])
        return <span className="diff-line hunk" key={idx}>{line}</span>
      }
      if (/^(--- |\+\+\+ |diff --git|index )/.test(line)) {
        return <span className="diff-line file-header" key={idx}>{line}</span>
      }
      const mark = line[0]
      const numbers = mark === '+' ? ['', target++] : mark === '-' ? [source++, ''] : mark === ' ' ? [source++, target++] : ['', '']
      return <span className={'diff-line ' + (mark === '+' ? 'added' : mark === '-' ? 'removed' : '')} key={idx}>
        <span className="diff-number" aria-hidden="true">{numbers[0]}</span><span className="diff-number" aria-hidden="true">{numbers[1]}</span>
        <span className="diff-code">{highlight(line)}</span>
      </span>
    })}</pre>
  </div>
}

function FindingCard({ finding }: { finding: Finding }) {
  const [copyStatus, setCopyStatus] = useState('')
  const { label, Icon } = categories[finding.category]

  async function copyFix() {
    try {
      await navigator.clipboard.writeText(finding.suggested_fix_diff)
      setCopyStatus('Copied')
    } catch {
      setCopyStatus('Clipboard unavailable. Select the diff to copy it.')
    }
  }

  return <article className="panel finding">
    <div className="finding-head">
      <span className="finding-icon"><Icon size={18} /></span>
      <div><h3>{label}</h3>
        <code>{finding.file_path}{finding.line_number !== null && ':' + finding.line_number}</code></div>
      <span className={'pill ' + finding.severity}><i /> {finding.severity}</span>
    </div>
    <p>{finding.explanation}</p>
    {finding.suggested_fix_diff && <details className="fix">
      <summary><Code2 size={17} /> Suggested fix <ChevronDown size={16} /></summary>
      <div className="code-toolbar">
        <button className="button secondary" type="button" onClick={() => void copyFix()}><Copy size={16} /> Copy Suggested Fix</button>
        <span role="status">{copyStatus}</span>
      </div>
      <DiffViewer diff={finding.suggested_fix_diff} label="Suggested fix diff" />
    </details>}
  </article>
}

function TestGenerator({ analysis, demo, aiEnabled }: { analysis: AnalysisDetail; demo: boolean; aiEnabled: boolean }) {
  const unavailableReason = analysis.test_generation_unavailable_reason
  const canGenerate = unavailableReason === null && (demo || aiEnabled)
  const initialLanguage = analysis.findings[0]?.file_path.match(/\.[jt]sx?$/) ? 'jest' : 'pytest'
  const [language, setLanguage] = useState<Language>(initialLanguage)
  const [text, setText] = useState('')
  const [working, setWorking] = useState(false)
  const [finished, setFinished] = useState(false)
  const [notice, setNotice] = useState('')
  const [copied, setCopied] = useState(false)
  const controllerRef = useRef<AbortController | null>(null)

  useEffect(() => () => controllerRef.current?.abort(), [])

  async function start() {
    const controller = new AbortController()
    controllerRef.current = controller
    setText(''); setNotice(''); setCopied(false); setFinished(false); setWorking(true)
    try {
      await generateTests(analysis.id, language, demo, delta => setText(previous => previous + delta), controller.signal)
      setFinished(true)
    } catch (error) {
      if (!controller.signal.aborted) setNotice(error instanceof Error ? error.message : 'Test generation failed')
    } finally {
      if (controllerRef.current === controller) {
        controllerRef.current = null
        setWorking(false)
      }
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
    } catch {
      setNotice('Clipboard access is unavailable. Select the test code to copy it.')
    }
  }

  return <section className="panel test-panel" aria-labelledby="test-title">
    <div className="section-head">
      <div><h2 id="test-title"><FlaskConical size={19} /> Edge-case tests</h2>
        <p>{demo ? 'Stream an example regression test for the sample finding.' : 'Generate regression tests from eligible flagged changes.'}</p></div>
      <div className="test-actions">
        <Select label="Test framework" value={language} disabled={working || !canGenerate} onChange={value => {
          setLanguage(value as Language)
          setText(''); setCopied(false); setFinished(false); setNotice('')
        }} options={[{ value: 'pytest', label: 'Pytest' }, { value: 'jest', label: 'Jest' }]} />
        {working ? <button className="button secondary" type="button" onClick={() => controllerRef.current?.abort()}>Stop</button>
          : <button className="button primary" type="button" disabled={!canGenerate}
            onClick={() => void start()}>Generate Edge-Case Tests</button>}
      </div>
    </div>
    {unavailableReason && <Notice>{unavailableReason}</Notice>}
    {unavailableReason === null && !demo && !aiEnabled && <Notice>Configure an OpenAI key to generate tests.</Notice>}
    {notice && <Notice error>{notice}</Notice>}
    {canGenerate && <div className="test-output">
      <div className="code-toolbar terminal-toolbar">
        <span><Terminal size={15} /> <code>{language === 'pytest' ? 'test_regression.py' : 'regression.test.js'}</code></span>
        <span className="terminal-status" role="status">{working ? 'Streaming…' : finished ? 'Complete' : text ? 'Interrupted' : 'Ready'}</span>
        <button type="button" className="button secondary" disabled={!text} onClick={() => void copy()}>
          {copied ? <Check size={15} /> : <Copy size={15} />}{copied ? 'Copied' : 'Copy tests'}
        </button>
      </div>
      <div className="code-frame terminal-output" role="region" tabIndex={0} aria-label="Generated test source">
        {text ? <pre>{text.trimEnd().split('\n').map((line, index) => <span className="test-line" key={index}>
          <span className="test-line-number" aria-hidden="true">{index + 1}</span>{highlight(line)}
        </span>)}</pre> : <p className="terminal-placeholder">{working ? 'Waiting for the first lines…' : 'Generated tests will appear here.'}</p>}
      </div>
    </div>}
  </section>
}

export function Detail({ demo, config }: { demo: boolean; config: PublicConfig }) {
  const { analysisId = '' } = useParams()
  const query = useQuery({
    queryKey: ['analysis', demo, analysisId],
    queryFn: () => dataSource(demo).detail(analysisId),
    refetchInterval: query => !demo && query.state.data?.status === 'pending' ? 8_000 : false,
  })
  if (query.isPending) return <div className="panel panel-loading" role="status">Loading analysis…</div>
  if (query.error || !query.data) return <Notice error>{query.error?.message || 'Analysis is unavailable'}</Notice>
  const analysis = query.data
  const { repository } = analysis
  return <>
    <header className="page-head">
      <div>
        <Link className="breadcrumb" to={workspacePath(demo, '/repos/' + repository.id)}>{repository.full_name}</Link>
        <div className="analysis-title"><GitPullRequest size={25} /><h1>{analysis.pr_title || 'Pull request #' + analysis.pr_number}</h1></div>
        <p>PR #{analysis.pr_number} · <code>{analysis.commit_sha.slice(0, 7)}</code> · {dayLabel(analysis.created_at)}</p>
      </div>
      {!demo && <a className="button secondary" href={'https://github.com/' + repository.full_name + '/pull/' + analysis.pr_number}
        target="_blank" rel="noreferrer">View pull request <ArrowUpRight size={15} /></a>}
    </header>
    <div className="detail-stats panel">
      <div><span>Risk score</span><Risk analysis={analysis} /></div>
      <div><span>Estimated monthly cost delta</span><strong className={Number(analysis.estimated_monthly_cost_delta) < 0 ? 'good-text' : ''}>
        {analysis.status === 'completed' ? costDelta(analysis.estimated_monthly_cost_delta) : '—'}</strong></div>
      <div><span>GitHub report</span><strong>{analysis.comment_published ? 'Published' : analysis.status === 'failed' ? 'Unavailable' : 'Awaiting publication'}</strong></div>
    </div>
    {analysis.status !== 'completed'
      ? <Notice error={analysis.status === 'failed'}>{analysis.summary_markdown || 'Analysis is in progress.'}</Notice>
      : <>
        <section className="detail-findings" aria-labelledby="findings-title">
          <div className="heading-with-count"><h2 id="findings-title">Findings</h2><span className="number-chip">{analysis.findings.length}</span></div>
          {analysis.findings.length ? analysis.findings.map(finding => <FindingCard finding={finding} key={finding.id} />) :
            <div className="panel"><Empty title="No regressions flagged">The configured rules found no matching changes.</Empty></div>}
        </section>
        {analysis.flagged_diff && <section className="panel diff-panel" aria-labelledby="diff-title">
          <div className="section-head"><div><h2 id="diff-title">Flagged changes</h2><p>Diff hunks associated with findings.</p></div></div>
          <DiffViewer diff={analysis.flagged_diff} label="Flagged pull request diff" />
        </section>}
        <TestGenerator key={analysis.id} analysis={analysis} demo={demo} aiEnabled={config.ai_enabled} />
      </>}
  </>
}
