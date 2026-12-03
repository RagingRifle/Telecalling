import Constants from 'expo-constants'
import { Platform } from 'react-native'
import { recordId, type Entry, type Save } from './model'

const devHost = Constants.expoConfig?.hostUri?.split(':')[0] || (Platform.OS === 'android' ? '10.0.2.2' : 'localhost')
export const apiUrl = (process.env.EXPO_PUBLIC_API_URL || (__DEV__ ? 'http://' + devHost + ':3000' : '')).replace(/\/$/, '')
export const webUrl = (process.env.EXPO_PUBLIC_WEB_URL || (__DEV__ ? 'http://' + devHost + ':5173' : '')).replace(/\/$/, '')
export class ApiError extends Error {
  constructor(message: string, readonly status: number) { super(message) }
}
export async function request<T>(path: string, token = '', options: RequestInit = {}): Promise<T> {
  if (!apiUrl) throw new Error('This build needs a CRM API URL. Ask your workspace administrator for a configured build.')
  if (!__DEV__ && !apiUrl.startsWith('https://')) throw new Error('This build needs an HTTPS CRM API URL.')
  const headers = new Headers(options.headers)
  if (typeof options.body === 'string') headers.set('Content-Type', 'application/json')
  if (token) headers.set('Authorization', 'Bearer ' + token)
  const response = await fetch(apiUrl + path, { ...options, headers })
  if (!response.ok) {
    const body = await response.json().catch(() => null)
    const detail = Array.isArray(body?.message) ? body.message.join(', ') : body?.message
    throw new ApiError(typeof detail === 'string' ? detail : 'The CRM request failed. Try again.', response.status)
  }
  return response.status === 204 ? undefined as T : response.json()
}
export const json = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) })
export async function records(token: string, signal: AbortSignal) {
  const result: Entry[] = []
  let cursor = ''
  for (;;) {
    const page = await request<Entry[]>('/api/records?cursor=' + encodeURIComponent(cursor), token, { signal })
    result.push(...page)
    if (page.length < 200) return result.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    cursor = page[page.length - 1].id
  }
}
export function saveRecord(token: string, { id, type, title, data }: Save) {
  return id ? request<Entry>(recordId(id), token, json('PATCH', { title, data }))
    : request<Entry>('/api/records', token, json('POST', { type, title, data }))
}
