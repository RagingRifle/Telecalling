import { useState } from 'react'
import type { IntegrationCategory } from './ProviderSettings'
import { SearchField } from './ui'

type Topic = { name: string; tab: string; keywords: string; category?: IntegrationCategory }

const topics: Topic[] = [
  { name: 'Profile and sign-in email', tab: 'Account', keywords: 'account name password' },
  { name: 'Account security', tab: 'Security', keywords: 'mfa 2fa authenticator two factor password' },
  { name: 'Workspace sign-in policy', tab: 'Security', keywords: 'company security require two step administrator authenticator' },
  { name: 'Company sign-in', tab: 'Security', keywords: 'sso single sign on google workspace microsoft entra identity provider' },
  { name: 'Business profile', tab: 'Business profile', keywords: 'company name branding accent address phone support work email booking' },
  { name: 'Reminder preferences', tab: 'Notifications', keywords: 'alerts tasks appointments follow up escalations deadlines reminders' },
  { name: 'Lead pipeline stages', tab: 'Lead stages', keywords: 'pipeline status stage order archive' },
  { name: 'Lead and opportunity pipelines', tab: 'Pipelines', keywords: 'default pipeline board stages sales' },
  { name: 'Custom lead fields', tab: 'Lead fields', keywords: 'dropdown choices fields conditional visibility required form add edit' },
  { name: 'Lead tags', tab: 'Lead tags', keywords: 'categorize label filter tags' },
  { name: 'Lead routing and rotation', tab: 'Lead routing', keywords: 'distribution assign source round robin' },
  { name: 'Customer portal', tab: 'Customer portal', keywords: 'progress steps document requests private link welcome expiry' },
  { name: 'Quote and invoice details', tab: 'Billing documents', keywords: 'gst tax numbering prefix company address colour branding finance' },
  { name: 'Work week and attendance', tab: 'Work week', keywords: 'hr half day shift check in grace photo location correction regularisation' },
  { name: 'Website and enquiry form', tab: 'Website', keywords: 'publish widget website landing page' },
  { name: 'Messaging connections', tab: 'Integrations', category: 'Messaging', keywords: 'whatsapp facebook messenger instagram meta sign in' },
  { name: 'Connect apps', tab: 'Integrations', category: 'Connect', keywords: 'sign in whatsapp email gmail outlook calendar provider authorization' },
  { name: 'Connect an email account', tab: 'Integrations', category: 'Email', keywords: 'gmail microsoft outlook office 365 smtp resend sender oauth' },
  { name: 'Lead capture integrations', tab: 'Integrations', category: 'Lead sources', keywords: 'google ads meta external form incoming webhook' },
  { name: 'Calendar and meetings', tab: 'Integrations', category: 'Calendar', keywords: 'google calendar meet appointments booking' },
  { name: 'Razorpay payment links', tab: 'Integrations', category: 'Payments', keywords: 'invoice webhook finance payment online' },
  { name: 'Automation connections', tab: 'Integrations', category: 'Automations', keywords: 'zapier pabbly make n8n google sheets webhook' },
  { name: 'Calling, AI and storage', tab: 'Integrations', category: 'Other providers', keywords: 'cloudflare r2 vault ai model llm smartflo exotel twilio msg91 voice sms' },
]

export function SettingsFinder({ tabs, onSelect }: { tabs: string[]; onSelect: (tab: string, category?: IntegrationCategory) => void }) {
  const [query, setQuery] = useState('')
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const results = terms.length ? topics.filter(topic => {
    const haystack = `${topic.name} ${topic.tab} ${topic.keywords}`.toLowerCase()
    return tabs.includes(topic.tab) && terms.every(term => haystack.includes(term))
  }) : []

  return <div className="settings-finder">
    <SearchField value={query} onChange={setQuery} placeholder="Find a setting" />
    {terms.length > 0 && <div className="glass-card settings-results">
      {results.length ? <ul>{results.map(topic => <li key={topic.name}>
        <button type="button" className="text-button" onClick={() => { onSelect(topic.tab, topic.category); setQuery('') }}>{topic.name}</button>
      </li>)}</ul> : <p role="status">No matching settings.</p>}
    </div>}
  </div>
}
