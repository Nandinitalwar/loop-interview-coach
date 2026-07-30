import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'

export function jsonResponse(res, status, body) {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json')
  res.end(JSON.stringify(body))
}

export async function readJson(req, limit = 1_000_000) {
  let body = ''
  for await (const chunk of req) {
    body += chunk
    if (body.length > limit) throw new Error('Request is too large.')
  }
  return JSON.parse(body)
}

export function hashPassword(password, keylen = 64) {
  const salt = randomBytes(16).toString('hex')
  const hash = scryptSync(password, salt, keylen).toString('hex')
  return { salt, hash }
}

export function verifyPassword(password, hashHex, salt, keylen = 64) {
  const expected = Buffer.from(hashHex, 'hex')
  const actual = scryptSync(password, salt, keylen)
  return expected.length === actual.length && timingSafeEqual(expected, actual)
}

export function parseResponsesText(data) {
  return data.output_text || data.output?.flatMap((item) => item.content || []).map((part) => part.text || '').join('').trim()
}

export async function requestOpenAiResponses(input, maxOutputTokens) {
  const response = await fetch('https://api.openai.com/v1/responses', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: process.env.OPENAI_MODEL || 'gpt-5-mini', input, max_output_tokens: maxOutputTokens }),
  })
  const data = await response.json()
  const answer = parseResponsesText(data)
  return response.ok && answer ? answer : null
}
