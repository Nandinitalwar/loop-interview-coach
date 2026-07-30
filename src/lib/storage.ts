export const storageKeys = {
  profile: 'loop-profile',
  username: 'loop-username',
  authToken: 'loop-auth-token',
  topics: 'loop-topics',
  reviews: 'loop-reviews',
  focusMinutes: 'loop-focus-minutes',
  score: 'loop-score',
} as const

export function readStoredJson<T>(key: string, fallback: T): T {
  const raw = window.localStorage.getItem(key)
  return raw ? (JSON.parse(raw) as T) : fallback
}

export function writeStoredJson(key: string, value: unknown): void {
  window.localStorage.setItem(key, JSON.stringify(value))
}

export function readFocusMinutes(): number {
  return Number(window.localStorage.getItem(storageKeys.focusMinutes) || 25)
}

export function writeFocusMinutes(minutes: number): void {
  window.localStorage.setItem(storageKeys.focusMinutes, String(minutes))
}
