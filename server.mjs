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

function errorMessage(error, fallback) {
  return error instanceof Error && error.message ? error.message : fallback
}

function logFailure(scope, error) {
  console.error(`[loop] ${scope}:`, error instanceof Error ? error.stack || error.message : error)
}

class HttpError extends Error {
  constructor(status, message, cause) {
    super(message, cause === undefined ? undefined : { cause })
    this.status = status
  }
}

function hashToken(token) {
  return scryptSync(token, 'loop-session-token', 32).toString('hex')
}

function storedJson(value, column, userId) {
  if (!value) return null
  try {
    return JSON.parse(value)
  } catch (error) {
    // A corrupt column must not lock the account out of the app.
    logFailure(`parsing ${column} for user ${userId}`, error)
    return null
  }
}

function publicUser(user) {
  return { id: user.id, username: user.username, email: user.email, profile: storedJson(user.profile_json, 'profile_json', user.id), reviews: storedJson(user.reviews_json, 'reviews_json', user.id), topics: storedJson(user.topics_json, 'topics_json', user.id) }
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
      const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${provider.model}:generateContent?key=${provider.key}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ systemInstruction: { parts: [{ text: 'You are Loop, a thoughtful interview coach. Answer follow-ups directly, ask one clarifying question when needed, and never invent progress.' }] }, contents: [{ role: 'user', parts: [{ text: JSON.stringify(context) }] }] }) })
      const data = await response.json(); const answer = data.candidates?.[0]?.content?.parts?.map((part) => part.text || '').join('').trim()
      if (response.ok && answer) return { answer, source: 'llm' }
      logFailure('ask-loop gemini request', new Error(`${response.status} ${response.statusText}: ${data.error?.message || 'no answer in response'}`))
    } catch (error) {
      logFailure('ask-loop gemini request', error)
    }
    return { answer: fallback, source: 'local', fallbackReason: 'The Gemini request failed, so Loop answered from local progress data.' }
  }
  if (process.env.OPENROUTER_API_KEY) {
    try {
      const response = await fetch(provider.url, { method: 'POST', headers: { Authorization: `Bearer ${provider.key}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ model: provider.model, messages: [{ role: 'system', content: 'You are Loop, a concise interview-prep coach. Answer the latest follow-up using the conversation. Use only supplied data; never invent results.' }, ...conversation.map((message) => ({ role: message.role === 'loop' ? 'assistant' : 'user', content: message.text })), { role: 'user', content: JSON.stringify(context) }] }) })
      const data = await response.json()
      const answer = data.choices?.[0]?.message?.content?.trim()
      if (response.ok && answer) return { answer, source: 'llm' }
      logFailure('ask-loop openrouter request', new Error(`${response.status} ${response.statusText}: ${data.error?.message || 'no answer in response'}`))
    } catch (error) {
      logFailure('ask-loop openrouter request', error)
    }
    return { answer: fallback, source: 'local', fallbackReason: 'The OpenRouter request failed, so Loop answered from local progress data.' }
  }
  try {
    const response = await fetch('https://api.openai.com/v1/responses', { method: 'POST', headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ model: process.env.OPENAI_MODEL || 'gpt-5-mini', input: [{ role: 'system', content: 'You are Loop, a concise interview-prep coach. Use only the supplied progress data. Recommend one concrete next action and explain why. Never invent test results.' }, { role: 'user', content: JSON.stringify({ question: body.question, profile: body.profile, reviews: (body.reviews || []).slice(0, 20), topics: (body.topics || []).slice(0, 18) }) }], max_output_tokens: 220 }) })
    const data = await response.json()
    const answer = data.output_text || data.output?.flatMap((item) => item.content || []).map((part) => part.text || '').join('').trim()
    if (response.ok && answer) return { answer, source: 'llm' }
    logFailure('ask-loop openai request', new Error(`${response.status} ${response.statusText}: ${data.error?.message || 'no answer in response'}`))
  } catch (error) {
    // The local answer keeps the product usable when the model is unavailable.
    logFailure('ask-loop openai request', error)
  }
  return { answer: fallback, source: 'local', fallbackReason: 'The OpenAI request failed, so Loop answered from local progress data.' }
}

async function rememberWithMem0(userId, memories) {
  if (!process.env.MEM0_API_KEY || !memories?.length) return
  // Local SQLite remains the source of truth, so Mem0 failures are logged instead of failing the request.
  try {
    const response = await fetch(process.env.MEM0_API_URL || 'https://api.mem0.ai/v1/memories', { method: 'POST', headers: { Authorization: `Token ${process.env.MEM0_API_KEY}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ user_id: String(userId), messages: memories.map((text) => ({ role: 'user', content: text })) }) })
    if (!response.ok) logFailure('mem0 memory write', new Error(`${response.status} ${response.statusText}: ${(await response.text()).slice(0, 500)}`))
  } catch (error) {
    logFailure('mem0 memory write', error)
  }
}

async function sendTwilioReminder({ to, body }) {
  if (!process.env.TWILIO_ACCOUNT_SID || !process.env.TWILIO_AUTH_TOKEN || !process.env.TWILIO_FROM_NUMBER) throw new HttpError(503, 'Twilio is not configured.')
  const auth = Buffer.from(`${process.env.TWILIO_ACCOUNT_SID}:${process.env.TWILIO_AUTH_TOKEN}`).toString('base64')
  const form = new URLSearchParams({ To: to, From: process.env.TWILIO_FROM_NUMBER, Body: body })
  let response
  try {
    response = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${process.env.TWILIO_ACCOUNT_SID}/Messages.json`, { method: 'POST', headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/x-www-form-urlencoded' }, body: form })
  } catch (error) {
    logFailure('twilio reminder request', error)
    throw new HttpError(502, `Twilio could not be reached: ${errorMessage(error, 'network error')}`, error)
  }
  const payload = await response.json().catch(() => null)
  if (!response.ok) {
    logFailure('twilio reminder response', new Error(`${response.status} ${response.statusText}: ${JSON.stringify(payload)}`))
    throw new HttpError(response.status >= 500 ? 502 : 400, `Twilio could not send the reminder: ${payload?.message || `${response.status} ${response.statusText}`}`)
  }
  return payload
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
    logFailure('hint openai request', new Error(`${response.status} ${response.statusText}: ${data.error?.message || 'no answer in response'}`))
  } catch (error) {
    // Fall back to a deterministic Socratic hint when the model is unavailable.
    logFailure('hint openai request', error)
  }
  return { answer: fallback, source: 'local', fallbackReason: 'The hint model was unavailable, so Loop used its built-in Socratic hint.' }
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
  const tests = suites[problemId]
  if (!tests) throw new HttpError(400, 'Unknown diagnostic problem.')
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

  throw new HttpError(400, `Language runner is unavailable for ${String(language)}.`)
}

function runProcess(command, args, cwd, timeoutMs = 6_000) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd, env: process.env })
    let stdout = ''
    let stderr = ''
    let timedOut = false
    let spawnFailed = false
    let settled = false
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL') }, timeoutMs)
    const settle = (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ code, stdout, stderr, timedOut, spawnFailed })
    }
    child.stdout.on('data', (chunk) => { if (stdout.length < maxOutput) stdout += chunk })
    child.stderr.on('data', (chunk) => { if (stderr.length < maxOutput) stderr += chunk })
    child.on('error', (error) => {
      spawnFailed = true
      logFailure(`spawn ${command}`, error)
      stderr += error.code === 'ENOENT' ? `${command} is not installed or is not on PATH.` : error.message
      // 'close' never fires when the process could not be spawned at all.
      settle(127)
    })
    child.on('close', (code) => settle(code))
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
  if (!image) return Promise.resolve({ code: 127, stdout: '', stderr: `No sandbox image configured for ${String(language)}.`, timedOut: false, spawnFailed: false })
  const dockerArgs = [
    'run', '--rm', '--network', 'none', '--memory', '256m', '--cpus', '1', '--pids-limit', '64',
    '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
    '--tmpfs', '/tmp:rw,noexec,nosuid,size=64m', '-v', `${cwd}:/workspace:rw`, '-w', '/workspace',
    image, command, ...args,
  ]
  return runProcess('docker', dockerArgs, cwd, timeoutMs)
}

function runnerUnavailable(result) {
  return result.spawnFailed || /docker api|docker daemon|cannot connect to the docker/i.test(result.stderr)
}

async function executeDiagnostic({ language, problemId, code }) {
  if (typeof code !== 'string' || code.length > 50_000) throw new HttpError(400, 'Code must be between 1 and 50,000 characters.')
  const harness = buildHarness(language, problemId, code)
  const runDir = await mkdtemp(path.join(os.tmpdir(), 'loop-run-'))
  try {
    await writeFile(path.join(runDir, harness.file), harness.source)
    const runner = process.env.RUNNER_MODE === 'local' ? runProcess : (cmd, args, dir, timeout) => runSandboxProcess(cmd, args, dir, language, timeout)
    if (harness.compile) {
      const compiled = await runner(harness.compile[0], harness.compile[1], runDir, 15_000)
      if (runnerUnavailable(compiled)) throw new HttpError(503, `Code runner unavailable. ${compiled.stderr.slice(0, 500) || 'Start Docker and retry.'}`)
      if (compiled.code !== 0 || compiled.timedOut) return { passed: 0, total: compiled.timedOut ? 0 : suites[problemId].length, error: compiled.timedOut ? 'Compilation timed out.' : compiled.stderr.slice(0, 2_000) || `Compilation failed with exit code ${compiled.code}.`, details: [] }
    }
    const executed = await runner(harness.run[0], harness.run[1], runDir)
    if (runnerUnavailable(executed)) throw new HttpError(503, `Code runner unavailable. ${executed.stderr.slice(0, 500) || 'Start Docker and retry.'}`)
    if (executed.timedOut) return { passed: 0, total: suites[problemId].length, error: 'Execution exceeded the 6-second limit.', details: [] }
    const outcomes = new Map()
    for (const match of executed.stdout.matchAll(/LOOP_RESULT:(\d+):(PASS|FAIL)/g)) outcomes.set(Number(match[1]), match[2] === 'PASS')
    const details = suites[problemId].map((test, index) => ({ label: test.label, passed: outcomes.get(index) === true }))
    const error = executed.code === 0 ? null : executed.stderr.slice(0, 2_000) || `The submission exited with code ${executed.code}.`
    return { passed: details.filter((test) => test.passed).length, total: details.length, error, details }
  } finally {
    // Cleanup failures must not replace the original result or error.
    await rm(runDir, { recursive: true, force: true }).catch((error) => logFailure(`cleanup ${runDir}`, error))
  }
}

async function readJson(req) {
  let body = ''
  for await (const chunk of req) {
    body += chunk
    if (body.length > 1_000_000) throw new HttpError(413, 'Request is too large.')
  }
  try {
    return JSON.parse(body)
  } catch (error) {
    throw new HttpError(400, 'Request body must be valid JSON.', error)
  }
}

const vite = await createViteServer({ server: { middlewareMode: true }, appType: 'spa' })

async function handleRequest(req, res) {
  if (req.method === 'POST' && (req.url === '/api/auth/signup' || req.url === '/api/auth/login')) {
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
      } catch (error) {
        if (/UNIQUE constraint failed/i.test(errorMessage(error, ''))) return jsonResponse(res, 409, { error: 'An account with that email already exists.' })
        throw new HttpError(500, 'Could not create the account.', error)
      }
    } else {
      user = authDb.prepare('SELECT * FROM users WHERE email = ?').get(email)
      if (!user) return jsonResponse(res, 401, { error: 'Email or password is incorrect.' })
      const expected = Buffer.from(user.password_hash, 'hex')
      const actual = scryptSync(password, user.password_salt, 64)
      if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return jsonResponse(res, 401, { error: 'Email or password is incorrect.' })
    }
    return jsonResponse(res, 200, { token: createSession(user.id), user: publicUser(user) })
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
    const body = await readJson(req)
    try {
      authDb.prepare('UPDATE users SET profile_json = ?, reviews_json = ?, topics_json = ? WHERE id = ?').run(JSON.stringify(body.profile || null), JSON.stringify(body.reviews || []), JSON.stringify(body.topics || []), user.id)
    } catch (error) {
      throw new HttpError(500, 'Could not save progress.', error)
    }
    rememberWithMem0(user.id, (body.reviews || []).filter((item) => item.mistake).slice(0, 10).map((item) => `Mistake on ${item.name}: ${item.mistake}`)).catch((error) => logFailure('mem0 memory write', error))
    return jsonResponse(res, 200, { ok: true })
  }
  if (req.method === 'POST' && req.url === '/api/reminders/send') {
    const user = authenticatedUser(req)
    if (!user) return jsonResponse(res, 401, { error: 'Sign in required.' })
    const body = await readJson(req)
    const profile = body.profile || {}
    if (!profile.phone || profile.reminders === false) return jsonResponse(res, 400, { error: 'Add a phone number and enable reminders first.' })
    await sendTwilioReminder({ to: profile.phone, body: body.message || 'Loop reminder: you have an interview problem ready for practice today.' })
    return jsonResponse(res, 200, { ok: true })
  }
  if (req.method === 'POST' && req.url === '/api/ask-loop') {
    return jsonResponse(res, 200, await askLoop(await readJson(req)))
  }
  if (req.method === 'POST' && req.url === '/api/hint') {
    return jsonResponse(res, 200, await hintLoop(await readJson(req)))
  }
  if (req.method === 'GET' && req.url === '/api/problem-discovery') {
    return jsonResponse(res, 200, getProblemCollectorSnapshot())
  }
  if (req.method === 'GET' && req.url.startsWith('/api/problem-repository')) {
    const query = new URL(req.url, `http://${host}:${port}`).searchParams.get('q')?.toLowerCase() || ''
    const candidates = getProblemCollectorSnapshot().candidates || []
    const results = candidates.filter((item) => !query || `${item.title} ${item.snippet} ${(item.companies || []).join(' ')}`.toLowerCase().includes(query)).slice(0, 100)
    return jsonResponse(res, 200, { results, lastRun: getProblemCollectorSnapshot().lastRun, nextRun: getProblemCollectorSnapshot().nextRun })
  }
  if (req.method === 'POST' && req.url === '/api/problem-discovery/run') {
    return jsonResponse(res, 200, await runProblemCollector())
  }
  if (req.method === 'POST' && req.url === '/api/run-diagnostic') {
    return jsonResponse(res, 200, await executeDiagnostic(await readJson(req)))
  }
  vite.middlewares(req, res, (error) => {
    if (!error) return
    logFailure(`vite middleware ${req.url}`, error)
    if (!res.headersSent && !res.writableEnded) jsonResponse(res, 500, { error: 'The dev server could not serve this request.' })
  })
}

const server = http.createServer((req, res) => {
  // Every route runs inside this guard so a rejected handler answers the request instead of
  // leaving the client hanging on an unhandled rejection.
  handleRequest(req, res).catch((error) => {
    logFailure(`${req.method} ${req.url}`, error)
    if (res.headersSent || res.writableEnded) {
      res.destroy()
      return
    }
    const status = error instanceof HttpError ? error.status : 500
    jsonResponse(res, status, { error: status >= 500 && !(error instanceof HttpError) ? 'The server hit an unexpected error. Check the server logs for details.' : errorMessage(error, 'Request failed.') })
  })
})

server.on('error', (error) => {
  logFailure('http server', error)
  if (error.code === 'EADDRINUSE') console.error(`[loop] Port ${port} is already in use. Stop the other process or set a different port.`)
  process.exitCode = 1
})

process.on('unhandledRejection', (reason) => logFailure('unhandled promise rejection', reason))
process.on('uncaughtException', (error) => {
  logFailure('uncaught exception', error)
  process.exit(1)
})

server.listen(port, host, () => {
  console.log(`Loop MVP running at http://${host}:${port}/`)
  console.log(`Diagnostic execution uses Docker containers by default (RUNNER_MODE=local is an explicit development escape hatch).`)
})

try {
  await startProblemCollector()
} catch (error) {
  logFailure('problem collector startup', error)
}
