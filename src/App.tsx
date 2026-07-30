import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowRight,
  BookOpen,
  Brain,
  Check,
  ChevronRight,
  CircleStop,
  Clock3,
  Code2,
  ExternalLink,
  Eye,
  LayoutDashboard,
  Mic,
  MessageCircle,
  Pause,
  Play,
  RotateCcw,
  Search,
  ScreenShare,
  Sparkles,
  Video,
  X,
} from 'lucide-react'
import { companies, diagnosticQuestions, reviews, roadmap, type ReviewItem, type Topic } from './data'

type Screen = 'auth' | 'onboarding' | 'diagnostic' | 'dashboard' | 'roadmap' | 'reviews' | 'practice' | 'chat'
type ReviewRating = 'again' | 'hard' | 'good' | 'easy'
type TestResult = {
  passed: number
  total: number
  error: string | null
  details: Array<{ label: string; passed: boolean }>
}
type Profile = {
  companies: string[]
  roleType: string
  role: string
  level: string
  date: string
  language: string
  username?: string
  email?: string
  phone?: string
  reminders?: boolean
}

type SpeechRecognitionLike = {
  continuous: boolean
  interimResults: boolean
  lang: string
  onresult: ((event: { results: ArrayLike<{ 0: { transcript: string }; isFinal: boolean }> }) => void) | null
  onerror: ((event: { error?: string; message?: string }) => void) | null
  onend?: (() => void) | null
  start: () => void
  stop: () => void
}

declare global {
  interface Window {
    SpeechRecognition?: new () => SpeechRecognitionLike
    webkitSpeechRecognition?: new () => SpeechRecognitionLike
  }
}

const defaultProfile: Profile = {
  companies: ['Meta'],
  roleType: 'Engineering',
  role: 'Software Engineer',
  level: 'Mid-level',
  date: '2026-09-15',
  language: 'Java',
}

type PracticeProblem = { id: string; name: string; category: string; difficulty: 'Easy' | 'Medium' | 'Hard'; companies: string[]; prompt: string; url: string }

const practiceProblems: PracticeProblem[] = [
  { id: 'course-schedule', name: 'Course Schedule', category: 'Graphs', difficulty: 'Medium', companies: ['Google', 'Meta'], prompt: 'Determine whether a collection of prerequisite relationships contains a cycle. Clarify the invariant, then implement and test it.', url: 'https://leetcode.com/problems/course-schedule/' },
  { id: 'two-sum', name: 'Two Sum', category: 'Arrays & Hashing', difficulty: 'Easy', companies: ['Meta', 'Amazon', 'Microsoft'], prompt: 'Return the indices of two values that add up to a target. Explain the complement lookup and duplicate-value edge case.', url: 'https://leetcode.com/problems/two-sum/' },
  { id: 'longest-substring', name: 'Longest Substring Without Repeating Characters', category: 'Sliding Window', difficulty: 'Medium', companies: ['Amazon', 'Microsoft', 'Meta'], prompt: 'Find the longest substring without repeating characters. State the window invariant before coding.', url: 'https://leetcode.com/problems/longest-substring-without-repeating-characters/' },
  { id: 'number-of-islands', name: 'Number of Islands', category: 'Graphs', difficulty: 'Medium', companies: ['Google', 'Amazon'], prompt: 'Count connected islands in a grid. Explain when a cell becomes visited and why the traversal terminates.', url: 'https://leetcode.com/problems/number-of-islands/' },
]

const internalStarters: Record<string, string> = {
  'course-schedule': 'class Solution {\n    public boolean canFinish(int numCourses, int[][] prerequisites) {\n        // Write your solution here\n        return false;\n    }\n}',
  'two-sum': 'class Solution {\n    public int[] twoSum(int[] nums, int target) {\n        // Write your solution here\n        return new int[]{};\n    }\n}',
  'contains-duplicate': 'class Solution {\n    public boolean containsDuplicate(int[] nums) {\n        // Write your solution here\n        return false;\n    }\n}',
}

const rolesByType: Record<string, string[]> = {
  Engineering: ['Software Engineer', 'Frontend Engineer', 'Backend Engineer', 'Full-stack Engineer', 'Mobile Engineer', 'Infrastructure / SRE', 'Machine Learning Engineer'],
  Research: ['Research Scientist', 'Research Engineer', 'Applied Scientist', 'AI Safety Researcher'],
  Product: ['Technical Product Manager', 'AI Product Manager', 'Product Engineer', 'Growth Product Manager'],
  'Data & Analytics': ['Data Scientist', 'Data Engineer', 'Analytics Engineer', 'Product Analyst'],
  Security: ['Security Engineer', 'Application Security Engineer', 'Security Researcher', 'Detection Engineer'],
  Quantitative: ['Quantitative Researcher', 'Quantitative Developer', 'Trading Engineer'],
  'Technical Programs & Solutions': ['Technical Program Manager', 'Solutions Architect', 'Solutions Engineer', 'Developer Advocate'],
}

async function requestJson<T>(url: string, body: unknown, init: RequestInit = {}): Promise<T> {
  let response: Response
  try {
    response = await fetch(url, { method: 'POST', ...init, headers: { 'Content-Type': 'application/json', ...init.headers }, body: JSON.stringify(body) })
  } catch (error) {
    throw new Error(`Loop could not reach the server: ${error instanceof Error ? error.message : 'network error'}.`)
  }
  const text = await response.text()
  let payload: (T & { error?: string }) | null = null
  try {
    payload = text ? (JSON.parse(text) as T & { error?: string }) : null
  } catch (error) {
    console.error(`[loop] ${url} returned a response that is not JSON`, error)
  }
  if (!response.ok) throw new Error(payload?.error || `The server rejected the request (${response.status} ${response.statusText}).`)
  if (!payload) throw new Error('The server returned an empty response.')
  return payload
}

function readStored<T>(key: string, fallback: T): T {
  const stored = window.localStorage.getItem(key)
  if (!stored) return fallback
  try {
    return JSON.parse(stored) as T
  } catch (error) {
    // Corrupt local state must not white-screen the app on load.
    console.error(`[loop] ignoring unreadable ${key} in localStorage`, error)
    window.localStorage.removeItem(key)
    return fallback
  }
}

function Logo() {
  return (
    <div className="logo" aria-label="Loop home">
      <span className="logo-mark"><RotateCcw size={18} strokeWidth={2.6} /></span>
      <span>loop</span>
    </div>
  )
}

function Pill({ children, tone = 'neutral' }: { children: React.ReactNode; tone?: 'neutral' | 'green' | 'amber' | 'purple' }) {
  return <span className={`pill pill-${tone}`}>{children}</span>
}

type AuthUser = { id: number; username: string; email: string; profile: Profile | null; reviews: ReviewItem[] | null; topics: Topic[] | null }

function AuthGate({ onAuthenticated }: { onAuthenticated: (user: AuthUser, token: string) => void }) {
  const [mode, setMode] = useState<'login' | 'signup' | 'forgot' | 'reset'>('signup')
  const [username, setUsername] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [resetToken, setResetToken] = useState('')

  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      if (mode === 'forgot') {
        const data = await requestJson<{ resetToken?: string }>('/api/auth/request-reset', { email })
        setResetToken(data.resetToken || '')
        return
      }
      if (mode === 'reset') {
        await requestJson('/api/auth/reset-password', { token: resetToken, password })
        setMode('login'); setPassword(''); setError('Password updated. Sign in with your new password.'); return
      }
      const data = await requestJson<{ user: AuthUser; token: string }>(`/api/auth/${mode}`, { username, email, password })
      onAuthenticated(data.user, data.token)
    } catch (caught) {
      console.error('[loop] authentication request failed', caught)
      setError(caught instanceof Error ? caught.message : 'Could not sign in.')
    } finally {
      setBusy(false)
    }
  }

  return <div className="auth-shell"><header className="simple-header"><Logo /></header><main className="auth-card"><span className="eyebrow">{mode === 'signup' ? 'Create your Loop' : mode === 'forgot' ? 'Reset password' : mode === 'reset' ? 'Choose a new password' : 'Welcome back'}</span><h1>{mode === 'signup' ? 'Build a practice habit that remembers.' : mode === 'forgot' ? 'Forgot your password?' : mode === 'reset' ? 'Set a new password.' : 'Continue your practice.'}</h1><p>{mode === 'signup' ? 'Your problems, notes, sessions, and progress will follow you across devices.' : mode === 'forgot' ? 'Enter your email to create a reset link.' : mode === 'reset' ? 'Use the reset token from the previous step.' : 'Sign in to pick up where your interview plan left off.'}</p><form onSubmit={submit}>{mode === 'signup' && <label>Username<input value={username} onChange={(event) => setUsername(event.target.value)} autoComplete="username" placeholder="Nandini" /></label>}<label>Email<input value={email} onChange={(event) => setEmail(event.target.value)} type="email" autoComplete="email" placeholder="you@example.com" /></label>{mode !== 'forgot' && <label>Password<input value={password} onChange={(event) => setPassword(event.target.value)} type="password" autoComplete={mode === 'signup' ? 'new-password' : 'current-password'} placeholder="At least 8 characters" /></label>}{error && <div className="auth-error">{error}</div>}{resetToken && mode === 'forgot' && <div className="auth-error">Reset token generated. <button type="button" className="auth-switch" onClick={() => setMode('reset')}>Continue to reset</button></div>}<button className="primary-button wide" disabled={busy}>{busy ? 'Saving…' : mode === 'signup' ? 'Create account' : mode === 'forgot' ? 'Create reset link' : mode === 'reset' ? 'Update password' : 'Sign in'} <ArrowRight size={16} /></button></form>{mode === 'login' && <button className="auth-switch" onClick={() => { setMode('forgot'); setError('') }}>Forgot password?</button>}<button className="auth-switch" onClick={() => { setMode(mode === 'signup' || mode === 'forgot' || mode === 'reset' ? 'login' : 'signup'); setError(''); setResetToken('') }}>{mode === 'signup' ? 'Already have an account? Sign in' : 'New to Loop? Create an account'}</button></main></div>
}

function AskLoop({ profile, reviewItems, topics }: { profile: Profile; reviewItems: ReviewItem[]; topics: Topic[] }) {
  const [question, setQuestion] = useState('')
  const [answer, setAnswer] = useState('')
  const [source, setSource] = useState<'local' | 'llm' | ''>('')
  const [asking, setAsking] = useState(false)
  const [error, setError] = useState('')

  const ask = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!question.trim()) return
    setAsking(true)
    setError('')
    try {
      const data = await requestJson<{ answer?: string; source?: 'local' | 'llm' }>('/api/ask-loop', { question, profile, reviews: reviewItems, topics })
      setAnswer(data.answer || 'I could not find a recommendation yet.')
      setSource(data.source || 'local')
    } catch (caught) {
      console.error('[loop] ask-loop request failed', caught)
      setError(caught instanceof Error ? caught.message : 'Ask Loop is unavailable right now.')
    } finally {
      setAsking(false)
    }
  }

  return <section className={`ask-loop ${answer ? 'answered' : ''}`}><form onSubmit={ask}><Search size={16} /><input value={question} onChange={(event) => setQuestion(event.target.value)} placeholder="Ask Loop what to work on today, or how your progress is going…" aria-label="Ask Loop" /><button disabled={asking || !question.trim()}>{asking ? 'Thinking…' : 'Ask'}</button></form>{error && <div className="capture-error" role="alert">{error}</div>}{answer && <div className="ask-answer"><span className="eyebrow">Loop {source === 'llm' ? 'coach' : 'snapshot'}</span><p>{answer}</p></div>}</section>
}

function LoopOrb() {
  const [position, setPosition] = useState({ x: 0, y: 0 })
  const [playing, setPlaying] = useState(false)
  const dragging = useRef(false)
  const start = useRef({ x: 0, y: 0 })
  const origin = useRef({ x: 0, y: 0 })
  const onPointerDown = (event: React.PointerEvent<HTMLButtonElement>) => { dragging.current = true; start.current = { x: event.clientX, y: event.clientY }; origin.current = position; event.currentTarget.setPointerCapture(event.pointerId) }
  const onPointerMove = (event: React.PointerEvent<HTMLButtonElement>) => { if (dragging.current) setPosition({ x: origin.current.x + event.clientX - start.current.x, y: origin.current.y + event.clientY - start.current.y }) }
  const onPointerUp = () => { dragging.current = false; setPlaying((value) => !value) }
  return <button aria-label="Play and move Loop" className={`loop-orb ${playing ? 'playing' : ''}`} style={{ transform: `translate(${position.x}px, ${position.y}px)` }} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp}><span /><span /><span /><small>{playing ? 'drag me' : 'play Loop'}</small></button>
}

function Onboarding({ onStart }: { onStart: (profile: Profile) => void }) {
  const [profile, setProfile] = useState<Profile>(defaultProfile)
  const roleOptions = rolesByType[profile.roleType] ?? rolesByType.Engineering

  const toggleCompany = (company: string) => {
    setProfile((current) => ({
      ...current,
      companies: current.companies.includes(company)
        ? current.companies.filter((item) => item !== company)
        : [...current.companies, company],
    }))
  }

  return (
    <div className="onboarding-shell">
      <header className="simple-header"><Logo /><span className="muted tiny">Private by default</span></header>
      <main className="onboarding-grid">
        <section className="onboarding-copy">
          <LoopOrb />
          <h1>Stop grinding.<br />Start closing gaps.</h1>
          <p>Loop watches how you solve, remembers where you struggle, and builds the next practice session around evidence—not streaks.</p>
          <div className="steps-preview">
            <div><span>1</span><p><strong>Set your target</strong><small>Role, companies and timeline</small></p></div>
            <div><span>2</span><p><strong>Take a short diagnostic</strong><small>We test patterns, not trivia</small></p></div>
            <div><span>3</span><p><strong>Get your adaptive plan</strong><small>Practice, mock, review, repeat</small></p></div>
          </div>
        </section>

        <section className="onboarding-card">
          <div className="card-heading">
            <span className="eyebrow">Step 1 of 2</span>
            <h2>What are you preparing for?</h2>
            <p>We’ll tailor the diagnostic and roadmap to your goal.</p>
          </div>

          <label className="field-label">Target companies <span>Select all that apply</span></label>
          <div className="company-grid">
            {companies.map((company) => (
              <button
                key={company}
                className={`company-choice ${profile.companies.includes(company) ? 'selected' : ''}`}
                onClick={() => toggleCompany(company)}
              >
                <span className="company-avatar">{company.slice(0, 1)}</span>
                {company}
                {profile.companies.includes(company) && <Check size={15} />}
              </button>
            ))}
          </div>

          <div className="form-row">
            <label>Role type<select value={profile.roleType} onChange={(event) => { const roleType = event.target.value; setProfile({ ...profile, roleType, role: rolesByType[roleType][0] }) }}>{Object.keys(rolesByType).map((type) => <option key={type}>{type}</option>)}</select></label>
            <label>Specific role<select value={profile.role} onChange={(event) => setProfile({ ...profile, role: event.target.value })}>{roleOptions.map((role) => <option key={role}>{role}</option>)}</select></label>
          </div>
          <div className="form-row">
            <label>Level<select value={profile.level} onChange={(event) => setProfile({ ...profile, level: event.target.value })}><option>New grad</option><option>Mid-level</option><option>Senior</option><option>Staff</option></select></label>
            <label>Interview date<input type="date" value={profile.date} onChange={(event) => setProfile({ ...profile, date: event.target.value })} /></label>
          </div>
          <div className="form-row"><label>Phone number<input type="tel" value={profile.phone || ''} onChange={(event) => setProfile({ ...profile, phone: event.target.value })} placeholder="+1 555 123 4567" /></label><label className="checkbox-label"><input type="checkbox" checked={profile.reminders !== false} onChange={(event) => setProfile({ ...profile, reminders: event.target.checked })} /> Text reminders</label></div>
          <div className="form-row form-row-language">
            <label>Language<select value={profile.language} onChange={(event) => setProfile({ ...profile, language: event.target.value })}><option>Java</option><option>Python</option><option>JavaScript</option><option>C++</option><option>Go</option></select></label>
            <p>The MVP coding diagnostic uses this language. Later diagnostics can adapt to research, product, data, systems, or other technical interview formats.</p>
          </div>

          <button className="primary-button wide" disabled={!profile.companies.length} onClick={() => onStart(profile)}>
            Continue to diagnostic <ArrowRight size={17} />
          </button>
          <p className="form-footnote">Takes about 4 minutes · Your plan is saved to your account</p>
        </section>
      </main>
    </div>
  )
}

function Diagnostic({ profile, onFinish }: { profile: Profile; onFinish: (scores: number[]) => void }) {
  const [index, setIndex] = useState(0)
  const [scores, setScores] = useState<number[]>([])
  const [seconds, setSeconds] = useState(0)
  const [testResult, setTestResult] = useState<TestResult | null>(null)
  const [runningTests, setRunningTests] = useState(false)
  const current = diagnosticQuestions[index]
  const language = profile.language as keyof typeof current.starters
  const starterCode = current.starters[language] ?? current.starters.Java
  const [code, setCode] = useState(starterCode)

  useEffect(() => {
    const timer = window.setInterval(() => setSeconds((value) => value + 1), 1000)
    return () => window.clearInterval(timer)
  }, [])

  const submitCode = () => {
    if (!testResult) return
    const solutionScore = testResult.total > 0 ? Math.round((testResult.passed / testResult.total) * 100) : 0
    const next = [...scores, solutionScore]
    if (index === diagnosticQuestions.length - 1) {
      onFinish(next)
      return
    }
    setScores(next)
    setIndex((value) => value + 1)
    const nextQuestion = diagnosticQuestions[index + 1]
    setCode(nextQuestion.starters[profile.language as keyof typeof nextQuestion.starters] ?? nextQuestion.starters.Java)
    setTestResult(null)
  }

  const runTests = async () => {
    setRunningTests(true)
    setTestResult(null)
    try {
      const result = await requestJson<Partial<TestResult>>('/api/run-diagnostic', { language: profile.language, problemId: index === 0 ? 'two-sum' : 'contains-duplicate', code })
      setTestResult({ passed: result.passed ?? 0, total: result.total ?? 6, error: result.error ?? null, details: result.details ?? [] })
    } catch (caught) {
      console.error('[loop] diagnostic run failed', caught)
      setTestResult({ passed: 0, total: 6, error: caught instanceof Error ? caught.message : 'The diagnostic runner is unavailable.', details: [] })
    } finally {
      setRunningTests(false)
    }
  }

  return (
    <div className="diagnostic-shell">
      <header className="simple-header"><Logo /><div className="diagnostic-meta"><Clock3 size={15} /> {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')} <span>{index + 1} / {diagnosticQuestions.length}</span></div></header>
      <main className="diagnostic-card coding-diagnostic">
        <div className="progress-track"><span style={{ width: `${((index + 1) / diagnosticQuestions.length) * 100}%` }} /></div>
        <div className="coding-diagnostic-grid">
          <section className="diagnostic-problem">
            <div className="diagnostic-label"><Code2 size={17} /> LeetCode Easy · {current.category}</div>
            <h1>{current.title}</h1>
            <p>{current.prompt}</p>
            <pre>{current.example}</pre>
            <div className="diagnostic-rules">
              <span>How mastery is scored</span>
              <ul><li>One point per hidden test passed</li><li>Edge cases count equally</li><li>No passing tests means 0% mastery</li></ul>
            </div>
            <a href={current.leetcodeUrl} target="_blank">View original problem <ExternalLink size={13} /></a>
          </section>
          <section className="diagnostic-editor-wrap">
            <div className="editor-toolbar"><span>{profile.language}</span><span>Diagnostic · no hints</span></div>
            <textarea className="code-editor" value={code} onChange={(event) => { setCode(event.target.value); setTestResult(null) }} spellCheck={false} aria-label={`Code solution for ${current.title}`} />
            {testResult && (
              <div className="test-results">
                <div className="test-score"><strong>{Math.round((testResult.passed / testResult.total) * 100)}%</strong><span>{testResult.passed} of {testResult.total} hidden tests passed</span></div>
                {testResult.details.length > 0 && <div className="test-dots">{testResult.details.map((test) => <span key={test.label} className={test.passed ? 'passed' : 'failed'} title={test.label}>{test.passed ? <Check size={12} /> : <X size={12} />}</span>)}</div>}
                {testResult.error && <pre className="runner-error">{testResult.error}</pre>}
              </div>
            )}
            <div className="editor-footer"><span>6 local hidden tests · your percentage becomes topic mastery</span><div><button className="secondary-button" disabled={code.trim() === starterCode.trim() || runningTests} onClick={runTests}>{runningTests ? 'Running…' : 'Run tests'}</button><button className="primary-button" disabled={!testResult || runningTests} onClick={submitCode}>{index === diagnosticQuestions.length - 1 ? 'Finish diagnostic' : 'Save & next'} <ArrowRight size={15} /></button></div></div>
          </section>
        </div>
        <div className="diagnostic-footer">
          <span>Calibrating for {profile.companies.join(' + ')}</span>
          <span>Your code runs only on this local machine.</span>
        </div>
      </main>
    </div>
  )
}

function Sidebar({ active, onNavigate, dueCount = 0 }: { active: Screen; onNavigate: (screen: Screen) => void; dueCount?: number }) {
  const identity = readStored<Profile>('loop-profile', defaultProfile)
  return (
    <aside className="sidebar">
      <Logo />
      <nav>
        <button className={active === 'dashboard' ? 'active' : ''} onClick={() => onNavigate('dashboard')}><LayoutDashboard size={18} /> Today</button>
        <button className={active === 'roadmap' ? 'active' : ''} onClick={() => onNavigate('roadmap')}><BookOpen size={18} /> Practice</button>
        <button className={active === 'chat' ? 'active' : ''} onClick={() => onNavigate('chat')}><MessageCircle size={18} /> Ask Loop</button>
      </nav>
      <div className="sidebar-bottom">
        <button className="profile-button" onClick={() => { window.localStorage.removeItem('loop-auth-token'); window.location.reload() }}><span>{(identity.username || 'Nandini').slice(0, 2).toUpperCase()}</span><p><strong>{identity.username || 'Nandini'}</strong><small>{identity.email || 'Interview plan'}</small></p><ChevronRight size={16} /></button>
      </div>
    </aside>
  )
}

function LoopChat({ profile, reviewItems, topics, onNavigate }: { profile: Profile; reviewItems: ReviewItem[]; topics: Topic[]; onNavigate: (screen: Screen) => void }) {
  const [messages, setMessages] = useState<Array<{ role: 'user' | 'loop'; text: string }>>([])
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const send = async (event: React.FormEvent) => {
    event.preventDefault(); if (!input.trim() || busy) return
    const question = input.trim(); setInput(''); setMessages((items) => [...items, { role: 'user', text: question }]); setBusy(true)
    try {
      const data = await requestJson<{ answer?: string }>('/api/ask-loop', { question, profile, reviews: reviewItems, topics, conversation: messages.slice(-8) })
      setMessages((items) => [...items, { role: 'loop', text: data.answer || 'I could not answer that yet.' }])
    } catch (caught) {
      console.error('[loop] ask-loop chat request failed', caught)
      setMessages((items) => [...items, { role: 'loop', text: caught instanceof Error ? caught.message : 'Ask Loop is unavailable right now.' }])
    } finally { setBusy(false) }
  }
  return <div className="app-shell"><Sidebar active="chat" onNavigate={onNavigate} dueCount={reviewItems.filter((item) => item.due === 'Today' || item.due === 'Overdue').length} /><main className="dashboard-main chat-main"><header className="page-header"><div><span className="eyebrow">Practice companion</span><h1>Ask Loop</h1><p>Ask follow-up questions about your plan, mistakes, companies, or the problem repository.</p></div></header><section className="chat-card"><div className="chat-messages">{messages.length === 0 && <p className="hint-empty">Try: “I only have 15 minutes—what should I do?” then ask “why that problem?”</p>}{messages.map((message, index) => <div key={index} className={`chat-message ${message.role}`}><span>{message.role === 'loop' ? 'LOOP' : 'YOU'}</span><p>{message.text}</p></div>)}</div><form className="chat-form" onSubmit={send}><input value={input} onChange={(event) => setInput(event.target.value)} placeholder="Ask a follow-up…" /><button className="primary-button" disabled={busy}>{busy ? 'Thinking…' : 'Send'}</button></form></section></main></div>
}

function Dashboard({ profile, reviewItems, topics, onNavigate, onUpdateNote, onUpdateMistake, onUpdateItem }: { profile: Profile; reviewItems: ReviewItem[]; topics: Topic[]; onNavigate: (screen: Screen) => void; onUpdateNote: (id: number, note: string) => void; onUpdateMistake: (id: number, mistake: string) => void; onUpdateItem: (id: number, patch: Partial<ReviewItem>) => void }) {
  const [availableMinutes, setAvailableMinutes] = useState(25)
  const daysLeft = Math.max(1, Math.ceil((new Date(profile.date).getTime() - Date.now()) / 86400000))
  const dueCount = reviewItems.filter((item) => item.due === 'Today' || item.due === 'Overdue').length
  const todayItems = reviewItems.filter((item) => item.due === 'Today' || item.due === 'Overdue' || item.status === 'New')
  const nextItem = todayItems[0] ?? reviewItems[0]
  const startPractice = () => {
    window.localStorage.setItem('loop-focus-minutes', String(availableMinutes))
    onNavigate('practice')
  }
  return (
    <div className="app-shell">
      <Sidebar active="dashboard" onNavigate={onNavigate} dueCount={dueCount} />
      <main className="dashboard-main">
        <header className="dashboard-header simple-dashboard-header">
          <div><h1>Welcome back, {profile.username || 'there'}</h1><p>{profile.role} · {profile.level} · {profile.companies.join(' / ')} · {daysLeft} days to target</p></div>
          <div className="dashboard-actions"><button className="primary-button" onClick={startPractice}><Play size={14} /> Start practice</button></div>
        </header>
        <AskLoop profile={profile} reviewItems={reviewItems} topics={topics} />

        <section className="today-plan">
          <div className="today-plan-top"><div><span className="eyebrow">Today</span><h2>{dueCount > 0 ? `${dueCount} problem${dueCount === 1 ? '' : 's'} to revisit` : 'Your next problem'}</h2><p>{nextItem ? `${nextItem.name} is your highest-priority ${nextItem.status === 'New' ? 'first attempt' : 'redo'}.` : 'Choose a problem to begin your plan.'}</p></div><div className="time-choice"><span className="eyebrow">I have</span><div>{[15, 25, 45, 60].map((minutes) => <button key={minutes} className={availableMinutes === minutes ? 'selected' : ''} onClick={() => setAvailableMinutes(minutes)}>{minutes}m</button>)}</div></div></div>
          <div className="today-problems">{todayItems.slice(0, 3).map((item, index) => <button key={item.id} className={index === 0 ? 'recommended' : ''} onClick={() => { window.localStorage.setItem('loop-focus-minutes', String(availableMinutes)); onNavigate('practice') }}><span>{index === 0 ? 'NEXT' : item.status === 'New' ? 'NEW' : 'REDO'}</span><strong>{item.name}</strong><small>{item.category} · {item.difficulty} · {item.due}</small><ChevronRight size={15} /></button>)}</div>
        </section>

        <section className="section-heading log-heading"><div><h2>Problems</h2><p>Click any cell to edit. Changes save automatically.</p></div></section>
        <section className="sheet-table-wrap">
          <table className="sheet-table">
            <thead><tr><th>#</th><th>Category</th><th>Level</th><th>Problem</th><th>Date</th><th>Status</th><th>Re-done</th><th>Notes</th><th>Mistake</th><th>Company</th><th>Resources</th></tr></thead>
            <tbody>
              {reviewItems.map((item, index) => (
                <tr key={item.id} className={todayItems.some((todayItem) => todayItem.id === item.id) ? 'today-row' : ''}>
                  <td className="sheet-index">{index + 1}</td>
                  <td><span className="category-cell" contentEditable suppressContentEditableWarning onBlur={(event) => onUpdateItem(item.id, { category: event.currentTarget.textContent || item.category })}>{item.category}</span></td>
                  <td><span className={`difficulty-label ${item.difficulty.toLowerCase()}`} contentEditable suppressContentEditableWarning onBlur={(event) => onUpdateItem(item.id, { difficulty: (event.currentTarget.textContent || item.difficulty) as ReviewItem['difficulty'] })}>{item.difficulty}</span></td>
                  <td className="sheet-name"><strong contentEditable suppressContentEditableWarning onBlur={(event) => onUpdateItem(item.id, { name: event.currentTarget.textContent || item.name })}>{item.name}</strong>{item.lastScore !== undefined && <small>{item.lastScore}% on last attempt</small>}</td>
                  <td className="sheet-date" contentEditable suppressContentEditableWarning onBlur={(event) => onUpdateItem(item.id, { date: event.currentTarget.textContent || item.date })}>{item.date ?? 'Today'}</td>
                  <td><span className={`sheet-status ${item.status.toLowerCase()}`} contentEditable suppressContentEditableWarning onBlur={(event) => onUpdateItem(item.id, { status: (event.currentTarget.textContent || item.status) as ReviewItem['status'] })}>{item.status}</span></td>
                  <td className="sheet-date">{item.redone ?? '—'}</td>
                  <td className="sheet-copy note-cell"><textarea aria-label={`Notes for ${item.name}`} value={item.note} placeholder="Add a note…" onChange={(event) => onUpdateNote(item.id, event.target.value)} /></td>
                  <td className="sheet-copy note-cell mistake-cell"><textarea aria-label={`Mistake for ${item.name}`} value={item.mistake} placeholder="Add a mistake…" onChange={(event) => onUpdateMistake(item.id, event.target.value)} /></td>
                  <td><div className="company-tags">{(item.companies ?? (item.company ? [item.company] : [])).map((company) => <span key={company}>{company}</span>)}</div></td>
                  <td className="sheet-copy resource">{item.resource ?? `${item.due} · ${item.interval}`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
        <div className="sheet-legend"><span><i className="legend-review" /> Needs review</span><span><i className="legend-learning" /> Learning</span><span><i className="legend-mastered" /> Mastered</span></div>

      </main>
    </div>
  )
}

function RoadmapScreen({ topics, reviewItems, onNavigate }: { topics: Topic[]; reviewItems: ReviewItem[]; onNavigate: (screen: Screen) => void }) {
  const [filter, setFilter] = useState<'all' | Topic['state']>('all')
  const [selectedTopic, setSelectedTopic] = useState<Topic>(topics[0])
  const visible = filter === 'all' ? topics : topics.filter((topic) => topic.state === filter)
  const completed = topics.reduce((sum, topic) => sum + Math.round(topic.total * topic.mastery / 100), 0)
  const total = topics.reduce((sum, topic) => sum + topic.total, 0)
  const matchingProblems = reviewItems.filter((item) => item.category === selectedTopic.name || selectedTopic.name.includes(item.category))
  const dueCount = reviewItems.filter((item) => item.due === 'Today' || item.due === 'Overdue').length

  return (
    <div className="app-shell">
      <Sidebar active="roadmap" onNavigate={onNavigate} dueCount={dueCount} />
      <main className="dashboard-main roadmap-main">
        <header className="page-header">
          <div><span className="eyebrow">Adaptive curriculum</span><h1>Your roadmap</h1><p>Sequence from NeetCode 150, prioritized using your attempts and interview date.</p></div>
          <div className="roadmap-total"><strong>{completed}</strong><span>of {total} skills evidenced</span></div>
        </header>

        <section className="roadmap-summary">
          <div><Brain size={19} /><p><strong>Current priority: Graphs</strong><span>Cycle detection is blocking two target-company patterns.</span></p></div>
          <button className="primary-button" onClick={() => onNavigate('practice')}><Play size={15} /> Start recommended problem</button>
        </section>

        <div className="roadmap-toolbar">
          <div className="filter-tabs">
            {(['all', 'learning', 'strong', 'unassessed'] as const).map((item) => <button key={item} className={filter === item ? 'active' : ''} onClick={() => setFilter(item)}>{item === 'all' ? 'All topics' : item}</button>)}
          </div>
          <a href="https://neetcode.io/practice/practice/neetcode150" target="_blank">NeetCode source <ExternalLink size={13} /></a>
        </div>

        <section className="roadmap-layout">
          <div className="roadmap-list">
            {visible.map((topic, index) => (
              <button key={topic.name} className={`roadmap-row ${selectedTopic.name === topic.name ? 'selected' : ''}`} onClick={() => setSelectedTopic(topic)}>
                <span className="roadmap-index">{String(index + 1).padStart(2, '0')}</span>
                <div><strong>{topic.name}</strong><small>{topic.state === 'unassessed' ? 'Diagnostic evidence needed' : `${topic.mastery}% estimated mastery`}</small></div>
                <div className="roadmap-row-progress"><span style={{ width: `${Math.max(topic.mastery, 2)}%` }} /></div>
                <span className={`roadmap-state ${topic.state}`}>{topic.state}</span>
                <ChevronRight size={16} />
              </button>
            ))}
          </div>

          <aside className="topic-detail">
            <span className={`topic-detail-state ${selectedTopic.state}`}>{selectedTopic.state}</span>
            <h2>{selectedTopic.name}</h2>
            <p>Loop will mix recognition, implementation, explanation, and transfer checks before marking this topic strong.</p>
            <div className="mastery-ring" style={{ '--mastery': `${selectedTopic.mastery * 3.6}deg` } as React.CSSProperties}><div><strong>{selectedTopic.mastery}%</strong><span>mastery</span></div></div>
            <div className="evidence-list">
              <div><Check size={14} /><span>Pattern recognition diagnostic</span></div>
              <div className={selectedTopic.mastery > 40 ? '' : 'pending'}><Code2 size={14} /><span>Independent implementation</span></div>
              <div className={selectedTopic.mastery > 65 ? '' : 'pending'}><Mic size={14} /><span>Clear verbal explanation</span></div>
              <div className={selectedTopic.mastery > 80 ? '' : 'pending'}><RotateCcw size={14} /><span>Delayed transfer problem</span></div>
            </div>
            <div className="topic-problems">
              <span className="eyebrow">Problems in your log</span>
              {matchingProblems.length ? matchingProblems.map((problem) => <div key={problem.id}><span>{problem.name}</span><Pill tone={problem.status === 'Mastered' ? 'green' : 'purple'}>{problem.status}</Pill></div>) : <p>No attempts yet. Start with a diagnostic check.</p>}
            </div>
          </aside>
        </section>
      </main>
    </div>
  )
}

function ReviewQueueScreen({ items, onRate, onNavigate }: { items: ReviewItem[]; onRate: (id: number, rating: ReviewRating) => void; onNavigate: (screen: Screen) => void }) {
  const [revealed, setRevealed] = useState(false)
  const dueItems = items.filter((item) => item.due === 'Today' || item.due === 'Overdue')
  const active = dueItems[0]

  const rate = (rating: ReviewRating) => {
    if (!active) return
    onRate(active.id, rating)
    setRevealed(false)
  }

  return (
    <div className="app-shell">
      <Sidebar active="reviews" onNavigate={onNavigate} dueCount={dueItems.length} />
      <main className="dashboard-main review-main">
        <header className="page-header">
          <div><span className="eyebrow">Retrieval practice</span><h1>Review queue</h1><p>Recall the approach first. Open the solution only after committing to an answer.</p></div>
          <div className="review-count"><strong>{dueItems.length}</strong><span>due today</span></div>
        </header>

        {active ? (
          <section className="review-session-card">
            <div className="review-session-top"><span>{dueItems.length} {dueItems.length === 1 ? 'card' : 'cards'} remaining</span><div><Pill tone="amber">{active.difficulty}</Pill><Pill>{active.category}</Pill></div></div>
            <div className="review-prompt">
              <span className="eyebrow">Reconstruct from memory</span>
              <h2>{active.name}</h2>
              <p>Explain the core approach, invariant, time complexity, and the edge case you previously missed.</p>
            </div>
            {!revealed ? (
              <button className="primary-button reveal-button" onClick={() => setRevealed(true)}><Eye size={16} /> Reveal your previous notes</button>
            ) : (
              <div className="revealed-notes">
                <div><span>Approach note</span><p>{active.note}</p></div>
                <div><span>Notes</span><p>{active.note || 'No notes yet. Add the key idea or edge case after this review.'}</p></div>
              </div>
            )}
            <div className={`rating-row ${revealed ? '' : 'disabled'}`}>
              <button disabled={!revealed} onClick={() => rate('again')}><strong>Again</strong><span>1 day</span></button>
              <button disabled={!revealed} onClick={() => rate('hard')}><strong>Hard</strong><span>Short interval</span></button>
              <button disabled={!revealed} onClick={() => rate('good')}><strong>Good</strong><span>Normal interval</span></button>
              <button disabled={!revealed} onClick={() => rate('easy')}><strong>Easy</strong><span>Long interval</span></button>
            </div>
          </section>
        ) : (
          <section className="queue-complete">
            <span><Check size={26} /></span><h2>Reviews complete</h2><p>The next cards will return when recall becomes effortful—not after you’ve forgotten them.</p><button className="primary-button" onClick={() => onNavigate('dashboard')}>Back to today</button>
          </section>
        )}

        <section className="section-heading reviews-heading"><div><h2>Upcoming</h2><p>Intervals update whenever you rate a review.</p></div></section>
        <section className="review-table-wrap">
          <table className="review-table">
            <thead><tr><th>Problem</th><th>Topic</th><th>Status</th><th>Scheduled</th></tr></thead>
            <tbody>{items.map((item) => <tr key={item.id}><td><strong>{item.name}</strong></td><td>{item.category}</td><td><Pill tone={item.status === 'Mastered' ? 'green' : 'purple'}>{item.status}</Pill></td><td><p className="due-cell"><strong>{item.due}</strong><small>{item.interval} interval</small></p></td></tr>)}</tbody>
          </table>
        </section>
      </main>
    </div>
  )
}

function formatTime(seconds: number) {
  const minutes = Math.floor(seconds / 60)
  return `${String(minutes).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`
}

function Practice({ onBack, onComplete, onNavigate, dueCount }: { onBack: () => void; onComplete: (mistake: string, problemName: string, problem: PracticeProblem) => void; onNavigate: (screen: Screen) => void; dueCount: number }) {
  const [timerMode, setTimerMode] = useState<'focus' | 'break'>('focus')
  const [remaining, setRemaining] = useState(() => Number(window.localStorage.getItem('loop-focus-minutes') || 25) * 60)
  const [running, setRunning] = useState(false)
  const [recording, setRecording] = useState(false)
  const [transcript, setTranscript] = useState('')
  const [recordingUrl, setRecordingUrl] = useState('')
  const [sessionDone, setSessionDone] = useState(false)
  const [analyzing, setAnalyzing] = useState(false)
  const [analysisMistake, setAnalysisMistake] = useState('')
  const [selectedProblemId, setSelectedProblemId] = useState(() => Number(window.localStorage.getItem('loop-focus-minutes') || 25) <= 15 ? 'two-sum' : 'course-schedule')
  const [captureError, setCaptureError] = useState('')
  const [transcriptionError, setTranscriptionError] = useState('')
  const [stuckMoments, setStuckMoments] = useState<Array<{ at: number; source: 'student' | 'silence' }>>([])
  const [customTitle, setCustomTitle] = useState('')
  const [customUrl, setCustomUrl] = useState('')
  const [customProblem, setCustomProblem] = useState<PracticeProblem | null>(null)
  const [code, setCode] = useState(internalStarters['course-schedule'])
  const [runningCode, setRunningCode] = useState(false)
  const [testResult, setTestResult] = useState<TestResult | null>(null)
  const [hintOpen, setHintOpen] = useState(false)
  const [hintInput, setHintInput] = useState('')
  const [hintMessages, setHintMessages] = useState<Array<{ role: 'user' | 'loop'; text: string }>>([])
  const [askingHint, setAskingHint] = useState(false)
  const mediaRecorder = useRef<MediaRecorder | null>(null)
  const displayStream = useRef<MediaStream | null>(null)
  const microphoneStream = useRef<MediaStream | null>(null)
  const recognition = useRef<SpeechRecognitionLike | null>(null)
  const audioContext = useRef<AudioContext | null>(null)
  const audioMonitor = useRef<number | null>(null)
  const lastNudgeAt = useRef(0)
  const sessionStartedAt = useRef(0)
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const chunks = useRef<Blob[]>([])

  const selectedProblem = customProblem ?? practiceProblems.find((problem) => problem.id === selectedProblemId) ?? practiceProblems[0]

  const selectProblem = (id: string) => {
    if (recording || analyzing) return
    setSelectedProblemId(id)
    setCode(internalStarters[id] ?? `class Solution {\n    // Paste or write your ${practiceProblems.find((problem) => problem.id === id)?.name || 'solution'} here\n}`)
    setTestResult(null)
    setRemaining(Number(window.localStorage.getItem('loop-focus-minutes') || 25) * 60)
    setTimerMode('focus')
    setRunning(false)
    setTranscript('')
    setRecordingUrl('')
    setCustomProblem(null)
  }

  const useCustomProblem = () => {
    const title = customTitle.trim() || customUrl.split('/').filter(Boolean).pop()?.replace(/-/g, ' ') || 'Custom problem'
    if (!customUrl.trim()) return
    const problem: PracticeProblem = { id: `custom-${Date.now()}`, name: title, category: 'Custom', difficulty: 'Medium', companies: ['Your choice'], prompt: `Work through ${title} in Loop and explain your reasoning as you solve.`, url: customUrl.trim() }
    setCustomProblem(problem)
    setSelectedProblemId(problem.id)
    setCode('// Paste your solution here.\n')
    setTestResult(null)
    setRemaining(Number(window.localStorage.getItem('loop-focus-minutes') || 25) * 60)
    setTimerMode('focus')
    setRunning(false)
    setTranscript('')
    setRecordingUrl('')
  }

  const runInternalTests = async () => {
    const problemId = selectedProblem.id
    if (!internalStarters[problemId]) {
      setTestResult({ passed: 0, total: 0, error: 'This custom problem does not have a Loop test suite yet. Add a test adapter before running it internally.', details: [] })
      return
    }
    setRunningCode(true)
    setTestResult(null)
    try {
      const result = await requestJson<Partial<TestResult>>('/api/run-diagnostic', { language: 'Java', problemId, code })
      setTestResult({ passed: result.passed ?? 0, total: result.total ?? 6, error: result.error ?? null, details: result.details ?? [] })
    } catch (caught) {
      console.error('[loop] internal test run failed', caught)
      setTestResult({ passed: 0, total: 6, error: caught instanceof Error ? caught.message : 'The internal runner is unavailable.', details: [] })
    } finally {
      setRunningCode(false)
    }
  }

  const askHint = async (event?: React.FormEvent) => {
    event?.preventDefault()
    const question = hintInput.trim() || 'Give me the next hint without revealing the solution.'
    setHintMessages((messages) => [...messages, { role: 'user', text: question }])
    setHintInput('')
    setAskingHint(true)
    try {
      const result = await requestJson<{ answer?: string }>('/api/hint', { problem: selectedProblem, code, testResult, messages: hintMessages })
      setHintMessages((messages) => [...messages, { role: 'loop', text: result.answer || 'Trace the smallest failing example and name the invariant.' }])
    } catch (caught) {
      console.error('[loop] hint request failed', caught)
      setHintMessages((messages) => [...messages, { role: 'loop', text: caught instanceof Error ? caught.message : 'The hint service is unavailable right now.' }])
    } finally {
      setAskingHint(false)
    }
  }

  useEffect(() => {
    if (!running || remaining <= 0) return
    const timer = window.setInterval(() => setRemaining((value) => value - 1), 1000)
    return () => window.clearInterval(timer)
  }, [running, remaining])

  useEffect(() => {
    if (remaining !== 0) return
    setRunning(false)
    if (timerMode === 'focus') {
      setTimerMode('break')
      setRemaining(5 * 60)
    } else {
      setTimerMode('focus')
      setRemaining(25 * 60)
    }
  }, [remaining, timerMode])

  useEffect(() => () => {
    displayStream.current?.getTracks().forEach((track) => track.stop())
    microphoneStream.current?.getTracks().forEach((track) => track.stop())
    recognition.current?.stop()
    if (audioMonitor.current !== null) window.clearInterval(audioMonitor.current)
    void audioContext.current?.close()
    if (recordingUrl) URL.revokeObjectURL(recordingUrl)
  }, [recordingUrl])

  const startSpeech = () => {
    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition
    if (!Recognition) {
      setTranscriptionError('This browser does not support speech recognition, so your spoken reasoning will not be transcribed.')
      return
    }
    const speech = new Recognition()
    speech.continuous = true
    speech.interimResults = true
    speech.lang = 'en-US'
    speech.onresult = (event) => {
      let words = ''
      for (let index = 0; index < event.results.length; index += 1) words += `${event.results[index][0].transcript} `
      setTranscript(words.trim())
    }
    speech.onerror = (event) => {
      console.error('[loop] speech recognition error', event)
      setTranscriptionError(`Speech transcription stopped${event?.error ? ` (${event.error})` : ''}. Your session still records, but the transcript may be incomplete.`)
    }
    try {
      speech.start()
      recognition.current = speech
    } catch (error) {
      console.error('[loop] speech recognition could not start', error)
      setTranscriptionError('Speech transcription could not start, so your session will be scored without a transcript.')
    }
  }

  const startVoiceMonitor = (stream: MediaStream) => {
    let context: AudioContext
    try {
      context = new AudioContext()
    } catch (error) {
      console.error('[loop] voice monitor could not start', error)
      setTranscriptionError('Loop could not monitor your microphone, so long silences will not be flagged in this session.')
      return
    }
    const analyser = context.createAnalyser()
    analyser.fftSize = 512
    context.createMediaStreamSource(stream).connect(analyser)
    const samples = new Uint8Array(analyser.fftSize)
    let silentSeconds = 0
    audioContext.current = context
    audioMonitor.current = window.setInterval(() => {
      analyser.getByteTimeDomainData(samples)
      let energy = 0
      for (const sample of samples) {
        const normalized = (sample - 128) / 128
        energy += normalized * normalized
      }
      const speaking = Math.sqrt(energy / samples.length) > 0.025
      silentSeconds = speaking ? 0 : silentSeconds + 1
      if (silentSeconds >= 20 && Date.now() - lastNudgeAt.current > 45_000) {
        setStuckMoments((moments) => [...moments, { at: Math.max(0, Math.round((Date.now() - sessionStartedAt.current) / 1000)), source: 'silence' }])
        lastNudgeAt.current = Date.now()
      }
    }, 1_000)
  }

  const startRecording = async () => {
    try {
      setCaptureError('')
      setTranscriptionError('')
      const screen = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 15 }, audio: false })
      const microphone = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true }, video: false })
      const combined = new MediaStream([...screen.getVideoTracks(), ...microphone.getAudioTracks()])
      displayStream.current = screen
      microphoneStream.current = microphone
      if (videoRef.current) videoRef.current.srcObject = combined
      const preferredType = 'video/webm;codecs=vp9,opus'
      const mimeType = MediaRecorder.isTypeSupported(preferredType) ? preferredType : 'video/webm'
      const recorder = new MediaRecorder(combined, { mimeType })
      chunks.current = []
      recorder.ondataavailable = (event) => event.data.size && chunks.current.push(event.data)
      recorder.onstop = () => {
        const blob = new Blob(chunks.current, { type: recorder.mimeType })
        setRecordingUrl(URL.createObjectURL(blob))
      }
      recorder.onerror = (event) => {
        console.error('[loop] media recorder error', event)
        setCaptureError('The screen recording stopped unexpectedly. Restart the capture to keep a replay of this session.')
        stopRecording()
      }
      recorder.start(1000)
      mediaRecorder.current = recorder
      sessionStartedAt.current = Date.now()
      setStuckMoments([])
      lastNudgeAt.current = Date.now()
      screen.getVideoTracks()[0].addEventListener('ended', stopRecording)
      startVoiceMonitor(microphone)
      startSpeech()
      setRecording(true)
      setRunning(true)
    } catch (error) {
      console.error('[loop] session capture could not start', error)
      displayStream.current?.getTracks().forEach((track) => track.stop())
      microphoneStream.current?.getTracks().forEach((track) => track.stop())
      const denied = error instanceof DOMException && (error.name === 'NotAllowedError' || error.name === 'SecurityError')
      setCaptureError(denied
        ? 'Screen and microphone permission are both required for a coached session.'
        : `Loop could not start the session capture: ${error instanceof Error ? error.message : 'unknown capture error'}.`)
      setRecording(false)
    }
  }

  const stopRecording = () => {
    if (mediaRecorder.current?.state === 'recording') mediaRecorder.current.stop()
    displayStream.current?.getTracks().forEach((track) => track.stop())
    microphoneStream.current?.getTracks().forEach((track) => track.stop())
    recognition.current?.stop()
    if (audioMonitor.current !== null) window.clearInterval(audioMonitor.current)
    audioMonitor.current = null
    void audioContext.current?.close()
    audioContext.current = null
    setRecording(false)
  }

  const complete = () => {
    stopRecording()
    setRunning(false)
    const lower = transcript.toLowerCase()
    const insight = stuckMoments.length > 0
      ? `Paused at ${formatTime(stuckMoments[0].at)} and needed a prompt to continue. State the invariant and trace a minimal edge case before rewriting code.`
      : !lower.includes('edge') && !lower.includes('test')
        ? 'Did not verbalize edge-case testing. Add a small failing example before the final submission.'
        : !lower.includes('complex') && !lower.includes('o of')
          ? 'Did not state time and space complexity during the explanation.'
          : 'No major communication gap detected. Add one more independent transfer problem to confirm the pattern.'
    setAnalysisMistake(insight)
    setAnalyzing(true)
    window.setTimeout(() => {
        onComplete(insight, selectedProblem.name, selectedProblem)
      setAnalyzing(false)
      setSessionDone(true)
    }, 1_800)
  }

  const feedback = useMemo(() => {
    const lower = transcript.toLowerCase()
    return [
      lower.includes('complex') || lower.includes('o of') ? 'You discussed complexity aloud.' : 'State time and space complexity before implementation.',
      lower.includes('edge') || lower.includes('test') ? 'You verbalized at least one testing step.' : 'Create edge cases before declaring the solution complete.',
      transcript.split(' ').length > 25 ? 'Your reasoning trace contains enough evidence for review.' : 'Explain the invariant continuously; long silent periods hide your reasoning.',
      stuckMoments.length > 0
        ? `${stuckMoments.length} potential blocker${stuckMoments.length === 1 ? ' was' : 's were'} marked for timeline review; the first appeared at ${formatTime(stuckMoments[0].at)}.`
        : 'No blocker was marked. Use “I’m stuck” when your reasoning stops so Loop can review that exact moment.',
    ]
  }, [transcript, stuckMoments])

  return (
    <div className="app-shell practice-shell">
      <Sidebar active="practice" onNavigate={onNavigate} dueCount={dueCount} />
      <main className="practice-main">
        <header className="practice-header">
          <div><button className="back-link" onClick={onBack}>← Today</button><h1>Pick a problem</h1></div>
          <div className={`session-status ${recording ? 'live' : ''}`}><span />{recording ? 'Recording this session' : 'Recording is off'}</div>
        </header>

        <section className="practice-layout">
          <div className="practice-primary">
            <article className="problem-brief">
              <div className="problem-topline"><div><Pill tone="amber">{selectedProblem.difficulty}</Pill><Pill>{selectedProblem.category}</Pill></div></div>
              <h2>{selectedProblem.name}</h2>
              <p>{selectedProblem.prompt}</p>
              <div className="brief-actions"><a className="secondary-button" href={selectedProblem.url} target="_blank">Problem link <ExternalLink size={15} /></a></div>
              <div className="privacy-note"><Eye size={15} /><span>You choose the tab or window and approve microphone access. Loop never starts recording without this button.</span></div>
              {captureError && <div className="capture-error" role="alert">{captureError}</div>}
              {transcriptionError && <div className="capture-error" role="alert">{transcriptionError}</div>}
            </article>

            <article className="capture-panel">
              <div className="capture-header"><h3><Video size={18} /> Session capture</h3><span>{recording ? 'Live preview' : 'Waiting for permission'}</span></div>
              <div className="video-stage">
                <video ref={videoRef} autoPlay muted playsInline />
                {!recording && !recordingUrl && <div className="video-empty"><ScreenShare size={34} /><strong>Your selected LeetCode tab appears here</strong><span>Chrome will ask exactly what you want to share.</span></div>}
                {recordingUrl && !recording && <div className="video-empty complete"><Check size={34} /><strong>Recording ready for review</strong><a href={recordingUrl} download="loop-practice-session.webm">Save local recording</a></div>}
              </div>
              <div className="transcript-box">
                <div><Mic size={16} /><strong>Live reasoning transcript</strong><span>{window.SpeechRecognition || window.webkitSpeechRecognition ? 'Chrome speech recognition' : 'Not supported in this browser'}</span></div>
                <p>{transcript || 'Talk through your assumptions and approach. Your transcript will appear here while recording…'}</p>
              </div>
            </article>
          </div>

          <aside className="practice-rail">
            <article className="practice-picker">
              <div className="picker-heading"><span className="eyebrow">Pick a problem</span><span>{Number(window.localStorage.getItem('loop-focus-minutes') || 25)} min</span></div>
              <div className="picker-list">
                {practiceProblems.map((problem, index) => <div className={`picker-row ${selectedProblem.id === problem.id ? 'selected' : ''}`} key={problem.id}><button disabled={recording || analyzing} onClick={() => selectProblem(problem.id)}><span className="picker-number">{String(index + 1).padStart(2, '0')}</span><span><strong>{problem.name}</strong><small>{problem.difficulty} · {problem.category}</small></span><ChevronRight size={14} /></button><a href={problem.url} target="_blank" rel="noreferrer">link</a></div>)}
              </div>
            </article>
            <button className="complete-button" onClick={complete}><Check size={17} /> Finish and analyze</button>
          </aside>
        </section>

        {sessionDone && (
          <div className="modal-backdrop">
            <section className="feedback-modal">
              <button className="modal-close" onClick={() => setSessionDone(false)}><X size={18} /></button>
              <Pill tone="green"><Check size={13} /> Session captured</Pill>
              <h2>Your first evidence-based review</h2>
              <p>Loop analyzed the transcript, blocker moments, and session events before updating your problem log.</p>
              <div className="mistake-result"><span>Generated mistake</span><p>{analysisMistake}</p></div>
              <div className="feedback-list">{feedback.map((item, index) => <div key={item}><span>{index + 1}</span><p>{item}</p></div>)}</div>
              <div className="next-review"><RotateCcw size={18} /><p><strong>Scheduled again in 1 day</strong><span>Next time, you’ll get a different cycle-detection problem to test transfer.</span></p></div>
              <button className="primary-button wide" onClick={onBack}>Save to dashboard <ArrowRight size={16} /></button>
            </section>
          </div>
        )}
        {analyzing && (
          <div className="analysis-banner"><span className="analysis-spinner" /><div><strong>Analyzing your session</strong><p>Reading the transcript, replay markers, and reasoning gaps…</p></div></div>
        )}
        {hintOpen && <aside className="hint-drawer"><div className="hint-drawer-header"><div><span className="eyebrow">Loop hint chat</span><h2>{selectedProblem.name}</h2></div><button onClick={() => setHintOpen(false)}><X size={17} /></button></div><div className="hint-messages">{hintMessages.length === 0 && <p className="hint-empty">Ask for a nudge. Loop will see your current code and the latest test result, but it will not reveal the full solution.</p>}{hintMessages.map((message, index) => <div key={`${message.role}-${index}`} className={`hint-message ${message.role}`}><span>{message.role === 'loop' ? 'LOOP' : 'YOU'}</span><p>{message.text}</p></div>)}</div><form className="hint-form" onSubmit={askHint}><input value={hintInput} onChange={(event) => setHintInput(event.target.value)} placeholder="What part feels unclear?" disabled={askingHint} /><button disabled={askingHint}>{askingHint ? 'Thinking…' : 'Send'}</button></form><button className="hint-quick" onClick={() => void askHint()} disabled={askingHint}>Give me the next hint</button></aside>}
      </main>
    </div>
  )
}

export default function App() {
  const savedUsername = window.localStorage.getItem('loop-username') || undefined
  const saved = readStored<Profile | null>('loop-profile', null)
  const savedProfile: Profile = saved ? { ...defaultProfile, ...saved, username: saved.username || savedUsername } : { ...defaultProfile, username: savedUsername }
  const authToken = window.localStorage.getItem('loop-auth-token')
  const [screen, setScreen] = useState<Screen>(authToken ? (saved ? 'dashboard' : 'onboarding') : 'auth')
  const [profile, setProfile] = useState<Profile>(savedProfile)
  const [syncError, setSyncError] = useState('')
  const [topics, setTopics] = useState<Topic[]>(() => readStored<Topic[]>('loop-topics', roadmap))
  const [reviewItems, setReviewItems] = useState<ReviewItem[]>(() => readStored<ReviewItem[]>('loop-reviews', reviews))

  const syncAccount = (nextProfile: Profile, nextReviews = reviewItems, nextTopics = topics) => {
    const token = window.localStorage.getItem('loop-auth-token')
    if (!token) return
    // Progress is kept in localStorage as well, so a failed sync is reported instead of thrown away.
    requestJson('/api/auth/sync', { profile: nextProfile, reviews: nextReviews, topics: nextTopics }, { headers: { Authorization: `Bearer ${token}` } })
      .then(() => setSyncError(''))
      .catch((error: unknown) => {
        console.error('[loop] account sync failed', error)
        setSyncError(`Your progress is saved on this device but did not reach your account: ${error instanceof Error ? error.message : 'sync failed'}`)
      })
  }

  const authenticated = (user: AuthUser, token: string) => {
    window.localStorage.setItem('loop-auth-token', token)
    window.localStorage.setItem('loop-username', user.username)
    const nextProfile = user.profile ? { ...defaultProfile, ...user.profile, username: user.username, email: user.email } : { ...defaultProfile, username: user.username, email: user.email }
    setProfile(nextProfile)
    window.localStorage.setItem('loop-profile', JSON.stringify(nextProfile))
    if (user.reviews) { setReviewItems(user.reviews); window.localStorage.setItem('loop-reviews', JSON.stringify(user.reviews)) } else { setReviewItems(reviews); window.localStorage.setItem('loop-reviews', JSON.stringify(reviews)) }
    if (user.topics) { setTopics(user.topics); window.localStorage.setItem('loop-topics', JSON.stringify(user.topics)) } else { setTopics(roadmap); window.localStorage.setItem('loop-topics', JSON.stringify(roadmap)) }
    setScreen(user.profile ? 'dashboard' : 'onboarding')
  }

  const beginDiagnostic = (nextProfile: Profile) => {
    setProfile(nextProfile)
    window.localStorage.setItem('loop-profile', JSON.stringify(nextProfile))
    syncAccount(nextProfile, reviewItems, topics)
    setScreen('diagnostic')
  }

  const finishDiagnostic = (questionScores: number[]) => {
    const mastery = Math.max(0, Math.min(100, Math.round(questionScores.reduce((sum, value) => sum + value, 0) / questionScores.length)))
    const adjusted: Topic[] = roadmap.map((topic) => topic.name === 'Arrays & Hashing'
      ? { ...topic, mastery, state: mastery >= 80 ? 'strong' : 'learning' }
      : topic)
    setTopics(adjusted)
    const attemptedNames = ['Two Sum', 'Contains Duplicate']
    const today = new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
    const attempted = reviewItems.map((item) => {
      const attemptIndex = attemptedNames.indexOf(item.name)
      if (attemptIndex < 0) return item
      const lastScore = questionScores[attemptIndex]
      return {
        ...item,
        lastScore,
        date: today,
        redone: item.date && item.date !== '—' ? today : item.redone,
        status: lastScore === 100 ? 'Mastered' as const : lastScore > 0 ? 'Learning' as const : 'Review' as const,
        due: lastScore === 100 ? 'In 7 days' : 'Tomorrow',
        interval: lastScore === 100 ? '7 days' : '1 day',
        updatedAt: new Date().toISOString(),
      }
    })
    setReviewItems(attempted)
    window.localStorage.setItem('loop-profile', JSON.stringify(profile))
    window.localStorage.setItem('loop-score', String(mastery))
    window.localStorage.setItem('loop-topics', JSON.stringify(adjusted))
    window.localStorage.setItem('loop-reviews', JSON.stringify(attempted))
    syncAccount(profile, attempted, adjusted)
    setScreen('dashboard')
  }

  const completePractice = (mistake: string, problemName: string, problem: { category: string; difficulty: 'Easy' | 'Medium' | 'Hard'; companies: string[]; url: string }) => {
    const today = new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
    const existing = reviewItems.some((item) => item.name === problemName)
    const updated = existing
      ? reviewItems.map((item) => item.name === problemName
        ? { ...item, status: 'Review' as const, due: 'Tomorrow', interval: '1 day', date: today, redone: today, mistake, updatedAt: new Date().toISOString() }
        : item)
      : [...reviewItems, { id: Math.max(...reviewItems.map((item) => item.id), 0) + 1, category: problem.category, name: problemName, difficulty: problem.difficulty, companies: problem.companies, note: '', status: 'Review' as const, mistake, due: 'Tomorrow', interval: '1 day', date: today, redone: today, resource: problem.url, updatedAt: new Date().toISOString() }]
    setReviewItems(updated)
    window.localStorage.setItem('loop-reviews', JSON.stringify(updated))
    syncAccount(profile, updated, topics)
  }

  const rateReview = (id: number, rating: ReviewRating) => {
    const updated = reviewItems.map((item) => {
      if (item.id !== id) return item
      const currentInterval = item.intervalDays ?? (Number.parseInt(item.interval, 10) || 1)
      const currentEase = item.ease ?? 2.5
      const repetitions = item.repetitions ?? 0
      let days = 1
      let ease = currentEase
      let nextRepetitions = repetitions + 1

      if (rating === 'again') {
        days = 1
        ease = Math.max(1.3, currentEase - 0.2)
        nextRepetitions = 0
      } else if (rating === 'hard') {
        days = Math.max(2, Math.ceil(currentInterval * 1.2))
        ease = Math.max(1.3, currentEase - 0.15)
      } else if (rating === 'good') {
        days = repetitions === 0 ? 3 : repetitions === 1 ? 7 : Math.max(7, Math.ceil(currentInterval * currentEase))
      } else {
        days = Math.max(7, Math.ceil(currentInterval * currentEase * 1.3))
        ease = Math.min(3.2, currentEase + 0.15)
      }

      const dueDate = new Date()
      dueDate.setDate(dueDate.getDate() + days)
      const due = days === 1 ? 'Tomorrow' : dueDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
      return {
        ...item,
        due,
        dueISO: dueDate.toISOString(),
        interval: `${days} ${days === 1 ? 'day' : 'days'}`,
        intervalDays: days,
        repetitions: nextRepetitions,
        ease,
        date: new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }),
        redone: new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
        updatedAt: new Date().toISOString(),
        status: nextRepetitions >= 3 && rating !== 'again' ? 'Mastered' as const : 'Review' as const,
      }
    })
    setReviewItems(updated)
    window.localStorage.setItem('loop-reviews', JSON.stringify(updated))
    syncAccount(profile, updated, topics)
  }

  const updateNote = (id: number, note: string) => {
    const updated = reviewItems.map((item) => item.id === id ? { ...item, note, updatedAt: new Date().toISOString() } : item)
    setReviewItems(updated)
    window.localStorage.setItem('loop-reviews', JSON.stringify(updated))
    syncAccount(profile, updated, topics)
  }

  const updateMistake = (id: number, mistake: string) => {
    const updated = reviewItems.map((item) => item.id === id ? { ...item, mistake, updatedAt: new Date().toISOString() } : item)
    setReviewItems(updated)
    window.localStorage.setItem('loop-reviews', JSON.stringify(updated))
    syncAccount(profile, updated, topics)
  }
  const updateItem = (id: number, patch: Partial<ReviewItem>) => {
    const updated = reviewItems.map((item) => item.id === id ? { ...item, ...patch, updatedAt: new Date().toISOString() } : item)
    setReviewItems(updated)
    window.localStorage.setItem('loop-reviews', JSON.stringify(updated))
    syncAccount(profile, updated, topics)
  }

  const banner = syncError
    ? <div className="sync-banner" role="alert"><p>{syncError}</p><button onClick={() => setSyncError('')} aria-label="Dismiss sync warning"><X size={14} /></button></div>
    : null

  const current = screen === 'auth' ? <AuthGate onAuthenticated={authenticated} />
    : screen === 'onboarding' ? <Onboarding onStart={beginDiagnostic} />
    : screen === 'diagnostic' ? <Diagnostic profile={profile} onFinish={finishDiagnostic} />
    : screen === 'practice' ? <Practice onBack={() => setScreen('dashboard')} onComplete={completePractice} onNavigate={setScreen} dueCount={reviewItems.filter((item) => item.due === 'Today' || item.due === 'Overdue').length} />
    : screen === 'chat' ? <LoopChat profile={profile} reviewItems={reviewItems} topics={topics} onNavigate={setScreen} />
    : screen === 'roadmap' ? <RoadmapScreen topics={topics} reviewItems={reviewItems} onNavigate={setScreen} />
    : screen === 'reviews' ? <ReviewQueueScreen items={reviewItems} onRate={rateReview} onNavigate={setScreen} />
    : <Dashboard profile={profile} reviewItems={reviewItems} topics={topics} onNavigate={setScreen} onUpdateNote={updateNote} onUpdateMistake={updateMistake} onUpdateItem={updateItem} />

  return <>{banner}{current}</>
}
