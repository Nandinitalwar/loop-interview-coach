import { describe, expect, it } from 'vitest'
import { companies, diagnosticQuestions, reviews, roadmap } from '../src/data'

describe('companies', () => {
  it('is a non-empty list of unique names', () => {
    expect(companies.length).toBeGreaterThan(0)
    expect(new Set(companies).size).toBe(companies.length)
  })
})

describe('roadmap', () => {
  it('covers the NeetCode topics with valid initial state', () => {
    expect(roadmap.length).toBe(18)
    for (const topic of roadmap) {
      expect(topic.total).toBeGreaterThan(0)
      expect(topic.mastery).toBe(0)
      expect(topic.state).toBe('unassessed')
    }
  })

  it('has a unique name per topic', () => {
    const names = roadmap.map((topic) => topic.name)
    expect(new Set(names).size).toBe(names.length)
  })
})

describe('reviews', () => {
  it('uses unique ids', () => {
    const ids = reviews.map((review) => review.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('only uses valid difficulties and statuses', () => {
    const difficulties = new Set(['Easy', 'Medium', 'Hard'])
    const statuses = new Set(['New', 'Learning', 'Review', 'Mastered'])
    for (const review of reviews) {
      expect(difficulties.has(review.difficulty)).toBe(true)
      expect(statuses.has(review.status)).toBe(true)
    }
  })

  it('references companies that exist in the companies list', () => {
    const known = new Set(companies)
    for (const review of reviews) {
      for (const company of review.companies ?? []) {
        expect(known.has(company)).toBe(true)
      }
    }
  })

  it('references categories that exist on the roadmap', () => {
    const topics = new Set(roadmap.map((topic) => topic.name))
    for (const review of reviews) {
      expect(topics.has(review.category)).toBe(true)
    }
  })
})

describe('diagnosticQuestions', () => {
  it('provides starter code for every supported language', () => {
    const languages = ['Java', 'Python', 'JavaScript', 'C++', 'Go'] as const
    expect(diagnosticQuestions.length).toBeGreaterThan(0)
    for (const question of diagnosticQuestions) {
      expect(question.optimalSignals.length).toBeGreaterThan(0)
      expect(question.leetcodeUrl).toMatch(/^https:\/\/leetcode\.com\//)
      for (const language of languages) {
        expect(question.starters[language].length).toBeGreaterThan(0)
      }
    }
  })
})
