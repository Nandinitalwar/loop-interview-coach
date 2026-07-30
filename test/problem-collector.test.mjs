import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { candidate, canonicalUrl, detectCompanies, stripHtml } from '../problem-collector.mjs'

describe('stripHtml', () => {
  it('removes tags and decodes common entities', () => {
    expect(stripHtml('<b>Two&amp;Sum</b>')).toBe('Two&Sum')
    expect(stripHtml('He said &quot;hi&quot; &#39;there&#39;')).toBe('He said "hi" \'there\'')
  })

  it('collapses whitespace and trims', () => {
    expect(stripHtml('  a\n\t  b   c  ')).toBe('a b c')
  })

  it('defaults to an empty string', () => {
    expect(stripHtml()).toBe('')
  })
})

describe('canonicalUrl', () => {
  it('drops the hash fragment and trailing slash', () => {
    expect(canonicalUrl('https://example.com/path/#section')).toBe('https://example.com/path')
  })

  it('strips tracking parameters but keeps meaningful ones', () => {
    expect(canonicalUrl('https://example.com/q?utm_source=x&ref=y&source=z&context=w&id=5'))
      .toBe('https://example.com/q?id=5')
  })

  it('returns the raw value for an invalid URL', () => {
    expect(canonicalUrl('not a url')).toBe('not a url')
  })
})

describe('detectCompanies', () => {
  it('detects companies via aliases, case-insensitively', () => {
    expect(detectCompanies('A Facebook and AWS interview')).toEqual(['Meta', 'Amazon'])
    expect(detectCompanies('Working with Claude at ANTHROPIC')).toEqual(['Anthropic'])
  })

  it('matches whole words only', () => {
    expect(detectCompanies('metaphysics is not a company')).toEqual([])
  })

  it('returns an empty array when nothing matches', () => {
    expect(detectCompanies('a generic sentence')).toEqual([])
  })
})

describe('candidate', () => {
  it('builds a normalized candidate with a relevance score from signal words', () => {
    const item = candidate({
      source: 'Stack Overflow',
      title: '<p>Amazon coding interview algorithm question</p>',
      url: 'https://example.com/post/?utm_source=news#top',
      snippet: 'A leetcode problem',
      publishedAt: '2026-01-01T00:00:00.000Z',
    })
    expect(item.title).toBe('Amazon coding interview algorithm question')
    expect(item.url).toBe('https://example.com/post')
    expect(item.id).toBe('https://example.com/post')
    expect(item.companies).toEqual(['Amazon'])
    // signals: coding, interview, algorithm, leetcode => 4 * 12 + 25 = 73
    expect(item.relevance).toBe(73)
    expect(item.mentionCount).toBe(1)
    expect(item.reviewState).toBe('candidate')
    expect(item.publishedAt).toBe('2026-01-01T00:00:00.000Z')
  })

  it('applies a base relevance of 25 with no signal words', () => {
    expect(candidate({ source: 'X', title: 'hello world', url: 'https://x.test/1' }).relevance).toBe(25)
  })

  it('caps relevance at 100', () => {
    const title = Array(20).fill('interview coding algorithm leetcode').join(' ')
    expect(candidate({ source: 'X', title, url: 'https://x.test/2' }).relevance).toBe(100)
  })

  it('truncates long titles and snippets', () => {
    const item = candidate({ source: 'X', title: 'a'.repeat(400), snippet: 'b'.repeat(700), url: 'https://x.test/3' })
    expect(item.title).toHaveLength(220)
    expect(item.snippet).toHaveLength(500)
  })
})

describe('runProblemCollector (integration with mocked fetch)', () => {
  beforeEach(() => {
    for (const key of ['X_BEARER_TOKEN', 'REDDIT_ACCESS_TOKEN', 'GOOGLE_CSE_API_KEY', 'GOOGLE_CSE_ID', 'GITHUB_TOKEN']) {
      delete process.env[key]
    }
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.resetModules()
  })

  it('deduplicates by canonical url, filters low relevance, and sorts by relevance', async () => {
    const responses = {
      'api.stackexchange.com': {
        items: [
          { title: 'Google coding interview algorithm leetcode question', link: 'https://dup.test/a', creation_date: 1_700_000_000 },
          { title: 'boring unrelated post', link: 'https://low.test/b', creation_date: 1_700_000_100 },
        ],
      },
      'hn.algolia.com': {
        hits: [
          // Same canonical URL as the Stack Overflow item -> should merge, not duplicate.
          { title: 'Google coding interview problem', url: 'https://dup.test/a/', created_at: '2026-02-01T00:00:00.000Z' },
          { title: 'Meta system design coding interview', url: 'https://mid.test/c', created_at: '2026-02-02T00:00:00.000Z' },
        ],
      },
      'api.github.com': { items: [] },
    }
    const fetchMock = vi.fn(async (url) => {
      const host = new URL(url).hostname
      const body = responses[host] ?? {}
      return { ok: true, status: 200, statusText: 'OK', json: async () => body }
    })
    vi.stubGlobal('fetch', fetchMock)

    const { runProblemCollector, getProblemCollectorSnapshot } = await import('../problem-collector.mjs')
    const snapshot = await runProblemCollector()

    const ids = snapshot.candidates.map((item) => item.id)
    // The low-relevance "boring" post is filtered out.
    expect(ids).not.toContain('https://low.test/b')
    // The duplicated URL appears exactly once despite two sources reporting it.
    expect(ids.filter((id) => id === 'https://dup.test/a')).toHaveLength(1)
    // Candidates are sorted by descending relevance.
    const relevances = snapshot.candidates.map((item) => item.relevance)
    expect(relevances).toEqual([...relevances].sort((a, b) => b - a))
    expect(snapshot.lastRun).toBeTruthy()
    expect(snapshot.nextRun).toBeTruthy()

    // Sources without credentials report a needs-credentials status instead of running.
    const x = snapshot.sources.find((source) => source.name === 'X')
    expect(x.status).toBe('needs credentials')

    expect(getProblemCollectorSnapshot().candidates).toBe(snapshot.candidates)
  })

  it('records a source error without failing the whole run', async () => {
    const fetchMock = vi.fn(async () => ({ ok: false, status: 500, statusText: 'Server Error', json: async () => ({}) }))
    vi.stubGlobal('fetch', fetchMock)

    const { runProblemCollector } = await import('../problem-collector.mjs')
    const snapshot = await runProblemCollector()
    const stack = snapshot.sources.find((source) => source.name === 'Stack Overflow')
    expect(stack.status).toBe('error')
    expect(stack.count).toBe(0)
  })
})
