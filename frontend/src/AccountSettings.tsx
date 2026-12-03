import { useState } from 'react'
import type { FormEvent } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { KeyRound, UserRound } from 'lucide-react'
import { request } from './api'
import { Avatar, Dialog } from './ui'
import { roleLabels } from './workspace'
import type { User } from './workspace'

type AccountUpdate = { user: User; token?: string }

export function AccountSettings({ user, token, onSessionChange, onNotice }: { user: User; token: string; onSessionChange?: (value: string) => void; onNotice: (text: string) => void }) {
  const cache = useQueryClient()
  const [name, setName] = useState(user.name)
  const [email, setEmail] = useState(user.email)
  const [profileError, setProfileError] = useState('')
  const [passwordError, setPasswordError] = useState('')
  const [passwordOpen, setPasswordOpen] = useState(false)
  const [busy, setBusy] = useState<'profile' | 'password'>()
  const emailChanged = email.trim().toLowerCase() !== user.email
  const changed = name.trim() !== user.name || emailChanged

  const refreshAccount = (result: AccountUpdate) => {
    cache.setQueryData(['user', result.token || token], result.user)
    if (result.token) onSessionChange?.(result.token)
    else {
      void cache.invalidateQueries({ queryKey: ['directory', token] })
      void cache.invalidateQueries({ queryKey: ['accounts', token] })
    }
    setName(result.user.name)
    setEmail(result.user.email)
  }

  const saveProfile = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!token || busy || !changed) return
    const form = event.currentTarget
    const currentPassword = new FormData(form).get('currentPassword')
    setProfileError('')
    setBusy('profile')
    try {
      const result = await request<AccountUpdate>('/auth/account', token, { method: 'PATCH', body: JSON.stringify({ name, email, ...(emailChanged ? { currentPassword } : {}) }) })
      form.reset()
      refreshAccount(result)
      onNotice('Account details saved')
    } catch (cause) {
      setProfileError(cause instanceof Error ? cause.message : 'Could not save your account details')
    } finally { setBusy(undefined) }
  }

  const savePassword = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!token || busy) return
    const fields = new FormData(event.currentTarget)
    const newPassword = fields.get('newPassword')
    if (newPassword !== fields.get('confirmPassword')) {
      setPasswordError('The new passwords do not match')
      return
    }
    setPasswordError('')
    setBusy('password')
    try {
      const result = await request<AccountUpdate>('/auth/password', token, { method: 'PATCH', body: JSON.stringify({ currentPassword: fields.get('currentPassword'), newPassword }) })
      setPasswordOpen(false)
      refreshAccount(result)
      onNotice('Password changed')
    } catch (cause) {
      setPasswordError(cause instanceof Error ? cause.message : 'Could not change your password')
    } finally { setBusy(undefined) }
  }

  return <>
    <section className="glass-card settings-card account-settings">
      <div className="account-settings-header"><Avatar name={user.name} tint={1} /><div><h2>Your account</h2><p>Manage your profile and sign-in email.</p></div></div>
      <form className="account-form" onSubmit={event => void saveProfile(event)}>
        <fieldset className="field-grid" disabled={!token || !!busy}>
          <label>Full name<input value={name} onChange={event => setName(event.target.value)} autoComplete="name" required maxLength={120} /></label>
          <label>Sign-in email<input type="email" value={email} onChange={event => setEmail(event.target.value)} autoComplete="username" required maxLength={254} /></label>
          {emailChanged && <div className="full-field"><label>Current password<input name="currentPassword" type="password" autoComplete="current-password" aria-describedby="email-change-hint" required maxLength={256} /></label><p className="field-hint" id="email-change-hint">Confirm your password to change your sign-in email.</p></div>}
        </fieldset>
        {!token && <p className="field-hint">Sign in to edit your account.</p>}
        {profileError && <div className="inline-error" role="alert">{profileError}</div>}
        <div className="account-form-actions">
          {changed && <button className="button secondary" type="button" disabled={!!busy} onClick={() => { setName(user.name); setEmail(user.email); setProfileError('') }}>Discard changes</button>}
          <button className="button primary" disabled={!token || !changed || !name.trim() || !!busy}>{busy === 'profile' ? 'Saving…' : 'Save changes'}</button>
        </div>
      </form>
      <div className="account-assignment">
        <span className="section-icon mint"><UserRound size={19} /></span>
        <div><h3>Workspace access</h3><dl className="account-details"><dt>Account ID</dt><dd><code>{user.id}</code></dd><dt>Role</dt><dd>{roleLabels[user.role]}</dd><dt>Branch</dt><dd>{user.branch || 'Not assigned'}</dd><dt>Department</dt><dd>{user.department || 'Not assigned'}</dd></dl></div>
      </div>
    </section>
    <section className="glass-card settings-card account-settings">
      <div className="account-settings-header"><span className="section-icon lemon"><KeyRound size={20} /></span><div><h2>Password</h2><p>Changing your password signs you out on other devices.</p></div></div>
      <button className="button secondary" disabled={!token || !!busy} onClick={() => { setPasswordError(''); setPasswordOpen(true) }}>Change password</button>
    </section>
    {passwordOpen && <Dialog title="Change password" onClose={() => { if (!busy) setPasswordOpen(false) }}>
      <form onSubmit={event => void savePassword(event)}>
        <div className="dialog-body"><fieldset className="field-grid" disabled={!!busy}>
          <label className="full-field">Current password<input type="password" name="currentPassword" autoComplete="current-password" required maxLength={256} /></label>
          <div><label>New password<input type="password" name="newPassword" autoComplete="new-password" required minLength={12} maxLength={256} aria-describedby="new-password-hint" /></label><p className="field-hint" id="new-password-hint">Use at least 12 characters.</p></div>
          <label>Confirm new password<input type="password" name="confirmPassword" autoComplete="new-password" required minLength={12} maxLength={256} /></label>
        </fieldset>{passwordError && <div role="alert" className="inline-error">{passwordError}</div>}</div>
        <footer className="dialog-footer"><button className="button secondary" type="button" disabled={!!busy} onClick={() => setPasswordOpen(false)}>Cancel</button><button className="button primary" disabled={!!busy}>{busy === 'password' ? 'Updating…' : 'Update password'}</button></footer>
      </form>
    </Dialog>}
  </>
}
