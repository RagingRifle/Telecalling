import { asString, labelDate, type Entry } from './workspace'
import { lineAmounts, readBillingLines } from './BillingLines'

export function refundedPaymentAmount(entry: Entry) {
  if (entry.data.status === 'Refunded') return Number(entry.data.amount) || 0
  return entry.data.verifiedProvider === 'Razorpay' ? Number(entry.data.refundedAmount) || 0 : 0
}

export function receivedPaymentCents(entry: Entry) {
  if (entry.data.status !== 'Received') return 0
  return Math.max(0, Math.round(Number(entry.data.amount || 0) * 100) - Math.round(refundedPaymentAmount(entry) * 100))
}

function escape(value: string) {
  return value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] || char)
}

export function printInvoice(invoice: Entry, entries: Entry[], company?: string) {
  const contact = entries.find(entry => entry.id === (invoice.data.studentId || invoice.data.leadId) && ['student', 'leads'].includes(entry.type))
  const quote = invoice.type === 'quote'
  const kind = quote ? 'Quote' : 'Invoice'
  const service = entries.find(entry => entry.type === 'service' && entry.id === invoice.data.serviceId)
  const amount = Number(invoice.data.amount || 0)
  const received = Number(invoice.data.received || 0)
  const currency = asString(invoice.data.currency) || 'INR'
  const money = (value: number) => escape(`${currency} ${value.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`)
  const notes = asString(invoice.data.notes)
  const terms = asString(invoice.data.terms)
  const number = asString(invoice.data.documentNumber) || invoice.id
  const accent = /^#[0-9a-f]{6}$/i.test(asString(invoice.data.documentAccent)) ? asString(invoice.data.documentAccent) : '#151515'
  const issuerAddress = asString(invoice.data.issuerAddress)
  const issuerTaxId = asString(invoice.data.issuerTaxId)
  const title = escape(invoice.title)
  const lines = readBillingLines(invoice.data.billingLines)
  const items = lines.length ? lines.map(item => `<tr><td>${escape(item.title)}${item.description ? `<br><small>${escape(item.description)}</small>` : ''}</td>
    <td>${escape(item.quantity)}</td><td>${money(Number(item.unitPrice))}</td><td>${money(lineAmounts(item).total)}</td></tr>`).join('') :
    `<tr><td>${escape(service?.title || invoice.title)}</td><td>1</td><td>${money(amount)}</td><td>${money(amount)}</td></tr>`
  const billing = [asString(invoice.data.billingName) || contact?.title || 'Customer', asString(invoice.data.billingEmail) || asString(contact?.data.email), asString(invoice.data.billingPhone), asString(invoice.data.billingAddress), asString(invoice.data.billingCountry)]
    .filter(Boolean).map(escape).join('<br>')
  const frame = document.createElement('iframe')
  frame.title = 'Print ' + kind.toLowerCase()
  frame.setAttribute('aria-hidden', 'true')
  frame.style.cssText = 'position: fixed; width: 1px; height: 1px; border: 0; opacity: 0; pointer-events: none'
  frame.onload = () => {
    const printWindow = frame.contentWindow
    if (!printWindow) { frame.remove(); return }
    printWindow.addEventListener('afterprint', () => frame.remove(), { once: true })
    printWindow.focus()
    printWindow.print()
  }
  frame.srcdoc = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><style>
    @page { margin: 18mm; } body { font: 14px system-ui; color: #151515; }
    h1 { font-size: 32px; margin-bottom: 8px; color: ${accent}; } p { line-height: 1.5; } table { width: 100%; margin: 24px 0; border-collapse: collapse; }
    th, td { padding: 12px 0; border-bottom: 1px solid #ccc; text-align: left; } th:last-child, td:last-child { text-align: right; }
    .notes { white-space: pre-wrap; }
    </style></head><body><header><b>${escape(asString(invoice.data.issuerName) || company || 'Admissions workspace')}</b>
    ${issuerAddress ? `<p class="notes">${escape(issuerAddress)}</p>` : ''}${issuerTaxId ? `<p>Tax registration ${escape(issuerTaxId)}</p>` : ''}<h1>${kind}</h1>
    <p><b>${title}</b><br>${kind} ${escape(number)}<br>Date ${escape(labelDate(asString(invoice.data.billingDate) || invoice.createdAt))}<br>Status ${escape(asString(invoice.data.status))}</p></header>
    <p><b>${quote ? 'Prepared for' : 'Bill to'}</b><br>${billing}</p>
    ${invoice.data.due ? `<p>${quote ? 'Valid until' : 'Due'} ${escape(labelDate(asString(invoice.data.due)))}</p>` : ''}
    <table><thead><tr><th>Item</th><th>Qty</th><th>Unit price</th><th>Amount</th></tr></thead><tbody>
    ${items}
    ${lines.length ? `<tr><td colspan="3">Subtotal</td><td>${money(Number(invoice.data.billingSubtotal || 0))}</td></tr>
      <tr><td colspan="3">Discount</td><td>${money(Number(invoice.data.billingDiscount || 0))}</td></tr>
      <tr><td colspan="3">Tax</td><td>${money(Number(invoice.data.billingTax || 0))}</td></tr>` : ''}
    <tr><th colspan="3">Total</th><th>${money(amount)}</th></tr>
    ${quote ? '' : `<tr><td colspan="3">Received</td><td>${money(received)}</td></tr><tr><th colspan="3">Balance due</th><th>${money(Math.max(0, amount - received))}</th></tr>`}</tbody></table>
    ${notes ? `<p class="notes">${escape(notes)}</p>` : ''}${terms ? `<p class="notes"><b>Terms</b><br>${escape(terms)}</p>` : ''}</body></html>`
  document.body.append(frame)
}
