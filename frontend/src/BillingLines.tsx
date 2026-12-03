import { Plus, Trash2 } from 'lucide-react'

export type BillingLine = { id: string; title: string; description: string; quantity: string; unitPrice: string; discount: string; tax: string }
const emptyLine = (): BillingLine => ({ id: crypto.randomUUID(), title: '', description: '', quantity: '1', unitPrice: '0', discount: '0', tax: '0' })

export function readBillingLines(value: unknown): BillingLine[] {
  if (typeof value !== 'string' || !value) return []
  try {
    const list: unknown = JSON.parse(value)
    if (!Array.isArray(list)) return []
    return list.filter((item): item is BillingLine => item && ['id', 'title', 'description', 'quantity', 'unitPrice', 'discount', 'tax'].every(key => typeof item[key] === 'string'))
  } catch { return [] }
}

function scaled(value: string, precision: number) {
  if (!/^\d{1,9}(?:\.\d{1,3})?$/.test(value)) return 0n
  const [whole, fraction = ''] = value.split('.')
  return BigInt(whole + fraction.slice(0, precision).padEnd(precision, '0'))
}
const rounded = (value: bigint, scale: bigint) => (value + scale / 2n) / scale
export function lineAmounts(item: BillingLine) {
  const subtotal = rounded(scaled(item.quantity, 3) * scaled(item.unitPrice, 2), 1000n)
  const discount = rounded(subtotal * scaled(item.discount, 2), 10000n)
  const tax = rounded((subtotal - discount) * scaled(item.tax, 2), 10000n)
  return { subtotal: Number(subtotal) / 100, discount: Number(discount) / 100, tax: Number(tax) / 100, total: Number(subtotal - discount + tax) / 100 }
}

export function billingTotals(items: BillingLine[]) {
  const cents = items.reduce((sum, item) => {
    const amount = lineAmounts(item)
    return { subtotal: sum.subtotal + Math.round(amount.subtotal * 100), discount: sum.discount + Math.round(amount.discount * 100), tax: sum.tax + Math.round(amount.tax * 100) }
  }, { subtotal: 0, discount: 0, tax: 0 })
  return { subtotal: cents.subtotal / 100, discount: cents.discount / 100, tax: cents.tax / 100, total: (cents.subtotal - cents.discount + cents.tax) / 100 }
}

export function BillingLines({ items, currency, disabled, update }: { items: BillingLine[]; currency: string; disabled: boolean; update: (items: BillingLine[]) => void }) {
  const totals = billingTotals(items)
  const money = (value: number) => `${currency || 'INR'} ${value.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
  const change = (id: string, patch: Partial<BillingLine>) => update(items.map(item => item.id === id ? { ...item, ...patch } : item))
  return <fieldset className="billing-lines" disabled={disabled}>
    <legend>Line items</legend>
    {items.map((item, index) => <div className="billing-line" key={item.id}>
      <div className="field-grid">
        <label>Item {index + 1}<input required maxLength={120} value={item.title} onChange={event => change(item.id, { title: event.target.value })} /></label>
        <label>Quantity<input type="number" min={0.001} max={999999.999} step={0.001} required value={item.quantity} onChange={event => change(item.id, { quantity: event.target.value })} /></label>
        <label>Unit price<input type="number" min={0} max={999999999.99} step={0.01} required value={item.unitPrice} onChange={event => change(item.id, { unitPrice: event.target.value })} /></label>
        <output className="billing-line-amount">{money(lineAmounts(item).total)}</output>
      </div>
      <details>
        <summary>Item details</summary>
        <div className="field-grid">
          <label>Discount (%)<input type="number" required min={0} max={100} step={0.01} value={item.discount} onChange={event => change(item.id, { discount: event.target.value })} /></label>
          <label>Tax (%)<input type="number" required min={0} max={100} step={0.01} value={item.tax} onChange={event => change(item.id, { tax: event.target.value })} /></label>
          <label className="full-field">Description<textarea maxLength={200} rows={2} value={item.description} onChange={event => change(item.id, { description: event.target.value })} /></label>
        </div>
      </details>
      <button type="button" className="text-button" aria-label={`Remove item ${index + 1}`} onClick={() => update(items.filter(line => line.id !== item.id))}><Trash2 size={14} /> Remove item</button>
    </div>)}
    <button type="button" className="button secondary" disabled={items.length >= 30} onClick={() => update([...items, emptyLine()])}><Plus size={15} /> Add line item</button>
    {items.length > 0 && <dl className="billing-totals">
      <dt>Subtotal</dt><dd>{money(totals.subtotal)}</dd><dt>Discount</dt><dd>{money(totals.discount)}</dd>
      <dt>Tax</dt><dd>{money(totals.tax)}</dd><dt>Total</dt><dd>{money(totals.total)}</dd>
    </dl>}
  </fieldset>
}
