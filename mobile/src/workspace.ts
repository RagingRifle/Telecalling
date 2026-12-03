import { createContext, useContext, useEffect, useState } from 'react'
import { Linking } from 'react-native'
import { errorText, type Attendance, type Data, type Editor, type Entry, type Save, type Section, type User } from './model'
import { request, webUrl } from './api'

export const Workspace = createContext<{
  user: User
  entries: Entry[]
  attendance?: Attendance
  attendanceError: string
  workdays: string[]
  hrError: string
  demo: boolean
  go: (page: Section) => void
  detail: (entry: Entry) => void
  edit: (editor: Editor) => void
  save: (input: Save, selfService?: boolean) => Promise<Entry>
  call: <T>(path: string, options?: RequestInit) => Promise<T>
  reload: () => Promise<void>
  clock: () => Promise<void>
  demoFavourite: (id: string, selected: boolean) => void
  demoNote: (id: string, body: string) => void
  signOut: () => Promise<void>
}>({} as never)
export const useWorkspace = () => useContext(Workspace)

export function useRemote<T>(token: string, path: string, version = 0) {
  const [state, setState] = useState<{ data?: T; error?: string; loading: boolean }>({ loading: !!path })
  useEffect(() => {
    if (!path || !token) return
    const controller = new AbortController()
    setState(old => ({ ...old, error: undefined, loading: true }))
    void request<T>(path, token, { signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) setState({ data, loading: false })
    }).catch(cause => {
      if (!controller.signal.aborted) setState({ error: errorText(cause), loading: false })
    })
    return () => controller.abort()
  }, [path, token, version])
  return state
}

export function openWeb(path = '/') {
  if (!webUrl) return Promise.reject(new Error('This build needs a CRM web URL for this feature.'))
  return Linking.openURL(webUrl + path)
}

export function sampleEntry(id: string, type: string, title: string, data: Data, date = new Date().toISOString()): Entry {
  return { id, type, title, data, createdAt: date, updatedAt: date }
}
