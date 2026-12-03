import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { request } from './api'
import type { User } from './workspace'

const endpoint = '/api/settings/sign-in'
type Policy = { mfa: 'Optional' | 'Administrators' | 'All staff'; version: string | null }

export function SignInPolicySettings({ token, user }: { token: string; user: User }) {
  const cache = useQueryClient()
  const key = ['sign-in-policy', token]
  const settings = useQuery({ queryKey: key, queryFn: () => request<Policy>(endpoint, token), enabled: Boolean(token) })
  const [draft, setDraft] = useState<Policy['mfa']>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const selected = draft ?? settings.data?.mfa ?? 'Optional'
  return <form className="glass-card settings-card" onSubmit={async event => {
    event.preventDefault()
    if (busy || !settings.data) return
    setBusy(true); setError(''); setNotice('')
    try {
      const result = await request<Policy>(endpoint, token, { method: 'PUT', body: JSON.stringify({ mfa: selected, version: settings.data.version }) })
      cache.setQueryData(key, result)
      void cache.invalidateQueries({ queryKey: ['user', token] })
      setDraft(undefined); setNotice('Workspace sign-in policy saved.')
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not save sign-in policy') }
    finally { setBusy(false) }
  }}>
    <h2>Workspace sign-in policy</h2>
    <label>Require an authenticator for<select value={selected} disabled={!settings.data || busy} onChange={event => { setDraft(event.target.value as Policy['mfa']); setError(''); setNotice('') }}>
      <option value="Optional">Keep it optional</option><option>Administrators</option><option>All staff</option>
    </select></label>
    {selected !== 'Optional' && <p>People covered by the policy set up their authenticator before opening the workspace.</p>}
    {!user.mfaEnabled && selected !== 'Optional' && <p>Set up your own authenticator above before applying this policy.</p>}
    {!token && <p>Sign in as an administrator to change this policy.</p>}
    {settings.isError && <p className="inline-error" role="alert">{settings.error.message}</p>}
    {error && <p className="inline-error" role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    <button className="button primary" disabled={!settings.data || settings.data.mfa === selected || busy || (selected !== 'Optional' && !user.mfaEnabled)}>{busy ? 'Saving…' : 'Save sign-in policy'}</button>
  </form>
}
