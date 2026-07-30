import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

const DAY_MS = 60 * 60 * 1000
const dataDirectory = path.join(process.cwd(), '.loop-data')
const dataFile = path.join(dataDirectory, 'problem-discovery.json')
const companyAliases = {
  Meta: ['meta', 'facebook'],
  Google: ['google'],
  Amazon: ['amazon', 'aws'],
  Microsoft: ['microsoft'],
  Apple: ['apple'],
  Netflix: ['netflix'],
  Stripe: ['stripe'],
  OpenAI: ['openai'],
  Anthropic: ['anthropic', 'claude'],
}

let running = false
let snapshot = {
  lastRun: null,
  nextRun: null,
  candidates: [],
  sources: [],
  lastError: null,
}

function logFailure(scope, error) {
  console.error(`[loop] ${scope}:`, error instanceof Error ? error.stack || error.message : error)
}

function stripHtml(value = '') {
  return value.replace(/<[^>]+>/g, ' ').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim()
}

function canonicalUrl(value) {
  try {
    const url = new URL(value)
    url.hash = ''
    for (const key of [...url.searchParams.keys()]) {
      if (key.startsWith('utm_') || ['ref', 'source', 'context'].includes(key)) url.searchParams.delete(key)
    }
    return url.toString().replace(/\/$/, '')
  } catch {
    return value
  }
}

function detectCompanies(text) {
  const lower = text.toLowerCase()
  return Object.entries(companyAliases)
    .filter(([, aliases]) => aliases.some((alias) => new RegExp(`\\b${alias}\\b`, 'i').test(lower)))
    .map(([company]) => company)
}

function candidate({ source, title, url, snippet = '', publishedAt = null }) {
  const cleanTitle = stripHtml(title).slice(0, 220)
  const cleanSnippet = stripHtml(snippet).slice(0, 500)
  const combined = `${cleanTitle} ${cleanSnippet}`
  const signalWords = combined.match(/interview|leetcode|coding|algorithm|system design|technical question|problem solving/gi)?.length ?? 0
  return {
    id: canonicalUrl(url),
    source,
    title: cleanTitle,
    url: canonicalUrl(url),
    snippet: cleanSnippet,
    companies: detectCompanies(combined),
    publishedAt,
    discoveredAt: new Date().toISOString(),
    relevance: Math.min(100, 25 + signalWords * 12),
    mentionCount: 1,
    reviewState: 'candidate',
  }
}

async function fetchJson(url, options = {}) {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 12_000)
  try {
    const response = await fetch(url, { ...options, signal: controller.signal })
    if (!response.ok) throw new Error(`${response.status} ${response.statusText}: ${(await response.text().catch(() => '')).slice(0, 300)}`)
    return await response.json()
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') throw new Error(`Request to ${new URL(url).host} timed out after 12s.`)
    throw error
  } finally {
    clearTimeout(timeout)
  }
}

async function source(name, collect, configured = true) {
  if (!configured) return { name, status: 'needs credentials', count: 0, items: [] }
  try {
    const items = await collect()
    return { name, status: 'connected', count: items.length, items }
  } catch (error) {
    logFailure(`problem collector source ${name}`, error)
    return { name, status: 'error', count: 0, items: [], error: error instanceof Error ? error.message : 'Collection failed' }
  }
}

async function collectStackExchange() {
  const params = new URLSearchParams({ site: 'stackoverflow', order: 'desc', sort: 'creation', pagesize: '30', q: 'coding interview algorithm question' })
  const data = await fetchJson(`https://api.stackexchange.com/2.3/search/advanced?${params}`)
  return (data.items ?? []).map((item) => candidate({ source: 'Stack Overflow', title: item.title, url: item.link, publishedAt: new Date(item.creation_date * 1000).toISOString() }))
}

async function collectHackerNews() {
  const params = new URLSearchParams({ query: 'coding interview problem', tags: 'story', hitsPerPage: '30' })
  const data = await fetchJson(`https://hn.algolia.com/api/v1/search_by_date?${params}`)
  return (data.hits ?? []).filter((item) => item.url).map((item) => candidate({ source: 'Hacker News', title: item.title, url: item.url, publishedAt: item.created_at }))
}

async function collectGitHub() {
  const params = new URLSearchParams({ q: 'coding interview problems company', sort: 'updated', order: 'desc', per_page: '20' })
  const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'loop-interview-coach' }
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`
  const data = await fetchJson(`https://api.github.com/search/repositories?${params}`, { headers })
  return (data.items ?? []).map((item) => candidate({ source: 'GitHub', title: item.full_name, url: item.html_url, snippet: item.description, publishedAt: item.updated_at }))
}

async function collectX() {
  const query = '("coding interview" OR "technical interview") (question OR problem) lang:en -is:retweet'
  const params = new URLSearchParams({ query, max_results: '50', 'tweet.fields': 'created_at,public_metrics' })
  const data = await fetchJson(`https://api.x.com/2/tweets/search/recent?${params}`, { headers: { Authorization: `Bearer ${process.env.X_BEARER_TOKEN}` } })
  return (data.data ?? []).map((post) => candidate({ source: 'X', title: post.text, url: `https://x.com/i/web/status/${post.id}`, publishedAt: post.created_at }))
}

async function collectReddit() {
  const params = new URLSearchParams({ q: 'coding interview question OR interview experience', sort: 'new', t: 'week', limit: '50', type: 'link' })
  const data = await fetchJson(`https://oauth.reddit.com/search?${params}`, { headers: { Authorization: `Bearer ${process.env.REDDIT_ACCESS_TOKEN}`, 'User-Agent': process.env.REDDIT_USER_AGENT || 'web:loop-interview-coach:0.1' } })
  return (data.data?.children ?? []).map(({ data: post }) => candidate({ source: 'Reddit', title: post.title, url: `https://www.reddit.com${post.permalink}`, snippet: post.selftext, publishedAt: new Date(post.created_utc * 1000).toISOString() }))
}

async function collectGoogle() {
  const params = new URLSearchParams({ key: process.env.GOOGLE_CSE_API_KEY, cx: process.env.GOOGLE_CSE_ID, q: 'software engineering interview questions Meta OR Google OR Amazon OR Microsoft', dateRestrict: 'd7', num: '10' })
  const data = await fetchJson(`https://www.googleapis.com/customsearch/v1?${params}`)
  return (data.items ?? []).map((item) => candidate({ source: 'Google Search', title: item.title, url: item.link, snippet: item.snippet }))
}

async function persist() {
  await mkdir(dataDirectory, { recursive: true })
  await writeFile(dataFile, `${JSON.stringify(snapshot, null, 2)}\n`)
}

async function hydrate() {
  let stored
  try {
    stored = await readFile(dataFile, 'utf8')
  } catch (error) {
    // The first run starts with an empty local discovery index; anything else is worth reporting.
    if (error.code !== 'ENOENT') logFailure(`reading ${dataFile}`, error)
    return
  }
  try {
    snapshot = { ...snapshot, ...JSON.parse(stored) }
  } catch (error) {
    logFailure(`parsing ${dataFile}, starting from an empty discovery index`, error)
  }
}

export async function runProblemCollector() {
  if (running) return snapshot
  running = true
  try {
    const results = await Promise.all([
      source('Stack Overflow', collectStackExchange),
      source('Hacker News', collectHackerNews),
      source('GitHub', collectGitHub),
      source('X', collectX, Boolean(process.env.X_BEARER_TOKEN)),
      source('Reddit', collectReddit, Boolean(process.env.REDDIT_ACCESS_TOKEN)),
      source('Google Search', collectGoogle, Boolean(process.env.GOOGLE_CSE_API_KEY && process.env.GOOGLE_CSE_ID)),
    ])
    const byUrl = new Map(snapshot.candidates.map((item) => [item.id, item]))
    for (const result of results) {
      for (const item of result.items) {
        const previous = byUrl.get(item.id)
        byUrl.set(item.id, { ...previous, ...item, mentionCount: (previous?.mentionCount || 0) + (previous ? 1 : 0) })
      }
    }
    const candidates = [...byUrl.values()]
      .filter((item) => item.relevance >= 37)
      .sort((a, b) => b.relevance - a.relevance || String(b.publishedAt).localeCompare(String(a.publishedAt)))
      .slice(0, 500)
    const now = new Date()
    snapshot = {
      lastRun: now.toISOString(),
      nextRun: new Date(now.getTime() + DAY_MS).toISOString(),
      candidates,
      sources: results.map(({ items: _items, ...result }) => result),
      lastError: null,
    }
    try {
      await persist()
    } catch (error) {
      // Discovery stays usable in memory even when the index cannot be written to disk.
      logFailure(`writing ${dataFile}`, error)
      snapshot = { ...snapshot, lastError: `Discovery results could not be saved to disk: ${error instanceof Error ? error.message : 'write failed'}` }
    }
    return snapshot
  } finally {
    running = false
  }
}

export function getProblemCollectorSnapshot() {
  return { ...snapshot, running }
}

export async function startProblemCollector() {
  await hydrate()
  // Scheduled runs are detached from any request, so their failures have to be handled here or they
  // surface as unhandled rejections.
  const scheduledRun = () => {
    runProblemCollector().catch((error) => {
      logFailure('scheduled problem collector run', error)
      snapshot = { ...snapshot, lastError: error instanceof Error ? error.message : 'Discovery run failed.' }
    })
  }
  setTimeout(scheduledRun, 500).unref()
  setInterval(scheduledRun, DAY_MS).unref()
}
