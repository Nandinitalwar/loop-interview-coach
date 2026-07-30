import http from 'node:http'
import { spawn } from 'node:child_process'
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import os from 'node:os'
import path from 'node:path'
import { createServer as createViteServer } from 'vite'
import { getProblemCollectorSnapshot, runProblemCollector, startProblemCollector } from './problem-collector.mjs'
import { buildHarness, fallbackAsk, fallbackHint, publicUser, suites } from './server-lib.mjs'

const host = '127.0.0.1'
const port = 5173
const maxOutput = 32_000
const dataDirectory = path.join(process.cwd(), '.loop-data')
mkdirSync(dataDirectory, { recursive: true })
const authDb = new DatabaseSync(path.join(dataDirectory, 'loop.sqlite'))
authDb.exec(`CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL, email TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL, password_salt TEXT NOT NULL, profile_json TEXT, reviews_json TEXT, topics_json TEXT, created_at TEXT NOT NULL); CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL, expires_at TEXT NOT NULL, FOREIGN KEY(user_id) REFERENCES users(id)); CREATE TABLE IF NOT EXISTS password_resets (token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL, expires_at TEXT NOT NULL, FOREIGN KEY(user_id) REFERENCES users(id));`)

function jsonResponse(res, status, body) {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json')
  res.end(JSON.stringify(body))
}

function hashToken(token) {
  return scryptSync(token, 'loop-session-token', 32).toString('hex')
}

function createSession(userId) {
  const token = randomBytes(32).toString('hex')
  const expires = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString()
  authDb.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)').run(hashToken(token), userId, expires)
  return token
}

function authenticatedUser(req) {
  const header = req.headers.authorization || ''
  const token = header.startsWith('Bearer ') ? header.slice(7) : ''
  if (!token) return null
  const record = authDb.prepare('SELECT users.* FROM sessions JOIN users ON users.id = sessions.user_id WHERE sessions.token_hash = ? AND sessions.expires_at > ?').get(hashToken(token), new Date().toISOString())
  return record ? publicUser(record) : null
}

async function askLoop(body) {
  const repository = getProblemCollectorSnapshot().candidates || []
  const requestedCompany = ['Meta', 'Google', 'Amazon', 'Microsoft', 'Apple', 'Netflix', 'Stripe', 'OpenAI', 'Anthropic'].find((name) => String(body.question || '').toLowerCase().includes(name.toLowerCase()))
  if (requestedCompany && /recent|latest|asked|question|problem|interview|prep/i.test(String(body.question || ''))) {
    const matches = repository.filter((item) => item.companies?.includes(requestedCompany)).sort((a, b) => String(b.publishedAt || b.discoveredAt).localeCompare(String(a.publishedAt || a.discoveredAt)))
    if (matches[0]) return { answer: `The most recent ${requestedCompany} candidate I found is “${matches[0].title}” (${matches[0].mentionCount || 1} mention${(matches[0].mentionCount || 1) === 1 ? '' : 's'}), discovered via ${matches[0].source}. ${matches[0].url}`, source: 'repository' }
    return { answer: `I don't have a verified ${requestedCompany} question in the repository yet. The collector will keep checking configured sources.`, source: 'repository' }
  }
  const fallback = fallbackAsk(body)
  const provider = process.env.GEMINI_API_KEY ? { kind: 'gemini', key: process.env.GEMINI_API_KEY, model: process.env.GEMINI_MODEL || 'gemini-2.0-flash' } : process.env.OPENROUTER_API_KEY ? { kind: 'openrouter', url: 'https://openrouter.ai/api/v1/chat/completions', key: process.env.OPENROUTER_API_KEY, model: process.env.OPENROUTER_MODEL || 'openrouter/free' } : process.env.OPENAI_API_KEY ? { kind: 'openai', url: 'https://api.openai.com/v1/responses', key: process.env.OPENAI_API_KEY, model: process.env.OPENAI_MODEL || 'gpt-5-mini' } : null
  if (!provider) return { answer: fallback, source: 'local' }
  const conversation = (body.conversation || []).slice(-8)
  const context = { question: body.question, conversation, profile: body.profile, reviews: body.reviews, topics: body.topics, repository: repository.slice(0, 40) }
  if (provider.kind === 'gemini') {
    try {
      const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${provider.model}:generateContent?key=${provider.key}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ systemInstruction: { parts: [{ text: 'You are Loop, a thoughtful interview coach. Answer follow-ups directly, ask one clarifying question when needed, and never invent progress.' }] }, contents: [{ role: 'user', parts: [{ text: JSON.stringify(context) }] }] }) })
      const data = await response.json(); const answer = data.candidates?.[0]?.content?.parts?.map((part) => part.text || '').join('').trim()
      if (response.ok && answer) return { answer, source: 'llm' }
    } catch { /* local fallback */ }
    return { answer: fallback, source: 'local' }
  }
  if (process.env.OPENROUTER_API_KEY) {
    try {
      const response = await fetch(provider.url, { method: 'POST', headers: { Authorization: `Bearer ${provider.key}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ model: provider.model, messages: [{ role: 'system', content: 'You are Loop, a concise interview-prep coach. Answer the latest follow-up using the conversation. Use only supplied data; never invent results.' }, ...conversation.map((message) => ({ role: message.role === 'loop' ? 'assistant' : 'user', content: message.text })), { role: 'user', content: JSON.stringify(context) }] }) })
      const data = await response.json()
      const answer = data.choices?.[0]?.message?.content?.trim()
      if (response.ok && answer) return { answer, source: 'llm' }
    } catch { /* local answer below */ }
    return { answer: fallback, source: 'local' }
  }
  try {
    const response = await fetch('https://api.openai.com/v1/responses', { method: 'POST', headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ model: process.env.OPENAI_MODEL || 'gpt-5-mini', input: [{ role: 'system', content: 'You are Loop, a concise interview-prep coach. Use only the supplied progress data. Recommend one concrete next action and explain why. Never invent test results.' }, { role: 'user', content: JSON.stringify({ question: body.question, profile: body.profile, reviews: (body.reviews || []).slice(0, 20), topics: (body.topics || []).slice(0, 18) }) }], max_output_tokens: 220 }) })
    const data = await response.json()
    const answer = data.output_text || data.output?.flatMap((item) => item.content || []).map((part) => part.text || '').join('').trim()
    if (response.ok && answer) return { answer, source: 'llm' }
  } catch {
    // The local answer keeps the product usable when the model is unavailable.
  }
  return { answer: fallback, source: 'local' }
}

async function rememberWithMem0(userId, memories) {
  if (!process.env.MEM0_API_KEY || !memories?.length) return
  try {
    await fetch(process.env.MEM0_API_URL || 'https://api.mem0.ai/v1/memories', { method: 'POST', headers: { Authorization: `Token ${process.env.MEM0_API_KEY}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ user_id: String(userId), messages: memories.map((text) => ({ role: 'user', content: text })) }) })
  } catch { /* local SQLite remains the source of truth when Mem0 is unavailable */ }
}

async function sendTwilioReminder({ to, body }) {
  if (!process.env.TWILIO_ACCOUNT_SID || !process.env.TWILIO_AUTH_TOKEN || !process.env.TWILIO_FROM_NUMBER) throw new Error('Twilio is not configured.')
  const auth = Buffer.from(`${process.env.TWILIO_ACCOUNT_SID}:${process.env.TWILIO_AUTH_TOKEN}`).toString('base64')
  const form = new URLSearchParams({ To: to, From: process.env.TWILIO_FROM_NUMBER, Body: body })
  const response = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${process.env.TWILIO_ACCOUNT_SID}/Messages.json`, { method: 'POST', headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/x-www-form-urlencoded' }, body: form })
  if (!response.ok) throw new Error('Twilio could not send the reminder.')
  return response.json()
}

async function hintLoop(body) {
  const fallback = fallbackHint(body)
  if (!process.env.OPENAI_API_KEY) return { answer: fallback, source: 'local' }
  try {
    const response = await fetch('https://api.openai.com/v1/responses', { method: 'POST', headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ model: process.env.OPENAI_MODEL || 'gpt-5-mini', input: [{ role: 'system', content: 'You are a Socratic coding-interview hint coach. Give exactly one concise hint, never the full solution, and use the current code and test result. Increase specificity only when the student asks again.' }, { role: 'user', content: JSON.stringify({ problem: body.problem, code: String(body.code || '').slice(0, 12000), testResult: body.testResult, messages: (body.messages || []).slice(-6) }) }], max_output_tokens: 180 }) })
    const data = await response.json()
    const answer = data.output_text || data.output?.flatMap((item) => item.content || []).map((part) => part.text || '').join('').trim()
    if (response.ok && answer) return { answer, source: 'llm' }
  } catch {
    // Fall back to a deterministic Socratic hint when the model is unavailable.
  }
  return { answer: fallback, source: 'local' }
}

function runProcess(command, args, cwd, timeoutMs = 6_000) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd, env: process.env })
    let stdout = ''
    let stderr = ''
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL') }, timeoutMs)
    child.stdout.on('data', (chunk) => { if (stdout.length < maxOutput) stdout += chunk })
    child.stderr.on('data', (chunk) => { if (stderr.length < maxOutput) stderr += chunk })
    child.on('error', (error) => { stderr += error.message })
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr, timedOut }) })
  })
}

const sandboxImages = {
  Java: process.env.LOOP_JAVA_IMAGE || 'eclipse-temurin:21-jdk',
  Python: process.env.LOOP_PYTHON_IMAGE || 'python:3.12-slim',
  JavaScript: process.env.LOOP_JAVASCRIPT_IMAGE || 'node:22-bookworm-slim',
  'C++': process.env.LOOP_CPP_IMAGE || 'gcc:14-bookworm',
  Go: process.env.LOOP_GO_IMAGE || 'golang:1.23-bookworm',
}

function runSandboxProcess(command, args, cwd, language, timeoutMs = 6_000) {
  const image = sandboxImages[language]
  if (!image) return Promise.resolve({ code: 127, stdout: '', stderr: 'No sandbox image configured.', timedOut: false })
  const dockerArgs = [
    'run', '--rm', '--network', 'none', '--memory', '256m', '--cpus', '1', '--pids-limit', '64',
    '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
    '--tmpfs', '/tmp:rw,noexec,nosuid,size=64m', '-v', `${cwd}:/workspace:rw`, '-w', '/workspace',
    image, command, ...args,
  ]
  return runProcess('docker', dockerArgs, cwd, timeoutMs)
}

async function executeDiagnostic({ language, problemId, code }) {
  if (typeof code !== 'string' || code.length > 50_000) throw new Error('Code must be between 1 and 50,000 characters.')
  const harness = buildHarness(language, problemId, code)
  const runDir = await mkdtemp(path.join(os.tmpdir(), 'loop-run-'))
  try {
    await writeFile(path.join(runDir, harness.file), harness.source)
    const runner = process.env.RUNNER_MODE === 'local' ? runProcess : (cmd, args, dir, timeout) => runSandboxProcess(cmd, args, dir, language, timeout)
    if (harness.compile) {
      const compiled = await runner(harness.compile[0], harness.compile[1], runDir, 15_000)
      if (compiled.code !== 0 || compiled.timedOut) return { passed: 0, total: compiled.timedOut || /docker api|docker daemon/i.test(compiled.stderr) ? 0 : suites[problemId].length, error: compiled.timedOut ? 'Compilation timed out.' : compiled.stderr.slice(0, 2_000) || 'Container runner unavailable. Start Docker and retry.', details: [] }
    }
    const executed = await runner(harness.run[0], harness.run[1], runDir)
    if (executed.timedOut) return { passed: 0, total: suites[problemId].length, error: 'Execution exceeded the 6-second limit.', details: [] }
    const outcomes = new Map()
    for (const match of executed.stdout.matchAll(/LOOP_RESULT:(\d+):(PASS|FAIL)/g)) outcomes.set(Number(match[1]), match[2] === 'PASS')
    const details = suites[problemId].map((test, index) => ({ label: test.label, passed: outcomes.get(index) === true }))
    return { passed: details.filter((test) => test.passed).length, total: details.length, error: executed.code === 0 ? null : executed.stderr.slice(0, 2_000), details }
  } finally {
    await rm(runDir, { recursive: true, force: true })
  }
}

async function readJson(req) {
  let body = ''
  for await (const chunk of req) {
    body += chunk
    if (body.length > 1_000_000) throw new Error('Request is too large.')
  }
  return JSON.parse(body)
}

const vite = await createViteServer({ server: { middlewareMode: true }, appType: 'spa' })
const server = http.createServer(async (req, res) => {
  if (req.method === 'POST' && (req.url === '/api/auth/signup' || req.url === '/api/auth/login')) {
    try {
      const body = await readJson(req)
      const email = String(body.email || '').trim().toLowerCase()
      const password = String(body.password || '')
      const username = String(body.username || '').trim()
      if (!email.includes('@') || password.length < 8 || (req.url.endsWith('signup') && username.length < 2)) return jsonResponse(res, 400, { error: 'Use a valid email, a username, and a password with at least 8 characters.' })
      let user
      if (req.url.endsWith('signup')) {
        const salt = randomBytes(16).toString('hex')
        const hash = scryptSync(password, salt, 64).toString('hex')
        try {
          const result = authDb.prepare('INSERT INTO users (username, email, password_hash, password_salt, created_at) VALUES (?, ?, ?, ?, ?)').run(username, email, hash, salt, new Date().toISOString())
          user = authDb.prepare('SELECT * FROM users WHERE id = ?').get(Number(result.lastInsertRowid))
        } catch {
          return jsonResponse(res, 409, { error: 'An account with that email already exists.' })
        }
      } else {
        user = authDb.prepare('SELECT * FROM users WHERE email = ?').get(email)
        if (!user) return jsonResponse(res, 401, { error: 'Email or password is incorrect.' })
        const expected = Buffer.from(user.password_hash, 'hex')
        const actual = scryptSync(password, user.password_salt, 64)
        if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return jsonResponse(res, 401, { error: 'Email or password is incorrect.' })
      }
      return jsonResponse(res, 200, { token: createSession(user.id), user: publicUser(user) })
    } catch (error) {
      return jsonResponse(res, 400, { error: error instanceof Error ? error.message : 'Authentication failed.' })
    }
  }
  if (req.method === 'POST' && req.url === '/api/auth/request-reset') {
    const body = await readJson(req)
    const email = String(body.email || '').trim().toLowerCase()
    const user = authDb.prepare('SELECT id FROM users WHERE email = ?').get(email)
    if (!user) return jsonResponse(res, 200, { ok: true })
    const token = randomBytes(32).toString('hex')
    authDb.prepare('INSERT INTO password_resets (token_hash, user_id, expires_at) VALUES (?, ?, ?)').run(hashToken(token), user.id, new Date(Date.now() + 15 * 60 * 1000).toISOString())
    return jsonResponse(res, 200, { ok: true, resetToken: token, developmentOnly: true })
  }
  if (req.method === 'POST' && req.url === '/api/auth/reset-password') {
    const body = await readJson(req)
    const token = String(body.token || '')
    const password = String(body.password || '')
    if (password.length < 8) return jsonResponse(res, 400, { error: 'Password must be at least 8 characters.' })
    const reset = authDb.prepare('SELECT * FROM password_resets WHERE token_hash = ? AND expires_at > ?').get(hashToken(token), new Date().toISOString())
    if (!reset) return jsonResponse(res, 400, { error: 'This reset link is invalid or expired.' })
    const salt = randomBytes(16).toString('hex')
    authDb.prepare('UPDATE users SET password_hash = ?, password_salt = ? WHERE id = ?').run(scryptSync(password, salt, 64).toString('hex'), salt, reset.user_id)
    authDb.prepare('DELETE FROM password_resets WHERE token_hash = ?').run(hashToken(token))
    return jsonResponse(res, 200, { ok: true })
  }
  if (req.method === 'POST' && req.url === '/api/auth/sync') {
    const user = authenticatedUser(req)
    if (!user) return jsonResponse(res, 401, { error: 'Sign in required.' })
    try {
      const body = await readJson(req)
      authDb.prepare('UPDATE users SET profile_json = ?, reviews_json = ?, topics_json = ? WHERE id = ?').run(JSON.stringify(body.profile || null), JSON.stringify(body.reviews || []), JSON.stringify(body.topics || []), user.id)
      void rememberWithMem0(user.id, (body.reviews || []).filter((item) => item.mistake).slice(0, 10).map((item) => `Mistake on ${item.name}: ${item.mistake}`))
      return jsonResponse(res, 200, { ok: true })
    } catch (error) {
      return jsonResponse(res, 400, { error: error instanceof Error ? error.message : 'Could not save progress.' })
    }
  }
  if (req.method === 'POST' && req.url === '/api/reminders/send') {
    const user = authenticatedUser(req)
    if (!user) return jsonResponse(res, 401, { error: 'Sign in required.' })
    try {
      const body = await readJson(req)
      const profile = body.profile || {}
      if (!profile.phone || profile.reminders === false) return jsonResponse(res, 400, { error: 'Add a phone number and enable reminders first.' })
      await sendTwilioReminder({ to: profile.phone, body: body.message || 'Loop reminder: you have an interview problem ready for practice today.' })
      return jsonResponse(res, 200, { ok: true })
    } catch (error) { return jsonResponse(res, 400, { error: error instanceof Error ? error.message : 'Reminder failed.' }) }
  }
  if (req.method === 'POST' && req.url === '/api/ask-loop') {
    try {
      return jsonResponse(res, 200, await askLoop(await readJson(req)))
    } catch (error) {
      return jsonResponse(res, 400, { error: error instanceof Error ? error.message : 'Ask Loop failed.' })
    }
  }
  if (req.method === 'POST' && req.url === '/api/hint') {
    try {
      return jsonResponse(res, 200, await hintLoop(await readJson(req)))
    } catch (error) {
      return jsonResponse(res, 400, { error: error instanceof Error ? error.message : 'Hint failed.' })
    }
  }
  if (req.method === 'GET' && req.url === '/api/problem-discovery') {
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify(getProblemCollectorSnapshot()))
    return
  }
  if (req.method === 'GET' && req.url.startsWith('/api/problem-repository')) {
    const query = new URL(req.url, `http://${host}:${port}`).searchParams.get('q')?.toLowerCase() || ''
    const candidates = getProblemCollectorSnapshot().candidates || []
    const results = candidates.filter((item) => !query || `${item.title} ${item.snippet} ${(item.companies || []).join(' ')}`.toLowerCase().includes(query)).slice(0, 100)
    return jsonResponse(res, 200, { results, lastRun: getProblemCollectorSnapshot().lastRun, nextRun: getProblemCollectorSnapshot().nextRun })
  }
  if (req.method === 'POST' && req.url === '/api/problem-discovery/run') {
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify(await runProblemCollector()))
    return
  }
  if (req.method === 'POST' && req.url === '/api/run-diagnostic') {
    res.setHeader('Content-Type', 'application/json')
    try {
      const result = await executeDiagnostic(await readJson(req))
      res.statusCode = 200
      res.end(JSON.stringify(result))
    } catch (error) {
      res.statusCode = 400
      res.end(JSON.stringify({ error: error instanceof Error ? error.message : 'Runner failed.' }))
    }
    return
  }
  vite.middlewares(req, res, () => undefined)
})

server.listen(port, host, () => {
  console.log(`Loop MVP running at http://${host}:${port}/`)
  console.log(`Diagnostic execution uses Docker containers by default (RUNNER_MODE=local is an explicit development escape hatch).`)
})

await startProblemCollector()
