import http from 'node:http'
import { spawn } from 'node:child_process'
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import os from 'node:os'
import path from 'node:path'
import { createServer as createViteServer } from 'vite'
import { getProblemCollectorSnapshot, runProblemCollector, startProblemCollector } from './problem-collector.mjs'

const host = '127.0.0.1'
const port = 5173
const maxOutput = 32_000
const isProduction = process.env.NODE_ENV === 'production'
if (process.env.RUNNER_MODE === 'local' && isProduction) throw new Error('RUNNER_MODE=local is a development-only escape hatch and must not run with NODE_ENV=production.')
const useLocalRunner = process.env.RUNNER_MODE === 'local' && !isProduction
const dataDirectory = path.join(process.cwd(), '.loop-data')
mkdirSync(dataDirectory, { recursive: true })
const authDb = new DatabaseSync(path.join(dataDirectory, 'loop.sqlite'))
authDb.exec(`CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL, email TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL, password_salt TEXT NOT NULL, profile_json TEXT, reviews_json TEXT, topics_json TEXT, created_at TEXT NOT NULL); CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL, expires_at TEXT NOT NULL, FOREIGN KEY(user_id) REFERENCES users(id)); CREATE TABLE IF NOT EXISTS password_resets (token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL, expires_at TEXT NOT NULL, FOREIGN KEY(user_id) REFERENCES users(id));`)

function securityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('X-Frame-Options', 'DENY')
  res.setHeader('Referrer-Policy', 'no-referrer')
}

function jsonResponse(res, status, body) {
  res.statusCode = status
  securityHeaders(res)
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('Content-Type', 'application/json')
  res.end(JSON.stringify(body))
}

const rateBuckets = new Map()

function rateLimited(res, key, limit, windowMs) {
  const now = Date.now()
  if (rateBuckets.size > 10_000) for (const [existing, bucket] of rateBuckets) if (bucket.resetAt <= now) rateBuckets.delete(existing)
  const bucket = rateBuckets.get(key)
  if (!bucket || bucket.resetAt <= now) {
    rateBuckets.set(key, { count: 1, resetAt: now + windowMs })
    return false
  }
  bucket.count += 1
  if (bucket.count <= limit) return false
  res.setHeader('Retry-After', String(Math.ceil((bucket.resetAt - now) / 1000)))
  jsonResponse(res, 429, { error: 'Too many requests. Try again shortly.' })
  return true
}

function clientAddress(req) {
  return req.socket.remoteAddress || 'unknown'
}

function hashToken(token) {
  return scryptSync(token, 'loop-session-token', 32).toString('hex')
}

function publicUser(user) {
  return { id: user.id, username: user.username, email: user.email, profile: user.profile_json ? JSON.parse(user.profile_json) : null, reviews: user.reviews_json ? JSON.parse(user.reviews_json) : null, topics: user.topics_json ? JSON.parse(user.topics_json) : null }
}

function createSession(userId) {
  const token = randomBytes(32).toString('hex')
  const expires = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString()
  authDb.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)').run(hashToken(token), userId, expires)
  return token
}

function purgeExpired() {
  const now = new Date().toISOString()
  authDb.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now)
  authDb.prepare('DELETE FROM password_resets WHERE expires_at <= ?').run(now)
}

function authenticatedUser(req) {
  const header = req.headers.authorization || ''
  const token = header.startsWith('Bearer ') ? header.slice(7) : ''
  if (!token) return null
  const record = authDb.prepare('SELECT users.* FROM sessions JOIN users ON users.id = sessions.user_id WHERE sessions.token_hash = ? AND sessions.expires_at > ?').get(hashToken(token), new Date().toISOString())
  return record ? publicUser(record) : null
}

function requireUser(req, res) {
  const user = authenticatedUser(req)
  if (!user) {
    jsonResponse(res, 401, { error: 'Sign in required.' })
    return null
  }
  return user
}

function fallbackAsk({ question, reviews = [], topics = [] }) {
  const lower = String(question || '').toLowerCase()
  const due = reviews.filter((item) => item.due === 'Today' || item.due === 'Overdue')
  const first = due[0] || reviews.find((item) => item.status === 'New') || reviews[0]
  if (lower.includes('today') || lower.includes('work on') || lower.includes('practice')) return first ? `Start with ${first.name}. It is ${first.due === 'Today' || first.due === 'Overdue' ? 'due for a redo' : 'your next new problem'} in ${first.category}. Spend 25 minutes, then write one sentence about the hardest part.` : 'Start with a new Easy problem in Arrays & Hashing, then record a focused session.'
  if (lower.includes('progress') || lower.includes('doing')) {
    const evidenced = topics.filter((topic) => topic.mastery > 0).length
    return `You have ${evidenced} topic${evidenced === 1 ? '' : 's'} with evidence and ${due.length} problem${due.length === 1 ? '' : 's'} due for review. Your next gain will come from completing one redo and recording the mistake.`
  }
  return first ? `I would start with ${first.name}. Ask me about your plan, your mistakes, or what to review next.` : 'Tell me how much time you have and what interview you are targeting.'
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
      const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${provider.model}:generateContent`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': provider.key }, body: JSON.stringify({ systemInstruction: { parts: [{ text: 'You are Loop, a thoughtful interview coach. Answer follow-ups directly, ask one clarifying question when needed, and never invent progress.' }] }, contents: [{ role: 'user', parts: [{ text: JSON.stringify(context) }] }] }) })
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

function isPhoneNumber(value) {
  return /^\+[1-9]\d{7,14}$/.test(value)
}

async function sendTwilioReminder({ to, body }) {
  if (!isPhoneNumber(to)) throw new Error('Save a phone number in E.164 format, for example +14155550123.')
  if (!process.env.TWILIO_ACCOUNT_SID || !process.env.TWILIO_AUTH_TOKEN || !process.env.TWILIO_FROM_NUMBER) throw new Error('Twilio is not configured.')
  const auth = Buffer.from(`${process.env.TWILIO_ACCOUNT_SID}:${process.env.TWILIO_AUTH_TOKEN}`).toString('base64')
  const form = new URLSearchParams({ To: to, From: process.env.TWILIO_FROM_NUMBER, Body: body })
  const response = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${process.env.TWILIO_ACCOUNT_SID}/Messages.json`, { method: 'POST', headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/x-www-form-urlencoded' }, body: form })
  if (!response.ok) throw new Error('Twilio could not send the reminder.')
  return response.json()
}

function fallbackHint({ problem, testResult, messages = [] }) {
  const name = String(problem?.name || 'this problem')
  if (testResult?.error) return `Your submission is not running yet. Read the first compiler or runtime error, fix only that issue, and run the smallest case again.`
  if (testResult && testResult.passed < testResult.total) return `You have ${testResult.passed} of ${testResult.total} tests passing. Which edge case in the failing test list would invalidate your current invariant?`
  if (name === 'Two Sum') return 'What information would let you find the complement of the current value in constant time?'
  if (name === 'Contains Duplicate') return 'Can you represent the values you have already seen so that checking membership is constant time?'
  if (name === 'Course Schedule') return 'What is the difference between a node visited anywhere in the graph and a node visited on the current DFS path?'
  if (messages.length === 0) return `Start by stating the invariant for ${name} in one sentence. What must remain true after each iteration?`
  return 'Trace the smallest failing example by hand. Which variable first stops representing the invariant you stated?'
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

const suites = {
  'two-sum': [
    { input: [2, 7, 11, 15], target: 9, label: 'basic pair' },
    { input: [3, 2, 4], target: 6, label: 'non-adjacent pair' },
    { input: [3, 3], target: 6, label: 'duplicate values' },
    { input: [-3, 4, 3, 90], target: 0, label: 'negative values' },
    { input: [0, 4, 3, 0], target: 0, label: 'two zeroes' },
    { input: [-1, -2, -3, -4, -5], target: -8, label: 'negative target' },
  ],
  'contains-duplicate': [
    { input: [1, 2, 3, 1], expected: true, label: 'duplicate present' },
    { input: [1, 2, 3, 4], expected: false, label: 'all distinct' },
    { input: [1, 1], expected: true, label: 'two equal values' },
    { input: [], expected: false, label: 'empty input' },
    { input: [-1, -2, -1], expected: true, label: 'negative duplicate' },
    { input: [0], expected: false, label: 'single value' },
  ],
  'course-schedule': [
    { courses: 2, prerequisites: [], expected: true, label: 'no prerequisites' },
    { courses: 2, prerequisites: [[1, 0]], expected: true, label: 'single dependency' },
    { courses: 2, prerequisites: [[1, 0], [0, 1]], expected: false, label: 'two-node cycle' },
    { courses: 5, prerequisites: [[1, 0], [2, 1], [3, 2], [4, 3]], expected: true, label: 'long chain' },
    { courses: 3, prerequisites: [[1, 0], [2, 1], [0, 2]], expected: false, label: 'three-node cycle' },
    { courses: 6, prerequisites: [[1, 0], [2, 1], [4, 3], [3, 4]], expected: false, label: 'disconnected cycle' },
  ],
}

function arr(values, language) {
  if (language === 'Java') return `new int[]{${values.join(',')}}`
  if (language === 'C++') return `vector<int>{${values.join(',')}}`
  if (language === 'Go') return `[]int{${values.join(',')}}`
  return JSON.stringify(values)
}

function matrix(values, language) {
  if (language === 'Java') return `new int[][]{${values.map((row) => arr(row, language)).join(',')}}`
  if (language === 'C++') return `vector<vector<int>>{${values.map((row) => arr(row, language)).join(',')}}`
  if (language === 'Go') return `[][]int{${values.map((row) => arr(row, language)).join(',')}}`
  return JSON.stringify(values)
}

function buildHarness(language, problemId, code) {
  const tests = Object.hasOwn(suites, problemId) ? suites[problemId] : null
  if (!tests) throw new Error('Unknown diagnostic problem.')
  const isTwoSum = problemId === 'two-sum'
  const isDuplicate = problemId === 'contains-duplicate'

  if (language === 'Java') {
    const calls = tests.map((test, index) => isTwoSum
      ? `runTwo(${index}, ${arr(test.input, language)}, ${test.target});`
      : isDuplicate
        ? `runDuplicate(${index}, ${arr(test.input, language)}, ${test.expected});`
        : `runCourse(${index}, ${test.courses}, ${matrix(test.prerequisites, language)}, ${test.expected});`).join('\n')
    const helpers = isTwoSum
      ? `static void runTwo(int i, int[] nums, int target) { try { int[] out = new Solution().twoSum(nums, target); boolean ok = out != null && out.length == 2 && out[0] >= 0 && out[1] >= 0 && out[0] < nums.length && out[1] < nums.length && out[0] != out[1] && nums[out[0]] + nums[out[1]] == target; result(i, ok); } catch (Throwable e) { result(i, false); } }`
      : isDuplicate
        ? `static void runDuplicate(int i, int[] nums, boolean expected) { try { result(i, new Solution().containsDuplicate(nums) == expected); } catch (Throwable e) { result(i, false); } }`
        : `static void runCourse(int i, int courses, int[][] prerequisites, boolean expected) { try { result(i, new Solution().canFinish(courses, prerequisites) == expected); } catch (Throwable e) { result(i, false); } }`
    return {
      file: 'Main.java',
      source: `import java.util.*;\n${code}\nclass Main { static void result(int i, boolean ok) { System.out.println("LOOP_RESULT:" + i + ":" + (ok ? "PASS" : "FAIL")); } ${helpers} public static void main(String[] args) { ${calls} } }`,
      compile: ['javac', ['Main.java']],
      run: ['java', ['Main']],
    }
  }

  if (language === 'Python') {
    const calls = tests.map((test, index) => isTwoSum
      ? `run_two(${index}, ${JSON.stringify(test.input)}, ${test.target})`
      : isDuplicate
        ? `run_duplicate(${index}, ${JSON.stringify(test.input)}, ${test.expected ? 'True' : 'False'})`
        : `run_course(${index}, ${test.courses}, ${JSON.stringify(test.prerequisites)}, ${test.expected ? 'True' : 'False'})`).join('\n')
    const helpers = isTwoSum
      ? `def run_two(i, nums, target):\n    try:\n        out = Solution().twoSum(nums[:], target)\n        ok = isinstance(out, (list, tuple)) and len(out) == 2 and all(isinstance(x, int) and 0 <= x < len(nums) for x in out) and out[0] != out[1] and nums[out[0]] + nums[out[1]] == target\n        result(i, ok)\n    except Exception:\n        result(i, False)`
      : isDuplicate
        ? `def run_duplicate(i, nums, expected):\n    try:\n        result(i, Solution().containsDuplicate(nums[:]) == expected)\n    except Exception:\n        result(i, False)`
        : `def run_course(i, courses, prerequisites, expected):\n    try:\n        result(i, Solution().canFinish(courses, [row[:] for row in prerequisites]) == expected)\n    except Exception:\n        result(i, False)`
    return {
      file: 'main.py',
      source: `${code}\n\ndef result(i, ok): print(f"LOOP_RESULT:{i}:{'PASS' if ok else 'FAIL'}")\n${helpers}\n${calls}\n`,
      run: ['python3', ['main.py']],
    }
  }

  if (language === 'JavaScript') {
    const calls = tests.map((test, index) => isTwoSum
      ? `runTwo(${index}, ${JSON.stringify(test.input)}, ${test.target});`
      : isDuplicate
        ? `runDuplicate(${index}, ${JSON.stringify(test.input)}, ${test.expected});`
        : `runCourse(${index}, ${test.courses}, ${JSON.stringify(test.prerequisites)}, ${test.expected});`).join('\n')
    const helpers = isTwoSum
      ? `function runTwo(i, nums, target) { try { const out = twoSum([...nums], target); const ok = Array.isArray(out) && out.length === 2 && out.every(x => Number.isInteger(x) && x >= 0 && x < nums.length) && out[0] !== out[1] && nums[out[0]] + nums[out[1]] === target; result(i, ok); } catch { result(i, false); } }`
      : isDuplicate
        ? `function runDuplicate(i, nums, expected) { try { result(i, containsDuplicate([...nums]) === expected); } catch { result(i, false); } }`
        : `function runCourse(i, courses, prerequisites, expected) { try { result(i, canFinish(courses, prerequisites.map(row => [...row])) === expected); } catch { result(i, false); } }`
    return {
      file: 'main.js',
      source: `${code}\nfunction result(i, ok) { console.log('LOOP_RESULT:' + i + ':' + (ok ? 'PASS' : 'FAIL')); }\n${helpers}\n${calls}`,
      run: ['node', ['main.js']],
    }
  }

  if (language === 'C++') {
    const calls = tests.map((test, index) => isTwoSum
      ? `{ auto nums = ${arr(test.input, language)}; runTwo(${index}, nums, ${test.target}); }`
      : isDuplicate
        ? `{ auto nums = ${arr(test.input, language)}; runDuplicate(${index}, nums, ${test.expected ? 'true' : 'false'}); }`
        : `{ auto prerequisites = ${matrix(test.prerequisites, language)}; runCourse(${index}, ${test.courses}, prerequisites, ${test.expected ? 'true' : 'false'}); }`).join('\n')
    const helpers = isTwoSum
      ? `void runTwo(int i, vector<int> nums, int target) { try { auto out = Solution().twoSum(nums, target); bool ok = out.size() == 2 && out[0] >= 0 && out[1] >= 0 && out[0] < nums.size() && out[1] < nums.size() && out[0] != out[1] && nums[out[0]] + nums[out[1]] == target; result(i, ok); } catch (...) { result(i, false); } }`
      : isDuplicate
        ? `void runDuplicate(int i, vector<int> nums, bool expected) { try { result(i, Solution().containsDuplicate(nums) == expected); } catch (...) { result(i, false); } }`
        : `void runCourse(int i, int courses, vector<vector<int>> prerequisites, bool expected) { try { result(i, Solution().canFinish(courses, prerequisites) == expected); } catch (...) { result(i, false); } }`
    return {
      file: 'main.cpp',
      source: `#include <algorithm>\n#include <iostream>\n#include <map>\n#include <queue>\n#include <set>\n#include <stack>\n#include <string>\n#include <unordered_map>\n#include <unordered_set>\n#include <vector>\nusing namespace std;\n${code}\nvoid result(int i, bool ok) { cout << "LOOP_RESULT:" << i << ":" << (ok ? "PASS" : "FAIL") << endl; }\n${helpers}\nint main() { ${calls} return 0; }`,
      compile: ['g++', ['-std=c++17', '-O2', 'main.cpp', '-o', 'main']],
      run: ['./main', []],
    }
  }

  if (language === 'Go') {
    const calls = tests.map((test, index) => isTwoSum
      ? `runTwo(${index}, ${arr(test.input, language)}, ${test.target})`
      : isDuplicate
        ? `runDuplicate(${index}, ${arr(test.input, language)}, ${test.expected})`
        : `runCourse(${index}, ${test.courses}, ${matrix(test.prerequisites, language)}, ${test.expected})`).join('\n')
    const helpers = isTwoSum
      ? `func runTwo(i int, nums []int, target int) { defer func(){ if recover()!=nil { result(i, false) } }(); out:=twoSum(append([]int{}, nums...), target); ok:=len(out)==2 && out[0]>=0 && out[1]>=0 && out[0]<len(nums) && out[1]<len(nums) && out[0]!=out[1] && nums[out[0]]+nums[out[1]]==target; result(i, ok) }`
      : isDuplicate
        ? `func runDuplicate(i int, nums []int, expected bool) { defer func(){ if recover()!=nil { result(i, false) } }(); result(i, containsDuplicate(append([]int{}, nums...))==expected) }`
        : `func runCourse(i int, courses int, prerequisites [][]int, expected bool) { defer func(){ if recover()!=nil { result(i, false) } }(); result(i, canFinish(courses, prerequisites)==expected) }`
    return {
      file: 'main.go',
      source: `package main\nimport "fmt"\n${code}\nfunc result(i int, ok bool) { state:="FAIL"; if ok { state="PASS" }; fmt.Printf("LOOP_RESULT:%d:%s\\n", i, state) }\n${helpers}\nfunc main(){ ${calls} }`,
      run: ['go', ['run', 'main.go']],
    }
  }

  throw new Error('Language runner is unavailable.')
}

function runProcess(command, args, cwd, timeoutMs = 6_000, env = process.env) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd, env })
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

function runLocalProcess(command, args, cwd, timeoutMs = 6_000) {
  return runProcess(command, args, cwd, timeoutMs, { PATH: process.env.PATH, HOME: cwd, TMPDIR: cwd, LANG: process.env.LANG || 'C.UTF-8' })
}

function runSandboxProcess(command, args, cwd, language, timeoutMs = 6_000) {
  const image = Object.hasOwn(sandboxImages, language) ? sandboxImages[language] : null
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
    const runner = useLocalRunner ? runLocalProcess : (cmd, args, dir, timeout) => runSandboxProcess(cmd, args, dir, language, timeout)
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

const distDirectory = path.join(process.cwd(), 'dist')
const contentTypes = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2', '.map': 'application/json' }

async function serveBuiltAsset(req, res) {
  const requested = decodeURIComponent(new URL(req.url, `http://${host}:${port}`).pathname)
  const candidate = path.resolve(distDirectory, `.${requested}`)
  const inside = candidate === distDirectory || candidate.startsWith(`${distDirectory}${path.sep}`)
  const file = inside && (await stat(candidate).catch(() => null))?.isFile() ? candidate : path.join(distDirectory, 'index.html')
  const contents = await readFile(file).catch(() => null)
  if (!contents) return jsonResponse(res, 404, { error: 'Not found.' })
  securityHeaders(res)
  res.statusCode = 200
  res.setHeader('Content-Type', contentTypes[path.extname(file).toLowerCase()] || 'application/octet-stream')
  res.setHeader('Cache-Control', file.endsWith('index.html') ? 'no-store' : 'public, max-age=3600')
  res.end(contents)
}

const vite = isProduction ? null : await createViteServer({ server: { middlewareMode: true }, appType: 'spa' })
const server = http.createServer(async (req, res) => {
  if (req.method === 'POST' && (req.url === '/api/auth/signup' || req.url === '/api/auth/login')) {
    if (rateLimited(res, `auth:${clientAddress(req)}`, 20, 15 * 60 * 1000)) return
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
  if (req.method === 'POST' && req.url === '/api/auth/logout') {
    const header = req.headers.authorization || ''
    const token = header.startsWith('Bearer ') ? header.slice(7) : ''
    if (token) authDb.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token))
    return jsonResponse(res, 200, { ok: true })
  }
  if (req.method === 'POST' && req.url === '/api/auth/request-reset') {
    if (rateLimited(res, `reset:${clientAddress(req)}`, 5, 15 * 60 * 1000)) return
    try {
      const body = await readJson(req)
      const email = String(body.email || '').trim().toLowerCase()
      const user = authDb.prepare('SELECT id FROM users WHERE email = ?').get(email)
      if (!user) return jsonResponse(res, 200, { ok: true })
      const token = randomBytes(32).toString('hex')
      authDb.prepare('INSERT INTO password_resets (token_hash, user_id, expires_at) VALUES (?, ?, ?)').run(hashToken(token), user.id, new Date(Date.now() + 15 * 60 * 1000).toISOString())
      if (isProduction) {
        if (process.env.LOOP_LOG_RESET_TOKENS === 'true') console.log(`Password reset token for user ${user.id}: ${token}`)
        return jsonResponse(res, 200, { ok: true })
      }
      return jsonResponse(res, 200, { ok: true, resetToken: token, developmentOnly: true })
    } catch {
      return jsonResponse(res, 400, { error: 'Could not request a reset.' })
    }
  }
  if (req.method === 'POST' && req.url === '/api/auth/reset-password') {
    if (rateLimited(res, `reset-confirm:${clientAddress(req)}`, 10, 15 * 60 * 1000)) return
    try {
      const body = await readJson(req)
      const token = String(body.token || '')
      const password = String(body.password || '')
      if (password.length < 8) return jsonResponse(res, 400, { error: 'Password must be at least 8 characters.' })
      const reset = authDb.prepare('SELECT * FROM password_resets WHERE token_hash = ? AND expires_at > ?').get(hashToken(token), new Date().toISOString())
      if (!reset) return jsonResponse(res, 400, { error: 'This reset link is invalid or expired.' })
      const salt = randomBytes(16).toString('hex')
      authDb.prepare('UPDATE users SET password_hash = ?, password_salt = ? WHERE id = ?').run(scryptSync(password, salt, 64).toString('hex'), salt, reset.user_id)
      authDb.prepare('DELETE FROM password_resets WHERE token_hash = ?').run(hashToken(token))
      authDb.prepare('DELETE FROM sessions WHERE user_id = ?').run(reset.user_id)
      return jsonResponse(res, 200, { ok: true })
    } catch {
      return jsonResponse(res, 400, { error: 'Could not reset the password.' })
    }
  }
  if (req.method === 'POST' && req.url === '/api/auth/sync') {
    const user = requireUser(req, res)
    if (!user) return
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
    const user = requireUser(req, res)
    if (!user) return
    if (rateLimited(res, `sms:${user.id}`, 5, 60 * 60 * 1000)) return
    try {
      const body = await readJson(req)
      const profile = user.profile || {}
      if (!profile.phone || profile.reminders === false) return jsonResponse(res, 400, { error: 'Add a phone number and enable reminders first.' })
      await sendTwilioReminder({ to: String(profile.phone).trim(), body: String(body.message || 'Loop reminder: you have an interview problem ready for practice today.').slice(0, 320) })
      return jsonResponse(res, 200, { ok: true })
    } catch (error) { return jsonResponse(res, 400, { error: error instanceof Error ? error.message : 'Reminder failed.' }) }
  }
  if (req.method === 'POST' && req.url === '/api/ask-loop') {
    const user = requireUser(req, res)
    if (!user) return
    if (rateLimited(res, `ask:${user.id}`, 60, 15 * 60 * 1000)) return
    try {
      return jsonResponse(res, 200, await askLoop(await readJson(req)))
    } catch (error) {
      return jsonResponse(res, 400, { error: error instanceof Error ? error.message : 'Ask Loop failed.' })
    }
  }
  if (req.method === 'POST' && req.url === '/api/hint') {
    const user = requireUser(req, res)
    if (!user) return
    if (rateLimited(res, `hint:${user.id}`, 60, 15 * 60 * 1000)) return
    try {
      return jsonResponse(res, 200, await hintLoop(await readJson(req)))
    } catch (error) {
      return jsonResponse(res, 400, { error: error instanceof Error ? error.message : 'Hint failed.' })
    }
  }
  if (req.method === 'GET' && req.url === '/api/problem-discovery') {
    if (!requireUser(req, res)) return
    return jsonResponse(res, 200, getProblemCollectorSnapshot())
  }
  if (req.method === 'GET' && req.url.startsWith('/api/problem-repository')) {
    if (!requireUser(req, res)) return
    const query = new URL(req.url, `http://${host}:${port}`).searchParams.get('q')?.toLowerCase() || ''
    const candidates = getProblemCollectorSnapshot().candidates || []
    const results = candidates.filter((item) => !query || `${item.title} ${item.snippet} ${(item.companies || []).join(' ')}`.toLowerCase().includes(query)).slice(0, 100)
    return jsonResponse(res, 200, { results, lastRun: getProblemCollectorSnapshot().lastRun, nextRun: getProblemCollectorSnapshot().nextRun })
  }
  if (req.method === 'POST' && req.url === '/api/problem-discovery/run') {
    const user = requireUser(req, res)
    if (!user) return
    if (rateLimited(res, `collector:${user.id}`, 2, 60 * 60 * 1000)) return
    return jsonResponse(res, 200, await runProblemCollector())
  }
  if (req.method === 'POST' && req.url === '/api/run-diagnostic') {
    const user = requireUser(req, res)
    if (!user) return
    if (rateLimited(res, `run:${user.id}`, 40, 15 * 60 * 1000)) return
    securityHeaders(res)
    res.setHeader('Cache-Control', 'no-store')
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
  if (req.url.startsWith('/api/')) return jsonResponse(res, 404, { error: 'Not found.' })
  if (vite) return vite.middlewares(req, res, () => undefined)
  await serveBuiltAsset(req, res)
})

purgeExpired()
setInterval(purgeExpired, 60 * 60 * 1000).unref()

server.listen(port, host, () => {
  console.log(`Loop MVP running at http://${host}:${port}/`)
  console.log(`Diagnostic execution uses Docker containers by default (RUNNER_MODE=local is an explicit development escape hatch).`)
})

await startProblemCollector()
