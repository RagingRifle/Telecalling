import { asString, type Entry } from './workspace'

const baseFields: Record<string, string> = { Stage: 'status', Priority: 'priority', Source: 'source' }
export type CustomValues = Record<string, string>

export function readCustomLeadValues(data: unknown): CustomValues {
  if (typeof data !== 'string') return {}
  try {
    const parsed: unknown = JSON.parse(data)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? Object.fromEntries(Object.entries(parsed).filter(([, value]) => typeof value === 'string')) : {}
  } catch { return {} }
}

export function LeadCustomFields({ entries, values, fields, editing, disabled, onChange }: { entries: Entry[]; values: CustomValues; fields: Record<string, string | boolean>; editing: boolean; disabled: boolean; onChange: (id: string, value: string) => void }) {
  const active = entries.filter(row => row.type === 'lead-field' && row.data.status === 'Active')
    .sort((a, b) => Number(a.data.order || 0) - Number(b.data.order || 0) || a.title.localeCompare(b.title))
  const catalog = new Map(active.map(row => [row.id, row]))
  function shown(id: string, checked = new Set<string>()): boolean {
    const row = catalog.get(id)
    if (!row || checked.has(id)) return false
    const source = asString(row.data.visibilityField)
    const match = asString(row.data.visibilityValue)
    if (!source) return true
    if (Object.hasOwn(baseFields, source)) return fields[baseFields[source]] === match
    checked.add(id)
    return shown(source, checked) && values[source]?.trim() === match
  }
  const visible = active.filter(row => shown(row.id))
  if (!visible.length) return null
  return <fieldset className="field-grid lead-custom-fields" disabled={disabled}>
    <legend>Custom lead fields</legend>
    {visible.map(row => {
      const field = row.data
      const required = (editing ? field.requiredEdit : field.requiredCreate) === true
      const input = { value: values[row.id] || '', required, onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => onChange(row.id, event.target.value) }
      const options = field.kind === 'Dropdown' && Array.isArray(field.options) ? field.options : ['Yes', 'No']
      return <label className={field.kind === 'Long text' ? 'full-field' : ''} key={row.id}>{row.title}
        {field.kind === 'Dropdown' || field.kind === 'Yes or no' ? <select {...input}>
          <option value="">Choose a value</option>{input.value && !options.includes(input.value) && <option>{input.value}</option>}{options.map(option => <option key={option}>{option}</option>)}
        </select> : field.kind === 'Long text' ? <textarea {...input} rows={3} maxLength={2000} />
          : <input {...input} type={field.kind === 'Number' ? 'number' : field.kind === 'Date' ? 'date' : 'text'} step={field.kind === 'Number' ? 'any' : undefined} maxLength={field.kind === 'Short text' ? 250 : undefined} />}
      </label>
    })}
  </fieldset>
}
