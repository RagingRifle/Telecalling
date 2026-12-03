import { useState, type FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { request } from './api'

type Profile = { workspaceName: string; publicName: string; accent: string; supportEmail: string; supportPhone: string; website: string; address: string; showBookingContact: boolean }
const categories = [
  ['admissions', 'Lead follow-ups and admissions deadlines'], ['appointments', 'Appointment reminders for staff'],
  ['tasks', 'Assigned task reminders'], ['escalations', 'Overdue task escalations'], ['expiries', 'Document and visa expiries'],
] as const
type Preferences = Record<typeof categories[number][0], boolean>

export function WorkspaceSettings({ token, tab }: { token: string; tab: 'Business profile' | 'Notifications' }) {
  const business = tab === 'Business profile'
  const url = business ? '/api/settings/workspace' : '/api/settings/notifications'
  const key = ['workspace-setting', token, tab]
  const cache = useQueryClient()
  const setting = useQuery({ queryKey: key, queryFn: () => request<Profile | Preferences>(url, token), enabled: Boolean(token) })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const body = business ? { ...Object.fromEntries(form), showBookingContact: form.has('showBookingContact') }
      : Object.fromEntries(categories.map(([category]) => [category, form.has(category)]))
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const result = await request<Profile | Preferences>(url, token, { method: 'PUT', body: JSON.stringify(body) })
      cache.setQueryData(key, result)
      if (business) await cache.invalidateQueries({ queryKey: ['user', token] })
      setNotice('Settings saved.')
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not save settings') }
    finally { setBusy(false) }
  }
  if (!token || !setting.data) return <p role={setting.isError ? 'alert' : 'status'}>{!token ? 'Sign in to manage settings.' : setting.isError ? setting.error.message : 'Loading settings…'}</p>
  const profile = setting.data as Profile
  const selected = setting.data as Preferences
  return <form className="glass-card billing-profile" key={JSON.stringify(setting.data)} onSubmit={save}>
    <h2>{tab}</h2>
    {business ? <div className="field-grid">
      <label>Workspace name<input name="workspaceName" defaultValue={profile.workspaceName} maxLength={100} required /></label>
      <label>Public name on booking pages<input name="publicName" defaultValue={profile.publicName} maxLength={100} /></label>
      <label>Support email<input name="supportEmail" type="email" defaultValue={profile.supportEmail} maxLength={254} /></label>
      <label>Support phone<input name="supportPhone" type="tel" defaultValue={profile.supportPhone} maxLength={40} /></label>
      <label>Business website<input name="website" type="url" defaultValue={profile.website} maxLength={500} /></label>
      <label>Booking accent<input name="accent" type="color" defaultValue={profile.accent} required /></label>
      <label className="full-field">Business address<textarea name="address" rows={3} defaultValue={profile.address} maxLength={800} /></label>
      <label className="check-field full-field"><input type="checkbox" name="showBookingContact" defaultChecked={profile.showBookingContact} /> Show support contact details on public booking pages</label>
    </div> : <>
      <p>Choose which automatic staff reminders appear in the workspace.</p>
      {categories.map(([category, label]) => <label className="check-field" key={category}><input type="checkbox" name={category} defaultChecked={selected[category]} />{label}</label>)}
    </>}
    {error && <p role="alert" className="inline-error">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    <button className="button primary" disabled={busy}>{busy ? 'Saving…' : 'Save settings'}</button>
  </form>
}
