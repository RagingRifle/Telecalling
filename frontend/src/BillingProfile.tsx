import { useQuery } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { request } from './api'

type Profile = { businessName: string; businessAddress: string; taxRegistration: string; accent: string; quotePrefix: string; invoicePrefix: string; padding: number; invoiceReminderEnabled: boolean; invoiceReminderDays: number[] }

export function BillingProfile({ token, notice }: { token: string; notice: (message: string) => void }) {
  const profile = useQuery({ queryKey: ['billing-profile', token], queryFn: () => request<Profile>('/api/billing-profile', token), enabled: Boolean(token) })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const input = Object.fromEntries(new FormData(event.currentTarget))
    setBusy(true)
    setError('')
    try {
      const invoiceReminderDays = String(input.invoiceReminderDays || '').split(',').map(item => item.trim()).filter(Boolean)
      if (invoiceReminderDays.some(item => !/^-?\d+$/.test(item))) throw new Error('Enter reminder days as whole numbers separated by commas.')
      await request<Profile>('/api/billing-profile', token, { method: 'PUT', body: JSON.stringify({ ...input, padding: Number(input.padding),
        invoiceReminderEnabled: input.invoiceReminderEnabled === 'on', invoiceReminderDays: invoiceReminderDays.map(Number) }) })
      await profile.refetch()
      notice('Billing document settings saved')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save billing document settings')
    } finally { setBusy(false) }
  }
  if (!token || !profile.data) return <p role={profile.isError ? 'alert' : 'status'}>{!token ? 'Sign in to configure billing documents.' : profile.isError ? profile.error.message : 'Loading billing document settings…'}</p>
  const data = profile.data
  return <form className="glass-card billing-profile" key={JSON.stringify(data)} onSubmit={save}>
    <h2>Billing documents</h2>
    <p>These details appear on newly issued quotes and invoices.</p>
    <div className="field-grid">
      <label>Business name<input name="businessName" maxLength={150} defaultValue={data.businessName} /></label>
      <label>Tax registration number<input name="taxRegistration" maxLength={80} defaultValue={data.taxRegistration} /></label>
      <label>Business address<textarea name="businessAddress" maxLength={1000} defaultValue={data.businessAddress} /></label>
      <label>Heading colour<input type="color" name="accent" defaultValue={data.accent} /></label>
      <label>Quote prefix<input name="quotePrefix" pattern="[A-Za-z0-9]+" maxLength={12} defaultValue={data.quotePrefix} required /></label>
      <label>Invoice prefix<input name="invoicePrefix" pattern="[A-Za-z0-9]+" maxLength={12} defaultValue={data.invoicePrefix} required /></label>
      <label>Minimum number of digits<input type="number" name="padding" min={3} max={8} defaultValue={data.padding} required /></label>
    </div>
    <fieldset className="booking-hosts">
      <legend>Invoice reminders</legend>
      <label className="check-field"><input name="invoiceReminderEnabled" type="checkbox" defaultChecked={data.invoiceReminderEnabled} /> Email reminders for unpaid invoices</label>
      <label>Days relative to the due date<input name="invoiceReminderDays" maxLength={60} defaultValue={data.invoiceReminderDays.join(', ')} /></label>
      <small>Enter days separated by commas. Use −3 for three days before, 0 for the due date, and 7 for seven days after.</small>
    </fieldset>
    {error && <p className="inline-error" role="alert">{error}</p>}
    <button className="button primary" disabled={busy}>{busy ? 'Saving…' : 'Save settings'}</button>
  </form>
}
