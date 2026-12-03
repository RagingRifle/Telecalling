import type { Data, Entry } from './workspace'

export const base = (import.meta.env.VITE_API_URL || 'http://localhost:3000').replace(/\/$/, '')
export class ApiError extends Error {
  readonly status: number
  constructor(message: string, status: number) { super(message); this.status = status }
}
export async function request<T>(path: string, token = '', options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers)
  if (options.body && typeof options.body === 'string') headers.set('Content-Type', 'application/json')
  if (token) headers.set('Authorization', `Bearer ${token}`)
  const response = await fetch(`${base}${path}`, { ...options, headers })
  if (!response.ok) {
    const result = await response.json().catch(() => ({}))
    throw new ApiError(Array.isArray(result.message) ? result.message.join(', ') : typeof result.message === 'string' ? result.message : 'Request failed', response.status)
  }
  return response.status === 204 ? undefined as T : response.json()
}
export async function allRecords(token: string, signal: AbortSignal) {
  const records: Entry[] = []
  let cursor = ''
  for (;;) {
    const result = await request<Entry[]>(`/api/records?cursor=${encodeURIComponent(cursor)}`, token, { signal })
    records.push(...result)
    if (result.length < 200) return records.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    cursor = result[result.length - 1].id
  }
}
export type SaveInput = { id?: string; type: string; title: string; data: Data }
export const saveRecord = ({ id, ...input }: SaveInput, token: string) => request<Entry>(`/api/records${id ? `/${encodeURIComponent(id)}` : ''}`, token, { method: id ? 'PATCH' : 'POST', body: JSON.stringify(input) })
