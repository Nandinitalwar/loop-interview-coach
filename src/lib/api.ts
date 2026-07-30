const jsonHeaders = { 'Content-Type': 'application/json' }

function buildHeaders(token?: string): Record<string, string> {
  return token ? { ...jsonHeaders, Authorization: `Bearer ${token}` } : { ...jsonHeaders }
}

// Fire a JSON POST and return the parsed body, ignoring HTTP status.
export async function postJson<T = unknown>(url: string, body: unknown, token?: string): Promise<T> {
  const response = await fetch(url, { method: 'POST', headers: buildHeaders(token), body: JSON.stringify(body) })
  return response.json() as Promise<T>
}

// Fire a JSON POST and throw the server-provided error message on a non-2xx response.
export async function postJsonChecked<T = { error?: string }>(url: string, body: unknown, fallbackError: string): Promise<T> {
  const response = await fetch(url, { method: 'POST', headers: buildHeaders(), body: JSON.stringify(body) })
  const data = (await response.json()) as T & { error?: string }
  if (!response.ok) throw new Error(data?.error || fallbackError)
  return data
}
