import { describe, expect, it } from 'vitest'
import { arr, buildHarness, fallbackAsk, fallbackHint, matrix, publicUser, suites } from '../server-lib.mjs'

describe('publicUser', () => {
  it('parses stored JSON columns and exposes only public fields', () => {
    const row = {
      id: 7,
      username: 'ada',
      email: 'ada@example.com',
      password_hash: 'secret',
      password_salt: 'salt',
      profile_json: '{"phone":"+15551234567"}',
      reviews_json: '[{"id":1}]',
      topics_json: '[{"name":"Arrays & Hashing"}]',
    }
    const result = publicUser(row)
    expect(result).toEqual({
      id: 7,
      username: 'ada',
      email: 'ada@example.com',
      profile: { phone: '+15551234567' },
      reviews: [{ id: 1 }],
      topics: [{ name: 'Arrays & Hashing' }],
    })
    expect(result).not.toHaveProperty('password_hash')
    expect(result).not.toHaveProperty('password_salt')
  })

  it('returns null for absent JSON columns', () => {
    const result = publicUser({ id: 1, username: 'a', email: 'a@b.co' })
    expect(result.profile).toBeNull()
    expect(result.reviews).toBeNull()
    expect(result.topics).toBeNull()
  })
})

describe('fallbackAsk', () => {
  const reviews = [
    { name: 'Two Sum', category: 'Arrays & Hashing', status: 'Review', due: 'Today' },
    { name: 'Contains Duplicate', category: 'Arrays & Hashing', status: 'New', due: 'Unscheduled' },
  ]

  it('recommends the first due problem for "what should I work on"', () => {
    const answer = fallbackAsk({ question: 'What should I work on today?', reviews, topics: [] })
    expect(answer).toContain('Start with Two Sum')
    expect(answer).toContain('due for a redo')
    expect(answer).toContain('Arrays & Hashing')
  })

  it('falls back to a New problem when nothing is due', () => {
    const answer = fallbackAsk({ question: 'What to practice?', reviews: [reviews[1]], topics: [] })
    expect(answer).toContain('Start with Contains Duplicate')
    expect(answer).toContain('your next new problem')
  })

  it('gives generic guidance when there are no reviews at all', () => {
    const answer = fallbackAsk({ question: 'What should I work on?', reviews: [], topics: [] })
    expect(answer).toContain('Arrays & Hashing')
  })

  it('summarizes progress with correct pluralization', () => {
    const answer = fallbackAsk({
      question: 'How am I doing?',
      reviews,
      topics: [{ mastery: 40 }, { mastery: 0 }],
    })
    expect(answer).toContain('1 topic with evidence')
    expect(answer).toContain('1 problem due for review')
  })

  it('pluralizes zero topics and multiple due problems', () => {
    const answer = fallbackAsk({
      question: 'progress?',
      reviews: [
        { name: 'A', category: 'X', due: 'Today' },
        { name: 'B', category: 'Y', due: 'Overdue' },
      ],
      topics: [],
    })
    expect(answer).toContain('0 topics with evidence')
    expect(answer).toContain('2 problems due for review')
  })

  it('returns a default suggestion for unmatched questions', () => {
    const answer = fallbackAsk({ question: 'Tell me a joke', reviews, topics: [] })
    expect(answer).toContain('I would start with Two Sum')
  })

  it('handles a missing question and empty reviews', () => {
    expect(fallbackAsk({})).toContain('Tell me how much time you have')
  })
})

describe('fallbackHint', () => {
  it('prioritizes a runtime error over everything else', () => {
    const hint = fallbackHint({ problem: { name: 'Two Sum' }, testResult: { error: 'boom', passed: 0, total: 6 } })
    expect(hint).toContain('not running yet')
  })

  it('reports how many tests pass when some fail', () => {
    const hint = fallbackHint({ problem: { name: 'Two Sum' }, testResult: { passed: 4, total: 6 } })
    expect(hint).toContain('4 of 6 tests passing')
  })

  it('gives problem-specific hints when all tests pass', () => {
    expect(fallbackHint({ problem: { name: 'Two Sum' }, testResult: { passed: 6, total: 6 } })).toContain('complement')
    expect(fallbackHint({ problem: { name: 'Contains Duplicate' } })).toContain('constant time')
    expect(fallbackHint({ problem: { name: 'Course Schedule' } })).toContain('DFS path')
  })

  it('asks for the invariant on the first message for an unknown problem', () => {
    const hint = fallbackHint({ problem: { name: 'Mystery' }, messages: [] })
    expect(hint).toContain('stating the invariant for Mystery')
  })

  it('escalates to tracing after the conversation has started', () => {
    const hint = fallbackHint({ problem: { name: 'Mystery' }, messages: [{ role: 'user' }] })
    expect(hint).toContain('Trace the smallest failing example')
  })

  it('defaults the problem name when none is provided', () => {
    expect(fallbackHint({})).toContain('this problem')
  })
})

describe('arr', () => {
  it('formats arrays per language', () => {
    expect(arr([1, 2, 3], 'Java')).toBe('new int[]{1,2,3}')
    expect(arr([1, 2, 3], 'C++')).toBe('vector<int>{1,2,3}')
    expect(arr([1, 2, 3], 'Go')).toBe('[]int{1,2,3}')
    expect(arr([1, 2, 3], 'Python')).toBe('[1,2,3]')
    expect(arr([1, 2, 3], 'JavaScript')).toBe('[1,2,3]')
  })
})

describe('matrix', () => {
  it('formats nested arrays per language', () => {
    expect(matrix([[1, 0]], 'Java')).toBe('new int[][]{new int[]{1,0}}')
    expect(matrix([[1, 0]], 'C++')).toBe('vector<vector<int>>{vector<int>{1,0}}')
    expect(matrix([[1, 0]], 'Go')).toBe('[][]int{[]int{1,0}}')
    expect(matrix([[1, 0]], 'Python')).toBe('[[1,0]]')
  })
})

describe('buildHarness', () => {
  it('throws for an unknown problem id', () => {
    expect(() => buildHarness('Python', 'unknown-problem', 'code')).toThrow('Unknown diagnostic problem.')
  })

  it('throws for an unsupported language', () => {
    expect(() => buildHarness('Ruby', 'two-sum', 'code')).toThrow('Language runner is unavailable.')
  })

  const languages = [
    ['Java', 'Main.java', ['javac', 'java']],
    ['Python', 'main.py', ['python3']],
    ['JavaScript', 'main.js', ['node']],
    ['C++', 'main.cpp', ['g++']],
    ['Go', 'main.go', ['go']],
  ]

  for (const [language, file] of languages) {
    it(`embeds the user code and one call per test for ${language}`, () => {
      const marker = '/*USER_CODE_MARKER*/'
      const harness = buildHarness(language, 'two-sum', marker)
      expect(harness.file).toBe(file)
      expect(harness.source).toContain(marker)
      expect(Array.isArray(harness.run)).toBe(true)
      const resultLines = harness.source.match(/LOOP_RESULT/g) || []
      expect(resultLines.length).toBeGreaterThan(0)
    })
  }

  it('produces a compile step for compiled languages only', () => {
    expect(buildHarness('Java', 'two-sum', 'x').compile).toEqual(['javac', ['Main.java']])
    expect(buildHarness('C++', 'two-sum', 'x').compile).toEqual(['g++', ['-std=c++17', '-O2', 'main.cpp', '-o', 'main']])
    expect(buildHarness('Python', 'two-sum', 'x').compile).toBeUndefined()
    expect(buildHarness('JavaScript', 'two-sum', 'x').compile).toBeUndefined()
    expect(buildHarness('Go', 'two-sum', 'x').compile).toBeUndefined()
  })

  it('selects the matching runner helper for each problem', () => {
    expect(buildHarness('Python', 'two-sum', '').source).toContain('run_two')
    expect(buildHarness('Python', 'contains-duplicate', '').source).toContain('run_duplicate')
    expect(buildHarness('Python', 'course-schedule', '').source).toContain('run_course')
  })

  it('escapes booleans and matrices in the course-schedule Java harness', () => {
    const source = buildHarness('Java', 'course-schedule', '').source
    expect(source).toContain('runCourse(0, 2, new int[][]{}, true)')
    expect(source).toContain('new int[][]{new int[]{1,0}}')
  })
})

describe('suites', () => {
  it('exposes six tests for each supported problem', () => {
    expect(Object.keys(suites)).toEqual(['two-sum', 'contains-duplicate', 'course-schedule'])
    for (const tests of Object.values(suites)) {
      expect(tests).toHaveLength(6)
      for (const test of tests) expect(typeof test.label).toBe('string')
    }
  })
})
