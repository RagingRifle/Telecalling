import { useState } from 'react'
import type { SaveInput } from './api'
import { RegisterView } from './Register'
import { Dialog, Tabs } from './ui'
import { registers, type Entry, type User } from './workspace'

export function Customers({ entries, people, token, onOpen, onAdd, onLink, onSave, canWrite }: {
  entries: Entry[]; people: User[]; token: string; onOpen: (entry: Entry) => void; onAdd: (type: string) => void
  onLink: (entry: Entry) => void; onSave: (input: SaveInput) => Promise<Entry>; canWrite: boolean
}) {
  const [tab, setTab] = useState('Contacts')
  const [linking, setLinking] = useState(false)
  const [leadId, setLeadId] = useState('')
  const register = registers.customers.find(item => item.label === tab) ?? registers.customers[0]
  const leads = entries.filter(row => row.type === 'leads' && row.data.archived !== true).sort((a, b) => a.title.localeCompare(b.title))
  return <>
    <Tabs items={registers.customers.map(item => item.label)} selected={tab} onChange={setTab} label="Customers" />
    <RegisterView key={register.type} register={register} entries={entries} people={people} token={token} onOpen={onOpen} onAdd={() => onAdd(register.type)} onSave={onSave} canWrite={canWrite}
      actions={canWrite && register.type === 'contact' && <button type="button" className="button secondary" onClick={() => { setLeadId(''); setLinking(true) }}>Link existing lead</button>} />
    {linking && <Dialog title="Link existing lead" onClose={() => setLinking(false)}>
      <form onSubmit={event => {
        event.preventDefault()
        const lead = leads.find(row => row.id === leadId)
        if (lead) { setLinking(false); onLink(lead) }
      }}>
        <div className="dialog-body"><label>Lead<select value={leadId} required onChange={event => setLeadId(event.target.value)}>
          <option value="">Select a lead</option>
          {leads.map(lead => <option key={lead.id} value={lead.id}>{lead.title}{lead.data.email ? ` (${lead.data.email})` : ''}</option>)}
        </select></label></div>
        <footer className="dialog-footer"><button type="button" className="button secondary" onClick={() => setLinking(false)}>Cancel</button><button className="button primary" disabled={!leadId}>Continue</button></footer>
      </form>
    </Dialog>}
  </>
}
